import { type RpcClient, setLocale } from "@musepi/client-core";
import { initPointerLightAutoBind } from "@musepi/client-core/src/lib/pointer-light-bus";
import "@musepi/client-ui-composer/src/i18n-voice";
import { DictationHistorySettings } from "../../src/plugins/settings-voice/dictation-history";
import { DictationPipelineSettings } from "../../src/plugins/settings-voice/dictation-pipeline";
import { GlobalDictationSettings } from "../../src/plugins/settings-voice/global-dictation";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

function createFakeVoiceRpc(): RpcClient {
	const store = new Map<string, unknown>([
		["dictation.globalEnabled", true],
		["dictation.globalShortcut", "CommandOrControl+Alt+Space"],
		["dictation.globalTrigger", "toggle"],
		["stt.cleanupFillers", true],
		["stt.wordReplacements", "Muse Pi => MusePi\n嗯嗯 =>"],
		["stt.autoEnhance", false],
		["stt.historyEnabled", true],
		["stt.historyRetentionDays", 7],
	]);
	const now = Date.now();
	const entries = [
		{
			id: "h-1",
			ts: now - 120_000,
			rawText: "嗯，帮我把那个 Muse Pi 的设置页面里的卡片统一下指针光效。",
			finalText: "帮我把 MusePi 设置页面里的卡片统一下指针光效。",
			modelKey: "sensevoice-small",
			processingMs: 182,
			audioSeconds: 6.4,
			source: "global",
			fillersRemoved: 1,
			replacementsApplied: 1,
		},
		{
			id: "h-2",
			ts: now - 3_600_000,
			rawText: "明天上午十点提醒我评审安卓和鸿蒙端连接界面。",
			finalText: "明天上午十点提醒我评审安卓和鸿蒙端连接界面。",
			modelKey: "whisper-large-v3-turbo",
			processingMs: 410,
			audioSeconds: 4.8,
			source: "composer",
		},
	];
	return {
		request: async (method: string, params?: Record<string, unknown>) => {
			if (method === "settings.get") {
				const keys = Array.isArray(params?.keys) ? (params.keys as string[]) : [];
				return Object.fromEntries(keys.map(k => [k, store.get(k)]));
			}
			if (method === "settings.set") {
				if (typeof params?.key === "string") store.set(params.key, params.value);
				return { ok: true };
			}
			if (method === "stt.historyList") {
				return { entries };
			}
			return { ok: true };
		},
	} as unknown as RpcClient;
}

function VoiceSettingsCardsHarness() {
	const rpc = createFakeVoiceRpc();
	return (
		<div
			className="gui-settings-pane"
			data-probe-voice-cards=""
			style={{ width: 760, maxWidth: "100%", padding: 20, margin: "0 auto" }}
		>
			<GlobalDictationSettings rpc={rpc} />
			<DictationPipelineSettings rpc={rpc} />
			<DictationHistorySettings rpc={rpc} />
		</div>
	);
}

let disposeAutoBind: (() => void) | null = null;

async function renderVoiceCards(root: HTMLElement): Promise<void> {
	setLocale("zh-CN");
	await mount(<VoiceSettingsCardsHarness />, root);
	disposeAutoBind?.();
	disposeAutoBind = initPointerLightAutoBind();
	await sleep(140);
	const target = root.querySelector<HTMLElement>(".gui-dictation-steps");
	if (target) {
		const rect = target.getBoundingClientRect();
		window.dispatchEvent(
			new PointerEvent("pointermove", {
				clientX: rect.left + 80,
				clientY: rect.top + 48,
				bubbles: true,
			}),
		);
		await sleep(180);
	}
}

export default {
	"settings-voice-cards": {
		capture: "[data-probe-voice-cards]",
		async render(root) {
			await renderVoiceCards(root);
		},
		async measure(body) {
			const steps = body.querySelector<HTMLElement>(".gui-dictation-steps");
			const tryCard = body.querySelector<HTMLElement>(".gui-dictation-try");
			const histCard = body.querySelector<HTMLElement>(".gui-dictation-history-card");
			const segLabels = [...body.querySelectorAll<HTMLElement>(".gui-seg-item-label")];
			const clipped = segLabels.filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent);
			return {
				elements: measure(body, {
					stepsCard: ".gui-dictation-steps",
					tryCard: ".gui-dictation-try",
					historyCard: ".gui-dictation-history-card",
					searchField: ".gui-dictation-history-search",
					copyBtn: ".gui-feedback-btn",
				}),
				pointerLight: {
					stepsEdge: steps?.style.getPropertyValue("--gui-ptr-edge-a") ?? "",
					stepsStrength: steps?.style.getPropertyValue("--gui-ptr-strength") ?? "",
					tryEdge: tryCard?.style.getPropertyValue("--gui-ptr-edge-a") ?? "",
					histEdge: histCard?.style.getPropertyValue("--gui-ptr-edge-a") ?? "",
				},
				clippedSegLabels: clipped,
				hasGroupCardClasses: {
					steps: !!steps?.classList.contains("gui-settings-group-card"),
					tryCard: !!tryCard?.classList.contains("gui-settings-group-card"),
					history: !!histCard?.classList.contains("gui-settings-group-card"),
				},
			};
		},
		expect: {
			stepsCard: { "box.h": { min: 100 } },
			tryCard: { "box.h": { min: 50 } },
			historyCard: { "box.h": { min: 120 } },
			searchField: { "box.h": { min: 20 } },
			copyBtn: { "box.h": { min: 20 } },
		},
	},
} satisfies Record<string, GuiScenario>;
