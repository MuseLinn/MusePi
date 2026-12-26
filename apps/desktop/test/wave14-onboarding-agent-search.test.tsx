import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { CommandPalette } from "../src/plugins/settings-shell/CommandPalette";
import { SettingsNav } from "../src/plugins/settings-shell/SettingsNav";
import {
	normalizeProviderModelId,
	readSearchAgentModel,
	resolveNaturalSettingsIntent,
	SEARCH_AGENT_MODEL_KEY,
	searchBilingualSettings,
	writeSearchAgentModel,
} from "../src/plugins/settings-shell/search-agent";
import { setFieldValue } from "./input-driver";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	document.documentElement.removeAttribute("data-theme");
	document.documentElement.style.removeProperty("--tr-font-size");
});

afterEach(() => {
	while (roots.length) act(() => roots.pop()?.unmount());
	while (hosts.length) hosts.pop()?.remove();
	localStorage.clear();
	document.documentElement.style.removeProperty("--tr-font-size");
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

function makeFakeRpc(calls: FakeCall[]): RpcClient {
	return {
		request: (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "models.listAvailable") {
				return Promise.resolve([
					{ provider: "openai", id: "gpt-4o-mini", name: "GPT-4o mini" },
					{ provider: "anthropic", id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
					{ provider: "deepseek", id: "deepseek-chat", name: "DeepSeek Chat" },
				]);
			}
			if (method === "settings.get") {
				return Promise.resolve({
					modelRoles: {
						smol: "openai/gpt-4o-mini:low",
						default: "anthropic/claude-sonnet-4-5",
					},
				});
			}
			if (method === "settings.schema") {
				return Promise.resolve({});
			}
			if (method === "session.create") {
				return Promise.resolve({ sessionId: "agent-search-sess-1" });
			}
			if (method === "session.send") {
				return Promise.resolve({ ok: true });
			}
			if (method === "settings.set") {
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

describe("Wave-14 real-component onboarding spotlight & VoiceOrb", () => {
	test("stage tracks pointer spotlight vars (--spot-x / --spot-y) and mounts real VoiceOrb + SpotlightCards", () => {
		const { root, host } = createMount();
		act(() => {
			root.render(<OnboardingOverlay rpc={null} />);
		});

		const stage = host.querySelector<HTMLDivElement>(".gui-obo-stage-frame");
		expect(stage === null).toBe(false);
		stage!.getBoundingClientRect = () =>
			({
				left: 100,
				top: 50,
				width: 400,
				height: 300,
				right: 500,
				bottom: 350,
				x: 100,
				y: 50,
				toJSON: () => ({}),
			}) as DOMRect;

		act(() => {
			stage!.dispatchEvent(new PointerEvent("pointermove", { clientX: 240, clientY: 170, bubbles: true }));
		});
		expect(stage!.style.getPropertyValue("--spot-x")).toBe("140px");
		expect(stage!.style.getPropertyValue("--spot-y")).toBe("120px");

		// Step 3 mounts the REAL VoiceOrb (`gui-voice-orb`) in both left setup and right slice.
		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-open-onboarding", { detail: { step: 3 } }));
		});
		expect(host.querySelectorAll(".gui-voice-orb").length).toBe(2);
		expect(host.querySelectorAll(".gui-spotlight").length).toBeGreaterThanOrEqual(4);
	});
});

describe("Wave-14 bilingual settings search & deterministic intent resolver", () => {
	test("validates strict provider/id format for configurable search model", () => {
		expect(normalizeProviderModelId("gpt-4o-mini")).toBe(null);
		expect(normalizeProviderModelId("openai/gpt-4o-mini")).toBe("openai/gpt-4o-mini");
		expect(normalizeProviderModelId("openai/gpt-4o-mini:low")).toBe("openai/gpt-4o-mini");

		writeSearchAgentModel("anthropic/claude-haiku-4-5");
		expect(localStorage.getItem(SEARCH_AGENT_MODEL_KEY)).toBe("anthropic/claude-haiku-4-5");
		expect(readSearchAgentModel()).toBe("anthropic/claude-haiku-4-5");

		// Bare ids are never persisted.
		writeSearchAgentModel("claude-haiku-4-5");
		expect(localStorage.getItem(SEARCH_AGENT_MODEL_KEY)).toBe(null);
	});

	test("ranks bilingual queries and resolves compound natural-language intents", () => {
		expect(searchBilingualSettings("配置 git 账号")[0]?.section).toBe("git");
		expect(searchBilingualSettings("开启语音播报")[0]?.section).toBe("voice");
		expect(searchBilingualSettings("proxy")[0]?.section).toBe("browser");

		const compound = resolveNaturalSettingsIntent("把字体调大并切换深色模式");
		expect(compound.hasLocalActions).toBe(true);
		expect(compound.actions.map(a => a.kind)).toEqual(["theme", "fontSize"]);
		expect(compound.targetSection).toBe("appearance");
	});
});

describe("Wave-14 CommandPalette agent-driven settings search & search model picker", () => {
	test("executes compound natural-language settings intent and persists configurable search model", async () => {
		const calls: FakeCall[] = [];
		const rpc = makeFakeRpc(calls);
		const openedSettings: [string, string][] = [];
		const selectedSessions: string[] = [];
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
					onSettings={() => {}}
					onToggleSidebar={() => {}}
					onToggleTerminal={() => {}}
					onTogglePreview={() => {}}
					onSelectSession={id => selectedSessions.push(id)}
					onOpenSetting={(section, key) => openedSettings.push([section, key])}
				/>,
			);
		});
		await flush(40);

		// Footer stays sleek with a compact active-model pill; opening ⚙ 配置 reveals the model picker.
		const modelPill = document.querySelector("[data-palette-model-pill]");
		expect(modelPill === null).toBe(false);
		expect(modelPill!.textContent).toContain("gpt-4o-mini");
		expect(document.querySelector("[data-search-agent-model-picker]") === null).toBe(true);

		const configToggle = document.querySelector<HTMLButtonElement>(".gui-palette-config");
		expect(configToggle === null).toBe(false);
		act(() => configToggle!.click());
		await flush(15);

		const pickerWrap = document.querySelector("[data-search-agent-model-picker]");
		expect(pickerWrap === null).toBe(false);
		expect(pickerWrap!.textContent).toContain("openai/gpt-4o-mini");

		// Pick anthropic/claude-haiku-4-5 via GuiSelect option and verify localStorage persistence.
		const trigger = pickerWrap!.querySelector<HTMLButtonElement>("button");
		expect(trigger === null).toBe(false);
		act(() => trigger!.click());
		await flush(15);
		const haikuOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(el =>
			el.textContent?.includes("anthropic/claude-haiku-4-5"),
		);
		expect(haikuOption === null).toBe(false);
		act(() => haikuOption!.click());
		expect(localStorage.getItem(SEARCH_AGENT_MODEL_KEY)).toBe("anthropic/claude-haiku-4-5");

		// Compound natural-language settings intent: "把字体调大并切换深色模式".
		const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
		act(() => {
			setFieldValue(input, "把字体调大并切换深色模式");
		});
		await flush(20);

		const agentCard = document.querySelector("[data-search-agent-action]");
		expect(agentCard === null).toBe(false);
		expect(agentCard!.textContent).toContain("让 AI 助手定位或应用此设置");
		expect(agentCard!.textContent).toContain("切换深色模式");
		expect(agentCard!.textContent).toContain("字体调大");

		const applyBtn = agentCard!.querySelector<HTMLButtonElement>("button");
		expect(applyBtn === null).toBe(false);
		await act(async () => {
			applyBtn!.click();
			await Promise.resolve();
		});
		expect(document.documentElement.style.getPropertyValue("--tr-font-size")).toBe("17px");
		expect(localStorage.getItem("musepi-gui-font-scale")).toBe("17");
		expect(openedSettings).toEqual([["appearance", "ui.fontSize"]]);
		expect(document.querySelector("[data-search-agent-status]")?.textContent).toContain("已应用");

		// Open-ended natural-language request dispatches to daemon using the selected provider/id search model.
		act(() => {
			setFieldValue(input, "帮我检查为什么我的自动化任务没有触发");
		});
		await flush(20);
		const askBtn = document.querySelector<HTMLButtonElement>("[data-search-agent-action] button")!;
		await act(async () => {
			askBtn.click();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(calls).toContainEqual({
			method: "session.create",
			params: { modelPattern: "anthropic/claude-haiku-4-5" },
		});
		const sendCall = calls.find(c => c.method === "session.send");
		expect(sendCall !== undefined).toBe(true);
		expect((sendCall?.params as { sessionId?: string; text?: string })?.sessionId).toBe("agent-search-sess-1");
		expect((sendCall?.params as { text?: string })?.text).toContain("帮我检查为什么我的自动化任务没有触发");
		expect(selectedSessions).toEqual(["agent-search-sess-1"]);
	});
});

describe("Wave-14 SettingsNav bilingual search & agent-driven action card", () => {
	test("filters bilingual settings and applies voice/git natural-language intents with model picker", async () => {
		const calls: FakeCall[] = [];
		const rpc = makeFakeRpc(calls);
		const selectedSections: string[] = [];
		const selectedRows: [string, string][] = [];
		const { root, host } = createMount();

		const extTabs = [
			{ slot: "settings.section", id: "appearance" },
			{ slot: "settings.section", id: "git" },
			{ slot: "settings.section", id: "voice" },
		] as unknown as Parameters<typeof SettingsNav>[0]["extTabs"];

		const renderNav = (query: string) => {
			act(() => {
				root.render(
					<SettingsNav
						extTabs={extTabs}
						activeSection="appearance"
						onSelect={id => selectedSections.push(String(id))}
						onBack={() => {}}
						query={query}
						onQueryChange={() => {}}
						onSelectRow={(section, key) => selectedRows.push([section, key])}
						rpc={rpc}
					/>,
				);
			});
		};

		// 1. Bilingual query "开启语音播报" finds Voice section + surfaces compact AI bar + applies tts.autoRead.
		renderNav("开启语音播报");
		await flush(30);
		expect(host.textContent).toContain("语音");
		const card = host.querySelector("[data-settings-agent-card]");
		expect(card === null).toBe(false);
		const modelTrigger = host.querySelector<HTMLButtonElement>("[data-settings-agent-model-trigger]");
		expect(modelTrigger === null).toBe(false);
		act(() => modelTrigger!.click());
		await flush(15);
		expect(document.querySelector("[data-settings-agent-model-picker]") === null).toBe(false);
		act(() => modelTrigger!.click());

		const runBtn = card!.querySelector<HTMLButtonElement>("[data-settings-agent-run]");
		expect(runBtn === null).toBe(false);
		expect(runBtn!.textContent).toContain("开启语音播报");
		await act(async () => {
			runBtn!.click();
			await Promise.resolve();
		});
		expect(calls).toContainEqual({
			method: "settings.set",
			params: { key: "tts.autoRead", value: true },
		});
		expect(selectedRows).toEqual([["voice", "tts.autoRead"]]);
		expect(host.querySelector("[data-settings-agent-status]")?.textContent).toContain("开启语音播报");

		// 2. Bilingual routing query "配置 git 账号" surfaces Git section and navigates directly on click.
		renderNav("配置 git 账号");
		await flush(20);
		expect(host.textContent).toContain("Git");
		const gitBtn = host.querySelector<HTMLButtonElement>("[data-settings-agent-run]");
		expect(gitBtn === null).toBe(false);
		expect(gitBtn!.textContent).toContain("定位至");
		await act(async () => {
			gitBtn!.click();
			await Promise.resolve();
		});
		expect(selectedSections).toContain("git");
	});
});
