import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { BotActivityPane, groupActivityByLocalDay } from "@musepi/client-ui-agents/src/client/BotActivityPane";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import type { BotActivityListResult } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient, StreamEvent } from "../src/lib/rpc";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const mounted = new Set<Root>();

async function until(probe: () => boolean, label: string, ticks = 150): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}) timed out`);
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

function mount(node: React.ReactNode): HTMLElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	act(() => {
		root.render(node);
	});
	return host;
}

describe("groupActivityByLocalDay", () => {
	test("groups items by local calendar day in descending order", () => {
		const now = new Date(2026, 11, 24, 15, 0, 0).getTime();
		const todayItem = new Date(2026, 11, 24, 10, 0, 0).getTime();
		const yesterdayItem = new Date(2026, 11, 23, 18, 0, 0).getTime();
		const olderItem = new Date(2026, 11, 20, 9, 0, 0).getTime();

		const groups = groupActivityByLocalDay(
			[
				{
					id: "turn:1",
					botId: "hagen",
					kind: "turn",
					status: "completed",
					title: "Old",
					summary: "",
					timestamp: olderItem,
				},
				{
					id: "turn:2",
					botId: "hagen",
					kind: "turn",
					status: "completed",
					title: "Today",
					summary: "",
					timestamp: todayItem,
				},
				{
					id: "turn:3",
					botId: "hagen",
					kind: "turn",
					status: "completed",
					title: "Yesterday",
					summary: "",
					timestamp: yesterdayItem,
				},
			],
			now,
		);
		expect(groups.map(g => g.items[0]?.id)).toEqual(["turn:2", "turn:3", "turn:1"]);
		expect(groups[0]?.label).toBe("今天");
		expect(groups[1]?.label).toBe("昨天");
	});
});

describe("BotActivityPane", () => {
	test("pins running helpers with inline stop, collapses older days, handles jump/recap, and refreshes on daemon events", async () => {
		const now = Date.now();
		const yesterday = now - 86_400_000;
		const calls: Array<{ method: string; params: unknown }> = [];
		const listeners = new Set<(event: StreamEvent) => void>();

		const payload: BotActivityListResult = {
			running: [
				{
					id: "helper:h1",
					botId: "hagen",
					kind: "helper",
					status: "running",
					title: "Docs Scout",
					summary: "Reading 2/5 pages",
					timestamp: now,
					durationMs: 24_000,
					helperId: "h1",
				},
			],
			items: [
				{
					id: "turn:s1:e1",
					botId: "hagen",
					kind: "turn",
					status: "completed",
					title: "Release summary",
					summary: "Drafted changelog notes",
					timestamp: now - 60_000,
					target: { type: "turn", sessionId: "s1", entryId: "e1" },
				},
				{
					id: "work:w1",
					botId: "hagen",
					kind: "work",
					status: "completed",
					title: "Cross-bot check",
					summary: "Verified build",
					timestamp: yesterday,
					routeLabel: "Hagen → 缪灵",
					target: { type: "recap", detail: "Full delegation reply", artifactPaths: ["docs/report.md"] },
				},
			],
			nextBeforeTimestamp: yesterday - 1000,
		};

		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "bot.activity.list") return payload;
				if (method === "helper.stop") return { ok: true };
				return {};
			},
			addEventListener: (handler: (event: StreamEvent) => void) => {
				listeners.add(handler);
				return () => listeners.delete(handler);
			},
		} as unknown as RpcClient;

		const jumps: Array<{ sessionId: string; entryId: string }> = [];
		const openedFiles: string[] = [];
		const host = mount(
			<BotActivityPane
				rpc={rpc}
				botId="hagen"
				sessionId="s1"
				onJumpToTurn={(sessionId, entryId) => jumps.push({ sessionId, entryId })}
				onOpenFileInPanel={filePath => openedFiles.push(filePath)}
			/>,
		);

		await until(() => host.textContent?.includes("进行中 (1)") === true, "pinned running group");
		// Latest day expanded, older day collapsed by default
		expect(host.textContent?.includes("Release summary")).toBe(true);
		expect(host.textContent?.includes("Cross-bot check")).toBe(false);

		// Inline stop calls helper.stop
		const stopBtn = host.querySelector<HTMLButtonElement>(".bm-activity-stop");
		expect(stopBtn !== null).toBe(true);
		await act(async () => {
			stopBtn?.click();
		});
		expect(calls.some(c => c.method === "helper.stop")).toBe(true);

		// Turn click fires onJumpToTurn
		const turnHit = host.querySelector<HTMLButtonElement>('[data-activity-id="turn:s1:e1"] .bm-activity-row-hit');
		await act(async () => {
			turnHit?.click();
		});
		expect(jumps).toEqual([{ sessionId: "s1", entryId: "e1" }]);

		// Expand older day & open inline recap + artifact link
		const dayButtons = [...host.querySelectorAll<HTMLButtonElement>("button.bm-activity-group-head")];
		expect(dayButtons.length).toBeGreaterThanOrEqual(2);
		await act(async () => {
			dayButtons[1]?.click();
		});
		await until(() => host.textContent?.includes("Cross-bot check") === true, "older day expanded");
		const workHit = host.querySelector<HTMLButtonElement>('[data-activity-id="work:w1"] .bm-activity-row-hit');
		await act(async () => {
			workHit?.click();
		});
		await until(() => host.textContent?.includes("Full delegation reply") === true, "recap expanded");
		const artifactBtn = host.querySelector<HTMLButtonElement>(".bm-activity-artifact");
		await act(async () => {
			artifactBtn?.click();
		});
		expect(openedFiles).toEqual(["docs/report.md"]);

		// Event-driven debounced reload
		const beforeCount = calls.filter(c => c.method === "bot.activity.list").length;
		await act(async () => {
			for (const listener of listeners) {
				listener({ kind: "global-event", seq: 1, payload: { type: "bots.activity" } } as StreamEvent);
			}
			await Bun.sleep(360);
		});
		const afterCount = calls.filter(c => c.method === "bot.activity.list").length;
		expect(afterCount).toBeGreaterThan(beforeCount);
	});

	test("BotManagePane renders the Activity tab and honors tabRequest", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.activity.list") return { running: [], items: [] };
				if (method === "localAgents.list") return [];
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const host = mount(
			<BotManagePane rpc={rpc} bot={{ id: "hagen", name: "Hagen" }} tabRequest={{ tab: "activity", nonce: 1 }} />,
		);
		await until(() => host.textContent?.includes("暂无符合条件的动态记录") === true, "activity empty state");
		expect(host.querySelector('[data-bot-activity="hagen"]') !== null).toBe(true);
	});
});
