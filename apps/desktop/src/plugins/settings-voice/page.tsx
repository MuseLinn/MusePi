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
import { t, tLoose } from "@musepi/client-core";
import {
	isSttDownloadEvent,
	isTtsDownloadEvent,
	type SttDownloadEvent,
	type SttModelRow,
	type SttModelStatusResponse,
	type TtsDownloadEvent,
	type TtsModelRow,
	type TtsModelStatusResponse,
} from "@musepi/pi-wire";
import { TriangleAlert as TriangleAlertIconData, Volume2 as Volume2IconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@musepi/client-ui-composer/src/i18n-voice";
import type { RpcClient } from "@musepi/client-core";
import { useAvatarPreference } from "@musepi/client-core/src/lib/avatar-preference";
import { applyDictationPostprocess } from "@musepi/client-core/src/lib/dictation-postprocess";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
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
import { VoiceOverlays } from "@musepi/client-ui-composer/src/composer/voice-overlays";
import {
	MockComposer,
	MockConversationPreview,
	MockUserRow,
} from "@musepi/client-ui-conversation/src/client/MockConversationPreview";
import { Icon } from "@musepi/client-ui-primitives";
import { SchemaTabSection } from "@musepi/client-ui-settings-form";
import { useExtensionRegistry } from "../../lib/slot-host";
import { DictationHistorySettings } from "./dictation-history";
import { DictationPipelineSettings } from "./dictation-pipeline";
import { GlobalDictationSettings } from "./global-dictation";

/* ── Speech-model download state (stt/tts .modelStatus / .modelDownload) ──
 *  The RPC contracts (`SttModelRow`/`TtsModelRow`, the status responses, the
 *  `*.download*` event unions + their guards) live in @musepi/pi-wire so the
 *  desktop and peer shells can never drift apart. Both channels share one
 *  shape: fire-and-forget download RPC, progress AND both terminal outcomes
 *  riding the global event stream, so state survives page remounts and stays
 *  in sync across every open window. Only the renderer's own row state
 *  stays local. */

/** Either wire download-event union — the picker normalizes both STT
 *  (percent + bytes + file label) and TTS (percent + stage label) ticks
 *  through this one shape. */
type AnyModelDownloadEvent = SttDownloadEvent | TtsDownloadEvent;

/** Active-download row, normalized from whichever wire event arrived. */
interface ActiveDownload {
	modelKey: string;
	percent: number;
	loaded: number;
	total: number;
	label: string;
}

function formatBytes(n: number): string {
	if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GB`;
	if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(0)} MB`;
	if (n >= 1 << 10) return `${(n / (1 << 10)).toFixed(0)} KB`;
	return `${n} B`;
}

/** Per-tier presentation metadata (openchamber model-card parity): size
 *  mirrors the daemon registry's download footprint; badge/desc are
 *  humanized one-liners (i18n keys registered by ui-composer's i18n-voice — the
 *  English sentence IS the key, matching the core map's contract). Local UI
 *  data only — the wire row stays { key, label, cached }. Kept in sync with
 *  composer/voice-setup.tsx SIZE_HINTS (STT half). */
interface TierMeta {
	size: string;
	badge?: string;
	desc: string;
}

/** STT tiers — sizes mirror `stt/models.ts` `sizeHint`. Exported: the plugin
 *  detail dialog embeds the same picker card (one source for both surfaces). */
export const TIER_META: Record<string, TierMeta> = {
	fast: { size: "~60 MB", badge: "Lightweight", desc: "Lightweight and fast — best for quick English notes" },
	balanced: {
		size: "~190 MB",
		badge: "Multilingual · default",
		desc: "Balanced default — multilingual, Chinese included",
	},
	turbo: { size: "~600 MB", badge: "99 languages", desc: "Widest language coverage — larger download, slower" },
	// Parakeet TDT v3's 25 languages are all European — the sherpa worker
	// cannot switch language, so CJK speech transcribes to empty. The copy
	// must say so: zh users picking the SoTA badge blindly got silence.
	parakeet: {
		size: "~680 MB",
		badge: "SoTA · EN/EU only",
		desc: "Top accuracy for English & European speech — no Chinese",
	},
	sensevoice: {
		size: "~239 MB",
		badge: "Chinese-optimized · zh/en",
		desc: "Chinese-optimized — Mandarin, Cantonese & mixed zh/en",
	},
};

/** TTS tiers — sizes mirror `tts/models.ts`: MeloTTS-zh ships model.onnx
 *  ~163 MB (+tokens/lexicon, negligible); Kokoro-82M loads at the default
 *  q8 precision, i.e. the 82M-param weights ≈ 85 MB on disk. Exported: the
 *  plugin detail dialog embeds the same picker card. */
export const TTS_TIER_META: Record<string, TierMeta> = {
	kokoro: {
		size: "~85 MB",
		badge: "English-first",
		desc: "SoTA English & code narration — no Chinese",
	},
	"melotts-zh": {
		size: "~165 MB",
		badge: "Chinese",
		desc: "Mandarin narration with mixed zh/en",
	},
};

/** Map each voice entry component to the model tiers it provides. */
export const STT_COMPONENT_TIERS: Record<string, readonly string[]> = {
	whisper: ["fast", "balanced", "turbo"],
	sensevoice: ["sensevoice"],
	parakeet: ["parakeet"],
};
export const TTS_COMPONENT_TIERS: Record<string, readonly string[]> = {
	kokoro: ["kokoro"],
	"melotts-zh": ["melotts-zh"],
};

/** Hide tiers whose entry component is disabled in the shared registry. */
export function hiddenTiersFromComponents(
	components: { id: string; enabled: boolean }[] | undefined,
	tierMap: Record<string, readonly string[]>,
): ReadonlySet<string> {
	const hidden = new Set<string>();
	for (const component of components ?? []) {
		if (component.enabled) continue;
		for (const tier of tierMap[component.id] ?? []) hidden.add(tier);
	}
	return hidden;
}

/** Speech-model picker: ONE card where each tier is a radio row — selecting
 *  a tier writes the backing setting. The STT and TTS pickers are the same
 *  card over two wire channels, so the component takes the channel endpoints
 *  as props instead of forking. They differ in one behavior: the STT card
 *  auto-fetches on pick (a selected tier you cannot use is a broken default),
 *  while the TTS card leaves the download to the per-row button — synthesis
 *  falls back across tiers by text script, so an uncached pick still reads
 *  aloud through the other model. */
interface SpeechModelPickerProps {
	rpc: RpcClient | null;
	/** i18n key for the section title and the radiogroup's aria-label. */
	titleKey: string;
	/** DOM radio-group name (keeps the two cards' radios independent). */
	radioName: string;
	statusMethod: "stt.modelStatus" | "tts.modelStatus";
	downloadMethod: "stt.modelDownload" | "tts.modelDownload";
	/** Setting a radio write commits to (`settings.set <key>`). */
	settingsKey: "stt.modelName" | "tts.localModel";
	/** Optional per-tier voice picker (TTS only): when set, the SELECTED row
	 *  expands its wire-reported voice catalog as a radio sub-list writing this
	 *  key. The catalog is the daemon registry's `voices` for that tier (sherpa
	 *  catalog order = sid order) — the GUI never invents speaker ids. */
	voiceSettingsKey?: "tts.localVoice";
	meta: Record<string, TierMeta>;
	isDownloadEvent: (value: unknown) => value is AnyModelDownloadEvent;
	/** STT passes true: selecting an uncached tier starts its download AND a
	 *  seeded selection pointing at missing weights auto-fetches (fresh
	 *  machine). TTS omits it (default false): local synthesis routes zh text
	 *  to the Mandarin tier automatically, so an uncached pick still reads
	 *  aloud — the per-row download button is the only fetch trigger. */
	autoFetchOnSelect?: boolean;
	/** Tiers hidden by a disabled plugin component (voice.* engine blacklist):
	 *  filtered out of the row list in real time — flipping a component switch
	 *  in the capability center immediately shrinks the picker, no remount. */
	hiddenTiers?: ReadonlySet<string>;
}

/** The STT/TTS pickers are one component over two wire channels — exported
 *  for the voice-settings contract tests (the TTS half is the only part
 *  without a pre-existing card to lean on). */
export function SpeechModelPicker({
	rpc,
	titleKey,
	radioName,
	statusMethod,
	downloadMethod,
	settingsKey,
	voiceSettingsKey,
	meta,
	isDownloadEvent,
	autoFetchOnSelect,
	hiddenTiers,
}: SpeechModelPickerProps): ReactNode {
	const [models, setModels] = useState<(SttModelRow | TtsModelRow)[] | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [voiceSelected, setVoiceSelected] = useState<string | null>(null);
	const [active, setActive] = useState<ActiveDownload | null>(null);
	const [error, setError] = useState<{ modelKey: string; message: string } | null>(null);
	const [deletingKey, setDeletingKey] = useState<string | null>(null);
	const skipAutoFetch = useRef(false);
	const { confirm } = useConfirm();
	// Single settlement timer: cleared before rescheduling and on unmount,
	// so stacked terminal events can never fire stale refreshes.
	const settleTimer = useRef<number | null>(null);

	const refresh = useCallback(() => {
		void rpc
			?.request<SttModelStatusResponse | TtsModelStatusResponse>(statusMethod, {})
			.then(res => {
				setModels(res.models);
				// Window mounted mid-download: seed a 0% row from the daemon's
				// in-flight list instead of showing an enabled download button
				// until the next progress tick arrives.
				setActive(
					prev =>
						prev ??
						(res.downloads?.[0]
							? { modelKey: res.downloads[0], percent: 0, loaded: 0, total: 0, label: "" }
							: null),
				);
				// Seed the radio from the daemon-resolved default when the
				// setting itself gave us nothing (unset → built-in default).
				setSelected(prev => (prev === null && typeof res.defaultKey === "string" ? res.defaultKey : prev));
			})
			.catch(() => setModels([]));
	}, [rpc, statusMethod]);

	useEffect(() => {
		refresh();
		// Seed the radio selection from the live setting (default tier when unset).
		void rpc
			?.request<Record<string, unknown>>("settings.get", {
				keys: voiceSettingsKey ? [settingsKey, voiceSettingsKey] : [settingsKey],
			})
			.then(v => {
				if (typeof v?.[settingsKey] === "string") setSelected(v[settingsKey] as string);
				if (voiceSettingsKey && typeof v?.[voiceSettingsKey] === "string") {
					setVoiceSelected(v[voiceSettingsKey] as string);
				}
			})
			.catch(() => {});
		if (!rpc) return;
		const off = rpc.addEventListener(event => {
			const p = event.payload;
			if (!isDownloadEvent(p)) return;
			// Discriminate on the exact literal (endsWith would not narrow).
			if (p.type === "stt.downloadProgress" || p.type === "tts.downloadProgress") {
				setActive({
					modelKey: p.modelKey,
					percent: p.percent,
					loaded: p.loaded ?? 0,
					total: p.total ?? 0,
					label: p.label ?? "",
				});
				return;
			}
			if (p.type === "stt.downloadDone" || p.type === "tts.downloadDone") {
				// Let the bar paint 100% briefly, then clear + re-check cache.
				if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
				settleTimer.current = window.setTimeout(() => {
					settleTimer.current = null;
					setActive(null);
					refresh();
				}, 1200);
				return;
			}
			// *.downloadError: fire-and-forget request means the RPC itself
			// never rejects — the failure only arrives here. Keep the tier key
			// so the row can be named; other models' UI state is untouched.
			setError({ modelKey: p.modelKey ?? "", message: p.message ?? "download failed" });
			// Retire the stuck row: without this the tier stays on a progress
			// bar that will never advance (peer parity).
			setActive(null);
			refresh();
		});
		return () => {
			off();
			if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
		};
	}, [rpc, refresh, settingsKey, voiceSettingsKey, isDownloadEvent]);

	const download = useCallback(
		(modelKey: string): void => {
			setError(null);
			setActive({ modelKey, percent: 0, loaded: 0, total: 0, label: "" });
			void rpc?.request(downloadMethod, { modelKey }).catch(err => {
				// Only reachable for immediate rejections (bad key, daemon offline).
				setActive(null);
				setError({ modelKey, message: err instanceof Error ? err.message : String(err) });
			});
		},
		[rpc, downloadMethod],
	);

	const remove = useCallback(
		async (modelKey: string): Promise<void> => {
			if (!rpc || deletingKey) return;
			const accepted = await confirm(
				tLoose("Delete this local model and free its disk space?"),
				tLoose("Delete model"),
				{
					destructive: true,
				},
			);
			if (!accepted) return;
			setDeletingKey(modelKey);
			setError(null);
			try {
				await rpc.request(statusMethod === "stt.modelStatus" ? "stt.modelDelete" : "tts.modelDelete", { modelKey });
				skipAutoFetch.current = true;
				setSelected(previous => (previous === modelKey ? "" : previous));
				refresh();
			} catch (cause) {
				setError({ modelKey, message: cause instanceof Error ? cause.message : String(cause) });
			} finally {
				setDeletingKey(null);
			}
		},
		[rpc, deletingKey, confirm, statusMethod, refresh],
	);

	const select = (modelKey: string): void => {
		if (!rpc || modelKey === selected) return;
		setSelected(modelKey);
		setError(null);
		void rpc.request("settings.set", { key: settingsKey, value: modelKey }).catch(err => {
			setError({ modelKey, message: err instanceof Error ? err.message : String(err) });
		});
	};

	/** Voice radio (TTS card only): writes the chosen catalog id, which the
	 *  daemon maps to the model's speaker id (resolveSherpaSpeakerId for
	 *  sherpa tiers). No auto-download: the tier card's own rules apply. */
	const selectVoice = (voiceId: string): void => {
		if (!rpc || !voiceSettingsKey || voiceId === voiceSelected) return;
		setVoiceSelected(voiceId);
		void rpc
			.request("settings.set", { key: voiceSettingsKey, value: voiceId })
			.catch(err =>
				setError({ modelKey: selected ?? "", message: err instanceof Error ? err.message : String(err) }),
			);
	};

	// Auto-fetch (STT only): selecting an uncached tier starts its download —
	// both for explicit clicks (handled in the row's onChange via `download`)
	// and for a seed selection pointing at weights that aren't on disk yet
	// (fresh machine). TTS never auto-fetches — see the prop's contract.
	// The row set is the COMPONENT-VISIBLE subset: a hidden tier (its engine
	// disabled in the plugin's component settings) is not a selection the
	// user can make, so it must not seed an auto-download either.
	const visibleModels = models?.filter(m => !hiddenTiers?.has(m.key)) ?? null;
	const selectedRow = visibleModels?.find(m => m.key === selected) ?? null;
	useEffect(() => {
		if (!autoFetchOnSelect) return;
		if (skipAutoFetch.current) {
			skipAutoFetch.current = false;
			return;
		}
		if (!selectedRow || selectedRow.cached || active !== null) return;
		download(selectedRow.key);
	}, [selectedRow, active, download, autoFetchOnSelect]);

	const errorLabel = error ? models?.find(m => m.key === error.modelKey)?.label : undefined;

	return (
		<div className="gui-settings-section">
			<div className="gui-settings-section-title">{tLoose(titleKey)}</div>
			{visibleModels === null ? (
				<div className="gui-settings-row">
					<div className="gui-settings-row-desc">…</div>
				</div>
			) : visibleModels.length === 0 ? (
				<div className="gui-settings-row">
					<div className="gui-settings-row-desc">{tLoose("all speech engines disabled hint")}</div>
				</div>
			) : (
				<div className="gui-stt-picker" role="radiogroup" aria-label={tLoose(titleKey)}>
					{visibleModels.map(m => {
						const isSelected = selected === m.key;
						// Narrowing shape matters: `active !== null && …` lets tsgo
						// narrow `active` through this alias inside the branch below.
						const isActive = active !== null && active.modelKey === m.key;
						const tierMeta = meta[m.key] ?? { size: "", desc: "" };
						// The selected tier's voice catalog (wire-reported; sherpa
						// catalog order = sid order — never invent ids). Only TTS
						// rows carry `voices` — the STT channel's rows don't.
						const rowVoices = "voices" in m ? m.voices : undefined;
						const tierVoices = isSelected && voiceSettingsKey ? (rowVoices ?? []) : [];
						const tierVoiceChecked =
							voiceSelected && tierVoices.some(v => v.id === voiceSelected)
								? voiceSelected
								: (tierVoices[0]?.id ?? null);
						return (
							<div key={m.key} className={`gui-stt-row${isSelected ? " gui-stt-row--selected" : ""}`}>
								<label className="gui-stt-row-radio">
									<input
										type="radio"
										name={radioName}
										checked={isSelected}
										disabled={!rpc}
										onChange={() => {
											select(m.key);
											// Auto-fetch on pick (STT only): a selected
											// tier you cannot use (weights missing, no
											// download running) is a broken default —
											// mirror the effect above for the click path.
											if (autoFetchOnSelect && !m.cached && active === null) download(m.key);
										}}
									/>
									<span className="gui-stt-row-main">
										<span className="gui-stt-row-head">
											<span className="gui-stt-row-label">{m.label}</span>
											{tierMeta.badge && <span className="gui-stt-badge">{tLoose(tierMeta.badge)}</span>}
											<span className="gui-stt-row-size">{tierMeta.size}</span>
										</span>
										<span className="gui-stt-row-desc">{tLoose(tierMeta.desc)}</span>
										{isActive ? (
											<span className="gui-stt-row-progress" aria-live="polite">
												<progress
													max={100}
													value={active.percent}
													aria-label={`${m.label} ${active.percent}%`}
												/>
												<span>
													{active.percent}% · {active.label}
													{active.loaded > 0
														? ` · ${formatBytes(active.loaded)}${active.total > 0 ? ` / ${formatBytes(active.total)}` : ""}`
														: ""}
												</span>
											</span>
										) : null}
									</span>
								</label>
								{/* Per-tier voice picker (TTS card only): rendered for the
								 *  SELECTED tier from the wire-reported catalog — catalog
								 *  order is the sherpa sid order, so what the GUI offers
								 *  is exactly what the model speaks with. */}
								{tierVoices.length > 0 && (
									<div className="gui-stt-voices" role="radiogroup" aria-label={t("settings.voice")}>
										{tierVoices.map(voice => (
											<label key={voice.id} className="gui-stt-voice-radio">
												<input
													type="radio"
													name={`${radioName}-voice-${m.key}`}
													checked={voice.id === tierVoiceChecked}
													disabled={!rpc}
													onChange={() => selectVoice(voice.id)}
												/>
												<span>{voice.label}</span>
											</label>
										))}
									</div>
								)}
								{m.cached ? (
									<span className="gui-stt-row-actions">
										<span className="gui-stt-row-ready">✓ {t("settings.modelReadyOffline")}</span>
										<button
											type="button"
											className="gui-btn"
											disabled={!rpc || deletingKey !== null || active !== null}
											onClick={() => void remove(m.key)}
										>
											{deletingKey === m.key ? "…" : tLoose("Delete model")}
										</button>
									</span>
								) : !isActive ? (
									<button
										type="button"
										className="gui-btn"
										disabled={!rpc || active !== null}
										onClick={() => download(m.key)}
									>
										<Icon name="download" className="h-3.5 w-3.5" />
										{t("settings.download")}
									</button>
								) : null}
							</div>
						);
					})}
				</div>
			)}
			{autoFetchOnSelect && selectedRow && !selectedRow.cached && (
				<div className="gui-settings-row-desc">{tLoose("downloads automatically when selected")}</div>
			)}
			{error && (
				<div className="gui-settings-row">
					<div className="gui-settings-row-desc" role="alert">
						{errorLabel ? `${errorLabel}: ` : ""}
						{error.message}
					</div>
					<button type="button" className="gui-btn" aria-label="settings.dismiss" onClick={() => setError(null)}>
						✕
					</button>
				</div>
			)}
		</div>
	);
}

/** STT picker card (语音识别模型): the four tiers write `stt.modelName` and
 *  auto-fetch on pick — a selected tier you cannot use is a broken default. */
function SttModelPickerCard({
	rpc,
	hiddenTiers,
}: {
	rpc: RpcClient | null;
	hiddenTiers?: ReadonlySet<string>;
}): ReactNode {
	return (
		<SpeechModelPicker
			rpc={rpc}
			titleKey="speech recognition model"
			radioName="stt-model"
			statusMethod="stt.modelStatus"
			downloadMethod="stt.modelDownload"
			settingsKey="stt.modelName"
			meta={TIER_META}
			isDownloadEvent={isSttDownloadEvent}
			autoFetchOnSelect
			hiddenTiers={hiddenTiers}
		/>
	);
}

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

/** 测试语音输出 — the read-aloud entry (the transcript's .tr-action slot)
 *  mounted on the preview's assistant row. Synthesis uses the CURRENT schema
 *  values (read live from settings.get, so the test always matches what
 *  chat playback will use). State machine carried over from the former
 *  TtsTestCard, unchanged. Exported for the voice-settings contract tests. */
export function SpeakAction({
	rpc,
	markdown,
	sessionId,
}: {
	rpc: RpcClient | null;
	markdown: string;
	sessionId?: string | null;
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
				keys: ["tts.localVoice", "tts.rate", "tts.inputMode", "tts.enhanced"],
			})
			.then(
				v =>
					new Promise<void>(resolve => {
						stopRef.current = speak(
							markdown,
							rpc,
							{
								voice: typeof v["tts.localVoice"] === "string" ? (v["tts.localVoice"] as string) : undefined,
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
			className={`tr-action${speaking ? " tr-action--speaking" : ""}${state === "error" ? " tr-action--error" : ""}`}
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
}: {
	rpc: RpcClient | null;
	markdown: string;
	sessionId?: string | null;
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
				keys: ["tts.localVoice", "tts.rate", "tts.inputMode", "tts.enhanced"],
			});
		} catch {
			return;
		}
		const speaker = createIncrementalSpeaker(
			rpc,
			{
				voice: typeof v["tts.localVoice"] === "string" ? (v["tts.localVoice"] as string) : undefined,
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
	const label = running ? tLoose("Stop streaming preview") : tLoose("Streaming preview");
	return (
		<button
			type="button"
			className={`tr-action${running ? " tr-action--speaking" : ""}`}
			title={label}
			aria-label={label}
			disabled={!rpc}
			onClick={toggle}
		>
			<MorphIcon icon={Volume2IconData} size={14} spring="snappy" reducedMotion="user" className="h-3.5 w-3.5" />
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
			<div className="gui-settings-row">
				<div className="min-w-0 flex-1">
					<div className="gui-settings-row-label">{tLoose(copyKey)}</div>
					<div className="gui-settings-row-desc">{tLoose("voice plugin disabled hint")}</div>
				</div>
				<button type="button" className="gui-btn" disabled={!rpc || busy} onClick={enable}>
					<Icon name="volume-up" className="h-3.5 w-3.5" />
					{tLoose("voice plugin enable")}
				</button>
			</div>
		</div>
	);
}

/** Settings → 语音。 */
export function VoiceSection({ rpc, sessionId }: { rpc: RpcClient | null; sessionId?: string | null }): ReactNode {
	// Schema keys render via SchemaTabSection below — minus stt.modelName and
	// tts.localModel, which the two picker cards render as radio rows (bare
	// enum dropdowns made the tiers unreadable). The shared device picker owns
	// enumeration and preview capture; local state covers only dictation.
	// Dictation test state machine: idle → recording (live level meter) →
	// transcribing → result / error. Phase drives the shared VoiceButton
	// and VoiceOverlays strip, exactly as in the real composer.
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
		}),
		[sttOn, ttsOn],
	);
	// Entry-component state and the daemon model catalog share the same fiber registry.
	const sttHiddenTiers = useMemo(() => hiddenTiersFromComponents(sttItem?.components, STT_COMPONENT_TIERS), [sttItem]);
	const ttsHiddenTiers = useMemo(() => hiddenTiersFromComponents(ttsItem?.components, TTS_COMPONENT_TIERS), [ttsItem]);
	// Session chrome mirrors the chat surface (same localStorage keys
	// ChatView reads), so the preview shows exactly what a conversation
	// looks like under the current 外观 toggles.
	const showAvatars = useAvatarPreference();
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
				keys: ["stt.wordReplacements", "stt.cleanupFillers", "stt.modelName"],
			})
			.then(values => {
				pipelineRef.current = {
					replacements: typeof values?.["stt.wordReplacements"] === "string" ? values["stt.wordReplacements"] : "",
					cleanup: values?.["stt.cleanupFillers"] !== false,
				};
				setPreviewModelKey(typeof values?.["stt.modelName"] === "string" ? values["stt.modelName"] : "");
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

	return (
		<>
			<h2 className="gui-settings-page-title">{tLoose("voice settings")}</h2>

			{/* All voice schema rows share one tab and group with the TUI.
			 * stt.modelName and tts.localModel are excluded: the picker cards
			 * own them (a bare enum dropdown buried in the list made the four
			 * STT tiers unreadable, and left zh users no way at all to pick
			 * the Mandarin TTS tier). Disabled packages hide their dependent
			 * rows without changing the persisted domain switches. */}
			<SchemaTabSection
				rpc={rpc}
				tabs={["voice"]}
				groups={["Speech"]}
				excludeKeys={[
					"stt.modelName",
					"tts.localModel",
					"dictation.globalEnabled",
					"dictation.globalShortcut",
					"dictation.globalTrigger",
					"stt.cleanupFillers",
					"stt.wordReplacements",
					"stt.autoEnhance",
					"stt.historyEnabled",
					"stt.historyRetentionDays",
					...(ttsOn ? [] : (["providers.tts"] as const)),
				]}
				excludePrefixes={[...(sttOn ? [] : (["stt."] as const)), ...(ttsOn ? [] : (["tts.", "speech."] as const))]}
				conditions={schemaConditions}
			/>
			<GlobalDictationSettings rpc={rpc} />
			{sttOn && <DictationPipelineSettings rpc={rpc} />}
			{sttOn && <DictationHistorySettings rpc={rpc} />}
			{ttsOn && (
				<div className="gui-settings-section">
					<div className="gui-settings-section-title">{tLoose("How the read-aloud settings fit together")}</div>
					<div className="gui-settings-section-desc">{tLoose("read aloud dependency hint")}</div>
				</div>
			)}
			{sttOn && (
				<div className="gui-settings-section">
					<div className="gui-settings-row">
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{tLoose("Your voice")}</div>
							<div className="gui-settings-row-desc">
								{tLoose("Only your voiceprint is stored on this device.")}
							</div>
						</div>
						<button type="button" className="gui-btn" disabled={!rpc} onClick={() => setEnrollmentOpen(true)}>
							<Icon name="mic" className="h-3.5 w-3.5" />
							{hasVoiceProfile ? tLoose("Re-enroll") : tLoose("Enroll voice")}
						</button>
					</div>
				</div>
			)}
			<SpeakerEnrollment
				open={enrollmentOpen}
				onClose={() => setEnrollmentOpen(false)}
				rpc={rpc}
				hasProfile={hasVoiceProfile}
				onChanged={() => void refreshSpeaker()}
			/>
			{sttOn ? (
				<SttModelPickerCard rpc={rpc} hiddenTiers={sttHiddenTiers} />
			) : (
				<DisabledVoicePluginNote rpc={rpc} unitId="stt" copyKey="voice stt plugin disabled" />
			)}
			{ttsOn ? (
				<TtsModelPickerCard rpc={rpc} hiddenTiers={ttsHiddenTiers} />
			) : (
				<DisabledVoicePluginNote rpc={rpc} unitId="tts" copyKey="voice tts plugin disabled" />
			)}

			{/* Live voice I/O test: not expressible in schema. Hosted by the
			 * SHARED simulated conversation view — dictation starts from the
			 * preview composer's real mic button (re-record = press the mic
			 * again) and every transcript lands as a user message in the
			 * preview (multi-turn accumulation), while the fixed assistant
			 * sample carries the read-aloud action — exactly how chat will
			 * look and sound. */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{tLoose("voice test preview")}</div>
				<div className="gui-settings-section-desc">{tLoose("voice test preview description")}</div>
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.voiceInputDevice")}</div>
						<div className="gui-settings-row-desc">{t("settings.voiceInputDeviceHint")}</div>
					</div>
					<VoiceInputDevicePicker active={sttOn && !dictating} />
				</div>
				<MockConversationPreview
					showAvatars={showAvatars}
					assistantMarkdown={TTS_SAMPLE_MARKDOWN}
					assistantActions={
						ttsOn ? (
							<>
								<SpeakAction rpc={rpc} markdown={TTS_SAMPLE_MARKDOWN} sessionId={sessionId} />
								<StreamPreviewAction rpc={rpc} markdown={TTS_SAMPLE_MARKDOWN} sessionId={sessionId} />
							</>
						) : undefined
					}
					extraMessages={dictatedMessages.map((text, i) => (
						<MockUserRow key={`${i}:${text}`} markdown={text} showAvatar={showAvatars} />
					))}
					composer={
						<MockComposer
							overlays={
								<VoiceOverlays
									dictation={{
										phase:
											dictationPhase === "recording" || dictationPhase === "transcribing"
												? dictationPhase
												: "idle",
										secondsRef: recordSecondsRef,
										levelRef: recordLevelRef,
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
		</>
	);
}

/** Plugin entry: the settings.section mount renders the default export. */
export default VoiceSection;
