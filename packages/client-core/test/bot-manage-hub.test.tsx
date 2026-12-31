import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { agents as enAgents } from "../../client/locale/src/client/en-US/agents.js";
import { agents as zhAgents } from "../../client/locale/src/client/zh-CN/agents.js";
import { BOT_HUB_TABS, BotManageSheet, groupActivityByDay } from "../src/components/bot-manage/BotManageSheet";
import { MobileAgentIsland } from "../src/components/shell/MobileAgentIsland";
import { setLocale, t } from "../src/i18n/index.js";
import { resetBackLayers } from "../src/lib/back-stack";
import type { PeerSnapshot, SessionClient } from "../src/lib/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	resetBackLayers();
	setLocale("en-US");
	document.body.innerHTML = "";
});

const BOT = {
	id: "muse-helper",
	name: "Muse",
	color: "#3f8f5a",
	model: "mock/alpha",
	preset: "helpful",
	workspace: "/tmp/muse-workspace",
	extraWorkspaces: ["/tmp/muse-extra"],
};

type RecordedRpc = { method: string; params?: Record<string, unknown> };

function makeClient(
	calls: RecordedRpc[],
	overrides: Record<string, (params?: Record<string, unknown>) => unknown> = {},
	snapOverrides: Record<string, unknown> = {},
): SessionClient {
	const snap = {
		phase: "live",
		endedReason: null,
		header: { id: "s-bot" },
		entries: [],
		state: null,
		agents: [],
		progress: new Map(),
		lifecycle: new Map(),
		stream: null,
		streamDone: false,
		activeTools: new Map(),
		working: false,
		compacting: false,
		roundDurations: new Map(),
		readOnly: false,
		workspace: null,
		focusedSessionId: "s-bot",
		uiRequest: null,
		uiRequestPending: false,
		approvalRequest: null,
		...snapOverrides,
	} as unknown as PeerSnapshot;

	return {
		getSnapshot: () => snap,
		subscribe: () => () => {},
		rpc: async (method: string, params?: Record<string, unknown>) => {
			calls.push({ method, params });
			if (overrides[method]) return overrides[method](params);
			if (method === "bot.list") return [BOT];
			if (method === "cron.list")
				return {
					tasks: [
						{ id: "r1", name: "Morning digest", enabled: true, botId: BOT.id },
						{ id: "r2", name: "PR watch", enabled: true, botId: BOT.id },
					],
				};
			if (method === "bot.activity.list") return { running: [], items: [] };
			if (method === "memory.workspace") return { supported: true, files: [] };
			if (method === "notes.list") return { notes: [] };
			if (method === "bot.persona") return { identity: "", soul: "", user: "" };
			if (method === "bot.grants") return { dirs: ["/tmp/allowed-dir"] };
			if (method === "approval.audit") return { entries: [] };
			if (method === "channels.list") return [];
			if (method === "connectors.list")
				return {
					servers: [
						{ name: "connector:github", connectorId: "github", status: "connected", offForBots: [] },
						{
							name: "connector:google-drive",
							connectorId: "google-drive",
							status: "disconnected",
							authRequired: true,
							offForBots: [],
						},
					],
					selected: null,
				};
			if (method === "group.list") return [];
			return {};
		},
	} as unknown as SessionClient;
}

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

describe("BotManageSheet 5-icon Bot Hub", () => {
	it("renders hero, online status, and switches across all 5 icon tabs including keyboard arrows", async () => {
		const calls: RecordedRpc[] = [];
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<BotManageSheet client={makeClient(calls)} bot={BOT} open online onClose={() => {}} />);
			});
			await flush();

			const hero = document.querySelector("[data-bot-hub-hero]");
			expect(hero !== null).toBe(true);
			expect(hero?.textContent).toContain("Muse");
			expect(document.querySelector("[data-bot-hub-status='online']") !== null).toBe(true);

			const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-bot-hub-tab]"));
			expect(tabButtons.map(b => b.dataset.botHubTab)).toEqual([...BOT_HUB_TABS]);

			// Default active tab is `tasks`.
			expect(tabButtons[0]?.getAttribute("aria-selected")).toBe("true");
			expect(document.querySelector<HTMLElement>("[data-bot-hub-panel='tasks']")?.hidden).toBe(false);
			expect(document.querySelector<HTMLElement>("[data-bot-hub-panel='permissions']")?.hidden).toBe(true);

			// Click Permissions tab → updates aria-selected and panel visibility, loads grants/audit.
			await act(async () => {
				tabButtons[1]?.click();
			});
			await flush();
			expect(tabButtons[1]?.getAttribute("aria-selected")).toBe("true");
			expect(document.querySelector<HTMLElement>("[data-bot-hub-panel='tasks']")?.hidden).toBe(true);
			expect(document.querySelector<HTMLElement>("[data-bot-hub-panel='permissions']")?.hidden).toBe(false);
			expect(calls.some(c => c.method === "bot.grants")).toBe(true);

			// ArrowRight moves from permissions → workspace.
			await act(async () => {
				tabButtons[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
			});
			await flush();
			expect(document.querySelector<HTMLElement>("[data-bot-hub-panel='workspace']")?.hidden).toBe(false);

			// Click Connectors tab → fetches channels & connectors and allows toggling per-bot switch.
			await act(async () => {
				tabButtons[4]?.click();
			});
			await flush();
			expect(document.querySelector<HTMLElement>("[data-bot-hub-panel='connectors']")?.hidden).toBe(false);
			expect(calls.some(c => c.method === "channels.list")).toBe(true);
			expect(calls.some(c => c.method === "connectors.list")).toBe(true);

			const authBadge = document.querySelector("[data-bot-hub-panel='connectors'] [data-bot-connector-auth]");
			expect(authBadge !== null).toBe(true);
			expect(authBadge?.textContent).toBe(t("marketplace.pluginAuthUnauthenticated"));

			const connSwitch = document.querySelector<HTMLButtonElement>(
				"[data-bot-hub-panel='connectors'] button[role='switch']",
			);
			expect(connSwitch !== null).toBe(true);
			await act(async () => {
				connSwitch?.click();
			});
			await flush();
			expect(calls.find(c => c.method === "connectors.setBotOff")?.params).toMatchObject({
				botId: BOT.id,
				connectorId: "github",
				off: true,
			});
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("toggles collapsible scheduled tasks header and displays day-grouped activity history", async () => {
		const now = new Date(2026, 11, 25, 14, 0, 0).getTime();
		const yesterday = new Date(2026, 11, 24, 12, 20, 0).getTime();
		const older = new Date(2026, 11, 20, 9, 15, 0).getTime();

		const grouped = groupActivityByDay(
			[
				{
					id: "routine:1",
					botId: BOT.id,
					kind: "routine",
					status: "completed",
					title: "Morning digest",
					summary: "Published summary",
					timestamp: yesterday,
				},
				{
					id: "turn:2",
					botId: BOT.id,
					kind: "turn",
					status: "completed",
					title: "Check avatar",
					summary: "Verified custom avatar",
					timestamp: older,
				},
			],
			now,
			"en-US",
		);
		expect(grouped.length).toBe(2);
		expect(grouped[0]?.label).toBe(t("agents.botActivityYesterday"));

		const calls: RecordedRpc[] = [];
		const client = makeClient(calls, {
			"bot.activity.list": () => ({
				running: [],
				items: [
					{
						id: "routine:1",
						botId: BOT.id,
						kind: "routine",
						status: "completed",
						title: "Daily digest",
						summary: "Checked open PRs and main branch",
						timestamp: Date.now() - 86_400_000,
					},
				],
			}),
		});

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<BotManageSheet client={client} bot={BOT} open onClose={() => {}} />);
			});
			await flush();

			const toggle = document.querySelector<HTMLButtonElement>("[data-bot-hub-routines-toggle]");
			expect(toggle !== null).toBe(true);
			expect(toggle?.getAttribute("aria-expanded")).toBe("false");
			expect(toggle?.textContent).toContain(t("agents.botHubScheduledCount", { count: 2 }));
			expect(document.querySelector("[data-bot-hub-routines-body]") === null).toBe(true);

			// Activity row renders under Yesterday group even while routines header is collapsed.
			const activityRow = document.querySelector("[data-activity-id='routine:1']");
			expect(activityRow !== null).toBe(true);
			expect(activityRow?.textContent).toContain("Daily digest");

			// Expand scheduled tasks summary → renders inline RoutineList.
			await act(async () => {
				toggle?.click();
			});
			await flush();
			expect(toggle?.getAttribute("aria-expanded")).toBe("true");
			expect(document.querySelector("[data-bot-hub-routines-body]") !== null).toBe(true);
			expect(document.querySelector("[data-routine-id='r1']") !== null).toBe(true);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("persists permission and desktop-control changes via bot.upsert over fresh bot.list", async () => {
		const calls: RecordedRpc[] = [];
		let savedBot: unknown = null;
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<BotManageSheet
						client={makeClient(calls)}
						bot={BOT}
						open
						initialTab="permissions"
						onSaved={next => {
							savedBot = next;
						}}
						onClose={() => {}}
					/>,
				);
			});
			await flush();

			const writeOpt = document.querySelector<HTMLButtonElement>("[data-bot-permission-option='write']");
			expect(writeOpt !== null).toBe(true);
			await act(async () => {
				writeOpt?.click();
			});
			await flush();

			const upsert = calls.find(c => c.method === "bot.upsert");
			expect(upsert?.params).toMatchObject({ id: BOT.id, permission: "write", workspace: BOT.workspace });
			expect(savedBot).toMatchObject({ id: BOT.id, permission: "write" });
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

describe("MobileAgentIsland bot avatar-island mode", () => {
	it("opens Bot Hub directly on avatar tap and keeps active pods accessible", async () => {
		let opened = 0;
		const calls: RecordedRpc[] = [];
		const client = makeClient(calls, {}, { approvalRequest: { tool: "bash", prompt: "Allow command?" } });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<MobileAgentIsland
						client={client}
						sessionId="s-bot"
						sessionTitle="Muse"
						bot={{ id: BOT.id, name: BOT.name, color: BOT.color, online: true }}
						onOpenBotManage={() => {
							opened += 1;
						}}
					/>,
				);
			});
			await flush(2);

			const trigger = host.querySelector<HTMLButtonElement>("[data-bot-island-trigger]");
			expect(trigger !== null).toBe(true);
			expect(host.querySelector("[data-bot-online='true']") !== null).toBe(true);

			await act(async () => {
				trigger?.click();
			});
			expect(opened).toBe(1);
			// Tapping avatar opened Bot Hub directly rather than expanding pod deck.
			expect(host.querySelector(".sh-mobile-island-deckwrap") === null).toBe(true);

			// Active approval pod remains reachable through the trailing pod button.
			const podsBtn = host.querySelector<HTMLButtonElement>("[data-bot-island-pods]");
			expect(podsBtn !== null).toBe(true);
			await act(async () => {
				podsBtn?.click();
			});
			expect(host.querySelector(".sh-mobile-island-deckwrap") !== null).toBe(true);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});
});

describe("Bot Hub locale parity", () => {
	it("keeps exact en-US / zh-CN key parity for all botHub keys", () => {
		const zhKeys = Object.keys(zhAgents)
			.filter(k => k.startsWith("agents.botHub"))
			.sort();
		const enKeys = Object.keys(enAgents)
			.filter(k => k.startsWith("agents.botHub"))
			.sort();
		expect(zhKeys.length).toBeGreaterThan(15);
		expect(enKeys).toEqual(zhKeys);

		setLocale("zh-CN");
		expect(t("agents.botHubOnline")).toBe("在线");
		expect(t("agents.botHubScheduledCount", { count: 2 })).toBe("2 项预定任务");

		setLocale("en-US");
		expect(t("agents.botHubOnline")).toBe("Online");
		expect(t("agents.botHubScheduledCount", { count: 2 })).toBe("2 scheduled tasks");
	});
});
