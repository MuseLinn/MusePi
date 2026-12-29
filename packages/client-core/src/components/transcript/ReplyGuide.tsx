/**
 * Reply reading guide (#W343): the floating capsule over a long assistant
 * reply — back-to-start arrow + current-section dropdown (the reply's own
 * heading outline). Ported semantics from DS Bot's `reading.js` ReplyGuide:
 * headings are the reply markdown's h1–h4 (outside blockquote/table/details),
 * the capsule appears only while the reply fills most of the reading band,
 * and the current section tracks the scroll position. With fewer than two
 * headings the capsule degrades to a single "back to start" pill.
 */

import { observeResize } from "@musepi/client-ui-primitives/src/client/shared-resize";
import { ArrowUp, ChevronDown } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/index.js";

const PAD = 12;
const TOP_FADE_CLEARANCE = 56;
const PILL_H = 28;
const MAX_W = 360;
const CURRENT_BONUS = 24;
const HIDE_SLACK = 96;
const FILL_RATIO = 0.75;
const HEADING_SELECTOR = "h1, h2, h3, h4";

/** Headings that count as outline entries: real section titles of the reply,
 *  not headings quoted inside blockquotes/tables/collapsed details. */
export function headingsIn(box: HTMLElement): HTMLElement[] {
	return Array.from(box.querySelectorAll<HTMLElement>(HEADING_SELECTOR)).filter(
		heading => !heading.closest("blockquote, table, details") && heading.textContent.trim() !== "",
	);
}

export interface OutlineEntry {
	text: string;
	/** 0 = shallowest present level; capped at 2. */
	depth: number;
}

/** ≥2 headings make an outline; a lone heading navigates no better than the
 *  back-to-start pill, so it does not. */
export function outlineOf(headings: HTMLElement[]): OutlineEntry[] {
	if (headings.length < 2) return [];
	const levels = headings.map(heading => Number(heading.tagName.slice(1)));
	const min = Math.min(...levels);
	return headings.map((heading, index) => ({
		text: (heading.textContent ?? "").trim().replace(/\s+/g, " "),
		depth: Math.min(levels[index] - min, 2),
	}));
}

/** Last heading whose top has crossed the reading threshold (-1 = none yet). */
export function sectionAt(tops: number[], threshold: number): number {
	let current = -1;
	for (let index = 0; index < tops.length && tops[index] <= threshold; index++) current = index;
	return current;
}

interface Band {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

const BAND_HEAD_SELECTOR = ".gui-island, .gui-header, .sh-header, .gui-chat-head, .gui-side-session-head";

// Coalesced frame cache: when N ReplyGuide mounts measure in the same rAF,
// they share one chrome/band query instead of thrashing getBoundingClientRect
// N times across identical header elements. Cleared at the end of the flush.
let frameBandCache: Map<HTMLElement, Band> | null = null;
const pendingBandMeasures = new Set<() => void>();
let bandFlushRaf = 0;

function flushBandMeasures(): void {
	bandFlushRaf = 0;
	frameBandCache = new Map();
	const batch = [...pendingBandMeasures];
	pendingBandMeasures.clear();
	try {
		for (const fn of batch) fn();
	} finally {
		frameBandCache = null;
	}
}

function scheduleBandMeasure(fn: () => void): () => void {
	pendingBandMeasures.add(fn);
	if (bandFlushRaf === 0) {
		bandFlushRaf = requestAnimationFrame(flushBandMeasures);
	}
	return () => {
		pendingBandMeasures.delete(fn);
		if (pendingBandMeasures.size === 0 && bandFlushRaf !== 0) {
			cancelAnimationFrame(bandFlushRaf);
			bandFlushRaf = 0;
		}
	};
}

/** The readable viewport band inside the scroller: below any floating head
 *  element (chat island/header/head) and clear of the transcript's top fade
 *  gradient so the capsule is never washed out by the top edge mask. */
export function readingBand(scroller: HTMLElement): Band {
	const cached = frameBandCache?.get(scroller);
	if (cached) return cached;
	const rect = scroller.getBoundingClientRect();
	let top = rect.top;
	for (const el of document.querySelectorAll<HTMLElement>(BAND_HEAD_SELECTOR)) {
		const head = el.getBoundingClientRect();
		if (
			head.height > 0 &&
			head.left < rect.right &&
			head.right > rect.left &&
			head.bottom > rect.top &&
			head.bottom < rect.bottom
		) {
			top = Math.max(top, head.bottom);
		}
	}
	const wrap = scroller.closest<HTMLElement>(".gui-transcript-wrap");
	const topFade = wrap?.querySelector<HTMLElement>(".gui-chat-fade--top");
	if (topFade) {
		const fadeHeight = Math.max(topFade.getBoundingClientRect().height, TOP_FADE_CLEARANCE);
		top = Math.max(top, rect.top + fadeHeight);
	}
	const band = { top: top + PAD, bottom: rect.bottom, left: rect.left, right: rect.right };
	frameBandCache?.set(scroller, band);
	return band;
}

const MIN_SCOPED_BAND_H = 150;

/** Portal container for the reading guide: inside a split pane card or side
 *  session frame, stay strictly inside that pane so `position: absolute` clips
 *  cleanly and never leaks over sibling panes during split layout changes. */
function resolveReplyGuideHost(scroller: HTMLElement): { target: HTMLElement; scoped: boolean } | null {
	if (typeof document === "undefined") return null;
	const splitCard = scroller.closest<HTMLElement>(".gui-split-pane-card");
	if (splitCard) return { target: splitCard, scoped: true };
	const sideFrame = scroller.closest<HTMLElement>(".gui-side-session-frame");
	if (sideFrame) return { target: sideFrame, scoped: true };
	if (scroller.closest(".gui-transcript-wrap")) return { target: document.body, scoped: false };
	return { target: scroller.parentElement ?? document.body, scoped: false };
}

interface Place {
	top: number;
	left: number;
	maxWidth: number;
}

function hasEnoughToGuide(box: HTMLElement, boxRect: DOMRect, band: Band, scoped = false): boolean {
	const bandH = band.bottom - band.top;
	if (bandH <= 0 || (scoped && bandH < MIN_SCOPED_BAND_H)) return false;
	if (boxRect.height > bandH * FILL_RATIO) return true;
	return headingsIn(box).length >= 2 && boxRect.height > bandH * 0.45;
}

function pillPlace(box: HTMLElement, boxRect: DOMRect, band: Band, scoped = false): Place | null {
	if (!hasEnoughToGuide(box, boxRect, band, scoped)) return null;
	if (boxRect.bottom < band.top + PILL_H + HIDE_SLACK) return null;
	const left = Math.max(boxRect.left, band.left + PAD);
	const maxWidth = Math.max(120, Math.min(MAX_W, Math.floor(band.right - left - PAD)));
	return { top: band.top, left, maxWidth };
}

function scrollByDelta(scroller: HTMLElement, delta: number): void {
	const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
	scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + delta), behavior: reduced ? "auto" : "smooth" });
}

export function ReplyGuide({
	boxRef,
	active = true,
}: {
	boxRef: RefObject<HTMLElement | null>;
	/** False while the reply streams (its outline is still being written). */
	active?: boolean;
}): ReactNode {
	const [scroller, setScroller] = useState<HTMLElement | null>(null);
	const [visible, setVisible] = useState(false);
	const [place, setPlace] = useState<Place | null>(null);
	const [outline, setOutline] = useState<OutlineEntry[]>([]);
	const [current, setCurrent] = useState(-1);
	const [open, setOpen] = useState(false);
	const pillRef = useRef<HTMLDivElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);
	const sectionBtnRef = useRef<HTMLButtonElement | null>(null);
	const headingsRef = useRef<HTMLElement[]>([]);

	// Locate the scroll container + decide visibility (reply fills the band).
	useEffect(() => {
		const box = boxRef.current;
		if (!active || !box) {
			setVisible(false);
			setScroller(null);
			return;
		}
		const found =
			box.closest<HTMLElement>(".gui-transcript") ??
			((): HTMLElement | null => {
				let node: HTMLElement | null = box;
				while (node && node !== document.body) {
					const style = getComputedStyle(node);
					if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
					node = node.parentElement;
				}
				return null;
			})();
		setScroller(found);
		if (!found) {
			setVisible(false);
			return;
		}
		const measure = (): void => {
			const host = resolveReplyGuideHost(found);
			setVisible(hasEnoughToGuide(box, box.getBoundingClientRect(), readingBand(found), host?.scoped ?? false));
		};
		let cancelScheduled: (() => void) | null = null;
		const schedule = (): void => {
			cancelScheduled?.();
			cancelScheduled = scheduleBandMeasure(measure);
		};
		schedule();
		const observer =
			typeof IntersectionObserver === "function" ? new IntersectionObserver(schedule, { root: found }) : null;
		observer?.observe(box);
		const unobserveFound = observeResize(found, schedule);
		const unobserveBox = observeResize(box, schedule);
		found.addEventListener("scroll", schedule, { passive: true });
		window.addEventListener("resize", schedule, { passive: true });
		return () => {
			cancelScheduled?.();
			observer?.disconnect();
			unobserveFound();
			unobserveBox();
			found.removeEventListener("scroll", schedule);
			window.removeEventListener("resize", schedule);
		};
	}, [active, boxRef]);

	// Scroll-synced placement + outline + current section.
	useEffect(() => {
		const box = boxRef.current;
		if (!visible || !scroller || !box) {
			setPlace(null);
			setOutline([]);
			return;
		}
		let raf = 0;
		const sync = (): void => {
			const host = resolveReplyGuideHost(scroller);
			const scoped = host?.scoped ?? false;
			const band = readingBand(scroller);
			const rawPlace = pillPlace(box, box.getBoundingClientRect(), band, scoped);
			const hostRect = rawPlace && scoped && host ? host.target.getBoundingClientRect() : null;
			const nextPlace =
				rawPlace && hostRect
					? {
							top: rawPlace.top - hostRect.top,
							left: rawPlace.left - hostRect.left,
							maxWidth: rawPlace.maxWidth,
						}
					: rawPlace;
			const headings = headingsIn(box);
			headingsRef.current = headings;
			const nextOutline = outlineOf(headings);
			setPlace(prev =>
				prev &&
				prev.top === nextPlace?.top &&
				prev.left === nextPlace?.left &&
				prev.maxWidth === nextPlace?.maxWidth
					? prev
					: nextPlace,
			);
			setOutline(prev =>
				prev.length === nextOutline.length &&
				prev.every((entry, i) => entry.text === nextOutline[i].text && entry.depth === nextOutline[i].depth)
					? prev
					: nextOutline,
			);
			if (rawPlace) {
				const nextCurrent = sectionAt(
					headings.map(heading => heading.getBoundingClientRect().top),
					rawPlace.top + PILL_H + CURRENT_BONUS,
				);
				setCurrent(prev => (prev === nextCurrent ? prev : nextCurrent));
			}
		};
		const schedule = (): void => {
			if (raf === 0) {
				raf = requestAnimationFrame(() => {
					raf = 0;
					sync();
				});
			}
		};
		sync();
		scroller.addEventListener("scroll", schedule, { passive: true });
		window.addEventListener("resize", schedule, { passive: true });
		const unobserveScroller = observeResize(scroller, schedule);
		const unobserveBox = observeResize(box, schedule);
		const mutation = typeof MutationObserver === "function" ? new MutationObserver(schedule) : null;
		mutation?.observe(box, { childList: true, subtree: true, characterData: true });
		return () => {
			cancelAnimationFrame(raf);
			scroller.removeEventListener("scroll", schedule);
			window.removeEventListener("resize", schedule);
			unobserveScroller();
			unobserveBox();
			mutation?.disconnect();
		};
	}, [visible, scroller, boxRef]);

	// Menu dismissal: outside press closes; Escape closes and refocuses.
	useEffect(() => {
		if (!open) return;
		const onPress = (event: Event): void => {
			const target = event.target as Node;
			if (menuRef.current?.contains(target) || pillRef.current?.contains(target)) return;
			setOpen(false);
		};
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.stopPropagation();
				setOpen(false);
				sectionBtnRef.current?.focus();
			}
		};
		window.addEventListener("mousedown", onPress, true);
		window.addEventListener("touchstart", onPress, true);
		window.addEventListener("keydown", onKey, true);
		return () => {
			window.removeEventListener("mousedown", onPress, true);
			window.removeEventListener("touchstart", onPress, true);
			window.removeEventListener("keydown", onKey, true);
		};
	}, [open]);

	useLayoutEffect(() => {
		if (!open) return;
		(
			menuRef.current?.querySelector<HTMLElement>('[aria-current="true"]') ??
			menuRef.current?.querySelector<HTMLElement>("button")
		)?.focus();
	}, [open]);

	useEffect(() => {
		if (!visible || !scroller || !place) return;
		const prev = Number(scroller.dataset.replyGuideCount ?? "0");
		scroller.dataset.replyGuideCount = String(prev + 1);
		scroller.dataset.replyGuideActive = "true";
		return () => {
			const next = Math.max(0, Number(scroller.dataset.replyGuideCount ?? "1") - 1);
			if (next === 0) {
				delete scroller.dataset.replyGuideCount;
				delete scroller.dataset.replyGuideActive;
			} else {
				scroller.dataset.replyGuideCount = String(next);
			}
		};
	}, [visible, scroller, place]);

	if (!visible || !scroller || !place) return null;

	const host = resolveReplyGuideHost(scroller);
	const portalTarget = host?.target ?? null;
	const isScoped = host?.scoped ?? false;
	const anchorTopViewport =
		isScoped && portalTarget ? portalTarget.getBoundingClientRect().top + place.top : place.top;

	const goToStart = (): void => {
		setOpen(false);
		const box = boxRef.current;
		if (!box) return;
		scrollByDelta(scroller, box.getBoundingClientRect().top - readingBand(scroller).top + PAD);
	};
	const goToSection = (index: number): void => {
		setOpen(false);
		const heading = headingsRef.current[index] ?? headingsIn(boxRef.current ?? document.createElement("div"))[index];
		if (!heading) return;
		scrollByDelta(scroller, heading.getBoundingClientRect().top - anchorTopViewport - PILL_H - PAD);
	};
	const currentLabel = outline[current]?.text ?? t("transcript.replyGuideContents");

	const pill = (
		<div
			ref={pillRef}
			className={`gui-reply-guide gui-liquid-glass gui-pane-regular${isScoped ? " gui-reply-guide--scoped" : ""}`}
			data-reply-guide=""
			style={{ top: place.top, left: place.left, maxWidth: place.maxWidth }}
		>
			{outline.length === 0 ? (
				<button type="button" className="gui-reply-guide-start" onClick={goToStart}>
					<ArrowUp size={13} aria-hidden="true" />
					<span>{t("transcript.replyGuideStart")}</span>
				</button>
			) : (
				<>
					<button
						type="button"
						className="gui-reply-guide-up"
						aria-label={t("transcript.replyGuideStartTitle")}
						title={t("transcript.replyGuideStartTitle")}
						onClick={goToStart}
					>
						<ArrowUp size={13} aria-hidden="true" />
					</button>
					<button
						type="button"
						ref={sectionBtnRef}
						className="gui-reply-guide-section"
						aria-haspopup="menu"
						aria-expanded={open}
						aria-label={t("transcript.replyGuideSections", { section: currentLabel })}
						title={currentLabel}
						onClick={() => setOpen(value => !value)}
						onKeyDown={event => {
							if (event.key === "ArrowDown" && !open) {
								event.preventDefault();
								setOpen(true);
							}
						}}
					>
						<span className="gui-reply-guide-label">{currentLabel}</span>
						<ChevronDown size={13} aria-hidden="true" />
					</button>
				</>
			)}
			{open && outline.length > 0 ? (
				<div
					ref={menuRef}
					className="gui-reply-guide-menu gui-liquid-glass gui-pane-thick"
					role="menu"
					aria-label={t("transcript.replyGuideMenu")}
				>
					{outline.map((entry, index) => (
						<button
							key={`${index}-${entry.text}`}
							type="button"
							role="menuitem"
							data-depth={entry.depth || undefined}
							aria-current={index === current ? true : undefined}
							onClick={() => goToSection(index)}
						>
							<span className="gui-context-menu-label">{entry.text}</span>
						</button>
					))}
				</div>
			) : null}
		</div>
	);

	return portalTarget ? createPortal(pill, portalTarget) : pill;
}
