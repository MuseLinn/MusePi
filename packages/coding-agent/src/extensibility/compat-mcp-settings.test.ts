import { describe, expect, it } from "bun:test";
import { type ExtensionMcpHost, ExtensionMcpRegistry } from "./extensions/mcp-servers";
import type { ExtensionAPI, ExtensionRuntime } from "./extensions/types";
import { createPluginAPI, createPluginRecord, runPluginInFiber } from "./plugin-runtime/plugin-api";

/**
 * The upstream Pi surface the compatibility base serves for settings and MCP.
 *
 * A foreign extension reaches these through the façade (`pi.getSettings`,
 * `pi.getMcpServers`, `pi.registerMcpServer`), which is a different object from
 * the handler context's `ctx.registerMcpServer`. Both write the runner's one
 * registry, so the test mounts the façade the way production does.
 */
function fakeMcpHost(): ExtensionMcpHost {
	const connected = new Set<string>();
	return {
		async connectServers(configs: Record<string, unknown>) {
			for (const name of Object.keys(configs)) connected.add(name);
			return { tools: [], errors: new Map<string, string>(), connectedServers: [...connected], exaApiKeys: [] };
		},
		async disconnectServer(name: string) {
			connected.delete(name);
		},
		getConnectionStatus(name: string) {
			return connected.has(name) ? "connected" : "disconnected";
		},
	} as unknown as ExtensionMcpHost;
}

const CONFIG = { command: "node", args: ["server.mjs"] } as never;

async function api() {
	const extension = createPluginRecord("probe-plugin", "probe-plugin/index.ts");
	const runtime = {
		flagValues: new Map<string, boolean | string>(),
		pendingProviderRegistrations: [],
		pendingMediaProviderRegistrations: [],
		pendingDesignSystemRegistrations: [],
	} as unknown as ExtensionRuntime;
	const eventBus = {} as never;
	let facade!: ExtensionAPI;
	await runPluginInFiber(
		extension,
		runtime,
		process.cwd(),
		eventBus,
		entry => {
			facade = entry as unknown as ExtensionAPI;
		},
		ownContext => createPluginAPI(extension, runtime, process.cwd(), eventBus, ownContext),
	);
	return { extension, runtime, facade };
}

describe("pi.getMcpServers", () => {
	it("reports nothing before a session binds the registry", async () => {
		const { facade } = await api();
		expect(facade.getMcpServers()).toEqual([]);
		await expect(facade.registerMcpServer("docs", CONFIG)).rejects.toThrow(/without a session/);
		await expect(facade.unregisterMcpServer("docs")).resolves.toBe(false);
	});

	it("lists what this extension registered, attributed to it", async () => {
		const { facade, runtime } = await api();
		runtime.mcpServers = new ExtensionMcpRegistry(() => fakeMcpHost());

		await expect(facade.registerMcpServer("docs", CONFIG)).resolves.toEqual({ name: "docs" });
		expect(facade.getMcpServers()).toEqual([{ name: "docs", config: CONFIG, extensionPath: "probe-plugin" }]);

		await expect(facade.unregisterMcpServer("docs")).resolves.toBe(true);
		expect(facade.getMcpServers()).toEqual([]);
	});
});

describe("pi.getSettings", () => {
	it("refuses to invent settings when the host supplied none", async () => {
		const { facade } = await api();
		expect(() => facade.getSettings()).toThrow(/without settings/);
	});

	it("returns the snapshot the runner bound", async () => {
		const { facade, runtime } = await api();
		runtime.getSettings = () => ({ modelRoles: { default: "provider/model" } });
		expect(facade.getSettings()).toEqual({ modelRoles: { default: "provider/model" } });
	});
});
