import { playConfetti, playDisintegrate } from "@musepi/client-core";
import { t } from "@musepi/client-core/src/i18n/index.js";
import { Icon, SlidingNumber, useFlipList } from "@musepi/client-ui-primitives";
import { type ReactNode, useMemo, useRef, useState } from "react";

/** Per-status glyphs for the todo panel rows (TUI todo board parity). */
const TODO_STATUS_ICONS: Record<string, string> = {
	pending: "○",
	in_progress: "◐",
	completed: "●",
	abandoned: "✕",
	blocked: "⊘",
};

/** One plan/goal phase of the session's todo board (session.modes shape). */
export interface TodoPhaseView {
	name: string;
	done: number;
	total: number;
	tasks: { content: string; status: string; blocker?: string }[];
}

/** Todo board (TUI /todo parity): per-phase progress bars, task rows with
 *  start/done/drop/remove actions, and an inline append input. Rendered
 *  inside the composer's portaled todo menu. */
export function TodoPanel({
	phases,
	onOp,
}: {
	phases: TodoPhaseView[];
	onOp(op: "append" | "start" | "done" | "drop" | "rm", content?: string, phase?: string): void;
}): ReactNode {
	const listRef = useRef<HTMLDivElement | null>(null);
	const [draftsByPhase, setDraftsByPhase] = useState<Record<string, string>>({});
	const taskKeys = useMemo(
		() => phases.flatMap(phase => phase.tasks.map((task, i) => `${phase.name}:${task.content}:${i}`)),
		[phases],
	);
	useFlipList(listRef, taskKeys);

	const setPhaseDraft = (phaseName: string, value: string): void => {
		setDraftsByPhase(prev => ({ ...prev, [phaseName]: value }));
	};
	const submitPhaseDraft = (phaseName: string): void => {
		const text = (draftsByPhase[phaseName] ?? "").trim();
		if (!text) return;
		onOp("append", text, phaseName);
		setPhaseDraft(phaseName, "");
	};

	return (
		<div ref={listRef} className="gui-todo-panel" role="region" aria-label={t("transcript.todoList")}>
			{phases.map(phase => (
				<div key={phase.name} className="gui-todo-phase">
					<div className="gui-todo-phase-head">
						<span className="gui-todo-phase-name">{phase.name}</span>
						<span className="gui-todo-phase-count">
							<SlidingNumber value={phase.done} />/<SlidingNumber value={phase.total} />
						</span>
					</div>
					<div className="gui-todo-bar">
						<div className="gui-todo-fill" style={{ width: `${(phase.done / phase.total) * 100}%` }} />
					</div>
					{phase.tasks.map((task, i) => (
						<div
							key={`${task.content}-${i}`}
							data-flip-key={`${phase.name}:${task.content}:${i}`}
							className={`gui-todo-task gui-todo-task--${task.status}`}
						>
							<span className="gui-todo-task-icon">{TODO_STATUS_ICONS[task.status] ?? "·"}</span>
							<span className="min-w-0 flex-1 truncate" title={task.content}>
								{task.content}
							</span>
							{task.blocker && (
								<span className="gui-todo-task-blocker" title={task.blocker}>
									{task.blocker}
								</span>
							)}
							<span className="gui-todo-task-actions">
								{task.status === "pending" && (
									<button
										type="button"
										className="gui-todo-act"
										title={t("composer.markProgress")}
										aria-label={t("composer.markProgress")}
										onClick={() => onOp("start", task.content)}
									>
										<Icon name="play" className="h-3 w-3" />
									</button>
								)}
								{task.status !== "completed" && (
									<button
										type="button"
										className="gui-todo-act"
										title={t("general.markDone")}
										aria-label={t("general.markDone")}
										onClick={event => {
											if (phase.total > 0 && phase.done + 1 === phase.total) {
												const head =
													event.currentTarget
														.closest(".gui-todo-phase")
														?.querySelector<HTMLElement>(".gui-todo-phase-head") ?? event.currentTarget;
												playConfetti(head, { count: 16, durationMs: 540 });
											}
											onOp("done", task.content);
										}}
									>
										<Icon name="check" className="h-3 w-3" />
									</button>
								)}
								{task.status !== "abandoned" && task.status !== "completed" && (
									<button
										type="button"
										className="gui-todo-act"
										title={t("composer.abandonTask")}
										aria-label={t("composer.abandonTask")}
										onClick={() => onOp("drop", task.content)}
									>
										<Icon name="close" className="h-3 w-3" />
									</button>
								)}
								<button
									type="button"
									className="gui-todo-act"
									title={t("composer.removeTask")}
									aria-label={t("composer.removeTask")}
									onClick={event => {
										const row = event.currentTarget.closest<HTMLElement>(".gui-todo-task");
										if (row) playDisintegrate(row, { durationMs: 340 });
										onOp("rm", task.content);
									}}
								>
									<Icon name="delete-bin" className="h-3 w-3" />
								</button>
							</span>
						</div>
					))}
					<div className="gui-todo-append">
						<input
							className="gui-todo-append-input"
							value={draftsByPhase[phase.name] ?? ""}
							onChange={e => setPhaseDraft(phase.name, e.target.value)}
							onKeyDown={e => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									submitPhaseDraft(phase.name);
								}
							}}
							placeholder={t("composer.addTask")}
							aria-label={t("composer.addTask")}
						/>
						<button
							type="button"
							className="gui-todo-act gui-todo-act--add"
							title={t("peer.addTask")}
							aria-label={t("peer.addTask")}
							disabled={!(draftsByPhase[phase.name] ?? "").trim()}
							onClick={() => submitPhaseDraft(phase.name)}
						>
							<Icon name="add" className="h-3 w-3" />
						</button>
					</div>
				</div>
			))}
		</div>
	);
}
