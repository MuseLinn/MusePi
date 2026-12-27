import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { SessionEntry } from "@musepi/pi-wire";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	clearSessionScrollMemory,
	readSessionScrollAnchor,
	rememberOutgoingSessionScrollAnchor,
	rememberSessionScrollAnchor,
	SESSION_SCROLL_MEMORY_LIMIT,
} from "../src/components/transcript/session-scroll-memory";
import { Transcript } from "../src/components/transcript/Transcript";
import { getLocaleSnapshot, setLocale } from "../src/i18n/index.js";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const initialLocale = getLocaleSnapshot();

const Tx = Transcript as unknown as (props: Record<string, unknown>) => ReactNode;
const mounted: Root[] = [];

afterEach(async () => {
	for (const root of mounted.splice(0)) await act(async () => root.unmount());
	clearSessionScrollMemory();
	window.localStorage.clear();
	setLocale("zh-CN");
	document.body.innerHTML = "";
});

afterAll(() => {
	setLocale(initialLocale);
	GlobalRegistrator.unregister();
});

function makeEntries(count: number, prefix: string): SessionEntry[] {
	const base = 1_798_000_000_000;
	const entries: SessionEntry[] = [];
	for (let i = 0; i < count; i++) {
		const isUser = i % 2 === 0;
		entries.push({
			type: "message",
			id: `${prefix}-e${i}`,
			parentId: i === 0 ? null : `${prefix}-e${i - 1}`,
			timestamp: new Date(base + i * 1000).toISOString(),
			message: {
				role: isUser ? "user" : "assistant",
				content: isUser ? `User message ${i}` : [{ type: "text", text: `Assistant reply ${i}` }],
				...(isUser ? {} : { model: "test/model", stopReason: "stop" }),
				timestamp: base + i * 1000,
			},
		} as unknown as SessionEntry);
	}
	return entries;
}

function createScrollerHost(
	rowHeight = 100,
	viewportHeight = 400,
): {
	host: HTMLDivElement;
	getTop: () => number;
	setTop: (v: number) => void;
} {
	const host = document.createElement("div");
	host.className = "gui-transcript";
	document.body.appendChild(host);
	let currentTop = 0;
	const rows = () => Array.from(host.querySelectorAll<HTMLElement>("[data-row-index]"));
	Object.defineProperty(host, "clientHeight", { configurable: true, get: () => viewportHeight });
	Object.defineProperty(host, "scrollHeight", {
		configurable: true,
		get: () => Math.max(viewportHeight, rows().length * rowHeight),
	});
	Object.defineProperty(host, "scrollTop", {
		configurable: true,
		get: () => currentTop,
		set: (v: number) => {
			const max = Math.max(0, rows().length * rowHeight - viewportHeight);
			currentTop = Math.max(0, Math.min(max, v));
		},
	});
	host.getBoundingClientRect = () =>
		({
			top: 0,
			bottom: viewportHeight,
			left: 0,
			right: 600,
			width: 600,
			height: viewportHeight,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		}) as DOMRect;
	const patchEl = (el: HTMLElement | null): HTMLElement | null => {
		if (el && el.dataset.rowIndex !== undefined) {
			const idx = Number(el.dataset.rowIndex);
			el.getBoundingClientRect = () => {
				const top = idx * rowHeight - currentTop;
				return {
					top,
					bottom: top + rowHeight,
					left: 0,
					right: 600,
					width: 600,
					height: rowHeight,
					x: 0,
					y: top,
					toJSON: () => ({}),
				} as DOMRect;
			};
		}
		return el;
	};
	const origQuery = host.querySelector.bind(host);
	const origQueryAll = host.querySelectorAll.bind(host);
	host.querySelector = ((sel: string) => patchEl(origQuery(sel) as HTMLElement | null)) as typeof host.querySelector;
	host.querySelectorAll = ((sel: string) => {
		const list = origQueryAll(sel);
		for (const el of Array.from(list)) patchEl(el as HTMLElement);
		return list;
	}) as typeof host.querySelectorAll;
	return {
		host,
		getTop: () => currentTop,
		setTop: (v: number) => {
			currentTop = v;
		},
	};
}

describe("session-scroll-memory", () => {
	it("clears the entry when leaving at bottom and enforces the LRU limit", () => {
		rememberOutgoingSessionScrollAnchor("s1", false, { key: "r1", offset: 18 });
		expect(readSessionScrollAnchor("s1")).toEqual({ key: "r1", offset: 18 });

		rememberOutgoingSessionScrollAnchor("s1", true, { key: "r2", offset: 0 });
		expect(readSessionScrollAnchor("s1")).toBeNull();

		rememberOutgoingSessionScrollAnchor("s2", false, { key: "r3", offset: 4 });
		rememberOutgoingSessionScrollAnchor("s2", false, null);
		expect(readSessionScrollAnchor("s2")).toEqual({ key: "r3", offset: 4 });

		for (let i = 0; i < SESSION_SCROLL_MEMORY_LIMIT + 5; i++) {
			rememberSessionScrollAnchor(`lru-${i}`, { key: `k-${i}`, offset: i });
		}
		expect(readSessionScrollAnchor("lru-0")).toBeNull();
		expect(readSessionScrollAnchor("lru-4")).toBeNull();
		expect(readSessionScrollAnchor("lru-5")).toEqual({ key: "k-5", offset: 5 });
		expect(readSessionScrollAnchor(`lru-${SESSION_SCROLL_MEMORY_LIMIT + 4}`)).toEqual({
			key: `k-${SESSION_SCROLL_MEMORY_LIMIT + 4}`,
			offset: SESSION_SCROLL_MEMORY_LIMIT + 4,
		});
	});

	it("restores a remembered row anchor on remount and keeps unremembered sessions at bottom", async () => {
		const entriesA = makeEntries(20, "a");
		const entriesB = makeEntries(20, "b");
		const hostA = createScrollerHost(100, 400);
		const rootA = createRoot(hostA.host);
		mounted.push(rootA);

		await act(async () => {
			rootA.render(
				<Tx
					sessionKey="session-a"
					entries={entriesA}
					activeTools={new Map()}
					stream={null}
					streamDone
					working={false}
				/>,
			);
		});
		const rowCountA = hostA.host.querySelectorAll("[data-row-index]").length;
		expect(rowCountA).toBeGreaterThan(10);
		const targetRow = hostA.host.querySelectorAll<HTMLElement>("[data-row-index]")[5]!;
		const targetKey = targetRow.dataset.entryKey!;
		expect(targetKey).toBeTruthy();

		// Remember row 5 at +24px below the viewport top.
		rememberSessionScrollAnchor("session-a", { key: targetKey, offset: 24 });

		// Unremembered session B lands at bottom.
		const hostB = createScrollerHost(100, 400);
		const rootB = createRoot(hostB.host);
		mounted.push(rootB);
		await act(async () => {
			rootB.render(
				<Tx
					sessionKey="session-b"
					entries={entriesB}
					activeTools={new Map()}
					stream={null}
					streamDone
					working={false}
				/>,
			);
		});
		expect(hostB.getTop()).toBe((hostB.host.querySelectorAll("[data-row-index]").length - 4) * 100);

		// Remounting session A restores row 5 to +24px below top (scrollTop = 5 * 100 - 24 = 476).
		const hostA2 = createScrollerHost(100, 400);
		const rootA2 = createRoot(hostA2.host);
		mounted.push(rootA2);
		await act(async () => {
			rootA2.render(
				<Tx
					sessionKey="session-a"
					entries={entriesA}
					activeTools={new Map()}
					stream={null}
					streamDone
					working={false}
				/>,
			);
		});
		const restoredIdx = Array.from(hostA2.host.querySelectorAll<HTMLElement>("[data-row-index]")).findIndex(
			el => el.dataset.entryKey === targetKey,
		);
		expect(restoredIdx).toBe(5);
		expect(hostA2.getTop()).toBe(476);

		// Scrolling to bottom clears the remembered anchor so a future switch sticks to bottom.
		const originalNow = Date.now;
		Date.now = () => originalNow() + 5000;
		try {
			await act(async () => {
				hostA2.setTop((hostA2.host.querySelectorAll("[data-row-index]").length - 4) * 100);
				hostA2.host.dispatchEvent(new Event("scroll"));
			});
			expect(readSessionScrollAnchor("session-a")).toBeNull();
		} finally {
			Date.now = originalNow;
		}
	});
});
