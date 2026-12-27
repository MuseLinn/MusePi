import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { BUILTIN_PIXEL_PETS } from "@musepi/client-core/src/lib/pixel-pets";
import { registerPointerLightSurface } from "@musepi/client-core/src/lib/pointer-light-bus";
import { AnimatedPixelPet } from "@musepi/client-ui-composer/src/composer/AnimatedPixelPet";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Root[] = [];

afterEach(async () => {
	while (roots.length > 0) {
		const root = roots.pop();
		await act(async () => root?.unmount());
	}
	document.body.innerHTML = "";
});

describe("smoothness regressions", () => {
	it("reuses cached rects on steady pointermove, re-measures on scroll, and skips hidden/inert subtrees", async () => {
		const origRaf = window.requestAnimationFrame;
		const origCancel = window.cancelAnimationFrame;
		let seq = 0;
		const frames = new Map<number, FrameRequestCallback>();
		window.requestAnimationFrame = cb => {
			seq += 1;
			frames.set(seq, cb);
			return seq;
		};
		window.cancelAnimationFrame = id => {
			frames.delete(id);
		};
		const flushRaf = () => {
			const pending = Array.from(frames.values());
			frames.clear();
			for (const cb of pending) cb(performance.now());
		};

		const card = document.createElement("div");
		document.body.appendChild(card);
		const hiddenWrap = document.createElement("div");
		hiddenWrap.hidden = true;
		const hiddenCard = document.createElement("div");
		hiddenWrap.appendChild(hiddenCard);
		document.body.appendChild(hiddenWrap);

		let visibleReads = 0;
		let hiddenReads = 0;
		card.getBoundingClientRect = () => {
			visibleReads += 1;
			return {
				left: 100,
				top: 100,
				right: 300,
				bottom: 200,
				width: 200,
				height: 100,
				x: 100,
				y: 100,
				toJSON: () => ({}),
			};
		};
		hiddenCard.getBoundingClientRect = () => {
			hiddenReads += 1;
			return {
				left: 100,
				top: 100,
				right: 300,
				bottom: 200,
				width: 200,
				height: 100,
				x: 100,
				y: 100,
				toJSON: () => ({}),
			};
		};

		const disposeA = registerPointerLightSurface(card, { nearDistance: 160 });
		const disposeB = registerPointerLightSurface(hiddenCard, { nearDistance: 160 });
		const EventCtor = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;

		try {
			window.dispatchEvent(new EventCtor("pointermove", { clientX: 150, clientY: 140 }));
			flushRaf();
			expect(visibleReads).toBe(1);
			expect(hiddenReads).toBe(0);
			expect(card.style.getPropertyValue("--gui-ptr-x")).toBe("50px");

			// Steady moves across the card reuse the cached rect (zero extra layout reads).
			for (let x = 155; x <= 220; x += 5) {
				window.dispatchEvent(new EventCtor("pointermove", { clientX: x, clientY: 145 }));
				flushRaf();
			}
			expect(visibleReads).toBe(1);
			expect(card.style.getPropertyValue("--gui-ptr-x")).toBe("120px");

			// Scroll invalidates rects and triggers a fresh measurement on the next flush.
			window.dispatchEvent(new Event("scroll"));
			flushRaf();
			expect(visibleReads).toBe(2);
			expect(hiddenReads).toBe(0);
		} finally {
			disposeA();
			disposeB();
			window.requestAnimationFrame = origRaf;
			window.cancelAnimationFrame = origCancel;
		}
	});

	it("shares one blink interval across multiple idle AnimatedPixelPet instances and clears it on unmount", async () => {
		const origSetInterval = window.setInterval;
		const origClearInterval = window.clearInterval;
		let activeIntervals = 0;
		const ids = new Set<number>();
		let nextId = 1;
		window.setInterval = ((fn: TimerHandler, ms?: number) => {
			if (ms === 65) {
				activeIntervals += 1;
				const id = nextId++;
				ids.add(id);
				return id as unknown as ReturnType<typeof setInterval>;
			}
			return origSetInterval(fn, ms);
		}) as typeof window.setInterval;
		window.clearInterval = ((id?: number) => {
			if (id !== undefined && ids.delete(id)) {
				activeIntervals -= 1;
				return;
			}
			origClearInterval(id);
		}) as typeof window.clearInterval;

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push(root);
		const pet = BUILTIN_PIXEL_PETS[0]!;

		try {
			await act(async () => {
				root.render(
					<>
						<AnimatedPixelPet pet={pet} state="idle" size={32} />
						<AnimatedPixelPet pet={pet} state="idle" size={32} />
						<AnimatedPixelPet pet={pet} state="idle" size={32} />
						<AnimatedPixelPet pet={pet} state="idle" size={32} />
						<AnimatedPixelPet pet={pet} state="idle" size={32} />
						<AnimatedPixelPet pet={pet} state="idle" size={32} />
					</>,
				);
			});
			expect(activeIntervals).toBe(1);

			await act(async () => {
				root.unmount();
			});
			roots.pop();
			expect(activeIntervals).toBe(0);
		} finally {
			window.setInterval = origSetInterval;
			window.clearInterval = origClearInterval;
		}
	});
});
