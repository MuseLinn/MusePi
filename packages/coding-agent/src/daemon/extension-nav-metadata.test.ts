/**
 * Light rail metadata (#W488): the daemon answers `extensions.nav` (and the
 * light `extensions.list`) from module discovery + the build manifest, without
 * compiling slot payloads or loading every plugin. The full list remains the
 * authority and reconciles `destinations` + `slotKeys`; a disabled plugin must
 * vanish from both projections.
 */
import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PLUGIN_MODULE_KIND } from "../capability/extension-module";
import {
	collectDeclaredSlotKeys,
	collectDestinations,
	collectMarkdownBlockViews,
	collectSlotComponents,
	invalidateExtensionCaches,
	slotKeysOfComponents,
} from "./extension-artifact-compiler";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "./server";

const repoRoot = path.resolve(import.meta.dir, "../../../..");
const desktopPlugin = (name: string): string =>
	path.join(repoRoot, "apps", "desktop", "src", "plugins", name, "index.ts");

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

const previousArtifacts = process.env.MUSEPI_PLUGIN_ARTIFACTS;

afterEach(() => {
	if (previousArtifacts === undefined) delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
	else process.env.MUSEPI_PLUGIN_ARTIFACTS = previousArtifacts;
	invalidateExtensionCaches();
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** Write a minimal build manifest covering the desktop plugins the rail gates. */
function writeRailManifest(): string {
	const dir = tempDir("musepi-nav-artifacts-");
	for (const file of ["scheduled.js", "board.js", "capability.js", "panel.js"]) {
		fs.writeFileSync(path.join(dir, file), "export default null;\n", "utf8");
	}
	const manifest = {
		stamp: 1,
		entries: {},
		declarations: {
			[desktopPlugin("scheduled-tasks").replaceAll("\\", "/")]: [
				{ slot: "main", key: "scheduled", file: "scheduled.js", label: "Scheduled" },
				{ slot: "sidebar.panel.scheduled", file: "panel.js" },
			],
			[desktopPlugin("board-page").replaceAll("\\", "/")]: [{ slot: "main", key: "board", file: "board.js" }],
			[desktopPlugin("capability-center").replaceAll("\\", "/")]: [
				{ slot: "main", key: "capability", file: "capability.js" },
			],
		},
		destinations: {
			[desktopPlugin("bot-lane").replaceAll("\\", "/")]: [
				{
					id: "bot",
					label: "rail bots",
					icon: "robot",
					morphIcon: { idle: "bot", current: "bot" },
					panelId: "bot",
					keepsLane: true,
					order: 5,
				},
			],
			[desktopPlugin("pr-board").replaceAll("\\", "/")]: [
				{
					id: "prboard",
					label: "settings.prBoard",
					icon: "git-pull-request",
					order: 30,
					morphIcon: { idle: "prboard", current: "prboard" },
				},
			],
		},
		surfaces: {
			[desktopPlugin("bot-lane").replaceAll("\\", "/")]: { destinations: true },
			[desktopPlugin("pr-board").replaceAll("\\", "/")]: { destinations: true },
			[desktopPlugin("scheduled-tasks").replaceAll("\\", "/")]: { destinations: false },
			[desktopPlugin("board-page").replaceAll("\\", "/")]: { destinations: false },
			[desktopPlugin("capability-center").replaceAll("\\", "/")]: { destinations: false },
		},
	};
	fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest), "utf8");
	return dir;
}

function makeHarness(options: { disabled?: string[] } = {}) {
	const cwd = tempDir("musepi-nav-cwd-");
	const settings = {
		get: (key: string) => (key === "disabledExtensions" ? (options.disabled ?? []) : undefined),
		getRaw: () => undefined,
	};
	const host = {
		cwd: () => cwd,
		get: () => undefined,
		ensureRegistry: async () => null,
		settings: () => settings,
		snapshot: async () => ({ entries: [], state: {} }),
		setCollabToolProvider: () => {},
		setScheduledTaskProvider: () => {},
		setOnExtensionNotification: () => {},
		setPluginManagementProvider: () => {},
		setOnBotsChanged: () => {},
		setOnBotsActivity: () => {},
		setMcpAuthFlow: () => {},
		setConnectorConnectPort: () => {},
		setProjectIdResolver: () => {},
		setClientIntrospectPort: () => {},
		setProjectPromptOverlayPort: () => {},
		setBotRoutineDisabler: () => {},
	} as unknown as DaemonSessionHost;
	const server = new DaemonServer(host);
	const conn = { id: "nav", send: () => {} } as DaemonConnection;
	const rpc = (method: string, params?: Record<string, unknown>): Promise<unknown> =>
		server.handle(method, params, conn);
	return { rpc };
}

describe("light rail metadata from the build manifest", () => {
	it("serves destinations and seat keys without loading the plugin", async () => {
		const artifacts = writeRailManifest();
		process.env.MUSEPI_PLUGIN_ARTIFACTS = artifacts;
		const broken = tempDir("musepi-nav-broken-");
		const entry = path.join(broken, "index.ts");
		// If the collector loaded this module the throw would surface (and the
		// manifest destination would be lost); it must answer from the manifest.
		fs.writeFileSync(entry, 'throw new Error("must not load"); export const name = "broken";\n', "utf8");
		const rows = [{ kind: PLUGIN_MODULE_KIND, state: "active", path: entry }];

		const destinations = await collectDestinations(rows, broken, { manifestOnly: true });
		expect(destinations).toEqual([]);
		expect(await collectDestinations(rows, broken, { manifestOnly: true })).toEqual([]);
		expect(collectDeclaredSlotKeys(rows)).toEqual([]);

		const real = [{ kind: PLUGIN_MODULE_KIND, state: "active", path: desktopPlugin("bot-lane") }];
		const served = await collectDestinations(real, broken, { manifestOnly: true });
		expect(served).toEqual([
			{
				id: "bot",
				label: "rail bots",
				icon: "robot",
				morphIcon: { idle: "bot", current: "bot" },
				panelId: "bot",
				keepsLane: true,
				order: 5,
				extensionPath: desktopPlugin("bot-lane"),
			},
		]);
		// A disabled entry contributes nothing even though the manifest still
		// declares it.
		expect(
			await collectDestinations(
				[{ kind: PLUGIN_MODULE_KIND, state: "disabled", path: desktopPlugin("bot-lane") }],
				broken,
				{ manifestOnly: true },
			),
		).toEqual([]);
	});

	it("skips loading a scanned plugin that declares no UI surface", async () => {
		const artifacts = tempDir("musepi-nav-scan-");
		const pluginDir = tempDir("musepi-nav-noui-");
		const entry = path.join(pluginDir, "index.ts");
		const marker = path.join(pluginDir, "loaded.marker");
		// Loading this module leaves a marker behind: the assertion proves the
		// collectors skipped it instead of merely swallowing a load failure.
		fs.writeFileSync(
			entry,
			`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "loaded");\nexport const name = "no-ui";\n`,
		);
		const key = path.resolve(entry).replaceAll("\\", "/");
		fs.writeFileSync(
			path.join(artifacts, "manifest.json"),
			JSON.stringify({
				stamp: 1,
				entries: {},
				declarations: {},
				surfaces: {
					[key]: {
						toolViews: false,
						widgets: false,
						markdownBlocks: false,
						statusBar: false,
						skins: false,
						destinations: false,
					},
				},
			}),
			"utf8",
		);
		process.env.MUSEPI_PLUGIN_ARTIFACTS = artifacts;
		const rows = [{ kind: PLUGIN_MODULE_KIND, state: "active", path: entry }];
		expect(await collectSlotComponents(rows, pluginDir)).toEqual([]);
		expect(await collectDestinations(rows, pluginDir)).toEqual([]);
		expect(await collectMarkdownBlockViews(rows, pluginDir)).toEqual([]);
		expect(collectDeclaredSlotKeys(rows)).toEqual([]);
		expect(fs.existsSync(marker)).toBe(false);
	});

	it("derives seat keys from manifest declarations and ignores inactive entries", () => {
		process.env.MUSEPI_PLUGIN_ARTIFACTS = writeRailManifest();
		const keys = collectDeclaredSlotKeys([
			{ kind: PLUGIN_MODULE_KIND, state: "active", path: desktopPlugin("scheduled-tasks") },
			{ kind: PLUGIN_MODULE_KIND, state: "active", path: desktopPlugin("board-page") },
			{ kind: PLUGIN_MODULE_KIND, state: "active", path: desktopPlugin("capability-center") },
			{ kind: PLUGIN_MODULE_KIND, state: "disabled", path: desktopPlugin("bot-lane") },
			// Not in the manifest: left to the full list, never loaded here.
			{ kind: PLUGIN_MODULE_KIND, state: "active", path: path.join(repoRoot, "unknown-plugin", "index.ts") },
		]);
		expect(keys).toEqual(["main#board", "main#capability", "main#scheduled", "sidebar.panel.scheduled"]);
	});

	it("encodes keyed, entryKinds and unkeyed seats the same way the client reads them", () => {
		expect(
			slotKeysOfComponents([
				{ slot: "main", key: "scheduled" },
				{ slot: "main", key: "scheduled" },
				{ slot: "conversation.chat.node", entryKinds: ["user", "assistant"] },
				{ slot: "panel.shell" },
			]),
		).toEqual(["conversation.chat.node#assistant", "conversation.chat.node#user", "main#scheduled", "panel.shell"]);
	});
});

describe("extensions.nav and light extensions.list", () => {
	it("answers nav with destinations and slotKeys and no compiled payload", async () => {
		process.env.MUSEPI_PLUGIN_ARTIFACTS = writeRailManifest();
		const { rpc } = makeHarness();
		const res = (await rpc("extensions.nav")) as {
			destinations: Array<{ id: string }>;
			slotKeys: string[];
			components?: unknown;
		};
		expect(res.destinations.map(d => d.id)).toEqual(["bot", "prboard"]);
		expect(res.slotKeys).toContain("main#scheduled");
		expect(res.slotKeys).toContain("main#board");
		expect(res.slotKeys).toContain("main#capability");
		expect(res.components).toBeUndefined();
	}, 60_000);

	it("carries the same metadata on the light list without compiled payloads", async () => {
		process.env.MUSEPI_PLUGIN_ARTIFACTS = writeRailManifest();
		const { rpc } = makeHarness();
		const res = (await rpc("extensions.list", { components: false })) as {
			components?: unknown;
			destinations?: Array<{ id: string }>;
			slotKeys?: string[];
			version?: string;
		};
		expect(res.components).toBeUndefined();
		expect(res.destinations?.map(d => d.id)).toEqual(["bot", "prboard"]);
		expect(res.slotKeys).toContain("main#scheduled");
		expect(typeof res.version).toBe("string");
	}, 120_000);

	it("drops a disabled plugin's destination and seat keys", async () => {
		process.env.MUSEPI_PLUGIN_ARTIFACTS = writeRailManifest();
		const { rpc } = makeHarness({ disabled: ["bot-lane", "scheduled-tasks"] });
		const nav = (await rpc("extensions.nav")) as {
			destinations: Array<{ id: string }>;
			slotKeys: string[];
		};
		expect(nav.destinations.map(d => d.id)).toEqual(["prboard"]);
		expect(nav.slotKeys).not.toContain("main#scheduled");
		expect(nav.slotKeys).toContain("main#board");
	}, 60_000);

	it("omits nav metadata on light list without MUSEPI_PLUGIN_ARTIFACTS instead of wiping to []", async () => {
		delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
		const { rpc } = makeHarness();
		const light = (await rpc("extensions.list", { components: false })) as {
			destinations?: Array<{ id: string }>;
			slotKeys?: string[];
			version?: string;
		};
		expect(light.destinations).toBeUndefined();
		expect(light.slotKeys).toBeUndefined();
		expect(typeof light.version).toBe("string");
	}, 60_000);
});
