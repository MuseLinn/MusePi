import { Markdown, t, tLoose, useLocale } from "@musepi/client-core";
import {
	downloadInstaller,
	downloadUpdate,
	getUpdateNotes,
	onUpdateAvailable,
	onUpdateState,
	openExternalUrl,
	type UpdateCheckResult,
	type UpdaterState,
} from "@musepi/client-core/src/lib/electron";
import { localizeUpdateNotes } from "@musepi/client-core/src/lib/update-notes";
import { restartHint } from "@musepi/client-core/src/lib/update-presentation";
import {
	isUpdateInstalling,
	requestUpdateInstall,
	setUpdateToastVisible,
	signalForceConfirm,
	subscribeUpdateUx,
	UPDATE_ERROR_BODY_KEYS,
} from "@musepi/client-core/src/lib/update-ux";
import { Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useRef, useState } from "react";

/**
 * OTA update notice (opencode/electron-updater parity): the Electron main
 * process silent-checks ~12s after launch and pushes "update-available" here
 * via preload's onUpdateAvailable. Flow:
 *
 *   [有新版本 vX → vY + notes] → [下载更新] → preparing 不确定条 → 进度条 %
 *   → [立即重启]
 *
 * Notes come from the same update-manifest.json the daemon RPC reads, fetched
 * by the main process (updater-notes IPC, cached) — so the preview survives a
 * not-yet-connected daemon and a disabled startup.checkUpdate. electron-updater
 * downloads in the background (autoDownload=false, download initiated by this
 * button); updater-state events drive the states: `preparing` covers the
 * click → first-byte gap, `downloading` the progress events, and both revive a
 * dismissed toast so 立即重启 is never lost. On failure the toast offers retry
 * + 前往下载, so the old manual path is never lost.
 */
const SKIPPED_VERSION_KEY = "musepi-update-skip-version";
const RELEASES_PAGE = "https://github.com/MuseLinn/MusePi/releases/latest";
/** Matches the exit animation in gui-widgets.css (prompt-dialog 180ms parity). */
const EXIT_MS = 180;
/** Notes longer than this get a 展开 toggle (shorter ones fit the clamp). */
const NOTES_EXPAND_THRESHOLD = 200;

function isSkipped(latest: string): boolean {
	try {
		return localStorage.getItem(SKIPPED_VERSION_KEY) === latest;
	} catch {
		// localStorage unavailable — never treat as skipped
		return false;
	}
}

function formatMB(bytes: number): string {
	return `${(bytes / 1048576).toFixed(1)} MB`;
}

export function UpdateToast(): ReactNode {
	const locale = useLocale();
	const [notice, setNotice] = useState<UpdateCheckResult | null>(null);
	const [state, setState] = useState<UpdaterState | null>(null);
	const [notes, setNotes] = useState<string | null>(null);
	const [expanded, setExpanded] = useState(false);
	const [closing, setClosing] = useState(false);
	// Install-phase failure (quitAndInstall rejected: signature, disabled
	// Squirrel session). Separate from `state.error` which is download-phase.
	const [installError, setInstallError] = useState<string | null>(null);
	// Install grace window (shared with UpdateDialog via the update-ux
	// store): both surfaces switch to the non-clickable installing copy.
	const [installing, setInstalling] = useState(isUpdateInstalling());
	// Last full notice — reviving after dismissal keeps the current-version
	// label even though the state push only carries the new version.
	const noticeRef = useRef<UpdateCheckResult | null>(null);
	const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	// Startup auto-check notice + live updater state pushes.
	useEffect(() => {
		const unsubNotice = onUpdateAvailable(result => {
			if (!result?.latest || isSkipped(result.latest)) return;
			noticeRef.current = result;
			setNotice(result);
		});
		const unsubState = onUpdateState(s => {
			setState(s);
			// Once downloaded, drop the skip-version gate so 立即重启 stays
			// visible even if the user skipped the notice earlier.
			if (s.status === "downloaded" && s.version) {
				try {
					localStorage.removeItem(SKIPPED_VERSION_KEY);
				} catch {
					// ignore
				}
			}
			// Revive a dismissed toast when a download starts or completes:
			// `preparing` fires exactly once per user-initiated download (the
			// settings page's 下载更新 included), and the downloaded state must
			// stay reachable — autoInstallOnAppQuit is off, so 立即重启 is the
			// only way the downloaded package installs.
			if (s.status === "preparing" || s.status === "downloaded") {
				if (closeTimer.current) {
					clearTimeout(closeTimer.current);
					closeTimer.current = null;
				}
				setClosing(false);
				setNotice(prev => prev ?? { ...noticeRef.current, latest: s.version ?? noticeRef.current?.latest });
			}
		});
		return () => {
			unsubNotice();
			unsubState();
		};
	}, []);

	// Install grace window: mirrored from the shared store so a restart
	// triggered from the failure dialog also locks this toast's buttons.
	useEffect(() => subscribeUpdateUx(() => setInstalling(isUpdateInstalling())), []);

	// Toast visibility feeds the dialog's ≥10-min reboot nudge (the card
	// only pops while this toast is dismissed/absent).
	const toastVisible = notice !== null && !closing;
	useEffect(() => {
		setUpdateToastVisible(toastVisible);
		return () => setUpdateToastVisible(false);
	}, [toastVisible]);

	// Release notes: one cached main-process fetch per notice. The manifest
	// ships one bilingual string; the render localizes it to the UI language.
	// Never nags on failure.
	useEffect(() => {
		if (!notice?.latest) {
			setNotes(null);
			setExpanded(false);
			return;
		}
		let cancelled = false;
		void getUpdateNotes().then(n => {
			if (!cancelled) setNotes(n);
		});
		return () => {
			cancelled = true;
		};
	}, [notice?.latest]);

	if (!notice?.latest) return null;

	const preparing = state?.status === "preparing";
	const downloading = state?.status === "downloading";
	/** ≥100% received, package not yet finalized (design §3.1-2). */
	const verifying = state?.status === "verifying";
	const downloaded = state?.status === "downloaded";
	const failed = state?.status === "error";
	/** The downloaded artifact is a standalone installer, not an OTA package. */
	const installerDone = downloaded && state?.mode === "installer";
	const progress = state?.progress;
	const percent = Math.min(100, Math.round(progress?.percent ?? 0));
	const total = progress?.total ?? 0;
	const speed = progress?.bytesPerSecond ?? 0;
	const localizedNotes = notes ? localizeUpdateNotes(notes, locale, { stripVersionHeading: true }) : null;
	const hasNotes = localizedNotes !== null && localizedNotes.trim().length > 0;
	/** Count of requests still running, for the idle-handoff hint. */
	const hint = restartHint(state?.restart);

	const close = (skipVersion: boolean): void => {
		if (skipVersion) {
			try {
				localStorage.setItem(SKIPPED_VERSION_KEY, notice.latest ?? "");
			} catch {
				// ignore — dismissal still applies for this paint
			}
		}
		setClosing(true);
		if (closeTimer.current) clearTimeout(closeTimer.current);
		closeTimer.current = setTimeout(() => {
			closeTimer.current = null;
			setClosing(false);
			setNotice(null);
			setNotes(null);
			setExpanded(false);
			setInstallError(null);
		}, EXIT_MS);
	};
	// Manual-install build: an ad-hoc signed macOS app can never install an
	// OTA package (Squirrel validates against the running app's cdhash), so the
	// primary action downloads the release installer and opens it instead of
	// offering a restart that would silently do nothing.
	const manualOnly = notice.otaCapable === false && !!notice.url;
	const startDownload = (): void => {
		setInstallError(null);
		if (manualOnly) {
			void downloadInstaller(notice.url ?? "").then(res => {
				if (!res.ok) setInstallError(res.error ?? t("settings.updateDownloadFailed"));
			});
			return;
		}
		void downloadUpdate();
	};
	const restart = (): void => {
		// Shared install path (update-ux store): flips both surfaces into
		// the non-clickable installing copy for the quitAndInstall grace
		// window and counts consecutive failures toward the dialog card.
		// Busy work goes through the dialog's force-confirm card instead
		// of stopping it behind the user's back.
		setInstallError(null);
		const inFlight = state?.restart?.inFlight ?? 0;
		if (inFlight > 0) {
			signalForceConfirm(inFlight);
			return;
		}
		void requestUpdateInstall().then(res => {
			if (!res.ok && !res.needsConfirmation) setInstallError(res.error ?? t("settings.updateInstallFailed"));
		});
	};
	const goManual = (): void => {
		void openExternalUrl(notice.url || RELEASES_PAGE);
		close(false);
	};

	return (
		<div className={`gui-update-toast${closing ? " gui-update-toast--closing" : ""}`} role="status">
			{/* Wrapper/pane split (the notification deck's rule): the outer box
			 * takes the entrance/exit motion, the pane inside carries the
			 * backdrop-filter paint — animating the frosted element itself
			 * made its blur vanish for the whole entrance. */}
			<div className="gui-update-toast-pane gui-liquid-glass">
				<div className="gui-update-toast-head">
					<span className="gui-update-toast-title">{t("settings.newVersion")}</span>
					<span className="gui-update-toast-versions">
						{notice.current ? `v${notice.current} → ` : ""}v{notice.latest}
					</span>
					<button
						type="button"
						className="gui-update-toast-close"
						onClick={() => close(false)}
						title={t("settings.close")}
						aria-label={t("settings.close")}
					>
						×
					</button>
				</div>
				{hasNotes && (
					<div className={`gui-update-toast-notes${expanded ? " gui-update-toast-notes--expanded" : ""}`}>
						<div className="gui-update-toast-notes-scroll">
							<Markdown text={localizedNotes} />
						</div>
					</div>
				)}
				{hasNotes && localizedNotes.length > NOTES_EXPAND_THRESHOLD && (
					<button type="button" className="gui-update-toast-notes-toggle" onClick={() => setExpanded(v => !v)}>
						{t(expanded ? "settings.showLess" : "settings.showMore")}
					</button>
				)}
				{preparing && (
					<div className="gui-update-toast-progress">
						<div className="gui-update-toast-progress-meta">
							<span>{t("update.preparingUpdate")}</span>
						</div>
						<div className="gui-update-toast-progress-bar gui-update-toast-progress-bar--indeterminate" />
					</div>
				)}
				{downloading && (
					<>
						<div className="gui-update-toast-progress-meta">
							<span>{t("settings.downloadingWithPercent", { percent })}</span>
							{total > 0 && (
								<span>
									{formatMB(progress?.transferred ?? 0)} / {formatMB(total)}
									{speed > 0 ? ` · ${formatMB(speed)}/s` : ""}
								</span>
							)}
						</div>
						<div className="gui-update-toast-progress">
							<div
								className="gui-update-toast-progress-bar"
								style={{ transform: `scaleX(${Math.max(0, Math.min(1, percent / 100))})` }}
							/>
						</div>
					</>
				)}
				{verifying && (
					<div className="gui-update-toast-progress">
						<div className="gui-update-toast-progress-meta">
							<span>{t("update.verifyingUpdate")}</span>
						</div>
						<div className="gui-update-toast-progress-bar" style={{ transform: "scaleX(1)" }} />
					</div>
				)}
				{downloaded && (
					<div className="gui-update-toast-done">
						<Icon name="check" className="h-3.5 w-3.5" />
						<span>{t("settings.downloadComplete")}</span>
					</div>
				)}
				{/* Idle handoff: the package is ready, the watchdog is waiting for
				 *  running requests to settle before restarting on its own. */}
				{downloaded && !installerDone && !installing && hint && hint.key !== "update.installingUpdate" && (
					<div className="gui-update-toast-hint">{hint.params ? tLoose(hint.key, hint.params) : t(hint.key)}</div>
				)}
				{installerDone && <div className="gui-update-toast-hint">{t("settings.installerReadyHint")}</div>}
				{failed && state?.error && (
					<div className="gui-update-toast-error" title={state.error.message}>
						{t(UPDATE_ERROR_BODY_KEYS[state.error.kind])}
					</div>
				)}
				{installError && <div className="gui-update-toast-error">{installError}</div>}
				{installing ? (
					// quitAndInstall grace window: nothing clickable — the app is
					// handing over to the installer and will relaunch itself.
					<div className="gui-update-toast-hint">{t("update.installingUpdate")}</div>
				) : (
					<div className="gui-update-toast-actions">
						{downloaded ? (
							// An installer download has nothing to restart into — the
							// user finishes it in Finder.
							installerDone ? null : (
								<button type="button" className="gui-btn gui-btn-primary" onClick={restart}>
									{t("settings.restartNow")}
								</button>
							)
						) : preparing || downloading || verifying ? null : (
							<button type="button" className="gui-btn gui-btn-primary" onClick={startDownload}>
								{t(manualOnly ? "settings.downloadInstaller" : "settings.downloadUpdate")}
							</button>
						)}
						{failed ? (
							<>
								<button type="button" className="gui-btn" onClick={startDownload}>
									{t("settings.retry")}
								</button>
								<button type="button" className="gui-btn" onClick={goManual}>
									{t("settings.goDownload")}
								</button>
							</>
						) : downloaded ? null : (
							// Once downloaded, "skip this version" would contradict the
							// idle handoff (the package restarts on its own) — closing
							// via × still dismisses the notice.
							<button type="button" className="gui-btn" onClick={() => close(true)}>
								{t("settings.skipVersion")}
							</button>
						)}
					</div>
				)}
			</div>
		</div>
	);
}
