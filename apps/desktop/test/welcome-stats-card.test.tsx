import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { WelcomeStatsCard } from "@musepi/client-ui-composer/src/composer/WelcomeStatsCard";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	document.documentElement.classList.remove("gui-motion-off");
});

afterEach(() => {
	while (roots.length) act(() => roots.pop()?.unmount());
	while (hosts.length) hosts.pop()?.remove();
	localStorage.clear();
	document.documentElement.classList.remove("gui-motion-off");
	setLocale(previousLocale);
});

function mount(node: React.ReactNode): HTMLDivElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => {
		root.render(node);
	});
	return host;
}

function seedUsageCache(): void {
	const now = Date.now();
	const dayMs = 24 * 60 * 60 * 1000;
	const series = Array.from({ length: 30 }, (_, i) => ({
		timestamp: now - (29 - i) * dayMs,
		requests: 12,
		tokens: 1_200_000,
	}));
	localStorage.setItem(
		"musepi-gui-usage-stats",
		JSON.stringify({
			"30d": {
				main: {
					sessionCount: 4,
					overall: {
						totalRequests: 120,
						totalInputTokens: 20_000_000,
						totalOutputTokens: 2_000_000,
						totalCacheReadTokens: 8_000_000,
						totalCacheWriteTokens: 400_000,
						totalTokens: 30_400_000,
						totalCost: 1.2,
					},
					timeSeries: series,
					byModel: [
						{
							provider: "google",
							model: "gemini-2.5-pro",
							totalRequests: 80,
							totalInputTokens: 12_000_000,
							totalOutputTokens: 1_000_000,
							totalCacheReadTokens: 5_000_000,
							totalCacheWriteTokens: 200_000,
							totalTokens: 18_200_000,
						},
					],
				},
			},
		}),
	);
}

describe("WelcomeStatsCard empty-state render and motion", () => {
	it("renders the workbench compact pill and expands into overview KPIs", () => {
		seedUsageCache();
		localStorage.setItem("musepi-gui-welcome-stats", "compact");
		const host = mount(<WelcomeStatsCard rpc={null} scene="workbench" />);
		const surface = host.querySelector<HTMLElement>(".gui-welcome-stats-surface");
		expect(surface?.dataset.scene).toBe("workbench");
		expect(surface?.dataset.mode).toBe("compact");
		expect(host.querySelector(".gui-welcome-stats-pill") !== null).toBe(true);

		act(() => host.querySelector<HTMLButtonElement>(".gui-welcome-stats-pill")?.click());
		expect(surface?.dataset.mode).toBe("expanded");
		expect(host.querySelector(".gui-welcome-stats")?.getAttribute("aria-label")).toBe("使用统计概览");
		expect(host.querySelectorAll(".gui-welcome-stats__kpi").length).toBeGreaterThanOrEqual(6);
		const rangeLabels = Array.from(host.querySelectorAll(".gui-welcome-stats .gui-seg-item-label")).map(
			el => el.textContent,
		);
		expect(rangeLabels.includes("30 天")).toBe(true);
	});

	it("renders the bot empty state and bot overview label", () => {
		localStorage.setItem("musepi-gui-welcome-stats", "expanded");
		const host = mount(<WelcomeStatsCard rpc={null} scene="bot" bots={[{ id: "b1", name: "Coder" }]} />);
		const surface = host.querySelector<HTMLElement>(".gui-welcome-stats-surface");
		expect(surface?.dataset.scene).toBe("bot");
		expect(host.querySelector(".gui-welcome-stats")?.getAttribute("aria-label")).toBe("Bot 用量统计概览");
		expect(host.textContent?.includes("暂无 Bot 用量记录")).toBe(true);
	});

	it("pauses decorative motion when gui-motion-off is set", () => {
		document.documentElement.classList.add("gui-motion-off");
		seedUsageCache();
		localStorage.setItem("musepi-gui-welcome-stats", "expanded");
		const host = mount(<WelcomeStatsCard rpc={null} scene="workbench" />);
		expect(host.querySelector(".gui-welcome-stats") !== null).toBe(true);
		const css = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/gui-welcome-stats.css"), "utf8");
		expect(css).toContain(".gui-motion-off .gui-welcome-stats");
		expect(css).toContain("prefers-reduced-motion: reduce");
		expect(css).toContain("data-offscreen");
		expect(css).toContain("scaleX(");
		expect(css.includes("transition: all")).toBe(false);
		expect(css.includes("border-radius: 999px")).toBe(false);
	});
});
