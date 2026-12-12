import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { useMorphWidth } from "@musepi/client-core/src/lib/scene-morph";
import { IslandDeck } from "@musepi/client-ui-agents/src/client/island-deck";
import { sessionGoalIslandPod } from "@musepi/client-ui-agents/src/client/island-pods";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { type GoalDetail, GoalDetailCard } from "@musepi/client-ui-composer/src/composer/goal-detail-card";
import { GoalChip } from "@musepi/client-ui-composer/src/composer/mode-chips";
import { Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import { dispatchSettingsChanged } from "@musepi/client-ui-settings-form";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

/**
 * The `goal.surface` choice, presented the way the surface itself behaves:
 *
 * 1. A banner first — a FIXED-SIZE category portrait: the live island
 *    scene at rest (real pill, real deck with the goal pod row closed,
 *    animated working orb), sized once and never resizing, so the eye
 *    locates what this group of settings is about before reading a row.
 * 2. One row per choice, each with a small preview button: hover (or
 *    focus/tap) pops that surface's own live, explorable preview beside
 *    the row — the composer chip+card, or the island pill+deck with its
 *    panel foldable — rendered from the same components against a canned
 *    goal behind a stub RPC, so every control works without touching a
 *    real session.
 *
 * Selecting a row writes the same `goal.surface` key the schema select owns.
 * Lives in Appearance (the surface an active goal is managed on is a
 * display choice); the goal's own switches stay with the modes in Tasks.
 *
 * The island geometry matters and is shared with the real island: the pill
 * sits in a 52px band (6px top, 40px tall) and the deck hangs at top:52px —
 * a 6px breath under the pill, never a void. The stage below reproduces
 * exactly that box, so banner and hover preview hug the pill the same way.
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
 *  live status — the same classes and metrics ChatView renders. A real
 *  button, like ChatView's, so the body's `:has(> .gui-agent-island:active)`
 *  press scale plays in the preview too; it toggles nothing here. */
function PreviewPill(): ReactNode {
	return (
		<button type="button" className="gui-agent-island">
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

/** Pill + deck as one island body (the real structure). `interactive: false`
 *  pins the pod row closed — the banner's fixed-size category portrait. */
function IslandScene({
	openId,
	onToggle,
	interactive = true,
}: {
	openId: string | null;
	onToggle(id: string): void;
	interactive?: boolean;
}): ReactNode {
	const bodyRef = useRef<HTMLDivElement | null>(null);
	// The real island springs its width when the deck/pod changes what fits;
	// the preview runs the same hook over the same key space (open pod), so
	// expanding a pod here widens exactly as it does on the island — the
	// body is a centered flex item, so its auto width is fit-content and the
	// measurement is the honest one (in-flow block fit-content would read
	// the 520px cap for both states and never morph).
	useMorphWidth(bodyRef, `${interactive}:${openId ?? ""}`, { maxWidth: 520 });
	const goalPod = sessionGoalIslandPod({
		detail: previewGoal(),
		rpc: previewRpc,
		sessionId: "goal-surface-preview",
		onChanged: () => {},
		onClose: () => onToggle("session-goal"),
	});
	return (
		<div style={{ width: "100%", display: "flex", flexDirection: "column", alignItems: "center", paddingTop: 4 }}>
			{/* One island body (the real structure): pill row + deck inside a
			    single glass surface, deck hugging the pill — the stage box is
			    the body's own height, so nothing floats or gaps. */}
			<div
				ref={bodyRef}
				className="gui-agent-island-body"
				style={{ position: "relative", left: "auto", top: "auto", transform: "none" }}
			>
				<PreviewPill />
				<IslandDeck
					pods={goalPod ? [goalPod] : []}
					openId={interactive ? openId : null}
					onToggle={interactive ? onToggle : () => {}}
				/>
			</div>
		</div>
	);
}

/** The composer surface, live: chip over its detail card, foldable. */
function ComposerScene(): ReactNode {
	const [cardOpen, setCardOpen] = useState(true);
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 8, width: 320 }}>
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

/** One choice's preview button: hover/focus pops the live surface beside
 *  the row; a short close delay bridges the travel into the popover. */
function SurfacePreviewButton({ kind, label }: { kind: "composer" | "island"; label: string }): ReactNode {
	const [open, setOpen] = useState(false);
	const [podOpen, setPodOpen] = useState<string | null>("session-goal");
	const hideTimer = useRef<number | null>(null);
	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen, { align: "right" });
	const show = (): void => {
		if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
		hideTimer.current = null;
		setOpen(true);
	};
	const hideSoon = (): void => {
		if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
		hideTimer.current = window.setTimeout(() => setOpen(false), 250);
	};
	return (
		<>
			<button
				ref={anchorRef}
				type="button"
				className="gui-settings-reset"
				data-goal-preview-button={kind}
				aria-label={`${label}: ${t("general.goalSurfacePreview")}`}
				title={label}
				onMouseEnter={show}
				onMouseLeave={hideSoon}
				onFocus={show}
				onBlur={hideSoon}
				onClick={event => {
					event.stopPropagation();
					setOpen(value => !value);
				}}
			>
				<Icon name="eye" className="h-3.5 w-3.5" />
			</button>
			{renderMenu(
				<div
					style={{ padding: 12 }}
					onMouseEnter={show}
					onMouseLeave={hideSoon}
					onClick={event => event.stopPropagation()}
				>
					{kind === "composer" ? (
						<ComposerScene />
					) : (
						<div style={{ width: 360 }}>
							<IslandScene openId={podOpen} onToggle={id => setPodOpen(open => (open === id ? null : id))} />
						</div>
					)}
				</div>,
			)}
		</>
	);
}

export function GoalSurfacePreview({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [surface, setSurface] = useState<"composer" | "island">("composer");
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
	const rowStyle = (selected: boolean): CSSProperties => ({
		display: "flex",
		alignItems: "center",
		gap: 10,
		width: "100%",
		padding: "10px 12px",
		borderRadius: "var(--radius-lg)",
		border: selected ? "1px solid var(--color-accent-bd, var(--color-border))" : "1px solid var(--color-border)",
		background: selected ? "color-mix(in oklab, var(--color-accent) 8%, transparent)" : "transparent",
		cursor: "pointer",
		textAlign: "left",
	});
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
		<div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 8 }}>
			{/* The banner: a FIXED-SIZE category portrait — the island scene at
			    rest (pill + goal pod row, panel closed), centered in a box that
			    never resizes. It answers "what is this group of settings
			    about" at a glance; the choices below carry the interactive
			    previews. */}
			<div
				data-goal-banner=""
				style={{
					height: 132,
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					border: "1px solid var(--color-border)",
					borderRadius: "var(--radius-lg)",
					padding: "0 12px",
					overflow: "hidden",
				}}
			>
				<IslandScene openId={null} onToggle={() => {}} interactive={false} />
			</div>
			<div
				style={{ display: "flex", flexDirection: "column", gap: 8 }}
				role="radiogroup"
				aria-label={t("general.goalSurfacePreview")}
			>
				{options.map(option => (
					<div key={option.kind} style={rowStyle(surface === option.kind)} data-goal-surface-option={option.kind}>
						<button
							type="button"
							role="radio"
							aria-checked={surface === option.kind}
							style={{
								flex: 1,
								display: "flex",
								flexDirection: "column",
								alignItems: "flex-start",
								gap: 2,
								background: "none",
								border: 0,
								padding: 0,
								cursor: "pointer",
								textAlign: "left",
								color: "inherit",
								font: "inherit",
							}}
							onClick={() => pick(option.kind)}
						>
							<strong>{option.title}</strong>
							<span style={{ color: "var(--color-text-muted)", fontSize: "var(--ui-font-size-xs)" }}>
								{option.desc}
							</span>
						</button>
						<SurfacePreviewButton kind={option.kind} label={option.title} />
					</div>
				))}
			</div>
		</div>
	);
}
