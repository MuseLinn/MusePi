import { SearchField } from "@musepi/client-ui-primitives/client";
import type { WorkspaceEntry } from "@musepi/pi-wire";
import { ChevronLeft, ChevronRight, Eye, FileText, Hash, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../i18n/index.js";
import type { SessionClient } from "../../lib/client";
import { type FilePreviewResult, readFilePreview, releaseFilePreview } from "../../lib/file-preview";
import { useListWindow } from "../../lib/use-list-window";
import { ConfirmDialog } from "../shell/ConfirmDialog";
import { FilePreviewBody } from "./FilePreviewBody";

const noopUnsubscribe = (): void => {};

function useFocusedSessionId(client: SessionClient): string | null {
	const hasStore =
		typeof (client as { getSnapshot?: unknown }).getSnapshot === "function" &&
		typeof (client as { subscribe?: unknown }).subscribe === "function";
	const subscribe = useCallback(
		(listener: () => void) => (hasStore ? client.subscribe(listener) : noopUnsubscribe),
		[client, hasStore],
	);
	const getSnapshot = useCallback(
		() => (hasStore ? client.getSnapshot().focusedSessionId : (client.focusedSessionId ?? null)),
		[client, hasStore],
	);
	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Peer workspace file panel: workspace.tree rendered as an expandable
 * directory tree, `index.search` quick search, fs.readBytes previews with line
 * numbers and Markdown rendered preview toggle, and (for write peers) delete,
 * rename and new-file write via fs.delete / fs.rename / fs.write.
 *
 * Host-identity binding: every tree, search, preview and mutation request is
 * bound to `(hostKey, sessionId, cwd, reqSeq)`. Changing host, session or cwd
 * immediately clears selection/preview state and discards late responses.
 */

export interface FilePanelProps {
	client: SessionClient;
	/** Session cwd; null before the first state frame. */
	cwd: string | null;
	readOnly: boolean;
	/** Optional explicit host identity key (defaults to a stable per-client token). */
	hostKey?: string;
	/** Optional initial workspace-relative or absolute path to open directly. */
	initialFile?: string | null;
}

interface TreeNode extends WorkspaceEntry {
	children: TreeNode[] | null; // null for files
	expanded: boolean;
}

interface SearchHit {
	path: string;
	snippet?: string;
	line?: number;
}

const CLIENT_HOST_TOKENS = new WeakMap<object, string>();
let clientHostSeq = 0;

function hostTokenFor(client: SessionClient, explicit?: string): string {
	if (explicit && explicit.trim() !== "") return explicit.trim();
	const existing = CLIENT_HOST_TOKENS.get(client);
	if (existing) return existing;
	const minted = `host-${++clientHostSeq}`;
	CLIENT_HOST_TOKENS.set(client, minted);
	return minted;
}

function isMarkdownPath(p: string): boolean {
	return /\.(md|markdown|mdx)$/i.test(p);
}

function basenameOf(p: string): string {
	const parts = normalize(p).split("/").filter(Boolean);
	return parts[parts.length - 1] ?? p;
}

/** Normalize separators across POSIX and Windows (`\`) paths. */
export function normalizeWorkspacePath(p: string): string {
	return normalize(p);
}

function stripRootPrefix(targetPath: string, root: string): string {
	const normTarget = targetPath.replace(/\\/g, "/");
	const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
	if (!normRoot) return normalize(normTarget);
	const lowerTarget = normTarget.toLowerCase();
	const lowerRoot = normRoot.toLowerCase();
	if (lowerTarget === lowerRoot) return "";
	if (lowerTarget.startsWith(`${lowerRoot}/`)) {
		return normalize(normTarget.slice(normRoot.length + 1));
	}
	return normalize(normTarget);
}

function parseSearchHits(res: unknown, root: string): SearchHit[] {
	const raw = Array.isArray(res)
		? res
		: res && typeof res === "object"
			? ((res as { results?: unknown; hits?: unknown; matches?: unknown; files?: unknown }).results ??
				(res as { hits?: unknown }).hits ??
				(res as { matches?: unknown }).matches ??
				(res as { files?: unknown }).files ??
				[])
			: [];
	if (!Array.isArray(raw)) return [];
	const out: SearchHit[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item === "string") {
			const path = stripRootPrefix(item, root);
			if (path && !seen.has(path)) {
				seen.add(path);
				out.push({ path });
			}
			continue;
		}
		if (!item || typeof item !== "object") continue;
		const row = item as { path?: unknown; file?: unknown; snippet?: unknown; content?: unknown; line?: unknown };
		const rawPath = typeof row.path === "string" ? row.path : typeof row.file === "string" ? row.file : "";
		const path = stripRootPrefix(rawPath, root);
		if (!path || seen.has(path)) continue;
		seen.add(path);
		out.push({
			path,
			...(typeof row.snippet === "string"
				? { snippet: row.snippet }
				: typeof row.content === "string"
					? { snippet: row.content.slice(0, 120) }
					: {}),
			...(typeof row.line === "number" ? { line: row.line } : {}),
		});
	}
	return out;
}

export function FilePanel({ client, cwd, readOnly, hostKey, initialFile }: FilePanelProps): ReactNode {
	const focusedSessionId = useFocusedSessionId(client);
	const effectiveHostKey = hostTokenFor(client, hostKey);
	const bindingKey = `${effectiveHostKey}\0${focusedSessionId ?? ""}\0${cwd ?? ""}`;

	const [tree, setTree] = useState<TreeNode[] | null>(null);
	const [rootPath, setRootPath] = useState<string>("");
	const [error, setError] = useState<string | null>(null);
	const [selected, setSelected] = useState<WorkspaceEntry | null>(null);
	const [preview, setPreview] = useState<FilePreviewResult | null>(null);
	const previewRef = useRef<FilePreviewResult | null>(null);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [renameValue, setRenameValue] = useState("");
	const [newFileName, setNewFileName] = useState("");
	const [busy, setBusy] = useState(false);
	const [pendingDelete, setPendingDelete] = useState<WorkspaceEntry | null>(null);
	const [showLineNumbers, setShowLineNumbers] = useState(false);
	const [markdownPreview, setMarkdownPreview] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
	const [searching, setSearching] = useState(false);
	const [searchFailed, setSearchFailed] = useState(false);
	const [searchRetryNonce, setSearchRetryNonce] = useState(0);

	const workspaceRoot = cwd ?? rootPath;
	const workspaceRootRef = useRef(workspaceRoot);
	workspaceRootRef.current = workspaceRoot;

	const bindingRef = useRef(bindingKey);
	const epochRef = useRef(0);
	const treeSeqRef = useRef(0);
	const readSeqRef = useRef(0);
	const searchSeqRef = useRef(0);

	const setPreviewOwned = useCallback((next: FilePreviewResult | null): void => {
		releaseFilePreview(previewRef.current);
		previewRef.current = next;
		setPreview(next);
	}, []);

	// Synchronously clear selection/preview and bump epoch on host/session/cwd switch.
	useEffect(() => {
		if (bindingRef.current === bindingKey) return;
		bindingRef.current = bindingKey;
		epochRef.current += 1;
		readSeqRef.current += 1;
		treeSeqRef.current += 1;
		searchSeqRef.current += 1;
		setSelected(null);
		setPreviewOwned(null);
		setTree(null);
		setRootPath("");
		setError(null);
		setRenaming(null);
		setRenameValue("");
		setPendingDelete(null);
		setSearchQuery("");
		setSearchHits(null);
		setSearching(false);
		setSearchFailed(false);
	}, [bindingKey, setPreviewOwned]);

	// The last preview owns an object URL until it is replaced or unmounted.
	useEffect(() => () => releaseFilePreview(previewRef.current), []);

	const treeRef = useRef<HTMLDivElement | null>(null);
	const flatRows = useMemo(() => flattenVisible(tree), [tree]);
	const treeWindow = useListWindow(treeRef, flatRows.length, 28);

	const load = useCallback(async (): Promise<void> => {
		const epoch = epochRef.current;
		const seq = ++treeSeqRef.current;
		const targetBinding = bindingRef.current;
		try {
			const res = await client.rpc<{ rootPath: string; truncated: boolean; entries: WorkspaceEntry[] }>(
				"workspace.tree",
				{ cwd: cwd ?? undefined, maxDepth: 5, perDirLimit: 300 },
			);
			if (epoch !== epochRef.current || seq !== treeSeqRef.current || targetBinding !== bindingRef.current) return;
			setRootPath(res.rootPath);
			setTree(buildTree(res.entries));
			setError(null);
		} catch (err) {
			if (epoch !== epochRef.current || seq !== treeSeqRef.current || targetBinding !== bindingRef.current) return;
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [client, cwd]);

	useEffect(() => {
		void load();
	}, [load]);

	const openFile = useCallback(
		async (entry: WorkspaceEntry): Promise<void> => {
			const epoch = epochRef.current;
			const targetBinding = bindingRef.current;
			const seq = ++readSeqRef.current;
			const targetRoot = cwd ?? workspaceRootRef.current ?? null;
			setSelected(entry);
			setMarkdownPreview(false);
			setPreviewOwned(null);
			const result = await readFilePreview(client, entry, { cwd: targetRoot || null });
			// Reject late previews across both rapid clicks and host/session/cwd switches.
			if (epoch !== epochRef.current || seq !== readSeqRef.current || targetBinding !== bindingRef.current) {
				releaseFilePreview(result);
				return;
			}
			setPreviewOwned(result);
		},
		[client, cwd, setPreviewOwned],
	);

	// Open an externally requested file (initialFile prop or `musepi-open-file` window event).
	const openPathRef = useRef(openFile);
	openPathRef.current = openFile;
	useEffect(() => {
		if (!initialFile?.trim()) return;
		const rel = stripRootPrefix(initialFile.trim(), workspaceRootRef.current);
		if (!rel) return;
		void openPathRef.current({ path: rel, name: basenameOf(rel), isDir: false, size: 0, mtime: 0, depth: 1 });
	}, [initialFile]);

	useEffect(() => {
		const onOpen = (event: Event): void => {
			const detail = (event as CustomEvent<{ path?: unknown }>).detail;
			const rawPath = typeof detail?.path === "string" ? detail.path.trim() : "";
			if (!rawPath) return;
			const rel = stripRootPrefix(rawPath, workspaceRootRef.current);
			if (!rel) return;
			void openPathRef.current({ path: rel, name: basenameOf(rel), isDir: false, size: 0, mtime: 0, depth: 1 });
		};
		window.addEventListener("musepi-open-file", onOpen);
		return () => window.removeEventListener("musepi-open-file", onOpen);
	}, []);

	// Debounced quick file search via `index.search`.
	useEffect(() => {
		const query = searchQuery.trim();
		if (!query) {
			searchSeqRef.current += 1;
			setSearchHits(null);
			setSearching(false);
			setSearchFailed(false);
			return;
		}
		const epoch = epochRef.current;
		const targetBinding = bindingRef.current;
		const seq = ++searchSeqRef.current;
		setSearching(true);
		setSearchFailed(false);
		const timer = setTimeout(() => {
			void client
				.rpc<unknown>("index.search", { query, limit: 25 })
				.then(res => {
					if (epoch !== epochRef.current || seq !== searchSeqRef.current || targetBinding !== bindingRef.current) {
						return;
					}
					setSearchHits(parseSearchHits(res, workspaceRootRef.current));
					setSearchFailed(false);
				})
				.catch(() => {
					if (epoch !== epochRef.current || seq !== searchSeqRef.current || targetBinding !== bindingRef.current) {
						return;
					}
					setSearchHits([]);
					setSearchFailed(true);
				})
				.finally(() => {
					if (epoch === epochRef.current && seq === searchSeqRef.current && targetBinding === bindingRef.current) {
						setSearching(false);
					}
				});
		}, 180);
		return () => clearTimeout(timer);
	}, [client, searchQuery, searchRetryNonce]);

	const del = useCallback((entry: WorkspaceEntry): void => {
		setPendingDelete(entry);
	}, []);

	const confirmDelete = useCallback(async (): Promise<void> => {
		if (!pendingDelete) return;
		const epoch = epochRef.current;
		const targetBinding = bindingRef.current;
		const targetRoot = workspaceRoot;
		const targetPath = pendingDelete.path;
		setBusy(true);
		try {
			await client.rpc("fs.delete", { cwd: targetRoot, path: targetPath });
			if (epoch !== epochRef.current || targetBinding !== bindingRef.current) return;
			await load();
			if (epoch !== epochRef.current || targetBinding !== bindingRef.current) return;
			if (selected?.path === targetPath) {
				readSeqRef.current += 1;
				setSelected(null);
				setPreviewOwned(null);
			}
		} catch (err) {
			if (epoch !== epochRef.current || targetBinding !== bindingRef.current) return;
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			if (epoch === epochRef.current && targetBinding === bindingRef.current) setBusy(false);
			setPendingDelete(null);
		}
	}, [client, load, pendingDelete, selected, setPreviewOwned, workspaceRoot]);

	const doRename = useCallback(async (): Promise<void> => {
		if (!renaming || !renameValue.trim()) return;
		const epoch = epochRef.current;
		const targetBinding = bindingRef.current;
		const targetRoot = workspaceRoot;
		setBusy(true);
		try {
			await client.rpc("fs.rename", {
				cwd: targetRoot,
				from: renaming,
				to: joinPath(dirOf(renaming), renameValue.trim()),
			});
			if (epoch !== epochRef.current || targetBinding !== bindingRef.current) return;
			setRenaming(null);
			await load();
		} catch (err) {
			if (epoch !== epochRef.current || targetBinding !== bindingRef.current) return;
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			if (epoch === epochRef.current && targetBinding === bindingRef.current) setBusy(false);
		}
	}, [client, load, renaming, renameValue, workspaceRoot]);

	const createFile = useCallback(async (): Promise<void> => {
		if (!newFileName.trim()) return;
		const epoch = epochRef.current;
		const targetBinding = bindingRef.current;
		const targetRoot = workspaceRoot;
		setBusy(true);
		try {
			const dir = selected ? dirOf(selected.path) : "";
			await client.rpc("fs.write", {
				cwd: targetRoot,
				path: joinPath(dir, newFileName.trim()),
				content: "",
			});
			if (epoch !== epochRef.current || targetBinding !== bindingRef.current) return;
			setNewFileName("");
			await load();
		} catch (err) {
			if (epoch !== epochRef.current || targetBinding !== bindingRef.current) return;
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			if (epoch === epochRef.current && targetBinding === bindingRef.current) setBusy(false);
		}
	}, [client, load, newFileName, selected, workspaceRoot]);

	const showMdToggle = selected !== null && isMarkdownPath(selected.path) && preview?.kind === "text";

	return (
		<div className="sh-files" data-file-host-key={effectiveHostKey}>
			<div className="sh-panel-head">
				<h2 className="sh-panel-title">{t("settings.files")}</h2>
				<span className="sh-panel-muted sh-files-root" title={rootPath || cwd || ""}>
					{rootPath || cwd || ""}
				</span>
			</div>
			<div style={{ padding: "0 10px 8px" }}>
				<SearchField
					size="touch"
					value={searchQuery}
					onChange={setSearchQuery}
					placeholder={t("tools.filesSearchPlaceholder")}
					ariaLabel={t("tools.filesSearchPlaceholder")}
					trailing={
						searchQuery.length > 0 ? (
							<button
								type="button"
								className="sh-find-clear"
								onClick={() => setSearchQuery("")}
								aria-label={t("settings.clear")}
							>
								<X size={13} />
							</button>
						) : null
					}
				/>
			</div>
			{error !== null && (
				<div className="sh-panel-state">
					<p className="sh-panel-error">{error}</p>
					<button type="button" className="sh-btn" onClick={() => void load()}>
						{t("settings.retry")}
					</button>
				</div>
			)}
			<div className="sh-files-body" data-selected={selected !== null ? "true" : undefined}>
				<div className="sh-files-tree" ref={treeRef}>
					{searchQuery.trim() !== "" ? (
						searching ? (
							<p className="sh-panel-state">{t("settings.loading2")}</p>
						) : searchFailed ? (
							<div className="sh-panel-state">
								<p className="sh-panel-error">{t("peer.fileSearchFailed")}</p>
								<button type="button" className="sh-btn" onClick={() => setSearchRetryNonce(n => n + 1)}>
									{t("settings.retry")}
								</button>
							</div>
						) : (searchHits?.length ?? 0) === 0 ? (
							<p className="sh-panel-state">{t("tools.composerNoMatches")}</p>
						) : (
							<ul className="sh-tree" data-file-search-results="">
								{(searchHits ?? []).map(hit => (
									<li key={hit.path} className="sh-tree-row" style={{ paddingLeft: 10 }}>
										<span className="sh-tree-file-icon" aria-hidden>
											<FileText size={14} />
										</span>
										<button
											type="button"
											className={`sh-tree-name${selected?.path === hit.path ? " sh-tree-name--selected" : ""}`}
											onClick={() =>
												void openFile({
													path: hit.path,
													name: basenameOf(hit.path),
													isDir: false,
													size: 0,
													mtime: 0,
													depth: 1,
												})
											}
										>
											<span title={hit.path}>
												{hit.path}
												{hit.line !== undefined ? `:${hit.line}` : ""}
											</span>
										</button>
									</li>
								))}
							</ul>
						)
					) : tree === null ? (
						<p className="sh-panel-state">{t("settings.loading2")}</p>
					) : flatRows.length === 0 ? (
						<p className="sh-panel-state">{t("peer.noFilesYet")}</p>
					) : (
						<ul className="sh-tree">
							{treeWindow.padTop > 0 && <li aria-hidden style={{ height: treeWindow.padTop }} />}
							{flatRows.slice(treeWindow.start, treeWindow.end).map(({ node, depth }) => (
								<TreeRow
									key={node.path}
									node={node}
									depth={depth}
									selected={selected?.path === node.path}
									onToggle={(n: TreeNode) => setTree(current => setExpanded(current, n.path))}
									onOpen={openFile}
									readOnly={readOnly}
									busy={busy}
									renaming={renaming === node.path}
									renameValue={renameValue}
									onRenameValue={setRenameValue}
									onRenameStart={(n: TreeNode) => {
										setRenaming(n.path);
										setRenameValue(n.name);
									}}
									onRenameCancel={() => setRenaming(null)}
									onRenameCommit={() => void doRename()}
									onDelete={del}
								/>
							))}
							{treeWindow.padBottom > 0 && <li aria-hidden style={{ height: treeWindow.padBottom }} />}
						</ul>
					)}
				</div>
				<div className="sh-files-preview">
					{selected === null ? (
						<p className="sh-panel-muted">{t("peer.selectFilePreview")}</p>
					) : preview === null ? (
						<p className="sh-panel-state">{t("settings.loading2")}</p>
					) : (
						<>
							<div className="sh-files-preview-head">
								<button
									type="button"
									className="sh-files-back"
									aria-label={t("settings.files")}
									onClick={() => {
										readSeqRef.current += 1;
										setSelected(null);
										setPreviewOwned(null);
									}}
								>
									<ChevronLeft size={16} aria-hidden />
								</button>
								<span className="sh-files-preview-name">{selected.name}</span>
								{preview.kind === "text" && (
									<div style={{ display: "inline-flex", alignItems: "center", gap: 4, marginLeft: "auto" }}>
										{!markdownPreview && (
											<button
												type="button"
												className="sh-btn-icon"
												aria-pressed={showLineNumbers}
												title={t("settings.showLineNumbers")}
												aria-label={t("settings.showLineNumbers")}
												onClick={() => setShowLineNumbers(v => !v)}
											>
												<Hash size={13} aria-hidden />
											</button>
										)}
										{showMdToggle && (
											<button
												type="button"
												className="sh-btn"
												data-md-preview-toggle=""
												aria-pressed={markdownPreview}
												style={{ minHeight: 28, padding: "0 8px", fontSize: 12 }}
												onClick={() => setMarkdownPreview(v => !v)}
											>
												<Eye size={12} aria-hidden />
												<span>
													{markdownPreview ? t("tools.filesRawSource") : t("tools.filesMarkdownPreview")}
												</span>
											</button>
										)}
									</div>
								)}
								{preview.kind !== "error" && (
									<span className="sh-panel-muted">{`${preview.size} B · ${preview.mime || "—"}`}</span>
								)}
							</div>
							<FilePreviewBody
								preview={preview}
								showLineNumbers={showLineNumbers}
								markdownPreview={markdownPreview}
								basePath={workspaceRoot || undefined}
							/>
						</>
					)}
				</div>
			</div>
			{!readOnly && (
				<div className="sh-files-actions">
					<input
						className="sh-input"
						placeholder={t("peer.newFileName")}
						value={newFileName}
						onChange={e => setNewFileName(e.target.value)}
					/>
					<button type="button" className="sh-btn" disabled={busy} onClick={() => void createFile()}>
						{t("peer.createFile")}
					</button>
				</div>
			)}
			<ConfirmDialog
				open={pendingDelete !== null}
				title={pendingDelete ? t("peer.deleteFileWithName.info", { name: pendingDelete.name }) : ""}
				confirmLabel={t("settings.delete")}
				busy={busy}
				destructive
				onConfirm={() => void confirmDelete()}
				onClose={() => setPendingDelete(null)}
			/>
		</div>
	);
}

function TreeRow({
	node,
	depth,
	selected,
	onToggle,
	onOpen,
	readOnly,
	busy,
	renaming,
	renameValue,
	onRenameValue,
	onRenameStart,
	onRenameCancel,
	onRenameCommit,
	onDelete,
}: {
	node: TreeNode;
	depth: number;
	selected: boolean;
	onToggle(node: TreeNode): void;
	onOpen(node: TreeNode): void;
	readOnly: boolean;
	busy: boolean;
	renaming: boolean;
	renameValue: string;
	onRenameValue(v: string): void;
	onRenameStart(node: TreeNode): void;
	onRenameCancel(): void;
	onRenameCommit(): void;
	onDelete(node: TreeNode): void;
}): ReactNode {
	return (
		<li className="sh-tree-row" style={{ paddingLeft: `${8 + depth * 14}px` }}>
			{node.isDir ? (
				<button
					type="button"
					className={`sh-tree-toggle${node.expanded ? " sh-tree-toggle--open" : ""}`}
					onClick={() => onToggle(node)}
					aria-expanded={node.expanded}
				>
					<ChevronRight size={14} aria-hidden />
				</button>
			) : (
				<span className="sh-tree-file-icon" aria-hidden>
					<FileText size={14} />
				</span>
			)}
			{renaming ? (
				<input
					className="sh-input sh-tree-rename"
					value={renameValue}
					autoFocus
					onChange={e => onRenameValue(e.target.value)}
					onKeyDown={e => {
						if (e.key === "Enter") onRenameCommit();
						else if (e.key === "Escape") onRenameCancel();
					}}
					onBlur={onRenameCommit}
				/>
			) : (
				<button
					type="button"
					className={`sh-tree-name${selected ? " sh-tree-name--selected" : ""}`}
					title={node.path}
					onClick={() => (node.isDir ? onToggle(node) : onOpen(node))}
				>
					{node.name}
				</button>
			)}
			{!readOnly && !renaming && (
				<span className="sh-tree-ops">
					<button
						type="button"
						className="sh-btn-icon sh-tree-op"
						title={t("settings.rename")}
						disabled={busy}
						onClick={e => {
							e.stopPropagation();
							onRenameStart(node);
						}}
					>
						✎
					</button>
					<button
						type="button"
						className="sh-btn-icon sh-tree-op sh-tree-op--danger"
						title={t("settings.delete")}
						disabled={busy}
						onClick={e => {
							e.stopPropagation();
							onDelete(node);
						}}
					>
						✕
					</button>
				</span>
			)}
		</li>
	);
}

function flattenVisible(nodes: TreeNode[] | null, depth = 0): Array<{ node: TreeNode; depth: number }> {
	if (nodes === null) return [];
	const out: Array<{ node: TreeNode; depth: number }> = [];
	for (const node of nodes) {
		out.push({ node, depth });
		if (node.children !== null && node.expanded) out.push(...flattenVisible(node.children, depth + 1));
	}
	return out;
}

function buildTree(entries: WorkspaceEntry[]): TreeNode[] {
	const nodes = new Map<string, TreeNode>();
	const top: TreeNode[] = [];
	for (const entry of entries) {
		const full = normalize(entry.path);
		const node: TreeNode = { ...entry, path: full, children: entry.isDir ? [] : null, expanded: false };
		nodes.set(full, node);
		const dir = dirOf(full);
		const parent = dir === "" ? null : nodes.get(dir);
		if (parent?.children) parent.children.push(node);
		else top.push(node);
	}
	return top;
}

function setExpanded(nodes: TreeNode[] | null, path: string): TreeNode[] | null {
	if (nodes === null) return nodes;
	return nodes.map(node => {
		if (node.path === path) return { ...node, expanded: !node.expanded };
		if (node.children !== null) {
			const next = setExpanded(node.children, path);
			if (next !== node.children) return { ...node, children: next };
		}
		return node;
	});
}

/** Workspace-relative tree key. Handles both `/` and Windows `\` separators. */
function normalize(p: string): string {
	return p.replace(/\\/g, "/").split("/").filter(Boolean).join("/");
}

function dirOf(p: string): string {
	const parts = normalize(p).split("/").filter(Boolean);
	parts.pop();
	return parts.join("/");
}

function joinPath(dir: string, name: string): string {
	const normalizedName = name.replace(/\\/g, "/");
	if (normalizedName.startsWith("/") || /^[A-Za-z]:\//.test(normalizedName)) return normalize(normalizedName);
	return normalize(dir ? `${dir}/${normalizedName}` : normalizedName);
}
