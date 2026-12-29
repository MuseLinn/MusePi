import { afterEach, describe, expect, it } from "bun:test";
import type { AuthStorage, UsageReport } from "@musepi/pi-ai";
import { UsageService } from "../../src/daemon/services/usage-service";
import {
	ERROR_BACKOFF_BASE_MS,
	LocalAgentQuotaStore,
	localQuotaToUsageReport,
	parseAntigravityQuotaOutput,
	parseClaudeRateLimitEvent,
	parseClaudeUsageResponse,
	parseCodexRateLimits,
	parseGrokUsagePayload,
	parseOpenCodeUsageOutput,
	QUOTA_TTL_MS,
	RATE_LIMIT_BACKOFF_MS,
	resetLocalQuotaLatches,
} from "../../src/local-agents/quota";

afterEach(() => {
	resetLocalQuotaLatches();
});

describe("local-agent quota parsers", () => {
	it("parses Claude get_usage windows, scoped models, and paid extra spend", () => {
		const parsed = parseClaudeUsageResponse({
			subscription_type: "max",
			rate_limits: {
				five_hour: { utilization: 42, resets_at: "2026-12-29T10:00:00Z" },
				seven_day: { utilization: 68, resets_at: "2027-01-04T00:00:00Z" },
				seven_day_opus: { utilization: 25, resets_at: "2027-01-04T00:00:00Z" },
				model_scoped: [{ display_name: "Sonnet 5", utilization: 10, resets_at: "2027-01-04T00:00:00Z" }],
				extra_usage: { is_enabled: true, used_credits: 1200, monthly_limit: 4000 },
			},
		});
		expect(parsed.status).toBe("ok");
		expect(parsed.planType).toBe("max");
		const windows = parsed.groups?.[0]?.windows ?? [];
		expect(windows.find(w => w.window === "5h" && !w.label)?.remainingFraction).toBeCloseTo(0.58, 4);
		expect(windows.find(w => w.window === "weekly" && !w.label)?.remainingFraction).toBeCloseTo(0.32, 4);
		expect(windows.find(w => w.label === "Opus")?.remainingFraction).toBeCloseTo(0.75, 4);
		expect(windows.find(w => w.label === "Sonnet 5")?.remainingFraction).toBeCloseTo(0.9, 4);
		expect(windows.find(w => w.label === "Monthly spend")?.remainingFraction).toBeCloseTo(0.7, 4);
	});

	it("marks Claude API-key accounts unsupported without throwing", () => {
		const parsed = parseClaudeUsageResponse({ rate_limits_available: false });
		expect(parsed).toEqual({ status: "unsupported", unsupportedReason: "api-key" });
	});

	it("parses live Claude rate_limit_event with unifiedWindows in 0..1 scale", () => {
		const windows = parseClaudeRateLimitEvent({
			unifiedWindows: {
				five_hour: { utilization: 0.35, resetsAt: 1_800_000_000 },
				seven_day: { utilization: 0.82, resetsAt: 1_800_500_000 },
			},
		});
		expect(windows).not.toBeNull();
		expect(windows?.find(w => w.window === "5h")?.remainingFraction).toBeCloseTo(0.65, 4);
		expect(windows?.find(w => w.window === "weekly")?.remainingFraction).toBeCloseTo(0.18, 4);
	});

	it("parses Codex rateLimits, sub-limit groups, and credits flag", () => {
		const parsed = parseCodexRateLimits({
			rateLimits: {
				limitId: "codex",
				planType: "pro",
				credits: { hasCredits: true, balance: "12.5" },
				primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1_800_000_000 },
				secondary: { usedPercent: 55, windowDurationMins: 10080, resetsAt: 1_800_600_000 },
			},
			rateLimitsByLimitId: {
				codex: {
					limitId: "codex",
					planType: "pro",
					credits: { hasCredits: true },
					primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1_800_000_000 },
					secondary: { usedPercent: 55, windowDurationMins: 10080, resetsAt: 1_800_600_000 },
				},
				codex_alt: {
					limitId: "codex_alt",
					limitName: "Spark",
					primary: { usedPercent: 90, windowDurationMins: 300, resetsAt: 1_800_000_000 },
				},
			},
		});
		expect(parsed?.status).toBe("ok");
		expect(parsed?.planType).toBe("pro");
		expect(parsed?.codexCredits).toBe(true);
		expect(parsed?.groups?.length).toBe(2);
		expect(parsed?.groups?.[0]?.windows[0]?.remainingFraction).toBeCloseTo(0.8, 4);
		expect(parsed?.groups?.[1]?.label).toBe("Spark");
	});

	it("flags Antigravity model-turn responses so older CLIs get latched", () => {
		const parsed = parseAntigravityQuotaOutput(JSON.stringify({ num_turns: 1, result: "hello" }));
		expect(parsed.status).toBe("unsupported");
		expect(parsed.unsupportedReason).toBe("version");
		expect(parsed.sawModelTurn).toBe(true);
	});

	it("parses Antigravity nested groups and OpenCode Go / Grok payloads", () => {
		const agy = parseAntigravityQuotaOutput(
			JSON.stringify({
				command: {
					data: {
						groups: [
							{
								name: "Gemini",
								buckets: [
									{ window: "5h", remaining_fraction: 0.7, reset_time: "2026-12-29T12:00:00Z" },
									{ window: "weekly", remaining_fraction: 0.4, reset_time: "2027-01-03T00:00:00Z" },
								],
							},
						],
					},
				},
			}),
		);
		expect(agy.status).toBe("ok");
		expect(agy.groups?.[0]?.label).toBe("Gemini");
		expect(agy.groups?.[0]?.windows[1]?.remainingFraction).toBeCloseTo(0.4, 4);

		const oc = parseOpenCodeUsageOutput({
			data: {
				go: {
					rolling: { percent: 15, resetsAt: "2026-12-29T12:00:00Z" },
					weekly: { percent: 45, resetsAt: "2027-01-03T00:00:00Z" },
					monthly: { percent: 30, resetsAt: "2027-01-20T00:00:00Z" },
				},
			},
		});
		expect(oc.status).toBe("ok");
		expect(oc.planType).toBe("Go");
		expect(oc.groups?.[0]?.windows.length).toBe(3);

		const grok = parseGrokUsagePayload(
			JSON.stringify({
				subscription_tier: "SuperGrok",
				config: {
					isUnifiedBillingUser: true,
					currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2027-01-04T00:00:00Z" },
				},
			}),
		);
		expect(grok.status).toBe("ok");
		expect(grok.planType).toBe("SuperGrok");
		expect(grok.groups?.[0]?.windows[0]?.remainingFraction).toBe(1);
	});
});

describe("LocalAgentQuotaStore resilience & live ingestion", () => {
	it("deduplicates in-flight reads, keeps last-good stale data on error, and backs off on 429", async () => {
		let clock = 1_000_000;
		let calls = 0;
		let mode: "ok" | "fail" | "rate-limit" = "ok";
		const store = new LocalAgentQuotaStore({
			now: () => clock,
			probe: async () => {
				calls += 1;
				await Bun.sleep(5);
				if (mode === "ok") {
					return {
						status: "ok",
						groups: [
							{
								label: null,
								description: null,
								windows: [
									{ window: "5h", remainingFraction: 0.6, resetAt: clock + 3_600_000, disabled: false },
								],
							},
						],
						source: "cli",
					};
				}
				return { status: "error", error: mode === "rate-limit" ? "rate-limited" : "probe-failed" };
			},
		});

		const [a, b] = await Promise.all([store.read("claude", "/bin/claude"), store.read("claude", "/bin/claude")]);
		expect(calls).toBe(1);
		expect(a.status).toBe("ok");
		expect(b.fetchedAt).toBe(a.fetchedAt);

		// Within TTL, cached result is served without respawning.
		clock += QUOTA_TTL_MS - 1_000;
		await store.read("claude", "/bin/claude");
		expect(calls).toBe(1);

		// After TTL, transient failure preserves last-good reading flagged stale.
		clock += 2_000;
		mode = "fail";
		const stale = await store.read("claude", "/bin/claude");
		expect(calls).toBe(2);
		expect(stale.status).toBe("ok");
		expect(stale.stale).toBe(true);
		expect(stale.staleError).toBe("probe-failed");
		expect(stale.groups[0]?.windows[0]?.remainingFraction).toBeCloseTo(0.6, 4);

		// Respects backoff window after error.
		clock += ERROR_BACKOFF_BASE_MS - 5_000;
		await store.read("claude", "/bin/claude");
		expect(calls).toBe(2);

		// Force refresh hits rate-limit and backs off for RATE_LIMIT_BACKOFF_MS.
		mode = "rate-limit";
		const rl = await store.read("claude", "/bin/claude", { refresh: true });
		expect(calls).toBe(3);
		expect(rl.staleError).toBe("rate-limited");
		clock += RATE_LIMIT_BACKOFF_MS - 1_000;
		await store.read("claude", "/bin/claude");
		expect(calls).toBe(3);
	});

	it("ingests live Claude and Codex events without spawning", () => {
		const store = new LocalAgentQuotaStore({
			now: () => 5_000,
			probe: async () => {
				throw new Error("should not spawn");
			},
		});
		expect(
			store.ingestClaudeLiveEvent("claude", {
				rateLimitType: "five_hour",
				utilization: 0.4,
				resetsAt: 1_800_000_000,
			}),
		).toBe(true);
		expect(store.peek("claude")?.source).toBe("live");
		expect(store.peek("claude")?.groups[0]?.windows[0]?.remainingFraction).toBeCloseTo(0.6, 4);

		expect(
			store.ingestCodexLiveEvent("codex@work", {
				rateLimits: {
					limitId: "codex",
					planType: "team",
					primary: { usedPercent: 75, windowDurationMins: 300, resetsAt: 1_800_000_000 },
				},
			}),
		).toBe(true);
		const report = localQuotaToUsageReport("codex@work", store.peek("codex@work")!, {
			engineId: "codex",
			engineName: "Codex",
			profileId: "work",
			profileName: "Work",
		});
		expect(report?.metadata?.source).toBe("local-cli");
		expect(report?.metadata?.profileName).toBe("Work");
		expect(report?.limits[0]?.amount.usedFraction).toBeCloseTo(0.75, 4);
	});
});

describe("UsageService merges builtin and local-cli reports cleanly", () => {
	it("tags builtin reports, appends local-cli reports, and survives local failure", async () => {
		const builtin: UsageReport = {
			provider: "claude",
			fetchedAt: 100,
			limits: [
				{
					id: "c-5h",
					label: "5-hour",
					scope: { provider: "claude", accountId: "acct-1" },
					amount: { unit: "percent", usedFraction: 0.2 },
					status: "ok",
				},
			],
			metadata: { accountId: "acct-1" },
		};
		const local: UsageReport = {
			provider: "claude",
			fetchedAt: 200,
			limits: [
				{
					id: "claude:0:5h:0",
					label: "5-hour",
					scope: { provider: "claude", windowId: "5h" },
					amount: { unit: "percent", usedFraction: 0.45 },
					status: "ok",
				},
			],
			metadata: { source: "local-cli", engineId: "claude", route: "claude", engineName: "Claude Code" },
		};
		const fakeStorage = {
			usageProviderFor: () => ({ id: "claude" }),
			getAll: () => ({}),
			listStoredCredentials: () => [],
			revalidateCredentials: async () => {},
			listDisabledCredentials: async () => [],
			fetchUsageReports: async () => [builtin],
		} as unknown as AuthStorage;

		const service = new UsageService({
			get: () => undefined,
			ensureRegistry: async () => ({ authStorage: fakeStorage }),
			localQuotaReports: async () => [local, local],
		});
		const res = await service.reports({});
		expect(res.reports.length).toBe(2);
		expect(res.reports[0]?.metadata?.source).toBe("builtin");
		expect(res.reports[1]?.metadata?.source).toBe("local-cli");

		const resilient = new UsageService({
			get: () => undefined,
			ensureRegistry: async () => ({ authStorage: fakeStorage }),
			localQuotaReports: async () => {
				throw new Error("cli crashed");
			},
		});
		const res2 = await resilient.reports({});
		expect(res2.reports.length).toBe(1);
		expect(res2.reports[0]?.metadata?.source).toBe("builtin");
	});

	it("excludes disabled MCP OAuth rows while keeping model disables and matching attributed opencode-go accounts", async () => {
		const opencodeReport: UsageReport = {
			provider: "opencode-go",
			fetchedAt: 300,
			limits: [
				{
					id: "rolling-5h",
					label: "5 Hour limit",
					scope: { provider: "opencode-go", accountId: "usr_123", orgId: "wrk_456", windowId: "5h", shared: true },
					amount: { unit: "percent", used: 0, usedFraction: 0, remainingFraction: 1 },
					status: "ok",
				},
			],
			metadata: {
				planType: "OpenCode Go",
				email: "user@example.test",
				accountId: "usr_123",
				orgId: "wrk_456",
				orgName: "Default",
			},
		};
		const fakeStorage = {
			usageProviderFor: (provider: string) => (provider === "opencode-go" ? { id: "opencode-go" } : undefined),
			getAll: () => ({
				"opencode-go": {
					type: "oauth",
					access: "oc-access",
					refresh: "oc-refresh",
					expires: Date.now() + 60_000,
					email: "user@example.test",
					accountId: "usr_123",
					orgId: "wrk_456",
					orgName: "Default",
				},
			}),
			listStoredCredentials: () => [],
			revalidateCredentials: async () => {},
			listDisabledCredentials: async () => [
				{
					id: 10,
					provider: "mcp_oauth:profile:default:https://mcp.notion.com/mcp",
					type: "oauth" as const,
					cause: 'oauth refresh failed: MCP OAuth refresh failed: 400 {"error":"invalid_grant"}',
				},
				{
					id: 11,
					provider: "anthropic",
					type: "oauth" as const,
					email: "dead@example.test",
					cause: "oauth refresh failed: Refresh token expired",
				},
			],
			fetchUsageReports: async () => [opencodeReport],
		} as unknown as AuthStorage;

		const service = new UsageService({
			get: () => undefined,
			ensureRegistry: async () => ({ authStorage: fakeStorage }),
		});
		const res = await service.reports({});
		expect(res.unreportedAccounts).toEqual([]);
		expect(res.disabledCredentials.map(entry => entry.provider)).toEqual(["anthropic"]);
	});
});
