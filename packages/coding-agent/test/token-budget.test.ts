import { describe, expect, it } from "bun:test";
import {
	buildProjectPromptOverlay,
	computeProjectTokenBudget,
	estimateTextTokens,
	isBlockedMcpName,
	type TokenBudgetCandidate,
} from "../src/extensibility/token-budget";

function makeCandidate(
	overrides: Partial<TokenBudgetCandidate> & Pick<TokenBudgetCandidate, "id" | "kind">,
): TokenBudgetCandidate {
	return {
		name: overrides.id,
		displayName: overrides.id,
		scope: "global",
		effectiveScope: "global",
		enabled: true,
		indexTokens: 100,
		fullTokens: 1000,
		deepLink: `app://project/p1/extensions`,
		...overrides,
	};
}

describe("token-budget engine", () => {
	it("estimates ASCII and CJK tokens deterministically", () => {
		expect(estimateTextTokens("")).toBe(0);
		expect(estimateTextTokens("abcd")).toBe(1);
		expect(estimateTextTokens("中文测试")).toBeGreaterThanOrEqual(3);
	});

	it("keeps everything included at exact budget boundary (used === limit)", () => {
		const report = computeProjectTokenBudget({
			projectId: "p1",
			budgets: { rulesMaxTokens: 1000, extensionsMaxTokens: 1000 },
			candidates: [
				makeCandidate({ id: "rule:r1", kind: "rule", alwaysApply: true, indexTokens: 50, fullTokens: 1000 }),
				makeCandidate({ id: "skill:s1", kind: "skill", indexTokens: 400, fullTokens: 5000 }),
				makeCandidate({ id: "mcp:m1", kind: "mcp", indexTokens: 60, fullTokens: 600 }),
			],
		});
		expect(report.overBudget).toBe(false);
		expect(report.demotedItems).toHaveLength(0);
		expect(report.excludedItems).toHaveLength(0);
		expect(report.rules.usedTokens).toBe(1000);
		expect(report.extensions.usedTokens).toBe(1000);
	});

	it("demotes lowest-scope largest alwaysApply rule to pointer when over limit + 1", () => {
		const report = computeProjectTokenBudget({
			projectId: "p1",
			budgets: { rulesMaxTokens: 1000, extensionsMaxTokens: 10_000 },
			candidates: [
				makeCandidate({
					id: "rule:project-big",
					kind: "rule",
					scope: "project",
					alwaysApply: true,
					indexTokens: 40,
					fullTokens: 600,
				}),
				makeCandidate({
					id: "rule:global-big",
					kind: "rule",
					scope: "global",
					alwaysApply: true,
					indexTokens: 40,
					fullTokens: 401,
				}),
			],
		});
		expect(report.overBudget).toBe(true);
		expect(report.demotedItems.map(i => i.id)).toEqual(["rule:global-big"]);
		expect(report.demotedItems[0]?.activeTokens).toBe(40);
		expect(report.rules.usedTokens).toBe(640);
		expect(report.promptNotice).toContain("app://project/p1/budget");
	});

	it("excludes largest global extensions before project ones deterministically", () => {
		const candidates: TokenBudgetCandidate[] = [
			makeCandidate({ id: "skill:proj-heavy", kind: "skill", scope: "project", indexTokens: 900, fullTokens: 5000 }),
			makeCandidate({ id: "mcp:global-b", kind: "mcp", scope: "global", indexTokens: 50, fullTokens: 700 }),
			makeCandidate({ id: "mcp:global-a", kind: "mcp", scope: "global", indexTokens: 50, fullTokens: 700 }),
			makeCandidate({
				id: "skill:builtin-tiny",
				kind: "skill",
				scope: "builtin",
				indexTokens: 100,
				fullTokens: 2000,
			}),
			makeCandidate({
				id: "mcp:disabled",
				kind: "mcp",
				scope: "global",
				enabled: false,
				indexTokens: 50,
				fullTokens: 9999,
			}),
		];
		const first = computeProjectTokenBudget({
			projectId: "p1",
			budgets: { rulesMaxTokens: 20_000, extensionsMaxTokens: 1600 },
			candidates,
		});
		const second = computeProjectTokenBudget({
			projectId: "p1",
			budgets: { rulesMaxTokens: 20_000, extensionsMaxTokens: 1600 },
			candidates: [...candidates].reverse(),
		});
		// Identical result regardless of input order
		expect(first.excludedItems.map(i => i.id)).toEqual(second.excludedItems.map(i => i.id));
		// 2400 total → evict builtin-tiny (100) → 2300 → evict global-a (700, tie-break id asc) → 1600 === limit
		expect(first.excludedItems.map(i => i.id)).toEqual(["mcp:global-a", "skill:builtin-tiny"]);
		// Project heavy item preserved
		expect(first.items.find(i => i.id === "skill:proj-heavy")?.budgetStatus).toBe("included");
		// Disabled item never counted or evicted
		expect(first.items.find(i => i.id === "mcp:disabled")?.budgetStatus).toBe("disabled");
		expect(first.items.find(i => i.id === "mcp:disabled")?.activeTokens).toBe(0);
	});

	it("builds prompt overlay sets and matches MCP server tool prefixes", () => {
		const report = computeProjectTokenBudget({
			projectId: "proj-a",
			budgets: { rulesMaxTokens: 100, extensionsMaxTokens: 500 },
			candidates: [
				makeCandidate({
					id: "rule:big",
					name: "big",
					kind: "rule",
					alwaysApply: true,
					indexTokens: 20,
					fullTokens: 200,
				}),
				makeCandidate({
					id: "skill:off",
					name: "off",
					kind: "skill",
					enabled: false,
					indexTokens: 50,
					fullTokens: 50,
				}),
				makeCandidate({ id: "skill:heavy", name: "heavy", kind: "skill", indexTokens: 600, fullTokens: 600 }),
				makeCandidate({ id: "mcp:jira", name: "jira", kind: "mcp", indexTokens: 10, fullTokens: 300 }),
			],
		});
		const extensions = report.items.map(item => ({
			id: item.id,
			kind: item.kind,
			name: item.name,
			displayName: item.displayName,
			sourceScope: item.scope,
			effectiveScope: item.effectiveScope,
			globalEnabled: item.budgetStatus !== "disabled",
			enabled: item.budgetStatus !== "disabled",
			tokenEstimate: {
				indexTokens: item.indexTokens,
				fullTokens: item.fullTokens,
				activeTokens: item.activeTokens,
			},
			budgetStatus: item.budgetStatus,
			deepLink: item.deepLink,
		}));
		const overlay = buildProjectPromptOverlay(extensions, report);
		expect(overlay.projectId).toBe("proj-a");
		expect(overlay.disabledSkillNames.has("off")).toBe(true);
		expect(overlay.demotedRuleNames.has("big")).toBe(true);
		expect(overlay.excludedSkillNames.has("heavy")).toBe(true);
		expect(overlay.promptNotice).toContain("app://project/proj-a/budget");
		expect(isBlockedMcpName("mcp__jira__search", new Set(["jira"]))).toBe(true);
		expect(isBlockedMcpName("jira", new Set(["jira"]))).toBe(true);
		expect(isBlockedMcpName("mcp__github__list_prs", new Set(["jira"]))).toBe(false);
	});

	it("evicts individual heavy MCP tools deterministically while keeping the server partially usable", () => {
		const report = computeProjectTokenBudget({
			projectId: "proj-mcp",
			budgets: { rulesMaxTokens: 20_000, extensionsMaxTokens: 900 },
			candidates: [
				makeCandidate({
					id: "mcp:gemini-docs",
					name: "gemini-docs",
					kind: "mcp",
					scope: "global",
					indexTokens: 50,
					fullTokens: 1532,
					toolCount: 2,
					tools: [
						{ name: "search_docs", tokens: 899 },
						{ name: "get_heavy_doc", tokens: 633 },
					],
				}),
			],
		});
		expect(report.overBudget).toBe(true);
		expect(report.mcp.excludedToolCount).toBe(1);
		const item = report.items[0]!;
		expect(item.toolCount).toBe(2);
		expect(item.budgetStatus).toBe("included");
		expect(item.activeTokens).toBe(633);
		expect(item.excludedToolCount).toBe(1);
		expect(item.excludedToolTokens).toBe(899);
		expect(item.excludedTools).toEqual([{ name: "search_docs", tokens: 899 }]);
		expect(report.promptNotice).toContain("1 MCP tool(s) excluded");

		const overlay = buildProjectPromptOverlay(
			[
				{
					id: item.id,
					kind: item.kind,
					name: item.name,
					displayName: item.displayName,
					sourceScope: item.scope,
					effectiveScope: item.effectiveScope,
					globalEnabled: true,
					enabled: true,
					tokenEstimate: {
						indexTokens: item.indexTokens,
						fullTokens: item.fullTokens,
						activeTokens: item.activeTokens,
					},
					budgetStatus: item.budgetStatus,
					excludedToolCount: item.excludedToolCount,
					excludedToolTokens: item.excludedToolTokens,
					excludedTools: item.excludedTools,
					deepLink: item.deepLink,
				},
			],
			report,
		);
		expect(overlay.excludedMcpNames.size).toBe(0);
		expect(overlay.excludedMcpToolNames.has("mcp__gemini_docs_search_docs")).toBe(true);
		expect(overlay.excludedMcpToolNames.has("mcp__gemini_docs_get_heavy_doc")).toBe(false);
	});
});
