import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, type RpcClient, setLocale } from "@musepi/client-core";
import { STATS_MODE_EVENT, STATS_MODE_KEY } from "@musepi/client-ui-composer/src/composer/stats-pills";
import {
	ACTIONABLE_SETTINGS_CATALOG,
	applyCatalogProposal,
	buildSearchAgentPrompt,
	getActionableSetting,
	parseSearchAgentJson,
	runLiveSearchAgent,
} from "../src/plugins/settings-shell/search-agent";

let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	document.documentElement.classList.remove("gui-chat-no-caret");
	document.documentElement.removeAttribute("data-interface-layout");
});

afterEach(() => {
	localStorage.clear();
	document.documentElement.classList.remove("gui-chat-no-caret");
	document.documentElement.removeAttribute("data-interface-layout");
	setLocale(previousLocale);
});

describe("ACTIONABLE_SETTINGS_CATALOG", () => {
	test("exposes composerStats (性能与用量胶囊) bound to STATS_MODE_KEY and STATS_MODE_EVENT", async () => {
		const def = getActionableSetting("composerStats");
		expect(def).toBeDefined();
		expect(def!.settingKey).toBe(STATS_MODE_KEY);
		expect(def!.settingKey).toBe("musepi-gui-stats-mode");
		expect(def!.control).toBe("segmented");
		expect(def!.readCurrent()).toBe("detailed");

		let eventFired = 0;
		const onMode = () => {
			eventFired++;
		};
		window.addEventListener(STATS_MODE_EVENT, onMode);
		try {
			expect(await applyCatalogProposal("composerStats", "compact")).toBe(true);
			expect(localStorage.getItem(STATS_MODE_KEY)).toBe("compact");
			expect(def!.readCurrent()).toBe("compact");
			expect(eventFired).toBe(1);
		} finally {
			window.removeEventListener(STATS_MODE_EVENT, onMode);
		}
	});

	test("reads and persists real catalog settings (fontSize, layout, voiceAutoRead, notifications, sessionTabs, caret)", async () => {
		const rpcCalls: Array<{ method: string; params: unknown }> = [];
		const fakeRpc = {
			request: (method: string, params?: unknown) => {
				rpcCalls.push({ method, params });
				return Promise.resolve({ ok: true });
			},
		} as unknown as RpcClient;

		expect(await applyCatalogProposal("fontSize", 17)).toBe(true);
		expect(localStorage.getItem("musepi-gui-font-scale")).toBe("17");
		expect(getActionableSetting("fontSize")?.readCurrent()).toBe(17);

		expect(await applyCatalogProposal("interfaceLayout", "knowledge")).toBe(true);
		expect(localStorage.getItem("musepi-gui-interface-layout")).toBe("knowledge");
		expect(document.documentElement.dataset.interfaceLayout).toBe("knowledge");

		expect(await applyCatalogProposal("voiceAutoRead", true, fakeRpc)).toBe(true);
		expect(localStorage.getItem("omp.collab.tts.autoRead")).toBe("1");
		expect(getActionableSetting("voiceAutoRead")?.readCurrent()).toBe(true);
		expect(rpcCalls).toContainEqual({ method: "settings.set", params: { key: "tts.autoRead", value: true } });

		expect(await applyCatalogProposal("notifications", false)).toBe(true);
		expect(localStorage.getItem("musepi-gui-notify")).toBe("0");
		expect(getActionableSetting("notifications")?.readCurrent()).toBe(false);

		expect(await applyCatalogProposal("sessionTabs", true)).toBe(true);
		expect(localStorage.getItem("musepi-gui-session-tabs")).toBe("1");
		expect(getActionableSetting("sessionTabs")?.readCurrent()).toBe(true);

		expect(await applyCatalogProposal("streamingCaret", false)).toBe(true);
		expect(localStorage.getItem("musepi-gui-chat-caret")).toBe("0");
		expect(document.documentElement.classList.contains("gui-chat-no-caret")).toBe(true);
		expect(getActionableSetting("streamingCaret")?.readCurrent()).toBe(false);

		expect(ACTIONABLE_SETTINGS_CATALOG.length).toBeGreaterThanOrEqual(9);
	});
});

describe("parseSearchAgentJson & buildSearchAgentPrompt", () => {
	test("parses fenced JSON proposal and drops unknown keys/sections", () => {
		const raw = [
			"Here is the update:",
			"```json",
			JSON.stringify({
				kind: "proposal",
				reply: "建议将性能与用量胶囊切换为简洁模式",
				proposals: [
					{ key: "composerStats", value: "compact", reason: "减少底部信息密度" },
					{ key: "nonexistentSetting", value: true },
					{ key: "fontSize", value: "17" },
				],
				section: "appearance",
			}),
			"```",
		].join("\n");

		const parsed = parseSearchAgentJson(raw);
		expect(parsed?.kind).toBe("proposal");
		expect(parsed?.proposals).toEqual([
			{ key: "composerStats", value: "compact", reason: "减少底部信息密度" },
			{ key: "fontSize", value: 17 },
		]);
		expect(parsed?.section).toBe("appearance");
	});

	test("parses inline JSON answer and navigate payloads and degrades plain text to answer", () => {
		const answer = parseSearchAgentJson(
			'prefix {"kind":"answer","reply":"你可以直接搜索设置项或让我调整外观。"} suffix',
		);
		expect(answer).toEqual({
			kind: "answer",
			reply: "你可以直接搜索设置项或让我调整外观。",
			proposals: [],
		});

		const nav = parseSearchAgentJson(JSON.stringify({ kind: "navigate", reply: "打开用量统计", section: "usage" }));
		expect(nav).toEqual({
			kind: "navigate",
			reply: "打开用量统计",
			proposals: [],
			section: "usage",
		});

		const invalidNav = parseSearchAgentJson(JSON.stringify({ kind: "navigate", reply: "无效", section: "bogus" }));
		expect(invalidNav?.kind).toBe("answer");

		const plain = parseSearchAgentJson("可以直接输入自然语言调整主题或字号。");
		expect(plain).toEqual({
			kind: "answer",
			reply: "可以直接输入自然语言调整主题或字号。",
			proposals: [],
		});
	});

	test("buildSearchAgentPrompt embeds live current values including composerStats", () => {
		localStorage.setItem(STATS_MODE_KEY, "compact");
		const prompt = buildSearchAgentPrompt("把性能与用量胶囊改为详细", "zh-CN");
		expect(prompt).toContain("composerStats");
		expect(prompt).toContain('current="compact"');
		expect(prompt).toContain("把性能与用量胶囊改为详细");
	});
});

describe("runLiveSearchAgent", () => {
	test("handles live stream message_end reply and cleans up ephemeral session", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const listeners = new Set<(event: { kind: string; seq: number; sessionId?: string; payload: unknown }) => void>();
		const rpc = {
			addEventListener: (
				fn: (event: { kind: string; seq: number; sessionId?: string; payload: unknown }) => void,
			) => {
				listeners.add(fn);
				return () => listeners.delete(fn);
			},
			request: (method: string, params?: unknown) => {
				calls.push({ method, params });
				if (method === "session.create") return Promise.resolve({ sessionId: "ephemeral-1" });
				if (method === "session.subscribe") return Promise.resolve({ ok: true });
				if (method === "session.send") {
					setTimeout(() => {
						for (const fn of listeners) {
							fn({
								kind: "event",
								seq: 1,
								sessionId: "ephemeral-1",
								payload: {
									type: "message_end",
									message: {
										role: "assistant",
										content: JSON.stringify({
											kind: "proposal",
											reply: "切换性能与用量胶囊为简洁模式",
											proposals: [{ key: "composerStats", value: "compact" }],
										}),
									},
								},
							});
						}
					}, 10);
					return Promise.resolve({ ok: true });
				}
				return Promise.resolve({ ok: true });
			},
		} as unknown as RpcClient;

		const res = await runLiveSearchAgent({
			query: "把性能与用量胶囊调成简洁",
			rpc,
			model: "openai/gpt-4o-mini",
			timeoutMs: 2000,
			pollMs: 500,
		});

		expect(res?.status).toBe("proposal");
		if (res?.status === "proposal") {
			expect(res.model).toBe("openai/gpt-4o-mini");
			expect(res.proposals).toEqual([{ key: "composerStats", value: "compact" }]);
		}
		expect(calls.some(c => c.method === "session.close")).toBe(true);
		expect(calls.some(c => c.method === "session.delete")).toBe(true);
	});

	test("falls back to history.messages polling when stream event is absent", async () => {
		let polled = 0;
		const calls: string[] = [];
		const rpc = {
			request: (method: string) => {
				calls.push(method);
				if (method === "session.create") return Promise.resolve({ sessionId: "ephemeral-poll" });
				if (method === "history.messages") {
					polled++;
					return Promise.resolve([
						{ role: "user", content: "prompt" },
						{
							role: "assistant",
							content: [
								{ type: "text", text: '{"kind":"answer","reply":"这里可以搜索设置或让 AI 修改配置。"}' },
							],
						},
					]);
				}
				return Promise.resolve({ ok: true });
			},
		} as unknown as RpcClient;

		const res = await runLiveSearchAgent({
			query: "这里能做什么？",
			rpc,
			model: "anthropic/claude-haiku-4-5",
			timeoutMs: 2000,
			pollMs: 15,
		});

		expect(polled).toBeGreaterThanOrEqual(1);
		expect(res).toEqual({
			status: "answer",
			query: "这里能做什么？",
			model: "anthropic/claude-haiku-4-5",
			reply: "这里可以搜索设置或让 AI 修改配置。",
		});
		expect(calls).toContain("session.close");
		expect(calls).toContain("session.delete");
	});

	test("returns honest offline status with localFallback instead of disguising regex as AI", async () => {
		const res = await runLiveSearchAgent({
			query: "切换深色模式",
			rpc: null,
			model: "openai/gpt-4o-mini",
		});

		expect(res?.status).toBe("offline");
		if (res?.status === "offline") {
			expect(res.localFallback?.hasLocalActions).toBe(true);
			expect(res.localFallback?.actions[0]?.kind).toBe("theme");
		}
	});

	test("aborts cleanly and calls session.abort/close/delete", async () => {
		const calls: string[] = [];
		const controller = new AbortController();
		const rpc = {
			request: (method: string) => {
				calls.push(method);
				if (method === "session.create") return Promise.resolve({ sessionId: "ephemeral-abort" });
				return Promise.resolve({ ok: true });
			},
		} as unknown as RpcClient;

		const pending = runLiveSearchAgent({
			query: "这里能做什么？",
			rpc,
			model: "openai/gpt-4o-mini",
			signal: controller.signal,
			timeoutMs: 5000,
			pollMs: 500,
		});
		setTimeout(() => controller.abort(), 15);
		const res = await pending;
		expect(res).toBeNull();
		expect(calls).toContain("session.abort");
		expect(calls).toContain("session.close");
		expect(calls).toContain("session.delete");
	});
});
