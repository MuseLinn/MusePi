import { oneTakeMotion } from "@musepi/client-motion/client";
import {
	Check,
	ChevronLeft,
	ChevronRight,
	Copy,
	Download,
	Minus,
	PanelRightOpen,
	Pencil,
	Plus,
	Sparkles,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/index.js";
import { markedImageOrigin, markImageOrigin, unmarkImageOrigin, veilImageOrigin } from "../lib/image-origin.js";
import { cancelImageSr, imageSrCapability, superResolveImage } from "../lib/image-sr.js";
import { isTopModal, useModalFocus } from "../lib/modal-focus";
import { useImageSideOpen } from "./image-actions-menu.js";
import {
	canOpenImageInTab,
	copyImageItem,
	downloadImageItem,
	type ImageActionItem,
	openImageItemInTab,
} from "./image-actions.js";
import { flyFrame, flyImageFrame, type ImageFlightInfo, type MorphRect, motionDisabled } from "./image-morph.js";
import "./image-lightbox.css";

/** Exit animation length — must match tr-img-lb-out in image-lightbox.css. */
const EXIT_MS = 150;

/**
 * Full-screen image preview lightbox — patterns absorbed from four
 * references: openchamber ImagePreviewDialog (gallery + wrap-around
 * navigation, backdrop mousedown close), proma ImageLightbox (four
 * arrow keys navigate), bitfun UserMessageItem (simple overlay), and
 * craft-agents ImagePreviewOverlay / useRichBlockInteractions (wheel
 * zoom anchored at the cursor, drag-to-pan when zoomed, double-click
 * and `0` reset, `+`/`-` zoom, scale readout).
 *
 * Esc / ✕ / backdrop-click closes (with a fade-out); ←↑→↓ wrap through
 * the gallery with a directional slide-in when there is more than one
 * image. Portals to document.body so windowed/masked scrollers
 * (transcript, composer) can never clip it. Host-agnostic: pure data
 * props, no PeerClient coupling — shared by the transcript message
 * images and the GUI composer attachment chips.
 */
export function ImageLightbox({
	items,
	index,
	onClose,
	onIndexChange,
	onAnnotate,
	onEdit,
	originRect = null,
	originEl,
	stageName,
}: {
	items: readonly ImageActionItem[];
	/** Currently shown item; null hides the lightbox (no portal). */
	index: number | null;
	onClose(): void;
	onIndexChange(index: number): void;
	/** Source thumbnail rect (the chip's getBoundingClientRect at open
	 *  time). M1.10 §3.3 一镜到底: present → the image flies from this rect
	 *  to the stage on open and back on close (backdrop fades independently
	 *  — it is not a shared element). Absent/null → the legacy fade. The
	 *  host re-measures at close time: a chip deleted or scrolled away
	 *  mid-preview yields null and the close degrades to the fade. */
	originRect?: MorphRect | null;
	/** The page element the shown image grew out of (the clicked thumbnail).
	 *  Marked hidden while the preview is open so the page behind the dim
	 *  never shows a duplicate (`lib/image-origin`); moving to another
	 *  gallery origin moves the mark. Unmarked at exit landing on the
	 *  WAAPI/fade paths; on the View Transition path (`stageName`) the
	 *  HOST unmarks in the close transition's `onFinished`, and in its
	 *  plain-update fallback. */
	originEl?: HTMLElement | null;
	/** View Transition name for the image stage (一镜到底). The host wraps the
	 *  open/close state update in `morphSurfaceFrom` / `morphSurfaceBack` with
	 *  the same name; the stage carries it so the browser pairs the thumbnail
	 *  and stage rectangles. Omitted → the WAAPI morph or the plain fade. */
	stageName?: string;
	/** Open-science FigureBlock parity: click-to-pin annotations with a
	 * note, delivered back to the host (forwarded to the agent / pasted
	 * into the composer). Optional — omit for plain preview. */
	onAnnotate?(annotations: { index: number; x: number; y: number; note: string }[]): void;
	/** Codex 编辑预览 parity: open the shown image in a drawing board.
	 * Optional — the edit button hides when absent. */
	onEdit?(src: string): void;
}): ReactNode {
	const open = index !== null && index >= 0 && index < items.length;
	const hasNav = items.length > 1;
	const openInSideFromCtx = useImageSideOpen();
	const dialogRef = useModalFocus<HTMLDivElement>(open);
	const stageNameRef = useRef(stageName);
	stageNameRef.current = stageName;
	const originElRef = useRef<HTMLElement | null>(null);
	originElRef.current = originEl ?? null;
	// Uniform-flight bookkeeping: the open animation (for mid-flight
	// reversal), the stage layout rect captured before it started, and
	// the shown src (for the landing veil).
	const openAnimRef = useRef<Animation | null>(null);
	const layoutRectRef = useRef<MorphRect | null>(null);
	const lastSrcRef = useRef<string | null>(null);
	// Opened by a shared-surface View Transition: the browser captures these
	// layers as their own named snapshots, so they must paint at full
	// strength with no entrance of their own (the DialogFrame `--static`
	// discipline) — otherwise the snapshot freezes their transparent first
	// frame and the live entrance replays when the marker class lifts.
	const vtOpenedRef = useRef(false);
	if (open && typeof document !== "undefined" && document.documentElement.classList.contains("gui-view-transition")) {
		vtOpenedRef.current = true;
	}
	if (!open) vtOpenedRef.current = false;

	// ── Annotations (open-science FigureBlock absorption) ────────────────
	const [annotateMode, setAnnotateMode] = useState(false);
	const [pins, setPins] = useState<{ index: number; x: number; y: number; note: string }[]>([]);
	const [editing, setEditing] = useState<number | null>(null);
	const [noteDraft, setNoteDraft] = useState("");
	const imgWrapRef = useRef<HTMLDivElement | null>(null);

	const startAnnotate = (): void => {
		setAnnotateMode(true);
		setPins([]);
		setEditing(null);
	};
	const cancelAnnotate = (): void => {
		setAnnotateMode(false);
		setPins([]);
		setEditing(null);
	};
	const finishAnnotate = (): void => {
		if (onAnnotate && pins.length > 0) onAnnotate(pins);
		setAnnotateMode(false);
		setPins([]);
		setEditing(null);
		onClose();
	};
	const addPinAt = (e: React.MouseEvent<HTMLDivElement>): void => {
		if (!annotateMode) return;
		const wrap = imgWrapRef.current;
		if (!wrap) return;
		const rect = wrap.getBoundingClientRect();
		const x = rect.width ? ((e.clientX - rect.left) / rect.width) * 100 : 0;
		const y = rect.height ? ((e.clientY - rect.top) / rect.height) * 100 : 0;
		const pin = {
			index: pins.length + 1,
			x: Math.min(100, Math.max(0, x)),
			y: Math.min(100, Math.max(0, y)),
			note: "",
		};
		setPins(prev => [...prev, pin]);
		setEditing(pin.index);
		setNoteDraft("");
	};
	const commitPinNote = (): void => {
		if (editing === null) return;
		setPins(prev => prev.map(p => (p.index === editing ? { ...p, note: noteDraft.trim() } : p)));
		setEditing(null);
		setNoteDraft("");
	};

	// ── Zoom / pan (craft-agents useRichBlockInteractions, simplified) ──
	const ZOOM_STEP = 1.25;
	const MAX_SCALE = 4;
	const [view, setView] = useState({ scale: 1, tx: 0, ty: 0 });
	const viewRef = useRef(view);
	const setViewBoth = (v: { scale: number; tx: number; ty: number }): void => {
		viewRef.current = v;
		setView(v);
	};
	const [dragging, setDragging] = useState(false);
	const dragRef = useRef<{ sx: number; sy: number; tx: number; ty: number } | null>(null);
	const stageRef = useRef<HTMLDivElement | null>(null);
	const imgRef = useRef<HTMLImageElement | null>(null);

	// Clamp pan so the scaled image can't leave the stage entirely.
	const clampPan = (tx: number, ty: number, scale: number): { tx: number; ty: number } => {
		const img = imgRef.current;
		const stage = stageRef.current;
		if (!img || !stage) return { tx, ty };
		const maxX = Math.max(0, (img.offsetWidth * scale - stage.clientWidth) / 2);
		const maxY = Math.max(0, (img.offsetHeight * scale - stage.clientHeight) / 2);
		return { tx: Math.min(maxX, Math.max(-maxX, tx)), ty: Math.min(maxY, Math.max(-maxY, ty)) };
	};
	const resetView = (): void => setViewBoth({ scale: 1, tx: 0, ty: 0 });
	/** Button zoom anchors at the stage center (wheel zoom anchors at cursor). */
	const zoomCentered = (factor: number): void => {
		const stage = stageRef.current;
		if (!stage) {
			zoomBy(factor);
			return;
		}
		const r = stage.getBoundingClientRect();
		zoomBy(factor, r.left + r.width / 2, r.top + r.height / 2);
	};
	const zoomBy = (factor: number, cx?: number, cy?: number): void => {
		const { scale, tx, ty } = viewRef.current;
		const next = Math.min(MAX_SCALE, Math.max(1, scale * factor));
		if (next === scale) return;
		const stage = stageRef.current;
		let nx = tx;
		let ny = ty;
		if (stage && cx !== undefined && cy !== undefined) {
			// Anchor: keep the point under the cursor fixed.
			const r = stage.getBoundingClientRect();
			const px = cx - r.left - r.width / 2;
			const py = cy - r.top - r.height / 2;
			const k = next / scale;
			nx = px - (px - tx) * k;
			ny = py - (py - ty) * k;
		}
		setViewBoth({ scale: next, ...clampPan(nx, ny, next) });
	};

	// ── Exit animation: hold the last content while the overlay plays
	// tr-img-lb-out (EXIT_MS), then drop it. Reopening cancels. When the
	// open morph played, the exit instead flies the frame back into the
	// source chip (the one-take token, see below). ──
	const lastOpenRef = useRef<{ items: readonly { src: string; alt?: string }[]; index: number } | null>(null);
	const exitTimerRef = useRef<Timer | undefined>(undefined);
	// State flip to force the final render once the exit timer drops the
	// held content (mutating the ref alone would leave the overlay stuck).
	const [exited, setExited] = useState(false);
	// Morph machinery: the flying frame element, whether the open flight
	// actually played (drives the reverse flight), the close animation
	// itself (cancelled on reopen — its fill:forwards would otherwise pin
	// the landed transform), and the render flag for the morph-close class.
	const frameRef = useRef<HTMLDivElement | null>(null);
	const morphLiveRef = useRef(false);
	const closeAnimRef = useRef<Animation | null>(null);
	const [morphClosing, setMorphClosing] = useState(false);
	// ── Uniform flight info: stage/origin fits and radii read live, so
	// the WAAPI flight scales uniformly between the two *content* boxes
	// (cover thumbs included) instead of stretching. Any missing piece
	// (no origin element, undecoded image, fill fit) → null → legacy
	// `flyFrame` fallback. ──
	const rectOf = (r: DOMRect): MorphRect => ({ left: r.left, top: r.top, width: r.width, height: r.height });
	const fitOf = (imgEl: HTMLImageElement): { fit: string; radius: number } => {
		const cs = getComputedStyle(imgEl);
		return { fit: cs.objectFit, radius: parseFloat(cs.borderTopLeftRadius) || 0 };
	};
	const originImage = (): HTMLImageElement | null => {
		const el = originElRef.current;
		if (!el) return null;
		return el instanceof HTMLImageElement ? el : el.querySelector<HTMLImageElement>("img");
	};
	const flightInfo = (
		fromFit: string,
		fromRadius: number,
		toFit: string,
		toRadius: number,
	): ImageFlightInfo | null => {
		const img = imgRef.current;
		if (!img || !(img.naturalWidth > 0) || !(img.naturalHeight > 0)) return null;
		return {
			natural: { width: img.naturalWidth, height: img.naturalHeight },
			layoutFit: fitOf(img).fit,
			fromFit,
			fromRadius,
			toFit,
			toRadius,
		};
	};
	/** Landing restore: veil copy over the origin, then unmark beneath it. */
	const restoreOrigin = (): void => {
		const marked = markedImageOrigin();
		if (marked && lastSrcRef.current) veilImageOrigin(marked, lastSrcRef.current);
		unmarkImageOrigin();
	};
	useEffect(() => {
		if (open) {
			lastOpenRef.current = { items, index: index as number };
			clearTimeout(exitTimerRef.current);
			exitTimerRef.current = undefined;
			setExited(false);
			setMorphClosing(false);
			return;
		}
		if (!lastOpenRef.current) return;
		if (stageName) {
			// A View Transition drives this close: the browser already holds the
			// old snapshot, so the lightbox must leave the DOM inside the same
			// update — holding the frame for an exit animation would keep the
			// old page in the new snapshot and the morph would never pair.
			lastOpenRef.current = null;
			setExited(true);
			return;
		}
		// Close flight (M1.10 §3.3): when the open morph played, fly the
		// frame back into the source chip's rect before unmounting. The host
		// re-measures the chip at close time, so a chip deleted/scrolled away
		// mid-preview yields a null originRect and we fall back to the fade.
		const origin = originRect;
		if (morphLiveRef.current && origin != null && !motionDisabled()) {
			const motion = oneTakeMotion();
			setMorphClosing(true);
			const raf = requestAnimationFrame(() => {
				const img = imgRef.current;
				const frame = frameRef.current;
				if (!img || !frame) return;
				// Capture the visual rect BEFORE cancelling a still-running
				// open flight: a mid-flight close turns around from where
				// the picture currently is, not from the stage layout.
				const visual = rectOf(img.getBoundingClientRect());
				const midFlight = openAnimRef.current?.playState === "running";
				openAnimRef.current?.cancel();
				openAnimRef.current = null;
				const layout = layoutRectRef.current ?? visual;
				const fromBox = midFlight ? visual : layout;
				const originImg = originImage();
				const stageFit = fitOf(img);
				const info = originImg
					? flightInfo(stageFit.fit, stageFit.radius, fitOf(originImg).fit, fitOf(originImg).radius)
					: null;
				const uniform = info ? flyImageFrame(frame, layout, fromBox, origin, info, { fill: "forwards" }) : null;
				// fill:forwards pins the landed transform during the hold;
				// the animation is cancelled on reopen (open-morph effect).
				closeAnimRef.current = uniform ?? flyFrame(frame, origin, visual, { reverse: true, fill: "forwards" });
			});
			exitTimerRef.current = setTimeout(() => {
				lastOpenRef.current = null;
				exitTimerRef.current = undefined;
				// Landing: the frame unmounts in the same commit, so restoring
				// the origin here swaps pixel-identical (the frame lands on it);
				// the veil softens whatever the page draws over the origin.
				restoreOrigin();
				setExited(true);
				setMorphClosing(false);
			}, motion.durationMs);
			return () => {
				cancelAnimationFrame(raf);
				clearTimeout(exitTimerRef.current);
			};
		}
		exitTimerRef.current = setTimeout(() => {
			lastOpenRef.current = null;
			exitTimerRef.current = undefined;
			restoreOrigin();
			setExited(true);
		}, EXIT_MS);
		return () => clearTimeout(exitTimerRef.current);
	}, [open, items, index, originRect, stageName]);

	// ── Open morph (M1.10 §3.3 一镜到底): render at final layout, measure
	// the stage rect, then fly the frame FROM the source thumbnail's rect
	// (FLIP). Runs in a layout effect — after the DOM commit but before
	// paint, so the un-morphed frame never paints (same discipline as the
	// scene-switch morphFrame). WAAPI rather than a class-toggle rAF dance
	// for the reason morphFrame documents: an explicit animation always
	// plays its timeline. Deliberately keyed on `open` alone — gallery
	// navigation must never re-run the flight (only the first open morphs);
	// originRect is read from the opening render's closure. ──
	useLayoutEffect(() => {
		// NOTE: on !open this effect does NOTHING (early return) — the close
		// flight below reads morphLiveRef in its own effect, which must see
		// the value the open phase left behind (layout effects run first and
		// would otherwise wipe it before the close effect reads it).
		if (!open) return;
		morphLiveRef.current = false;
		closeAnimRef.current?.cancel();
		closeAnimRef.current = null;
		if (!originRect || stageName || motionDisabled()) return;
		const img = imgRef.current;
		const frame = frameRef.current;
		if (!img || !frame) return;
		const fly = (): void => {
			const layout = rectOf(img.getBoundingClientRect());
			layoutRectRef.current = layout;
			const originImg = originImage();
			const stageFit = fitOf(img);
			const info = originImg
				? flightInfo(fitOf(originImg).fit, fitOf(originImg).radius, stageFit.fit, stageFit.radius)
				: null;
			const uniform = info ? flyImageFrame(frame, layout, originRect, layout, info) : null;
			const anim = uniform ?? flyFrame(frame, originRect, layout);
			if (!anim) return;
			openAnimRef.current = anim;
			morphLiveRef.current = true;
		};
		// The stage rect is only meaningful once the image has intrinsic
		// size; until then the frame is held invisible (a not-yet-loaded
		// image would collapse the layout and morph into a tiny box).
		let done = false;
		const settle = (): void => {
			if (done) return;
			done = true;
			frame.style.visibility = "";
			fly();
		};
		const fail = (): void => {
			if (done) return;
			done = true;
			frame.style.visibility = "";
		};
		if (img.complete && img.naturalWidth > 0) fly();
		else {
			frame.style.visibility = "hidden";
			img.addEventListener("load", settle, { once: true });
			img.addEventListener("error", fail, { once: true });
		}
		return () => {
			done = true;
			img.removeEventListener("load", settle);
			img.removeEventListener("error", fail);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	// ── Origin hide: marked from the opening commit (inside the VT update
	// on that path, so the old snapshot keeps the thumbnail and the new one
	// shows the hole) and moved whenever `originEl` changes. VT closes are
	// unmarked by the host's transition `onFinished`; every other exit
	// unmarks at landing above, and an unmount without a landing unmarks
	// here — except on the VT path, where the host owns the restore. ──
	useLayoutEffect(() => {
		if (!open) return;
		markImageOrigin(originEl ?? null);
	}, [open, originEl]);
	useEffect(
		() => () => {
			if (!stageNameRef.current) unmarkImageOrigin();
		},
		[],
	);

	// ── Gallery nav direction → directional slide-in on the new frame ──
	const prevIndexRef = useRef<number | null>(open ? (index as number) : null);
	const [dir, setDir] = useState(0);
	useEffect(() => {
		if (!open) return;
		if (prevIndexRef.current !== null && index !== prevIndexRef.current && items.length > 1) {
			const n = items.length;
			setDir((index - prevIndexRef.current + n) % n === 1 ? 1 : -1);
		} else {
			setDir(0);
		}
		prevIndexRef.current = index;
	}, [open, index, items.length]);

	// Native (non-passive) wheel listener: React attaches wheel passively,
	// which would make preventDefault a no-op and let the page scroll.
	useEffect(() => {
		const stage = stageRef.current;
		if (!stage) return;
		const onWheel = (e: WheelEvent): void => {
			e.preventDefault();
			e.stopPropagation();
			zoomBy(e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, e.clientX, e.clientY);
		};
		stage.addEventListener("wheel", onWheel, { passive: false });
		return () => stage.removeEventListener("wheel", onWheel);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	// A different image (gallery nav / new gallery) starts at 1:1.
	useEffect(() => {
		if (open) resetView();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, index, items]);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			const dialog = dialogRef.current;
			if (!dialog || !isTopModal(dialog)) return;
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				onClose();
			} else if (hasNav && (event.key === "ArrowLeft" || event.key === "ArrowUp")) {
				event.preventDefault();
				onIndexChange((index - 1 + items.length) % items.length);
			} else if (hasNav && (event.key === "ArrowRight" || event.key === "ArrowDown")) {
				event.preventDefault();
				onIndexChange((index + 1) % items.length);
			} else if (event.key === "+" || event.key === "=") {
				event.preventDefault();
				zoomBy(ZOOM_STEP);
			} else if (event.key === "-") {
				event.preventDefault();
				zoomBy(1 / ZOOM_STEP);
			} else if (event.key === "0") {
				event.preventDefault();
				resetView();
			}
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, hasNav, index, items.length, onClose, onIndexChange, dialogRef]);

	const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
		if (annotateMode || viewRef.current.scale <= 1) return;
		dragRef.current = {
			sx: e.clientX,
			sy: e.clientY,
			tx: viewRef.current.tx,
			ty: viewRef.current.ty,
		};
		e.currentTarget.setPointerCapture(e.pointerId);
		setDragging(true);
	};
	const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
		const d = dragRef.current;
		if (!d) return;
		const { scale } = viewRef.current;
		setViewBoth({ scale, ...clampPan(d.tx + (e.clientX - d.sx), d.ty + (e.clientY - d.sy), scale) });
	};
	const endDrag = (): void => {
		dragRef.current = null;
		setDragging(false);
	};

	const [srAvailable, setSrAvailable] = useState(false);
	const [srBusy, setSrBusy] = useState(false);
	const [srError, setSrError] = useState(false);
	const [srEnhancedSrc, setSrEnhancedSrc] = useState<string | null>(null);
	const [srShowEnhanced, setSrShowEnhanced] = useState(false);
	const [srSize, setSrSize] = useState<{ width: number; height: number } | null>(null);
	const srGenRef = useRef(0);

	useEffect(() => {
		let cancelled = false;
		void imageSrCapability().then(cap => {
			if (!cancelled) setSrAvailable(cap.available);
		});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => {
		srGenRef.current += 1;
		setSrBusy(false);
		setSrError(false);
		setSrEnhancedSrc(null);
		setSrShowEnhanced(false);
		setSrSize(null);
		cancelImageSr();
	}, [index, items]);

	useEffect(
		() => () => {
			srGenRef.current += 1;
			cancelImageSr();
		},
		[],
	);

	const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
	const copyResetRef = useRef<number | null>(null);
	useEffect(
		() => () => {
			if (copyResetRef.current !== null) window.clearTimeout(copyResetRef.current);
		},
		[],
	);

	// Download the shown image via shared image-actions helper.
	const downloadImage = (item: ImageActionItem): void => {
		downloadImageItem(item);
	};

	const copyImage = (item: ImageActionItem): void => {
		void copyImageItem(item).then(ok => {
			setCopyState(ok ? "copied" : "error");
			if (copyResetRef.current !== null) window.clearTimeout(copyResetRef.current);
			copyResetRef.current = window.setTimeout(() => setCopyState("idle"), 1400);
		});
	};

	// Content to show: live while open, otherwise the held exit frame.
	// On the View Transition path (`stageName`), closing MUST unmount
	// synchronously during the `flushSync` update so the browser captures the
	// post-close DOM without the lightbox still covering the viewport.
	if (!open && stageName) lastOpenRef.current = null;
	const shown = open ? { items, index: index as number } : stageName ? null : lastOpenRef.current;
	if (!shown || shown.items[shown.index] === undefined) return null;
	const isClosing = !open && !exited;
	const shownItem = shown.items[shown.index];
	lastSrcRef.current = shownItem.src;
	const displaySrc = srShowEnhanced && srEnhancedSrc ? srEnhancedSrc : shownItem.src;
	const enhanceImage = (): void => {
		if (!srAvailable || srBusy) return;
		if (srEnhancedSrc) {
			setSrShowEnhanced(true);
			return;
		}
		const gen = srGenRef.current;
		setSrBusy(true);
		setSrError(false);
		void superResolveImage(shownItem.src).then(result => {
			if (gen !== srGenRef.current) return;
			setSrBusy(false);
			if (!result.ok || !result.dataUrl) {
				setSrError(true);
				return;
			}
			setSrEnhancedSrc(result.dataUrl);
			setSrShowEnhanced(true);
			if (typeof result.width === "number" && typeof result.height === "number") {
				setSrSize({ width: result.width, height: result.height });
			}
		});
	};
	const shownHasNav = shown.items.length > 1;
	const scale = view.scale;
	const cursor = dragging ? "grabbing" : scale > 1 ? "grab" : "zoom-in";
	const prev = (): void => onIndexChange((shown.index - 1 + shown.items.length) % shown.items.length);
	const next = (): void => onIndexChange((shown.index + 1) % shown.items.length);
	return createPortal(
		// Backdrop closes on mousedown; inner controls
		// stop propagation so they never dismiss the dialog.
		<div
			className={`tr-img-lb${originRect || stageName ? " tr-img-lb--morph" : ""}${
				isClosing && !morphClosing ? " tr-img-lb--closing" : ""
			}${morphClosing ? " tr-img-lb--morph-closing" : ""}`}
			role="dialog"
			aria-modal="true"
			aria-label={t("settings.previewImage")}
			ref={dialogRef}
			onPointerDown={isClosing || morphClosing ? undefined : onClose}
		>
			{/* Backdrop plate: the dimmed/blurred floor is NOT a shared element,
			 * so it fades independently of the morphing image (M1.10 §3.3) —
			 * split out of .tr-img-lb so an open/close morph never fades the
			 * flying frame with the room. */}
			<div
				className={`tr-img-lb-backdrop${vtOpenedRef.current ? " tr-img-lb-backdrop--static" : ""}`}
				style={{ viewTransitionName: stageName ? `${stageName}-backdrop` : undefined }}
				aria-hidden
			/>
			{/* All chrome in ONE layer: under a View Transition it is named as
			    a single surface beside the stage, so the browser can fade it
			    in late / out early on its own clock instead of freezing it
			    into the root snapshot at full strength from frame one. */}
			<div
				className={`tr-img-lb-chrome${vtOpenedRef.current ? " tr-img-lb-chrome--static" : ""}`}
				style={{ viewTransitionName: stageName ? `${stageName}-chrome` : undefined }}
			>
				{/* Download + close as one group (ZCode preview parity), inset
			    from the corner so the pair clears the window chrome and reads
			    as a row rather than a lone floating X. */}
				<div className="tr-img-lb-actions" onPointerDown={e => e.stopPropagation()}>
					{onEdit && (
						<button
							type="button"
							className="tr-img-lb-x"
							aria-label={t("composer.sketch")}
							title={t("composer.sketch")}
							onClick={() => {
								// The host owns the handoff: closing here first started a
								// second transition and the two overlapped. A host that wants
								// the one-take closes the lightbox inside the same update.
								onEdit(shownItem.src);
							}}
						>
							<Pencil size={16} />
						</button>
					)}
					{(Boolean(openInSideFromCtx) || canOpenImageInTab(shownItem)) && (
						<button
							type="button"
							className="tr-img-lb-x"
							aria-label={t("settings.openImageInTab")}
							title={t("settings.openImageInTab")}
							onClick={() => {
								if (openInSideFromCtx) {
									openInSideFromCtx(shownItem);
								} else {
									void openImageItemInTab(shownItem);
								}
								onClose();
							}}
						>
							<PanelRightOpen size={16} />
						</button>
					)}
					<button
						type="button"
						className="tr-img-lb-x"
						aria-label={
							copyState === "copied"
								? t("settings.imageCopied")
								: copyState === "error"
									? t("settings.copyImageFailed")
									: t("settings.copyImage")
						}
						title={
							copyState === "copied"
								? t("settings.imageCopied")
								: copyState === "error"
									? t("settings.copyImageFailed")
									: t("settings.copyImage")
						}
						onClick={() => copyImage(shownItem)}
					>
						{copyState === "copied" ? <Check size={16} /> : <Copy size={16} />}
					</button>
					<button
						type="button"
						className="tr-img-lb-x"
						aria-label={t("settings.downloadImage")}
						title={t("settings.downloadImage")}
						onClick={() => downloadImage(shownItem)}
					>
						<Download size={16} />
					</button>
					{srAvailable && (
						<button
							type="button"
							className="tr-img-lb-x"
							data-image-sr-enhance=""
							aria-label={srBusy ? t("settings.imageSrEnhancing") : t("settings.imageSrEnhance")}
							title={srBusy ? t("settings.imageSrEnhancing") : t("settings.imageSrEnhance")}
							disabled={srBusy}
							onClick={enhanceImage}
						>
							<Sparkles size={16} />
						</button>
					)}
					<button
						type="button"
						className="tr-img-lb-x"
						aria-label={t("settings.close")}
						onClick={annotateMode ? cancelAnnotate : onClose}
					>
						<X size={16} />
					</button>
				</div>
				{srAvailable && (srEnhancedSrc || srBusy || srError) && (
					<div className="tr-img-lb-sr" data-image-sr-status="" onPointerDown={e => e.stopPropagation()}>
						{srEnhancedSrc && (
							<button
								type="button"
								className="tr-img-lb-tool"
								data-image-sr-toggle=""
								onClick={() => setSrShowEnhanced(show => !show)}
							>
								{srShowEnhanced ? t("settings.imageSrShowOriginal") : t("settings.imageSrShowEnhanced")}
							</button>
						)}
						<span className="tr-img-lb-sr-meta">
							{srBusy
								? t("settings.imageSrEnhancing")
								: srError
									? t("settings.imageSrFailed")
									: srSize
										? t("settings.imageSrStatus", {
												width: String(srSize.width),
												height: String(srSize.height),
											})
										: ""}
						</span>
					</div>
				)}
				{onAnnotate && (
					<div className="tr-img-lb-tools" onPointerDown={e => e.stopPropagation()}>
						{annotateMode ? (
							<>
								<span className="tr-img-lb-annotate-hint">{t("settings.clickImagePlacePin")}</span>
								<button
									type="button"
									className="tr-img-lb-tool tr-img-lb-tool--primary"
									onClick={finishAnnotate}
									disabled={pins.length === 0}
								>
									{t("settings.sendAnnotations")}
								</button>
								<button type="button" className="tr-img-lb-tool" onClick={cancelAnnotate}>
									{t("settings.cancel")}
								</button>
							</>
						) : (
							<button type="button" className="tr-img-lb-tool" onClick={startAnnotate}>
								{t("settings.annotateImage")}
							</button>
						)}
					</div>
				)}
				{/* Zoom bar (opencode preview parity): − · % · + · × along the bottom
				    edge. The percentage is the fit-relative scale and doubles as
				    the reset (click → 100% fit); × closes. Always present — the
				    keyboard/wheel zoom existed without a visible affordance. */}
				<div className="tr-img-lb-zoombar" onPointerDown={e => e.stopPropagation()}>
					<button
						type="button"
						className="tr-img-lb-zoombar-btn"
						aria-label={t("settings.previewImageZoomOut")}
						title={t("settings.previewImageZoomOut")}
						disabled={scale <= 1}
						onClick={() => zoomCentered(1 / ZOOM_STEP)}
					>
						<Minus size={14} />
					</button>
					<button
						type="button"
						className="tr-img-lb-zoombar-pct"
						aria-label={t("settings.previewImageActualSize")}
						title={t("settings.previewImageActualSize")}
						onClick={resetView}
					>
						{Math.round(scale * 100)}%
					</button>
					<button
						type="button"
						className="tr-img-lb-zoombar-btn"
						aria-label={t("settings.previewImageZoomIn")}
						title={t("settings.previewImageZoomIn")}
						disabled={scale >= MAX_SCALE}
						onClick={() => zoomCentered(ZOOM_STEP)}
					>
						<Plus size={14} />
					</button>
					<button
						type="button"
						className="tr-img-lb-zoombar-btn"
						aria-label={t("settings.close")}
						title={t("settings.close")}
						onClick={onClose}
					>
						<X size={14} />
					</button>
				</div>
				{shownHasNav && (
					<>
						<button
							type="button"
							className="tr-img-lb-nav tr-img-lb-nav--prev"
							aria-label={t("settings.previousImage")}
							onPointerDown={e => e.stopPropagation()}
							onClick={prev}
						>
							<ChevronLeft size={22} />
						</button>
						<button
							type="button"
							className="tr-img-lb-nav tr-img-lb-nav--next"
							aria-label={t("settings.nextImage")}
							onPointerDown={e => e.stopPropagation()}
							onClick={next}
						>
							<ChevronRight size={22} />
						</button>
					</>
				)}
				{shownHasNav && (
					<div className="tr-img-lb-count" aria-hidden="true">
						{shown.index + 1} / {shown.items.length}
						{scale > 1 ? ` · ${Math.round(scale * 100)}%` : ""}
					</div>
				)}
			</div>
			<div
				ref={stageRef}
				className="tr-img-lb-stage"
				data-image-stage=""
				style={{ cursor, viewTransitionName: stageName }}
				onPointerDown={e => {
					e.stopPropagation();
					onPointerDown(e);
				}}
				onPointerMove={onPointerMove}
				onPointerUp={endDrag}
				onPointerCancel={endDrag}
				onDoubleClick={resetView}
			>
				<div
					key={shown.index}
					ref={frameRef}
					className={`tr-img-lb-frame${dir === 1 ? " tr-img-lb-frame--next" : dir === -1 ? " tr-img-lb-frame--prev" : ""}`}
				>
					<div
						ref={imgWrapRef}
						className="tr-img-lb-imgwrap"
						style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${scale})` }}
						onClick={annotateMode ? addPinAt : undefined}
					>
						<img
							ref={imgRef}
							className="tr-img-lb-img"
							src={displaySrc}
							alt={shownItem.alt ?? t("settings.attachment")}
							decoding="sync"
							draggable={false}
						/>
						{pins.map(p => (
							<button
								type="button"
								key={p.index}
								className="tr-img-lb-pin"
								style={{ left: `${p.x}%`, top: `${p.y}%` }}
								aria-label={t("settings.annotationWithIndex", { index: String(p.index) })}
								onPointerDown={e => e.stopPropagation()}
								onClick={e => {
									e.stopPropagation();
									if (editing === p.index) {
										commitPinNote();
									} else {
										setEditing(p.index);
										setNoteDraft(p.note);
									}
								}}
							>
								{p.index}
							</button>
						))}
						{editing !== null && (
							<div className="tr-img-lb-note" onPointerDown={e => e.stopPropagation()}>
								<input
									className="tr-img-lb-note-input"
									value={noteDraft}
									autoFocus
									placeholder={t("settings.annotationNotePlaceholder")}
									onChange={e => setNoteDraft(e.target.value)}
									onKeyDown={e => {
										if (e.key === "Enter") commitPinNote();
										if (e.key === "Escape") setEditing(null);
									}}
								/>
							</div>
						)}
					</div>
				</div>
			</div>
		</div>,
		document.body,
	);
}
