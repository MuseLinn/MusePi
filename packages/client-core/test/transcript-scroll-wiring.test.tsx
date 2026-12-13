import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import "./transcript-dom-shim";
import { Transcript } from "../src/components/transcript/Transcript";

/**
 * Scroll-compensation wiring contract.
 *
 * History: row virtualization (tanstack) consulted
 * `shouldAdjustScrollPositionOnItemSizeChange` per measured size change, and
 * the transcript installed the scroll-anchor gate there (the identity this
 * suite used to pin). Commit 128159469 replaced virtualization with a
 * sliding window over the index range — rows keep natural height, nothing
 * is measured — so the virtualizer hook and its predicate no longer exist
 * in the transcript. Content growth is now anchored by the ResizeObserver
 * pin in Transcript's effects: while following, tail-ward growth re-sticks
 * to the bottom SYNCHRONOUSLY inside the RO callback (pre-paint), and while
 * the reader has scrolled away the observer no-ops.
 *
 * This suite pins the live half of that replacement: mounting the real
 * transcript must register a ResizeObserver on the content root. A
 * regression that drops the pin effect (or blanket-disables compensation)
 * leaves streamed growth unanchored and fails here.
 */

const RO = { constructed: 0, observed: [] as Element[] };

class CountingResizeObserver {
	constructor(readonly _cb: ResizeObserverCallback) {
		RO.constructed++;
	}
	observe(target: Element) {
		RO.observed.push(target);
	}
	unobserve() {}
	disconnect() {}
}

function userEntry(timestamp: number): SessionEntry {
	return {
		type: "message",
		id: `user-${timestamp}`,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: { role: "user", content: "do it", timestamp },
	};
}

function assistantEntry(timestamp: number): SessionEntry {
	return {
		type: "message",
		id: `assistant-${timestamp}`,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "hello" }],
			model: "test/model",
			usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } },
			stopReason: "stop",
			timestamp,
		},
	};
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	host?.remove();
	host = null;
	if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

describe("transcript scroll-compensation wiring", () => {
	test("mounting registers the ResizeObserver pin on the content root", async () => {
		GlobalRegistrator.register();
		(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
		const original = globalThis.ResizeObserver;
		(globalThis as Record<string, unknown>).ResizeObserver = CountingResizeObserver;
		RO.constructed = 0;
		RO.observed = [];

		try {
			host = document.createElement("div");
			document.body.appendChild(host);
			root = createRoot(host);
			await act(async () => {
				root?.render(
					<Transcript
						entries={[userEntry(1), assistantEntry(2)]}
						stream={null}
						streamDone={true}
						activeTools={new Map()}
						working={false}
					/>,
				);
			});
			await act(async () => {
				await Promise.resolve();
			});

			// The pin observes the content box (.tr-root), not the scroller:
			// growth anywhere in the column is what moves the bottom.
			expect(RO.constructed).toBeGreaterThan(0);
			const contentObserved = RO.observed.some(el => el.classList?.contains("tr-root") === true);
			expect(contentObserved).toBe(true);
		} finally {
			(globalThis as Record<string, unknown>).ResizeObserver = original;
		}
	});
});
