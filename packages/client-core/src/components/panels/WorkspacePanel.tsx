import { useDeepScrollShadow } from "@musepi/client-ui-primitives/client";
import { ChevronDown, FolderGit2, Plug, Plus, RefreshCw, StickyNote, Terminal, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import type { SessionClient } from "../../lib/client";
import { useListWindow } from "../../lib/use-list-window";
import { FilePanel } from "./FilePanel";

/**
 * Workspace panel (design frame 「工作区五标签」): one entry, five live tabs —
 * changes / files / terminal / notes / MCP. Every tab speaks directly to an
 * existing daemon RPC (`git.*`, `fs.*`, `terminal.list`, `notes.*`,
 * `mcp.servers.list`). On a collab-direct peer that lacks those routes, each
 * tab degrades cleanly to a guide state instead of hanging or faking controls.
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

export function WorkspacePanel({
	client,
	cwd,
	readOnly,
	initialTab,
	tabs,
}: {
	client: SessionClient;
	cwd: string | null;
	readOnly: boolean;
	/** Optional initial/synced tab id (defaults to the first visible tab). */
	initialTab?: WorkspaceTab;
	/** Optional subset/order of tabs to expose (defaults to all 5 tabs). */
	tabs?: readonly WorkspaceTab[];
}): ReactNode {
	const visibleTabs = useMemo(() => {
		if (!tabs || tabs.length === 0) return TABS;
		const byId = new Map(TABS.map(item => [item.id, item] as const));
		return tabs.map(id => byId.get(id)).filter((item): item is (typeof TABS)[number] => item !== undefined);
	}, [tabs]);
	const resolveDefault = (requested?: WorkspaceTab): WorkspaceTab =>
		requested && visibleTabs.some(item => item.id === requested) ? requested : (visibleTabs[0]?.id ?? "changes");
	const [tab, setTab] = useState<WorkspaceTab>(() => resolveDefault(initialTab));
	useEffect(() => {
		if (initialTab && visibleTabs.some(item => item.id === initialTab)) {
			setTab(initialTab);
			return;
		}
		setTab(current => (visibleTabs.some(item => item.id === current) ? current : (visibleTabs[0]?.id ?? "changes")));
	}, [initialTab, visibleTabs]);
	// 横向边缘羽化:标签条 + 变更 diff 块都是横向滚动容器,深扫描一棵挂。
	const rootRef = useRef<HTMLDivElement | null>(null);
	useDeepScrollShadow(rootRef, ".sh-wspanel-tabs, .sh-changes-diff");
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
							onClick={() => setTab(item.id)}
						>
							{item.label}
						</button>
					))}
				</div>
			)}
			<div className="sh-wspanel-body">
				{tab === "changes" && <ChangesTab client={client} cwd={cwd} />}
				{tab === "files" && <FilePanel client={client} cwd={cwd} readOnly={readOnly} />}
				{tab === "terminal" && <TerminalTab client={client} />}
				{tab === "notes" && <NotesTab client={client} cwd={cwd} readOnly={readOnly} />}
				{tab === "mcp" && <McpTab client={client} />}
			</div>
		</div>
	);
}

/** Working-tree changes: git.status list + per-file diff preview on tap. */
function ChangesTab({ client, cwd }: { client: SessionClient; cwd: string | null }): ReactNode {
	const [state, setState] = useState<GitStatus | null>(null);
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(true);
	const [openPath, setOpenPath] = useState<string | null>(null);
	const [diff, setDiff] = useState<string | null>(null);
	const [diffErr, setDiffErr] = useState(false);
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
				// collab-direct transport has no git.* — guide, don't hang
				setFailed(true);
				setState(null);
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
			diffGen.current += 1;
		};
	}, [load]);

	const flatChanges = useMemo(() => {
		const groups: { title: string; rows: GitStatusFile[] }[] = [
			{ title: t("general.staged"), rows: state?.staged ?? [] },
			{ title: t("general.unstaged"), rows: state?.unstaged ?? [] },
			{ title: t("general.untracked"), rows: state?.untracked ?? [] },
		];
		const items: Array<{ kind: "header"; title: string } | { kind: "file"; title: string; row: GitStatusFile }> = [];
		for (const group of groups) {
			if (group.rows.length === 0) continue;
			items.push({ kind: "header", title: group.title });
			for (const row of group.rows) items.push({ kind: "file", title: group.title, row });
		}
		return items;
	}, [state]);
	const changeWindow = useListWindow(listRef, flatChanges.length, 32);

	const toggleFile = (path: string): void => {
		if (openPath === path) {
			setOpenPath(null);
			setDiff(null);
			return;
		}
		const gen = ++diffGen.current;
		setOpenPath(path);
		setDiff(null);
		setDiffErr(false);
		client
			.rpc<GitDiff>("git.diff", { cwd, path })
			.then(res => {
				if (gen !== diffGen.current) return;
				const text = [res.staged, res.unstaged].filter(Boolean).join("\n").trim();
				setDiff(text.length > 0 ? text : null);
				if (!text) setDiffErr(true);
			})
			.catch(() => {
				if (gen !== diffGen.current) return;
				setDiffErr(true);
			});
	};

	if (failed) {
		return (
			<div className="sh-wspanel-guide">
				<FolderGit2 size={22} aria-hidden />
				<p>{t("settings.diffUnavailable")}</p>
				<p className="sh-wspanel-guide-sub">{t("settings.needsHostChannel")}</p>
			</div>
		);
	}

	const total = (state?.staged?.length ?? 0) + (state?.unstaged?.length ?? 0) + (state?.untracked?.length ?? 0);

	return (
		<div className="sh-changes">
			<div className="sh-changes-head">
				<span className="sh-changes-branch">{state?.branch ?? "…"}</span>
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
			{!loading && total === 0 && <p className="sh-changes-empty">{t("settings.noPendingChanges")}</p>}
			<div className="sh-changes-list" ref={listRef}>
				{changeWindow.padTop > 0 && <div aria-hidden style={{ height: changeWindow.padTop }} />}
				{flatChanges.slice(changeWindow.start, changeWindow.end).map(item =>
					item.kind === "header" ? (
						<p key={`h:${item.title}`} className="sh-changes-group-title">
							{item.title}
						</p>
					) : (
						<div key={`${item.title}:${item.row.path}`} className="sh-changes-item">
							<button
								type="button"
								className="sh-changes-file"
								onClick={() => toggleFile(item.row.path)}
								aria-expanded={openPath === item.row.path}
							>
								<span className={`sh-changes-x sh-changes-x--${item.row.status[0] ?? "m"}`}>
									{item.row.status}
								</span>
								<span className="sh-changes-path">{item.row.path}</span>
								<ChevronDown
									size={13}
									className={`tr-chev${openPath === item.row.path ? " tr-chev--open" : ""}`}
									aria-hidden
								/>
							</button>
							{openPath === item.row.path &&
								(diffErr ? (
									<p className="sh-changes-differr">{t("settings.diffUnavailable")}</p>
								) : diff === null ? (
									<p className="sh-changes-differr">…</p>
								) : (
									<pre className="sh-changes-diff">{diff}</pre>
								))}
						</div>
					),
				)}
				{changeWindow.padBottom > 0 && <div aria-hidden style={{ height: changeWindow.padBottom }} />}
			</div>
		</div>
	);
}

interface HostTerminalSummary {
	id: string;
	title?: string;
	cwd?: string;
	state?: "running" | "exited";
	exitCode?: number;
}

/** Active host terminals list via daemon `terminal.list`. Interactive PTY
 *  typing stays on the desktop shell. */
function TerminalTab({ client }: { client: SessionClient }): ReactNode {
	const [rows, setRows] = useState<HostTerminalSummary[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [loading, setLoading] = useState(true);
	const loadGen = useRef(0);

	const load = useCallback((): void => {
		const gen = ++loadGen.current;
		setLoading(true);
		setFailed(false);
		client
			.rpc<{ terminals?: HostTerminalSummary[] }>("terminal.list")
			.then(res => {
				if (gen !== loadGen.current) return;
				setRows(Array.isArray(res?.terminals) ? res.terminals : []);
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
				<Terminal size={20} aria-hidden />
				<p>{t("settings.terminal")}</p>
				<p className="sh-wspanel-guide-sub">{t("settings.needsHostChannel")}</p>
			</div>
		);
	}

	return (
		<div className="sh-changes">
			<div className="sh-changes-head">
				<span className="sh-changes-branch">{t("settings.terminal")}</span>
				<button type="button" className="sh-changes-reload" onClick={load} title={t("settings.refresh")}>
					<RefreshCw size={13} className={loading ? "sh-ws-spin" : undefined} />
				</button>
			</div>
			{!loading && (rows?.length ?? 0) === 0 && (
				<div className="sh-wspanel-guide">
					<Terminal size={18} aria-hidden />
					<p className="sh-wspanel-guide-sub">{t("settings.needsHostChannel")}</p>
				</div>
			)}
			{(rows ?? []).map(term => (
				<div key={term.id} className="sh-changes-item">
					<div className="sh-changes-file">
						<Terminal size={13} aria-hidden />
						<span className="sh-changes-path">{term.title || term.id}</span>
						{term.state === "exited" ? (
							<span className="sh-changes-x">
								{t("tools.exitWithCode", { code: String(term.exitCode ?? "?") })}
							</span>
						) : null}
					</div>
				</div>
			))}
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
