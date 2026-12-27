/**
 * JobsPane — right-panel background-jobs surface: running/recent async jobs
 * with per-job cancel and the selected job's live output tail. Polls
 * `session.jobs` / `session.jobOutput` only while the host reports the pane
 * visible (the `jobs` channel), mirroring the panel open state.
 */
import type { RpcClient } from "@musepi/client-core";
import { replaceTabs, Segmented, stripAnsi, t } from "@musepi/client-core";
import { onStreamKinds } from "@musepi/client-core/src/lib/daemon-events-hub";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

/** One async job row from `session.jobs` (daemon wire shape). startTime is
 *  an epoch-ms number from the job manager; tolerate strings for robustness.
 *  `questionCount`/`toolCallId`/`outputBytes` come from the async job summary
 *  and are absent on daemons that predate background questions. */
interface JobItem {
	id: string;
	type: string;
	status: string;
	label: string;
	startTime: number | string;
	/** Background `question` job: how many questions await an answer. */
	questionCount?: number;
	toolCallId?: string;
	/** Bytes retained in the job's live-output ring. */
	outputBytes?: number;
}

/** `session.jobs` response: running/recent job lists + delivery counters. */
interface JobsData {
	running: JobItem[];
	recent: JobItem[];
	delivery?: { queued?: number; delivering?: boolean | number; pendingJobIds?: string[] };
}

/** Format a job startTime for the recent list (fallback: raw value). */
function fmtJobTime(ts: number | string): string {
	const date = new Date(ts);
	if (Number.isNaN(date.getTime())) return String(ts);
	return date.toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** Display window for a selected job's live output (characters). */
export const JOB_OUTPUT_TAIL_LIMIT = 4000;

/** Poll cadence while at least one background job is running (ms). */
const JOBS_POLL_INTERVAL_MS = 1000;
/** Relaxed fallback poll cadence when no background jobs are running (ms). */
const JOBS_IDLE_POLL_INTERVAL_MS = 10_000;

/** Settled jobs requested for the「全部」filter. The daemon defaults to 8
 *  (TUI `/jobs` parity), which made the option a quiet lie: 12 finished jobs
 *  in one session showed 8 and the missing ones looked like data loss. 50 is
 *  the retained-history window a panel can actually render (the pane
 *  scrolls); `session.jobs` answers from an in-memory list, so the payload
 *  stays small. */
const JOBS_RECENT_LIMIT = 50;

/** `session.jobOutput` takes a UTF-8 *byte* tail; a character is at most four
 *  bytes, so this window still holds JOB_OUTPUT_TAIL_LIMIT multi-byte
 *  characters before the display trim. */
const JOB_OUTPUT_TAIL_BYTES = JOB_OUTPUT_TAIL_LIMIT * 4;

/** Jobs-pane filter: live jobs only (default) or everything still retained. */
type JobsFilter = "running" | "all";

/** Live-output state for the selected job. Tagged by job id so a poll that
 *  lands after the selection changed cannot paint the previous job's text. */
interface JobOutputState {
	jobId: string | null;
	text: string;
	truncated: boolean;
	unavailable: boolean;
}

const EMPTY_JOB_OUTPUT: JobOutputState = { jobId: null, text: "", truncated: false, unavailable: false };

function clampJobOutput(text: string, limit: number): string {
	return text.length > limit ? text.slice(-limit) : text;
}

/**
 * Append a freshly polled tail to the accumulated output. Each poll returns
 * only the last `limit` characters, so the window slides as the job writes:
 * merge on the longest suffix/prefix overlap instead of concatenating (blind
 * appending duplicates the boundary) or replacing (that drops the start of a
 * buffer that is still growing). A tail that overlaps nothing supersedes the
 * buffer — it is the newest window.
 */
export function mergeJobOutput(current: string, incoming: string, limit = JOB_OUTPUT_TAIL_LIMIT): string {
	if (incoming.length === 0) return current;
	if (current.length === 0 || incoming.startsWith(current)) return clampJobOutput(incoming, limit);
	if (current.startsWith(incoming)) return current;
	for (let k = Math.min(current.length, incoming.length); k > 0; k -= 1) {
		if (current.endsWith(incoming.slice(0, k))) return clampJobOutput(current + incoming.slice(k), limit);
	}
	return clampJobOutput(incoming, limit);
}

/** Question count on a background `question` job (absent on older daemons). */
function jobQuestionCount(job: JobItem): number | null {
	const count = job.questionCount;
	return typeof count === "number" && Number.isFinite(count) ? count : null;
}

/** Jobs HUD (会话任务): running/all filter, per-job cancel, and the selected
 *  job's live output tail. Polls session.jobs every second only while the pane
 *  is visible (`visible` mirrors the right panel's open state — a closed panel
 *  keeps its body mounted, so mounting alone is not visibility). Selecting a
 *  job polls session.jobOutput on the same cadence and accumulates the tail
 *  into one JOB_OUTPUT_TAIL_LIMIT buffer, reading once more after it settles.
 *  A cancel triggers an immediate re-poll (nonce) instead of the next tick. */
export function JobsPane({
	rpc,
	sessionId,
	visible = true,
}: {
	rpc: RpcClient;
	sessionId: string;
	/** False while the right panel is collapsed. */
	visible?: boolean;
}): ReactNode {
	const [data, setData] = useState<JobsData | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [cancelling, setCancelling] = useState<string | null>(null);
	const [nonce, setNonce] = useState(0);
	const [filter, setFilter] = useState<JobsFilter>("running");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [output, setOutput] = useState<JobOutputState>(EMPTY_JOB_OUTPUT);
	useEffect(() => {
		if (!sessionId || !visible) return;
		let alive = true;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let coalesced: ReturnType<typeof setTimeout> | null = null;
		let runningCount = 0;
		const scheduleNext = (): void => {
			if (!alive) return;
			if (timer !== null) clearTimeout(timer);
			const delay = runningCount > 0 ? JOBS_POLL_INTERVAL_MS : JOBS_IDLE_POLL_INTERVAL_MS;
			timer = setTimeout(() => {
				timer = null;
				poll();
			}, delay);
		};
		const poll = (): void => {
			if (!alive) return;
			if (typeof document !== "undefined" && document.visibilityState === "hidden") {
				scheduleNext();
				return;
			}
			void rpc
				.request<JobsData>("session.jobs", { sessionId, recentLimit: JOBS_RECENT_LIMIT })
				.then(d => {
					if (!alive) return;
					runningCount = d?.running?.length ?? 0;
					setData(d);
					setError(null);
					scheduleNext();
				})
				.catch(err => {
					if (!alive) return;
					setError(err instanceof Error ? err.message : String(err));
					scheduleNext();
				});
		};
		poll();
		const triggerSoon = (): void => {
			if (!alive || coalesced !== null) return;
			coalesced = setTimeout(() => {
				coalesced = null;
				poll();
			}, 120);
		};
		const off = onStreamKinds(rpc, ["agent-lifecycle", "turn-end"], event => {
			if (event.sessionId !== undefined && event.sessionId !== sessionId) return;
			triggerSoon();
		});
		const onVisibility = (): void => {
			if (document.visibilityState === "visible") poll();
		};
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", onVisibility);
		}
		return () => {
			alive = false;
			if (timer !== null) clearTimeout(timer);
			if (coalesced !== null) clearTimeout(coalesced);
			off?.();
			if (typeof document !== "undefined") {
				document.removeEventListener("visibilitychange", onVisibility);
			}
		};
	}, [rpc, sessionId, nonce, visible]);

	const running = data?.running ?? [];
	const recent = data?.recent ?? [];
	const selectedJob = running.find(job => job.id === selectedId) ?? recent.find(job => job.id === selectedId) ?? null;
	const selectedRunning = selectedJob?.status === "running";
	// A settled job is read once so its final output replaces the last live
	// tail; the interval only exists while the job keeps writing.
	useEffect(() => {
		if (!sessionId || !selectedId || !visible) return;
		const jobId = selectedId;
		let alive = true;
		const poll = (): void => {
			void rpc
				.request<{ output?: string; truncated?: boolean }>("session.jobOutput", {
					sessionId,
					jobId,
					tail: JOB_OUTPUT_TAIL_BYTES,
				})
				.then(res => {
					if (!alive) return;
					setOutput(prev =>
						prev.jobId === jobId
							? {
									...prev,
									text: mergeJobOutput(prev.text, typeof res?.output === "string" ? res.output : ""),
									truncated: res?.truncated === true,
									unavailable: false,
								}
							: {
									jobId,
									text: mergeJobOutput("", typeof res?.output === "string" ? res.output : ""),
									truncated: res?.truncated === true,
									unavailable: false,
								},
					);
				})
				.catch(() => {
					if (!alive) return;
					setOutput(prev =>
						prev.jobId === jobId
							? { ...prev, unavailable: true }
							: { ...EMPTY_JOB_OUTPUT, jobId, unavailable: true },
					);
				});
		};
		poll();
		if (!selectedRunning) {
			return () => {
				alive = false;
			};
		}
		const timer = setInterval(poll, JOBS_POLL_INTERVAL_MS);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, [rpc, sessionId, selectedId, selectedRunning, visible]);

	const cancelJob = async (jobId: string): Promise<void> => {
		if (cancelling) return;
		setCancelling(jobId);
		try {
			await rpc.request<{ cancelled: boolean }>("session.jobsCancel", { sessionId, jobId });
			setNonce(n => n + 1);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setCancelling(null);
		}
	};

	const delivery = data?.delivery;
	const selectedOutput = output.jobId === selectedId ? output.text : "";
	const selectedTruncated = output.jobId === selectedId && output.truncated;
	const selectedOutputUnavailable = output.jobId === selectedId && output.unavailable;
	const runningIds = new Set(running.map(job => job.id));
	const sections: { key: string; label: string; jobs: JobItem[]; live: boolean }[] =
		filter === "running"
			? [{ key: "running", label: t("tools.jobsRunning"), jobs: running, live: true }]
			: [
					{ key: "running", label: t("tools.jobsRunning"), jobs: running, live: true },
					{
						key: "recent",
						label: t("tools.jobsRecent"),
						jobs: recent.filter(job => !runningIds.has(job.id)),
						live: false,
					},
				];

	const renderJobRow = (job: JobItem, live: boolean): ReactNode => {
		const selected = job.id === selectedId;
		const questionCount = job.type === "question" ? jobQuestionCount(job) : null;
		return (
			<div key={job.id} className="flex items-center gap-1.5 text-[13px]">
				<button
					type="button"
					aria-pressed={selected}
					aria-label={job.label || job.type}
					className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left ${
						selected
							? "bg-[var(--color-accent)]/15 text-[var(--color-accent)]"
							: "hover:bg-[var(--color-surface-sunken)]"
					}`}
					onClick={() => setSelectedId(prev => (prev === job.id ? null : job.id))}
				>
					{live ? (
						<Icon name="loader-4" className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-[var(--color-accent)]" />
					) : (
						<span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[var(--color-text-faint)]" />
					)}
					<span className="min-w-0 flex-1 truncate">{job.label || job.type}</span>
					{questionCount !== null && (
						<span className="flex-shrink-0 text-[11px] text-[var(--color-text-muted)]">
							{t("tools.questionWithCount", { count: String(questionCount) })}
						</span>
					)}
					{job.type === "question" && live && (
						<span className="flex-shrink-0 rounded-full bg-[var(--color-accent)]/15 px-1.5 py-0.5 text-[11px] text-[var(--color-accent)]">
							{t("tools.jobsWaitingAnswer")}
						</span>
					)}
					{!live && <span className="flex-shrink-0 text-[11px] text-[var(--color-text-muted)]">{job.status}</span>}
					{!live && (
						<span className="flex-shrink-0 text-[11px] tabular-nums text-[var(--color-text-faint)]">
							{fmtJobTime(job.startTime)}
						</span>
					)}
				</button>
				{live && (
					<button
						type="button"
						className="gui-pane-action !w-auto flex-shrink-0 px-1.5 text-[12px]"
						title={t("tools.jobsCancel")}
						aria-label={`${t("tools.jobsCancel")}: ${job.label || job.id}`}
						disabled={cancelling !== null}
						onClick={() => void cancelJob(job.id)}
					>
						{cancelling === job.id ? (
							<Icon name="loader-4" className="h-3 w-3 animate-spin" />
						) : (
							<Icon name="close" className="h-3 w-3" />
						)}
						<span>{t("tools.jobsCancel")}</span>
					</button>
				)}
			</div>
		);
	};

	return (
		<div className="px-1 py-2">
			<div className="px-2 pb-2 pt-1">
				<Segmented<JobsFilter>
					className="gui-seg--compact"
					ariaLabel={t("tools.jobs")}
					value={filter}
					options={[
						{ value: "running", label: t("tools.jobsRunning") },
						{ value: "all", label: t("tools.all") },
					]}
					onChange={setFilter}
				/>
			</div>
			{sections.map(section => (
				<div key={section.key}>
					<div className="gui-group-label px-2 pb-1 pt-1">{section.label}</div>
					{section.jobs.length === 0 ? (
						<p className="px-2 py-1 text-[12px] text-[var(--color-text-faint)]">—</p>
					) : (
						<div className="flex flex-col gap-0.5 px-2">
							{section.jobs.map(job => renderJobRow(job, section.live))}
						</div>
					)}
				</div>
			))}
			{selectedId && (
				<div className="mt-2 px-2">
					<div className="gui-group-label pb-1">
						<span className="inline-flex items-center gap-1">
							<Icon name="file-text" className="h-3.5 w-3.5" />
							{t("tools.jobsOutput")}
						</span>
					</div>
					{selectedOutputUnavailable ? (
						<p className="text-[12px] text-[var(--color-text-faint)]">{t("tools.jobsOutputUnavailable")}</p>
					) : selectedOutput.length > 0 ? (
						<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border)] bg-[var(--color-surface-sunken)] p-2 font-mono text-[11px] leading-relaxed text-[var(--color-text)]">
							{stripAnsi(replaceTabs(selectedOutput))}
						</pre>
					) : (
						<p className="text-[12px] text-[var(--color-text-faint)]">{t("tools.jobsOutputEmpty")}</p>
					)}
					{selectedTruncated && (
						<p className="pt-1 text-[11px] text-[var(--color-text-faint)]">
							{t("tools.jobsOutputTruncated", { count: String(JOB_OUTPUT_TAIL_LIMIT) })}
						</p>
					)}
				</div>
			)}
			{delivery && (
				<div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 text-[12px] text-[var(--color-text-muted)]">
					<span className="inline-flex items-center gap-1">
						<Icon name="inbox-archive" className="h-3.5 w-3.5" />
						{t("tools.jobsQueued")} {delivery.queued ?? 0}
					</span>
					<span className="inline-flex items-center gap-1">
						{t("tools.jobsDelivering")} {delivery.delivering ? "✓" : "—"}
					</span>
					<span className="inline-flex items-center gap-1">
						{t("tools.jobsPending")} {delivery.pendingJobIds?.length ?? 0}
					</span>
				</div>
			)}
			{error && <div className="px-2 pt-2 text-[12px] leading-relaxed text-[var(--color-danger)]">{error}</div>}
		</div>
	);
}
