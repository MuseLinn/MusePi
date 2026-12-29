/**
 * Settings usage statistics page at the 840px settings content width.
 * Run with `--height 2100`: the page is ~1834px tall, and the default 1100px
 * probe viewport clips the element screenshot at the fold (the region below
 * paints as empty page background, which reads as a black band).
 * Pins the refactored shape: shared Segmented range switch (not a hand-rolled
 * button pair), a hero strip with the range token total + daily bars, glass
 * summary/panel faces (inset edge, never a flat border), the token
 * composition bar, and per-model share bars.
 */
import type { RpcClient } from "@musepi/client-core";
import UsageSettingsPage from "../../src/plugins/ui-settings-usage/page";
import { countAll, type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

const DAY = 86_400_000;
const today = (() => {
	const d = new Date();
	d.setHours(12, 0, 0, 0);
	return d.getTime();
})();

const overall = {
	totalRequests: 120,
	successfulRequests: 118,
	failedRequests: 2,
	errorRate: 0.017,
	totalInputTokens: 900_000,
	totalOutputTokens: 300_000,
	totalCacheReadTokens: 30_000,
	totalCacheWriteTokens: 4_567,
	totalCost: 12.345,
	avgDuration: 4200,
	avgTtft: 800,
	avgTokensPerSecond: 42,
	firstTimestamp: today - 6 * DAY,
	lastTimestamp: today,
};

const series = Array.from({ length: 7 }, (_, i) => ({
	timestamp: today - (6 - i) * DAY,
	requests: 10 + i * 3,
	errors: i === 3 ? 1 : 0,
	tokens: 40_000 + i * 25_000,
	cost: 1,
}));

const dashboard = {
	overall,
	byModel: [
		{
			model: "deepseek-v4",
			provider: "DeepSeek",
			...overall,
			totalRequests: 90,
			totalInputTokens: 700_000,
			totalOutputTokens: 200_000,
			totalCost: 9,
		},
		{
			model: "magpie-1",
			provider: "Magpie",
			...overall,
			totalRequests: 30,
			totalInputTokens: 200_000,
			totalOutputTokens: 100_000,
			totalCost: 3.3,
		},
	],
	byFolder: [{ folder: "/tmp/demo", ...overall, totalRequests: 120 }],
	byAgentType: [
		{
			agentType: "main",
			totalRequests: 120,
			totalInputTokens: 900_000,
			totalOutputTokens: 300_000,
			totalCacheReadTokens: 30_000,
			totalCacheWriteTokens: 4_567,
			totalCost: 12.345,
		},
	],
	timeSeries: series,
	modelSeries: series.map(p => ({
		timestamp: p.timestamp,
		model: "deepseek-v4",
		provider: "DeepSeek",
		requests: p.requests,
		tokens: p.tokens,
	})),
	sessionCount: 9,
};

const usageRpc = {
	request: async (method: string, params?: { range?: string }) => {
		if (method === "stats.sync") return {};
		if (method === "stats.dashboard") return params?.range === "1y" ? { ...dashboard, timeSeries: series } : dashboard;
		throw new Error(`unexpected ${method}`);
	},
} as unknown as RpcClient;

/** #W206 ledger wiring: dashboard WITHOUT the skeleton extension — the
 *  per-bot faces and the previous-span delta must arrive via
 *  usage.overview + usage.byOwner (+ bot.list name enrichment). */
const ledgerDayStart = (daysAgo: number): number => {
	const d = new Date(today - daysAgo * DAY);
	return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
};
const ledgerRpc = {
	request: async (method: string, params?: { range?: string }) => {
		if (method === "stats.sync") return {};
		if (method === "stats.dashboard") return params?.range === "1y" ? { ...dashboard, timeSeries: series } : dashboard;
		if (method === "usage.overview") {
			return {
				range: { id: "7d", unit: "day", count: 7, stride: 1 },
				buckets: [],
				total: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0, total: 0 },
				// +30% vs the dashboard overall total (1,234,567 tokens).
				previous: 949668,
			};
		}
		if (method === "usage.byOwner") {
			return {
				range: { id: "7d", unit: "day", count: 7, stride: 1 },
				owners: [
					{
						key: "hagen",
						ownerKind: "bot",
						input: 700_000,
						cacheRead: 20_000,
						cacheWrite: 4_567,
						output: 280_000,
						calls: 90,
						total: 1_004_567,
						buckets: Array.from({ length: 7 }, (_, i) => ({
							start: ledgerDayStart(6 - i),
							calls: 10,
							total: 100_000,
						})),
					},
					{
						key: "room-1",
						ownerKind: "room",
						input: 50_000,
						cacheRead: 0,
						cacheWrite: 0,
						output: 5_000,
						calls: 3,
						total: 55_000,
						buckets: [],
					},
				],
			};
		}
		if (method === "bot.list") return [{ id: "hagen", name: "Hagen" }];
		if (method === "usage.modelDetail") {
			return {
				range: { id: "7d", unit: "day", count: 7, stride: 1 },
				model: "DeepSeek/deepseek-v4",
				total: { input: 700_000, cacheRead: 20_000, cacheWrite: 4_567, output: 200_000, calls: 90, total: 924_567 },
				buckets: Array.from({ length: 7 }, (_, i) => ({
					start: ledgerDayStart(6 - i),
					key: new Date(ledgerDayStart(6 - i)).toISOString().slice(0, 10),
					input: 80_000 + i * 5_000,
					cacheRead: 2_000,
					cacheWrite: 500,
					output: 25_000,
					calls: 12,
					total: 107_500 + i * 5_000,
				})),
				owners: [
					{
						key: "hagen",
						ownerKind: "bot",
						input: 500_000,
						cacheRead: 15_000,
						cacheWrite: 3_000,
						output: 140_000,
						calls: 60,
						total: 658_000,
						buckets: [],
					},
					{
						key: "workbench",
						ownerKind: "workbench",
						input: 200_000,
						cacheRead: 5_000,
						cacheWrite: 1_567,
						output: 60_000,
						calls: 30,
						total: 266_567,
						buckets: [],
					},
				],
			};
		}
		if (method === "usage.reports") return { reports: [], unreportedAccounts: [], disabledCredentials: [], reloginDeadlines: [] };
		throw new Error(`unexpected ${method}`);
	},
} as unknown as RpcClient;

export default {
	"settings-usage": {
		capture: ".gui-usage-page",
		async render(root) {
			await mount(
				<div style={{ width: 840 }}>
					<UsageSettingsPage rpc={usageRpc} />
				</div>,
				root,
			);
			await sleep(200);
		},
		async measure(body) {
			const hero = body.querySelector<HTMLElement>(".gui-usage-hero");
			const card = body.querySelector<HTMLElement>(".gui-usage-metrics");
			const cells = [...body.querySelectorAll<HTMLElement>(".gui-usage-metrics .gui-stats-card")];
			return {
				elements: measure(body, {
					hero: ".gui-usage-hero",
					root: ".gui-usage-page",
				}),
				segCount: countAll(body, ".gui-seg"),
				panelCount: countAll(body, ".gui-usage-panel"),
				shareBarCount: countAll(body, ".gui-usage-share"),
				heroText: hero?.textContent ?? "",
				// Glass faces carry the inset edge stack, never a flat border.
				// The metrics row is ONE spliced card now: the container carries
				// the edge, cells divide by inset vertical hairlines.
				cardHasInsetEdge: card && getComputedStyle(card).boxShadow.includes("inset") ? 1 : 0,
				metricsSpliced: card?.classList.contains("gui-settings-group-card--spliced") ? 1 : 0,
				metricsCellCount: cells.length,
				metricsDivider: cells[1] ? getComputedStyle(cells[1], "::before").content !== "none" : false,
				cardBorderTopWidth: card ? getComputedStyle(card).borderTopWidth : "",
				// Panels must stay inside the content column: delta of the first
				// panel's right edge from the page root's right edge (0 = flush).
				panelRightDelta: (() => {
					const panel = body.querySelector<HTMLElement>(".gui-usage-panel");
					const rootEl = body.querySelector<HTMLElement>(".gui-usage-page");
					if (!panel || !rootEl) return -999;
					return Math.round(panel.getBoundingClientRect().right - rootEl.getBoundingClientRect().right);
				})(),
				panelMarginInline: (() => {
					const panel = body.querySelector<HTMLElement>(".gui-usage-panel");
					if (!panel) return "";
					const s = getComputedStyle(panel);
					return `${s.marginLeft}/${s.marginRight}`;
				})(),
			};
		},
		expect: {
			// Range segmented + trend-dimension segmented (model/bot).
			segCount: 2,
			panelCount: { min: 4 },
			shareBarCount: 2,
			cardHasInsetEdge: 1,
			metricsSpliced: 1,
			metricsCellCount: 4,
			metricsDivider: true,
			cardBorderTopWidth: "0px",
			panelRightDelta: { max: 0 },
			hero: { "box.h": { min: 72 } },
			root: { "box.w": { min: 800 } },
		},
	},
	// #W206: ledger-fed bot leaderboard + previous-span delta on the real
	// backend shapes. Run with `--height 2100` like the base scenario.
	"settings-usage-ledger": {
		capture: ".gui-usage-page",
		async render(root) {
			await mount(
				<div style={{ width: 840 }}>
					<UsageSettingsPage rpc={ledgerRpc} />
				</div>,
				root,
			);
			await sleep(300);
		},
		async measure(body) {
			const text = body.querySelector(".gui-usage-page")?.textContent ?? "";
			return {
				botRows: countAll(body, "[data-usage-bot-row]"),
				hasDelta30: text.includes("30%") ? 1 : 0,
				hasBotName: text.includes("Hagen") ? 1 : 0,
			};
		},
		expect: {
			botRows: 1,
			hasDelta30: 1,
			hasBotName: 1,
		},
	},
	// Custom range activated: the date inputs enable, the dashboard note
	// states the overview keeps its nearest preset, and the ledger faces
	// ride the exact span. Run with `--height 1500`.
	"settings-usage-custom": {
		capture: ".gui-usage-page",
		async render(root) {
			await mount(
				<div style={{ width: 840 }}>
					<UsageSettingsPage rpc={ledgerRpc} />
				</div>,
				root,
			);
			await sleep(300);
			const custom = [...root.querySelectorAll<HTMLButtonElement>("button")].find(button =>
				button.textContent?.includes("自定义"),
			);
			custom?.click();
			await sleep(500);
		},
		async measure(body) {
			// Self-drawn calendar triggers replaced the native date inputs:
			// two buttons, enabled under Custom, zero native inputs left.
			const triggers = [...body.querySelectorAll<HTMLButtonElement>(".gui-usage-cal-trigger")];
			const text = body.querySelector(".gui-usage-page")?.textContent ?? "";
			return {
				dateTriggers: triggers.length,
				triggersEnabled: triggers.filter(trigger => !trigger.disabled).length,
				nativeDateInputs: body.querySelectorAll(".gui-usage-custom-range input[type='date']").length,
				hasDashboardNote: text.includes("总览仍按最近的预设范围") ? 1 : 0,
				botRows: countAll(body, "[data-usage-bot-row]"),
			};
		},
		expect: {
			dateTriggers: 2,
			triggersEnabled: 2,
			nativeDateInputs: 0,
			hasDashboardNote: 1,
			botRows: 1,
		},
	},
	// #W314: a persisted custom range restores on revisit — preset key
	// "custom" plus the stored span, triggers enabled and showing the
	// stored day keys before any interaction. `--height 1500`.
	"settings-usage-custom-restored": {
		capture: ".gui-usage-page",
		async render(root) {
			const key = (daysAgo: number): string => {
				const d = new Date(Date.now() - daysAgo * DAY);
				const pad = (n: number): string => String(n).padStart(2, "0");
				return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
			};
			localStorage.setItem("musepi-gui-usage-range", "custom");
			localStorage.setItem("musepi-gui-usage-range-custom", JSON.stringify({ from: key(10), to: key(3) }));
			(root as HTMLElement).dataset.probeFrom = key(10);
			(root as HTMLElement).dataset.probeTo = key(3);
			await mount(
				<div style={{ width: 840 }}>
					<UsageSettingsPage rpc={ledgerRpc} />
				</div>,
				root,
			);
			await sleep(500);
		},
		async measure(body) {
			const triggers = [...body.querySelectorAll<HTMLButtonElement>(".gui-usage-cal-trigger")];
			return {
				triggersEnabled: triggers.filter(t => !t.disabled).length,
				fromText: triggers[0]?.textContent?.trim() ?? "",
				toText: triggers[1]?.textContent?.trim() ?? "",
				expectFrom: document.querySelector<HTMLElement>("#root")?.dataset.probeFrom ?? "",
				expectTo: document.querySelector<HTMLElement>("#root")?.dataset.probeTo ?? "",
			};
		},
		expect: {
			triggersEnabled: 2,
		},
	},
	// #W296 model drill-down: click a model leaderboard row → detail replaces
	// the home body (spliced metrics, trend, per-bot share, daily table);
	// back returns. Range state rides along untouched. `--height 1700`.
	"settings-usage-model-drilldown": {
		capture: ".gui-usage-page",
		async render(root) {
			await mount(
				<div style={{ width: 840 }}>
					<UsageSettingsPage rpc={ledgerRpc} />
				</div>,
				root,
			);
			await sleep(400);
			const row = root.querySelector<HTMLElement>("[data-usage-model-row]");
			row?.click();
			await sleep(900);
		},
		async measure(body) {
			const detail = body.querySelector<HTMLElement>("[data-usage-model-detail]");
			return {
				detailPresent: detail ? 1 : 0,
				detailModel: detail?.getAttribute("data-usage-model-detail") ?? "",
				homeHeroPresent: body.querySelector(".gui-usage-hero") ? 1 : 0,
				ownerRows: countAll(body, "[data-usage-detail-owner]"),
				tableRows: countAll(body, "[data-usage-detail-table] .gui-usage-detail-row"),
				backButton: body.querySelectorAll("button").length > 0 ? 1 : 0,
			};
		},
		expect: {
			detailPresent: 1,
			detailModel: "DeepSeek/deepseek-v4",
			homeHeroPresent: 0,
			ownerRows: 2,
			tableRows: 8,
		},
	},
	// Redesigned provider quota cards + By Model, Bot Leaderboard, and By Project boards.
	"settings-usage-boards": {
		capture: ".gui-usage-page",
		async render(root) {
			const now = Date.now();
			const boardsDashboard = {
				overall: {
					totalRequests: 86,
					successfulRequests: 84,
					failedRequests: 2,
					errorRate: 0.023,
					totalInputTokens: 520_000,
					totalOutputTokens: 38_000,
					totalCacheReadTokens: 3_500_000,
					totalCacheWriteTokens: 42_000,
					totalCost: 0.051,
					avgDuration: 2360,
					avgTtft: 420,
					avgTokensPerSecond: 99,
					firstTimestamp: now - 20 * 3_600_000,
					lastTimestamp: now,
				},
				byModel: [
					{
						...overall,
						model: "opencode-go/muse-ember-1.1",
						provider: "magpie",
						totalRequests: 41,
						totalInputTokens: 300_000,
						totalOutputTokens: 21_200,
						totalCacheReadTokens: 1_900_000,
						totalCacheWriteTokens: 20_000,
						totalCost: 0.037,
						avgDuration: 4453,
						avgTokensPerSecond: 112,
					},
					{
						...overall,
						model: "agnes-3.0-flash",
						provider: "agnes",
						totalRequests: 40,
						totalInputTokens: 165_000,
						totalOutputTokens: 14_700,
						totalCacheReadTokens: 1_200_000,
						totalCacheWriteTokens: 18_000,
						totalCost: 0.0069,
						avgDuration: 3191,
						avgTokensPerSecond: 96,
					},
					{
						...overall,
						model: "opencode",
						provider: "local",
						totalRequests: 4,
						totalInputTokens: 27_300,
						totalOutputTokens: 2_100,
						totalCacheReadTokens: 300_000,
						totalCacheWriteTokens: 4_000,
						totalCost: 0.0066,
						avgDuration: 2377,
						avgTokensPerSecond: 78,
					},
					{
						...overall,
						model: "deepseek-v4.1-flash-free",
						provider: "opencode-zen",
						totalRequests: 1,
						totalInputTokens: 0,
						totalOutputTokens: 0,
						totalCacheReadTokens: 100_000,
						totalCacheWriteTokens: 0,
						totalCost: 0,
						avgDuration: 1548,
						avgTokensPerSecond: 64,
					},
				],
				byFolder: [
					{
						...overall,
						folder: "--D-Projects-MusePi-projects--",
						totalRequests: 73,
						totalInputTokens: 400_000,
						totalOutputTokens: 23_000,
						totalCacheReadTokens: 2_800_000,
						totalCacheWriteTokens: 30_000,
						totalCost: 0.035,
					},
					{
						...overall,
						folder: "--D-work-4a93fdea828a--",
						totalRequests: 9,
						totalInputTokens: 92_700,
						totalOutputTokens: 5_100,
						totalCacheReadTokens: 500_000,
						totalCacheWriteTokens: 8_000,
						totalCost: 0.009,
					},
					{
						...overall,
						folder: "--D-work-29bbe1d7834e--",
						totalRequests: 4,
						totalInputTokens: 27_300,
						totalOutputTokens: 2_100,
						totalCacheReadTokens: 200_000,
						totalCacheWriteTokens: 4_000,
						totalCost: 0.0066,
					},
				],
				byAgentType: [
					{
						agentType: "main",
						totalRequests: 86,
						totalInputTokens: 520_000,
						totalOutputTokens: 38_000,
						totalCacheReadTokens: 3_500_000,
						totalCacheWriteTokens: 42_000,
						totalCost: 0.051,
					},
				],
				timeSeries: Array.from({ length: 7 }, (_, i) => ({
					timestamp: today - (6 - i) * DAY,
					requests: 8 + i * 3,
					errors: i === 2 ? 1 : 0,
					tokens: 200_000 + i * 180_000,
					cost: 0.006,
				})),
				modelSeries: [
					{ timestamp: today - 2 * DAY, model: "opencode-go/muse-ember-1.1", provider: "magpie", requests: 18, tokens: 900_000 },
					{ timestamp: today - DAY, model: "opencode-go/muse-ember-1.1", provider: "magpie", requests: 23, tokens: 1_341_200 },
					{ timestamp: today - DAY, model: "agnes-3.0-flash", provider: "agnes", requests: 22, tokens: 800_000 },
					{ timestamp: today, model: "agnes-3.0-flash", provider: "agnes", requests: 18, tokens: 597_700 },
					{ timestamp: today, model: "opencode", provider: "local", requests: 4, tokens: 333_400 },
					{ timestamp: today, model: "deepseek-v4.1-flash-free", provider: "opencode-zen", requests: 1, tokens: 100_000 },
				],
				sessionCount: 9,
			};
			const boardsRpc = {
				request: async (method: string, params?: { range?: string }) => {
					if (method === "stats.sync") return {};
					if (method === "stats.dashboard") return params?.range === "1y" ? boardsDashboard : boardsDashboard;
					if (method === "usage.overview") {
						return { range: { id: "7d", unit: "day", count: 7, stride: 1 }, buckets: [], total: {}, previous: 1_180_000 };
					}
					if (method === "usage.byOwner") {
						return {
							owners: [
								{
									key: "musepi-xiaozi",
									ownerKind: "bot",
									input: 120_000,
									cacheRead: 680_000,
									cacheWrite: 15_300,
									output: 20_000,
									calls: 9,
									total: 835_300,
									buckets: [{ start: ledgerDayStart(0), calls: 9, total: 835_300 }],
								},
								{
									key: "zizi",
									ownerKind: "bot",
									input: 10_000,
									cacheRead: 32_000,
									cacheWrite: 900,
									output: 3_000,
									calls: 4,
									total: 45_900,
									buckets: [{ start: ledgerDayStart(0), calls: 4, total: 45_900 }],
								},
							],
						};
					}
					if (method === "bot.list") {
						return [
							{ id: "musepi-xiaozi", name: "Musepi小紫", avatar: "pet/sphere", color: "#7c3aed" },
							{ id: "zizi", name: "紫紫", avatar: "aora/blob", color: "#ec4899" },
						];
					}
					if (method === "usage.reports") {
						return {
							reports: [
								{
									provider: "google-antigravity",
									fetchedAt: now,
									limits: [
										{
											id: "ag-g-w",
											label: "Gemini Models · Weekly",
											window: { id: "weekly", label: "Weekly", resetsAt: now + 75 * 60_000 },
											amount: { unit: "percent", usedFraction: 0.4 },
											status: "ok",
										},
										{
											id: "ag-g-5h",
											label: "Gemini Models · 5-hour",
											window: { id: "5h", label: "5-hour", resetsAt: now + 24 * 60_000 },
											amount: { unit: "percent", usedFraction: 0.89 },
											status: "warning",
										},
										{
											id: "ag-c-w",
											label: "Claude and GPT models · Weekly",
											window: { id: "weekly", label: "Weekly", resetsAt: now + 6 * DAY + 15 * 3_600_000 },
											amount: { unit: "percent", usedFraction: 0.26 },
											status: "ok",
										},
										{
											id: "ag-c-5h",
											label: "Claude and GPT models · 5-hour",
											window: { id: "5h", label: "5-hour", resetsAt: now + 5 * 3_600_000 - 2 * 60_000 },
											amount: { unit: "percent", usedFraction: 0.02 },
											status: "ok",
										},
									],
									metadata: { source: "local-cli", engineName: "Antigravity" },
								},
								{
									provider: "opencode-go",
									fetchedAt: now,
									limits: [
										{
											id: "weekly",
											label: "Weekly limit",
											window: { id: "7d", label: "Weekly", resetsAt: now + 5 * DAY + 12 * 3_600_000 },
											amount: { unit: "percent", usedFraction: 0 },
											status: "ok",
										},
										{
											id: "rolling-5h",
											label: "5 Hour limit",
											window: { id: "5h", label: "5 Hour", resetsAt: now + 4 * 3_600_000 + 5 * 60_000 },
											amount: { unit: "percent", usedFraction: 0 },
											status: "ok",
										},
										{
											id: "monthly",
											label: "Monthly limit",
											window: { id: "monthly", label: "Monthly", resetsAt: now + 10 * DAY + 18 * 3_600_000 },
											amount: { unit: "percent", usedFraction: 0.74 },
											status: "ok",
										},
									],
									metadata: {
										source: "builtin",
										planType: "OpenCode Go",
										email: "universe_yuan@icloud.com",
									},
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
			} as unknown as RpcClient;
			await mount(
				<div style={{ width: 840 }}>
					<UsageSettingsPage rpc={boardsRpc} />
				</div>,
				root,
			);
			await sleep(500);
		},
		async measure(body) {
			const pills = [...body.querySelectorAll<HTMLElement>(".gui-usage-pace-pill")];
			const pillsHealthy = pills.every(pill => {
				const rect = pill.getBoundingClientRect();
				return rect.width >= 28 && pill.scrollWidth <= pill.clientWidth + 1;
			});
			const meterRows = [...body.querySelectorAll<HTMLElement>(".gui-quota-meter-row")];
			const noMeterOverlap = meterRows.every(row => {
				const label = row.querySelector<HTMLElement>(".gui-quota-meter-label");
				const right = row.querySelector<HTMLElement>(".gui-quota-meter-right");
				if (!label || !right) return true;
				return label.getBoundingClientRect().right <= right.getBoundingClientRect().left + 1;
			});
			const overflowTargets = [
				...body.querySelectorAll<HTMLElement>(
					".gui-usage-page, .gui-usage-quota-panel, .gui-usage-quota-card, .gui-usage-leaderboards, .gui-usage-board",
				),
			];
			const noOverflow = overflowTargets.every(el => el.scrollWidth <= el.clientWidth + 1);
			const agCard = body.querySelector<HTMLElement>('[data-quota-provider="google-antigravity"]');
			const ocCard = body.querySelector<HTMLElement>('[data-quota-provider="opencode-go"]');
			return {
				pacePillCount: pills.length,
				pillsHealthy: pillsHealthy ? 1 : 0,
				noMeterOverlap: noMeterOverlap ? 1 : 0,
				opencodePlanChips: ocCard?.querySelectorAll(".gui-quota-plan-chip").length ?? -1,
				antigravityGroups: agCard?.querySelectorAll(".gui-quota-limit-group").length ?? 0,
				boardPanels: countAll(body, ".gui-usage-board.gui-usage-panel"),
				noOverflow: noOverflow ? 1 : 0,
				botHasDollar: [...body.querySelectorAll<HTMLElement>("[data-usage-bot-row]")].some(el =>
					(el.textContent ?? "").includes("$"),
				)
					? 1
					: 0,
			};
		},
		expect: {
			pacePillCount: { min: 1 },
			pillsHealthy: 1,
			noMeterOverlap: 1,
			opencodePlanChips: 0,
			antigravityGroups: 2,
			boardPanels: 3,
			noOverflow: 1,
			botHasDollar: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
