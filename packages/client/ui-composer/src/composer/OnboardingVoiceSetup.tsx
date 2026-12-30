import { getLocaleSnapshot, Segmented, SpotlightCard, t, tLoose, useLocale } from "@musepi/client-core";
import {
	isSttDownloadEvent,
	isTtsDownloadEvent,
	type SttModelStatusResponse,
	type TtsModelStatusResponse,
	type VoiceRuntimeStatusResponse,
} from "@musepi/pi-wire";
import {
	Check as CheckIconData,
	Cpu as CpuIconData,
	Download as DownloadIconData,
	Headphones as HeadphonesIconData,
	Mic as MicIconData,
	Square as SquareIconData,
	TriangleAlert as TriangleAlertIconData,
	UserRound as UserRoundIconData,
	Volume2 as Volume2IconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import "@musepi/client-ui-composer/src/i18n-voice";
import type { RpcClient } from "@musepi/client-core";
import { onDaemonEvents } from "@musepi/client-core/src/lib/daemon-events-hub";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { onboardingPending } from "@musepi/client-core/src/lib/onboarding";
import { speak } from "@musepi/client-core/src/lib/voice";
import { SpeakerEnrollment } from "@musepi/client-ui-composer/src/composer/speaker-enrollment";
import { Button, GuiSelect, HeightMorph, Reveal, Switch } from "@musepi/client-ui-primitives";
import { TIER_META, TTS_TIER_META } from "@musepi/client-ui-settings-form/src/client/voice-model-picker";
import { VoiceInputDevicePicker } from "./VoiceInputDevicePicker";
import { VoiceOrb, type VoiceOrbPhase } from "./VoiceOrb";

type MicrophonePhase = "unknown" | "granted" | "checking" | "ready" | "denied" | "unavailable";
type ModelPhase = "loading" | "missing" | "ready" | "downloading" | "error" | "unavailable";
type TtsEngine = "edge" | "local" | "gemini";
export type VoiceShowcaseMode = "dictation" | "orb" | "read-aloud";
type ModelRow = SttModelStatusResponse["models"][number];
type TtsModelRow = TtsModelStatusResponse["models"][number];

const MODE_DESC_KEYS = {
	dictation: "settings.onboardingVoiceModeDictationDesc",
	"read-aloud": "settings.onboardingVoiceModeReadAloudDesc",
} as const;

const TTS_ENGINE_HINT_KEYS = {
	edge: "settings.onboardingVoiceTtsEdgeHint",
	local: "settings.onboardingVoiceTtsLocalHint",
	gemini: "settings.onboardingVoiceTtsGeminiHint",
} as const;

interface ModelState {
	key: string;
	label: string;
	phase: ModelPhase;
	percent: number;
}

const INITIAL_MODEL: ModelState = { key: "", label: "", phase: "loading", percent: 0 };

function recommendedSttModelKey(locale = getLocaleSnapshot()): "balanced" | "sensevoice" {
	return locale.toLowerCase().startsWith("zh") ? "sensevoice" : "balanced";
}

function recommendedTtsModelKey(locale = getLocaleSnapshot()): "matcha-zh" | "kokoro" {
	return locale.toLowerCase().startsWith("zh") ? "matcha-zh" : "kokoro";
}

function normalizeTtsEngine(raw: unknown): TtsEngine {
	if (raw === "local" || raw === "gemini" || raw === "edge") return raw;
	return "edge";
}

function formatRuntimePill(status: VoiceRuntimeStatusResponse | null): string | null {
	if (!status?.sherpa || !status?.cpu) return null;
	const provider = status.sherpa.activeProvider;
	if (provider && provider.toLowerCase() !== "cpu") {
		const gpu =
			status.gpus?.find(item => item.dmlDeviceId === status.sherpa.selectedDmlDeviceId) ??
			status.gpus?.find(item => item.discrete) ??
			status.gpus?.[0];
		const shortGpu = gpu?.name
			?.replace(/^NVIDIA GeForce\s+/i, "")
			.replace(/^AMD Radeon\s+/i, "")
			.trim();
		return shortGpu ? `${provider} · ${shortGpu}` : provider;
	}
	const threads = status.sherpa.numThreads || status.cpu.logicalCores || 0;
	return threads > 0 ? t("settings.onboardingVoiceRuntimeThreads", { threads }) : "CPU";
}

export function voiceOrbPhaseForMode(
	mode: VoiceShowcaseMode,
	opts?: { microphone?: MicrophonePhase; modelPhase?: ModelPhase },
): VoiceOrbPhase {
	if (opts?.microphone === "denied" || opts?.microphone === "unavailable" || opts?.modelPhase === "error") {
		return "error";
	}
	if (opts?.modelPhase === "downloading") return "downloading";
	if (mode === "orb") return "transcribing";
	if (mode === "read-aloud") return "working";
	return "listening";
}

/** Voice onboarding performs real device, runtime, STT, and TTS checks.
 * Leaving the step never cancels a daemon download; returning reconciles
 * with stt.modelStatus / tts.modelStatus. */
export function OnboardingVoiceSetup({
	rpc,
	selectedKey,
	onSelectedKey,
	voiceMode: controlledMode,
	onVoiceModeChange,
}: {
	rpc: RpcClient | null;
	selectedKey: string;
	onSelectedKey(key: string): void;
	voiceMode?: VoiceShowcaseMode;
	onVoiceModeChange?(mode: VoiceShowcaseMode): void;
}): ReactNode {
	const locale = useLocale();
	const recommendedKey = recommendedSttModelKey(locale);
	const recommendedTtsKey = recommendedTtsModelKey(locale);
	const [microphone, setMicrophone] = useState<MicrophonePhase>("unknown");
	const [internalMode, setInternalMode] = useState<VoiceShowcaseMode>("dictation");
	const voiceMode = controlledMode ?? internalMode;
	const activeTab: "dictation" | "read-aloud" = voiceMode === "read-aloud" ? "read-aloud" : "dictation";
	const setVoiceMode = useCallback(
		(next: VoiceShowcaseMode) => {
			setInternalMode(next);
			onVoiceModeChange?.(next);
		},
		[onVoiceModeChange],
	);
	// Voiceprint: the daemon owns the profile, the step only reads whether one
	// exists and re-reads it after the enrollment dialog closes.
	const [enrollmentOpen, setEnrollmentOpen] = useState(false);
	const [hasVoiceProfile, setHasVoiceProfile] = useState(false);
	const [runtimeStatus, setRuntimeStatus] = useState<VoiceRuntimeStatusResponse | null>(null);
	const [model, setModel] = useState<ModelState>(INITIAL_MODEL);
	const [models, setModels] = useState<ModelRow[]>([]);
	const [ttsEngine, setTtsEngine] = useState<TtsEngine>("edge");
	const [autoRead, setAutoRead] = useState(false);
	const [ttsModel, setTtsModel] = useState<ModelState>(INITIAL_MODEL);
	const [ttsModels, setTtsModels] = useState<TtsModelRow[]>([]);
	const [auditionState, setAuditionState] = useState<"idle" | "playing" | "error">("idle");
	const [auditionError, setAuditionError] = useState<string | null>(null);
	const modelKey = useRef("");
	const ttsModelKey = useRef("");
	const ttsSavePromise = useRef<Promise<unknown> | null>(null);
	const stopAuditionRef = useRef<(() => void) | null>(null);
	const microphoneGeneration = useRef(0);
	const modelGeneration = useRef(0);
	const ttsGeneration = useRef(0);

	useEffect(() => {
		let active = true;
		let permission: PermissionStatus | null = null;
		const update = (): void => {
			if (!active || !permission) return;
			setMicrophone(
				permission.state === "granted" ? "granted" : permission.state === "denied" ? "denied" : "unknown",
			);
		};
		try {
			void navigator.permissions
				?.query({ name: "microphone" })
				.then(result => {
					if (!active) return;
					permission = result;
					permission.addEventListener("change", update);
					update();
				})
				.catch(() => {});
		} catch {
			// Permission queries are not available in every embedded browser. The
			// mounted device picker remains authoritative.
		}
		return () => {
			active = false;
			microphoneGeneration.current += 1;
			permission?.removeEventListener("change", update);
		};
	}, []);

	useEffect(() => {
		return () => {
			stopAuditionRef.current?.();
			stopAuditionRef.current = null;
		};
	}, []);

	useEffect(() => {
		if (!rpc) return;
		let active = true;
		void rpc
			.request<VoiceRuntimeStatusResponse>("voice.runtimeStatus", {})
			.then(res => {
				if (active && res?.cpu && res?.sherpa) setRuntimeStatus(res);
			})
			.catch(() => {});
		void rpc
			.request<Record<string, unknown> | null>("settings.get", { keys: ["providers.tts", "tts.autoRead"] })
			.then(values => {
				if (!active || !values) return;
				if ("providers.tts" in values && typeof values["providers.tts"] === "string") {
					setTtsEngine(normalizeTtsEngine(values["providers.tts"]));
				}
				if ("tts.autoRead" in values) {
					setAutoRead(values["tts.autoRead"] === true);
				}
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [rpc]);

	const refreshSpeaker = useCallback(async (): Promise<void> => {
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
	}, [refreshSpeaker]);

	const refreshModel = useCallback(async (): Promise<void> => {
		if (!rpc) {
			setModel({ ...INITIAL_MODEL, phase: "unavailable" });
			return;
		}
		const generation = ++modelGeneration.current;
		setModel(previous => ({ ...previous, phase: "loading" }));
		try {
			const status = await rpc.request<SttModelStatusResponse>("stt.modelStatus", {});
			if (generation !== modelGeneration.current) return;
			const nextModels = Array.isArray(status?.models) ? status.models : [];
			setModels(nextModels);
			const recommended = onboardingPending() ? recommendedKey : "";
			const key = [selectedKey, recommended, status.defaultKey ?? "", nextModels[0]?.key ?? ""].find(candidate =>
				nextModels.some(item => item.key === candidate),
			);
			const row = nextModels.find(item => item.key === key);
			if (!key || !row) {
				setModel({ key: "", label: "", phase: "unavailable", percent: 0 });
				return;
			}
			if (!selectedKey && key !== status.defaultKey) {
				await rpc.request("settings.set", { key: "stt.modelName", value: key });
				if (generation !== modelGeneration.current) return;
			}
			modelKey.current = key;
			onSelectedKey(key);
			setModel({
				key,
				label: row.label,
				phase: row.cached ? "ready" : status.downloads?.includes(key) ? "downloading" : "missing",
				percent: 0,
			});
		} catch {
			if (generation === modelGeneration.current) setModel({ ...INITIAL_MODEL, phase: "unavailable" });
		}
	}, [onSelectedKey, recommendedKey, rpc, selectedKey]);

	const refreshTtsModel = useCallback(async (): Promise<void> => {
		if (!rpc) {
			setTtsModel({ ...INITIAL_MODEL, phase: "unavailable" });
			return;
		}
		const generation = ++ttsGeneration.current;
		setTtsModel(previous => ({ ...previous, phase: "loading" }));
		try {
			const status = await rpc.request<TtsModelStatusResponse>("tts.modelStatus", {});
			if (generation !== ttsGeneration.current) return;
			const nextModels = Array.isArray(status?.models) ? status.models : [];
			setTtsModels(nextModels);
			const preferred = [
				ttsModelKey.current,
				status.defaultKey ?? "",
				recommendedTtsKey,
				nextModels[0]?.key ?? "",
			].find(candidate => nextModels.some(item => item.key === candidate));
			const row = nextModels.find(item => item.key === preferred);
			if (!preferred || !row) {
				setTtsModel({ key: "", label: "", phase: "unavailable", percent: 0 });
				return;
			}
			ttsModelKey.current = preferred;
			setTtsModel({
				key: preferred,
				label: row.label,
				phase: row.cached ? "ready" : status.downloads?.includes(preferred) ? "downloading" : "missing",
				percent: 0,
			});
		} catch {
			if (generation === ttsGeneration.current) setTtsModel({ ...INITIAL_MODEL, phase: "unavailable" });
		}
	}, [recommendedTtsKey, rpc]);

	useEffect(() => {
		void refreshModel();
	}, [refreshModel]);

	useEffect(() => {
		if (activeTab === "read-aloud" && ttsModels.length === 0) {
			void refreshTtsModel();
		}
	}, [activeTab, refreshTtsModel, ttsModels.length]);

	useEffect(() => {
		if (!rpc) return;
		const offStt = onDaemonEvents(rpc, ["stt.downloadProgress", "stt.downloadDone", "stt.downloadError"], event => {
			const payload = event.payload;
			if (!isSttDownloadEvent(payload) || payload.modelKey !== modelKey.current) return;
			if (payload.type === "stt.downloadProgress") {
				setModel(previous => ({ ...previous, phase: "downloading", percent: payload.percent }));
				return;
			}
			if (payload.type === "stt.downloadDone") {
				void refreshModel();
				return;
			}
			setModel(previous => ({ ...previous, phase: "error" }));
		});
		const offTts = onDaemonEvents(rpc, ["tts.downloadProgress", "tts.downloadDone", "tts.downloadError"], event => {
			const payload = event.payload;
			if (!isTtsDownloadEvent(payload) || payload.modelKey !== ttsModelKey.current) return;
			if (payload.type === "tts.downloadProgress") {
				setTtsModel(previous => ({ ...previous, phase: "downloading", percent: payload.percent }));
				return;
			}
			if (payload.type === "tts.downloadDone") {
				void refreshTtsModel();
				return;
			}
			setTtsModel(previous => ({ ...previous, phase: "error" }));
		});
		return () => {
			offStt();
			offTts();
		};
	}, [rpc, refreshModel, refreshTtsModel]);

	const selectModel = async (key: string): Promise<void> => {
		const row = models.find(item => item.key === key);
		if (!rpc || !row || model.phase === "downloading") return;
		modelKey.current = key;
		onSelectedKey(key);
		setModel({ key, label: row.label, phase: row.cached ? "ready" : "missing", percent: 0 });
		try {
			await rpc.request("settings.set", { key: "stt.modelName", value: key });
		} catch {
			setModel(previous => ({ ...previous, phase: "unavailable" }));
		}
	};

	const selectTtsModel = async (key: string): Promise<void> => {
		const row = ttsModels.find(item => item.key === key);
		if (!rpc || !row || ttsModel.phase === "downloading") return;
		ttsModelKey.current = key;
		setTtsModel({ key, label: row.label, phase: row.cached ? "ready" : "missing", percent: 0 });
		try {
			await rpc.request("settings.set", { key: "tts.localModel", value: key });
		} catch {
			setTtsModel(previous => ({ ...previous, phase: "unavailable" }));
		}
	};

	const download = (): void => {
		if (!rpc || !model.key) return;
		setModel(previous => ({ ...previous, phase: "downloading", percent: 0 }));
		void rpc.request("stt.modelDownload", { modelKey: model.key }).catch(() => {
			setModel(previous => ({ ...previous, phase: "error" }));
		});
	};

	const downloadTts = (): void => {
		if (!rpc || !ttsModel.key) return;
		setTtsModel(previous => ({ ...previous, phase: "downloading", percent: 0 }));
		void rpc.request("tts.modelDownload", { modelKey: ttsModel.key }).catch(() => {
			setTtsModel(previous => ({ ...previous, phase: "error" }));
		});
	};

	const selectTtsEngine = (next: TtsEngine): void => {
		tapFeedback();
		setTtsEngine(next);
		setAuditionError(null);
		if (auditionState === "error") setAuditionState("idle");
		if (rpc) {
			ttsSavePromise.current = rpc.request("settings.set", { key: "providers.tts", value: next }).catch(() => {});
		}
	};

	const toggleAutoRead = (next: boolean): void => {
		setAutoRead(next);
		if (rpc) {
			void rpc.request("settings.set", { key: "tts.autoRead", value: next }).catch(() => {});
		}
	};

	const toggleAudition = async (): Promise<void> => {
		if (auditionState === "playing") {
			stopAuditionRef.current?.();
			stopAuditionRef.current = null;
			setAuditionState("idle");
			return;
		}
		setAuditionError(null);
		setAuditionState("playing");
		if (ttsSavePromise.current) {
			await ttsSavePromise.current;
			ttsSavePromise.current = null;
		}
		const sample = t("settings.onboardingVoiceAuditionSample");
		stopAuditionRef.current = speak(
			sample,
			rpc,
			{ mode: "raw", ...(ttsEngine === "local" && ttsModel.key ? { modelKey: ttsModel.key } : {}) },
			activity => {
				if (activity.phase === "done" || activity.phase === "stopped") {
					stopAuditionRef.current = null;
					setAuditionState("idle");
				} else if (activity.phase === "error") {
					stopAuditionRef.current = null;
					setAuditionError(activity.message);
					setAuditionState("error");
				}
			},
		);
	};

	const microphoneCopy = {
		unknown: tLoose("Microphone permission not checked"),
		granted: tLoose("Microphone permission granted"),
		checking: tLoose("Checking microphone…"),
		ready: tLoose("Microphone ready"),
		denied: tLoose("Microphone permission denied"),
		unavailable: tLoose("No microphone available"),
	}[microphone];

	const voiceReady = (microphone === "granted" || microphone === "ready") && model.phase === "ready";
	const liveBadge = voiceReady ? t("settings.onboardingVoiceStatusReady") : t("settings.onboardingVoiceStatusSetup");
	const runtimeLabel = formatRuntimePill(runtimeStatus);
	const orbPhase = voiceOrbPhaseForMode(voiceMode, { microphone, modelPhase: model.phase });

	return (
		<div className="gui-obo-voice-setup">
			<SpotlightCard className="gui-obo-voice-hero" data-voice-mode={voiceMode} glowSize={220} restingOpacity={0}>
				<div className="gui-obo-voice-hero-top">
					<span className="gui-obo-voice-orb-slot">
						<VoiceOrb phase={orbPhase} size={40} />
					</span>
					<div className="gui-obo-voice-hero-copy">
						<div className="gui-obo-voice-hero-head">
							<Segmented<"dictation" | "read-aloud">
								className="gui-obo-voice-seg"
								ariaLabel={t("settings.onboardingTitleVoice")}
								value={activeTab}
								onChange={next => {
									tapFeedback();
									setVoiceMode(next);
								}}
								options={[
									{ value: "dictation", label: t("settings.onboardingVoiceModeDictation") },
									{ value: "read-aloud", label: t("settings.onboardingVoiceModeReadAloud") },
								]}
							/>
							<div className="gui-obo-voice-pills">
								{runtimeLabel && (
									<span className="gui-obo-voice-runtime-pill">
										<MorphIcon icon={CpuIconData} size={11} spring="snappy" reducedMotion="user" />
										{runtimeLabel}
									</span>
								)}
								<span
									className={`gui-obo-voice-live-pill${voiceReady ? " gui-obo-voice-live-pill--ready" : ""}`}
								>
									<i aria-hidden="true" />
									{liveBadge}
								</span>
							</div>
						</div>
						<p className="gui-obo-voice-hero-desc">{t(MODE_DESC_KEYS[activeTab])}</p>
					</div>
				</div>
			</SpotlightCard>

			<HeightMorph morphKey={activeTab} className="gui-obo-voice-panel-morph">
				{activeTab === "dictation" ? (
					<div className="gui-obo-voice-stack">
						<SpotlightCard
							className="gui-obo-voice-check"
							data-state={microphone}
							glowSize={190}
							restingOpacity={0}
						>
							<span className="gui-obo-voice-check-icon" aria-hidden="true">
								<MorphIcon
									icon={
										microphone === "denied" || microphone === "unavailable"
											? TriangleAlertIconData
											: MicIconData
									}
									size={15}
									spring="snappy"
									reducedMotion="user"
								/>
							</span>
							<div className="gui-obo-voice-check-copy">
								<div className="gui-obo-voice-check-title">{tLoose("Microphone")}</div>
								<p role="status" className={microphone === "granted" ? "sr-only" : undefined}>
									{microphoneCopy}
								</p>
								<div className="gui-obo-voice-device">
									<VoiceInputDevicePicker active />
								</div>
							</div>
						</SpotlightCard>

						<SpotlightCard
							className="gui-obo-voice-check"
							data-state={model.phase}
							glowSize={190}
							restingOpacity={0}
						>
							<span className="gui-obo-voice-check-icon" aria-hidden="true">
								<MorphIcon
									icon={
										model.phase === "error" || model.phase === "unavailable"
											? TriangleAlertIconData
											: DownloadIconData
									}
									size={15}
									spring="snappy"
									reducedMotion="user"
								/>
							</span>
							<div className="gui-obo-voice-check-copy">
								<div className="gui-obo-voice-check-title">{tLoose("Recognition model")}</div>
								{models.length > 0 && model.phase !== "loading" && model.phase !== "unavailable" && (
									<>
										<GuiSelect
											className="gui-obo-voice-model-select"
											ariaLabel={tLoose("Recognition model")}
											value={model.key}
											disabled={model.phase === "downloading"}
											onChange={key => void selectModel(key)}
											options={models.map(row => {
												const size = TIER_META[row.key]?.size;
												return {
													value: row.key,
													label: `${row.label}${size ? ` · ${size}` : ""}${row.key === recommendedKey ? ` · ${tLoose("Recommended")}` : ""}`,
												};
											})}
										/>
										{model.key === recommendedKey && (
											<p className="gui-obo-voice-recommendation">
												{tLoose(
													recommendedKey === "sensevoice"
														? "Recommended for Chinese interface"
														: "Recommended for multilingual input",
												)}
											</p>
										)}
									</>
								)}
								<p role="status" className={model.phase === "ready" ? "sr-only" : undefined}>
									{model.phase === "loading" && tLoose("Checking recognition model…")}
									{model.phase === "missing" && tLoose("Recognition model required", { model: model.label })}
									{model.phase === "ready" && tLoose("Speech model ready", { model: model.label })}
									{model.phase === "downloading" &&
										tLoose("Downloading recognition model", { model: model.label })}
									{model.phase === "error" && tLoose("Recognition model download failed")}
									{model.phase === "unavailable" && tLoose("Recognition model status unavailable")}
								</p>
								{model.phase === "downloading" && (
									<progress
										max={100}
										value={model.percent}
										aria-label={tLoose("Downloading recognition model", { model: model.label })}
									/>
								)}
							</div>
							{(model.phase === "missing" || model.phase === "error") && (
								<Button variant="primary" size="sm" disabled={!rpc} onClick={download}>
									{model.phase === "error" ? t("settings.retry") : tLoose("Download recognition model")}
								</Button>
							)}
							{model.phase === "unavailable" && (
								<Button variant="secondary" size="sm" disabled={!rpc} onClick={() => void refreshModel()}>
									{tLoose("Recheck")}
								</Button>
							)}
						</SpotlightCard>

						<SpotlightCard
							className="gui-obo-voice-check"
							data-state={hasVoiceProfile ? "ready" : "unknown"}
							glowSize={190}
							restingOpacity={0}
						>
							<span className="gui-obo-voice-check-icon" aria-hidden="true">
								<MorphIcon
									icon={hasVoiceProfile ? CheckIconData : UserRoundIconData}
									size={15}
									spring="snappy"
									reducedMotion="user"
								/>
							</span>
							<div className="gui-obo-voice-check-copy">
								<div className="gui-obo-voice-check-title">{tLoose("Your voice")}</div>
								<p role="status">
									{hasVoiceProfile
										? tLoose("Voice profile ready")
										: tLoose("Only your voiceprint is stored on this device.")}
								</p>
							</div>
							<Button variant="secondary" size="sm" disabled={!rpc} onClick={() => setEnrollmentOpen(true)}>
								{hasVoiceProfile ? tLoose("Re-enroll") : tLoose("Enroll voice")}
							</Button>
						</SpotlightCard>
					</div>
				) : (
					<div className="gui-obo-voice-stack">
						<SpotlightCard
							className="gui-obo-voice-check gui-obo-voice-check--tts"
							data-state={ttsEngine === "local" ? ttsModel.phase : "ready"}
							glowSize={190}
							restingOpacity={0}
						>
							<span className="gui-obo-voice-check-icon" aria-hidden="true">
								<MorphIcon icon={HeadphonesIconData} size={15} spring="snappy" reducedMotion="user" />
							</span>
							<div className="gui-obo-voice-check-copy">
								<div className="gui-obo-voice-check-title">{t("settings.onboardingVoiceTtsEngine")}</div>
								<div className="gui-obo-voice-tts-row">
									<Segmented<TtsEngine>
										className="gui-obo-voice-tts-seg"
										ariaLabel={t("settings.onboardingVoiceTtsEngine")}
										value={ttsEngine}
										onChange={selectTtsEngine}
										options={[
											{ value: "edge", label: t("settings.onboardingVoiceTtsEdge") },
											{ value: "local", label: t("settings.onboardingVoiceTtsLocal") },
											{ value: "gemini", label: t("settings.onboardingVoiceTtsGemini") },
										]}
									/>
								</div>
								<p>{t(TTS_ENGINE_HINT_KEYS[ttsEngine])}</p>
								{auditionError && (
									<p role="alert" className="gui-obo-voice-error-copy">
										{auditionError}
									</p>
								)}
								<Reveal open={ttsEngine === "local"}>
									<div className="gui-obo-voice-tts-local">
										{ttsModels.length > 0 &&
										ttsModel.phase !== "loading" &&
										ttsModel.phase !== "unavailable" ? (
											<div className="gui-obo-voice-tts-local-row">
												<GuiSelect
													className="gui-obo-voice-model-select"
													ariaLabel={tLoose("Read-aloud model")}
													value={ttsModel.key}
													disabled={ttsModel.phase === "downloading"}
													onChange={key => void selectTtsModel(key)}
													options={ttsModels.map(row => {
														const size = TTS_TIER_META[row.key]?.size;
														return {
															value: row.key,
															label: `${row.label}${size ? ` · ${size}` : ""}${row.key === recommendedTtsKey ? ` · ${tLoose("Recommended")}` : ""}`,
														};
													})}
												/>
												{(ttsModel.phase === "missing" || ttsModel.phase === "error") && (
													<Button variant="primary" size="sm" disabled={!rpc} onClick={downloadTts}>
														{ttsModel.phase === "error" ? t("settings.retry") : tLoose("Download model")}
													</Button>
												)}
											</div>
										) : null}
										<p role="status" className={ttsModel.phase === "ready" ? "sr-only" : undefined}>
											{ttsModel.phase === "loading" && tLoose("Checking read-aloud model…")}
											{ttsModel.phase === "missing" &&
												tLoose("Read-aloud model required", { model: ttsModel.label })}
											{ttsModel.phase === "ready" &&
												tLoose("Read-aloud model ready", { model: ttsModel.label })}
											{ttsModel.phase === "downloading" &&
												tLoose("Downloading read-aloud model", { model: ttsModel.label })}
											{ttsModel.phase === "error" && tLoose("Read-aloud model download failed")}
											{ttsModel.phase === "unavailable" && tLoose("Recognition model status unavailable")}
										</p>
										{ttsModel.phase === "downloading" && (
											<progress
												max={100}
												value={ttsModel.percent}
												aria-label={tLoose("Downloading read-aloud model", { model: ttsModel.label })}
											/>
										)}
									</div>
								</Reveal>
							</div>
							<Button variant="secondary" size="sm" disabled={!rpc} onClick={() => void toggleAudition()}>
								<MorphIcon
									icon={auditionState === "playing" ? SquareIconData : Volume2IconData}
									size={13}
									spring="snappy"
									reducedMotion="user"
								/>
								{auditionState === "playing"
									? t("settings.onboardingVoiceAuditionStop")
									: t("settings.onboardingVoiceAudition")}
							</Button>
						</SpotlightCard>

						<SpotlightCard
							className="gui-obo-toggle-row gui-obo-voice-auto-row"
							glowSize={190}
							restingOpacity={0}
						>
							<div>
								<div className="gui-obo-voice-check-title">{t("settings.onboardingVoiceAutoRead")}</div>
								<p className="gui-obo-voice-hero-desc">{t("settings.onboardingVoiceAutoReadDesc")}</p>
							</div>
							<Switch
								checked={autoRead}
								ariaLabel={t("settings.onboardingVoiceAutoRead")}
								onChange={toggleAutoRead}
							/>
						</SpotlightCard>
					</div>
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
