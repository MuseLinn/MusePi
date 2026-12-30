import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { thinkingValueLabel } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import { Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import type { ThinkingLevel } from "@musepi/client-ui-settings-form";
import type { ModelRef } from "@musepi/pi-catalog/identity/ref";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import {
	AgentPresetMenuList,
	type AgentPresetOption,
	formatAgentTooltip,
	isDefaultAgentPreset,
	ModelSelector,
	type ModelSelectorAgentPicker,
	useAgentPresets,
} from "./ModelSelector";
import { orchestratorBadgeLabel, useModeToggles } from "./use-mode-toggles";

export { orchestratorBadgeLabel };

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
	agentPicker,
	orchestratorDraft,
	hideOrchestrator = false,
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
	/** Cascading `Agent >` submenu seated at the bottom of the model popover. */
	agentPicker?: ModelSelectorAgentPicker;
	/** Draft orchestrator / prewalk state for empty-home (sessionId === null) composers. */
	orchestratorDraft?: {
		armed: boolean;
		targetLabel?: string | null;
		onToggle(next: boolean): void;
	};
	/** Hide the orchestrator toggle (e.g. pure chat bot sessions without file edits). */
	hideOrchestrator?: boolean;
}): ReactNode {
	const configured = thinkingConfigLevel ?? thinkingLevel ?? null;
	const label = thinkingValueLabel(configured, thinkingResolved ?? null);
	const modes = useModeToggles(sessionId && !hideOrchestrator ? rpc : null, sessionId ?? "");
	const orchestratorControl = hideOrchestrator
		? undefined
		: sessionId
			? {
					armed: Boolean(modes.state.prewalk.enabled),
					targetLabel: modes.state.prewalk.target?.name || modes.state.prewalk.target?.id || null,
					phase: modes.state.prewalk.phase,
					readOnlyLocked: modes.state.prewalk.readOnlyLocked,
					onToggle: (next: boolean) => modes.setPrewalk(next),
				}
			: orchestratorDraft;
	const activeModelRef = currentModelId ?? presetModelId ?? null;
	const isLocalAcpModel = Boolean(activeModelRef?.startsWith("local/"));
	const orchestratorArmed = !isLocalAcpModel && Boolean(orchestratorControl?.armed);
	const orchestratorTarget = orchestratorControl?.targetLabel ?? null;
	const orchestratorPhaseLabel = orchestratorBadgeLabel(
		sessionId ? modes.state.prewalk.phase : undefined,
		sessionId ? modes.state.prewalk.readOnlyLocked : undefined,
	);
	const trailing =
		orchestratorArmed || onSetThinking ? (
			<>
				{orchestratorArmed && (
					<span
						className="gui-model-capsule-orchestrator"
						title={
							orchestratorTarget
								? t("settings.orchestratorArmedWithTarget", { target: orchestratorTarget })
								: t("settings.orchestratorArmedTitle")
						}
					>
						<Icon name="git-branch" className="h-3 w-3" />
						<span>{orchestratorPhaseLabel}</span>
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
				orchestrator={orchestratorControl}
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
				agentPicker={agentPicker}
			/>
		</div>
	);
}

/**
 * Compact selected-agent chip rendered right beside the Model Picker chip in
 * both Empty Home (`HeroComposer`) and Active Session (`SessionComposer`).
 * Hidden when the default Main agent (`null` / `""` / `"work"`) is active.
 */
export function AgentPresetChip({
	rpc,
	value,
	options,
	cwd,
	onSelect,
	disabledReason,
}: {
	rpc?: RpcClient | null;
	value: string | null | undefined;
	options?: readonly AgentPresetOption[];
	cwd?: string | null;
	onSelect?(agentId: string | null, option?: AgentPresetOption | null): void;
	disabledReason?: string | null;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen, { className: "gui-proj-menu" });
	const fetched = useAgentPresets(rpc, cwd ?? null, Boolean(!options && !isDefaultAgentPreset(value)));
	const resolvedOptions = options ?? fetched;
	const matched = useMemo(
		() => (isDefaultAgentPreset(value) ? undefined : resolvedOptions.find(opt => opt.id === value)),
		[resolvedOptions, value],
	);

	if (isDefaultAgentPreset(value)) return null;

	const agentId = value as string;
	const displayName = matched?.name ?? agentId;
	const isMarkdown = matched ? matched.source === "workspace" || Boolean(matched.source?.startsWith("plugin:")) : true;
	const iconName = isMarkdown ? "file-code" : "ai-agent";
	const baseTooltip = matched ? formatAgentTooltip(matched) : undefined;
	const interactive = Boolean(onSelect) && !disabledReason;
	const tooltip = [displayName, baseTooltip, disabledReason].filter(Boolean).join(" · ");

	if (!interactive) {
		return (
			<span
				className="gui-mode-chip"
				data-composer-agent-chip=""
				data-agent-id={agentId}
				data-agent-source={matched?.source ?? "custom"}
				data-agent-readonly="true"
				title={tooltip}
				style={{ cursor: "default" }}
			>
				<Icon name={iconName} className="h-3 w-3 flex-shrink-0" />
				<span className="max-w-[150px] truncate">{displayName}</span>
			</span>
		);
	}

	return (
		<div
			ref={anchorRef}
			className="gui-mode-chip"
			data-composer-agent-chip=""
			data-agent-id={agentId}
			data-agent-source={matched?.source ?? "custom"}
			style={{ paddingRight: "4px", gap: "4px" }}
		>
			<button
				type="button"
				data-agent-chip-trigger=""
				aria-haspopup="menu"
				aria-expanded={open}
				title={tooltip}
				onClick={() => setOpen(v => !v)}
				style={{
					display: "inline-flex",
					alignItems: "center",
					gap: "5px",
					minWidth: 0,
					padding: 0,
					border: "none",
					background: "transparent",
					color: "inherit",
					font: "inherit",
					cursor: "pointer",
				}}
			>
				<Icon name={iconName} className="h-3 w-3 flex-shrink-0" />
				<span className="max-w-[150px] truncate">{displayName}</span>
			</button>
			<button
				type="button"
				data-agent-chip-clear=""
				aria-label={t("composer.clearAgent")}
				title={t("composer.clearAgent")}
				onClick={() => {
					setOpen(false);
					onSelect?.(null, null);
				}}
				style={{
					display: "inline-flex",
					alignItems: "center",
					justifyContent: "center",
					width: "16px",
					height: "16px",
					padding: 0,
					border: "none",
					borderRadius: "var(--radius-full)",
					background: "transparent",
					color: "inherit",
					opacity: 0.72,
					cursor: "pointer",
				}}
			>
				<Icon name="close" className="h-2.5 w-2.5" />
			</button>
			{renderMenu(
				<AgentPresetMenuList
					value={agentId}
					options={resolvedOptions}
					onSelect={(nextId, option) => {
						setOpen(false);
						onSelect?.(nextId, option);
					}}
					onClose={() => setOpen(false)}
				/>,
			)}
		</div>
	);
}
