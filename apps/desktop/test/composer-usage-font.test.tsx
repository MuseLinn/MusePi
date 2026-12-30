import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { readingBand, ReplyGuide } from "@musepi/client-core/src/components/transcript/ReplyGuide";
import { applyAppearancePrefs, EDITOR_FONT_KEY } from "@musepi/client-core/src/lib/appearance";
import { ContextRing, fetchUsageQuotaView } from "@musepi/client-ui-composer/src/composer/ContextRing";
import * as React from "react";
import { act, createElement, useRef } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import ActivityDockPill from "../../../packages/coding-agent/src/plugins/style/stats-pills/ui/activity-pill";
import UsageDockPill from "../../../packages/coding-agent/src/plugins/style/stats-pills/ui/usage-pill";
import AppearanceSettingsPage, {
	applyDesktopFontScale,
	DESKTOP_FONT_SCALE_STOPS,
	desktopFontScaleSegments,
	normalizeDesktopFontScale,
} from "../src/plugins/ui-settings-appearance/page";

const ROOT_DIR = join(import.meta.dir, "../../..");
const GUI_COMPOSER_CSS = readFileSync(join(ROOT_DIR, "apps/desktop/src/styles/gui-composer.css"), "utf8");
const TOKENS_CSS = readFileSync(join(ROOT_DIR, "packages/client-core/src/styles/tokens.css"), "utf8");
const STATS_PILLS_CSS = readFileSync(
	join(ROOT_DIR, "packages/coding-agent/src/plugins/style/stats-pills/ui/stats-pills.css"),
	"utf8",
);
const TRANSCRIPT_CSS = readFileSync(
	join(ROOT_DIR, "packages/client-core/src/components/transcript/transcript.css"),
	"utf8",
);
const SESSION_COMPOSER_SRC = readFileSync(
	join(ROOT_DIR, "packages/client/ui-composer/src/composer/SessionComposer.tsx"),
	"utf8",
);
const HERO_COMPOSER_SRC = readFileSync(
	join(ROOT_DIR, "packages/client/ui-composer/src/composer/HeroComposer.tsx"),
	"utf8",
);

const prevLocale = getLocaleSnapshot();
const mountedRoots: Array<{ root: Root; host: HTMLElement }> = [];

function mountNode(node: React.ReactNode): HTMLElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoots.push({ root, host });
	act(() => {
		root.render(node);
	});
	return host;
}

afterEach(async () => {
	vi.useRealTimers();
	while (mountedRoots.length > 0) {
		const entry = mountedRoots.pop()!;
		await act(async () => {
			entry.root.unmount();
		});
		entry.host.remove();
	}
	localStorage.clear();
	document.documentElement.style.removeProperty("--gui-font-scale");
	document.documentElement.style.removeProperty("--tr-font-size");
	document.documentElement.style.removeProperty("--gui-code-size");
});

afterAll(() => {
	setLocale(prevLocale);
});

describe("Wave-12A Stream 1: Composer morphing usage capsule (zero flicker, zero height jump)", () => {
	it("locks constant 24px height on below-dock & stats pills, removes dead legacy CSS, and honors reduced motion", () => {
		expect(GUI_COMPOSER_CSS).toContain(".gui-composer-below-dock");
		expect(GUI_COMPOSER_CSS).toMatch(/\.gui-composer-below-dock\s*\{[^}]*height:\s*24px;[^}]*min-height:\s*24px;/s);
		expect(GUI_COMPOSER_CSS).not.toContain(".gui-stats-row");
		expect(GUI_COMPOSER_CSS).not.toContain(".gui-stats-pill");

		expect(STATS_PILLS_CSS).toMatch(/\.mpstats-empty\s*\{[^}]*height:\s*24px;[^}]*min-height:\s*24px;/s);
		expect(STATS_PILLS_CSS).toMatch(/\.mpstats-pill\s*\{[^}]*height:\s*24px;[^}]*min-height:\s*24px;/s);
		expect(STATS_PILLS_CSS).toContain("@keyframes mpstats-pill-morph");
		expect(STATS_PILLS_CSS).toContain(".gui-motion-off .mpstats-pill");
		expect(STATS_PILLS_CSS).toContain("@media (prefers-reduced-motion: reduce)");
	});

	it("renders refined micro-pill without raw hyphen when idle, shares one RPC poll, and transitions smoothly to stats", async () => {
		vi.useFakeTimers();
		(globalThis as Record<string, unknown>).React = { ...React, createPortal };
		try {
			const deferred = Promise.withResolvers<{
				usage: {
					input: number;
					output: number;
					cacheRead: number;
					cacheWrite: number;
					totalTokens: number;
					cost: number;
					cacheHitRate: number | null;
				};
				windowStats: {
					turns: number;
					steps: number;
					llmMs: number;
					toolMs: number;
					ttftMs: number;
					ttftSteps: number;
					decodeMs: number;
					decodeTokens: number;
				};
			} | null>();
			let rpcCalls = 0;
			const sharedRpc = {
				request: <T,>(_method: string): Promise<T> => {
					rpcCalls += 1;
					return deferred.promise as Promise<T>;
				},
			};

			const ActivityComp = ActivityDockPill as unknown as React.ComponentType<{
				rpc: typeof sharedRpc;
				sessionId: string;
			}>;
			const UsageComp = UsageDockPill as unknown as React.ComponentType<{
				rpc: typeof sharedRpc;
				sessionId: string;
			}>;

			const host = mountNode(
				createElement(
					React.Fragment,
					null,
					createElement(ActivityComp, { rpc: sharedRpc, sessionId: "sess-1" }),
					createElement(UsageComp, { rpc: sharedRpc, sessionId: "sess-1" }),
				),
			);

			// Coalesced: two mounted dock entries trigger ONLY ONE RPC poll.
			expect(rpcCalls).toBe(1);
			// Idle state uses refined micro-pill dot, NEVER the ugly raw em-dash.
			const emptyEl = host.querySelector(".mpstats-empty");
			const dotEl = host.querySelector(".mpstats-empty-dot");
			expect(emptyEl !== null).toBe(true);
			expect(dotEl !== null).toBe(true);
			expect(host.textContent).not.toContain("—");

			await act(async () => {
				deferred.resolve({
					usage: {
						input: 120_000,
						output: 5_000,
						cacheRead: 14_875_000,
						cacheWrite: 0,
						totalTokens: 15_000_000,
						cost: 0.42,
						cacheHitRate: 99,
					},
					windowStats: {
						turns: 2,
						steps: 4,
						llmMs: 2200,
						toolMs: 300,
						ttftMs: 400,
						ttftSteps: 2,
						decodeMs: 2000,
						decodeTokens: 100,
					},
				});
				await deferred.promise;
			});

			expect(host.querySelector(".mpstats-empty") === null).toBe(true);
			expect(host.textContent).toContain("15.0M tokens");
			expect(host.textContent).toContain("缓存命中 99%");
			expect(host.textContent).toContain("50.0 tok/s");
		} finally {
			delete (globalThis as Record<string, unknown>).React;
		}
	});
});

describe("Wave-12A Stream 2: Restored ContextRing & Provider Subscription Quota Ring", () => {
	it("normalizes usedFraction, used/limit, and remainingFraction in fetchUsageQuotaView", async () => {
		const rpc = {
			request: async <T,>() =>
				({
					reports: [
						{
							provider: "anthropic",
							metadata: { email: "dev@example.com" },
							limits: [
								{
									label: "5h window",
									amount: { usedFraction: 0.42 },
									window: { id: "5h", resetsAt: Date.now() + 3_600_000 },
								},
								{
									label: "7d window",
									amount: { remainingFraction: 0.25 },
									window: { id: "7d" },
								},
							],
						},
						{
							provider: "openai-codex",
							metadata: { accountId: "acct-1" },
							limits: [{ label: "Daily", amount: { used: 30, limit: 100 }, window: { id: "1d" } }],
						},
					],
				}) as T,
		};

		const view = await fetchUsageQuotaView(rpc, "sess-q");
		expect(view?.providers.length).toBe(2);
		expect(view?.providers[0]?.provider).toBe("anthropic");
		expect(Math.round(view?.providers[0]?.windows[0]?.cells[0]?.usedPercent ?? 0)).toBe(42);
		expect(Math.round(view?.providers[0]?.windows[1]?.cells[0]?.usedPercent ?? 0)).toBe(75);
		expect(Math.round(view?.providers[1]?.windows[0]?.cells[0]?.usedPercent ?? 0)).toBe(30);
	});

	it("opens interactive ContextRing popover on click and hover with live context + provider quota", async () => {
		vi.useFakeTimers();
		setLocale("zh-CN");
		const fetchQuota = vi.fn(async () => ({
			providers: [
				{
					provider: "anthropic",
					windows: [
						{
							label: "5h",
							cells: [{ cred: "pro@example.com", usedPercent: 64, resetsIn: "2h" }],
						},
					],
				},
			],
		}));

		const host = mountNode(
			createElement(ContextRing, {
				percent: 38,
				tokens: 76_000,
				contextWindow: 200_000,
				usage: {
					input: 50_000,
					output: 12_000,
					cacheRead: 14_000,
					cacheWrite: 0,
					totalTokens: 76_000,
					cost: 0.125,
					cacheHitRate: 92.4,
				},
				fetchQuota,
			}),
		);

		const ring = host.querySelector<HTMLElement>('[data-context-ring="true"]');
		const btn = host.querySelector<HTMLButtonElement>(".gui-context-ring-btn");
		expect(ring !== null).toBe(true);
		expect(btn !== null).toBe(true);

		// Hover opens popover after 140ms intent delay.
		await act(async () => {
			ring!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			vi.advanceTimersByTime(160);
			await Promise.resolve();
		});

		const pop = document.body.querySelector<HTMLElement>(".gui-context-pop");
		expect(pop !== null).toBe(true);
		expect(fetchQuota).toHaveBeenCalledTimes(1);
		expect(pop!.textContent).toContain("anthropic");
		expect(pop!.textContent).toContain("64%");
		expect(pop!.textContent).toContain("92.4%");
	});

	it("renders quota-only ring for HeroComposer and keeps SessionComposer ring mounted before projection arrives", async () => {
		setLocale("zh-CN");
		const fetchQuota = vi.fn(async () => null);
		const host = mountNode(
			createElement(ContextRing, {
				mode: "quota",
				percent: null,
				tokens: null,
				contextWindow: null,
				fetchQuota,
			}),
		);
		const btn = host.querySelector<HTMLButtonElement>(".gui-context-ring-btn");
		expect(btn !== null).toBe(true);
		await act(async () => {
			btn!.click();
			await Promise.resolve();
		});
		const pop = document.body.querySelector<HTMLElement>(".gui-context-pop");
		expect(pop !== null).toBe(true);
		expect(fetchQuota).toHaveBeenCalledTimes(1);

		// Source contract checks: SessionComposer mounts ContextRing whenever sessionId+rpc exists,
		// and HeroComposer mounts ContextRing in quota mode.
		expect(SESSION_COMPOSER_SRC).toContain("(effectiveContextUsage != null || Boolean(sessionId && rpc))");
		expect(HERO_COMPOSER_SRC).toContain('mode="quota"');
	});
});

describe("Wave-12A Stream 3: Top-left ReplyGuide outline pill clear of top fade + Liquid Glass", () => {
	it("portals ReplyGuide above .gui-transcript mask-image, clears .gui-chat-fade--top, and uses .gui-liquid-glass", async () => {
		setLocale("zh-CN");

		function TestTranscriptWithFade() {
			const boxRef = useRef<HTMLDivElement | null>(null);
			return createElement(
				"div",
				{ className: "gui-transcript-wrap" },
				createElement("div", { className: "gui-chat-head" }),
				createElement(
					"div",
					{ className: "gui-transcript", "data-top-scroll": "true" },
					createElement(
						"div",
						{ ref: boxRef, className: "tr-body" },
						createElement("h2", null, "第一节 架构"),
						createElement("p", null, "内容段落一"),
						createElement("h2", null, "第二节 验证"),
						createElement("p", null, "内容段落二"),
						createElement(ReplyGuide, { boxRef }),
					),
				),
				createElement("div", { className: "gui-chat-fade gui-chat-fade--top" }),
			);
		}

		// Stub bounding rects so ReplyGuide sees a tall scrollable reply with a 52px head & 56px top fade.
		const origGetRect = HTMLElement.prototype.getBoundingClientRect;
		HTMLElement.prototype.getBoundingClientRect = function mockRect(this: HTMLElement): DOMRect {
			if (this.classList.contains("gui-transcript")) {
				return {
					top: 40,
					bottom: 640,
					left: 20,
					right: 660,
					width: 640,
					height: 600,
					x: 20,
					y: 40,
					toJSON() {},
				} as DOMRect;
			}
			if (this.classList.contains("gui-chat-head")) {
				return {
					top: 40,
					bottom: 92,
					left: 20,
					right: 660,
					width: 640,
					height: 52,
					x: 20,
					y: 40,
					toJSON() {},
				} as DOMRect;
			}
			if (this.classList.contains("gui-chat-fade--top")) {
				return {
					top: 40,
					bottom: 96,
					left: 20,
					right: 660,
					width: 640,
					height: 56,
					x: 20,
					y: 40,
					toJSON() {},
				} as DOMRect;
			}
			if (this.classList.contains("tr-body")) {
				return {
					top: -180,
					bottom: 720,
					left: 40,
					right: 640,
					width: 600,
					height: 900,
					x: 40,
					y: -180,
					toJSON() {},
				} as DOMRect;
			}
			if (this.tagName === "H2") {
				return {
					top: 80,
					bottom: 108,
					left: 40,
					right: 400,
					width: 360,
					height: 28,
					x: 40,
					y: 80,
					toJSON() {},
				} as DOMRect;
			}
			return origGetRect.call(this);
		};

		try {
			const host = mountNode(createElement(TestTranscriptWithFade));
			// ReplyGuide coalesces its initial band measurement onto a rAF frame.
			await act(async () => {
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			});
			const scroller = host.querySelector<HTMLElement>(".gui-transcript")!;
			const band = readingBand(scroller);
			// Must clear the 56px top fade gradient (40 + 56 = 96) plus PAD (12) = 108px.
			expect(band.top).toBeGreaterThanOrEqual(108);

			// Portaled directly to document.body (OUTSIDE .gui-transcript so mask-image cannot wash it out).
			expect(scroller.querySelector("[data-reply-guide]") === null).toBe(true);
			const guide = document.body.querySelector<HTMLElement>("[data-reply-guide]");
			expect(guide !== null).toBe(true);
			expect(guide!.classList.contains("gui-liquid-glass")).toBe(true);
			expect(Number.parseFloat(guide!.style.top)).toBeGreaterThanOrEqual(108);

			// Open outline menu and confirm liquid-glass styling on dropdown as well.
			const sectionBtn = guide!.querySelector<HTMLButtonElement>(".gui-reply-guide-section");
			expect(sectionBtn !== null).toBe(true);
			await act(async () => {
				sectionBtn!.click();
			});
			const menu = guide!.querySelector<HTMLElement>(".gui-reply-guide-menu");
			expect(menu !== null).toBe(true);
			expect(menu!.classList.contains("gui-liquid-glass")).toBe(true);
			expect(TRANSCRIPT_CSS).toContain("z-index: 120;");
		} finally {
			HTMLElement.prototype.getBoundingClientRect = origGetRect;
		}
	});
});

describe("Wave-12A Stream 4: Desktop unified 5-stop font-size scale & typography harmony", () => {
	it("matches HarmonyOS 5 stops (12/14/15/17/19) and normalizes legacy values cleanly", () => {
		expect([...DESKTOP_FONT_SCALE_STOPS]).toEqual([12, 14, 15, 17, 19]);
		expect(normalizeDesktopFontScale(11)).toBe(12);
		expect(normalizeDesktopFontScale(12)).toBe(12);
		expect(normalizeDesktopFontScale(13)).toBe(14);
		expect(normalizeDesktopFontScale(14)).toBe(14);
		expect(normalizeDesktopFontScale(15)).toBe(15);
		expect(normalizeDesktopFontScale(16)).toBe(17);
		expect(normalizeDesktopFontScale(17)).toBe(17);
		expect(normalizeDesktopFontScale(18)).toBe(19);
		expect(normalizeDesktopFontScale(22)).toBe(19);

		const zhOpts = desktopFontScaleSegments("zh-CN");
		expect(zhOpts.map(o => o.value)).toEqual(["12", "14", "15", "17", "19"]);
		expect(zhOpts[0]?.label).toBe("极小");
		expect(zhOpts[4]?.label).toBe("特大");

		const enOpts = desktopFontScaleSegments("en-US");
		expect(enOpts[0]?.label).toBe("XS");
		expect(enOpts[4]?.label).toBe("XL");
	});

	it("derives transcript, markdown, code, and UI font tokens from --gui-font-scale in tokens.css", () => {
		expect(TOKENS_CSS).toContain("--ui-font-size: calc(var(--gui-font-scale, 15px) * var(--mp-text-scale, 1));");
		expect(TOKENS_CSS).toContain("--ui-font-size-2xs:");
		expect(TOKENS_CSS).toContain("--tr-font-size: var(--ui-font-size-sm);");
		expect(TOKENS_CSS).toContain("--tr-code-size: calc(var(--tr-font-size) - 0.5px);");
		expect(TOKENS_CSS).toContain("--gui-code-size: var(--ui-font-size-xs);");

		// Startup applyAppearancePrefs does not clobber derived --gui-code-size when unset.
		document.documentElement.style.setProperty("--gui-code-size", "13px");
		applyAppearancePrefs();
		expect(document.documentElement.style.getPropertyValue("--gui-code-size")).toBe("");

		// Explicit editor font override is still honored.
		localStorage.setItem(EDITOR_FONT_KEY, "16");
		applyAppearancePrefs();
		expect(document.documentElement.style.getPropertyValue("--gui-code-size")).toBe("16px");
	});

	it("renders 5-stop Segmented picker in AppearanceSettingsPage and updates --gui-font-scale cleanly", async () => {
		setLocale("zh-CN");
		document.documentElement.style.setProperty("--tr-font-size", "14px");
		const host = mountNode(createElement(AppearanceSettingsPage, { rpc: null, slot: "settings.section" }));

		const field = host.querySelector<HTMLElement>('[data-settings-key="interfaceFontSize"]');
		expect(field !== null).toBe(true);
		const radios = Array.from(field!.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
		expect(radios.length).toBe(5);
		expect(radios.map(el => el.textContent?.trim())).toEqual(["极小", "小", "标准", "大", "特大"]);

		// Select "特大" (19px)
		await act(async () => {
			radios[4]!.click();
		});
		expect(localStorage.getItem("musepi-gui-font-scale")).toBe("19");
		expect(document.documentElement.style.getPropertyValue("--gui-font-scale")).toBe("19px");
		// Uncustomized inline --tr-font-size is cleared so transcript prose scales via tokens.css.
		expect(document.documentElement.style.getPropertyValue("--tr-font-size")).toBe("");

		// Direct helper check: explicit chat font override is preserved.
		localStorage.setItem("musepi-gui-chat-font-size", "16");
		document.documentElement.style.setProperty("--tr-font-size", "16px");
		applyDesktopFontScale(12);
		expect(document.documentElement.style.getPropertyValue("--gui-font-scale")).toBe("12px");
		expect(document.documentElement.style.getPropertyValue("--tr-font-size")).toBe("16px");
	});
});
