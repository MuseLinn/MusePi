import type { RpcClient } from "@musepi/client-core";
import { LiquidPrismGauge } from "@musepi/client-ui-primitives";
import type { ExtensionManifestEntry, ProjectTokenBudgetReport, WorkspaceProject } from "@musepi/pi-wire";
import ProjectSettingsPage from "../../src/plugins/ui-settings-project/page";
import { mount } from "../gui-probe-helpers";

function makeFixtures(): {
	project: WorkspaceProject;
	extensions: ExtensionManifestEntry[];
	budget: ProjectTokenBudgetReport;
} {
	const project = {
		id: "proj-1",
		name: "MusePi",
		root: "D:/Projects/Agents/MusePi",
		additionalDirs: ["D:/Projects/Agents/references"],
		gitRemote: "MuseLinn/MusePi",
		createdAt: 1,
		updatedAt: 1,
	} as unknown as WorkspaceProject;
	const skills: ExtensionManifestEntry[] = Array.from({ length: 18 }, (_, i) => ({
		id: `skill:skill-${i}`,
		kind: "skill",
		name: `skill-${i}`,
		displayName: i === 0 ? "musepi-ui-design-guide" : i === 1 ? "musepi-gui-visual-probe" : `skill-${i}`,
		description:
			i === 0
				? "UI clarification protocol, primitive selection, and performance redlines."
				: `Reusable workflow skill #${i}`,
		sourceScope: i === 0 ? "project" : "global",
		effectiveScope: i === 0 ? "project" : "global",
		globalEnabled: true,
		projectOverride: i === 2 ? false : null,
		enabled: i !== 2,
		parentPluginId: i < 4 ? "plugin:musepi-kit" : undefined,
		tokenEstimate: { indexTokens: 120, fullTokens: 480, activeTokens: i === 1 ? 0 : i === 2 ? 0 : 120 },
		budgetStatus: i === 1 ? "excluded" : i === 2 ? "disabled" : "included",
		budgetReason: i === 1 ? "over_extensions_budget" : undefined,
		deepLink: `app://skill/skill-${i}`,
	}));
	const mcps: ExtensionManifestEntry[] = [
		{
			id: "mcp:cad_cad",
			kind: "mcp",
			name: "cad_cad",
			displayName: "cad_cad",
			description: "141 tools · Commercial & open-source CAD bridge",
			sourceScope: "global",
			effectiveScope: "global",
			globalEnabled: true,
			enabled: true,
			tokenEstimate: { indexTokens: 200, fullTokens: 4213, activeTokens: 4213 },
			budgetStatus: "included",
			deepLink: "app://mcp/cad_cad",
		},
		{
			id: "mcp:gemini-api-docs",
			kind: "mcp",
			name: "gemini-api-docs",
			displayName: "gemini-api_gemini-api-docs",
			description: "Live API docs lookup and code snippet search",
			sourceScope: "global",
			effectiveScope: "global",
			globalEnabled: true,
			enabled: true,
			tokenEstimate: { indexTokens: 120, fullTokens: 1532, activeTokens: 0 },
			budgetStatus: "excluded",
			budgetReason: "over_extensions_budget",
			deepLink: "app://mcp/gemini-api-docs",
		},
	];
	const rules: ExtensionManifestEntry[] = [
		{
			id: "rule:agents",
			kind: "rule",
			name: "AGENTS.md",
			displayName: "AGENTS.md",
			description: "Always-on repository contract and rule routing.",
			sourceScope: "project",
			effectiveScope: "project",
			globalEnabled: true,
			enabled: true,
			tokenEstimate: { indexTokens: 220, fullTokens: 1840, activeTokens: 220 },
			budgetStatus: "demoted_pointer",
			budgetReason: "over_rules_budget",
			deepLink: "app://rule/agents",
		},
		{
			id: "rule:global",
			kind: "rule",
			name: "global-rules.md",
			displayName: "global-rules.md",
			description: "Windows search and command reliability rules.",
			sourceScope: "global",
			effectiveScope: "global",
			globalEnabled: true,
			enabled: true,
			tokenEstimate: { indexTokens: 160, fullTokens: 729, activeTokens: 729 },
			budgetStatus: "included",
			deepLink: "app://rule/global",
		},
	];
	const budget: ProjectTokenBudgetReport = {
		projectId: "proj-1",
		workspaceFilter: null,
		approximate: true,
		autoDegradeOverBudget: true,
		budgets: { rulesMaxTokens: 20000, extensionsMaxTokens: 20000 },
		rules: {
			usedTokens: 8145,
			limitTokens: 20000,
			percent: 40.7,
			overBudget: false,
			includedCount: 1,
			demotedCount: 1,
			excludedCount: 0,
			disabledCount: 0,
		},
		extensions: {
			usedTokens: 21306,
			limitTokens: 20000,
			percent: 106.5,
			overBudget: true,
			includedCount: 17,
			demotedCount: 0,
			excludedCount: 2,
			disabledCount: 1,
		},
		skills: {
			usedTokens: 15693,
			limitTokens: 20000,
			percent: 78.5,
			percentOfCombined: 78.5,
			includedCount: 16,
			demotedCount: 0,
			excludedCount: 1,
			disabledCount: 1,
		},
		mcp: {
			usedTokens: 5613,
			limitTokens: 20000,
			percent: 28.1,
			percentOfCombined: 28.1,
			includedCount: 1,
			demotedCount: 0,
			excludedCount: 1,
			disabledCount: 0,
		},
		overBudget: true,
		items: [
			...rules.map(r => ({
				id: r.id,
				kind: "rule" as const,
				name: r.name,
				displayName: r.displayName,
				scope: r.sourceScope,
				effectiveScope: r.effectiveScope,
				indexTokens: r.tokenEstimate.indexTokens,
				fullTokens: r.tokenEstimate.fullTokens,
				activeTokens: r.tokenEstimate.activeTokens,
				budgetStatus: r.budgetStatus,
				budgetReason: r.budgetReason,
				alwaysApply: true,
				deepLink: r.deepLink,
			})),
			...skills.map(s => ({
				id: s.id,
				kind: "skill" as const,
				name: s.name,
				displayName: s.displayName,
				scope: s.sourceScope,
				effectiveScope: s.effectiveScope,
				parentPluginId: s.parentPluginId,
				indexTokens: s.tokenEstimate.indexTokens,
				fullTokens: s.tokenEstimate.fullTokens,
				activeTokens: s.tokenEstimate.activeTokens,
				budgetStatus: s.budgetStatus,
				budgetReason: s.budgetReason,
				deepLink: s.deepLink,
			})),
			...mcps.map(m => ({
				id: m.id,
				kind: "mcp" as const,
				name: m.name,
				displayName: m.displayName,
				scope: m.sourceScope,
				effectiveScope: m.effectiveScope,
				indexTokens: m.tokenEstimate.indexTokens,
				fullTokens: m.tokenEstimate.fullTokens,
				activeTokens: m.tokenEstimate.activeTokens,
				budgetStatus: m.budgetStatus,
				budgetReason: m.budgetReason,
				deepLink: m.deepLink,
			})),
		],
		demotedItems: [],
		excludedItems: [],
		computedAt: 1,
	};
	return { project, extensions: [...rules, ...skills, ...mcps], budget };
}

export default {
	"project-settings-upgrade": {
		preset: "desktop",
		width: 920,
		height: 1120,
		async render(root: HTMLElement) {
			const fx = makeFixtures();
			const rpc = {
				request: async (method: string) => {
					if (method === "workspace.list") return { workspaces: [fx.project] };
					if (method === "projectConfig.extensions") return { extensions: fx.extensions, budget: fx.budget };
					if (method === "githubRunner.status") return { status: "not_configured" };
					return { ok: true };
				},
			} as unknown as RpcClient;
			await mount(
				<div style={{ padding: 20 }}>
					<ProjectSettingsPage rpc={rpc} />
				</div>,
				root,
			);
			await new Promise(r => setTimeout(r, 80));
			// Expand MCP breakdown to inspect the Antigravity-style indented rows.
			const summaries = root.querySelectorAll<HTMLButtonElement>(".gui-proj-breakdown .gui-disclosure-summary");
			summaries[2]?.click();
			await new Promise(r => setTimeout(r, 340));
		},
		measure(body: ParentNode) {
			return {
				meters: body.querySelectorAll(".gui-stacked-meter").length,
				detailRows: body.querySelectorAll(".gui-proj-detail-row").length,
				visibleExtRows: body.querySelectorAll(".gui-proj-ext-row").length,
			};
		},
		expect: {
			meters: 2,
			detailRows: 2,
			visibleExtRows: 4,
		},
	},
	"liquid-prism-orbs": {
		width: 360,
		height: 160,
		async render(root: HTMLElement) {
			await mount(
				<div style={{ display: "flex", gap: 20, padding: 24, alignItems: "center", justifyContent: "center" }}>
					<LiquidPrismGauge percent={42} size={74} label="Context OK" />
					<LiquidPrismGauge percent={84} size={74} label="Context Warn" />
					<LiquidPrismGauge percent={94} size={74} label="Context Hot" />
				</div>,
				root,
			);
		},
		measure(body: ParentNode) {
			return { orbs: body.querySelectorAll(".gui-liquid-orb").length };
		},
		expect: { orbs: 3 },
	},
};
