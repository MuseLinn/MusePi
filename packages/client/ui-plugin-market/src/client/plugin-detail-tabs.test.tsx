import { beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { RpcClient } from "@musepi/client-core";
import type { ExtensionItem } from "@musepi/client-core/src/lib/slot-registry";
import type { PluginRuntimeInventory, PluginStaticInventory } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MarketplaceDetailDialog } from "./MarketplaceDetailDialog";
import {
	buildPluginAccounts,
	buildPluginRulesGroups,
	buildPluginUiGroups,
	computePluginContextUsage,
	hasMissingRequiredConfig,
	matchPluginMcpServers,
	matchPluginThemes,
	mergeRuntimeInventories,
	nextTabIndex,
	parseMarkdownFrontmatter,
	resolveActiveTab,
	resolvePanelOpenTarget,
	resolvePluginDetailTabs,
	stripMarkdownFrontmatter,
} from "./plugin-detail-tabs";
import { PluginDetailDialog } from "./PluginDetailDialog";
import { PluginPackageDialog } from "./PluginPackageDialog";
import { SuggestedPromptsList } from "./SuggestedPromptsList";

const emptyCounts: PluginStaticInventory["counts"] = {
	skills: 0,
	agents: 0,
	rules: 0,
	commands: 0,
	mcpServers: 0,
	hooks: 0,
	extensions: 0,
	slots: 0,
	uiModules: 0,
	assets: 0,
};

const emptyItems: PluginStaticInventory["items"] = {
	skills: [],
	agents: [],
	rules: [],
	commands: [],
	mcpServers: [],
	hooks: [],
	extensions: [],
	slots: [],
	uiModules: [],
	assets: [],
};

function makeDeclared(
	items: Partial<PluginStaticInventory["items"]> = {},
	counts: Partial<PluginStaticInventory["counts"]> = {},
): PluginStaticInventory {
	const mergedItems = { ...emptyItems, ...items };
	return {
		manifests: ["package.json"],
		items: mergedItems,
		counts: {
			...emptyCounts,
			skills: mergedItems.skills.length,
			agents: mergedItems.agents.length,
			rules: mergedItems.rules.length,
			commands: mergedItems.commands.length,
			mcpServers: mergedItems.mcpServers.length,
			hooks: mergedItems.hooks.length,
			extensions: mergedItems.extensions.length,
			slots: mergedItems.slots.length,
			uiModules: mergedItems.uiModules.length,
			assets: mergedItems.assets.length,
			...counts,
		},
		dynamicSlotCalls: 0,
	};
}

function makeRuntime(partial: Partial<Omit<PluginRuntimeInventory, "counts">> = {}): PluginRuntimeInventory {
	const inv = {
		tools: partial.tools ?? [],
		toolViews: partial.toolViews ?? [],
		commands: partial.commands ?? [],
		settings: partial.settings ?? [],
		slots: partial.slots ?? [],
		rpc: partial.rpc ?? [],
		systemPromptSections: partial.systemPromptSections ?? [],
		subagents: partial.subagents ?? [],
		widgets: partial.widgets ?? [],
		services: partial.services ?? [],
	};
	return {
		...inv,
		counts: {
			tools: inv.tools.length,
			toolViews: inv.toolViews.length,
			commands: inv.commands.length,
			settings: inv.settings.length,
			slots: inv.slots.length,
			rpc: inv.rpc.length,
			systemPromptSections: inv.systemPromptSections.length,
			subagents: inv.subagents.length,
			widgets: inv.widgets.length,
			services: inv.services.length,
		},
	};
}

describe("plugin-detail-tabs pure helpers", () => {
	test("returns only overview when nothing else is declared or mounted", () => {
		expect(resolvePluginDetailTabs({})).toEqual([{ id: "overview" }]);
	});

	test("orders all populated tabs in AGY order and omits empty ones", () => {
		const tabs = resolvePluginDetailTabs({
			declared: makeDeclared({
				skills: ["alpha-skill"],
				mcpServers: ["github-mcp"],
				slots: [{ name: "sidebar.footer", hosted: true }],
				rules: ["lint-rule"],
			}),
			runtimeInventory: makeRuntime({
				tools: ["repo_search"],
				widgets: ["status-badge"],
			}),
			componentsCount: 2,
			hasConfig: true,
		});
		expect(tabs.map(t => t.id)).toEqual(["overview", "skills", "mcp", "ui", "rules", "components", "config"]);
		expect(tabs.find(t => t.id === "ui")?.count).toBe(2);
		expect(tabs.find(t => t.id === "rules")?.count).toBe(2);
		expect(tabs.find(t => t.id === "components")?.count).toBe(2);
	});

	test("includes skills tab when marketplaceSkillsCount > 0 or count-only declared inventory", () => {
		expect(resolvePluginDetailTabs({ marketplaceSkillsCount: 3 })).toEqual([
			{ id: "overview" },
			{ id: "skills", count: 3 },
		]);
		expect(resolvePluginDetailTabs({ declared: makeDeclared({}, { mcpServers: 2 }) })).toEqual([
			{ id: "overview" },
			{ id: "mcp", count: 2 },
		]);
	});

	test("buildPluginUiGroups preserves unhosted warning flag on static slots", () => {
		const groups = buildPluginUiGroups(
			makeDeclared({ slots: [{ name: "x.custom", hosted: false }], uiModules: ["Panel.tsx"] }),
			makeRuntime({ toolViews: ["diff_view"] }),
		);
		expect(groups.map(g => g.id)).toEqual(["declared-slots", "declared-ui-modules", "runtime-tool-views"]);
		expect(groups[0]?.items[0]).toMatchObject({ label: "x.custom", warn: true });
	});

	test("buildPluginRulesGroups collects both declared and runtime entries", () => {
		const groups = buildPluginRulesGroups(
			makeDeclared({ rules: ["style.md"], hooks: ["pre-tool"] }),
			makeRuntime({ tools: ["my_tool"], rpc: ["my.rpc"], services: ["svc"] }),
		);
		expect(groups.map(g => g.id)).toEqual([
			"declared-rules",
			"declared-hooks",
			"runtime-tools",
			"runtime-rpc",
			"runtime-services",
		]);
	});

	test("mergeRuntimeInventories deduplicates and sorts across modules while preserving rich detail arrays", () => {
		const merged = mergeRuntimeInventories([
			{
				runtimeInventory: {
					...makeRuntime({ tools: ["b", "a"], rpc: ["r2"], slots: ["panel.tab.x"] }),
					toolDetails: [{ name: "a", description: "Tool A desc", tokens: 120 }],
					slotDetails: [{ slot: "panel.tab.x", label: "Panel X", availability: "on-demand" }],
					promptSectionDetails: [{ name: "sec", tokens: 80 }],
				},
			},
			{
				runtimeInventory: {
					...makeRuntime({ tools: ["a", "c"], rpc: ["r1"], widgets: ["w1"] }),
					toolDetails: [
						{ name: "a", label: "Tool A" },
						{ name: "c", description: "Tool C desc", tokens: 90 },
					],
					widgetDetails: [{ type: "w1", label: "Widget 1" }],
					promptSectionDetails: [{ name: "sec", tokens: 40 }],
				},
			},
		]);
		expect(merged?.tools).toEqual(["a", "b", "c"]);
		expect(merged?.rpc).toEqual(["r1", "r2"]);
		expect(merged?.counts.tools).toBe(3);
		expect(merged?.toolDetails).toEqual([
			{ name: "a", label: "Tool A", description: "Tool A desc", tokens: 120 },
			{ name: "c", description: "Tool C desc", tokens: 90 },
		]);
		expect(merged?.slotDetails).toEqual([{ slot: "panel.tab.x", label: "Panel X", availability: "on-demand" }]);
		expect(merged?.widgetDetails).toEqual([{ type: "w1", label: "Widget 1" }]);
		expect(merged?.promptSectionDetails).toEqual([{ name: "sec", tokens: 120 }]);
	});

	test("resolves dedicated agents and hooks tabs without double-counting in rules", () => {
		const tabs = resolvePluginDetailTabs({
			declared: makeDeclared({
				agents: ["auditor"],
				hooks: ["pre-guard"],
				rules: ["safety"],
			}),
			runtimeInventory: makeRuntime({ subagents: ["helper"] }),
		});
		expect(tabs.map(t => [t.id, t.count])).toEqual([
			["overview", undefined],
			["agents", 2],
			["hooks", 1],
			["rules", 1],
		]);
	});

	test("hasMissingRequiredConfig, matchPluginThemes, matchPluginMcpServers, and resolvePanelOpenTarget", () => {
		expect(
			hasMissingRequiredConfig({
				config: [{ key: "apiKey", type: "string" }],
				configValues: {},
			}),
		).toBe(true);
		expect(
			hasMissingRequiredConfig({
				config: [{ key: "apiKey", type: "string", default: "" }],
				configValues: {},
			}),
		).toBe(false);
		expect(
			hasMissingRequiredConfig({
				config: [{ key: "items", type: "list" }],
				configValues: { items: [] },
			}),
		).toBe(true);
		expect(
			hasMissingRequiredConfig({
				config: [{ key: "apiKey", type: "string" }],
				configValues: { apiKey: "configured" },
			}),
		).toBe(false);

		const matchedThemes = matchPluginThemes(
			[
				{
					id: "plugin:chiikawa-theme:usagi-dark",
					rawId: "usagi-dark",
					label: "Usagi",
					mode: "dark",
					source: "plugin",
					pluginId: "chiikawa-theme",
					pluginName: "Chiikawa Theme",
					seeds: {},
					swatches: { bg: "#111111", card: "#222222", fg: "#ffffff", accent: "#f5c451" },
				},
			],
			["plugin-module:chiikawa-theme"],
		);
		expect(matchedThemes.length).toBe(1);

		const mcpMatched = matchPluginMcpServers(
			["srv-a", "srv-b"],
			[{ name: "srv-a", transport: "stdio", command: "node a.js" }],
			[
				{ name: "srv-a", status: "disconnected" },
				{ name: "srv-b", status: "connected" },
			],
			true,
		);
		expect(mcpMatched.hasError).toBe(true);
		expect(mcpMatched.errorCount).toBe(1);
		expect(mcpMatched.servers.find(s => s.name === "srv-a")?.command).toBe("node a.js");
		expect(matchPluginMcpServers(["srv-a"], undefined, null, true).hasError).toBe(false);
		expect(
			matchPluginMcpServers(["srv-a"], undefined, [{ name: "srv-a", status: "disconnected" }], false).hasError,
		).toBe(false);

		expect(resolvePanelOpenTarget("panel.tab.cad-viewport")).toEqual({ kind: "panel", panelId: "cad-viewport" });
		expect(resolvePanelOpenTarget("sidebar.footer")).toBeNull();
	});

	test("nextTabIndex handles ArrowLeft, ArrowRight, Home, End, and wrapping", () => {
		expect(nextTabIndex(0, "ArrowLeft", 4)).toBe(3);
		expect(nextTabIndex(3, "ArrowRight", 4)).toBe(0);
		expect(nextTabIndex(2, "Home", 4)).toBe(0);
		expect(nextTabIndex(1, "End", 4)).toBe(3);
		expect(nextTabIndex(0, "Enter", 4)).toBeNull();
		expect(nextTabIndex(0, "ArrowRight", 1)).toBeNull();
	});

	test("resolveActiveTab falls back to overview when tab disappears", () => {
		expect(resolveActiveTab([{ id: "overview" }, { id: "mcp", count: 1 }], "skills")).toBe("overview");
		expect(resolveActiveTab([{ id: "overview" }, { id: "mcp", count: 1 }], "mcp")).toBe("mcp");
	});

	test("computePluginContextUsage aggregates measured tokens and omits empty categories", () => {
		expect(computePluginContextUsage().totalTokens).toBe(0);
		const usage = computePluginContextUsage(
			{
				...makeDeclared({ skills: ["alpha"] }),
				skillDetails: [{ name: "alpha", description: "Alpha skill", indexTokens: 120, fullTokens: 800 }],
			},
			{
				...makeRuntime({ tools: ["alpha_tool"] }),
				toolDetails: [{ name: "alpha_tool", label: "Alpha Tool", description: "Runs alpha", tokens: 380 }],
			},
			20_000,
		);
		expect(usage.totalTokens).toBe(500);
		expect(usage.percent).toBe(2.5);
		expect(usage.categories.map(c => c.key)).toEqual(["skills", "tools"]);
		expect(usage.totalItemCount).toBe(2);
	});

	test("stripMarkdownFrontmatter removes leading YAML block cleanly", () => {
		expect(stripMarkdownFrontmatter("---\nname: demo\ndescription: hi\n---\n\n# Body\n")).toBe("# Body\n");
		expect(stripMarkdownFrontmatter("# Plain\n")).toBe("# Plain\n");
	});

	test("parseMarkdownFrontmatter extracts flat metadata tags and strips the block", () => {
		const parsed = parseMarkdownFrontmatter("---\ntrigger: always_on\nalwaysApply: true\n---\n\n# Rules\n");
		expect(parsed.meta).toEqual({ trigger: "always_on", alwaysApply: "true" });
		expect(parsed.body).toBe("# Rules\n");
	});
});

describe("plugin detail dialog segmented tabs rendering", () => {
	beforeAll(() => {
		if (typeof document === "undefined") {
			GlobalRegistrator.register();
		}
		(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	});

	function makeExtItem(id: string, over: Partial<ExtensionItem> = {}): ExtensionItem {
		return {
			id,
			kind: "extension",
			name: id,
			displayName: `Plugin ${id}`,
			description: `Description for ${id}`,
			path: `/plugins/${id}`,
			source: { provider: "user-ext", providerName: "User", level: "user" },
			state: "active",
			declared: makeDeclared({
				skills: [`${id}-skill`],
				mcpServers: [`${id}-mcp`],
				slots: [{ name: `${id}.slot`, hosted: false }],
				rules: [`${id}.rule`],
			}),
			runtimeInventory: makeRuntime({
				tools: [`${id}_tool`],
				toolViews: [`${id}_view`],
			}),
			...over,
		};
	}

	test("PluginDetailDialog renders tabs, switches via click and keyboard, shows named items, and resets on id change", () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const itemA = makeExtItem("alpha");
		const itemB = makeExtItem("beta");

		act(() => {
			root.render(<PluginDetailDialog open item={itemA} onClose={() => {}} rpc={null} onError={() => {}} />);
		});

		const tablist = document.body.querySelector('[role="tablist"]');
		expect(tablist).not.toBeNull();
		const tabs = Array.from(tablist!.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
		expect(tabs.length).toBeGreaterThanOrEqual(5);
		expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");

		// Click skills tab -> actual named skill chip renders
		const skillsTab = tabs.find(t => t.id === "gui-ext-tab-skills")!;
		act(() => {
			skillsTab.click();
		});
		expect(skillsTab.getAttribute("aria-selected")).toBe("true");
		expect(document.body.textContent).toContain("alpha-skill");

		// Keyboard ArrowRight moves to MCP tab -> actual named MCP chip renders
		act(() => {
			skillsTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		const mcpTab = document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-mcp")!;
		expect(mcpTab.getAttribute("aria-selected")).toBe("true");
		expect(document.body.textContent).toContain("alpha-mcp");

		// Switching to plugin B immediately resets active tab back to overview
		act(() => {
			root.render(<PluginDetailDialog open item={itemB} onClose={() => {}} rpc={null} onError={() => {}} />);
		});
		const overviewTab = document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-overview")!;
		expect(overviewTab.getAttribute("aria-selected")).toBe("true");
		expect(document.body.textContent).toContain("Description for beta");

		act(() => root.unmount());
		container.remove();
	});

	test("PluginPackageDialog renders named chips in UI tab with unhosted marker", () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const pkg = {
			name: "pkg-demo",
			version: "1.0.0",
			path: "/plugins/pkg-demo",
			scope: "user" as const,
			enabled: true,
			description: "Demo package",
			icon: null,
			tools: 1,
			commands: 0,
			handlers: 0,
			declared: makeDeclared({ slots: [{ name: "demo.unhosted", hosted: false }] }),
		};

		act(() => {
			root.render(
				<PluginPackageDialog
					open
					onClose={() => {}}
					pkg={pkg}
					modules={[
						makeExtItem("mod-a", {
							declared: undefined,
							runtimeInventory: makeRuntime({ widgets: ["demo-widget"] }),
						}),
					]}
					components={[]}
					busy={false}
					uninstalling={false}
					onUninstall={() => {}}
					onTogglePackage={() => {}}
					onToggleModule={() => {}}
					onError={() => {}}
					rpc={null}
				/>,
			);
		});

		const uiTab = document.body.querySelector<HTMLButtonElement>("#gui-pkg-tab-ui")!;
		expect(uiTab).not.toBeNull();
		act(() => {
			uiTab.click();
		});
		expect(document.body.textContent).toContain("demo.unhosted");
		expect(document.body.textContent).toContain("demo-widget");

		act(() => root.unmount());
		container.remove();
	});

	test("MarketplaceDetailDialog shows overview + skills tabs when skills exist and hides tablist otherwise", () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		act(() => {
			root.render(
				<MarketplaceDetailDialog
					open
					entry={{
						name: "mkt-plain",
						marketplace: "official",
						description: "No skills",
					}}
					busy={false}
					error={null}
					onClose={() => {}}
					onAction={async () => {}}
					onToggleEnabled={async () => {}}
				/>,
			);
		});
		expect(document.body.querySelector('[role="tablist"]')).toBeNull();

		act(() => {
			root.render(
				<MarketplaceDetailDialog
					open
					entry={{
						name: "mkt-skills",
						marketplace: "official",
						description: "Has skills",
						skills: [{ name: "deploy-helper", description: "Deploys services" }],
					}}
					busy={false}
					error={null}
					onClose={() => {}}
					onAction={async () => {}}
					onToggleEnabled={async () => {}}
				/>,
			);
		});
		const skillsTab = document.body.querySelector<HTMLButtonElement>("#gui-mp-tab-skills")!;
		expect(skillsTab).not.toBeNull();
		act(() => {
			skillsTab.click();
		});
		expect(document.body.textContent).toContain("deploy-helper");

		act(() => root.unmount());
		container.remove();
	});

	test("renders suggestedPrompts and invokes onApplyPrompt + onClose in PluginPackageDialog and MarketplaceDetailDialog, and shows fileViewers in UI tab", () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const applied: string[] = [];
		let closed = 0;

		act(() => {
			root.render(
				<PluginPackageDialog
					open
					onClose={() => {
						closed += 1;
					}}
					pkg={{
						name: "musepi-blender",
						version: "0.8.6",
						path: "/p/blender",
						scope: "user",
						enabled: true,
						description: "Blender",
						icon: null,
						tools: 1,
						commands: 0,
						handlers: 0,
						management: "package",
						track: "cordis",
						removable: true,
						declared: {
							...makeDeclared(),
							suggestedPrompts: ["Inspect hero.blend"],
							fileViewers: [{ extensions: [".blend"], label: "Blender", panelSlot: "panel.tab.blender" }],
						},
					}}
					modules={[]}
					components={[]}
					busy={false}
					uninstalling={false}
					onUninstall={() => {}}
					onTogglePackage={() => {}}
					onToggleModule={() => {}}
					onError={() => {}}
					onApplyPrompt={text => applied.push(text)}
					rpc={null}
				/>,
			);
		});

		expect(document.body.textContent).toContain("Inspect hero.blend");
		const applyBtn = document.body.querySelector<HTMLButtonElement>(".gui-connector-example-action");
		expect(applyBtn).not.toBeNull();
		act(() => {
			applyBtn!.click();
		});
		expect(applied).toEqual(["Inspect hero.blend"]);
		expect(closed).toBe(1);

		const uiTab = document.body.querySelector<HTMLButtonElement>("#gui-pkg-tab-ui")!;
		act(() => {
			uiTab.click();
		});
		expect(document.body.textContent).toContain("Blender (.blend)");

		act(() => {
			root.render(
				<MarketplaceDetailDialog
					open
					entry={{
						name: "mkt-prompts",
						marketplace: "official",
						description: "Prompts",
						suggestedPrompts: ["Audit CAD kernels"],
					}}
					busy={false}
					error={null}
					onClose={() => {
						closed += 1;
					}}
					onAction={async () => {}}
					onToggleEnabled={async () => {}}
					onApplyPrompt={text => applied.push(text)}
				/>,
			);
		});
		expect(document.body.textContent).toContain("Audit CAD kernels");
		act(() => {
			document.body.querySelector<HTMLButtonElement>(".gui-connector-example-action")?.click();
		});
		expect(applied).toEqual(["Inspect hero.blend", "Audit CAD kernels"]);
		expect(closed).toBe(2);

		act(() => root.unmount());
		container.remove();
	});

	test("PluginPackageDialog displays npm/Git update info and triggers onUpgrade", () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const upgraded: string[] = [];
		const pkg = {
			name: "musepi-re-craft-studio",
			version: "1.2.3",
			path: "/plugins/musepi-re-craft-studio",
			scope: "user" as const,
			enabled: true,
			description: "RE & Craft Studio",
			icon: null,
			tools: 0,
			commands: 0,
			handlers: 0,
		};

		act(() => {
			root.render(
				<PluginPackageDialog
					open
					onClose={() => {}}
					pkg={pkg}
					modules={[]}
					components={[]}
					busy={false}
					uninstalling={false}
					update={{
						name: "musepi-re-craft-studio",
						source: "npm",
						spec: "1.2.3",
						installedVersion: "1.2.3",
						latestVersion: "1.2.4",
						updateAvailable: true,
						pinned: true,
						targetSpec: "musepi-re-craft-studio@1.2.4",
					}}
					onUpgrade={p => upgraded.push(p.name)}
					onUninstall={() => {}}
					onTogglePackage={() => {}}
					onToggleModule={() => {}}
					onError={() => {}}
					rpc={{} as any}
				/>,
			);
		});

		expect(document.body.textContent).toContain("npm");
		expect(document.body.textContent).toContain("1.2.3 → 1.2.4");
		const upgradeBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
			btn => btn.textContent?.includes("升级") || btn.textContent?.includes("Upgrade"),
		);
		expect(upgradeBtn).toBeDefined();
		act(() => {
			upgradeBtn!.click();
		});
		expect(upgraded).toEqual(["musepi-re-craft-studio"]);

		act(() => root.unmount());
		container.remove();
	});

	test("PluginDetailDialog renders HeightMorph wrapper, SlidingIndicator, context usage card, README, and lazy skill markdown", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const readCalls: string[] = [];
		const fakeRpc = {
			request: async (method: string, params: { path?: string }) => {
				if (method === "fs.read" && params.path) {
					readCalls.push(params.path);
					if (params.path.endsWith("README.md")) return { content: "# Android Readme\n\nRich editorial intro." };
					if (params.path.endsWith("SKILL.md")) return { content: "---\nname: s\n---\n\n## Skill Guide\nStep 1." };
				}
				return { content: null };
			},
			addEventListener: () => () => {},
		} as unknown as import("@musepi/client-core").RpcClient;

		const item = makeExtItem("android-demo", {
			declared: {
				...makeDeclared({ skills: ["android-cli"] }),
				skillDetails: [
					{
						name: "android-cli",
						description: "Standard Android CLI workflow",
						filePath: "/plugins/android-demo/skills/android-cli/SKILL.md",
						indexTokens: 150,
						fullTokens: 900,
					},
				],
				metadata: {
					author: "Android Team",
					license: "Apache-2.0",
					readmePath: "/plugins/android-demo/README.md",
				},
			},
			runtimeInventory: {
				...makeRuntime({ tools: ["android_emulator"] }),
				toolDetails: [{ name: "android_emulator", label: "Android Hub", description: "Manage AVDs", tokens: 350 }],
			},
		});

		await act(async () => {
			root.render(<PluginDetailDialog open item={item} onClose={() => {}} rpc={fakeRpc} onError={() => {}} />);
		});

		// SlidingIndicator intentionally hides itself when layout rects are 0×0 (happy-dom);
		// real-Chromium geometry is asserted in gui-probe.
		expect(document.body.querySelector(".gui-plugin-tabs")).not.toBeNull();
		expect(document.body.querySelector(".gui-plugin-dialog-morph")).not.toBeNull();
		expect(document.body.textContent).toContain("500");
		expect(document.body.textContent).toContain("Rich editorial intro.");
		expect(document.body.textContent).toContain("Apache-2.0");

		const skillsTab = document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-skills")!;
		await act(async () => {
			skillsTab.click();
		});
		expect(document.body.textContent).toContain("Standard Android CLI workflow");
		const skillSummary = document.body.querySelector<HTMLButtonElement>(".gui-plugin-skill-summary")!;
		await act(async () => {
			skillSummary.click();
		});
		expect(document.body.textContent).toContain("Step 1.");
		expect(readCalls).toContain("/plugins/android-demo/README.md");
		expect(readCalls).toContain("/plugins/android-demo/skills/android-cli/SKILL.md");

		act(() => root.unmount());
		container.remove();
	});

	test("renders dedicated agents/hooks tabs, MCP error banner + alert dot + probe, rule markdown, and panel launch button", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const probed: string[] = [];
		const fakeRpc = {
			request: async (method: string, params: Record<string, unknown>) => {
				if (method === "mcp.servers.list") {
					return { servers: [{ name: "re-mcp", transport: "stdio", command: "node mcp.js" }] };
				}
				if (method === "connectors.list") {
					return { servers: [{ name: "re-mcp", transport: "stdio", status: "disconnected" }], selected: null };
				}
				if (method === "mcp.servers.probe") {
					probed.push(String(params.name));
					return { ok: true };
				}
				if (method === "mcp.apps.list") {
					return { apps: [] };
				}
				if (method === "fs.read") {
					if (String(params.path).endsWith("auditor.md")) return { content: "# Auditor Spec\nChecks parity." };
					if (String(params.path).endsWith("AGENTS.md")) return { content: "# Rules Doc\nAlways verify." };
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as import("@musepi/client-core").RpcClient;

		const item = makeExtItem("re-studio", {
			declared: {
				...makeDeclared({
					mcpServers: ["re-mcp"],
					slots: [{ name: "panel.tab.re-craft", hosted: true }],
					agents: ["auditor"],
					hooks: ["safety-guard"],
					rules: ["AGENTS"],
				}),
				agentDetails: [
					{ name: "auditor", description: "Checks output", filePath: "/plugins/re/agents/auditor.md" },
				],
				hookDetails: [
					{
						name: "safety-guard",
						event: "PreToolUse",
						matcher: "run_command",
						command: "node guard.mjs",
						timeout: 5,
						rawDefinition: '{\n  "safety-guard": {}\n}',
					},
				],
				ruleDetails: [{ name: "AGENTS", description: "Core rule", filePath: "/plugins/re/rules/AGENTS.md" }],
				mcpDetails: [{ name: "re-mcp", transport: "stdio", command: "node mcp.js" }],
			},
		});

		await act(async () => {
			root.render(<PluginDetailDialog open item={item} onClose={() => {}} rpc={fakeRpc} onError={() => {}} />);
		});
		// Wait for async MCP status fetch to flush.
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});

		expect(document.body.querySelector(".gui-plugin-alert-banner--error")).not.toBeNull();
		expect(document.body.querySelector("#gui-ext-tab-mcp .gui-plugin-tab-alert")).not.toBeNull();

		// Click jump CTA inside error banner -> lands on MCP tab and probe works.
		const viewServersBtn = document.body.querySelector<HTMLButtonElement>(".gui-plugin-alert-banner--error button")!;
		await act(async () => {
			viewServersBtn.click();
		});
		expect(document.body.querySelector("#gui-ext-tab-mcp")?.getAttribute("aria-selected")).toBe("true");
		const probeBtn = Array.from(
			document.body.querySelectorAll<HTMLButtonElement>(".gui-plugin-mcp-actions button"),
		)[0]!;
		await act(async () => {
			probeBtn.click();
		});
		expect(probed).toEqual(["re-mcp"]);

		// Agents tab renders lazy markdown + path bar.
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-agents")!.click();
		});
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>(".gui-plugin-skill-summary")!.click();
		});
		expect(document.body.textContent).toContain("Checks parity.");
		expect(document.body.textContent).toContain("/plugins/re/agents/auditor.md");

		// Hooks tab renders security banner + structured command/timeout/matcher/JSON.
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-hooks")!.click();
		});
		expect(document.body.querySelector(".gui-plugin-alert-banner--warn")).not.toBeNull();
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>(".gui-plugin-skill-summary")!.click();
		});
		expect(document.body.textContent).toContain("run_command");
		expect(document.body.textContent).toContain("node guard.mjs");
		expect(document.body.textContent).toContain("5s");

		// UI tab renders Open in sidebar action for panel.tab.* slot.
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-ui")!.click();
		});
		expect(document.body.querySelector(".gui-plugin-named-chip--action")).not.toBeNull();

		// Rules tab expands AGENTS.md.
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-rules")!.click();
		});
		await act(async () => {
			document.body.querySelector<HTMLButtonElement>(".gui-plugin-skill-summary")!.click();
		});
		expect(document.body.textContent).toContain("Always verify.");

		act(() => root.unmount());
		container.remove();
	});

	test("SuggestedPromptsList applies prompt when clicking the row itself", () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const applied: string[] = [];
		let closed = 0;

		act(() => {
			root.render(
				<SuggestedPromptsList
					prompts={["Run full audit"]}
					pluginName="RE & Craft"
					onApplyPrompt={text => applied.push(text)}
					onApplied={() => {
						closed += 1;
					}}
				/>,
			);
		});
		const row = document.body.querySelector<HTMLElement>(".gui-plugin-prompt-row--clickable")!;
		act(() => {
			row.click();
		});
		expect(applied).toEqual(["Run full audit"]);
		expect(closed).toBe(1);

		act(() => root.unmount());
		container.remove();
	});

	test("separates auth-required warnings from MCP errors and triggers one-click OAuth from Accounts tab", async () => {
		const matched = matchPluginMcpServers(
			["connector:google-drive", "oauth-srv", "broken-srv"],
			undefined,
			[
				{
					name: "connector:google-drive",
					transport: "http",
					url: "https://drivemcp.googleapis.com/mcp/v1",
					status: "disconnected",
					connectorAuthMode: "oauth",
					connectorVerified: "needs-app",
					connectorTokenSet: false,
				},
				{
					name: "oauth-srv",
					transport: "http",
					url: "https://api.example.com/mcp?token=secret",
					status: "disconnected",
					authType: "oauth",
					authenticated: false,
					authRequired: true,
					scopes: ["drive.readonly"],
				},
				{
					name: "broken-srv",
					transport: "stdio",
					command: "node broken.js",
					status: "disconnected",
				},
			],
			true,
		);
		expect(matched.errorCount).toBe(1);
		expect(matched.authRequiredCount).toBe(2);
		expect(matched.hasError).toBe(true);
		expect(matched.hasAuthWarning).toBe(true);

		const accounts = buildPluginAccounts(matched);
		expect(accounts.map(a => [a.serverName, a.status, a.canOAuthLogin, a.domain])).toEqual([
			["connector:google-drive", "needs-setup", false, "drivemcp.googleapis.com"],
			["oauth-srv", "unauthenticated", true, "api.example.com"],
		]);

		const tabs = resolvePluginDetailTabs({
			declared: makeDeclared({ mcpServers: ["connector:google-drive", "oauth-srv", "broken-srv"] }),
			accountsCount: accounts.length,
			accountsNeedsAuth: true,
			mcpHasError: matched.hasError,
			mcpHasAuthWarning: matched.hasAuthWarning,
		});
		expect(tabs.map(t => t.id)).toEqual(["overview", "accounts", "mcp"]);
		expect(tabs[1]).toMatchObject({ id: "accounts", count: 2, alert: true, alertTone: "warn" });
		expect(tabs[2]).toMatchObject({ id: "mcp", count: 3, alert: true, alertTone: "error" });

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		const oauthStarts: unknown[] = [];
		const fakeRpc = {
			request: async (method: string, params?: unknown) => {
				if (method === "mcp.servers.list") {
					return {
						servers: [
							{
								name: "oauth-srv",
								transport: "http",
								url: "https://api.example.com/mcp",
								auth: "oauth",
							},
						],
					};
				}
				if (method === "connectors.list") {
					return {
						servers: [
							{
								name: "oauth-srv",
								transport: "http",
								status: "disconnected",
								authType: "oauth",
								authenticated: false,
								authRequired: true,
								scopes: ["https://www.googleapis.com/auth/drive.readonly"],
								authDomain: "api.example.com",
							},
						],
					};
				}
				if (method === "mcp.oauth.start") {
					oauthStarts.push(params);
					return { flowId: "flow-1", authorizationUrl: "https://accounts.example.com/authorize" };
				}
				if (method === "mcp.oauth.status") {
					return { flowId: "flow-1", server: "oauth-srv", status: "pending" };
				}
				if (method === "mcp.oauth.cancel") {
					return { ok: true, flowId: "flow-1", server: "oauth-srv", status: "error", cancelled: true };
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const item = makeExtItem("drive-plugin", {
			displayName: "Google Drive",
			declared: {
				...makeDeclared({ mcpServers: ["oauth-srv"] }),
				mcpDetails: [{ name: "oauth-srv", transport: "http", url: "https://api.example.com/mcp" }],
			},
		});

		await act(async () => {
			root.render(<PluginDetailDialog open item={item} onClose={() => {}} rpc={fakeRpc} onError={() => {}} />);
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});

		// Auth warning banner appears (not the red MCP crash banner).
		expect(document.body.querySelector(".gui-plugin-alert-banner--warn") !== null).toBe(true);
		expect(document.body.querySelector(".gui-plugin-alert-banner--error") === null).toBe(true);
		expect(document.body.querySelector("#gui-ext-tab-accounts .gui-plugin-tab-alert--warn") !== null).toBe(true);

		// Jump to Accounts tab and trigger one-click OAuth login.
		const jumpBtn = document.body.querySelector<HTMLButtonElement>(".gui-plugin-alert-banner--warn button")!;
		await act(async () => {
			jumpBtn.click();
		});
		expect(document.body.querySelector("#gui-ext-tab-accounts")?.getAttribute("aria-selected")).toBe("true");
		expect(document.body.textContent).toContain("api.example.com");
		expect(document.body.textContent).toContain("drive.readonly");

		const signInBtn = document.body.querySelector<HTMLButtonElement>(".gui-plugin-account-actions button")!;
		await act(async () => {
			signInBtn.click();
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		expect(oauthStarts).toEqual([{ name: "oauth-srv" }]);

		act(() => root.unmount());
		container.remove();
	});

	test("dispatches musepi-fix-plugin from MCP error cards and plugin loadError banners", async () => {
		const dispatched: string[] = [];
		const onFix = (event: Event): void => {
			const prompt = (event as CustomEvent<{ prompt?: string }>).detail?.prompt;
			if (prompt) dispatched.push(prompt);
		};
		window.addEventListener("musepi-fix-plugin", onFix);

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		let closed = 0;
		const fakeRpc = {
			request: async (method: string) => {
				if (method === "mcp.servers.list") {
					return {
						servers: [{ name: "rea-srv", transport: "stdio", command: "npx rea mcp" }],
					};
				}
				if (method === "connectors.list") {
					return {
						servers: [{ name: "rea-srv", transport: "stdio", status: "disconnected" }],
					};
				}
				if (method === "mcp.servers.probe") {
					return { ok: false, error: "REA requires Node.js >=24.22.1" };
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const item = makeExtItem("re-craft-studio", {
			displayName: "RE & Craft Studio",
			loadError: "manifest missing entry",
			declared: {
				...makeDeclared({ mcpServers: ["rea-srv"] }),
				mcpDetails: [{ name: "rea-srv", transport: "stdio", command: "npx rea mcp" }],
			},
		});

		try {
			await act(async () => {
				root.render(
					<PluginDetailDialog open item={item} onClose={() => (closed += 1)} rpc={fakeRpc} onError={() => {}} />,
				);
			});
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 0));
			});
			// 1. Trigger Fix with Agent from plugin loadError banner.
			const loadFixBtn = document.body.querySelector<HTMLButtonElement>(".gui-ext-detail-loaderror button")!;
			await act(async () => loadFixBtn.click());
			expect(dispatched[0]).toContain("RE & Craft Studio");
			expect(dispatched[0]).toContain("manifest missing entry");
			expect(closed).toBe(1);

			// 2. Switch to MCP tab, probe failure, and trigger Fix with Agent.
			const mcpTab = document.body.querySelector<HTMLButtonElement>("#gui-ext-tab-mcp")!;
			await act(async () => mcpTab.click());
			const probeBtn = Array.from(
				document.body.querySelectorAll<HTMLButtonElement>(".gui-plugin-mcp-actions button"),
			).find(btn => !btn.textContent?.includes("Fix") && !btn.textContent?.includes("修复"))!;
			await act(async () => probeBtn.click());
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 0));
			});
			const mcpFixBtn = Array.from(
				document.body.querySelectorAll<HTMLButtonElement>(".gui-plugin-mcp-actions button"),
			).find(btn => btn.textContent?.includes("Fix") || btn.textContent?.includes("修复"))!;
			await act(async () => mcpFixBtn.click());
			expect(dispatched[1]).toContain("RE & Craft Studio");
			expect(dispatched[1]).toContain("rea-srv");
			expect(dispatched[1]).toContain("REA requires Node.js >=24.22.1");
			expect(closed).toBe(2);
		} finally {
			window.removeEventListener("musepi-fix-plugin", onFix);
			act(() => root.unmount());
			container.remove();
		}
	});
});
