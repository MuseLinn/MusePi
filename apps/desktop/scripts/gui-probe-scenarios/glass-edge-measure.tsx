/**
 * Glass edge discrimination (#W309): a real liquid-glass toast pane over
 * three backdrops — plain dark, busy dark stripes, and (under the light
 * theme) the same busy dark stripes. The measure exports the pane rect +
 * computed edge tokens; pixel sampling happens offline (PIL) against
 * these coordinates. The warp/frost DOM is injected verbatim (the
 * harness does not run the liquid-glass observer), matching the real
 * runtime's structure.
 */
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep } from "../gui-probe-helpers";

function injectWarps(root: HTMLElement): void {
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
}

function scene(backdrop: string) {
	return (
		<div
			style={{
				position: "relative",
				width: 900,
				height: 420,
				background: backdrop,
				overflow: "hidden",
			}}
		>
			<div
				style={{
					position: "absolute",
					left: 24,
					top: 150,
					fontSize: 120,
					fontWeight: 800,
					color: "rgba(255,255,255,.75)",
					letterSpacing: 2,
				}}
			>
				HELLO
			</div>
			<div className="gui-toast-deck">
				<ActionToastStack />
			</div>
		</div>
	);
}

const BUSY_DARK =
	"repeating-linear-gradient(45deg, #232833 0 26px, #141821 26px 52px, #2c3342 52px 78px)";

function makeScenario(backdrop: string) {
	return {
		capture: "viewport" as const,
		async render(root: HTMLElement) {
			pushActionToast({ kind: "info", title: "Older note", message: "first", ttlMs: 120_000 });
			pushActionToast({ kind: "info", title: "Middle note", message: "second", ttlMs: 120_000 });
			pushActionToast({ kind: "info", title: "测试通知", message: "通知设置已生效", ttlMs: 120_000 });
			await mount(scene(backdrop), root);
			await sleep(600);
			injectWarps(root);
			await sleep(400);
			return undefined;
		},
		async measure(body: ParentNode) {
			const pane = body.querySelector<HTMLElement>(
				'.gui-action-toast[data-stack-index="0"] .gui-action-toast-pane',
			);
			const r = pane?.getBoundingClientRect();
			const cs = pane ? getComputedStyle(pane) : null;
			const rootStyle = getComputedStyle(document.documentElement);
			return {
				warps: countAll(body, ".gui-liquid-glass-warp"),
				paneX: r ? Math.round(r.left) : -1,
				paneY: r ? Math.round(r.top) : -1,
				paneW: r ? Math.round(r.width) : -1,
				paneH: r ? Math.round(r.height) : -1,
				bandPlain: pane ? getComputedStyle(pane).getPropertyValue("--glass-pane-band-plain").trim() : "",
				bandBottom: pane ? getComputedStyle(pane).getPropertyValue("--glass-pane-band-bottom").trim() : "",
				hairline: pane ? getComputedStyle(pane).getPropertyValue("--glass-pane-hairline").trim() : "",
				edgeHi: rootStyle.getPropertyValue("--glass-edge-hi").trim(),
			};
		},
		expect: {
			warps: { min: 1 },
		},
	};
}

export default {
	"glass-edge-dark-plain": makeScenario("#101216"),
	"glass-edge-dark-busy": makeScenario(BUSY_DARK),
} satisfies Record<string, GuiScenario>;
