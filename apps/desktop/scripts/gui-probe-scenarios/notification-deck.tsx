import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import { measure, mount, sleep, type GuiScenario } from "../gui-probe-helpers";

/**
 * The collapsed notification deck under the bell: the head card at rest, two
 * older cards peeking below it as glass edges (scale .97/.96 about the top
 * centre, pinned to the head's slot). The peek must never extend past the
 * head's right or top edges — a creeping rectangle at the card's corner is
 * the reported defect — and the head's close control (with its countdown
 * ring) must sit fully inside the glass pane.
 */
export default {
	"notification-deck": {
		capture: ".gui-toast-deck",
		async render(root) {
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
			const head = body.querySelector<HTMLElement>('.gui-action-toast[data-stack-index="0"]');
			const peek1 = body.querySelector<HTMLElement>('.gui-action-toast[data-stack-index="1"]');
			const peek2 = body.querySelector<HTMLElement>('.gui-action-toast[data-stack-index="2"]');
			const pane = head?.querySelector<HTMLElement>(".gui-action-toast-pane");
			const close = head?.querySelector<HTMLElement>(".gui-action-toast-close");
			const rect = (el: Element | null | undefined) => el?.getBoundingClientRect() ?? null;
			const h = rect(head);
			const p1 = rect(peek1);
			const p2 = rect(peek2);
			const pn = rect(pane);
			const cl = rect(close);
			return {
				elements: measure(body, {
					head: '.gui-action-toast[data-stack-index="0"] .gui-action-toast-pane',
					peek1: '.gui-action-toast[data-stack-index="1"]',
					close: ".gui-action-toast-close",
				}),
				// Peek cards shrink about the top centre: their right edges sit
				// INSIDE the head's, and their tops never rise above it.
				peek1RightInset: h && p1 ? Math.round(h.right - p1.right) : -1,
				peek2RightInset: h && p2 ? Math.round(h.right - p2.right) : -1,
				peek1TopDelta: h && p1 ? Math.round(p1.top - h.top) : -1,
				// Peek cards are clipped to their bottom strip, so their glass
				// edges cannot print through the head's translucent pane as a
				// rectangular frame along its top/right sides.
				peek1Clipped: peek1 && getComputedStyle(peek1).clipPath !== "none" ? 1 : 0,
				peek2Clipped: peek2 && getComputedStyle(peek2).clipPath !== "none" ? 1 : 0,
				// The close control and its ring stay inside the glass pane.
				closeInsidePane:
					pn && cl && cl.right <= pn.right + 0.5 && cl.bottom <= pn.bottom + 0.5 && cl.top >= pn.top - 0.5
						? 1
						: 0,
			};
		},
		expect: {
			peek1RightInset: { min: 0 },
			peek2RightInset: { min: 0 },
			peek1TopDelta: { min: 0 },
			peek1Clipped: 1,
			peek2Clipped: 1,
			closeInsidePane: 1,
			head: { "box.w": { min: 300 } },
		},
	},
} satisfies Record<string, GuiScenario>;
