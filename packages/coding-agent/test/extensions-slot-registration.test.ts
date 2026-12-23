/**
 * The desktop shell lives behind slots: `main.conversation` (conversation page),
 * `main.capability` (capability center), `panel.shell` and the rail. A daemon
 * that does not discover the desktop plugin packages serves no slot component,
 * and every one of those surfaces renders blank — the failure is invisible in
 * the row list, so pin the compiled contribution here.
 */
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "../src/daemon/server";

const modesDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-slots-"));
process.env.MUSEPI_MODES_DIR = modesDir;

function makeHarness() {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-slots-cwd-"));
	const host = {
		cwd: () => cwd,
		get: () => undefined,
		ensureRegistry: async () => null,
		settings: () => ({ get: () => undefined, getRaw: () => undefined }),
		snapshot: async () => ({ entries: [], state: {} }),
		setCollabToolProvider: () => {},
		setScheduledTaskProvider: () => {},
		setOnExtensionNotification: () => {},
		setPluginManagementProvider: () => {},
		setOnBotsChanged: () => {},
		setOnBotsActivity: () => {},
		setMcpAuthFlow: () => {},
		setConnectorConnectPort: () => {},
		setBotRoutineDisabler: () => {},
	} as unknown as DaemonSessionHost;
	const server = new DaemonServer(host);
	const conn = { id: "slots", send: () => {} } as DaemonConnection;
	const rpc = (method: string, params?: Record<string, unknown>): Promise<unknown> =>
		server.handle(method, params, conn);
	return { rpc };
}

describe("desktop slot registration", () => {
	it("serves the chat view and capability center as slot components", async () => {
		const { rpc } = makeHarness();
		const res = (await rpc("extensions.list")) as {
			extensions: Array<{ id: string; builtin?: boolean; kind?: string }>;
			components: Array<{ slot: string; key?: string; code?: string; extensionId: string }>;
			slotKeys?: string[];
		};
		const byId = new Map(res.extensions.map(entry => [entry.id, entry]));
		for (const id of ["chat-view", "capability-center", "panel"]) {
			expect(byId.get(id)?.builtin).toBe(true);
			expect(byId.get(id)?.kind).toBe("plugin-module");
		}
		// Both desktop surfaces register under the shared "main" seat now
		// (apps/desktop/src/plugins/chat-view/index.ts, capability-center);
		// the old main.conversation / main.capability seats no longer exist.
		const slots = new Set(res.components.map(component => component.slot));
		expect(slots).toContain("main");
		// extensionId is the entry path, not the package name; the chat
		// surface is the `main` seat's `conversation` key.
		const chat = res.components.find(component => component.slot === "main" && component.key === "conversation");
		expect((chat?.code?.length ?? 0) > 0).toBe(true);
		// The full payload carries the seat-key projection the client reconciles
		// its light metadata against.
		expect(res.slotKeys).toContain("main#conversation");
	}, 120_000);

	it("answers the light poll without the compiled payloads", async () => {
		const { rpc } = makeHarness();
		const light = (await rpc("extensions.list", { components: false })) as {
			components?: unknown[];
			version?: string;
			extensions: unknown[];
			destinations?: unknown[];
			slotKeys?: string[];
		};
		expect(light.components).toBeUndefined();
		expect(typeof light.version).toBe("string");
		expect(Array.isArray(light.extensions)).toBe(true);
		// Rail metadata rides on the light shape only when a build manifest or
		// full-list snapshot can back it; otherwise omit rather than returning
		// a false empty [] that wipes packaged rail destinations.
		expect(light.destinations === undefined || Array.isArray(light.destinations)).toBe(true);
		expect(light.slotKeys === undefined || Array.isArray(light.slotKeys)).toBe(true);
	}, 120_000);
});
