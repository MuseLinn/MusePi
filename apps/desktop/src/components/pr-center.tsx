/**
 * PrCenter — the PR/issue center shared by the main-view board page. Two
 * subtabs: the PR tab (current-branch PR card, or the create form when the
 * branch has none, over the repo's open PR list) and the issues tab
 * (state-filtered issue list with label/author filters). Row clicks expand
 * an inline detail preview — body, comments, individual checks, and the
 * actions the list doesn't have: merge (method picker + confirm),
 * close/reopen, label/reviewer adds. All gh calls go through the daemon
 * with the machine's own credentials (gh CLI); a missing or unauthenticated
 * gh surfaces a readable error instead of a blank pane.
 */

import type { RpcClient } from "@musepi/client-core";
import { Markdown, SearchField, Segmented, type SegmentedOption, type TranslationKey, t } from "@musepi/client-core";
import { createFileQuoteContext } from "@musepi/client-core/src/messages/display-context";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { copyToClipboard, openExternalUrl } from "../lib/electron";
import { branchToTitle, prVisualState, rollupCheckState } from "../lib/pr-status";
import { FadeScroll } from "./FadeScroll";
import { MenuPopup } from "./MenuPopup";

/** gh PR shape shared by the list and the current-branch card (the daemon
 *  passes gh's --json fields through; the check rollup stays opaque until
 *  rollupCheckState folds it). */
interface GhPr {
	number: number;
	title: string;
	author: { login: string };
	isDraft: boolean;
	state: string;
	headRefName: string;
	baseRefName: string;
	url: string;
	comments?: unknown[];
	statusCheckRollup?: unknown;
	mergeable?: boolean;
	mergeStateStatus?: string;
	reviewDecision?: string;
	/** Diff size. `gh` reports these per PR; they drive the row's change bar and
	 *  the "+A −D" counts. Absent on a PR whose head could not be diffed. */
	additions?: number;
	deletions?: number;
	changedFiles?: number;
	/** Assignment and triage, used by the detail's people rows. */
	reviewRequests?: { login?: string; slug?: string; name?: string }[];
	assignees?: { login: string }[];
	labels?: { name: string; color?: string }[];
}

/** Diff size for a PR row: a five-cell bar plus the `+A −D` counts.
 *
 * `gh` reports the counts per PR; a PR whose head could not be diffed has
 * neither, and then this renders NOTHING rather than a zero bar — an empty
 * "0" would claim the PR changes no files.
 *
 * The bar is proportion-only: with 12 additions and 1 deletion the split is
 * 92/8, so at least one cell is always reserved for the minority side once it
 * exists, or a small deletion would round away and the row would read as an
 * all-additions change. */
function PrDiffStat({ pr, showFiles }: { pr: GhPr; showFiles?: boolean }): ReactNode {
	const add = pr.additions ?? 0;
	const del = pr.deletions ?? 0;
	const total = add + del;
	if (total <= 0) return null;
	const CELLS = 5;
	// Floor one cell for each side that exists, then split the rest by share.
	const both = add > 0 && del > 0;
	const addCells = both ? Math.max(1, Math.min(CELLS - 1, Math.round((add / total) * CELLS))) : add > 0 ? CELLS : 0;
	const delCells = both ? CELLS - addCells : del > 0 ? CELLS : 0;
	const label = `${t("pr additions")} ${add}, ${t("pr deletions")} ${del}`;
	return (
		<span className="gui-pr-diff" role="img" aria-label={label} title={label}>
			<span className="gui-pr-diff-bar" aria-hidden="true">
				{Array.from({ length: CELLS }, (_, index) => (
					<span
						key={index}
						className={`gui-pr-diff-cell${index < addCells ? " gui-pr-diff-cell--add" : index < addCells + delCells ? " gui-pr-diff-cell--del" : ""}`}
					/>
				))}
			</span>
			<span className="gui-pr-diff-add">+{add}</span>
			<span className="gui-pr-diff-del">−{del}</span>
			{showFiles && pr.changedFiles !== undefined ? (
				<span className="gui-pr-diff-files">{t("general.changesFileCount", { count: pr.changedFiles })}</span>
			) : null}
		</span>
	);
}

/** One CI check as `gh pr checks --json` reports it. */
interface GhCheck {
	name?: string;
	state?: string;
	/** gh's own classification: pass / fail / pending / skipping / cancel. The
	 *  detail list groups by this rather than re-deriving it from `state`, so a
	 *  new gh state string cannot silently land in the wrong bucket. */
	bucket?: string;
	link?: string;
	description?: string;
	startedAt?: string;
	completedAt?: string;
}

/** Bucket → the dot/label pair this shell already uses for check state.
 *  Exported so the probe renders what the list renders: a copy of this map in
 *  the scenario would keep passing while the real one drifted. */
export function checkBucketClass(bucket: string | undefined): "success" | "failure" | "pending" | "none" {
	if (bucket === "pass") return "success";
	if (bucket === "fail" || bucket === "cancel") return "failure";
	if (bucket === "pending") return "pending";
	return "none";
}

/**
 * The PR's CI, itemised. The row's single light answers "is it green"; this
 * answers "which job", which is the question that actually blocks a merge. A
 * failing check links to its run so the log is one click away instead of a
 * trip through the browser.
 *
 * Collapsed by default and mounted on demand: a PR routinely carries 20+
 * checks, and building that list inside a detail pane every time a row is
 * selected is work the reader did not ask for.
 */
function PrChecksList({ rpc, cwd, number }: { rpc: RpcClient; cwd: string; number: number }): ReactNode {
	const [checks, setChecks] = useState<GhCheck[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [open, setOpen] = useState(false);
	const [loading, setLoading] = useState(false);
	const load = useCallback((): void => {
		if (loading) return;
		setLoading(true);
		void rpc
			.request<{ checks?: GhCheck[]; error?: string }>("github.prChecks", { cwd, number })
			.then(res => {
				setError(res.error ?? null);
				setChecks(res.checks ?? []);
			})
			.catch(() => setError(t("general.requestFailed")))
			.finally(() => setLoading(false));
	}, [rpc, cwd, number, loading]);
	const total = checks?.length ?? 0;
	const failing = (checks ?? []).filter(c => checkBucketClass(c.bucket) === "failure").length;
	return (
		<div className="gui-pr-checks">
			<button
				type="button"
				className="gui-pr-checks-toggle"
				aria-expanded={open}
				onClick={() => {
					if (!open && checks === null) load();
					setOpen(v => !v);
				}}
			>
				<Icon name={open ? "arrow-down-s" : "arrow-right-s"} className="h-3 w-3 flex-shrink-0" />
				<span>{t("pr checks")}</span>
				{checks !== null && <span className="gui-pr-checks-count">{total}</span>}
				{failing > 0 && (
					<span className="gui-pr-checks-failing">{t("pr checks failing count", { count: failing })}</span>
				)}
			</button>
			{open ? (
				<div className="gui-pr-checks-body">
					{loading && <div className="gui-pr-checks-empty">{t("pr checks loading")}</div>}
					{!loading && error ? <div className="gui-pr-checks-empty">{error}</div> : null}
					{!loading && !error && total === 0 ? (
						<div className="gui-pr-checks-empty">{t("pr no checks")}</div>
					) : null}
					{(checks ?? []).map((check, index) => {
						const bucket = checkBucketClass(check.bucket);
						const row = (
							<>
								<span className={`gui-pr-check-dot gui-pr-check-dot--${bucket}`} aria-hidden="true" />
								<span className="min-w-0 flex-1 truncate">{check.name ?? check.state ?? "—"}</span>
								{check.link ? <Icon name="external-link" className="h-3 w-3 flex-shrink-0 opacity-60" /> : null}
							</>
						);
						return check.link ? (
							<button
								key={`${check.name ?? index}-${index}`}
								type="button"
								className="gui-side-panel-row gui-pr-checks-row"
								title={check.description || check.name}
								onClick={() => void openExternalUrl(check.link as string)}
							>
								{row}
							</button>
						) : (
							<div
								key={`${check.name ?? index}-${index}`}
								className="gui-pr-checks-row gui-pr-checks-row--static"
								title={check.description || check.name}
							>
								{row}
							</div>
						);
					})}
				</div>
			) : null}
		</div>
	);
}

/** Check-state line (dot + label) shared by the card and the list rows. */
function PrChecks({ rollup }: { rollup: unknown }): ReactNode {
	const state = rollupCheckState(rollup);
	const labelKey =
		state === null
			? "pr no checks"
			: state === "success"
				? "pr checks passing"
				: state === "failure"
					? "pr checks failing"
					: "pr checks pending";
	return (
		<span
			className={`gui-pr-check${state ? ` gui-pr-check--${state}` : " gui-pr-check--none"}`}
			role="img"
			aria-label={t(labelKey as TranslationKey)}
			title={t(labelKey as TranslationKey)}
		>
			{state && <span className="gui-pr-check-dot" aria-hidden="true" />}
			{t(labelKey as TranslationKey)}
		</span>
	);
}

/** Merge/review side of the card: conflicts first, then mergeability, then
 *  the review verdict — one line, skipping whatever gh didn't report. */
function PrMergeLine({ pr }: { pr: GhPr }): ReactNode {
	const reviewKey =
		pr.reviewDecision === "APPROVED"
			? "pr review approved"
			: pr.reviewDecision === "CHANGES_REQUESTED"
				? "pr review changes"
				: pr.reviewDecision === "REVIEW_REQUIRED"
					? "pr review required"
					: null;
	if (pr.mergeStateStatus === "DIRTY" || pr.mergeStateStatus === "CONFLICTING") {
		return <span className="gui-pr-merge gui-pr-merge--conflict">{t("pr has conflicts")}</span>;
	}
	return (
		<>
			{pr.mergeable === true && <span className="gui-pr-merge gui-pr-merge--ok">{t("pr mergeable")}</span>}
			{reviewKey && <span className="gui-pr-review">{t(reviewKey as TranslationKey)}</span>}
		</>
	);
}

/** gh comment/review author + body + time (both fold to this for display). */
interface GhComment {
	author: { login: string };
	body: string;
	createdAt?: string;
}

interface GhReview extends GhComment {
	state: string;
	submittedAt?: string;
	url?: string;
}

interface GhPrReviewComment extends GhComment {
	id: number;
	path: string;
	line: number | null;
	originalLine: number | null;
	startLine: number | null;
	originalStartLine: number | null;
	side: "LEFT" | "RIGHT" | null;
	startSide: "LEFT" | "RIGHT" | null;
	diffHunk: string;
	inReplyToId: number | null;
	url: string;
	outdated: boolean;
}

/** Full PR detail from `github.prView` — everything the list row doesn't carry. */
interface GhPrDetail extends GhPr {
	body: string;
	labels: { name: string; color: string }[];
	reviewers: { login: string }[];
	assignees: { login: string }[];
	comments: GhComment[];
	reviews?: GhReview[];
	reviewComments?: GhPrReviewComment[];
	reviewCommentsError?: string;
	createdAt?: string;
	closedAt?: string | null;
}

function reviewStateLabel(state: string): string {
	switch (state) {
		case "APPROVED":
			return t("pr review state approved");
		case "CHANGES_REQUESTED":
			return t("pr review state changes requested");
		case "COMMENTED":
			return t("pr review state commented");
		case "DISMISSED":
			return t("pr review state dismissed");
		case "PENDING":
			return t("pr review state pending");
		default:
			return state;
	}
}

function ReviewList({ reviews }: { reviews: GhReview[] }): ReactNode {
	if (reviews.length === 0) return null;
	return (
		<div className="gui-pr-detail-section gui-pr-reviews">
			<span className="gui-pr-detail-label">{t("pr reviews {count}", { count: reviews.length })}</span>
			{reviews.map((review, index) => (
				<article
					key={`${review.author?.login ?? "review"}-${review.submittedAt ?? index}`}
					className="gui-pr-comment"
				>
					<span className="gui-pr-comment-meta">
						<strong>{review.author?.login}</strong>
						<span>{reviewStateLabel(review.state)}</span>
						{(review.submittedAt ?? review.createdAt) && (
							<time>{new Date(review.submittedAt ?? review.createdAt!).toLocaleString()}</time>
						)}
					</span>
					{review.body.trim() && (
						<div className="gui-pr-comment-body">
							<Markdown text={review.body} />
						</div>
					)}
				</article>
			))}
		</div>
	);
}

/** A reply normally names the thread root. Follow the parent chain anyway so
 * an orphaned or nested reply remains visible instead of disappearing. */
function groupReviewThreads(comments: GhPrReviewComment[]): Array<{
	root: GhPrReviewComment;
	replies: GhPrReviewComment[];
}> {
	const byId = new Map(comments.map(comment => [comment.id, comment]));
	const threads = new Map<number, { root: GhPrReviewComment; replies: GhPrReviewComment[] }>();
	for (const comment of comments) {
		let root = comment;
		const seen = new Set<number>();
		while (root.inReplyToId !== null && !seen.has(root.id)) {
			seen.add(root.id);
			const parent = byId.get(root.inReplyToId);
			if (!parent) break;
			root = parent;
		}
		const thread = threads.get(root.id) ?? { root, replies: [] };
		if (comment.id !== root.id) thread.replies.push(comment);
		threads.set(root.id, thread);
	}
	return [...threads.values()];
}

function workspaceReviewPath(path: string): string | null {
	const normalized = path.trim().replaceAll("\\", "/");
	if (!normalized || normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return null;
	if (normalized.split("/").some(segment => segment === "" || segment === "..")) return null;
	return normalized;
}

function ReviewCommentBody({ comment }: { comment: GhPrReviewComment }): ReactNode {
	return (
		<>
			<span className="gui-pr-comment-meta">
				<strong>{comment.author.login}</strong>
				{comment.createdAt && <time>{new Date(comment.createdAt).toLocaleString()}</time>}
			</span>
			<div className="gui-pr-comment-body">
				<Markdown text={comment.body} />
			</div>
		</>
	);
}

function ReviewCommentList({
	number,
	comments,
	error,
}: {
	number: number;
	comments: GhPrReviewComment[];
	error?: string;
}): ReactNode {
	if (comments.length === 0 && !error) return null;
	const threads = groupReviewThreads(comments);
	const quote = (comment: GhPrReviewComment): void => {
		const path = workspaceReviewPath(comment.path);
		if (!path) return;
		const displayContext = createFileQuoteContext({
			path,
			quote: comment.diffHunk,
			language: "diff",
			comment: `PR #${number} review by @${comment.author.login}:\n${comment.body}`,
		});
		window.dispatchEvent(new CustomEvent("musepi-gui-quote-append", { detail: { text: "", displayContext } }));
	};
	return (
		<div className="gui-pr-detail-section gui-pr-review-discussions">
			<span className="gui-pr-detail-label">{t("pr review discussions {count}", { count: threads.length })}</span>
			{error && (
				<p className="gui-pr-review-error" role="status">
					{t("pr review comments unavailable")}: {error}
				</p>
			)}
			{threads.map(({ root, replies }) => {
				const path = workspaceReviewPath(root.path);
				const canOpen = path !== null && root.side === "RIGHT" && root.line !== null && !root.outdated;
				return (
					<article key={root.id} className="gui-pr-review-thread">
						<div className="gui-pr-review-location">
							<span className="gui-pr-review-path">
								{root.path}
								{root.line !== null ? `:${root.line}` : ""}
							</span>
							{root.outdated && <span className="gui-pr-review-outdated">{t("pr review outdated")}</span>}
						</div>
						<ReviewCommentBody comment={root} />
						<div className="gui-pr-review-actions">
							<button
								type="button"
								className="gui-pane-action gui-pr-review-open"
								disabled={!canOpen}
								title={canOpen ? t("pr open code at line") : t("pr review line unavailable")}
								onClick={() => {
									if (!canOpen || !path || root.line === null) return;
									window.dispatchEvent(
										new CustomEvent("musepi-open-file", {
											detail: { path, line: root.line, column: 1, pin: true },
										}),
									);
								}}
							>
								<Icon name="code" className="h-3.5 w-3.5" />
								<span>{t("pr open code")}</span>
							</button>
							<button
								type="button"
								className="gui-pane-action gui-pr-review-quote"
								disabled={!path}
								onClick={() => quote(root)}
							>
								<Icon name="chat-1" className="h-3.5 w-3.5" />
								<span>{t("pr quote review")}</span>
							</button>
							{root.url && (
								<button
									type="button"
									className="gui-pane-action"
									onClick={() => void openExternalUrl(root.url)}
								>
									<Icon name="external-link" className="h-3.5 w-3.5" />
									<span>{t("open in browser")}</span>
								</button>
							)}
						</div>
						{root.diffHunk && (
							<details className="gui-pr-review-diff">
								<summary>{t("pr review diff")}</summary>
								<pre>{root.diffHunk}</pre>
							</details>
						)}
						{replies.map(reply => (
							<div key={reply.id} className="gui-pr-comment gui-pr-review-reply">
								<ReviewCommentBody comment={reply} />
							</div>
						))}
					</article>
				);
			})}
		</div>
	);
}

/** gh's statusCheckRollup is heterogeneous: CheckRun ({name, conclusion,
 *  status}) and StatusContext ({context, state}). Fold an entry to one of
 *  the three dot states, picking whichever field the entry actually has. */
function checkItemState(item: Record<string, unknown>): "success" | "failure" | "pending" {
	const conclusion = typeof item.conclusion === "string" ? item.conclusion : null;
	if (conclusion !== null) {
		if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conclusion)) return "success";
		if (["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion))
			return "failure";
		return "pending";
	}
	const state = typeof item.state === "string" ? item.state : "";
	if (["SUCCESS", "EXPECTED"].includes(state)) return "success";
	if (["FAILURE", "ERROR", "CANCELLED"].includes(state)) return "failure";
	return "pending";
}

function checkItemName(item: Record<string, unknown>): string {
	return typeof item.name === "string" ? item.name : typeof item.context === "string" ? item.context : "";
}

/** Per-check list inside the detail pane (the list row only has the rollup dot). */
function CheckItemList({ rollup }: { rollup: unknown }): ReactNode {
	if (!Array.isArray(rollup) || rollup.length === 0) return null;
	return (
		<div className="gui-pr-detail-section">
			{rollup.slice(0, 20).map((item, i) => {
				const rec = item as Record<string, unknown>;
				const state = checkItemState(rec);
				return (
					<span key={`${checkItemName(rec)}-${i}`} className="gui-pr-check-item">
						<span className={`gui-pr-check-dot gui-pr-check-dot--${state}`} aria-hidden="true" />
						{checkItemName(rec)}
					</span>
				);
			})}
		</div>
	);
}

/** Comment list shared by the PR and issue detail panes. */
function CommentList({ comments }: { comments: GhComment[] }): ReactNode {
	return (
		<div className="gui-pr-detail-section">
			<span className="gui-pr-detail-label">{t("pr comments {count}", { count: comments.length })}</span>
			{comments.length === 0 && <p className="gui-pr-comments-empty">{t("pr no comments")}</p>}
			{comments.slice(0, 20).map((c, i) => (
				<article key={`${c.author?.login ?? "comment"}-${i}`} className="gui-pr-comment">
					<span className="gui-pr-comment-meta">
						<strong>{c.author?.login}</strong>
						{c.createdAt && <span>{new Date(c.createdAt).toLocaleString()}</span>}
					</span>
					<div className="gui-pr-comment-body">
						<Markdown text={c.body} />
					</div>
				</article>
			))}
		</div>
	);
}

function CommentComposer({ busy, onSubmit }: { busy: boolean; onSubmit(body: string): Promise<boolean> }): ReactNode {
	const [draft, setDraft] = useState("");
	const submit = async (): Promise<void> => {
		const body = draft.trim();
		if (!body || busy) return;
		if (await onSubmit(body)) setDraft("");
	};
	return (
		<form
			className="gui-pr-comment-composer"
			onSubmit={event => {
				event.preventDefault();
				void submit();
			}}
		>
			<label>
				<span className="gui-pr-detail-label">{t("pr add comment")}</span>
				<textarea
					value={draft}
					onChange={event => setDraft(event.target.value)}
					onKeyDown={event => {
						if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey) || event.nativeEvent.isComposing)
							return;
						event.preventDefault();
						void submit();
					}}
					placeholder={t("pr comment placeholder")}
					rows={4}
					disabled={busy}
				/>
			</label>
			<button type="submit" className="gui-btn gui-pr-comment-submit" disabled={busy || !draft.trim()}>
				{busy ? (
					<Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" />
				) : (
					<Icon name="chat-1" className="h-3.5 w-3.5" />
				)}
				<span>{t("pr comment submit")}</span>
			</button>
		</form>
	);
}

function ReviewComposer({
	busy,
	onSubmit,
}: {
	busy: boolean;
	onSubmit(event: "approve" | "request-changes", body: string): Promise<boolean>;
}): ReactNode {
	const [draft, setDraft] = useState("");
	const submit = async (event: "approve" | "request-changes"): Promise<void> => {
		if (busy || (event === "request-changes" && !draft.trim())) return;
		if (await onSubmit(event, draft.trim())) setDraft("");
	};
	return (
		<div className="gui-pr-comment-composer gui-pr-review-composer">
			<label>
				<span className="gui-pr-detail-label">{t("pr submit review")}</span>
				<textarea
					value={draft}
					onChange={event => setDraft(event.target.value)}
					placeholder={t("pr review body placeholder")}
					rows={3}
					disabled={busy}
				/>
			</label>
			<div className="flex flex-wrap gap-2">
				<button
					type="button"
					className="gui-btn gui-pr-review-approve"
					disabled={busy}
					onClick={() => void submit("approve")}
				>
					{t("pr review approve")}
				</button>
				<button
					type="button"
					className="gui-btn gui-pr-review-request-changes"
					disabled={busy || !draft.trim()}
					onClick={() => void submit("request-changes")}
				>
					{t("pr review request changes")}
				</button>
			</div>
		</div>
	);
}

/** Comma-separated input → trimmed non-empty tokens (label/reviewer adds). */
function splitCsv(raw: string): string[] {
	return raw
		.split(",")
		.map(s => s.trim())
		.filter(s => s !== "");
}

/** PR detail preview: fetched per selected list row; hosts the actions the
 *  list doesn't have — merge (method picker + two-step confirm), close/reopen,
 *  label/reviewer adds. `onChanged` refreshes the parent list after a mutation. */
function PrDetail({
	rpc,
	cwd,
	number,
	onChanged,
}: {
	rpc: RpcClient;
	cwd: string;
	number: number;
	onChanged(): void;
}): ReactNode {
	const [detail, setDetail] = useState<GhPrDetail | null | undefined>(undefined);
	const [error, setError] = useState<string | null>(null);
	const [method, setMethod] = useState<"merge" | "squash" | "rebase">("squash");
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [labelInput, setLabelInput] = useState("");
	const [reviewerInput, setReviewerInput] = useState("");
	const requestSeq = useRef(0);
	const mounted = useRef(true);
	useEffect(() => {
		return () => {
			mounted.current = false;
			requestSeq.current++;
		};
	}, []);
	const load = useCallback((): void => {
		if (!mounted.current) return;
		const seq = ++requestSeq.current;
		setDetail(undefined);
		setError(null);
		void rpc
			.request<{ pr?: GhPrDetail | null; error?: string }>("github.prView", { cwd, number })
			.then(res => {
				if (seq !== requestSeq.current) return;
				if (res?.error) setError(res.error);
				else setDetail(res?.pr ?? null);
			})
			.catch(() => {
				if (seq === requestSeq.current) setError(t("general.requestFailed"));
			});
	}, [rpc, cwd, number]);
	useEffect(load, [load]);
	const act = useCallback(
		async (call: () => Promise<{ ok?: boolean; error?: string } | null>): Promise<void> => {
			if (busy) return;
			setBusy(true);
			setActionError(null);
			try {
				const res = await call();
				if (res?.ok) {
					onChanged();
					load();
				} else {
					setActionError(res?.error ?? t("general.requestFailed"));
				}
			} finally {
				setBusy(false);
				setConfirming(false);
			}
		},
		[busy, onChanged, load],
	);
	const addLabels = (): void => {
		const labels = splitCsv(labelInput);
		if (labels.length === 0) return;
		setLabelInput("");
		void act(() =>
			rpc.request<{ ok?: boolean; error?: string }>("github.prEdit", { cwd, number, addLabels }).catch(() => null),
		);
	};
	const addReviewers = (): void => {
		const reviewers = splitCsv(reviewerInput);
		if (reviewers.length === 0) return;
		setReviewerInput("");
		void act(() =>
			rpc
				.request<{ ok?: boolean; error?: string }>("github.prEdit", { cwd, number, addReviewers })
				.catch(() => null),
		);
	};
	const removeLabel = (name: string): void => {
		void act(() =>
			rpc
				.request<{ ok?: boolean; error?: string }>("github.prEdit", { cwd, number, removeLabels: [name] })
				.catch(() => null),
		);
	};
	const removeReviewer = (login: string): void => {
		void act(() =>
			rpc
				.request<{ ok?: boolean; error?: string }>("github.prEdit", { cwd, number, removeReviewers: [login] })
				.catch(() => null),
		);
	};
	const postComment = async (body: string): Promise<boolean> => {
		if (busy) return false;
		setBusy(true);
		setActionError(null);
		try {
			const res = await rpc
				.request<{ ok?: boolean; error?: string }>("github.prComment", { cwd, number, body })
				.catch(() => null);
			if (!res?.ok) {
				setActionError(res?.error ?? t("general.requestFailed"));
				return false;
			}
			onChanged();
			if (mounted.current) load();
			return true;
		} finally {
			setBusy(false);
		}
	};
	const postReview = async (event: "approve" | "request-changes", body: string): Promise<boolean> => {
		if (busy) return false;
		setBusy(true);
		setActionError(null);
		try {
			const res = await rpc
				.request<{ ok?: boolean; error?: string }>("github.prReview", { cwd, number, event, body })
				.catch(() => null);
			if (!res?.ok) {
				setActionError(res?.error ?? t("general.requestFailed"));
				return false;
			}
			onChanged();
			if (mounted.current) load();
			return true;
		} finally {
			setBusy(false);
		}
	};
	if (error) return <div className="gui-pr-detail gui-pr-error">{error}</div>;
	if (detail === undefined)
		return (
			<div className="gui-pr-detail" aria-busy="true">
				{[0, 1, 2].map(i => (
					<div key={i} className="gui-skeleton-row" />
				))}
			</div>
		);
	if (detail === null) return null;
	const open = detail.state === "OPEN";
	const methodOptions: { value: "merge" | "squash" | "rebase"; label: string }[] = [
		{ value: "merge", label: t("pr merge method merge") },
		{ value: "squash", label: t("pr merge method squash") },
		{ value: "rebase", label: t("pr merge method rebase") },
	];
	return (
		<div className="gui-pr-detail">
			<div className="flex min-w-0 items-center gap-2">
				<span className={`gui-changes-badge gui-pr-badge--${prVisualState(detail)}`}>
					{detail.isDraft ? "D" : detail.state === "MERGED" ? "M" : detail.state === "CLOSED" ? "X" : "O"}
				</span>
				<span className="gui-pr-detail-title min-w-0 flex-1 text-[13px] font-medium">
					<span className="text-[var(--color-text-faint)]">#{detail.number}</span> {detail.title}
				</span>
			</div>
			<div className="gui-pr-meta">
				{detail.author?.login} · {detail.headRefName} → {detail.baseRefName}
				{detail.createdAt && <> · {new Date(detail.createdAt).toLocaleDateString()}</>}
			</div>
			<div className="gui-pr-meta">
				<PrChecks rollup={detail.statusCheckRollup} />
				<PrMergeLine pr={detail} />
				<PrDiffStat pr={detail} showFiles />
			</div>
			<PrChecksList rpc={rpc} cwd={cwd} number={detail.number} />
			<CheckItemList rollup={detail.statusCheckRollup} />
			{detail.labels.length > 0 && (
				<div className="flex flex-wrap gap-1">
					{detail.labels.map(label => (
						<span
							key={label.name}
							className="gui-issue-label"
							style={{
								background: `#${label.color}22`,
								color: `#${label.color}`,
								borderColor: `#${label.color}44`,
							}}
						>
							{label.name}
							{open && (
								<button
									type="button"
									className="gui-chip-x"
									title={`${t("general.remove")} ${label.name}`}
									aria-label={`${t("general.remove")} ${label.name}`}
									onClick={() => removeLabel(label.name)}
								>
									×
								</button>
							)}
						</span>
					))}
				</div>
			)}
			{(detail.reviewers.length > 0 || detail.assignees.length > 0) && (
				<div className="gui-pr-meta">
					{detail.reviewers.length > 0 && (
						<span className="flex flex-wrap items-center gap-1">
							{t("pr reviewers")}:
							{detail.reviewers.map(r => (
								<span key={r.login} className="gui-issue-label">
									{r.login}
									{open && (
										<button
											type="button"
											className="gui-chip-x"
											title={`${t("general.remove")} ${r.login}`}
											aria-label={`${t("general.remove")} ${r.login}`}
											onClick={() => removeReviewer(r.login)}
										>
											×
										</button>
									)}
								</span>
							))}
						</span>
					)}
					{detail.assignees.length > 0 && (
						<span>
							{t("pr assignees")}: {detail.assignees.map(a => a.login).join(", ")}
						</span>
					)}
				</div>
			)}
			<div className="gui-pr-detail-body">
				<Markdown text={detail.body?.trim() || t("pr no description")} />
			</div>
			<ReviewList reviews={detail.reviews ?? []} />
			<ReviewCommentList
				number={detail.number}
				comments={detail.reviewComments ?? []}
				error={detail.reviewCommentsError}
			/>
			<CommentList comments={detail.comments} />
			{open && !detail.isDraft && <ReviewComposer busy={busy} onSubmit={postReview} />}
			<CommentComposer busy={busy} onSubmit={postComment} />
			{open && !detail.isDraft && (
				<div className="gui-pr-merge-row">
					<select
						value={method}
						onChange={e => setMethod(e.target.value as "merge" | "squash" | "rebase")}
						aria-label={t("pr merge")}
						title={t("pr merge")}
					>
						{methodOptions.map(o => (
							<option key={o.value} value={o.value}>
								{o.label}
							</option>
						))}
					</select>
					<button
						type="button"
						className="gui-pane-action !w-auto px-2"
						disabled={busy}
						onClick={() => {
							if (!confirming) {
								setConfirming(true);
								return;
							}
							void act(() =>
								rpc
									.request<{ ok?: boolean; error?: string }>("github.prMerge", {
										cwd,
										number,
										method,
									})
									.catch(() => null),
							);
						}}
					>
						{busy ? (
							<Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" />
						) : (
							<Icon name="git-pull-request" className="h-3.5 w-3.5" />
						)}
						<span>{confirming ? t("pr merge confirm", { number: detail.number }) : t("pr merge")}</span>
					</button>
				</div>
			)}
			<div className="gui-pr-actions">
				{open ? (
					<button
						type="button"
						className="gui-pane-action !w-auto px-2"
						disabled={busy}
						onClick={() =>
							void act(() =>
								rpc
									.request<{ ok?: boolean; error?: string }>("github.prState", {
										cwd,
										number,
										state: "closed",
									})
									.catch(() => null),
							)
						}
					>
						<span>{t("pr close")}</span>
					</button>
				) : (
					<button
						type="button"
						className="gui-pane-action !w-auto px-2"
						disabled={busy}
						onClick={() =>
							void act(() =>
								rpc
									.request<{ ok?: boolean; error?: string }>("github.prState", {
										cwd,
										number,
										state: "open",
									})
									.catch(() => null),
							)
						}
					>
						<span>{t("pr reopen")}</span>
					</button>
				)}
				<button
					type="button"
					className="gui-pane-action !w-auto px-2"
					onClick={() => void openExternalUrl(detail.url)}
				>
					<Icon name="external-link" className="h-3.5 w-3.5" />
					<span>{t("open in browser")}</span>
				</button>
				<button
					type="button"
					className="gui-pane-action !w-auto px-2"
					onClick={() => void copyToClipboard(detail.url)}
				>
					<Icon name="clipboard" className="h-3.5 w-3.5" />
					<span>{t("copy link")}</span>
				</button>
			</div>
			{open && (
				<div className="gui-pr-merge-row">
					<input
						className="gui-pr-add-input"
						value={labelInput}
						onChange={e => setLabelInput(e.target.value)}
						onKeyDown={e => {
							if (e.key === "Enter") addLabels();
						}}
						placeholder={t("pr add labels placeholder")}
						aria-label={t("pr add labels placeholder")}
					/>
					<input
						className="gui-pr-add-input"
						value={reviewerInput}
						onChange={e => setReviewerInput(e.target.value)}
						onKeyDown={e => {
							if (e.key === "Enter") addReviewers();
						}}
						placeholder={t("pr add reviewers placeholder")}
						aria-label={t("pr add reviewers placeholder")}
					/>
				</div>
			)}
			{actionError && <div className="gui-pr-error">{actionError}</div>}
		</div>
	);
}

/** Create-as-draft preference (last choice wins, ready by default). */
const CREATE_AS_DRAFT_KEY = "musepi-gui-pr-draft";
function readCreateAsDraft(): boolean {
	try {
		return localStorage.getItem(CREATE_AS_DRAFT_KEY) === "1";
	} catch {
		return false;
	}
}

/** Prefer main → master → first branch for the create form's base. */
function pickDefaultBase(branches: string[]): string {
	if (branches.includes("main")) return "main";
	if (branches.includes("master")) return "master";
	return branches[0] ?? "";
}

/** Create form for a branch that has no PR yet: title (derived from the
 *  branch name, editable), body, base branch, remembered draft switch.
 *  Push first, then create — a PR for an unpushed branch fails anyway. */
function PrCreateForm({
	rpc,
	cwd,
	branch,
	ahead,
	branches,
	onCreated,
}: {
	rpc: RpcClient;
	cwd: string;
	branch: string | null;
	ahead: number;
	branches: string[];
	onCreated(url: string): void;
}): ReactNode {
	const [title, setTitle] = useState(() => (branch ? branchToTitle(branch) : ""));
	useEffect(() => {
		setTitle(branch ? branchToTitle(branch) : "");
	}, [branch]);
	const [body, setBody] = useState("");
	const [base, setBase] = useState(() => pickDefaultBase(branches));
	useEffect(() => {
		setBase(pickDefaultBase(branches));
	}, [branches]);
	const [draft, setDraft] = useState<boolean>(readCreateAsDraft);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const create = async (): Promise<void> => {
		if (!title.trim() || busy) return;
		setBusy(true);
		setError(null);
		try {
			const push = await rpc.request<{ ok?: boolean; error?: string }>("git.push", { cwd }).catch(() => null);
			if (push && push.ok === false) {
				setError(push.error ?? "git push failed");
				return;
			}
			const res = await rpc
				.request<{ url?: string; error?: string }>("github.prCreate", {
					cwd,
					title: title.trim(),
					body,
					base,
					draft,
				})
				.catch(() => null);
			if (res?.url) onCreated(res.url);
			else setError(res?.error ?? "gh pr create failed");
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="gui-pr-create">
			<div className="gui-pr-create-hint">
				{t("no pr for branch")}
				{ahead > 0 && (
					<span className="gui-pr-ahead">
						{t("pr ahead count", {
							count: ahead,
						})}
					</span>
				)}
			</div>
			<input
				className="gui-input w-full"
				value={title}
				onChange={e => setTitle(e.target.value)}
				placeholder={t("pr title placeholder")}
				aria-label={t("pr title placeholder")}
			/>
			<div className="gui-pr-create-row">
				<select
					className="gui-input gui-pr-base"
					value={base}
					onChange={e => setBase(e.target.value)}
					aria-label={t("pr base branch")}
					title={t("pr base branch")}
				>
					{branches.map(b => (
						<option key={b} value={b}>
							{b}
						</option>
					))}
				</select>
				<label className="gui-pr-draft">
					<input
						type="checkbox"
						checked={draft}
						onChange={e => {
							setDraft(e.target.checked);
							try {
								localStorage.setItem(CREATE_AS_DRAFT_KEY, e.target.checked ? "1" : "0");
							} catch {
								// convenience only
							}
						}}
					/>
					{t("create as draft")}
				</label>
			</div>
			<textarea
				className="gui-input gui-pr-body w-full"
				value={body}
				onChange={e => setBody(e.target.value)}
				placeholder={t("pr description")}
				aria-label={t("pr description")}
				rows={4}
			/>
			{error && <div className="gui-pr-error">{error}</div>}
			<button
				type="button"
				className="gui-pane-action !w-auto px-3"
				disabled={busy || !title.trim()}
				onClick={() => void create()}
			>
				{busy ? (
					<Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" />
				) : (
					<Icon name="git-pull-request" className="h-3.5 w-3.5" />
				)}
				<span>{t("push and create")}</span>
			</button>
		</div>
	);
}

/** PR tab: the current branch's PR card (or the create form when there is
 *  none) over the repo's open PR list. All gh calls go through the daemon
 *  with the machine's own credentials. */
const PR_STATE_SEGMENTS: SegmentedOption<"open" | "closed" | "merged" | "all">[] = [
	{ value: "open", label: t("state open") },
	{ value: "closed", label: t("state closed") },
	{ value: "merged", label: t("state merged") },
	{ value: "all", label: t("state all") },
];

/** One row of the scope tree: label, count, and the selection it drives. */
function ScopeRow({
	label,
	count,
	active,
	onSelect,
}: {
	label: string;
	count: number;
	active: boolean;
	onSelect(): void;
}): ReactNode {
	return (
		<button
			type="button"
			className={`gui-side-panel-row${active ? " gui-side-panel-row--active" : ""}`}
			aria-pressed={active}
			onClick={onSelect}
		>
			<span className="gui-pr-scope-label">{label}</span>
			<span className="gui-pr-scope-count">{count}</span>
		</button>
	);
}

/**
 * The scope a row belongs to, derived from data the list already carries, never
 * from a second request: `mine` and `reviewing` read `author` and
 * `reviewRequests`, `assigned` reads `assignees`, and the state rows read
 * `state`/`isDraft`. Deriving them here keeps the counts honest — each number is
 * the size of the list you would get by clicking it, not a server estimate that
 * can disagree with the filter.
 */
type PrScope = "all" | "open" | "merged" | "closed" | "draft" | "mine" | "assigned" | "reviewing";

const PR_SCOPE_ORDER: { scope: PrScope; labelKey: string }[] = [
	{ scope: "open", labelKey: "state open" },
	{ scope: "draft", labelKey: "pr scope draft" },
	{ scope: "merged", labelKey: "state merged" },
	{ scope: "closed", labelKey: "state closed" },
	{ scope: "mine", labelKey: "pr scope mine" },
	{ scope: "assigned", labelKey: "pr scope assigned" },
	{ scope: "reviewing", labelKey: "pr scope reviewing" },
];

/** Does `pr` belong to `scope`? `all` is the escape hatch; the rest are exact. */
function inScope(pr: GhPr, scope: PrScope, viewer: string | null): boolean {
	switch (scope) {
		case "all":
			return true;
		case "open":
			return pr.state === "OPEN" && !pr.isDraft;
		case "draft":
			return pr.state === "OPEN" && pr.isDraft;
		case "merged":
			return pr.state === "MERGED";
		case "closed":
			return pr.state === "CLOSED";
		case "mine":
			return viewer !== null && pr.author?.login === viewer;
		case "assigned":
			return (pr.assignees ?? []).some(a => a.login === viewer);
		case "reviewing":
			return (pr.reviewRequests ?? []).some(r => r.login === viewer || r.slug !== undefined);
	}
}

function useNarrowPrPane(): { narrow: boolean; paneRef: (element: HTMLDivElement | null) => void } {
	const [element, setElement] = useState<HTMLDivElement | null>(null);
	const [narrow, setNarrow] = useState(false);
	useEffect(() => {
		if (!element) return;
		const update = (width: number): void => {
			if (width > 0) setNarrow(width < 960);
		};
		const observer = new ResizeObserver(entries => {
			const entry = entries[0];
			if (entry) update(entry.contentRect.width);
		});
		observer.observe(element);
		update(element.clientWidth);
		return () => observer.disconnect();
	}, [element]);
	return { narrow, paneRef: setElement };
}

function PrWorkspace({
	narrow,
	itemLabel,
	filters,
	scopeTree,
	notice,
	list,
	detail,
}: {
	narrow: boolean;
	itemLabel: string;
	filters: ReactNode;
	/** The scope tree (state + people). Hidden in the narrow layout, where the
	 *  filter row's segmented control is the reachable path instead. */
	scopeTree?: ReactNode;
	notice?: ReactNode;
	list: ReactNode;
	detail: ReactNode;
}): ReactNode {
	const [listOpen, setListOpen] = useState(false);
	const listButtonRef = useRef<HTMLButtonElement | null>(null);
	useEffect(() => setListOpen(false), [narrow]);
	return (
		<>
			<div className="gui-pr-filter-row">
				{narrow && (
					<button
						ref={listButtonRef}
						type="button"
						className="gui-pr-list-toggle"
						aria-expanded={listOpen}
						aria-label={itemLabel}
						onClick={() => setListOpen(open => !open)}
					>
						<Icon name="list-check-2" className="h-3.5 w-3.5" />
						<span>{itemLabel}</span>
						<Icon name="arrow-down-s" className="h-3.5 w-3.5" />
					</button>
				)}
				<div className="gui-issue-filters">{filters}</div>
			</div>
			{notice}
			<div
				className={`gui-pr-workspace${narrow ? " gui-pr-workspace--narrow" : ""}${scopeTree ? " gui-pr-workspace--scope" : ""}`}
			>
				{!narrow && scopeTree ? <FadeScroll className="gui-pr-scope-tree">{scopeTree}</FadeScroll> : null}
				{!narrow && <FadeScroll className="gui-pr-list">{list}</FadeScroll>}
				<FadeScroll className="gui-pr-detail-pane">{detail}</FadeScroll>
				{narrow && (
					<MenuPopup
						open={listOpen}
						className="gui-pr-list-popup"
						anchor={listButtonRef.current}
						onOpenChange={setListOpen}
					>
						<FadeScroll
							className="gui-pr-list"
							onClick={event => {
								if ((event.target as HTMLElement).closest(".gui-pr-list-row")) setListOpen(false);
							}}
						>
							{list}
						</FadeScroll>
					</MenuPopup>
				)}
			</div>
		</>
	);
}

const LIST_FOCUS_REFRESH_MS = 60_000;

/** Initial load plus focus recovery for long-lived board panes. The request
 * sequence inside each loader still prevents an older response from winning. */
function useFocusRefreshedLoad(load: () => void): () => void {
	const lastRequestedAt = useRef(0);
	const request = useCallback((): void => {
		lastRequestedAt.current = Date.now();
		load();
	}, [load]);
	useEffect(request, [request]);
	useEffect(() => {
		const onFocus = (): void => {
			if (Date.now() - lastRequestedAt.current >= LIST_FOCUS_REFRESH_MS) request();
		};
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [request]);
	return request;
}

function PrPane({ rpc, cwd, query }: { rpc: RpcClient; cwd: string; query: string }): ReactNode {
	const [data, setData] = useState<{
		pr: GhPr | null;
		prs: GhPr[];
		branch: string | null;
		ahead: number;
		branches: string[];
	} | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [selectedPr, setSelectedPr] = useState<number | null>(null);
	const [prState, setPrState] = useState<"open" | "closed" | "merged" | "all">("all");
	/** The authenticated GitHub login, or null when gh cannot say who it is. */
	const [viewer, setViewer] = useState<string | null>(null);
	const listRequestSeq = useRef(0);
	const { narrow, paneRef } = useNarrowPrPane();
	const load = useCallback((): void => {
		const seq = ++listRequestSeq.current;
		void Promise.all([
			rpc.request<{ pr?: GhPr | null; error?: string }>("github.prStatus", { cwd }).catch(() => null),
			rpc.request<{ prs?: GhPr[]; error?: string }>("github.prs", { cwd, state: prState }).catch(() => null),
			rpc
				.request<{ branch?: string | null; ahead?: number; error?: string }>("git.status", { cwd })
				.catch(() => null),
			rpc.request<{ branches?: string[]; error?: string }>("git.branches", { cwd }).catch(() => null),
			rpc.request<{ login?: string; authenticated?: boolean }>("github.authStatus", {}).catch(() => null),
		]).then(([statusRes, listRes, gitRes, branchesRes, authRes]) => {
			if (seq !== listRequestSeq.current) return;
			// A null slot means the RPC itself failed at the transport/daemon
			// layer — without this the pane silently renders "no PR → create
			// form" while gh is actually broken or unreachable.
			setError(
				statusRes === null || listRes === null
					? t("general.requestFailed")
					: (statusRes.error ?? listRes.error ?? null),
			);
			setData({
				pr: statusRes?.pr === undefined ? null : statusRes.pr,
				prs: listRes?.prs ?? [],
				branch: gitRes?.branch ?? null,
				ahead: gitRes?.ahead ?? 0,
				branches: branchesRes?.branches ?? [],
			});
			// The viewer names "mine" / "assigned" / "reviewing". Without a login
			// those three scopes are empty rather than guessed: matching nothing is
			// honest, while matching everyone would silently widen the filter.
			setViewer(authRes?.authenticated && authRes.login ? authRes.login : null);
		});
	}, [rpc, cwd, prState]);
	const refresh = useFocusRefreshedLoad(load);
	const pr = data?.pr ?? null;
	/** The scope tree narrows the fetched list; the fetch itself stays one
	 *  request per state (`prState`), and the tree filters what it returned. A
	 *  scope whose count is zero is still listed with its 0 — hiding it would
	 *  make the tree change shape as data arrives. */
	const [scope, setScope] = useState<PrScope>("open");
	/** Bulk selection. A Set of PR numbers, mirrored from the rows the reader can
	 *  currently see — selecting rows and then narrowing the scope keeps the
	 *  selection intact but the ACTION only ever targets visible rows, so a
	 *  hidden leftover can never be closed by a bulk move nobody saw. */
	const [selected, setSelected] = useState<Set<number>>(() => new Set());
	const [bulkBusy, setBulkBusy] = useState(false);
	// 搜索词过滤（编号/标题）；链接形态不改列表，交给「打开链接」行。
	const filteredPrs = (data?.prs ?? [])
		.filter(p2 => matchesQuery(query, p2.number, p2.title))
		.filter(p2 => inScope(p2, scope, viewer));
	useEffect(() => {
		const visible = (data?.prs ?? []).filter(item => matchesQuery(query, item.number, item.title));
		setSelectedPr(current =>
			visible.some(item => item.number === current) ? current : (visible[0]?.number ?? null),
		);
	}, [data, query]);
	const linkQuery = isLinkQuery(query);
	const allPrs = data?.prs ?? [];
	const selectedVisible = filteredPrs.filter(p2 => selected.has(p2.number));
	const toggleSelected = (number: number): void => {
		setSelected(current => {
			const next = new Set(current);
			if (next.has(number)) next.delete(number);
			else next.add(number);
			return next;
		});
	};
	/** Bulk close runs one `pr close` per PR: gh has no batch verb, and a partial
	 *  failure must leave the successful ones closed rather than reporting the
	 *  whole move as failed. */
	const closeSelected = async (): Promise<void> => {
		if (bulkBusy || selectedVisible.length === 0) return;
		setBulkBusy(true);
		const results = await Promise.all(
			selectedVisible.map(item =>
				rpc
					.request<{ ok?: boolean; error?: string }>("github.prState", {
						cwd,
						number: item.number,
						state: "closed",
					})
					.catch(() => ({ error: "request failed" })),
			),
		);
		const failed = results.filter(result => result.error !== undefined).length;
		setBulkBusy(false);
		setSelected(new Set());
		refresh();
		if (failed > 0) setError(t("pr bulk partial failure", { failed, total: results.length }));
	};
	// Counts come from the SAME predicates the rows use, so a number and the
	// list behind it can never disagree.
	const scopeCount = (target: PrScope): number => allPrs.filter(p2 => inScope(p2, target, viewer)).length;
	const scopeTree = (
		<div className="gui-pr-scope" role="group" aria-label={t("pr scope filter")}>
			<div className="gui-pr-scope-heading">{t("pr scope state")}</div>
			{PR_SCOPE_ORDER.slice(0, 4).map(entry => (
				<ScopeRow
					key={entry.scope}
					label={t(entry.labelKey as TranslationKey)}
					count={scopeCount(entry.scope)}
					active={scope === entry.scope}
					onSelect={() => setScope(entry.scope)}
				/>
			))}
			<div className="gui-pr-scope-heading">{t("pr scope people")}</div>
			{PR_SCOPE_ORDER.slice(4).map(entry => (
				<ScopeRow
					key={entry.scope}
					label={t(entry.labelKey as TranslationKey)}
					count={scopeCount(entry.scope)}
					active={scope === entry.scope}
					onSelect={() => setScope(entry.scope)}
				/>
			))}
			<ScopeRow
				label={t("state all")}
				count={allPrs.length}
				active={scope === "all"}
				onSelect={() => setScope("all")}
			/>
		</div>
	);
	return (
		<div ref={paneRef} className="gui-pr-pane">
			<PrWorkspace
				narrow={narrow}
				scopeTree={scopeTree}
				notice={error ? <div className="gui-pr-load-state gui-pr-error">{error}</div> : undefined}
				itemLabel={selectedPr === null ? t("pr select detail") : `#${selectedPr}`}
				filters={
					<>
						<Segmented<"open" | "closed" | "merged" | "all">
							ariaLabel={t("settings.pullRequests")}
							value={prState}
							options={PR_STATE_SEGMENTS}
							onChange={setPrState}
						/>
						<button type="button" className="gui-pane-action !w-auto px-2" onClick={refresh}>
							<Icon name="refresh" className="h-3.5 w-3.5" />
							<span>{t("settings.refresh")}</span>
						</button>
					</>
				}
				list={
					data ? (
						<>
							{selectedVisible.length > 0 && (
								<div className="gui-pr-bulk" role="group" aria-label={t("pr bulk actions")}>
									<span className="gui-pr-bulk-count">
										{t("pr bulk selected", { count: selectedVisible.length })}
									</span>
									<button
										type="button"
										className="gui-pane-action !w-auto px-2"
										disabled={bulkBusy}
										onClick={() => void closeSelected()}
									>
										<Icon name="close" className="h-3.5 w-3.5" />
										<span>{t("state closed")}</span>
									</button>
									<button
										type="button"
										className="gui-pane-action !w-auto px-2"
										onClick={() => setSelected(new Set())}
									>
										<span>{t("pr bulk clear")}</span>
									</button>
								</div>
							)}
							{pr ? (
								<div className="gui-pr-card">
									<div className="flex min-w-0 items-center gap-2">
										<span className={`gui-changes-badge gui-pr-badge--${prVisualState(pr)}`}>
											{pr.isDraft ? "D" : pr.state === "MERGED" ? "M" : pr.state === "CLOSED" ? "X" : "O"}
										</span>
										<span className="min-w-0 flex-1 truncate text-[13px] font-medium">
											<span className="text-[var(--color-text-faint)]">#{pr.number}</span> {pr.title}
										</span>
									</div>
									<div className="gui-pr-meta">
										<PrChecks rollup={pr.statusCheckRollup} />
										<PrMergeLine pr={pr} />
									</div>
									<div className="gui-pr-actions">
										<button
											type="button"
											className="gui-pane-action !w-auto px-2"
											onClick={() => void openExternalUrl(pr.url)}
										>
											<Icon name="external-link" className="h-3.5 w-3.5" />
											<span>{t("open in browser")}</span>
										</button>
										<button
											type="button"
											className="gui-pane-action !w-auto px-2"
											onClick={() => void copyToClipboard(pr.url)}
										>
											<Icon name="clipboard" className="h-3.5 w-3.5" />
											<span>{t("copy link")}</span>
										</button>
									</div>
								</div>
							) : (
								<PrCreateForm
									rpc={rpc}
									cwd={cwd}
									branch={data.branch}
									ahead={data.ahead}
									branches={data.branches.filter(b => b !== data.branch)}
									onCreated={url => {
										refresh();
										void openExternalUrl(url);
									}}
								/>
							)}
							{linkQuery && (
								<div className="m-1.5">
									<button
										type="button"
										className="gui-changes-row"
										onClick={() => void openExternalUrl(query.trim())}
									>
										<Icon name="external-link" className="h-3.5 w-3.5 flex-shrink-0" />
										<span className="min-w-0 flex-1 truncate text-left">{t("general.prOpenLink")}</span>
										<span className="flex-shrink-0 text-[10.5px] text-[var(--color-text-faint)]">
											{query.trim()}
										</span>
									</button>
								</div>
							)}
							{filteredPrs.length > 0 && (
								<div className="m-1.5 rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)] p-1.5">
									{filteredPrs.map(pr => (
										<button
											key={pr.number}
											type="button"
											className={`gui-changes-row gui-pr-list-row${selectedPr === pr.number ? " gui-changes-row--active" : ""}${selected.has(pr.number) ? " gui-pr-list-row--checked" : ""}`}
											onClick={() => setSelectedPr(pr.number)}
										>
											<span
												role="checkbox"
												aria-checked={selected.has(pr.number)}
												aria-label={t("pr bulk select row", { number: pr.number })}
												tabIndex={0}
												className={`gui-pr-check${selected.has(pr.number) ? " gui-pr-check--on" : ""}`}
												onClick={event => {
													event.stopPropagation();
													toggleSelected(pr.number);
												}}
												onKeyDown={event => {
													if (event.key !== "Enter" && event.key !== " ") return;
													event.preventDefault();
													event.stopPropagation();
													toggleSelected(pr.number);
												}}
											>
												{selected.has(pr.number) ? <Icon name="check" className="h-3 w-3" /> : null}
											</span>
											<span className={`gui-changes-badge gui-pr-badge--${prVisualState(pr)}`}>
												{pr.isDraft ? "D" : pr.state === "MERGED" ? "M" : pr.state === "CLOSED" ? "X" : "O"}
											</span>
											{/* Title on its own line, meta on the next: as one flat row the
											 *  branch name and the diff counts competed for the same
											 *  space and painted on top of each other at every width. */}
											<span className="gui-pr-list-copy">
												<span className="gui-pr-list-title">
													<span className="text-[var(--color-text-faint)]">#{pr.number}</span> {pr.title}
												</span>
												<span className="gui-pr-list-meta">
													{rollupCheckState(pr.statusCheckRollup) !== null && (
														<span
															className={`gui-pr-check-dot gui-pr-check-dot--${rollupCheckState(pr.statusCheckRollup)}`}
															role="img"
															aria-label={t(
																(rollupCheckState(pr.statusCheckRollup) === "success"
																	? "pr checks passing"
																	: rollupCheckState(pr.statusCheckRollup) === "failure"
																		? "pr checks failing"
																		: "pr checks pending") as TranslationKey,
															)}
															title={t(
																(rollupCheckState(pr.statusCheckRollup) === "success"
																	? "pr checks passing"
																	: rollupCheckState(pr.statusCheckRollup) === "failure"
																		? "pr checks failing"
																		: "pr checks pending") as TranslationKey,
															)}
														/>
													)}
													{(pr.comments?.length ?? 0) > 0 && (
														<span className="flex flex-shrink-0 items-center gap-1 text-[10.5px] text-[var(--color-text-faint)]">
															<Icon name="chat-1" className="h-3 w-3" />
															{pr.comments?.length ?? 0}
														</span>
													)}
													<PrDiffStat pr={pr} />
													<span className="gui-pr-list-branches text-[10.5px] text-[var(--color-text-faint)]">
														{pr.headRefName} → {pr.baseRefName}
													</span>
												</span>
											</span>
										</button>
									))}
								</div>
							)}
						</>
					) : (
						<div className="min-h-0 flex-1 px-1 py-1" aria-busy="true">
							{[0, 1, 2, 3].map(i => (
								<div key={i} className="gui-skeleton-row" />
							))}
						</div>
					)
				}
				detail={
					data ? (
						selectedPr !== null ? (
							<PrDetail key={selectedPr} rpc={rpc} cwd={cwd} number={selectedPr} onChanged={refresh} />
						) : (
							<div className="gui-pr-detail-empty">{t("pr select detail")}</div>
						)
					) : (
						<div className="min-h-0 flex-1 px-1 py-1" aria-busy="true">
							{[0, 1, 2, 3].map(i => (
								<div key={i} className="gui-skeleton-row" />
							))}
						</div>
					)
				}
			/>
		</div>
	);
}

/** Issue row from the daemon github.issues RPC (gh --json passthrough). */
interface GhIssue {
	number: number;
	title: string;
	state: string;
	author: { login: string };
	labels: { name: string; color: string }[];
	updatedAt: string;
	url: string;
	comments: unknown[];
}

const ISSUE_STATE_SEGMENTS: SegmentedOption<"open" | "closed" | "all">[] = [
	{ value: "open", label: t("state open") },
	{ value: "closed", label: t("state closed") },
	{ value: "all", label: t("state all") },
];

/** Full issue detail from `github.issueView`. */
interface GhIssueDetail extends GhIssue {
	body: string;
	assignees: { login: string }[];
	comments: GhComment[];
	createdAt?: string;
	closedAt?: string | null;
}

/** Issue detail preview: body, labels, assignees, comments, close/reopen. */
function IssueDetail({
	rpc,
	cwd,
	number,
	onChanged,
}: {
	rpc: RpcClient;
	cwd: string;
	number: number;
	onChanged(): void;
}): ReactNode {
	const [detail, setDetail] = useState<GhIssueDetail | null | undefined>(undefined);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const requestSeq = useRef(0);
	const mounted = useRef(true);
	useEffect(() => {
		return () => {
			mounted.current = false;
			requestSeq.current++;
		};
	}, []);
	const load = useCallback((): void => {
		if (!mounted.current) return;
		const seq = ++requestSeq.current;
		setDetail(undefined);
		setError(null);
		void rpc
			.request<{ issue?: GhIssueDetail | null; error?: string }>("github.issueView", { cwd, number })
			.then(res => {
				if (seq !== requestSeq.current) return;
				if (res?.error) setError(res.error);
				else setDetail(res?.issue ?? null);
			})
			.catch(() => {
				if (seq === requestSeq.current) setError(t("general.requestFailed"));
			});
	}, [rpc, cwd, number]);
	useEffect(load, [load]);
	const toggleState = async (): Promise<void> => {
		if (busy || !detail) return;
		setBusy(true);
		setActionError(null);
		try {
			const res = await rpc
				.request<{ ok?: boolean; error?: string }>("github.issueState", {
					cwd,
					number,
					state: isOpenState(detail.state) ? "closed" : "open",
				})
				.catch(() => null);
			if (res?.ok) {
				onChanged();
				load();
			} else {
				setActionError(res?.error ?? t("general.requestFailed"));
			}
		} finally {
			setBusy(false);
		}
	};
	const postComment = async (body: string): Promise<boolean> => {
		if (busy) return false;
		setBusy(true);
		setActionError(null);
		try {
			const res = await rpc
				.request<{ ok?: boolean; error?: string }>("github.issueComment", { cwd, number, body })
				.catch(() => null);
			if (!res?.ok) {
				setActionError(res?.error ?? t("general.requestFailed"));
				return false;
			}
			onChanged();
			if (mounted.current) load();
			return true;
		} finally {
			setBusy(false);
		}
	};
	if (error) return <div className="gui-pr-detail gui-pr-error">{error}</div>;
	if (detail === undefined)
		return (
			<div className="gui-pr-detail" aria-busy="true">
				{[0, 1, 2].map(i => (
					<div key={i} className="gui-skeleton-row" />
				))}
			</div>
		);
	if (detail === null) return null;
	const open = isOpenState(detail.state);
	return (
		<div className="gui-pr-detail">
			<div className="flex min-w-0 items-center gap-2">
				<span className={`gui-changes-badge ${open ? "gui-pr-badge--open" : "gui-pr-badge--merged"}`}>
					{open ? "O" : "C"}
				</span>
				<span className="gui-pr-detail-title min-w-0 flex-1 text-[13px] font-medium">
					<span className="text-[var(--color-text-faint)]">#{detail.number}</span> {detail.title}
				</span>
			</div>
			<div className="gui-pr-meta">
				{detail.author?.login}
				{detail.assignees.length > 0 && (
					<span>
						{t("pr assignees")}: {detail.assignees.map(a => a.login).join(", ")}
					</span>
				)}
			</div>
			{detail.labels.length > 0 && (
				<div className="flex flex-wrap gap-1">
					{detail.labels.map(label => (
						<span
							key={label.name}
							className="gui-issue-label"
							style={{
								background: `#${label.color}22`,
								color: `#${label.color}`,
								borderColor: `#${label.color}44`,
							}}
						>
							{label.name}
						</span>
					))}
				</div>
			)}
			<div className="gui-pr-detail-body">
				<Markdown text={detail.body?.trim() || t("pr no description")} />
			</div>
			<CommentList comments={detail.comments} />
			<CommentComposer busy={busy} onSubmit={postComment} />
			<div className="gui-pr-actions">
				<button
					type="button"
					className="gui-pane-action !w-auto px-2"
					disabled={busy}
					onClick={() => void toggleState()}
				>
					<span>{open ? t("pr close") : t("pr reopen")}</span>
				</button>
				<button
					type="button"
					className="gui-pane-action !w-auto px-2"
					onClick={() => void openExternalUrl(detail.url)}
				>
					<Icon name="external-link" className="h-3.5 w-3.5" />
					<span>{t("open in browser")}</span>
				</button>
				<button
					type="button"
					className="gui-pane-action !w-auto px-2"
					onClick={() => void copyToClipboard(detail.url)}
				>
					<Icon name="clipboard" className="h-3.5 w-3.5" />
					<span>{t("copy link")}</span>
				</button>
			</div>
			{actionError && <div className="gui-pr-error">{actionError}</div>}
		</div>
	);
}

/** Issues subtab: state filter + the repo's issue list (gh CLI via the
 *  daemon, same credentials as the PR tab). */
function IssuesPane({ rpc, cwd, query }: { rpc: RpcClient; cwd: string; query: string }): ReactNode {
	const [state, setState] = useState<"open" | "closed" | "all">("open");
	const [labelFilter, setLabelFilter] = useState("");
	const [authorFilter, setAuthorFilter] = useState("");
	const [issues, setIssues] = useState<GhIssue[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [selectedIssue, setSelectedIssue] = useState<number | null>(null);
	const listRequestSeq = useRef(0);
	const { narrow, paneRef } = useNarrowPrPane();
	const load = useCallback((): void => {
		const seq = ++listRequestSeq.current;
		void rpc
			.request<{ issues?: GhIssue[]; error?: string }>("github.issues", {
				cwd,
				state,
				label: labelFilter.trim() || undefined,
				author: authorFilter.trim() || undefined,
			})
			.then(res => {
				if (seq !== listRequestSeq.current) return;
				setIssues(res?.issues ?? []);
				setError(res?.error ?? null);
			})
			.catch(err => {
				if (seq === listRequestSeq.current) setError(err instanceof Error ? err.message : String(err));
			});
	}, [rpc, cwd, state, labelFilter, authorFilter]);
	useFocusRefreshedLoad(load);
	const filteredIssues = (issues ?? []).filter(i => matchesQuery(query, i.number, i.title));
	useEffect(() => {
		const visible = (issues ?? []).filter(i => matchesQuery(query, i.number, i.title));
		setSelectedIssue(current => (visible.some(i => i.number === current) ? current : (visible[0]?.number ?? null)));
	}, [issues, query]);
	const linkQuery = isLinkQuery(query);
	return (
		<div ref={paneRef} className="gui-pr-pane">
			<PrWorkspace
				narrow={narrow}
				notice={error ? <div className="gui-pr-load-state gui-pr-error">{error}</div> : undefined}
				itemLabel={selectedIssue === null ? t("pr select detail") : `#${selectedIssue}`}
				filters={
					<>
						<input
							value={labelFilter}
							onChange={e => setLabelFilter(e.target.value)}
							placeholder={t("filter by label")}
							aria-label={t("filter by label")}
						/>
						<input
							value={authorFilter}
							onChange={e => setAuthorFilter(e.target.value)}
							placeholder={t("filter by author")}
							aria-label={t("filter by author")}
						/>
						<Segmented<"open" | "closed" | "all">
							ariaLabel={t("issues")}
							value={state}
							options={ISSUE_STATE_SEGMENTS}
							onChange={setState}
						/>
					</>
				}
				list={
					issues ? (
						<>
							{linkQuery && (
								<button
									type="button"
									className="gui-changes-row"
									onClick={() => void openExternalUrl(query.trim())}
								>
									<Icon name="external-link" className="h-3.5 w-3.5 flex-shrink-0" />
									<span className="min-w-0 flex-1 truncate text-left">{t("general.prOpenLink")}</span>
								</button>
							)}
							{filteredIssues.map(issue => (
								<button
									key={issue.number}
									type="button"
									className={`gui-changes-row gui-pr-list-row${selectedIssue === issue.number ? " gui-changes-row--active" : ""}`}
									onClick={() => setSelectedIssue(issue.number)}
								>
									<span
										className={`gui-changes-badge ${isOpenState(issue.state) ? "gui-pr-badge--open" : "gui-pr-badge--merged"}`}
									>
										{isOpenState(issue.state) ? "O" : "C"}
									</span>
									<span className="gui-pr-list-copy">
										<span className="gui-pr-list-title">
											<span className="text-[var(--color-text-faint)]">#{issue.number}</span> {issue.title}
										</span>
										<span className="gui-pr-list-meta">
											{issue.labels.slice(0, 2).map(label => (
												<span key={label.name} className="gui-issue-label">
													{label.name}
												</span>
											))}
											{issue.comments.length > 0 && (
												<span>
													<Icon name="chat-1" className="h-3 w-3" />
													{issue.comments.length}
												</span>
											)}
											<span>{new Date(issue.updatedAt).toLocaleDateString()}</span>
										</span>
									</span>
								</button>
							))}
							{filteredIssues.length === 0 && <div className="gui-pr-load-state">{t("no open issues")}</div>}
						</>
					) : (
						<div className="min-h-0 flex-1 px-1 py-1" aria-busy="true">
							{[0, 1, 2, 3].map(i => (
								<div key={i} className="gui-skeleton-row" />
							))}
						</div>
					)
				}
				detail={
					issues ? (
						selectedIssue !== null ? (
							<IssueDetail key={selectedIssue} rpc={rpc} cwd={cwd} number={selectedIssue} onChanged={load} />
						) : (
							<div className="gui-pr-detail-empty">{t("pr select detail")}</div>
						)
					) : (
						<div className="min-h-0 flex-1 px-1 py-1" aria-busy="true">
							{[0, 1, 2, 3].map(i => (
								<div key={i} className="gui-skeleton-row" />
							))}
						</div>
					)
				}
			/>
		</div>
	);
}

/** 搜索过滤：普通文本按标题子串过滤；`#123` 精确匹配编号；http(s) 链接不
 * 过滤列表，由面板渲染一行「打开链接」。 */
export function isOpenState(state: string): boolean {
	return state.toUpperCase() === "OPEN";
}

export function matchesQuery(query: string, number: number, title: string): boolean {
	const q = query.trim().toLowerCase();
	if (!q) return true;
	const num = /^#(\d+)$/.exec(query.trim());
	if (num) return number === Number(num[1]);
	return title.toLowerCase().includes(q);
}

export function isLinkQuery(query: string): boolean {
	return /^https?:\/\/\S+$/i.test(query.trim());
}

/** PR surface tabs: pull requests / issues (choice persisted locally). */
type PrCenterTab = "prs" | "issues";
const PR_CENTER_TAB_KEY = "musepi-gui-prcenter-tab";

/** PR/issue center body — hosted full-page by the main-view board page. */
export function PrCenter({ rpc, cwd }: { rpc: RpcClient; cwd: string }): ReactNode {
	const [tab, setTab] = useState<PrCenterTab>(() => {
		try {
			return localStorage.getItem(PR_CENTER_TAB_KEY) === "issues" ? "issues" : "prs";
		} catch {
			return "prs";
		}
	});
	// 搜索词在两个子页间共享：切换 tab 不换词，列表各自解释（编号/标题/链接）。
	const [query, setQuery] = useState("");
	const pick = (next: PrCenterTab): void => {
		setTab(next);
		try {
			localStorage.setItem(PR_CENTER_TAB_KEY, next);
		} catch {
			// convenience only
		}
	};
	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="gui-pr-toolbar">
				<div className="gui-pr-search-row">
					<SearchField
						className="gui-pr-search"
						value={query}
						onChange={setQuery}
						placeholder={t("general.prSearchPlaceholder")}
					/>
				</div>
				<div className="gui-pane-subtabs" role="tablist" aria-label={t("settings.pullRequests")}>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "prs"}
						className={`gui-pane-subtab${tab === "prs" ? " gui-pane-subtab--active" : ""}`}
						onClick={() => pick("prs")}
					>
						{t("pull requests")}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "issues"}
						className={`gui-pane-subtab${tab === "issues" ? " gui-pane-subtab--active" : ""}`}
						onClick={() => pick("issues")}
					>
						{t("issues")}
					</button>
				</div>
			</div>
			<div className="flex min-h-0 flex-1 flex-col">
				{tab === "prs" ? (
					<PrPane rpc={rpc} cwd={cwd} query={query} />
				) : (
					<IssuesPane rpc={rpc} cwd={cwd} query={query} />
				)}
			</div>
		</div>
	);
}
