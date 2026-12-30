import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { CommandPalette } from "../src/plugins/settings-shell/CommandPalette";
import { executeSearchAgentIntent, SEARCH_AGENT_MODEL_KEY } from "../src/plugins/settings-shell/search-agent";
import { SettingsNav } from "../src/plugins/settings-shell/SettingsNav";
import { setFieldValue } from "./input-driver";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
});

afterEach(() => {
	while (roots.length) act(() => roots.pop()?.unmount());
	while (hosts.length) hosts.pop()?.remove();
	localStorage.clear();
	setLocale(previousLocale);
});

function createMount(): { root: Root; host: HTMLDivElement } {
	const host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	return { root, host };
}

interface FakeCall {
	method: string;
	params: unknown;
}

function makeLiveRpc(
	calls: FakeCall[],
	overrides?: {
		sendError?: Error;
		resolvedOnly?: boolean;
	},
): RpcClient {
	return {
		request: (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "models.listAvailable") {
				return Promise.resolve([
					{ provider: "opencode-zen", id: "minimax-m2.5-free", name: "MiniMax M2.5", isDefault: true },
					{ provider: "anthropic", id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
				]);
			}
			if (method === "settings.get") {
				if (overrides?.resolvedOnly) {
					return Promise.resolve({
						modelRoles: {},
						resolvedRoleModels: {
							smol: { id: "minimax-m2.5-free", name: "MiniMax M2.5", efforts: [] },
						},
					});
				}
				return Promise.resolve({
					modelRoles: { smol: "opencode-zen/minimax-m2.5-free" },
				});
			}
			if (method === "settings.schema") return Promise.resolve({});
			if (method === "session.create") return Promise.resolve({ sessionId: "live-ai-sess-42" });
			if (method === "session.send") {
				if (overrides?.sendError) return Promise.reject(overrides.sendError);
				const p = params as { sessionId?: string; text?: string } | undefined;
				if (!p?.sessionId || typeof p.text !== "string" || p.text.length === 0) {
					return Promise.reject(new Error("session.send requires non-empty text"));
				}
				return Promise.resolve({ ok: true });
			}
			return Promise.resolve({ matches: [], sessions: [] });
		},
	} as unknown as RpcClient;
}

async function flush(ms = 25): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}

describe("Wave-16 Stream 16B: Live daemon RPC connection fix", () => {
	test("sends modelPattern + text to live daemon and never falsely reports disconnected", async () => {
		const calls: FakeCall[] = [];
		const rpc = makeLiveRpc(calls);
		const opened: string[] = [];

		const res = await executeSearchAgentIntent({
			query: "帮我分析为什么自动化任务没有触发",
			rpc,
			model: "opencode-zen/minimax-m2.5-free",
			cwd: "/workspace/musepi",
			onSelectSession: sid => opened.push(sid),
		});

		expect(res.ok).toBe(true);
		expect(res.kind).toBe("dispatched");
		expect(res.message).not.toContain("连接守护进程");
		expect(calls).toContainEqual({
			method: "session.create",
			params: { modelPattern: "opencode-zen/minimax-m2.5-free", cwd: "/workspace/musepi" },
		});
		const sendCall = calls.find(c => c.method === "session.send");
		expect(sendCall !== undefined).toBe(true);
		expect((sendCall?.params as { sessionId?: string; text?: string; message?: string })?.text).toContain(
			"帮我分析为什么自动化任务没有触发",
		);
		expect((sendCall?.params as { message?: string })?.message).toBeUndefined();
		expect(opened).toEqual(["live-ai-sess-42"]);
	});

	test("surfaces non-transport RPC errors without falsely claiming daemon is disconnected", async () => {
		const calls: FakeCall[] = [];
		const rpc = makeLiveRpc(calls, { sendError: new Error("Provider quota exceeded") });

		const res = await executeSearchAgentIntent({
			query: "帮我诊断模型配置",
			rpc,
			model: "opencode-zen/minimax-m2.5-free",
		});

		expect(res.ok).toBe(false);
		expect(res.kind).toBe("error");
		expect(res.message).toBe("Provider quota exceeded");
		expect(res.message).not.toContain("连接守护进程");
	});

	test("reports offline only when rpc is absent or transport is genuinely disconnected", async () => {
		const noRpc = await executeSearchAgentIntent({ query: "帮我诊断模型配置", rpc: null });
		expect(noRpc.ok).toBe(false);
		expect(noRpc.kind).toBe("offline");
		expect(noRpc.message).toContain("连接守护进程");

		const closedRpc = makeLiveRpc([], { sendError: new Error("connection closed (code 1006)") });
		const disconnected = await executeSearchAgentIntent({ query: "帮我诊断模型配置", rpc: closedRpc });
		expect(disconnected.ok).toBe(false);
		expect(disconnected.kind).toBe("offline");
		expect(disconnected.message).toContain("连接守护进程");
	});

	test("SettingsNav live AI execution dispatches to daemon and invokes onOpenSession without false offline banner", async () => {
		const calls: FakeCall[] = [];
		const rpc = makeLiveRpc(calls, { resolvedOnly: true });
		const openedSessions: string[] = [];
		const { root, host } = createMount();

		act(() => {
			root.render(
				<SettingsNav
					extTabs={[]}
					contributionsKnown={false}
					activeSection="overview"
					onSelect={() => {}}
					onBack={() => {}}
					query="帮我检查为什么定时任务没跑"
					onQueryChange={() => {}}
					onOpenSession={sid => openedSessions.push(sid)}
					cwd="/workspace/demo"
					rpc={rpc}
				/>,
			);
		});
		await flush(30);

		const runBtn = host.querySelector<HTMLButtonElement>("[data-settings-agent-run]");
		expect(runBtn === null).toBe(false);
		await act(async () => {
			runBtn!.click();
			await Promise.resolve();
			await Promise.resolve();
		});

		const status = host.querySelector(".gui-search-agent-card");
		expect(status === null).toBe(false);
		expect(status!.textContent).toContain("minimax-m2.5-free");
		expect(status!.textContent).not.toContain("连接守护进程");
		expect(calls.some(c => c.method === "session.create")).toBe(true);
		expect(calls.some(c => c.method === "session.send")).toBe(true);
		expect(openedSessions).toEqual([]);
	});
});

describe("Wave-16 Stream 16B: SettingsNav AI UX redesign & sliding thumb alignment", () => {
	test("keeps AI hint/bar outside .gui-settings-nav-scroll and hides .gui-slide-thumb cleanly while searching", async () => {
		const calls: FakeCall[] = [];
		const rpc = makeLiveRpc(calls);
		const observedTargets: Element[] = [];
		const OriginalRO = globalThis.ResizeObserver;
		class TrackingResizeObserver {
			observe(target: Element): void {
				observedTargets.push(target);
			}
			unobserve(): void {}
			disconnect(): void {}
		}
		globalThis.ResizeObserver = TrackingResizeObserver as unknown as typeof ResizeObserver;

		try {
			function Harness() {
				const [query, setQuery] = useState("");
				return (
					<SettingsNav
						extTabs={[]}
						contributionsKnown={false}
						activeSection="appearance"
						onSelect={() => {}}
						onBack={() => {}}
						query={query}
						onQueryChange={setQuery}
						rpc={rpc}
					/>
				);
			}

			const { root, host } = createMount();
			act(() => {
				root.render(<Harness />);
			});
			await flush(25);

			const scroll = host.querySelector<HTMLDivElement>(".gui-settings-nav-scroll");
			expect(scroll === null).toBe(false);
			expect(scroll!.classList.contains("gui-settings-nav-scroll--searching")).toBe(false);
			expect(observedTargets.includes(scroll!)).toBe(true);

			const activeIdle = host.querySelector<HTMLButtonElement>('[data-settings-nav-id="appearance"]');
			expect(activeIdle === null).toBe(false);
			expect(activeIdle!.getAttribute("data-thumb-active")).toBe("");

			// Click ✨ with empty query -> crisp chips + 1-line explanation render OUTSIDE .gui-settings-nav-scroll.
			const aiTrigger = host.querySelector<HTMLButtonElement>("[data-settings-ai-trigger]");
			expect(aiTrigger === null).toBe(false);
			act(() => aiTrigger!.click());
			const hint = host.querySelector("[data-settings-ai-hint]");
			expect(hint === null).toBe(false);
			expect(scroll!.contains(hint!)).toBe(false);
			const chips = [...host.querySelectorAll<HTMLButtonElement>("[data-settings-ai-chips] button")];
			expect(chips.map(c => c.textContent)).toEqual(["切换深色模式", "字体调大", "打开快捷键"]);

			// Type a query -> matching sections render inside scroll, compact AI bar sits OUTSIDE scroll,
			// and sliding thumb hides cleanly so it never overlaps section headers.
			const input = host.querySelector<HTMLInputElement>(".gui-settings-search input")!;
			act(() => {
				setFieldValue(input, "外观");
			});
			await flush(15);

			expect(scroll!.classList.contains("gui-settings-nav-scroll--searching")).toBe(true);
			const activeSearching = host.querySelector<HTMLButtonElement>('[data-settings-nav-id="appearance"]');
			expect(activeSearching === null).toBe(false);
			expect(activeSearching!.classList.contains("gui-settings-nav--active")).toBe(true);
			expect(activeSearching!.getAttribute("data-thumb-active")).toBe(null);

			const aiBar = host.querySelector("[data-settings-agent-card]");
			expect(aiBar === null).toBe(false);
			expect(scroll!.contains(aiBar!)).toBe(false);
			expect(aiBar!.textContent).toContain("问 AI 助手");
			expect(aiBar!.textContent).not.toContain("定位至「外观」");
			expect(aiBar!.textContent).toContain("↵");

			// Tiny gear button opens floating MenuPopup model picker on demand.
			expect(document.querySelector("[data-settings-agent-model-picker]") === null).toBe(true);
			const modelBtn = host.querySelector<HTMLButtonElement>("[data-settings-agent-model-trigger]")!;
			act(() => modelBtn.click());
			await flush(15);
			const popupList = document.querySelector("[data-settings-agent-model-picker]");
			expect(popupList === null).toBe(false);
			const haiku = [...popupList!.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(el =>
				el.textContent?.includes("anthropic/claude-haiku-4-5"),
			);
			expect(haiku === null).toBe(false);
			act(() => haiku!.click());
			expect(localStorage.getItem(SEARCH_AGENT_MODEL_KEY)).toBe("anthropic/claude-haiku-4-5");
		} finally {
			globalThis.ResizeObserver = OriginalRO;
		}
	});
});

describe("Wave-16 Stream 16B: CommandPalette clean footer, collapsible ⚙ 配置 drawer & Enter AI flow", () => {
	test("keeps footer uncluttered, moves search model picker into ⚙ 配置 drawer, and runs AI on Enter when only AI matches", async () => {
		const calls: FakeCall[] = [];
		const rpc = makeLiveRpc(calls);
		const openedSessions: string[] = [];
		let settingsOpened = 0;
		const { root } = createMount();

		act(() => {
			root.render(
				<CommandPalette
					open
					onClose={() => {}}
					rpc={rpc}
					sessions={[]}
					onNewSession={() => {}}
					onOpenWorkspace={() => {}}
					onSettings={() => {
						settingsOpened++;
					}}
					onToggleSidebar={() => {}}
					onToggleTerminal={() => {}}
					onTogglePreview={() => {}}
					onSelectSession={sid => openedSessions.push(sid)}
					onOpenSetting={() => {}}
				/>,
			);
		});
		await flush(30);

		// Bottom footer stays balanced: ⚙ 配置 + compact active-model pill on left, NO wide dropdown.
		const footer = document.querySelector(".gui-palette-footer");
		expect(footer === null).toBe(false);
		expect(footer!.querySelector("[data-search-agent-model-picker]") === null).toBe(true);
		const pill = footer!.querySelector("[data-palette-model-pill]");
		expect(pill === null).toBe(false);
		expect(pill!.textContent).toContain("minimax-m2.5-free");

		// Clicking ⚙ 配置 toggles the collapsible drawer containing the search model selector + Settings link.
		const configBtn = footer!.querySelector<HTMLButtonElement>(".gui-palette-config")!;
		expect(configBtn.getAttribute("aria-expanded")).toBe("false");
		act(() => configBtn.click());
		await flush(15);
		expect(configBtn.getAttribute("aria-expanded")).toBe("true");
		const drawer = document.querySelector("[data-palette-config-drawer]");
		expect(drawer === null).toBe(false);
		expect(drawer!.classList.contains("gui-palette-drawer--open")).toBe(true);
		expect(drawer!.querySelector("[data-search-agent-model-picker]") === null).toBe(false);

		// Open-ended query with only the explicit AI row -> Enter triggers live AI request cleanly!
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		act(() => {
			setFieldValue(input, "帮我诊断为什么流水线一直卡住");
		});
		await flush(20);
		expect(document.querySelectorAll("[data-palette-row]").length).toBe(1);
		const aiRow = document.querySelector("[data-palette-row]");
		expect(aiRow === null).toBe(false);
		expect(aiRow!.textContent).toContain("minimax-m2.5-free");
		expect(aiRow!.textContent).toContain("↵");

		await act(async () => {
			input.focus();
			input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(calls).toContainEqual({
			method: "session.create",
			params: { modelPattern: "opencode-zen/minimax-m2.5-free" },
		});
		expect(calls.some(c => c.method === "session.send")).toBe(true);
		expect(settingsOpened).toBe(0);
	});
});

describe("Wave-16 Stream 16B: Static guardrails", () => {
	test("owned settings-shell files use zero requestAnimationFrame calls", () => {
		const dir = path.resolve(import.meta.dir, "../src/plugins/settings-shell");
		for (const file of ["SettingsNav.tsx", "SettingsView.tsx", "CommandPalette.tsx", "search-agent.ts"]) {
			const src = fs.readFileSync(path.join(dir, file), "utf8");
			expect(src).not.toContain("requestAnimationFrame");
		}
	});
});
