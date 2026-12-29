/**
 * Single-step non-blocking contextual live spotlight cue.
 *
 * Designed as the Lifecycle Chain bridge between the first-launch primer,
 * the left-rail `GettingStartedCapsule` checklist, and real product actions:
 * - Never traps the user inside a dark multi-step modal wall.
 * - Uses an SVG `<mask>` cutout with `pointer-events: none` so typing,
 *   clicking, and pressing Enter hit the real UI underneath directly.
 * - Auto-completes with a restrained `playSpark` burst when the user performs
 *   the requested gesture (e.g. sends their first message), or clears
 *   immediately on Escape / skip.
 */

import { motionDisabled, playSpark, t } from "@musepi/client-core";
import {
	ONBOARDING_SPOTLIGHT_EVENT,
	ONBOARDING_TOUR_EVENT,
	type OnboardingSpotlightDetail,
} from "@musepi/client-core/src/lib/onboarding";
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

const FIRST_SEND_SELECTOR = ".gui-composer-shell, .gui-composer-wrap";
const CUTOUT_PAD_PX = 6;
const VIEWPORT_MARGIN_PX = 12;
const CARD_GAP_PX = 12;
const CARD_EST_WIDTH_PX = 296;
const CARD_EST_HEIGHT_PX = 112;
const RESOLVE_RETRY_MAX_MS = 1200;
const FIRST_RUN_HANDOFF_DELAY_MS = 240;

interface AnchorRect {
	left: number;
	top: number;
	width: number;
	height: number;
	radius: number;
}

function findVisibleAnchor(selectorList: string): HTMLElement | null {
	if (typeof document === "undefined") return null;
	const parts = selectorList
		.split(",")
		.map(s => s.trim())
		.filter(Boolean);
	for (const selector of parts) {
		try {
			const nodes = document.querySelectorAll<HTMLElement>(selector);
			for (const node of nodes) {
				const rect = node.getBoundingClientRect();
				if (rect.width > 1 && rect.height > 1) return node;
			}
		} catch {
			// ignore invalid selector fragments
		}
	}
	return null;
}

function readAnchorRect(el: HTMLElement): AnchorRect {
	const r = el.getBoundingClientRect();
	const rawRadius = Number.parseFloat(getComputedStyle(el).borderRadius);
	const radius = Number.isFinite(rawRadius) ? Math.min(28, Math.max(8, rawRadius + 4)) : 14;
	return {
		left: Math.max(0, r.left - CUTOUT_PAD_PX),
		top: Math.max(0, r.top - CUTOUT_PAD_PX),
		width: r.width + CUTOUT_PAD_PX * 2,
		height: r.height + CUTOUT_PAD_PX * 2,
		radius,
	};
}

function computeCardPosition(rect: AnchorRect): { left: number; top: number } {
	const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
	const vh = typeof window !== "undefined" ? window.innerHeight : 720;
	const cardW = Math.min(CARD_EST_WIDTH_PX, Math.max(200, vw - VIEWPORT_MARGIN_PX * 2));
	const centeredLeft = rect.left + rect.width / 2 - cardW / 2;
	const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(vw - cardW - VIEWPORT_MARGIN_PX, centeredLeft));

	const aboveTop = rect.top - CARD_EST_HEIGHT_PX - CARD_GAP_PX;
	const belowTop = rect.top + rect.height + CARD_GAP_PX;
	if (aboveTop >= VIEWPORT_MARGIN_PX) {
		return { left, top: aboveTop };
	}
	if (belowTop + CARD_EST_HEIGHT_PX <= vh - VIEWPORT_MARGIN_PX) {
		return { left, top: belowTop };
	}
	return {
		left,
		top: Math.max(VIEWPORT_MARGIN_PX, Math.min(vh - CARD_EST_HEIGHT_PX - VIEWPORT_MARGIN_PX, belowTop)),
	};
}

export function OnboardingSpotlight(): ReactNode {
	const maskId = useId();
	const [tourSteps, setTourSteps] = useState<readonly OnboardingSpotlightDetail[]>([]);
	const [tourIndex, setTourIndex] = useState(0);
	const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
	const [rect, setRect] = useState<AnchorRect | null>(null);
	const cue = tourSteps[tourIndex] ?? null;
	const anchorRef = useRef<HTMLElement | null>(null);
	const cueRef = useRef<OnboardingSpotlightDetail | null>(null);
	const handoffTimerRef = useRef<number | null>(null);
	const autoHideTimerRef = useRef<number | null>(null);

	useLayoutEffect(() => {
		anchorRef.current = anchorEl;
		cueRef.current = cue;
	});

	const clearCue = useCallback((celebrate = false): void => {
		const activeAnchor = anchorRef.current;
		const activeCue = cueRef.current;
		if (autoHideTimerRef.current !== null) {
			window.clearTimeout(autoHideTimerRef.current);
			autoHideTimerRef.current = null;
		}
		if (celebrate && activeCue?.celebrate && activeAnchor && !motionDisabled()) {
			playSpark(activeAnchor, { durationMs: 420, zIndex: 1290 });
		}
		setTourSteps([]);
		setTourIndex(0);
		setAnchorEl(null);
		setRect(null);
	}, []);

	const advanceTour = useCallback((): void => {
		if (tourIndex + 1 < tourSteps.length) {
			setTourIndex(tourIndex + 1);
		} else {
			clearCue(true);
		}
	}, [tourIndex, tourSteps.length, clearCue]);

	// Listen for explicit contextual cues, multi-step tours, and first-run hand-off.
	useEffect(() => {
		const onCue = (event: Event): void => {
			const detail = (event as CustomEvent<OnboardingSpotlightDetail>).detail;
			if (!detail?.selector || !detail.title) return;
			if (autoHideTimerRef.current !== null) {
				window.clearTimeout(autoHideTimerRef.current);
				autoHideTimerRef.current = null;
			}
			setTourSteps([detail]);
			setTourIndex(0);
		};

		const onTour = (event: Event): void => {
			const steps = (event as CustomEvent<readonly OnboardingSpotlightDetail[]>).detail;
			if (!Array.isArray(steps) || steps.length === 0) return;
			if (autoHideTimerRef.current !== null) {
				window.clearTimeout(autoHideTimerRef.current);
				autoHideTimerRef.current = null;
			}
			setTourSteps(steps.filter(s => Boolean(s?.selector && s.title)));
			setTourIndex(0);
		};

		const onOnboardingFinished = (event: Event): void => {
			const firstRun = (event as CustomEvent<{ firstRun?: boolean }>).detail?.firstRun === true;
			if (!firstRun) return;
			if (handoffTimerRef.current !== null) window.clearTimeout(handoffTimerRef.current);
			handoffTimerRef.current = window.setTimeout(() => {
				handoffTimerRef.current = null;
				setTourSteps([
					{
						selector: FIRST_SEND_SELECTOR,
						title: t("settings.onboardingCueFirstSendTitle"),
						body: t("settings.onboardingCueFirstSendBody"),
						autoDismissOn: "send",
						celebrate: true,
					},
				]);
				setTourIndex(0);
			}, FIRST_RUN_HANDOFF_DELAY_MS);
		};

		window.addEventListener(ONBOARDING_SPOTLIGHT_EVENT, onCue);
		window.addEventListener(ONBOARDING_TOUR_EVENT, onTour);
		window.addEventListener("musepi-onboarding-finished", onOnboardingFinished);
		return () => {
			window.removeEventListener(ONBOARDING_SPOTLIGHT_EVENT, onCue);
			window.removeEventListener(ONBOARDING_TOUR_EVENT, onTour);
			window.removeEventListener("musepi-onboarding-finished", onOnboardingFinished);
			if (handoffTimerRef.current !== null) window.clearTimeout(handoffTimerRef.current);
			if (autoHideTimerRef.current !== null) window.clearTimeout(autoHideTimerRef.current);
		};
	}, []);

	// Resolve live anchor element (retrying briefly while panels/dialogs mount).
	useEffect(() => {
		if (!cue) {
			setAnchorEl(null);
			setRect(null);
			return;
		}
		let cancelled = false;
		const startedAt = Date.now();
		let retryTimer: number | null = null;

		const resolve = (): void => {
			if (cancelled) return;
			const found = findVisibleAnchor(cue.selector);
			if (found) {
				setAnchorEl(found);
				setRect(readAnchorRect(found));
				if (cue.autoHideMs && cue.autoHideMs > 0) {
					autoHideTimerRef.current = window.setTimeout(() => clearCue(false), cue.autoHideMs);
				}
				return;
			}
			if (Date.now() - startedAt < RESOLVE_RETRY_MAX_MS) {
				retryTimer = window.setTimeout(resolve, 60);
			} else {
				clearCue(false);
			}
		};

		resolve();
		return () => {
			cancelled = true;
			if (retryTimer !== null) window.clearTimeout(retryTimer);
			if (autoHideTimerRef.current !== null) {
				window.clearTimeout(autoHideTimerRef.current);
				autoHideTimerRef.current = null;
			}
		};
	}, [cue, clearCue]);

	// Keep cutout tracking the anchor rect across resize / scroll.
	useEffect(() => {
		if (!anchorEl) return;
		let raf = 0;
		const measure = (): void => {
			raf = 0;
			if (!anchorEl.isConnected) {
				clearCue(false);
				return;
			}
			setRect(readAnchorRect(anchorEl));
		};
		const schedule = (): void => {
			if (raf) return;
			raf =
				typeof requestAnimationFrame === "function"
					? requestAnimationFrame(measure)
					: window.setTimeout(measure, 16);
		};
		const ro = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
		ro?.observe(anchorEl);
		window.addEventListener("resize", schedule, { passive: true });
		window.addEventListener("scroll", schedule, { capture: true, passive: true });
		return () => {
			if (raf) {
				if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
				else window.clearTimeout(raf);
			}
			ro?.disconnect();
			window.removeEventListener("resize", schedule);
			window.removeEventListener("scroll", schedule, true);
		};
	}, [anchorEl, clearCue]);

	// Gesture-driven completion and Escape dismissal.
	useEffect(() => {
		if (!cue || !anchorEl) return;
		const mode = cue.autoDismissOn ?? "manual";

		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.stopPropagation();
				event.stopImmediatePropagation();
				clearCue(false);
				return;
			}
			if (mode !== "send" || event.key !== "Enter" || event.shiftKey || event.isComposing) return;
			const target = event.target as HTMLTextAreaElement | null;
			if (target?.tagName !== "TEXTAREA") return;
			if (!anchorEl.contains(target)) return;
			if (target.value.trim().length > 0) {
				clearCue(true);
			}
		};

		const onClick = (event: MouseEvent): void => {
			const target = event.target as HTMLElement | null;
			if (!target) return;
			if (mode === "send") {
				const sendBtn = target.closest<HTMLButtonElement>(".gui-composer-send");
				if (sendBtn && !sendBtn.disabled && !sendBtn.classList.contains("gui-composer-send--voice")) {
					clearCue(true);
				}
				return;
			}
			if (mode === "click" && anchorEl.contains(target)) {
				clearCue(true);
			}
		};

		document.addEventListener("keydown", onKeyDown, true);
		document.addEventListener("click", onClick, true);
		return () => {
			document.removeEventListener("keydown", onKeyDown, true);
			document.removeEventListener("click", onClick, true);
		};
	}, [cue, anchorEl, clearCue]);

	if (!cue || !rect) return null;

	const cardPos = computeCardPosition(rect);
	const isMultiStep = tourSteps.length > 1;
	const isLastStep = tourIndex + 1 >= tourSteps.length;
	const dismissLabel =
		isMultiStep || cue.autoDismissOn === "send" ? t("settings.onboardingCueSkip") : t("settings.onboardingCueGotIt");

	return (
		<div className="mp-spotlight-layer" data-onboarding-spotlight="true" role="status" aria-live="polite">
			<svg className="mp-spotlight-mask" aria-hidden="true">
				<defs>
					<mask id={maskId}>
						<rect x="0" y="0" width="100%" height="100%" fill="white" />
						<rect
							x={rect.left}
							y={rect.top}
							width={rect.width}
							height={rect.height}
							rx={rect.radius}
							fill="black"
						/>
					</mask>
				</defs>
				<rect x="0" y="0" width="100%" height="100%" fill="rgba(12, 14, 20, 0.2)" mask={`url(#${maskId})`} />
			</svg>
			<div
				className="mp-spotlight-ring"
				aria-hidden="true"
				style={{
					left: rect.left,
					top: rect.top,
					width: rect.width,
					height: rect.height,
					borderRadius: rect.radius,
				}}
			/>
			<div className="mp-spotlight-card" style={{ left: cardPos.left, top: cardPos.top }}>
				<div className="mp-spotlight-head">
					<div className="mp-spotlight-title">{cue.title}</div>
				</div>
				<p className="mp-spotlight-body">{cue.body}</p>
				<div className="mp-spotlight-foot">
					{isMultiStep && (
						<span className="mp-spotlight-step">
							{tourIndex + 1} / {tourSteps.length}
						</span>
					)}
					<div className="mp-spotlight-actions">
						<button type="button" className="mp-spotlight-dismiss" onClick={() => clearCue(false)}>
							{dismissLabel}
						</button>
						{isMultiStep && (
							<button type="button" className="mp-spotlight-next" onClick={advanceTour}>
								{isLastStep ? t("settings.onboardingCueDone") : t("settings.onboardingCueNext")}
							</button>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
