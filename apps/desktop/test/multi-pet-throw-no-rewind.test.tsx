import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { describe, expect, test } from "bun:test";
import { dispatchPetInteraction } from "@musepi/client-core/src/lib/companion-events";
import { createInitialPetActors } from "@musepi/client-core/src/lib/pet-stage";
import { MultiPetStage } from "@musepi/client-ui-composer/src/composer/MultiPetStage";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

function parseTranslateX(transform: string): number {
	const m = /translate3d\((-?[\d.]+)px/.exec(transform);
	return m ? Number.parseFloat(m[1]!) : Number.NaN;
}

describe("MultiPetStage throw continuity", () => {
	test("unrelated re-render (emote event) never rewinds live thrown transform back to launch origin", async () => {
		const initial = createInitialPetActors(["pixel:cat"], 260).map(a => ({ ...a, x: 40, yOffset: 0 }));
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);

		// Drive rAF manually with deterministic timestamps so we verify exact frames.
		const origRaf = window.requestAnimationFrame;
		const origCancel = window.cancelAnimationFrame;
		const origNow = performance.now.bind(performance);
		let simNow = 1000;
		let seq = 0;
		const callbacks = new Map<number, FrameRequestCallback>();
		window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
			seq += 1;
			callbacks.set(seq, cb);
			return seq;
		};
		window.cancelAnimationFrame = (id: number): void => {
			callbacks.delete(id);
		};
		performance.now = () => simNow;

		const stepFrame = async (dtMs: number) => {
			simNow += dtMs;
			const pending = Array.from(callbacks.entries());
			callbacks.clear();
			await act(async () => {
				for (const [, cb] of pending) cb(simNow);
			});
		};

		try {
			await act(async () => {
				root.render(createElement(MultiPetStage, { initialActors: initial, forceAnimate: true }));
			});

			const actorBtn = host.querySelector<HTMLButtonElement>("[data-actor-id]")!;

			// Fast drag + release to trigger a real ballistic throw rightward.
			await act(async () => {
				actorBtn.dispatchEvent(
					new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 40, clientY: 100 }),
				);
			});
			simNow += 16;
			await act(async () => {
				actorBtn.dispatchEvent(
					new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 60, clientY: 85 }),
				);
			});
			simNow += 16;
			await act(async () => {
				actorBtn.dispatchEvent(
					new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 84, clientY: 68 }),
				);
			});
			simNow += 12;
			await act(async () => {
				actorBtn.dispatchEvent(
					new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 84, clientY: 68 }),
				);
			});

			// 2 frames forward (well inside right wall, still moving right).
			for (let i = 0; i < 2; i++) await stepFrame(16);
			const midFlightX = parseTranslateX(actorBtn.style.transform);
			expect(midFlightX).toBeGreaterThan(84 + 10);
			expect(midFlightX).toBeLessThan(112);

			// Trigger an unrelated React re-render (emote toast) mid-flight.
			await act(async () => {
				dispatchPetInteraction("copy");
			});
			const afterRerenderX = parseTranslateX(actorBtn.style.transform);
			expect(afterRerenderX).toBeCloseTo(midFlightX, 1);

			// Next rAF must continue forward from midFlightX instead of replaying from launch origin (84).
			await stepFrame(16);
			const nextFrameX = parseTranslateX(actorBtn.style.transform);
			expect(nextFrameX).toBeGreaterThan(midFlightX);
		} finally {
			window.requestAnimationFrame = origRaf;
			window.cancelAnimationFrame = origCancel;
			performance.now = origNow;
			await act(async () => {
				root.unmount();
			});
			host.remove();
		}
	});
});
