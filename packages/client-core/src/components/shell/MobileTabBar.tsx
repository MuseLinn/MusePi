import { Link2, MessageSquare, Settings } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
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
	onChange,
}: {
	active: MobileTab;
	chatAvailable: boolean;
	onChange(tab: MobileTab): void;
}): ReactNode {
	const itemClass = (id: MobileTab): string => `sh-tabbar-item${active === id ? " sh-tabbar-item--active" : ""}`;
	const navRef = useRef<HTMLElement | null>(null);
	const indicatorRef = useRef<HTMLSpanElement | null>(null);

	// The accent tile travels between slots instead of blinking off and on.
	//
	// It is one element for the whole bar, positioned over the active item, so a
	// switch has somewhere continuous to move FROM. The source rect was cached
	// by `selectTab` (which knows the switch is about to happen) — without that
	// the tile would already be at the destination when this effect ran and the
	// flight would be zero-length.
	useLayoutEffect(() => {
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
		flyElement(indicator, takeMorphRect(tabMorphId(active)));
	}, [active]);

	// Position once on mount too (no cached rect: it just appears in place).
	useEffect(() => {
		const nav = navRef.current;
		const indicator = indicatorRef.current;
		if (!nav || !indicator) return;
		const slot = nav.querySelector<HTMLElement>(`[data-tab-slot="${active}"]`);
		if (!slot) return;
		const n = nav.getBoundingClientRect();
		const s = slot.getBoundingClientRect();
		indicator.style.width = `${s.width}px`;
		indicator.style.height = `${s.height}px`;
		indicator.style.transform = `translate(${s.left - n.left}px, ${s.top - n.top}px)`;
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
						<span>{t(LABELS[tab])}</span>
					</button>
				);
			})}
		</nav>
	);
}
