import { type RpcClient, setLocale } from "@musepi/client-core";
import "@musepi/client-ui-composer/src/i18n-voice";
import { OnboardingVoiceSetup } from "@musepi/client-ui-composer/src/composer/OnboardingVoiceSetup";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

function createFakeOnboardingRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "stt.modelStatus") {
				return {
					models: [
						{ key: "sensevoice", label: "SenseVoiceSmall (INT8)", cached: true },
						{ key: "qwen3-0.6b", label: "Qwen3-ASR 0.6B (INT8)", cached: false },
						{ key: "balanced", label: "Whisper Small", cached: false },
					],
					downloads: [],
					defaultKey: "sensevoice",
					defaultCached: true,
				};
			}
			if (method === "tts.modelStatus") {
				return {
					models: [
						{ key: "matcha-zh", label: "Matcha-TTS 中文", cached: true },
						{ key: "kokoro-zh", label: "Kokoro-82M 中文", cached: false },
						{ key: "kokoro", label: "Kokoro-82M", cached: false },
					],
					downloads: [],
					defaultKey: "matcha-zh",
				};
			}
			if (method === "voice.runtimeStatus") {
				return {
					platform: "win32",
					arch: "x64",
					cpu: { model: "Intel Core Ultra 5 125H", logicalCores: 18 },
					gpus: [{ name: "NVIDIA GeForce RTX 4060", vendor: "nvidia", discrete: true, dmlDeviceId: 1 }],
					cuda: { detected: false },
					sherpa: {
						runtimeSource: "bundled",
						compiledProviders: ["CPU"],
						activeProvider: "CPU",
						numThreads: 4,
					},
					onnx: {
						compiledProviders: ["CPU", "DirectML"],
						activeProvider: "DirectML",
						selectedDmlDeviceId: 1,
					},
					settings: { device: "auto", cpuThreads: 0, dmlDeviceId: 1, sherpaRuntimeDir: "" },
					cloud: { edgeAvailable: true, geminiConfigured: false },
				};
			}
			if (method === "settings.get") {
				return { "providers.tts": "edge", "tts.autoRead": false };
			}
			if (method === "voice.speakerStatus") {
				return { hasProfile: false };
			}
			return { ok: true };
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

export default {
	"onboarding-voice-dictation": {
		capture: ".probe-obo-voice-wrap",
		width: 620,
		height: 460,
		async render(root) {
			setLocale("zh-CN");
			const rpc = createFakeOnboardingRpc();
			await mount(
				<div
					className="probe-obo-voice-wrap"
					style={{
						width: "540px",
						padding: "16px",
						borderRadius: "var(--radius-2xl)",
						background: "var(--color-surface)",
						border: "1px solid var(--border)",
					}}
				>
					<OnboardingVoiceSetup
						rpc={rpc}
						selectedKey="sensevoice"
						onSelectedKey={() => {}}
						voiceMode="dictation"
					/>
				</div>,
				root,
			);
			await sleep(220);
		},
		async measure(body) {
			const segItems = [...body.querySelectorAll<HTMLElement>(".gui-seg-item")];
			return {
				elements: measure(body, {
					hero: ".gui-obo-voice-hero",
					runtimePill: ".gui-obo-voice-runtime-pill",
					modelSelect: ".gui-obo-voice-model-select",
				}),
				segOverflow: segItems.some(el => el.scrollWidth > el.clientWidth + 1),
			};
		},
		expect: {
			hero: { display: "block" },
			runtimePill: { display: "flex" },
		},
	},
	"onboarding-voice-read-aloud": {
		capture: ".probe-obo-voice-wrap",
		width: 620,
		height: 460,
		async render(root) {
			setLocale("zh-CN");
			const rpc = createFakeOnboardingRpc();
			await mount(
				<div
					className="probe-obo-voice-wrap"
					style={{
						width: "540px",
						padding: "16px",
						borderRadius: "var(--radius-2xl)",
						background: "var(--color-surface)",
						border: "1px solid var(--border)",
					}}
				>
					<OnboardingVoiceSetup
						rpc={rpc}
						selectedKey="sensevoice"
						onSelectedKey={() => {}}
						voiceMode="read-aloud"
					/>
				</div>,
				root,
			);
			await sleep(220);
		},
		async measure(body) {
			const segItems = [...body.querySelectorAll<HTMLElement>(".gui-seg-item")];
			return {
				elements: measure(body, {
					hero: ".gui-obo-voice-hero",
					ttsSeg: ".gui-obo-voice-tts-seg",
					autoReadSwitch: '[role="switch"]',
				}),
				segOverflow: segItems.some(el => el.scrollWidth > el.clientWidth + 1),
			};
		},
		expect: {
			hero: { display: "block" },
			ttsSeg: { display: "inline-flex" },
			autoReadSwitch: { display: "block" },
		},
	},
} satisfies Record<string, GuiScenario>;
