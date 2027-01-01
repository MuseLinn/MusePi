import type { RpcClient } from "@musepi/client-core";
import {
	getLocaleSnapshot,
	isTopModal,
	Markdown,
	motionDisabled,
	Segmented,
	t,
	useLocale,
	useModalFocus,
} from "@musepi/client-core";
import {
	type ChangelogHighlight,
	type ChangelogHighlightKind,
	type ChangelogSurface,
	type ChangelogVersion,
	localizeChangelogMarkdown,
	parseChangelogHighlights,
} from "@musepi/client-core/src/lib/changelog-highlights";
import { activeCompanionArt } from "@musepi/client-core/src/lib/companion";
import { changelogMatchesAppVersion } from "@musepi/client-core/src/lib/daemon-version";
import { checkAppUpdates, getShellVersion, openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { onboardingPending } from "@musepi/client-core/src/lib/onboarding";
import { stripLeadingVersionHeading } from "@musepi/client-core/src/lib/update-notes";
import { useTwoPhaseEnter } from "@musepi/client-core/src/lib/use-two-phase-enter";
import { CompanionArt, useCompanionDecor } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { Reveal, useGuiModalOpen } from "@musepi/client-ui-primitives";
import { FadeScroll, useBackdropDismiss } from "@musepi/client-ui-primitives/client";
import { ChevronDown as ChevronDownIconData, ChevronRight as ChevronRightIconData } from "lucide";
import { ExternalLink, Info, Palette, Sparkles, Trash2, Wrench, X } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RewardOverlay, type RewardPayload } from "./RewardOverlay";

/** Exit animation duration (mirrors gui-obo-card-out in gui-widgets.css). */
const ANNOUNCEMENT_EXIT_MS = 180;
/** Cap for the advisory network probes on the boot path (see withTimeout). */
const UPDATE_CHECK_TIMEOUT_MS = 4000;
/** Full changelog site generated from CHANGELOG.musepi.md + CHANGELOG.archive.md. */
const FULL_CHANGELOG_URL = "https://muselinn.github.io/MusePi/changelog.html";

/** changelog.startup payload — release notes plus an optional campaign
 *  reward (rendered as the celebratory ticket overlay instead). */
interface StartupChangelog {
	markdown?: string;
	latestVersion?: string;
	reward?: RewardPayload | null;
}

/** Kind → icon for the highlight cards (Added✨/Fixed🔧/Changed🎨/Removed🗑);
 *  a flat bullet that carries no category heading reads as a note. */
const KIND_ICONS: Record<ChangelogHighlightKind, typeof Sparkles> = {
	added: Sparkles,
	fixed: Wrench,
	changed: Palette,
	removed: Trash2,
	note: Info,
};

/** Detect the active client surface so release notes prioritize relevant items. */
function detectAnnouncementSurface(): Exclude<ChangelogSurface, "all"> {
	if (typeof window === "undefined") return "desktop";
	const win = window as {
		harmonyNative?: unknown;
		Capacitor?: { isNativePlatform?: () => boolean };
		electronAPI?: unknown;
		musepiElectron?: unknown;
		omp?: unknown;
	};
	if (win.harmonyNative) return "harmony";
	if (win.Capacitor?.isNativePlatform?.() === true) return "mobile";
	if (win.electronAPI || win.musepiElectron || win.omp) return "desktop";
	const platform = document.documentElement?.dataset?.platform;
	if (platform === "win32" || platform === "darwin" || platform === "linux") return "desktop";
	return "web";
}

/** One structured highlight card: kind icon + bold title + ≤2-line
 *  description (the parser already provides only the first sentence; the
 *  CSS clamp is the display-side truncation). */
function HighlightCard({ highlight }: { highlight: ChangelogHighlight }): ReactNode {
	const Icon = KIND_ICONS[highlight.kind];
	return (
		<div className="gui-announcement-highlight">
			<Icon size={15} className="gui-announcement-highlight-icon" aria-hidden />
			<div className="gui-announcement-highlight-body">
				<div className="gui-announcement-highlight-title">{highlight.title}</div>
				{highlight.description && <div className="gui-announcement-highlight-desc">{highlight.description}</div>}
			</div>
		</div>
	);
}

/** Older-release collapsible row: version + date + per-kind count badge,
 *  expanding to that section's raw markdown rendering. */
function OlderVersionRow({
	entry,
	expanded,
	onToggle,
}: {
	entry: ChangelogVersion;
	expanded: boolean;
	onToggle(): void;
}): ReactNode {
	const total = entry.count;
	// The markdown mounts on first expand (lazy render) but stays mounted
	// afterwards so the collapse can animate back to zero height instead of
	// popping out (the shared Reveal contract).
	const [mounted, setMounted] = useState(false);
	return (
		<div className="gui-announcement-version-row">
			<button
				type="button"
				className="gui-announcement-fold-btn"
				onClick={() => {
					setMounted(true);
					onToggle();
				}}
				aria-expanded={expanded}
			>
				<MorphIcon
					icon={expanded ? ChevronDownIconData : ChevronRightIconData}
					size={13}
					spring="snappy"
					reducedMotion="user"
					aria-hidden
				/>
				<span style={{ fontWeight: 600, color: "var(--fg)" }}>v{entry.version}</span>
				{entry.date && <span className="gui-announcement-date">{entry.date}</span>}
				<span className="gui-announcement-count-badge">
					{t("announcement.announcementChangeswithcount", { count: total })}
				</span>
			</button>
			{mounted && (
				<Reveal open={expanded}>
					<Markdown text={stripLeadingVersionHeading(entry.markdown)} />
				</Reveal>
			)}
		</div>
	);
}

/**
 * Release-notes announcement panel (what's-new push for future features).
 *
 * Extracted from the onboarding primer pattern: the same frosted overlay +
 * card shell, but driven by the daemon's changelog machinery instead of the
 * setup steps. On startup it asks the daemon for release notes newer than
 * the last seen version (daemon changelog.startup) and for the npm
 * latest-version probe (updates.check). The daemon persists the seen marker
 * (shared with the TUI — whichever surface runs first consumes the notes),
 * so this panel shows once per upgrade. The settings-footer 查看新功能
 * button re-opens it with force=true (peek, marker untouched).
 *
 * The markdown is parsed client-side (parseChangelogHighlights) into the
 * structured view: a celebrate-pet header, ≤3 highlight cards for the
 * current version, a collapsed "N more fixes" row that lazily mounts the
 * full markdown, and collapsible older-release rows. When the parse yields
 * nothing (empty / no version sections) the panel falls back to the
 * original raw markdown rendering — never a blank card.
 */
/** Boot must never wait on a network probe: the update check is advisory
 * (it only feeds the "latest version" line), so cap it — measured at >8s with
 * a cold/blocked network, and Promise.all below would otherwise hold the
 * what's-new card hostage to it. Resolves null on timeout or failure. */
function withTimeout<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
	return Promise.race([
		p.catch(() => null),
		new Promise<null>(resolve => {
			setTimeout(() => resolve(null), ms);
		}),
	]);
}

export function AnnouncementOverlay({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const locale = useLocale();
	const [open, setOpen] = useState(false);
	const [markdown, setMarkdown] = useState<string | null>(null);
	const [reward, setReward] = useState<RewardPayload | null>(null);
	const [latest, setLatest] = useState<string | null>(null);
	const [pet] = useState(() => activeCompanionArt());
	const decor = useCompanionDecor();
	// Structured-view UI state, reset on every open (the peek re-open may
	// serve different markdown than the boot push).
	const [showFullLog, setShowFullLog] = useState(false);
	const [fullLogMounted, setFullLogMounted] = useState(false);
	const [expandedVersions, setExpandedVersions] = useState<ReadonlySet<string>>(() => new Set());
	const [reducedMotion, setReducedMotion] = useState(false);
	const [scope, setScope] = useState<"current" | "all">("current");
	const cardRef = useModalFocus<HTMLDivElement>(open && !reward);
	// Hand-rolled modal backdrop: mark the root like DialogFrame (#W306).
	useGuiModalOpen(open);
	const enteredCls = useTwoPhaseEnter(open);
	// Stay mounted through the exit so the fade-out plays instead of cutting.
	const [closing, setClosing] = useState(false);
	const closingRef = useRef(false);
	const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearCloseTimer = useCallback((): void => {
		if (closeTimerRef.current !== null) {
			clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
		closingRef.current = false;
	}, []);

	const requestClose = useCallback((): void => {
		if (closingRef.current) return;
		closingRef.current = true;
		setClosing(true);
		closeTimerRef.current = setTimeout(() => {
			closeTimerRef.current = null;
			closingRef.current = false;
			setOpen(false);
			setClosing(false);
		}, ANNOUNCEMENT_EXIT_MS);
	}, []);

	useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

	const backdropDismiss = useBackdropDismiss(requestClose);
	const currentSurface = useMemo(() => detectAnnouncementSurface(), []);

	useEffect(() => {
		if (!rpc) return;
		let cancelled = false;
		const markdownRef = { current: "" };
		const rewardRef = { current: null as RewardPayload | null };
		const openRef = { current: false };
		void (async () => {
			try {
				const appVersion = await getShellVersion();
				const [changelog, updates] = await Promise.all([
					rpc.request<StartupChangelog | null>("changelog.startup", {
						locale: getLocaleSnapshot(),
						currentVersion: appVersion ?? undefined,
					}),
					withTimeout(checkAppUpdates(), UPDATE_CHECK_TIMEOUT_MS),
				]);
				if (cancelled) return;
				const matchesShell = changelogMatchesAppVersion(changelog, appVersion);
				const md = matchesShell ? (changelog?.markdown ?? null) : null;
				const rw = matchesShell ? (changelog?.reward ?? null) : null;
				markdownRef.current = md ?? "";
				rewardRef.current = rw;
				setMarkdown(md);
				setReward(rw);
				setLatest(updates?.newer ? (updates.latest ?? null) : null);
				// The primer owns the first-run experience — defer to it.
				if ((md || rw) && !onboardingPending()) {
					openRef.current = true;
					setOpen(true);
				}
			} catch {
				// network/daemon hiccup: stay silent, never block startup
			}
		})();
		// The primer finishing mid-session releases the announcement we
		// deferred earlier (first launch → onboarding → what's new) — EXCEPT
		// on the very first run: a brand-new user has no "previous version",
		// so the what's-new card is skipped this session (it shows normally
		// from the next launch, when the primer no longer owns the flow).
		const onPrimerDone = (e: Event): void => {
			if ((e as CustomEvent<{ firstRun?: boolean }>).detail?.firstRun) return;
			if ((markdownRef.current || rewardRef.current) && !openRef.current) {
				openRef.current = true;
				setOpen(true);
			}
		};
		window.addEventListener("musepi-onboarding-finished", onPrimerDone);
		return () => {
			cancelled = true;
			window.removeEventListener("musepi-onboarding-finished", onPrimerDone);
		};
	}, [rpc]);

	// Settings footer 查看新功能 re-opens on demand (force peek).
	useEffect(() => {
		if (!rpc) return;
		const onOpen = (): void => {
			void getShellVersion()
				.then(appVersion =>
					rpc.request<StartupChangelog | null>("changelog.startup", {
						force: true,
						locale: getLocaleSnapshot(),
						currentVersion: appVersion ?? undefined,
					}),
				)
				.then(changelog => {
					if (!changelog?.markdown && !changelog?.reward) return;
					clearCloseTimer();
					setMarkdown(changelog.markdown ?? null);
					setReward(changelog.reward ?? null);
					setLatest(null);
					setClosing(false);
					setOpen(true);
				})
				.catch(() => {});
		};
		window.addEventListener("musepi-open-announcement", onOpen);
		return () => window.removeEventListener("musepi-open-announcement", onOpen);
	}, [rpc, clearCloseTimer]);

	// Per-open reset: folds collapse again and the reduced-motion probe is
	// re-read (the class can change while the app is running).
	useEffect(() => {
		if (!open) return;
		setShowFullLog(false);
		setExpandedVersions(new Set());
		setScope("current");
		setReducedMotion(motionDisabled());
	}, [open]);

	// Focus contract (§5u): opening moves focus to the primary action; the
	// shared modal hook traps Tab and restores the opener on close.
	useEffect(() => {
		if (!open) return;
		const raf = requestAnimationFrame(() => {
			const card = cardRef.current;
			if (!card) return;
			const primary = card.querySelector<HTMLElement>(".gui-btn-primary");
			(primary ?? card).focus();
		});
		return () => cancelAnimationFrame(raf);
	}, [open, cardRef]);

	// Keyboard priority: Escape closes and Enter confirms (= close, the
	// confirm-dialog contract) — the page behind must not keep focus/keys
	// while this overlay is up. Enter is skipped when the focus already
	// sits on a button, link or text field (that element owns its own
	// activation: a changelog link must open, not dismiss the panel).
	// Declared BEFORE the early return (hooks rule: no hook may follow a
	// conditional return, or the hook count flips between renders).
	useEffect(() => {
		if (!open || (!markdown && !reward)) return;
		const onKey = (e: KeyboardEvent): void => {
			const card = cardRef.current;
			if (!card || !isTopModal(card)) return;
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				requestClose();
				return;
			}
			if (
				e.key === "Enter" &&
				!(e.target instanceof HTMLButtonElement) &&
				!(e.target instanceof HTMLAnchorElement) &&
				!(e.target instanceof HTMLInputElement) &&
				!(e.target instanceof HTMLTextAreaElement)
			) {
				e.preventDefault();
				e.stopPropagation();
				requestClose();
			}
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, markdown, reward, requestClose, cardRef]);

	const toggleVersion = useCallback((version: string): void => {
		setExpandedVersions(prev => {
			const next = new Set(prev);
			if (next.has(version)) {
				next.delete(version);
			} else {
				next.add(version);
			}
			return next;
		});
	}, []);

	if (!open) return null;
	if (reward) return <RewardOverlay payload={reward} onClose={requestClose} />;
	if (!markdown) return null;

	const localized = localizeChangelogMarkdown(markdown, locale);
	const allVersions = parseChangelogHighlights(localized);
	const surfaceVersions = parseChangelogHighlights(localized, { surface: currentSurface });
	const currentAll = allVersions[0];
	const currentFiltered = surfaceVersions[0];
	const otherSurfaceCount = currentFiltered?.otherSurfaceCount ?? 0;
	const hasOtherSurfaceEntries = otherSurfaceCount > 0;
	const activeVersions = scope === "all" || !hasOtherSurfaceEntries ? allVersions : surfaceVersions;
	const current = activeVersions[0];
	// Parse fell through (no version sections) → keep the original raw
	// markdown rendering; never a blank card.
	if (!current || !currentAll) {
		return (
			<div
				className={`gui-onboarding-backdrop${enteredCls ? " gui-onboarding-backdrop--entered" : ""}${closing ? " gui-onboarding-backdrop--closing" : ""}`}
				{...backdropDismiss}
			>
				<div
					ref={cardRef}
					tabIndex={-1}
					role="dialog"
					aria-modal="true"
					aria-label={t("settings.whatSNew")}
					className={`gui-onboarding-card gui-liquid-glass gui-announcement-card${closing ? " gui-onboarding-card--closing" : ""}`}
				>
					<div className="gui-onboarding-topbar">
						<div className="gui-onboarding-badge">
							<Sparkles size={14} aria-hidden />
							{t("settings.whatSNew")}
						</div>
						<button
							className="gui-onboarding-close"
							type="button"
							onClick={requestClose}
							aria-label={t("settings.close")}
						>
							<X size={16} aria-hidden />
						</button>
					</div>
					<div className="gui-announcement-title">
						{t("settings.whatSNewMusepi")}
						{latest && (
							<span className="gui-announcement-latest">
								{t("settings.discoverNewVersion")} v{latest}
							</span>
						)}
					</div>
					<FadeScroll className="gui-announcement-body">
						<Markdown text={localized} />
					</FadeScroll>
					<div className="gui-onboarding-actions">
						<button className="gui-btn gui-btn-primary" type="button" onClick={requestClose}>
							{t("settings.gotIt")}
						</button>
					</div>
				</div>
			</div>
		);
	}

	const older = activeVersions.slice(1).filter(entry => entry.count > 0 || scope === "all");
	const currentTotal = current.count;
	const remaining = Math.max(0, currentTotal - current.highlights.length);
	const scopeOptions = [
		{ value: "current" as const, label: t("announcement.scopeCurrent") },
		{ value: "all" as const, label: t("announcement.scopeAll") },
	];

	return (
		<div
			className={`gui-onboarding-backdrop${enteredCls ? " gui-onboarding-backdrop--entered" : ""}${closing ? " gui-onboarding-backdrop--closing" : ""}`}
			{...backdropDismiss}
		>
			<div
				ref={cardRef}
				tabIndex={-1}
				role="dialog"
				aria-modal="true"
				aria-label={t("settings.whatSNew")}
				className={`gui-onboarding-card gui-liquid-glass gui-announcement-card${closing ? " gui-onboarding-card--closing" : ""}`}
			>
				<div className="gui-onboarding-topbar">
					<div className="gui-onboarding-badge">
						<Sparkles size={14} aria-hidden />
						{t("settings.whatSNew")}
					</div>
					{hasOtherSurfaceEntries && (
						<div className="gui-announcement-scope">
							<Segmented
								options={scopeOptions}
								value={scope}
								onChange={next => setScope(next === "all" ? "all" : "current")}
								ariaLabel={t("settings.whatSNew")}
							/>
						</div>
					)}
					<button
						className="gui-onboarding-close"
						type="button"
						onClick={requestClose}
						aria-label={t("settings.close")}
					>
						<X size={16} aria-hidden />
					</button>
				</div>
				<div className="gui-announcement-title gui-announcement-title--structured">
					{!reducedMotion && (
						<CompanionArt
							mood="rest"
							state="celebrate"
							art={pet}
							size={44}
							accessory={decor.accessory}
							gloss={decor.gloss}
							body={decor.body}
							bead={decor.bead}
							beadSize={decor.beadSize}
						/>
					)}
					<div className="gui-announcement-highlight-body">
						<div className="gui-announcement-heading">
							{t("announcement.announcementUpdatedtoversionwithversion", { version: current.version })}
						</div>
						<div className="gui-announcement-meta">
							{current.date && <span className="gui-announcement-date">{current.date}</span>}
							{scope === "current" && hasOtherSurfaceEntries && (
								<span className="gui-announcement-date">
									{t("announcement.otherSurfaceCount", { count: otherSurfaceCount })}
								</span>
							)}
							{latest && (
								<span className="gui-announcement-latest">
									{t("settings.discoverNewVersion")} v{latest}
								</span>
							)}
						</div>
					</div>
				</div>
				<FadeScroll className="gui-announcement-body">
					{scope === "current" && current.count === 0 && hasOtherSurfaceEntries ? (
						<div className="gui-announcement-empty">{t("announcement.noChangesForSurface")}</div>
					) : (
						current.highlights.map(highlight => <HighlightCard key={highlight.title} highlight={highlight} />)
					)}
					{remaining > 0 && (
						<button
							type="button"
							className="gui-announcement-fold-btn"
							onClick={() => {
								// Mount the (large) full log on first expand only —
								// boot shouldn't pay its render cost until asked.
								setFullLogMounted(true);
								setShowFullLog(v => !v);
							}}
							aria-expanded={showFullLog}
						>
							<MorphIcon
								icon={showFullLog ? ChevronDownIconData : ChevronRightIconData}
								size={13}
								spring="snappy"
								reducedMotion="user"
								aria-hidden
							/>
							{t("announcement.announcementMorefixeswithcount", { count: remaining })}
						</button>
					)}
					{fullLogMounted && (
						<Reveal open={showFullLog}>
							<Markdown text={stripLeadingVersionHeading(current.markdown)} />
						</Reveal>
					)}
					{older.length > 0 && (
						<div>
							<div className="gui-announcement-date gui-announcement-older-label">
								{t("announcement.announcementOlderreleases")}
							</div>
							{older.map(entry => (
								<OlderVersionRow
									key={entry.version}
									entry={entry}
									expanded={expandedVersions.has(entry.version)}
									onToggle={() => toggleVersion(entry.version)}
								/>
							))}
						</div>
					)}
				</FadeScroll>
				<div className="gui-onboarding-actions">
					<button className="gui-btn" type="button" onClick={() => void openExternalUrl(FULL_CHANGELOG_URL)}>
						<ExternalLink size={14} aria-hidden />
						{t("announcement.announcementViewfullchangelog")}
					</button>
					<button className="gui-btn gui-btn-primary" type="button" onClick={requestClose}>
						{t("settings.gotIt")}
					</button>
				</div>
			</div>
		</div>
	);
}
