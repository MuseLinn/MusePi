import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import UsageSettingsPage, {
	backendRangeFor,
	buildTrendSeries,
	cacheHitRatePct,
	ledgerParamsFor,
} from "../src/plugins/ui-settings-usage/page";

/**
 * Usage page: skeleton extensions (previousOverall / byBot / botSeries) are
 * optional backend fields — present here to pin the wiring, absent in the
 * production payload today, where those surfaces must simply not render.
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return container;
}

const DAY = 86400000;
const today = (() => {
	const d = new Date();
	d.setHours(0, 0, 0, 0);
	return d.getTime();
})();

function dashboard(withBotExtension: boolean) {
	const overall = {
		totalRequests: 50,
		successfulRequests: 48,
		failedRequests: 2,
		errorRate: 0.04,
		totalInputTokens: 600,
		totalOutputTokens: 400,
		totalCacheReadTokens: 200,
		totalCacheWriteTokens: 100,
		cacheRate: 0.25,
		cacheSavings: 0,
		totalCost: 1.25,
		totalPremiumRequests: 0,
		avgDuration: 900,
		avgTtft: 120,
		avgTokensPerSecond: 42,
		firstTimestamp: today - 6 * DAY,
		lastTimestamp: today,
	};
	const models = Array.from({ length: 9 }, (_, i) => ({
		...overall,
		model: `model-${i}`,
		provider: "mock",
		totalRequests: 10 - i,
	}));
	return {
		overall,
		byModel: models,
		byFolder: [],
		byAgentType: [],
		timeSeries: Array.from({ length: 7 }, (_, i) => ({
			timestamp: today - (6 - i) * DAY,
			requests: 5,
			errors: 0,
			tokens: 100 * (i + 1),
			cost: 0.1,
		})),
		modelSeries: models.flatMap((m, i) =>
			[0, 1].map(j => ({
				timestamp: today - j * DAY,
				model: m.model,
				provider: "mock",
				requests: 2,
				tokens: (10 - i) * 10,
			})),
		),
		modelPerformanceSeries: [],
		costSeries: [],
		sessionCount: 3,
		...(withBotExtension
			? {
					previousOverall: {
						...overall,
						totalInputTokens: 400,
						totalOutputTokens: 300,
						totalCacheReadTokens: 200,
						totalCacheWriteTokens: 100,
					},
					byBot: [
						{
							...overall,
							botId: "hagen",
							name: "Hagen",
							totalRequests: 30,
						},
					],
					botSeries: [0, 1].map(j => ({ timestamp: today - j * DAY, botId: "hagen", requests: 5, tokens: 300 })),
				}
			: {}),
	};
}

const LEDGER_OWNERS = [
	{
		key: "hagen",
		ownerKind: "bot",
		input: 600,
		cacheRead: 200,
		cacheWrite: 100,
		output: 400,
		calls: 30,
		total: 1300,
		buckets: [
			{ start: today - DAY, calls: 5, total: 300 },
			{ start: today, calls: 5, total: 300 },
		],
	},
	{
		key: "room-1",
		ownerKind: "room",
		input: 999,
		cacheRead: 0,
		cacheWrite: 0,
		output: 1,
		calls: 2,
		total: 1000,
		buckets: [],
	},
];

function rpcFor(withBotExtension: boolean, ledgerMode: "ok" | "fail" | "empty" = withBotExtension ? "ok" : "fail") {
	return {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			if (method === "stats.sync") return {};
			if (method === "stats.dashboard") {
				return params.range === "1y"
					? { ...dashboard(false), timeSeries: [], modelSeries: [] }
					: dashboard(withBotExtension);
			}
			if (method === "usage.overview" || method === "usage.byOwner") {
				if (ledgerMode === "fail") throw new Error("ledger down");
				if (method === "usage.overview") {
					return { previous: ledgerMode === "empty" ? 0 : 1000, buckets: [], total: {} };
				}
				return { owners: ledgerMode === "empty" ? [] : LEDGER_OWNERS };
			}
			if (method === "bot.list") return [{ id: "hagen", name: "Hagen" }];
			if (method === "usage.reports") {
				return {
					reports: [
						{
							provider: "opencode-go",
							fetchedAt: Date.now(),
							limits: [
								{
									id: "5h",
									label: "5 Hour",
									scope: { provider: "opencode-go" },
									window: { id: "5h", label: "5 Hour", resetsAt: Date.now() + 2 * 3600000 },
									amount: { used: 40, limit: 100, unit: "percent" },
									status: "ok",
								},
							],
						},
					],
					unreportedAccounts: [],
					disabledCredentials: [],
					reloginDeadlines: [],
					activeAccount: null,
				};
			}
			return null;
		},
		addEventListener: () => () => {},
	} as never;
}

describe("usage pure helpers", () => {
	it("maps UI ranges onto backend trailing windows", () => {
		expect(backendRangeFor("24h")).toBe("24h");
		expect(backendRangeFor("7d")).toBe("7d");
		expect(backendRangeFor("12w")).toBe("90d");
		expect(backendRangeFor("12m")).toBe("1y");
	});

	it("computes cache hit rate over prompt input", () => {
		expect(cacheHitRatePct({ totalInputTokens: 600, totalCacheReadTokens: 200 } as never)).toBe(25);
		expect(cacheHitRatePct({ totalInputTokens: 0, totalCacheReadTokens: 0 } as never)).toBeNull();
		expect(cacheHitRatePct(null)).toBeNull();
	});

	it("folds series beyond the top 7 into one aggregated rest", () => {
		const points = Array.from({ length: 9 }, (_, i) => ({
			timestamp: 1,
			key: `k${i}`,
			tokens: (9 - i) * 10,
		}));
		const series = buildTrendSeries(points, [1], 7, "Other");
		expect(series).toHaveLength(8);
		expect(series[7]?.key).toBe("__other");
		expect(series[7]?.data).toEqual([(2 + 1) * 10]);
	});
});

describe("UsageSettingsPage", () => {
	it("renders quota cards, overview metrics with previous delta, and bot leaderboard when the backend supplies them", async () => {
		const container = await mount(<UsageSettingsPage rpc={rpcFor(true)} />);
		await flush(12);
		const text = container.textContent ?? "";
		// Quota pool card + countdown.
		expect(text).toContain("opencode-go");
		expect(text).toContain("5 Hour");
		// Overview: tweened total cell, cache hit 25%, delta arrow vs previous (1300 vs 1000 = +30%).
		expect(text).toContain("25%");
		expect(text).toContain("30%");
		// Bot leaderboard (skeleton field present).
		expect(text).toContain("Hagen");
		expect(container.querySelector("[data-usage-bot-row='hagen']")).toBeTruthy();
	});

	it("maps preset and custom ranges onto ledger params", () => {
		expect(ledgerParamsFor("7d")).toEqual({ range: "7d" });
		expect(ledgerParamsFor("12w")).toEqual({ range: "12w" });
		expect(ledgerParamsFor("custom", { from: "2026-01-01", to: "2026-01-31" })).toEqual({
			from: "2026-01-01",
			to: "2026-01-31",
		});
		expect(ledgerParamsFor("custom", null)).toEqual({ range: "30d" });
	});

	it("wires ledger endpoints into the bot leaderboard, trend and delta (#W206)", async () => {
		// Dashboard payload WITHOUT the skeleton extension: everything bot-side
		// must come from usage.overview/byOwner + bot.list enrichment.
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false, "ok")} />);
		await flush(12);
		expect(container.querySelector("[data-usage-bot-row='hagen']")).toBeTruthy();
		expect(container.textContent).toContain("Hagen");
		// Delta vs ledger previous (1300 current vs 1000 previous = +30%).
		expect(container.textContent).toContain("30%");
		// By-bot trend: switching the dimension shows the chart, not the pending note.
		const byBotTab = [...container.querySelectorAll("button")].find(
			button => button.textContent?.trim() === "By bot",
		);
		expect(byBotTab).toBeTruthy();
		await act(async () => byBotTab?.click());
		await flush(8);
		expect(container.querySelector(".gui-usage-trend-pending") === null).toBe(true);
	});

	it("falls back to dashboard-only faces when the ledger endpoints fail", async () => {
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false, "fail")} />);
		await flush(12);
		expect(container.querySelector("[data-usage-bot-row]") === null).toBe(true);
		expect(container.querySelector("[data-usage-model-row]")).toBeTruthy();
		expect(container.textContent).toContain("opencode-go");
	});

	it("hides bot faces when the ledger is empty", async () => {
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false, "empty")} />);
		await flush(12);
		expect(container.querySelector("[data-usage-bot-row]") === null).toBe(true);
		expect(container.querySelector("[data-usage-model-row]")).toBeTruthy();
		expect(container.textContent).not.toContain("30%");
	});

	it("hides bot-dimension surfaces while the backend extension is absent, without breaking the page", async () => {
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false)} />);
		await flush(12);
		expect(container.querySelector("[data-usage-bot-row]")).toBeNull();
		// Model trend + leaderboard still render from the live shape.
		expect(container.querySelector("[data-usage-model-row]")).toBeTruthy();
		expect(container.textContent).toContain("25%");
	});
});
