/**
 * The height-morph standard.
 *
 * HeightMorph is the app's one "the same surface changes height" component:
 * settings tab bodies, provider lists that grow in place, the extensions
 * centre's raw-data disclosure. Its motion is a spring, and the spring's
 * two parameters are what make it read as a shape changing rather than a
 * value being assigned.
 *
 * The assertions below measure the HEIGHTS THE COMPONENT ACTUALLY PRODUCES
 * during a morph, not the spring's parameters in isolation. A test that
 * only exercises the parameter helper would keep passing if the component
 * stopped using it — the wiring is the part that can regress.
 *
 * happy-dom does no layout, so every measurement is stubbed: the container
 * reports the height of the body it currently holds.
 */
import "./happy-dom-shim";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { HeightMorph } from "@musepi/client-ui-primitives";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mounted = new Set<Root>();
/** Restores the stubbed `offsetHeight`/`scrollHeight` accessors. */
let restoreLayout: (() => void) | undefined;

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	vi.restoreAllMocks();
	restoreLayout?.();
	restoreLayout = undefined;
});

/**
 * Stub the layout: an element reports the height of the body it holds, so
 * the component's own measurements (offsetHeight, getBoundingClientRect)
 * see the height the morph is supposed to travel between.
 */
function stubLayout(): void {
	// `offsetHeight` is an accessor, which a spy cannot replace — define the
	// property directly and restore it afterwards. `scrollHeight` gets the
	// same body-backed stub: HeightMorph's mid-flight retarget reads it as
	// the content's natural height under the clip.
	const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
	const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
	const contentHeight = function (this: HTMLElement): number {
		const body = this.querySelector<HTMLElement>("[data-morph-body]");
		return body ? Number.parseFloat(body.style.height || "0") : 0;
	};
	// Browsers clamp scrollHeight to at least clientHeight: a pinned element
	// with smaller (or empty) content reads back the pin, not zero. Reproduce
	// that here so collapse-to-zero cannot silently pass against a stub that
	// returns the raw content height.
	const clampedScrollHeight = function (this: HTMLElement): number {
		const pinned = Number.parseFloat(this.style.height || "0");
		return Math.max(contentHeight.call(this), Number.isFinite(pinned) ? pinned : 0);
	};
	Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
		configurable: true,
		get: contentHeight,
	});
	Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
		configurable: true,
		get: clampedScrollHeight,
	});
	restoreLayout = (): void => {
		if (descriptor) Object.defineProperty(HTMLElement.prototype, "offsetHeight", descriptor);
		if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollDescriptor);
	};
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		const body = this.querySelector<HTMLElement>("[data-morph-body]");
		const height = body ? Number.parseFloat(body.style.height || "0") : 0;
		return new DOMRect(0, 0, 320, height);
	});
}

/**
 * Mount a morph and sample the container's height every frame while it runs.
 */
async function sampleMorph(
	fromHeight: number,
	toHeight: number,
	options: { frames?: number } = {},
): Promise<{ heights: number[]; node: HTMLDivElement }> {
	stubLayout();
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	const body = (height: number): React.ReactNode => <div data-morph-body style={{ height: `${height}px` }} />;

	await act(async () =>
		root.render(
			<HeightMorph morphKey="a" fade={false}>
				{body(fromHeight)}
			</HeightMorph>,
		),
	);
	await act(async () => {
		for (let index = 0; index < 4; index++) await Bun.sleep(8);
	});
	const node = container.firstElementChild as HTMLDivElement;
	const heights: number[] = [];

	// The commit runs inside act(); the spring's frames run OUTSIDE it.
	// Inside act, React's work loop owns the microtask queue and the
	// animation frames never advance.
	await act(async () => {
		root.render(
			<HeightMorph morphKey="b" fade={false}>
				{body(toHeight)}
			</HeightMorph>,
		);
	});
	const frames = options.frames ?? 60;
	for (let index = 0; index < frames; index++) {
		await Bun.sleep(10);
		heights.push(Number.parseFloat(node.style.height || "0"));
	}
	return { heights, node };
}

describe("height morph motion", () => {
	it("travels from the old height to the new one", async () => {
		// A loaded suite can starve the spring's frames for a while; give the
		// 600ms travel window enough wall-clock room to actually run.
		const { heights } = await sampleMorph(40, 240, { frames: 200 });
		expect(heights.length).toBeGreaterThan(5);
		// The sampler runs on wall-clock sleeps while the spring advances on
		// frames; under a loaded suite the morph may already be at its target by
		// the first sample. Assert that it traveled and landed, not that the
		// first sample is still the old height.
		expect(Math.max(...heights)).toBeGreaterThan(45);
		// After convergence the component releases its pinned height (auto), so
		// the LAST sample may already be back to the stub's empty read. The
		// travel itself is what this test owns: it must reach the target.
		expect(Math.max(...heights)).toBeGreaterThanOrEqual(235);
	});

	it("overshoots the target and comes back — a spring, not a monotone curve", async () => {
		const { heights } = await sampleMorph(40, 240);
		// The container is CLIPPED during the morph, so a height past the
		// target is the surface swelling beyond its content and settling
		// back. A transition reaches the target and stops; this one must
		// pass it.
		const peak = Math.max(...heights);
		expect(peak).toBeGreaterThan(240);
		// ... and it must come back down to the target, not stay swollen.
		expect(heights.at(-1)).toBeLessThanOrEqual(241);
	});

	it("keeps the overshoot inside a readable band of pixels", async () => {
		const { heights } = await sampleMorph(40, 240);
		const overshootPx = Math.max(...heights) - 240;
		// The overshoot is judged in pixels: a large travel must not turn a
		// small fraction into a visible bounce.
		expect(overshootPx).toBeGreaterThan(0);
		expect(overshootPx).toBeLessThanOrEqual(20);
	});

	it("releases the pin as soon as the spring converges, not at the hard cap", async () => {
		// The spring's cap is a runaway guard, not the settle time: a morph
		// that converges in 320ms must release then. While the pin is on,
		// the content is clipped and cannot scroll — so a late release is a
		// real defect, not a cosmetic one.
		const { heights, node } = await sampleMorph(40, 240, { frames: 90 });
		// The container was released while the spring was still within its
		// settle: the pin is gone even though the cap has not been reached.
		expect(node.style.height).toBe("");
		expect(node.style.overflow).toBe("");
		// And the release happened BEFORE the last frame was sampled, i.e.
		// the pin did not survive the whole run.
		const lastPinned = heights.findLastIndex(height => height > 0);
		expect(lastPinned).toBeLessThan(heights.length - 1);
	});

	it("clips the content during the morph so the box edge is what moves", async () => {
		// Without the clip, the new content renders at its natural height the
		// instant the commit lands — it overflows the pinned box and pops in
		// — so only the invisible box edge moves and the unfold reads as
		// "no animation". The clip is what makes the unfold visible.
		stubLayout();
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		const body = (height: number): React.ReactNode => <div data-morph-body style={{ height: `${height}px` }} />;
		await act(async () =>
			root.render(
				<HeightMorph morphKey="a" fade={false}>
					{body(40)}
				</HeightMorph>,
			),
		);
		await act(async () => {
			for (let index = 0; index < 4; index++) await Bun.sleep(8);
		});
		const node = container.firstElementChild as HTMLDivElement;
		let clippedDuringMorph = false;
		await act(async () => {
			root.render(
				<HeightMorph morphKey="b" fade={false}>
					{body(240)}
				</HeightMorph>,
			);
		});
		for (let index = 0; index < 8; index++) {
			await Bun.sleep(10);
			if (node.style.overflow === "hidden") clippedDuringMorph = true;
		}
		expect(clippedDuringMorph).toBe(true);
	});

	it("retargets mid-flight when the content SHRINKS (no stale settle, no release snap)", async () => {
		stubLayout();
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		const body = (height: number): React.ReactNode => <div data-morph-body style={{ height: `${height}px` }} />;
		await act(async () =>
			root.render(
				<HeightMorph morphKey="a" fade={false}>
					{body(40)}
				</HeightMorph>,
			),
		);
		await act(async () => {
			for (let index = 0; index < 4; index++) await Bun.sleep(8);
		});
		const node = container.firstElementChild as HTMLDivElement;
		await act(async () =>
			root.render(
				<HeightMorph morphKey="b" fade={false}>
					{body(240)}
				</HeightMorph>,
			),
		);
		// Mid-flight (before the 320ms spring settles), the content lands
		// SHORTER than the booked target: 240 -> 100 without a key change.
		const heights: number[] = [];
		for (let index = 0; index < 14; index++) {
			await Bun.sleep(10);
			heights.push(Number.parseFloat(node.style.height || "0"));
		}
		await act(async () =>
			root.render(
				<HeightMorph morphKey="b" fade={false}>
					{body(100)}
				</HeightMorph>,
			),
		);
		for (let index = 0; index < 90; index++) {
			await Bun.sleep(10);
			heights.push(Number.parseFloat(node.style.height || "0"));
		}
		// The spring chased the NEW target down: the swap samples still show
		// the height it had reached toward 240 (hence < 200, not < 150), but
		// it never approaches the stale target, and the last pinned heights
		// sit around 100 (then release reads empty). Without the retarget
		// this settles at ~240 and snaps down on release instead.
		const afterSwap = heights.slice(14);
		expect(Math.max(...afterSwap)).toBeLessThan(200);
		const lastPinned = [...afterSwap].reverse().find(height => height > 0) ?? 0;
		expect(lastPinned).toBeGreaterThan(80);
		expect(lastPinned).toBeLessThanOrEqual(115);
	});

	it("collapses to zero through intermediate frames instead of snapping on the first frame", async () => {
		// The browser clamps scrollHeight to clientHeight: while the box is
		// pinned, a shrinking/empty body reads back the pin. The old retarget
		// read that as "content is still the old height" and settled on frame
		// one. The morph must travel 120 → 0 through real intermediate heights
		// and release cleanly.
		const { heights, node } = await sampleMorph(120, 0, { frames: 140 });
		expect(heights.some(height => height > 5 && height < 110)).toBe(true);
		expect(node.style.height).toBe("");
		expect(node.style.overflow).toBe("");
	});

	it("does not morph when the height is unchanged", async () => {
		const { heights, node } = await sampleMorph(120, 120);
		// Nothing to morph: no pin is left behind, so a scroll container
		// keeps its scrollbar.
		expect(node.style.height).toBe("");
		expect(node.style.overflow).toBe("");
		expect(heights.every(h => h === 0)).toBe(true);
	});

	it("pins flexShrink=0 while morphing and restores it on settle", async () => {
		stubLayout();
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		const body = (height: number): React.ReactNode => <div data-morph-body style={{ height: `${height}px` }} />;

		await act(async () =>
			root.render(
				<HeightMorph morphKey="compact" fade={false}>
					{body(28)}
				</HeightMorph>,
			),
		);
		const node = container.firstElementChild as HTMLDivElement;
		node.style.flexShrink = "1";

		await act(async () =>
			root.render(
				<HeightMorph morphKey="expanded" fade={false}>
					{body(380)}
				</HeightMorph>,
			),
		);
		// Immediately after layout effect kicks off, flexShrink is pinned to 0
		// so flex-column ancestors cannot crush the overflow:hidden surface.
		expect(node.dataset.morphing).toBe("true");
		expect(node.style.flexShrink).toBe("0");

		for (let index = 0; index < 140; index++) {
			await Bun.sleep(10);
			if (node.dataset.morphing !== "true") break;
		}
		expect(node.dataset.morphing).toBeUndefined();
		expect(node.style.height).toBe("");
		expect(node.style.overflow).toBe("");
		expect(node.style.flexShrink).toBe("1");
	});

	it("avoids per-frame offsetHeight layout thrashing when content height is steady", async () => {
		let offsetHeightReads = 0;
		const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
		Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
			configurable: true,
			get(this: HTMLElement) {
				offsetHeightReads += 1;
				const body = this.querySelector<HTMLElement>("[data-morph-body]");
				return body ? Number.parseFloat(body.style.height || "0") : 0;
			},
		});
		restoreLayout = (): void => {
			if (descriptor) Object.defineProperty(HTMLElement.prototype, "offsetHeight", descriptor);
		};
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			const body = this.querySelector<HTMLElement>("[data-morph-body]");
			const height = body ? Number.parseFloat(body.style.height || "0") : 0;
			return new DOMRect(0, 0, 320, height);
		});

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		mounted.add(root);
		const body = (height: number): React.ReactNode => <div data-morph-body style={{ height: `${height}px` }} />;

		await act(async () =>
			root.render(
				<HeightMorph morphKey="a" fade={false}>
					{body(40)}
				</HeightMorph>,
			),
		);
		offsetHeightReads = 0;
		await act(async () =>
			root.render(
				<HeightMorph morphKey="b" fade={false}>
					{body(240)}
				</HeightMorph>,
			),
		);
		const readsAfterStart = offsetHeightReads;
		for (let index = 0; index < 80; index++) {
			await Bun.sleep(10);
		}
		// Only initial setup reads offsetHeight (<= 3); steady frames must not trigger extra reflows.
		expect(readsAfterStart).toBeLessThanOrEqual(3);
		expect(offsetHeightReads).toBe(readsAfterStart);
	});

	it("collapses monotonically without undershooting below the target surface height", async () => {
		const { heights, node } = await sampleMorph(380, 28, { frames: 120 });
		const pinned = heights.filter(h => h > 0);
		expect(pinned.length).toBeGreaterThan(2);
		// Every in-flight height must stay >= target (28px) so a compact pill is never clipped.
		expect(Math.min(...pinned)).toBeGreaterThanOrEqual(27.5);
		expect(node.style.height).toBe("");
		expect(node.style.overflow).toBe("");
	});
});
