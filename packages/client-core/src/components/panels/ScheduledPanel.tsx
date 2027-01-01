import { Disclosure, GuiSelect } from "@musepi/client-ui-primitives/client";
import type { CronRun, CronSchedule, CronTask } from "@musepi/pi-wire";
import { Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "../../i18n/index.js";
import type { SessionClient } from "../../lib/client";
import { relTime } from "../../lib/format";
import { Segmented } from "../shell/Segmented";

/**
 * Peer scheduled-tasks panel: cron.list rendered as a task list with
 * enable/disable, delete and a minimal add form (prompt + schedule kind +
 * time) — cron.toggle / cron.delete / cron.upsert. Polls every 30s while
 * mounted; run history sits in a collapsed section. Mutations are hidden
 * for read-only peers.
 */

const POLL_MS = 30_000;
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
const WEEKDAY_KEYS = ["peer.sun", "peer.mon", "peer.tue", "peer.wed", "peer.thu", "peer.fri", "peer.sat"] as const;

interface ScheduledPanelProps {
	client: SessionClient;
	/** Session cwd; null before the first state frame. */
	cwd: string | null;
	readOnly: boolean;
}

export function ScheduledPanel({ client, cwd, readOnly }: ScheduledPanelProps): ReactNode {
	const [tasks, setTasks] = useState<CronTask[] | null>(null);
	const [runs, setRuns] = useState<CronRun[]>([]);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async (): Promise<void> => {
		try {
			// Run history comes from the dedicated cron.runs (newest first,
			// up to 50) — cron.list only carries the global last 20 runs.
			const [res, runsRes] = await Promise.all([
				client.rpc<{ tasks: CronTask[]; runs: CronRun[] }>("cron.list"),
				client
					.rpc<{ runs: CronRun[] }>("cron.runs", { limit: 50 })
					.catch(() => ({ runs: undefined as CronRun[] | undefined })),
			]);
			setTasks(res.tasks);
			setRuns(runsRes.runs ?? res.runs);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [client]);

	useEffect(() => {
		void load();
		const id = window.setInterval(() => void load(), POLL_MS);
		return () => window.clearInterval(id);
	}, [load]);

	const runTask = useCallback(async (fn: () => Promise<{ tasks: CronTask[] } | void>): Promise<void> => {
		try {
			const res = await fn();
			if (res && "tasks" in res) setTasks(res.tasks);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, []);

	if (error !== null) {
		return (
			<div className="sh-panel-state">
				<p className="sh-panel-error">{t("peer.loadFailedWithError", { error })}</p>
				<button type="button" className="sh-btn" onClick={() => void load()}>
					{t("settings.retry")}
				</button>
			</div>
		);
	}
	if (tasks === null) {
		return <div className="sh-panel-state">{t("settings.loading2")}</div>;
	}

	return (
		<div className="sh-scheduled">
			<div className="sh-panel-head">
				<h2 className="sh-panel-title">{t("settings.scheduledTasks")}</h2>
			</div>
			{!readOnly && <TaskForm client={client} cwd={cwd} onAdded={load} />}
			{tasks.length === 0 ? (
				<p className="sh-panel-muted">{t("peer.noTasksYet")}</p>
			) : (
				<ul className="sh-task-list">
					{tasks.map(task => (
						<TaskRow
							key={task.id}
							task={task}
							readOnly={readOnly}
							onToggle={id => void runTask(() => client.rpc<{ tasks: CronTask[] }>("cron.toggle", { id }))}
							onDelete={id => void runTask(() => client.rpc<{ tasks: CronTask[] }>("cron.delete", { id }))}
						/>
					))}
				</ul>
			)}
			<Disclosure className="sh-runs" summaryClassName="sh-runs-summary" summary={t("peer.runHistory")}>
				{runs.length === 0 ? (
					<p className="sh-panel-muted">{t("peer.noRunsYet")}</p>
				) : (
					<table className="sh-runs-table">
						<tbody>
							{runs.map(run => (
								<tr key={run.id}>
									<td className="sh-runs-name">{run.taskId}</td>
									<td>
										<span className={`sh-status sh-status-${run.status}`}>{run.status}</span>
									</td>
									<td className="sh-runs-time">{relTime(run.startedAt)}</td>
									<td className="sh-runs-err">{run.error}</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</Disclosure>
		</div>
	);
}

function TaskForm({
	client,
	cwd,
	onAdded,
}: {
	client: SessionClient;
	cwd: string | null;
	onAdded(): Promise<void>;
}): ReactNode {
	const [prompt, setPrompt] = useState("");
	const [kind, setKind] = useState<CronSchedule["kind"]>("daily");
	const [time, setTime] = useState("09:00");
	const [weekday, setWeekday] = useState(1);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const submit = useCallback(async (): Promise<void> => {
		const text = prompt.trim();
		if (!text) {
			setError(t("peer.taskPromptRequired"));
			return;
		}
		const schedule: CronSchedule =
			kind === "once"
				? { kind: "once", date: todayISO(), time }
				: kind === "weekly"
					? { kind: "weekly", time, weekdays: [weekday] }
					: { kind: "daily", time };
		const task: CronTask = {
			id: crypto.randomUUID(),
			name: nameFromPrompt(text),
			enabled: true,
			triggers: [{ kind: "schedule", schedule }],
			prompt: text,
			cwd: cwd ?? "",
			state: { createdAt: Date.now() },
		};
		setBusy(true);
		setError(null);
		try {
			await client.rpc<{ tasks: CronTask[] }>("cron.upsert", { task });
			setPrompt("");
			await onAdded();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}, [client, cwd, prompt, kind, time, weekday, onAdded]);

	return (
		<form
			className="sh-task-form"
			onSubmit={e => {
				e.preventDefault();
				void submit();
			}}
		>
			<label className="sh-field">
				<span className="sh-field-label">{t("peer.taskPrompt")}</span>
				<input
					className="sh-input"
					value={prompt}
					onChange={e => setPrompt(e.target.value)}
					placeholder={t("peer.taskPrompt")}
				/>
			</label>
			<div className="sh-task-form-row">
				<div className="sh-field">
					<span className="sh-field-label">{t("peer.scheduleKind")}</span>
					<Segmented
						value={kind}
						onChange={next => setKind(next)}
						ariaLabel={t("peer.scheduleKind")}
						options={[
							{ value: "once", label: t("peer.once") },
							{ value: "daily", label: t("peer.daily") },
							{ value: "weekly", label: t("peer.weekly") },
						]}
					/>
				</div>
				<label className="sh-field">
					<span className="sh-field-label">{t("peer.time")}</span>
					<input className="sh-input" type="time" value={time} onChange={e => setTime(e.target.value)} />
				</label>
				{kind === "weekly" && (
					<div className="sh-field">
						<span className="sh-field-label">{t("peer.weekday")}</span>
						<GuiSelect
							value={String(weekday)}
							onChange={next => setWeekday(Number(next))}
							ariaLabel={t("peer.weekday")}
							options={WEEKDAYS.map((d, i) => ({
								value: String(d),
								label: t(WEEKDAY_KEYS[i]!),
							}))}
						/>
					</div>
				)}
			</div>
			{error !== null && <p className="sh-panel-error">{error}</p>}
			<button type="submit" className="sh-btn sh-btn-primary" disabled={busy}>
				{t("peer.addTask")}
			</button>
		</form>
	);
}

function TaskRow({
	task,
	readOnly,
	onToggle,
	onDelete,
}: {
	task: CronTask;
	readOnly: boolean;
	onToggle(id: string): void;
	onDelete(id: string): void;
}): ReactNode {
	const [confirming, setConfirming] = useState(false);
	const scheduleLabel = useMemo(() => describeTriggers(task.triggers), [task.triggers]);
	return (
		<li className="sh-task-row" data-disabled={task.enabled ? undefined : "true"}>
			<div className="sh-task-main">
				<span className="sh-task-name">{task.name}</span>
				<span className="sh-task-schedule">{scheduleLabel}</span>
			</div>
			{!readOnly && (
				<div className="sh-task-actions">
					{/* A schedule is a state, so it gets a switch: the old dot glyph
					 * read as a status marker and had no on/off affordance. */}
					<button
						type="button"
						role="switch"
						aria-checked={task.enabled}
						aria-label={task.enabled ? t("peer.disableTask") : t("peer.enableTask")}
						title={task.enabled ? t("peer.disableTask") : t("peer.enableTask")}
						className="sh-task-switch"
						onClick={() => onToggle(task.id)}
					>
						<span className="sh-task-switch-track">
							<span className="sh-task-switch-thumb" />
						</span>
					</button>
					<button
						type="button"
						className={
							confirming
								? "sh-btn sh-btn-icon sh-task-delete sh-task-delete--confirm"
								: "sh-btn sh-btn-icon sh-task-delete"
						}
						title={confirming ? t("peer.confirmDeleteTask") : t("peer.deleteTask")}
						aria-label={confirming ? t("peer.confirmDeleteTask") : t("peer.deleteTask")}
						onClick={() => {
							if (confirming) {
								onDelete(task.id);
								setConfirming(false);
							} else {
								setConfirming(true);
							}
						}}
						onBlur={() => setConfirming(false)}
					>
						<Trash2 size={15} />
					</button>
				</div>
			)}
		</li>
	);
}

function nameFromPrompt(prompt: string): string {
	const words = prompt.trim().split(/\s+/).slice(0, 6).join(" ");
	return words.length > 40 ? `${words.slice(0, 40)}…` : words;
}

function todayISO(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function describeSchedule(s: CronSchedule): string {
	if (s.kind === "once") return `${t("peer.once")} ${s.date ?? ""} ${s.time ?? ""}`.trim();
	if (s.kind === "daily") return `${t("peer.daily")} ${s.time ?? ""}`.trim();
	if (s.kind === "weekly") {
		const days = (s.weekdays ?? []).map(d => t(WEEKDAY_KEYS[d] ?? "peer.sun")).join(" ");
		return `${t("peer.weekly")} ${days} ${s.time ?? ""}`.trim();
	}
	if (s.kind === "monthly") return `${t("peer.monthly")} ${s.time ?? ""}`.trim();
	return s.cron ?? s.kind;
}

/** Panel summary across triggers (the panel editor stays single-schedule;
 *  watch triggers from the desktop editor render as their watch label). */
function describeTriggers(triggers: CronTask["triggers"]): string {
	return triggers
		.map(trigger => {
			if (trigger.kind === "schedule") return describeSchedule(trigger.schedule);
			const spec =
				trigger.watch.kind === "files"
					? trigger.watch.paths.join(", ")
					: trigger.watch.kind === "command"
						? trigger.watch.command
						: trigger.watch.kind === "tool"
							? trigger.watch.toolName
							: trigger.watch.url;
			return `${spec} · ${trigger.everyMinutes}m`;
		})
		.join(" · ");
}
