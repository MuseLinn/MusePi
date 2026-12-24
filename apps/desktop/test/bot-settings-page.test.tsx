import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import BotSettingsPage from "../src/plugins/bot-lane/bot-settings-page";
import type { BotRow, BotSectionRow } from "../src/plugins/bot-lane/panel";
import { setFieldValue } from "./input-driver";

/**
 * Settings → Bot management (the team page). These contracts pin the team IA:
 *  - ONE roster source feeds the main-bot chips, the 「全部 Bot · N」 count,
 *    group counts and both views; hidden members are still listed;
 *  - main chips carry the crown + check, and a non-main member can be promoted
 *    from its detail or through the shared replace-main picker;
 *  - the grouped list and the group map show named sections in order, an empty
 *    section's own note, and the explicit 未分组 tail;
 *  - picking a member (row, card, chip) opens the shared BotManagePane with no
 *    second hero/tabs, while the detail bar carries back / set main / open
 *    conversation / more actions (pin, hide, move group, delete);
 *  - create uses the shared draft dialog and refreshes the roster;
 *  - bots.changed refreshes the roster; loading, error-with-retry and empty
 *    states are explicit.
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

async function mount(page: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(page));
	await flush();
	return container;
}

function bot(overrides: Partial<BotRow> & { id: string; name: string }): BotRow {
	return { ...overrides } as BotRow;
}

interface StubState {
	bots: BotRow[];
	sections: BotSectionRow[];
}

interface StubCalls {
	method: string;
	params: Record<string, unknown> | undefined;
}

function makeRpc(
	state: StubState,
	hooks: { failList?: () => boolean; failSections?: boolean; onList?: () => Promise<void> } = {},
) {
	const calls: StubCalls[] = [];
	let changeListener: ((event: { payload?: unknown }) => void) | null = null;
	let listReads = 0;
	let sectionCounter = 0;
	const cloneSections = (): BotSectionRow[] =>
		state.sections.map(section => ({ ...section, botIds: [...section.botIds] }));

	const request = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
		calls.push({ method, params });
		switch (method) {
			case "bot.list": {
				listReads += 1;
				if (hooks.onList) await hooks.onList();
				if (hooks.failList?.()) throw new Error("daemon offline");
				return state.bots.map(row => ({ ...row }));
			}
			case "bot.sections": {
				if (hooks.failSections) throw new Error("no sections route");
				return cloneSections();
			}
			case "bot.sectionsSave": {
				const incoming = (params?.sections as BotSectionRow[] | undefined) ?? [];
				state.sections = incoming.map(section => ({
					...section,
					id: section.id || `section-${++sectionCounter}`,
					botIds: [...section.botIds],
				}));
				return cloneSections();
			}
			case "bot.flags": {
				const id = String(params?.id ?? "");
				const flags = params ?? {};
				for (const row of state.bots) {
					if (row.id === id) {
						if (typeof flags.pinned === "boolean") row.pinned = flags.pinned;
						if (typeof flags.hidden === "boolean") row.hidden = flags.hidden;
						if (typeof flags.main === "boolean") row.main = flags.main;
					} else if (flags.main === true) {
						row.main = false;
					}
				}
				return { ok: true };
			}
			case "bot.delete": {
				const id = String(params?.id ?? "");
				state.bots = state.bots.filter(row => row.id !== id);
				state.sections = state.sections.map(section => ({
					...section,
					botIds: section.botIds.filter(botId => botId !== id),
				}));
				return { ok: true };
			}
			case "bot.upsert": {
				const identity = params as unknown as BotRow;
				const index = state.bots.findIndex(row => row.id === identity.id);
				if (index >= 0) state.bots[index] = { ...state.bots[index], ...identity };
				else state.bots.push({ ...identity, activity: null });
				return identity;
			}
			case "bot.get": {
				return state.bots.find(row => row.id === params?.id) ?? null;
			}
			case "session.create":
				return { sessionId: `session-${String(params?.botId ?? "")}` };
			case "session.list":
				return [];
			case "bot.templates":
				return [];
			case "bot.persona":
				return { identity: "", soul: "", user: "" };
			case "cron.list":
				return [];
			case "memory.workspace":
				return { files: [], supported: true };
			case "models.listAvailable":
				return [];
			case "models.catalog":
				return [];
			case "presets.list":
				return { modes: [] };
			case "settings.get":
				return { modelRoles: {} };
			case "bot.avatarRead":
				return { dataUrl: null };
			case "bot.avatarLibraryList":
				return { entries: [], total: 0 };
			case "bot.mcpToken":
				return { token: null };
			case "bot.mcpEndpoint":
				return { url: null };
			case "bot.webhookSecret":
				return { secret: null };
			case "bot.webhookEndpoint":
				return { url: null };
			case "connectors.list":
				return { servers: [] };
			case "channels.list":
				return [
					{
						kind: "feishu",
						platform: "feishu",
						label: "主飞书",
						state: "connected",
						botId: "chief",
						config: { enabled: true },
					},
				];
			case "channels.plugins":
				return [];
			case "channels.pairing.list":
				return [];
			default:
				return {};
		}
	};

	return {
		rpc: {
			request,
			addEventListener: (listener: (event: { payload?: unknown }) => void) => {
				changeListener = listener;
				return () => {
					if (changeListener === listener) changeListener = null;
				};
			},
		},
		calls,
		listReads: () => listReads,
		emitBotsChanged: () => {
			changeListener?.({ payload: { type: "bots.changed" } });
		},
	};
}

function teamState(): StubState {
	return {
		bots: [
			bot({
				id: "chief",
				name: "Chief",
				title: "主理人",
				model: "openai/gpt-5.2",
				main: true,
				pinned: true,
			}),
			bot({
				id: "hagen",
				name: "Hagen",
				title: "统筹",
				model: "anthropic/claude-sonnet",
				description: "调研与规划",
			}),
			bot({
				id: "leo",
				name: "Leo",
				title: "研发",
				model: "mock/alpha",
				hidden: true,
				description: "写代码",
			}),
			bot({ id: "gina", name: "Gina" }),
		],
		sections: [
			{ id: "research", name: "研究", botIds: ["hagen"] },
			{ id: "ops", name: "运营", botIds: [] },
		],
	};
}

function rowIds(container: ParentNode): string[] {
	return [...container.querySelectorAll<HTMLElement>("[data-bot-team-row]")].map(row => row.dataset.botTeamRow ?? "");
}

async function setSearch(container: HTMLElement, value: string): Promise<void> {
	const input = container.querySelector<HTMLInputElement>(".gui-bot-team-search input")!;
	await act(async () => setFieldValue(input, value));
	await flush(3);
}

async function click(container: ParentNode, selector: string): Promise<void> {
	const node = container.querySelector<HTMLElement>(selector);
	if (!node) throw new Error(`missing click target: ${selector}`);
	await act(async () => node.click());
	await flush(4);
}

async function openBotDetail(container: HTMLElement, botId: string): Promise<void> {
	await click(container, `[data-bot-team-row='${botId}']`);
	await until(() => container.querySelector(`[data-bot-team-detail='${botId}']`) !== null, "detail to open");
}

async function openMenu(container: HTMLElement): Promise<void> {
	await click(container, "[data-bot-team-more]");
	await flush(3);
}

function menuItem(action: string): HTMLElement {
	const item = document.querySelector<HTMLElement>(`[data-bot-team-action='${action}']`);
	if (!item) throw new Error(`missing menu action: ${action}`);
	return item;
}

describe("BotSettingsPage (Settings → Bot team)", () => {
	it("renders the main chips, one all-bot count and the grouped roster from one roster", async () => {
		const state = teamState();
		const { rpc } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} onOpenSession={() => undefined} />);
		await until(() => container.querySelector("[data-bot-team-row]") !== null, "roster rows");

		// Every bot is a main-strip chip with a real avatar, and the count matches.
		const chips = [...container.querySelectorAll<HTMLElement>("[data-bot-team-chip]")];
		expect(chips.map(chip => chip.dataset.botTeamChip)).toEqual(["chief", "hagen", "leo", "gina"]);
		expect(
			chips.filter(chip => chip.classList.contains("gui-bot-team-chip--main")).map(chip => chip.dataset.botTeamChip),
		).toEqual(["chief"]);
		expect(container.querySelectorAll("[data-bot-team-chip] .gui-agent-avatar").length).toBe(4);
		expect(container.querySelector("[data-bot-team-count]")?.textContent).toBe(`${t("settings.botTeamAllBots")} · 4`);

		// Named sections keep their order (the empty one included), then 未分组.
		const groups = [...container.querySelectorAll<HTMLElement>("[data-bot-team-group]")];
		expect(groups.map(group => group.dataset.botTeamGroup)).toEqual(["research", "ops", "ungrouped"]);
		expect(groups.map(group => group.dataset.botTeamGroup)).not.toContain("__all");
		expect(groups.map(group => group.querySelector("[data-bot-team-group-count]")?.textContent?.trim())).toEqual([
			"1",
			"0",
			"3",
		]);
		expect(container.querySelector("[data-bot-team-empty-group='ops']")?.textContent).toContain(
			t("settings.botTeamEmptyGroup"),
		);

		// Every row carries a real avatar, role tag, model and summary; hidden is still listed and marked.
		expect(rowIds(container)).toEqual(["hagen", "chief", "leo", "gina"]);
		expect(container.querySelectorAll("[data-bot-team-row] .gui-agent-avatar").length).toBe(4);
		const hagen = container.querySelector<HTMLElement>("[data-bot-team-row='hagen']")!;
		expect(hagen.querySelector("[data-bot-team-role]")?.textContent).toBe("统筹");
		expect(hagen.querySelector("[data-bot-team-model]")?.textContent).toBe("claude-sonnet");
		expect(hagen.textContent).toContain("调研与规划");
		const leo = container.querySelector<HTMLElement>("[data-bot-team-row='leo']")!;
		expect(leo.textContent).toContain(t("settings.botTeamHiddenBadge"));
		expect(container.querySelector("[data-bot-team-group='ungrouped']")?.textContent).toContain(
			t("settings.botTeamUngrouped"),
		);
		// The overview is not the detail: no manage pane until a member is picked.
		expect(container.querySelector("[data-bot-manage]") === null).toBe(true);
	});

	it("filters the roster and groups by search, with explicit no-match copy", async () => {
		const state = teamState();
		const { rpc } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		await until(() => container.querySelector("[data-bot-team-row]") !== null, "roster rows");

		await setSearch(container, "调研");
		expect(rowIds(container)).toEqual(["hagen"]);
		expect(container.querySelector("[data-bot-team-count]")?.textContent).toBe(`${t("settings.botTeamAllBots")} · 1`);
		// Empty groups are noise while searching; only the hit's group remains.
		expect(
			[...container.querySelectorAll<HTMLElement>("[data-bot-team-group]")].map(g => g.dataset.botTeamGroup),
		).toEqual(["research"]);

		await setSearch(container, "zzz-no-such-bot");
		expect(rowIds(container)).toEqual([]);
		expect(container.querySelector("[data-bot-team-count]")?.textContent).toBe(`${t("settings.botTeamAllBots")} · 0`);
		expect(container.querySelector("[data-bot-team-nomatch]")?.textContent).toContain(t("settings.botsNoMatch"));
		// The main strip still lists the whole team.
		expect(container.querySelectorAll("[data-bot-team-chip]").length).toBe(4);

		await setSearch(container, "");
		expect(rowIds(container)).toEqual(["hagen", "chief", "leo", "gina"]);
		expect(container.querySelector("[data-bot-team-empty-group='ops']") !== null).toBe(true);
	});

	it("opens the shared manage pane with one hero/tabs and returns to the team", async () => {
		const state = teamState();
		const { rpc } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} onOpenSession={() => undefined} />);
		await until(() => container.querySelector("[data-bot-team-row]") !== null, "roster rows");

		await openBotDetail(container, "hagen");
		await until(() => container.querySelector("[data-bot-manage='hagen']") !== null, "manage pane");
		expect(container.querySelector("[data-bot-team-detail='hagen']") !== null).toBe(true);
		expect(container.querySelector("[data-bot-team-row]") === null).toBe(true);
		expect(container.querySelector("[data-bot-team-main]") === null).toBe(true);
		// The shared pane is the only hero/tabs on screen — no nested team hero.
		expect(container.querySelectorAll(".gui-bot-manage-head").length).toBe(1);
		expect(container.querySelectorAll(".gui-bot-manage-tabs").length).toBe(1);
		expect(container.querySelectorAll(".gui-agent-info-name").length).toBe(1);
		expect(container.querySelector(".gui-agent-info-name")?.textContent).toBe("Hagen");
		expect(container.querySelector("[data-bot-team-back]") !== null).toBe(true);
		expect(container.querySelector("[data-bot-settings-open-chat]") !== null).toBe(true);

		await click(container, "[data-bot-team-back]");
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster back");
		expect(container.querySelector("[data-bot-manage]") === null).toBe(true);

		// A main-strip chip is an entry to the same detail too.
		await click(container, "[data-bot-team-chip='gina']");
		await until(() => container.querySelector("[data-bot-team-detail='gina']") !== null, "chip detail");
	});

	it("claims the bot deep link from the settings content root", async () => {
		const shell = document.createElement("div");
		shell.dataset.pendingSetting = "hagen";
		document.body.appendChild(shell);
		const state = teamState();
		const { rpc } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		await until(() => container.querySelector("[data-bot-team-detail='hagen']") !== null, "deep-linked detail");
		expect(container.querySelector("[data-bot-team-row]") === null).toBe(true);
	});

	it("shows an explicit not-found detail for a deep link to a bot that does not exist", async () => {
		const shell = document.createElement("div");
		shell.dataset.pendingSetting = "ghost";
		document.body.appendChild(shell);
		const state = teamState();
		const { rpc } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		await until(() => container.querySelector("[data-bot-team-not-found]") !== null, "not-found state");
		expect(container.querySelector("[data-bot-team-not-found]")?.textContent).toContain(
			t("settings.botTeamNotFound"),
		);
		await click(container, "[data-bot-team-back]");
		await until(() => container.querySelector("[data-bot-team-row]") !== null, "team after not-found");
	});

	it("edits a member's name and role through the shared pane and shows the change in the roster", async () => {
		const state = teamState();
		const { rpc, calls } = makeRpc(state);
		const container = await mount(
			<PromptProvider>
				<BotSettingsPage rpc={rpc as never} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster rows");
		await openBotDetail(container, "hagen");
		await until(() => container.querySelector("[data-bot-manage-name]") !== null, "pane name");

		await click(container, "[data-bot-manage-name]");
		await until(() => container.querySelector("[data-bot-manage-name-input]") !== null, "name input");
		const nameInput = container.querySelector<HTMLInputElement>("[data-bot-manage-name-input]")!;
		await act(async () => setFieldValue(nameInput, "Hagen·新"));
		await act(async () => {
			nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		await until(
			() => calls.some(call => call.method === "bot.upsert" && call.params?.name === "Hagen·新"),
			"name upsert",
		);

		await click(container, "[data-bot-manage-title]");
		await until(() => container.querySelector("[data-bot-manage-title-input]") !== null, "title input");
		const titleInput = container.querySelector<HTMLInputElement>("[data-bot-manage-title-input]")!;
		await act(async () => setFieldValue(titleInput, "负责人"));
		await act(async () => {
			titleInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		await until(
			() => calls.some(call => call.method === "bot.upsert" && call.params?.title === "负责人"),
			"title upsert",
		);

		await click(container, "[data-bot-team-back]");
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster back");
		const row = container.querySelector<HTMLElement>("[data-bot-team-row='hagen']")!;
		expect(row.textContent).toContain("Hagen·新");
		expect(row.querySelector("[data-bot-team-role]")?.textContent).toBe("负责人");
		// The role tag in the chip's aria label came from the same roster row.
		expect(container.querySelector("[data-bot-team-chip='hagen']")?.textContent).toContain("Hagen·新");
	});

	it("opens the bot's conversation through the host opener", async () => {
		const opened: string[] = [];
		const state = teamState();
		const { rpc, calls } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} onOpenSession={id => opened.push(id)} />);
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster rows");
		await openBotDetail(container, "hagen");
		await until(() => container.querySelector("[data-bot-settings-open-chat]") !== null, "open chat");
		await click(container, "[data-bot-settings-open-chat]");
		await flush(6);
		expect(calls.filter(call => call.method === "session.create")).toEqual([
			{ method: "session.create", params: { botId: "hagen" } },
		]);
		expect(opened).toEqual(["session-hagen"]);
	});

	it("creates a bot through the shared draft dialog, refreshes the roster and opens its detail", async () => {
		const state = teamState();
		const { rpc, calls, listReads } = makeRpc(state);
		const container = await mount(
			<PromptProvider>
				<BotSettingsPage rpc={rpc as never} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-team-new]") !== null, "new bot button");
		const readsBefore = listReads();
		await click(container, "[data-bot-team-new]");
		await until(() => document.querySelector(".gui-bot-settings") !== null, "create dialog");

		const nameInput = document.querySelector<HTMLInputElement>(".gui-bot-settings-name-input")!;
		await act(async () => setFieldValue(nameInput, "Nova"));
		await flush(3);
		const commit = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings .gui-btn-primary")].find(
			button => (button as HTMLButtonElement).disabled === false,
		);
		expect(commit !== undefined).toBe(true);
		await act(async () => commit!.click());
		await flush(10);

		const upsert = calls.find(call => call.method === "bot.upsert" && call.params?.name === "Nova");
		expect(upsert !== undefined).toBe(true);
		const createdId = String(upsert?.params?.id ?? "");
		expect(createdId.length > 0).toBe(true);
		expect(state.bots.some(row => row.name === "Nova")).toBe(true);
		// The dialog closed and the new member's detail is open; going back shows it in the same roster.
		await until(
			() => container.querySelector(`[data-bot-team-detail='${createdId}']`) !== null,
			"created bot detail",
		);
		expect(listReads()).toBeGreaterThan(readsBefore);
		await click(container, "[data-bot-team-back]");
		await until(() => container.querySelector(`[data-bot-team-row='${createdId}']`) !== null, "created bot row");
		expect(container.querySelector("[data-bot-team-count]")?.textContent).toBe(`${t("settings.botTeamAllBots")} · 5`);
		expect(container.querySelectorAll("[data-bot-team-chip]").length).toBe(5);
	});

	it("switches to the team map with group lanes, an empty lane and clickable cards", async () => {
		const state = teamState();
		const { rpc } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		await until(() => container.querySelector("[data-bot-team-row]") !== null, "roster rows");

		const mapItem = [...container.querySelectorAll<HTMLElement>(".gui-bot-team-view-toggle .gui-seg-item")].find(
			node => node.textContent?.trim() === t("settings.botTeamViewMap"),
		);
		expect(mapItem !== undefined).toBe(true);
		await act(async () => mapItem!.click());
		await until(() => container.querySelector("[data-bot-team-map]") !== null, "team map");
		expect(container.querySelector("[data-bot-team-list]") === null).toBe(true);

		const lanes = [...container.querySelectorAll<HTMLElement>("[data-bot-team-lane]")];
		expect(lanes.map(lane => lane.dataset.botTeamLane)).toEqual(["research", "ops", "ungrouped"]);
		expect(
			container.querySelector("[data-bot-team-lane='ops'] [data-bot-team-empty-group='ops']")?.textContent,
		).toContain(t("settings.botTeamEmptyGroup"));
		const cards = [...container.querySelectorAll<HTMLElement>("[data-bot-team-card]")];
		expect(cards.map(card => card.dataset.botTeamCard)).toEqual(["hagen", "chief", "leo", "gina"]);
		expect(container.querySelectorAll("[data-bot-team-card] .gui-agent-avatar").length).toBe(4);
		const hagenCard = container.querySelector<HTMLElement>("[data-bot-team-card='hagen']")!;
		expect(hagenCard.querySelector("[data-bot-team-role]")?.textContent).toBe("统筹");
		expect(hagenCard.querySelector("[data-bot-team-model]")?.textContent).toBe("claude-sonnet");
		expect(hagenCard.textContent).toContain("调研与规划");
		expect(container.querySelector("[data-bot-team-card='chief']")?.textContent).toContain(t("agents.botsMain"));
		expect(container.querySelector("[data-bot-team-card='leo']")?.textContent).toContain(
			t("settings.botTeamHiddenBadge"),
		);

		await click(container, "[data-bot-team-card='hagen']");
		await until(() => container.querySelector("[data-bot-team-detail='hagen']") !== null, "card detail");
		await click(container, "[data-bot-team-back]");
		await until(() => container.querySelector("[data-bot-team-map]") !== null, "map back");
	});

	it("sets a non-main member as main from its detail and updates chips/list from the daemon answer", async () => {
		const state = teamState();
		const { rpc, calls } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster rows");
		await openBotDetail(container, "hagen");
		await until(() => container.querySelector("[data-bot-team-set-main]") !== null, "set main button");
		await click(container, "[data-bot-team-set-main]");
		await until(
			() =>
				calls.some(
					call => call.method === "bot.flags" && call.params?.id === "hagen" && call.params?.main === true,
				),
			"main flag write",
		);
		await click(container, "[data-bot-team-back]");
		await until(() => container.querySelector("[data-bot-team-chip='hagen']") !== null, "chips back");
		expect(
			container.querySelector("[data-bot-team-chip='hagen']")?.classList.contains("gui-bot-team-chip--main"),
		).toBe(true);
		expect(
			container.querySelector("[data-bot-team-chip='chief']")?.classList.contains("gui-bot-team-chip--main"),
		).toBe(false);
		// The main badge moved with the role in the list as well.
		expect(container.querySelector("[data-bot-team-row='chief']")?.textContent ?? "").not.toContain(
			t("agents.botsMain"),
		);
	});

	it("replaces the main bot through the shared picker", async () => {
		const state = teamState();
		const { rpc, calls } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		await until(() => container.querySelector("[data-bot-team-change-main]") !== null, "change main button");
		await click(container, "[data-bot-team-change-main]");
		await until(() => document.querySelector("[data-replace-candidate='gina']") !== null, "replace-main picker");
		// The current main is not a candidate; every other member is.
		expect(document.querySelectorAll("[data-replace-candidate]").length).toBe(3);
		await act(async () => document.querySelector<HTMLElement>("[data-replace-candidate='gina']")!.click());
		await until(
			() =>
				calls.some(call => call.method === "bot.flags" && call.params?.id === "gina" && call.params?.main === true),
			"replace-main write",
		);
		await until(
			() =>
				container.querySelector("[data-bot-team-chip='gina']")?.classList.contains("gui-bot-team-chip--main") ===
				true,
			"gina main chip",
		);
	});

	it("moves a member to another group and shows the empty group once it leaves", async () => {
		const state = teamState();
		const { rpc, calls } = makeRpc(state);
		const container = await mount(
			<PromptProvider>
				<BotSettingsPage rpc={rpc as never} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster rows");
		await openBotDetail(container, "hagen");
		await openMenu(container);
		await act(async () => menuItem("section:ops").click());
		await flush(6);
		expect(calls.some(call => call.method === "bot.sectionsSave")).toBe(true);
		expect(state.sections.find(section => section.id === "ops")?.botIds).toEqual(["hagen"]);
		expect(state.sections.find(section => section.id === "research")?.botIds).toEqual([]);

		await click(container, "[data-bot-team-back]");
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster back");
		expect(
			container.querySelector("[data-bot-team-group='research'] [data-bot-team-empty-group='research']") !== null,
		).toBe(true);
		expect(container.querySelector("[data-bot-team-group='ops'] [data-bot-team-row='hagen']") !== null).toBe(true);
	});

	it("pins and hides a member from the detail menu; the main bot exposes neither hide nor delete", async () => {
		const state = teamState();
		const { rpc, calls } = makeRpc(state);
		const container = await mount(
			<PromptProvider>
				<BotSettingsPage rpc={rpc as never} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster rows");
		await openBotDetail(container, "hagen");
		await openMenu(container);
		await act(async () => menuItem("pin").click());
		await flush(6);
		expect(
			calls.some(call => call.method === "bot.flags" && call.params?.id === "hagen" && call.params?.pinned === true),
		).toBe(true);

		await openMenu(container);
		await act(async () => menuItem("hide").click());
		await flush(6);
		expect(
			calls.some(call => call.method === "bot.flags" && call.params?.id === "hagen" && call.params?.hidden === true),
		).toBe(true);
		await click(container, "[data-bot-team-back]");
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster back");
		const hagen = container.querySelector<HTMLElement>("[data-bot-team-row='hagen']")!;
		expect(hagen.textContent).toContain(t("settings.botTeamPinnedBadge"));
		expect(hagen.textContent).toContain(t("settings.botTeamHiddenBadge"));
		expect(hagen.classList.contains("gui-bot-team-row--dim")).toBe(true);

		// The main bot cannot be hidden or deleted; its menu omits both verbs.
		await openBotDetail(container, "chief");
		await openMenu(container);
		expect(document.querySelector("[data-bot-team-action='hide']") === null).toBe(true);
		expect(document.querySelector("[data-bot-team-action='delete']") === null).toBe(true);
		expect(document.querySelector("[data-bot-team-action='pin']") !== null).toBe(true);
	});

	it("deletes a member after the consequence confirmation and returns to the team", async () => {
		const state = teamState();
		const { rpc, calls } = makeRpc(state);
		const container = await mount(
			<PromptProvider>
				<BotSettingsPage rpc={rpc as never} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-team-row='hagen']") !== null, "roster rows");
		await openBotDetail(container, "hagen");
		await openMenu(container);
		await act(async () => menuItem("delete").click());
		await until(() => document.querySelector(".gui-dialog--confirm") !== null, "delete confirm");
		expect(document.querySelector(".gui-dialog--confirm")?.textContent).toContain(
			t("agents.botsDeleteConfirm", { name: "Hagen" }),
		);
		const confirm = document.querySelector<HTMLElement>(".gui-dialog--confirm .gui-btn-primary")!;
		await act(async () => confirm.click());
		// The confirm resolves after its 180ms closing beat, then the delete RPC lands.
		await until(() => calls.some(call => call.method === "bot.delete" && call.params?.id === "hagen"), "delete RPC");
		await until(() => container.querySelector("[data-bot-team-row='chief']") !== null, "team after delete");
		expect(container.querySelector("[data-bot-team-row='hagen']") === null).toBe(true);
		expect(container.querySelector("[data-bot-team-chip='hagen']") === null).toBe(true);
		expect(container.querySelector("[data-bot-team-count]")?.textContent).toBe(`${t("settings.botTeamAllBots")} · 3`);
		// The deleted member left its section, which now shows its empty note.
		expect(container.querySelector("[data-bot-team-empty-group='research']") !== null).toBe(true);
	});

	it("refreshes on bots.changed without waiting for the poll", async () => {
		const state = teamState();
		const { rpc, emitBotsChanged } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		await until(() => container.querySelector("[data-bot-team-row]") !== null, "roster rows");
		expect(container.querySelector("[data-bot-team-count]")?.textContent).toBe(`${t("settings.botTeamAllBots")} · 4`);

		state.bots.push(bot({ id: "nova", name: "Nova", title: "设计" }));
		await act(async () => emitBotsChanged());
		await until(() => container.querySelector("[data-bot-team-row='nova']") !== null, "changed roster row");
		expect(container.querySelector("[data-bot-team-count]")?.textContent).toBe(`${t("settings.botTeamAllBots")} · 5`);
		expect(container.querySelectorAll("[data-bot-team-chip]").length).toBe(5);
	});

	it("shows loading, error-with-retry and keeps rows when a later refresh fails", async () => {
		const state = teamState();
		let hold = true;
		let release: (() => void) | null = null;
		let fail = false;
		const { rpc, emitBotsChanged } = makeRpc(state, {
			failList: () => fail,
			onList: async () => {
				if (!hold) return;
				await new Promise<void>(resolve => {
					release = resolve;
				});
			},
		});
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		// The first read is still pending: the loading state names what is happening.
		expect(container.querySelector(".gui-bot-team-state--loading")?.textContent).toContain(
			t("settings.botTeamLoading"),
		);
		expect(container.querySelector("[data-bot-team-row]") === null).toBe(true);
		hold = false;
		await act(async () => release?.());
		await until(() => container.querySelector("[data-bot-team-row]") !== null, "roster after loading");

		// A failed refresh keeps the rows already shown and surfaces the retry alert.
		fail = true;
		await act(async () => emitBotsChanged());
		await until(() => container.querySelector("[data-bot-team-error]") !== null, "refresh error");
		expect(container.querySelectorAll("[data-bot-team-row]").length).toBe(4);
		expect(container.querySelector("[data-bot-team-retry]") !== null).toBe(true);

		fail = false;
		await click(container, "[data-bot-team-retry]");
		await until(() => container.querySelector("[data-bot-team-error]") === null, "error cleared by retry");
	});

	it("shows the empty state and opens the create dialog from it", async () => {
		const state: StubState = { bots: [], sections: [] };
		const { rpc } = makeRpc(state);
		const container = await mount(
			<PromptProvider>
				<BotSettingsPage rpc={rpc as never} />
			</PromptProvider>,
		);
		await until(() => container.querySelector("[data-bot-team-empty]") !== null, "empty state");
		expect(container.querySelector("[data-bot-team-empty]")?.textContent).toContain(t("settings.botsEmptyHint"));
		expect(container.querySelectorAll("[data-bot-team-row]").length).toBe(0);
		expect(container.querySelectorAll("[data-bot-team-chip]").length).toBe(0);
		await click(container, "[data-bot-team-new]");
		await until(() => document.querySelector(".gui-bot-settings") !== null, "create dialog from empty state");
		expect(document.querySelector<HTMLInputElement>(".gui-bot-settings-name-input")?.value).toBe("Bot");
	});

	it("switches to the IM channels overview tab and displays configured accounts", async () => {
		const state = teamState();
		const { rpc } = makeRpc(state);
		const container = await mount(<BotSettingsPage rpc={rpc as never} />);
		await until(() => container.querySelector("[data-bot-team-row]") !== null, "roster rows");

		const channelsTab = [...container.querySelectorAll<HTMLButtonElement>("[data-bot-team-view-toggle] button")].find(
			button => button.textContent?.includes(t("settings.botTeamViewChannels")),
		);
		expect(channelsTab !== undefined).toBe(true);
		await act(async () => channelsTab!.click());
		await until(() => container.querySelector("[data-bot-team-channels]") !== null, "channels tab container");
		await until(
			() => container.querySelector("[data-bot-team-channels]")?.textContent?.includes("主飞书") === true,
			"configured feishu account",
		);
	});
});
