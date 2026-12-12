/**
 * Turn review (dsh `changes-review` parity): one turn's changed files behind
 * a file selector, each file's comparison drawn from its edit operations'
 * own carried diffs. A file whose operations carried no diff (a plain
 * write) falls back to the working-tree-vs-index comparison from
 * `git.diff` — labeled by the editor's own staged/unstaged toolbar, never
 * silently presented as the turn diff.
 *
 * Selection in a Monaco comparison can be quoted into the composer
 * (line-anchored text quote), the annotation path the editor already uses.
 */
import type { RpcClient } from "@musepi/client-core";
import { CodeHighlightProvider, DiffBlock, t } from "@musepi/client-core";
import {
	collectTurnReviews,
	fileBaseName,
	type TurnFileChange,
} from "@musepi/client-core/src/components/transcript/turn-files";
import { Icon } from "@musepi/client-ui-primitives";
import type { SessionEntry } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useChatHighlight } from "../lib/highlight";
import { MenuPopup } from "./MenuPopup";
import { type MonacoDiffContent, MonacoDiffEditor } from "./MonacoDiffEditor";

interface GitDiffResult {
	staged: string;
	unstaged: string;
	stagedContent?: MonacoDiffContent;
	unstagedContent?: MonacoDiffContent;
}

function Counts({ file }: { file: TurnFileChange }): ReactNode {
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
	entries,
	reviewRequest,
	onOpenFile,
}: {
	rpc: RpcClient;
	cwd: string;
	entries: readonly SessionEntry[];
	/** A turn-files card click named this path (nonce-bumped by ChatView). */
	reviewRequest?: { path: string; nonce: number } | null;
	/** Open the file itself in the files surface (preview semantics). */
	onOpenFile(path: string): void;
}): ReactNode {
	const turns = useMemo(() => collectTurnReviews(entries), [entries]);
	const [turnIdx, setTurnIdx] = useState<number | null>(null);
	const idx = turnIdx !== null && turnIdx >= 0 && turnIdx < turns.length ? turnIdx : turns.length - 1;
	const turn = turns[idx];
	const [filePath, setFilePath] = useState<string | null>(null);
	const file = turn?.files.find(f => f.path === filePath) ?? turn?.files[0];
	const [menuOpen, setMenuOpen] = useState(false);
	const selectorRef = useRef<HTMLButtonElement | null>(null);
	const highlight = useChatHighlight();

	// A card click names a file: jump to the newest turn containing it, then
	// select it. Runs on the request nonce only — ordinary turn growth must
	// not yank a reader who picked an older turn.
	const reviewNonce = reviewRequest?.nonce ?? 0;
	useEffect(() => {
		if (!reviewRequest) return;
		for (let i = turns.length - 1; i >= 0; i -= 1) {
			if (turns[i]?.files.some(f => f.path === reviewRequest.path)) {
				setTurnIdx(i);
				setFilePath(reviewRequest.path);
				return;
			}
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reviewNonce]);

	// Working-tree fallback content for files whose operations carried no
	// diff (plain writes): fetched on selection, token-guarded.
	const [gitDiff, setGitDiff] = useState<GitDiffResult | null>(null);
	const [gitDiffLoading, setGitDiffLoading] = useState(false);
	const gitDiffRequest = useRef(0);
	const needsGitDiff = file !== undefined && !(file.diffs && file.diffs.length > 0);
	useEffect(() => {
		if (!needsGitDiff || !file) return;
		const request = ++gitDiffRequest.current;
		setGitDiff(null);
		setGitDiffLoading(true);
		void rpc
			.request<GitDiffResult>("git.diff", { path: file.path, maxLines: 400, cwd, content: true })
			.then(res => {
				if (gitDiffRequest.current !== request) return;
				setGitDiff(res ?? { staged: "", unstaged: "" });
				setGitDiffLoading(false);
			})
			.catch(() => {
				if (gitDiffRequest.current === request) setGitDiffLoading(false);
			});
	}, [rpc, cwd, file, needsGitDiff]);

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

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2">
				<button
					type="button"
					ref={selectorRef}
					className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-left hover:bg-[var(--color-hover)]"
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					title={file?.path}
					onClick={() => setMenuOpen(v => !v)}
				>
					<Icon name="file-text" className="h-3.5 w-3.5 flex-shrink-0 text-[var(--color-text-faint)]" />
					<span className="min-w-0 truncate text-[12.5px] font-medium">{file ? fileBaseName(file.path) : ""}</span>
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
							key={entry.path}
							type="button"
							className="gui-menu-item"
							onClick={() => {
								setFilePath(entry.path);
								setMenuOpen(false);
							}}
						>
							<span className="min-w-0 flex-1 truncate text-left">{entry.path}</span>
							<Counts file={entry} />
						</button>
					))}
				</MenuPopup>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
				{file === undefined ? (
					<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("general.noTurnChanges")}</p>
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
						onQuoteSelection={sel => {
							window.dispatchEvent(
								new CustomEvent("musepi-gui-quote-append", {
									detail: { text: `${file.path}:${sel.startLine}\n${sel.text}` },
								}),
							);
						}}
					/>
				) : gitDiff?.stagedContent ? (
					<MonacoDiffEditor
						path={file.path}
						scope="staged"
						original={gitDiff.stagedContent.original}
						modified={gitDiff.stagedContent.modified}
						fallback={<DiffBlock diff={gitDiff.staged} />}
						onQuoteSelection={sel => {
							window.dispatchEvent(
								new CustomEvent("musepi-gui-quote-append", {
									detail: { text: `${file.path}:${sel.startLine}\n${sel.text}` },
								}),
							);
						}}
					/>
				) : (
					<p className="px-2 pt-1 text-[12.5px] text-[var(--color-text-faint)]">{t("tools.noChanges")}</p>
				)}
			</div>
		</div>
	);
}
