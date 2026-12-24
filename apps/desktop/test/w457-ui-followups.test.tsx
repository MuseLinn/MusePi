import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { BotLaneLanding } from "@musepi/client-ui-agents/src/client/BotLaneLanding";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import BotLanePanel from "../src/plugins/bot-lane/panel";

/**
 * W457 follow-ups:
 *  - bot hero: explicit hover-edit button, no redundant title/header button,
 *    look editor reacheable from the pencil;
 *  - bot manage settings page hides the identity hero + details/library tabs,
 *    returns them on back, and uses shared settings controls (gui-input,
 *    GuiSelect, Segmented, Switch) except the workspace field owned by W458;
 *  - computer page lists only the non-duplicated browser/files entries and
 *    keeps data reachable inside the full window tabs;
 *  - bot lane landing drops the non-customisable avatar frame;
 *  - pinned tiles show a role capsule under the name and no redundant native
 *    title tooltip on tiles/rows; list/right-panel titles are gone;
 *  - styling contracts: 16px `.bm-row-go`, zero inline padding on the
 *    `.gui-bot-manage` root (kills the 12px horizontal overflow by layout,
 *    not overflow:hidden).
 */

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

async function until(probe: () => boolean, label: string, ticks = 120): Promise<void> {
	for (let index = 0; index < ticks; index++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
}

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return container;
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

const bot = {
	id: "hagen",
	name: "Hagen",
	title: "主理人",
	avatar: "punk:notes",
	color: "#4f7cff",
	model: "mock/alpha",
	preset: "work",
	workspace: "/tmp/hagen",
	main: true,
};

function makeRpc(calls: Array<{ method: string; params: unknown }> = []) {
	return {
		request: async (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "bot.get") return { ...bot };
			if (method === "bot.upsert") return { ...bot, ...(params as object) };
			if (method === "models.listAvailable")
				return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
			if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
			if (method === "bot.persona") return { identity: "", soul: "", user: "" };
			if (method === "cron.list") return { tasks: [], runs: [] };
			if (method === "memory.workspace") return { supported: true, files: [] };
			if (method === "notes.list") return { notes: [] };
			if (method === "computer.capabilities")
				return { capture: true, ax: true, input: true, screen: { width: 1440, height: 900 } };
			if (method === "session.modes") return { computerEnabled: true };
			return { ok: true };
		},
	} as never;
}

describe("W457 bot manage pane", () => {
	it("replaces the button-header look editor with a hover pencil button and removes redundant titles", async () => {
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={makeRpc()} bot={bot} />
			</PromptProvider>,
		);
		await until(() => container.querySelector(".gui-bot-manage-head") !== null, "hero");
		const head = container.querySelector<HTMLElement>(".gui-bot-manage-head")!;
		expect(head.getAttribute("role")).toBeNull();
		expect(head.getAttribute("title")).toBeNull();
		expect(head.getAttribute("aria-label")).toBeNull();
		expect(container.querySelector("[data-bot-manage-name]")?.hasAttribute("title") ?? true).toBe(false);
		expect(container.querySelector("[data-bot-manage-title]")?.hasAttribute("title") ?? true).toBe(false);
		const edit = head.querySelector<HTMLButtonElement>("[data-bot-look-edit]")!;
		expect(edit).toBeTruthy();
		expect(edit.getAttribute("aria-label")).toBe(t("agents.botsLookEdit"));
		expect(edit.getAttribute("aria-expanded")).toBe("false");
		await act(async () => edit.click());
		await until(() => edit.getAttribute("aria-expanded") === "true", "look editor opens from pencil");
		expect(
			document.querySelector(".gui-bot-look-pop") !== null || edit.getAttribute("aria-expanded") === "true",
		).toBe(true);
	});

	it("edits name/title in a sizer-backed input that takes the view text's own box", async () => {
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={makeRpc()} bot={bot} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-manage-name]") !== null, "name");
		await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-name]")?.click());
		await until(() => container.querySelector("[data-bot-manage-name-input]") !== null, "name input");
		const field = container.querySelector<HTMLElement>(".bm-inline-field--name")!;
		expect(field.querySelector(".bm-inline-sizer")?.textContent).toBe("Hagen");
		const input = field.querySelector<HTMLInputElement>("[data-bot-manage-name-input]")!;
		expect(input.classList.contains("bm-inline-input")).toBe(true);
		expect(input.classList.contains("bm-input")).toBe(false);
		await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
		await flush();
		await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-title]")?.click());
		await until(() => container.querySelector("[data-bot-manage-title-input]") !== null, "title input");
		const titleField = container.querySelector<HTMLElement>(".bm-inline-field--title")!;
		expect(titleField.querySelector(".bm-inline-sizer")?.textContent).toBe("主理人");
		expect(titleField.querySelector("input")?.classList.contains("bm-inline-input")).toBe(true);
	});

	it("hides the hero and details/library tabs on a pushed page and restores them on back", async () => {
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={makeRpc()} bot={bot} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-manage-settings-open]") !== null, "settings gear");
		expect(container.querySelectorAll(".gui-bot-manage-head").length).toBe(1);
		expect(container.querySelectorAll(".gui-bot-manage-tabs").length).toBe(1);
		await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-settings-open]")?.click());
		await until(() => container.querySelector('[data-bot-manage-page="settings"]') !== null, "settings page");
		expect(container.querySelectorAll(".gui-bot-manage-head").length).toBe(0);
		expect(container.querySelectorAll(".gui-bot-manage-tabs").length).toBe(0);
		const back = container.querySelector<HTMLElement>("[data-bot-manage-back]");
		expect(back).toBeTruthy();
		expect(back?.textContent).toContain(t("agents.botsSettings"));
		await act(async () => back?.click());
		await until(() => container.querySelector(".gui-bot-manage-head") !== null, "hero returns");
		expect(container.querySelectorAll(".gui-bot-manage-tabs").length).toBe(1);
	});

	it("uses shared settings controls on the settings page and keeps W458's workspace picker", async () => {
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={makeRpc()} bot={bot} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-manage-settings-open]") !== null, "settings gear");
		await act(async () => container.querySelector<HTMLElement>("[data-bot-manage-settings-open]")?.click());
		await until(() => container.querySelector('[data-bot-manage-page="settings"]') !== null, "settings page");
		const page = container.querySelector<HTMLElement>('[data-bot-manage-page="settings"]')!;
		expect(page.querySelectorAll("select").length).toBe(0);
		expect(page.querySelectorAll("input[type='checkbox']").length).toBe(0);
		expect(page.querySelectorAll(".bm-input, .bm-textarea, .bm-select").length).toBe(0);
		expect(page.querySelector("[data-workspace-picker]") !== null).toBe(true);
		expect(page.querySelector("[data-bot-manage-look]") === null).toBe(true);
		expect(page.querySelectorAll(".gui-input").length).toBe(1);
		expect(page.querySelectorAll(".gui-select-trigger").length).toBe(1);
		expect(page.querySelectorAll(".gui-toggle").length).toBe(2);
		expect(page.querySelectorAll(".gui-toggle[role='switch']").length).toBe(2);
		expect(page.querySelectorAll(".gui-seg").length).toBe(1);
		expect(page.querySelector("[data-bot-code-mode] .gui-select-trigger") !== null).toBe(true);
		expect(page.querySelectorAll(".gui-input.gui-textarea").length).toBe(1);
		// The placement switches keep their writes: pressing pinned flips it.
		const calls: Array<{ method: string; params: unknown }> = [];
		const container2 = await mount(
			<PromptProvider>
				<BotManagePane rpc={makeRpc(calls)} bot={bot} />
			</PromptProvider>,
		);
		await until(() => container2.querySelector("[data-bot-manage-settings-open]") !== null, "settings gear 2");
		await act(async () => container2.querySelector<HTMLElement>("[data-bot-manage-settings-open]")?.click());
		await until(() => container2.querySelector("[data-bot-placement='pinned']") !== null, "pinned switch");
		const pinned = container2.querySelector<HTMLButtonElement>("[data-bot-placement='pinned']")!;
		await act(async () => pinned.click());
		await flush(8);
		// The placement switches keep their writes: the fixture is not pinned,
		// so pressing the switch asks the daemon to pin it.
		const flag = calls.find(call => call.method === "bot.flags");
		expect(flag?.params).toMatchObject({ id: "hagen", pinned: true });
	});

	it("lists only browser and files entries; data stays reachable through the full window tabs", async () => {
		const container = await mount(
			<PromptProvider>
				<BotManagePane rpc={makeRpc()} bot={bot} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-computer-open-entry]") !== null, "computer entry");
		await act(async () => container.querySelector<HTMLElement>("[data-bot-computer-open-entry]")?.click());
		await until(() => container.querySelector("[data-computer-entry]") !== null, "computer entries");
		expect(
			[...container.querySelectorAll<HTMLElement>("[data-computer-entry]")].map(entry =>
				entry.getAttribute("data-computer-entry"),
			),
		).toEqual(["browser", "files"]);
		expect(container.querySelector('[data-computer-entry="data"]') === null).toBe(true);
		// Preview/status/capabilities stay on the page.
		expect(container.querySelector('[data-computer-section="preview"]')).toBeTruthy();
		expect(container.querySelectorAll(".bm-cap-row").length).toBe(3);
		// Open the files entry → full window with the data tab still present.
		await act(async () => container.querySelector<HTMLElement>('[data-computer-entry="files"]')?.click());
		await until(() => container.querySelector("[data-computer-window]") !== null, "computer window");
		const tabs = [...container.querySelectorAll<HTMLElement>(".cw-tab")].map(tab => tab.textContent?.trim());
		expect(tabs.length).toBe(4);
		expect(tabs.some(label => label === t("tools.computerTabsData"))).toBe(true);
	});
});

describe("W457 bot lane landing & pinned tiles", () => {
	it("landing drops the decorative non-customisable bot avatar frame", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list")
					return [
						{ id: "kimi", name: "Kimi", title: "调研员", avatar: "orbs", color: "#2563eb", main: true },
						{ id: "nova", name: "Nova", title: "画师", avatar: "punk:notes", color: "#c44e9a" },
					];
				return {};
			},
		} as never;
		const container = await mount(
			<PromptProvider>
				<BotLaneLanding rpc={rpc} onOpenBot={() => {}} />
			</PromptProvider>,
		);
		await until(() => container.querySelectorAll("[data-bot-landing-face]").length === 2, "real pickable bot faces");
		expect(container.querySelector(".gui-bot-firstrun-mark") === null).toBe(true);
		expect(container.querySelector(".gui-bot-firstrun > .gui-agent-avatar") === null).toBe(true);
		expect(container.querySelectorAll("[data-bot-landing-face]").length).toBe(2);
	});

	it("pinned tiles show the role capsule under the name; tiles/rows drop redundant title tooltips", async () => {
		const bots = [
			{
				id: "alice",
				name: "Alice",
				title: "主理人",
				avatar: "orbs",
				color: "#2563eb",
				main: true,
				pinned: true,
				currentSessionId: "session-alice",
				activity: { text: "在整理本周任务", working: false, updatedAt: 2 },
			},
			{
				id: "bob",
				name: "Bob",
				title: "调研员",
				avatar: "punk:notes",
				color: "#4f7cff",
				pinned: true,
				activity: { text: "在核对资料", working: false, updatedAt: 3 },
			},
			{
				id: "carol",
				name: "Carol",
				avatar: "orbs",
				color: "#c44e9a",
				pinned: true,
				activity: { text: "暂无活动", working: false, updatedAt: 1 },
			},
			{
				id: "dave",
				name: "Dave",
				title: "运营",
				avatar: "orbs",
				color: "#3f8f5a",
				activity: { text: "在跟进发布", working: false, updatedAt: 4 },
			},
		];
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return bots;
				if (method === "group.list") return [];
				if (method === "bot.sections") return [];
				if (method === "bot.sectionsSave") return [];
				return {};
			},
			addEventListener: () => () => {},
		} as never;
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc} sessionId="session-alice" />
			</PromptProvider>,
		);
		await until(() => container.querySelectorAll(".gui-bot-tile:not(.gui-bot-tile--ghost)").length === 3, "tiles");
		const tiles = [...container.querySelectorAll<HTMLElement>(".gui-bot-tile:not(.gui-bot-tile--ghost)")];
		expect(tiles.map(tile => tile.getAttribute("title"))).toEqual([null, null, null]);
		expect(tiles.map(tile => tile.querySelector("[data-bot-tile-role]")?.textContent?.trim() ?? null)).toEqual([
			"主理人",
			"调研员",
			null,
		]);
		// Role capsule sits below the name line in DOM order.
		const firstTile = tiles[0]!;
		expect(
			firstTile.querySelector(".gui-bot-tile-name")?.nextElementSibling?.getAttribute("data-bot-tile-role"),
		).toBe("");
		const rows = [...container.querySelectorAll<HTMLElement>(".gui-bot-row")];
		expect(rows.length).toBeGreaterThanOrEqual(1);
		expect(rows.every(row => row.getAttribute("title") === null)).toBe(true);
	});
});

describe("W457 source layout contracts", () => {
	const shellCss = readFileSync(
		new URL("../../../packages/client-core/src/components/shell/shell.css", import.meta.url),
		"utf8",
	);
	const sideCss = readFileSync(new URL("../src/styles/gui-side-panel.css", import.meta.url), "utf8");

	it("gives every `.bm-row-go` chevron a 16px slot (sprite/lucide parity)", () => {
		const block = shellCss.match(/\.bm-row-go\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(block).toContain("width: 16px");
		expect(block).toContain("height: 16px");
	});

	it("anchors the hero gear tooltip inside the panel instead of overflowing the scroller", () => {
		// The shared button[title] tooltip is a pseudo-element centered below
		// the icon; at the panel's right corner its layout box stuck 12px past
		// the scroll container (horizontal scrollbar). The gear's tooltip must
		// be right-anchored, and the fix must not be overflow-x:hidden.
		expect(sideCss).toContain(".gui-bot-manage .bm-head-gear[title]::after");
		expect(sideCss).toMatch(/\.bm-head-gear\[title\]::after\s*\{[^}]*right:\s*0\s*!important/);
		expect(sideCss).not.toMatch(/\.gui-bot-manage\s*\{[^}]*overflow-x:\s*hidden/);
	});
});
