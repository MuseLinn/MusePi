import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { thinkingValueLabel } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import type { ThinkingLevel } from "@musepi/client-ui-settings-form";
import type { ModelRef } from "@musepi/pi-catalog/identity/ref";
import type { ReactNode } from "react";
import { ModelSelector } from "./ModelSelector";
import { useModeToggles } from "./use-mode-toggles";

/**
 * The composer's model trigger — ONE pill, one menu.
 *
 * It used to be two segments (model | thinking) with two floating menus. The
 * two halves were always about the same thing, so a user who wanted to change
 * how hard the model thinks had to know which button owned that. The model menu
 * now carries the thinking ladder at its foot (`ThinkingSection`), which is
 * what the reference does, so the pill is a single button again: the model name,
 * the level it runs at, and the brand icon.
 *
 * The level is part of the trigger's own label rather than a second control —
 * it is a readout of the value chosen inside, not an affordance of its own.
 */
export function ModelThinkingCapsule({
	rpc,
	sessionId,
	onModelSelect,
	onSetThinking,
	presetModelId,
	currentModelId,
	thinkingLevel,
	thinkingConfigLevel,
	thinkingResolved,
	thinkingCeiling,
	thinkingEfforts,
	allowSetDefault = false,
	onAddProvider,
}: {
	rpc: RpcClient;
	sessionId: string | null;
	onModelSelect?(pick: ModelRef | null): void;
	onSetThinking?(level: ThinkingLevel | null): void;
	presetModelId?: string | null;
	currentModelId?: string | null;
	thinkingLevel?: string | null;
	/** Configured selector state (auto vs pinned) for the ladder highlight;
	 *  the trigger's text shows `thinkingLevel` (the resolved effort). */
	thinkingConfigLevel?: string | null;
	/** What `auto` classified the turn as, when the daemon says so. */
	thinkingResolved?: string | null;
	thinkingCeiling?: string | null;
	thinkingEfforts?: readonly string[] | null;
	allowSetDefault?: boolean;
	/** Top-menu 添加新提供商 action — opens the settings providers page;
	 *  omitted where no settings opener is reachable. */
	onAddProvider?(): void;
}): ReactNode {
	const configured = thinkingConfigLevel ?? thinkingLevel ?? null;
	const label = thinkingValueLabel(configured, thinkingResolved ?? null);
	const modes = useModeToggles(sessionId ? rpc : null, sessionId ?? "");
	const orchestratorArmed = Boolean(sessionId && modes.state.prewalk.enabled);
	const orchestratorTarget = modes.state.prewalk.target?.id ?? null;
	const trailing =
		orchestratorArmed || onSetThinking ? (
			<>
				{orchestratorArmed && (
					<span
						className="gui-model-capsule-orchestrator"
						title={orchestratorTarget ? `编排模式已开启 → 执行模型 ${orchestratorTarget}` : "编排模式已开启"}
					>
						编排
					</span>
				)}
				{onSetThinking && (
					<span
						className="gui-model-capsule-level"
						title={`${t("transcript.thinkingLevel")} · ${label}`}
						data-model-level={configured ?? "off"}
					>
						{label}
					</span>
				)}
			</>
		) : null;
	return (
		<div className="gui-model-capsule">
			<ModelSelector
				rpc={rpc}
				sessionId={sessionId}
				presetId={presetModelId}
				currentModelId={currentModelId}
				allowSetDefault={allowSetDefault}
				onAddProvider={onAddProvider}
				onSelect={onModelSelect}
				capsule
				trailing={trailing}
				orchestrator={
					sessionId
						? {
								armed: orchestratorArmed,
								targetLabel: orchestratorTarget,
								onToggle: next => modes.setPrewalk(next),
							}
						: undefined
				}
				thinking={
					onSetThinking
						? {
								value: configured,
								resolved: thinkingResolved ?? null,
								efforts: thinkingEfforts,
								ceiling: thinkingCeiling ?? null,
								onCommit: onSetThinking,
							}
						: undefined
				}
			/>
		</div>
	);
}
