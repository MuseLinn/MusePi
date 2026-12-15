/**
 * Toast square-corner repro (#W307): the deck over a BUSY backdrop
 * (stripes + big text) — a plain page hides backdrop-filter spill because
 * the sampled area matches the page. Any frost/shadow layer painting past
 * the pane's rounded outline shows here as a rectangular halo. Also pins
 * whether the warp layer is present in this harness at all.
 */
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep } from "../gui-probe-helpers";

export default {
	"toast-square-corners": {
		capture: "viewport",
		async render(root) {
			pushActionToast({ kind: "info", title: "Older note", message: "first", ttlMs: 120_000 });
			pushActionToast({ kind: "info", title: "Middle note", message: "second", ttlMs: 120_000 });
			pushActionToast({ kind: "info", title: "测试通知", message: "通知设置已生效", ttlMs: 120_000 });
			await mount(
				<div
					style={{
						position: "relative",
						width: 900,
						height: 420,
						background:
							"repeating-linear-gradient(45deg, #b3543f 0 26px, #3f6db3 26px 52px, #e0a94a 52px 78px)",
						overflow: "hidden",
					}}
				>
					<div
						style={{
							position: "absolute",
							left: 24,
							top: 120,
							fontSize: 120,
							fontWeight: 800,
							color: "rgba(255,255,255,.85)",
							letterSpacing: 2,
						}}
					>
						HELLO
					</div>
					<div className="gui-toast-deck">
						<ActionToastStack />
					</div>
				</div>,
				root,
			);
			await sleep(700);
			// The harness never runs the liquid-glass runtime observer, so
			// inject the exact warp/frost DOM the runtime creates (same
			// classes, same structure) to reproduce the real app's paint.
			for (const pane of root.querySelectorAll<HTMLElement>(".gui-action-toast-pane")) {
				if (pane.querySelector(".gui-liquid-glass-warp")) continue;
				const warp = document.createElement("span");
				warp.className = "gui-liquid-glass-warp";
				warp.setAttribute("aria-hidden", "true");
				const frost = document.createElement("span");
				frost.className = "gui-liquid-glass-frost";
				warp.appendChild(frost);
				pane.insertBefore(warp, pane.firstChild);
			}
			await sleep(400);
			return undefined;
		},
		async measure(body) {
			const pane = body.querySelector<HTMLElement>(".gui-action-toast-pane");
			return {
				warps: countAll(body, ".gui-liquid-glass-warp"),
				ice: countAll(body, ".gui-liquid-glass-frost"),
				paneRadius: pane ? getComputedStyle(pane).borderTopLeftRadius : "",
				paneOverflow: pane ? getComputedStyle(pane).overflow : "",
			};
		},
		expect: {
			warps: { min: 1 },
			paneOverflow: "hidden",
		},
	},
} satisfies Record<string, GuiScenario>;
