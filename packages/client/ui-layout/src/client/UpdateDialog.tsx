import { Markdown, t, useLocale } from "@musepi/client-core";
import { detectChangelogSurface } from "@musepi/client-core/src/lib/changelog-highlights";
import {
	checkAppUpdates,
	downloadInstaller,
	downloadUpdate,
	flashUpdateAttention,
	getUpdateNotes,
	getUpdateState,
	onUpdateAvailable,
	onUpdateState,
	openExternalUrl,
	type UpdateCheckResult,
	type UpdateErrorInfo,
	type UpdaterState,
} from "@musepi/client-core/src/lib/electron";
import { localizeUpdateNotes } from "@musepi/client-core/src/lib/update-notes";
import {
	clearForceConfirm,
	getForceConfirmInFlight,
	getInstallFailureCount,
	isUpdateInstalling,
	isUpdateToastVisible,
	requestUpdateInstall,
	resetInstallFailures,
	subscribeUpdateUx,
	UPDATE_ERROR_BODY_KEYS,
} from "@musepi/client-core/src/lib/update-ux";
import { DialogFrame, Disclosure } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

/**
 * L-dialog layer over the update toast (design §3.2 — 分层共存, never a
 * replacement): a compact DialogFrame (`gui-dialog--confirm`, 380px) that
 * only appears for states a passive toast handles badly. Two cards:
 *
 *   ① 待重启确认卡 — `downloaded` persists ≥10 min while the toast is
 *      closed/invisible (autoInstallOnAppQuit is off, so a dismissed toast
 *      used to lose the install entry until the next poll).
 *   ② 失败决策卡 — download/install failed ≥2 consecutive times: retry
 *      (primary) / open the releases page / 暂不 (Escape).
 *
 * During the quitAndInstall grace window (requestUpdateInstall → the
 * shared update-ux store) both this dialog and the toast switch to the
 * non-clickable "正在安装更新…" copy. Also owns the one-shot taskbar
 * attention flash: `downloaded` arriving while the window is unfocused
 * (flashFrame, no system notification — decision ④).
 */
const RELEASES_PAGE = "https://github.com/MuseLinn/MusePi/releases/latest";
/** How long `downloaded` must sit unnoticed before the reboot card pops. */
const REBOOT_NUDGE_AFTER_MS = 10 * 60_000;
/** Poll cadence for the ≥10-min check (no timers per state push needed). */
const NUDGE_CHECK_INTERVAL_MS = 30_000;
/** Per-version seen record for the reboot nudge: once a version's card
 *  has popped, that version never pops it again (a new version does). */
const NUDGED_VERSION_KEY = "musepi-update-nudged-version";

function nudgedVersion(): string | null {
	try {
		return localStorage.getItem(NUDGED_VERSION_KEY);
	} catch {
		return null;
	}
}

function recordNudgedVersion(version: string | null | undefined): void {
	if (!version) return;
	try {
		localStorage.setItem(NUDGED_VERSION_KEY, version);
	} catch {
		// storage unavailable: the in-memory latch still dedupes this session
	}
}

export function UpdateDialog(): ReactNode {
	const locale = useLocale();
	const currentSurface = useMemo(() => detectChangelogSurface(), []);
	const [open, setOpen] = useState(false);
	const [mode, setMode] = useState<"reboot" | "failure" | "manual" | "force">("reboot");
	const [forceInFlight, setForceInFlight] = useState(0);
	// Manual mode (rail account menu → musepi-open-update): latest updater
	// snapshot + the checkAppUpdates result it triggered, so the card can show
	// up-to-date / available / progress without waiting for a push.
	const [snap, setSnap] = useState<UpdaterState | null>(null);
	const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
	const [checking, setChecking] = useState(false);
	const snapRef = useRef<UpdaterState | null>(null);
	const [failureInfo, setFailureInfo] = useState<UpdateErrorInfo | null>(null);
	const [version, setVersion] = useState<string | null>(null);
	const [notes, setNotes] = useState<string | null>(null);
	const [installing, setInstalling] = useState(false);

	// Mutable tracking across state pushes (no re-render churn).
	const statusRef = useRef<string>("idle");
	const downloadedAtRef = useRef<number | null>(null);
	const rebootNudgedRef = useRef(false);
	const downloadFailuresRef = useRef(0);
	const lastInstallErrorRef = useRef<UpdateErrorInfo | null>(null);
	const openRef = useRef(false);
	openRef.current = open;

	useEffect(() => {
		// Renderer (re)mount with a download already in flight: seed the
		// episode clock so the ≥10-min nudge measures from now, not forever.
		void getUpdateState().then(s => {
			if (!s) return;
			statusRef.current = s.status;
			snapRef.current = s;
			setSnap(s);
			if (s.version) setVersion(s.version);
			if (s.status === "downloaded") {
				downloadedAtRef.current = Date.now();
				rebootNudgedRef.current = nudgedVersion() === s.version;
			}
		});

		const unsubState = onUpdateState(s => {
			snapRef.current = s;
			setSnap(s);
			if (s.version) setVersion(s.version);
			if (s.error?.kind.startsWith("install")) {
				lastInstallErrorRef.current = s.error;
			}
			if (s.status === "error" && s.error?.kind.startsWith("download")) {
				downloadFailuresRef.current += 1;
				if (downloadFailuresRef.current >= 2 && !openRef.current) {
					downloadFailuresRef.current = 0;
					setFailureInfo(s.error);
					setMode("failure");
					setOpen(true);
				}
			}
			// A fresh download attempt resets the consecutive-failure count.
			if (s.status === "preparing" || s.status === "downloading") {
				downloadFailuresRef.current = 0;
			}
			if (s.status === "downloaded") {
				const arrived = statusRef.current !== "downloaded";
				downloadedAtRef.current = Date.now();
				// Per-version seen record: a version whose nudge already
				// popped (this or a previous app session) stays quiet.
				rebootNudgedRef.current = nudgedVersion() === s.version;
				downloadFailuresRef.current = 0;
				resetInstallFailures();
				// One-shot taskbar flash when the package lands while the
				// window is in the background (never a system notification).
				if (arrived && typeof document !== "undefined" && !document.hasFocus()) {
					void flashUpdateAttention();
				}
			}
			statusRef.current = s.status;
		});

		const unsubUx = subscribeUpdateUx(() => {
			setInstalling(isUpdateInstalling());
			const forceInFlight = getForceConfirmInFlight();
			if (forceInFlight !== null && !openRef.current) {
				setForceInFlight(forceInFlight);
				setMode("force");
				setOpen(true);
				return;
			}
			if (getInstallFailureCount() >= 2 && !openRef.current) {
				resetInstallFailures();
				setFailureInfo(lastInstallErrorRef.current ?? { kind: "install", message: "" });
				setMode("failure");
				setOpen(true);
			}
		});

		const unsubAvailable = onUpdateAvailable(result => {
			if (!result?.latest) return;
			setCheckResult(result);
			setVersion(result.latest);
		});

		return () => {
			unsubState();
			unsubUx();
			unsubAvailable();
		};
	}, []);

	// Manual open (left-rail update ring or account menu): preserve an active
	// error so the user can inspect technical details and retry; otherwise open
	// the manual card and check for updates when idle.
	useEffect(() => {
		const onOpen = (): void => {
			const current = snapRef.current;
			if (current?.status === "error" && current.error) {
				setFailureInfo(current.error);
				setMode("failure");
				setOpen(true);
				return;
			}
			setMode("manual");
			setOpen(true);
			const status = current?.status;
			if (!status || status === "idle") {
				setChecking(true);
				void checkAppUpdates()
					.then(r => {
						setCheckResult(r ?? null);
						if (r?.latest) setVersion(r.latest);
					})
					.catch(() => setCheckResult(null))
					.finally(() => setChecking(false));
			}
		};
		window.addEventListener("musepi-open-update", onOpen);
		return () => window.removeEventListener("musepi-open-update", onOpen);
	}, []);

	// ≥10-min downloaded nudge: fire once per downloaded episode, only while
	// the toast is not showing (the toast IS the visible surface otherwise).
	useEffect(() => {
		const id = setInterval(() => {
			if (rebootNudgedRef.current || openRef.current) return;
			if (statusRef.current !== "downloaded" || downloadedAtRef.current === null) return;
			if (isUpdateToastVisible()) return;
			if (Date.now() - downloadedAtRef.current >= REBOOT_NUDGE_AFTER_MS) {
				rebootNudgedRef.current = true;
				recordNudgedVersion(snapRef.current?.version);
				setMode("reboot");
				setOpen(true);
			}
		}, NUDGE_CHECK_INTERVAL_MS);
		return () => clearInterval(id);
	}, []);

	// Notes summary: one cached main-process fetch per open (same manifest
	// source as the toast preview). Never blocks the card on failure.
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		void getUpdateNotes().then(n => {
			if (!cancelled) setNotes(n && n.trim().length > 0 ? n : null);
		});
		return () => {
			cancelled = true;
		};
	}, [open]);

	const close = (): void => {
		setOpen(false);
		if (mode === "failure") {
			downloadFailuresRef.current = 0;
			resetInstallFailures();
		}
		if (mode === "force") clearForceConfirm();
	};

	// Install via the shared store (flips both surfaces into the
	// installing copy). A busy refusal switches the open card to the
	// force-confirm card instead of silently doing nothing; a failed
	// retry switches to the failure decision.
	const doInstall = async (confirmed = false): Promise<void> => {
		const res = await requestUpdateInstall(confirmed);
		if (res.needsConfirmation && !confirmed) {
			setForceInFlight(res.inFlight ?? 0);
			setMode("force");
			setOpen(true);
			return;
		}
		if (!res.ok && openRef.current) {
			setFailureInfo(lastInstallErrorRef.current ?? { kind: "install", message: res.error ?? "" });
			setMode("failure");
		}
	};

	const retry = (): void => {
		if (mode === "failure" && failureInfo?.kind.startsWith("install")) {
			void doInstall();
			return;
		}
		// Download retry: switch to manual progress view (and the left-rail
		// ring mirrors live progress if the user closes the dialog).
		setMode("manual");
		void downloadUpdate();
	};

	const goReleases = (): void => {
		void openExternalUrl(RELEASES_PAGE);
		close();
	};

	// Manual-mode phase derivation: live snapshot first, the check it fired
	// second (a completed check with newer=true is "available" until the
	// main process pushes that state).
	const manualStatus = snap?.status ?? "idle";
	// `latest` is null on the missing-feed path; fall back to `current` so the
	// version line still shows when the card settles on "up to date".
	const manualVersion = snap?.version ?? checkResult?.latest ?? checkResult?.current ?? version ?? "";
	const manualAvailable = manualStatus === "available" || (manualStatus === "idle" && checkResult?.newer === true);
	const manualInstallerUrl = checkResult?.otaCapable === false && checkResult.url ? checkResult.url : null;
	const manualBusy =
		mode === "manual" &&
		(checking ||
			manualStatus === "checking" ||
			manualStatus === "preparing" ||
			manualStatus === "downloading" ||
			manualStatus === "verifying");
	const manualBody =
		manualStatus === "downloaded"
			? t("update.updateReadyBody", { version: manualVersion })
			: manualAvailable
				? t("update.updateAvailableBody", { version: manualVersion })
				: manualStatus === "preparing"
					? t("update.preparingUpdate")
					: manualStatus === "verifying"
						? t("update.verifyingUpdate")
						: manualStatus === "downloading"
							? t("update.downloadingPercent", { percent: Math.round(snap?.progress?.percent ?? 0) })
							: manualStatus === "error" && snap?.error
								? t(UPDATE_ERROR_BODY_KEYS[snap.error.kind])
								: checking || manualStatus === "checking"
									? t("update.checkingNow")
									: !checkResult && manualStatus === "idle"
										? // No bridge answered (web build / older shell): the check
											// never ran, so "up to date" would be a guess as a result.
											t("update.updateErrorCheck")
										: t("update.upToDate");

	// Manual primary action (shared by the button row and Enter below).
	const manualPrimary = (): void => {
		if (manualStatus === "downloaded") {
			void doInstall();
		} else if (manualAvailable) {
			if (manualInstallerUrl) {
				void downloadInstaller(manualInstallerUrl);
			} else {
				void downloadUpdate();
			}
		}
	};

	// Enter = primary action while the card is up (confirm-class contract),
	// unless a button already holds focus (its own click would double-fire)
	// or the install grace window has everything locked.
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent): void => {
			if (e.key !== "Enter" || isUpdateInstalling()) return;
			if (document.activeElement instanceof HTMLElement && document.activeElement.tagName === "BUTTON") return;
			e.preventDefault();
			e.stopPropagation();
			if (mode === "reboot" || mode === "force") void doInstall(mode === "force");
			else if (mode === "manual" && manualStatus === "downloaded") void doInstall();
			else if (mode === "manual") manualPrimary();
			else retry();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, mode, failureInfo, manualStatus, manualAvailable]);

	const failedInstall = mode === "failure" && failureInfo?.kind.startsWith("install");
	const title =
		mode === "force"
			? t("update.forceTitle")
			: mode === "reboot" || (mode === "manual" && manualStatus === "downloaded")
				? t("update.updateReadyTitle")
				: mode === "manual"
					? t("update.manualTitle")
					: t(failedInstall ? "update.updateFailedTitleInstall" : "update.updateFailedTitleDownload");
	const body =
		mode === "force"
			? t("update.forceBody", { count: String(forceInFlight) })
			: mode === "reboot"
				? t("update.updateReadyBody", { version: version ?? "" })
				: mode === "manual"
					? manualBody
					: t(UPDATE_ERROR_BODY_KEYS[failureInfo?.kind ?? "install"]);
	const localizedNotes = notes
		? localizeUpdateNotes(notes, locale, { stripVersionHeading: true, surface: currentSurface })
		: null;

	// DialogFrame is ALWAYS rendered (never conditionally mounted) — it owns
	// the 180ms exit animation internally; unmounting it here would kill the
	// closing motion (AGENTS.md GUI rule).
	return (
		<DialogFrame
			open={open}
			onClose={close}
			className="gui-dialog--confirm"
			label={title}
			morphKey={`${mode}:${failureInfo?.kind ?? ""}:${installing}:${localizedNotes ? "notes" : ""}`}
		>
			<h3 className="text-base font-semibold">{title}</h3>
			{((mode === "reboot" && version) || (mode === "manual" && manualVersion)) && (
				<div className="mt-1 text-sm opacity-70">v{mode === "manual" ? manualVersion : version}</div>
			)}
			<p className="mt-2 text-sm">{body}</p>
			{mode === "manual" &&
				(manualStatus === "preparing" || manualStatus === "downloading" || manualStatus === "verifying") && (
					<div className="gui-update-toast-progress mt-2.5">
						{manualStatus === "preparing" ? (
							<div className="gui-update-toast-progress-bar gui-update-toast-progress-bar--indeterminate" />
						) : (
							<div
								className="gui-update-toast-progress-bar"
								style={{
									transform: `scaleX(${manualStatus === "verifying" ? 1 : Math.max(0, Math.min(1, (snap?.progress?.percent ?? 0) / 100))})`,
								}}
							/>
						)}
					</div>
				)}
			{localizedNotes && (
				// Readable viewport instead of a 112px slit (the old max-h-28 left
				// ~4 lines visible and the card looking truncated); the 44vh cap
				// keeps the auto-height compact dialog inside short windows.
				<div className="mt-2 overflow-y-auto text-sm opacity-80" style={{ maxHeight: "min(256px, 44vh)" }}>
					<Markdown text={localizedNotes} />
				</div>
			)}
			{mode === "failure" && failureInfo && (failureInfo.message || failureInfo.technicalDetails) && (
				<Disclosure
					className="mt-2 text-xs opacity-70"
					summaryClassName="cursor-pointer select-none"
					summary={t("update.technicalDetails")}
				>
					<pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all">
						{failureInfo.technicalDetails ?? failureInfo.message}
					</pre>
				</Disclosure>
			)}
			<div className="mt-4 flex justify-end gap-2">
				{installing ? (
					<span className="text-sm opacity-80">{t("update.installingUpdate")}</span>
				) : (
					<>
						<button type="button" className="gui-btn" onClick={close}>
							{t("update.updateLater")}
						</button>
						{mode === "failure" && (
							<button type="button" className="gui-btn" onClick={goReleases}>
								{t("settings.goDownload")}
							</button>
						)}
						{mode === "force" ? (
							<button type="button" className="gui-btn gui-btn-primary" onClick={() => void doInstall(true)}>
								{t("update.forceConfirm")}
							</button>
						) : mode === "manual" ? (
							!manualBusy && (manualStatus === "downloaded" || manualAvailable) ? (
								<button type="button" className="gui-btn gui-btn-primary" onClick={manualPrimary}>
									{manualStatus === "downloaded"
										? t("settings.restartNow")
										: manualInstallerUrl
											? t("settings.downloadInstaller")
											: t("settings.downloadUpdate")}
								</button>
							) : null
						) : (
							<button
								type="button"
								className="gui-btn gui-btn-primary"
								onClick={() => (mode === "reboot" ? void doInstall() : retry())}
							>
								{mode === "reboot" ? t("settings.restartNow") : t("settings.retry")}
							</button>
						)}
					</>
				)}
			</div>
		</DialogFrame>
	);
}
