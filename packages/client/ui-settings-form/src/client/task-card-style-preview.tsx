import { t } from "@musepi/client-core";
import { ToolView } from "@musepi/client-core/src/tool-render/ToolView.tsx";
import { taskRenderer } from "@musepi/client-core/src/tool-render/tools/task.tsx";
import { Check } from "lucide-react";
import type { ReactNode } from "react";

/** Shared fixture feeding both preview cards — realistic parallel-subagent
 *  descriptions + settled per-agent stats so neither Classic nor Swarm renders
 *  blank placeholder rows. */
const TASK_PREVIEW_ARGS = {
	tasks: [
		{ id: "A", description: "扫描工作区目录结构" },
		{ id: "B", description: "汇总输入框扩展插槽" },
		{ id: "C", description: "梳理外观设置分区" },
		{ id: "D", description: "校验构建产物完整性" },
	],
};
const TASK_PREVIEW_DETAILS = {
	totalDurationMs: 42500,
	results: [
		{ id: "A", exitCode: 0, durationMs: 3000, tokens: 1200, output: "Scanned the workspace tree" },
		{ id: "B", exitCode: 0, durationMs: 4100, tokens: 900, output: "Summarized composer slots" },
		{ id: "C", exitCode: 0, durationMs: 5200, tokens: 1500, output: "Mapped the settings sections" },
		{ id: "D", exitCode: 1, durationMs: 1900, error: "exit 1", output: "timed out" },
	],
};

/** Preview of the two task-card styles (`display.taskCardStyle`):
 *  - MusePi Swarm: native task tool-call card + frosted member grid (`SwarmCard`)
 *  - MusePi Classic: native task tool-call card only.
 *  Applies when an agent runs parallel subagents via the `task` tool. */
export function TaskCardStylePreview({
	value,
	onPick,
}: {
	value: unknown;
	onPick(style: "swarm" | "classic"): void;
}): ReactNode {
	const active = value === "classic" ? "classic" : "swarm";
	const SwarmCard = taskRenderer.SwarmCard!;
	const nativeCard = (
		<ToolView
			name="task"
			args={TASK_PREVIEW_ARGS}
			result={{ content: [], details: TASK_PREVIEW_DETAILS }}
			taskCardStyle="classic"
			defaultOpen
			collapseWhenDone={false}
		/>
	);

	return (
		<div className="gui-taskstyle-preview">
			<div
				role="button"
				tabIndex={0}
				className={`gui-taskstyle-preview-option gui-edge-glow${active === "swarm" ? " gui-taskstyle-preview-option--active" : ""}`}
				aria-pressed={active === "swarm"}
				onClick={() => onPick("swarm")}
				onKeyDown={e => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault();
						onPick("swarm");
					}
				}}
			>
				<div className="gui-taskstyle-preview-head">
					<span className="gui-taskstyle-preview-label">{t("settings.musepiSwarm")}</span>
					{active === "swarm" && (
						<span className="gui-taskstyle-preview-badge">
							<Check size={11} aria-hidden="true" />
							<span>已启用</span>
						</span>
					)}
				</div>
				<div className="gui-taskstyle-preview-stack">
					{nativeCard}
					<div className="gui-taskstyle-preview-float">
						<SwarmCard name="task" args={{}} result={{ content: [], details: TASK_PREVIEW_DETAILS }} />
					</div>
				</div>
			</div>
			<div
				role="button"
				tabIndex={0}
				className={`gui-taskstyle-preview-option gui-edge-glow${active === "classic" ? " gui-taskstyle-preview-option--active" : ""}`}
				aria-pressed={active === "classic"}
				onClick={() => onPick("classic")}
				onKeyDown={e => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault();
						onPick("classic");
					}
				}}
			>
				<div className="gui-taskstyle-preview-head">
					<span className="gui-taskstyle-preview-label">{t("settings.musepiOriginal")}</span>
					{active === "classic" && (
						<span className="gui-taskstyle-preview-badge">
							<Check size={11} aria-hidden="true" />
							<span>已启用</span>
						</span>
					)}
				</div>
				<div className="gui-taskstyle-preview-stack">{nativeCard}</div>
			</div>
		</div>
	);
}
