import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import UsageSettingsPage, {
	backendRangeFor,
	buildTrendSeries,
	cacheHitRatePct,
	dayKeyOfLocal,
	defaultCustomSpan,
	isValidCustomSpan,
	ledgerParamsFor,
	mapLedgerToBotExtension,
	restoreCustomSpan,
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

function addDaysKey(key: string, delta: number): string {
	const [y, m, d] = key.split("-").map(Number);
	const date = new Date(y!, (m ?? 1) - 1, (d ?? 1) + delta);
	const pad = (n: number): string => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function pickCalendarDays(firstKey: string, secondKey: string): Promise<void> {
	const dayButton = (key: string): HTMLButtonElement | undefined =>
		document.querySelector<HTMLButtonElement>(`[data-day-key="${key}"]`);
	await act(async () => dayButton(firstKey)?.click());
	await flush(4);
	await act(async () => dayButton(secondKey)?.click());
	await flush(10);
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
	return [...container.querySelectorAll<HTMLButtonElement>("button")].find(button =>
		button.textContent?.trim().includes(text),
	);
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

type RpcCall = { method: string; params: Record<string, unknown> };

function rpcFor(
	withBotExtension: boolean,
	ledgerMode: "ok" | "fail" | "empty" = withBotExtension ? "ok" : "fail",
	calls?: RpcCall[],
) {
	return {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls?.push({ method, params });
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
			if (method === "usage.modelDetail") {
				return {
					model: params.model,
					total: { input: 500, cacheRead: 50, cacheWrite: 10, output: 200, calls: 9, total: 760 },
					buckets: [
						{
							start: today - DAY,
							key: "2026-01-14",
							input: 200,
							cacheRead: 20,
							cacheWrite: 5,
							output: 80,
							calls: 4,
							total: 305,
						},
						{
							start: today,
							key: "2026-01-15",
							input: 300,
							cacheRead: 30,
							cacheWrite: 5,
							output: 120,
							calls: 5,
							total: 455,
						},
					],
					owners: [
						{
							key: "hagen",
							ownerKind: "bot",
							input: 500,
							cacheRead: 50,
							cacheWrite: 10,
							output: 200,
							calls: 9,
							total: 760,
							buckets: [],
						},
					],
				};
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

	it("labels ledger owners missing from the roster as deleted bots (#W258 G3)", () => {
		const owner = (key: string) => ({
			key,
			ownerKind: "bot",
			input: 1,
			cacheRead: 0,
			cacheWrite: 0,
			output: 1,
			calls: 1,
			total: 2,
			buckets: [],
		});
		const byOwner = { owners: [owner("hagen"), owner("gone-12345678")] };
		const known = mapLedgerToBotExtension(null, byOwner, new Map([["hagen", "Hagen"]]));
		expect(known.byBot?.find(row => row.botId === "hagen")?.name).toBe("Hagen");
		const orphanName = known.byBot?.find(row => row.botId === "gone-12345678")?.name ?? "";
		// Deleted-bot label + short id, never the bare id posing as a live bot.
		expect(orphanName).not.toBe("gone-12345678");
		expect(orphanName).toContain("gone-123");
		// Roster load failed: keep the bare id rather than mislabel everyone.
		const unknown = mapLedgerToBotExtension(null, byOwner, new Map(), false);
		expect(unknown.byBot?.find(row => row.botId === "gone-12345678")?.name).toBe("gone-12345678");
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
		expect(container.querySelector('[data-quota-provider="opencode-go"]') !== null).toBe(true);
		expect(text).toContain("Opencode Go");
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
		// No silent fallback window: an absent or reversed span is refused
		// here, so the backend never receives a span it would swap silently.
		expect(() => ledgerParamsFor("custom", null)).toThrow(/custom range/);
		expect(() => ledgerParamsFor("custom", { from: "2026-01-31", to: "2026-01-01" })).toThrow(/from <= to/);
		expect(() => ledgerParamsFor("custom", { from: "2026-1-1", to: "2026-01-31" })).toThrow(/YYYY-MM-DD/);
		// An unknown range is an explicit error on both mapping surfaces.
		expect(() => ledgerParamsFor("13x" as never)).toThrow(/unknown usage range "13x"/);
		expect(() => backendRangeFor("13x" as never)).toThrow(/unknown usage range "13x"/);
	});

	it("validates custom spans and seeds the trailing 30 days", () => {
		expect(isValidCustomSpan({ from: "2026-01-01", to: "2026-01-01" })).toBe(true);
		expect(isValidCustomSpan({ from: "2026-01-02", to: "2026-01-01" })).toBe(false);
		expect(isValidCustomSpan({ from: "", to: "2026-01-01" })).toBe(false);
		expect(isValidCustomSpan(null)).toBe(false);
		expect(isValidCustomSpan(undefined)).toBe(false);
		expect(dayKeyOfLocal(new Date(2026, 11, 5))).toBe("2026-12-05");
		expect(defaultCustomSpan(new Date(2026, 0, 31))).toEqual({ from: "2026-01-02", to: "2026-01-31" });
	});

	it("restores a persisted custom span with clamp/stale rules (#W314)", () => {
		const now = new Date(2026, 0, 31);
		const key = (daysAgo: number) => dayKeyOfLocal(new Date(now.getTime() - daysAgo * 86400000));
		// Valid recent span restores verbatim.
		expect(restoreCustomSpan(JSON.stringify({ from: key(10), to: key(3) }), now)).toEqual({
			from: key(10),
			to: key(3),
		});
		// Future `to` clamps to today (the calendar's own cap).
		expect(restoreCustomSpan(JSON.stringify({ from: key(5), to: key(-30) }), now)).toEqual({
			from: key(5),
			to: key(0),
		});
		// Entirely future / stale (>370d old `to`) / malformed: no restore.
		expect(restoreCustomSpan(JSON.stringify({ from: key(-10), to: key(-1) }), now)).toBeNull();
		expect(restoreCustomSpan(JSON.stringify({ from: key(400), to: key(371) }), now)).toBeNull();
		expect(restoreCustomSpan(JSON.stringify({ from: key(3), to: key(10) }), now)).toBeNull();
		expect(restoreCustomSpan("not json", now)).toBeNull();
		expect(restoreCustomSpan(null, now)).toBeNull();
		expect(restoreCustomSpan(JSON.stringify({ from: 1, to: key(0) }), now)).toBeNull();
	});

	it("restores the persisted custom range on revisit and writes picked spans (#W314)", async () => {
		const RANGE_KEY = "musepi-gui-usage-range";
		const SPAN_KEY = "musepi-gui-usage-range-custom";
		const from = dayKeyOfLocal(new Date(Date.now() - 10 * 86400000));
		const to = dayKeyOfLocal(new Date(Date.now() - 3 * 86400000));
		try {
			localStorage.setItem(RANGE_KEY, "custom");
			localStorage.setItem(SPAN_KEY, JSON.stringify({ from, to }));
			const calls: RpcCall[] = [];
			const container = await mount(<UsageSettingsPage rpc={rpcFor(false, "ok", calls)} />);
			await flush(12);
			const ledgerOverviews = () => calls.filter(call => call.method === "usage.overview");
			expect(ledgerOverviews().at(-1)?.params).toEqual({ from, to });
			// Picking a new span overwrites the persisted value.
			const triggers = [...container.querySelectorAll<HTMLButtonElement>(".gui-usage-cal-trigger")];
			await act(async () => triggers[0]!.click());
			await flush(6);
			const firstKey = dayKeyOfLocal(new Date(Date.now() - 5 * 86400000));
			const secondKey = dayKeyOfLocal(new Date(Date.now() - 1 * 86400000));
			await pickCalendarDays(firstKey, secondKey);
			expect(JSON.parse(localStorage.getItem(SPAN_KEY) ?? "{}")).toEqual({ from: firstKey, to: secondKey });
			expect(ledgerOverviews().at(-1)?.params).toEqual({ from: firstKey, to: secondKey });
		} finally {
			localStorage.removeItem(RANGE_KEY);
			localStorage.removeItem(SPAN_KEY);
		}
	});

	it("falls back to the 7d preset when the stored custom span is stale (#W314)", async () => {
		const RANGE_KEY = "musepi-gui-usage-range";
		const SPAN_KEY = "musepi-gui-usage-range-custom";
		try {
			localStorage.setItem(RANGE_KEY, "custom");
			localStorage.setItem(
				SPAN_KEY,
				JSON.stringify({
					from: dayKeyOfLocal(new Date(Date.now() - 400 * 86400000)),
					to: dayKeyOfLocal(new Date(Date.now() - 371 * 86400000)),
				}),
			);
			const calls: RpcCall[] = [];
			await mount(<UsageSettingsPage rpc={rpcFor(false, "ok", calls)} />);
			await flush(12);
			const ledgerOverviews = calls.filter(call => call.method === "usage.overview");
			expect(ledgerOverviews.at(-1)?.params).toEqual({ range: "7d" });
		} finally {
			localStorage.removeItem(RANGE_KEY);
			localStorage.removeItem(SPAN_KEY);
		}
	});

	it("wires ledger endpoints into the bot leaderboard, trend and delta (#W206)", async () => {
		// Dashboard payload WITHOUT the skeleton extension: everything bot-side
		// must come from usage.overview/byOwner + bot.list enrichment.
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false, "ok")} />);
		await flush(12);
		expect(container.querySelector("[data-usage-bot-row='hagen']")).toBeTruthy();
		expect(container.textContent).toContain("Hagen");
		// The ledger has no cost dimension: the bot row shows requests and
		// tokens only — never a fabricated $0.0000. Model rows keep cost.
		const botRowText = container.querySelector("[data-usage-bot-row='hagen']")?.textContent ?? "";
		expect(botRowText).not.toContain("$");
		expect(container.textContent).toContain("$1.25");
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

	it("enables the custom span, refuses a reversed one, and restores trailing presets", async () => {
		const calls: RpcCall[] = [];
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false, "ok", calls)} />);
		await flush(12);
		const ledgerOverviews = () => calls.filter(call => call.method === "usage.overview");
		expect(ledgerOverviews().at(-1)?.params).toEqual({ range: "7d" });

		// The calendar picker mounts only in Custom mode (HeightMorph expand);
		// preset ranges have no triggers at all.
		let triggers = [...container.querySelectorAll<HTMLButtonElement>(".gui-usage-cal-trigger")];
		expect(triggers).toHaveLength(0);
		expect(container.querySelector('input[type="date"]') === null).toBe(true);

		await act(async () => buttonByText(container, "Custom")?.click());
		await flush(12);
		const expectedDefault = defaultCustomSpan();
		triggers = [...container.querySelectorAll<HTMLButtonElement>(".gui-usage-cal-trigger")];
		expect(triggers).toHaveLength(2);
		expect(triggers[0]!.disabled).toBe(false);
		expect(ledgerOverviews().at(-1)?.params).toEqual({ from: expectedDefault.from, to: expectedDefault.to });

		// Open the calendar: dual months render, future days are disabled.
		await act(async () => triggers[0]!.click());
		await flush(10);
		expect(document.querySelectorAll(".gui-usage-cal-month")).toHaveLength(2);
		expect(document.querySelector<HTMLButtonElement>(`[data-day-key="${expectedDefault.to}"]`)?.disabled).toBe(false);
		const tomorrow = addDaysKey(expectedDefault.to, 1);
		if (tomorrow.slice(0, 7) === expectedDefault.to.slice(0, 7)) {
			expect(document.querySelector<HTMLButtonElement>(`[data-day-key="${tomorrow}"]`)?.disabled).toBe(true);
		} else {
			// On the last day of a month, the next month is capped out of view so no
			// fully-future month is stranded, and the next-month nav button stays disabled.
			expect(document.querySelector<HTMLButtonElement>(`[data-day-key="${tomorrow}"]`) === null).toBe(true);
			const navBtns = [...document.querySelectorAll<HTMLButtonElement>(".gui-usage-cal-nav .gui-usage-cal-navbtn")];
			expect(navBtns.at(-1)?.disabled).toBe(true);
		}

		// A forward pair goes through verbatim.
		const firstKey = addDaysKey(expectedDefault.from, 2);
		const secondKey = addDaysKey(expectedDefault.from, 5);
		await pickCalendarDays(firstKey, secondKey);
		expect(ledgerOverviews().at(-1)?.params).toEqual({ from: firstKey, to: secondKey });

		// A reversed click order swaps into a valid span — a reversed range
		// can never be produced, so it never reaches the ledger.
		await act(async () => triggers[0]!.click());
		await flush(10);
		await pickCalendarDays(secondKey, firstKey);
		expect(ledgerOverviews().at(-1)?.params).toEqual({ from: firstKey, to: secondKey });
		expect(ledgerOverviews().some(call => call.params.from === secondKey && call.params.to === firstKey)).toBe(false);

		// Back to a preset: trailing window again, picker unmounted.
		await act(async () => buttonByText(container, "7d")?.click());
		await flush(30);
		expect(ledgerOverviews().at(-1)?.params).toEqual({ range: "7d" });
		expect(container.querySelectorAll(".gui-usage-cal-trigger")).toHaveLength(0);
	});

	it("falls back to dashboard-only faces when the ledger endpoints fail", async () => {
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false, "fail")} />);
		await flush(12);
		expect(container.querySelector("[data-usage-bot-row]") === null).toBe(true);
		expect(container.querySelector("[data-usage-model-row]")).toBeTruthy();
		expect(container.querySelector('[data-quota-provider="opencode-go"]') !== null).toBe(true);
		expect(container.textContent).toContain("Opencode Go");
	});

	it("hides bot faces when the ledger is empty", async () => {
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false, "empty")} />);
		await flush(12);
		expect(container.querySelector("[data-usage-bot-row]") === null).toBe(true);
		expect(container.querySelector("[data-usage-model-row]")).toBeTruthy();
		expect(container.textContent).not.toContain("30%");
	});

	it("drills into a model from its leaderboard row and back, keeping range state (#W296)", async () => {
		const calls: RpcCall[] = [];
		const container = await mount(<UsageSettingsPage rpc={rpcFor(true, "ok", calls)} />);
		await flush(12);
		const row = container.querySelector<HTMLElement>("[data-usage-model-row]");
		expect(row).toBeTruthy();
		await act(async () => row?.click());
		await flush(12);
		const detail = container.querySelector("[data-usage-model-detail]");
		expect(detail?.querySelector("[data-usage-detail-table]")).toBeTruthy();
		expect(detail?.querySelector("[data-usage-detail-owner='hagen']")).toBeTruthy();
		expect(calls.some(call => call.method === "usage.modelDetail")).toBe(true);
		const detailCall = calls.find(call => call.method === "usage.modelDetail");
		expect(detailCall?.params.model).toBe("mock/model-0");
		// Home hero is replaced while drilling; back restores it.
		expect(container.querySelector(".gui-usage-hero") === null).toBe(true);
		const back = [...detail!.querySelectorAll<HTMLButtonElement>("button")].find(button =>
			button.getAttribute("aria-label")?.includes("Back"),
		);
		await act(async () => back?.click());
		await flush(12);
		expect(container.querySelector("[data-usage-model-detail]") === null).toBe(true);
		expect(container.querySelector(".gui-usage-hero")).toBeTruthy();
	});

	it("hides bot-dimension surfaces while the backend extension is absent, without breaking the page", async () => {
		const container = await mount(<UsageSettingsPage rpc={rpcFor(false)} />);
		await flush(12);
		expect(container.querySelector("[data-usage-bot-row]") === null).toBe(true);
		// Model trend + leaderboard still render from the live shape.
		expect(container.querySelector("[data-usage-model-row]")).toBeTruthy();
		expect(container.textContent).toContain("25%");
	});

	it("renders model, bot, and project boards with cache-inclusive totals, billable toggle, and read-only project rows", async () => {
		const folderDashboard = {
			...dashboard(true),
			byModel: [
				{
					...dashboard(false).overall,
					model: "deepseek-v4.1-flash-free",
					provider: "opencode-zen",
					totalRequests: 1,
					totalInputTokens: 0,
					totalOutputTokens: 0,
					totalCacheReadTokens: 12000,
					totalCacheWriteTokens: 0,
					totalCost: 0,
					avgDuration: 1548,
				},
				{
					...dashboard(false).overall,
					model: "muse-ember-1.1",
					provider: "opencode-go",
					totalRequests: 4,
					totalInputTokens: 4000,
					totalOutputTokens: 2000,
					totalCacheReadTokens: 2000,
					totalCacheWriteTokens: 0,
					totalCost: 0.037,
					avgDuration: 4453,
				},
			],
			byFolder: [
				{
					...dashboard(false).overall,
					folder: "--D-Projects-demo--",
					totalRequests: 5,
					totalInputTokens: 4000,
					totalOutputTokens: 2000,
					totalCacheReadTokens: 14000,
					totalCacheWriteTokens: 0,
					totalCost: 0.037,
				},
			],
		};
		const boardRpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				if (method === "stats.sync") return {};
				if (method === "stats.dashboard") return folderDashboard;
				if (method === "usage.overview") return { previous: 1000, buckets: [], total: {} };
				if (method === "usage.byOwner") return { owners: LEDGER_OWNERS };
				if (method === "bot.list") {
					return [{ id: "hagen", name: "Hagen", avatar: "pet/sphere", color: "#7c3aed" }];
				}
				if (method === "usage.reports") {
					return {
						reports: [],
						unreportedAccounts: [],
						disabledCredentials: [],
						reloginDeadlines: [],
						activeAccount: null,
					};
				}
				return params ? null : null;
			},
			addEventListener: () => () => {},
		} as never;

		const container = await mount(<UsageSettingsPage rpc={boardRpc} />);
		await flush(12);
		const boards = [...container.querySelectorAll<HTMLElement>(".gui-usage-board.gui-usage-panel")];
		expect(boards.length).toBe(3);

		// In Total mode, cache-only model counts 12.0K instead of 0.
		const cacheModelRow = container.querySelector<HTMLElement>('[data-usage-model-row="deepseek-v4.1-flash-free"]');
		expect(cacheModelRow !== null).toBe(true);
		expect(cacheModelRow?.querySelector(".gui-usage-rank-val")?.textContent).toBe("12.0K");
		expect(cacheModelRow?.querySelector(".gui-usage-rank-pct")?.textContent).toBe("60%");

		// Bot row uses honest non-cost facts inside its grouped board.
		const botRow = container.querySelector<HTMLElement>('[data-usage-bot-row="hagen"]');
		expect(botRow !== null).toBe(true);
		expect(botRow?.textContent ?? "").not.toContain("$");
		expect(botRow?.querySelector(".gui-usage-rank-pct")?.textContent).toBe("100%");

		// Project board renders a share bar and remains read-only (no button role).
		const projectBoard = boards[2];
		const projectRows = [...(projectBoard?.querySelectorAll<HTMLElement>(".gui-usage-rank-row") ?? [])];
		expect(projectRows.length).toBe(1);
		expect(projectRows[0]?.getAttribute("role") === null).toBe(true);
		expect(projectRows[0]?.querySelectorAll(".gui-usage-rank-bar").length).toBe(1);
		expect(projectRows[0]?.querySelector(".gui-usage-rank-val")?.textContent).toBe("20.0K");

		// Switching to Billable mode drops cacheRead tokens on the model row (12.0K -> 0).
		const billableBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
			button => button.textContent?.trim() === "Billable" || button.textContent?.trim() === "计费",
		);
		expect(billableBtn !== undefined).toBe(true);
		await act(async () => billableBtn?.click());
		await flush(8);
		const cacheModelAfter = container.querySelector<HTMLElement>('[data-usage-model-row="deepseek-v4.1-flash-free"]');
		expect(cacheModelAfter?.querySelector(".gui-usage-rank-val")?.textContent).toBe("0");
		localStorage.removeItem("musepi-gui-usage-metric-mode");
	});
});
