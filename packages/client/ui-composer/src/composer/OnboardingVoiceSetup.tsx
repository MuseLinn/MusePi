import { getLocaleSnapshot, SpotlightCard, t, tLoose, useLocale } from "@musepi/client-core";
import { isSttDownloadEvent, type SttModelStatusResponse } from "@musepi/pi-wire";
import {
	Check as CheckIconData,
	Download as DownloadIconData,
	Mic as MicIconData,
	TriangleAlert as TriangleAlertIconData,
	UserRound as UserRoundIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import "@musepi/client-ui-composer/src/i18n-voice";
import type { RpcClient } from "@musepi/client-core";
import { onDaemonEvents } from "@musepi/client-core/src/lib/daemon-events-hub";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { onboardingPending } from "@musepi/client-core/src/lib/onboarding";
import { SpeakerEnrollment } from "@musepi/client-ui-composer/src/composer/speaker-enrollment";
import { Button, GuiSelect } from "@musepi/client-ui-primitives";
import { VoiceInputDevicePicker } from "./VoiceInputDevicePicker";
import { VoiceOrb, type VoiceOrbPhase } from "./VoiceOrb";

type MicrophonePhase = "unknown" | "granted" | "checking" | "ready" | "denied" | "unavailable";
type ModelPhase = "loading" | "missing" | "ready" | "downloading" | "error" | "unavailable";
export type VoiceShowcaseMode = "dictation" | "orb" | "read-aloud";
type ModelRow = SttModelStatusResponse["models"][number];

const VOICE_MODES = [
	{
		id: "dictation",
		labelKey: "settings.onboardingVoiceModeDictation",
		descKey: "settings.onboardingVoiceModeDictationDesc",
	},
	{
		id: "orb",
		labelKey: "settings.onboardingVoiceModeOrb",
		descKey: "settings.onboardingVoiceModeOrbDesc",
	},
	{
		id: "read-aloud",
		labelKey: "settings.onboardingVoiceModeReadAloud",
		descKey: "settings.onboardingVoiceModeReadAloudDesc",
	},
] as const;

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

/** Voice onboarding performs real device and model checks. Leaving the step
 * never cancels a daemon download; returning reconciles with modelStatus. */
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
	const [microphone, setMicrophone] = useState<MicrophonePhase>("unknown");
	const [internalMode, setInternalMode] = useState<VoiceShowcaseMode>("dictation");
	const voiceMode = controlledMode ?? internalMode;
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
	const [model, setModel] = useState<ModelState>(INITIAL_MODEL);
	const [models, setModels] = useState<ModelRow[]>([]);
	const modelKey = useRef("");
	const microphoneGeneration = useRef(0);
	const modelGeneration = useRef(0);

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
			// explicit device check below remains authoritative.
		}
		return () => {
			active = false;
			microphoneGeneration.current += 1;
			permission?.removeEventListener("change", update);
		};
	}, []);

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
			setModels(status.models);
			const recommended = onboardingPending() ? recommendedKey : "";
			const key = [selectedKey, recommended, status.defaultKey ?? "", status.models[0]?.key ?? ""].find(candidate =>
				status.models.some(item => item.key === candidate),
			);
			const row = status.models.find(item => item.key === key);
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

	useEffect(() => {
		void refreshModel();
	}, [refreshModel]);

	useEffect(() => {
		if (!rpc) return;
		const off = onDaemonEvents(rpc, ["stt.downloadProgress", "stt.downloadDone", "stt.downloadError"], event => {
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
		return off;
	}, [rpc, refreshModel]);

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

	const download = (): void => {
		if (!rpc || !model.key) return;
		setModel(previous => ({ ...previous, phase: "downloading", percent: 0 }));
		void rpc.request("stt.modelDownload", { modelKey: model.key }).catch(() => {
			setModel(previous => ({ ...previous, phase: "error" }));
		});
	};

	const microphoneCopy = {
		unknown: tLoose("Microphone permission not checked"),
		granted: tLoose("Microphone permission granted"),
		checking: tLoose("Checking microphone…"),
		ready: tLoose("Microphone ready"),
		denied: tLoose("Microphone permission denied"),
		unavailable: tLoose("No microphone available"),
	}[microphone];

	const activeVoiceMode = VOICE_MODES.find(item => item.id === voiceMode) ?? VOICE_MODES[0];
	const voiceReady = (microphone === "granted" || microphone === "ready") && model.phase === "ready";
	const liveBadge = voiceReady ? t("settings.onboardingVoiceStatusReady") : t("settings.onboardingVoiceStatusSetup");
	const orbPhase = voiceOrbPhaseForMode(voiceMode, { microphone, modelPhase: model.phase });

	return (
		<div className="gui-obo-voice-setup">
			<SpotlightCard className="gui-obo-voice-hero" data-voice-mode={voiceMode} glowSize={220} restingOpacity={0}>
				<div className="gui-obo-voice-hero-top">
					<span className="gui-obo-voice-orb-slot">
						<VoiceOrb phase={orbPhase} size={52} />
					</span>
					<div className="gui-obo-voice-hero-copy">
						<div className="gui-obo-voice-hero-head">
							<div
								className="gui-obo-voice-modes"
								role="tablist"
								aria-label={t("settings.onboardingTitleVoice")}
							>
								{VOICE_MODES.map(item => {
									const selected = item.id === voiceMode;
									return (
										<Button
											key={item.id}
											variant="secondary"
											size="xs"
											role="tab"
											active={selected}
											aria-selected={selected}
											className={`gui-obo-voice-mode-btn${selected ? " gui-obo-voice-mode-btn--active" : ""}`}
											onClick={() => {
												tapFeedback();
												setVoiceMode(item.id);
											}}
										>
											{t(item.labelKey)}
										</Button>
									);
								})}
							</div>
							<span className={`gui-obo-voice-live-pill${voiceReady ? " gui-obo-voice-live-pill--ready" : ""}`}>
								<i aria-hidden="true" />
								{liveBadge}
							</span>
						</div>
						<p className="gui-obo-voice-hero-desc">{t(activeVoiceMode.descKey)}</p>
					</div>
				</div>
			</SpotlightCard>

			<SpotlightCard className="gui-obo-voice-check" data-state={microphone} glowSize={190} restingOpacity={0}>
				<span className="gui-obo-voice-check-icon" aria-hidden="true">
					<MorphIcon
						icon={microphone === "denied" || microphone === "unavailable" ? TriangleAlertIconData : MicIconData}
						size={16}
						spring="snappy"
						reducedMotion="user"
					/>
				</span>
				<div className="gui-obo-voice-check-copy">
					<div className="gui-obo-voice-check-title">{tLoose("Microphone")}</div>
					{/* Ready is already stated by the green tile and the border; the
					 * sentence still lives in the live region so the change is
					 * announced instead of silently appearing. */}
					<p role="status" className={microphone === "granted" ? "sr-only" : undefined}>
						{microphoneCopy}
					</p>
					{/* The settings page's own control: device menu + live level meter
					 * + inline permission error. It opens the selected microphone
					 * while mounted, so there is no separate detection button. */}
					<div className="gui-obo-voice-device">
						<VoiceInputDevicePicker active />
					</div>
				</div>
			</SpotlightCard>

			<SpotlightCard className="gui-obo-voice-check" data-state={model.phase} glowSize={190} restingOpacity={0}>
				<span className="gui-obo-voice-check-icon" aria-hidden="true">
					<MorphIcon
						icon={
							model.phase === "error" || model.phase === "unavailable" ? TriangleAlertIconData : DownloadIconData
						}
						size={16}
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
								options={models.map(row => ({
									value: row.key,
									label: `${row.label}${row.key === recommendedKey ? ` · ${tLoose("Recommended")}` : ""}`,
								}))}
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
						{model.phase === "downloading" && tLoose("Downloading recognition model", { model: model.label })}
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
						size={16}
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
