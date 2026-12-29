import { type RpcClient, setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import "@musepi/client-ui-composer/src/i18n-voice";
import { SpeechModelPicker, TTS_TIER_META } from "@musepi/client-ui-settings-form/src/client/voice-model-picker";
import { isTtsDownloadEvent } from "@musepi/pi-wire";
import { VoiceRuntimeCard } from "../../src/plugins/settings-voice/voice-runtime-card";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

function createFakeVoiceRpc(): RpcClient {
	const store = new Map<string, unknown>([
		["tts.localModel", "matcha-zh"],
		["tts.localVoice", "matcha_zh"],
		["tts.rate", 1],
		["providers.tinyModelDevice", "dml"],
		["voice.cpuThreads", 0],
		["voice.dmlDeviceId", -1],
		["voice.sherpaRuntimeDir", ""],
	]);
	const models = [
		{
			key: "kokoro-zh",
			label: "Kokoro-82M 中文",
			cached: true,
			voices: [
				{ id: "zf_001", label: "清音 · 女声 01", gender: "female", lang: "zh" },
				{ id: "zm_009", label: "沉稳 · 男声 09", gender: "male", lang: "zh" },
			],
		},
		{
			key: "matcha-zh",
			label: "Matcha-TTS 中文",
			cached: true,
			voices: [{ id: "matcha_zh", label: "Matcha · 中文女声", gender: "female", lang: "zh" }],
		},
		{
			key: "kokoro",
			label: "Kokoro-82M",
			cached: false,
			voices: [{ id: "af_heart", label: "Heart (American female)", gender: "female", lang: "en" }],
		},
		{
			key: "melotts-zh",
			label: "MeloTTS 中文",
			cached: false,
			voices: [{ id: "default", label: "MeloTTS 中文女声", gender: "female", lang: "zh" }],
		},
	];
	return {
		request: async (method: string, params?: Record<string, unknown>) => {
			if (method === "tts.modelStatus") {
				return { models, downloads: [], defaultKey: "matcha-zh" };
			}
			if (method === "voice.runtimeStatus") {
				return {
					platform: "win32",
					arch: "x64",
					cpu: { model: "Intel(R) Core(TM) Ultra 5 125H", logicalCores: 18 },
					gpus: [
						{
							name: "NVIDIA GeForce RTX 4060 Laptop GPU",
							vendor: "nvidia",
							discrete: true,
							vramMb: 8188,
							driverVersion: "621.47",
							dmlDeviceId: 0,
						},
						{
							name: "Intel(R) Arc(TM) Graphics",
							vendor: "intel",
							discrete: false,
							vramMb: 2048,
							driverVersion: "32.0.101.6078",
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
						compiledProviders: ["cpu", "dml"],
						activeProvider: "dml",
						recommendedDmlDeviceId: 0,
						selectedDmlDeviceId: 0,
					},
					settings: {
						device: String(store.get("providers.tinyModelDevice") ?? "dml"),
						cpuThreads: Number(store.get("voice.cpuThreads") ?? 0),
						dmlDeviceId: Number(store.get("voice.dmlDeviceId") ?? -1),
						sherpaRuntimeDir: String(store.get("voice.sherpaRuntimeDir") ?? ""),
					},
					cloud: { edgeAvailable: true, geminiConfigured: false },
				};
			}
			if (method === "settings.get") {
				const keys = Array.isArray(params?.keys) ? (params.keys as string[]) : [];
				return Object.fromEntries(keys.map(k => [k, store.get(k)]));
			}
			if (method === "settings.set") {
				if (typeof params?.key === "string") store.set(params.key, params.value);
				return { ok: true };
			}
			return { ok: true };
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function VoiceRuntimeAndTtsHarness() {
	const rpc = createFakeVoiceRpc();
	return (
		<PromptProvider>
			<div
				className="gui-settings-pane gui-voice-settings-page"
				data-probe-voice-runtime=""
				style={{ width: 760, maxWidth: "100%", padding: 20, margin: "0 auto" }}
			>
				<SpeechModelPicker
					rpc={rpc}
					titleKey="speech synthesis model"
					radioName="tts-model"
					statusMethod="tts.modelStatus"
					downloadMethod="tts.modelDownload"
					settingsKey="tts.localModel"
					voiceSettingsKey="tts.localVoice"
					meta={TTS_TIER_META}
					isDownloadEvent={isTtsDownloadEvent}
					autoFetchOnSelect={false}
				/>
				<VoiceRuntimeCard rpc={rpc} />
			</div>
		</PromptProvider>
	);
}

export default {
	"voice-runtime-and-tts": {
		capture: "[data-probe-voice-runtime]",
		width: 820,
		height: 980,
		async render(root) {
			setLocale("zh-CN");
			await mount(<VoiceRuntimeAndTtsHarness />, root);
			await sleep(220);
		},
		async measure(body) {
			const segItems = [...body.querySelectorAll<HTMLElement>(".gui-seg-item")];
			const runtimeCard = body.querySelector<HTMLElement>("[data-voice-runtime-card]");
			return {
				elements: measure(body, {
					picker: ".gui-stt-card",
					runtime: "[data-voice-runtime-card]",
					sherpaBadge: "[data-sherpa-provider]",
					fallbackNote: "[data-sherpa-fallback]",
					onnxBadge: "[data-onnx-provider]",
				}),
				rowCount: body.querySelectorAll(".gui-stt-row").length,
				segOverflow: segItems.some(el => el.scrollWidth > el.clientWidth + 1),
				runtimeOverflow: runtimeCard ? runtimeCard.scrollWidth > runtimeCard.clientWidth + 1 : false,
			};
		},
		expect: {
			picker: { display: "flex" },
			runtime: { display: "block" },
			sherpaBadge: { display: "flex" },
			fallbackNote: { display: "block" },
			onnxBadge: { display: "flex" },
		},
	},
} satisfies Record<string, GuiScenario>;
