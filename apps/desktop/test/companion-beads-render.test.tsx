import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { BuiltinCompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots = new Set<Root>();

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function mount(element: ReactElement): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(element));
	return container;
}

/**
 * Deterministic frame clock (the multi-pet-throw-no-rewind pattern):
 * requestAnimationFrame and performance.now become manual, so the engine's
 * blink/morph timeline plays frame by frame under test control.
 */
function installManualClock(start = 1000): { step(frames?: number): Promise<void>; restore(): void } {
	const origRaf = window.requestAnimationFrame;
	const origCancel = window.cancelAnimationFrame;
	const origGlobalRaf = globalThis.requestAnimationFrame;
	const origGlobalCancel = globalThis.cancelAnimationFrame;
	const origNow = performance.now.bind(performance);
	let simNow = start;
	let seq = 0;
	const callbacks = new Map<number, FrameRequestCallback>();
	const raf = (cb: FrameRequestCallback): number => {
		seq += 1;
		callbacks.set(seq, cb);
		return seq;
	};
	const caf = (id: number): void => {
		callbacks.delete(id);
	};
	window.requestAnimationFrame = raf;
	globalThis.requestAnimationFrame = raf;
	window.cancelAnimationFrame = caf;
	globalThis.cancelAnimationFrame = caf;
	performance.now = () => simNow;
	return {
		async step(frames = 1): Promise<void> {
			for (let f = 0; f < frames; f++) {
				simNow += 16;
				const pending = Array.from(callbacks.values());
				callbacks.clear();
				await act(async () => {
					for (const cb of pending) cb(simNow);
				});
			}
		},
		restore(): void {
			window.requestAnimationFrame = origRaf;
			globalThis.requestAnimationFrame = origGlobalRaf;
			window.cancelAnimationFrame = origCancel;
			globalThis.cancelAnimationFrame = origGlobalCancel;
			performance.now = origNow;
		},
	};
}

/** Base-circle fill per bead (the glass sibling carries no style fill). */
function beadFills(container: HTMLElement): string[] {
	const beads = container.querySelector(".gui-pet-svg__beads");
	return Array.from(beads?.querySelectorAll("circle") ?? [])
		.filter((_, i) => i % 2 === 0)
		.map(c => (c as unknown as SVGCircleElement).style.fill);
}
/** Vertical span of the first eye path's `d` — open vs mid-blink lash. */
function eyeHeight(container: HTMLElement): number {
	const d = container.querySelector(".gui-pet-svg__eye")?.getAttribute("d") ?? "";
	const ys = Array.from(d.matchAll(/-?\d+(?:\.\d+)?\s(-?\d+(?:\.\d+)?)/g)).map(m => Number(m[1]));
	return ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
}

describe("BuiltinCompanionArt bead paint mode", () => {
	it("renders the smooth shell untouched when bead is off (the default)", async () => {
		const container = await mount(<BuiltinCompanionArt mood="rest" body="star" />);
		expect(container.querySelector(".gui-pet-svg__beads") === null).toBe(true);
		const shell = container.querySelector<SVGElement>(".gui-pet-svg__shell");
		expect(shell === null).toBe(false);
		expect(shell?.getAttribute("data-bead-silhouette") ?? null).toBe(null);
		expect(shell?.style.fill ?? "").not.toBe("none");
		// Gloss highlights are part of the smooth rendering.
		expect(container.querySelector(".gui-pet-svg__gloss") === null).toBe(false);
		// Smooth mode is untouched: the filled eye paths stay rendered.
		const eyes = container.querySelectorAll(".gui-pet-svg__eye");
		expect(eyes.length).toBe(2);
		expect(Array.from(eyes).every(e => (e as unknown as HTMLElement).style.display !== "none")).toBe(true);
	});

	it("paints the bead grid over a non-sphere body and keeps face/gloss contract", async () => {
		const container = await mount(
			<BuiltinCompanionArt mood="rest" body="star" bead beadSize={12} gloss accessory="headphones" />,
		);
		const beads = container.querySelector(".gui-pet-svg__beads");
		expect(beads === null).toBe(false);
		const count = Number(beads?.getAttribute("data-bead-count"));
		const ivory = Number(beads?.getAttribute("data-bead-ivory"));
		expect(count).toBeGreaterThan(20);
		expect(beads?.getAttribute("data-bead-size")).toBe("12");
		// Two circles per bead: base colour + shared glass highlight.
		expect(beads?.querySelectorAll("circle").length).toBe((count + ivory) * 2);
		const shell = container.querySelector<SVGElement>(".gui-pet-svg__shell");
		expect(shell?.getAttribute("data-bead-silhouette")).toBe("1");
		expect(shell?.style.fill).toBe("none");
		// The crown gloss ellipses stand down — the per-bead glass is the highlight.
		expect(container.querySelector(".gui-pet-svg__gloss") === null).toBe(true);
		// Headphones never appear off the sphere, bead mode included.
		// Bead mode (r22): the ivory beads ARE the eyes — the filled eye paths
		// stand down so they cannot cover the live holes; the mouth stroke stays.
		const eyes = container.querySelectorAll(".gui-pet-svg__eye");
		expect(eyes.length).toBe(2);
		expect(Array.from(eyes).every(e => (e as unknown as HTMLElement).style.display === "none")).toBe(true);
		const mouth = container.querySelector<HTMLElement>(".gui-pet-svg__mouth");
		expect(mouth === null).toBe(false);
		expect(mouth?.style.display ?? "").not.toBe("none");
		expect(container.querySelector(".gui-pet-svg__accessory") === null).toBe(true);
	});

	it("paints beads on the default sphere too", async () => {
		const container = await mount(<BuiltinCompanionArt mood="rest" bead beadSize={16} accessory="headphones" />);
		const beads = container.querySelector(".gui-pet-svg__beads");
		expect(beads === null).toBe(false);
		expect(Number(beads?.getAttribute("data-bead-count"))).toBeGreaterThan(20);
		// Headphones stay allowed (and drawn) on the sphere in bead mode.
		expect(container.querySelector(".gui-pet-svg__accessory") === null).toBe(false);
	});

	it("clamps an out-of-range bead size instead of sampling off-grid", async () => {
		const container = await mount(<BuiltinCompanionArt mood="rest" body="heart" bead beadSize={999} />);
		const beads = container.querySelector(".gui-pet-svg__beads");
		expect(beads?.getAttribute("data-bead-size")).toBe("28");
	});

	it("blink narrows the ivory eye holes live instead of leaving the rest pose", async () => {
		const clock = installManualClock(1000);
		try {
			const container = await mount(<BuiltinCompanionArt mood="rest" bead beadSize={6} />);
			// 56 frames × 16ms lands just before the first blink (engine seeds
			// it 900ms after mount): eyes open, ivory at the open rings.
			await clock.step(56);
			const restFills = beadFills(container);
			const restHeight = eyeHeight(container);
			const restIvory = restFills.filter(f => /234/.test(f) || /#eae8e7/i.test(f)).length;
			expect(restIvory).toBeGreaterThan(0);
			expect(restHeight).toBeGreaterThan(10);
			// Three more frames: the lid is at its narrowest (blink bell peak).
			await clock.step(3);
			const blinkFills = beadFills(container);
			const blinkIvory = blinkFills.filter(f => /234/.test(f) || /#eae8e7/i.test(f)).length;
			// The blink really happened on the face paths…
			expect(eyeHeight(container)).toBeLessThan(restHeight * 0.6);
			// …and the ivory followed it: fewer ivory cells, fills flipped.
			expect(blinkIvory).toBeLessThan(restIvory);
			expect(blinkFills.filter((f, i) => f !== restFills[i]).length).toBeGreaterThan(0);
		} finally {
			clock.restore();
		}
	});

	it("a mood change morphs the ivory holes to the new expression", async () => {
		const clock = installManualClock(1000);
		try {
			const container = document.createElement("div");
			document.body.appendChild(container);
			const root = createRoot(container);
			roots.add(root);
			await act(async () => root.render(<BuiltinCompanionArt mood="rest" bead beadSize={12} />));
			await clock.step(8);
			const restFills = beadFills(container);
			const restEyeD = container.querySelector(".gui-pet-svg__eye")?.getAttribute("d");
			// working: tense eyes, no blink, different look — morph takes 420ms.
			await act(async () => root.render(<BuiltinCompanionArt mood="working" bead beadSize={12} />));
			await clock.step(40);
			const workingFills = beadFills(container);
			// The face itself changed…
			expect(container.querySelector(".gui-pet-svg__eye")?.getAttribute("d")).not.toBe(restEyeD);
			// …and the ivory patches moved with it (the old static grid never did).
			expect(workingFills.filter((f, i) => f !== restFills[i]).length).toBeGreaterThan(0);
		} finally {
			clock.restore();
		}
	});
});
