import { describe, expect, it } from "bun:test";
import type { ExtensionIntrospectionRow, ProjectTokenBudgetReport } from "@musepi/pi-wire";
import { CLIENT_DEEP_LINK_SPECS, ClientIntrospectTool, projectIntrospectionRow } from "../src/tools/client-introspect";

const SAFE_APP_LINK_RE = /^app:\/\/(settings|project|plugin|skill|mcp|panel|session|view)\/[^\s]+$/;

describe("ClientIntrospectTool", () => {
	it("returns route specs without requiring a daemon handle", async () => {
		const tool = new ClientIntrospectTool();
		const res = await tool.execute("tc-1", { action: "list_routes" });
		const parsed = JSON.parse(res.content[0]!.type === "text" ? res.content[0]!.text : "{}");
		expect(parsed.ok).toBe(true);
		expect(parsed.routes.length).toBe(CLIENT_DEEP_LINK_SPECS.length);
	});

	it("projects rows strictly without body/secret leaks and clamps limit to 50", async () => {
		const noisyRow = {
			id: "plugin:demo",
			kind: "plugin" as const,
			name: "demo",
			scope: "global" as const,
			effectiveScope: "project" as const,
			enabled: false,
			budgetStatus: "disabled" as const,
			tokenEstimate: 123.7,
			deepLink: "app://plugin/demo?project=p1",
			description: "A".repeat(160),
			content: "SUPER SECRET RULE BODY",
			apiKey: "sk-should-never-appear",
		} as ExtensionIntrospectionRow & { content: string; apiKey: string };

		const projected = projectIntrospectionRow(noisyRow);
		expect(projected).not.toHaveProperty("content");
		expect(projected).not.toHaveProperty("apiKey");
		expect(projected.tokenEstimate).toBe(124);
		expect(projected.description!.length).toBeLessThanOrEqual(80);
		expect(SAFE_APP_LINK_RE.test(projected.deepLink)).toBe(true);

		const manyRows = Array.from({ length: 80 }, (_, idx) => ({
			...noisyRow,
			id: `skill:s-${idx}`,
			kind: "skill" as const,
			name: `s-${idx}`,
			deepLink: `app://skill/s-${idx}`,
		}));

		const tool = new ClientIntrospectTool();
		const res = await tool.execute("tc-2", { action: "list_extensions", limit: 999 }, undefined, undefined, {
			clientIntrospect: {
				listExtensions: async () => manyRows,
				getBudget: async () => ({}) as ProjectTokenBudgetReport,
				listProjects: async () => [],
			},
		} as any);
		const body = JSON.parse(res.content[0]!.type === "text" ? res.content[0]!.text : "{}");
		expect(body.limit).toBe(50);
		expect(body.extensions).toHaveLength(50);
		expect(body.total).toBe(80);
		for (const row of body.extensions) {
			expect(row).not.toHaveProperty("content");
			expect(row).not.toHaveProperty("apiKey");
			expect(SAFE_APP_LINK_RE.test(row.deepLink)).toBe(true);
		}
	});
});
