import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { SessionTabsWorkbenchContext } from "@musepi/client-core/src/lib/session-tabs";
import { ContextRing } from "@musepi/client-ui-composer/src/composer/ContextRing";
import * as React from "react";
import { act, createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import ActivityDockPill from "../../../packages/coding-agent/src/plugins/style/stats-pills/ui/activity-pill";
import UsageDockPill from "../../../packages/coding-agent/src/plugins/style/stats-pills/ui/usage-pill";
import { WorkbenchSplitPaneHeader, wrapSideSessionRpc } from "../src/app";
import { Composer } from "../src/components/Composer";
import type { RpcClient } from "../src/lib/rpc";

const ROOT_DIR = join(import.meta.dir, "../../..");
const APP_TSX = readFileSync(join(ROOT_DIR, "apps/desktop/src/app.tsx"), "utf8");
const GUI_CHAT_CSS = readFileSync(join(ROOT_DIR, "apps/desktop/src/styles/gui-chat.css"), "utf8");
const GUI_COMPOSER_CSS = readFileSync(join(ROOT_DIR, "apps/desktop/src/styles/gui-composer.css"), "utf8");
const STATS_PILLS_CSS = readFileSync(
	join(ROOT_DIR, "packages/coding-agent/src/plugins/style/stats-pills/ui/stats-pills.css"),
	"utf8",
);
const WALLPAPER_LAYER_TSX = readFileSync(
	join(ROOT_DIR, "packages/client-core/src/components/shell/ThemeWallpaperLayer.tsx"),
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
	document.body.innerHTML = "";
	localStorage.clear();
});

afterAll(() => {
	setLocale(prevLocale);
});

const SAMPLE_USAGE = {
	usage: {
		input: 12_000,
		output: 3_000,
		cacheRead: 85_000,
		cacheWrite: 0,
		totalTokens: 100_000,
		cost: 0.08,
		cacheHitRate: 88,
	},
	windowStats: {
		turns: 2,
		steps: 5,
		llmMs: 1400,
		toolMs: 250,
		ttftMs: 320,
		ttftSteps: 2,
		decodeMs: 1000,
		decodeTokens: 45,
	},
};

describe("Wave-14 Req 1: Root-cause elimination of continuous flickering & animation replays", () => {
	it("never polls session.contextUsage when sessionId is null or empty", async () => {
		vi.useFakeTimers();
		(globalThis as Record<string, unknown>).React = { ...React, createPortal };
		try {
			const calls: string[] = [];
			const rpc = {
				request: <T,>(method: string): Promise<T> => {
					calls.push(method);
					return Promise.resolve(SAMPLE_USAGE as T);
				},
			};
			const ActivityComp = ActivityDockPill as unknown as React.ComponentType<{
				rpc: typeof rpc;
				sessionId: string | null | undefined;
			}>;
			const UsageComp = UsageDockPill as unknown as React.ComponentType<{
				rpc: typeof rpc;
				sessionId: string | null | undefined;
			}>;

			mountNode(
				createElement(
					React.Fragment,
					null,
					createElement(ActivityComp, { rpc, sessionId: null }),
					createElement(UsageComp, { rpc, sessionId: "" }),
					createElement(ActivityComp, { rpc, sessionId: "   " }),
				),
			);

			await act(async () => {
				vi.advanceTimersByTime(12_000);
				await Promise.resolve();
			});

			expect(calls).toHaveLength(0);
		} finally {
			delete (globalThis as Record<string, unknown>).React;
		}
	});

	it("causes ZERO remounts, ZERO animation restarts, and stops idle polling across multiple 3s poll ticks", async () => {
		vi.useFakeTimers();
		(globalThis as Record<string, unknown>).React = { ...React, createPortal };
		try {
			const deferred = Promise.withResolvers<typeof SAMPLE_USAGE | null>();
			let pollCount = 0;
			let currentPayload = SAMPLE_USAGE;
			const listeners = new Set<(event: { sessionId?: string; kind?: string }) => void>();
			const rpc = {
				request: <T,>(_method: string): Promise<T> => {
					pollCount += 1;
					if (pollCount === 1) return deferred.promise as Promise<T>;
					return Promise.resolve({
						usage: { ...currentPayload.usage },
						windowStats: { ...currentPayload.windowStats },
					} as T);
				},
				addEventListener: (cb: (event: { sessionId?: string; kind?: string }) => void) => {
					listeners.add(cb);
					return () => listeners.delete(cb);
				},
			};

			let activityRenderCount = 0;
			const ActivityComp = ActivityDockPill as unknown as React.ComponentType<{
				rpc: typeof rpc;
				sessionId: string;
			}>;
			const UsageComp = UsageDockPill as unknown as React.ComponentType<{
				rpc: typeof rpc;
				sessionId: string;
			}>;

			function TrackedDock() {
				activityRenderCount += 1;
				return createElement(
					React.Fragment,
					null,
					createElement(ActivityComp, { rpc, sessionId: "sess-idle-1" }),
					createElement(UsageComp, { rpc, sessionId: "sess-idle-1" }),
				);
			}

			const host = mountNode(createElement(TrackedDock));
			expect(host.querySelector(".mpstats-empty") !== null).toBe(true);
			expect(pollCount).toBe(1);

			// Real empty -> populated transition: plays one-shot morph class.
			await act(async () => {
				deferred.resolve(SAMPLE_USAGE);
				await deferred.promise;
			});

			const initialBtn = host.querySelector<HTMLButtonElement>('[data-composer-stat="usage"] button');
			expect(initialBtn !== null).toBe(true);
			expect(initialBtn!.classList.contains("mpstats-pill--morph-in")).toBe(true);

			// After the 280ms one-shot morph finishes, the morph class clears permanently.
			await act(async () => {
				vi.advanceTimersByTime(320);
			});
			expect(initialBtn!.classList.contains("mpstats-pill--morph-in")).toBe(false);

			// Advance through 6 consecutive 3s poll windows (18s) with unchanged idle data.
			const rendersBeforeIdle = activityRenderCount;
			await act(async () => {
				for (let i = 0; i < 6; i++) {
					vi.advanceTimersByTime(3000);
					await Promise.resolve();
				}
			});

			// Polling stopped after 2 unchanged idle ticks (initial + 2 unchanged = 3 total, NOT 7).
			expect(pollCount).toBeLessThanOrEqual(3);
			// Same DOM button node (ZERO remounts!), ZERO extra morph replays, ZERO extra parent renders.
			const afterIdleBtn = host.querySelector<HTMLButtonElement>('[data-composer-stat="usage"] button');
			expect(afterIdleBtn).toBe(initialBtn);
			expect(afterIdleBtn!.classList.contains("mpstats-pill--morph-in")).toBe(false);
			expect(activityRenderCount).toBe(rendersBeforeIdle);

			// Real RPC activity event wakes polling cleanly and updates numbers without replaying morph.
			currentPayload = {
				...SAMPLE_USAGE,
				usage: { ...SAMPLE_USAGE.usage, totalTokens: 125_000, input: 37_000 },
				windowStats: { ...SAMPLE_USAGE.windowStats, turns: 3, steps: 7 },
			};
			await act(async () => {
				for (const listener of listeners) listener({ sessionId: "sess-idle-1", kind: "turn_end" });
				await Promise.resolve();
			});

			expect(host.textContent).toContain("125.0K tokens");
			expect(host.querySelector('[data-composer-stat="usage"] button')).toBe(initialBtn);
			expect(initialBtn!.classList.contains("mpstats-pill--morph-in")).toBe(false);
		} finally {
			delete (globalThis as Record<string, unknown>).React;
		}
	});

	it("keeps HeroComposer mounted without remounts when App re-renders with memoized workbenchContextValue", async () => {
		let heroFrameMountCount = 0;
		const rpc = {
			request: async (method: string) => {
				if (method === "localAgents.list") return [];
				if (method === "models.listAvailable") return [];
				if (method === "settings.get") return {};
				if (method === "connectors.list") return { connectors: [] };
				if (method === "plugins.slots") return { components: [] };
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		function CountingSlotHost({
			slot,
			fallback,
			children,
		}: {
			slot: string;
			fallback?: React.ReactNode;
			children?: React.ReactNode;
		}) {
			useEffect(() => {
				if (slot === "conversation.hero.frame") heroFrameMountCount += 1;
			}, [slot]);
			return createElement(React.Fragment, null, fallback ?? children ?? null);
		}

		let bumpParent!: () => void;
		function AppShellHarness() {
			const [, setTick] = useState(0);
			bumpParent = () => setTick(t => t + 1);
			const actionsRef = useRef({ onNew: () => {} });
			const stableNew = useCallback(() => actionsRef.current.onNew(), []);
			const stableEngineChange = useCallback((_e: string) => {}, []);
			const ctx = useMemo(
				() => ({
					pendingEngine: "native",
					onPendingEngineChange: stableEngineChange,
					onStartNewSessionWithEngine: stableNew,
				}),
				[stableEngineChange, stableNew],
			);
			return createElement(
				SessionTabsWorkbenchContext.Provider,
				{ value: ctx },
				createElement(Composer, {
					mode: "hero",
					rpc,
					slotHost: CountingSlotHost as never,
					onSubmit: () => {},
					project: null,
					onProject: () => {},
				}),
			);
		}

		mountNode(createElement(AppShellHarness));
		expect(heroFrameMountCount).toBe(1);

		// Simulate 5 unrelated App poll/timer re-renders: HeroComposer frame MUST NEVER remount!
		for (let i = 0; i < 5; i++) {
			await act(async () => bumpParent());
		}
		expect(heroFrameMountCount).toBe(1);
		// Verify app.tsx memoizes workbenchContextValue behind stable ref callbacks.
		expect(APP_TSX).toContain("const workbenchActionsRef = useRef");
		expect(APP_TSX).toContain("const workbenchContextValue = useMemo");
	});

	it("does not flash or re-fetch ContextRing quota when parent re-renders with a new fetchQuota closure", async () => {
		setLocale("zh-CN");
		let calls = 0;
		const payload = {
			providers: [
				{
					provider: "anthropic",
					windows: [{ label: "5h", cells: [{ cred: "pro@example.com", usedPercent: 48, resetsIn: "3h" }] }],
				},
			],
		};

		let rerenderParent!: () => void;
		function RingHarness() {
			const [tick, setTick] = useState(0);
			rerenderParent = () => setTick(t => t + 1);
			return createElement(ContextRing, {
				percent: 32 + tick * 0,
				tokens: 64_000,
				contextWindow: 200_000,
				// Deliberately fresh arrow closure every render!
				fetchQuota: async () => {
					calls += 1;
					return payload;
				},
			});
		}

		const host = mountNode(createElement(RingHarness));
		const btn = host.querySelector<HTMLButtonElement>(".gui-context-ring-btn")!;
		await act(async () => {
			btn.click();
			await Promise.resolve();
		});
		expect(calls).toBe(1);
		expect(document.body.querySelector(".gui-context-pop")?.textContent).toContain("48%");

		// 4 parent re-renders with new fetchQuota closures: ZERO redundant fetches, ZERO "…" flash!
		for (let i = 0; i < 4; i++) {
			await act(async () => {
				rerenderParent();
				await Promise.resolve();
			});
		}
		expect(calls).toBe(1);
		expect(document.body.querySelector(".gui-context-pop")?.textContent).toContain("48%");
		expect(document.body.querySelector(".gui-context-pop")?.textContent).not.toContain("…");
	});
});

describe("Wave-14 Req 2: AGY-style unified rounded frame, single shared top bar, and split-pane stability", () => {
	it("wraps chat/split stage and right dock inside one .gui-workbench-frame with 1px hairline dividers", () => {
		expect(APP_TSX).toContain('className="gui-workbench-frame gui-workbench-stage');
		expect(APP_TSX).toContain('data-workbench-frame="true"');
		expect(APP_TSX).toContain("tabs={isSplitActive ? undefined : sessionTabRows}");

		expect(GUI_CHAT_CSS).toContain(".gui-workbench-frame {");
		expect(GUI_CHAT_CSS).toMatch(/\.gui-workbench-frame\s*\{[^}]*border-radius:\s*var\(--radius-2xl\);/s);
		expect(GUI_CHAT_CSS).toContain("border-left: 1px solid var(--border);");
		expect(GUI_CHAT_CSS).toContain("@container chat-head (max-width: 680px)");
		expect(GUI_CHAT_CSS).toContain(".gui-split-leaf .gui-agent-island-body");
	});

	it("renders WorkbenchSplitPaneHeader with compact overflow menu and close action", async () => {
		setLocale("en-US");
		const actions: string[] = [];
		const host = mountNode(
			createElement(WorkbenchSplitPaneHeader, {
				title: "Architecture Audit",
				focused: true,
				working: true,
				canSplit: true,
				onOpenInMain: () => actions.push("main"),
				onSplitRight: () => actions.push("right"),
				onSplitDown: () => actions.push("down"),
				onSwap: () => actions.push("swap"),
				onClose: () => actions.push("close"),
			}),
		);

		expect(host.querySelector(".gui-split-pane-title")?.textContent).toBe("Architecture Audit");
		const overflowBtn = host.querySelector<HTMLButtonElement>('[data-split-pane-overflow="true"]')!;
		expect(overflowBtn !== null).toBe(true);
		expect(overflowBtn.getAttribute("aria-haspopup")).toBe("menu");

		// Secondary split/swap actions live inside the overflow menu rather than crowding the header row.
		expect(host.querySelectorAll(".gui-split-pane-btn")).toHaveLength(2);

		await act(async () => overflowBtn.click());
		const items = Array.from(
			document.body.querySelectorAll<HTMLButtonElement>('.gui-split-pane-menu [role="menuitem"]'),
		);
		expect(items.length).toBe(4);

		await act(async () => items[0]!.click());
		expect(actions).toEqual(["main"]);

		const closeBtn = host.querySelector<HTMLButtonElement>(".gui-split-pane-btn--close")!;
		await act(async () => closeBtn.click());
		expect(actions).toEqual(["main", "close"]);
	});

	it("wrapSideSessionRpc normalizes session.resume { snapshot } into { initial } so side panes never stall", async () => {
		const snapshot = { entries: [{ id: "e1", type: "message" }], cursor: 3, header: { cwd: "/repo" } };
		const baseRpc = {
			request: async (method: string) => {
				if (method === "session.resume") return { stream: null, snapshot };
				return { ok: true };
			},
		} as unknown as RpcClient;

		const wrapped = wrapSideSessionRpc(baseRpc);
		const res = await wrapped.request<{ initial?: unknown; snapshot?: unknown }>("session.resume", {
			sessionId: "sess-side",
		});
		expect(res.initial).toEqual(snapshot);
		expect(res.snapshot).toEqual(snapshot);
	});
});

describe("Wave-14 Req 3, 4 & 5: Clean Empty Home, Compact Command Pill, and Wider Animated ContextRing Popover", () => {
	it("suppresses Empty Home top title, hides .gui-welcome-mark & .gui-brand on Home wallpaper, and reports homeLayer", () => {
		expect(GUI_CHAT_CSS).toContain(".gui-header--welcome .gui-header-title");
		expect(GUI_CHAT_CSS).toMatch(
			/\.gui-welcome\[data-home-wallpaper="1"\]\s*\.gui-welcome-mark,\s*\.gui-welcome\[data-home-wallpaper="1"\]\s*\.gui-brand/s,
		);
		expect(GUI_CHAT_CSS).toContain(".gui-welcome:has(.gui-theme-wallpaper-img--home) .gui-brand");
		expect(WALLPAPER_LAYER_TSX).toContain("onPluginHomeLoadedChange(Boolean(homeLayer));");
	});

	it("hides Ctrl+K/⌘K keycap badge and narrows .gui-header-command while keeping shortcut tooltip", () => {
		expect(GUI_CHAT_CSS).toMatch(/\.gui-header-command-key\s*\{\s*display:\s*none;\s*\}/);
		expect(GUI_CHAT_CSS).toMatch(/\.gui-header-command\s*\{[^}]*max-width:\s*112px;/s);
		expect(APP_TSX).toContain("querySelectorAll<HTMLElement>('[data-header-trigger=\"command\"]')");
	});

	it("widens ContextRing popover (284px..320px), animates quota bars on GPU, and respects gui-motion-off", () => {
		expect(GUI_COMPOSER_CSS).toMatch(/\.gui-context-pop\s*\{[^}]*min-width:\s*284px;[^}]*max-width:\s*320px;/s);
		expect(GUI_COMPOSER_CSS).toContain("@keyframes gui-context-bar-enter");
		expect(GUI_COMPOSER_CSS).toContain(".gui-context-pop-row:hover");
		expect(GUI_COMPOSER_CSS).toContain(".gui-motion-off .gui-context-pop .gui-context-quota-bar");
		expect(STATS_PILLS_CSS).toContain(".mpstats-pill--morph-in");
	});
});
