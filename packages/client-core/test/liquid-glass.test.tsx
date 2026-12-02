import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();

class ResizeObserverStub {
	observe(): void {}
	disconnect(): void {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;

const { ensureLiquidGlass } = await import("../src/lib/liquid-glass");

afterEach(() => {
	document.body.innerHTML = "";
});

describe("liquid-glass runtime", () => {
	test("arms a pane that is itself the newly mounted node", async () => {
		ensureLiquidGlass();
		const pane = document.createElement("div");
		pane.className = "gui-liquid-glass";
		pane.style.cssText = "width:240px;height:80px";
		Object.defineProperties(pane, {
			clientWidth: { value: 240 },
			clientHeight: { value: 80 },
		});
		document.body.appendChild(pane);
		await new Promise(resolve => setTimeout(resolve, 20));

		// @guard: revert packages/client-core/src/lib/liquid-glass.ts:362 | if (node instanceof HTMLElement && false && !panes.has(node)) {
		// @guard: test a directly mounted pane receives its warp and frost layers
		expect(pane.querySelectorAll(".gui-liquid-glass-warp").length).toBe(1);
		expect(pane.querySelectorAll(".gui-liquid-glass-frost").length).toBe(1);
	});
});
