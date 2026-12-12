import { HeightMorph } from "@musepi/client-ui-primitives";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode, RefObject } from "react";

/**
 * The agent island's pod deck.
 *
 * The island used to be one 40px identity pill. It is now a carrier: the pill
 * stays the conversation's identity row, and an attached deck below it hosts
 * one compact row per piece of *session status* that used to sit as a dock
 * above the composer (session todos, background jobs, a pending approval).
 * This is the ds-bot `DynamicIsland` mechanism, rebuilt on MusePi's own motion:
 *
 * - Every pod is a 32px row with an optional expandable panel; only ONE pod is
 *   open at a time and the deck's choice lives in the caller.
 * - Expand/collapse is MusePi's height-morph standard (`HeightMorph`, the
 *   shared spring), not a CSS transition — one shape change, one tween, no
 *   staged reveal re-driving the same height.
 * - The deck mounts even when empty: `HeightMorph` then springs 0 → the first
 *   pod's height, so a pod appearing is a morph instead of a pop.
 *
 * The deck is the island body's second half: it renders INSIDE
 * `.gui-agent-island-body` under the identity pill row, sharing the body's
 * one glass surface (the reference island's single morphing body, not a
 * second card floating below). It never pushes the transcript — the body
 * overlays, and the chat column reserves the deck's resting height so no
 * message is covered (ChatView publishes `--gui-island-deck-h`).
 */
export interface IslandPodModel {
	/** Stable id: the single-open state and the morph key are keyed off it. */
	id: string;
	icon?: ReactNode;
	/** Leading status dot tone; omitted = no dot. */
	dotTone?: "accent" | "warn" | "danger" | "ok";
	label: string;
	/** Quiet trailing reading (elapsed time, phase, …). */
	meta?: string;
	/** Right-aligned pill reading (`2`, `1/4`, …). */
	count?: string;
	/** Row tone for states that must read as attention (approval waiting). */
	tone?: "warn" | "danger";
	/** Accessible name of the expanded region. */
	panelLabel: string;
	/** Expanded body. Omitted = the row is a jump, not a disclosure. */
	panel?: ReactNode;
	/** Jump action for a row with no panel. */
	onJump?(): void;
}

export function IslandDeck({
	pods,
	hidden = false,
	openId,
	onToggle,
	deckRef,
}: {
	pods: readonly IslandPodModel[];
	/** Resting fold: the deck stays MOUNTED but springs to zero height (the
	 *  caller hides it only while idle with the pointer away, the reference
	 *  island's compact mode). Unmounting would pop the pods in on hover;
	 *  folding through HeightMorph gives the spring both ways. The card
	 *  chrome goes transparent while folded (CSS `[data-collapsed]`). */
	hidden?: boolean;
	/** Id of the open pod, or null. Single-open: the caller owns the choice. */
	openId: string | null;
	onToggle(id: string): void;
	deckRef?: RefObject<HTMLDivElement | null>;
}): ReactNode {
	// Length is part of the key: a pod appearing/disappearing while another is
	// open still morphs to the deck's new height, and folding/unfolding is a
	// key change too — that is what makes the hover reveal spring instead
	// of mounting at full height.
	const morphKey = `${hidden ? "folded" : "open"}|${pods.map(pod => pod.id).join(",")}|${openId ?? ""}`;
	return (
		<div
			className="gui-island-deck"
			data-empty={pods.length === 0 ? "" : undefined}
			data-collapsed={hidden && pods.length > 0 ? "" : undefined}
			ref={deckRef}
		>
			<HeightMorph morphKey={morphKey} className="gui-island-deck-body">
				{hidden
					? null
					: pods.map(pod => <IslandPodRow key={pod.id} pod={pod} open={openId === pod.id} onToggle={onToggle} />)}
			</HeightMorph>
		</div>
	);
}

function IslandPodRow({
	pod,
	open,
	onToggle,
}: {
	pod: IslandPodModel;
	open: boolean;
	onToggle(id: string): void;
}): ReactNode {
	const expandable = pod.panel !== undefined;
	return (
		<div className="gui-island-pod-item" data-pod={pod.id} data-open={open || undefined}>
			<button
				type="button"
				className="gui-island-pod"
				data-pod={pod.id}
				data-tone={pod.tone}
				aria-expanded={expandable ? open : undefined}
				onClick={() => (expandable ? onToggle(pod.id) : pod.onJump?.())}
			>
				{pod.dotTone !== undefined && (
					<span className="gui-island-pod-dot" data-tone={pod.dotTone} aria-hidden="true" />
				)}
				{pod.icon !== undefined && (
					<span className="gui-island-pod-ico" aria-hidden="true">
						{pod.icon}
					</span>
				)}
				<span className="gui-island-pod-label">{pod.label}</span>
				{pod.meta !== undefined && <span className="gui-island-pod-meta">{pod.meta}</span>}
				{pod.count !== undefined && <span className="gui-island-pod-count">{pod.count}</span>}
				<span className="gui-island-pod-chev" aria-hidden="true">
					{expandable ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
				</span>
			</button>
			{expandable && open ? (
				<div className="gui-island-pod-panel" role="region" aria-label={pod.panelLabel}>
					{pod.panel}
				</div>
			) : null}
		</div>
	);
}
