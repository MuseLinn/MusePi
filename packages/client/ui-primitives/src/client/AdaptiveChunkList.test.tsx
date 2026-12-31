import { afterEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AdaptiveChunkGrid } from "./AdaptiveChunkList";

type ObserverCallback = (entries: Array<{ isIntersecting: boolean; target: Element }>) => void;

function withDom(
	fn: (ctx: {
		win: Window;
		container: HTMLDivElement;
		observers: Array<{ callback: ObserverCallback; targets: Element[]; disconnected: boolean }>;
	}) => Promise<void> | void,
): Promise<void> {
	const win = new Window();
	const prevWindow = globalThis.window;
	const prevDocument = globalThis.document;
	const prevHTMLElement = globalThis.HTMLElement;
	const prevElement = globalThis.Element;
	const prevNode = globalThis.Node;
	const prevGetComputedStyle = globalThis.getComputedStyle;
	const prevIntersectionObserver = globalThis.IntersectionObserver;
	const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

	const observers: Array<{ callback: ObserverCallback; targets: Element[]; disconnected: boolean }> = [];
	class FakeIntersectionObserver {
		#record: { callback: ObserverCallback; targets: Element[]; disconnected: boolean };
		constructor(callback: ObserverCallback) {
			this.#record = { callback, targets: [], disconnected: false };
			observers.push(this.#record);
		}
		observe(target: Element): void {
			this.#record.targets.push(target);
		}
		disconnect(): void {
			this.#record.disconnected = true;
		}
	}

	globalThis.window = win as unknown as typeof window;
	globalThis.document = win.document as unknown as Document;
	globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
	globalThis.Element = win.Element as unknown as typeof Element;
	globalThis.Node = win.Node as unknown as typeof Node;
	globalThis.getComputedStyle = win.getComputedStyle.bind(win) as unknown as typeof getComputedStyle;
	globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

	const container = win.document.createElement("div") as unknown as HTMLDivElement;
	win.document.body.appendChild(container as unknown as Node);

	return Promise.resolve()
		.then(() => fn({ win, container, observers }))
		.finally(() => {
			globalThis.window = prevWindow;
			globalThis.document = prevDocument;
			globalThis.HTMLElement = prevHTMLElement;
			globalThis.Element = prevElement;
			globalThis.Node = prevNode;
			globalThis.getComputedStyle = prevGetComputedStyle;
			globalThis.IntersectionObserver = prevIntersectionObserver;
			(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct;
		});
}

describe("AdaptiveChunkGrid", () => {
	afterEach(() => {
		// Cleanup handled inside withDom finally blocks.
	});

	it("renders directly without chunk wrappers or observers at or below threshold", async () => {
		await withDom(async ({ container, observers }) => {
			const items = Array.from({ length: 24 }, (_, i) => `item-${i}`);
			const root = createRoot(container);
			await act(async () => {
				root.render(
					<AdaptiveChunkGrid
						items={items}
						className="grid-host"
						getKey={item => item}
						renderItem={item => <div data-row={item}>{item}</div>}
					/>,
				);
			});
			expect(container.querySelector(".gui-adaptive-chunk-stack")).toBeNull();
			expect(container.querySelectorAll("[data-row]").length).toBe(24);
			expect(observers.length).toBe(0);
			await act(async () => root.unmount());
		});
	});

	it("windows large lists into chunks, mounts eager chunks, and toggles later chunks via IntersectionObserver", async () => {
		await withDom(async ({ container, observers }) => {
			const items = Array.from({ length: 40 }, (_, i) => `item-${i}`);
			const root = createRoot(container);
			await act(async () => {
				root.render(
					<AdaptiveChunkGrid
						items={items}
						className="grid-host"
						threshold={24}
						chunkSize={12}
						eagerChunks={2}
						estimateChunkHeight={300}
						getKey={item => item}
						renderItem={item => <div data-row={item}>{item}</div>}
					/>,
				);
			});
			// 40 items / 12 per chunk = 4 chunks (12, 12, 12, 4). First 2 eager = 24 rows mounted.
			expect(container.querySelector(".gui-adaptive-chunk-stack")).not.toBeNull();
			expect(container.querySelectorAll("[data-row]").length).toBe(24);
			expect(container.querySelectorAll("[aria-hidden='true']").length).toBe(2);
			expect(observers.length).toBe(4);

			// Scroll chunk 2 into view -> mounts 12 more rows (36 total).
			const chunk2 = observers[2]!;
			await act(async () => {
				chunk2.callback([{ isIntersecting: true, target: chunk2.targets[0]! }]);
			});
			expect(container.querySelectorAll("[data-row]").length).toBe(36);

			// Scroll chunk 2 out of view -> unmounts back to 24 rows while leaving placeholder.
			await act(async () => {
				chunk2.callback([{ isIntersecting: false, target: chunk2.targets[0]! }]);
			});
			expect(container.querySelectorAll("[data-row]").length).toBe(24);

			// Eager chunk 0 stays mounted even when observer reports non-intersecting.
			const chunk0 = observers[0]!;
			await act(async () => {
				chunk0.callback([{ isIntersecting: false, target: chunk0.targets[0]! }]);
			});
			expect(container.querySelectorAll("[data-row]").length).toBe(24);

			await act(async () => root.unmount());
			expect(observers.every(o => o.disconnected)).toBe(true);
		});
	});
});
