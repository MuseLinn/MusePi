import {
	ArrowRight,
	ArrowUp,
	Bell,
	Check,
	Cpu,
	FileCode2,
	Laptop,
	Lock,
	MessageSquareMore,
	Moon,
	ShieldCheck,
	Terminal,
	Zap,
} from "lucide-react";
import type { PointerEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { useLocale } from "../../i18n/use-locale.js";
import { useBackLayer } from "../../lib/back-stack";
import { isNativeShell } from "../../lib/capacitor";
import { hapticSemantic } from "../../lib/haptics";
import { readMobilePref, writeMobilePref } from "../../lib/mobile-prefs.js";
import { readVersionedOneOf, type VersionedKey, writeVersioned } from "../../lib/storage-keys";
import { MuseBrandMark } from "./MuseBrandMark";

/** Persisted flag indicating the user has completed or skipped mobile onboarding. */
export const MOBILE_ONBOARDING_DONE_KEY = "musepi.mobile.onboarding.done.v1";

/** Window event dispatched to replay the immersive mobile onboarding experience. */
export const MOBILE_ONBOARDING_OPEN_EVENT = "musepi-open-mobile-onboarding";

/** Window event dispatched when a user opts into configuring the on-demand local workbench. */
export const MOBILE_LOCAL_WORKBENCH_ROUTE_EVENT = "musepi:open-local-workbench";

export type MobileWorkMode = "remote" | "local-workbench";

export const MOBILE_WORK_MODE_KEY: VersionedKey = {
	key: "musepi.mobile.work-mode.v1",
	legacy: [],
};

const SLIDE_COUNT = 3;

export function readMobileWorkMode(): MobileWorkMode {
	return readVersionedOneOf(MOBILE_WORK_MODE_KEY, ["remote", "local-workbench"] as const) ?? "remote";
}

export function writeMobileWorkMode(mode: MobileWorkMode): void {
	writeVersioned(MOBILE_WORK_MODE_KEY, mode);
}

export function isMobileOnboardingDone(): boolean {
	try {
		return localStorage.getItem(MOBILE_ONBOARDING_DONE_KEY) === "1";
	} catch {
		return false;
	}
}

export function markMobileOnboardingDone(): void {
	try {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
	} catch {
		// storage unavailable (private mode) — session state still closes cleanly
	}
}

/** Safely request OS/browser notification permission without ever throwing or blocking completion. */
async function requestAlertsPermission(): Promise<void> {
	if (isNativeShell()) {
		try {
			const { LocalNotifications } = await import("@capacitor/local-notifications");
			await LocalNotifications.requestPermissions();
		} catch {
			// native plugin unavailable or denied — preference stays stored
		}
		return;
	}
	try {
		if (typeof Notification !== "undefined" && typeof Notification.requestPermission === "function") {
			if (Notification.permission === "default") {
				await Notification.requestPermission();
			}
		}
	} catch {
		// browser blocks programmatic permission prompt — ignore safely
	}
}

function SlideMockup({ slide }: { slide: number }): ReactNode {
	if (slide === 0) {
		return (
			<div className="mobo-phone" aria-hidden="true">
				<span className="mobo-phone-camera" />
				<div className="mobo-cards">
					<div className="mobo-card mobo-card--tilt-right" data-card-index="0">
						<span className="mobo-sat mobo-sat--orb mobo-sat--bl">
							<MuseBrandMark size={22} variant="orb" />
						</span>
						<div className="mobo-card-copy">
							<span className="mobo-card-title">{t("settings.mobile.onboardingPromptDemo")}</span>
						</div>
						<span className="mobo-card-send">
							<ArrowUp size={15} strokeWidth={2.4} />
						</span>
					</div>

					<div className="mobo-card mobo-card--tilt-left" data-card-index="1">
						<span className="mobo-card-icon">
							<span className="mobo-grid-dots">
								<i />
								<i />
								<i />
								<i />
							</span>
						</span>
						<div className="mobo-card-copy">
							<span className="mobo-card-title">{t("settings.mobile.onboardingWorkingDemo")}</span>
						</div>
						<span className="mobo-sat mobo-sat--circle mobo-sat--br">
							<Zap size={13} />
						</span>
					</div>

					<div className="mobo-card mobo-card--tilt-soft" data-card-index="2">
						<span className="mobo-sat mobo-sat--pill mobo-sat--tr">
							<span className="mobo-diff-add">+12</span>
							<span className="mobo-diff-del">-3</span>
						</span>
						<span className="mobo-card-icon">
							<FileCode2 size={15} />
						</span>
						<div className="mobo-card-copy">
							<span className="mobo-card-title">login_test.ts</span>
							<span className="mobo-card-sub">{t("settings.mobile.onboardingDiffSub")}</span>
						</div>
					</div>
				</div>

				<div>
					<div className="mobo-phone-composer">
						<span>{t("settings.mobile.onboardingAskPlaceholder")}</span>
						<span className="mobo-phone-composer-btn">
							<ArrowUp size={12} />
						</span>
					</div>
					<div className="mobo-phone-home" />
				</div>
			</div>
		);
	}

	if (slide === 1) {
		return (
			<div className="mobo-phone" aria-hidden="true">
				<span className="mobo-phone-camera" />
				<div className="mobo-cards">
					<div className="mobo-card mobo-card--tilt-right" data-card-index="0">
						<span className="mobo-card-icon">
							<Cpu size={15} />
						</span>
						<div className="mobo-card-copy">
							<span className="mobo-card-title">{t("settings.mobile.onboardingDaemonTitle")}</span>
							<span className="mobo-card-sub">{t("settings.mobile.onboardingDaemonSub")}</span>
						</div>
						<span className="mobo-sat mobo-sat--circle mobo-sat--br">
							<Moon size={13} />
						</span>
					</div>

					<div className="mobo-card mobo-card--col mobo-card--tilt-left" data-card-index="1">
						<div className="mobo-card-row">
							<span className="mobo-card-icon">
								<Laptop size={15} />
							</span>
							<div className="mobo-card-copy">
								<span className="mobo-card-title">{t("settings.mobile.onboardingRemoteTitle")}</span>
								<span className="mobo-card-sub">{t("settings.mobile.onboardingRemoteSub")}</span>
							</div>
						</div>
						<div className="mobo-progress-track">
							<span className="mobo-progress-fill" />
						</div>
						<span className="mobo-sat mobo-sat--circle mobo-sat--br">
							<Lock size={13} />
						</span>
					</div>

					<div className="mobo-card mobo-card--tilt-soft" data-card-index="2">
						<span className="mobo-sat mobo-sat--pill mobo-sat--tr">
							<Check size={11} className="mobo-diff-add" />
							<span>{t("settings.mobile.onboardingDoneBadge")}</span>
						</span>
						<span className="mobo-card-icon mobo-card-icon--ok">
							<Check size={15} strokeWidth={2.5} />
						</span>
						<div className="mobo-card-copy">
							<span className="mobo-card-title">{t("settings.mobile.onboardingPassedTitle")}</span>
							<span className="mobo-card-sub mobo-card-sub--mono">login_test.ts</span>
						</div>
					</div>
				</div>

				<div>
					<div className="mobo-phone-term">
						<span>{t("settings.mobile.onboardingTermEdit")}</span>
						<span>$ bun test</span>
					</div>
					<div className="mobo-phone-home" />
				</div>
			</div>
		);
	}

	return (
		<div className="mobo-phone" aria-hidden="true">
			<div className="mobo-lock-head">
				<Lock size={13} className="mobo-lock-icon" />
				<span className="mobo-lock-time">9:41</span>
			</div>

			<div className="mobo-cards">
				<div className="mobo-card mobo-card--tilt-right" data-card-index="0">
					<span className="mobo-card-icon mobo-card-icon--orb">
						<MuseBrandMark size={22} variant="orb" />
					</span>
					<div className="mobo-card-copy">
						<span className="mobo-card-title">{t("settings.mobile.onboardingNotifAgo")}</span>
						<span className="mobo-card-sub">{t("settings.mobile.onboardingNotifPassed")}</span>
					</div>
					<span className="mobo-sat mobo-sat--circle mobo-sat--br">
						<Bell size={13} />
					</span>
				</div>

				<div className="mobo-card mobo-card--tilt-left" data-card-index="1">
					<span className="mobo-card-icon mobo-card-icon--orb">
						<MuseBrandMark size={22} variant="orb" />
					</span>
					<div className="mobo-card-copy">
						<span className="mobo-card-title">{t("settings.mobile.onboardingNotifNow")}</span>
						<span className="mobo-card-sub">{t("settings.mobile.onboardingNotifOk")}</span>
					</div>
					<span className="mobo-sat mobo-sat--circle mobo-sat--br">
						<MessageSquareMore size={13} />
					</span>
				</div>

				<div className="mobo-card mobo-card--col mobo-card--tilt-soft" data-card-index="2">
					<span className="mobo-sat mobo-sat--circle mobo-sat--tr">
						<ShieldCheck size={14} />
					</span>
					<div className="mobo-card-copy">
						<span className="mobo-card-title">{t("settings.mobile.onboardingApprovalTitle")}</span>
						<span className="mobo-card-sub mobo-card-sub--mono">bun test</span>
					</div>
					<div className="mobo-approval-acts">
						<span className="mobo-approval-pill mobo-approval-pill--deny">
							{t("settings.mobile.onboardingDeny")}
						</span>
						<span className="mobo-approval-pill mobo-approval-pill--allow">
							{t("settings.mobile.onboardingAllow")}
						</span>
					</div>
				</div>
			</div>

			<div className="mobo-phone-home" />
		</div>
	);
}

export interface MobileOnboardingProps {
	onComplete(): void;
	/** Optional callback invoked when the user chooses to configure the on-demand local workbench. */
	onOpenLocalWorkbench?(): void;
	/** Optional initial slide index (0..2). */
	initialSlide?: number;
}

/** Immersive 3-slide atmospheric onboarding showcase for MusePi mobile & tablet. */
export function MobileOnboarding({
	onComplete,
	onOpenLocalWorkbench,
	initialSlide = 0,
}: MobileOnboardingProps): ReactNode {
	useLocale();

	const [slide, setSlide] = useState(() => Math.max(0, Math.min(SLIDE_COUNT - 1, initialSlide)));
	const [dir, setDir] = useState<"fwd" | "back">("fwd");
	const [alertsEnabled, setAlertsEnabled] = useState(
		() => readMobilePref("notifyOnFinish", true) || readMobilePref("notifyOnAsk", true),
	);
	const [workMode, setWorkMode] = useState<MobileWorkMode>(() => readMobileWorkMode());
	const swipeStart = useRef<{ x: number; y: number } | null>(null);

	const goTo = useCallback(
		(next: number): void => {
			const clamped = Math.max(0, Math.min(SLIDE_COUNT - 1, next));
			if (clamped === slide) return;
			setDir(clamped > slide ? "fwd" : "back");
			setSlide(clamped);
			hapticSemantic("tick");
		},
		[slide],
	);

	const dismiss = useCallback((): void => {
		markMobileOnboardingDone();
		hapticSemantic("tap");
		onComplete();
	}, [onComplete]);

	const finishPrimary = useCallback((): void => {
		writeMobilePref("notifyOnFinish", alertsEnabled);
		writeMobilePref("notifyOnAsk", alertsEnabled);
		writeMobileWorkMode(workMode);
		if (alertsEnabled) {
			void requestAlertsPermission();
		}
		markMobileOnboardingDone();
		hapticSemantic("confirm");
		onComplete();
		if (workMode === "local-workbench") {
			onOpenLocalWorkbench?.();
			if (typeof window !== "undefined") {
				window.dispatchEvent(new CustomEvent(MOBILE_LOCAL_WORKBENCH_ROUTE_EVENT));
				const tabSwitch = (window as unknown as { __musepiTab?: (tab: string) => void }).__musepiTab;
				if (typeof tabSwitch === "function") tabSwitch("settings");
			}
		}
	}, [alertsEnabled, workMode, onComplete, onOpenLocalWorkbench]);

	const selectWorkMode = (next: MobileWorkMode): void => {
		setWorkMode(next);
		writeMobileWorkMode(next);
		hapticSemantic("select");
	};

	const toggleAlerts = (): void => {
		const next = !alertsEnabled;
		setAlertsEnabled(next);
		writeMobilePref("notifyOnFinish", next);
		writeMobilePref("notifyOnAsk", next);
		hapticSemantic("toggle");
	};

	const handleBack = useCallback((): boolean => {
		if (slide > 0) {
			goTo(slide - 1);
			return true;
		}
		dismiss();
		return true;
	}, [slide, goTo, dismiss]);

	useBackLayer(90, true, handleBack);

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent): void => {
			if (e.key === "ArrowRight") {
				e.preventDefault();
				if (slide < SLIDE_COUNT - 1) goTo(slide + 1);
			} else if (e.key === "ArrowLeft") {
				e.preventDefault();
				if (slide > 0) goTo(slide - 1);
			} else if (e.key === "Escape") {
				e.preventDefault();
				dismiss();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [slide, goTo, dismiss]);

	const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
		swipeStart.current = { x: e.clientX, y: e.clientY };
	};

	const onPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
		const start = swipeStart.current;
		swipeStart.current = null;
		if (!start) return;
		const dx = e.clientX - start.x;
		const dy = e.clientY - start.y;
		if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
		if (dx < 0 && slide < SLIDE_COUNT - 1) goTo(slide + 1);
		else if (dx > 0 && slide > 0) goTo(slide - 1);
	};

	const isLast = slide === SLIDE_COUNT - 1;
	const titles = [
		t("settings.mobile.onboardingSlide1Title"),
		t("settings.mobile.onboardingSlide2Title"),
		t("settings.mobile.onboardingSlide3Title"),
	] as const;
	const subtitles = [
		t("settings.mobile.onboardingSlide1Subtitle"),
		t("settings.mobile.onboardingSlide2Subtitle"),
		t("settings.mobile.onboardingSlide3Subtitle"),
	] as const;

	const finalCtaLabel =
		workMode === "local-workbench"
			? t("shell.onboardingCtaSetupLocal")
			: alertsEnabled
				? t("settings.mobile.onboardingTurnOnNotifications")
				: t("settings.mobile.onboardingGetStarted");

	return (
		<div
			className="mobo-stage"
			role="dialog"
			aria-modal="true"
			aria-label={t("settings.mobile.onboardingLabel")}
			data-slide={slide}
			onPointerDown={onPointerDown}
			onPointerUp={onPointerUp}
		>
			<div className="mobo-aurora-clip" aria-hidden="true">
				<div className="mobo-aurora" />
			</div>

			<header className="mobo-topbar">
				<div className="mobo-brand">
					<MuseBrandMark size={26} variant="badge" className="mobo-brand-mark" />
					<span className="mobo-brand-name">{t("shell.musepiCollab")}</span>
				</div>
				<button type="button" className="mobo-skip" onClick={dismiss}>
					{isLast ? t("settings.mobile.onboardingMaybeLater") : t("settings.mobile.onboardingSkip")}
				</button>
			</header>

			<main className="mobo-body">
				<div className="mobo-showcase">
					<div className="mobo-slide-anim" key={`mock-${slide}`} data-dir={dir}>
						<SlideMockup slide={slide} />
					</div>
				</div>

				<section className="mobo-copy" key={`copy-${slide}`} data-dir={dir}>
					<h1 className="mobo-title">{titles[slide]}</h1>
					<p className="mobo-subtitle">{subtitles[slide]}</p>

					{isLast && (
						<div className="mobo-final-cards">
							<div className="mobo-mode-group" role="radiogroup" aria-label={t("shell.onboardingWorkModeTitle")}>
								<span className="mobo-mode-label">{t("shell.onboardingWorkModeTitle")}</span>
								<div className="mobo-mode-options">
									<button
										type="button"
										role="radio"
										aria-checked={workMode === "remote"}
										className={`mobo-mode-card${workMode === "remote" ? " mobo-mode-card--selected" : ""}`}
										data-work-mode="remote"
										onClick={() => selectWorkMode("remote")}
									>
										<span className="mobo-mode-icon" aria-hidden="true">
											<Laptop size={15} />
										</span>
										<span className="mobo-mode-copy">
											<span className="mobo-mode-title">{t("shell.onboardingWorkModeRemoteTitle")}</span>
											<span className="mobo-mode-desc">{t("shell.onboardingWorkModeRemoteDesc")}</span>
										</span>
										<span className="mobo-mode-check" aria-hidden="true">
											{workMode === "remote" && <Check size={13} strokeWidth={2.6} />}
										</span>
									</button>

									<button
										type="button"
										role="radio"
										aria-checked={workMode === "local-workbench"}
										className={`mobo-mode-card${workMode === "local-workbench" ? " mobo-mode-card--selected" : ""}`}
										data-work-mode="local-workbench"
										onClick={() => selectWorkMode("local-workbench")}
									>
										<span className="mobo-mode-icon mobo-mode-icon--local" aria-hidden="true">
											<Terminal size={15} />
										</span>
										<span className="mobo-mode-copy">
											<span className="mobo-mode-title">{t("shell.onboardingWorkModeLocalTitle")}</span>
											<span className="mobo-mode-desc">{t("shell.onboardingWorkModeLocalDesc")}</span>
										</span>
										<span className="mobo-mode-check" aria-hidden="true">
											{workMode === "local-workbench" && <Check size={13} strokeWidth={2.6} />}
										</span>
									</button>
								</div>
							</div>

							<button
								type="button"
								role="switch"
								aria-checked={alertsEnabled}
								aria-label={t("settings.mobile.onboardingAlertsTitle")}
								className="mobo-pref-card"
								onClick={toggleAlerts}
							>
								<span className="mobo-pref-head">
									<span className="mobo-pref-title">{t("settings.mobile.onboardingAlertsTitle")}</span>
									<span className={`mobo-toggle${alertsEnabled ? " mobo-toggle--on" : ""}`} aria-hidden="true">
										<span className="mobo-toggle-knob" />
									</span>
								</span>
								<span className="mobo-pref-desc">{t("settings.mobile.onboardingAlertsDesc")}</span>
							</button>
						</div>
					)}
				</section>
			</main>

			<footer className="mobo-footer">
				<div className="mobo-dots" role="tablist" aria-label={t("settings.mobile.onboardingDotsLabel")}>
					{Array.from({ length: SLIDE_COUNT }, (_, idx) => (
						<button
							key={idx}
							type="button"
							role="tab"
							aria-selected={idx === slide}
							aria-label={t("settings.mobile.onboardingSlideOf", {
								current: idx + 1,
								total: SLIDE_COUNT,
							})}
							className={`mobo-dot${idx === slide ? " mobo-dot--active" : ""}`}
							onClick={() => goTo(idx)}
						/>
					))}
				</div>

				<button
					type="button"
					className={`mobo-next${isLast ? " mobo-next--cta" : ""}`}
					aria-label={isLast ? finalCtaLabel : t("settings.mobile.onboardingNext")}
					onClick={() => (isLast ? finishPrimary() : goTo(slide + 1))}
				>
					{isLast ? <span>{finalCtaLabel}</span> : <ArrowRight size={20} strokeWidth={2.1} aria-hidden="true" />}
				</button>
			</footer>
		</div>
	);
}
