import { useDeepScrollShadow } from "@musepi/client-ui-primitives/client";
import { ChevronDown, FolderGit2, Minus, Plug, Plus, RefreshCw, StickyNote, Terminal, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../i18n/index.js";
import { pushActionToast } from "../../lib/action-toast";
import type { SessionClient } from "../../lib/client";
import { readFilePreview, releaseFilePreview } from "../../lib/file-preview";
import { invalidateGitStatus } from "../../lib/git-status-cache";
import { useListWindow } from "../../lib/use-list-window";
import { ConfirmDialog } from "../shell/ConfirmDialog";
import { FilePanel } from "./FilePanel";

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
 * Workspace panel: one entry, five live tabs — changes / files / terminal /
 * notes / MCP. Visited tabs stay mounted (hidden via CSS) so switching between
 * Chat and Inspector or across tabs preserves scroll, expanded diffs,
 * terminal buffers, and file previews.
 */

export type WorkspaceTab = "changes" | "files" | "terminal" | "notes" | "mcp";

const TABS: ReadonlyArray<{ id: WorkspaceTab; label: string }> = [
	{ id: "changes", label: t("tools.changes") },
	{ id: "files", label: t("settings.files") },
	{ id: "terminal", label: t("settings.terminal") },
	{ id: "notes", label: t("tools.notes") },
	{ id: "mcp", label: t("settings.mcp") },
];

interface GitStatusFile {
	path: string;
	status: string;
}

interface GitStatus {
	root?: string;
	branch?: string | null;
	ahead?: number;
	behind?: number;
	staged?: GitStatusFile[];
	unstaged?: GitStatusFile[];
	untracked?: GitStatusFile[];
	added?: number;
	deleted?: number;
	error?: string;
}

interface GitDiff {
	staged?: string;
	unstaged?: string;
	error?: string;
}

interface DiffLine {
	kind: "hunk" | "add" | "del" | "ctx" | "meta";
	oldNum: string;
	newNum: string;
	text: string;
}

export function parseUnifiedDiff(raw: string): DiffLine[] {
	const lines: DiffLine[] = [];
	let oldLine = 0;
	let newLine = 0;
	for (const line of raw.split(/\r?\n/)) {
		if (line.startsWith("@@")) {
			const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
			if (match) {
				oldLine = Number.parseInt(match[1] ?? "0", 10);
				newLine = Number.parseInt(match[2] ?? "0", 10);
			}
			lines.push({ kind: "hunk", oldNum: "", newNum: "", text: line });
			continue;
		}
		if (
			line.startsWith("diff --git ") ||
			line.startsWith("index ") ||
			line.startsWith("--- ") ||
			line.startsWith("+++ ") ||
			line.startsWith("new file mode") ||
			line.startsWith("deleted file mode")
		) {
			lines.push({ kind: "meta", oldNum: "", newNum: "", text: line });
			continue;
		}
		if (line.startsWith("+")) {
			lines.push({ kind: "add", oldNum: "", newNum: String(newLine++), text: line.slice(1) });
			continue;
		}
		if (line.startsWith("-")) {
			lines.push({ kind: "del", oldNum: String(oldLine++), newNum: "", text: line.slice(1) });
			continue;
		}
		const text = line.startsWith(" ") ? line.slice(1) : line;
		lines.push({
			kind: "ctx",
			oldNum: oldLine > 0 ? String(oldLine++) : "",
			newNum: newLine > 0 ? String(newLine++) : "",
			text,
		});
	}
	return lines;
}

export function WorkspacePanel({
	client,
	cwd,
	readOnly,
	initialTab,
	tabs,
	initialFile,
}: {
	client: SessionClient;
	cwd: string | null;
	readOnly: boolean;
	/** Optional initial/synced tab id (defaults to the first visible tab). */
	initialTab?: WorkspaceTab;
	/** Optional subset/order of tabs to expose (defaults to all 5 tabs). */
	tabs?: readonly WorkspaceTab[];
	/** Optional initial file path forwarded to the Files tab. */
	initialFile?: string | null;
}): ReactNode {
	const visibleTabs = useMemo(() => {
		if (!tabs || tabs.length === 0) return TABS;
		const byId = new Map(TABS.map(item => [item.id, item] as const));
		return tabs.map(id => byId.get(id)).filter((item): item is (typeof TABS)[number] => item !== undefined);
	}, [tabs]);
	const resolveDefault = (requested?: WorkspaceTab): WorkspaceTab =>
		requested && visibleTabs.some(item => item.id === requested) ? requested : (visibleTabs[0]?.id ?? "changes");
	const [tab, setTab] = useState<WorkspaceTab>(() => resolveDefault(initialTab));
	const [visited, setVisited] = useState<Set<WorkspaceTab>>(() => new Set([resolveDefault(initialTab)]));

	useEffect(() => {
		if (initialTab && visibleTabs.some(item => item.id === initialTab)) {
			setTab(initialTab);
			setVisited(prev => (prev.has(initialTab) ? prev : new Set([...prev, initialTab])));
			return;
		}
		setTab(current => {
			const next = visibleTabs.some(item => item.id === current) ? current : (visibleTabs[0]?.id ?? "changes");
			setVisited(prev => (prev.has(next) ? prev : new Set([...prev, next])));
			return next;
		});
	}, [initialTab, visibleTabs]);

	const selectTab = (next: WorkspaceTab): void => {
		setTab(next);
		setVisited(prev => (prev.has(next) ? prev : new Set([...prev, next])));
	};

	const rootRef = useRef<HTMLDivElement | null>(null);
	useDeepScrollShadow(rootRef, ".sh-wspanel-tabs, .sh-changes-diff");

	const panelWrapStyle = (id: WorkspaceTab) => ({
		display: tab === id ? "flex" : "none",
		flex: "1 1 auto",
		minHeight: 0,
		flexDirection: "column" as const,
	});

	return (
		<div ref={rootRef} className="sh-wspanel">
			{visibleTabs.length > 1 && (
				<div className="sh-wspanel-tabs" role="tablist" aria-label={t("tools.workspace")}>
					{visibleTabs.map(item => (
						<button
							key={item.id}
							type="button"
							role="tab"
							aria-selected={tab === item.id}
							className={`sh-wspanel-tab${tab === item.id ? " sh-wspanel-tab--on" : ""}`}
							onClick={() => selectTab(item.id)}
						>
							{item.label}
						</button>
					))}
				</div>
			)}
			<div className="sh-wspanel-body">
				{visited.has("changes") && (
					<div hidden={tab !== "changes"} style={panelWrapStyle("changes")} data-ws-panel="changes">
						<ChangesTab client={client} cwd={cwd} readOnly={readOnly} />
					</div>
				)}
				{visited.has("files") && (
					<div hidden={tab !== "files"} style={panelWrapStyle("files")} data-ws-panel="files">
						<FilePanel client={client} cwd={cwd} readOnly={readOnly} initialFile={initialFile} />
					</div>
				)}
				{visited.has("terminal") && (
					<div hidden={tab !== "terminal"} style={panelWrapStyle("terminal")} data-ws-panel="terminal">
						<TerminalTab client={client} cwd={cwd} readOnly={readOnly} />
					</div>
				)}
				{visited.has("notes") && (
					<div hidden={tab !== "notes"} style={panelWrapStyle("notes")} data-ws-panel="notes">
						<NotesTab client={client} cwd={cwd} readOnly={readOnly} />
					</div>
				)}
				{visited.has("mcp") && (
					<div hidden={tab !== "mcp"} style={panelWrapStyle("mcp")} data-ws-panel="mcp">
						<McpTab client={client} />
					</div>
				)}
			</div>
		</div>
	);
}

/** Colored unified diff block with old/new line numbers and +/- gutters. */
function UnifiedDiffView({ diff }: { diff: string }): ReactNode {
	const lines = useMemo(() => parseUnifiedDiff(diff), [diff]);
	return (
		<div
			className="sh-changes-diff"
			data-unified-diff="true"
			style={{
				overflowX: "auto",
				overflowY: "visible",
				fontFamily: "var(--font-mono, monospace)",
				fontSize: 12,
				lineHeight: 1.45,
			}}
		>
			{lines.map((line, idx) => {
				const bg =
					line.kind === "add"
						? "color-mix(in oklab, var(--ok) 15%, transparent)"
						: line.kind === "del"
							? "color-mix(in oklab, var(--color-danger) 15%, transparent)"
							: line.kind === "hunk"
								? "var(--bg-inset)"
								: "transparent";
				const fg =
					line.kind === "add"
						? "var(--ok)"
						: line.kind === "del"
							? "var(--color-danger)"
							: line.kind === "hunk" || line.kind === "meta"
								? "var(--fg-muted)"
								: "var(--fg)";
				const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
				return (
					<div
						key={idx}
						data-diff-kind={line.kind}
						style={{
							display: "flex",
							alignItems: "baseline",
							background: bg,
							color: fg,
							padding: "0 8px",
							minWidth: "max-content",
						}}
					>
						<span
							aria-hidden="true"
							style={{
								width: "3.5ch",
								flexShrink: 0,
								textAlign: "right",
								opacity: 0.45,
								paddingRight: 6,
								fontVariantNumeric: "tabular-nums",
								userSelect: "none",
							}}
						>
							{line.oldNum}
						</span>
						<span
							aria-hidden="true"
							style={{
								width: "3.5ch",
								flexShrink: 0,
								textAlign: "right",
								opacity: 0.45,
								paddingRight: 6,
								fontVariantNumeric: "tabular-nums",
								userSelect: "none",
							}}
						>
							{line.newNum}
						</span>
						<span
							aria-hidden="true"
							style={{ width: "1.5ch", flexShrink: 0, userSelect: "none", fontWeight: 600 }}
						>
							{marker}
						</span>
						<span style={{ whiteSpace: "pre" }}>{line.text.length > 0 ? line.text : " "}</span>
					</div>
				);
			})}
		</div>
	);
}

/** Working-tree changes: colored unified diff, untracked preview, stage/unstage/commit. */
function ChangesTab({
	client,
	cwd,
	readOnly,
}: {
	client: SessionClient;
	cwd: string | null;
	readOnly: boolean;
}): ReactNode {
	const [state, setState] = useState<GitStatus | null>(null);
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [openKey, setOpenKey] = useState<string | null>(null);
	const [diff, setDiff] = useState<string | null>(null);
	const [untrackedPreview, setUntrackedPreview] = useState<string | null>(null);
	const [diffErr, setDiffErr] = useState(false);
	const [commitMessage, setCommitMessage] = useState("");
	const loadGen = useRef(0);
	const diffGen = useRef(0);
	const listRef = useRef<HTMLDivElement | null>(null);

	const load = useCallback((): void => {
		const gen = ++loadGen.current;
		setLoading(true);
		setFailed(false);
		client
			.rpc<GitStatus>("git.status", { cwd, numstat: true })
			.then(res => {
				if (gen !== loadGen.current) return;
				setState(res?.error ? null : res);
				if (!res || res.error) setFailed(true);
			})
			.catch(() => {
				if (gen !== loadGen.current) return;
				setFailed(true);
				setState(null);
			})
			.finally(() => {
				if (gen !== loadGen.current) return;
				setLoading(false);
			});
	}, [client, cwd]);

	useEffect(() => {
		setOpenKey(null);
		setDiff(null);
		setUntrackedPreview(null);
		load();
		return () => {
			loadGen.current += 1;
			diffGen.current += 1;
		};
	}, [load]);

	const runGitMutation = async (
		method: "git.stage" | "git.unstage" | "git.commit",
		params: Record<string, unknown>,
		onSuccess?: () => void,
	): Promise<void> => {
		if (readOnly || busy) return;
		setBusy(true);
		try {
			const res = await client.rpc<{ ok?: boolean; error?: string }>(method, { cwd, ...params });
			if (res?.error) {
				pushActionToast({ kind: "error", message: res.error });
				return;
			}
			invalidateGitStatus(cwd ?? undefined);
			onSuccess?.();
			load();
		} catch (err) {
			pushActionToast({
				kind: "error",
				message: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setBusy(false);
		}
	};

	const toggleFile = (groupKind: "staged" | "unstaged" | "untracked", path: string): void => {
		const key = `${groupKind}:${path}`;
		if (openKey === key) {
			setOpenKey(null);
			setDiff(null);
			setUntrackedPreview(null);
			return;
		}
		const gen = ++diffGen.current;
		setOpenKey(key);
		setDiff(null);
		setUntrackedPreview(null);
		setDiffErr(false);

		if (groupKind === "untracked") {
			void client
				.rpc<{ content?: unknown }>("fs.read", { cwd, path })
				.then(async res => {
					if (gen !== diffGen.current) return;
					if (typeof res?.content === "string") {
						setUntrackedPreview(res.content);
						return;
					}
					const fallback = await readFilePreview(
						client,
						{ path, name: path.split(/[\\/]/).pop() ?? path },
						{ cwd },
					);
					if (gen !== diffGen.current) {
						releaseFilePreview(fallback);
						return;
					}
					if (fallback.kind === "text") {
						setUntrackedPreview(fallback.text);
					} else {
						setDiffErr(true);
					}
					releaseFilePreview(fallback);
				})
				.catch(() => {
					if (gen !== diffGen.current) return;
					setDiffErr(true);
				});
			return;
		}

		client
			.rpc<GitDiff>("git.diff", { cwd, path })
			.then(res => {
				if (gen !== diffGen.current) return;
				const text =
					(groupKind === "staged" ? res.staged : res.unstaged)?.trim() ||
					[res.staged, res.unstaged].filter(Boolean).join("\n").trim();
				setDiff(text.length > 0 ? text : null);
				if (!text) setDiffErr(true);
			})
			.catch(() => {
				if (gen !== diffGen.current) return;
				setDiffErr(true);
			});
	};

	const stagedRows = state?.staged ?? [];
	const unstagedRows = state?.unstaged ?? [];
	const untrackedRows = state?.untracked ?? [];
	const total = stagedRows.length + unstagedRows.length + untrackedRows.length;
	const unstagedAndUntracked = [...unstagedRows.map(r => r.path), ...untrackedRows.map(r => r.path)];

	const flatChanges = useMemo(() => {
		const groups: Array<{
			kind: "staged" | "unstaged" | "untracked";
			title: string;
			rows: GitStatusFile[];
		}> = [
			{ kind: "staged", title: t("general.staged"), rows: stagedRows },
			{ kind: "unstaged", title: t("general.unstaged"), rows: unstagedRows },
			{ kind: "untracked", title: t("general.untracked"), rows: untrackedRows },
		];
		const items: Array<
			| { kind: "header"; groupKind: "staged" | "unstaged" | "untracked"; title: string }
			| { kind: "file"; groupKind: "staged" | "unstaged" | "untracked"; row: GitStatusFile }
		> = [];
		for (const group of groups) {
			if (group.rows.length === 0) continue;
			items.push({ kind: "header", groupKind: group.kind, title: group.title });
			for (const row of group.rows) items.push({ kind: "file", groupKind: group.kind, row });
		}
		return items;
	}, [stagedRows, unstagedRows, untrackedRows]);
	const changeWindow = useListWindow(listRef, flatChanges.length, 32);
	const useWindow = openKey === null;
	const visibleChanges = useWindow ? flatChanges.slice(changeWindow.start, changeWindow.end) : flatChanges;
	const padTop = useWindow ? changeWindow.padTop : 0;
	const padBottom = useWindow ? changeWindow.padBottom : 0;

	if (failed) {
		return (
			<div className="sh-wspanel-guide">
				<FolderGit2 size={22} aria-hidden />
				<p>{t("settings.diffUnavailable")}</p>
				<p className="sh-wspanel-guide-sub">{t("settings.needsHostChannel")}</p>
			</div>
		);
	}

	return (
		<div className="sh-changes" style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: "1 1 auto" }}>
			<div className="sh-changes-head">
				<span className="sh-changes-branch" data-git-branch="">
					{state?.branch ?? "…"}
					{typeof state?.ahead === "number" && state.ahead > 0 ? ` ↑${state.ahead}` : ""}
					{typeof state?.behind === "number" && state.behind > 0 ? ` ↓${state.behind}` : ""}
				</span>
				{typeof state?.added === "number" && (
					<span className="sh-changes-numstat">
						<span className="sh-diff-add">+{state.added}</span>
						<span className="sh-diff-del">−{state.deleted ?? 0}</span>
					</span>
				)}
				<button type="button" className="sh-changes-reload" onClick={load} title={t("settings.refresh")}>
					<RefreshCw size={13} className={loading ? "sh-ws-spin" : undefined} />
				</button>
			</div>
			{!readOnly && total > 0 && (
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 6,
						padding: "6px 10px 8px",
						borderBottom: "1px solid var(--border)",
					}}
				>
					<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
						{unstagedAndUntracked.length > 0 && (
							<button
								type="button"
								className="sh-btn"
								data-git-stage-all=""
								disabled={busy}
								onClick={() => void runGitMutation("git.stage", { paths: unstagedAndUntracked })}
							>
								<Plus size={12} aria-hidden />
								<span>{t("general.stage")}</span>
							</button>
						)}
						{stagedRows.length > 0 && (
							<button
								type="button"
								className="sh-btn"
								data-git-unstage-all=""
								disabled={busy}
								onClick={() => void runGitMutation("git.unstage", { paths: stagedRows.map(r => r.path) })}
							>
								<Minus size={12} aria-hidden />
								<span>{t("general.unstage")}</span>
							</button>
						)}
					</div>
					{stagedRows.length > 0 && (
						<div style={{ display: "flex", gap: 6 }}>
							<input
								type="text"
								className="sh-input"
								data-git-commit-input=""
								value={commitMessage}
								disabled={busy}
								placeholder={t("general.commitMessage")}
								aria-label={t("general.commitMessage")}
								onChange={event => setCommitMessage(event.target.value)}
								onKeyDown={event => {
									if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && commitMessage.trim()) {
										void runGitMutation("git.commit", { message: commitMessage.trim() }, () => {
											setCommitMessage("");
											pushActionToast({ kind: "success", message: t("tools.gitCommitSuccess") });
										});
									}
								}}
								style={{ flex: 1, minWidth: 0 }}
							/>
							<button
								type="button"
								className="sh-btn sh-btn-primary"
								data-git-commit-btn=""
								disabled={busy || !commitMessage.trim()}
								onClick={() =>
									void runGitMutation("git.commit", { message: commitMessage.trim() }, () => {
										setCommitMessage("");
										pushActionToast({ kind: "success", message: t("tools.gitCommitSuccess") });
									})
								}
							>
								{busy ? t("general.committing") : t("general.commit")}
							</button>
						</div>
					)}
				</div>
			)}
			{!loading && total === 0 && <p className="sh-changes-empty">{t("settings.noPendingChanges")}</p>}
			<div
				ref={listRef}
				className="sh-changes-list"
				style={{ overflowY: "auto", overflowX: "clip", flex: "1 1 auto", minHeight: 0 }}
			>
				{padTop > 0 && <div aria-hidden style={{ height: padTop }} />}
				{visibleChanges.map(item => {
					if (item.kind === "header") {
						return (
							<p key={`h:${item.groupKind}`} className="sh-changes-group-title">
								{item.title}
							</p>
						);
					}
					const row = item.row;
					const key = `${item.groupKind}:${row.path}`;
					const isOpen = openKey === key;
					return (
						<div key={key} className="sh-changes-item" data-git-file={row.path}>
							<div style={{ display: "flex", alignItems: "center", gap: 4 }}>
								<button
									type="button"
									className="sh-changes-file"
									style={{ flex: 1, minWidth: 0 }}
									onClick={() => toggleFile(item.groupKind, row.path)}
									aria-expanded={isOpen}
								>
									<span className={`sh-changes-x sh-changes-x--${row.status[0] ?? "m"}`}>{row.status}</span>
									<span className="sh-changes-path">{row.path}</span>
									<ChevronDown size={13} className={`tr-chev${isOpen ? " tr-chev--open" : ""}`} aria-hidden />
								</button>
								{!readOnly && (
									<button
										type="button"
										className="sh-changes-reload"
										disabled={busy}
										title={item.groupKind === "staged" ? t("general.unstage") : t("general.stage")}
										aria-label={item.groupKind === "staged" ? t("general.unstage") : t("general.stage")}
										data-git-toggle-stage={row.path}
										onClick={() =>
											void runGitMutation(item.groupKind === "staged" ? "git.unstage" : "git.stage", {
												paths: [row.path],
											})
										}
									>
										{item.groupKind === "staged" ? <Minus size={13} /> : <Plus size={13} />}
									</button>
								)}
							</div>
							{isOpen &&
								(diffErr ? (
									<p className="sh-changes-differr">{t("settings.diffUnavailable")}</p>
								) : item.groupKind === "untracked" ? (
									untrackedPreview === null ? (
										<p className="sh-changes-differr">…</p>
									) : (
										<div data-untracked-preview="">
											<p className="sh-panel-muted" style={{ margin: "2px 8px", fontSize: 11 }}>
												{t("tools.gitUntrackedPreview")}
											</p>
											<pre className="sh-changes-diff">{untrackedPreview}</pre>
										</div>
									)
								) : diff === null ? (
									<p className="sh-changes-differr">…</p>
								) : (
									<UnifiedDiffView diff={diff} />
								))}
						</div>
					);
				})}
				{padBottom > 0 && <div aria-hidden style={{ height: padBottom }} />}
			</div>
		</div>
	);
}

interface HostTerminalSummary {
	id: string;
	title?: string;
	cwd?: string;
	state?: "running" | "exited";
	control?: "agent" | "user";
	origin?: "agent" | "user";
	exitCode?: number;
}

interface TerminalReadResult {
	id: string;
	data: string;
	state: "running" | "exited";
	control: "agent" | "user";
	origin: "agent" | "user";
	agentReleased: boolean;
	title: string;
	exitCode?: number;
}

const TERMINAL_QUICK_KEYS: ReadonlyArray<{ keycap: string; data: string }> = [
	{ keycap: "Ctrl+C", data: "\x03" },
	{ keycap: "Tab", data: "\t" },
	{ keycap: "Esc", data: "\x1b" },
	{ keycap: "↑", data: "\x1b[A" },
	{ keycap: "↓", data: "\x1b[B" },
];

/** Live terminal viewer/controller over daemon & Collab `terminal.*` RPCs. */
function TerminalTab({
	client,
	cwd,
	readOnly,
}: {
	client: SessionClient;
	cwd: string | null;
	readOnly: boolean;
}): ReactNode {
	const focusedSessionId = useFocusedSessionId(client);
	const [rows, setRows] = useState<HostTerminalSummary[] | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [output, setOutput] = useState<string>("");
	const [termState, setTermState] = useState<"running" | "exited">("running");
	const [control, setControl] = useState<"agent" | "user">("agent");
	const [cmdDraft, setCmdDraft] = useState("");
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [confirmHandBack, setConfirmHandBack] = useState(false);
	const loadGen = useRef(0);
	const readGen = useRef(0);
	const outputRef = useRef<HTMLPreElement | null>(null);

	const load = useCallback((): void => {
		const gen = ++loadGen.current;
		setLoading(true);
		setFailed(false);
		client
			.rpc<{ terminals?: HostTerminalSummary[] }>(
				"terminal.list",
				focusedSessionId ? { sessionId: focusedSessionId } : {},
			)
			.then(res => {
				if (gen !== loadGen.current) return;
				const list = Array.isArray(res?.terminals) ? res.terminals : [];
				setRows(list);
				setSelectedId(prev => (prev && list.some(item => item.id === prev) ? prev : (list[0]?.id ?? null)));
			})
			.catch(() => {
				if (gen !== loadGen.current) return;
				setFailed(true);
				setRows(null);
			})
			.finally(() => {
				if (gen !== loadGen.current) return;
				setLoading(false);
			});
	}, [client, focusedSessionId]);

	useEffect(() => {
		load();
		return () => {
			loadGen.current += 1;
		};
	}, [load]);

	const readSelected = useCallback(
		(id: string): void => {
			const gen = ++readGen.current;
			void client
				.rpc<TerminalReadResult>("terminal.read", { id, maxChars: 65_536 })
				.then(res => {
					if (gen !== readGen.current || !res) return;
					setOutput(res.data ?? "");
					setTermState(res.state ?? "running");
					setControl(res.control ?? "agent");
					requestAnimationFrame(() => {
						if (outputRef.current) {
							outputRef.current.scrollTop = outputRef.current.scrollHeight;
						}
					});
				})
				.catch(() => {
					// Keep last output across a transient read failure.
				});
		},
		[client],
	);

	// Attach, then refresh from live `terminal-event` frames. Attach already
	// replays the tail, so events trigger a coalesced `terminal.read` rather
	// than appending chunks (which would duplicate). Older hosts that never
	// push events still refresh on the safety poll.
	useEffect(() => {
		if (!selectedId) {
			setOutput("");
			return;
		}
		let alive = true;
		let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
		void client.rpc("terminal.attach", { id: selectedId }).catch(() => {});
		readSelected(selectedId);
		const scheduleRead = (): void => {
			if (!alive || coalesceTimer !== null) return;
			coalesceTimer = setTimeout(() => {
				coalesceTimer = null;
				if (!alive || document.visibilityState !== "visible") return;
				readSelected(selectedId);
			}, 48);
		};
		const off = client.onTerminalEvent?.(event => {
			const id = typeof event.payload.id === "string" ? event.payload.id : "";
			if (id && id !== selectedId) return;
			scheduleRead();
		});
		const safetyMs = typeof client.onTerminalEvent === "function" ? 5000 : 1200;
		const timer = setInterval(() => {
			if (!alive || document.visibilityState !== "visible") return;
			readSelected(selectedId);
		}, safetyMs);
		return () => {
			alive = false;
			if (coalesceTimer !== null) clearTimeout(coalesceTimer);
			clearInterval(timer);
			off?.();
			readGen.current += 1;
			void client.rpc("terminal.detach", { id: selectedId }).catch(() => {});
		};
	}, [client, selectedId, readSelected]);

	const sendInput = async (data: string): Promise<void> => {
		if (!selectedId || readOnly || !data) return;
		try {
			await client.rpc("terminal.input", { id: selectedId, data, typed: true });
			setControl("user");
			readSelected(selectedId);
		} catch (err) {
			pushActionToast({ kind: "error", message: err instanceof Error ? err.message : String(err) });
		}
	};

	const takeControl = async (): Promise<void> => {
		if (!selectedId || readOnly || busy) return;
		setBusy(true);
		try {
			await client.rpc("terminal.input", { id: selectedId, data: "", typed: true });
			setControl("user");
			readSelected(selectedId);
		} catch (err) {
			pushActionToast({ kind: "error", message: err instanceof Error ? err.message : String(err) });
		} finally {
			setBusy(false);
		}
	};

	const handBack = async (confirmed = false): Promise<void> => {
		if (!selectedId || readOnly || busy) return;
		setBusy(true);
		try {
			const res = await client.rpc<{ state?: string }>("terminal.handBack", { id: selectedId, confirmed });
			if (res?.state === "needs-confirmation") {
				setConfirmHandBack(true);
				return;
			}
			setConfirmHandBack(false);
			if (res?.state === "returned") {
				setControl("agent");
			}
			readSelected(selectedId);
		} catch (err) {
			pushActionToast({ kind: "error", message: err instanceof Error ? err.message : String(err) });
		} finally {
			setBusy(false);
		}
	};

	const openTerminal = async (): Promise<void> => {
		if (readOnly || busy) return;
		setBusy(true);
		try {
			const res = await client.rpc<{ id?: string }>("terminal.open", {
				cwd: cwd ?? undefined,
				cols: 80,
				rows: 24,
				sessionId: focusedSessionId ?? undefined,
			});
			if (res?.id) {
				setSelectedId(res.id);
				setControl("user");
			}
			load();
		} catch (err) {
			pushActionToast({ kind: "error", message: err instanceof Error ? err.message : String(err) });
		} finally {
			setBusy(false);
		}
	};

	const closeTerminal = async (id: string): Promise<void> => {
		if (readOnly || busy) return;
		setBusy(true);
		try {
			await client.rpc("terminal.close", { id });
			if (selectedId === id) setSelectedId(null);
			load();
		} catch (err) {
			pushActionToast({ kind: "error", message: err instanceof Error ? err.message : String(err) });
		} finally {
			setBusy(false);
		}
	};

	if (failed) {
		return (
			<div className="sh-wspanel-guide">
				<Terminal size={20} aria-hidden />
				<p>{t("settings.terminal")}</p>
				<p className="sh-wspanel-guide-sub">{t("settings.needsHostChannel")}</p>
			</div>
		);
	}

	const activeTerm = (rows ?? []).find(term => term.id === selectedId) ?? null;

	return (
		<div className="sh-changes" style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: "1 1 auto" }}>
			<div className="sh-changes-head">
				<span className="sh-changes-branch">{t("settings.terminal")}</span>
				{!readOnly && (
					<button
						type="button"
						className="sh-btn"
						data-terminal-new=""
						disabled={busy}
						onClick={() => void openTerminal()}
						style={{ minHeight: 28, padding: "0 8px", fontSize: 12 }}
					>
						<Plus size={12} aria-hidden />
						<span>{t("tools.terminalNew")}</span>
					</button>
				)}
				<button type="button" className="sh-changes-reload" onClick={load} title={t("settings.refresh")}>
					<RefreshCw size={13} className={loading ? "sh-ws-spin" : undefined} />
				</button>
			</div>
			{!loading && (rows?.length ?? 0) === 0 ? (
				<div className="sh-wspanel-guide" data-terminal-empty="">
					<Terminal size={18} aria-hidden />
					<p className="sh-wspanel-guide-sub">{t("tools.terminalEmpty")}</p>
					{!readOnly && (
						<button type="button" className="sh-btn" disabled={busy} onClick={() => void openTerminal()}>
							<Plus size={13} aria-hidden />
							<span>{t("tools.terminalNew")}</span>
						</button>
					)}
				</div>
			) : (
				<>
					<div
						style={{
							display: "flex",
							gap: 4,
							padding: "6px 10px",
							overflowX: "auto",
							borderBottom: "1px solid var(--border)",
						}}
					>
						{(rows ?? []).map(term => (
							<div
								key={term.id}
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: 4,
									padding: "0 4px 0 8px",
									minHeight: 34,
									borderRadius: "var(--radius-lg)",
									border: `1px solid ${term.id === selectedId ? "var(--color-accent)" : "var(--border)"}`,
									background: term.id === selectedId ? "var(--accent-muted)" : "var(--bg-raised)",
									flexShrink: 0,
								}}
							>
								<button
									type="button"
									style={{
										border: 0,
										background: "transparent",
										color: "var(--fg)",
										fontSize: 12,
										cursor: "pointer",
									}}
									onClick={() => setSelectedId(term.id)}
								>
									{term.title || term.id}
									{term.state === "exited" ? ` (${term.exitCode ?? "?"})` : ""}
								</button>
								{!readOnly && (
									<button
										type="button"
										aria-label={t("tools.terminalClose")}
										title={t("tools.terminalClose")}
										onClick={() => void closeTerminal(term.id)}
										style={{
											border: 0,
											background: "transparent",
											color: "var(--fg-muted)",
											cursor: "pointer",
											padding: 2,
										}}
									>
										<X size={12} aria-hidden />
									</button>
								)}
							</div>
						))}
					</div>
					{activeTerm && (
						<>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: 8,
									padding: "6px 10px",
									fontSize: 12,
								}}
							>
								<span className="sh-panel-muted">
									{control === "user" ? t("tools.terminalControlYou") : t("tools.terminalReadOnlyHint")}
								</span>
								{!readOnly &&
									termState === "running" &&
									(control === "user" ? (
										<button
											type="button"
											className="sh-btn"
											data-terminal-handback=""
											disabled={busy}
											onClick={() => void handBack(false)}
										>
											{t("tools.terminalHandBack")}
										</button>
									) : (
										<button
											type="button"
											className="sh-btn sh-btn-primary"
											data-terminal-take-control=""
											disabled={busy}
											onClick={() => void takeControl()}
										>
											{t("tools.terminalTakeControl")}
										</button>
									))}
							</div>
							<pre
								ref={outputRef}
								data-terminal-output=""
								style={{
									flex: "1 1 auto",
									minHeight: 160,
									margin: "0 10px",
									padding: 10,
									borderRadius: "var(--radius-lg)",
									background: "var(--bg-inset)",
									color: "var(--fg)",
									fontFamily: "var(--font-mono, monospace)",
									fontSize: 12,
									lineHeight: 1.4,
									overflowX: "auto",
									overflowY: "auto",
									whiteSpace: "pre-wrap",
									wordBreak: "break-word",
								}}
							>
								{output}
							</pre>
							{!readOnly && termState === "running" && (
								<div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "8px 10px 10px" }}>
									<div style={{ display: "flex", gap: 6, overflowX: "auto" }} data-terminal-quick-keys="">
										{TERMINAL_QUICK_KEYS.map(key => (
											<button
												key={key.keycap}
												type="button"
												className="sh-btn"
												style={{
													minHeight: 38,
													minWidth: 44,
													padding: "0 10px",
													fontSize: 12,
													flexShrink: 0,
												}}
												onClick={() => void sendInput(key.data)}
											>
												{key.keycap}
											</button>
										))}
									</div>
									<div style={{ display: "flex", gap: 6 }}>
										<input
											type="text"
											className="sh-input"
											data-terminal-input=""
											value={cmdDraft}
											placeholder="$ …"
											aria-label={t("settings.terminal")}
											onChange={event => setCmdDraft(event.target.value)}
											onKeyDown={event => {
												if (event.key === "Enter") {
													const cmd = cmdDraft;
													setCmdDraft("");
													void sendInput(`${cmd}\r`);
												}
											}}
											style={{ flex: 1, minWidth: 0, fontFamily: "var(--font-mono, monospace)" }}
										/>
										<button
											type="button"
											className="sh-btn sh-btn-primary"
											onClick={() => {
												const cmd = cmdDraft;
												setCmdDraft("");
												void sendInput(`${cmd}\r`);
											}}
										>
											↵
										</button>
									</div>
								</div>
							)}
						</>
					)}
				</>
			)}
			<ConfirmDialog
				open={confirmHandBack}
				title={t("tools.terminalHandBackConfirm")}
				confirmLabel={t("tools.terminalHandBack")}
				busy={busy}
				onConfirm={() => void handBack(true)}
				onClose={() => setConfirmHandBack(false)}
			/>
		</div>
	);
}

interface ProjectNoteRow {
	id: string;
	body: string;
	createdAt?: string;
	updatedAt?: string;
}

/** Per-project markdown notes via daemon `notes.list` / `notes.create` / `notes.delete`. */
function NotesTab({
	client,
	cwd,
	readOnly,
}: {
	client: SessionClient;
	cwd: string | null;
	readOnly: boolean;
}): ReactNode {
	const [notes, setNotes] = useState<ProjectNoteRow[] | null>(null);
	const [draft, setDraft] = useState("");
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const loadGen = useRef(0);

	const load = useCallback((): void => {
		const gen = ++loadGen.current;
		setLoading(true);
		setFailed(false);
		client
			.rpc<{ notes?: ProjectNoteRow[] }>("notes.list", cwd ? { cwd } : {})
			.then(res => {
				if (gen !== loadGen.current) return;
				setNotes(Array.isArray(res?.notes) ? res.notes : []);
			})
			.catch(() => {
				if (gen !== loadGen.current) return;
				setFailed(true);
				setNotes(null);
			})
			.finally(() => {
				if (gen !== loadGen.current) return;
				setLoading(false);
			});
	}, [client, cwd]);

	useEffect(() => {
		load();
		return () => {
			loadGen.current += 1;
		};
	}, [load]);

	const createNote = (): void => {
		const body = draft.trim();
		if (!body || readOnly || saving) return;
		setSaving(true);
		client
			.rpc("notes.create", { ...(cwd ? { cwd } : {}), body })
			.then(() => {
				setDraft("");
				load();
			})
			.catch(() => setFailed(true))
			.finally(() => setSaving(false));
	};

	const removeNote = (id: string): void => {
		if (readOnly) return;
		client
			.rpc("notes.delete", { ...(cwd ? { cwd } : {}), id })
			.then(() => load())
			.catch(() => setFailed(true));
	};

	if (failed) {
		return (
			<div className="sh-wspanel-guide">
				<StickyNote size={20} aria-hidden />
				<p>{t("tools.notes")}</p>
				<p className="sh-wspanel-guide-sub">{t("settings.needsHostChannel")}</p>
			</div>
		);
	}

	return (
		<div className="sh-changes">
			<div className="sh-changes-head">
				<span className="sh-changes-branch">{t("tools.notes")}</span>
				<button type="button" className="sh-changes-reload" onClick={load} title={t("settings.refresh")}>
					<RefreshCw size={13} className={loading ? "sh-ws-spin" : undefined} />
				</button>
			</div>
			{!readOnly && (
				<div className="sh-changes-item" style={{ display: "flex", gap: 6, padding: "6px 0" }}>
					<input
						type="text"
						value={draft}
						onChange={e => setDraft(e.target.value)}
						onKeyDown={e => {
							if (e.key === "Enter") createNote();
						}}
						placeholder={t("tools.notes")}
						aria-label={t("tools.notes")}
						className="gui-input"
						style={{ flex: 1, minWidth: 0 }}
					/>
					<button
						type="button"
						className="sh-changes-reload"
						onClick={createNote}
						disabled={saving || !draft.trim()}
						title={t("general.save")}
					>
						<Plus size={13} />
					</button>
				</div>
			)}
			{!loading && (notes?.length ?? 0) === 0 && <p className="sh-changes-empty">—</p>}
			{(notes ?? []).map(note => (
				<div key={note.id} className="sh-changes-item">
					<div className="sh-changes-file" style={{ alignItems: "flex-start" }}>
						<StickyNote size={13} aria-hidden style={{ marginTop: 3, flexShrink: 0 }} />
						<span className="sh-changes-path" style={{ whiteSpace: "pre-wrap" }}>
							{note.body}
						</span>
						{!readOnly && (
							<button
								type="button"
								className="sh-changes-reload"
								onClick={() => removeNote(note.id)}
								title={t("settings.delete")}
								aria-label={t("settings.delete")}
							>
								<Trash2 size={12} />
							</button>
						)}
					</div>
				</div>
			))}
		</div>
	);
}

interface McpServerRow {
	name: string;
	transport: "stdio" | "http" | "sse";
	url?: string;
	command?: string;
	enabled?: boolean;
	source?: string;
}

/** Configured and discovered MCP servers via daemon `mcp.servers.list` (no tokens). */
function McpTab({ client }: { client: SessionClient }): ReactNode {
	const [servers, setServers] = useState<McpServerRow[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(true);
	const loadGen = useRef(0);

	const load = useCallback((): void => {
		const gen = ++loadGen.current;
		setLoading(true);
		setFailed(false);
		client
			.rpc<{ servers?: McpServerRow[] }>("mcp.servers.list")
			.then(res => {
				if (gen !== loadGen.current) return;
				setServers(Array.isArray(res?.servers) ? res.servers : []);
			})
			.catch(() => {
				if (gen !== loadGen.current) return;
				setFailed(true);
				setServers(null);
			})
			.finally(() => {
				if (gen !== loadGen.current) return;
				setLoading(false);
			});
	}, [client]);

	useEffect(() => {
		load();
		return () => {
			loadGen.current += 1;
		};
	}, [load]);

	if (failed) {
		return (
			<div className="sh-wspanel-guide">
				<Plug size={20} aria-hidden />
				<p>{t("settings.mcp")}</p>
				<p className="sh-wspanel-guide-sub">{t("settings.needsHostChannel")}</p>
			</div>
		);
	}

	return (
		<div className="sh-changes">
			<div className="sh-changes-head">
				<span className="sh-changes-branch">{t("settings.mcp")}</span>
				<button type="button" className="sh-changes-reload" onClick={load} title={t("settings.refresh")}>
					<RefreshCw size={13} className={loading ? "sh-ws-spin" : undefined} />
				</button>
			</div>
			{!loading && (servers?.length ?? 0) === 0 && <p className="sh-changes-empty">—</p>}
			{(servers ?? []).map(server => (
				<div key={`${server.source ?? "local"}:${server.name}`} className="sh-changes-item">
					<div className="sh-changes-file">
						<Plug size={13} aria-hidden style={{ flexShrink: 0 }} />
						<span className="sh-changes-path">{server.name}</span>
						<span className="sh-changes-x">{server.transport}</span>
						{server.source ? <span className="sh-changes-x">{server.source}</span> : null}
					</div>
				</div>
			))}
		</div>
	);
}
