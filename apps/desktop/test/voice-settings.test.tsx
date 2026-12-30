import "./happy-dom-shim"; // MUST be first: component module graphs define HTMLElement subclasses at evaluation time.
import { afterAll, describe, expect, test } from "bun:test";
import { setLocale, t, tLoose } from "@musepi/client-core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { GlobalDictationSettings } from "../src/plugins/settings-voice/global-dictation";
import { VoiceRuntimeCard } from "../src/plugins/settings-voice/voice-runtime-card";
import "@musepi/client-ui-composer/src/i18n-voice";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	MockAssistantRow,
	MockConversationPreview,
	MockUserRow,
} from "@musepi/client-ui-conversation/src/client/MockConversationPreview";
import type { RpcClient, StreamEvent } from "../src/lib/rpc";
import { SpeakAction, StreamPreviewAction, TtsModelPickerCard, VoiceSection } from "../src/plugins/settings-voice/page";

/**
 * Voice settings contracts (2026-09-28):
 *
 * 1. 朗读模型卡 (TtsModelPickerCard = SpeechModelPicker over the tts.*
 *    endpoints): a radio row per local TTS tier; selecting a row writes
 *    `tts.localModel` and NEVER auto-downloads (synthesis falls back across
 *    tiers by text script, so an uncached pick still reads aloud — the
 *    per-row download button is the only fetch trigger); the button fires
 *    `tts.modelDownload`, progress rides the global `tts.download*` event
 *    stream, and cached tiers render a ready marker instead of a button.
 * 2. 语音测试共用模拟会话视图 (MockConversationPreview + SpeakAction): the
 *    dictation result renders as a mock USER message in the transcript
 *    bubble styling (tr-row--user → tr-md), the assembled preview carries
 *    the 活动 fold summary row and the mock composer, and the read-aloud
 *    entry (tr-action) on the assistant row synthesizes through the
 *    existing tts.synthesize channel with the live schema values.
 */

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

/** Minimal RpcClient double: records requests, replays canned responses,
 *  lets tests push global-stream events (the tts.download* channel). */
class FakeRpc {
	requests: { method: string; params: unknown }[] = [];
	#handlers = new Set<(event: StreamEvent) => void>();
	responses = new Map<string, unknown>();

	request<T>(method: string, params?: unknown): Promise<T> {
		this.requests.push({ method, params: params ?? {} });
		return Promise.resolve(this.responses.get(method) as T);
	}

	addEventListener(handler: (event: StreamEvent) => void): () => void {
		this.#handlers.add(handler);
		return () => this.#handlers.delete(handler);
	}

	emit(payload: unknown): void {
		for (const handler of this.#handlers) handler({ kind: "event", seq: 1, payload });
	}

	calls(method: string): unknown[] {
		return this.requests.filter(r => r.method === method).map(r => r.params);
	}
}

const asRpc = (fake: FakeRpc): RpcClient | null => fake as unknown as RpcClient;

function statusResponse(): Record<string, unknown> {
	return {
		models: [
			{
				key: "kokoro",
				label: "Kokoro-82M",
				cached: true,
				voices: [
					{ id: "af_heart", label: "心音" },
					{ id: "am_michael", label: "Michael" },
				],
			},
			{ key: "melotts-zh", label: "MeloTTS 中文", cached: false, voices: [{ id: "0", label: "中文女声" }] },
		],
		defaultKey: "kokoro",
	};
}

describe("朗读模型卡 (TtsModelPickerCard)", () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);

	function mount(fake: FakeRpc): void {
		act(() => {
			root.render(createElement(TtsModelPickerCard, { rpc: asRpc(fake) }));
		});
	}

	test("renders one radio row per TTS tier: cached tier shows ready, uncached shows download", async () => {
		const fake = new FakeRpc();
		fake.responses.set("tts.modelStatus", statusResponse());
		fake.responses.set("settings.get", { "tts.localModel": "kokoro" });
		mount(fake);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		const rows = host.querySelectorAll(".gui-stt-row");
		expect(rows.length).toBe(2);
		const kokoro = rows[0]!;
		const melotts = rows[1]!;
		// Cached tier → ready marker + delete action, never a download button.
		expect(kokoro.querySelector(".gui-stt-row-ready") === null).toBe(false);
		expect(kokoro.querySelector("button.gui-pbtn")?.textContent).toContain("删除模型");
		// Uncached tier → an enabled download button.
		const downloadBtn = melotts.querySelector<HTMLButtonElement>("button.gui-pbtn");
		expect(downloadBtn === null).toBe(false);
		expect(downloadBtn!.disabled).toBe(false);
		// Real registry values surface as the row labels.
		expect(melotts.textContent).toContain("MeloTTS 中文");
		expect(fake.calls("tts.modelStatus")).toEqual([{}]);
	});

	test("selecting a row writes settings.set tts.localModel and does NOT auto-download", async () => {
		const fake = new FakeRpc();
		fake.responses.set("tts.modelStatus", statusResponse());
		fake.responses.set("settings.get", { "tts.localModel": "kokoro" });
		mount(fake);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		const melotts = host.querySelectorAll(".gui-stt-row")[1]!;
		const radio = melotts.querySelector<HTMLInputElement>("input[type=radio]")!;
		act(() => {
			radio.click();
		});
		expect(fake.calls("settings.set")).toEqual([{ key: "tts.localModel", value: "melotts-zh" }]);
		// TTS never auto-fetches: synthesis falls back across tiers by text
		// script, so an uncached pick still reads aloud through the other
		// model — the per-row download button is the only fetch trigger.
		expect(fake.calls("tts.modelDownload")).toEqual([]);
	});

	test("the download button fires tts.modelDownload and progress rides the global event stream", async () => {
		const fake = new FakeRpc();
		fake.responses.set("tts.modelStatus", statusResponse());
		fake.responses.set("settings.get", { "tts.localModel": "kokoro" });
		mount(fake);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		const melotts = host.querySelectorAll(".gui-stt-row")[1]!;
		act(() => {
			melotts.querySelector<HTMLButtonElement>("button.gui-pbtn")!.click();
		});
		expect(fake.calls("tts.modelDownload")).toEqual([{ modelKey: "melotts-zh" }]);
		// The row immediately switches to its progress presentation.
		expect(melotts.querySelector(".gui-stt-row-progress") === null).toBe(false);
		// A later progress tick advances the bar (event-stream channel).
		act(() => {
			fake.emit({ type: "tts.downloadProgress", modelKey: "melotts-zh", percent: 42 });
		});
		const progressRow = melotts.querySelector(".gui-stt-row-progress");
		expect(progressRow === null).toBe(false);
		expect(progressRow!.textContent).toContain("42%");
	});

	test("the selected tier expands its wire-reported voice catalog; picking one writes tts.localVoice", async () => {
		const fake = new FakeRpc();
		fake.responses.set("tts.modelStatus", statusResponse());
		fake.responses.set("settings.get", { "tts.localModel": "kokoro", "tts.localVoice": "af_heart" });
		mount(fake);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		const kokoro = host.querySelectorAll(".gui-stt-row")[0]!;
		const group = kokoro.querySelector<HTMLDivElement>(".gui-stt-voices");
		expect(group === null).toBe(false);
		expect(group!.getAttribute("role")).toBe("radiogroup");
		const radios = group!.querySelectorAll<HTMLInputElement>("input[type=radio]");
		expect(radios.length).toBe(2);
		// Seed: the live setting (af_heart) is checked, not merely the first row.
		expect(radios[0]!.checked).toBe(true);
		act(() => {
			radios[1]!.click();
		});
		expect(fake.calls("settings.set")).toEqual([{ key: "tts.localVoice", value: "am_michael" }]);
		// Unselected tiers never show a voice list.
		const melotts = host.querySelectorAll(".gui-stt-row")[1]!;
		expect(melotts.querySelector(".gui-stt-voices") === null).toBe(true);
	});

	test("selecting the MeloTTS row expands its single-speaker catalog as the voice default", async () => {
		const fake = new FakeRpc();
		fake.responses.set("tts.modelStatus", statusResponse());
		fake.responses.set("settings.get", { "tts.localModel": "kokoro" });
		mount(fake);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		const melotts = host.querySelectorAll(".gui-stt-row")[1]!;
		act(() => {
			melotts.querySelector<HTMLInputElement>("input[type=radio]")!.click();
		});
		// The voice sub-list appears on the newly selected row, seeded to the
		// catalog's first (only) voice — melotts-zh is a single-speaker model.
		const group = melotts.querySelector(".gui-stt-voices");
		expect(group === null).toBe(false);
		const radios = group!.querySelectorAll<HTMLInputElement>("input[type=radio]");
		expect(radios.length).toBe(1);
		expect(radios[0]!.checked).toBe(true);
		expect(group!.textContent).toContain("中文女声");
	});

	test("kokoro-zh groups bilingual voices and auditions a clicked voice when cached", async () => {
		const prevAudioContext = globalThis.AudioContext;
		class StubAudioContext {
			currentTime = 0;
			destination = {};
			async resume() {}
			async suspend() {}
			createGain() {
				return { gain: { value: 1 }, connect: () => {} };
			}
			createBuffer(_c: number, _l: number, _sr: number) {
				return { duration: 0.02, copyToChannel: () => {} };
			}
			createBufferSource() {
				return {
					buffer: null,
					playbackRate: { value: 1 },
					onended: null as (() => void) | null,
					connect: () => {},
					start: () => {},
					stop: () => {},
				};
			}
		}
		Object.defineProperty(globalThis, "AudioContext", {
			value: StubAudioContext,
			configurable: true,
			writable: true,
		});
		try {
			const fake = new FakeRpc();
			fake.responses.set("tts.modelStatus", {
				models: [
					{
						key: "kokoro-zh",
						label: "Kokoro-82M 中文",
						cached: true,
						voices: [
							{ id: "zf_001", label: "清音 · 女声 01", gender: "female", lang: "zh" },
							{ id: "zf_002", label: "温润 · 女声 02", gender: "female", lang: "zh" },
							{ id: "zm_009", label: "沉稳 · 男声 09", gender: "male", lang: "zh" },
							{ id: "af_maple", label: "Maple · 美式女声", gender: "female", lang: "en" },
						],
					},
					{ key: "kokoro", label: "Kokoro-82M", cached: false, voices: [{ id: "af_heart", label: "Heart" }] },
					{
						key: "melotts-zh",
						label: "MeloTTS 中文",
						cached: false,
						voices: [{ id: "default", label: "中文女声" }],
					},
				],
				defaultKey: "kokoro-zh",
			});
			fake.responses.set("settings.get", {
				"tts.localModel": "kokoro-zh",
				"tts.localVoice": "zf_001",
				"tts.rate": 1.1,
			});
			fake.responses.set("tts.synthesize", {
				audioBase64: "AAAA",
				encoding: "pcm16le",
				sampleRate: 24_000,
				rateApplied: true,
			});
			mount(fake);
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 0));
			});
			const kokoroZh = host.querySelectorAll(".gui-stt-row")[0]!;
			const groups = kokoroZh.querySelectorAll(".gui-stt-voices-group");
			expect(groups.length).toBe(3);
			expect(kokoroZh.textContent).toContain("点击音色即可试听");

			const radios = kokoroZh.querySelectorAll<HTMLInputElement>(".gui-stt-voices input[type=radio]");
			act(() => {
				radios[1]!.click();
			});
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 20));
			});
			expect(fake.calls("settings.set")).toEqual([{ key: "tts.localVoice", value: "zf_002" }]);
			expect(fake.calls("tts.synthesize")).toEqual([
				expect.objectContaining({ modelKey: "kokoro-zh", voice: "zf_002", rate: 1.1 }),
			]);
		} finally {
			Object.defineProperty(globalThis, "AudioContext", {
				value: prevAudioContext,
				configurable: true,
				writable: true,
			});
		}
	});
});

describe("语音测试共用模拟会话视图", () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);

	test("dictation result renders as a transcript user message (bubble + same markdown renderer)", () => {
		act(() => {
			root.render(createElement(MockUserRow, { markdown: "帮我总结一下 **测试** 结果" }));
		});
		const row = host.querySelector(".tr-row--user");
		expect(row === null).toBe(false);
		// The bubble styling hook (.tr-row--user .tr-body > .tr-md) applies:
		// the markdown root is a DIRECT tr-md child of tr-body.
		const md = row!.querySelector(".tr-body > .tr-md");
		expect(md === null).toBe(false);
		expect(md!.textContent).toContain("帮我总结一下");
		expect(md!.textContent).toContain("测试");
	});

	test("the assembled preview carries user row + 活动 fold + assistant row + composer", () => {
		act(() => {
			root.render(createElement(MockConversationPreview, null));
		});
		expect(host.querySelector(".tr-row--user") === null).toBe(false);
		expect(host.querySelector(".tr-round-fold") === null).toBe(false);
		expect(host.querySelector(".tr-row--assistant") === null).toBe(false);
		expect(host.querySelector(".gui-effect-preview-composer") === null).toBe(false);
	});

	test("read-aloud action on the assistant row synthesizes via tts.synthesize with live schema values", async () => {
		const fake = new FakeRpc();
		fake.responses.set("settings.get", { "tts.localVoice": "af_heart", "tts.rate": 1, "tts.inputMode": "sanitize" });
		fake.responses.set("tts.synthesize", { audio: null, sampleRate: 0 });
		const markdown = "已经改好了，简单说两个要点：";
		act(() => {
			root.render(
				createElement(MockAssistantRow, {
					markdown,
					showAvatar: false,
					actions: createElement(SpeakAction, { rpc: asRpc(fake), markdown }),
				}),
			);
		});
		// Read-aloud entry = the message-stream button (tr-action), which
		// reads live schema values then synthesizes through the daemon.
		const speakBtn = host.querySelector<HTMLButtonElement>("button.tr-action");
		expect(speakBtn === null).toBe(false);
		act(() => {
			speakBtn!.click();
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		const get = fake.calls("settings.get")[0] as { keys: string[] };
		expect(get.keys).toEqual([
			"providers.tts",
			"tts.edgeVoice",
			"tts.geminiVoice",
			"tts.localVoice",
			"tts.rate",
			"tts.inputMode",
			"tts.enhanced",
		]);
		const synth = fake.calls("tts.synthesize")[0] as { text: string };
		expect(typeof synth.text).toBe("string");
		expect(synth.text.length).toBeGreaterThan(0);
	});

	test("a synthesis failure turns the read-aloud button into the error state with the reason", async () => {
		const fake = new FakeRpc();
		fake.responses.set("settings.get", { "tts.localVoice": "af_heart", "tts.rate": 1, "tts.inputMode": "sanitize" });
		// Worker-shaped failure: audio null + actionable error text from the daemon.
		fake.responses.set("tts.synthesize", {
			audio: null,
			sampleRate: 0,
			error: "Failed to download model.onnx: HTTP 404",
		});
		const markdown = "已经改好了。";
		act(() => {
			root.render(
				createElement(MockAssistantRow, {
					markdown,
					showAvatar: false,
					actions: createElement(SpeakAction, { rpc: asRpc(fake), markdown }),
				}),
			);
		});
		const speakBtn = host.querySelector<HTMLButtonElement>("button.tr-action")!;
		act(() => {
			speakBtn.click();
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		// Error presentation contract: red state class, warning icon, reason in title.
		expect(speakBtn.classList.contains("tr-action--error")).toBe(true);
		expect(speakBtn.title).toBe("Failed to download model.onnx: HTTP 404");
		expect(speakBtn.querySelector("svg path") === null).toBe(false);
	});
});

describe("voice settings schema", () => {
	test("reads the shared voice Speech group beside model management", async () => {
		const fake = new FakeRpc();
		fake.responses.set("settings.schema", {
			voice: [
				{ key: "stt.enabled", type: "boolean", default: true, ui: { group: "Speech", label: "Speech-to-Text" } },
				{
					key: "dictation.globalTrigger",
					type: "enum",
					default: "toggle",
					ui: { group: "Speech", label: "Global dictation trigger" },
				},
			],
		});
		fake.responses.set("settings.get", {});
		fake.responses.set("voice.speakerStatus", { hasProfile: false });
		fake.responses.set("stt.modelStatus", { models: [], downloads: [], defaultKey: "balanced" });
		fake.responses.set("tts.modelStatus", { models: [], downloads: [], defaultKey: "kokoro" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		act(() => root.render(createElement(VoiceSection, { rpc: asRpc(fake) })));
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(host.textContent).toContain("语音转文字");
		expect(host.textContent).not.toContain("Global dictation trigger");
		const schemaCalls = fake.calls("settings.schema") as { tabs?: string[] }[];
		expect(schemaCalls.length).toBeGreaterThan(0);
		expect(schemaCalls.every(call => call.tabs?.includes("voice"))).toBe(true);
		act(() => root.unmount());
		host.remove();
	});

	test("disabled voice packages hide dependent rows and retain their enable actions", async () => {
		const fake = new FakeRpc();
		fake.responses.set("settings.schema", {
			voice: [
				{ key: "stt.enabled", type: "boolean", default: true, ui: { group: "Speech", label: "Speech-to-Text" } },
				{ key: "providers.tts", type: "enum", default: "auto", ui: { group: "Speech", label: "TTS Provider" } },
				{ key: "speech.enabled", type: "boolean", default: false, ui: { group: "Speech", label: "Vocalization" } },
				{ key: "live.voice", type: "enum", default: "alloy", ui: { group: "Speech", label: "Live Voice" } },
			],
		});
		fake.responses.set("settings.get", {});
		fake.responses.set("voice.speakerStatus", { hasProfile: false });
		fake.responses.set("extensions.list", {
			extensions: [
				{ id: "stt", state: "disabled", components: [] },
				{ id: "tts", state: "disabled", components: [] },
			],
			tabs: [],
			providers: [],
			components: [],
			toolViews: [],
			statusBarSegments: [],
			slots: { exact: [], prefixes: [] },
		});
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		act(() => root.render(createElement(VoiceSection, { rpc: asRpc(fake) })));
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		// Default tab (语音输入): STT rows hidden, single STT enable action.
		expect(host.textContent).not.toContain("语音转文字");
		const sttButtons = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(button =>
			button.textContent?.includes("启用语音插件"),
		);
		expect(sttButtons).toHaveLength(1);
		act(() => sttButtons[0]?.click());
		expect(fake.calls("extensions.setEnabled")).toEqual([{ id: "stt", enabled: true }]);

		// Switch to 语音朗读 tab: live.voice stays visible, TTS rows hidden, single TTS enable action.
		const readAloudTab = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button =>
			button.textContent?.includes("语音朗读"),
		);
		expect(readAloudTab !== undefined).toBe(true);
		act(() => readAloudTab?.click());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(host.textContent).toContain("实时语音");
		expect(host.textContent).not.toContain("TTS Provider");
		expect(host.textContent).not.toContain("Vocalization");
		const ttsButtons = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(button =>
			button.textContent?.includes("启用语音插件"),
		);
		expect(ttsButtons).toHaveLength(1);
		act(() => ttsButtons[0]?.click());
		expect(fake.calls("extensions.setEnabled")).toEqual([
			{ id: "stt", enabled: true },
			{ id: "tts", enabled: true },
		]);
		act(() => root.unmount());
		host.remove();
	});

	test("tts.readMode appears only when tts.autoRead is enabled", async () => {
		const fake = new FakeRpc();
		fake.responses.set("settings.schema", {
			voice: [
				{
					key: "tts.autoRead",
					type: "boolean",
					default: false,
					ui: { group: "Speech", label: "Auto-read new replies" },
				},
				{
					key: "tts.readMode",
					type: "enum",
					default: "assistant",
					ui: {
						group: "Speech",
						label: "Speech Vocalization Mode",
						condition: "ttsAutoReadActive",
						options: [
							{ value: "all", label: "All (messages + thinking)" },
							{ value: "assistant", label: "Assistant messages" },
							{ value: "yield", label: "Final message only" },
						],
					},
				},
			],
		});
		fake.responses.set("settings.get", { "tts.autoRead": false, "tts.readMode": "assistant" });
		fake.responses.set("voice.speakerStatus", { hasProfile: false });
		fake.responses.set("tts.modelStatus", { models: [], downloads: [], defaultKey: "kokoro" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		act(() => root.render(createElement(VoiceSection, { rpc: asRpc(fake) })));
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		const readAloudTab = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button =>
			button.textContent?.includes("语音朗读"),
		);
		expect(readAloudTab !== undefined).toBe(true);
		act(() => readAloudTab?.click());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(host.querySelector('[data-setting-key="tts.autoRead"]') !== null).toBe(true);
		const readModeCollapse = host
			.querySelector('[data-setting-key="tts.readMode"]')
			?.closest<HTMLElement>(".gui-collapse");
		expect(readModeCollapse?.getAttribute("aria-hidden")).toBe("true");

		const autoReadSwitch = host.querySelector<HTMLButtonElement>('[data-setting-key="tts.autoRead"] [role="switch"]');
		expect(autoReadSwitch !== null).toBe(true);
		await act(async () => {
			autoReadSwitch?.click();
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(fake.calls("settings.set")).toContainEqual({ key: "tts.autoRead", value: true });
		expect(readModeCollapse?.getAttribute("aria-hidden")).toBe("false");
		act(() => root.unmount());
		host.remove();
	});

	test("host dictionary copy wins where the voice overlay used to shadow it", () => {
		try {
			setLocale("en-US");
			expect(t("voice plugin enable")).toBe("Enable voice plugin");
			setLocale("zh-CN");
			expect(t("voice plugin enable")).toBe("启用语音插件");
			// Keys the host dictionary lacks still resolve from the retained
			// overlay (this file imports i18n-voice at module load).
			expect(tLoose("speech recognition model")).toBe("语音识别模型");
		} finally {
			setLocale("zh-CN");
		}
	});
});

describe("local model management", () => {
	test("deletes a cached model after confirmation without starting a download", async () => {
		const fake = new FakeRpc();
		fake.responses.set("tts.modelStatus", statusResponse());
		fake.responses.set("settings.get", { "tts.localModel": "kokoro" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		act(() =>
			root.render(createElement(PromptProvider, null, createElement(TtsModelPickerCard, { rpc: asRpc(fake) }))),
		);
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		const row = host.querySelectorAll(".gui-stt-row")[0]!;
		act(() => row.querySelector<HTMLButtonElement>("button.gui-pbtn")!.click());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 0));
		});
		const dialog = document.body.querySelector('[role="dialog"]')!;
		const confirm = [...dialog.querySelectorAll("button")].find(button => button.textContent?.trim() === "删除模型")!;
		await act(async () => confirm.click());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 220));
		});
		expect(fake.calls("tts.modelDelete")).toEqual([{ modelKey: "kokoro" }]);
		expect(fake.calls("tts.modelDownload")).toEqual([]);
		act(() => root.unmount());
		host.remove();
	});
});

describe("streaming read-aloud preview", () => {
	test("feeds the sample as deltas into the incremental speaker", async () => {
		const fake = new FakeRpc();
		fake.responses.set("settings.get", {
			"tts.localVoice": "af_heart",
			"tts.rate": 1,
			"tts.inputMode": "sanitize",
		});
		fake.responses.set("tts.synthesize", { audio: null, sampleRate: 0, error: "stop" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		act(() =>
			root.render(
				createElement(StreamPreviewAction, {
					rpc: asRpc(fake),
					markdown: "第一句。第二句。",
					sessionId: "session-1",
				}),
			),
		);
		const button = host.querySelector<HTMLButtonElement>("button")!;
		expect(button.getAttribute("aria-label")).toBe("流式预览");
		act(() => button.click());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 120));
		});
		const get = fake.calls("settings.get")[0] as { keys: string[] };
		expect(get.keys).toContain("tts.enhanced");
		expect(fake.calls("tts.synthesize").length).toBeGreaterThan(0);
		act(() => root.unmount());
		host.remove();
	});
});

describe("global dictation trigger setting", () => {
	test("selects hold-to-talk through the shared dictation.globalTrigger key", async () => {
		const previous = window.electronAPI;
		window.electronAPI = {
			platform: "win32",
			dictationStatus: async () => ({ registered: true }),
		} as unknown as Window["electronAPI"];
		const fake = new FakeRpc();
		fake.responses.set("settings.get", {
			"dictation.globalEnabled": true,
			"dictation.globalShortcut": "CommandOrControl+Alt+Space",
			"dictation.globalTrigger": "toggle",
		});
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(createElement(GlobalDictationSettings, { rpc: asRpc(fake) }));
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		// The trigger segmented control is one of two radio groups now (the
		// HUD preview stage switcher is the other); scope to its four modes.
		const options = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].filter(option =>
			["点按", "按住", "双击", "按住或双击"].includes(option.textContent?.trim() ?? ""),
		);
		expect(options.length).toBe(4);
		const hold = options.find(option => option.textContent === "按住");
		await act(async () => hold!.click());
		expect(fake.calls("settings.set")).toContainEqual({ key: "dictation.globalTrigger", value: "hold" });
		act(() => root.unmount());
		host.remove();
		window.electronAPI = previous;
	});

	test("pauses global shortcut during rebind and syncs immediately on save or cancel", async () => {
		const previous = window.electronAPI;
		const captureCalls: boolean[] = [];
		let syncCalls = 0;
		window.electronAPI = {
			platform: "win32",
			dictationStatus: async () => ({ enabled: true, accelerator: "CommandOrControl+Alt+Space", registered: true }),
			dictationSetCapturing: async (capturing: boolean) => {
				captureCalls.push(capturing);
			},
			dictationSync: async () => {
				syncCalls += 1;
			},
		} as unknown as Window["electronAPI"];
		const fake = new FakeRpc();
		fake.responses.set("settings.get", {
			"dictation.globalEnabled": true,
			"dictation.globalShortcut": "CommandOrControl+Alt+Space",
			"dictation.globalTrigger": "toggle",
		});
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(createElement(GlobalDictationSettings, { rpc: asRpc(fake) }));
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		const shortcutBtn = host.querySelector<HTMLButtonElement>("button.gui-dictation-shortcut")!;
		await act(async () => shortcutBtn.click());
		expect(captureCalls).toEqual([true]);

		await act(async () => {
			shortcutBtn.dispatchEvent(
				new KeyboardEvent("keydown", { key: "k", ctrlKey: true, altKey: true, bubbles: true }),
			);
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(fake.calls("settings.set")).toContainEqual({
			key: "dictation.globalShortcut",
			value: "CommandOrControl+Alt+K",
		});
		expect(syncCalls).toBeGreaterThanOrEqual(1);
		expect(captureCalls).toEqual([true, false]);

		await act(async () => shortcutBtn.click());
		await act(async () => {
			shortcutBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(captureCalls).toEqual([true, false, true, false]);
		act(() => root.unmount());
		host.remove();
		window.electronAPI = previous;
	});

	test("captures Space as Space, releases capture mode before sync, supports LeftAlt, and repairs corrupted values", async () => {
		const previous = window.electronAPI;
		const order: string[] = [];
		window.electronAPI = {
			platform: "win32",
			dictationStatus: async () => ({ enabled: true, accelerator: "CommandOrControl+Alt+Space", registered: true }),
			dictationSetCapturing: async (capturing: boolean) => {
				order.push(`capture:${capturing}`);
			},
			dictationSync: async () => {
				order.push("sync");
			},
		} as unknown as Window["electronAPI"];
		const fake = new FakeRpc();
		fake.responses.set("settings.get", {
			"dictation.globalEnabled": true,
			"dictation.globalShortcut": "CommandOrControl+Alt+ ",
			"dictation.globalTrigger": "hold",
		});
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(createElement(GlobalDictationSettings, { rpc: asRpc(fake) }));
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		// Corrupted trailing-space value auto-repairs on load.
		expect(fake.calls("settings.set")).toContainEqual({
			key: "dictation.globalShortcut",
			value: "CommandOrControl+Alt+Space",
		});
		const shortcutBtn = host.querySelector<HTMLButtonElement>("button.gui-dictation-shortcut")!;
		expect(shortcutBtn.textContent).toContain("Space");

		// Spacebar captures as "Space" and exits capture BEFORE dictationSync().
		order.length = 0;
		await act(async () => shortcutBtn.click());
		await act(async () => {
			shortcutBtn.dispatchEvent(
				new KeyboardEvent("keydown", { key: " ", code: "Space", ctrlKey: true, altKey: true, bubbles: true }),
			);
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(fake.calls("settings.set").at(-1)).toEqual({
			key: "dictation.globalShortcut",
			value: "CommandOrControl+Alt+Space",
		});
		expect(order).toEqual(["capture:true", "capture:false", "sync"]);

		// Single modifier tap/release (LeftAlt) saves "LeftAlt" and renders "左 Alt".
		await act(async () => shortcutBtn.click());
		await act(async () => {
			shortcutBtn.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", location: 1, altKey: true, bubbles: true }),
			);
			shortcutBtn.dispatchEvent(
				new KeyboardEvent("keyup", { key: "Alt", code: "AltLeft", location: 1, altKey: false, bubbles: true }),
			);
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(fake.calls("settings.set").at(-1)).toEqual({
			key: "dictation.globalShortcut",
			value: "LeftAlt",
		});
		expect(shortcutBtn.textContent).toContain("左 Alt");

		// Bare Shift is rejected.
		const countBeforeShift = fake.calls("settings.set").length;
		await act(async () => shortcutBtn.click());
		await act(async () => {
			shortcutBtn.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Shift",
					code: "ShiftLeft",
					location: 1,
					shiftKey: true,
					bubbles: true,
				}),
			);
			shortcutBtn.dispatchEvent(
				new KeyboardEvent("keyup", {
					key: "Shift",
					code: "ShiftLeft",
					location: 1,
					shiftKey: false,
					bubbles: true,
				}),
			);
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(fake.calls("settings.set").length).toBe(countBeforeShift);

		act(() => root.unmount());
		host.remove();
		window.electronAPI = previous;
	});
});

describe("VoiceRuntimeCard", () => {
	test("renders honest Sherpa CPU fallback badge for discrete GPU and restarts workers on device switch", async () => {
		const fake = new FakeRpc();
		fake.responses.set("voice.runtimeStatus", {
			platform: "win32",
			arch: "x64",
			cpu: { model: "Intel Core Ultra 5 125H", logicalCores: 18 },
			gpus: [
				{ name: "Intel(R) Arc(TM) Graphics", vendor: "intel", discrete: false, vramMb: 2048, dmlDeviceId: 0 },
				{
					name: "NVIDIA GeForce RTX 4060 Laptop GPU",
					vendor: "nvidia",
					discrete: true,
					vramMb: 8188,
					driverVersion: "621.47",
					dmlDeviceId: 1,
				},
			],
			cuda: { detected: false },
			sherpa: {
				runtimeSource: "bundled",
				compiledProviders: ["cpu"],
				activeProvider: "cpu",
				numThreads: 4,
				fallbackReason: "bundled_cpu_only_no_cuda",
			},
			onnx: {
				compiledProviders: ["cpu", "dml", "webgpu"],
				activeProvider: "dml",
				recommendedDmlDeviceId: 1,
				selectedDmlDeviceId: 1,
			},
			settings: { device: "dml", cpuThreads: 0, dmlDeviceId: -1, sherpaRuntimeDir: "" },
			cloud: { edgeAvailable: true, geminiConfigured: false },
		});
		fake.responses.set("voice.runtimeRestart", { ok: true });
		fake.responses.set("settings.set", { ok: true });

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => {
			root.render(createElement(VoiceRuntimeCard, { rpc: asRpc(fake) }));
			await new Promise(resolve => setTimeout(resolve, 25));
		});

		expect(host.textContent).toContain("NVIDIA GeForce RTX 4060 Laptop GPU");
		expect(host.querySelector("[data-sherpa-provider]")?.getAttribute("data-sherpa-provider")).toBe("cpu");
		expect(host.querySelector("[data-sherpa-fallback]")?.textContent).toContain("CPU");
		expect(host.querySelector("[data-onnx-provider]")?.getAttribute("data-onnx-provider")).toBe("dml");

		const cpuBtn = [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === "仅 CPU");
		expect(cpuBtn !== undefined).toBe(true);
		await act(async () => {
			cpuBtn!.click();
			await new Promise(resolve => setTimeout(resolve, 25));
		});

		expect(fake.calls("settings.set")).toContainEqual({ key: "providers.tinyModelDevice", value: "cpu" });
		expect(fake.calls("voice.runtimeRestart").length).toBe(1);

		act(() => root.unmount());
		host.remove();
	});
});
