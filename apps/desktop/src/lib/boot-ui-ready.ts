/**
 * First-screen readiness gate for the startup splash.
 *
 * The splash is a promise: when it leaves, the screen behind it is the real
 * first screen — navigation destinations registered, the restored destination
 * decided, its panel populated, and the chat/welcome surface with its composer
 * mounted and painted. This module owns that decision:
 *
 *  - `bootUiBlockers` names every fact still missing (pure; the single list the
 *    tests and the UI both read — a missing fact can never be skipped silently).
 *  - `destinationSettled` is the rail decision: a persisted lane hint or a
 *    restored lane session must have landed on its registered destination
 *    before the shell is shown, so the first visible frame is never the wrong
 *    interface that corrects a beat later.
 *  - `firstScreenSurfaceReady` is the DOM witness: real content markers (no
 *    boot placeholder) for the active destination and its panel.
 *  - `useBootUiGate` wires those facts: it polls the shell root on animation
 *    frames until the surface stays complete for two frames (mounted ×
 *    painted), latches the reveal once, resets on a new boot, and carries a
 *    bounded fallback timer so an unsatisfiable gate can never pin the splash
 *    forever (the splash meanwhile escalates to slow → stalled with export /
 *    restart recovery through `useBootStatus`).
 */
import { useEffect, useRef, useState } from "react";

/** Hard ceiling on how long the shell may stay behind the opaque splash while
 *  the readiness facts do not all arrive. By this point the splash's own
 *  slow/stalled watchdog has shown the notice and recovery controls for
 *  several seconds; the gate then hands off to the mounted shell so the app
 *  can never be permanently unreachable. */
export const UI_READY_FALLBACK_MS = 35_000;

/** Consecutive animation frames the first screen must stay complete before it
 *  counts as painted (mounted in frame N, composited in frame N+2). */
export const SURFACE_PAINT_FRAMES = 2;

/** Every fact the splash waits for. One list, so the UI and the tests can
 *  never disagree about what "ready" means. */
export type BootUiBlocker = "booting" | "connect" | "registry" | "restore" | "destination" | "surface";

export interface BootUiFacts {
	booting: boolean;
	/** The RPC client exists (the daemon connection settled). */
	connected: boolean;
	/** Navigation metadata has answered at least once: W488's light
	 *  `useExtensionNav` data (`extensions.nav`, mirrored in the light/full
	 *  `extensions.list` responses; older daemons fill it from the full list). */
	registryLoaded: boolean;
	/** A persisted session restore is still proving its target. */
	restorePending: boolean;
	/** The rail destination is final and registered (`destinationSettled`). */
	destinationSettled: boolean;
	/** The first-screen surface + its panel rendered real content. */
	surfaceReady: boolean;
}

/** Ordered list of facts still missing; empty means the splash may hand off. */
export function bootUiBlockers(facts: BootUiFacts): BootUiBlocker[] {
	const blockers: BootUiBlocker[] = [];
	if (facts.booting) blockers.push("booting");
	if (!facts.connected) blockers.push("connect");
	if (!facts.registryLoaded) blockers.push("registry");
	if (facts.restorePending) blockers.push("restore");
	if (!facts.destinationSettled) blockers.push("destination");
	if (!facts.surfaceReady) blockers.push("surface");
	return blockers;
}

export interface DestinationGateInput {
	/** Navigation metadata answered (contributed destinations are known). */
	registryLoaded: boolean;
	/** Boot restore has not reached a terminal decision yet. */
	restorePending: boolean;
	/** The rail's current contributed destination (null = a built-in pane). */
	destinationId: string | null;
	/** Destination ids registered by the extension registry. */
	registeredIds: readonly string[];
	/** The restored/selected session's interface kind. */
	selectedLaneKind: "lane" | "coder" | "unknown" | null | undefined;
	/** Whether the `bot` lane destination is registered at all. */
	laneRegistered: boolean;
}

/**
 * True once the destination the shell paints cannot change again during boot.
 *
 *  - Registry not loaded / restore still deciding → not settled.
 *  - A contributed destination only owns the frame once its registration is in.
 *  - A lane session must land on the lane (and a coder session must leave it)
 *    before the frame is shown — the destination sync effect runs after paint,
 *    so without this the first frame could be the workbench for a bot restore
 *    (or the lane for a coder restore).
 *  - A persisted lane hint with no session yet is covered by `restorePending`;
 *    once restore says the id is gone the destination is reset before settled.
 */
export function destinationSettled(input: DestinationGateInput): boolean {
	if (!input.registryLoaded || input.restorePending) return false;
	if (input.destinationId !== null) {
		if (!input.registeredIds.includes(input.destinationId)) return false;
		if (input.destinationId === "bot" && input.selectedLaneKind === "coder") return false;
		return true;
	}
	if (input.selectedLaneKind === "lane" && input.laneRegistered) return false;
	return true;
}

/** Whether the splash may begin its hand-off/cross-fade. The gate must be
 *  revealed; a boot that failed outright (`connected` false after `booting`
 *  settled → the connection/recovery page) also dismisses the splash so the
 *  recovery UI is reachable. Mini windows keep their own un-gated surface. */
export function splashSettledFor(input: {
	booting: boolean;
	mini: boolean;
	connected: boolean;
	revealed: boolean;
}): boolean {
	if (input.booting) return false;
	return input.mini || !input.connected || input.revealed;
}

export interface SurfaceProbeOptions {
	/** Contributed destination owning the column, or null for built-in panes. */
	destinationId: string | null;
	/** Panel id the destination declares (bot lane → "bot"). */
	panelId?: string | null;
}

/** True when the element lives inside a keeper/pane the shell has hidden. */
function insideHiddenKeeper(el: Element): boolean {
	return el.closest(".gui-chat-keeper--hidden, .gui-chat-col-keeper--hidden, [hidden]") !== null;
}

function panelFor(root: ParentNode, panelId: string): Element | null {
	for (const el of Array.from(root.querySelectorAll("[data-panel]"))) {
		if (el.getAttribute("data-panel") === panelId) return el;
	}
	return null;
}

/** Bot lane panel real content: a tile, a list row, an empty-lane hint or the
 *  visible load-failure alert (role=alert). The loading branch (`role=status`
 *  empty-desc) deliberately does not count. */
const BOT_PANEL_CONTENT =
	".gui-bot-tile, .gui-bot-row, .gui-bot-first-compact, .gui-bot-firstrun, .gui-bot-section-toggle";

function panelContentReady(panel: Element, panelId: string): boolean {
	if (panelId === "bot")
		return panel.querySelector(BOT_PANEL_CONTENT) !== null || panel.querySelector('[role="alert"]') !== null;
	return (
		panel.querySelector("[data-contributed-panel] > *") !== null ||
		panel.querySelector(".gui-pane-side > *") !== null ||
		panel.querySelector('[role="alert"]') !== null
	);
}

/**
 * DOM witness for "the first screen is composed". Uses the concrete content
 * markers of the surfaces that can own a cold-start frame:
 *
 *  - chat / welcome: ChatView's `.gui-chat-body` or `.gui-welcome-card`
 *    together with the composer editor inside `.gui-composer-host`. The bare
 *    host exists before the composer's compiled slot module lands, so the
 *    editor is the proof that the input card is really there.
 *  - bot lane landing (no chat open): the `.gui-bot-firstrun-title` page.
 *  - a page destination: its `.gui-page-card` is populated and the chat keeper
 *    is hidden.
 *  - no `.gui-chat-boot` placeholder may be visible in any of those cases.
 *  - the active contributed destination's panel must carry real content.
 *
 * `inert` is intentionally ignored: the shell root is inert while the opaque
 * splash still covers it, and that is exactly when this probe runs.
 */
export function firstScreenSurfaceReady(root: ParentNode, options: SurfaceProbeOptions): boolean {
	for (const placeholder of Array.from(root.querySelectorAll(".gui-chat-boot"))) {
		if (!insideHiddenKeeper(placeholder)) return false;
	}
	const editor = root.querySelector(".gui-composer-host .gui-composer-editor");
	const chatBody = root.querySelector(".gui-chat-body");
	const chatReady = chatBody !== null && !insideHiddenKeeper(chatBody) && editor !== null;
	const welcomeCard = root.querySelector(".gui-welcome-card");
	const welcomeReady = welcomeCard !== null && !insideHiddenKeeper(welcomeCard) && editor !== null;
	const landingReady = root.querySelector(".gui-bot-firstrun-title") !== null;
	let primaryReady = chatReady || welcomeReady || landingReady;
	if (!primaryReady) {
		const page = root.querySelector(".gui-page-card");
		const chatKeeperVisible = Array.from(root.querySelectorAll(".gui-chat-keeper")).some(
			el => !el.classList.contains("gui-chat-keeper--hidden"),
		);
		primaryReady =
			page !== null &&
			!insideHiddenKeeper(page) &&
			page.childElementCount > 0 &&
			page.querySelector(".gui-chat-boot, [data-page-loading]") === null &&
			!chatKeeperVisible;
	}
	if (!primaryReady) return false;
	if (options.destinationId !== null) {
		const panelId = options.panelId ?? options.destinationId;
		const panel = panelFor(root, panelId);
		if (panel === null || !panelContentReady(panel, panelId)) return false;
	}
	return true;
}

export interface BootUiGateInput {
	booting: boolean;
	connected: boolean;
	registryLoaded: boolean;
	restorePending: boolean;
	destinationSettled: boolean;
	destinationId: string | null;
	panelId?: string | null;
	/** The mounted shell root whose subtree the surface probe inspects. */
	root: () => ParentNode | null;
	/** Test seams. */
	fallbackMs?: number;
	probe?: (root: ParentNode, options: SurfaceProbeOptions) => boolean;
}

export interface BootUiGateState {
	/** The splash may hand off (all facts met, or the bounded fallback fired). */
	revealed: boolean;
	/** All facts are met right now (false after the fallback reveal). */
	ready: boolean;
	/** The bounded fallback opened the gate. */
	timedOut: boolean;
	blockers: BootUiBlocker[];
	surfaceReady: boolean;
}

/**
 * The gate's state machine. `revealed` latches true on either the full set of
 * facts or the bounded fallback, and only resets when the shell leaves
 * (`booting`/disconnected) — later navigation never re-covers a revealed app.
 */
export function useBootUiGate(input: BootUiGateInput): BootUiGateState {
	const {
		booting,
		connected,
		registryLoaded,
		restorePending,
		destinationSettled: destinationOk,
		destinationId,
	} = input;
	const panelId = input.panelId ?? null;
	const fallbackMs = input.fallbackMs ?? UI_READY_FALLBACK_MS;
	const probe = input.probe ?? firstScreenSurfaceReady;
	const readRoot = input.root;
	const probeRef = useRef(probe);
	probeRef.current = probe;
	const rootRef = useRef(readRoot);
	rootRef.current = readRoot;
	const optionsRef = useRef<SurfaceProbeOptions>({ destinationId, panelId });
	optionsRef.current = { destinationId, panelId };

	const [surfaceReady, setSurfaceReady] = useState(false);
	const [timedOut, setTimedOut] = useState(false);
	const [latched, setLatched] = useState(false);

	const active = !booting && connected;
	const baseBlockers = bootUiBlockers({
		booting,
		connected,
		registryLoaded,
		restorePending,
		destinationSettled: destinationOk,
		surfaceReady: true,
	});
	const baseKey = baseBlockers.join(",");

	// Surface probe: only once every non-surface fact holds; runs on animation
	// frames and needs SURFACE_PAINT_FRAMES consecutive complete frames.
	useEffect(() => {
		if (!active) {
			if (booting) setSurfaceReady(false);
			return;
		}
		// Once latched, keep the last proven surface state: a later navigation
		// must not turn a revealed app back into "surface missing".
		if (latched) return;
		if (baseKey !== "") {
			setSurfaceReady(false);
			return;
		}
		let cancelled = false;
		let frameId = 0;
		let stable = 0;
		const step = (): void => {
			if (cancelled) return;
			const node = rootRef.current();
			let ok = false;
			if (node !== null) {
				try {
					ok = probeRef.current(node, optionsRef.current);
				} catch {
					ok = false;
				}
			}
			if (ok) {
				stable += 1;
				if (stable >= SURFACE_PAINT_FRAMES) {
					setSurfaceReady(true);
					return;
				}
			} else {
				stable = 0;
			}
			frameId = requestAnimationFrame(step);
		};
		frameId = requestAnimationFrame(step);
		return () => {
			cancelled = true;
			cancelAnimationFrame(frameId);
		};
	}, [active, baseKey, latched, booting]);

	// Bounded fallback: a gate that cannot be satisfied hands off anyway after
	// fallbackMs so the app is never permanently hidden behind the splash.
	useEffect(() => {
		if (!active) {
			if (booting) setTimedOut(false);
			return;
		}
		if (latched) return;
		const timer = setTimeout(() => setTimedOut(true), fallbackMs);
		return () => clearTimeout(timer);
	}, [active, latched, fallbackMs, booting]);

	// Latch the reveal. A new boot attempt resets it; a transient disconnect
	// after reveal must not re-cover the already-mounted shell with the splash.
	useEffect(() => {
		if (booting) {
			setLatched(false);
			return;
		}
		if (!active) return;
		if (!latched && (timedOut || (baseKey === "" && surfaceReady))) setLatched(true);
	}, [booting, active, latched, timedOut, baseKey, surfaceReady]);

	const blockers = bootUiBlockers({
		booting,
		connected,
		registryLoaded,
		restorePending,
		destinationSettled: destinationOk,
		surfaceReady,
	});
	return {
		revealed: latched,
		ready: active && blockers.length === 0,
		timedOut,
		blockers,
		surfaceReady,
	};
}
