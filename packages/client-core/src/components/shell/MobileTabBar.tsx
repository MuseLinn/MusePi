import { Link2, MessageSquare, Settings } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { t } from "../../i18n/index.js";
import { isHarmonyShell } from "../../lib/capacitor";
import { flyElement, tabMorphId, takeMorphRect } from "../../lib/scene-morph";
import { pressableProps } from "./Pressable";

export type MobileTab = "connect" | "chat" | "settings";

const ICONS = { connect: Link2, chat: MessageSquare, settings: Settings } as const;
const LABELS = { connect: "shell.tabConnect", chat: "shell.tabChat", settings: "shell.tabSettings" } as const;
const ORDER: readonly MobileTab[] = ["connect", "chat", "settings"];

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
	const itemClass = (id: MobileTab): string => `sh-tabbar-item${active === id ? " sh-tabbar-item--active" : ""}`;
	const navRef = useRef<HTMLElement | null>(null);
	const indicatorRef = useRef<HTMLSpanElement | null>(null);

	// Positioning the tile is this effect's job alone.
	//
	// It runs on mount AND on every `active` change, so a second `useEffect`
	// that wrote the same `width`/`transform` afterwards was pure duplication —
	// two owners of one inline style, the second running after paint and
	// re-stating what the flight had already animated. `flyElement` is a Web
	// Animations call, so the duplicate did not visibly break the flight, which
	// is exactly why it survived: it only added a way for the two to disagree.
	useLayoutEffect(() => {
		const place = (fly: boolean): void => {
			const nav = navRef.current;
			const indicator = indicatorRef.current;
			if (!nav || !indicator) return;
			const slot = nav.querySelector<HTMLElement>(`[data-tab-slot="${active}"]`);
			if (!slot) return;
			const n = nav.getBoundingClientRect();
			const s = slot.getBoundingClientRect();
			// Slots are the same size in a fixed bar, but a disabled item still
			// shares the layout; placing from the measured box keeps this honest if
			// a future item differs.
			indicator.style.width = `${s.width}px`;
			indicator.style.height = `${s.height}px`;
			indicator.style.transform = `translate(${s.left - n.left}px, ${s.top - n.top}px)`;
			if (fly) flyElement(indicator, takeMorphRect(tabMorphId(active)));
		};
		place(true);
		// Crossing the lg breakpoint rotates the bar into the side rail; the
		// tile must re-seat on the new geometry without re-flying. The window
		// resize listener alone races the shell's rail-class toggle (it can
		// measure the pre-rotation geometry and strand the tile outside the
		// rail), so also observe the bar's own box: a mode flip changes its
		// size (239×60 ↔ 91×200) after the class lands, and RO callbacks run
		// before paint.
		const onResize = (): void => place(false);
		window.addEventListener("resize", onResize);
		const nav = navRef.current;
		const ro = nav && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => place(false)) : null;
		if (nav && ro) ro.observe(nav);
		return () => {
			window.removeEventListener("resize", onResize);
			ro?.disconnect();
		};
	}, [active]);

	// HarmonyOS draws the bar natively (ArkUI Tabs + the system immersive
	// light-sense material, see apps/harmony Index.ets). Painting a second,
	// web-styled bar there would double the navigation and swap a real system
	// material for a CSS imitation. Android / mobile PWA keep this one.
	if (isHarmonyShell()) return null;

	return (
		<nav ref={navRef} className="sh-tabbar gui-liquid-glass" aria-label={t("shell.tabNavigation")}>
			{/* The travelling accent tile. It sits behind the items and is
			 * decorative: the active state is still announced by `aria-current`
			 * on the button itself. */}
			<span ref={indicatorRef} className="sh-tabbar-indicator" aria-hidden="true" />
			{ORDER.map(tab => {
				const Icon = ICONS[tab];
				// Chat is only a destination once there is a session to show.
				const chatGated = tab === "chat" && !chatAvailable;
				return (
					<button
						key={tab}
						type="button"
						className={itemClass(tab)}
						data-tab-slot={tab}
						data-morph-id={active === tab ? tabMorphId(tab) : undefined}
						aria-current={active === tab ? "page" : undefined}
						disabled={chatGated}
						onClick={() => onChange(tab)}
						{...pressableProps({ disabled: chatGated })}
					>
						<Icon size={20} aria-hidden="true" />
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
