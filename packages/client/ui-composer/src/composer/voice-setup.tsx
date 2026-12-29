/*
 * Voice first-use guide (快赢包 A3): the composer mic used to feed a bare
 * `stt.transcribe` RPC on first click — GB-scale model fetch inside the call,
 * which on mainland networks (huggingface.co unreachable, pre-A1) surfaced as
 * an opaque "request timeout". dsh's flow (0.1.7-rc.2 voice-input bundle) gates
 * first use behind an explicit "使用前需要安装" dialog with size/time notes and
 * a guided install; this is the liquid-glass equivalent.
 *
 * Flow: mic click → stt.modelStatus (defaultKey/defaultCached, A2) → cached
 * ⇒ proceed straight into dictation; missing ⇒ open this dialog (prompt:
 * model label + size hint + 稍后/去设置切云端/前往安装) → 前往安装 fires
 * stt.modelDownload and the dialog switches to a live progress bar riding the
 * same global stt.download* events as the settings voice page → done closes
 * the dialog and auto-starts the dictation the user originally asked for;
 * error offers 重试 or switching to cloud STT in Settings → Voice.
 *
 * client-core ships the parity card: Composer.tsx `setup` state + VoiceSetupCard
 * (same wire flow, plus the device-native recognizer escape hatch). Both ride
 * the shared stt.download* event stream.
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { onDaemonEvents } from "@musepi/client-core/src/lib/daemon-events-hub";
import { Button } from "@musepi/client-ui-primitives";
import { TIER_META } from "@musepi/client-ui-settings-form/src/client/voice-model-picker";
import { isSttDownloadEvent, type SttModelStatusResponse } from "@musepi/pi-wire";
import {
	Download as DownloadIconData,
	Mic as MicIconData,
	Settings2 as Settings2IconData,
	TriangleAlert as TriangleAlertIconData,
	X as XIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

interface SetupState {
	modelKey: string;
	label: string;
	size: string;
	phase: "prompt" | "downloading" | "error";
	percent: number;
	loaded: number;
	total: number;
	error: string | null;
}

function formatBytes(n: number): string {
	if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GB`;
	if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(0)} MB`;
	if (n >= 1 << 10) return `${(n / (1 << 10)).toFixed(0)} KB`;
	return `${n} B`;
}

export interface VoiceSetupGate {
	/** Composer mic entry point: gates dictation behind the first-use guide. */
	onToggle(): Promise<void>;
	/** Render next to the composer (null while the guide is closed). */
	dialog: ReactNode;
}

export function useVoiceSetupGate(opts: {
	rpc: RpcClient | null;
	onProceed(): void;
	/** stt.enabled gate: when speech input is off, the toggle explains why
	 *  instead of passing a no-op into dictation (pet quick bar path). */
	enabled?: boolean;
}): VoiceSetupGate {
	const { rpc, onProceed, enabled } = opts;
	const [setup, setSetup] = useState<SetupState | null>(null);
	// Ref mirrors: the event listener closes over the latest state without
	// re-subscribing per tick, and onProceed must stay the caller's CURRENT
	// closure (composer draft callbacks) even though the toggle arms once.
	const setupRef = useRef<SetupState | null>(null);
	setupRef.current = setup;
	const onProceedRef = useRef(onProceed);
	useEffect(() => {
		onProceedRef.current = onProceed;
	});

	// Global download events (same channel as the settings voice page): while
	// the guide is open, progress advances the bar and both terminal outcomes
	// settle it — done auto-starts the dictation, error flips to retry.
	useEffect(() => {
		if (!rpc) return;
		const off = onDaemonEvents(rpc, ["stt.downloadProgress", "stt.downloadDone", "stt.downloadError"], event => {
			const p = event.payload;
			if (!isSttDownloadEvent(p)) return;
			const current = setupRef.current;
			if (!current || p.modelKey !== current.modelKey) return;
			if (p.type === "stt.downloadProgress") {
				setSetup({
					...current,
					phase: "downloading",
					percent: p.percent,
					loaded: p.loaded ?? 0,
					total: p.total ?? 0,
				});
				return;
			}
			if (p.type === "stt.downloadDone") {
				// Model on disk now — give the bar a beat to paint 100%, then
				// honor the mic click the dialog interrupted.
				setSetup({ ...current, phase: "downloading", percent: 100, loaded: current.total, total: current.total });
				window.setTimeout(() => {
					setSetup(null);
					onProceedRef.current();
				}, 450);
				return;
			}
			setSetup({ ...current, phase: "error", error: p.message ?? t("settings.voiceSetupDownloadFailed") });
		});
		return off;
	}, [rpc]);

	const startDownload = useCallback(
		(modelKey: string): void => {
			setSetup(prev => (prev ? { ...prev, phase: "downloading", percent: 0, error: null } : prev));
			void rpc?.request("stt.modelDownload", { modelKey }).catch(err => {
				setSetup(prev =>
					prev ? { ...prev, phase: "error", error: err instanceof Error ? err.message : String(err) } : prev,
				);
			});
		},
		[rpc],
	);

	const onToggle = useCallback(async (): Promise<void> => {
		// Guide already open: swallow the mic click (the dialog owns the flow).
		if (setupRef.current) return;
		if (enabled === false) {
			// The pet quick bar routes here without a disabled mic to explain
			// itself, so speech input turned off must answer the click.
			pushActionToast({ kind: "warning", message: t("settings.dictationDisabled"), dedupeKey: "dictation:off" });
			return;
		}
		if (!rpc) {
			// No daemon connection — let dictation surface its own error copy.
			onProceedRef.current();
			return;
		}
		let status: SttModelStatusResponse;
		try {
			status = await rpc.request<SttModelStatusResponse>("stt.modelStatus", {});
		} catch {
			// Status unreadable (old daemon): fall through to dictation rather
			// than dead-locking the mic on a gate that cannot resolve.
			onProceedRef.current();
			return;
		}
		const defaultKey = status.defaultKey ?? status.models[0]?.key;
		if (!defaultKey) {
			onProceedRef.current();
			return;
		}
		const cached = status.models.find(m => m.key === defaultKey)?.cached ?? status.defaultCached ?? false;
		if (cached) {
			onProceedRef.current();
			return;
		}
		const downloading = status.downloads?.includes(defaultKey) ?? false;
		setSetup({
			modelKey: defaultKey,
			label: status.models.find(m => m.key === defaultKey)?.label ?? defaultKey,
			size: TIER_META[defaultKey]?.size ?? "",
			phase: downloading ? "downloading" : "prompt",
			percent: 0,
			loaded: 0,
			total: 0,
			error: null,
		});
	}, [rpc, enabled]);

	const openCloudSettings = useCallback((): void => {
		setSetup(null);
		window.dispatchEvent(new CustomEvent("musepi-gui-open-settings-section", { detail: "voice:dictation" }));
	}, []);

	const dialog = setup ? (
		<VoiceSetupDialog
			state={setup}
			onInstall={() => startDownload(setup.modelKey)}
			onRetry={() => startDownload(setup.modelKey)}
			onSwitchCloud={openCloudSettings}
			onDismiss={() => setSetup(null)}
		/>
	) : null;

	return { onToggle, dialog };
}

function VoiceSetupDialog({
	state,
	onInstall,
	onRetry,
	onSwitchCloud,
	onDismiss,
}: {
	state: SetupState;
	onInstall(): void;
	onRetry(): void;
	onSwitchCloud(): void;
	onDismiss(): void;
}) {
	const [dismissing, setDismissing] = useState(false);
	const close = (): void => {
		setDismissing(true);
		window.setTimeout(onDismiss, 150);
	};
	const progressText =
		state.total > 0
			? `${state.percent}% · ${formatBytes(state.loaded)} / ${formatBytes(state.total)}`
			: state.percent > 0
				? `${state.percent}%`
				: t("settings.voiceSetupPreparing");

	const leadingIcon =
		state.phase === "error" ? TriangleAlertIconData : state.phase === "downloading" ? DownloadIconData : MicIconData;

	return (
		<div
			className="gui-voice-setup"
			data-phase={state.phase}
			data-dismissing={dismissing ? "" : undefined}
			role="dialog"
			aria-modal="false"
		>
			<div className="gui-voice-setup-head">
				<span className="gui-voice-setup-icon" aria-hidden="true">
					<MorphIcon icon={leadingIcon} size={14} spring="snappy" reducedMotion="user" />
				</span>
				<span className="gui-voice-setup-title">{t("settings.voiceSetupTitle")}</span>
				<Button
					variant="ghost"
					size="icon"
					className="gui-voice-setup-close"
					onClick={close}
					aria-label={t("settings.later")}
				>
					<MorphIcon icon={XIconData} size={13} spring="snappy" reducedMotion="user" />
				</Button>
			</div>
			<div className="gui-voice-setup-body">
				{state.phase === "prompt" && (
					<>
						<p className="gui-voice-setup-desc">
							{t("settings.voiceSetupDesc", { model: state.label, size: state.size })}
						</p>
						<p className="gui-voice-setup-note">{t("settings.voiceSetupNote")}</p>
					</>
				)}
				{state.phase === "downloading" && (
					<>
						<div
							className="gui-voice-setup-bar"
							role="progressbar"
							aria-valuenow={state.percent}
							aria-valuemin={0}
							aria-valuemax={100}
						>
							<div className="gui-voice-setup-bar-fill" style={{ width: `${state.percent}%` }} />
						</div>
						<p className="gui-voice-setup-note">
							{state.label} · {progressText}
						</p>
					</>
				)}
				{state.phase === "error" && <p className="gui-voice-setup-desc">{state.error}</p>}
			</div>
			<div className="gui-voice-setup-actions">
				{(state.phase === "prompt" || state.phase === "error") && (
					<Button variant="ghost" size="xs" className="gui-voice-setup-cloud" onClick={onSwitchCloud}>
						<MorphIcon icon={Settings2IconData} size={12} spring="snappy" reducedMotion="user" />
						{t("settings.voiceSetupSwitchCloud")}
					</Button>
				)}
				<div className="gui-voice-setup-actions-end">
					<Button variant="secondary" size="xs" onClick={close}>
						{t("settings.later")}
					</Button>
					{state.phase === "prompt" && (
						<Button variant="primary" size="xs" onClick={onInstall}>
							<MorphIcon icon={DownloadIconData} size={12} spring="snappy" reducedMotion="user" />
							{t("settings.voiceSetupInstall")}
						</Button>
					)}
					{state.phase === "error" && (
						<Button variant="primary" size="xs" onClick={onRetry}>
							{t("settings.retry")}
						</Button>
					)}
				</div>
			</div>
		</div>
	);
}
