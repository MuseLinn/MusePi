import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { t } from "@musepi/client-core";
import { dismissActionToast, getToasts } from "@musepi/client-core/src/lib/action-toast";
import { peekAgentRoleSeed } from "@musepi/client-core/src/lib/agent-role";
import { identityFromImport } from "@musepi/client-core/src/lib/bot-identity";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { type BotChoiceOption, BotChoicePicker } from "@musepi/client-ui-agents/src/client/model-picker";
import { type BotIdentity, OPTIONAL_BOT_FIELDS } from "@musepi/pi-coding-agent/bots/store";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildPlugins } from "../scripts/build-plugins";
import { declaresSurface, parseDeclaredSlots } from "../scripts/plugin-manifest";
import { BotLaneFirstRun } from "../src/plugins/bot-lane/BotLaneFirstRun";
import { hideBot, pinBot, setMainBot } from "../src/plugins/bot-lane/flags";
import { apply, name } from "../src/plugins/bot-lane/index";
import BotLanePanel, {
	botFaceSignals,
	botFaceState,
	createBot,
	dropHiddenChange,
	dropPinChange,
	duplicateBot,
	exportFileName,
	exportPayload,
	hasUnread,
	hasUnreadRoom,
	pinFirst,
	renameBot,
	rowSubtitle,
	seenAt,
	startBotChat,
	suggestBotName,
	tiledBots,
} from "../src/plugins/bot-lane/panel";
import { pinRoom } from "../src/plugins/bot-lane/room-flags";
import { RoutineList } from "../src/plugins/bot-lane/routines";
import { BotSettingsDialog } from "../src/plugins/bot-lane/settings";

/**
 * The bot lane is a plugin-owned destination with no built-in fallback: the
 * two registrations in `apply` ARE the left rail entry and its panel, so a
 * missing one does not degrade — the destination disappears. These contracts
 * pin each half, the build-manifest row that lets the host serve the panel
 * without an on-demand compile, the mounted panel's real behaviour, and the
 * two write rules the panel must not re-derive (`session.create` takes `botId`
 * alone; `bot.upsert` replaces the whole identity).
 */

const PLUGIN_DIR = path.resolve(import.meta.dir, "../src/plugins/bot-lane");
/** The shared components a plugin file may import (a host component must not
 *  reach into a plugin, so the pane lives here and the plugin re-exports it). */
const APP_SRC = path.resolve(import.meta.dir, "../src");
const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const INDEX_SOURCE = fs.readFileSync(path.join(PLUGIN_DIR, "index.ts"), "utf8");

/**
 * Every identity field the store can hold, populated. Built by iterating
 * `OPTIONAL_BOT_FIELDS`, so a field the store grows lands here automatically
 * and a rename that projected the identity instead of spreading it fails.
 */
function fullIdentity(overrides: Partial<BotIdentity> = {}): BotIdentity {
	const identity: BotIdentity = { id: "marvin", name: "Marvin" };
	for (const field of OPTIONAL_BOT_FIELDS)
		(identity as Record<string, unknown>)[field] =
			field === "extraWorkspaces" ? ["value-extraWorkspaces"] : `value-${field}`;
	return { ...identity, ...overrides };
}

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	vi.useRealTimers();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return container;
}

async function click(element: HTMLElement): Promise<void> {
	await act(async () => element.click());
	await flush();
}

/** happy-dom does not surface native input events to React's delegated
 *  listener; drive the wired onChange through React props with the native
 *  setter, the same way the sibling panel tests do. */
async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	if (!propsKey) throw new Error("input has no React props");
	const props = (input as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[propsKey];
	if (!props?.onChange) throw new Error("input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
	await act(async () => props.onChange!({ target: input }));
	await flush();
}

function fakeCtx() {
	const destinations: unknown[] = [];
	const components: unknown[] = [];
	return {
		destinations,
		components,
		ctx: {
			destinations: { register: (d: unknown) => destinations.push(d) },
			slots: { register: (c: unknown) => components.push(c) },
		},
	};
}

/** Open a row's action menu and click one of its items by its data attribute. */
async function chooseMenuAction(container: HTMLElement, botId: string, action: string): Promise<void> {
	const trigger = container.querySelector<HTMLElement>(`[data-bot-id='${botId}'] [data-bot-action='more']`);
	if (!trigger) throw new Error(`no action trigger for ${botId}`);
	await click(trigger);
	await flush(4);
	if (document.querySelectorAll(".gui-menu-popup").length === 0) {
		throw new Error(
			`trigger did not open a menu; disabled=${(trigger as HTMLButtonElement).disabled} expanded=${trigger.getAttribute("aria-expanded")} dialogs=${document.querySelectorAll(".gui-dialog").length} menuNode=${document.querySelectorAll("[aria-haspopup='menu']").length}`,
		);
	}
	const item = document.querySelector<HTMLElement>(`[data-bot-action='${action}']`);
	if (!item)
		throw new Error(
			`no menu item ${action}; popups=${document.querySelectorAll(".gui-menu-popup").length} expanded=${document.querySelectorAll("[aria-expanded='true']").length}`,
		);
	await click(item);
	await flush(4);
}

describe("bot-lane plugin", () => {
	it("registers one destination that owns its panel", () => {
		const { ctx, destinations } = fakeCtx();
		apply(ctx as never);
		expect(destinations).toEqual([expect.objectContaining({ id: "bot", panelId: "bot", label: expect.any(String) })]);
	});

	it("declares that its conversations stay in the lane", () => {
		const { ctx, destinations } = fakeCtx();
		apply(ctx as never);
		// Without this the host cannot tell a conversation lane from a page, and
		// opening a bot swapped the whole workbench in — the lane lost its rail,
		// header, capsule and right pane in one click.
		expect(destinations[0]).toEqual(expect.objectContaining({ keepsLane: true }));
	});

	it("registers the panel under its own prefix seat", () => {
		const { ctx, components } = fakeCtx();
		apply(ctx as never);
		expect(components).toEqual([
			expect.objectContaining({ slot: "sidebar.panel.bot" }),
			expect.objectContaining({ slot: "settings.section", id: "bots", moduleUrl: "./bot-settings-page.tsx" }),
		]);
	});

	it("names itself for the plugin list", () => {
		expect(name).toBe("musepi-bot-lane");
	});

	it("declares a moduleUrl so the build compiles the panel into the manifest", () => {
		const row = parseDeclaredSlots(INDEX_SOURCE).find(entry => entry.slot === "sidebar.panel.bot");
		expect(row !== undefined).toBe(true);
		expect(row?.moduleUrl).toBe("./panel.tsx");
	});

	it("registers a translated rail label, not a written English word", () => {
		const { ctx, destinations } = fakeCtx();
		apply(ctx as never);
		const label = (destinations[0] as { label: string }).label;
		// The rail resolves a dot-free key through `tLoose`, the same route the
		// built-in `"rail sessions"` takes; a written "Bot" would stay English in
		// a zh-CN UI because the plugin cannot read the renderer's locale.
		expect(label).not.toBe("Bot");
		expect(t(label as "rail bots")).toBe(t("rail bots"));
	});

	it("declares the destination surface the build records", () => {
		// A destination-only plugin never becomes an `entrypoints()` row and is
		// compiled on demand at first boot; the sidebar seat is what avoids that.
		expect(declaresSurface(INDEX_SOURCE, "registerDestination")).toBe(true);
	});

	it("compiles into a manifest row under the entry that declares it", async () => {
		// The real files, copied into a fixture tree: the manifest is the only
		// thing the daemon reads, so a row missing here is a panel that never
		// mounts and never errors.
		const root = await fs.mkdtempSync(path.join(os.tmpdir(), "bot-lane-build-"));
		const pluginRoot = path.join(root, "plugins", "bot-lane");
		try {
			await fs.mkdirSync(pluginRoot, { recursive: true });
			// The pane and its routines list live with the host components now (the
			// chat opens the same pane), so the fixture carries them at the path the
			// re-exporting files resolve to: <root>/components/. Since the split
			// their sources are the owning packages (ui-agents / ui-composer).
			await fs.mkdirSync(path.join(root, "components"), { recursive: true });
			const SHARED_SOURCES: Record<string, string> = {
				"RoomSettingsPane.tsx": "packages/client/ui-agents/src/client/RoomSettingsPane.tsx",
				"Routines.tsx": "packages/client/ui-agents/src/client/Routines.tsx",
				"ColorPicker.tsx": "packages/client/ui-composer/src/composer/ColorPicker.tsx",
				// The model picker's thinking ladder is the host's section, so the
				// fixture needs the file the app renders it from. It is bundled
				// (not a host-table entry): a missing one fails the compile exactly
				// as it would in the real build. The ladder itself now lives in
				// `@musepi/client-ui-settings-form`, which the fixture reaches
				// through the workspace's node_modules link below.
				"ThinkingSelector.tsx": "packages/client/ui-composer/src/composer/ThinkingSelector.tsx",
			};
			for (const [shared, rel] of Object.entries(SHARED_SOURCES)) {
				await fs.copyFileSync(path.join(REPO_ROOT, rel), path.join(root, "components", shared));
			}
			// `settings` imports the settings-form package and the panel imports the
			// shared primitives, and the fixture lives outside the repo. Mirror the
			// desktop's isolated workspace links so those bare imports resolve the
			// same modules the real build sees, instead of a stub that would hide a
			// broken package export. A symlinked `node_modules` directory is not
			// enough: the resolver does not descend through the link itself.
			const workspaceModules = path.resolve(APP_SRC, "..", "node_modules", "@musepi");
			const fixtureModules = path.join(root, "node_modules", "@musepi");
			await fs.mkdirSync(fixtureModules, { recursive: true });
			for (const entry of await fs.readdirSync(workspaceModules)) {
				await fs.symlinkSync(
					path.join(workspaceModules, entry),
					path.join(fixtureModules, entry),
					process.platform === "win32" ? "junction" : "dir",
				);
			}
			// Pure helpers are bundled rather than shared through the host module
			// table, so the fixture needs their files: a missing one fails the
			// compile exactly as it would in the real build.
			await fs.mkdirSync(path.join(root, "lib"), { recursive: true });
			await fs.copyFileSync(
				path.join(REPO_ROOT, "packages/client-core/src/lib/fuzzy-model-match.ts"),
				path.join(root, "lib", "fuzzy-model-match.ts"),
			);
			await fs.copyFileSync(
				path.join(REPO_ROOT, "packages/client-core/src/lib/bot-tints.ts"),
				path.join(root, "lib", "bot-tints.ts"),
			);
			await fs.copyFileSync(
				path.join(REPO_ROOT, "packages/client-core/src/lib/aora-bodies.ts"),
				path.join(root, "lib", "aora-bodies.ts"),
			);
			await fs.copyFileSync(
				path.join(REPO_ROOT, "packages/client-core/src/lib/pet-bodies.ts"),
				path.join(root, "lib", "pet-bodies.ts"),
			);
			await fs.mkdirSync(path.join(root, "components", "composer"), { recursive: true });
			await fs.copyFileSync(
				path.join(APP_SRC, "components", "composer", "WorkbenchEngineSwitcher.tsx"),
				path.join(root, "components", "composer", "WorkbenchEngineSwitcher.tsx"),
			);
			await fs.copyFileSync(
				path.join(APP_SRC, "components", "composer", "workbench-engine-shared.tsx"),
				path.join(root, "components", "composer", "workbench-engine-shared.tsx"),
			);
			await fs.mkdirSync(path.join(root, "styles"), { recursive: true });
			await fs.copyFileSync(
				path.join(APP_SRC, "styles", "gui-acp-switcher.css"),
				path.join(root, "styles", "gui-acp-switcher.css"),
			);
			for (const file of [
				"index.ts",
				"panel.tsx",
				"settings.tsx",
				"BotLaneFirstRun.tsx",
				"DuplicateBotDialog.tsx",
				"room-settings.tsx",
				"routines.tsx",
				"create-room.tsx",
				"replace-main.tsx",
				"flags.ts",
				"room-flags.ts",
				"status.ts",
				"package.json",
			]) {
				await fs.copyFileSync(path.join(PLUGIN_DIR, file), path.join(pluginRoot, file));
			}
			await fs.mkdirSync(path.join(pluginRoot, "locale"), { recursive: true });
			for (const file of ["en-US.json", "zh-CN.json"]) {
				await fs.copyFileSync(path.join(PLUGIN_DIR, "locale", file), path.join(pluginRoot, "locale", file));
			}
			const { manifestPath } = await buildPlugins({
				pluginsDir: path.join(root, "plugins"),
				bundledDir: path.join(root, "no-bundled-plugins"),
				outDir: path.join(root, "out"),
			});
			const manifest = (await Bun.file(manifestPath).json()) as {
				surfaces: Record<string, { destinations?: boolean }>;
				declarations: Record<string, Array<{ slot: string; file: string }>>;
			};
			const entryKey = path.join(pluginRoot, "index.ts").split(path.sep).join("/");
			expect(manifest.surfaces[entryKey]?.destinations).toBe(true);
			const rows = manifest.declarations[entryKey] ?? [];
			expect(rows.map(row => row.slot)).toEqual(["sidebar.panel.bot"]);
			expect(rows[0]?.file).toBe("bot-lane-panel.js");
		} finally {
			await fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("bot-lane panel writes", () => {
	it("starts a chat with botId alone", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return { sessionId: "session-1" };
			},
		};
		await expect(startBotChat(rpc as never, "marvin")).resolves.toBe("session-1");
		// The daemon refuses `cwd`/`additionalDirectories` beside `botId`, so a
		// param that drifted in here would fail at runtime, not at the type.
		expect(calls).toEqual([{ method: "session.create", params: { botId: "marvin" } }]);
	});

	it("renames over the whole current identity, every optional field included", async () => {
		const current = fullIdentity();
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "bot.get" ? current : { ok: true };
			},
		};
		await renameBot(rpc as never, "marvin", "Marvin 2");

		expect(calls.map(call => call.method)).toEqual(["bot.get", "bot.upsert"]);
		// `bot.upsert` writes exactly the fields it is handed, so a projection
		// (rather than this spread) would silently clear every optional field.
		expect(calls[1]?.params).toEqual({ ...current, name: "Marvin 2" });
		// Guard the fixture itself: every store field must be on the wire, or
		// the assertion above would keep passing over a shorter identity.
		const sent = calls[1]?.params as Record<string, unknown>;
		for (const field of OPTIONAL_BOT_FIELDS) {
			expect(sent[field]).toEqual(field === "extraWorkspaces" ? ["value-extraWorkspaces"] : `value-${field}`);
		}
	});

	it("refuses to rename a bot the daemon no longer knows", async () => {
		const rpc = { request: async () => null };
		await expect(renameBot(rpc as never, "gone", "x")).rejects.toThrow(/no identity/);
	});

	it("mints a fresh store-safe id decoupled from the name so the caller never invents one", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return { ok: true };
			},
		};
		const BOT_UUIDV7_RE = /^bot-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
		const id = await createBot(rpc as never, "Marvin", []);
		expect(id).toMatch(BOT_UUIDV7_RE);
		expect(calls).toEqual([{ method: "bot.upsert", params: { id, name: "Marvin" } }]);
	});

	it("mints distinct ids for names the store's grammar would reject, collision or not", async () => {
		const rpc = {
			request: async () => ({ ok: true }),
		};
		const BOT_UUIDV7_RE = /^bot-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
		const first = await createBot(rpc as never, "My Bot!", ["my-bot"]);
		const second = await createBot(rpc as never, "🤖", []);
		expect(first).toMatch(BOT_UUIDV7_RE);
		expect(second).toMatch(BOT_UUIDV7_RE);
		expect(first).not.toBe(second);
	});

	it("refuses a blank name instead of minting an unnamed identity", async () => {
		const rpc = { request: async () => ({ ok: true }) };
		await expect(createBot(rpc as never, "   ", [])).rejects.toThrow(/needs a name/);
	});
});

describe("BotLanePanel mounted", () => {
	/** `list` is read on every call, so a test can mutate what the daemon
	 *  would answer between polls. */
	function botRpc(list: BotIdentity[]) {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			list,
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return rpc.list;
				if (method === "session.create") return { sessionId: "session-1" };
				return { ok: true };
			},
		};
		return { rpc, calls };
	}

	const ids = (container: HTMLElement): string[] =>
		[...container.querySelectorAll<HTMLElement>("[data-bot-id]")].map(row => row.dataset.botId ?? "");

	it("opens a bot's conversation when its row is clicked, with no second verb", async () => {
		const { rpc, calls } = botRpc([fullIdentity(), fullIdentity({ id: "trillian", name: "Trillian" })]);
		const opened: string[] = [];
		const container = await mount(<BotLanePanel rpc={rpc as never} onOpenSession={id => opened.push(id)} />);

		expect(ids(container)).toEqual(["marvin", "trillian"]);
		// There is one conversation per bot, so selecting the bot IS opening it.
		// A separate "start chat" control would ask the user to pick twice.
		expect(container.querySelector("[data-bot-action='start']") === null).toBe(true);

		await click(container.querySelector<HTMLElement>("[data-bot-id='trillian']")!);

		expect(calls.filter(call => call.method === "session.create")).toEqual([
			{ method: "session.create", params: { botId: "trillian" } },
		]);
		expect(opened).toEqual(["session-1"]);
	});

	it("keeps the session reachable without host navigation", async () => {
		const { rpc } = botRpc([fullIdentity()]);
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		await click(container.querySelector<HTMLElement>("[data-bot-id='marvin']")!);
		// A slot mount receives only `rpc`, so the panel must say where the
		// created conversation went instead of silently doing nothing.
		expect(container.querySelector("[data-bot-created-hint]") !== null).toBe(true);
	});

	it("shows the empty state instead of a dead primary action", async () => {
		const { rpc } = botRpc([]);
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		expect(container.querySelectorAll("[data-bot-id]").length).toBe(0);
		// Locale-independent: assert the key's own resolution, not one language.
		expect(container.textContent).toContain(t("agents.botsFirstTitle"));
	});

	it("polls the list, so a bot created elsewhere appears without a restart", async () => {
		// Fake timers here would freeze the real sleeps `flush` uses to settle
		// React, so the interval is driven directly: capture the callback the
		// panel registers, run it, and assert the list it re-reads.
		// EVERY timer is captured, not just the last one. The panel renders idle
		// agent avatars, and an idle orb registers its own 4s breathing timer —
		// so "the last interval created" is the avatar's, not the poll's. That
		// made this test assert 15_000 against 4_000 forever, which read as a
		// broken poll while the poll was correct. The poll is now found by its
		// cadence.
		const POLL_MS = 15_000;
		const realSetInterval = globalThis.setInterval;
		const timers: Array<{ fn: () => void; ms: number; handle: number }> = [];
		let nextHandle = 1;
		globalThis.setInterval = ((fn: () => void, ms?: number) => {
			const handle = nextHandle++;
			timers.push({ fn, ms: ms ?? 0, handle });
			return handle as unknown as ReturnType<typeof setInterval>;
		}) as typeof setInterval;
		const pollTimer = () => timers.find(timer => timer.ms === POLL_MS);
		try {
			const { rpc, calls } = botRpc([]);
			const listCalls = (): number => calls.filter(call => call.method === "bot.list").length;
			const container = await mount(<BotLanePanel rpc={rpc as never} />);
			expect(container.querySelectorAll("[data-bot-id]").length).toBe(0);
			expect(listCalls()).toBe(1);
			// The same cadence the other list panels poll at; a silent daemon
			// broadcast is exactly what this interval stands in for.
			// Exactly one poll, and it is the 15s one; the avatar's 4s timer is a
			// different concern and must not be counted as a second poll.
			expect(timers.filter(timer => timer.ms === POLL_MS).length).toBe(1);

			// Another window creates a bot; nothing is broadcast, so only the
			// next poll can surface it.
			rpc.list = [fullIdentity()];
			await act(async () => pollTimer()!.fn());
			await flush();
			expect(listCalls()).toBe(2);
			expect(ids(container)).toEqual(["marvin"]);

			// The timer belongs to the mount: unmounting clears it.
			const root = [...mounted].pop()!;
			const cleared: unknown[] = [];
			const realClearInterval = globalThis.clearInterval;
			globalThis.clearInterval = ((handle: unknown) => {
				cleared.push(handle);
			}) as typeof clearInterval;
			try {
				await act(async () => root.unmount());
			} finally {
				globalThis.clearInterval = realClearInterval;
			}
			mounted.delete(root);
			// The POLL's handle was cleared — not "the one handle", which was the
			// avatar's by the time this ran.
			expect(cleared).toContain(pollTimer()!.handle);
		} finally {
			globalThis.setInterval = realSetInterval;
		}
	});

	it("holds the row busy while the rename prompt is open, so it cannot be reopened", async () => {
		const { rpc } = botRpc([fullIdentity()]);
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} />
			</PromptProvider>,
		);
		const input = (): HTMLInputElement => document.querySelector<HTMLInputElement>(".gui-dialog input")!;

		await chooseMenuAction(container, "marvin", "menu-rename");
		// The dialog animates in over two frames; let those settle before the
		// interaction below, or their updates land inside a later act().
		await flush(4);
		expect(document.querySelectorAll(".gui-dialog").length).toBe(1);
		await typeInto(input(), "Marvin 2");

		// The guard is `busy`: the rename holds it from the moment the prompt
		// opens, so the row's trigger is disabled and a second press cannot
		// reset what was typed. Asserted on the real control, not on a flag.
		const trigger = container.querySelector<HTMLButtonElement>("[data-bot-id='marvin'] [data-bot-action='more']")!;
		expect(trigger.disabled).toBe(true);
		await click(trigger);
		await flush(4);
		expect(document.querySelectorAll(".gui-dialog").length).toBe(1);
		expect(input().value).toBe("Marvin 2");
	});
});

describe("pinning", () => {
	const bots = [
		{ id: "a", name: "A" },
		{ id: "b", name: "B", pinned: true },
		{ id: "c", name: "C" },
		{ id: "d", name: "D", pinned: true },
	];

	it("puts pinned bots first and keeps the host order inside each run", () => {
		expect(pinFirst(bots).map(bot => bot.id)).toEqual(["b", "d", "a", "c"]);
	});

	it("orders the pinned run by pinOrder, legacy rows (no pinOrder) keep host order after", () => {
		const rows = [
			{ id: "a", name: "A" },
			{ id: "b", name: "B", pinned: true, pinOrder: 2 },
			{ id: "c", name: "C" },
			{ id: "d", name: "D", pinned: true, pinOrder: 0 },
			{ id: "e", name: "E", pinned: true },
			{ id: "f", name: "F", pinned: true, pinOrder: 1 },
		];
		expect(pinFirst(rows).map(bot => bot.id)).toEqual(["d", "f", "b", "e", "a", "c"]);
	});

	it("floats a working bot above a pinned one, because it is why the panel is open", () => {
		const rows = [
			...bots,
			{ id: "w", name: "W", activity: { text: "writing", working: true, updatedAt: 9 } },
			{ id: "wp", name: "WP", pinned: true, activity: { text: "busy", working: true, updatedAt: 8 } },
		];
		// Working run keeps the host order, then the pinned run, then the rest.
		expect(pinFirst(rows).map(bot => bot.id)).toEqual(["w", "wp", "b", "d", "a", "c"]);
	});

	it("returns the host order unchanged when nothing is pinned", () => {
		expect(pinFirst([bots[0]!, bots[2]!]).map(bot => bot.id)).toEqual(["a", "c"]);
	});

	it("sends only the id and the flag, never a whole identity", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return { ok: true };
			},
		};
		await pinBot(rpc as never, "b", true);
		// A whole-identity write here would make every pin a full replace, and a
		// rename a chance to drop the flag.
		expect(calls).toEqual([{ method: "bot.flags", params: { id: "b", pinned: true } }]);
	});
});

describe("main bot", () => {
	const rows = [
		{ id: "a", name: "A" },
		{ id: "b", name: "B", pinned: true },
		{ id: "m", name: "M", main: true },
		{ id: "c", name: "C" },
	];

	it("lists the main bot above the pinned ones, below anything working", () => {
		const withWorking = [
			...rows,
			{ id: "w", name: "W", activity: { text: "busy", working: true, updatedAt: 9 } },
			{ id: "wm", name: "WM", main: true, activity: { text: "busy", working: true, updatedAt: 8 } },
		];
		// Working first (it is why the panel is open), then the default, then
		// bookmarks, then everything else.
		expect(pinFirst(withWorking).map(bot => bot.id)).toEqual(["w", "wm", "m", "b", "a", "c"]);
	});

	it("tiles only pinned bots: an unpinned main bot stays a row, a pinned one appears once", () => {
		const ordered = pinFirst([...rows, { id: "mp", name: "MP", main: true, pinned: true }]);
		// `m` is main but unpinned — main and pin are independent facts, so it
		// holds no tile. `mp` is both and appears once, as the main tile.
		expect(tiledBots(ordered).map(bot => bot.id)).toEqual(["mp", "b"]);
	});

	it("sends only the id and the flag, like the pin", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return { ok: true };
			},
		};
		await setMainBot(rpc as never, "m", true);
		expect(calls).toEqual([{ method: "bot.flags", params: { id: "m", main: true } }]);
	});
});

describe("creating a room", () => {
	const bots = [
		{ id: "a", name: "Alpha", activity: null },
		{ id: "b", name: "Beta", activity: null },
		{ id: "c", name: "Gamma", activity: null },
	];
	const rpcFor = (calls: Array<{ method: string; params: unknown }>) => ({
		request: async (method: string, params: unknown) => {
			calls.push({ method, params });
			if (method === "bot.list") return bots;
			if (method === "group.list") return [];
			if (method === "group.upsert") return { ok: true };
			if (method === "session.create") return { sessionId: "room-session" };
			return null;
		},
	});

	it("asks which bots join instead of taking every one of them", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const container = await mount(<BotLanePanel rpc={rpcFor(calls) as never} />);
		await act(async () => {
			container.querySelector<HTMLElement>("[data-bot-action='create-room']")?.click();
		});
		await flush(3);
		// One checkbox per bot, all unticked: the dialog's job is to choose, and
		// a pre-filled list is the old "everyone joins" behaviour in a form.
		const candidates = [...container.ownerDocument.querySelectorAll<HTMLElement>("[data-room-candidate]")];
		expect(candidates.map(node => node.dataset.roomCandidate)).toEqual(["a", "b", "c"]);
		expect(candidates.every(node => node.getAttribute("aria-checked") === "false")).toBe(true);
		// Nothing is written until the person confirms.
		expect(calls.filter(call => call.method === "group.upsert")).toEqual([]);
	});

	it("creates the room the picker describes, named after its members", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const container = await mount(<BotLanePanel rpc={rpcFor(calls) as never} />);
		await act(async () => {
			container.querySelector<HTMLElement>("[data-bot-action='create-room']")?.click();
		});
		await flush(3);
		const doc = container.ownerDocument;
		// Two bots, and no name typed: the room takes the members' names, which is
		// what the person would have written anyway.
		for (const id of ["a", "b"]) {
			await act(async () => {
				doc.querySelector<HTMLElement>(`[data-room-candidate='${id}']`)?.click();
			});
		}
		await flush(2);
		const submit = doc.querySelector<HTMLElement>("[data-room-create-submit]");
		expect(submit?.dataset.roomCreateSubmit).toBe("true");
		await act(async () => submit?.click());
		await flush(4);
		const upsert = calls.find(call => call.method === "group.upsert");
		// Only the two that were ticked — not the third bot on the lane — and the
		// name taken from them, because the field was left empty.
		// The first picked member founds the room as its admin.
		expect(upsert?.params).toEqual({ id: "alpha-beta", name: "Alpha、Beta", memberIds: ["a", "b"], adminIds: ["a"] });
	});
});

describe("a row's second line", () => {
	it("prefers what it is doing, then what it said, then what it is for", () => {
		// The precedence IS the rule: a working bot must not read as idle just
		// because its last reply is older than its current turn.
		expect(
			rowSubtitle({ activity: { text: "wrote three files", working: true, updatedAt: 2 }, purpose: "keeps notes" }),
		).toBe(t("agents.botsWorking"));
		expect(
			rowSubtitle({ activity: { text: "wrote three files", working: false, updatedAt: 2 }, purpose: "keeps notes" }),
		).toBe("wrote three files");
		// Never spoken: the person's own sentence, not a placeholder.
		expect(rowSubtitle({ activity: null, purpose: "keeps notes" })).toBe("keeps notes");
		// Nothing at all: empty, so the caller decides what to say.
		expect(rowSubtitle({ activity: null })).toBe("");
	});

	it("shows a handback wait with the bot's name and elapsed time, after working and before the last reply", () => {
		const now = 100 * 60_000;
		const waiting = {
			text: "已委派给主理人",
			working: false,
			updatedAt: 5,
			waitingFor: [{ botId: "main", name: "鲸娘·主理人", since: now - 4 * 60_000 }],
		};
		// One waiter: "等 鲸娘·主理人 交回 4m" (localized).
		expect(rowSubtitle({ activity: waiting, purpose: "keeps notes" }, now)).toBe(
			`${t("agents.botsWaitingHandback", { names: "鲸娘·主理人" })} 4m`,
		);
		// Under a minute the state reads without a duration.
		expect(
			rowSubtitle(
				{ activity: { ...waiting, waitingFor: [{ botId: "main", name: "鲸娘·主理人", since: now - 30_000 }] } },
				now,
			),
		).toBe(t("agents.botsWaitingHandback", { names: "鲸娘·主理人" }));
		// Several waiters: names are de-duplicated in order, the earliest wait
		// sets the duration (70m -> 1h 10m).
		expect(
			rowSubtitle(
				{
					activity: {
						...waiting,
						waitingFor: [
							{ botId: "b", name: "Beta", since: now - 65 * 60_000 },
							{ botId: "a", name: "Alpha", since: now - 2 * 60_000 },
							{ botId: "a2", name: "Alpha", since: now - 70 * 60_000 },
						],
					},
				},
				now,
			),
		).toBe(`${t("agents.botsWaitingHandback", { names: `Beta${t("agents.botsWaitNameSeparator")}Alpha` })} 1h 10m`);
		// A running turn outranks the handback wait (DS Bot precedence).
		expect(rowSubtitle({ activity: { ...waiting, working: true } }, now)).toBe(t("agents.botsWorking"));
		// No waiting entries: the plain idle precedence is unchanged.
		expect(rowSubtitle({ activity: { ...waiting, waitingFor: [] } }, now)).toBe("已委派给主理人");
	});
});

describe("bot row status (W485)", () => {
	it("renders waiting / working / idle rows with their own status hook and live wait line", async () => {
		const now = Date.now();
		const list = [
			fullIdentity({
				id: "waiting",
				name: "等交回",
				activity: {
					text: "已委派给主理人",
					working: false,
					updatedAt: 5,
					waitingFor: [{ botId: "main", name: "鲸娘·主理人", since: now - 4 * 60_000 }],
				},
			}),
			fullIdentity({ id: "busy", name: "忙", activity: { text: "", working: true, updatedAt: 6, waitingFor: [] } }),
			fullIdentity({
				id: "idle",
				name: "闲",
				activity: { text: "", working: false, updatedAt: 7, waitingFor: [] },
				purpose: "看板",
			}),
		];
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return list;
				if (method === "session.list" || method === "group.list" || method === "bot.sections") return [];
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} />
			</PromptProvider>,
		);
		const row = (id: string) => container.querySelector<HTMLElement>(`.gui-bot-row[data-bot-id='${id}']`)!;
		expect(row("waiting").dataset.botStatus).toBe("waiting");
		expect(row("busy").dataset.botStatus).toBe("working");
		expect(row("idle").dataset.botStatus).toBe("idle");
		expect(row("waiting").querySelector(".gui-bot-row-activity")?.textContent).toBe(
			`${t("agents.botsWaitingHandback", { names: "鲸娘·主理人" })} 4m`,
		);
		expect(row("waiting").querySelector(".gui-bot-row-activity")?.className).toContain(
			"gui-bot-row-activity--waiting",
		);
		expect(row("busy").querySelector(".gui-bot-row-activity")?.textContent).toBe(t("agents.botsWorking"));
		expect(row("idle").querySelector(".gui-bot-row-activity")?.textContent).toBe("看板");
	});

	it("refreshes the rows on the bots.activity push, so waiting -> working lands without the poll", async () => {
		let activity: {
			text: string;
			working: boolean;
			updatedAt: number;
			waitingFor: Array<{ botId: string; name: string; since: number }>;
		} = {
			text: "已委派",
			working: false,
			updatedAt: 5,
			waitingFor: [{ botId: "main", name: "鲸娘·主理人", since: Date.now() - 4 * 60_000 }],
		};
		let listener: ((event: { payload?: { type?: string } }) => void) | undefined;
		let listCalls = 0;
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") {
					listCalls += 1;
					return [fullIdentity({ id: "a", name: "Alpha", activity })];
				}
				if (method === "session.list" || method === "group.list" || method === "bot.sections") return [];
				return { ok: true };
			},
			addEventListener: (fn: (event: { payload?: { type?: string } }) => void) => {
				listener = fn;
				return () => {};
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} />
			</PromptProvider>,
		);
		const status = () => container.querySelector<HTMLElement>(".gui-bot-row[data-bot-id='a']")?.dataset.botStatus;
		expect(status()).toBe("waiting");
		const before = listCalls;
		// The bot's turn starts: daemon pushes bots.activity (not bots.changed).
		activity = { text: "", working: true, updatedAt: 8, waitingFor: [] };
		await act(async () => listener?.({ payload: { type: "bots.activity" } }));
		await flush(2);
		expect(listCalls).toBeGreaterThan(before);
		expect(status()).toBe("working");
		expect(container.querySelector(".gui-bot-row-activity")?.textContent).toBe(t("agents.botsWorking"));
	});
});

describe("a row's face", () => {
	// The mapping is the contract: a bot parked on an approval must not look
	// like one that is simply busy, and an idle bot must not look like it is
	// working. Asserted per phase rather than through one example, because a
	// silent fallthrough to the default would look plausible in every case.
	it("turns the daemon's phase into the orb that means the same thing", () => {
		const face = (phase: string | undefined, working = false) =>
			botFaceState({ text: "", working, phase, updatedAt: 1 });
		expect(face("awaiting-approval", true)).toBe("waiting");
		expect(face("awaiting-input", true)).toBe("waiting");
		expect(face("paused", false)).toBe("waiting");
		expect(face("streaming", true)).toBe("composing");
		// A tool with a name is drawn from what it does; a phase that says only
		// "tool" is honestly generic — inventing "searching" for it was the old
		// mapping's guess.
		expect(face("tool", true)).toBe("working");
		expect(botFaceState({ text: "", working: true, phase: "tool", tool: "grep", updatedAt: 1 })).toBe("searching");
		expect(botFaceState({ text: "", working: true, phase: "tool", tool: "bash", updatedAt: 1 })).toBe("working");
		expect(botFaceState({ text: "", working: true, phase: "tool", tool: "write", updatedAt: 1 })).toBe("composing");
		expect(face("thinking", true)).toBe("working");
		expect(face("idle", false)).toBe("listening");
		// Settled with an unread reply: the just-finished expression until read.
		// Still working never wears it — its face already says working.
		expect(botFaceState({ text: "done", working: false, phase: "idle", updatedAt: 2 }, true)).toBe("composing");
		expect(botFaceState({ text: "", working: true, phase: "tool", tool: "bash", updatedAt: 2 }, true)).toBe(
			"working",
		);
		// Rows from a daemon that predates `phase` fall back on the boolean.
		expect(face(undefined, true)).toBe("working");
		expect(face(undefined, false)).toBe("listening");
	});

	it("gives the richer presets the phase and the running tool", () => {
		// Aora answers from signals, not from the seven-state orb: losing the
		// tool name here would make every tool look like plain work.
		const signals = botFaceSignals({ text: "x", working: true, phase: "tool", tool: "grep", updatedAt: 1 });
		expect(signals.phase).toBe("tool");
		expect(signals.activity).toBe("searching");
		expect(signals.toolName).toBe("grep");
		// A row with nothing to report is idle, not "unknown".
		expect(botFaceSignals(null).phase).toBe("idle");
	});
});

describe("unread", () => {
	const store = (entries: Record<string, string>) => ({
		getItem: (key: string) => entries[key] ?? null,
	});

	it("counts a reply newer than the last read", () => {
		const bot = { id: "hagen", activity: { text: "done", working: false, updatedAt: 5_000 } };
		expect(hasUnread(bot, store({ "musepi-bot-seen:hagen": "4000" }))).toBe(true);
		// Read after it arrived: nothing new.
		expect(hasUnread(bot, store({ "musepi-bot-seen:hagen": "5000" }))).toBe(false);
	});

	it("says nothing for a bot that never spoke, or one this client never read", () => {
		// No activity is not "unread": there is nothing to have missed.
		expect(hasUnread({ id: "hagen", activity: null }, store({}))).toBe(false);
		// Never opened: every reply counts as unread, which is what a first run
		// should show.
		expect(hasUnread({ id: "hagen", activity: { text: "x", working: false, updatedAt: 10 } }, store({}))).toBe(true);
	});

	it("does not call a turn in progress unread", () => {
		// "Working" is already said on the row; a dot would claim there is an
		// answer waiting that does not exist yet.
		const working = { id: "hagen", activity: { text: "", working: true, updatedAt: 9_000 } };
		expect(hasUnread(working, store({ "musepi-bot-seen:hagen": "1000" }))).toBe(false);
		// Once it settles, the same timestamps do count.
		const settled = { id: "hagen", activity: { text: "done", working: false, updatedAt: 9_000 } };
		expect(hasUnread(settled, store({ "musepi-bot-seen:hagen": "1000" }))).toBe(true);
	});

	it("keeps a room quiet while one of its members is answering", () => {
		const seen = store({ "musepi-room-seen:design": "1000" });
		const speaking = {
			id: "design",
			activity: { text: "正在说", working: false, updatedAt: 9_000 },
			busyBotId: "hagen",
		};
		expect(hasUnreadRoom(speaking, seen)).toBe(false);
		// Once nobody is mid-turn, the same line counts as unread.
		expect(hasUnreadRoom({ ...speaking, busyBotId: null }, seen)).toBe(true);
	});

	it("keeps a room's read mark apart from a bot's", () => {
		// A bot and a room can share an id in principle; one marking the other
		// read would hide a real reply.
		const shared = { "musepi-bot-seen:design": "9000" };
		const room = { id: "design", activity: { text: "someone spoke", working: false, updatedAt: 5_000 } };
		expect(hasUnreadRoom(room, store(shared))).toBe(true);
		// Reading the room writes its own key, which leaves the bot's mark alone.
		expect(hasUnreadRoom(room, store({ ...shared, "musepi-room-seen:design": "9000" }))).toBe(false);
		expect(
			hasUnread({ id: "design", activity: { text: "x", working: false, updatedAt: 5_000 } }, store(shared)),
		).toBe(false);
	});

	it("treats an unreadable store as no history rather than throwing", () => {
		const bot = { id: "hagen", activity: { text: "x", working: false, updatedAt: 10 } };
		// A store that returns junk must not make the row lie about being read.
		expect(hasUnread(bot, store({ "musepi-bot-seen:hagen": "not-a-number" }))).toBe(true);
		expect(seenAt("hagen", store({ "musepi-bot-seen:hagen": "not-a-number" }))).toBe(0);
	});
});

describe("marking a bot read", () => {
	beforeEach(() => localStorage.clear());

	it("marks only when the conversation actually opened", async () => {
		const bots = [{ id: "hagen", name: "Hagen", activity: { text: "done", working: false, updatedAt: 5_000 } }];
		// The daemon refuses to start the chat: nothing was read, so the dot must
		// survive. Marking before the await would lose it on a failed open.
		const failing = {
			request: async (method: string) => {
				if (method === "bot.list") return bots;
				if (method === "group.list") return [];
				if (method === "session.create") throw new Error("daemon busy");
				return null;
			},
		};
		const failed = await mount(<BotLanePanel rpc={failing as never} />);
		await act(async () => {
			failed.querySelector<HTMLElement>("[data-bot-id='hagen']")?.click();
		});
		await flush(4);
		expect(localStorage.getItem("musepi-bot-seen:hagen") === null).toBe(true);

		const working = {
			request: async (method: string) => {
				if (method === "bot.list") return bots;
				if (method === "group.list") return [];
				if (method === "session.create") return { sessionId: "s1" };
				return null;
			},
		};
		const opened = await mount(<BotLanePanel rpc={working as never} />);
		await act(async () => {
			opened.querySelector<HTMLElement>("[data-bot-id='hagen']")?.click();
		});
		await flush(4);
		expect(localStorage.getItem("musepi-bot-seen:hagen") !== null).toBe(true);
	});
});

describe("duplicating a bot", () => {
	it("asks the daemon for the copy and opens it", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.duplicate") return { id: "marvin-2", name: "Marvin copy" };
				if (method === "session.create") return { sessionId: "session-copy" };
				return { ok: true };
			},
		};
		const copy = await duplicateBot(rpc as never, "marvin");
		expect(copy.id).toBe("marvin-2");
		// Only the source: the daemon derives the id, because a client-side id
		// would be a second place that knows the store's grammar.
		expect(calls).toEqual([{ method: "bot.duplicate", params: { id: "marvin" } }]);
	});

	it("opens the copy from the row menu, not just asks for it", async () => {
		// `duplicateBot` is one call; the GESTURE is three — duplicate, re-read
		// the list, then open the copy's conversation. A test of the first alone
		// passes even if the copy is never opened, which is the half a person
		// notices: they would be left staring at a row they cannot tell apart
		// from the original.
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			list: [fullIdentity()],
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return rpc.list;
				if (method === "group.list") return [];
				if (method === "bot.duplicate") return { id: "marvin-2", name: "Marvin copy" };
				if (method === "session.create") return { sessionId: "session-copy" };
				return { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		await chooseMenuAction(container, "marvin", "menu-duplicate");
		await flush(6);
		// Clicking menu-duplicate opens the confirmation dialog first; confirm it.
		const confirmBtn = document.querySelector<HTMLButtonElement>("[data-duplicate-submit='true']");
		expect(confirmBtn !== null).toBe(true);
		await click(confirmBtn!);
		await flush(8);

		const duplicateAt = calls.findIndex(call => call.method === "bot.duplicate");
		const openAt = calls.findIndex(
			call => call.method === "session.create" && (call.params as { botId?: string }).botId === "marvin-2",
		);
		expect(duplicateAt).toBeGreaterThanOrEqual(0);
		// The copy is opened, and only after it exists.
		expect(openAt).toBeGreaterThan(duplicateAt);
	});

	it("greys duplicate on a private bot", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list" ? [fullIdentity({ id: "vault", private: true })] : { ok: true },
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		await click(container.querySelector<HTMLElement>("[data-bot-id='vault'] [data-bot-action='more']")!);
		await flush(4);
		const item = document.querySelector<HTMLButtonElement>("[data-bot-action='menu-duplicate']");
		expect(item !== null).toBe(true);
		expect(item?.disabled).toBe(true);
	});
});

describe("hidden bots", () => {
	it("sends only the flag, like the pin", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return { ok: true };
			},
		};
		await hideBot(rpc as never, "b", true);
		// A whole-identity write here would make hiding a full replace, and a
		// later rename a chance to bring the bot back by accident.
		expect(calls).toEqual([{ method: "bot.flags", params: { id: "b", hidden: true } }]);
	});

	it("keeps a hidden bot out of the list and lets the search find it", () => {
		// The rule the reference spells out in its switch: hiding shortens the
		// lane, it does not remove the bot. Mirrored here on the pure predicate
		// the panel applies, so a change to the rule fails a test rather than
		// only a screenshot.
		const rows = [
			{ id: "a", name: "Alpha" },
			{ id: "b", name: "Beta", hidden: true },
		];
		const shown = (query: string): string[] => {
			const needle = query.trim().toLowerCase();
			const kept =
				needle === ""
					? rows.filter(bot => bot.hidden !== true)
					: rows.filter(bot => bot.name.toLowerCase().includes(needle));
			return kept.map(bot => bot.id);
		};
		expect(shown("")).toEqual(["a"]);
		expect(shown("bet")).toEqual(["b"]);
	});
});

describe("the search field", () => {
	it("appears when the lane holds rooms even if it holds one bot", async () => {
		// The field searches rooms as well as bots; counting only bots hid it
		// exactly when the list was long.
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return [{ id: "a", name: "Alpha", activity: null }];
				if (method === "group.list")
					return [
						{
							id: "design",
							name: "设计组",
							memberIds: ["a"],
							members: [{ id: "a", name: "Alpha" }],
							responder: { kind: "member", botId: "a" },
							sessionId: null,
							activity: null,
						},
					];
				return null;
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		expect(container.querySelector(".gui-side-panel-search") !== null).toBe(true);
	});
});

describe("section counts", () => {
	it("counts what is drawn, not what is stored", async () => {
		// A heading saying "3" over no rows reads as a panel that failed to load.
		// The count is read from the same rows the list draws, so hiding a bot
		// must lower it without any second bookkeeping.
		const bots = [
			{ id: "a", name: "Alpha", activity: null },
			{ id: "b", name: "Beta", hidden: true, activity: null },
			{ id: "c", name: "Gamma", activity: null },
		];
		const rpc = {
			request: async (method: string) => (method === "bot.list" ? bots : method === "group.list" ? [] : null),
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const count = (): string => container.querySelector(".gui-side-panel-count")?.textContent ?? "";
		expect(count()).toBe("2");
	});

	it("follows the search, so a hidden row coming back raises it", async () => {
		const bots = [
			{ id: "a", name: "Alpha", activity: null },
			{ id: "b", name: "Beta", hidden: true, activity: null },
		];
		const rpc = {
			request: async (method: string) => (method === "bot.list" ? bots : method === "group.list" ? [] : null),
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const input = container.querySelector<HTMLInputElement>(".gui-side-panel-search input");
		expect(input !== null).toBe(true);
		if (input) await typeInto(input, "beta");
		expect(container.querySelector(".gui-side-panel-count")?.textContent ?? "").toBe("1");
		expect([...container.querySelectorAll<HTMLElement>("[data-bot-id]")].map(row => row.dataset.botId)).toEqual([
			"b",
		]);
	});
});

describe("drag drops", () => {
	it("pins into the tile zone and unpins into the list", () => {
		expect(dropPinChange("tiles", { pinned: false })).toBe(true);
		expect(dropPinChange("list", { pinned: true })).toBe(false);
	});

	it("is a no-op for a drop that would change nothing", () => {
		// Already pinned and dropped on the tile row; already in the list and
		// dropped back into it. A write here would be a round trip with no effect.
		expect(dropPinChange("tiles", { pinned: true }) === null).toBe(true);
		expect(dropPinChange("list", { pinned: false }) === null).toBe(true);
	});

	it("drags the main bot between partitions like any bot (pin only, never the mark)", () => {
		expect(dropPinChange("tiles", { main: true, pinned: false })).toBe(true);
		expect(dropPinChange("list", { main: true, pinned: true })).toBe(false);
	});

	it("hides on drop only for a bot that can be hidden (never the main bot)", () => {
		expect(dropHiddenChange({})).toBe(true);
		expect(dropHiddenChange({ main: true }) === null).toBe(true);
		expect(dropHiddenChange({ hidden: true }) === null).toBe(true);
	});
});

describe("BotLanePanel current-bot mark", () => {
	it("does not mark the main bot current on a landing with no open chat", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list")
					return [
						fullIdentity({ id: "solo" }),
						fullIdentity({ id: "chief", name: "Chief", main: true, pinned: true }),
					];
				if (method === "bot.session") return { sessionId: "session-1" };
				return { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} sessionId={null} />);
		const chief = container.querySelector<HTMLElement>("[data-bot-id='chief']")!;
		// The host has no open session: a tile with a current mark over the
		// "pick a bot" landing read as selected-but-no-chat. Landing marks nothing.
		expect(chief.getAttribute("aria-current") === null).toBe(true);
		expect(chief.getAttribute("data-bot-tile")).toBe("main");
		expect(container.querySelector("[data-bot-id='solo']")?.getAttribute("aria-current") === null).toBe(true);
	});

	it("marks the bot whose own session is open and nothing else", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list")
					return [
						fullIdentity({ id: "solo", currentSessionId: "session-solo" }),
						fullIdentity({ id: "chief", name: "Chief", main: true, currentSessionId: "session-chief" }),
					];
				return { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} sessionId="session-chief" />);
		const chief = container.querySelector<HTMLElement>("[data-bot-id='chief']")!;
		const solo = container.querySelector<HTMLElement>("[data-bot-id='solo']")!;
		const marked = (el: HTMLElement): boolean =>
			el.getAttribute("aria-current") === "true" || el.getAttribute("aria-selected") === "true";
		expect(marked(chief)).toBe(true);
		expect(marked(solo)).toBe(false);
	});

	it("opens the row's own session and marks it current when the host session id matches", async () => {
		let created = 0;
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return [fullIdentity({ id: "solo", currentSessionId: "s-old" })];
				if (method === "session.create") {
					created += 1;
					return { sessionId: "s-new" };
				}
				return { ok: true };
			},
		};
		const opened: string[] = [];
		const container = await mount(
			<BotLanePanel rpc={rpc as never} sessionId="s-old" onOpenSession={id => opened.push(id)} />,
		);
		const row = container.querySelector<HTMLElement>("[data-bot-id='solo']")!;
		expect(row.getAttribute("aria-current") === "true" || row.getAttribute("aria-selected") === "true").toBe(true);
		await click(row);
		await flush(4);
		expect(created).toBe(1);
		expect(opened).toEqual(["s-new"]);
	});

	it("shows an unpinned main bot as a row, not a tile", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list" ? [fullIdentity({ id: "chief", main: true, pinned: undefined })] : { ok: true },
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tiles = [...container.querySelectorAll<HTMLElement>("[data-bot-zone='tiles'] [data-bot-id]")];
		expect(tiles.map(tile => tile.dataset.botId)).toEqual([]);
		// The row list carries it instead, badged as main: unpinning must not
		// cost the lane its default entry or hide that it still is one.
		const row = container.querySelector<HTMLElement>(".gui-side-panel-section [data-bot-id='chief']");
		expect(row !== null).toBe(true);
		expect(row?.querySelector(".gui-bot-row-main") !== null).toBe(true);
	});
});

describe("bot chat role seeding", () => {
	it("startBotChat seeds the bot lane before the shell switches sessions", async () => {
		// The panel's open/create doors mint the session themselves; without
		// the seed the first frame reads the coder fallback (workbench
		// chrome) until the session.list row lands.
		const rpc = { request: async () => ({ sessionId: "s-seed-1" }) };
		const sessionId = await startBotChat(rpc as never, "bot-1");
		expect(sessionId).toBe("s-seed-1");
		expect(peekAgentRoleSeed("s-seed-1")).toEqual({ id: "bot", ownerId: "bot-1" });
	});
});

describe("BotLanePanel row menu actions", () => {
	const SEEDED_KEY = "musepi-bot-seen:marvin";

	function menuRpc(rows: ReturnType<typeof fullIdentity>[]) {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return rows;
				if (method === "session.create") return { sessionId: "sess-42" };
				if (method === "bot.get") return rows[0];
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				return { ok: true };
			},
		};
		return { rpc, calls };
	}

	async function openMenu(container: HTMLElement, botId: string): Promise<void> {
		await click(container.querySelector<HTMLElement>(`[data-bot-id='${botId}'] [data-bot-action='more']`)!);
		await flush(4);
	}

	it("marks unread/read locally from the menu, and opening clears it", async () => {
		localStorage.removeItem(SEEDED_KEY);
		localStorage.setItem("musepi-bot-seen:marvin", "10000");
		const row = fullIdentity({
			id: "marvin",
			currentSessionId: "sess-42",
			activity: { text: "latest reply", working: false, updatedAt: 9_999 },
		});
		const { rpc } = menuRpc([row]);
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		// Read (seen past the last reply): no dot, and the menu offers unread.
		expect(container.querySelector(".gui-bot-row-unread") === null).toBe(true);
		await chooseMenuAction(container, "marvin", "menu-unread");
		expect(container.querySelector(".gui-bot-row-unread") !== null).toBe(true);
		expect(localStorage.getItem(SEEDED_KEY) === null).toBe(true);

		// The pair: an unread row's menu offers read instead.
		await chooseMenuAction(container, "marvin", "menu-read");
		expect(container.querySelector(".gui-bot-row-unread") === null).toBe(true);
		expect(Number(localStorage.getItem(SEEDED_KEY))).toBeGreaterThan(9_999);
		localStorage.removeItem(SEEDED_KEY);
	});

	it("opens the mini window for the row's session and copies its id", async () => {
		const opened: Array<string | undefined> = [];
		const copied: string[] = [];
		(window as unknown as { electronAPI?: unknown }).electronAPI = {
			openMiniChat: async (sessionId?: string) => {
				opened.push(sessionId);
				return true;
			},
			copyText: async (text: string) => {
				copied.push(text);
				return true;
			},
		};
		try {
			const row = fullIdentity({ id: "marvin", currentSessionId: "sess-42" });
			const { rpc } = menuRpc([row]);
			const container = await mount(<BotLanePanel rpc={rpc as never} />);
			await chooseMenuAction(container, "marvin", "menu-mini");
			expect(opened).toEqual(["sess-42"]);
			await chooseMenuAction(container, "marvin", "menu-copy-session");
			expect(copied).toEqual(["sess-42"]);
		} finally {
			delete (window as unknown as { electronAPI?: unknown }).electronAPI;
		}
	});

	it("offers neither mini nor copy on a row with no session", async () => {
		const row = fullIdentity({ id: "marvin", currentSessionId: undefined });
		const { rpc } = menuRpc([row]);
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		await openMenu(container, "marvin");
		expect(document.querySelector("[data-bot-action='menu-mini']") === null).toBe(true);
		expect(document.querySelector("[data-bot-action='menu-copy-session']") === null).toBe(true);
	});

	it("the main bot's menu replaces the mark with a chosen other bot; pins untouched", async () => {
		const chief = fullIdentity({ id: "chief", name: "Chief", main: true, pinned: true });
		const heir = fullIdentity({ id: "heir", name: "Heir", pinned: false });
		const { rpc, calls } = menuRpc([chief, heir]);
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		// Chief is a tile; its menu opens from the tile's context menu path via
		// the row list entry seeded by selection — use the row verb on heir's
		// row first to prove the non-main form, then chief's tile context menu.
		await openMenu(container, "heir");
		expect(document.querySelector("[data-bot-action='menu-main']") !== null).toBe(true);
		expect(document.querySelector("[data-bot-action='menu-replace-main']") === null).toBe(true);
		// Toggle the heir menu closed before opening the chief's.
		await click(container.querySelector<HTMLElement>("[data-bot-id='heir'] [data-bot-action='more']")!);
		await flush(2);
		const chiefTile = container.querySelector<HTMLElement>("[data-bot-id='chief']")!;
		await act(async () => {
			chiefTile.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
		});
		await flush(4);
		const replace = document.querySelector<HTMLElement>("[data-bot-action='menu-replace-main']");
		expect(replace !== null).toBe(true);
		// W447: ONE menu entry — the candidates live in a dialog (DS Bot parity),
		// not as a flat fan of "Replace main with X" rows.
		expect(document.querySelectorAll("[data-bot-action='menu-replace-main']").length).toBe(1);
		expect(replace?.getAttribute("data-bot-replace-target") === null).toBe(true);
		expect(document.querySelector("[data-bot-action='menu-main']") === null).toBe(true);
		await click(replace!);
		const dialog = document.querySelector<HTMLElement>(
			`[role="dialog"][aria-label="${t("agents.botsReplaceMain")}"]`,
		);
		expect(dialog !== null).toBe(true);
		const candidates = [...dialog!.querySelectorAll<HTMLElement>("[data-replace-candidate]")];
		// Only the OTHER bot is offered: the current main steps down, it cannot
		// be picked to replace itself.
		expect(candidates.map(node => node.getAttribute("data-replace-candidate"))).toEqual(["heir"]);
		expect(candidates[0]!.querySelector(".gui-replace-main-name")?.textContent).toBe("Heir");
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([]);
		await click(candidates[0]!);
		// DialogFrame keeps a closing dialog mounted for its 180ms exit.
		await flush(24);
		// The pick closes the dialog and sends exactly one promotion write, with
		// no pin writes on either side.
		expect(document.querySelector(`[role="dialog"][aria-label="${t("agents.botsReplaceMain")}"]`) === null).toBe(
			true,
		);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([
			{ method: "bot.flags", params: { id: "heir", main: true } },
		]);
	});
});

describe("BotLanePanel drag", () => {
	/** A `DataTransfer` stand-in: the panel reads `types`, calls `setData` on the
	 *  source and the zone reads the id back. happy-dom's `DragEvent` drops the
	 *  `dataTransfer` init member, so the event is built and the member attached
	 *  — React forwards it as the synthetic event's own property. */
	function transfer(types: string[] = ["application/x-musepi-bot"]): DataTransfer {
		const data = new Map<string, string>();
		return {
			types,
			effectAllowed: "move",
			dropEffect: "move",
			setData: (type: string, value: string) => void data.set(type, value),
			getData: (type: string) => data.get(type) ?? "",
		} as unknown as DataTransfer;
	}

	function drag(type: string, dataTransfer: DataTransfer): Event {
		const event = new Event(type, { bubbles: true });
		Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
		return event;
	}

	it("pins a row dragged into the tile row and unpins a tile dragged out", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const list = [fullIdentity({ id: "a" }), fullIdentity({ id: "b", pinned: true })];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "bot.list" ? list : { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tiles = container.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
		const listZone = container.querySelector<HTMLElement>("[data-bot-zone='list']")!;

		// Row `a` is not pinned: dragging it up and dropping on the tile row sets
		// the pin, which is the whole meaning of that zone.
		const row = listZone.querySelector<HTMLElement>("[data-bot-id='a']")!;
		const into = transfer();
		await act(async () => row.dispatchEvent(drag("dragstart", into)));
		await flush(2);
		await act(async () => tiles.dispatchEvent(drag("dragover", into)));
		await flush(2);
		// The dragged bot previews itself in the tile row: the row IS the pinned
		// zone, so it shows what the drop adds rather than describing it.
		const ghost = container.querySelector<HTMLElement>("[data-bot-ghost]");
		expect(ghost?.dataset.botGhost).toBe("a");
		await act(async () => tiles.dispatchEvent(drag("drop", into)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([
			{ method: "bot.flags", params: { id: "a", pinned: true } },
		]);

		// The reverse: tile `b` dropped on the list unpins it.
		const tile = tiles.querySelector<HTMLElement>("[data-bot-id='b']")!;
		const out = transfer();
		await act(async () => tile.dispatchEvent(drag("dragstart", out)));
		await flush(2);
		await act(async () => listZone.dispatchEvent(drag("drop", out)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.flags").at(-1)).toEqual({
			method: "bot.flags",
			params: { id: "b", pinned: false },
		});
	});

	it("the main bot drags between partitions like any bot, keeping its main mark", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "bot.list"
					? [fullIdentity({ id: "chief", main: true, pinned: true }), fullIdentity({ id: "a" })]
					: { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tiles = container.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
		const listZone = container.querySelector<HTMLElement>("[data-bot-zone='list']")!;
		const chiefTile = tiles.querySelector<HTMLElement>("[data-bot-id='chief']")!;
		// Main and pin are independent: the tile drags like any other bot's,
		// and the drop writes only the pin — the main mark never travels.
		expect(chiefTile.getAttribute("draggable")).toBe("true");
		const out = transfer();
		await act(async () => chiefTile.dispatchEvent(drag("dragstart", out)));
		await flush(2);
		await act(async () => listZone.dispatchEvent(drag("drop", out)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([
			{ method: "bot.flags", params: { id: "chief", pinned: false } },
		]);
		const row = listZone.querySelector<HTMLElement>("[data-bot-id='chief']");
		expect(row !== null).toBe(true);
		expect(row?.querySelector(".gui-bot-row-main") !== null).toBe(true);
	});

	it("surfaces the hidden zone only while a hideable bot is dragged; the main bot never opens it", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "bot.list"
					? [fullIdentity({ id: "chief", main: true, pinned: true }), fullIdentity({ id: "a", pinned: false })]
					: { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		// At rest the lane runs to the panel foot: no hidden zone, no label.
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);

		// Dragging the main bot: it cannot be hidden, so the zone never appears.
		const chiefTile = container.querySelector<HTMLElement>("[data-bot-zone='tiles'] [data-bot-id='chief']")!;
		const mainDrag = transfer();
		await act(async () => chiefTile.dispatchEvent(drag("dragstart", mainDrag)));
		await flush(2);
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);
		await act(async () => chiefTile.dispatchEvent(drag("dragend", mainDrag)));
		await flush(4);
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([]);

		// Dragging a plain row: the zone appears armed at the panel foot and
		// accepts the drop, then leaves with the gesture.
		const row = container.querySelector<HTMLElement>("[data-bot-zone='list'] [data-bot-id='a']")!;
		const into = transfer();
		await act(async () => row.dispatchEvent(drag("dragstart", into)));
		await flush(2);
		const hiddenZone = container.querySelector<HTMLElement>("[data-bot-zone='hidden']");
		expect(hiddenZone !== null).toBe(true);
		expect(hiddenZone!.classList.contains("gui-bot-drop-hidden--armed")).toBe(true);
		expect(hiddenZone!.closest(".gui-side-panel-scroll") === null).toBe(true);
		expect(hiddenZone!.textContent?.trim()).toBe(t("agents.botsDropToHide"));
		await act(async () => hiddenZone!.dispatchEvent(drag("drop", into)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([
			{ method: "bot.flags", params: { id: "a", hidden: true } },
		]);
		// The row leaves the plain list at once (search still finds it).
		expect(container.querySelector("[data-bot-zone='list'] [data-bot-id='a']") === null).toBe(true);
		await act(async () => row.dispatchEvent(drag("dragend", into)));
		await flush(4);
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);
	});

	it("does not surface the hidden zone for an already hidden bot found through search", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list"
					? [
							fullIdentity({ id: "chief", main: true, pinned: true }),
							fullIdentity({ id: "secret", name: "Secret Bot", hidden: true }),
						]
					: { ok: true },
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const search = container.querySelector<HTMLInputElement>(".gui-bot-lane-search input")!;
		await typeInto(search, "Secret");
		await flush(3);
		const row = container.querySelector<HTMLElement>("[data-bot-id='secret']")!;
		expect(row !== null).toBe(true);
		const dt = transfer();
		await act(async () => row.dispatchEvent(drag("dragstart", dt)));
		await flush(2);
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);
		await act(async () => row.dispatchEvent(drag("dragend", dt)));
		await flush(2);
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);
	});

	it("settled tile hover shows the preview card after 350ms, never during a drag", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list"
					? [
							fullIdentity({
								id: "a",
								pinned: true,
								activity: { text: "latest reply text", working: false, updatedAt: 5 },
							}),
							fullIdentity({ id: "b", pinned: true, activity: null }),
						]
					: { ok: true },
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tileA = container.querySelector<HTMLElement>("[data-bot-tile='pinned'][data-bot-id='a']")!;
		await act(async () => {
			tileA.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
		});
		await flush(2);
		expect(document.querySelector("[data-bot-tile-preview]") === null).toBe(true);
		await flush(40);
		// The card renders through the floating-menu portal: it must NOT live
		// inside the tile button or the tiles grid (both clip it — the grid
		// is its own scroll box), it floats in the portal layer instead.
		const preview = document.querySelector<HTMLElement>("[data-bot-tile-preview]");
		expect(preview !== null).toBe(true);
		expect(preview?.textContent).toContain("latest reply text");
		expect(preview?.closest("[data-bot-zone='tiles']") === null).toBe(true);
		expect(tileA.contains(preview)).toBe(false);
		expect(preview?.closest(".gui-bot-tile-preview-shell") !== null).toBe(true);

		// Leaving clears it; re-entering and starting a drag never settles one.
		await act(async () => {
			tileA.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
		});
		await flush(2);
		expect(document.querySelector("[data-bot-tile-preview]") === null).toBe(true);
		const into = transfer();
		await act(async () => {
			tileA.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			tileA.dispatchEvent(drag("dragstart", into));
		});
		await flush(40);
		expect(document.querySelector("[data-bot-tile-preview]") === null).toBe(true);
	});

	it("keeps the ghost preview until the pin write lands, so the row never re-centres twice", async () => {
		// Tiles are the pinned set only (main is unpinned here, so it stays a
		// row): the column count the ghost holds is 1, not main-plus-one.
		// The drop clears the drag at once, but the daemon answers later. If the
		// preview died with the drag, `--tile-cols` collapsed for the length of
		// the RPC (the main tile jumped right) and the committed tile jumped it
		// back — measured as the tile row re-centring twice for one gesture.
		const flags = Promise.withResolvers<{ ok: true }>();
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") {
					return [fullIdentity({ id: "chief", main: true }), fullIdentity({ id: "a" })];
				}
				if (method === "bot.flags") return flags.promise;
				return { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tiles = container.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
		const row = container.querySelector<HTMLElement>("[data-bot-zone='list'] [data-bot-id='a']")!;
		const into = transfer();
		await act(async () => row.dispatchEvent(drag("dragstart", into)));
		await flush(2);
		await act(async () => tiles.dispatchEvent(drag("dragover", into)));
		await flush(2);
		expect(container.querySelector<HTMLElement>("[data-bot-ghost]")?.dataset.botGhost).toBe("a");
		expect(tiles.style.getPropertyValue("--tile-cols").trim()).toBe("1");

		await act(async () => tiles.dispatchEvent(drag("drop", into)));
		await flush(2);
		// The write is still in flight: the ghost holds the column the drop will
		// take, and no tile exists yet.
		expect(container.querySelector<HTMLElement>("[data-bot-ghost]")?.dataset.botGhost).toBe("a");
		expect(tiles.style.getPropertyValue("--tile-cols").trim()).toBe("1");
		expect(container.querySelector("[data-bot-tile='pinned'][data-bot-id='a']") !== null).toBe(false);

		flags.resolve({ ok: true });
		await flush(4);
		expect(container.querySelector("[data-bot-tile='pinned'][data-bot-id='a']") !== null).toBe(true);
		expect(container.querySelector("[data-bot-ghost]") !== null).toBe(false);
		expect(tiles.style.getPropertyValue("--tile-cols").trim()).toBe("1");
	});

	it("refuses a foreign payload, so a text drag never pins anything", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "bot.list" ? [fullIdentity({ id: "a" })] : { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tiles = container.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
		const text = transfer(["text/plain"]);
		await act(async () => tiles.dispatchEvent(drag("dragover", text)));
		await act(async () => tiles.dispatchEvent(drag("drop", text)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([]);
	});

	/**
	 * The three failures a real gesture produced, none of which the synthetic
	 * event above could see: it awaited a commit between `dragstart` and
	 * `dragover`, so the zone always read a settled `draggingId`, and it never
	 * crossed a child on the way in.
	 */
	it("answers the FIRST dragover, before React commits the drag's state", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "bot.list" ? [fullIdentity({ id: "a" })] : { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tiles = container.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
		const row = container.querySelector<HTMLElement>("[data-bot-id='a']")!;
		const into = transfer();

		// One task: `dragstart` and `dragover` before React has re-rendered. A
		// zone that reads `draggingId` from state refuses this move, never calls
		// `preventDefault`, and the drop lands nowhere.
		await act(async () => {
			row.dispatchEvent(drag("dragstart", into));
			tiles.dispatchEvent(drag("dragover", into));
		});
		await flush(2);
		expect(tiles.classList.contains("gui-bot-tiles--over")).toBe(true);
		expect(container.querySelector<HTMLElement>("[data-bot-ghost]")?.dataset.botGhost).toBe("a");

		await act(async () => tiles.dispatchEvent(drag("drop", into)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([
			{ method: "bot.flags", params: { id: "a", pinned: true } },
		]);
	});

	it("keeps the zone lit while the pointer crosses its own children", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list" ? [fullIdentity({ id: "a" }), fullIdentity({ id: "b", pinned: true })] : { ok: true },
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tiles = container.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
		const child = tiles.querySelector<HTMLElement>("[data-bot-id='b']")!;
		const row = container.querySelector<HTMLElement>("[data-bot-id='a']")!;
		const into = transfer();
		await act(async () => row.dispatchEvent(drag("dragstart", into)));
		await flush(2);
		await act(async () => tiles.dispatchEvent(drag("dragover", into)));
		await flush(2);
		expect(tiles.classList.contains("gui-bot-tiles--over")).toBe(true);

		// Crossing from the zone onto a tile inside it: Chromium fires
		// `dragleave` on the tile with a null `relatedTarget`, which bubbles.
		await act(async () => tiles.dispatchEvent(drag("dragenter", into)));
		await act(async () => child.dispatchEvent(drag("dragenter", into)));
		await act(async () => child.dispatchEvent(drag("dragleave", into)));
		await flush(2);
		expect(tiles.classList.contains("gui-bot-tiles--over")).toBe(true);

		// Leaving the zone entirely is still a departure.
		await act(async () => tiles.dispatchEvent(drag("dragleave", into)));
		await flush(2);
		expect(tiles.classList.contains("gui-bot-tiles--over")).toBe(false);
	});

	it("gives the unpin zone a target when every bot is pinned", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "bot.list" ? [fullIdentity({ id: "a", pinned: true })] : { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const tiles = container.querySelector<HTMLElement>("[data-bot-zone='tiles']")!;
		const listZone = container.querySelector<HTMLElement>("[data-bot-zone='list']")!;
		const tile = tiles.querySelector<HTMLElement>("[data-bot-id='a']")!;
		const out = transfer();
		await act(async () => tile.dispatchEvent(drag("dragstart", out)));
		await flush(2);
		await act(async () => listZone.dispatchEvent(drag("dragover", out)));
		await flush(2);
		// The section had no rows, so without the hint it had no height and a
		// real pointer found nothing to drop on.
		expect(listZone.classList.contains("gui-bot-list--armed")).toBe(true);
		expect(container.querySelector("[data-bot-unpin-hint]") !== null).toBe(true);

		await act(async () => listZone.dispatchEvent(drag("drop", out)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.flags").at(-1)).toEqual({
			method: "bot.flags",
			params: { id: "a", pinned: false },
		});
	});

	it("keeps the hide zone outside the scroll column and moves a bot between sections and ungrouped", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		let sections = [{ id: "s1", name: "Alpha", botIds: [] as string[] }];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list")
					return [fullIdentity({ id: "a", name: "A" }), fullIdentity({ id: "b", name: "B" })];
				if (method === "group.list") return [];
				if (method === "bot.sections") return sections;
				if (method === "bot.sectionsSave") {
					sections = (params as { sections: typeof sections }).sections;
					return sections;
				}
				return { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		expect(container.querySelector("[data-bot-zone='hidden']") === null).toBe(true);
		const row = container.querySelector<HTMLElement>("[data-bot-id='a']")!;
		const dragData = transfer();
		await act(async () => row.dispatchEvent(drag("dragstart", dragData)));
		await flush(2);
		const hiddenZone = container.querySelector<HTMLElement>("[data-bot-zone='hidden']");
		expect(hiddenZone !== null).toBe(true);
		expect(hiddenZone!.closest(".gui-side-panel-scroll") === null).toBe(true);
		expect(hiddenZone!.textContent?.trim()).toBe(t("agents.botsDropToHide"));
		const header = container.querySelector<HTMLElement>("[data-bot-section='s1']")!;
		expect(header.classList.contains("gui-bot-section-title--armed")).toBe(true);
		await act(async () => header.dispatchEvent(drag("dragover", dragData)));
		await flush(2);
		expect(header.classList.contains("gui-bot-section-title--over")).toBe(true);
		await act(async () => header.dispatchEvent(drag("drop", dragData)));
		await flush(6);
		expect(calls.filter(call => call.method === "bot.sectionsSave").at(-1)?.params).toEqual({
			sections: [{ id: "s1", name: "Alpha", botIds: ["a"] }],
		});

		// Now a is the only member and the ungrouped header exists empty while
		// dragging; dropping there removes it from every section.
		const rowIn = container.querySelector<HTMLElement>(
			"[data-bot-section='s1'] ~ [data-bot-id='a'], [data-bot-id='a']",
		)!;
		const out = transfer();
		await act(async () => rowIn.dispatchEvent(drag("dragstart", out)));
		await flush(2);
		const ungrouped = container.querySelector<HTMLElement>("[data-bot-group='unsectioned']")!;
		expect(ungrouped !== null).toBe(true);
		await act(async () => ungrouped.dispatchEvent(drag("dragover", out)));
		await flush(2);
		expect(ungrouped.classList.contains("gui-bot-section-title--over")).toBe(true);
		await act(async () => ungrouped.dispatchEvent(drag("drop", out)));
		await flush(6);
		expect(calls.filter(call => call.method === "bot.sectionsSave").at(-1)?.params).toEqual({
			sections: [{ id: "s1", name: "Alpha", botIds: [] }],
		});

		// Dragging onto the section the bot already belongs to is a no-op.
		const savesBefore = calls.filter(call => call.method === "bot.sectionsSave").length;
		const noopDrag = transfer();
		// b is still ungrouped; a is ungrouped too after the previous move.
		const aRow = container.querySelector<HTMLElement>("[data-bot-id='a']")!;
		await act(async () => aRow.dispatchEvent(drag("dragstart", noopDrag)));
		await flush(2);
		const ungroupedAgain = container.querySelector<HTMLElement>("[data-bot-group='unsectioned']")!;
		expect(ungroupedAgain.classList.contains("gui-bot-section-title--armed")).toBe(false);
		await act(async () => ungroupedAgain.dispatchEvent(drag("drop", noopDrag)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.sectionsSave").length).toBe(savesBefore);
	});

	it("offers section headers to list rows only, never to a pinned tile", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		let sections = [
			{ id: "s1", name: "Alpha", botIds: ["b"] },
			{ id: "s2", name: "Beta", botIds: [] as string[] },
		];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return [fullIdentity({ id: "a", pinned: true }), fullIdentity({ id: "b" })];
				if (method === "group.list") return [];
				if (method === "bot.sections") return sections;
				if (method === "bot.sectionsSave") {
					sections = (params as { sections: typeof sections }).sections;
					return sections;
				}
				return { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const alpha = container.querySelector<HTMLElement>("[data-bot-section='s1']")!;
		const beta = container.querySelector<HTMLElement>("[data-bot-section='s2']")!;

		// A pinned bot lives in the tile grid: sections group list rows, so
		// dragging its tile must not light up headers or store a membership the
		// grid never shows.
		const tile = container.querySelector<HTMLElement>("[data-bot-tile][data-bot-id='a']")!;
		const tileDrag = transfer();
		await act(async () => tile.dispatchEvent(drag("dragstart", tileDrag)));
		await flush(2);
		expect(beta.classList.contains("gui-bot-section-title--armed")).toBe(false);
		await act(async () => beta.dispatchEvent(drag("dragover", tileDrag)));
		await flush(2);
		expect(beta.classList.contains("gui-bot-section-title--over")).toBe(false);
		await act(async () => beta.dispatchEvent(drag("drop", tileDrag)));
		await flush(4);
		expect(calls.filter(call => call.method === "bot.sectionsSave")).toEqual([]);

		// The list row that sections actually group is the drag that owns them:
		// Beta arms as a target, its own group Alpha does not, and the drop moves.
		const row = container.querySelector<HTMLElement>("[data-bot-zone='list'] [data-bot-id='b']")!;
		const rowDrag = transfer();
		await act(async () => row.dispatchEvent(drag("dragstart", rowDrag)));
		await flush(2);
		expect(alpha.classList.contains("gui-bot-section-title--armed")).toBe(false);
		expect(beta.classList.contains("gui-bot-section-title--armed")).toBe(true);
		await act(async () => beta.dispatchEvent(drag("dragover", rowDrag)));
		await flush(2);
		expect(beta.classList.contains("gui-bot-section-title--over")).toBe(true);
		await act(async () => beta.dispatchEvent(drag("drop", rowDrag)));
		await flush(6);
		expect(calls.filter(call => call.method === "bot.sectionsSave").at(-1)?.params).toEqual({
			sections: [
				{ id: "s1", name: "Alpha", botIds: [] },
				{ id: "s2", name: "Beta", botIds: ["b"] },
			],
		});
	});
});

describe("BotLanePanel delete and first run", () => {
	it("asks before deleting, and removes the row only after the daemon answers", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const closed: string[] = [];
		let list = [fullIdentity({ id: "a", name: "A" }), fullIdentity({ id: "b", name: "B" })];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return list;
				if (method === "session.list") {
					return [{ id: "session-b", agentRole: { id: "bot", ownerId: "b", name: "B" } }];
				}
				if (method === "bot.delete") {
					list = list.filter(bot => bot.id !== "b");
					return { ok: true };
				}
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} onCloseSession={id => closed.push(id)} />
			</PromptProvider>,
		);
		// Delete lives in the row's action menu, not as an inline verb, and the
		// row is still there after opening it: a delete is a confirmed write,
		// never a click that removes something before the daemon agrees.
		await chooseMenuAction(container, "b", "menu-delete");
		expect(container.querySelector("[data-bot-id='b']") !== null).toBe(true);
		// The confirm dialog is portalled to the body, not nested in the panel.
		const confirmButton = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button => button.textContent?.trim() === t("agents.botsDelete"),
		);
		expect(confirmButton !== undefined).toBe(true);
		await click(confirmButton!);
		// The confirm closes over 180ms before it settles the promise, so the
		// delete only starts after that exit — a shorter wait reads as a no-op.
		await flush(30);
		expect(calls.filter(call => call.method === "bot.delete")).toEqual([
			{ method: "bot.delete", params: { id: "b" } },
		]);
		expect(container.querySelector("[data-bot-id='b']") === null).toBe(true);
		// The chat tab for that bot's session must close with the identity.
		expect(closed).toEqual(["session-b"]);
	});

	it("a stale in-flight poll cannot resurrect a deleted bot, and its pinned tile leaves immediately", async () => {
		let listCalls = 0;
		let staleResolve: ((value: BotIdentity[]) => void) | undefined;
		let listener: ((event: { payload?: { type?: string } }) => void) | undefined;
		const list = [fullIdentity({ id: "a", name: "A" }), fullIdentity({ id: "b", name: "B", pinned: true })];
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") {
					listCalls += 1;
					if (listCalls === 1) return list;
					if (listCalls === 2) {
						return new Promise<BotIdentity[]>(resolve => {
							staleResolve = resolve;
						});
					}
					return [{ ...list[0]! }];
				}
				if (method === "session.list") {
					return [{ id: "session-b", agentRole: { id: "bot", ownerId: "b", name: "B" } }];
				}
				if (method === "bot.sections" || method === "group.list") return [];
				return { ok: true };
			},
			addEventListener: (fn: (event: { payload?: { type?: string } }) => void) => {
				listener = fn;
				return () => {};
			},
		};
		const closed: string[] = [];
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} onCloseSession={id => closed.push(id)} />
			</PromptProvider>,
		);
		const visibleIds = (): string[] =>
			[...container.querySelectorAll<HTMLElement>("[data-bot-id]")].map(row => row.dataset.botId ?? "");
		expect(visibleIds().sort()).toEqual(["a", "b"]);
		expect(container.querySelector("[data-bot-id='b']")?.hasAttribute("data-bot-tile")).toBe(true);

		// A poll starts before the delete and stays in flight.
		await act(async () => listener?.({ payload: { type: "bots.changed" } }));
		await flush(2);
		expect(listCalls).toBe(2);

		// Pinned bots live in the tile zone (no inline "more" button): their
		// action menu opens from the context menu.
		const tileB = container.querySelector<HTMLElement>("[data-bot-id='b']")!;
		await act(async () =>
			tileB.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 120 }),
			),
		);
		await flush(4);
		await click(document.querySelector<HTMLElement>(".gui-menu-popup [data-bot-action='menu-delete']"));
		const confirmButton = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button => button.textContent?.trim() === t("agents.botsDelete"),
		);
		expect(confirmButton !== undefined).toBe(true);
		await click(confirmButton!);
		await flush(30);
		// The pinned tile and row are both gone the moment the daemon answers.
		expect(visibleIds().sort()).toEqual(["a"]);
		expect(closed).toEqual(["session-b"]);

		// The older poll now resolves with the deleted bot still in its list:
		// it is stale and must be ignored, not put the tile back.
		await act(async () => staleResolve?.(list));
		await flush(8);
		expect(visibleIds().sort()).toEqual(["a"]);
		expect(container.querySelector("[data-bot-id='b']") === null).toBe(true);
	});

	it("closes EVERY session of the deleted bot, the current part last", async () => {
		// A bot with conversation parts owns several sessions; the daemon
		// tears them all down on delete. Closing only the first listed row
		// left the OPEN session (the current part, listed second here)
		// selected in the shell, still showing the deleted bot. The current
		// part closes LAST so the host's neighbour activation can never
		// resurrect a sibling part that is also being deleted.
		const closed: string[] = [];
		const rpc = {
			request: async (method: string) =>
				method === "bot.list"
					? [
							fullIdentity({ id: "a", name: "A" }),
							fullIdentity({ id: "b", name: "B", currentSessionId: "session-b2" }),
						]
					: method === "session.list"
						? [
								{ id: "session-b1", agentRole: { id: "bot", ownerId: "b", name: "B" } },
								{ id: "session-b2", agentRole: { id: "bot", ownerId: "b", name: "B" } },
								{ id: "session-x", agentRole: { id: "bot", ownerId: "other", name: "Other" } },
							]
						: { ok: true },
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} onCloseSession={id => closed.push(id)} />
			</PromptProvider>,
		);
		await chooseMenuAction(container, "b", "menu-delete");
		const confirmButton = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button => button.textContent?.trim() === t("agents.botsDelete"),
		)!;
		await click(confirmButton);
		await flush(30);
		expect(closed).toEqual(["session-b1", "session-b2"]);
	});

	it("still closes the current part when the session list read fails", async () => {
		// The pre-delete session.list read is best-effort (its failure must
		// not block the delete), but the identity itself names the current
		// part — that session is the one the shell has open, so it closes
		// even when the list read gave nothing usable.
		const closed: string[] = [];
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list")
					return [fullIdentity({ id: "b", name: "B", currentSessionId: "session-b-live" })];
				if (method === "session.list") throw new Error("list unavailable");
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} onCloseSession={id => closed.push(id)} />
			</PromptProvider>,
		);
		await chooseMenuAction(container, "b", "menu-delete");
		const confirmButton = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button => button.textContent?.trim() === t("agents.botsDelete"),
		)!;
		await click(confirmButton);
		await flush(30);
		expect(closed).toEqual(["session-b-live"]);
	});

	it("hides the delete action on the main bot", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list" ? [fullIdentity({ id: "chief", main: true })] : { ok: true },
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		// An unpinned main bot is a row now; its verb list reads beside it, and
		// opening that menu must still offer no delete.
		expect(container.querySelector("[data-bot-id='chief'] [data-bot-action='more']") !== null).toBe(true);
		expect(container.querySelector(".gui-bot-row-main") !== null).toBe(true);
		await click(container.querySelector<HTMLElement>("[data-bot-id='chief'] [data-bot-action='more']")!);
		await flush(4);
		expect(document.querySelector("[data-bot-action='menu-delete']") === null).toBe(true);
	});

	it("lists the actual consequences in the delete confirm (photo, kept workspace, session count)", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list"
					? [fullIdentity({ id: "b", name: "B", avatar: "photo", workspace: "/tmp/b-work" })]
					: method === "session.list"
						? [
								{ id: "session-b1", agentRole: { id: "bot", ownerId: "b", name: "B" } },
								{ id: "session-b2", agentRole: { id: "bot", ownerId: "b", name: "B" } },
								{ id: "session-x", agentRole: { id: "bot", ownerId: "other", name: "Other" } },
							]
						: { ok: true },
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} />
			</PromptProvider>,
		);
		await chooseMenuAction(container, "b", "menu-delete");
		const body = document.querySelector(".gui-dialog-body")?.textContent ?? "";
		expect(body).toContain(t("agents.botsDeleteConsequenceIdentity"));
		expect(body).toContain(t("agents.botsDeleteConsequenceSessionsCount", { count: "2" }));
		expect(body).toContain(t("agents.botsDeleteConsequenceMemoryRoutines"));
		expect(body).toContain(t("agents.botsDeleteConsequenceAvatar"));
		expect(body).toContain(t("agents.botsDeleteConsequenceWorkspaceKept", { path: "/tmp/b-work" }));
		expect(body).not.toContain(t("agents.botsDeleteConsequencePrivate"));
		const cancel = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button => button.textContent?.trim() === t("settings.cancel"),
		)!;
		await click(cancel);
		await flush(20);
	});

	it("notes on a private bot that its conversations are deleted too, nothing archived", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list"
					? [
							fullIdentity({
								id: "vault",
								name: "Vault",
								private: true,
								avatar: "punk:notes",
								workspace: undefined,
							}),
						]
					: method === "session.list"
						? [{ id: "session-v", agentRole: { id: "bot", ownerId: "vault", name: "Vault" } }]
						: { ok: true },
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} />
			</PromptProvider>,
		);
		await chooseMenuAction(container, "vault", "menu-delete");
		const body = document.querySelector(".gui-dialog-body")?.textContent ?? "";
		expect(body).toContain(t("agents.botsDeleteConsequencePrivate"));
		// No photo face and no explicit workspace: neither line is claimed.
		expect(body).not.toContain(t("agents.botsDeleteConsequenceAvatar"));
		expect(body).toContain(t("agents.botsDeleteConsequenceWorkspace"));
		const cancel = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button => button.textContent?.trim() === t("settings.cancel"),
		)!;
		await click(cancel);
		await flush(20);
	});

	it("points at the column's first run when the lane has no bots", async () => {
		const rpc = { request: async (method: string) => (method === "bot.list" ? [] : { ok: true }) };
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		// The full intro is a PAGE in the main column (`BotLaneFirstRun`); a
		// 260px panel only says where the door is. What the panel still owns is
		// that the door is reachable from here.
		expect(container.querySelector("[data-bot-empty-hint]") !== null).toBe(true);
		expect(container.textContent).toContain(t("agents.botsEmptySeeMain"));
		expect(container.querySelector("[data-bot-action='create-first']") !== null).toBe(true);
		// …and it is NOT the page: a mark, a heading and three routes in this
		// column read as a notice nobody dismisses.
		expect(container.querySelector(".gui-bot-firstrun") === null).toBe(true);
	});
});

describe("BotLanePanel settings entry", () => {
	it("menu settings deep-links to Settings → Bot instead of opening the modal", async () => {
		// One management surface: an existing bot is edited in the settings
		// section's shared pane; the modal stays the create form only. The
		// click must dispatch the bot deep link and open NO dialog.
		const rpc = {
			request: async (method: string) =>
				method === "bot.list" ? [fullIdentity({ id: "b", name: "B" })] : { ok: true },
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const seen: string[] = [];
		const onOpen = (e: Event): void => {
			seen.push(String((e as CustomEvent).detail ?? ""));
		};
		window.addEventListener("musepi-gui-open-bot-settings", onOpen);
		try {
			await chooseMenuAction(container, "b", "menu-settings");
		} finally {
			window.removeEventListener("musepi-gui-open-bot-settings", onOpen);
		}
		expect(seen).toEqual(["b"]);
		expect(document.querySelector(".gui-dialog") === null).toBe(true);
	});
});

describe("BotLanePanel create", () => {
	it("suggests a free name so the dialog is one Enter press", () => {
		expect(suggestBotName([])).toBe("Bot");
		expect(suggestBotName([{ name: "Bot" }])).toBe("Bot 2");
		// Names, not ids: two bots may slug alike while reading differently.
		expect(suggestBotName([{ name: "Hagen·统筹" }, { name: "Bot" }, { name: "Bot 2" }])).toBe("Bot 3");
	});

	it("pre-fills the prompt and opens the new bot's conversation", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return [];
				if (method === "session.create") return { sessionId: "session-new" };
				return { ok: true };
			},
		};
		const opened: string[] = [];
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} onOpenSession={id => opened.push(id)} />
			</PromptProvider>,
		);

		await click(container.querySelector<HTMLElement>("[data-bot-action='create-first']")!);
		await flush(4);
		const input = document.querySelector<HTMLInputElement>(".gui-dialog input")!;
		// The field arrives filled: creating is not a naming exercise.
		expect(input.value).toBe("Bot");
		const ok = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button =>
				button.textContent?.trim() === t("agents.botsCreateConfirm") ||
				button.textContent?.trim() === t("agents.botsCreate") ||
				button.textContent?.trim() === t("settings.confirm"),
		)!;
		await click(ok);
		await flush(30);

		expect(calls.some(call => call.method === "bot.upsert" && (call.params as { name: string }).name === "Bot")).toBe(
			true,
		);
		// The first bot becomes the main one, under the id minted for it…
		const upsert = calls.find(call => call.method === "bot.upsert");
		const createdId =
			upsert?.params && typeof upsert.params === "object" && "id" in upsert.params ? String(upsert.params.id) : "";
		expect(createdId).toMatch(/^bot-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([
			{ method: "bot.flags", params: { id: createdId, main: true } },
		]);
		// …and its conversation opens, the reference's announcement.
		expect(calls.filter(call => call.method === "session.create")).toEqual([
			{ method: "session.create", params: { botId: createdId } },
		]);
		expect(opened).toEqual(["session-new"]);
	}, 15_000);
});

describe("BotSettingsDialog", () => {
	function settingsRpc() {
		const calls: Array<{ method: string; params: unknown }> = [];
		const current: BotIdentity = {
			id: "marvin",
			name: "Marvin",
			preset: "chat",
			model: "mock/old-model",
			workspace: "/tmp/marvin",
			pinned: true,
		};
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return current;
				// The real route is flat rows with `provider`; the dialog derives
				// `provider/id` from them. A grouped fixture would let the picker
				// pass while the daemon's own shape went unread.
				if (method === "models.listAvailable")
					return [{ id: "new-model", name: "New", provider: "mock", providerLabel: "Mock" }];
				if (method === "presets.list") return { modes: [{ id: "chat", label: "Chat" }] };
				return { ok: true };
			},
		};
		return { rpc, calls, current };
	}

	it("shows every identity field the list has no room for", async () => {
		const { rpc } = settingsRpc();
		const container = await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ model: "mock/old-model" })}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		// The dialog exists because the lane's rows cannot carry these; a field
		// missing here has no UI at all, since `bot.upsert` is the only write.
		const labels = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-label")].map(l => l.textContent);
		expect(labels).toEqual([
			t("agents.botsFieldDescription"),
			t("agents.botsChatBackground"),
			t("agents.botsFieldModel"),
			t("agents.botsFieldPreset"),
			t("agents.botsWorkspace"),
			// Code mode is the lane-policy exception, shown to existing bots
			// only (creation asks identity, not restrictions).
			t("agents.botCodeModeSection"),
			// Execution surface ("Works on"), orthogonal to daemon host ("Lives on host").
			t("agents.botWorkSurfaceSection"),
			// Desktop-control tier, same existing-bots-only rules as code mode.
			t("agents.botControlSection"),
			t("agents.botsPersona"),
			// What the bot remembers: the reference's Memory panel, read-only
			// because the bot is the writer.
			t("agents.botsMemory"),
			// Placement is one heading over two switches, not two more fields:
			// the switches write on their own, so placing a bot never means
			// re-saving the model or the folder with it.
			t("agents.botsPlacement"),
			// The routines summary: read-only, so it is a label like the others
			// but adds no input — see the input count below.
			t("agents.groupRoutines"),
		]);
		// The hero carries name and title only; description is a body text
		// field in the same row language as the pickers. It uses the shared
		// `.gui-input` control, not a handwritten settings class; the workspace
		// field is the shared directory picker, not a text input.
		expect(container.ownerDocument.querySelectorAll("input.gui-input").length).toBe(3);
		expect(container.ownerDocument.querySelector("[data-workspace-picker]") !== null).toBe(true);
		expect(container.ownerDocument.querySelectorAll(".gui-bot-settings-name-input").length).toBe(1);
		expect(container.ownerDocument.querySelector("input[type='color']") === null).toBe(true);
		// Look lives on the manage-pane avatar, not on this form.
		expect(container.ownerDocument.querySelectorAll("[data-bot-tint]").length).toBe(0);
		expect(container.ownerDocument.querySelector(".gui-bot-look") === null).toBe(true);
		// Model and preset are pickers, not text boxes: each is a trigger holding
		// the identity's stored value, which is the whole point — a bot's model is
		// a catalog identity, so the field must not accept a typed spelling.
		const pickers = [...container.ownerDocument.querySelectorAll<HTMLElement>("[data-bot-picker]")];
		expect(pickers.map(node => node.dataset.botPicker)).toEqual([
			"model",
			"preset",
			"codeMode",
			"workSurface",
			"computerLevel",
		]);
		expect(pickers.map(node => node.dataset.botPickerValue)).toEqual(["mock/old-model", "value-preset", "", "", ""]);
	});

	it("engine picker: the agent rail lands on the current engine, each engine filters the list, undetected rows stay greyed", async () => {
		const rows = [
			{
				id: "opencode",
				name: "OpenCode",
				kind: "acp",
				command: "/usr/bin/opencode",
				detected: true,
				loginState: true,
			},
			{
				id: "codex",
				name: "Codex",
				kind: "codex",
				command: "/usr/bin/codex",
				detected: true,
				loginState: false,
				signIn: "/usr/bin/codex login",
				models: ["gpt-5-codex", "gpt-5-mini"],
			},
			{ id: "kimi", name: "Kimi", kind: "acp", detected: false, loginState: null },
			{
				id: "claude",
				name: "Claude Code",
				kind: "claude",
				command: "/usr/bin/claude",
				detected: true,
				loginState: true,
			},
		];
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return fullIdentity({ id: "marvin", engine: "local:opencode" });
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list" || method === "localAgents.refresh") return rows;
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "marvin", engine: "local:opencode" })}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		const trigger = document.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
		expect(trigger).toBeTruthy();
		await click(trigger);
		await flush(4);
		// Opens on the bound engine's rail category because the stored engine is local.
		for (let i = 0; i < 20 && document.querySelector('[data-bot-picker-category="local:opencode"]') === null; i++) {
			await flush(1);
		}
		const opencodeCategory = document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]')!;
		expect(opencodeCategory.getAttribute("aria-selected")).toBe("true");
		expect(
			document.querySelector<HTMLElement>("[data-bot-picker-category-head]")?.dataset.botPickerCategoryHead,
		).toBe("local:opencode");
		// The stored route selects the CLI-default row directly instead of pinning
		// a raw `local:opencode` row above the list.
		expect(document.querySelector('[data-bot-picker-kind="current"]') === null).toBe(true);
		const opencodeDefault = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].find(
			r => r.dataset.botPickerValue === "local:opencode",
		)!;
		expect(opencodeDefault.className).toContain("gui-bot-picker-option--selected");
		expect(opencodeDefault.textContent).toContain(t("agents.botEngineCliDefault"));
		// Undetected engines keep a rail entry with an off dot; selecting it shows
		// the undetected state and greyed-out rows (never vanish completely).
		const kimiCategory = document.querySelector<HTMLElement>('[data-bot-picker-category="local:kimi"]')!;
		expect(kimiCategory).toBeTruthy();
		expect(kimiCategory.dataset.botPickerCategoryDot).toBe("off");
		await click(kimiCategory);
		await flush(4);
		expect(document.querySelector("[data-bot-picker-category-head]")?.textContent).toContain(
			t("agents.botEngineNotDetected"),
		);
		const kimiRows = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].filter(
			r => r.dataset.botPickerValue?.startsWith("local:kimi") === true,
		);
		expect(kimiRows.length).toBeGreaterThan(0);
		expect(kimiRows.every(r => r.getAttribute("disabled") !== null)).toBe(true);
		// Claude's stream-json driver landed: its rail entry and rows are usable.
		const claudeCategory = document.querySelector<HTMLElement>('[data-bot-picker-category="local:claude"]')!;
		expect(claudeCategory).toBeTruthy();
		await click(claudeCategory);
		await flush(4);
		expect(document.querySelector("[data-bot-picker-category-head]")?.textContent).toContain(
			t("agents.botEngineSignedIn"),
		);
		const claudeDefault = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].find(
			r => r.dataset.botPickerValue === "local:claude",
		)!;
		expect(claudeDefault.getAttribute("disabled") === null).toBe(true);
		// Enumerated models sit beside the CLI-default binding in that engine's category.
		const codexCategory = document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')!;
		await click(codexCategory);
		await flush(4);
		const codexModels = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')]
			.map(r => r.dataset.botPickerValue)
			.filter(v => v?.startsWith("local:codex"));
		expect(codexModels).toEqual(["local:codex", "local:codex/gpt-5-codex", "local:codex/gpt-5-mini"]);
		// The search box filters the current category only, without leaving it.
		const search = document.querySelector<HTMLInputElement>(".gui-bot-picker-input")!;
		await typeInto(search, "gpt-5-mini");
		await flush(4);
		const visibleOptions = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].map(
			r => r.dataset.botPickerValue,
		);
		expect(visibleOptions).toEqual(["local:codex/gpt-5-mini"]);
		expect(
			document.querySelector<HTMLElement>("[data-bot-picker-category-head]")?.dataset.botPickerCategoryHead,
		).toBe("local:codex");
		expect(
			document.querySelector<HTMLElement>('[data-bot-picker-category="local:codex"]')?.getAttribute("aria-selected"),
		).toBe("true");
		// W435: the local tab has ONE footer door to Settings → Models → Local
		// agents (refresh / add / guided sign-in / sign-out / copy sign-in all
		// live there) — none of the old five action buttons survive.
		const footer = document.querySelector<HTMLElement>(".gui-bot-picker-footer--manage");
		const manage = footer?.querySelector<HTMLButtonElement>("[data-bot-engine-manage]");
		expect(manage).toBeTruthy();
		expect(manage?.textContent).toContain(t("agents.botEngineManageLocal"));
		expect(footer?.querySelectorAll("button").length).toBe(1);
		expect(document.querySelector("[data-bot-engine-add]") === null).toBe(true);
		const retired = new Set([
			// W453 retired the old footer keys from the locale; keep their old
			// visible labels (both languages) literal so a hardcoded comeback is
			// still caught. The three kept keys below are used elsewhere (Settings
			// local agents) but must never return as picker footer buttons.
			"Refresh",
			"刷新",
			"Local Agent…",
			"本地 Agent…",
			t("agents.localLoginGuided"),
			t("agents.localLoginLogout"),
			t("agents.botEngineSignIn"),
		]);
		expect(
			[...document.querySelectorAll<HTMLButtonElement>(".gui-bot-picker-panel button")].some(button =>
				retired.has(button.textContent?.trim() ?? ""),
			),
		).toBe(false);
		// The door carries both navigation channels: open Settings → Models, and
		// (for an already mounted page) switch it to the Local agents tab.
		const events: Array<{ type: string; detail: unknown }> = [];
		const onOpen = (event: Event): void => {
			if (event.type === "musepi-gui-open-settings-section" || event.type === "musepi-gui-open-model-settings-tab") {
				events.push({ type: event.type, detail: (event as CustomEvent).detail });
			}
		};
		window.addEventListener("musepi-gui-open-settings-section", onOpen);
		window.addEventListener("musepi-gui-open-model-settings-tab", onOpen);
		try {
			await click(manage!);
			await flush(4);
		} finally {
			window.removeEventListener("musepi-gui-open-settings-section", onOpen);
			window.removeEventListener("musepi-gui-open-model-settings-tab", onOpen);
		}
		expect(events).toEqual([
			{ type: "musepi-gui-open-settings-section", detail: "model" },
			{ type: "musepi-gui-open-model-settings-tab", detail: "local" },
		]);
		expect(window.sessionStorage.getItem("musepi-gui-pending-model-settings-tab")).toBe("local");
		window.sessionStorage.removeItem("musepi-gui-pending-model-settings-tab");
		// The picker closes on the same click so its portal cannot sit over the
		// page it just opened.
		await flush(20);
		expect(document.querySelector(".gui-bot-picker-panel") === null).toBe(true);
	});

	it("keeps the thinking ladder on the panel under the model field, never inside the model list", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return fullIdentity({ id: "marvin", model: "mock/alpha:high", engine: "" });
				if (method === "models.listAvailable")
					return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
				if (method === "models.detail") return { efforts: ["off", "low", "high", "max"] };
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list") return [];
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "marvin", model: "mock/alpha:high", engine: "" })}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		await flush(10);
		const row = document.querySelector<HTMLElement>("[data-bot-thinking]");
		expect(row).toBeTruthy();
		expect(row?.querySelector("[data-bot-thinking-value]")?.textContent).toContain("High");
		// Panel section under the model field, in the same field grid.
		expect(row?.closest(".gui-bot-settings-field")).toBeTruthy();
		expect(row?.querySelector(".gui-slider") === null).toBe(false);
		// Opening the model list shows models only: the ladder is not in the popup.
		const trigger = document.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
		await click(trigger);
		await flush(6);
		const panel = document.querySelector<HTMLElement>(".gui-bot-picker-panel");
		expect(panel).toBeTruthy();
		expect(panel?.querySelector(".gui-model-think") === null).toBe(true);
		expect(document.querySelectorAll("[data-bot-thinking]").length).toBe(1);
		// A local engine category has no thinking level: the row leaves with it.
		const localCategory = document.querySelector<HTMLElement>('[data-bot-picker-category="local:__empty__"]')!;
		expect(localCategory).toBeTruthy();
		await click(localCategory);
		await flush(4);
		expect(document.querySelector("[data-bot-thinking]") === null).toBe(true);
	});

	it("engine switch asks confirmation and clears the effort suffix on save", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const opened: string[] = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return fullIdentity({ id: "marvin", model: "mock/alpha:high" });
				if (method === "models.listAvailable")
					return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }];
				if (method === "presets.list") return { modes: [] };
				if (method === "bot.newPart") return { ok: true, sessionId: "s2", archivedSessionId: "s1" };
				if (method === "localAgents.list")
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							command: "/usr/bin/opencode",
							detected: true,
							loginState: true,
						},
					];
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "marvin", model: "mock/alpha:high" })}
					open
					onClose={() => {}}
					onOpenSession={sessionId => opened.push(sessionId)}
				/>
			</PromptProvider>,
		);
		// Switch to the local engine through the picker.
		const trigger = document.querySelector<HTMLElement>('[data-bot-picker="model"]')!;
		await click(trigger);
		await flush(4);
		const localCategory = document.querySelector<HTMLElement>('[data-bot-picker-category="local:opencode"]')!;
		await click(localCategory);
		await flush(4);
		const cliDefault = [...document.querySelectorAll<HTMLElement>('[data-bot-picker-kind="option"]')].find(
			r => r.dataset.botPickerValue === "local:opencode",
		)!;
		await click(cliDefault);
		await flush(4);
		const save = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
			button => button.textContent?.trim() === t("settings.confirm"),
		)!;
		await click(save);
		await flush(6);
		// Confirmation card names the new-conversation effect.
		const dialog = document.querySelector<HTMLElement>("[data-engine-switch]");
		expect(dialog !== null).toBe(true);
		expect(dialog?.querySelector("[data-engine-switch-engine]")?.textContent).toBe("OpenCode");
		expect(dialog?.querySelector("[data-engine-switch-model]")?.textContent).toBe(t("agents.botEngineCliDefault"));
		expect(dialog?.querySelector("[data-engine-switch-model]")?.getAttribute("data-default")).toBe("true");
		expect(dialog?.querySelector("[data-engine-switch-kept]")?.textContent).toContain(
			t("agents.botEngineConfirmHistory"),
		);
		expect(dialog?.querySelector("[data-engine-switch-kept]")?.textContent).toContain(
			t("agents.botEngineConfirmMemory"),
		);
		expect(dialog?.querySelector("[data-engine-switch-changes]")?.textContent).toContain(
			t("agents.botEngineConfirmRooms"),
		);
		expect(dialog?.querySelector("[data-engine-switch-warning='localMcp']")?.textContent).toBe(
			t("agents.botEngineConfirmLocalMcp"),
		);
		expect(dialog?.querySelector("[data-engine-switch-warning='privateSide']")?.textContent).toBe(
			t("agents.botEngineConfirmPrivate"),
		);
		expect(dialog?.querySelector("[data-engine-switch-warning='signIn']") === null).toBe(true);
		// The old single-blob template no longer renders in the dialog.
		expect(dialog?.textContent ?? "").not.toContain(t("agents.botEngineConfirmModel").split("{model}")[0]);
		// Cancel writes nothing at all.
		const cancelBtn = [...(dialog?.querySelectorAll<HTMLElement>("button") ?? [])].find(
			button => button.textContent?.trim() === t("settings.cancel"),
		);
		expect(cancelBtn).toBeTruthy();
		await click(cancelBtn!);
		await act(async () => {
			await Bun.sleep(260);
		});
		await flush(6);
		expect(document.querySelector("[data-engine-switch]") === null).toBe(true);
		expect(calls.some(call => call.method === "bot.upsert")).toBe(false);
		expect(calls.some(call => call.method === "bot.newPart")).toBe(false);
		// Save again and confirm: only now does the existing save + part roll run.
		await click(save);
		await flush(6);
		const confirmBtn = [...document.querySelectorAll<HTMLElement>("button")].find(
			button => button.textContent?.trim() === t("agents.botEngineConfirmOk"),
		);
		expect(confirmBtn).toBeTruthy();
		await click(confirmBtn!);
		// The confirm dialog animates out (180ms) before its promise settles.
		await Bun.sleep(400);
		await flush(10);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert).toBeTruthy();
		const params = upsert!.params as Record<string, unknown>;
		expect(params.engine).toBe("local:opencode");
		// Switching to a local engine clears the stale built-in provider/id
		// (the engine route is the model binding now).
		expect(params.model).toBeUndefined();
		// The switch rolls a fresh part on the new engine after the save.
		expect(calls.map(c => c.method)).toContain("bot.newPart");
		// And the chat opens that new part; staying on the archived session
		// would keep answering on the old engine.
		expect(opened).toEqual(["s2"]);
	});

	it("shows a local bot's effort ladder in settings and saves the chosen effort (W522)", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const route = "local:opencode/magpie/group/deepseek-v4.1-flash-1214";
		const identity = fullIdentity({ id: "marvin", model: undefined, engine: route, effort: "high" });
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				calls.push({ method, params });
				if (method === "bot.get") return identity;
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				if (method === "localAgents.list" || method === "localAgents.refresh")
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							command: "/usr/bin/opencode",
							detected: true,
							loginState: true,
							drivable: true,
							modelsCapable: true,
							models: [{ id: "magpie/group/deepseek-v4.1-flash-1214", label: "magpie / DeepSeek V4.1 Flash" }],
						},
					];
				if (method === "models.detail") return { efforts: ["low", "medium", "high", "max"] };
				if (method === "bot.upsert") return { ok: true };
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc as never} bot={identity} open onClose={() => {}} />
			</PromptProvider>,
		);
		await flush(8);
		expect(calls.find(call => call.method === "models.detail")?.params).toEqual({ id: route });
		const row = document.querySelector<HTMLElement>("[data-bot-thinking]");
		expect(row).toBeTruthy();
		expect(row?.querySelector("[data-bot-thinking-value]")?.textContent).toContain("High");
		expect(row?.querySelectorAll(".gui-slider-dot").length).toBe(5);
		const thumb = row!.querySelector<HTMLElement>('[role="slider"]');
		await act(async () => {
			thumb!.focus();
			thumb!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
		});
		await flush(6);
		const save = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
			button => button.textContent?.trim() === t("settings.confirm"),
		)!;
		await click(save);
		await flush(8);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert?.params).toMatchObject({ id: "marvin", engine: route, effort: "medium" });
	});

	it("writes a chat background color through Confirm", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return fullIdentity({ id: "marvin" });
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc as never} bot={fullIdentity({ id: "marvin" })} open onClose={() => {}} />
			</PromptProvider>,
		);
		const kinds = [...document.querySelectorAll<HTMLElement>("[data-bot-background-kind]")].map(
			node => node.dataset.botBackgroundKind,
		);
		expect(kinds).toEqual(["none", "color", "gradient", "image"]);
		await click(document.querySelector<HTMLElement>("[data-bot-background-kind='color']")!);
		await flush(2);
		const input = document.querySelector<HTMLInputElement>("[data-bot-background-color]")!;
		await typeInto(input, "#112233");
		const save = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
			button => button.textContent?.trim() === t("settings.confirm"),
		)!;
		await click(save);
		await flush(4);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect((upsert?.params as { background?: unknown })?.background).toEqual({ kind: "color", value: "#112233" });
	});

	it("keeps look editing off the settings form and uses the shared field language", async () => {
		const { rpc } = settingsRpc();
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc as never} bot={fullIdentity({ id: "marvin" })} open onClose={() => {}} />
			</PromptProvider>,
		);
		const doc = document;
		expect(doc.querySelector(".gui-bot-look") === null).toBe(true);
		expect(doc.querySelector("[data-bot-tint]") === null).toBe(true);
		expect(doc.querySelector(".gui-bot-settings-hero")).toBeTruthy();
		expect(doc.querySelector("[data-bot-persona]")).toBeTruthy();
		expect(doc.querySelector("[data-bot-persona]")?.classList.contains("gui-input")).toBe(true);
		expect(doc.querySelector(".gui-field")).toBeTruthy();
		expect(doc.querySelector(".gui-bot-settings-name-input")?.classList.contains("gui-input")).toBe(true);
		expect(
			[...doc.querySelectorAll("input.gui-input")].some(
				input => input !== doc.querySelector(".gui-bot-settings-name-input"),
			),
		).toBe(true);
		expect(doc.querySelector(".gui-bot-settings-field.gui-field")).toBeTruthy();
		const confirm = [...doc.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(button =>
			button.classList.contains("gui-btn-primary"),
		);
		expect(confirm).toBeTruthy();
	});

	it("offers pin and hide as switches that write on their own", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return fullIdentity({ id: "marvin" });
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				if (method === "models.list" || method === "presets.list") return [];
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc as never} bot={fullIdentity({ id: "marvin" })} open onClose={() => {}} />
			</PromptProvider>,
		);
		const pin = container.ownerDocument.querySelector<HTMLElement>("[data-bot-pinned]");
		expect(pin !== null).toBe(true);
		await click(pin!);
		// Its own route, with only the flag: a whole-identity write here would
		// make placing a bot a chance to clear its model or its folder.
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([
			{ method: "bot.flags", params: { id: "marvin", pinned: true } },
		]);
		expect(calls.some(call => call.method === "bot.upsert")).toBe(false);
	});

	it("offers the main switch, writing bot.flags on its own", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return fullIdentity({ id: "marvin", main: undefined });
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				if (method === "models.list" || method === "presets.list") return [];
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "marvin", main: undefined })}
					mainCount={2}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		const mainSwitch = container.ownerDocument.querySelector<HTMLButtonElement>("[data-bot-main]");
		expect(mainSwitch !== null).toBe(true);
		expect(mainSwitch!.getAttribute("data-bot-main")).toBe("false");
		await click(mainSwitch!);
		expect(calls.filter(call => call.method === "bot.flags")).toEqual([
			{ method: "bot.flags", params: { id: "marvin", main: true } },
		]);
	});

	it("disables the main switch for the only main bot and for a private bot", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return fullIdentity({ id: "marvin" });
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				return { ok: true };
			},
		};
		const sole = await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "marvin", main: true })}
					mainCount={1}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		const soleSwitch = sole.ownerDocument.querySelector<HTMLButtonElement>("[data-bot-main]");
		expect(soleSwitch?.disabled).toBe(true);
		const priv = await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "marvin", main: undefined, private: true })}
					mainCount={1}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		const privateSwitch = priv.ownerDocument.querySelector<HTMLButtonElement>("[data-bot-main]");
		expect(privateSwitch?.disabled).toBe(true);
	});

	it("writes the WHOLE identity, so saving one field cannot drop the others", async () => {
		const { rpc, calls } = settingsRpc();
		await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ model: "mock/old-model" })}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		// Picking a row, not typing: the value written is the row's identity,
		// which is the contract the old free-text field could not hold.
		await click(document.querySelector<HTMLElement>("[data-bot-picker='model']")!);
		await flush(4);
		const row = document.querySelector<HTMLElement>("[data-bot-picker-value='mock/new-model']");
		expect(row !== null).toBe(true);
		await click(row!);
		const save = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
			button => button.textContent?.trim() === t("settings.confirm"),
		)!;
		await click(save);
		await flush(6);

		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert?.params).toMatchObject({
			id: "marvin",
			name: "Marvin",
			model: "mock/new-model",
			// The fields this dialog never showed must survive the write: a
			// partial upsert would have deleted the preset and the workspace.
			preset: "value-preset",
			workspace: "value-workspace",
			extraWorkspaces: ["value-extraWorkspaces"],
			pinned: true,
		});
	});

	it("will not save a nameless bot", async () => {
		const { rpc, calls } = settingsRpc();
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc as never} bot={fullIdentity()} open onClose={() => {}} />
			</PromptProvider>,
		);
		const name = document.querySelector<HTMLInputElement>(".gui-bot-settings-name-input");
		expect(name).toBeTruthy();
		await typeInto(name!, "   ");
		const save = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
			button => button.textContent?.trim() === t("settings.confirm"),
		)!;
		await click(save);
		await flush(4);
		expect(calls.filter(call => call.method === "bot.upsert")).toEqual([]);
	});

	it("the create dialog is a New bot form, not an empty settings page", async () => {
		const { rpc } = settingsRpc();
		await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "draft-bot", name: "Bot" })}
					draft
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		const dialog = document.querySelector<HTMLElement>(".gui-dialog--bot-create, .gui-dialog--bot-settings");
		expect(dialog?.getAttribute("aria-label")).toBe(t("agents.botsCreate"));
		const labels = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-label")].map(l => l.textContent);
		// The create form asks only what creation needs: the look (in the
		// open), then the model/preset it runs on. Role label, description and
		// persona are settings copy — the bot's first conversation asks what
		// it is for, and no reference asks all of it up front.
		expect(labels).toEqual([
			t("agents.botsLookEdit"),
			t("agents.botsChatBackground"),
			t("agents.botsFieldModel"),
			t("agents.botsFieldPreset"),
		]);
		expect(document.querySelectorAll(".gui-bot-settings-name-input").length).toBe(1);
		expect(document.querySelector(".gui-bot-settings-name") === null).toBe(true);
		expect(document.querySelector("input[type='color']") === null).toBe(true);
		// The look picker is creation's centrepiece, visible without a toggle:
		// every reference leads with preview + picker.
		expect(document.querySelectorAll("[data-bot-tint]").length).toBe(12);
		expect(document.querySelector(".gui-bot-look")).toBeTruthy();
		expect(document.querySelector("[data-bot-purpose]") === null).toBe(true);
		expect(document.querySelector(".gui-bot-settings-title-input") === null).toBe(true);
		// The create head is the centred announcement variant, not the
		// settings row.
		expect(document.querySelector(".gui-bot-settings-hero--create") !== null).toBe(true);
		expect(document.querySelector(".gui-bot-settings-body") !== null).toBe(true);
		expect(document.querySelector(".gui-bot-settings-name-input")?.classList.contains("gui-input")).toBe(true);
		expect(document.querySelector(".gui-field")).toBeTruthy();
		const save = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
			button => button.textContent?.trim() === t("agents.botsCreateConfirm"),
		);
		expect(save !== undefined).toBe(true);
		expect(save?.classList.contains("gui-btn-primary")).toBe(true);
		const cancel = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
			button => button.textContent?.trim() === t("settings.cancel"),
		);
		expect(cancel?.classList.contains("gui-btn")).toBe(true);
		expect(cancel?.classList.contains("gui-btn-primary")).toBe(false);
	});

	it("a new bot opens on a random look and colour, with the name hint showing", async () => {
		const { rpc } = settingsRpc();
		await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "draft-bot", name: "", avatar: "", color: "" })}
					draft
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		// Random default (dsbot parity): exactly one flat tile is checked and
		// one palette dot is checked, before anything is picked by hand.
		expect(document.querySelectorAll(".gui-bot-look-flat [aria-checked='true']").length).toBe(1);
		expect(document.querySelectorAll("[data-bot-tint][aria-checked='true']").length).toBe(1);
		// The name is required at creation and the hint says so in place.
		expect(document.body.textContent).toContain(t("agents.botsNameRequired"));
	});

	it("code mode echoes an absent pin as Follow (global default)", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return fullIdentity({ id: "marvin" });
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc as never} bot={fullIdentity({ id: "marvin" })} open onClose={() => {}} />
			</PromptProvider>,
		);
		const trigger = document.querySelector<HTMLElement>("[data-bot-picker='codeMode']")!;
		expect(trigger !== null).toBe(true);
		// value "" 是 picker 的 inherit 语义：字段缺席、跟随全局。
		expect(trigger.dataset.botPickerValue).toBe("");
		expect(trigger.textContent).toContain(t("agents.botCodeModeDefault"));
	});

	it("code mode echoes a legacy true pin as Hybrid", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return fullIdentity({ id: "marvin" });
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={
						{ ...fullIdentity({ id: "marvin" }), codeMode: true as unknown as BotIdentity["codeMode"] } as never
					}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		const trigger = document.querySelector<HTMLElement>("[data-bot-picker='codeMode']")!;
		// store 迁移规则 true→hybrid：旧盘面布尔回显混合，不是笼统的「开」。
		expect(trigger.dataset.botPickerValue).toBe("hybrid");
		expect(trigger.textContent).toContain(t("agents.botCodeModeHybrid"));
	});

	for (const tier of ["off", "hybrid", "script", "code-only"] as const) {
		it(`code mode writes the "${tier}" tier verbatim`, async () => {
			const calls: Array<{ method: string; params: unknown }> = [];
			const rpc = {
				request: async (method: string, params: unknown) => {
					calls.push({ method, params });
					if (method === "bot.get") return fullIdentity({ id: "marvin" });
					if (method === "models.listAvailable") return [];
					if (method === "presets.list") return { modes: [] };
					return { ok: true };
				},
			};
			await mount(
				<PromptProvider>
					<BotSettingsDialog rpc={rpc as never} bot={fullIdentity({ id: "marvin" })} open onClose={() => {}} />
				</PromptProvider>,
			);
			await click(document.querySelector<HTMLElement>("[data-bot-picker='codeMode']")!);
			await flush(4);
			const row = document.querySelector<HTMLElement>(`[data-bot-picker-row][data-bot-picker-value='${tier}']`);
			expect(row !== null).toBe(true);
			await click(row!);
			await flush(4);
			const save = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
				button => button.textContent?.trim() === t("settings.confirm"),
			)!;
			expect((save as HTMLButtonElement).disabled).toBe(false);
			await click(save);
			await flush(6);
			const upsert = calls.find(call => call.method === "bot.upsert");
			expect(upsert).toBeTruthy();
			// 显式档位（含 off）原样落盘：off 是对冲全局的 pin，不是删字段。
			expect((upsert!.params as Record<string, unknown>).codeMode).toBe(tier);
		});
	}

	it("code mode back to following the global clears the pin", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.get") return fullIdentity({ id: "marvin", codeMode: "script" });
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog
					rpc={rpc as never}
					bot={fullIdentity({ id: "marvin", codeMode: "script" })}
					open
					onClose={() => {}}
				/>
			</PromptProvider>,
		);
		await click(document.querySelector<HTMLElement>("[data-bot-picker='codeMode']")!);
		await flush(4);
		const inheritRow = document.querySelector<HTMLElement>("[data-bot-picker-kind='inherit']")!;
		expect(inheritRow !== null).toBe(true);
		await click(inheritRow);
		await flush(4);
		const save = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings-actions button")].find(
			button => button.textContent?.trim() === t("settings.confirm"),
		)!;
		await click(save);
		await flush(6);
		const upsert = calls.find(call => call.method === "bot.upsert");
		expect(upsert).toBeTruthy();
		// 跟随=删 pin：upsert 的 params 里没有 codeMode（store 读回即 undefined）。
		expect(Object.hasOwn(upsert!.params, "codeMode")).toBe(false);
	});

	it("code mode menu lists all five tiers with descriptions, last row included", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return fullIdentity({ id: "marvin" });
				if (method === "models.listAvailable") return [];
				if (method === "presets.list") return { modes: [] };
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc as never} bot={fullIdentity({ id: "marvin" })} open onClose={() => {}} />
			</PromptProvider>,
		);
		await click(document.querySelector<HTMLElement>("[data-bot-picker='codeMode']")!);
		await flush(4);
		const rows = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-row]")];
		// 继承行（跟随全局）+ 四档：五项全在，描述行不被渲染层吞掉。
		expect(rows.map(r => r.dataset.botPickerValue)).toEqual(["", "off", "hybrid", "script", "code-only"]);
		const descs = rows.map(r => r.querySelector(".gui-bot-picker-desc")?.textContent);
		expect(descs).toEqual([
			t("agents.botCodeModeDefaultDesc"),
			t("agents.botCodeModeOffDesc"),
			t("agents.botCodeModeHybridDesc"),
			t("agents.botCodeModeScriptDesc"),
			t("agents.botCodeModeCodeOnlyDesc"),
		]);
		// 面板走实底：不挂共享玻璃材质（透字来源），表面类在面板自身上。
		const panel = document.querySelector<HTMLElement>(".gui-bot-picker-panel")!;
		expect(panel !== null).toBe(true);
		expect(panel.classList.contains("gui-liquid-glass")).toBe(false);
	});
});

describe("bot routines new entry", () => {
	it("draws the create jump only when the caller knows the owner", async () => {
		let clicks = 0;
		await mount(<RoutineList routines={[]} emptyHint="none yet" onNew={() => clicks++} />);
		const button = document.querySelector<HTMLElement>("[data-routine-new]")!;
		expect(button !== null).toBe(true);
		expect(button.textContent).toContain(t("agents.botRoutinesNew"));
		await click(button);
		expect(clicks).toBe(1);
	});

	it("stays read-only without onNew (the room pane passes none)", async () => {
		await mount(<RoutineList routines={[]} emptyHint="none yet" />);
		expect(document.querySelector("[data-routine-new]") === null).toBe(true);
	});
});

describe("bot settings pickers", () => {
	const options: BotChoiceOption[] = [
		{ value: "mock/alpha", label: "Alpha", group: "Mock" },
		{ value: "mock/beta", label: "Beta", group: "Mock" },
		{ value: "other/gamma", label: "Gamma", group: "Other" },
	];

	async function mountPicker(value: string, onChange: (next: string) => void = () => {}) {
		const container = await mount(
			<BotChoicePicker
				field="model"
				value={value}
				options={options}
				onChange={onChange}
				inheritLabel="Follow the default"
				placeholder="Default model"
				searchPlaceholder="Search models…"
				emptyLabel="No matching models"
				ariaLabel="Model"
			/>,
		);
		return container;
	}

	const openTrigger = async (): Promise<void> => {
		await click(document.querySelector<HTMLElement>("[data-bot-picker='model']")!);
		await flush(4);
	};

	it("writes the row's identity exactly, group and label left behind", async () => {
		const written: string[] = [];
		await mountPicker("mock/alpha", next => written.push(next));
		await openTrigger();
		// The label says "Gamma"; the value written must be the identity the
		// daemon resolves, or the bot would be configured with a display name.
		const row = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option']")].find(node =>
			node.textContent?.includes("Gamma"),
		)!;
		await click(row);
		expect(written).toEqual(["other/gamma"]);
		// The popup keeps its exit fade mounted for ~130ms; closing is proven
		// once that has played out, not on the click frame.
		await flush(20);
		expect(document.querySelector("[data-bot-picker-kind='option']") === null).toBe(true);
	});

	it("clears to inherit through the row that names the default", async () => {
		const written: string[] = [];
		await mountPicker("mock/alpha", next => written.push(next));
		await openTrigger();
		const inherit = document.querySelector<HTMLElement>("[data-bot-picker-kind='inherit']");
		expect(inherit?.textContent).toContain("Follow the default");
		await click(inherit!);
		expect(written).toEqual([""]);
	});

	it("keeps a stored value the catalog no longer lists, rather than blanking it", async () => {
		const written: string[] = [];
		const container = await mountPicker("mock/retired-model", next => written.push(next));
		// The trigger still names it: a retired model must not look like an
		// unconfigured bot.
		expect(container.querySelector<HTMLElement>("[data-bot-picker='model']")?.textContent).toContain(
			"mock/retired-model",
		);
		await openTrigger();
		const current = document.querySelector<HTMLElement>("[data-bot-picker-kind='current']");
		expect(current?.getAttribute("aria-selected")).toBe("true");
		// Choosing it again is a no-op: the save must not rewrite it.
		await click(current!);
		expect(written).toEqual([]);
	});

	it("narrows by the search text and says so when nothing matches", async () => {
		await mountPicker("mock/alpha");
		await openTrigger();
		const search = document.querySelector<HTMLInputElement>(".gui-bot-picker-input")!;
		await typeInto(search, "gamma");
		const rows = [...document.querySelectorAll<HTMLElement>("[data-bot-picker-kind='option']")];
		expect(rows.map(node => node.textContent)).toEqual(["Gamma"]);
		await typeInto(search, "zzz-nothing");
		expect(document.querySelector(".gui-bot-picker-empty")?.textContent).toBe("No matching models");
	});

	it("closes the list on Escape without reaching the dialog behind it", async () => {
		await mountPicker("mock/alpha");
		await openTrigger();
		expect(document.querySelector(".gui-bot-picker-list") !== null).toBe(true);
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await flush(18);
		expect(document.querySelector(".gui-bot-picker-list") === null).toBe(true);
	});
});

describe("bot settings pickers in the dialog", () => {
	it("offers the catalog the daemon actually answers with", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.get") return fullIdentity({ model: "mock/alpha" });
				if (method === "bot.persona") return { identity: "", soul: "", user: "" };
				if (method === "cron.list") return { tasks: [], runs: [] };
				if (method === "models.listAvailable")
					return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock Provider" }];
				if (method === "presets.list") return { modes: [{ id: "work", label: "Work" }] };
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotSettingsDialog rpc={rpc as never} bot={fullIdentity({ model: "mock/alpha" })} open onClose={() => {}} />
			</PromptProvider>,
		);
		await flush(4);
		await click(document.querySelector<HTMLElement>("[data-bot-picker='model']")!);
		await flush(4);
		// The route is `models.listAvailable` (flat rows) and `presets.list`
		// (`{ modes }`); a grouped or bare-array read left both lists empty and
		// the fields read as free text with useless hints.
		expect(document.querySelector("[data-bot-picker-value='mock/alpha']") !== null).toBe(true);
		expect(document.body.textContent).toContain("Mock Provider");
	});
});

describe("group lane", () => {
	/** A lane whose daemon has bots and one room. */
	function laneRpc(overrides: { bots?: BotIdentity[]; groups?: unknown[] } = {}) {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return overrides.bots ?? [fullIdentity({ id: "a" }), fullIdentity({ id: "b" })];
				if (method === "group.list") return overrides.groups ?? [];
				if (method === "session.create") return { sessionId: "session-group" };
				return { ok: true };
			},
		};
		return { rpc, calls };
	}

	const room = {
		id: "design",
		name: "设计组",
		memberIds: ["a", "b"],
		members: [
			{ id: "a", name: "A" },
			{ id: "b", name: "B" },
		],
		responder: { kind: "member", botId: "a" },
		sessionId: null,
		activity: null,
	};

	it("lists rooms above the bots, with a face stack and the room's rule", async () => {
		const { rpc } = laneRpc({ groups: [room] });
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const row = container.querySelector<HTMLElement>("[data-group-id='design']")!;
		expect(row !== null).toBe(true);
		// The stack is what a room IS — several identities in one slot.
		expect(row.querySelectorAll(".gui-group-face").length).toBe(2);
		// With nothing said yet, the row states who will answer.
		expect(row.textContent).toContain(t("agents.groupsRoutedTo").replace("{name}", "A"));
	});

	it("opens a room's shared conversation with groupId alone", async () => {
		const { rpc, calls } = laneRpc({ groups: [room] });
		const opened: string[] = [];
		const container = await mount(<BotLanePanel rpc={rpc as never} onOpenSession={id => opened.push(id)} />);
		await click(container.querySelector<HTMLElement>("[data-group-id='design']")!);
		// The room's timeline is one session; the daemon refuses a `cwd` beside it.
		expect(calls.filter(call => call.method === "session.create")).toEqual([
			{ method: "session.create", params: { groupId: "design" } },
		]);
		expect(opened).toEqual(["session-group"]);
	});

	it("names the member talking right now instead of the room's rule", async () => {
		const { rpc } = laneRpc({ groups: [{ ...room, busyBotId: "b" }] });
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		// "who is talking" outranks "what the rule is": the person wants to know
		// whether the room is busy, not how it would route.
		expect(container.querySelector<HTMLElement>("[data-group-id='design']")?.textContent).toContain(
			t("agents.groupsSpeaking").replace("{name}", "B"),
		);
	});

	it("shows the room's last line rather than its rule once someone spoke", async () => {
		const { rpc } = laneRpc({
			groups: [{ ...room, activity: { text: "已确认调研范围", working: false, updatedAt: 1 } }],
		});
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		expect(container.querySelector<HTMLElement>("[data-group-id='design']")?.textContent).toContain("已确认调研范围");
	});

	it("survives a daemon without group.list", async () => {
		// An older daemon has no rooms; the lane's bots must still render.
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return [fullIdentity({ id: "a" })];
				throw new Error(`Unknown method: ${method}`);
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		expect(container.querySelectorAll("[data-bot-id]").length).toBeGreaterThan(0);
	});
	it("keeps a two-bot room OUT of the lane, because it is not a fleet member", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return [fullIdentity({ id: "a" }), fullIdentity({ id: "b" })];
				if (method === "group.list")
					return [
						{
							id: "dm",
							name: "A ↔ B",
							memberIds: ["a", "b"],
							members: [
								{ id: "a", name: "A" },
								{ id: "b", name: "B" },
							],
							responder: { kind: "member", botId: "a" },
							dm: true,
							sessionId: null,
							activity: null,
						},
					];
				return { ok: true };
			},
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		// A direct chat belongs to the pair's own conversation (the reference
		// shows it as a chip inside the chat), so listing it in the fleet column
		// would make the lane claim something that is not a fleet member.
		expect(container.querySelector("[data-group-id='dm']") === null).toBe(true);
	});
});

describe("first run", () => {
	it("reads as a door, not a notice: mark, heading, body, action, secondary links", async () => {
		// The page itself, mounted where it lives now (the main column). The
		// panel test above covers the hint that points here.
		const container = await mount(
			<BotLaneFirstRun rpc={{ request: async () => [] } as never} onCreated={() => {}} />,
		);
		const first = container.querySelector<HTMLElement>(".gui-bot-firstrun")!;
		// The reference's shape: a large mark says what the thing is before any
		// exists, and the secondary route is text so there is one primary act.
		expect(first.querySelectorAll("svg, canvas, .gui-bot-firstrun-mark").length > 0).toBe(true);
		expect(first.querySelector(".gui-bot-firstrun-title")?.textContent).toBe(t("agents.botsFirstTitle"));
		expect(first.querySelector("[data-bot-firstrun-action='create']") !== null).toBe(true);
		// 从文件导入 is the other way to get a first bot; 新建群聊 is not offered
		// here because a room needs two members and this page exists with none.
		expect(first.querySelector("[data-bot-firstrun-action='import']") !== null).toBe(true);
		expect(first.textContent).toContain(t("agents.botsFirstMain"));
	});

	it("opens the new bot's chat after the form saves it", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const opened: string[] = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return [];
				if (method === "bot.get") return null;
				if (method === "bot.upsert") return { ok: true };
				if (method === "session.create") return { sessionId: "session-new" };
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotLaneFirstRun rpc={rpc as never} onCreated={sessionId => opened.push(sessionId)} />
			</PromptProvider>,
		);
		await click(document.querySelector<HTMLElement>("[data-bot-firstrun-action='create']")!);
		await flush(4);
		// The commit button of the identity form; a draft needs only a name.
		const commit = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings .gui-btn-primary")].find(
			button => (button as HTMLButtonElement).disabled === false,
		);
		expect(commit !== undefined).toBe(true);
		await click(commit!);
		await flush(30);
		const upsert = calls.find(call => call.method === "bot.upsert");
		const createdId =
			upsert?.params && typeof upsert.params === "object" && "id" in upsert.params ? String(upsert.params.id) : "";
		expect(calls.filter(call => call.method === "session.create")).toEqual([
			{ method: "session.create", params: { botId: createdId } },
		]);
		// The chat opening is what takes the person off this page.
		expect(opened).toEqual(["session-new"]);
	});

	it("reports a refused chat instead of silently staying on the page", async () => {
		// The identity is already written when the open happens: swallowing the
		// failure left a bot in the list while the column still said no bot
		// existed, which is the lie this page must never tell.
		for (const toast of getToasts()) dismissActionToast(toast.id);
		const rpc = {
			request: async (method: string) => {
				if (method === "bot.list") return [];
				if (method === "bot.get") return null;
				if (method === "bot.upsert") return { ok: true };
				if (method === "session.create") throw new Error("daemon busy");
				return { ok: true };
			},
		};
		await mount(
			<PromptProvider>
				<BotLaneFirstRun rpc={rpc as never} onCreated={() => {}} />
			</PromptProvider>,
		);
		await click(document.querySelector<HTMLElement>("[data-bot-firstrun-action='create']")!);
		await flush(4);
		const commit = [...document.querySelectorAll<HTMLElement>(".gui-bot-settings .gui-btn-primary")].find(
			button => (button as HTMLButtonElement).disabled === false,
		);
		await click(commit!);
		await flush(30);
		expect(getToasts().some(toast => toast.message === t("agents.botsStartFailed"))).toBe(true);
		for (const toast of getToasts()) dismissActionToast(toast.id);
	});
});

describe("room placement", () => {
	// `group.upsert` replaces the whole record and a room has no flags route, so
	// a pin that sent only `{ id, pinned }` would erase the responder, the
	// bulletin and the shared to-do list on the first click.
	it("reads the whole room first and changes only the pin", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const rpc = {
			request: async (method: string, params: Record<string, unknown>) => {
				calls.push({ method, params });
				if (method === "group.get")
					return {
						id: "design",
						name: "设计组",
						memberIds: ["a", "b"],
						responder: { kind: "member", botId: "a" },
						bulletin: "先对齐再动手",
						todos: [{ id: "t1", text: "画图标", done: false }],
					};
				return { ok: true };
			},
		};
		await pinRoom(rpc as never, "design", true);
		expect(calls.map(call => call.method)).toEqual(["group.get", "group.upsert"]);
		const sent = calls[1]!.params;
		expect(sent.pinned).toBe(true);
		// Everything else survives the write.
		expect(sent.responder).toEqual({ kind: "member", botId: "a" });
		expect(sent.bulletin).toBe("先对齐再动手");
		expect(sent.todos).toHaveLength(1);
		expect(sent.memberIds).toEqual(["a", "b"]);
	});

	it("refuses a room that is gone instead of inventing one", async () => {
		// `group.upsert` would happily create a room from whatever it is sent,
		// so a stale click must stop before the write.
		const writes: string[] = [];
		const rpc = {
			request: async (method: string) => {
				writes.push(method);
				return method === "group.get" ? null : { ok: true };
			},
		};
		await expect(pinRoom(rpc as never, "gone", true)).rejects.toThrow();
		expect(writes).toEqual(["group.get"]);
	});
});

describe("the head's create menu", () => {
	it("offers creating and importing from one button", async () => {
		const rpc = {
			request: async (method: string) =>
				method === "bot.list" ? [fullIdentity({ id: "a", name: "A", pinned: true })] : [],
		};
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		const add = container.querySelector<HTMLElement>("[data-bot-action='create']")!;
		expect(add.getAttribute("aria-haspopup")).toBe("menu");
		await click(add);
		await flush(2);
		// The menu portals to the body, so it is found there, not in the panel.
		expect(document.querySelector("[data-bot-action='menu-create']") !== null).toBe(true);
		expect(document.querySelector("[data-bot-action='menu-import']") !== null).toBe(true);
	});
});

describe("bot import", () => {
	// The id is minted, never taken from the file: importing a bot from another
	// profile must not overwrite a bot that already exists here.
	it("mints a free id and keeps only the fields an identity has", () => {
		const { id, identity } = identityFromImport(
			{
				id: "hagen",
				name: "Hagen·统筹",
				model: "magpie/group/deepseek",
				pinned: true,
				main: true,
				junk: "drop me",
			},
			["hagen"],
		);
		expect(id).not.toBe("hagen");
		expect(identity).toEqual({ name: "Hagen·统筹", model: "magpie/group/deepseek", pinned: true });
	});

	it("accepts a wrapped export and refuses a file with no identity", () => {
		expect(identityFromImport({ bot: { name: "Wrapped" } }, []).identity).toEqual({ name: "Wrapped" });
		expect(() => identityFromImport({ model: "x" }, [])).toThrow();
		expect(() => identityFromImport([1, 2], [])).toThrow();
		expect(() => identityFromImport(null, [])).toThrow();
	});

	// Export is the mirror of import: an identity that went in must come back out
	// in the same shape, or the round trip silently loses fields.
	it("writes back exactly what an import accepts", () => {
		const payload = exportPayload({
			id: "hagen",
			name: "Hagen·统筹",
			model: "magpie/group/deepseek",
			pinned: true,
			main: true,
			hidden: true,
			activity: { text: "hi", working: false, updatedAt: 1 },
			purpose: "keeps notes",
		});
		const read = identityFromImport(payload, []);
		expect(read.identity).toEqual({
			name: "Hagen·统筹",
			model: "magpie/group/deepseek",
			pinned: true,
		});
		// `main` and `hidden` never travel: import refuses them, so exporting
		// them would promise something the other side drops. Asserted on the
		// PAYLOAD, not on the import result — the reader filters them anyway, so
		// only the written file can prove they were left out.
		expect(payload.bot).not.toHaveProperty("main");
		expect(payload.bot).not.toHaveProperty("hidden");
		expect(payload.bot).not.toHaveProperty("activity");
		expect(payload.bot).not.toHaveProperty("purpose");
	});

	it("carries the package sections (skills/routines/memories) beside the identity", () => {
		const payload = exportPayload(
			{ id: "hagen", name: "Hagen", title: "Lead", description: "keeps notes" },
			{
				memories: { identity: "I am Hagen", soul: "", user: "the team" },
				skills: [{ name: "review", instructions: "Read the diff" }],
				routines: [{ name: "nightly", prompt: "Run checks", enabled: false }],
			},
		);
		expect(payload.format).toBe("musepi.package");
		expect(payload.version).toBe(1);
		expect(payload.bot).toMatchObject({ name: "Hagen", title: "Lead", description: "keeps notes" });
		// Empty persona parts never travel as empty strings.
		expect(payload.memories).toEqual({ identity: "I am Hagen", user: "the team" });
		expect(payload.skills).toEqual([{ name: "review", instructions: "Read the diff" }]);
		expect(payload.routines).toEqual([{ name: "nightly", prompt: "Run checks", enabled: false }]);
		// And the identity leg still round-trips through the legacy reader.
		expect(identityFromImport(payload, []).identity).toMatchObject({ name: "Hagen", title: "Lead" });
	});

	it("names the file after the bot, and falls back to the id", () => {
		expect(exportFileName({ id: "hagen", name: "Hagen·统筹" })).toBe("hagen.json");
		expect(exportFileName({ id: "bot-2", name: "  " })).toBe("bot-2.json");
	});
});

describe("group actions", () => {
	it("deletes a room from its menu, after asking", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return [fullIdentity({ id: "a" }), fullIdentity({ id: "b" })];
				if (method === "group.list")
					return [
						{
							id: "design",
							name: "设计组",
							memberIds: ["a", "b"],
							members: [
								{ id: "a", name: "A" },
								{ id: "b", name: "B" },
							],
							responder: { kind: "member", botId: "a" },
							sessionId: null,
							activity: null,
						},
					];
				return { ok: true };
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel rpc={rpc as never} />
			</PromptProvider>,
		);
		await click(container.querySelector<HTMLElement>("[data-group-id='design'] [data-group-action='more']")!);
		await flush(4);
		await click(document.querySelector<HTMLElement>("[data-group-action='menu-delete']")!);
		await flush(4);
		// The confirm names what stays: the member bots and their conversations.
		const confirmButton = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button => button.textContent?.trim() === t("agents.groupsDelete"),
		);
		expect(confirmButton !== undefined).toBe(true);
		await click(confirmButton!);
		await flush(30);
		expect(calls.filter(call => call.method === "group.delete")).toEqual([
			{ method: "group.delete", params: { id: "design" } },
		]);
		expect(container.querySelector("[data-group-id='design']") === null).toBe(true);
	});
});

describe("multi-host bot aggregation", () => {
	it("merges remote bots with LivesOn badge and routes clicks to onOpenRemoteSession", async () => {
		const localCalls: string[] = [];
		const remoteCalls: Array<{ method: string; params: unknown }> = [];
		const openedRemote: Array<{ hostId: string; sessionId: string }> = [];
		const openedLocal: string[] = [];
		const localRpc = {
			request: async (method: string) => {
				localCalls.push(method);
				if (method === "bot.list") return [fullIdentity({ id: "local-bot", name: "WinBot" })];
				if (method === "group.list") return [];
				if (method === "bot.sections") return [];
				return {};
			},
		};
		const wslRpc = {
			request: async (method: string, params: unknown) => {
				remoteCalls.push({ method, params });
				if (method === "bot.list") return [fullIdentity({ id: "wsl-bot", name: "LinuxBot" })];
				if (method === "session.create") return { sessionId: "sess-wsl-bot-1" };
				return {};
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel
					rpc={localRpc as never}
					multiHost={{
						hosts: [{ id: "wsl-1", label: "WSL-Ubuntu", kind: "wsl", rpc: wslRpc as never }],
						onOpenRemoteSession: (hostId, sessionId) => openedRemote.push({ hostId, sessionId }),
					}}
					onOpenSession={sid => openedLocal.push(sid)}
				/>
			</PromptProvider>,
		);
		await flush(6);
		expect(container.textContent).toContain("WinBot");
		expect(container.textContent).toContain("LinuxBot");
		const badge = container.querySelector<HTMLElement>("[data-bot-lives-on='wsl-1']");
		expect(badge?.textContent?.trim()).toBe("WSL-Ubuntu");
		expect(badge?.classList.contains("gui-bot-row-host")).toBe(true);
		const remoteRow = container.querySelector<HTMLElement>("[data-bot-id='wsl-bot']");
		expect(remoteRow !== null).toBe(true);
		await click(remoteRow!);
		await flush(6);
		expect(remoteCalls.some(c => c.method === "session.create")).toBe(true);
		expect(openedRemote).toEqual([{ hostId: "wsl-1", sessionId: "sess-wsl-bot-1" }]);
		expect(openedLocal).toEqual([]);

		// Context menu on a remote bot routes pin to its own host RPC and omits local-only actions.
		await act(async () => {
			remoteRow!.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
			);
		});
		await flush(4);
		expect(document.querySelector("[data-bot-action='menu-settings']") === null).toBe(true);
		expect(document.querySelector("[data-bot-action='menu-move-new-section']") === null).toBe(true);
		const pinBtn = document.querySelector<HTMLElement>("[data-bot-action='menu-pin']");
		expect(pinBtn !== null).toBe(true);
		await click(pinBtn!);
		await flush(6);
		expect(remoteCalls.some(c => c.method === "bot.flags")).toBe(true);
		expect(localCalls.includes("bot.flags")).toBe(false);
	});

	it("offers Move to <host> in bot context menu and invokes onMigrateBot after confirmation", async () => {
		const migrated: Array<{ botId: string; sourceHostId: string; targetHostId: string }> = [];
		const localRpc = {
			request: async (method: string) => {
				if (method === "bot.list") return [fullIdentity({ id: "local-bot", name: "WinBot" })];
				if (method === "group.list") return [];
				if (method === "bot.sections") return [];
				return {};
			},
		};
		const wslRpc = {
			request: async (method: string) => {
				if (method === "bot.list") return [fullIdentity({ id: "wsl-bot", name: "LinuxBot" })];
				return {};
			},
		};
		const container = await mount(
			<PromptProvider>
				<BotLanePanel
					rpc={localRpc as never}
					multiHost={{
						localHostId: "local",
						localHostLabel: "本机",
						hosts: [{ id: "wsl-1", label: "WSL-Ubuntu", kind: "wsl", rpc: wslRpc as never }],
						migrationTargets: [
							{ id: "wsl-1", label: "WSL-Ubuntu", kind: "wsl" },
							{ id: "ssh-standby", label: "VPS-Tokyo", kind: "ssh" },
						],
						onOpenRemoteSession: () => {},
						onMigrateBot: async params => {
							migrated.push({
								botId: params.botId,
								sourceHostId: params.sourceHostId,
								targetHostId: params.targetHostId,
							});
							return { migratedSkills: 2, pausedSourceChannels: [], warnings: [] };
						},
					}}
				/>
			</PromptProvider>,
		);
		await flush(6);
		const localRow = container.querySelector<HTMLElement>("[data-bot-id='local-bot']");
		expect(localRow !== null).toBe(true);
		await act(async () => {
			localRow!.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
			);
		});
		await flush(4);
		const moveBtn = document.querySelector<HTMLElement>(
			"[data-bot-action='menu-migrate'][data-bot-migrate-target='wsl-1']",
		);
		expect(moveBtn !== null).toBe(true);
		expect(moveBtn?.textContent).toContain("WSL-Ubuntu");
		const standbyMoveBtn = document.querySelector<HTMLElement>(
			"[data-bot-action='menu-migrate'][data-bot-migrate-target='ssh-standby']",
		);
		expect(standbyMoveBtn?.textContent).toContain("VPS-Tokyo");
		await click(moveBtn!);
		await flush(4);
		const confirmBtn = [...document.querySelectorAll<HTMLElement>(".gui-dialog button")].find(
			button => button.textContent?.trim() === t("agents.botsMoveAction"),
		);
		expect(confirmBtn !== undefined).toBe(true);
		await click(confirmBtn!);
		// The confirm dialog closes over 180ms before settling the promise.
		await flush(30);
		expect(migrated).toEqual([{ botId: "local-bot", sourceHostId: "local", targetHostId: "wsl-1" }]);
	});
});
