import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { useMorphWidth } from "@musepi/client-core/src/lib/scene-morph";
import { IslandDeck } from "@musepi/client-ui-agents/src/client/island-deck";
import { sessionGoalIslandPod } from "@musepi/client-ui-agents/src/client/island-pods";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { type GoalDetail, GoalDetailCard } from "@musepi/client-ui-composer/src/composer/goal-detail-card";
import { GoalChip } from "@musepi/client-ui-composer/src/composer/mode-chips";
import { Icon } from "@musepi/client-ui-primitives";
import { dispatchSettingsChanged, onSettingsChanged } from "@musepi/client-ui-settings-form";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

/**
 * The `goal.surface` choice, presented with an in-place live interactive stage
 * (never an overflowing hover popover) and two clean radio cards beneath it.
 *
 * Selecting either surface immediately switches the live stage between the real
 * Composer chip + detail card and the real Agent Island pill + foldable goal pod
 * deck, rendered against a canned goal behind a stub RPC.
 */
const GOAL_SURFACE_KEY = "goal.surface";

function previewGoal(): GoalDetail {
	return {
		enabled: true,
		objective: t("general.goalSurfacePreviewObjective"),
		status: "active",
		tokensUsed: 123_400,
		tokenBudget: 200_000,
		timeUsedSeconds: 754,
	};
}

const previewRpc = {
	request: async (): Promise<unknown> => previewGoal(),
} as unknown as RpcClient;

function PreviewPill({ onClick }: { onClick(): void }): ReactNode {
	return (
		<button type="button" className="gui-agent-island" onClick={onClick}>
			<span className="gui-agent-island-avatar" aria-hidden="true">
				<AgentAvatar size={28} seed="goal-surface-preview" />
			</span>
			<span className="gui-agent-island-copy">
				<span className="gui-agent-island-line">
					<span className="gui-agent-island-name">Demo</span>
				</span>
				<span className="gui-agent-island-meta">
					<span className="gui-agent-island-dot" aria-hidden="true" />
					<span className="gui-agent-island-status">{t("general.agentIslandRunningTool", { tool: "bash" })}</span>
				</span>
			</span>
			<span className="gui-agent-island-go" aria-hidden="true">
				<Icon name="arrow-right-s" className="h-3 w-3" />
			</span>
		</button>
	);
}

/** Pill + deck as one island body (the real structure), contained cleanly inside the stage. */
function IslandScene({ openId, onToggle }: { openId: string | null; onToggle(id: string): void }): ReactNode {
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useMorphWidth(bodyRef, `live:${openId ?? ""}`, { maxWidth: 460 });
	const goalPod = sessionGoalIslandPod({
		detail: previewGoal(),
		rpc: previewRpc,
		sessionId: "goal-surface-preview",
		onChanged: () => {},
		onClose: () => onToggle("session-goal"),
	});
	return (
		<div className="gui-goal-preview-island-wrap">
			<div
				ref={bodyRef}
				className="gui-agent-island-body gui-liquid-glass gui-pane-regular"
				style={{ position: "relative", left: "auto", top: "auto", transform: "none" }}
			>
				<PreviewPill onClick={() => onToggle("session-goal")} />
				<IslandDeck pods={goalPod ? [goalPod] : []} openId={openId} onToggle={onToggle} />
			</div>
		</div>
	);
}

/** The composer surface, live: chip over its detail card, foldable in place. */
function ComposerScene(): ReactNode {
	const [cardOpen, setCardOpen] = useState(true);
	return (
		<div className="gui-goal-preview-composer-wrap">
			<GoalChip
				armed={false}
				paused={false}
				objective={previewGoal().objective}
				onToggle={() => setCardOpen(open => !open)}
				onOpen={() => setCardOpen(open => !open)}
			/>
			{cardOpen ? (
				<GoalDetailCard
					rpc={previewRpc}
					sessionId="goal-surface-preview"
					onClose={() => setCardOpen(false)}
					onChanged={() => {}}
				/>
			) : null}
		</div>
	);
}

export function GoalSurfacePreview({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [surface, setSurface] = useState<"composer" | "island">("composer");
	const [islandPodOpen, setIslandPodOpen] = useState<string | null>("session-goal");

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const load = (): void => {
			void rpc
				.request<Record<string, unknown>>("settings.get", { keys: [GOAL_SURFACE_KEY] })
				.then(res => {
					if (alive) setSurface(res?.[GOAL_SURFACE_KEY] === "island" ? "island" : "composer");
				})
				.catch(() => {});
		};
		load();
		const offChanged = onSettingsChanged(() => load());
		return () => {
			alive = false;
			offChanged();
		};
	}, [rpc]);

	const pick = (next: "composer" | "island"): void => {
		setSurface(next);
		if (!rpc) return;
		void rpc
			.request("settings.set", { key: GOAL_SURFACE_KEY, value: next })
			.then(() => dispatchSettingsChanged(GOAL_SURFACE_KEY))
			.catch(() => {});
	};

	const options: Array<{ kind: "composer" | "island"; title: string; desc: string }> = [
		{
			kind: "composer",
			title: t("general.goalSurfaceComposer"),
			desc: t("general.goalSurfaceComposerDesc"),
		},
		{
			kind: "island",
			title: t("general.goalSurfaceIsland"),
			desc: t("general.goalSurfaceIslandDesc"),
		},
	];

	return (
		<div className="gui-goal-surface-panel gui-settings-group-card">
			<div className="gui-goal-preview-stage" data-goal-banner="" data-surface={surface}>
				<div className="gui-goal-preview-badge">
					<span>{surface === "island" ? t("general.goalSurfaceIsland") : t("general.goalSurfaceComposer")}</span>
					<span className="gui-goal-preview-hint">实时交互预览</span>
				</div>
				<div className="gui-goal-preview-canvas">
					{surface === "island" ? (
						<IslandScene
							openId={islandPodOpen}
							onToggle={id => setIslandPodOpen(prev => (prev === id ? null : id))}
						/>
					) : (
						<ComposerScene />
					)}
				</div>
			</div>
			<div className="gui-goal-surface-grid" role="radiogroup" aria-label={t("general.goalSurfacePreview")}>
				{options.map(option => {
					const selected = surface === option.kind;
					return (
						<button
							key={option.kind}
							type="button"
							role="radio"
							aria-checked={selected}
							data-goal-surface-option={option.kind}
							className={`gui-goal-surface-card gui-edge-glow${selected ? " gui-goal-surface-card--active" : ""}`}
							onClick={() => pick(option.kind)}
						>
							<span className="gui-goal-surface-card-head">
								<strong className="gui-goal-surface-card-title">{option.title}</strong>
								{selected && (
									<span className="gui-goal-surface-card-check" aria-hidden="true">
										<Check size={12} />
									</span>
								)}
							</span>
							<span className="gui-goal-surface-card-desc">{option.desc}</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}
