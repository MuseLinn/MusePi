import { describe, expect, it } from "bun:test";
import { observeResize, sharedResizeObserverCount } from "../src/client/shared-resize";

describe("observeResize shared scheduler", () => {
	it("multiplexes many elements onto one native ResizeObserver per box mode and coalesces async callbacks", async () => {
		let created = 0;
		const observed = new Set<Element>();
		const unobserved: Element[] = [];
		let emit: ((entries: ResizeObserverEntry[]) => void) | null = null;

		const prevRO = globalThis.ResizeObserver;
		const prevRaf = globalThis.requestAnimationFrame;
		const prevCancelRaf = globalThis.cancelAnimationFrame;

		const rafQueue: FrameRequestCallback[] = [];
		globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
			rafQueue.push(cb);
			return rafQueue.length;
		};
		globalThis.cancelAnimationFrame = () => {};
		globalThis.ResizeObserver = class MockRO {
			constructor(cb: ResizeObserverCallback) {
				created++;
				emit = entries => cb(entries, this as unknown as ResizeObserver);
			}
			observe(el: Element) {
				observed.add(el);
			}
			unobserve(el: Element) {
				observed.delete(el);
				unobserved.push(el);
			}
			disconnect() {
				observed.clear();
			}
		} as unknown as typeof ResizeObserver;

		try {
			const elA = { id: "a" } as unknown as Element;
			const elB = { id: "b" } as unknown as Element;
			let callsA = 0;
			let callsB = 0;
			let syncCallsA = 0;

			const offA = observeResize(elA, () => callsA++);
			const offASync = observeResize(elA, () => syncCallsA++, { sync: true });
			const offB = observeResize(elB, () => callsB++);

			expect(created).toBe(1);
			expect(sharedResizeObserverCount()).toBeGreaterThanOrEqual(1);
			expect(observed.size).toBe(2);

			// Emit two resize updates for elA and one for elB in the same tick.
			emit!([
				{ target: elA } as ResizeObserverEntry,
				{ target: elA } as ResizeObserverEntry,
				{ target: elB } as ResizeObserverEntry,
			]);

			// Sync subscriber fired immediately twice; async subscribers wait for rAF.
			expect(syncCallsA).toBe(2);
			expect(callsA).toBe(0);
			expect(callsB).toBe(0);
			expect(rafQueue.length).toBe(1);

			// Flush rAF once: each async listener runs at most once per frame.
			rafQueue.shift()!(16);
			expect(callsA).toBe(1);
			expect(callsB).toBe(1);

			// Removing only one listener for elA keeps it observed.
			offA();
			expect(unobserved.length).toBe(0);
			// Removing the last listener unobserves elA.
			offASync();
			expect(unobserved).toEqual([elA]);
			offB();
			expect(unobserved).toEqual([elA, elB]);
		} finally {
			globalThis.ResizeObserver = prevRO;
			globalThis.requestAnimationFrame = prevRaf;
			globalThis.cancelAnimationFrame = prevCancelRaf;
		}
	});
});
