import { describe, expect, it } from "bun:test";
import {
	callMcpAppTool,
	clearMcpAppModelContext,
	createMcpAppCallbacks,
	extractMcpAppHtml,
	getMcpAppModelContext,
	listMcpApps,
	type McpAppsRpc,
	McpAppTabStore,
	readMcpAppResource,
	updateMcpAppModelContext,
} from "./mcp-apps-client";

function createFakeRpc(handler?: (method: string, params?: Record<string, unknown>) => unknown) {
	const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
	const rpc: McpAppsRpc = {
		async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
			calls.push({ method, params });
			return (handler ? handler(method, params) : {}) as T;
		},
	};
	return { rpc, calls };
}

describe("mcp-apps-client RPC helpers", () => {
	it("routes all 6 mcp.apps.* RPC methods with expected payloads", async () => {
		const { rpc, calls } = createFakeRpc(() => ({ ok: true }));

		await listMcpApps(rpc, { sessionId: "s1", cwd: "/repo" });
		await readMcpAppResource(rpc, { serverName: "srv", uri: "ui://app/index.html", sessionId: "s1", cwd: "/repo" });
		await callMcpAppTool(rpc, {
			serverName: "srv",
			toolName: "run",
			arguments: { x: 1 },
			sessionId: "s1",
			cwd: "/repo",
		});
		await updateMcpAppModelContext(rpc, {
			sessionId: "s1",
			serverName: "srv",
			toolName: "view",
			structuredContent: { tab: "logs" },
		});
		await getMcpAppModelContext(rpc, { sessionId: "s1", consume: true });
		await clearMcpAppModelContext(rpc, { sessionId: "s1", appKey: "srv/view" });

		expect(calls.map(c => c.method)).toEqual([
			"mcp.apps.list",
			"mcp.apps.readResource",
			"mcp.apps.callTool",
			"mcp.apps.updateModelContext",
			"mcp.apps.getModelContext",
			"mcp.apps.clearModelContext",
		]);
		expect(calls[3]?.params?.appKey).toBe("srv/view");
		expect(calls[4]?.params).toEqual({ sessionId: "s1", consume: true });
		expect(calls[5]?.params).toEqual({ sessionId: "s1", appKey: "srv/view" });
	});

	it("prefers text/html;profile=mcp-app when extracting HTML", () => {
		expect(
			extractMcpAppHtml([
				{ mimeType: "text/plain", text: "plain" },
				{ mimeType: "text/html", text: "<p>generic</p>" },
				{ mimeType: "text/html;profile=mcp-app", text: "<p>mcp-app</p>" },
			]),
		).toBe("<p>mcp-app</p>");
		expect(extractMcpAppHtml([{ mimeType: "text/html", text: "<p>fallback</p>" }])).toBe("<p>fallback</p>");
		expect(extractMcpAppHtml([{ mimeType: "application/octet-stream", blob: "abc" }])).toBeUndefined();
	});

	it("wires McpAppFrame callbacks and gates updateModelContext on sessionId", async () => {
		const { rpc, calls } = createFakeRpc(() => ({ ok: true }));
		const opened: string[] = [];

		const withoutSession = createMcpAppCallbacks({
			rpc,
			serverName: "srv",
			toolName: "dashboard",
			onOpenLink: url => {
				opened.push(url);
			},
		});
		expect(withoutSession.updateModelContext).toBeUndefined();

		const withSession = createMcpAppCallbacks({
			rpc,
			serverName: "srv",
			toolName: "dashboard",
			sessionId: "s2",
			cwd: "/work",
			onOpenLink: url => {
				opened.push(url);
			},
		});
		await withSession.callTool?.("refresh", { force: true });
		await withSession.readResource?.("ui://srv/data.html");
		await withSession.updateModelContext?.({ structuredContent: { filter: "open" } });
		await withSession.openLink?.("https://example.com");

		expect(calls.map(c => c.method)).toEqual([
			"mcp.apps.callTool",
			"mcp.apps.readResource",
			"mcp.apps.updateModelContext",
		]);
		expect(calls[0]?.params).toEqual({
			serverName: "srv",
			toolName: "refresh",
			arguments: { force: true },
			sessionId: "s2",
			cwd: "/work",
		});
		expect(calls[2]?.params?.appKey).toBe("srv/dashboard");
		expect(opened).toEqual(["https://example.com"]);
	});
});

describe("McpAppTabStore", () => {
	it("refreshes the same (serverName, toolName) tab in place and handles close fallback", () => {
		const store = new McpAppTabStore();
		let notifications = 0;
		const unsub = store.subscribe(() => {
			notifications += 1;
		});

		store.openOrRefresh({
			serverName: "srv",
			toolName: "inspector",
			resourceUri: "ui://srv/inspector.html",
			title: "Inspector",
			toolInput: { id: 1 },
		});
		store.openOrRefresh({
			serverName: "srv",
			toolName: "metrics",
			resourceUri: "ui://srv/metrics.html",
		});
		expect(store.list().length).toBe(2);
		expect(store.getActiveKey()).toBe("srv/metrics");

		// Re-opening srv/inspector updates in place instead of adding a 3rd tab.
		store.openOrRefresh({
			serverName: "srv",
			toolName: "inspector",
			resourceUri: "ui://srv/inspector.html",
			toolResult: { status: "ok" },
		});
		expect(store.list().length).toBe(2);
		expect(store.getActiveKey()).toBe("srv/inspector");
		expect(store.getActive()?.toolInput).toEqual({ id: 1 });
		expect(store.getActive()?.toolResult).toEqual({ status: "ok" });

		// Closing active tab falls back to remaining tab.
		store.close("srv/inspector");
		expect(store.list().length).toBe(1);
		expect(store.getActiveKey()).toBe("srv/metrics");

		unsub();
		store.close("srv/metrics");
		expect(notifications).toBe(4);
	});
});
