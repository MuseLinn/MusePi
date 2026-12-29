/**
 * Gemini settings UX visual walkthrough (`设置 → 语音 / 图像与视频生成 / 记忆`).
 *
 * Mounts the real VoiceSection, MediaSettingsPage, and MemorySettingsPage inside
 * fluid `width: 100%` containers so `--width 960` (desktop dark/light) and
 * `--width 390` (narrow) both measure true responsive behavior.
 */
import type { RpcClient } from "@musepi/client-core";
import { setLocale, t } from "@musepi/client-core";
import { Disclosure, Icon } from "@musepi/client-ui-primitives";
import { SttModelPickerCard } from "@musepi/client-ui-settings-form/src/client/voice-model-picker";
import type { ReactNode } from "react";
import MemorySettingsPage from "../../src/plugins/memory/page";
import { CloudSttConfigCard } from "../../src/plugins/settings-voice/cloud-stt-card";
import { TtsModelPickerCard, VoiceSection } from "../../src/plugins/settings-voice/page";
import MediaSettingsPage from "../../src/plugins/ui-settings-media/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, sleep } from "../gui-probe-helpers";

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
	const segs = Array.from(body.querySelectorAll<HTMLElement>(".gui-seg"));
	for (const seg of segs) {
		const card = seg.closest<HTMLElement>(".gui-settings-group-card, .gui-media-probe-shell, .gui-gemini-probe-shell");
		if (card && seg.getBoundingClientRect().right > card.getBoundingClientRect().right + 1) {
			return true;
		}
	}
	const segItems = Array.from(body.querySelectorAll<HTMLElement>(".gui-seg-item"));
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
		const labelSpan = btn.closest(".gui-settings-row-label")?.querySelector<HTMLElement>(".gui-settings-row-label-text");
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
					description: "Requires GEMINI_API_KEY (Free tier available); WAV output, style directions & multi-speaker",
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
];

const voiceValues: Record<string, unknown> = {
	"providers.tts": "gemini",
	"tts.geminiModel": "gemini-3.8-flash-tts",
	"tts.geminiVoice": "Kore",
	"tts.localVoice": "af_heart",
	"tts.autoRead": false,
	"tts.rate": 1,
	"stt.provider": "cloud",
	"stt.cloudBaseUrl": "https://generativelanguage.googleapis.com/v1beta",
	"stt.cloudModel": "gemini-transcribe-1",
	"stt.cloudApiKey": "",
	"stt.cloudPrompt": "MusePi, Gemini",
	"stt.cloudFallbackLocal": false,
	"stt.modelName": "balanced",
	"stt.cleanupFillers": true,
	"stt.wordReplacements": "",
};

const voiceRpc = {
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
			if (!Array.isArray(keys)) return voiceValues;
			return Object.fromEntries(keys.filter(k => k in voiceValues).map(k => [k, voiceValues[k]]));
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
				models: [{ key: "balanced", label: "Parakeet TDT v3", cached: true }],
				downloads: [],
				defaultKey: "balanced",
				defaultCached: true,
			};
		}
		if (method === "tts.modelStatus") {
			return {
				models: [
					{ key: "kokoro", label: "Kokoro-82M", cached: true, voices: [{ id: "af_heart", label: "心音" }] },
					{ key: "melotts-zh", label: "MeloTTS 中文", cached: false, voices: [{ id: "0", label: "中文女声" }] },
				],
				downloads: [],
				defaultKey: "kokoro",
			};
		}
		if (method === "stt.historyList") return { entries: [] };
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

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
					description: "Google gemini-embedding-2 (1536d MRL, 100+ languages; Free tier: 1,000 req/day via GEMINI_API_KEY)",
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
			description: "Advanced: explicit embedding model id that overrides the variant. Leave empty to use mnemopi.embeddingVariant.",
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

const localModelsValues: Record<string, unknown> = {
	"stt.modelName": "sensevoice",
	"tts.localModel": "kokoro",
	"tts.localVoice": "af_heart",
};

const localModelsRpc = {
	request: async (method: string, params?: { keys?: string[] }) => {
		if (method === "settings.get") {
			const keys = params?.keys;
			if (!Array.isArray(keys)) return localModelsValues;
			return Object.fromEntries(keys.filter(k => k in localModelsValues).map(k => [k, localModelsValues[k]]));
		}
		if (method === "stt.modelStatus") {
			return {
				models: [
					{ key: "fast", label: "Fast (Whisper base)", cached: false },
					{ key: "balanced", label: "Balanced (Whisper small)", cached: false },
					{ key: "turbo", label: "Turbo (Whisper large-v3)", cached: false },
					{ key: "parakeet", label: "Parakeet TDT v3 (SoTA)", cached: false },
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
					{
						key: "melotts-zh",
						label: "MeloTTS 中文",
						cached: false,
						voices: [{ id: "0", label: "中文女声" }],
					},
				],
				downloads: [],
				defaultKey: "kokoro",
			};
		}
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

export default {
	"voice-gemini-tts-stt": {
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
			const cloudPanel = body.querySelector<HTMLElement>(".gui-cloud-stt-panel");
			const cloudText = cloudPanel?.textContent ?? "";
			const localTtsRadios = Array.from(body.querySelectorAll<HTMLInputElement>('input[name="tts-model"]'));
			const localTtsCardHidden = localTtsRadios.every(el => {
				const rect = el.getBoundingClientRect();
				const reveal = el.closest<HTMLElement>(".gui-reveal, .gui-collapse");
				if (rect.height === 0) return true;
				if (!reveal) return false;
				const cs = getComputedStyle(reveal);
				return cs.height === "0px" || cs.opacity === "0" || cs.visibility === "hidden" || reveal.getAttribute("aria-hidden") === "true";
			});
			const testBtn = Array.from(body.querySelectorAll<HTMLButtonElement>("button")).find(b =>
				(b.textContent ?? "").includes("测试连接"),
			);
			const testBtnBox = readBox(testBtn ?? null);
			const isNarrow = window.innerWidth < 600;
			const segScopes: ParentNode[] = isNarrow
				? [
						...Array.from(body.querySelectorAll<HTMLElement>("[data-setting-key]")),
						...(cloudPanel ? [cloudPanel] : []),
					]
				: [body];
			const segClipped = segScopes.some(scope => checkSegClipped(scope));
			return {
				elements: {
					check: {
						box: readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell")),
						segClipped,
						docOverflow: checkDocOverflow(),
						hasGeminiModelRow: pageText.includes("Gemini TTS 模型") || pageText.includes("Gemini TTS Model"),
						hasGeminiVoiceRow: pageText.includes("Gemini TTS 音色") || pageText.includes("Gemini TTS Voice"),
						hasDuplicateLocalVoice: pageText.includes("本地 TTS 声音") || pageText.includes("Local TTS Voice"),
						localTtsCardHidden,
						resetBtnHuggingLabel: checkResetButtonsHuggingLabels(body),
						geminiSttCopyAccurate:
							cloudText.includes("/v1beta/interactions") &&
							(cloudText.includes("Providers (Gemini)") || cloudText.includes("模型与供应商")) &&
							!cloudText.includes("/audio/transcriptions"),
						testButtonVisible: testBtnBox !== null && testBtnBox.w > 40 && testBtnBox.h >= 26,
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
				resetBtnHuggingLabel: true,
				geminiSttCopyAccurate: true,
				testButtonVisible: true,
			},
		},
	},

	"cloud-stt-gemini": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<div className="gui-voice-settings-page">
						<CloudSttConfigCard rpc={voiceRpc} />
					</div>
				</Shell>,
				root,
			);
			await sleep(250);
		},
		measure(body: ParentNode) {
			const cloudPanel = body.querySelector<HTMLElement>(".gui-cloud-stt-panel");
			const cloudText = cloudPanel?.textContent ?? "";
			const testBtn = Array.from(body.querySelectorAll<HTMLButtonElement>("button")).find(b =>
				(b.textContent ?? "").includes("测试连接"),
			);
			const testBtnBox = readBox(testBtn ?? null);
			const pwdInput = body.querySelector<HTMLInputElement>('.gui-cloud-stt-panel input[type="password"]');
			return {
				elements: {
					check: {
						box: readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell")),
						segClipped: checkSegClipped(body),
						docOverflow: checkDocOverflow(),
						geminiSttCopyAccurate:
							cloudText.includes("/v1beta/interactions") &&
							cloudText.includes("模型与供应商") &&
							cloudText.includes("custom_vocabulary") &&
							!cloudText.includes("/audio/transcriptions"),
						apiKeyMasked: pwdInput !== null,
						testButtonVisible: testBtnBox !== null && testBtnBox.w > 40 && testBtnBox.h >= 26,
					},
				},
			};
		},
		expect: {
			check: {
				segClipped: false,
				docOverflow: false,
				geminiSttCopyAccurate: true,
				apiKeyMasked: true,
				testButtonVisible: true,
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

	"voice-local-models-and-hint": {
		capture: ".gui-gemini-probe-shell",
		async render(root: HTMLElement) {
			setLocale("zh-CN");
			await mount(
				<Shell>
					<div className="gui-voice-settings-page">
						<Disclosure
							defaultOpen
							className="gui-voice-readaloud-guide"
							summaryClassName="gui-voice-readaloud-guide__summary"
							summary={
								<>
									<Icon name="information" className="h-3.5 w-3.5 gui-voice-readaloud-guide__info" />
									<span>{t("How the read-aloud settings fit together")}</span>
									<Icon name="arrow-right-s" className="h-3.5 w-3.5 gui-voice-readaloud-guide__chevron" />
								</>
							}
						>
							<div className="gui-voice-readaloud-guide__body">{t("read aloud dependency hint")}</div>
						</Disclosure>
						<SttModelPickerCard rpc={localModelsRpc} />
						<TtsModelPickerCard rpc={localModelsRpc} />
					</div>
				</Shell>,
				root,
			);
			await sleep(250);
		},
		measure(body: ParentNode) {
			const pageText = body.textContent ?? "";
			const nativeRadios = Array.from(body.querySelectorAll<HTMLInputElement>('.gui-stt-picker input[type="radio"]'));
			const noRawNativeRadios =
				nativeRadios.length > 0 && nativeRadios.every(el => getComputedStyle(el).opacity === "0");
			return {
				elements: {
					check: {
						box: readBox(body.querySelector<HTMLElement>(".gui-gemini-probe-shell")),
						docOverflow: checkDocOverflow(),
						inspectorCardCount: body.querySelectorAll(".gui-inspector-card").length,
						primitiveButtonCount: body.querySelectorAll(".gui-stt-card button.gui-pbtn").length,
						noRawNativeRadios,
						hintNotPlaceholder:
							!pageText.includes("朗读依赖提示") &&
							!pageText.includes("read aloud dependency hint") &&
							pageText.includes("朗读范围"),
						voiceChipsRendered: body.querySelectorAll(".gui-stt-voice-radio").length,
					},
				},
			};
		},
		expect: {
			check: {
				docOverflow: false,
				inspectorCardCount: { min: 2 },
				primitiveButtonCount: { min: 4 },
				noRawNativeRadios: true,
				hintNotPlaceholder: true,
				voiceChipsRendered: { min: 2 },
			},
		},
	},
} satisfies Record<string, GuiScenario>;
