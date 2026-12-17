import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import { measure, mount, sleep, type GuiScenario } from "../gui-probe-helpers";

/**
 * The collapsed notification deck under the bell (#W456).
 *
 * Depth is now two dedicated rounded trays below the head — never clipped real
 * cards. Pins:
 *  - shelf 1 / 2 sit flush under the head bottom, peeking 6 / 12px, inset by
 *    the head's 16px radius (+6 for depth 2) so they never fill its corner arcs;
 *  - shelves are rounded, unclipped, and wear the shared liquid-glass
 *    material (#W457): warp + frost with blur, inset rim bands, clipped to the
 *    rounded tray outline (never a square slab outside an arc);
 *  - follower cards stay mounted for FLIP but are visibility:hidden and
 *    unclipped, so no card face or glow paints behind the head;
 *  - the head's close control (with its countdown ring) stays inside the pane.
 */
export default {
	"notification-deck": {
		capture: ".gui-toast-deck",
		async render(root) {
			ensureLiquidGlass();
			pushActionToast({ kind: "info", title: "Older note", message: "first", ttlMs: 120_000 });
			pushActionToast({ kind: "info", title: "Middle note", message: "second", ttlMs: 120_000 });
			pushActionToast({
				kind: "info",
				title: "测试通知",
				message: "通知设置已生效",
				ttlMs: 120_000,
			});
			await mount(
				<div style={{ height: 480 }}>
					<div className="gui-toast-deck">
						<ActionToastStack />
					</div>
				</div>,
				root,
			);
			await sleep(500);
		},
		async measure(body) {
			const stack = body.querySelector<HTMLElement>(".gui-action-toasts");
			const head = body.querySelector<HTMLElement>('.gui-action-toast[data-stack-index="0"]');
			const followers = [...body.querySelectorAll<HTMLElement>('.gui-action-toast[data-stack-index="1"], .gui-action-toast[data-stack-index="2"]')];
			const shelf1 = body.querySelector<HTMLElement>('.gui-action-toast-stack-shelf[data-depth="1"]');
			const shelf2 = body.querySelector<HTMLElement>('.gui-action-toast-stack-shelf[data-depth="2"]');
			const pane = head?.querySelector<HTMLElement>(".gui-action-toast-pane");
			const close = head?.querySelector<HTMLElement>(".gui-action-toast-close");
			const rect = (el: Element | null | undefined) => el?.getBoundingClientRect() ?? null;
			const h = rect(head);
			const s1 = rect(shelf1);
			const s2 = rect(shelf2);
			const pn = rect(pane);
			const cl = rect(close);
			const shelf1Style = shelf1 ? getComputedStyle(shelf1) : null;
			const shelf2Style = shelf2 ? getComputedStyle(shelf2) : null;
			const glassOf = (tray: HTMLElement | null) => {
				if (!tray) return null;
				const style = getComputedStyle(tray);
				const after = getComputedStyle(tray, "::after");
				const warp = tray.querySelector<HTMLElement>(":scope > .gui-liquid-glass-warp");
				const frost = warp?.querySelector<HTMLElement>(":scope > .gui-liquid-glass-frost");
				const ws = warp ? getComputedStyle(warp) : null;
				const fs = frost ? getComputedStyle(frost) : null;
				return {
					glassClass: tray.classList.contains("gui-liquid-glass"),
					hasWarp: Boolean(warp),
					hasFrost: Boolean(frost),
					frostBackdrop: fs?.backdropFilter ?? "none",
					warpOverflow: ws?.overflow ?? "",
					warpRadius: ws?.borderBottomLeftRadius ?? "",
					trayRadius: style.borderBottomLeftRadius,
					trayOverflow: style.overflow,
					trayClip: style.clipPath,
					edgeShadow: after.boxShadow,
				};
			};
			const glass1 = glassOf(shelf1);
			const glass2 = glassOf(shelf2);
			const glassTray = (glass: ReturnType<typeof glassOf>) =>
				Boolean(
					glass &&
						glass.glassClass &&
						glass.hasWarp &&
						glass.hasFrost &&
						glass.frostBackdrop.includes("blur(") &&
						glass.warpOverflow === "hidden" &&
						glass.trayOverflow === "hidden" &&
						parseFloat(glass.trayRadius) > 0 &&
						parseFloat(glass.warpRadius) === parseFloat(glass.trayRadius) &&
						glass.trayClip === "none" &&
						glass.edgeShadow !== "none" &&
						glass.edgeShadow.includes("inset"),
				);
			return {
				elements: measure(body, {
					head: '.gui-action-toast[data-stack-index="0"] .gui-action-toast-pane',
					shelf1: '.gui-action-toast-stack-shelf[data-depth="1"]',
					shelf2: '.gui-action-toast-stack-shelf[data-depth="2"]',
					close: ".gui-action-toast-close",
				}),
				shelfCount: body.querySelectorAll(".gui-action-toast-stack-shelf").length,
				// Both trays only meet the head's flat bottom span: inset = its
				// corner radius (16) and +6px for the deeper step.
				shelf1RightInset: h && s1 ? Math.round(h.right - s1.right) : -1,
				shelf2RightInset: h && s2 ? Math.round(h.right - s2.right) : -1,
				shelf1BottomDelta: h && s1 ? Math.round(s1.bottom - h.bottom) : -1,
				shelf2BottomDelta: h && s2 ? Math.round(s2.bottom - h.bottom) : -1,
				shelf1StartsAtHeadBottom: h && s1 ? s1.top >= h.bottom - 2 : false,
				// Rounded-bottom trays, no square clip-path, no frost layer.
				shelfRounded:
					shelf1Style !== null &&
					shelf2Style !== null &&
					parseFloat(shelf1Style.borderBottomLeftRadius) > 0 &&
					parseFloat(shelf2Style.borderBottomLeftRadius) > 0,
				shelfClipNone: shelf1Style?.clipPath === "none" && shelf2Style?.clipPath === "none",
				shelfGlass: glassTray(glass1) && glassTray(glass2),
				shelfGlassContained:
					glass1?.trayOverflow === "hidden" &&
					glass2?.trayOverflow === "hidden" &&
					glass1?.warpOverflow === "hidden" &&
					glass2?.warpOverflow === "hidden" &&
					glass1?.warpRadius === glass1?.trayRadius &&
					glass2?.warpRadius === glass2?.trayRadius,
				shelfGlassTrays: [glass1, glass2],
				// Followers are FLIP geometry only: hidden, unclipped, and they
				// carry no visible card face behind the translucent head.
				followerCount: followers.length,
				followersHidden: followers.filter(follower => getComputedStyle(follower).visibility === "hidden").length,
				followersUnclipped: followers.every(follower => getComputedStyle(follower).clipPath === "none"),
				headClippedToRadius: pane ? getComputedStyle(pane).overflow === "hidden" : false,
				// The close control and its ring stay inside the glass pane.
				closeInsidePane:
					pn && cl && cl.right <= pn.right + 0.5 && cl.bottom <= pn.bottom + 0.5 && cl.top >= pn.top - 0.5
						? 1
						: 0,
			};
		},
		expect: {
			shelfCount: 2,
			shelf1RightInset: 16,
			shelf2RightInset: 22,
			shelf1BottomDelta: 6,
			shelf2BottomDelta: 12,
			shelf1StartsAtHeadBottom: true,
			shelfRounded: true,
			shelfClipNone: true,
			shelfGlass: true,
			shelfGlassContained: true,
			followerCount: 2,
			followersHidden: 2,
			followersUnclipped: true,
			headClippedToRadius: true,
			closeInsidePane: 1,
			head: { "box.w": { min: 300 } },
		},
	},
} satisfies Record<string, GuiScenario>;
