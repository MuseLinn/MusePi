import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildPlugins } from "../scripts/build-plugins";
import { declaresSurface, parseDeclaredSlots } from "../scripts/plugin-manifest";
import { apply, name } from "../src/plugins/bot-lane/index";
import BotLanePanel, { renameBot, startBotChat } from "../src/plugins/bot-lane/panel";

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
const INDEX_SOURCE = fs.readFileSync(path.join(PLUGIN_DIR, "index.ts"), "utf8");

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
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

describe("bot-lane plugin", () => {
	it("registers one destination that owns its panel", () => {
		const { ctx, destinations } = fakeCtx();
		apply(ctx as never);
		expect(destinations).toEqual([expect.objectContaining({ id: "bot", panelId: "bot", label: expect.any(String) })]);
	});

	it("registers the panel under its own prefix seat", () => {
		const { ctx, components } = fakeCtx();
		apply(ctx as never);
		expect(components).toEqual([expect.objectContaining({ slot: "sidebar.panel.bot" })]);
	});

	it("names itself for the plugin list", () => {
		expect(name).toBe("musepi-bot-lane");
	});

	it("declares a moduleUrl so the build compiles the panel into the manifest", () => {
		const row = parseDeclaredSlots(INDEX_SOURCE).find(entry => entry.slot === "sidebar.panel.bot");
		expect(row).toBeDefined();
		expect(row?.moduleUrl).toBe("./panel.tsx");
		expect(fs.existsSync(path.join(PLUGIN_DIR, "panel.tsx"))).toBe(true);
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
			for (const file of ["index.ts", "panel.tsx", "package.json"]) {
				await fs.copyFileSync(path.join(PLUGIN_DIR, file), path.join(pluginRoot, file));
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

	it("renames over the current identity instead of replacing it with a name", async () => {
		const current = { id: "marvin", name: "Marvin", preset: "bot-default", workspace: "D:/bots/marvin" };
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "bot.get" ? current : { ok: true };
			},
		};
		await renameBot(rpc as never, "marvin", "Marvin 2");

		expect(calls.map(call => call.method)).toEqual(["bot.get", "bot.upsert"]);
		// `bot.upsert` writes exactly the fields it is handed: a partial call
		// would silently clear the preset and the workspace.
		expect(calls[1]?.params).toEqual({ ...current, name: "Marvin 2" });
	});

	it("refuses to rename a bot the daemon no longer knows", async () => {
		const rpc = { request: async () => null };
		await expect(renameBot(rpc as never, "gone", "x")).rejects.toThrow(/no identity/);
	});
});

describe("BotLanePanel mounted", () => {
	function botRpc(bots: Array<{ id: string; name: string }>) {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "bot.list") return bots;
				if (method === "session.create") return { sessionId: "session-1" };
				return { ok: true };
			},
		};
		return { rpc, calls };
	}

	it("lists bots and starts the selected bot's chat through the host's open action", async () => {
		const { rpc, calls } = botRpc([
			{ id: "marvin", name: "Marvin" },
			{ id: "trillian", name: "Trillian" },
		]);
		const opened: string[] = [];
		const container = await mount(<BotLanePanel rpc={rpc as never} onOpenSession={id => opened.push(id)} />);

		const rows = [...container.querySelectorAll<HTMLElement>("[data-bot-id]")];
		expect(rows.map(row => row.dataset.botId)).toEqual(["marvin", "trillian"]);

		const start = container.querySelector<HTMLElement>("[data-bot-action='start']")!;
		// No bot selected yet: the action is inert rather than creating a random one.
		expect(start.hasAttribute("disabled")).toBe(true);

		await click(rows[1]!);
		expect(start.hasAttribute("disabled")).toBe(false);
		await click(start);

		expect(calls.filter(call => call.method === "session.create")).toEqual([
			{ method: "session.create", params: { botId: "trillian" } },
		]);
		expect(opened).toEqual(["session-1"]);
	});

	it("keeps the session reachable without host navigation", async () => {
		const { rpc } = botRpc([{ id: "marvin", name: "Marvin" }]);
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		await click(container.querySelector<HTMLElement>("[data-bot-id='marvin']")!);
		await click(container.querySelector<HTMLElement>("[data-bot-action='start']")!);
		// A slot mount receives only `rpc`, so the panel must say where the
		// created conversation went instead of silently doing nothing.
		expect(container.querySelector("[data-bot-created-hint]") !== null).toBe(true);
	});

	it("shows the empty state instead of a dead primary action", async () => {
		const { rpc } = botRpc([]);
		const container = await mount(<BotLanePanel rpc={rpc as never} />);
		expect(container.querySelectorAll("[data-bot-id]").length).toBe(0);
		// Locale-independent: assert the key's own resolution, not one language.
		expect(container.textContent).toContain(t("agents.botsEmpty"));
	});
});
