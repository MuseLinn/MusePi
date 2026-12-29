/**
 * Speech-model picker cards shared by the voice settings page and the plugin
 * detail dialog (extracted from settings-voice/page.tsx): STT/TTS tier
 * metadata, the download-state normalization both channels share, and the
 * SpeechModelPicker card itself. The daemon schema remains the source of
 * truth for settings keys; only the picker presentation lives here.
 */
import { t, tLoose } from "@musepi/client-core";
import { onDaemonEvents } from "@musepi/client-core/src/lib/daemon-events-hub";
import {
	isSttDownloadEvent,
	type SttDownloadEvent,
	type SttModelRow,
	type SttModelStatusResponse,
	type TtsDownloadEvent,
	type TtsModelRow,
	type TtsModelStatusResponse,
} from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import "@musepi/client-ui-composer/src/i18n-voice";
import type { RpcClient } from "@musepi/client-core";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { speak } from "@musepi/client-core/src/lib/voice";
import { Button, Icon, InspectorCard } from "@musepi/client-ui-primitives";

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
	"qwen3-0.6b": {
		size: "~940 MB",
		badge: "Chinese SoTA · 52 langs",
		desc: "High-accuracy Chinese, dialects & mixed zh/en (~1.5–2.5 GB RAM)",
	},
	"qwen3-1.7b": {
		size: "~2.3 GB",
		badge: "Flagship · High RAM",
		desc: "Top local accuracy for complex zh/en (~3.5–4.5 GB RAM, slower on CPU)",
	},
};

/** TTS tiers — sizes mirror `tts/models.ts`: Kokoro v1.1-zh INT8 downloads ~175 MB
 *  across weights + voices.bin + lexicons + FSTs; Kokoro-82M v1.0 loads at q8 ≈ 85 MB;
 *  MeloTTS-zh ships model.onnx ~163 MB (+dict/FSTs). Exported: the plugin detail
 *  dialog embeds the same picker card. */
export const TTS_TIER_META: Record<string, TierMeta> = {
	"kokoro-zh": {
		size: "~175 MB",
		badge: "Chinese SoTA · Multi-voice",
		desc: "SoTA Mandarin & mixed zh/en — 10 curated Chinese & English voices",
	},
	"matcha-zh": {
		size: "~130 MB",
		badge: "Fast · Chinese/EN",
		desc: "Ultra-fast Mandarin & mixed zh/en on CPU (~4–5× faster than Kokoro), single voice",
	},
	kokoro: {
		size: "~85 MB",
		badge: "English-first",
		desc: "Lightweight English & code narration — 12 voices, no Chinese",
	},
	"melotts-zh": {
		size: "~165 MB",
		badge: "Legacy · Single voice",
		desc: "Classic VITS Mandarin & mixed zh/en — single female voice",
	},
};

/** Map each voice entry component to the model tiers it provides. */
export const STT_COMPONENT_TIERS: Record<string, readonly string[]> = {
	whisper: ["fast", "balanced", "turbo"],
	sensevoice: ["sensevoice"],
	parakeet: ["parakeet"],
	qwen3: ["qwen3-0.6b", "qwen3-1.7b"],
};
export const TTS_COMPONENT_TIERS: Record<string, readonly string[]> = {
	"kokoro-zh": ["kokoro-zh"],
	"matcha-zh": ["matcha-zh"],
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
	const [previewingVoice, setPreviewingVoice] = useState<string | null>(null);
	const [active, setActive] = useState<ActiveDownload | null>(null);
	const [error, setError] = useState<{ modelKey: string; message: string } | null>(null);
	const [deletingKey, setDeletingKey] = useState<string | null>(null);
	const skipAutoFetch = useRef(false);
	const previewStopRef = useRef<(() => void) | null>(null);
	const ttsRateRef = useRef<number>(1);
	const { confirm } = useConfirm();
	// Single settlement timer: cleared before rescheduling and on unmount,
	// so stacked terminal events can never fire stale refreshes.
	const settleTimer = useRef<number | null>(null);

	const stopPreview = useCallback((): void => {
		previewStopRef.current?.();
		previewStopRef.current = null;
		setPreviewingVoice(null);
	}, []);

	useEffect(() => () => previewStopRef.current?.(), []);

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
				keys: voiceSettingsKey ? [settingsKey, voiceSettingsKey, "tts.rate"] : [settingsKey],
			})
			.then(v => {
				if (typeof v?.[settingsKey] === "string") setSelected(v[settingsKey] as string);
				if (voiceSettingsKey && typeof v?.[voiceSettingsKey] === "string") {
					setVoiceSelected(v[voiceSettingsKey] as string);
				}
				if (voiceSettingsKey && typeof v?.["tts.rate"] === "number" && Number.isFinite(v["tts.rate"])) {
					ttsRateRef.current = v["tts.rate"];
				}
			})
			.catch(() => {});
		if (!rpc) return;
		const off = onDaemonEvents(
			rpc,
			[
				"stt.downloadProgress",
				"stt.downloadDone",
				"stt.downloadError",
				"tts.downloadProgress",
				"tts.downloadDone",
				"tts.downloadError",
			],
			event => {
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
			},
		);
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
			stopPreview();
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
		stopPreview();
		setSelected(modelKey);
		setError(null);
		void rpc.request("settings.set", { key: settingsKey, value: modelKey }).catch(err => {
			setError({ modelKey, message: err instanceof Error ? err.message : String(err) });
		});
	};

	const auditionVoice = useCallback(
		(modelKey: string, voice: { id: string; lang?: "zh" | "en" }, cached: boolean): void => {
			if (!rpc || !cached || typeof AudioContext === "undefined") return;
			const token = `${modelKey}:${voice.id}`;
			if (previewingVoice === token) {
				stopPreview();
				return;
			}
			stopPreview();
			setPreviewingVoice(token);
			const lang = voice.lang ?? (modelKey === "kokoro" ? "en" : "zh");
			const sample =
				lang === "en"
					? "Hello, this is a preview of the selected local voice."
					: "你好，这是当前选中的本地朗读音色，中英混读也很自然。";
			previewStopRef.current = speak(
				sample,
				rpc,
				{
					modelKey,
					voice: voice.id,
					rate: ttsRateRef.current,
				},
				activity => {
					if (activity.phase === "done" || activity.phase === "stopped" || activity.phase === "error") {
						setPreviewingVoice(prev => (prev === token ? null : prev));
						if (activity.phase === "error") {
							setError({ modelKey, message: activity.message });
						}
					}
				},
			);
		},
		[rpc, previewingVoice, stopPreview],
	);

	/** Voice radio (TTS card only): writes the chosen catalog id, which the
	 *  daemon maps to the model's speaker id (resolveSherpaSpeakerId for
	 *  sherpa tiers). When cached, picking a voice immediately auditions it. */
	const selectVoice = (modelKey: string, voice: { id: string; lang?: "zh" | "en" }, cached: boolean): void => {
		if (!rpc || !voiceSettingsKey) return;
		if (voice.id !== voiceSelected) {
			setVoiceSelected(voice.id);
			void rpc
				.request("settings.set", { key: voiceSettingsKey, value: voice.id })
				.catch(err =>
					setError({ modelKey: selected ?? "", message: err instanceof Error ? err.message : String(err) }),
				);
		}
		auditionVoice(modelKey, voice, cached);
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
	const cachedCount = visibleModels ? visibleModels.filter(m => m.cached).length : 0;
	const totalCount = visibleModels?.length ?? 0;

	return (
		<div className="gui-settings-section">
			<InspectorCard
				className="gui-stt-card"
				glowSize={240}
				nearDistance={150}
				icon={<Icon name={statusMethod === "stt.modelStatus" ? "mic" : "volume-up"} className="h-3.5 w-3.5" />}
				title={tLoose(titleKey)}
				meta={
					visibleModels && visibleModels.length > 0 ? (
						<span className={`gui-stt-card-meta${cachedCount > 0 ? " gui-stt-card-meta--ready" : ""}`}>
							<span className="gui-stt-card-meta-dot" aria-hidden="true" />
							<span>
								{cachedCount}/{totalCount}
							</span>
						</span>
					) : null
				}
			>
				{visibleModels === null ? (
					<div className="gui-stt-empty">
						<div className="gui-settings-row-desc">…</div>
					</div>
				) : visibleModels.length === 0 ? (
					<div className="gui-stt-empty">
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
							const badgeTone =
								m.key === "matcha-zh" || m.key === "kokoro-zh" || m.key === "sensevoice" || m.key === "balanced"
									? "accent"
									: m.key === "parakeet" || m.key === "kokoro"
										? "muted"
										: "neutral";
							// The selected tier's voice catalog (wire-reported; sherpa
							// catalog order / explicit sid — never invent ids). Only TTS
							// rows carry `voices` — the STT channel's rows don't.
							const rowVoices = "voices" in m ? m.voices : undefined;
							const tierVoices = isSelected && voiceSettingsKey ? (rowVoices ?? []) : [];
							const tierVoiceChecked =
								voiceSelected && tierVoices.some(v => v.id === voiceSelected)
									? voiceSelected
									: (tierVoices[0]?.id ?? null);
							const isTierPreviewing = previewingVoice?.startsWith(`${m.key}:`) ?? false;
							const voiceGroups: Array<{ label: string; voices: typeof tierVoices }> = [];
							const hasZh = tierVoices.some(v => v.lang === "zh");
							const hasEn = tierVoices.some(v => v.lang === "en");
							if (hasZh && hasEn) {
								const zhFemale = tierVoices.filter(v => v.lang === "zh" && v.gender !== "male");
								const zhMale = tierVoices.filter(v => v.lang === "zh" && v.gender === "male");
								const enVoices = tierVoices.filter(v => v.lang === "en");
								if (zhFemale.length > 0) voiceGroups.push({ label: tLoose("ZH female"), voices: zhFemale });
								if (zhMale.length > 0) voiceGroups.push({ label: tLoose("ZH male"), voices: zhMale });
								if (enVoices.length > 0) voiceGroups.push({ label: tLoose("EN"), voices: enVoices });
							}
							const renderVoiceChip = (voice: (typeof tierVoices)[number]): ReactNode => {
								const isChecked = voice.id === tierVoiceChecked;
								const isPreviewing = previewingVoice === `${m.key}:${voice.id}`;
								return (
									<label
										key={voice.id}
										className={`gui-stt-voice-radio${isChecked ? " is-active" : ""}${isPreviewing ? " is-previewing" : ""}`}
									>
										<input
											type="radio"
											className="gui-stt-native-radio"
											name={`${radioName}-voice-${m.key}`}
											checked={isChecked}
											disabled={!rpc}
											onChange={() => selectVoice(m.key, voice, m.cached)}
											onClick={() => {
												if (isChecked) auditionVoice(m.key, voice, m.cached);
											}}
										/>
										<span className="gui-stt-voice-dot" aria-hidden="true" />
										<span>{voice.label}</span>
									</label>
								);
							};
							return (
								<div
									key={m.key}
									className={`gui-stt-row${isSelected ? " gui-stt-row--selected" : ""}${m.cached ? " gui-stt-row--cached" : ""}`}
								>
									<label className="gui-stt-row-radio">
										<input
											type="radio"
											className="gui-stt-native-radio"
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
										<span className="gui-stt-radio-dot" aria-hidden="true" />
										<span className="gui-stt-row-main">
											<span className="gui-stt-row-head">
												<span className="gui-stt-row-label">{m.label}</span>
												{tierMeta.badge && (
													<span className="gui-stt-badge" data-tone={badgeTone}>
														{tLoose(tierMeta.badge)}
													</span>
												)}
												<span className="gui-stt-row-size">{tierMeta.size}</span>
											</span>
											<span className="gui-stt-row-desc">{tLoose(tierMeta.desc)}</span>
											{isActive ? (
												<span className="gui-stt-row-progress" aria-live="polite">
													<span
														className="gui-stt-progress-track"
														role="progressbar"
														aria-valuemin={0}
														aria-valuemax={100}
														aria-valuenow={Math.round(active.percent)}
														aria-label={`${m.label} ${active.percent}%`}
													>
														<span
															className="gui-stt-progress-fill"
															style={{ width: `${Math.max(0, Math.min(100, active.percent))}%` }}
														/>
													</span>
													<span className="gui-stt-progress-text">
														{active.percent}%{active.label ? ` · ${active.label}` : ""}
														{active.loaded > 0
															? ` · ${formatBytes(active.loaded)}${active.total > 0 ? ` / ${formatBytes(active.total)}` : ""}`
															: ""}
													</span>
												</span>
											) : null}
										</span>
									</label>
									{m.cached ? (
										<span className="gui-stt-row-actions">
											<span className="gui-stt-row-ready">
												<span className="gui-stt-ready-dot" aria-hidden="true" />
												{t("settings.modelReadyOffline")}
											</span>
											<Button
												variant="ghost"
												size="xs"
												leadingIcon="delete-bin"
												className="gui-stt-delete-btn"
												disabled={!rpc || deletingKey !== null || active !== null}
												onClick={() => void remove(m.key)}
											>
												{deletingKey === m.key ? "…" : tLoose("Delete model")}
											</Button>
										</span>
									) : !isActive ? (
										<span className="gui-stt-row-actions">
											<Button
												variant="secondary"
												size="sm"
												leadingIcon="download"
												className="gui-stt-download-btn"
												disabled={!rpc || active !== null}
												onClick={() => download(m.key)}
											>
												{t("settings.download")}
											</Button>
										</span>
									) : null}
									{/* Per-tier voice picker (TTS card only): rendered on its own
									 *  row below the title/actions bar so cached badges and delete
									 *  buttons stay right-aligned with the tier heading. */}
									{tierVoices.length > 0 && (
										<div className="gui-stt-voices" role="radiogroup" aria-label={t("settings.voice")}>
											{tierVoices.length > 1 && (
												<div className="gui-stt-voices-head">
													<span className="gui-stt-voices-count">
														{t("settings.voice")} · {tierVoices.length}
													</span>
													<span className="gui-stt-voices-hint" aria-live="polite">
														{isTierPreviewing
															? tLoose("Previewing voice…")
															: m.cached
																? tLoose("Click a voice to preview")
																: tLoose("Download model to preview voices")}
													</span>
												</div>
											)}
											{voiceGroups.length > 0 ? (
												voiceGroups.map(group => (
													<div key={group.label} className="gui-stt-voices-group">
														<span className="gui-stt-voice-group-label" aria-hidden="true">
															{group.label}
														</span>
														<div className="gui-stt-voices-list">{group.voices.map(renderVoiceChip)}</div>
													</div>
												))
											) : (
												<div className="gui-stt-voices-list">{tierVoices.map(renderVoiceChip)}</div>
											)}
										</div>
									)}
								</div>
							);
						})}
					</div>
				)}
				{autoFetchOnSelect && selectedRow && !selectedRow.cached && (
					<div className="gui-stt-card-foot">{tLoose("downloads automatically when selected")}</div>
				)}
				{error && (
					<div className="gui-stt-error" role="alert">
						<span className="gui-stt-error__text">
							{errorLabel ? `${errorLabel}: ` : ""}
							{error.message}
						</span>
						<Button
							variant="ghost"
							size="icon"
							leadingIcon="close"
							aria-label="settings.dismiss"
							onClick={() => setError(null)}
						/>
					</div>
				)}
			</InspectorCard>
		</div>
	);
}

/** STT picker card (语音识别模型): the four tiers write `stt.modelName` and
 *  auto-fetch on pick — a selected tier you cannot use is a broken default. */
export function SttModelPickerCard({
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
