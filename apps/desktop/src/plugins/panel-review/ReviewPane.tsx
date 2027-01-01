/**
 * Turn review (dsh `changes-review` parity): one turn's changed files behind
 * a file selector. Two data sources, in priority order:
 *
 * 1. Daemon turn snapshots (`session.turnChanges` / `session.turnChangeDiff`): the host
 *    records each touched file's turn-start pre-image at
 *    `tool_execution_start` and its turn-end post-image at `agent_end`, so
 *    the comparison is exact — including plain writes and multi-edit files.
 * 2. Entry-derived diffs (`collectTurnReviews`): each edit operation's own
 *    carried patch. Used when the daemon has no snapshot (older daemon,
 *    snapshot aged out, host without the recorder).
 *
 * A file whose operations carried no diff and which has no snapshot (plain
 * write) falls back to the working-tree-vs-index comparison from
 * `git.diff` — labeled by the editor's own staged/unstaged toolbar, never
 * silently presented as the turn diff.
 *
 * Selection in a Monaco comparison can be quoted into the composer
 * (line-anchored text quote), the annotation path the editor already uses.
 */
import type { RpcClient } from "@musepi/client-core";
import { CodeHighlightProvider, DiffBlock, t } from "@musepi/client-core";
import { type MonacoDiffContent, MonacoDiffEditor } from "@musepi/client-core/src/components/MonacoDiffEditor";
import {
	collectTurnReviews,
	fileBaseName,
	type TurnFileChange,
} from "@musepi/client-core/src/components/transcript/turn-files";
import { useChatHighlight } from "@musepi/client-core/src/lib/highlight";
import { openFileInPanel } from "@musepi/client-core/src/lib/open-file-panel";
import { diffStats } from "@musepi/client-core/src/tool-render/tools/edit";
import { Icon } from "@musepi/client-ui-primitives";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import type { SessionEntry } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

interface GitDiffResult {
	staged: string;
	unstaged: string;
	stagedContent?: MonacoDiffContent;
	unstagedContent?: MonacoDiffContent;
}

interface DaemonTurnFile {
	path: string;
	display: string;
	added: number;
	deleted: number;
	binary: boolean;
	oversized: boolean;
}

interface DaemonTurn {
	seq: number;
	startedAt: number;
	endedAt: number;
	cwd: string;
	files: DaemonTurnFile[];
}

interface DaemonDiff {
	original: string | null;
	modified: string | null;
	binary: boolean;
	oversized: boolean;
}

/** Normalized file row for both sources. `key` is the stable selection key
 *  (display path for daemon files, recorded path for entry files). */
interface ReviewFile {
	key: string;
	/** Path handed to the files surface / git.diff (absolute for daemon). */
	path: string;
	/** Human label (workspace-relative display for daemon files). */
	display: string;
	added: number;
	removed: number;
	hasDiff: boolean;
	diffs?: string[];
	binary?: boolean;
	oversized?: boolean;
	/** Daemon turn seq, when this file comes from a snapshot. */
	seq?: number;
}

interface ReviewTurn {
	startedAt: number | null;
	files: ReviewFile[];
}

function fromEntryTurns(turns: ReturnType<typeof collectTurnReviews>): ReviewTurn[] {
	return turns.map(turn => ({
		startedAt: turn.startedAt,
		files: turn.files.map((f: TurnFileChange) => ({
			key: f.path,
			path: f.path,
			display: f.path,
			added: f.added,
			removed: f.removed,
			hasDiff: f.hasDiff,
			diffs: f.diffs,
		})),
	}));
}

function fromDaemonTurns(turns: DaemonTurn[]): ReviewTurn[] {
	return turns.map(turn => ({
		startedAt: turn.startedAt,
		files: turn.files.map(f => ({
			key: f.display,
			path: f.path,
			display: f.display,
			added: f.added,
			removed: f.deleted,
			hasDiff: !f.binary && !f.oversized,
			binary: f.binary,
			oversized: f.oversized,
			seq: turn.seq,
		})),
	}));
}

function Counts({ file }: { file: ReviewFile }): ReactNode {
	if (file.binary) return <span className="gui-changes-stats">{t("general.binaryFile")}</span>;
	if (file.oversized) return <span className="gui-changes-stats">{t("general.turnFileTooLarge")}</span>;
	if (!file.hasDiff) return <span className="gui-changes-stats">{t("transcript.turnFilesNoDiffShort")}</span>;
	return (
		<span className="gui-changes-stats">
			{file.added > 0 && <span className="gui-diff-add">+{file.added}</span>}
			{file.removed > 0 && <span className="gui-diff-del">−{file.removed}</span>}
		</span>
	);
}

export function ReviewPane({
	rpc,
	cwd,
	sessionId,
	entries,
	reviewRequest,
	onOpenFile,
}: {
	rpc: RpcClient;
	cwd: string;
	/** Session for the daemon snapshot RPCs; null/absent → entry-derived only. */
	sessionId?: string | null;
	entries: readonly SessionEntry[];
	/** A turn-files card or single-edit tool row named this path (nonce-bumped by ChatView). */
	reviewRequest?: { path: string; diff?: string; line?: number; label?: string; nonce: number } | null;
	/** Open the file itself in the files surface (preview semantics). */
	onOpenFile(path: string): void;
}): ReactNode {
	// Daemon snapshots: fetched on mount/session change and refetched when
	// the daemon announces a recorded turn (`musepi-turn-changes-recorded`,
	// the journaled turn_changes_recorded wire event relayed by the session
	// store). `musepi-session-files-changed` (agent_end heuristic) covers
	// older daemons that never announce. Empty/failure → entry-derived turns.
	const [daemonTurns, setDaemonTurns] = useState<ReviewTurn[] | null>(null);
	useEffect(() => {
		if (!sessionId) {
			setDaemonTurns(null);
			return;
		}
		let cancelled = false;
		const load = (): void => {
			void rpc
				.request<{ turns?: DaemonTurn[] }>("session.turnChanges", { sessionId })
				.then(res => {
					if (cancelled) return;
					const list = Array.isArray(res?.turns) ? res.turns : [];
					setDaemonTurns(list.length > 0 ? fromDaemonTurns(list) : null);
				})
				.catch(() => {
					if (!cancelled) setDaemonTurns(null);
				});
		};
		load();
		const onFilesChanged = (): void => load();
		window.addEventListener("musepi-session-files-changed", onFilesChanged);
		window.addEventListener("musepi-turn-changes-recorded", onFilesChanged);
		return () => {
			cancelled = true;
			window.removeEventListener("musepi-session-files-changed", onFilesChanged);
			window.removeEventListener("musepi-turn-changes-recorded", onFilesChanged);
		};
	}, [rpc, sessionId]);

	const hasDaemonTurns = daemonTurns !== null && daemonTurns.length > 0;
	const entryTurns = useMemo(
		() => (hasDaemonTurns ? [] : fromEntryTurns(collectTurnReviews(entries))),
		[hasDaemonTurns, entries],
	);

	const turns = hasDaemonTurns ? daemonTurns : entryTurns;
	const [turnIdx, setTurnIdx] = useState<number | null>(null);
	const idx = turnIdx !== null && turnIdx >= 0 && turnIdx < turns.length ? turnIdx : turns.length - 1;
	const turn = turns[idx];
	const [fileKey, setFileKey] = useState<string | null>(null);
	const [dismissedSingleNonce, setDismissedSingleNonce] = useState<number | null>(null);
	const file = turn?.files.find(f => f.key === fileKey) ?? turn?.files.find(f => f.path === fileKey) ?? turn?.files[0];
	const [menuOpen, setMenuOpen] = useState(false);
	const selectorRef = useRef<HTMLButtonElement | null>(null);
	const highlight = useChatHighlight();

	const singleEdit = useMemo(() => {
		if (!reviewRequest?.diff || reviewRequest.nonce === dismissedSingleNonce) return null;
		const stats = diffStats(reviewRequest.diff);
		return {
			path: reviewRequest.path,
			diff: reviewRequest.diff,
			line: reviewRequest.line,
			label: reviewRequest.label,
			added: stats.added,
			removed: stats.removed,
		};
	}, [reviewRequest, dismissedSingleNonce]);

	// A card click names a file: jump to the newest turn containing it, then
	// select it. Matching tolerates the recorded-path/display-path split
	// between the entry-derived and daemon sources. Runs on the request
	// nonce only — ordinary turn growth must not yank a reader who picked
	// an older turn.
	const reviewNonce = reviewRequest?.nonce ?? 0;
	useEffect(() => {
		if (!reviewRequest || reviewRequest.diff) return;
		const wanted = reviewRequest.path;
		const matches = (f: ReviewFile): boolean =>
			f.path === wanted || f.display === wanted || f.path.endsWith(`/${wanted}`) || f.path.endsWith(`\\${wanted}`);
		for (let i = turns.length - 1; i >= 0; i -= 1) {
			const hit = turns[i]?.files.find(matches);
			if (hit) {
				setTurnIdx(i);
				setFileKey(hit.key);
				return;
			}
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reviewNonce]);

	// Daemon snapshot texts for the selected file (exact turn comparison).
	const [snapDiff, setSnapDiff] = useState<DaemonDiff | null>(null);
	const [snapLoading, setSnapLoading] = useState(false);
	const snapRequest = useRef(0);
	const fileSeq = file?.seq;
	const fileDisplay = file?.display;
	const filePath = file?.path;
	const hasCarriedDiffs = Boolean(file?.diffs && file.diffs.length > 0);
	const needsSnapDiff = file !== undefined && fileSeq !== undefined && sessionId != null;
	useEffect(() => {
		if (!needsSnapDiff || fileSeq === undefined || !fileDisplay || !sessionId) return;
		const request = ++snapRequest.current;
		setSnapDiff(null);
		setSnapLoading(true);
		void rpc
			.request<DaemonDiff>("session.turnChangeDiff", { sessionId, seq: fileSeq, path: fileDisplay })
			.then(res => {
				if (snapRequest.current !== request) return;
				setSnapDiff(res ?? null);
				setSnapLoading(false);
			})
			.catch(() => {
				if (snapRequest.current === request) setSnapLoading(false);
			});
	}, [rpc, sessionId, fileSeq, fileDisplay, needsSnapDiff]);

	// Working-tree fallback content for files with neither a snapshot nor a
	// carried diff (plain writes): fetched on selection, token-guarded.
	const [gitDiff, setGitDiff] = useState<GitDiffResult | null>(null);
	const [gitDiffLoading, setGitDiffLoading] = useState(false);
	const gitDiffRequest = useRef(0);
	const needsGitDiff = file !== undefined && fileSeq === undefined && !hasCarriedDiffs;
	useEffect(() => {
		if (!needsGitDiff || !filePath) return;
		const request = ++gitDiffRequest.current;
		setGitDiff(null);
		setGitDiffLoading(true);
		void rpc
			.request<GitDiffResult>("git.diff", { path: filePath, maxLines: 400, cwd, content: true })
			.then(res => {
				if (gitDiffRequest.current !== request) return;
				setGitDiff(res ?? { staged: "", unstaged: "" });
				setGitDiffLoading(false);
			})
			.catch(() => {
				if (gitDiffRequest.current === request) setGitDiffLoading(false);
			});
	}, [rpc, cwd, filePath, needsGitDiff]);

	if (singleEdit !== null) {
		const openSingleFile = (): void => {
			if (singleEdit.line !== undefined && Number.isInteger(singleEdit.line) && singleEdit.line > 0) {
				void openFileInPanel(singleEdit.path, { line: singleEdit.line });
			} else {
				onOpenFile(singleEdit.path);
			}
		};
		return (
			<div className="flex h-full min-h-0 flex-col">
				<div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2">
					<Icon name="file-text" className="h-3.5 w-3.5 flex-shrink-0 text-[var(--color-text-faint)]" />
					<span className="min-w-0 truncate text-[12.5px] font-medium" title={singleEdit.path}>
						{fileBaseName(singleEdit.path)}
					</span>
					<span className="flex-none text-[11px] text-[var(--color-text-faint)]">
						({singleEdit.label ?? t("tools.singleEdit")})
					</span>
					<span className="gui-changes-stats">
						{singleEdit.added > 0 && <span className="gui-diff-add">+{singleEdit.added}</span>}
						{singleEdit.removed > 0 && <span className="gui-diff-del">−{singleEdit.removed}</span>}
					</span>
					<span className="flex-1" />
					{turns.length > 0 && (
						<button
							type="button"
							className="gui-pane-tool px-1.5 text-[11px]"
							onClick={() => setDismissedSingleNonce(reviewRequest?.nonce ?? null)}
						>
							{t("tools.backToTurnReview")}
						</button>
					)}
					<button
						type="button"
						className="gui-pane-tool"
						title={t("transcript.turnFilesOpenFile")}
						aria-label={t("transcript.turnFilesOpenFile")}
						onClick={openSingleFile}
					>
						<Icon name="eye" className="h-3.5 w-3.5" />
					</button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
					<CodeHighlightProvider highlight={highlight}>
						<DiffBlock diff={singleEdit.diff} maxLines={500} />
					</CodeHighlightProvider>
				</div>
			</div>
		);
	}

	if (turns.length === 0 || !turn) {
		return (
			<div className="flex h-full min-h-0 flex-col px-2.5 pb-3 pt-2">
				<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("general.noTurnChanges")}</p>
			</div>
		);
	}

	const turnLabel = turn.startedAt
		? new Date(turn.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
		: "";

	const quoteSelection = (sel: { text: string; startLine: number }): void => {
		if (!file) return;
		window.dispatchEvent(
			new CustomEvent("musepi-gui-quote-append", {
				detail: { text: `${file.display}:${sel.startLine}\n${sel.text}` },
			}),
		);
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2">
				<button
					type="button"
					ref={selectorRef}
					className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-left hover:bg-[var(--color-hover)]"
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					title={file?.display ?? file?.path}
					onClick={() => setMenuOpen(v => !v)}
				>
					<Icon name="file-text" className="h-3.5 w-3.5 flex-shrink-0 text-[var(--color-text-faint)]" />
					<span className="min-w-0 truncate text-[12.5px] font-medium">
						{file ? fileBaseName(file.display) : ""}
					</span>
					<Icon name="arrow-down-s" className="h-3 w-3 flex-shrink-0 text-[var(--color-text-faint)]" />
				</button>
				{file && <Counts file={file} />}
				<span className="flex-1" />
				<button
					type="button"
					className="gui-pane-tool"
					title={t("general.previousTurn")}
					aria-label={t("general.previousTurn")}
					disabled={idx <= 0}
					onClick={() => setTurnIdx(idx - 1)}
				>
					<Icon name="arrow-left-s" className="h-3.5 w-3.5" />
				</button>
				<span className="flex-none text-[11px] text-[var(--color-text-faint)]">
					{idx + 1}/{turns.length}
					{turnLabel ? ` · ${turnLabel}` : ""}
				</span>
				<button
					type="button"
					className="gui-pane-tool"
					title={t("general.nextTurn")}
					aria-label={t("general.nextTurn")}
					disabled={idx >= turns.length - 1}
					onClick={() => setTurnIdx(idx + 1)}
				>
					<Icon name="arrow-right-s" className="h-3.5 w-3.5" />
				</button>
				{file && (
					<button
						type="button"
						className="gui-pane-tool"
						title={t("transcript.turnFilesOpenFile")}
						aria-label={t("transcript.turnFilesOpenFile")}
						onClick={() => onOpenFile(file.path)}
					>
						<Icon name="eye" className="h-3.5 w-3.5" />
					</button>
				)}
				<MenuPopup
					open={menuOpen}
					className="gui-account-menu"
					anchor={selectorRef.current}
					align="left"
					onOpenChange={setMenuOpen}
				>
					{turn.files.map(entry => (
						<button
							key={entry.key}
							type="button"
							className="gui-menu-item"
							onClick={() => {
								setFileKey(entry.key);
								setMenuOpen(false);
							}}
						>
							<span className="min-w-0 flex-1 truncate text-left">{entry.display}</span>
							<Counts file={entry} />
						</button>
					))}
				</MenuPopup>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
				{file === undefined ? (
					<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("general.noTurnChanges")}</p>
				) : file.seq !== undefined ? (
					snapLoading ? (
						<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("settings.loading2")}</p>
					) : snapDiff?.binary ? (
						<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("general.binaryFile")}</p>
					) : snapDiff?.oversized ? (
						<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">
							{t("general.turnFileTooLarge")}
						</p>
					) : snapDiff ? (
						<MonacoDiffEditor
							path={file.display}
							scope="turn"
							original={snapDiff.original ?? ""}
							modified={snapDiff.modified ?? ""}
							fallback={
								<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("tools.noChanges")}</p>
							}
							onQuoteSelection={quoteSelection}
						/>
					) : (
						<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("tools.noChanges")}</p>
					)
				) : file.diffs && file.diffs.length > 0 ? (
					<CodeHighlightProvider highlight={highlight}>
						<div className="flex flex-col gap-2">
							{file.diffs.map((diff, i) => (
								<DiffBlock key={i} diff={diff} />
							))}
						</div>
					</CodeHighlightProvider>
				) : gitDiffLoading ? (
					<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("settings.loading2")}</p>
				) : gitDiff?.unstagedContent ? (
					<MonacoDiffEditor
						path={file.path}
						scope="unstaged"
						original={gitDiff.unstagedContent.original}
						modified={gitDiff.unstagedContent.modified}
						fallback={<DiffBlock diff={gitDiff.unstaged} />}
						onQuoteSelection={quoteSelection}
					/>
				) : gitDiff?.stagedContent ? (
					<MonacoDiffEditor
						path={file.path}
						scope="staged"
						original={gitDiff.stagedContent.original}
						modified={gitDiff.stagedContent.modified}
						fallback={<DiffBlock diff={gitDiff.staged} />}
						onQuoteSelection={quoteSelection}
					/>
				) : (
					<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("tools.noChanges")}</p>
				)}
			</div>
		</div>
	);
}
