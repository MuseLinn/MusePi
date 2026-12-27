import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	formatEstimatedCost,
	joinRoleValue,
	mergeProviderEntries,
	normalizeProviderModelId,
	normalizeUsageData,
	splitRoleValue,
} from "../src/components/shell/MobileModelsUsagePanel";
import { MobileSettings, parseDeterministicSettingsIntent } from "../src/components/shell/MobileSettings";
import { setLocale } from "../src/i18n/index.js";
import type { SessionClient } from "../src/lib/client";
import { setFieldValue } from "./input-driver";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;

async function mountNode(node: React.ReactElement): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(node);
		await Bun.sleep(25);
	});
	return host;
}

function createMockModelsClient(overrides?: {
	onRpc?: (method: string, params?: unknown) => unknown;
	initialRoles?: Record<string, string>;
	withQuotas?: boolean;
}) {
	const rpcCalls: Array<{ method: string; params?: unknown }> = [];
	let storedRoles: Record<string, string> = {
		default: "anthropic/claude-sonnet-4-5:medium",
		smol: "openai/gpt-4o-mini",
		...overrides?.initialRoles,
	};
	let apiConfigured = new Set<string>(["anthropic"]);
	const customProviders: Record<string, { label?: string; baseUrl?: string; models?: Array<{ id: string }> }> = {};

	const client = {
		hostModels: [
			{ id: "anthropic/claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic" },
			{ id: "openai/gpt-4o-mini", name: "GPT-4o mini", provider: "openai" },
			{ id: "deepseek/deepseek-reasoner", name: "DeepSeek R1", provider: "deepseek" },
		],
		rpc: async (method: string, params?: unknown) => {
			rpcCalls.push({ method, params });
			if (overrides?.onRpc) {
				const customRes = overrides.onRpc(method, params);
				if (customRes !== undefined) return customRes;
			}
			if (method === "providers.list") {
				return {
					oauth: [{ id: "anthropic", name: "Anthropic", available: true, loggedIn: true }],
					api: [
						{
							id: "anthropic",
							name: "Anthropic",
							modelCount: 4,
							models: ["claude-sonnet-4-5", "claude-haiku-4-5"],
							configured: apiConfigured.has("anthropic"),
						},
						{
							id: "openai",
							name: "OpenAI",
							modelCount: 6,
							models: ["gpt-4o", "gpt-4o-mini"],
							configured: apiConfigured.has("openai"),
						},
						{
							id: "deepseek",
							name: "DeepSeek",
							modelCount: 2,
							models: ["deepseek-chat", "deepseek-reasoner"],
							configured: apiConfigured.has("deepseek"),
						},
					],
				};
			}
			if (method === "models.listCustom") {
				return { providers: customProviders };
			}
			if (method === "models.catalog") {
				return [
					{
						provider: "anthropic",
						name: "Anthropic",
						available: true,
						modelCount: 4,
						models: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
					},
					{
						provider: "openai",
						name: "OpenAI",
						available: apiConfigured.has("openai"),
						modelCount: 6,
						models: [{ id: "gpt-4o-mini", name: "GPT-4o mini" }],
					},
				];
			}
			if (method === "models.listAvailable" || method === "models.list") {
				return [
					{
						id: "claude-sonnet-4-5",
						name: "Claude Sonnet 4.5",
						provider: "anthropic",
						efforts: ["low", "medium", "high"],
					},
					{
						id: "openai/gpt-4o-mini",
						name: "GPT-4o mini",
						provider: "openai",
						efforts: ["low", "medium"],
					},
					{
						id: "deepseek-reasoner",
						name: "DeepSeek R1",
						provider: "deepseek",
						efforts: ["medium", "high", "max"],
					},
				];
			}
			if (method === "models.refreshRuntime") {
				return { refreshed: true };
			}
			if (method === "providers.importApiKey") {
				const p = params as { providerId: string; apiKey: string };
				apiConfigured = new Set([...apiConfigured, p.providerId]);
				return { ok: true };
			}
			if (method === "models.add") {
				const p = params as {
					provider: { name: string; baseUrl?: string; models: Array<{ id: string }> };
				};
				customProviders[p.provider.name] = {
					baseUrl: p.provider.baseUrl,
					models: p.provider.models,
				};
				return { ok: true };
			}
			if (method === "settings.get") {
				const bareDefault = splitRoleValue(storedRoles.default ?? "").model || "anthropic/claude-sonnet-4-5";
				const bareSmol = splitRoleValue(storedRoles.smol ?? "").model || "openai/gpt-4o-mini";
				const bareSlow = splitRoleValue(storedRoles.slow ?? "").model || "deepseek/deepseek-reasoner";
				return {
					modelRoles: { ...storedRoles },
					resolvedRoleModels: {
						default: { id: bareDefault, name: "Claude Sonnet 4.5", efforts: ["low", "medium", "high"] },
						smol: { id: bareSmol, name: "GPT-4o mini", efforts: ["low", "medium"] },
						slow: { id: bareSlow, name: "DeepSeek R1", efforts: ["medium", "high", "max"] },
					},
				};
			}
			if (method === "settings.set") {
				const p = params as { key: string; value: Record<string, string> };
				if (p.key === "modelRoles") storedRoles = { ...p.value };
				return { ok: true };
			}
			if (method === "stats.dashboard") {
				const range = (params as { range?: string } | undefined)?.range ?? "30d";
				const mult = range === "7d" ? 1 : range === "30d" ? 4 : 10;
				return {
					overall: {
						totalRequests: 42 * mult,
						totalInputTokens: 100_000 * mult,
						totalOutputTokens: 25_000 * mult,
						totalCacheReadTokens: 300_000 * mult,
						totalCacheWriteTokens: 10_000 * mult,
						totalCost: 1.25 * mult,
					},
					byModel: [
						{
							model: "claude-sonnet-4-5",
							provider: "anthropic",
							totalRequests: 30 * mult,
							totalInputTokens: 80_000 * mult,
							totalOutputTokens: 20_000 * mult,
							totalCacheReadTokens: 250_000 * mult,
							totalCacheWriteTokens: 10_000 * mult,
						},
						{
							model: "gpt-4o-mini",
							provider: "openai",
							totalRequests: 12 * mult,
							totalInputTokens: 20_000 * mult,
							totalOutputTokens: 5_000 * mult,
							totalCacheReadTokens: 50_000 * mult,
							totalCacheWriteTokens: 0,
						},
					],
				};
			}
			if (method === "usage.overview") {
				return {
					total: {
						input: 400_000,
						output: 100_000,
						cacheRead: 1_200_000,
						cacheWrite: 40_000,
						calls: 168,
						total: 1_740_000,
					},
				};
			}
			if (method === "usage.byModel") {
				return { models: [] };
			}
			if (method === "usage.reports") {
				if (overrides?.withQuotas === false) return { reports: [] };
				return {
					reports: [
						{
							provider: "anthropic",
							plan: "Pro",
							email: "dev@musepi.ai",
							limits: [
								{
									id: "5h-window",
									label: "5h Rolling",
									usedPercent: 42,
									resetsAt: Date.now() + 2 * 60 * 60 * 1000,
								},
								{
									id: "7d-window",
									label: "Weekly",
									usedPercent: 78,
									resetsAt: Date.now() + 3 * 24 * 60 * 60 * 1000,
								},
							],
						},
					],
				};
			}
			throw new Error(`Unexpected RPC: ${method}`);
		},
		onDaemonEvent: () => () => {},
	} as unknown as SessionClient;

	return { client, rpcCalls, getStoredRoles: () => storedRoles };
}

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	localStorage.clear();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off");
	setLocale("en-US");
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
	vi.restoreAllMocks();
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

describe("Wave-15 Stream 15D: Pure helpers & strict provider/id contract", () => {
	it("splits/joins role values and strictly validates provider/id normalization", () => {
		expect(splitRoleValue("anthropic/claude-sonnet-4-5:high")).toEqual({
			model: "anthropic/claude-sonnet-4-5",
			level: "high",
		});
		expect(splitRoleValue("openai/gpt-4o-mini")).toEqual({
			model: "openai/gpt-4o-mini",
			level: null,
		});
		expect(joinRoleValue("anthropic/claude-sonnet-4-5", "inherit")).toBe("anthropic/claude-sonnet-4-5");
		expect(joinRoleValue("anthropic/claude-sonnet-4-5", "high")).toBe("anthropic/claude-sonnet-4-5:high");

		expect(normalizeProviderModelId("claude-sonnet-4-5", "anthropic")).toBe("anthropic/claude-sonnet-4-5");
		expect(normalizeProviderModelId("openai/gpt-4o-mini")).toBe("openai/gpt-4o-mini");
		// Bare id with no provider must be rejected.
		expect(normalizeProviderModelId("gpt-4o-mini")).toBe("");
		expect(formatEstimatedCost(null)).toBe("—");
		expect(formatEstimatedCost(0.0042)).toBe("$0.0042");
		expect(formatEstimatedCost(12.345)).toBe("$12.35");
	});

	it("merges providers with configured-first sort and normalizes usage + quota reports", () => {
		const merged = mergeProviderEntries(
			[{ id: "anthropic", name: "Anthropic", loggedIn: true }],
			[{ id: "openai", name: "OpenAI", configured: false, modelCount: 5, models: ["gpt-4o"] }],
			{ "my-proxy": { label: "My Proxy", baseUrl: "https://proxy.example.com/v1", models: [{ id: "m1" }] } },
			[],
		);
		expect(merged.map(p => p.id)).toEqual(["anthropic", "my-proxy", "openai"]);
		expect(merged[1]?.isCustom).toBe(true);

		const usage = normalizeUsageData(
			{
				overall: {
					totalRequests: 10,
					totalInputTokens: 1000,
					totalOutputTokens: 500,
					totalCacheReadTokens: 3000,
					totalCacheWriteTokens: 0,
					totalCost: 0.42,
				},
				byModel: [
					{ model: "claude-sonnet-4-5", provider: "anthropic", totalInputTokens: 1000, totalOutputTokens: 500 },
				],
			},
			null,
			null,
			{
				reports: [{ provider: "anthropic", plan: "Pro", limits: [{ id: "5h", label: "5h", usedPercent: 55 }] }],
			},
		);
		expect(usage.totalTokens).toBe(4500);
		expect(usage.cacheHitRate).toBeCloseTo(0.75, 4);
		expect(usage.estimatedCost).toBe(0.42);
		expect(usage.topModels[0]?.id).toBe("anthropic/claude-sonnet-4-5");
		expect(usage.quotas[0]?.limits[0]?.usedPct).toBe(55);
	});
});

describe("Wave-15 Stream 15D: Models & Usage Category Card, Providers, Role Models, Usage & Offline UX", () => {
	it("populates the reserved 模型与用量 grouped category card with 3 entries + 1-tap 更新模型库 sync", async () => {
		setLocale("zh-CN");
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 940 });
		const { client, rpcCalls } = createMockModelsClient();

		const host = await mountNode(createElement(MobileSettings, { client }));

		const categories = [...host.querySelectorAll("[data-settings-category]")].map(el =>
			el.getAttribute("data-settings-category"),
		);
		expect(categories).toEqual([
			"app-experience",
			"models-usage",
			"agent-capabilities",
			"workbench-connections",
			"system-support",
		]);

		const modelsCategory = host.querySelector('[data-settings-category="models-usage"]');
		expect(modelsCategory === null).toBe(false);
		const catText = modelsCategory?.textContent ?? "";
		expect(catText).toContain("模型与用量");
		expect(catText).toContain("服务商管理");
		expect(catText).toContain("默认与角色模型");
		expect(catText).toContain("使用统计");
		expect(catText).toContain("更新模型库");

		// 1-tap catalog refresh calls real daemon RPC `models.refreshRuntime`.
		const syncBtn = host.querySelector<HTMLButtonElement>('[data-models-catalog-sync="true"]');
		expect(syncBtn === null).toBe(false);
		await act(async () => {
			syncBtn?.click();
			await Bun.sleep(25);
		});
		expect(rpcCalls.some(c => c.method === "models.refreshRuntime")).toBe(true);
		expect(syncBtn?.getAttribute("data-sync-state")).toBe("success");
	});

	it("renders Providers subpage, masked API key / base URL drawer (never logs secrets), and catalog sync", async () => {
		setLocale("zh-CN");
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 940 });
		const { client, rpcCalls } = createMockModelsClient();
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		const host = await mountNode(createElement(MobileSettings, { client }));

		const providersRow = [...host.querySelectorAll<HTMLButtonElement>("button.sh-mobile-setting-row")].find(el =>
			el.textContent?.includes("服务商管理"),
		);
		expect(providersRow === undefined).toBe(false);
		await act(async () => {
			providersRow?.click();
			await Bun.sleep(25);
		});

		expect(host.querySelector('[data-detail-page="providers"]') === null).toBe(false);
		expect(host.querySelector('[data-settings-hero="providers"]') === null).toBe(false);
		expect(host.querySelector('[data-providers-group="configured"]') === null).toBe(false);
		expect(host.querySelector('[data-providers-group="available"]') === null).toBe(false);

		// Open OpenAI configuration drawer and verify masked password input + Eye/EyeOff toggle.
		const openaiBtn = host.querySelector<HTMLButtonElement>('[data-provider-configure="openai"]');
		expect(openaiBtn === null).toBe(false);
		await act(async () => {
			openaiBtn?.click();
			await Bun.sleep(15);
		});
		expect(host.querySelector('[data-provider-config-drawer="true"]') === null).toBe(false);

		const keyInput = host.querySelector<HTMLInputElement>('[data-provider-apikey-input="true"]');
		expect(keyInput === null).toBe(false);
		expect(keyInput?.type).toBe("password");

		const toggleBtn = host.querySelector<HTMLButtonElement>('[data-provider-secret-toggle="true"]');
		await act(async () => {
			toggleBtn?.click();
			await Bun.sleep(10);
		});
		expect(keyInput?.type).toBe("text");
		await act(async () => {
			toggleBtn?.click();
			await Bun.sleep(10);
		});
		expect(keyInput?.type).toBe("password");

		// Submit API key -> calls providers.importApiKey and never logs the secret.
		const secret = "sk-test-never-log-secret-9999";
		await act(async () => {
			if (keyInput) setFieldValue(keyInput, secret);
			await Bun.sleep(10);
		});
		const saveBtn = host.querySelector<HTMLButtonElement>('[data-provider-save-btn="true"]');
		await act(async () => {
			saveBtn?.click();
			await Bun.sleep(25);
		});

		const importCall = rpcCalls.find(c => c.method === "providers.importApiKey");
		expect(importCall?.params).toEqual({ providerId: "openai", apiKey: secret });

		const allLogged = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
			.flat()
			.map(String)
			.join(" ");
		expect(allLogged.includes(secret)).toBe(false);

		// Add custom provider with base URL -> calls models.add.
		const addCustomBtn = host.querySelector<HTMLButtonElement>('[data-add-custom-provider="true"]');
		await act(async () => {
			addCustomBtn?.click();
			await Bun.sleep(15);
		});
		const idInput = host.querySelector<HTMLInputElement>('[data-provider-id-input="true"]');
		const urlInput = host.querySelector<HTMLInputElement>('[data-provider-baseurl-input="true"]');
		const modelInput = host.querySelector<HTMLInputElement>('[data-provider-modelid-input="true"]');
		await act(async () => {
			if (idInput) setFieldValue(idInput, "my-gateway");
			if (urlInput) setFieldValue(urlInput, "https://gateway.example.com/v1");
			if (modelInput) setFieldValue(modelInput, "custom-coder-1");
			await Bun.sleep(10);
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-provider-save-btn="true"]')?.click();
			await Bun.sleep(25);
		});
		const addCall = rpcCalls.find(c => c.method === "models.add");
		expect(addCall === undefined).toBe(false);
		const addParams = addCall?.params as { provider?: { name?: string; baseUrl?: string } } | undefined;
		expect(addParams?.provider?.name).toBe("my-gateway");
		expect(addParams?.provider?.baseUrl).toBe("https://gateway.example.com/v1");
	});

	it("renders Default & Role Models (default/smol/slow) with GuiSelect (zero raw <select>) and persists live via settings.set", async () => {
		setLocale("zh-CN");
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 940 });
		const { client, rpcCalls, getStoredRoles } = createMockModelsClient();

		const host = await mountNode(createElement(MobileSettings, { client }));

		const rolesRow = [...host.querySelectorAll<HTMLButtonElement>("button.sh-mobile-setting-row")].find(el =>
			el.textContent?.includes("默认与角色模型"),
		);
		await act(async () => {
			rolesRow?.click();
			await Bun.sleep(25);
		});

		expect(host.querySelector('[data-detail-page="role-models"]') === null).toBe(false);
		expect(host.querySelector('[data-settings-hero="role-models"]') === null).toBe(false);
		// Zero raw <select> controls anywhere!
		expect(host.querySelectorAll("select").length).toBe(0);
		expect(host.querySelectorAll("[data-role-card]").length).toBe(3);
		expect(host.querySelector('[data-role-card="default"]') === null).toBe(false);
		expect(host.querySelector('[data-role-card="smol"]') === null).toBe(false);
		expect(host.querySelector('[data-role-card="slow"]') === null).toBe(false);

		// Open slow role model GuiSelect trigger and choose deepseek/deepseek-reasoner.
		const slowModelTrigger = host.querySelector<HTMLButtonElement>(
			'[data-role-model-select="slow"] button[aria-haspopup="listbox"]',
		);
		expect(slowModelTrigger === null).toBe(false);
		await act(async () => {
			slowModelTrigger?.click();
			await Bun.sleep(15);
		});
		const deepseekOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el =>
			el.textContent?.includes("deepseek/deepseek-reasoner"),
		);
		expect(deepseekOption === undefined).toBe(false);
		await act(async () => {
			deepseekOption?.click();
			await Bun.sleep(25);
		});

		const setCall = rpcCalls.find(c => c.method === "settings.set");
		expect(setCall === undefined).toBe(false);
		expect(getStoredRoles().slow).toBe("deepseek/deepseek-reasoner");

		// Change thinking effort on slow role -> persists provider/id:high.
		const slowEffortTrigger = host.querySelector<HTMLButtonElement>(
			'[data-role-effort-select="slow"] button[aria-haspopup="listbox"]',
		);
		await act(async () => {
			slowEffortTrigger?.click();
			await Bun.sleep(15);
		});
		const highOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
			el => el.textContent?.trim() === "高",
		);
		expect(highOption === undefined).toBe(false);
		await act(async () => {
			highOption?.click();
			await Bun.sleep(25);
		});
		expect(getStoredRoles().slow).toBe("deepseek/deepseek-reasoner:high");
	});

	it("renders Usage & Quota with Hero card, KPI tiles, 7天/30天/全部 range switcher, top-model bars, and quota bars", async () => {
		setLocale("zh-CN");
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 940 });
		const { client, rpcCalls } = createMockModelsClient();

		const host = await mountNode(createElement(MobileSettings, { client }));

		const usageRow = [...host.querySelectorAll<HTMLButtonElement>("button.sh-mobile-setting-row")].find(el =>
			el.textContent?.includes("使用统计"),
		);
		await act(async () => {
			usageRow?.click();
			await Bun.sleep(25);
		});

		expect(host.querySelector('[data-detail-page="usage"]') === null).toBe(false);
		expect(host.querySelector('[data-settings-hero="usage"]') === null).toBe(false);
		expect(host.querySelectorAll("[data-kpi]").length).toBe(3);
		expect(host.querySelector('[data-kpi="tokens"]')?.textContent ?? "").toContain("1.7M");
		expect(host.querySelector('[data-kpi="cache"]')?.textContent ?? "").toContain("73.2%");
		expect(host.querySelector('[data-kpi="cost"]')?.textContent ?? "").toContain("$5.00");

		// Top-model horizontal bars + subscription quota bars rendered.
		expect(host.querySelectorAll("[data-usage-model-bar]").length).toBe(2);
		expect(host.querySelectorAll("[data-quota-limit]").length).toBe(2);

		// Range switcher (7天 / 30天 / 全部) triggers daemon re-fetch and updates KPIs.
		const range7dBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
			el => el.textContent?.trim() === "7天",
		);
		expect(range7dBtn === undefined).toBe(false);
		await act(async () => {
			range7dBtn?.click();
			await Bun.sleep(25);
		});
		expect(
			rpcCalls.some(c => c.method === "stats.dashboard" && (c.params as { range?: string })?.range === "7d"),
		).toBe(true);
		expect(host.querySelector('[data-kpi="cost"]')?.textContent ?? "").toContain("$1.25");
	});

	it("shows graceful offline UX with 1-tap jump to 代码工作台 and 连接主机 when disconnected (390px phone)", async () => {
		setLocale("zh-CN");
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });

		const host = await mountNode(createElement(MobileSettings, {}));

		const providersRow = [...host.querySelectorAll<HTMLButtonElement>("button.sh-mobile-setting-row")].find(el =>
			el.textContent?.includes("服务商管理"),
		);
		await act(async () => {
			providersRow?.click();
			await Bun.sleep(20);
		});

		const offlineCard = host.querySelector('[data-models-offline-card="true"]');
		expect(offlineCard === null).toBe(false);
		expect(host.querySelector('[data-offline-jump="local-linux"]') === null).toBe(false);
		expect(host.querySelector('[data-offline-jump="computers"]') === null).toBe(false);

		// 1-tap jump to 代码工作台 opens Local Linux Runtime subpage.
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-offline-jump="local-linux"]')?.click();
			await Bun.sleep(20);
		});
		expect(host.querySelector('[data-settings-hero="local-linux"]') === null).toBe(false);
	});

	it("indexes 模型与用量 in Mobile Settings search & 猜你想找 quick-jump cards, with zero rAF", async () => {
		// Verify zero requestAnimationFrame in both MobileSettings and MobileModelsUsagePanel.
		const panelSrc = fs.readFileSync(
			path.resolve(import.meta.dir, "../src/components/shell/MobileModelsUsagePanel.tsx"),
			"utf8",
		);
		const settingsSrc = fs.readFileSync(
			path.resolve(import.meta.dir, "../src/components/shell/MobileSettings.tsx"),
			"utf8",
		);
		expect(panelSrc.includes("requestAnimationFrame")).toBe(false);
		expect(settingsSrc.includes("requestAnimationFrame")).toBe(false);

		// Deterministic search intent parser covers providers, default/role models, and usage.
		expect(parseDeterministicSettingsIntent("服务商管理")).toEqual({ kind: "navigate", target: "providers" });
		expect(parseDeterministicSettingsIntent("默认模型")).toEqual({ kind: "navigate", target: "role-models" });
		expect(parseDeterministicSettingsIntent("使用统计")).toEqual({ kind: "navigate", target: "usage" });
		expect(parseDeterministicSettingsIntent("refresh catalog")).toEqual({ kind: "navigate", target: "providers" });
		expect(parseDeterministicSettingsIntent("quota")).toEqual({ kind: "navigate", target: "usage" });

		setLocale("zh-CN");
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 940 });
		const { client } = createMockModelsClient();
		const host = await mountNode(createElement(MobileSettings, { client }));

		// Open Search Settings and verify 猜你想找 quick jumps for 默认模型 / 服务商管理 / 使用统计.
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-settings-search-trigger="true"]')?.click();
			await Bun.sleep(15);
		});
		expect(host.querySelector('[data-settings-suggestion="role-models"]') === null).toBe(false);
		expect(host.querySelector('[data-settings-suggestion="providers"]') === null).toBe(false);
		expect(host.querySelector('[data-settings-suggestion="usage"]') === null).toBe(false);

		// Tap 使用统计 suggestion -> lands directly on Usage detail pane.
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-settings-suggestion="usage"]')?.click();
			await Bun.sleep(20);
		});
		expect(host.querySelector('[data-detail-page="usage"]') === null).toBe(false);

		// Return to search and type bilingual query "默认模型" -> matches role-models hit.
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-settings-search-trigger="true"]')?.click();
			await Bun.sleep(15);
		});
		const input = host.querySelector<HTMLInputElement>('[data-settings-search-input="true"]');
		await act(async () => {
			if (input) setFieldValue(input, "默认模型");
			await Bun.sleep(15);
		});
		expect(host.querySelectorAll('[data-settings-search-hit="role-models"]').length).toBe(1);
		await act(async () => {
			host.querySelector<HTMLButtonElement>('[data-settings-search-hit="role-models"]')?.click();
			await Bun.sleep(20);
		});
		expect(host.querySelector('[data-detail-page="role-models"]') === null).toBe(false);
	});
});
