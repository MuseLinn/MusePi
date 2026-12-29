import {
	MessageCircle as MessageCircleIconData,
	MessageCircleMore as MessageCircleMoreIconData,
	Plug as PlugIconData,
	PlugZap as PlugZapIconData,
	Settings2 as Settings2IconData,
	SlidersHorizontal as SlidersHorizontalIconData,
} from "lucide";
import { type IconInput, MorphIcon } from "morphicons/react";
import { type ReactNode, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../i18n/index.js";
import { isHarmonyShell } from "../../lib/capacitor";
import { hapticSemantic } from "../../lib/haptics";
import { flyElement, tabMorphId, takeMorphRect } from "../../lib/scene-morph";
import { pressableProps } from "./Pressable";

export type MobileTab = "connect" | "chat" | "settings";

export interface MobileTabIconPair {
	readonly idle: IconInput;
	readonly active: IconInput;
	readonly idleName: string;
	readonly activeName: string;
}

/** Refined idle ↔ active Lucide morph pairs matching desktop's MorphIcon language. */
export const MOBILE_TAB_ICONS: Readonly<Record<MobileTab, MobileTabIconPair>> = {
	connect: {
		idle: PlugIconData,
		active: PlugZapIconData,
		idleName: "Plug",
		activeName: "PlugZap",
	},
	chat: {
		idle: MessageCircleIconData,
		active: MessageCircleMoreIconData,
		idleName: "MessageCircle",
		activeName: "MessageCircleMore",
	},
	settings: {
		idle: SlidersHorizontalIconData,
		active: Settings2IconData,
		idleName: "SlidersHorizontal",
		activeName: "Settings2",
	},
};

const LABELS = { connect: "shell.tabConnect", chat: "shell.tabChat", settings: "shell.tabSettings" } as const;
const ORDER: readonly MobileTab[] = ["connect", "chat", "settings"];

/** Directional travel between top-level mobile tabs (matches `ORDER`). */
export function mobileTabDirection(from: MobileTab, to: MobileTab): "forward" | "backward" | "none" {
	const fromIdx = ORDER.indexOf(from);
	const toIdx = ORDER.indexOf(to);
	if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return "none";
	return toIdx > fromIdx ? "forward" : "backward";
}

const TAB_INDICATOR_FALLBACK_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

function readTabIndicatorEasing(): string {
	if (typeof document === "undefined") return TAB_INDICATOR_FALLBACK_EASING;
	const value = getComputedStyle(document.documentElement).getPropertyValue("--motion-spatial-default").trim();
	return value || TAB_INDICATOR_FALLBACK_EASING;
}

/** Fallback duration (ms) for clearing the one-shot same-tab bounce if animationend does not fire. */
const TAB_NUDGE_TIMEOUT_MS = 340;

function readMotionOff(): boolean {
	if (typeof document === "undefined") return false;
	return document.documentElement.classList.contains("gui-motion-off");
}

function readSideRail(): boolean {
	if (typeof document === "undefined") return false;
	return document.documentElement.classList.contains("sh-side-rail");
}

function subscribeRootClass(onStoreChange: () => void): () => void {
	if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => {};
	const observer = new MutationObserver(onStoreChange);
	observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
	return () => observer.disconnect();
}

function useMotionOff(): boolean {
	return useSyncExternalStore(subscribeRootClass, readMotionOff, () => false);
}

function useSideRail(): boolean {
	return useSyncExternalStore(subscribeRootClass, readSideRail, () => false);
}

/** Floating bottom navigation for the mobile shells (Capacitor / HarmonyOS
 * ArkWeb / mobile PWA). Pinned above the gesture bar with 48px tap targets.
 * It is a floating pill rather than a layout row so the transcript and the
 * composer keep their full height — the same geometry HarmonyOS HDS uses for
 * its floating bottom tabs (barOverlap + barFloatingStyle). */
export function MobileTabBar({
	active,
	chatAvailable,
	working = false,
	onChange,
}: {
	active: MobileTab;
	chatAvailable: boolean;
	/** The connected session is working: the chat tab carries a running dot
	 *  (the same state the session rows and the header island already show). */
	working?: boolean;
	onChange(tab: MobileTab): void;
}): ReactNode {
	const itemClass = (id: MobileTab): string =>
		`sh-tabbar-item${active === id ? " sh-tabbar-item--active" : ""}${id === "settings" ? " sh-tabbar-item--pinned-bottom" : ""}`;
	const navRef = useRef<HTMLElement | null>(null);
	const indicatorRef = useRef<HTMLSpanElement | null>(null);
	const prevIndicatorRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
	const lastNavSizeRef = useRef<{ width: number; height: number } | null>(null);
	const lastSideRailRef = useRef<boolean>(readSideRail());
	const indicatorAnimRef = useRef<Animation | null>(null);
	const nudgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [pressedTab, setPressedTab] = useState<MobileTab | null>(null);
	const [nudgingTab, setNudgingTab] = useState<MobileTab | null>(null);
	const motionOff = useMotionOff();
	const sideRail = useSideRail();

	const clearNudge = (tab?: MobileTab): void => {
		if (nudgeTimerRef.current !== null) {
			clearTimeout(nudgeTimerRef.current);
			nudgeTimerRef.current = null;
		}
		setNudgingTab(prev => (tab === undefined || prev === tab ? null : prev));
	};

	const triggerSameTabNudge = (tab: MobileTab): void => {
		if (motionOff) return;
		if (nudgeTimerRef.current !== null) {
			clearTimeout(nudgeTimerRef.current);
			nudgeTimerRef.current = null;
		}
		const arm = (): void => {
			setNudgingTab(tab);
			nudgeTimerRef.current = setTimeout(() => {
				nudgeTimerRef.current = null;
				setNudgingTab(prev => (prev === tab ? null : prev));
			}, TAB_NUDGE_TIMEOUT_MS);
		};
		if (nudgingTab === tab) {
			setNudgingTab(null);
			nudgeTimerRef.current = setTimeout(arm, 0);
		} else {
			arm();
		}
	};

	// Positioning the tile is this effect's job alone.
	//
	// It runs on mount AND on every `active` change, so a second `useEffect`
	// that wrote the same `width`/`transform` afterwards was pure duplication —
	// two owners of one inline style, the second running after paint and
	// re-stating what the flight had already animated.
	useLayoutEffect(() => {
		const place = (fly: boolean): void => {
			const nav = navRef.current;
			const indicator = indicatorRef.current;
			if (!nav || !indicator) return;
			const slot = nav.querySelector<HTMLElement>(`[data-tab-slot="${active}"]`);
			if (!slot) return;
			// Capture the indicator's live visual rect BEFORE cancelling any in-flight
			// animation or moving its resting transform, so both normal switches and
			// rapid mid-flight taps slide seamlessly inside the bar even when the
			// outer scene cache was bypassed.
			const cachedOrigin = fly ? takeMorphRect(tabMorphId(active)) : null;
			const liveRect = fly ? indicator.getBoundingClientRect() : null;
			const origin = fly
				? liveRect && liveRect.width > 0 && liveRect.height > 0
					? { left: liveRect.left, top: liveRect.top, width: liveRect.width, height: liveRect.height }
					: (cachedOrigin ?? prevIndicatorRectRef.current)
				: null;

			indicatorAnimRef.current?.cancel();
			indicatorAnimRef.current = null;

			const n = nav.getBoundingClientRect();
			const s = slot.getBoundingClientRect();
			lastNavSizeRef.current = { width: n.width, height: n.height };
			lastSideRailRef.current = readSideRail();
			// Slots are the same size in a fixed bar, but a disabled item still
			// shares the layout; placing from the measured box keeps this honest if
			// a future item differs.
			indicator.style.width = `${s.width}px`;
			indicator.style.height = `${s.height}px`;
			indicator.style.transform = `translate(${s.left - n.left}px, ${s.top - n.top}px)`;
			if (s.width > 0 && s.height > 0) {
				prevIndicatorRectRef.current = { left: s.left, top: s.top, width: s.width, height: s.height };
			}
			if (fly && origin) {
				const travel = Math.hypot(s.left - origin.left, s.top - origin.top);
				const durationMs = travel > 110 ? 520 : 420;
				indicatorAnimRef.current = flyElement(indicator, origin, {
					durationMs,
					easing: readTabIndicatorEasing(),
					twoStop: true,
				});
			}
		};
		place(true);
		// Crossing the lg breakpoint rotates the bar into the side rail; the
		// tile must re-seat on the new geometry without re-flying. The window
		// resize listener alone races the shell's rail-class toggle (it can
		// measure the pre-rotation geometry and strand the tile outside the
		// rail), so also observe the bar's own box — but ignore no-op initial
		// ResizeObserver deliveries that fire with unchanged `nav` dimensions,
		// otherwise every tab switch cancels its own flight before Frame 1.
		const onResize = (): void => place(false);
		window.addEventListener("resize", onResize);
		window.addEventListener("orientationchange", onResize);
		const nav = navRef.current;
		const ro =
			nav && typeof ResizeObserver !== "undefined"
				? new ResizeObserver(() => {
						const rect = nav.getBoundingClientRect();
						const prev = lastNavSizeRef.current;
						if (prev && Math.abs(rect.width - prev.width) < 0.5 && Math.abs(rect.height - prev.height) < 0.5) {
							return;
						}
						place(false);
					})
				: null;
		if (nav && ro) {
			ro.observe(nav);
		}
		// Re-seat the indicator immediately only when `.sh-side-rail` actually
		// flips on <html> (moving Settings to the bottom of the vertical rail).
		const mo =
			typeof document !== "undefined" && typeof MutationObserver !== "undefined"
				? new MutationObserver(() => {
						const nextRail = readSideRail();
						if (nextRail === lastSideRailRef.current) return;
						lastSideRailRef.current = nextRail;
						place(false);
					})
				: null;
		mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
		return () => {
			window.removeEventListener("resize", onResize);
			window.removeEventListener("orientationchange", onResize);
			ro?.disconnect();
			mo?.disconnect();
			if (nudgeTimerRef.current !== null) {
				clearTimeout(nudgeTimerRef.current);
				nudgeTimerRef.current = null;
			}
		};
	}, [active]);

	// HarmonyOS draws the bar natively (ArkUI Tabs + the system immersive
	// light-sense material, see apps/harmony Index.ets). Painting a second,
	// web-styled bar there would double the navigation and swap a real system
	// material for a CSS imitation. Android / mobile PWA keep this one.
	if (isHarmonyShell()) return null;

	return (
		<nav
			ref={navRef}
			className="sh-tabbar gui-liquid-glass"
			data-rail-mode={sideRail ? "slim-rail" : "bottom-pill"}
			aria-label={t("shell.tabNavigation")}
		>
			{/* The travelling accent tile. It sits behind the items and is
			 * decorative: the active state is still announced by `aria-current`
			 * on the button itself. */}
			<span ref={indicatorRef} className="sh-tabbar-indicator" aria-hidden="true" />
			{ORDER.map(tab => {
				const pair = MOBILE_TAB_ICONS[tab];
				// Chat is only a destination once there is a session to show.
				const chatGated = tab === "chat" && !chatAvailable;
				const isActive = active === tab;
				const isMorphed = isActive || (!chatGated && pressedTab === tab);
				const isNudging = isActive && nudgingTab === tab;
				const clearPress = (): void => setPressedTab(prev => (prev === tab ? null : prev));
				return (
					<button
						key={tab}
						type="button"
						className={itemClass(tab)}
						data-tab-slot={tab}
						data-rail-pinned={tab === "settings" ? "bottom" : undefined}
						data-tab-nudge={isNudging ? "true" : undefined}
						data-morph-id={isActive ? tabMorphId(tab) : undefined}
						aria-current={isActive ? "page" : undefined}
						disabled={chatGated}
						onPointerUp={clearPress}
						onPointerCancel={clearPress}
						onPointerLeave={clearPress}
						onBlur={clearPress}
						onAnimationEnd={() => {
							if (isNudging) clearNudge(tab);
						}}
						onClick={() => {
							clearPress();
							if (isActive) {
								hapticSemantic("tick");
								triggerSameTabNudge(tab);
							} else {
								clearNudge();
								hapticSemantic("select");
							}
							onChange(tab);
						}}
						{...pressableProps({
							disabled: chatGated,
							onPointerDown: () => {
								if (!chatGated) setPressedTab(tab);
							},
						})}
					>
						<span
							className={`sh-tabbar-icon${isActive ? " sh-tabbar-icon--active" : ""}`}
							data-morph-state={isMorphed ? "active" : "idle"}
							data-morph-icon={isMorphed ? pair.activeName : pair.idleName}
							aria-hidden="true"
						>
							<MorphIcon
								icon={isMorphed ? pair.active : pair.idle}
								size={20}
								strokeWidth={isActive ? 2.15 : 1.9}
								spring="snappy"
								reducedMotion={motionOff ? "always" : "user"}
							/>
						</span>
						{tab === "chat" && working && (
							<span className="sh-tabbar-dot" role="img" aria-label={t("agents.agentStatusRunning")} />
						)}
						<span>{t(LABELS[tab])}</span>
					</button>
				);
			})}
		</nav>
	);
}
