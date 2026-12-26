import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const ENTRY_ETS = join(HARMONY, "entry/src/main/ets");
const DAEMON_CLIENT_SRC = readFileSync(join(ENTRY_ETS, "common/daemon-client.ets"), "utf8");
const SEARCH_SRC = readFileSync(join(ENTRY_ETS, "common/settings-search.ets"), "utf8");
const SETTINGS_SRC = readFileSync(join(ENTRY_ETS, "components/MuseSettings.ets"), "utf8");
const MODELS_USAGE_SRC = readFileSync(join(ENTRY_ETS, "components/MuseModelsUsage.ets"), "utf8");
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

function stripImportsAndExports(src: string): string {
	return src.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(/^export\s+(default\s+)?/gm, "");
}

interface DaemonClientModule {
	CORE_MODEL_ROLES: string[];
	ROLE_THINK_EFFORTS: string[];
	splitRoleModelValue(raw: string): { model: string; level: string };
	joinRoleModelValue(model: string, level: string): string;
	isValidProviderModelId(selector: string): boolean;
	maskApiKey(raw: string): string;
	redactSecretForLog(text: string): string;
	normalizeCustomEndpointUrl(raw: string): string | null;
	resolveUsageBackendRange(uiRange: string): string;
	formatCompactTokens(count: number): string;
	formatUsageCost(cost: number): string;
	computeCacheHitPct(inputTokens: number, cacheReadTokens: number): number | null;
	resolveDaemonTargetFromDirectLink(
		raw: string,
		label: string,
	): { wsUrl: string; label: string; kind: string; token: string } | null;
	resolveActiveDaemonTarget(
		localRunning: boolean,
		localWsUrl: string,
		savedHostsJson: string,
		currentHostLabel: string,
	): Promise<{ wsUrl: string; label: string; kind: string; token: string } | null>;
	parseProvidersListResponse(
		raw: object | null,
		customRaw: object | null,
	): Array<{
		id: string;
		name: string;
		configured: boolean;
		loggedIn: boolean;
		modelCount: number;
		baseUrl: string;
		isCustom: boolean;
	}>;
	parseAvailableModelsResponse(raw: object | null): Array<{
		selector: string;
		provider: string;
		id: string;
		efforts: string[];
	}>;
	parseRoleSettingsResponse(raw: object | null): Array<{
		role: string;
		modelSelector: string;
		thinkingLevel: string;
		resolvedModelId: string;
		efforts: string[];
		source: string;
	}>;
	parseUsageDashboardResponse(
		range: string,
		dashRaw: object | null,
		reportsRaw: object | null,
	): {
		range: string;
		totalTokens: number;
		cacheHitPct: number | null;
		totalCost: number;
		totalRequests: number;
		sessionCount: number;
		models: Array<{ key: string; totalTokens: number; sharePct: number }>;
		quotas: Array<{ provider: string; planLabel: string; limits: Array<{ label: string; usedPct: number }> }>;
	};
	HarmonyDaemonRpcClient: new () => {
		connect(
			target: { wsUrl: string; label: string; kind: string; token: string },
			timeoutMs?: number,
		): Promise<boolean>;
		isConnected(): boolean;
		fetchProviders(): Promise<Array<{ id: string; configured: boolean }>>;
		importProviderApiKey(providerId: string, apiKey: string): Promise<boolean>;
		saveCustomProviderEndpoint(name: string, baseUrl: string, apiKey: string, modelId: string): Promise<boolean>;
		refreshModelCatalog(): Promise<{ refreshed: boolean; providerCount: number; modelCount: number }>;
		fetchRolesAndModels(): Promise<{
			roles: Array<{ role: string; modelSelector: string; thinkingLevel: string }>;
			models: Array<{ selector: string }>;
		}>;
		saveRoleModels(nextRoles: Record<string, string>): Promise<Array<{ role: string; modelSelector: string }>>;
		fetchUsage(
			uiRange: string,
			syncFirst?: boolean,
		): Promise<{ totalTokens: number; totalCost: number; quotas: Array<{ provider: string }> }>;
		close(): void;
	};
}

function loadDaemonClient(mocks?: {
	rpcHandler?: (method: string, params: Record<string, unknown>) => unknown;
	credentials?: Record<string, string>;
	prefs?: Record<string, string>;
	logSink?: string[];
}): DaemonClientModule {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(DAEMON_CLIENT_SRC));

	const logSink = mocks?.logSink ?? [];
	const webSocketMock = {
		createWebSocket: () => {
			const handlers = new Map<string, (...args: unknown[]) => void>();
			return {
				on: (event: string, cb: (...args: unknown[]) => void) => {
					handlers.set(event, cb);
				},
				connect: (_url: string, cb: (err: unknown, ok: boolean) => void) => {
					cb(null, true);
					setTimeout(() => {
						handlers.get("open")?.(null, {});
					}, 0);
				},
				send: (payload: string, cb: (err: unknown, ok: boolean) => void) => {
					cb(null, true);
					const req = JSON.parse(payload) as { id: number; method: string; params: Record<string, unknown> };
					setTimeout(() => {
						try {
							const result = mocks?.rpcHandler ? mocks.rpcHandler(req.method, req.params) : {};
							handlers.get("message")?.(null, JSON.stringify({ jsonrpc: "2.0", id: req.id, result }));
						} catch (err) {
							handlers.get("message")?.(
								null,
								JSON.stringify({
									jsonrpc: "2.0",
									id: req.id,
									error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
								}),
							);
						}
					}, 0);
				},
				close: (cb?: (err: unknown, ok: boolean) => void) => {
					cb?.(null, true);
				},
			};
		},
	};

	const factory = new Function(
		"webSocket",
		"hilog",
		"getCredential",
		"PrefsStore",
		`${js}\nreturn {
			CORE_MODEL_ROLES, ROLE_THINK_EFFORTS,
			splitRoleModelValue, joinRoleModelValue, isValidProviderModelId,
			maskApiKey, redactSecretForLog, normalizeCustomEndpointUrl,
			resolveUsageBackendRange, formatCompactTokens, formatUsageCost, computeCacheHitPct,
			resolveDaemonTargetFromDirectLink, resolveActiveDaemonTarget,
			parseProvidersListResponse, parseAvailableModelsResponse,
			parseRoleSettingsResponse, parseUsageDashboardResponse,
			HarmonyDaemonRpcClient
		};`,
	) as (...args: unknown[]) => DaemonClientModule;

	return factory(
		webSocketMock,
		{
			info: (_d: number, _t: string, fmt: string, ...args: unknown[]) => {
				logSink.push(`${fmt} ${args.map(String).join(" ")}`);
			},
			warn: (_d: number, _t: string, fmt: string, ...args: unknown[]) => {
				logSink.push(`${fmt} ${args.map(String).join(" ")}`);
			},
		},
		async (key: string) => mocks?.credentials?.[key] ?? null,
		{
			get: (key: string, fallback: string) => mocks?.prefs?.[key] ?? fallback,
			set: () => {},
		},
	);
}

interface SearchWave15Module {
	SETTINGS_SEARCH_INDEX: Array<{ id: string; category: string; titleZh: string; titleEn: string }>;
	SETTINGS_QUICK_SUGGESTIONS: Array<{ id: string; targetPage: string; titleZh: string; titleEn: string }>;
	searchSettingsCatalog(query: string): Array<{ id: string; category: string }>;
	settingsEntriesForCategory(
		entries: Array<{ id: string; category: string }>,
		category: string,
	): Array<{ id: string }>;
	matchLocalSettingIntent(query: string): { id: string; action: string; targetPage: string } | null;
}

function loadSearchModule(): SearchWave15Module {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(SEARCH_SRC));
	const factory = new Function(
		`${js}\nreturn { SETTINGS_SEARCH_INDEX, SETTINGS_QUICK_SUGGESTIONS, searchSettingsCatalog, settingsEntriesForCategory, matchLocalSettingIntent };`,
	) as () => SearchWave15Module;
	return factory();
}

const daemonPure = loadDaemonClient();
const searchPure = loadSearchModule();

describe("Wave-15 Stream 15E: Daemon RPC Client, Secret Masking & Parsers", () => {
	test("strict provider/id role helpers and thinking effort round-trip accurately", () => {
		expect(daemonPure.CORE_MODEL_ROLES).toEqual(["default", "smol", "slow"]);
		expect(daemonPure.splitRoleModelValue("anthropic/claude-sonnet-4:high")).toEqual({
			model: "anthropic/claude-sonnet-4",
			level: "high",
		});
		expect(daemonPure.splitRoleModelValue("openai/gpt-4o")).toEqual({
			model: "openai/gpt-4o",
			level: "inherit",
		});
		expect(daemonPure.joinRoleModelValue("openai/gpt-4o", "inherit")).toBe("openai/gpt-4o");
		expect(daemonPure.joinRoleModelValue("openai/gpt-4o", "medium")).toBe("openai/gpt-4o:medium");
		expect(daemonPure.joinRoleModelValue("openai/gpt-4o", "auto")).toBe("openai/gpt-4o:auto");

		expect(daemonPure.isValidProviderModelId("anthropic/claude-sonnet-4")).toBe(true);
		expect(daemonPure.isValidProviderModelId("openai/gpt-4o:high")).toBe(true);
		expect(daemonPure.isValidProviderModelId("gpt-4o")).toBe(false);
		expect(daemonPure.isValidProviderModelId("openai/")).toBe(false);
		expect(daemonPure.isValidProviderModelId("openai/gpt 4o")).toBe(false);
	});

	test("masks API keys and redacts secrets from logs", () => {
		expect(daemonPure.maskApiKey("sk-live-secret-9876")).toBe("sk-l••••9876");
		expect(daemonPure.maskApiKey("short")).toBe("••••••••");
		expect(daemonPure.redactSecretForLog("Auth failed: Bearer tok_abc123 sk-supersecret999")).toBe(
			"Auth failed: Bearer [REDACTED] sk-[REDACTED]",
		);
		expect(daemonPure.normalizeCustomEndpointUrl("https://api.example.com/v1/")).toBe("https://api.example.com/v1");
		expect(daemonPure.normalizeCustomEndpointUrl("ftp://invalid.example")).toBeNull();
	});

	test("resolves Local Linux loopback and direct remote daemon targets while skipping collab relay links", async () => {
		expect(daemonPure.resolveDaemonTargetFromDirectLink("ws://127.0.0.1:3113/ws", "Local")).toEqual({
			wsUrl: "ws://127.0.0.1:3113/ws",
			label: "Local",
			kind: "local",
			token: "",
		});
		expect(daemonPure.resolveDaemonTargetFromDirectLink("musepi-host://192.168.1.9:8301?token=abc", "Desk")).toEqual({
			wsUrl: "wss://192.168.1.9:8301/ws",
			label: "Desk",
			kind: "remote",
			token: "abc",
		});
		expect(
			daemonPure.resolveDaemonTargetFromDirectLink("wss://relay.example.com/r/room12345678", "Relay"),
		).toBeNull();

		const remoteMod = loadDaemonClient({
			credentials: {
				"musepi.host.h1.credential": "ws://192.168.1.20:3113/ws?token=xyz",
			},
		});
		const resolved = await remoteMod.resolveActiveDaemonTarget(
			false,
			"",
			JSON.stringify([{ id: "h1", label: "Studio Mac", subtitle: "192.168.1.20:3113" }]),
			"Studio Mac",
		);
		expect(resolved).toEqual({
			wsUrl: "ws://192.168.1.20:3113/ws",
			label: "Studio Mac",
			kind: "remote",
			token: "xyz",
		});
	});

	test("parses providers, available models, role settings, and usage/quota snapshots cleanly", () => {
		const providers = daemonPure.parseProvidersListResponse(
			{
				oauth: [{ id: "anthropic", name: "Anthropic", available: true, loggedIn: true, loginKind: "oauth" }],
				api: [
					{ id: "openai", name: "OpenAI", modelCount: 12, models: ["gpt-4o"], configured: false },
					{ id: "deepseek", name: "DeepSeek", modelCount: 4, models: ["deepseek-chat"], configured: true },
				],
			},
			{
				providers: {
					"local-vllm": {
						label: "Local vLLM",
						baseUrl: "http://127.0.0.1:8000/v1",
						models: [{ id: "qwen3-32b" }],
					},
				},
			},
		);
		expect(providers.map(p => p.id)).toEqual(["anthropic", "deepseek", "local-vllm", "openai"]);
		expect(providers[2]?.isCustom).toBe(true);
		expect(providers[2]?.baseUrl).toBe("http://127.0.0.1:8000/v1");

		const models = daemonPure.parseAvailableModelsResponse([
			{
				id: "claude-sonnet-4",
				provider: "anthropic",
				name: "Claude Sonnet 4",
				efforts: ["low", "medium", "high"],
			},
			{ id: "openai/gpt-4o-mini", provider: "openai", name: "GPT-4o mini", efforts: [] },
		]);
		expect(models.map(m => m.selector)).toEqual(["anthropic/claude-sonnet-4", "openai/gpt-4o-mini"]);

		const roles = daemonPure.parseRoleSettingsResponse({
			modelRoles: { default: "anthropic/claude-sonnet-4:high", smol: "openai/gpt-4o-mini" },
			resolvedRoleModels: {
				default: { id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4", efforts: ["low", "high"] },
				slow: { id: "anthropic/claude-opus-4", name: "Claude Opus 4", efforts: ["high", "max"] },
			},
			modelRoleSources: { default: "global", slow: "default" },
		});
		expect(roles).toHaveLength(3);
		expect(roles[0]).toMatchObject({
			role: "default",
			modelSelector: "anthropic/claude-sonnet-4",
			thinkingLevel: "high",
			source: "global",
		});

		const usage = daemonPure.parseUsageDashboardResponse(
			"30d",
			{
				sessionCount: 6,
				overall: {
					totalRequests: 48,
					totalInputTokens: 200000,
					totalOutputTokens: 50000,
					totalCacheReadTokens: 800000,
					totalCacheWriteTokens: 10000,
					totalCost: 2.35,
				},
				byModel: [
					{
						provider: "anthropic",
						model: "claude-sonnet-4",
						totalRequests: 30,
						totalInputTokens: 150000,
						totalOutputTokens: 35000,
						totalCacheReadTokens: 615000,
						totalCacheWriteTokens: 0,
						totalCost: 1.9,
					},
					{
						provider: "openai",
						model: "gpt-4o-mini",
						totalRequests: 18,
						totalInputTokens: 50000,
						totalOutputTokens: 15000,
						totalCacheReadTokens: 185000,
						totalCacheWriteTokens: 10000,
						totalCost: 0.45,
					},
				],
			},
			{
				reports: [
					{
						provider: "anthropic",
						account: { email: "dev@example.com", plan: "Pro" },
						limits: [{ id: "5h", label: "5-hour window", amount: { usedFraction: 0.42 } }],
					},
				],
			},
		);
		expect(usage.totalTokens).toBe(1060000);
		expect(usage.cacheHitPct).toBe(80);
		expect(daemonPure.formatCompactTokens(usage.totalTokens)).toBe("1.1M");
		expect(daemonPure.formatUsageCost(usage.totalCost)).toBe("$2.35");
		expect(usage.models[0]?.key).toBe("anthropic/claude-sonnet-4");
		expect(usage.models[0]?.sharePct).toBe(75.5);
		expect(usage.quotas[0]?.limits[0]).toMatchObject({ label: "5-hour window", usedPct: 42 });
		expect(daemonPure.resolveUsageBackendRange("7d")).toBe("7d");
		expect(daemonPure.resolveUsageBackendRange("30d")).toBe("30d");
		expect(daemonPure.resolveUsageBackendRange("all")).toBe("1y");
	});

	test("HarmonyDaemonRpcClient executes exact daemon RPCs without logging plaintext API keys", async () => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const logs: string[] = [];
		const mod = loadDaemonClient({
			logSink: logs,
			rpcHandler: (method, params) => {
				calls.push({ method, params });
				if (method === "providers.list") {
					return {
						oauth: [],
						api: [{ id: "openai", name: "OpenAI", modelCount: 5, models: ["gpt-4o"], configured: true }],
					};
				}
				if (method === "models.listCustom") return { providers: {} };
				if (method === "models.refreshRuntime") return { refreshed: true };
				if (method === "models.listAvailable") {
					return [{ id: "gpt-4o", provider: "openai", name: "GPT-4o", efforts: ["low", "high"] }];
				}
				if (method === "settings.get") {
					return { modelRoles: { default: "openai/gpt-4o:high" }, resolvedRoleModels: {}, modelRoleSources: {} };
				}
				if (method === "stats.dashboard") {
					return {
						sessionCount: 2,
						overall: {
							totalRequests: 5,
							totalInputTokens: 1000,
							totalOutputTokens: 500,
							totalCacheReadTokens: 500,
							totalCacheWriteTokens: 0,
							totalCost: 0.05,
						},
						byModel: [],
					};
				}
				if (method === "usage.reports") return { reports: [] };
				return { ok: true };
			},
		});

		const client = new mod.HarmonyDaemonRpcClient();
		const connected = await client.connect({
			wsUrl: "ws://127.0.0.1:3113/ws",
			label: "Local",
			kind: "local",
			token: "",
		});
		expect(connected).toBe(true);

		const secretKey = "sk-very-secret-never-log-9999";
		await client.importProviderApiKey("openai", secretKey);
		const catalog = await client.refreshModelCatalog();
		expect(catalog).toEqual({ refreshed: true, providerCount: 1, modelCount: 1 });

		await client.saveRoleModels({ default: "openai/gpt-4o:high", smol: "openai/gpt-4o-mini" });
		const usage = await client.fetchUsage("7d", true);
		expect(usage.totalTokens).toBe(2000);
		client.close();

		expect(calls.map(c => c.method)).toEqual([
			"providers.importApiKey",
			"models.refreshRuntime",
			"providers.list",
			"models.listCustom",
			"models.listAvailable",
			"settings.set",
			"settings.get",
			"stats.sync",
			"stats.dashboard",
			"usage.reports",
		]);
		expect(logs.join("\n")).not.toContain(secretKey);
	});
});

describe("Wave-15 Stream 15E: Settings Search, Quick Suggestions & Categorized Card", () => {
	test("settings-search.ets indexes 服务商管理, 默认模型, 使用统计, 更新模型库 and local intents", () => {
		const modelsUsage = searchPure.settingsEntriesForCategory(searchPure.SETTINGS_SEARCH_INDEX, "models_usage");
		expect(modelsUsage.map(e => e.id)).toEqual(["providers", "models", "usage"]);

		expect(searchPure.searchSettingsCatalog("服务商管理")[0]?.id).toBe("providers");
		expect(searchPure.searchSettingsCatalog("更新模型库")[0]?.id).toBe("providers");
		expect(searchPure.searchSettingsCatalog("默认模型")[0]?.id).toBe("models");
		expect(searchPure.searchSettingsCatalog("使用统计")[0]?.id).toBe("usage");
		expect(searchPure.searchSettingsCatalog("quota")[0]?.id).toBe("usage");

		const quickIds = searchPure.SETTINGS_QUICK_SUGGESTIONS.map(s => s.targetPage);
		expect(quickIds).toContain("providers");
		expect(quickIds).toContain("models");
		expect(quickIds).toContain("usage");

		expect(searchPure.matchLocalSettingIntent("更新模型库")).toMatchObject({
			action: "navigate",
			targetPage: "providers",
		});
		expect(searchPure.matchLocalSettingIntent("服务商管理")).toMatchObject({
			action: "navigate",
			targetPage: "providers",
		});
		expect(searchPure.matchLocalSettingIntent("默认模型")).toMatchObject({
			action: "navigate",
			targetPage: "models",
		});
		expect(searchPure.matchLocalSettingIntent("使用统计")).toMatchObject({ action: "navigate", targetPage: "usage" });
	});

	test("MuseSettings wires the 模型与用量 rounded category card and MuseModelsUsage covers providers, roles, usage & disconnected CTA", () => {
		expect(SETTINGS_SRC).toContain("import { MuseModelsUsage } from './MuseModelsUsage';");
		expect(SETTINGS_SRC).toContain("app.string.settings_cat_models_usage");
		expect(SETTINGS_SRC).toContain("app.string.settings_providers");
		expect(SETTINGS_SRC).toContain("app.string.settings_models");
		expect(SETTINGS_SRC).toContain("app.string.settings_usage");
		expect(SETTINGS_SRC).toContain("MuseModelsUsage({");

		expect(MODELS_USAGE_SRC).toContain("@ComponentV2");
		expect(MODELS_USAGE_SRC).toContain("disconnectedCard()");
		expect(MODELS_USAGE_SRC).toContain("this.onGoWorkbench()");
		expect(MODELS_USAGE_SRC).toContain("this.onGoConnect()");
		expect(MODELS_USAGE_SRC).toContain("InputType.Password");
		expect(MODELS_USAGE_SRC).toContain("CapsuleSegmentButtonV2({");
		expect(MODELS_USAGE_SRC).toContain("app.string.providers_refresh_catalog");
		expect(MODELS_USAGE_SRC).toContain("app.string.usage_range_7d");
		expect(MODELS_USAGE_SRC).toContain("app.string.usage_range_30d");
		expect(MODELS_USAGE_SRC).toContain("app.string.usage_range_all");
		expect(MODELS_USAGE_SRC).toContain("accessibility.isAnimationReduceEnabledSync()");
	});

	test("every Wave-15 string key exists in both base and en_US string.json with 1:1 parity", () => {
		const baseMap = new Map(BASE_STRINGS.string.map(s => [s.name, s.value]));
		const enMap = new Map(EN_STRINGS.string.map(s => [s.name, s.value]));
		const required = [
			"settings_cat_models_usage",
			"settings_providers",
			"settings_models",
			"settings_usage",
			"models_usage_disconnected_title",
			"models_usage_go_workbench",
			"models_usage_go_connect",
			"providers_refresh_catalog",
			"providers_badge_configured",
			"providers_badge_available",
			"models_role_default_title",
			"models_role_smol_title",
			"models_role_slow_title",
			"usage_range_7d",
			"usage_range_30d",
			"usage_range_all",
			"usage_kpi_tokens",
			"usage_kpi_cache",
			"usage_kpi_cost",
			"usage_section_models",
			"usage_section_quotas",
		];
		for (const key of required) {
			expect(baseMap.get(key), `missing base ${key}`).toBeTruthy();
			expect(enMap.get(key), `missing en_US ${key}`).toBeTruthy();
		}
		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseMap.keys()].filter(k => !enMap.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enMap.keys()].filter(k => !baseMap.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
