import { describe, expect, it } from "bun:test";
import { mcpAppMetaFromResult, parseMcpToolIdentity } from "./tool-card-meta";

describe("tool-card-meta", () => {
	it("parses mcp__server__tool and server/tool wire names", () => {
		expect(parseMcpToolIdentity("mcp__acme__deployments")).toEqual({
			serverName: "acme",
			toolName: "deployments",
		});
		expect(parseMcpToolIdentity("acme/metrics")).toEqual({
			serverName: "acme",
			toolName: "metrics",
		});
		expect(parseMcpToolIdentity("bash")).toBeUndefined();
	});

	it("extracts ui:// metadata from tool results and rejects non-ui schemes", () => {
		expect(
			mcpAppMetaFromResult(
				"mcp__acme__deployments",
				{ env: "prod" },
				{ details: { ui: { resourceUri: "ui://acme/deployments.html" } } },
			),
		).toEqual({
			serverName: "acme",
			toolName: "deployments",
			resourceUri: "ui://acme/deployments.html",
			toolInput: { env: "prod" },
			toolResult: { details: { ui: { resourceUri: "ui://acme/deployments.html" } } },
		});

		expect(
			mcpAppMetaFromResult("custom_tool", null, {
				details: { serverName: "srv", toolName: "view", ui: { resourceUri: "UI://srv/view.html" } },
			}),
		).toEqual({
			serverName: "srv",
			toolName: "view",
			resourceUri: "UI://srv/view.html",
			toolResult: { details: { serverName: "srv", toolName: "view", ui: { resourceUri: "UI://srv/view.html" } } },
		});

		expect(
			mcpAppMetaFromResult("mcp__acme__deployments", {}, { details: { ui: { resourceUri: "https://evil.test" } } }),
		).toBeUndefined();
		expect(mcpAppMetaFromResult("mcp__acme__deployments", {}, { details: {} })).toBeUndefined();
	});
});
