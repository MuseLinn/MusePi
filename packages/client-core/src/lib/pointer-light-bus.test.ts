import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	computePointerLight,
	hasPointerLightSurface,
	initPointerLightAutoBind,
	registerPointerLightSurface,
} from "./pointer-light-bus";

beforeAll(() => {
	GlobalRegistrator.register();
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

describe("pointer-light-bus", () => {
	const rect = { left: 100, top: 100, width: 200, height: 100 };

	test("reports full spotlight strength and edge intensity when pointer is inside", () => {
		const result = computePointerLight(150, 140, rect, 160, 0.25);
		expect(result.inside).toBe(true);
		expect(result.localX).toBe(50);
		expect(result.localY).toBe(40);
		expect(result.strength).toBe(1);
		expect(result.edgeAlpha).toBe(1);
	});

	test("attenuates near-field rim glow smoothly across adjacent surfaces", () => {
		const near = computePointerLight(380, 150, rect, 160, 0.2);
		expect(near.inside).toBe(false);
		expect(near.strength).toBe(0.2);
		expect(near.edgeAlpha).toBeCloseTo(0.5, 3);

		const far = computePointerLight(600, 150, rect, 160, 0.2);
		expect(far.inside).toBe(false);
		expect(far.edgeAlpha).toBe(0);
	});

	test("lights surface on touch pointerdown and decays back to resting state after pointerup", async () => {
		const card = document.createElement("div");
		card.getBoundingClientRect = () =>
			({
				left: 100,
				top: 100,
				width: 200,
				height: 100,
				right: 300,
				bottom: 200,
				x: 100,
				y: 100,
				toJSON() {},
			}) as DOMRect;
		document.body.appendChild(card);
		const dispose = registerPointerLightSurface(card, { glowSize: 160, nearDistance: 160, restingOpacity: 0 });
		try {
			window.dispatchEvent(new PointerEvent("pointerdown", { clientX: 150, clientY: 140, pointerType: "touch" }));
			await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
			expect(card.style.getPropertyValue("--gui-ptr-strength")).toBe("1");
			expect(card.style.getPropertyValue("--gui-ptr-edge-a")).toBe("1");
			expect(card.style.getPropertyValue("--gui-ptr-x")).toBe("50px");
			expect(card.style.getPropertyValue("--gui-ptr-y")).toBe("40px");

			window.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch" }));
			await new Promise(resolve => setTimeout(resolve, 260));
			expect(card.style.getPropertyValue("--gui-ptr-strength")).toBe("0");
			expect(card.style.getPropertyValue("--gui-ptr-edge-a")).toBe("0");
		} finally {
			dispose();
			card.remove();
		}
	});

	test("does not re-read sibling rects on transform transitions or unrelated container scrolls", async () => {
		const card = document.createElement("div");
		const otherScroller = document.createElement("div");
		let reads = 0;
		card.getBoundingClientRect = () => {
			reads += 1;
			return {
				left: 100,
				top: 100,
				width: 200,
				height: 100,
				right: 300,
				bottom: 200,
				x: 100,
				y: 100,
				toJSON() {},
			} as DOMRect;
		};
		document.body.append(card, otherScroller);
		const dispose = registerPointerLightSurface(card, { glowSize: 160, nearDistance: 160, restingOpacity: 0 });
		try {
			window.dispatchEvent(new PointerEvent("pointermove", { clientX: 150, clientY: 140 }));
			await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
			const afterSeed = reads;
			expect(afterSeed).toBeGreaterThanOrEqual(1);

			const tx = new Event("transitionrun", { bubbles: true }) as TransitionEvent;
			Object.defineProperty(tx, "propertyName", { value: "transform" });
			card.dispatchEvent(tx);
			otherScroller.dispatchEvent(new Event("scroll"));
			window.dispatchEvent(new PointerEvent("pointermove", { clientX: 160, clientY: 145 }));
			await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
			expect(reads).toBe(afterSeed);
		} finally {
			dispose();
			card.remove();
			otherScroller.remove();
		}
	});

	test("initAutoBind skips full document.querySelectorAll on plain text/span streaming mutations and tracks dynamic dialogs", async () => {
		const disposeAuto = initPointerLightAutoBind(".gui-dialog");
		const origQueryAll = document.querySelectorAll.bind(document);
		let docQueryAllCalls = 0;
		document.querySelectorAll = ((selectors: string) => {
			docQueryAllCalls += 1;
			return origQueryAll(selectors);
		}) as typeof document.querySelectorAll;
		let dialog: HTMLDivElement | null = null;
		const streamHost = document.createElement("div");
		document.body.appendChild(streamHost);
		try {
			const span = document.createElement("span");
			span.textContent = "a";
			streamHost.appendChild(span);
			await Promise.resolve();
			await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
			expect(docQueryAllCalls).toBe(0);

			dialog = document.createElement("div");
			dialog.className = "gui-dialog";
			document.body.appendChild(dialog);
			await Promise.resolve();
			await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
			expect(hasPointerLightSurface(dialog)).toBe(true);

			dialog.remove();
			await Promise.resolve();
			await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)));
			expect(hasPointerLightSurface(dialog)).toBe(false);
		} finally {
			document.querySelectorAll = origQueryAll;
			dialog?.remove();
			streamHost.remove();
			disposeAuto();
		}
	});
});
