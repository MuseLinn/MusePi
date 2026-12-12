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
			const card = body.querySelector<HTMLElement>(".gui-stats-card");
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
				cardHasInsetEdge: card && getComputedStyle(card).boxShadow.includes("inset") ? 1 : 0,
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
			segCount: 1,
			panelCount: { min: 4 },
			shareBarCount: 2,
			cardHasInsetEdge: 1,
			cardBorderTopWidth: "0px",
			panelRightDelta: { max: 0 },
			hero: { "box.h": { min: 72 } },
			root: { "box.w": { min: 800 } },
		},
	},
} satisfies Record<string, GuiScenario>;
