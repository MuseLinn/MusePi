import "./happy-dom-shim";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RpcClient } from "@musepi/client-core";
import type { ExtensionManifestEntry, ProjectTokenBudgetReport, WorkspaceProject } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ProjectSettingsPage from "../src/plugins/ui-settings-project/page";

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

function makeProject(): WorkspaceProject {
	return {
		id: "proj-1",
		name: "MusePi",
		root: "D:/Projects/Agents/MusePi",
		additionalDirs: [],
		gitRemote: "org/musepi",
		createdAt: 1,
		updatedAt: 1,
	} as unknown as WorkspaceProject;
}

function makeFixtures(): { extensions: ExtensionManifestEntry[]; budget: ProjectTokenBudgetReport } {
	const skills: ExtensionManifestEntry[] = Array.from({ length: 15 }, (_, i) => ({
		id: `skill:s-${i}`,
		kind: "skill",
		name: `skill-${i}`,
		displayName: i === 0 ? "cad-helper" : `skill-${i}`,
		description: i === 0 ? "Automate CAD workflows" : `Skill description ${i}`,
		sourceScope: "global",
		effectiveScope: "global",
		globalEnabled: true,
		enabled: true,
		parentPluginId: i === 0 ? "plugin:cad" : undefined,
		tokenEstimate: { indexTokens: 80, fullTokens: 80, activeTokens: i === 1 ? 0 : 80 },
		budgetStatus: i === 1 ? "excluded" : "included",
		budgetReason: i === 1 ? "over_extensions_budget" : undefined,
		deepLink: `app://skill/skill-${i}`,
	}));
	const mcp: ExtensionManifestEntry = {
		id: "mcp:cad_cad",
		kind: "mcp",
		name: "cad_cad",
		displayName: "cad_cad",
		description: "CAD MCP server",
		sourceScope: "global",
		effectiveScope: "global",
		globalEnabled: true,
		enabled: true,
		toolCount: 141,
		excludedToolCount: 1,
		excludedToolTokens: 633,
		excludedTools: [{ name: "huge_export", tokens: 633 }],
		tokenEstimate: { indexTokens: 200, fullTokens: 4846, activeTokens: 4213 },
		budgetStatus: "included",
		deepLink: "app://mcp/cad_cad",
	};
	const rule: ExtensionManifestEntry = {
		id: "rule:core",
		kind: "rule",
		name: "core",
		displayName: "core.md",
		description: "Core repository rules",
		sourceScope: "project",
		effectiveScope: "project",
		globalEnabled: true,
		enabled: true,
		tokenEstimate: { indexTokens: 120, fullTokens: 949, activeTokens: 120 },
		budgetStatus: "demoted_pointer",
		budgetReason: "over_rules_budget",
		deepLink: "app://rule/core",
	};
	const budget: ProjectTokenBudgetReport = {
		projectId: "proj-1",
		workspaceFilter: null,
		approximate: true,
		autoDegradeOverBudget: true,
		budgets: { rulesMaxTokens: 20000, extensionsMaxTokens: 20000 },
		rules: {
			usedTokens: 120,
			limitTokens: 20000,
			percent: 0.6,
			overBudget: false,
			includedCount: 0,
			demotedCount: 1,
			excludedCount: 0,
			disabledCount: 0,
		},
		extensions: {
			usedTokens: 15451,
			limitTokens: 20000,
			percent: 77.3,
			overBudget: false,
			includedCount: 15,
			demotedCount: 0,
			excludedCount: 1,
			disabledCount: 0,
		},
		skills: {
			usedTokens: 11238,
			limitTokens: 20000,
			percent: 56.2,
			percentOfCombined: 56.2,
			includedCount: 14,
			demotedCount: 0,
			excludedCount: 1,
			disabledCount: 0,
		},
		mcp: {
			usedTokens: 4213,
			limitTokens: 20000,
			percent: 21.1,
			percentOfCombined: 21.1,
			includedCount: 1,
			demotedCount: 0,
			excludedCount: 0,
			disabledCount: 0,
		},
		overBudget: false,
		items: [
			{
				id: "rule:core",
				kind: "rule",
				name: "core",
				displayName: "core.md",
				scope: "project",
				effectiveScope: "project",
				indexTokens: 120,
				fullTokens: 949,
				activeTokens: 120,
				budgetStatus: "demoted_pointer",
				budgetReason: "over_rules_budget",
				alwaysApply: true,
				deepLink: "app://rule/core",
			},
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
			{
				id: "mcp:cad_cad",
				kind: "mcp",
				name: "cad_cad",
				displayName: "cad_cad",
				scope: "global",
				effectiveScope: "global",
				indexTokens: 200,
				fullTokens: 4846,
				activeTokens: 4213,
				toolCount: 141,
				excludedToolCount: 1,
				excludedToolTokens: 633,
				excludedTools: [{ name: "huge_export", tokens: 633 }],
				budgetStatus: "included",
				deepLink: "app://mcp/cad_cad",
			},
		],
		demotedItems: [],
		excludedItems: [],
		computedAt: 1,
	};
	return { extensions: [rule, ...skills, mcp], budget };
}

describe("ProjectSettingsPage upgrade", () => {
	test("lazy-mounts large groups and collapsed budget details, expands details with plugin/reason metadata, and updates overrides", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const fixtures = makeFixtures();
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "workspace.list") return { workspaces: [makeProject()] };
				if (method === "projectConfig.extensions") return fixtures;
				if (method === "githubRunner.status") return { status: "not_configured" };
				return { ok: true };
			},
		} as unknown as RpcClient;

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		await act(async () => {
			root.render(<ProjectSettingsPage rpc={rpc} />);
			await Bun.sleep(20);
		});

		// No redundant liquid orb gauge on this page; dual StackedMeters instead.
		expect(host.querySelector(".gui-liquid-orb") === null).toBe(true);
		expect(host.querySelectorAll(".gui-stacked-meter")).toHaveLength(2);

		// Budget detail rows are lazy-deferred while collapsed.
		expect(host.querySelectorAll(".gui-proj-detail-row")).toHaveLength(0);

		// Small groups (rule=1, mcp=1) open by default; large skill group (15 > 12) stays lazy-collapsed.
		expect(host.querySelectorAll(".gui-proj-ext-row")).toHaveLength(2);
		// MCP row displays real toolCount and per-tool exclusion tooltip.
		const mcpExtRow = [...host.querySelectorAll(".gui-proj-ext-row")].find(el =>
			el.textContent?.includes("cad_cad"),
		)!;
		expect(mcpExtRow.textContent).toContain("141");
		expect(mcpExtRow.querySelector(".gui-proj-pill--warn")?.getAttribute("title")).toContain("huge_export");

		// Expand rule budget breakdown and verify demotion badge + strikethrough full token count.
		const ruleSummary = [
			...host.querySelectorAll<HTMLButtonElement>(".gui-proj-breakdown .gui-disclosure-summary"),
		][0]!;
		await act(async () => {
			ruleSummary.click();
		});
		const detailRows = host.querySelectorAll(".gui-proj-detail-row");
		expect(detailRows).toHaveLength(1);
		expect(detailRows[0]!.querySelector(".gui-proj-tok-strike")?.textContent).toBe("949");
		expect(detailRows[0]!.querySelector(".gui-proj-pill--warn")?.getAttribute("title")).toContain("949");

		// Expand skill budget breakdown and verify plugin badge renders.
		const skillSummary = [
			...host.querySelectorAll<HTMLButtonElement>(".gui-proj-breakdown .gui-disclosure-summary"),
		][1]!;
		await act(async () => {
			skillSummary.click();
		});
		expect(host.textContent).toContain("cad");

		// Search auto-expands matching large group (skill: cad-helper).
		const searchInput = host.querySelector<HTMLInputElement>(".gui-proj-search input")!;
		await act(async () => {
			const propsKey = Object.keys(searchInput).find(k => k.startsWith("__reactProps$"))!;
			(searchInput as unknown as Record<string, { onChange: (e: unknown) => void }>)[propsKey]!.onChange({
				target: { value: "cad-helper" },
			});
		});
		expect(host.querySelectorAll(".gui-proj-ext-row")).toHaveLength(1);
		const matchedRow = host.querySelector(".gui-proj-ext-row")!;
		expect(matchedRow.querySelector('[data-scope="global"]')?.textContent).toBeTruthy();
		expect(matchedRow.querySelector(".gui-proj-pill--plugin")?.textContent).toContain("cad");

		// Toggle override via lightweight OverrideSwitch radio button.
		const radioBtns = host.querySelectorAll<HTMLButtonElement>(".gui-proj-ext-row .gui-proj-ov__btn");
		await act(async () => {
			radioBtns[2]!.click();
			await Bun.sleep(10);
		});
		expect(calls.some(c => c.method === "projectConfig.setExtensionOverride")).toBe(true);
	});

	test("preserves workspace/global source badges and marks overridden global items", async () => {
		const fixtures = makeFixtures();
		fixtures.extensions.push({
			id: "skill:overridden-global",
			kind: "skill",
			name: "overridden-global",
			displayName: "overridden-global",
			description: "Global skill overridden for this workspace",
			sourceScope: "global",
			effectiveScope: "project",
			globalEnabled: true,
			projectOverride: false,
			enabled: false,
			parentPluginId: "plugin:dak",
			tokenEstimate: { indexTokens: 40, fullTokens: 40, activeTokens: 0 },
			budgetStatus: "disabled",
			deepLink: "app://skill/overridden-global",
		});
		const rpc = {
			request: async (method: string) => {
				if (method === "workspace.list") return { workspaces: [makeProject()] };
				if (method === "projectConfig.extensions") return fixtures;
				if (method === "githubRunner.status") return { status: "not_configured" };
				return { ok: true };
			},
		} as unknown as RpcClient;

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		await act(async () => {
			root.render(<ProjectSettingsPage rpc={rpc} />);
			await Bun.sleep(20);
		});

		const ruleRow = [...host.querySelectorAll(".gui-proj-ext-row")].find(el => el.textContent?.includes("core.md"))!;
		expect(ruleRow.querySelector('[data-scope="project"]')?.textContent).toMatch(/工作区|Workspace/);

		const searchInput = host.querySelector<HTMLInputElement>(".gui-proj-search input")!;
		await act(async () => {
			const propsKey = Object.keys(searchInput).find(k => k.startsWith("__reactProps$"))!;
			(searchInput as unknown as Record<string, { onChange: (e: unknown) => void }>)[propsKey]!.onChange({
				target: { value: "overridden-global" },
			});
		});
		const overriddenRow = host.querySelector(".gui-proj-ext-row")!;
		expect(overriddenRow.querySelector('[data-scope="global"]')?.textContent).toMatch(/全局|Global/);
		expect(overriddenRow.querySelector(".gui-proj-pill--plugin")?.textContent).toContain("dak");
		expect(overriddenRow.querySelector(".gui-proj-pill--override")?.textContent).toMatch(/已覆写|Overridden/);
	});

	test("LiquidPrismGauge removes per-frame blur and defines light-scheme glass tokens", () => {
		const css = readFileSync(
			resolve(import.meta.dir, "../../../packages/client/ui-primitives/src/client/LiquidPrismGauge.css"),
			"utf8",
		);
		expect(css).not.toContain("filter: blur(");
		expect(css).toContain('[data-color-scheme="light"] .gui-liquid-orb');
	});
});
