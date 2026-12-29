import { motionDisabled, playAttentionBounce, playGooeyMorph } from "@musepi/client-core";
import { HeightMorph, SlidingNumber, StatusText } from "@musepi/client-ui-primitives";
import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from "react";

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
	onSettled,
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
	/** Called when the deck's HeightMorph spring finishes settling. */
	onSettled?: () => void;
}): ReactNode {
	// Length is part of the key: a pod appearing/disappearing while another is
	// open still morphs to the deck's new height, and folding/unfolding is a
	// key change too — that is what makes the hover reveal spring instead
	// of mounting at full height.
	const morphKey = `${hidden ? "folded" : "open"}|${pods.map(pod => pod.id).join(",")}|${openId ?? ""}`;
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const prevHidden = useRef(hidden);
	const prevPodCount = useRef(pods.length);
	const prevAlertPodIdsRef = useRef<Set<string>>(new Set());
	const prevGooCountRef = useRef(pods.length);
	const pendingExit = useRef<HTMLDivElement | null>(null);
	const activeExit = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const alertIds = new Set(pods.filter(p => p.tone === "warn" || p.tone === "danger").map(p => p.id));
		let addedAlert = false;
		for (const id of alertIds) {
			if (!prevAlertPodIdsRef.current.has(id)) addedAlert = true;
		}
		prevAlertPodIdsRef.current = alertIds;
		if (addedAlert && !hidden && rootRef.current) {
			playAttentionBounce(rootRef.current, { heightPx: 8, hops: 1, durationMs: 340 });
		}
	}, [pods, hidden]);

	useEffect(() => {
		const prevCount = prevGooCountRef.current;
		prevGooCountRef.current = pods.length;
		const toggledEmpty = (prevCount === 0 && pods.length > 0) || (prevCount > 0 && pods.length === 0);
		if (toggledEmpty && bodyRef.current) {
			// Apply gooey filter strictly to the inner non-glass rows box — never a backdrop-filter host.
			const handle = playGooeyMorph(bodyRef.current, { durationMs: 300, blurPx: 4 });
			return () => handle.cancel();
		}
		return undefined;
	}, [pods.length]);

	// Capture an out-of-flow visual snapshot before HeightMorph unmounts the
	// rows when folding shut: otherwise the rows vanish on frame 0 and the
	// spring collapses an empty glass box. The snapshot lives on the deck
	// root (NOT inside HeightMorph's measured body): an absolute child inside
	// the measured body would inflate its scrollHeight and make HeightMorph
	// retarget back to the old height on the first frame.
	const collapsingToZero =
		(hidden && !prevHidden.current && prevPodCount.current > 0) ||
		(!hidden && pods.length === 0 && prevPodCount.current > 0);
	if (collapsingToZero && bodyRef.current && bodyRef.current.offsetHeight > 0 && !motionDisabled()) {
		const exitWrap = document.createElement("div");
		exitWrap.className = "gui-island-deck-exit";
		exitWrap.setAttribute("aria-hidden", "true");
		exitWrap.inert = true;
		for (const child of [...bodyRef.current.children]) {
			if ((child as HTMLElement).classList.contains("gui-island-deck-exit")) continue;
			const clone = child.cloneNode(true) as HTMLElement;
			for (const el of clone.querySelectorAll("[id]")) el.removeAttribute("id");
			exitWrap.appendChild(clone);
		}
		if (exitWrap.childElementCount > 0) pendingExit.current = exitWrap;
	}
	prevHidden.current = hidden;
	prevPodCount.current = pods.length;

	useLayoutEffect(() => {
		activeExit.current?.remove();
		activeExit.current = null;
		const exitEl = pendingExit.current;
		pendingExit.current = null;
		const root = rootRef.current;
		if (!exitEl || !root) return;
		if (!hidden && pods.length > 0) return;

		activeExit.current = exitEl;
		root.appendChild(exitEl);
		const anim = exitEl.animate?.(
			[
				{ opacity: 1, transform: "translateY(0)" },
				{ opacity: 0, transform: "translateY(-4px)" },
			],
			{ duration: 160, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
		);
		const cleanup = (): void => {
			exitEl.remove();
			if (activeExit.current === exitEl) activeExit.current = null;
		};
		anim?.addEventListener("finish", cleanup, { once: true });
		anim?.addEventListener("cancel", cleanup, { once: true });
		const fallback = window.setTimeout(cleanup, 220);
		return () => {
			window.clearTimeout(fallback);
			anim?.cancel();
			cleanup();
		};
	}, [morphKey, hidden, pods.length]);

	return (
		<div
			className="gui-island-deck"
			data-empty={pods.length === 0 ? "" : undefined}
			data-collapsed={hidden && pods.length > 0 ? "" : undefined}
			ref={el => {
				rootRef.current = el;
				if (deckRef) deckRef.current = el;
			}}
		>
			<HeightMorph
				morphKey={morphKey}
				fade={false}
				innerRef={bodyRef}
				onSettled={onSettled}
				className="gui-island-deck-body"
			>
				{hidden
					? null
					: pods.map(pod => <IslandPodRow key={pod.id} pod={pod} open={openId === pod.id} onToggle={onToggle} />)}
			</HeightMorph>
		</div>
	);
}

function renderPodCount(count: string | number): ReactNode {
	if (typeof count === "number") {
		return <SlidingNumber value={count} />;
	}
	const trimmed = count.trim();
	const fraction = /^(\d+)\s*\/\s*(\d+)$/.exec(trimmed);
	if (fraction) {
		return (
			<>
				<SlidingNumber value={Number(fraction[1])} />/<SlidingNumber value={Number(fraction[2])} />
			</>
		);
	}
	if (/^\d+$/.test(trimmed)) {
		return <SlidingNumber value={Number(trimmed)} />;
	}
	return count;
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
	const rowRef = useRef<HTMLDivElement | null>(null);
	const panelRef = useRef<HTMLDivElement | null>(null);
	const prevOpen = useRef(open);
	const pendingPanelExit = useRef<{ el: HTMLElement; deck: HTMLElement } | null>(null);
	const activePanelExit = useRef<HTMLElement | null>(null);

	if (prevOpen.current && !open && panelRef.current && panelRef.current.offsetHeight > 0 && !motionDisabled()) {
		const deckEl = rowRef.current?.closest<HTMLElement>(".gui-island-deck");
		if (deckEl) {
			const panelRect = panelRef.current.getBoundingClientRect();
			const deckRect = deckEl.getBoundingClientRect();
			const clone = panelRef.current.cloneNode(true) as HTMLElement;
			clone.className = "gui-island-pod-panel-exit";
			clone.removeAttribute("role");
			clone.removeAttribute("aria-label");
			clone.setAttribute("aria-hidden", "true");
			clone.inert = true;
			clone.style.top = `${panelRect.top - deckRect.top}px`;
			clone.style.left = `${panelRect.left - deckRect.left}px`;
			clone.style.width = `${panelRect.width}px`;
			for (const el of clone.querySelectorAll("[id]")) el.removeAttribute("id");
			pendingPanelExit.current = { el: clone, deck: deckEl };
		}
	}
	prevOpen.current = open;

	useLayoutEffect(() => {
		activePanelExit.current?.remove();
		activePanelExit.current = null;
		const exit = pendingPanelExit.current;
		pendingPanelExit.current = null;
		if (open || !exit) return;

		activePanelExit.current = exit.el;
		exit.deck.appendChild(exit.el);
		const anim = exit.el.animate?.(
			[
				{ opacity: 1, transform: "translateY(0)" },
				{ opacity: 0, transform: "translateY(-4px)" },
			],
			{ duration: 150, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
		);
		const cleanup = (): void => {
			exit.el.remove();
			if (activePanelExit.current === exit.el) activePanelExit.current = null;
		};
		anim?.addEventListener("finish", cleanup, { once: true });
		anim?.addEventListener("cancel", cleanup, { once: true });
		const fallback = window.setTimeout(cleanup, 200);
		return () => {
			window.clearTimeout(fallback);
			anim?.cancel();
			cleanup();
		};
	}, [open]);

	return (
		<div ref={rowRef} className="gui-island-pod-item" data-pod={pod.id} data-open={open || undefined}>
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
				<span className="gui-island-pod-label">
					<StatusText text={pod.label} inline role="none" />
				</span>
				{pod.meta !== undefined && (
					<span className="gui-island-pod-meta">
						<StatusText text={pod.meta} inline role="none" />
					</span>
				)}
				{pod.count !== undefined && <span className="gui-island-pod-count">{renderPodCount(pod.count)}</span>}
				<span className="gui-island-pod-chev" aria-hidden="true">
					{expandable ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
				</span>
			</button>
			{expandable && open ? (
				<div ref={panelRef} className="gui-island-pod-panel" role="region" aria-label={pod.panelLabel}>
					{pod.panel}
				</div>
			) : null}
		</div>
	);
}
