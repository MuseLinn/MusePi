import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { setLocale, type TurnIndexItem } from "@musepi/client-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	buildTurnRailNodes,
	formatTurnClock,
	readTurnNavPref,
	TURN_NAV_KEY,
	TurnNavigator,
	type TurnNavigatorDataSource,
	writeTurnNavPref,
} from "./TurnNavigator";

afterAll(() => {
	setLocale("en-US");
	void GlobalRegistrator.unregister();
});

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	localStorage.clear();
});

type EnrichedTurn = TurnIndexItem & {
	replySummary?: string;
	compactedBefore?: boolean;
};

function makeTurn(i: number, over: Partial<EnrichedTurn> = {}): EnrichedTurn {
	return {
		startIdx: i * 2,
		entryId: `e${i}`,
		timestamp: new Date(Date.UTC(2026, 11, 26, 9, i % 60, 0)).toISOString(),
		summary: `Prompt number ${i}`,
		kind: "user",
		...over,
	};
}

function makeDataSource(
	turns: readonly EnrichedTurn[],
	over: Partial<TurnNavigatorDataSource> = {},
): TurnNavigatorDataSource {
	return {
		turns,
		hasMoreAbove: false,
		loadingOlder: false,
		...over,
	};
}

function makeScroller(
	metrics: { scrollHeight?: number; clientHeight?: number; scrollTop?: number } = {},
): HTMLDivElement {
	const root = document.createElement("div");
	Object.defineProperty(root, "scrollHeight", { configurable: true, value: metrics.scrollHeight ?? 1200 });
	Object.defineProperty(root, "clientHeight", { configurable: true, value: metrics.clientHeight ?? 500 });
	Object.defineProperty(root, "scrollTop", {
		configurable: true,
		writable: true,
		value: metrics.scrollTop ?? 0,
	});
	root.getBoundingClientRect = () =>
		({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
	return root;
}

async function mountNav(props: Parameters<typeof TurnNavigator>[0]): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(createElement(TurnNavigator, props));
	});
	await act(async () => {
		await Promise.resolve();
	});
	return host;
}

const pointer = (type: string, init: MouseEventInit = {}): MouseEvent =>
	new MouseEvent(type, { bubbles: true, cancelable: true, ...init });

describe("TurnNavigator single-turn dot rail & preview card", () => {
	it("shows frosted preview card with prompt, reply summary, index, and HH:MM and jumps on card click", async () => {
		setLocale("en-US");
		const jumps: string[] = [];
		const turns = [
			makeTurn(0, { summary: "Inspect theme loader", replySummary: "Found 6 theme presets." }),
			makeTurn(1, { summary: "Refactor turn navigator", replySummary: "Added cluster nodes and cards." }),
			makeTurn(2, { summary: "Verify markdown alerts" }),
		];
		const host = await mountNav({
			rootRef: { current: makeScroller({ scrollTop: 700 }) },
			turnsData: makeDataSource(turns),
			onJumpToTurn: id => jumps.push(id),
		});

		const marks = host.querySelectorAll<HTMLButtonElement>(".gui-turn-mark");
		expect(marks.length).toBe(3);
		expect(marks[2]?.getAttribute("aria-current")).toBe("true");

		await act(async () => {
			marks[1]?.dispatchEvent(pointer("pointerover"));
		});

		const card = host.querySelector<HTMLButtonElement>(".gui-turn-card-btn");
		expect(card !== null).toBe(true);
		expect(host.querySelector(".gui-turn-preview-text")?.textContent).toBe("Refactor turn navigator");
		expect(host.querySelector(".gui-turn-preview-reply")?.textContent).toBe("Added cluster nodes and cards.");
		expect(host.querySelector(".gui-turn-preview-index")?.textContent).toBe("2/3");
		expect(host.querySelector(".gui-turn-preview-time")?.textContent).toBe(formatTurnClock(turns[1]!.timestamp));

		await act(async () => {
			card?.click();
		});
		expect(jumps).toEqual(["e1"]);
		expect(host.querySelector(".gui-turn-preview") === null).toBe(true);
	});

	it("extracts assistant reply snippet from mounted transcript DOM when replySummary is not supplied", async () => {
		const ts = new Date(Date.UTC(2026, 11, 26, 10, 15, 0)).toISOString();
		const scroller = makeScroller({ scrollTop: 0 });
		const userRow = document.createElement("div");
		userRow.className = "tr-row tr-row--user";
		userRow.dataset.turnStartTs = ts;
		userRow.textContent = "Explain cluster layout";
		const assistantRow = document.createElement("div");
		assistantRow.className = "tr-row tr-row--assistant";
		const md = document.createElement("div");
		md.className = "tr-md";
		md.textContent = "Earlier turns fold into compact chevron clusters.";
		assistantRow.appendChild(md);
		scroller.appendChild(userRow);
		scroller.appendChild(assistantRow);

		const host = await mountNav({
			rootRef: { current: scroller },
			turnsData: makeDataSource([makeTurn(0, { timestamp: ts, summary: "Explain cluster layout" })]),
		});

		const mark = host.querySelector<HTMLButtonElement>(".gui-turn-mark");
		await act(async () => {
			mark?.dispatchEvent(pointer("pointerover"));
		});
		expect(host.querySelector(".gui-turn-preview-reply")?.textContent).toBe(
			"Earlier turns fold into compact chevron clusters.",
		);
	});

	it("navigates with keyboard ArrowUp/ArrowDown and Enter", async () => {
		const jumps: string[] = [];
		const host = await mountNav({
			rootRef: { current: makeScroller({ scrollTop: 0 }) },
			turnsData: makeDataSource([makeTurn(0), makeTurn(1), makeTurn(2)]),
			onJumpToTurn: id => jumps.push(id),
		});

		const frame = host.querySelector<HTMLElement>(".gui-turn-frame")!;
		await act(async () => {
			frame.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
		});
		expect(frame.getAttribute("aria-activedescendant")).toBe("gui-turn-mark-1");
		await act(async () => {
			frame.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(jumps).toEqual(["e1"]);
	});
});

describe("TurnNavigator single history-cluster timeline (>= 12 turns)", () => {
	it("collapses all earlier turns into ONE history-cluster pill with internal compaction/time sub-sections and keeps recent turns individual", () => {
		const turns = Array.from({ length: 18 }, (_, i) => ({
			index: i,
			summary: `Turn ${i}`,
			timestamp: new Date(Date.UTC(2026, 11, 26, 9, i * 2, 0)).toISOString(),
			startIdx: i * 2,
			kind: "user" as const,
			entryId: `e${i}`,
			compactedBefore: i === 5,
		}));

		const nodes = buildTurnRailNodes(turns, 17);
		const clusters = nodes.filter(n => n.kind === "cluster");
		// Strictly ONE history-cluster pill on the rail — never duplicate `^` arrows.
		expect(clusters).toHaveLength(1);
		const cluster = clusters[0];
		expect(cluster?.kind === "cluster" ? cluster.startIndex : -1).toBe(0);
		expect(cluster?.kind === "cluster" ? cluster.endIndex : -1).toBe(10);
		expect(cluster?.kind === "cluster" ? cluster.turns.length : -1).toBe(11);
		// Compaction boundary at index 5 splits internal popover sub-sections (0..4 and 5..10).
		expect(cluster?.kind === "cluster" ? cluster.sections.length : -1).toBe(2);
		expect(cluster?.kind === "cluster" ? cluster.sections[0]?.turns.map(t => t.index) : []).toEqual([0, 1, 2, 3, 4]);
		expect(cluster?.kind === "cluster" ? cluster.sections[1]?.compacted : false).toBe(true);
		expect(cluster?.kind === "cluster" ? cluster.sections[1]?.turns.map(t => t.index) : []).toEqual([
			5, 6, 7, 8, 9, 10,
		]);
		// Last 7 turns (11..17) remain crisp individual turn dots below the cluster pill.
		const tail = nodes.slice(1);
		expect(tail).toHaveLength(7);
		expect(tail.every(n => n.kind === "turn")).toBe(true);
		const lastTail = tail[tail.length - 1];
		expect(lastTail?.kind === "turn" ? lastTail.turn.index : -1).toBe(17);
	});

	it("renders a single numeric history badge (no chevron SVG) and opens a grouped scrollable timeline popover", async () => {
		setLocale("zh-CN");
		const jumps: string[] = [];
		const turns = Array.from({ length: 19 }, (_, i) =>
			makeTurn(i, {
				summary: `会话问题 #${i + 1}`,
				timestamp: new Date(Date.UTC(2026, 11, 26, 8, i * 3, 0)).toISOString(),
				compactedBefore: i === 6,
			}),
		);
		const host = await mountNav({
			rootRef: { current: makeScroller({ scrollTop: 700 }) },
			turnsData: makeDataSource(turns),
			onJumpToTurn: id => jumps.push(id),
		});

		const clusterBtns = host.querySelectorAll<HTMLButtonElement>(".gui-turn-mark--cluster");
		expect(clusterBtns).toHaveLength(1);
		const badge = clusterBtns[0]?.querySelector<HTMLElement>(".gui-turn-cluster-dot");
		expect(badge?.textContent).toBe("12");
		expect(badge?.querySelector("svg") === null).toBe(true);

		await act(async () => {
			clusterBtns[0]?.dispatchEvent(pointer("pointerover"));
		});

		const clusterPopover = host.querySelector<HTMLElement>(".gui-turn-preview--cluster");
		expect(clusterPopover !== null).toBe(true);
		expect(host.querySelector(".gui-turn-cluster-title")?.textContent).toBe("会话问题 #1");
		expect(host.querySelector(".gui-turn-cluster-meta")?.textContent).toContain("12 轮");

		const sections = host.querySelectorAll<HTMLElement>(".gui-turn-cluster-section");
		expect(sections).toHaveLength(2);
		expect(host.querySelector(".gui-turn-cluster-section-badge")?.textContent).toBe("压缩分段");

		const rows = host.querySelectorAll<HTMLButtonElement>(".gui-turn-cluster-row");
		expect(rows).toHaveLength(12);
		await act(async () => {
			rows[7]?.click();
		});
		expect(jumps).toEqual(["e7"]);
		expect(host.querySelector(".gui-turn-preview") === null).toBe(true);
	});
});

describe("TurnNavigator preferences & load-more compatibility", () => {
	it("preserves readTurnNavPref/writeTurnNavPref contract", () => {
		writeTurnNavPref({ side: "left" });
		expect(writeTurnNavPref({ style: "pacman" })).toEqual({ side: "left", style: "pacman" });
		expect(JSON.parse(localStorage.getItem(TURN_NAV_KEY)!)).toEqual({ side: "left", style: "pacman" });
		expect(readTurnNavPref()).toEqual({ side: "left", style: "pacman" });
	});
});
