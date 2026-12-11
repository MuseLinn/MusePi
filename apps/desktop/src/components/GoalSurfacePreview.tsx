import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import { dispatchSettingsChanged } from "@musepi/client-ui-settings-form";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useState } from "react";
import { AgentAvatar } from "./AgentAvatar";
import { IslandDeck } from "./agent-island/island-deck";
import { sessionGoalIslandPod } from "./agent-island/island-pods";
import { type GoalDetail, GoalDetailCard } from "./composer/goal-detail-card";
import { GoalChip } from "./composer/mode-chips";

/**
 * The `goal.surface` choice, shown with the surfaces themselves instead of
 * a drawing of them: the island side is the real pill + deck + goal pod
 * (click the pod row to fold its panel), the composer side is the real
 * goal chip + detail card (click the chip to fold the card). Both write
 * the same `goal.surface` key the schema select owns, and both panels
 * render a canned active goal through a stub RPC — pause/resume/drop and
 * the budget editor answer against the stub, so the preview is explorable
 * without touching any real session.
 *
 * Lives in Appearance (the surface an active goal is managed on is a
 * display choice); the goal's own switches stay with the modes in Tasks.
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

/** The real island pill, static: orb avatar in its working state, name and
 *  live status — the same classes and metrics ChatView renders. */
function PreviewPill(): ReactNode {
	return (
		<span
			className="gui-agent-island"
			style={{ position: "relative", left: "auto", top: "auto", transform: "none", maxWidth: "none" }}
		>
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
		</span>
	);
}

export function GoalSurfacePreview({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [surface, setSurface] = useState<"composer" | "island">("composer");
	const [openPod, setOpenPod] = useState<string | null>("session-goal");
	const [cardOpen, setCardOpen] = useState(true);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown>>("settings.get", { keys: [GOAL_SURFACE_KEY] })
			.then(res => {
				if (alive) setSurface(res?.[GOAL_SURFACE_KEY] === "island" ? "island" : "composer");
			})
			.catch(() => {});
		return () => {
			alive = false;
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
	const cardStyle = (selected: boolean): CSSProperties => ({
		display: "flex",
		flexDirection: "column",
		gap: 10,
		alignItems: "flex-start",
		padding: 14,
		borderRadius: "var(--radius-lg)",
		border: selected ? "1px solid var(--color-accent-bd, var(--color-border))" : "1px solid var(--color-border)",
		background: selected ? "color-mix(in oklab, var(--color-accent) 8%, transparent)" : "transparent",
		cursor: "pointer",
		width: "100%",
	});
	const goalPod = sessionGoalIslandPod({
		detail: previewGoal(),
		rpc: previewRpc,
		sessionId: "goal-surface-preview",
		onChanged: () => {},
		onClose: () => setOpenPod(null),
	});
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
			<span style={{ fontSize: "var(--ui-font-size-sm)", color: "var(--color-text-muted)" }}>
				{t("general.goalSurfacePreview")}
			</span>
			<div
				style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}
				role="radiogroup"
				aria-label={t("general.goalSurfacePreview")}
			>
				<div
					role="radio"
					tabIndex={0}
					aria-checked={surface === "composer"}
					style={cardStyle(surface === "composer")}
					onClick={() => pick("composer")}
					onKeyDown={event => {
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
							pick("composer");
						}
					}}
				>
					<strong>{t("general.goalSurfaceComposer")}</strong>
					<PreviewPill />
					{/* The composer the card lives in: chip row over the real
					    detail card. Clicks inside stop here — exploring the
					    card must not flip the setting by accident. */}
					<div
						style={{ alignSelf: "stretch", display: "flex", flexDirection: "column", gap: 8 }}
						onClick={event => event.stopPropagation()}
						onKeyDown={event => event.stopPropagation()}
					>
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
				</div>
				<div
					role="radio"
					tabIndex={0}
					aria-checked={surface === "island"}
					style={cardStyle(surface === "island")}
					onClick={() => pick("island")}
					onKeyDown={event => {
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
							pick("island");
						}
					}}
				>
					<strong>{t("general.goalSurfaceIsland")}</strong>
					<div style={{ alignSelf: "stretch", display: "flex", flexDirection: "column", alignItems: "center" }}>
						<PreviewPill />
						{/* The real deck (absolute under the pill, here held in a
						    relative stage so it paints where the island puts it):
						    click the pod row to fold/unfold the goal panel. */}
						<div
							style={{ position: "relative", width: "100%", minHeight: openPod ? 264 : 54 }}
							onClick={event => event.stopPropagation()}
							onKeyDown={event => event.stopPropagation()}
						>
							<IslandDeck
								pods={goalPod ? [goalPod] : []}
								openId={openPod}
								onToggle={id => setOpenPod(open => (open === id ? null : id))}
							/>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
