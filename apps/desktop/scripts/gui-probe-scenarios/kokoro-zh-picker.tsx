import { type RpcClient, setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import "@musepi/client-ui-composer/src/i18n-voice";
import { SpeechModelPicker, TTS_TIER_META } from "@musepi/client-ui-settings-form/src/client/voice-model-picker";
import { isTtsDownloadEvent } from "@musepi/pi-wire";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

function createFakeTtsRpc(): RpcClient {
	const store = new Map<string, unknown>([
		["tts.localModel", "kokoro-zh"],
		["tts.localVoice", "zf_001"],
		["tts.rate", 1],
	]);
	const models = [
		{
			key: "kokoro-zh",
			label: "Kokoro-82M 中文",
			cached: true,
			voices: [
				{ id: "zf_001", label: "清音 · 女声 01", gender: "female", lang: "zh" },
				{ id: "zf_002", label: "温润 · 女声 02", gender: "female", lang: "zh" },
				{ id: "zf_004", label: "知性 · 女声 04", gender: "female", lang: "zh" },
				{ id: "zf_008", label: "明快 · 女声 08", gender: "female", lang: "zh" },
				{ id: "zf_019", label: "轻柔 · 女声 19", gender: "female", lang: "zh" },
				{ id: "zm_009", label: "沉稳 · 男声 09", gender: "male", lang: "zh" },
				{ id: "zm_010", label: "温和 · 男声 10", gender: "male", lang: "zh" },
				{ id: "zm_014", label: "醇厚 · 男声 14", gender: "male", lang: "zh" },
				{ id: "af_maple", label: "Maple · 美式女声", gender: "female", lang: "en" },
				{ id: "bf_vale", label: "Vale · 英式女声", gender: "female", lang: "en" },
			],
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
			cached: true,
			voices: [{ id: "default", label: "MeloTTS 中文女声", gender: "female", lang: "zh" }],
		},
	];
	return {
		request: async (method: string, params?: Record<string, unknown>) => {
			if (method === "tts.modelStatus") {
				return { models, downloads: [], defaultKey: "kokoro-zh" };
			}
			if (method === "settings.get") {
				const keys = Array.isArray(params?.keys) ? (params.keys as string[]) : [];
				return Object.fromEntries(keys.map(k => [k, store.get(k)]));
			}
			if (method === "settings.set") {
				if (typeof params?.key === "string") store.set(params.key, params.value);
				return { ok: true };
			}
			if (method === "tts.synthesize") {
				return { audio: null, audioBase64: null, sampleRate: 0, error: "probe preview" };
			}
			return { ok: true };
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function KokoroZhPickerHarness() {
	const rpc = createFakeTtsRpc();
	return (
		<PromptProvider>
			<div
				className="gui-settings-pane"
				data-probe-kokoro-zh=""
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
			</div>
		</PromptProvider>
	);
}

export default {
	"kokoro-zh-picker": {
		capture: "[data-probe-kokoro-zh]",
		width: 820,
		height: 680,
		async render(root) {
			setLocale("zh-CN");
			await mount(<KokoroZhPickerHarness />, root);
			await sleep(180);
		},
		async measure(body) {
			const groups = body.querySelectorAll(".gui-stt-voices-group");
			const chips = [...body.querySelectorAll<HTMLElement>(".gui-stt-voice-radio")];
			const card = body.querySelector<HTMLElement>(".gui-stt-card");
			const overflow = card ? card.scrollWidth > card.clientWidth + 1 : false;
			return {
				elements: measure(body, {
					card: ".gui-stt-card",
					firstRow: ".gui-stt-row",
					voices: ".gui-stt-voices",
					voicesHead: ".gui-stt-voices-head",
					activeChip: ".gui-stt-voice-radio.is-active",
				}),
				rowCount: body.querySelectorAll(".gui-stt-row").length,
				groupCount: groups.length,
				chipCount: chips.length,
				overflow,
				wrappedChips: chips.filter(el => el.getBoundingClientRect().height > 32).length,
			};
		},
		expect: {
			card: { "box.h": { min: 220, max: 560 } },
			voices: { "box.h": { min: 80, max: 240 } },
			activeChip: { "box.h": { min: 22, max: 30 } },
		},
	},
} satisfies Record<string, GuiScenario>;
