import { describe, expect, test } from "bun:test";
import {
	buildMCPAppHostCapabilities,
	DEFAULT_MCP_APP_CSP,
	handleMCPAppNotification,
	handleMCPAppRequest,
	injectMCPAppCspMeta,
	MCP_APP_PROTOCOL_VERSION,
	sanitizeExternalLinkUrl,
} from "./protocol";

describe("MCP Apps client bridge protocol", () => {
	test("advertises conversation capabilities only on inline and aux_pane surfaces", () => {
		expect(buildMCPAppHostCapabilities("inline").message).toEqual({});
		expect(buildMCPAppHostCapabilities("aux_pane").updateModelContext).toEqual({});
		const globalCaps = buildMCPAppHostCapabilities("global");
		expect(globalCaps.message).toBeUndefined();
		expect(globalCaps.updateModelContext).toBeUndefined();
		expect(globalCaps.serverTools).toEqual({});
	});

	test("handles ui/initialize handshake", async () => {
		const res = await handleMCPAppRequest(
			{ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} },
			"aux_pane",
			{ theme: "dark", displayMode: "fullscreen" },
			{},
		);
		expect(res.error).toBeUndefined();
		expect(res.result).toEqual({
			protocolVersion: MCP_APP_PROTOCOL_VERSION,
			hostCapabilities: buildMCPAppHostCapabilities("aux_pane"),
			hostContext: { theme: "dark", displayMode: "fullscreen" },
		});
	});

	test("routes tools/call, resources/read, ui/message, and ui/update-model-context", async () => {
		const seen: string[] = [];
		const callbacks = {
			callTool: async (name: string, args: Record<string, unknown>) => {
				seen.push(`tool:${name}:${JSON.stringify(args)}`);
				return { ok: true };
			},
			readResource: async (uri: string) => {
				seen.push(`res:${uri}`);
				return { contents: [] };
			},
			sendMessage: async (payload: { role: string; content: unknown }) => {
				seen.push(`msg:${payload.role}`);
				return {};
			},
			updateModelContext: async (payload: { structuredContent?: unknown }) => {
				seen.push(`ctx:${JSON.stringify(payload.structuredContent)}`);
			},
		};

		await handleMCPAppRequest(
			{ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "refresh", arguments: { page: 1 } } },
			"inline",
			{},
			callbacks,
		);
		await handleMCPAppRequest(
			{ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "ui://acme/app.html" } },
			"inline",
			{},
			callbacks,
		);
		await handleMCPAppRequest(
			{
				jsonrpc: "2.0",
				id: 4,
				method: "ui/message",
				params: { role: "user", content: [{ type: "text", text: "hi" }] },
			},
			"inline",
			{},
			callbacks,
		);
		await handleMCPAppRequest(
			{ jsonrpc: "2.0", id: 5, method: "ui/update-model-context", params: { structuredContent: { tab: "logs" } } },
			"aux_pane",
			{},
			callbacks,
		);

		expect(seen).toEqual(['tool:refresh:{"page":1}', "res:ui://acme/app.html", "msg:user", 'ctx:{"tab":"logs"}']);

		// Global surface rejects conversation-only methods
		const deniedMsg = await handleMCPAppRequest(
			{ jsonrpc: "2.0", id: 6, method: "ui/message", params: { role: "user", content: [] } },
			"global",
			{},
			callbacks,
		);
		expect(deniedMsg.error?.code).toBe(-32601);
	});

	test("sanitizes ui/open-link and rejects unknown methods", async () => {
		expect(sanitizeExternalLinkUrl("https://example.com/docs")).toBe("https://example.com/docs");
		expect(sanitizeExternalLinkUrl("javascript:alert(1)")).toBeUndefined();

		const badLink = await handleMCPAppRequest(
			{ jsonrpc: "2.0", id: 7, method: "ui/open-link", params: { url: "javascript:alert(1)" } },
			"inline",
			{},
			{ openLink: () => {} },
		);
		expect(badLink.error?.code).toBe(-32602);

		const unknown = await handleMCPAppRequest({ jsonrpc: "2.0", id: 8, method: "ui/nonexistent" }, "inline", {}, {});
		expect(unknown.error?.code).toBe(-32601);
	});

	test("handles size-change and initialized notifications", () => {
		let init = false;
		let h = 0;
		handleMCPAppNotification(
			{ jsonrpc: "2.0", method: "ui/notifications/initialized" },
			{
				onInitialized: () => {
					init = true;
				},
			},
		);
		handleMCPAppNotification(
			{ jsonrpc: "2.0", method: "ui/notifications/size-change", params: { height: 320 } },
			{
				onSizeChange: v => {
					h = v;
				},
			},
		);
		expect(init).toBe(true);
		expect(h).toBe(320);
	});

	test("injects default-deny CSP when missing and preserves existing CSP", () => {
		const plain = "<html><head><title>App</title></head><body>Hi</body></html>";
		const secured = injectMCPAppCspMeta(plain);
		expect(secured).toContain(DEFAULT_MCP_APP_CSP);

		const custom =
			'<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"></head></html>';
		expect(injectMCPAppCspMeta(custom)).toBe(custom);
	});
});
