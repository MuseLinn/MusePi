import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import BotLanePanel, {
	BOT_SECTIONS_COLLAPSED_KEY,
	readCollapsedSections,
	writeCollapsedSections,
} from "../src/plugins/bot-lane/panel";

/**
 * Bot-lane custom sections (#W450) — the user-facing half.
 *
 * The daemon has read/write `bot.sections` / `bot.sectionsSave` for a while,
 * but the panel never had a contract test: creating a section left it
 * invisible (empty sections were skipped), section headers could not fold,
 * and the bot menu only fanned a move row per section when sections already
 * existed — with none, there was no way to start one from a bot. These tests
 * pin the working user-side flow against an in-memory daemon stub:
 *  - existing/empty sections render in saved order, under their own title;
 *  - the bot menu's "Move to section" group lists sections checkably, moves a
 *    bot in/out, and persists through a reload of `bot.sections`;
 *  - "Move to new section…" prompts for a name, mints an id via the save
 *    answer, and writes nothing when the prompt is cancelled;
 *  - the head "+" creates an empty section that is actually visible;
 *  - section rename / reorder / delete round-trip and boundary moves hide;
 *  - folding a section hides its rows and survives a remount via localStorage;
 *  - a room row carries the current mark only when its session is open.
 */

type Section = { id: string; name: string; botIds: string[] };

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

async function click(element: HTMLElement): Promise<void> {
	await act(async () => element.click());
	await flush();
}

/**
 * happy-dom does not surface native input events to React's delegated
 * listener; drive the wired onChange through React props with the native
 * setter, the same way the sibling panel tests do.
 */
async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	if (!propsKey) throw new Error("input has no React props");
	const props = (input as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[propsKey];
	if (!props?.onChange) throw new Error("input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
	await act(async () => props.onChange!({ target: input }));
	await flush();
}

function cloneSections(list: readonly Section[]): Section[] {
	return list.map(section => ({ ...section, botIds: [...section.botIds] }));
}

/** In-memory daemon: mirrors bot.sections / bot.sectionsSave enough to test
 *  optimistic state, daemon-minted ids, first-section-wins membership, and
 *  the round-trip a remount reads back. */
function createDaemon(
	options: {
		bots?: Array<Record<string, unknown>>;
		groups?: Array<Record<string, unknown>>;
		sections?: Section[];
	} = {},
) {
	let sections = cloneSections(options.sections ?? []);
	let minted = 0;
	const saves: Section[][] = [];
	const bots = options.bots ?? [
		{ id: "alice", name: "Alice" },
		{ id: "bob", name: "Bob" },
	];
	const groups = options.groups ?? [];
	const rpc = {
		request: async (method: string, params: unknown) => {
			if (method === "bot.list") return bots;
			if (method === "group.list") return groups;
			if (method === "bot.sections") return cloneSections(sections);
			if (method === "bot.sectionsSave") {
				const raw = ((params as { sections?: Section[] }).sections ?? []).map(section => ({
					id: section.id,
					name: section.name,
					botIds: [...section.botIds],
				}));
				saves.push(raw);
				const taken = new Set<string>();
				const claimed = new Set<string>();
				const next: Section[] = [];
				for (const row of raw) {
					let id = row.id.trim();
					if (!id) {
						let candidate = "";
						do {
							minted += 1;
							candidate = `section-${minted}`;
						} while (taken.has(candidate));
						id = candidate;
					}
					if (taken.has(id)) continue;
					taken.add(id);
					const botIds: string[] = [];
					for (const botId of row.botIds) {
						if (claimed.has(botId)) continue;
						claimed.add(botId);
						botIds.push(botId);
					}
					next.push({ id, name: row.name.trim(), botIds });
				}
				sections = next;
				return cloneSections(sections);
			}
			return { ok: true };
		},
		addEventListener: () => () => {},
	};
	return {
		rpc,
		saves,
		sections: () => cloneSections(sections),
	};
}

async function mountPanel(rpc: unknown, sessionId?: string) {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => {
		root.render(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} sessionId={sessionId} />
			</PromptProvider>,
		);
	});
	await flush();
	return { container, root };
}

async function unmountPanel(root: Root, container: HTMLElement): Promise<void> {
	await act(async () => root.unmount());
	mounted.delete(root);
	container.remove();
}

function promptDialog(): HTMLElement {
	const dialog = document.querySelector<HTMLElement>(".gui-dialog");
	if (!dialog) throw new Error("prompt dialog did not open");
	return dialog;
}

async function answerPrompt(value: string): Promise<void> {
	await flush(4);
	const dialog = promptDialog();
	const input = dialog.querySelector<HTMLInputElement>(".gui-input");
	if (!input) throw new Error("prompt dialog has no input");
	await typeInto(input, value);
	const primary = dialog.querySelector<HTMLElement>(".gui-btn-primary");
	if (!primary) throw new Error("prompt dialog has no primary action");
	await click(primary);
	// PromptProvider settles after its 180ms exit.
	await flush(30);
}

async function cancelPrompt(): Promise<void> {
	await flush(4);
	const dialog = promptDialog();
	const cancel = [...dialog.querySelectorAll<HTMLElement>("button")].find(
		button => !button.className.includes("gui-btn-primary") && button.className.includes("gui-btn"),
	);
	if (!cancel) throw new Error("prompt dialog has no cancel action");
	await click(cancel);
	await flush(30);
}

async function openBotMenu(container: HTMLElement, botId: string): Promise<void> {
	const trigger = container.querySelector<HTMLElement>(`[data-bot-id='${botId}'] [data-bot-action='more']`);
	if (!trigger) throw new Error(`no action trigger for bot ${botId}`);
	await click(trigger);
	await flush(4);
	if (document.querySelectorAll(".gui-menu-popup").length === 0) throw new Error("bot menu did not open");
}

async function openSectionMenu(container: HTMLElement, sectionId: string): Promise<void> {
	const trigger = container.querySelector<HTMLElement>(
		`[data-bot-section='${sectionId}'] [data-bot-action='section-more']`,
	);
	if (!trigger) throw new Error(`no section action trigger for ${sectionId}`);
	await click(trigger);
	await flush(4);
	if (document.querySelectorAll(".gui-menu-popup").length === 0) throw new Error("section menu did not open");
}

function menuButton(action: string): HTMLElement {
	const item = document.querySelector<HTMLElement>(`[data-bot-action='${action}']`);
	if (!item) throw new Error(`missing menu item ${action}`);
	return item;
}

function listOrder(container: HTMLElement): string[] {
	return [...container.querySelectorAll<HTMLElement>(".gui-bot-list > *")].map(node => {
		const sectionId = node.getAttribute("data-bot-section");
		if (sectionId !== null) return `section:${sectionId}`;
		const botId = node.getAttribute("data-bot-id");
		return botId !== null ? `bot:${botId}` : "bot:";
	});
}

function sectionIds(container: HTMLElement): string[] {
	return [...container.querySelectorAll<HTMLElement>("[data-bot-section]")].map(
		node => node.getAttribute("data-bot-section") ?? "",
	);
}

beforeEach(() => {
	localStorage.clear();
});

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	localStorage.clear();
});

describe("collapsed section storage helpers", () => {
	it("round-trips a set of ids and tolerates broken or refusing storage", () => {
		const memory = new Map<string, string>();
		const store = {
			getItem: (key: string) => memory.get(key) ?? null,
			setItem: (key: string, value: string) => void memory.set(key, value),
		};
		expect([...readCollapsedSections(store)]).toEqual([]);
		writeCollapsedSections(new Set(["a", "b"]), store);
		expect(memory.get(BOT_SECTIONS_COLLAPSED_KEY)).toBe('["a","b"]');
		expect([...readCollapsedSections(store)]).toEqual(["a", "b"]);
		memory.set(BOT_SECTIONS_COLLAPSED_KEY, "{not json");
		expect([...readCollapsedSections(store)].length).toBe(0);
		const refusing = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("denied");
			},
		};
		expect(() => writeCollapsedSections(["x"], refusing)).not.toThrow();
		expect([...readCollapsedSections(refusing)].length).toBe(0);
	});
});

describe("bot-lane sections: rendering", () => {
	it("renders saved sections in order, keeps an empty section visible, and leaves unsectioned bots under the Bot title", async () => {
		const daemon = createDaemon({
			sections: [
				{ id: "musepi", name: "MusePi", botIds: ["alice"] },
				{ id: "draft", name: "草稿", botIds: [] },
			],
		});
		const { container } = await mountPanel(daemon.rpc);
		expect(sectionIds(container)).toEqual(["musepi", "draft"]);
		const musepi = container.querySelector<HTMLElement>("[data-bot-section='musepi']")!;
		expect(musepi.textContent).toContain("MusePi");
		expect(musepi.textContent).toContain("1");
		expect(musepi.querySelector("[aria-expanded='true']") !== null).toBe(true);
		const draft = container.querySelector<HTMLElement>("[data-bot-section='draft']")!;
		expect(draft.textContent).toContain("草稿");
		expect(draft.textContent).toContain("0");
		// Saved order: MusePi + Alice, then the empty section, then the default
		// Bot title with unsectioned Bob underneath.
		expect(listOrder(container)).toEqual(["section:musepi", "bot:alice", "section:draft", "bot:", "bot:bob"]);
	});

	it("folds a section's rows away, flips aria-expanded, and remembers the fold across a remount", async () => {
		const daemon = createDaemon({
			sections: [{ id: "musepi", name: "MusePi", botIds: ["alice"] }],
		});
		const first = await mountPanel(daemon.rpc);
		const toggle = () => first.container.querySelector<HTMLElement>("[data-bot-section-toggle='musepi']")!;
		expect(toggle().getAttribute("aria-expanded")).toBe("true");
		expect(first.container.querySelector("[data-bot-id='alice']") !== null).toBe(true);
		await click(toggle());
		expect(toggle().getAttribute("aria-expanded")).toBe("false");
		expect(
			first.container.querySelector<HTMLElement>("[data-bot-section='musepi']")?.getAttribute("data-collapsed"),
		).toBe("true");
		expect(first.container.querySelector("[data-bot-id='alice']") === null).toBe(true);
		expect(first.container.querySelector("[data-bot-id='bob']") !== null).toBe(true);
		expect(first.container.querySelector<HTMLElement>("[data-bot-section='musepi']")?.textContent).toContain("1");
		expect(JSON.parse(localStorage.getItem(BOT_SECTIONS_COLLAPSED_KEY) ?? "[]")).toEqual(["musepi"]);

		// Remount from the same daemon + storage: the fold is remembered.
		await unmountPanel(first.root, first.container);
		const second = await mountPanel(daemon.rpc);
		const secondToggle = second.container.querySelector<HTMLElement>("[data-bot-section-toggle='musepi']")!;
		expect(secondToggle.getAttribute("aria-expanded")).toBe("false");
		expect(second.container.querySelector("[data-bot-id='alice']") === null).toBe(true);
		await click(secondToggle);
		expect(second.container.querySelector("[data-bot-id='alice']") !== null).toBe(true);
		expect(JSON.parse(localStorage.getItem(BOT_SECTIONS_COLLAPSED_KEY) ?? "[]")).toEqual([]);
	});
});

describe("bot-lane sections: moving bots from the bot menu", () => {
	it("lists the existing sections checkably under 移至分组, moves a bot in, and reloads the saved membership", async () => {
		const daemon = createDaemon({
			sections: [{ id: "musepi", name: "MusePi", botIds: ["alice"] }],
		});
		const first = await mountPanel(daemon.rpc);
		await openBotMenu(first.container, "bob");
		expect(document.querySelector(".gui-bot-menu-label")?.textContent).toBe(t("agents.botsMoveToSectionLabel"));
		const option = document.querySelector<HTMLElement>(
			"[data-bot-action='menu-move-section'][data-bot-section-target='musepi']",
		)!;
		expect(option.getAttribute("role")).toBe("menuitemcheckbox");
		expect(option.getAttribute("aria-checked")).toBe("false");
		expect(option.textContent).toContain("MusePi");
		expect(option.querySelector(".gui-menu-check") !== null).toBe(true);
		// Bob is in no section yet, so no explicit remove entry and no check.
		expect(document.querySelector("[data-bot-action='menu-unsection']") === null).toBe(true);
		expect(document.querySelector("[data-bot-action='menu-move-new-section']") !== null).toBe(true);
		await click(option);
		await flush(4);
		expect(daemon.saves.at(-1)).toEqual([{ id: "musepi", name: "MusePi", botIds: ["alice", "bob"] }]);
		expect(listOrder(first.container)).toEqual(["section:musepi", "bot:alice", "bot:bob"]);

		// Saved state survives a fresh mount reading bot.sections.
		await unmountPanel(first.root, first.container);
		const second = await mountPanel(daemon.rpc);
		expect(listOrder(second.container)).toEqual(["section:musepi", "bot:alice", "bot:bob"]);
		await openBotMenu(second.container, "alice");
		const checked = document.querySelector<HTMLElement>(
			"[data-bot-action='menu-move-section'][data-bot-section-target='musepi']",
		)!;
		expect(checked.getAttribute("aria-checked")).toBe("true");
		expect(checked.querySelector<HTMLElement>(".gui-menu-check")?.getAttribute("data-checked")).toBe("true");
		expect(checked.querySelector(".gui-menu-check svg") !== null).toBe(true);
		expect(document.querySelector("[data-bot-action='menu-unsection']") !== null).toBe(true);
		// Clicking the checked section takes the bot out again (the reference's
		// checkable toggle), persisted to the daemon.
		await click(checked);
		await flush(4);
		expect(daemon.saves.at(-1)).toEqual([{ id: "musepi", name: "MusePi", botIds: ["bob"] }]);
		expect(listOrder(second.container)).toEqual(["section:musepi", "bot:bob", "bot:", "bot:alice"]);
	});

	it("offers an explicit 移出分组 entry for a bot that sits in a section", async () => {
		const daemon = createDaemon({
			sections: [{ id: "musepi", name: "MusePi", botIds: ["alice"] }],
		});
		const { container } = await mountPanel(daemon.rpc);
		await openBotMenu(container, "alice");
		await click(menuButton("menu-unsection"));
		await flush(4);
		expect(daemon.saves.at(-1)).toEqual([{ id: "musepi", name: "MusePi", botIds: [] }]);
		expect(listOrder(container)).toEqual(["section:musepi", "bot:", "bot:alice", "bot:bob"]);
	});

	it("moves a bot to a brand-new section (prompted name, daemon-minted id) and writes nothing when the prompt is cancelled", async () => {
		const daemon = createDaemon({ sections: [] });
		const { container } = await mountPanel(daemon.rpc);
		await openBotMenu(container, "bob");
		// With no sections the reference shows the new-section entry directly.
		expect(document.querySelector(".gui-bot-menu-label") === null).toBe(true);
		expect(document.querySelectorAll("[data-bot-action='menu-move-section']").length).toBe(0);
		const newSection = menuButton("menu-move-new-section");
		expect(newSection.textContent).toContain(t("agents.botsMoveToNewSection"));

		await click(newSection);
		await cancelPrompt();
		expect(daemon.saves).toEqual([]);
		expect(sectionIds(container)).toEqual([]);
		expect(container.querySelector("[data-bot-id='bob']") !== null).toBe(true);

		await openBotMenu(container, "bob");
		await click(menuButton("menu-move-new-section"));
		expect(promptDialog().getAttribute("aria-label")).toBe(t("agents.botsNewSection"));
		await answerPrompt("设计组");
		await flush(4);
		expect(daemon.saves).toEqual([[{ id: "", name: "设计组", botIds: ["bob"] }]]);
		// The daemon answer mints the canonical id and the panel adopts it.
		expect(sectionIds(container)).toEqual(["section-1"]);
		const header = container.querySelector<HTMLElement>("[data-bot-section='section-1']")!;
		expect(header.textContent).toContain("设计组");
		expect(header.textContent).toContain("1");
		expect(listOrder(container)).toEqual(["section:section-1", "bot:bob", "bot:", "bot:alice"]);
		expect(daemon.sections()).toEqual([{ id: "section-1", name: "设计组", botIds: ["bob"] }]);
	});
});

describe("bot-lane sections: creating, renaming, reordering and deleting", () => {
	it("creates an empty section from the head + menu and shows it with a zero count", async () => {
		const daemon = createDaemon({
			sections: [{ id: "musepi", name: "MusePi", botIds: ["alice"] }],
		});
		const { container } = await mountPanel(daemon.rpc);
		await click(container.querySelector<HTMLElement>("[data-bot-action='create']")!);
		await flush(4);
		await click(menuButton("menu-create-section"));
		await answerPrompt("新分组");
		await flush(4);
		expect(daemon.saves.at(-1)).toEqual([
			{ id: "musepi", name: "MusePi", botIds: ["alice"] },
			{ id: "", name: "新分组", botIds: [] },
		]);
		expect(sectionIds(container)).toEqual(["musepi", "section-1"]);
		const header = container.querySelector<HTMLElement>("[data-bot-section='section-1']")!;
		expect(header.textContent).toContain("新分组");
		expect(header.textContent).toContain("0");
		// A saving daemon that rejects an empty section must not leave a ghost:
		// after the round-trip the panel mirrors the authoritative list.
		expect(daemon.sections()).toEqual([
			{ id: "musepi", name: "MusePi", botIds: ["alice"] },
			{ id: "section-1", name: "新分组", botIds: [] },
		]);
	});

	it("renames, reorders and deletes sections through the header menu, hiding unavailable boundary moves", async () => {
		const daemon = createDaemon({
			sections: [
				{ id: "a", name: "Alpha", botIds: ["alice"] },
				{ id: "b", name: "Beta", botIds: [] },
			],
		});
		const { container } = await mountPanel(daemon.rpc);
		expect(sectionIds(container)).toEqual(["a", "b"]);

		// First section: only "down" is offered.
		await openSectionMenu(container, "a");
		expect(document.querySelector("[data-section-action='menu-up']") === null).toBe(true);
		expect(document.querySelector("[data-section-action='menu-down']") !== null).toBe(true);
		await click(document.querySelector<HTMLElement>("[data-section-action='menu-rename']")!);
		await answerPrompt("Alpha 2");
		await flush(4);
		expect(daemon.saves.at(-1)?.map(section => section.name)).toEqual(["Alpha 2", "Beta"]);
		expect(container.querySelector("[data-bot-section='a']")?.textContent).toContain("Alpha 2");

		// Move Alpha 2 down: Beta first.
		await openSectionMenu(container, "a");
		await click(document.querySelector<HTMLElement>("[data-section-action='menu-down']")!);
		await flush(4);
		expect(sectionIds(container)).toEqual(["b", "a"]);
		expect(daemon.saves.at(-1)?.map(section => section.id)).toEqual(["b", "a"]);

		// Last section: only "up" is offered; moving it up swaps back.
		await openSectionMenu(container, "a");
		expect(document.querySelector("[data-section-action='menu-up']") !== null).toBe(true);
		expect(document.querySelector("[data-section-action='menu-down']") === null).toBe(true);
		await click(document.querySelector<HTMLElement>("[data-section-action='menu-up']")!);
		await flush(4);
		expect(sectionIds(container)).toEqual(["a", "b"]);

		// Delete Beta: header and its empty body go, save sends only Alpha 2.
		await openSectionMenu(container, "b");
		await click(document.querySelector<HTMLElement>("[data-section-action='menu-delete']")!);
		await flush(4);
		expect(sectionIds(container)).toEqual(["a"]);
		expect(daemon.saves.at(-1)).toEqual([{ id: "a", name: "Alpha 2", botIds: ["alice"] }]);
		expect(daemon.sections()).toEqual([{ id: "a", name: "Alpha 2", botIds: ["alice"] }]);
	});

	it("drops a deleted section from the folded ids and keeps the rest", async () => {
		const daemon = createDaemon({
			sections: [
				{ id: "a", name: "Alpha", botIds: ["alice"] },
				{ id: "b", name: "Beta", botIds: ["bob"] },
			],
		});
		const { container } = await mountPanel(daemon.rpc);
		await click(container.querySelector<HTMLElement>("[data-bot-section-toggle='a']")!);
		expect(JSON.parse(localStorage.getItem(BOT_SECTIONS_COLLAPSED_KEY) ?? "[]")).toEqual(["a"]);
		await openSectionMenu(container, "a");
		await click(document.querySelector<HTMLElement>("[data-section-action='menu-delete']")!);
		await flush(4);
		expect(JSON.parse(localStorage.getItem(BOT_SECTIONS_COLLAPSED_KEY) ?? "[]")).toEqual([]);
		expect(sectionIds(container)).toEqual(["b"]);
	});
});

describe("bot-lane sections: room rows carry the current mark", () => {
	const rooms = [
		{
			id: "design",
			name: "Design Room",
			memberIds: ["alice", "bob"],
			members: [
				{ id: "alice", name: "Alice" },
				{ id: "bob", name: "Bob" },
			],
			responder: { kind: "member", botId: "alice" },
			sessionId: "session-room",
			activity: null,
		},
	];

	it("marks the room row only when the open session is that room's shared session", async () => {
		const daemon = createDaemon({
			bots: [
				{ id: "alice", name: "Alice", currentSessionId: "session-alice" },
				{ id: "bob", name: "Bob", currentSessionId: "session-bob" },
			],
			groups: rooms,
		});
		const roomOpen = await mountPanel(daemon.rpc, "session-room");
		const room = roomOpen.container.querySelector<HTMLElement>("[data-group-id='design']")!;
		expect(room.getAttribute("aria-current")).toBe("true");
		expect(room.classList.contains("gui-side-panel-row--active")).toBe(true);
		expect(room.classList.contains("gui-bot-row")).toBe(true);
		const aliceOpenRow = roomOpen.container.querySelector<HTMLElement>("[data-bot-id='alice']")!;
		expect(aliceOpenRow.getAttribute("aria-selected")).toBe("false");
		expect(aliceOpenRow.classList.contains("gui-side-panel-row--active")).toBe(false);
		await unmountPanel(roomOpen.root, roomOpen.container);

		const botOpen = await mountPanel(daemon.rpc, "session-alice");
		const roomInactive = botOpen.container.querySelector<HTMLElement>("[data-group-id='design']")!;
		expect(roomInactive.getAttribute("aria-current")).toBeNull();
		expect(roomInactive.classList.contains("gui-side-panel-row--active")).toBe(false);
		const aliceRow = botOpen.container.querySelector<HTMLElement>("[data-bot-id='alice']")!;
		expect(aliceRow.getAttribute("aria-selected")).toBe("true");
		expect(aliceRow.classList.contains("gui-side-panel-row--active")).toBe(true);
	});

	it("leaves every row unmarked on the landing page (no open session)", async () => {
		const daemon = createDaemon({ groups: rooms });
		const { container } = await mountPanel(daemon.rpc);
		const room = container.querySelector<HTMLElement>("[data-group-id='design']")!;
		expect(room.getAttribute("aria-current")).toBeNull();
		expect(room.classList.contains("gui-side-panel-row--active")).toBe(false);
		expect(container.querySelector(".gui-side-panel-row--active") === null).toBe(true);
	});
});
