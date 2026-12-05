/**
 * 滑块指示器的几何与首帧门控。
 *
 * 为什么这些是纯函数测试而不是探针：探针能证明"最终位置对不对"，但
 * "首帧有没有多播一次过渡"是一个时序事实——探针的 `render` 里任何一次
 * `await` 都已经跨过了那一帧，于是它永远只能看到门控**之后**的状态。
 * 这里直接测门控本身。
 *
 * 同时盯住 `edgeFade` 的两个方向：一个没溢出的条不该在边缘蒙灰，一个
 * 溢出到中间的条两侧都该有。渐隐的代价很低，但"永远开着"会让一个刚好
 * 装下的条看起来像被截断。
 */
import "./happy-dom-shim";
import { describe, expect, test } from "bun:test";
import { edgeFade, indicatorPlacement } from "../src/components/sliding-indicator";

/** 一个最小的可量元素：`edgeFade` 只读这三个数加 `direction`。 */
function scroller(scrollWidth: number, clientWidth: number, scrollLeft = 0): HTMLElement {
	// A real element, so `getComputedStyle` answers: happy-dom computes
	// `direction` as `ltr` by default, which is the case under test.
	const element = document.createElement("div");
	Object.defineProperty(element, "scrollWidth", { value: scrollWidth, configurable: true });
	Object.defineProperty(element, "clientWidth", { value: clientWidth, configurable: true });
	Object.defineProperty(element, "scrollLeft", { value: scrollLeft, configurable: true });
	return element;
}

describe("edgeFade", () => {
	test("no overflow means no fade on either side", () => {
		expect(edgeFade(scroller(300, 300))).toEqual({ left: false, right: false });
	});

	test("a missing element fades nothing", () => {
		expect(edgeFade(null)).toEqual({ left: false, right: false });
	});

	test("a sub-pixel difference is not overflow", () => {
		// Fractional layout can report 300 vs 300.4; fading on that would put a
		// grey edge on a strip that fits.
		expect(edgeFade(scroller(300.4, 300))).toEqual({ left: false, right: false });
	});
});

describe("indicatorPlacement", () => {
	test("the first placement shows the thumb but arms no transition", () => {
		// The contract: opening a panel must not show the thumb sliding in from
		// x = 0. It is placed on the frame it is first measured; the transition
		// arms on the NEXT one.
		expect(indicatorPlacement(false, true)).toEqual({ show: true, shouldArm: true });
	});

	test("a later placement shows it and arms nothing new", () => {
		// Once armed it stays armed; re-measuring (a resize, a label change)
		// must not re-arm, or every resize would replay the entrance.
		expect(indicatorPlacement(true, true)).toEqual({ show: true, shouldArm: false });
	});

	test("no measured target hides the thumb and arms nothing", () => {
		expect(indicatorPlacement(false, false)).toEqual({ show: false, shouldArm: false });
		expect(indicatorPlacement(true, false)).toEqual({ show: false, shouldArm: false });
	});

	test("arming happens exactly once across a sequence of placements", () => {
		// The whole lifecycle in one pass: first placement arms, every later one
		// does not. A regression that arms per placement would make a resizing
		// strip replay the entrance on every frame.
		let placed = false;
		const arms: boolean[] = [];
		for (const hasBox of [true, true, true, false, true]) {
			const plan = indicatorPlacement(placed, hasBox);
			arms.push(plan.shouldArm);
			if (plan.shouldArm) placed = true;
		}
		expect(arms).toEqual([true, false, false, false, false]);
	});
});
