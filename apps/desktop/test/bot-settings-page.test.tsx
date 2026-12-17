import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { type BotIdentity, OPTIONAL_BOT_FIELDS } from "@musepi/pi-coding-agent/bots/store";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import BotSettingsPage from "../src/plugins/bot-lane/bot-settings-page";

/**
 * Settings → Bot (dsbot Team > Bots parity): the section is a ROSTER plus the
 * shared manage pane. These contracts pin the parts the dsbot shape depends
 * on:
 *  - every bot is a roster row (face, name, tags, hint) and selecting one
 *    shows THAT bot's shared BotManagePane — the same surface the chat's
 *    right panel renders, never a second settings form;
 *  - the main bot's detail opens by default (the lane's own landing rule);
 *  - a bot deep link (the lane menu's pending row key on the settings
 *    content root) preselects that bot even when it is not the main bot;
 *  - 「打开会话」 starts the bot's conversation through the host opener;
 *  - the global-defaults rows only JUMP to the sections that own those
 *    settings (model / session-memory) — this page writes no global pref.
 */

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");
afterAll(() => setLocale(previousLocale));

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

async function mount(page: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(page));
	await flush();
	return container;
}

function fullIdentity(overrides: Partial<BotIdentity> = {}): BotIdentity {
	const identity: BotIdentity = { id: "marvin", name: "Marvin" };
	for (const field of OPTIONAL_BOT_FIELDS)
		(identity as Record<string, unknown>)[field] =
			field === "extraWorkspaces" ? ["value-extraWorkspaces"] : `value-${field}`;
	return { ...identity, ...overrides };
}

function rpcWith(
	list: unknown,
	created?: string[],
): {
	request(method: string, params?: unknown): Promise<unknown>;
	addEventListener(): () => void;
} {
	return {
		request: async (method: string) => {
			if (method === "bot.list") return list;
			if (method === "session.create") {
				created?.push("session-created");
				return { sessionId: "session-b" };
			}
			return { ok: true };
		},
		addEventListener: () => () => undefined,
	};
}

describe("BotSettingsPage (Settings → Bot)", () => {
	it("renders the roster and lands on the main bot's shared manage pane", async () => {
		const rpc = rpcWith([
			fullIdentity({ id: "a", name: "Alpha", activity: { text: "最新回复", working: false, updatedAt: 1 } }),
			fullIdentity({ id: "chief", name: "Chief", main: true }),
		]);
		const container = await mount(<BotSettingsPage rpc={rpc as never} onOpenSession={() => undefined} />);
		const rows = [...container.querySelectorAll<HTMLElement>("[data-bot-settings-row]")];
		expect(rows.map(row => row.dataset.botSettingsRow)).toEqual(["chief", "a"]);
		// Detail opens on the main bot without a click (lane landing parity).
		expect(container.querySelector("[data-bot-settings-open-chat]") !== null).toBe(true);
		expect(container.querySelector(".gui-bot-settings-detail-name")?.textContent).toBe("Chief");
		// Clicking a roster row swaps the detail to that bot's pane.
		const alpha = container.querySelector<HTMLElement>("[data-bot-settings-row='a']")!;
		await act(async () => alpha.click());
		await flush(4);
		expect(container.querySelector(".gui-bot-settings-detail-name")?.textContent).toBe("Alpha");
	});

	it("claims the bot deep link from the settings content root", async () => {
		const shell = document.createElement("div");
		shell.dataset.pendingSetting = "a";
		document.body.appendChild(shell);
		const rpc = rpcWith([
			fullIdentity({ id: "chief", name: "Chief", main: true }),
			fullIdentity({ id: "a", name: "Alpha" }),
		]);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		expect(container.querySelector(".gui-bot-settings-detail-name")?.textContent).toBe("Alpha");
	});

	it("opens the bot's conversation through the host opener", async () => {
		const created: string[] = [];
		const opened: string[] = [];
		const rpc = rpcWith([fullIdentity({ id: "b", name: "Bee" })], created);
		const container = await mount(<BotSettingsPage rpc={rpc as never} onOpenSession={id => opened.push(id)} />);
		await flush(4);
		const open = container.querySelector<HTMLElement>("[data-bot-settings-open-chat]")!;
		await act(async () => open.click());
		await flush(4);
		expect(created).toEqual(["session-created"]);
		expect(opened).toEqual(["session-b"]);
	});

	it("global rows only jump sections, writing no pref of their own", async () => {
		const rpc = rpcWith([fullIdentity({ id: "b", name: "Bee" })]);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		const seen: string[] = [];
		const onOpen = (e: Event): void => {
			seen.push(String((e as CustomEvent).detail ?? ""));
		};
		window.addEventListener("musepi-gui-open-settings-section", onOpen);
		try {
			const modelJump = container.querySelector<HTMLElement>("[data-bot-settings-global='model']")!;
			await act(async () => modelJump.click());
			const memoryJump = container.querySelector<HTMLElement>("[data-bot-settings-global='session-memory']")!;
			await act(async () => memoryJump.click());
			await flush(2);
		} finally {
			window.removeEventListener("musepi-gui-open-settings-section", onOpen);
		}
		expect(seen).toEqual(["model", "session-memory"]);
		expect(container.querySelector("[data-bot-settings-global='model']")?.textContent).toContain(
			t("settings.modelSettings"),
		);
	});

	it("shows the empty hint when the team has no bots", async () => {
		const rpc = rpcWith([]);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		expect(container.querySelectorAll("[data-bot-settings-row]").length).toBe(0);
		expect(container.textContent).toContain(t("settings.botsEmptyHint"));
	});
});
