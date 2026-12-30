/**
 * Gemini settings UX visual walkthrough (`设置 → 语音 / 图像与视频生成 / 记忆`).
 *
 * Mounts the real VoiceSection, MediaSettingsPage, and MemorySettingsPage inside
 * fluid `width: 100%` containers so `--width 960` (desktop dark/light) and
 * `--width 390` (narrow) both measure true responsive behavior.
 */
import type { RpcClient } from "@musepi/client-core";
import { setLocale } from "@musepi/client-core";
import type { ReactNode } from "react";
import MemorySettingsPage from "../../src/plugins/memory/page";
import { VoiceSection } from "../../src/plugins/settings-voice/page";
import MediaSettingsPage from "../../src/plugins/ui-settings-media/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, readBox, sleep } from "../gui-probe-helpers";

function Shell({ children }: { children: ReactNode }): ReactNode {
	return (
		<div
			className="gui-gemini-probe-shell"
			style={{
				width: "100%",
				boxSizing: "border-box",
				padding: "20px clamp(12px, 3vw, 28px)",
				background: "var(--color-background)",
				color: "var(--color-text)",
			}}
		>
			<div className="gui-settings-content" style={{ width: "100%", overflow: "visible" }}>
				{children}
			</div>
		</div>
	);
}

function checkSegClipped(body: ParentNode): boolean {
	const isHidden = (el: HTMLElement): boolean => {
		const collapse = el.closest<HTMLElement>('.gui-collapse[aria-hidden="true"]');
		return collapse !== null || el.getBoundingClientRect().width === 0;
	};
	const segs = Array.from(body.querySelectorAll<HTMLElement>(".gui-seg")).filter(seg => !isHidden(seg));
	for (const seg of segs) {
		const card = seg.closest<HTMLElement>(
			".gui-settings-group-card, .gui-media-probe-shell, .gui-gemini-probe-shell",
		);
		if (card && seg.getBoundingClientRect().right > card.getBoundingClientRect().right + 1) {
			return true;
		}
	}
	const segItems = Array.from(body.querySelectorAll<HTMLElement>(".gui-seg-item")).filter(el => !isHidden(el));
	return segItems.some(el => {
		const lbl = el.querySelector<HTMLElement>(".gui-seg-item-label");
		return lbl ? lbl.scrollWidth > lbl.clientWidth + 1 : el.scrollWidth > el.clientWidth + 1;
	});
}

function checkDocOverflow(): boolean {
	return document.documentElement.scrollWidth > window.innerWidth + 1;
}

function checkResetButtonsHuggingLabels(body: ParentNode): boolean {
	const buttons = Array.from(body.querySelectorAll<HTMLButtonElement>(".gui-settings-row-reset"));
	if (buttons.length === 0) return false;
	return buttons.every(btn => {
		const labelSpan = btn
			.closest(".gui-settings-row-label")
			?.querySelector<HTMLElement>(".gui-settings-row-label-text");
		if (!labelSpan) return false;
		const gap = btn.getBoundingClientRect().left - labelSpan.getBoundingClientRect().right;
		return gap >= -2 && gap <= 24;
	});
}

const VOICE_SCHEMA = [
	{
		key: "providers.tts",
		type: "enum",
		default: "auto",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Text-to-Speech Provider",
			description:
				"Backend for the tts tool: local on-device neural TTS (Kokoro-82M), Gemini 3.8 Flash TTS, or xAI Grok Voice",
			options: [
				{
					value: "auto",
					label: "Auto",
					description: "Prefer local on-device TTS; route .mp3 output to xAI when credentials exist",
				},
				{
					value: "local",
					label: "Local",
					description: "On-device neural TTS (Kokoro-82M / MeloTTS 中文); output is WAV/PCM16",
				},
				{
					value: "gemini",
					label: "Gemini 3.8 Flash TTS",
					description:
						"Requires GEMINI_API_KEY (Free tier available); WAV output, style directions & multi-speaker",
				},
				{
					value: "xai",
					label: "xAI Grok Voice",
					description: "Requires xAI Grok OAuth or XAI_API_KEY; MP3 or WAV",
				},
			],
		},
	},
	{
		key: "tts.geminiModel",
		type: "enum",
		default: "gemini-3.8-flash-tts",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Gemini TTS Model",
			description: "Gemini 3.8 TTS model for speech generation and read-aloud (Free tier: 10 req/day)",
			condition: { key: "providers.tts", equals: "gemini" },
			options: [
				{
					value: "gemini-3.8-flash-tts",
					label: "Flash",
					description: "Highest expressiveness, style directions & multi-speaker",
				},
				{
					value: "gemini-3.8-flash-lite-tts",
					label: "Flash Lite",
					description: "Lower latency, lighter quota footprint",
				},
			],
		},
	},
	{
		key: "tts.geminiVoice",
		type: "enum",
		default: "Kore",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Gemini TTS Voice",
			description: "Default preset voice for Gemini 3.8 Flash TTS",
			condition: { key: "providers.tts", equals: "gemini" },
			options: [
				{ value: "Kore", label: "Kore" },
				{ value: "Puck", label: "Puck" },
				{ value: "Charon", label: "Charon" },
				{ value: "Fenrir", label: "Fenrir" },
				{ value: "Aoede", label: "Aoede" },
				{ value: "Leda", label: "Leda" },
				{ value: "Orus", label: "Orus" },
				{ value: "Zephyr", label: "Zephyr" },
			],
		},
	},
	{
		key: "tts.localVoice",
		type: "enum",
		default: "af_heart",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Local TTS Voice",
			description: "Voice used by the local TTS backend",
			options: [{ value: "af_heart", label: "Heart" }],
		},
	},
	{
		key: "tts.autoRead",
		type: "boolean",
		default: false,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Auto-read new replies",
			description: "Read assistant replies aloud",
		},
	},
	{
		key: "tts.readMode",
		type: "enum",
		default: "assistant",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech Vocalization Mode",
			description:
				"What to speak: all = assistant messages + thinking; assistant = messages only; yield = only the final message at turn end",
			condition: "ttsAutoReadActive",
			options: [
				{ value: "all", label: "All (messages + thinking)" },
				{ value: "assistant", label: "Assistant messages" },
				{ value: "yield", label: "Final message only" },
			],
		},
	},
	{
		key: "tts.rate",
		type: "number",
		default: 1,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech rate",
			description: "Playback speed multiplier",
		},
	},
	{
		key: "tts.inputMode",
		type: "enum",
		default: "sanitize",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Read content",
			description:
				"How the assistant reply is prepared before synthesis: raw, sanitized (strip code/markdown), or summarized.",
			options: [
				{ value: "raw", label: "Raw text" },
				{ value: "sanitize", label: "Sanitized (no code/markdown)" },
				{ value: "summarize", label: "Summarized" },
			],
		},
	},
	{
		key: "live.voice",
		type: "enum",
		default: "alloy",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Live Voice",
			description: "Voice used by Codex-backed realtime voice sessions",
			options: [{ value: "alloy", label: "Alloy" }],
		},
	},
];

const voiceValues: Record<string, unknown> = {
	"providers.tts": "gemini",
	"tts.geminiModel": "gemini-3.8-flash-tts",
	"tts.geminiVoice": "Kore",
	"tts.localVoice": "af_heart",
	"tts.autoRead": false,
	"tts.readMode": "assistant",
	"tts.rate": 1,
	"tts.inputMode": "sanitize",
	"tts.enhanced": false,
	"live.voice": "alloy",
	"dictation.globalEnabled": false,
	"dictation.globalShortcut": "CommandOrControl+Alt+Space",
	"dictation.globalTrigger": "toggle",
	"stt.provider": "cloud",
	"stt.cloudBaseUrl": "https://generativelanguage.googleapis.com/v1beta",
	"stt.cloudModel": "gemini-transcribe-1",
	"stt.cloudApiKey": "",
	"stt.cloudPrompt": "MusePi, Gemini",
	"stt.cloudFallbackLocal": false,
	"stt.modelName": "sensevoice",
	"stt.cleanupFillers": true,
	"stt.wordReplacements": "",
};

const localVoiceValues: Record<string, unknown> = {
	...voiceValues,
	"providers.tts": "local",
	"tts.localModel": "kokoro",
	"tts.localVoice": "af_heart",
	"tts.autoRead": true,
	"tts.readMode": "assistant",
	"stt.provider": "local",
	"stt.cloudFallbackLocal": true,
};

const globalExpandedVoiceValues: Record<string, unknown> = {
	...voiceValues,
	"stt.provider": "local",
	"stt.cloudFallbackLocal": true,
	"dictation.globalEnabled": true,
	"dictation.globalShortcut": "CommandOrControl+Alt+Space",
	"dictation.globalTrigger": "toggle",
};

const HISTORY_ENTRIES = [
	{
		id: "hist-1",
		ts: Date.now() - 2 * 24 * 60 * 60 * 1000,
		rawText: "嗯但这个测试就很奇怪了",
		finalText: "但这个测试就很奇怪了。",
		modelKey: "sensevoice",
		processingMs: 20,
		audioSeconds: 4,
		source: "composer",
	},
];

function makeVoiceRpc(
	values: Record<string, unknown>,
	options?: { historyEntries?: typeof HISTORY_ENTRIES; historyDelayMs?: number },
): RpcClient {
	return {
		request: async (method: string, params?: { keys?: string[] }) => {
			if (method === "extensions.list") {
				return {
					extensions: [],
					tabs: [],
					providers: [],
					components: [],
					toolViews: [],
					statusBarSegments: [],
					slots: { exact: [], prefixes: [] },
				};
			}
			if (method === "settings.schema") return { voice: VOICE_SCHEMA };
			if (method === "settings.get") {
				const keys = params?.keys;
				if (!Array.isArray(keys)) return values;
				return Object.fromEntries(keys.filter(k => k in values).map(k => [k, values[k]]));
			}
			if (method === "stt.cloudStatus") {
				return {
					endpoint: "https://generativelanguage.googleapis.com/v1beta/interactions",
					envKeySource: "Providers (Gemini)",
				};
			}
			if (method === "voice.speakerStatus") return { hasProfile: false };
			if (method === "stt.modelStatus") {
				return {
					models: [
						{ key: "fast", label: "Fast (Whisper base)", cached: false },
						{ key: "balanced", label: "Balanced (Whisper small)", cached: false },
						{ key: "sensevoice", label: "SenseVoiceSmall (INT8)", cached: true },
					],
					downloads: [],
					defaultKey: "sensevoice",
					defaultCached: true,
				};
			}
			if (method === "tts.modelStatus") {
				return {
					models: [
						{
							key: "kokoro",
							label: "Kokoro-82M",
							cached: true,
							voices: [
								{ id: "af_heart", label: "Heart" },
								{ id: "am_michael", label: "Michael" },
							],
						},
						{ key: "melotts-zh", label: "MeloTTS 中文", cached: false, voices: [{ id: "0", label: "中文女声" }] },
					],
					downloads: [],
					defaultKey: "kokoro",
				};
			}
			if (method === "stt.historyList") {
				if (options?.historyDelayMs) await sleep(options.historyDelayMs);
				return { entries: options?.historyEntries ?? [] };
			}
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

const voiceRpc = makeVoiceRpc(voiceValues);
const localVoiceRpc = makeVoiceRpc(localVoiceValues);
const globalExpandedVoiceRpc = makeVoiceRpc(globalExpandedVoiceValues);
const historyVoiceRpc = makeVoiceRpc(voiceValues, { historyEntries: HISTORY_ENTRIES, historyDelayMs: 60 });
const autoReadOffVoiceRpc = makeVoiceRpc(
	{
		...voiceValues,
		"providers.tts": "auto",
		"tts.autoRead": false,
	},
	{ historyEntries: HISTORY_ENTRIES, historyDelayMs: 40 },
);

function checkCloudRowsInsetAndBorder(reveal: HTMLElement | null): {
	cloudRowsInsetOk: boolean;
	cloudInputsBordered: boolean;
} {
	if (!reveal) return { cloudRowsInsetOk: false, cloudInputsBordered: false };
	const card = reveal.closest<HTMLElement>(".gui-settings-group-card");
	if (!card) return { cloudRowsInsetOk: false, cloudInputsBordered: false };
	const cardRect = card.getBoundingClientRect();
	const rows = Array.from(reveal.querySelectorAll<HTMLElement>(".gui-collapse-inner > .gui-settings-row"));
	const inputs = Array.from(reveal.querySelectorAll<HTMLInputElement>("input.gui-input"));
	const cloudRowsInsetOk =
		rows.length >= 4 &&
		rows.every(row => {
			const label = row.querySelector<HTMLElement>("div:first-child");
			if (!label) return false;
			return label.getBoundingClientRect().left - cardRect.left >= 14;
		}) &&
		inputs.length >= 3 &&
		inputs.every(input => cardRect.right - input.getBoundingClientRect().right >= 14);
	const cloudInputsBordered =
		inputs.length >= 3 &&
		inputs.every(input => {
			const cs = getComputedStyle(input);
			return parseFloat(cs.borderTopWidth) >= 1 && cs.borderTopColor !== "rgba(0, 0, 0, 0)";
		});
	return { cloudRowsInsetOk, cloudInputsBordered };
}

const MEDIA_FIXTURE = {
	builtin: [
		{
			id: "gemini",
			label: "Gemini",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: true,
			models: ["gemini-nano-banana-3", "gemini-nano-banana-2.1"],
		},
		{
			id: "gemini",
			label: "Gemini",
			kind: "video" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: true,
			models: ["gemini-omni-1.2-flash"],
		},
		{
			id: "agnes",
			label: "Agnes",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: true,
			models: ["agnes-image-2.1-flash"],
		},
		{
			id: "agnes",
			label: "Agnes",
			kind: "video" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: true,
			models: ["agnes-video-v2.0"],
		},
		{
			id: "openai",
			label: "OpenAI",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "apiKey" as const,
			configured: false,
			models: ["gpt-image-2"],
		},
		{
			id: "xai",
			label: "xAI Grok Imagine",
			kind: "image" as const,
			source: "builtin" as const,
			authType: "both" as const,
			configured: false,
			models: ["grok-imagine-image"],
		},
	],
	extension: [],
};

const mediaRpc = {
	request: async (method: string) => {
		if (method === "media.providers") return MEDIA_FIXTURE;
		if (method === "settings.get") return {};
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

const MEMORY_SCHEMA = [
	{
		key: "memory.backend",
		type: "enum",
		default: "mnemopi",
		ui: {
			tab: "memory",
			group: "settings.memory.group.backend",
			label: "Memory Backend",
			description: "Choose where long-term memories are stored.",
			options: [
				{ value: "off", label: "Off" },
				{ value: "local", label: "Local" },
				{ value: "mnemopi", label: "Mnemopi" },
			],
		},
	},
	{
		key: "mnemopi.scoping",
		type: "enum",
		default: "per-project",
		ui: {
			tab: "memory",
			group: "Mnemopi",
			label: "Mnemopi Scoping",
			description: "Isolate memories per project or share globally.",
			condition: { key: "memory.backend", equals: "mnemopi" },
			options: [
				{ value: "global", label: "Global" },
				{ value: "per-project", label: "Per project" },
			],
		},
	},
	{
		key: "mnemopi.embeddingVariant",
		type: "enum",
		default: "en",
		ui: {
			tab: "memory",
			group: "Mnemopi",
			label: "Embedding variant",
			description:
				"Embedding model family (local ONNX or Gemini Cloud). Changing this rebuilds existing memory embeddings on next start.",
			condition: { key: "memory.backend", equals: "mnemopi" },
			options: [
				{ value: "en", label: "English (bge-base-en-v1.5)" },
				{ value: "multilingual", label: "Multilingual (multilingual-e5-large)" },
				{
					value: "gemini-2",
					label: "Gemini Embedding 2 (Cloud)",
					description:
						"Google gemini-embedding-2 (1536d MRL, 100+ languages; Free tier: 1,000 req/day via GEMINI_API_KEY)",
				},
				{
					value: "gemini-001",
					label: "Gemini Embedding 001 (Cloud)",
					description: "Google gemini-embedding-001 (1536d MRL; Free tier: 1,000 req/day via GEMINI_API_KEY)",
				},
			],
		},
	},
	{
		key: "mnemopi.embeddingModel",
		type: "string",
		default: "",
		ui: {
			tab: "memory",
			group: "Mnemopi",
			label: "Mnemopi Embedding Model",
			description:
				"Advanced: explicit embedding model id that overrides the variant. Leave empty to use mnemopi.embeddingVariant.",
			condition: { key: "memory.backend", equals: "mnemopi" },
		},
	},
	{
		key: "mnemopi.embeddingApiUrl",
		type: "string",
		default: "",
		ui: {
			tab: "memory",
			group: "Mnemopi",
			label: "Mnemopi Embedding API URL",
			description: "Optional OpenAI-compatible or Gemini API base URL passed to Mnemopi",
			condition: { key: "memory.backend", equals: "mnemopi" },
		},
	},
	{
		key: "mnemopi.embeddingApiKey",
		type: "string",
		default: "",
		ui: {
			tab: "memory",
			group: "Mnemopi",
			label: "Mnemopi Embedding API Key",
			description:
				"Optional embedding API key passed to Mnemopi (Gemini variants inherit Providers / GEMINI_API_KEY automatically)",
			secret: true,
			condition: { key: "memory.backend", equals: "mnemopi" },
		},
	},
];

const memoryValues: Record<string, unknown> = {
	"memory.backend": "mnemopi",
	"mnemopi.scoping": "per-project",
	"mnemopi.embeddingVariant": "gemini-2",
	"mnemopi.embeddingModel": "",
	"mnemopi.embeddingApiUrl": "",
	"mnemopi.embeddingApiKey": "",
};

const memoryRpc = {
	request: async (method: string, params?: { keys?: string[] }) => {
		if (method === "memory.status") {
			return {
				id: "mnemopi",
				status: {
					backend: "mnemopi",
					active: true,
					writable: true,
					searchable: true,
					scope: "per-project",
					workingCount: 24,
					episodicCount: 86,
					tripleCount: 14,
					lastRecall: true,
					message: "mnemopi ready (gemini-embedding-2)",
					capabilities: { stats: true, diagnose: true, queue: true },
				},
			};
		}
		if (method === "settings.schema") return { memory: MEMORY_SCHEMA };
		if (method === "settings.get") {
			const keys = params?.keys;
			if (!Array.isArray(keys)) return memoryValues;
			return Object.fromEntries(keys.filter(k => k in memoryValues).map(k => [k, memoryValues[k]]));
		}
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

export default {
	"voice-input-default": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<VoiceSection rpc={voiceRpc} sessionId={null} />
				</Shell>,
				root,
			);
			await sleep(450);
		},
		measure(body: ParentNode) {
			const pageText = body.textContent ?? "";
			const shellBox = readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell"));
			const cloudReveal = body.querySelector<HTMLElement>(".gui-cloud-stt-reveal");
			const cloudText = cloudReveal?.textContent ?? "";
			const { cloudRowsInsetOk, cloudInputsBordered } = checkCloudRowsInsetAndBorder(cloudReveal);
			const testBtn = Array.from(body.querySelectorAll<HTMLButtonElement>("button")).find(b =>
				(b.textContent ?? "").includes("测试连接"),
			);
			const testBtnBox = readBox(testBtn ?? null);
			const previewStage = body.querySelector<HTMLElement>(".gui-global-hud-preview-stage");
			const previewReveal = previewStage?.closest<HTMLElement>(".gui-reveal, .gui-collapse") ?? null;
			const globalDictationCollapsed =
				!previewStage ||
				previewStage.getBoundingClientRect().height === 0 ||
				(previewReveal !== null &&
					(getComputedStyle(previewReveal).height === "0px" ||
						getComputedStyle(previewReveal).visibility === "hidden" ||
						previewReveal.getAttribute("aria-hidden") === "true"));
			const isNarrow = window.innerWidth < 600;
			return {
				elements: {
					check: {
						box: shellBox,
						segClipped: checkSegClipped(body),
						docOverflow: checkDocOverflow(),
						globalDictationCollapsed,
						compactHeight: isNarrow ? true : shellBox !== null && shellBox.h < 1300,
						noReadAloudGuideProse: !pageText.includes("朗读设置的配合方式"),
						geminiSttCopyAccurate:
							cloudText.includes("/v1beta/interactions") &&
							cloudText.includes("模型与供应商") &&
							cloudText.includes("custom_vocabulary") &&
							!cloudText.includes("/audio/transcriptions"),
						cloudRowsInsetOk,
						cloudInputsBordered,
						testButtonVisible: testBtnBox !== null && testBtnBox.w > 40 && testBtnBox.h >= 26,
					},
				},
			};
		},
		expect: {
			check: {
				segClipped: false,
				docOverflow: false,
				globalDictationCollapsed: true,
				compactHeight: true,
				noReadAloudGuideProse: true,
				geminiSttCopyAccurate: true,
				cloudRowsInsetOk: true,
				cloudInputsBordered: true,
				testButtonVisible: true,
			},
		},
	},

	"voice-input-global-expanded": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<VoiceSection rpc={globalExpandedVoiceRpc} sessionId={null} />
				</Shell>,
				root,
			);
			await sleep(450);
		},
		measure(body: ParentNode) {
			const reveal = body.querySelector<HTMLElement>(".gui-dictation-reveal");
			const card = reveal?.closest<HTMLElement>(".gui-settings-group-card") ?? null;
			const cardRect = card?.getBoundingClientRect() ?? null;
			const rows = reveal
				? Array.from(reveal.querySelectorAll<HTMLElement>(".gui-collapse-inner > .gui-settings-row"))
				: [];
			const previewWrap = reveal?.querySelector<HTMLElement>(".gui-global-hud-preview-wrap") ?? null;
			const previewHead = reveal?.querySelector<HTMLElement>(".gui-global-hud-preview-head") ?? null;
			const previewStage = reveal?.querySelector<HTMLElement>(".gui-global-hud-preview-stage") ?? null;
			const globalRowsInsetOk =
				cardRect !== null &&
				rows.length >= 2 &&
				rows.every(row => {
					const label = row.querySelector<HTMLElement>("div:first-child");
					return label !== null && label.getBoundingClientRect().left - cardRect.left >= 14;
				}) &&
				previewWrap !== null &&
				previewHead !== null &&
				previewHead.getBoundingClientRect().left - cardRect.left >= 14 &&
				cardRect.right - previewHead.getBoundingClientRect().right >= 14;
			const previewStageVisible = previewStage !== null && previewStage.getBoundingClientRect().height >= 60;
			const isNarrow = window.innerWidth < 600;
			return {
				elements: {
					check: {
						box: readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell")),
						docOverflow: checkDocOverflow(),
						segClipped: isNarrow ? false : checkSegClipped(body),
						globalRowsInsetOk,
						previewStageVisible,
					},
				},
			};
		},
		expect: {
			check: {
				docOverflow: false,
				segClipped: false,
				globalRowsInsetOk: true,
				previewStageVisible: true,
			},
		},
	},

	"voice-history-tab-switch": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<VoiceSection rpc={historyVoiceRpc} sessionId={null} />
				</Shell>,
				root,
			);
			await sleep(250);
			await clickText(root, '[role="radio"]', "听写历史");
			await sleep(60);
			const readGap = (): string => {
				const subnav = root.querySelector<HTMLElement>(".gui-voice-subnav");
				const card = root.querySelector<HTMLElement>(".gui-dictation-history-card");
				if (!subnav || !card) return "";
				return String(
					Math.round((card.getBoundingClientRect().top - subnav.getBoundingClientRect().bottom) * 10) / 10,
				);
			};
			root.dataset.historyGapMid = readGap();
			await sleep(460);
			root.dataset.historyGapSettled = readGap();
		},
		measure(body: ParentNode) {
			const shell = body.querySelector<HTMLElement>(".gui-gemini-probe-shell");
			const rootEl = shell?.parentElement ?? null;
			const gapMid = Number(rootEl?.dataset.historyGapMid ?? "NaN");
			const gapSettled = Number(rootEl?.dataset.historyGapSettled ?? "NaN");
			const gapJumpPx = Number.isFinite(gapMid) && Number.isFinite(gapSettled) ? Math.abs(gapSettled - gapMid) : 999;
			return {
				elements: {
					check: {
						box: readBox(shell),
						docOverflow: checkDocOverflow(),
						segClipped: checkSegClipped(body),
						gapMid,
						gapSettled,
						gapJumpPx,
						hasHistoryItem: (body.textContent ?? "").includes("但这个测试就很奇怪了。"),
					},
				},
			};
		},
		expect: {
			check: {
				docOverflow: false,
				segClipped: false,
				gapMid: { min: 10, max: 18 },
				gapSettled: { min: 10, max: 18 },
				gapJumpPx: { max: 1 },
				hasHistoryItem: true,
			},
		},
	},

	"voice-history-to-readaloud-switch": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<VoiceSection rpc={autoReadOffVoiceRpc} sessionId={null} />
				</Shell>,
				root,
			);
			await sleep(250);
			await clickText(root, '[role="radio"]', "听写历史");
			await sleep(300);
			await clickText(root, '[role="radio"]', "语音朗读");
			const sample = (): { cardH: number; rowGap: number } | null => {
				const card = root.querySelector<HTMLElement>(".gui-voice-readaloud-primary .gui-settings-group-card");
				const providersRow = root.querySelector<HTMLElement>('[data-setting-key="providers.tts"]');
				const autoReadRow = root.querySelector<HTMLElement>('[data-setting-key="tts.autoRead"]');
				if (!card || !providersRow || !autoReadRow) return null;
				return {
					cardH: card.getBoundingClientRect().height,
					rowGap: autoReadRow.getBoundingClientRect().top - providersRow.getBoundingClientRect().bottom,
				};
			};
			let maxRowGap = -1;
			let maxCardH = 0;
			let settledCardH = 0;
			const record = (isSettled = false): void => {
				const s = sample();
				if (!s) return;
				if (s.rowGap > maxRowGap) maxRowGap = s.rowGap;
				if (s.cardH > maxCardH) maxCardH = s.cardH;
				if (isSettled) settledCardH = s.cardH;
			};
			await sleep(30);
			record();
			await sleep(50);
			record();
			await sleep(70);
			record();
			await sleep(350);
			record(true);
			root.dataset.raMaxRowGap = String(Math.round(maxRowGap * 10) / 10);
			root.dataset.raMaxCardH = String(Math.round(maxCardH * 10) / 10);
			root.dataset.raSettledCardH = String(Math.round(settledCardH * 10) / 10);
		},
		measure(body: ParentNode) {
			const shell = body.querySelector<HTMLElement>(".gui-gemini-probe-shell");
			const rootEl = shell?.parentElement ?? null;
			const maxRowGap = Number(rootEl?.dataset.raMaxRowGap ?? "NaN");
			const maxCardH = Number(rootEl?.dataset.raMaxCardH ?? "NaN");
			const settledCardH = Number(rootEl?.dataset.raSettledCardH ?? "NaN");
			const heightOvershootPx =
				Number.isFinite(maxCardH) && Number.isFinite(settledCardH) && settledCardH > 0
					? Math.max(0, Math.round((maxCardH - settledCardH) * 10) / 10)
					: 999;
			return {
				elements: {
					check: {
						box: readBox(shell),
						docOverflow: checkDocOverflow(),
						segClipped: checkSegClipped(body),
						maxRowGap,
						maxCardH,
						settledCardH,
						heightOvershootPx,
					},
				},
			};
		},
		expect: {
			check: {
				docOverflow: false,
				segClipped: false,
				maxRowGap: { max: 4 },
				heightOvershootPx: { max: 4 },
			},
		},
	},

	"voice-readaloud-gemini": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<VoiceSection rpc={voiceRpc} sessionId={null} />
				</Shell>,
				root,
			);
			await sleep(200);
			await clickText(root, '[role="radio"]', "语音朗读");
			await sleep(450);
		},
		measure(body: ParentNode) {
			const pageText = body.textContent ?? "";
			const localTtsRadios = Array.from(body.querySelectorAll<HTMLInputElement>('input[name="tts-model"]'));
			const localTtsCardHidden = localTtsRadios.every(el => {
				const rect = el.getBoundingClientRect();
				const reveal = el.closest<HTMLElement>(".gui-reveal, .gui-collapse");
				if (rect.height === 0) return true;
				if (!reveal) return false;
				const cs = getComputedStyle(reveal);
				return (
					cs.height === "0px" ||
					cs.opacity === "0" ||
					cs.visibility === "hidden" ||
					reveal.getAttribute("aria-hidden") === "true"
				);
			});
			const auditionBtns = Array.from(body.querySelectorAll<HTMLButtonElement>(".gui-voice-audition-btn")).filter(
				btn => btn.getBoundingClientRect().width > 36 && btn.getBoundingClientRect().height >= 26,
			);
			const readModeCollapse = body
				.querySelector<HTMLElement>('[data-setting-key="tts.readMode"]')
				?.closest<HTMLElement>(".gui-collapse");
			const readModeHiddenWhenAutoReadOff =
				!readModeCollapse || readModeCollapse.getAttribute("aria-hidden") === "true";
			return {
				elements: {
					check: {
						box: readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell")),
						segClipped: checkSegClipped(body),
						docOverflow: checkDocOverflow(),
						hasGeminiModelRow: pageText.includes("Gemini TTS 模型") || pageText.includes("Gemini TTS Model"),
						hasGeminiVoiceRow: pageText.includes("Gemini TTS 音色") || pageText.includes("Gemini TTS Voice"),
						hasDuplicateLocalVoice: pageText.includes("本地 TTS 声音") || pageText.includes("Local TTS Voice"),
						localTtsCardHidden,
						auditionButtonsVisible: auditionBtns.length === 2,
						readModeHiddenWhenAutoReadOff,
						noReadAloudGuideProse: !pageText.includes("朗读设置的配合方式"),
						resetBtnHuggingLabel: checkResetButtonsHuggingLabels(body),
					},
				},
			};
		},
		expect: {
			check: {
				segClipped: false,
				docOverflow: false,
				hasGeminiModelRow: true,
				hasGeminiVoiceRow: true,
				hasDuplicateLocalVoice: false,
				localTtsCardHidden: true,
				auditionButtonsVisible: true,
				readModeHiddenWhenAutoReadOff: true,
				noReadAloudGuideProse: true,
				resetBtnHuggingLabel: true,
			},
		},
	},

	"voice-readaloud-local": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<VoiceSection rpc={localVoiceRpc} sessionId={null} />
				</Shell>,
				root,
			);
			await sleep(200);
			await clickText(root, '[role="radio"]', "语音朗读");
			await sleep(450);
		},
		measure(body: ParentNode) {
			const nativeRadios = Array.from(
				body.querySelectorAll<HTMLInputElement>('.gui-stt-picker input[type="radio"]'),
			);
			const noRawNativeRadios =
				nativeRadios.length > 0 && nativeRadios.every(el => getComputedStyle(el).opacity === "0");
			const readModeCollapse =
				body
					.querySelector<HTMLElement>('[data-setting-key="tts.readMode"]')
					?.closest<HTMLElement>(".gui-collapse") ?? null;
			const readModeVisibleWhenAutoReadOn =
				readModeCollapse !== null && readModeCollapse.getAttribute("aria-hidden") === "false";
			return {
				elements: {
					check: {
						box: readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell")),
						segClipped: checkSegClipped(body),
						docOverflow: checkDocOverflow(),
						inspectorCardCount: body.querySelectorAll(".gui-inspector-card").length,
						primitiveButtonCount: body.querySelectorAll(".gui-stt-card button.gui-pbtn").length,
						noRawNativeRadios,
						voiceChipsRendered: body.querySelectorAll(".gui-stt-voice-radio").length,
						readModeVisibleWhenAutoReadOn,
					},
				},
			};
		},
		expect: {
			check: {
				segClipped: false,
				docOverflow: false,
				inspectorCardCount: { min: 1 },
				primitiveButtonCount: { min: 2 },
				noRawNativeRadios: true,
				voiceChipsRendered: { min: 1 },
				readModeVisibleWhenAutoReadOn: true,
			},
		},
	},

	"media-gemini-active": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<MediaSettingsPage rpc={mediaRpc} />
				</Shell>,
				root,
			);
			await sleep(250);
		},
		measure(body: ParentNode) {
			const pageText = body.textContent ?? "";
			const activeCards = Array.from(body.querySelectorAll<HTMLElement>(".gui-media-provider--on"));
			const geminiCard = activeCards.find(card => (card.textContent ?? "").includes("Gemini"));
			const geminiDualSelectors = geminiCard
				? geminiCard.querySelectorAll('[data-media-model-kind="image"], [data-media-model-kind="video"]').length
				: 0;
			return {
				elements: {
					check: {
						box: readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell")),
						segClipped: checkSegClipped(body),
						docOverflow: checkDocOverflow(),
						geminiDualSelectors,
						geminiDescAccurate: pageText.includes("Nano Banana 3") && pageText.includes("Omni 1.2 Flash"),
					},
				},
			};
		},
		expect: {
			check: {
				segClipped: false,
				docOverflow: false,
				geminiDualSelectors: 2,
				geminiDescAccurate: true,
			},
		},
	},

	"memory-mnemopi-gemini": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<MemorySettingsPage rpc={memoryRpc} />
				</Shell>,
				root,
			);
			await sleep(350);
		},
		measure(body: ParentNode) {
			const pageText = body.textContent ?? "";
			const pwdInputs = body.querySelectorAll<HTMLInputElement>('.gui-memory-backend-page input[type="password"]');
			return {
				elements: {
					check: {
						box: readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell")),
						docOverflow: checkDocOverflow(),
						hasGeminiEmbeddingLabel:
							pageText.includes("Gemini Embedding 2（云端）") || pageText.includes("Gemini Embedding 2 (Cloud)"),
						resetBtnHuggingLabel: checkResetButtonsHuggingLabels(body),
						apiKeyMasked: pwdInputs.length >= 1,
					},
				},
			};
		},
		expect: {
			check: {
				docOverflow: false,
				hasGeminiEmbeddingLabel: true,
				resetBtnHuggingLabel: true,
				apiKeyMasked: true,
			},
		},
	},
} satisfies Record<string, GuiScenario>;
