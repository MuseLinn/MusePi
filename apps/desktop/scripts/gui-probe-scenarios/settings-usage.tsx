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
} satisfies Record<string, GuiScenario>;
