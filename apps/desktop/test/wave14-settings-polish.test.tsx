import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	onUserAvatarChanged,
	readCustomAvatarUrl,
	readUserAvatarMode,
	readUserAvatarPrefs,
	syncUserAvatarUrl,
	USER_AVATAR_CUSTOM_KEY,
	writeCustomAvatarUrl,
	writeUserAvatarMode,
} from "@musepi/client-core/src/lib/user-avatar";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import BrowserSection from "../src/plugins/settings-browser/page";
import GitSection, { GIT_STATE_CACHE_KEY } from "../src/plugins/settings-git/page";
import NotificationsSettingsPage from "../src/plugins/ui-account-notifications/page";
import ModelSettingsPage from "../src/plugins/ui-settings-models/page";
import UsageSettingsPage, { USAGE_SNAPSHOT_CACHE_KEY } from "../src/plugins/ui-settings-usage/page";

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();

const VALID_PNG_DATA_URL =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";

beforeEach(() => {
	localStorage.clear();
	setLocale("zh-CN");
});

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

afterAll(() => {
	setLocale(previousLocale);
});

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function mount(node: React.ReactNode): Promise<{ container: HTMLElement; root: Root }> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(node));
	await flush();
	return { container, root };
}

describe("Wave-14 Stream 14B: Sound Effects Settings Refactor", () => {
	it("places interaction sounds in a clean sibling grouped surface without nested card clutter", async () => {
		const { container } = await mount(<NotificationsSettingsPage rpc={null} />);
		const interactionSection = container.querySelector("[data-sfx-interaction-section]");
		expect(interactionSection !== null).toBe(true);
		// Interaction sounds live in their own sibling section, not nested inside another group card.
		expect(interactionSection?.closest(".gui-settings-group-card") === null).toBe(true);
		// Grouped list surfaces replace loose floating .gui-sfx-event-list cards.
		expect(container.querySelectorAll(".gui-settings-group-card.gui-sfx-group").length).toBe(2);
		expect(container.querySelectorAll(".gui-sfx-event-list").length).toBe(0);
		// Subtitle and title sit cleanly separated in the interaction section.
		const titleText = interactionSection?.querySelector(".gui-settings-section-title")?.textContent ?? "";
		const descText = interactionSection?.querySelector(".gui-settings-section-desc")?.textContent ?? "";
		expect(titleText).toContain("交互音效");
		expect(descText).toContain("试听");
	});

	it("pulses active playing state on the tactile circular preview button", async () => {
		const { container } = await mount(<NotificationsSettingsPage rpc={null} />);
		const enabledPlayBtn = [...container.querySelectorAll<HTMLButtonElement>(".gui-sfx-play-btn")].find(
			btn => !btn.disabled,
		);
		expect(enabledPlayBtn !== undefined).toBe(true);
		await act(async () => enabledPlayBtn?.click());
		expect(enabledPlayBtn?.getAttribute("data-playing")).toBe("true");
		expect(enabledPlayBtn?.classList.contains("gui-sfx-play-btn--playing")).toBe(true);
	});
});

describe("Wave-14 Stream 14B: Git Persistence, Skeleton & GitHub/Custom User Avatar", () => {
	it("shows a proper skeleton row on cold load and hydrates immediately on revisit", async () => {
		let resolveAuth: ((value: unknown) => void) | null = null;
		const slowRpc = {
			request: async (method: string) => {
				if (method === "github.authStatus") {
					return new Promise(resolve => {
						resolveAuth = resolve;
					});
				}
				if (method === "github.accountList") return { accounts: [] };
				if (method === "github.repoBindingList") return { bindings: [] };
				if (method === "git.identity") return { name: "Ada", email: "ada@example.com", source: "global" };
				if (method === "settings.get") return { "codeReview.triggerPolicy": "pr_open" };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const first = await mount(
			<PromptProvider>
				<GitSection rpc={slowRpc} />
			</PromptProvider>,
		);
		expect(first.container.querySelector("[data-git-auth-skeleton]") !== null).toBe(true);
		expect(first.container.querySelector("[data-git-auth-skeleton]")?.getAttribute("aria-busy")).toBe("true");

		// Resolve first auth fetch so hydrated snapshot persists.
		await act(async () => {
			resolveAuth?.({
				installed: true,
				authenticated: true,
				login: "octocat",
				avatarUrl: "https://github.com/octocat.png",
				source: "oauth",
				updatedAt: "2026-01-01T00:00:00.000Z",
			});
		});
		await flush(10);
		expect(first.container.textContent).toContain("octocat");
		expect(localStorage.getItem(GIT_STATE_CACHE_KEY) !== null).toBe(true);

		// Unmount & remount with a never-resolving RPC: cached state paints immediately with zero skeleton flash.
		await act(async () => first.root.unmount());
		roots.delete(first.root);
		const hangingRpc = {
			request: () => new Promise(() => {}),
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const second = await mount(
			<PromptProvider>
				<GitSection rpc={hangingRpc} />
			</PromptProvider>,
		);
		expect(second.container.querySelector("[data-git-auth-skeleton]") === null).toBe(true);
		expect(second.container.textContent).toContain("octocat");
		expect(second.container.textContent).toContain("ada@example.com");
	});

	it("flushes pending debounced code review instructions on unmount so edits are never lost", async () => {
		const writes: Array<{ key: string; value: unknown }> = [];
		const rpc = {
			request: async (method: string, params: Record<string, unknown> = {}) => {
				if (method === "settings.set") {
					writes.push({ key: String(params.key), value: params.value });
					return { ok: true };
				}
				if (method === "settings.get") return {};
				if (method === "github.authStatus") return { installed: true, authenticated: false };
				if (method === "github.accountList") return { accounts: [] };
				if (method === "github.repoBindingList") return { bindings: [] };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const mounted = await mount(
			<PromptProvider>
				<GitSection rpc={rpc} />
			</PromptProvider>,
		);
		const textarea = mounted.container.querySelector<HTMLTextAreaElement>("textarea");
		expect(textarea !== null).toBe(true);
		const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
		await act(async () => {
			setter?.call(textarea, "Always check edge cases");
			textarea?.dispatchEvent(new window.Event("input", { bubbles: true }));
		});
		// Unmount immediately before the 350ms debounce fires.
		await act(async () => mounted.root.unmount());
		roots.delete(mounted.root);
		expect(writes).toContainEqual({ key: "codeReview.instructions", value: "Always check edge cases" });
	});

	it("supports explicit GitHub and Custom user avatar modes with validated persistence", async () => {
		let events = 0;
		const off = onUserAvatarChanged(() => {
			events++;
		});
		syncUserAvatarUrl("https://github.com/octocat.png");
		writeUserAvatarMode("github");
		expect(readUserAvatarMode()).toBe("github");
		expect(readUserAvatarPrefs()).toEqual({ mode: "github", url: "https://github.com/octocat.png" });

		writeCustomAvatarUrl(VALID_PNG_DATA_URL);
		writeUserAvatarMode("custom");
		expect(readCustomAvatarUrl()).toBe(VALID_PNG_DATA_URL);
		expect(readUserAvatarPrefs()).toEqual({ mode: "custom", url: VALID_PNG_DATA_URL });
		expect(events).toBeGreaterThanOrEqual(4);

		// Reject non-raster / script-capable data URLs.
		expect(() => writeCustomAvatarUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toThrow();
		off();

		const { container } = await mount(
			<PromptProvider>
				<GitSection rpc={null} />
			</PromptProvider>,
		);
		expect(container.textContent).toContain("GitHub");
		expect(container.textContent).toContain("自定义");
		expect(container.querySelector("[data-user-avatar-custom-panel]") !== null).toBe(true);
		expect(container.querySelector("[data-user-avatar-clear]") !== null).toBe(true);
		const clearBtn = container.querySelector<HTMLButtonElement>("[data-user-avatar-clear]");
		await act(async () => clearBtn?.click());
		expect(localStorage.getItem(USER_AVATAR_CUSTOM_KEY)).toBeNull();
		expect(readCustomAvatarUrl()).toBeNull();
	});
});

describe("Wave-14 Stream 14B: Usage Stats Persistence & Skeleton", () => {
	it("shows a skeleton when uncached and restores persisted dashboard, quotas, range and trendBy immediately on revisit", async () => {
		const hangingRpc = {
			request: () => new Promise(() => {}),
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const cold = await mount(<UsageSettingsPage rpc={hangingRpc} />);
		expect(cold.container.querySelector("[data-usage-skeleton]") !== null).toBe(true);
		await act(async () => cold.root.unmount());
		roots.delete(cold.root);

		const now = Date.now();
		const liveRpc = {
			request: async (method: string) => {
				if (method === "stats.sync") return {};
				if (method === "stats.dashboard") {
					return {
						overall: {
							totalRequests: 24,
							successfulRequests: 24,
							failedRequests: 0,
							errorRate: 0,
							totalInputTokens: 4000,
							totalOutputTokens: 1500,
							totalCacheReadTokens: 2000,
							totalCacheWriteTokens: 500,
							totalCost: 2.75,
							avgDuration: 620,
							avgTtft: 110,
							avgTokensPerSecond: 58,
							firstTimestamp: now - 86400000,
							lastTimestamp: now,
						},
						byModel: [
							{
								model: "claude-opus-4-6",
								provider: "anthropic",
								totalRequests: 24,
								successfulRequests: 24,
								failedRequests: 0,
								errorRate: 0,
								totalInputTokens: 4000,
								totalOutputTokens: 1500,
								totalCacheReadTokens: 2000,
								totalCacheWriteTokens: 500,
								totalCost: 2.75,
								avgDuration: 620,
								avgTtft: 110,
								avgTokensPerSecond: 58,
								firstTimestamp: now - 86400000,
								lastTimestamp: now,
							},
						],
						byFolder: [],
						byAgentType: [],
						timeSeries: [{ timestamp: now, requests: 24, errors: 0, tokens: 8000, cost: 2.75 }],
						modelSeries: [
							{ timestamp: now, model: "claude-opus-4-6", provider: "anthropic", requests: 24, tokens: 8000 },
						],
						sessionCount: 4,
					};
				}
				if (method === "usage.overview") return { previous: 4000 };
				if (method === "usage.byOwner") return { owners: [] };
				if (method === "bot.list") return [];
				if (method === "usage.reports") {
					return {
						reports: [
							{
								provider: "anthropic",
								fetchedAt: now,
								limits: [
									{
										id: "5h",
										label: "5h Quota",
										scope: { provider: "anthropic" },
										amount: { used: 35, limit: 100, unit: "percent" },
										status: "ok",
									},
								],
							},
						],
					};
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const live = await mount(<UsageSettingsPage rpc={liveRpc} />);
		await flush(12);
		// Switch range to 30d and verify compact cache persists.
		const range30d = [...live.container.querySelectorAll<HTMLButtonElement>("button")].find(
			b => b.textContent?.trim() === "30天",
		);
		await act(async () => range30d?.click());
		await flush(12);
		expect(localStorage.getItem(USAGE_SNAPSHOT_CACHE_KEY) !== null).toBe(true);
		await act(async () => live.root.unmount());
		roots.delete(live.root);

		// Remount with null/disconnected RPC: persisted snapshot paints immediately with zero blank flash!
		const revisit = await mount(<UsageSettingsPage rpc={null} />);
		expect(revisit.container.querySelector("[data-usage-skeleton]") === null).toBe(true);
		expect(revisit.container.querySelector(".gui-usage-hero") !== null).toBe(true);
		expect(revisit.container.textContent).toContain("claude-opus-4-6");
		expect(revisit.container.textContent).toContain("5h Quota");
	});
});

describe("Wave-14 Stream 14B: Real CUA Desktop Operation Preview", () => {
	it("mirrors MusePi's real OS identity capsule, cobalt target outline, and pure-arrowhead virtual pointer without Finder mock", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "settings.get") return { "computer.glow": true, "computer.viewer": true };
				if (method === "cua.holders") return { holders: [] };
				if (method === "bot.list") return [];
				if (method === "browser.tabs") return { tabs: [] };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const { container } = await mount(<BrowserSection rpc={rpc} />);
		await flush(10);
		const preview = container.querySelector("[data-cua-preview]");
		expect(preview !== null).toBe(true);
		expect(preview?.querySelector(".gui-cua-capsule") !== null).toBe(true);
		expect(preview?.querySelector("[data-cua-target]") !== null).toBe(true);
		expect(preview?.querySelector("[data-cua-cursor]") !== null).toBe(true);
		// Outdated Finder / duplicate colliding pill markup is gone.
		expect(preview?.querySelector(".gui-cgp-finder") === null).toBe(true);
		expect(preview?.querySelector(".gui-cgp-badge") === null).toBe(true);
		expect(preview?.textContent).not.toContain("Finder");
		expect(preview?.textContent).toContain("AI 正在操作桌面");
	});
});

describe("Wave-14 Stream 14B: Models & Orchestrator Overflow Fix", () => {
	it("renders Orchestrator card with bounded pickers and overflow-safe CSS containment", async () => {
		const longModel = "anthropic/claude-opus-4-6-20260205-ultra-long-preview-identifier";
		const rpc = {
			request: async (method: string) => {
				if (method === "settings.get") {
					return {
						modelRoles: { default: longModel, smol: "openai-codex/gpt-5.4-mini-fast-tier" },
						cycleOrder: ["default"],
						knownRoleIds: ["default", "smol"],
						resolvedRoleModels: {},
						"retry.fallbackChains": {},
						"prewalk.enabled": true,
					};
				}
				if (method === "models.list" || method === "models.catalog") return [];
				if (method === "providers.list") return { oauth: [], api: [] };
				if (method === "models.listCustom") return { providers: {} };
				if (method === "settings.projectOverrides") return { overrides: [] };
				return null;
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		const { container } = await mount(<ModelSettingsPage rpc={rpc} sessionId={null} />);
		await flush(10);
		const card = container.querySelector("[data-orchestrator-card]");
		expect(card !== null).toBe(true);
		expect(card?.querySelectorAll(".gui-orchestrator-row-picker .gui-model-btn").length).toBe(2);

		// Structural CSS verification: picker and button enforce bounded width + ellipsis + responsive stack.
		const cssPath = path.resolve(import.meta.dir, "../src/styles/gui-settings.css");
		const css = fs.readFileSync(cssPath, "utf8");
		expect(css).toContain(".gui-orchestrator-row-picker .gui-model-btn");
		expect(css).toContain("max-width: 100%");
		expect(css).toContain("text-overflow: ellipsis");
		expect(css).toContain("@container (max-width: 580px)");
	});
});
