/*
 * Settings → 语音: dedicated voice I/O section. All voice schema keys render
 * through <SchemaTabSection tabs={["voice"]}>; the daemon schema is the single
 * source of truth for both desktop and TUI, EXCEPT `stt.modelName` and
 * `tts.localModel`, which this file renders as two
 * radio-row picker cards (a bare enum dropdown buried in the list made the
 * tiers unreadable; the TTS one matters doubly because zh users otherwise
 * cannot pick the Mandarin tier at all).
 * This file keeps only what the schema cannot express: the two speech-model
 * pickers, live mic enumeration (liquid-glass floating menu), and the
 * dictation / TTS tests — both hosted by the SHARED simulated conversation
 * view (MockConversationPreview, the same component the appearance hero
 * renders):
 * dictation starts from the preview composer's real mic button and the
 * transcript lands as a user message in the preview (multi-turn), while the
 * fixed assistant sample carries the read-aloud action, so testing voice I/O
 * previews exactly what chat will look and sound like.
 */
import { Segmented, t, tLoose } from "@musepi/client-core";
import { isTtsDownloadEvent } from "@musepi/pi-wire";
import {
	MessageSquare as MessageSquareIconData,
	SlidersHorizontal as SlidersHorizontalIconData,
	TriangleAlert as TriangleAlertIconData,
	Volume2 as Volume2IconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@musepi/client-ui-composer/src/i18n-voice";
import type { RpcClient } from "@musepi/client-core";
import { useAvatarPreference } from "@musepi/client-core/src/lib/avatar-preference";
import { useComposerInputStyle } from "@musepi/client-core/src/lib/composer-input-style";
import { applyDictationPostprocess } from "@musepi/client-core/src/lib/dictation-postprocess";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import {
	createIncrementalSpeaker,
	getVoiceInputDevice,
	type IncrementalSpeaker,
	speak,
	startDictationOpts,
	type VoiceActivity,
} from "@musepi/client-core/src/lib/voice";
import { VoiceButton } from "@musepi/client-ui-composer/src/composer/action-buttons";
import { SpeakerEnrollment } from "@musepi/client-ui-composer/src/composer/speaker-enrollment";
import { VoiceInputDevicePicker } from "@musepi/client-ui-composer/src/composer/VoiceInputDevicePicker";
import { VoiceOrb } from "@musepi/client-ui-composer/src/composer/VoiceOrb";
import { VoiceOverlays } from "@musepi/client-ui-composer/src/composer/voice-overlays";
import {
	MockComposer,
	MockConversationPreview,
	MockUserRow,
} from "@musepi/client-ui-conversation/src/client/MockConversationPreview";
import { Button, Disclosure, HeightMorph, Icon, Reveal } from "@musepi/client-ui-primitives";
import { SchemaTabSection } from "@musepi/client-ui-settings-form";
import {
	hiddenTiersFromComponents,
	SpeechModelPicker,
	STT_COMPONENT_TIERS,
	SttModelPickerCard,
	TTS_COMPONENT_TIERS,
	TTS_TIER_META,
} from "@musepi/client-ui-settings-form/src/client/voice-model-picker";
import { useExtensionRegistry } from "../../lib/slot-host";
import { CloudSttConfigCard } from "./cloud-stt-card";
import { DictationHistorySettings } from "./dictation-history";
import { DictationPipelineSettings } from "./dictation-pipeline";
import { GlobalDictationSettings } from "./global-dictation";
import { VoiceRuntimeCard } from "./voice-runtime-card";

/* ── Speech-model download state (stt/tts .modelStatus / .modelDownload) ──
 *  The RPC contracts (`SttModelRow`/`TtsModelRow`, the status responses, the
 *  `*.download*` event unions + their guards) live in @musepi/pi-wire so the
 *  desktop and peer shells can never drift apart. Both channels share one
 *  shape: fire-and-forget download RPC, progress AND both terminal outcomes
 *  riding the global event stream, so state survives page remounts and stays
 *  in sync across every open window. Only the renderer's own row state
 *  stays local. */

/** TTS picker card (朗读模型): two tiers write `tts.localModel`. Selecting
 *  NEVER auto-downloads — local synthesis routes zh text to the Mandarin tier
 *  automatically, so an uncached pick still reads aloud; the per-row download
 *  button is the only fetch trigger. The selected row additionally expands a
 *  voice radio sub-list (from the wire-reported catalog) writing
 *  `tts.localVoice` — for kokoro that's the multi-voice catalog, for
 *  melotts-zh the model's single ZH voice. Exported: the contract test mounts
 *  this card directly against a fake RPC. */
export function TtsModelPickerCard({
	rpc,
	hiddenTiers,
}: {
	rpc: RpcClient | null;
	hiddenTiers?: ReadonlySet<string>;
}): ReactNode {
	return (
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
			hiddenTiers={hiddenTiers}
		/>
	);
}

/** Built-in assistant reply the 语音测试 preview speaks — deliberately
 * zh/en mixed with a fenced code block so the default `sanitize` read mode
 * (tts.inputMode) has something to strip (the spoken stream never reads
 * code aloud) and a zh user can hear the MeloTTS-zh tier. Demo content,
 * not locale chrome — it must stay mixed-script by design. */
const TTS_SAMPLE_MARKDOWN = [
	"已经帮你把这段配置改好了，简单说两个要点：",
	"",
	"```ts",
	'const model = await downloadTtsModel("melotts-zh");',
	"```",
	"",
	"上面的代码块在 sanitize 模式下会被整段跳过，不会被朗读；inline terms like *neural TTS* and `sampleRate` stay in the stream. 语速可以在「朗读速率」里调整。",
].join("\n");

const VOICE_TABS = ["voice"];
const VOICE_GROUPS = ["Speech"] as const;
const DICTATION_ADVANCED_KEYS = [
	"stt.enabled",
	"stt.language",
	"stt.vadEndMs",
	"stt.enhanceAudio",
	"stt.submitTrigger",
	"stt.speakerMode",
] as const;
const READALOUD_PRIMARY_KEYS = [
	"providers.tts",
	"tts.edgeVoice",
	"tts.geminiModel",
	"tts.geminiVoice",
	"tts.autoRead",
	"tts.readMode",
] as const;
const READALOUD_ADVANCED_KEYS = ["tts.rate", "tts.inputMode", "tts.enhanced", "live.voice"] as const;
const LIVE_VOICE_ONLY_KEYS = ["live.voice"] as const;
type VoiceSubTab = "dictation" | "readaloud" | "history";

/** 测试语音输出 — the read-aloud entry (the transcript's .tr-action slot)
 *  mounted on the preview's assistant row or the read-aloud section header.
 *  Synthesis uses the CURRENT schema values (read live from settings.get, so
 *  the test always matches what chat playback will use). Exported for the
 *  voice-settings contract tests. */
export function SpeakAction({
	rpc,
	markdown,
	sessionId,
	showLabel = false,
}: {
	rpc: RpcClient | null;
	markdown: string;
	sessionId?: string | null;
	showLabel?: boolean;
}): ReactNode {
	const [state, setState] = useState<"idle" | "loading" | "speaking" | "error">("idle");
	const [err, setErr] = useState("");
	const stopRef = useRef<(() => void) | null>(null);
	useEffect(() => () => stopRef.current?.(), []);
	const speaking = state === "speaking" || state === "loading";
	const toggle = (): void => {
		if (speaking) {
			stopRef.current?.();
			setState("idle");
			return;
		}
		setState("loading");
		setErr("");
		void rpc
			?.request<Record<string, unknown>>("settings.get", {
				keys: [
					"providers.tts",
					"tts.edgeVoice",
					"tts.geminiVoice",
					"tts.localVoice",
					"tts.rate",
					"tts.inputMode",
					"tts.enhanced",
				],
			})
			.then(
				v =>
					new Promise<void>(resolve => {
						stopRef.current = speak(
							markdown,
							rpc,
							{
								voice:
									v["providers.tts"] === "edge" && typeof v["tts.edgeVoice"] === "string"
										? (v["tts.edgeVoice"] as string)
										: v["providers.tts"] === "gemini" && typeof v["tts.geminiVoice"] === "string"
											? (v["tts.geminiVoice"] as string)
											: typeof v["tts.localVoice"] === "string"
												? (v["tts.localVoice"] as string)
												: undefined,
								rate: typeof v["tts.rate"] === "number" ? (v["tts.rate"] as number) : undefined,
								mode:
									typeof v["tts.inputMode"] === "string"
										? (v["tts.inputMode"] as "raw" | "sanitize" | "summarize")
										: undefined,
								// The preview must speak exactly what auto-read
								// would: same rewrite, same session credentials.
								enhanced: v["tts.enhanced"] === true,
								sessionId: sessionId ?? undefined,
							},
							(a: VoiceActivity) => {
								if (a.phase === "speaking") setState("speaking");
								else if (a.phase === "done") setState("idle");
								else if (a.phase === "stopped") setState("idle");
								else if (a.phase === "error") {
									setState("error");
									setErr(a.message);
								}
								if (a.phase === "done" || a.phase === "stopped" || a.phase === "error") resolve();
							},
						);
					}),
			)
			.catch(() => {})
			.finally(() => {
				/* state driven by activity callback */
			});
	};
	return (
		<button
			type="button"
			className={`${showLabel ? "gui-voice-audition-btn" : "tr-action"}${speaking ? " tr-action--speaking" : ""}${state === "error" ? " tr-action--error" : ""}`}
			title={state === "error" ? err : speaking ? t("settings.readAloudStop") : t("settings.readAloud")}
			aria-label={speaking ? t("settings.readAloudStop") : t("settings.readAloud")}
			disabled={!rpc}
			onClick={toggle}
		>
			<MorphIcon
				icon={state === "error" ? TriangleAlertIconData : Volume2IconData}
				size={14}
				spring="snappy"
				reducedMotion="user"
				className="h-3.5 w-3.5"
			/>
			{showLabel && <span>{speaking ? t("settings.readAloudStop") : t("settings.voiceAudition")}</span>}
		</button>
	);
}

/**
 * 流式试听：把固定样本按时间片模拟模型 delta，喂给与自动朗读同一个
 * 增量控制器。不发消息也能听到「第一句出声时后面还在生成」的节奏。
 * Exported for the voice-settings contract tests.
 */
export function StreamPreviewAction({
	rpc,
	markdown,
	sessionId,
	showLabel = false,
}: {
	rpc: RpcClient | null;
	markdown: string;
	sessionId?: string | null;
	showLabel?: boolean;
}): ReactNode {
	const [running, setRunning] = useState(false);
	const speakerRef = useRef<IncrementalSpeaker | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const stop = useCallback(() => {
		if (timerRef.current) clearTimeout(timerRef.current);
		timerRef.current = null;
		speakerRef.current?.stop();
		speakerRef.current = null;
		setRunning(false);
	}, []);
	useEffect(() => stop, [stop]);

	const start = async (): Promise<void> => {
		if (!rpc) return;
		stop();
		let v: Record<string, unknown>;
		try {
			v = await rpc.request<Record<string, unknown>>("settings.get", {
				keys: [
					"providers.tts",
					"tts.edgeVoice",
					"tts.geminiVoice",
					"tts.localVoice",
					"tts.rate",
					"tts.inputMode",
					"tts.enhanced",
				],
			});
		} catch {
			return;
		}
		const speaker = createIncrementalSpeaker(
			rpc,
			{
				voice:
					v["providers.tts"] === "edge" && typeof v["tts.edgeVoice"] === "string"
						? (v["tts.edgeVoice"] as string)
						: v["providers.tts"] === "gemini" && typeof v["tts.geminiVoice"] === "string"
							? (v["tts.geminiVoice"] as string)
							: typeof v["tts.localVoice"] === "string"
								? (v["tts.localVoice"] as string)
								: undefined,
				rate: typeof v["tts.rate"] === "number" ? (v["tts.rate"] as number) : undefined,
				mode:
					typeof v["tts.inputMode"] === "string"
						? (v["tts.inputMode"] as "raw" | "sanitize" | "summarize")
						: undefined,
				enhanced: v["tts.enhanced"] === true,
				sessionId: sessionId ?? undefined,
			},
			activity => {
				if (activity.phase === "done" || activity.phase === "stopped" || activity.phase === "error") {
					setRunning(false);
				}
			},
		);
		speakerRef.current = speaker;
		setRunning(true);
		let cursor = 0;
		const step = (): void => {
			if (speakerRef.current !== speaker) return;
			cursor = Math.min(markdown.length, cursor + 14);
			speaker.feed(markdown.slice(0, cursor));
			if (cursor < markdown.length) timerRef.current = setTimeout(step, 180);
			else speaker.finish();
		};
		step();
	};

	const toggle = (): void => {
		if (running) stop();
		else void start();
	};
	const label = running ? t("Stop streaming preview") : t("Streaming preview");
	return (
		<button
			type="button"
			className={`${showLabel ? "gui-voice-audition-btn" : "tr-action"}${running ? " tr-action--speaking" : ""}`}
			title={label}
			aria-label={label}
			disabled={!rpc}
			onClick={toggle}
		>
			<MorphIcon icon={Volume2IconData} size={14} spring="snappy" reducedMotion="user" className="h-3.5 w-3.5" />
			{showLabel && <span>{running ? t("Stop streaming preview") : t("settings.voiceStreamAudition")}</span>}
		</button>
	);
}

/** 插件单元停用时的占位卡：说明归属 + 一键启用（等价能力中心的开关，
 *  走同一 extensions.setEnabled RPC）。stt/tts 的 schema 行、模型选择器
 *  与测试入口都由插件状态驱动——插件关了，对应配置就不该出现。启用后
 *  daemon 广播 extensions.changed，全局 registry 单例即时刷新，本卡自动
 *  换回真实配置，无需本地回调。 */
function DisabledVoicePluginNote({
	rpc,
	unitId,
	copyKey,
}: {
	rpc: RpcClient | null;
	unitId: "stt" | "tts";
	copyKey: string;
}): ReactNode {
	const [busy, setBusy] = useState(false);
	const enable = (): void => {
		if (!rpc || busy) return;
		setBusy(true);
		void rpc
			.request("extensions.setEnabled", { id: unitId, enabled: true })
			.catch(() => {})
			.finally(() => setBusy(false));
	};
	return (
		<div className="gui-settings-section gui-settings-section--disabled">
			<div className="gui-settings-group-card">
				<div className="gui-settings-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">{tLoose(copyKey)}</div>
						<div className="gui-settings-row-desc">{t("voice plugin disabled hint")}</div>
					</div>
					<Button leadingIcon="volume-up" disabled={!rpc || busy} onClick={enable}>
						{t("voice plugin enable")}
					</Button>
				</div>
			</div>
		</div>
	);
}

/** Settings → 语音。 */
export function VoiceSection({
	rpc,
	sessionId,
	settingsSection,
}: {
	rpc: RpcClient | null;
	sessionId?: string | null;
	settingsSection?: { id: string; close(): void; group?: string; groupNonce?: number };
}): ReactNode {
	// Schema keys render via SchemaTabSection with stable module-level
	// includeKeys filters across three sub-tabs: 语音输入 / 语音朗读 / 听写历史.
	// stt.modelName and tts.localModel remain owned by the liquid-glass picker
	// cards directly below their engine selectors.
	const [voiceTab, setVoiceTab] = useState<VoiceSubTab>("dictation");
	const [dictating, setDictating] = useState(false);
	const [dictationPhase, setDictationPhase] = useState<"settings.idle" | "recording" | "transcribing">(
		"settings.idle",
	);
	// Live clock/level as refs (strip rAF reads them): per-tick audio
	// updates must not re-render the whole settings page.
	const recordSecondsRef = useRef(0);
	const recordLevelRef = useRef(0);
	// Multi-turn: every finished dictation appends a user message to the
	// preview (re-record = press the mic again — no separate reset affordance).
	const [dictatedMessages, setDictatedMessages] = useState<string[]>([]);
	const [dictationError, setDictationError] = useState<string | null>(null);
	// Live dictated words shown in the mock input while recording — the
	// preview's equivalent of words landing at the real composer's caret.
	const [liveDictationText, setLiveDictationText] = useState("");
	// Pipeline settings for the preview test (same keys the steps UI edits),
	// read through a ref so the dictation callbacks never go stale.
	const pipelineRef = useRef({ replacements: "", cleanup: true });
	const [previewModelKey, setPreviewModelKey] = useState("");
	const [sttProvider, setSttProvider] = useState<"local" | "cloud">("local");
	const [sttFallbackLocal, setSttFallbackLocal] = useState(true);
	const [cleanupFillers, setCleanupFillers] = useState(true);
	const [ttsProvider, setTtsProvider] = useState<string>("auto");
	const [ttsRate, setTtsRate] = useState(1);
	const [ttsInputMode, setTtsInputMode] = useState<string>("sanitize");
	const [ttsEnhanced, setTtsEnhanced] = useState(false);
	const stopRef = useRef<(() => void) | null>(null);
	const [enrollmentOpen, setEnrollmentOpen] = useState(false);
	const [hasVoiceProfile, setHasVoiceProfile] = useState(false);
	// Package state comes from the shared registry. An unavailable registry
	// fails open so a transport error cannot hide the controls permanently.
	const registry = useExtensionRegistry(rpc);
	const sttItem = useMemo(() => registry?.extensions.find(e => e.id === "stt"), [registry]);
	const ttsItem = useMemo(() => registry?.extensions.find(e => e.id === "tts"), [registry]);
	const sttOn = sttItem ? sttItem.state === "active" : true;
	const ttsOn = ttsItem ? ttsItem.state === "active" : true;
	// Condition names in the daemon schema are evaluated here instead of
	// falling through to the GUI's "unknown condition = visible" default.
	// The plugin registry is GUI-side state, not a settings value.
	const schemaConditions = useMemo(
		() => ({
			sttPluginEnabled: () => sttOn,
			ttsPluginEnabled: () => ttsOn,
			ttsAutoReadActive: (values: Record<string, unknown>) => ttsOn && values["tts.autoRead"] === true,
		}),
		[sttOn, ttsOn],
	);
	useEffect(() => {
		const requested = settingsSection?.group;
		if (requested === "dictation" || requested === "readaloud" || requested === "history") {
			setVoiceTab(requested);
		}
	}, [settingsSection?.group, settingsSection?.groupNonce]);
	// Entry-component state and the daemon model catalog share the same fiber registry.
	const sttHiddenTiers = useMemo(() => hiddenTiersFromComponents(sttItem?.components, STT_COMPONENT_TIERS), [sttItem]);
	const ttsHiddenTiers = useMemo(() => hiddenTiersFromComponents(ttsItem?.components, TTS_COMPONENT_TIERS), [ttsItem]);
	// Session chrome mirrors the chat surface (same localStorage keys
	// ChatView reads), so the preview shows exactly what a conversation
	// looks like under the current 外观 toggles.
	const showAvatars = useAvatarPreference();
	const composerInputStyle = useComposerInputStyle();
	const refreshSpeaker = useCallback(async () => {
		if (!rpc) return;
		try {
			const status = await rpc.request<{ hasProfile: boolean }>("voice.speakerStatus", {});
			setHasVoiceProfile(status.hasProfile);
		} catch {
			setHasVoiceProfile(false);
		}
	}, [rpc]);

	useEffect(() => {
		void refreshSpeaker();
		return () => stopRef.current?.();
	}, [refreshSpeaker]);

	useEffect(() => {
		if (!rpc) return;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", {
				keys: [
					"stt.wordReplacements",
					"stt.cleanupFillers",
					"stt.modelName",
					"providers.tts",
					"tts.rate",
					"tts.inputMode",
					"tts.enhanced",
				],
			})
			.then(values => {
				const nextCleanup = values?.["stt.cleanupFillers"] !== false;
				pipelineRef.current = {
					replacements: typeof values?.["stt.wordReplacements"] === "string" ? values["stt.wordReplacements"] : "",
					cleanup: nextCleanup,
				};
				setCleanupFillers(nextCleanup);
				setPreviewModelKey(typeof values?.["stt.modelName"] === "string" ? values["stt.modelName"] : "");
				if (typeof values?.["providers.tts"] === "string" && values["providers.tts"]) {
					setTtsProvider(values["providers.tts"]);
				}
				if (typeof values?.["tts.rate"] === "number" && Number.isFinite(values["tts.rate"])) {
					setTtsRate(values["tts.rate"]);
				}
				if (typeof values?.["tts.inputMode"] === "string" && values["tts.inputMode"]) {
					setTtsInputMode(values["tts.inputMode"]);
				}
				setTtsEnhanced(values?.["tts.enhanced"] === true);
			})
			.catch(() => {});
	}, [rpc]);

	const toggleDictation = (): void => {
		if (dictating) {
			// Stop = "finish early and transcribe" (#23 D contract): the full
			// buffer is kept, so a manual stop still produces a result.
			stopRef.current?.();
			return;
		}
		setDictationError(null);
		recordSecondsRef.current = 0;
		recordLevelRef.current = 0;
		setLiveDictationText("");
		setDictating(true);
		setDictationPhase("recording");
		// Same streaming path as the real composer (startDictationOpts +
		// VoiceButton/VoiceOverlays below), so the test surface cannot drift
		// from chat: words appear in the mock input live, the strip above it
		// carries phase/clock/level, and the finished text runs the same
		// deterministic pipeline before it lands as a preview message.
		const spoken = { committed: "", hypothesis: "" };
		const finishPreview = (transcript: string): void => {
			sfxFor("dictation-stop");
			const processed = applyDictationPostprocess(transcript, pipelineRef.current);
			if (processed.text) setDictatedMessages(prev => [...prev, processed.text]);
			setLiveDictationText("");
			setDictating(false);
			setDictationPhase("settings.idle");
		};
		const stop = startDictationOpts({
			rpc,
			deviceId: getVoiceInputDevice() ?? undefined,
			streaming: true,
			onPartial: text => {
				spoken.hypothesis = text;
				setLiveDictationText(`${spoken.committed}${spoken.hypothesis}`);
			},
			onSegment: text => {
				spoken.committed = `${spoken.committed}${text}`;
				spoken.hypothesis = "";
				setLiveDictationText(spoken.committed);
			},
			onReview: finishPreview,
			onFinal: finishPreview,
			onEmpty: () => {
				setLiveDictationText("");
				setDictating(false);
				setDictationPhase("settings.idle");
			},
			onError: (message: string) => {
				// startDictationOpts routes known failures through
				// friendlyDictationError already — surface as-is.
				setDictationError(message);
				setLiveDictationText("");
				setDictating(false);
				setDictationPhase("settings.idle");
			},
			onState: (a: VoiceActivity) => {
				if (a.phase === "recording") {
					setDictationPhase("recording");
					recordSecondsRef.current = a.seconds;
					recordLevelRef.current = a.level;
				} else if (a.phase === "transcribing") {
					setDictationPhase("transcribing");
				} else if (a.phase === "stopped") {
					setLiveDictationText("");
					setDictating(false);
					setDictationPhase("settings.idle");
				} else if (a.phase === "error") {
					setDictationError(a.message);
					setLiveDictationText("");
					setDictating(false);
					setDictationPhase("settings.idle");
				}
			},
		});
		if (!stop) {
			// Neither daemon RPC nor Web Speech fallback available.
			setDictating(false);
			setDictationPhase("settings.idle");
			return;
		}
		sfxFor("dictation-start");
		stopRef.current = stop;
	};

	const orbPhase =
		dictationPhase === "recording" || dictationPhase === "transcribing"
			? dictationPhase
			: dictationError
				? "error"
				: "idle";

	const voiceHeroRef = useRef<HTMLDivElement | null>(null);
	usePointerLight(voiceHeroRef, { glowSize: 300, nearDistance: 190, restingOpacity: 0 });
	const dictationMeta = `${t(cleanupFillers ? "settings.voiceFillerCleanupOn" : "settings.voiceFillerCleanupOff")} · ${t(
		hasVoiceProfile ? "settings.voiceProfileReady" : "settings.voiceProfileNone",
	)}`;
	const inputModeLabel =
		ttsInputMode === "raw"
			? tLoose("Raw text")
			: ttsInputMode === "summarize"
				? tLoose("Summarized")
				: tLoose("Sanitized (no code/markdown)");
	const readAloudMeta = `${ttsRate}× · ${inputModeLabel}${ttsEnhanced ? ` · ${tLoose("Enhanced Speech Rewriting")}` : ""}`;

	return (
		<div className="gui-voice-settings-page">
			{/* Animated voice Hero Card: liquid-glass pointer-lit hero with live
			 * VoiceOrb, engine/TTS status pills, mic picker, and acoustic stage. */}
			<div ref={voiceHeroRef} className="gui-media-banner gui-voice-banner gui-edge-glow" data-voice-banner="">
				<div className="gui-media-banner-main">
					<span className="gui-voice-banner-orb">
						<VoiceOrb phase={orbPhase} levelRef={recordLevelRef} size={64} paused={!sttOn && !ttsOn} />
					</span>
					<div className="gui-media-banner-copy">
						<div className="gui-media-banner-title">语音听写 · 语音朗读</div>
						<p className="gui-media-banner-sub">管理语音输入、朗读音色与快捷键听写。</p>
						<div className="gui-media-banner-metrics">
							<span className="gui-media-banner-pill">
								<span
									className={`gui-media-banner-dot${sttOn ? " gui-media-banner-dot--on" : ""}`}
									aria-hidden="true"
								/>
								<span>识别引擎</span>
								<strong>{!sttOn ? "已停用" : sttProvider === "cloud" ? "云端 API" : "本地模型"}</strong>
							</span>
							<span className="gui-media-banner-pill">
								<span
									className={`gui-media-banner-dot${ttsOn ? " gui-media-banner-dot--on" : ""}`}
									aria-hidden="true"
								/>
								<span>语音朗读</span>
								<strong>
									{!ttsOn
										? "已停用"
										: ttsProvider === "edge"
											? t("tools.voiceBannerTtsEdge")
											: ttsProvider === "gemini"
												? t("tools.voiceBannerTtsGemini")
												: ttsProvider === "xai"
													? t("tools.voiceBannerTtsXai")
													: ttsProvider === "local"
														? t("tools.voiceBannerTtsLocal")
														: t("tools.voiceBannerTtsAuto")}
								</strong>
							</span>
							<div className="gui-voice-banner-device">
								<VoiceInputDevicePicker active={sttOn && !dictating} />
							</div>
						</div>
					</div>
				</div>
				<div className="gui-media-banner-stage gui-voice-banner-stage" aria-hidden="true">
					<span className="gui-media-motif gui-media-motif--ring" />
					<span className="gui-media-motif gui-media-motif--spark-a" />
					<span className="gui-media-motif gui-media-motif--dot-a" />
					<span className="gui-media-motif gui-media-motif--dot-b" />
					<span className="gui-voice-stage-card">
						<span className="gui-voice-stage-bars">
							<span className="gui-voice-stage-bar" />
							<span className="gui-voice-stage-bar" />
							<span className="gui-voice-stage-bar" />
							<span className="gui-voice-stage-bar" />
							<span className="gui-voice-stage-bar" />
							<span className="gui-voice-stage-bar" />
							<span className="gui-voice-stage-bar" />
						</span>
						<span className="gui-media-stage-shimmer" />
					</span>
					<span className="gui-voice-stage-caption">
						<span className="gui-voice-stage-live-dot" />
						<span className="gui-voice-stage-lines">
							<span className="gui-voice-stage-line gui-voice-stage-line--a" />
							<span className="gui-voice-stage-line gui-voice-stage-line--b" />
						</span>
					</span>
				</div>
			</div>

			<div className="gui-settings-subnav gui-voice-subnav">
				<Segmented
					value={voiceTab}
					options={[
						{ value: "dictation", label: t("settings.voiceTab.dictation") },
						{ value: "readaloud", label: t("settings.voiceTab.readAloud") },
						{ value: "history", label: t("settings.voiceTab.history") },
					]}
					onChange={next => setVoiceTab(next as VoiceSubTab)}
					ariaLabel={t("tools.voiceSubnavAria")}
				/>
			</div>

			<HeightMorph className="gui-voice-tab-stage" morphKey={voiceTab}>
				{voiceTab === "dictation" ? (
					sttOn ? (
						<>
							<CloudSttConfigCard
								rpc={rpc}
								onStateChange={({ provider, fallbackLocal }) => {
									setSttProvider(provider);
									setSttFallbackLocal(fallbackLocal);
								}}
							/>
							<Reveal open={sttProvider === "local" || sttFallbackLocal}>
								<SttModelPickerCard rpc={rpc} hiddenTiers={sttHiddenTiers} />
							</Reveal>
							<GlobalDictationSettings rpc={rpc} />
							<Disclosure
								className="gui-voice-advanced"
								summaryClassName="gui-voice-advanced__summary"
								summary={
									<>
										<MorphIcon
											icon={SlidersHorizontalIconData}
											size={14}
											spring="snappy"
											reducedMotion="user"
											className="h-3.5 w-3.5 gui-voice-advanced__icon"
										/>
										<span className="gui-voice-advanced__title">{t("settings.voiceAdvancedDictation")}</span>
										<span className="gui-voice-advanced__meta">{dictationMeta}</span>
										<Icon name="arrow-right-s" className="h-3.5 w-3.5 gui-voice-advanced__chevron" />
									</>
								}
							>
								<div className="gui-voice-advanced__body">
									<SchemaTabSection
										rpc={rpc}
										tabs={VOICE_TABS}
										groups={VOICE_GROUPS}
										includeKeys={DICTATION_ADVANCED_KEYS}
										conditions={schemaConditions}
										groupLabels={false}
									/>
									<DictationPipelineSettings rpc={rpc} />
									<div className="gui-settings-section">
										<div className="gui-settings-group-card">
											<div className="gui-settings-row">
												<div className="min-w-0 flex-1">
													<div className="gui-settings-row-label">{t("Your voice")}</div>
													<div className="gui-settings-row-desc">
														{t("Only your voiceprint is stored on this device.")}
													</div>
												</div>
												<Button leadingIcon="mic" disabled={!rpc} onClick={() => setEnrollmentOpen(true)}>
													{hasVoiceProfile ? t("Re-enroll") : t("Enroll voice")}
												</Button>
											</div>
										</div>
									</div>
									<VoiceRuntimeCard rpc={rpc} />
								</div>
							</Disclosure>
						</>
					) : (
						<DisabledVoicePluginNote rpc={rpc} unitId="stt" copyKey="voice stt plugin disabled" />
					)
				) : voiceTab === "readaloud" ? (
					ttsOn ? (
						<>
							<div className="gui-settings-section gui-voice-readaloud-primary">
								<div className="gui-voice-readaloud-head">
									<div className="min-w-0 flex-1">
										<div className="gui-settings-section-title">{t("settings.voiceReadAloudTitle")}</div>
										<div className="gui-settings-section-desc">{t("settings.voiceReadAloudDesc")}</div>
									</div>
									<div className="gui-voice-readaloud-actions">
										<SpeakAction rpc={rpc} markdown={TTS_SAMPLE_MARKDOWN} sessionId={sessionId} showLabel />
										<StreamPreviewAction
											rpc={rpc}
											markdown={TTS_SAMPLE_MARKDOWN}
											sessionId={sessionId}
											showLabel
										/>
									</div>
								</div>
								<SchemaTabSection
									rpc={rpc}
									tabs={VOICE_TABS}
									groups={VOICE_GROUPS}
									includeKeys={READALOUD_PRIMARY_KEYS}
									conditions={schemaConditions}
									groupLabels={false}
									onChanged={(key, value) => {
										if (key === "providers.tts" && typeof value === "string") {
											setTtsProvider(value);
										}
									}}
								/>
							</div>
							<Reveal open={ttsProvider === "auto" || ttsProvider === "local"}>
								<TtsModelPickerCard rpc={rpc} hiddenTiers={ttsHiddenTiers} />
								<VoiceRuntimeCard rpc={rpc} />
							</Reveal>
							<Disclosure
								className="gui-voice-advanced"
								summaryClassName="gui-voice-advanced__summary"
								summary={
									<>
										<MorphIcon
											icon={SlidersHorizontalIconData}
											size={14}
											spring="snappy"
											reducedMotion="user"
											className="h-3.5 w-3.5 gui-voice-advanced__icon"
										/>
										<span className="gui-voice-advanced__title">{t("settings.voiceAdvancedReadAloud")}</span>
										<span className="gui-voice-advanced__meta">{readAloudMeta}</span>
										<Icon name="arrow-right-s" className="h-3.5 w-3.5 gui-voice-advanced__chevron" />
									</>
								}
							>
								<div className="gui-voice-advanced__body">
									<SchemaTabSection
										rpc={rpc}
										tabs={VOICE_TABS}
										groups={VOICE_GROUPS}
										includeKeys={READALOUD_ADVANCED_KEYS}
										conditions={schemaConditions}
										groupLabels={false}
										onChanged={(key, value) => {
											if (key === "tts.rate" && typeof value === "number" && Number.isFinite(value)) {
												setTtsRate(value);
											} else if (key === "tts.inputMode" && typeof value === "string") {
												setTtsInputMode(value);
											} else if (key === "tts.enhanced") {
												setTtsEnhanced(value === true);
											}
										}}
									/>
								</div>
							</Disclosure>
							<Disclosure
								className="gui-voice-advanced"
								summaryClassName="gui-voice-advanced__summary"
								summary={
									<>
										<MorphIcon
											icon={MessageSquareIconData}
											size={14}
											spring="snappy"
											reducedMotion="user"
											className="h-3.5 w-3.5 gui-voice-advanced__icon"
										/>
										<span className="gui-voice-advanced__title">{t("settings.voiceTestDisclosure")}</span>
										<span className="gui-voice-advanced__meta">{t("settings.voiceTestDisclosureMeta")}</span>
										<Icon name="arrow-right-s" className="h-3.5 w-3.5 gui-voice-advanced__chevron" />
									</>
								}
							>
								<div className="gui-voice-advanced__body">
									<MockConversationPreview
										showAvatars={showAvatars}
										assistantMarkdown={TTS_SAMPLE_MARKDOWN}
										assistantActions={
											<>
												<SpeakAction rpc={rpc} markdown={TTS_SAMPLE_MARKDOWN} sessionId={sessionId} />
												<StreamPreviewAction
													rpc={rpc}
													markdown={TTS_SAMPLE_MARKDOWN}
													sessionId={sessionId}
												/>
											</>
										}
										extraMessages={dictatedMessages.map((text, i) => (
											<MockUserRow key={`${i}:${text}`} markdown={text} showAvatar={showAvatars} />
										))}
										composer={
											<MockComposer
												inputStyle={composerInputStyle}
												voiceActive={
													dictationPhase === "recording" || dictationPhase === "transcribing"
														? dictationPhase
														: undefined
												}
												onVoiceHoldStart={() => {
													if (!dictating && sttOn && rpc) toggleDictation();
												}}
												overlays={
													<VoiceOverlays
														dictation={{
															phase:
																dictationPhase === "recording" || dictationPhase === "transcribing"
																	? dictationPhase
																	: "idle",
															secondsRef: recordSecondsRef,
															levelRef: recordLevelRef,
															liveText: liveDictationText,
															error: dictationError,
														}}
														modelKey={previewModelKey}
													/>
												}
												input={
													liveDictationText ? (
														<span aria-live="polite">{liveDictationText}</span>
													) : (
														<span>{t("settings.voiceInputTestDescription")}</span>
													)
												}
												mic={
													sttOn ? (
														<VoiceButton
															state={
																dictationPhase === "recording" || dictationPhase === "transcribing"
																	? dictationPhase
																	: "idle"
															}
															disabled={!rpc}
															onToggle={toggleDictation}
														/>
													) : null
												}
											/>
										}
									/>
								</div>
							</Disclosure>
						</>
					) : (
						<>
							<DisabledVoicePluginNote rpc={rpc} unitId="tts" copyKey="voice tts plugin disabled" />
							<SchemaTabSection
								rpc={rpc}
								tabs={VOICE_TABS}
								groups={VOICE_GROUPS}
								includeKeys={LIVE_VOICE_ONLY_KEYS}
								conditions={schemaConditions}
								groupLabels={false}
							/>
						</>
					)
				) : sttOn ? (
					<DictationHistorySettings rpc={rpc} />
				) : (
					<DisabledVoicePluginNote rpc={rpc} unitId="stt" copyKey="voice stt plugin disabled" />
				)}
			</HeightMorph>

			<SpeakerEnrollment
				open={enrollmentOpen}
				onClose={() => setEnrollmentOpen(false)}
				rpc={rpc}
				hasProfile={hasVoiceProfile}
				onChanged={() => void refreshSpeaker()}
			/>
		</div>
	);
}

/** Plugin entry: the settings.section mount renders the default export. */
export default VoiceSection;
