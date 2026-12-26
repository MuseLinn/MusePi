/**
 * The file pane's zoomable image preview.
 *
 * Fit first, then closer. Zoom follows the pointer — Ctrl/⌘ + wheel or a
 * trackpad pinch, a two-finger touch pinch, the floating bottom-center
 * liquid-glass dock (− / % / + / fit / annotate / sketch / fullscreen), or a
 * double-click between fit and 1:1 — and a zoomed image larger than the viewer
 * pans by dragging.
 *
 * Region annotations render as persistent interactive overlays on the image,
 * backed by a single reused liquid-glass popover that glides smoothly between
 * annotations and clamps strictly inside the preview body.
 */

import {
	clampImageScale,
	fitImageScale,
	type GestureEventLike,
	IMAGE_VIEWPORT_PADDING,
	type RpcClient,
	type ImageSize as Size,
	stepImageScale,
	t,
	wheelZoomFactor,
} from "@musepi/client-core";
import type { ActiveImageAnnotation } from "@musepi/client-core/src/lib/image-annotations";
import type { SketchScene } from "@musepi/client-core/src/lib/sketch-scene";
import { useDictation } from "@musepi/client-ui-composer/src/composer/use-dictation";
import type { ImageQuoteAnchor } from "@musepi/pi-wire";
import { Expand, Loader2, Maximize, MessageSquarePlus, Mic, MicOff, Minus, PenTool, Plus } from "lucide-react";
import {
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";

const SketchPad = lazy(() =>
	import("@musepi/client-ui-composer/src/composer/SketchPad").then(mod => ({ default: mod.SketchPad })),
);

/** An image point that must stay under a screen point once a zoom renders. */
interface ZoomAnchor {
	imageX: number;
	imageY: number;
	clientX: number;
	clientY: number;
}

interface DragState {
	pointerId: number;
	x: number;
	y: number;
	left: number;
	top: number;
}

interface RegionDragState {
	pointerId: number;
	startX: number;
	startY: number;
	currentX: number;
	currentY: number;
}

interface NormalizedRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface PopoverPosition {
	x: number;
	y: number;
	placement: "below" | "above";
}

interface TouchPinch {
	distance: number;
	scale: number;
}

const POPOVER_EDGE_PAD = 12;
const POPOVER_DOCK_RESERVE = 66;
const POPOVER_GAP = 10;
const CROP_MAX_EDGE = 1600;

/** Export an `<img>` (or a normalized sub-region of it) as a PNG data URL.
 *  Returns `null` if the image is unloaded, empty, or tainted by CORS. */
export function imageElementToDataUrl(img: HTMLImageElement, crop?: NormalizedRect): string | null {
	if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
	if (typeof document === "undefined") return null;
	try {
		const sx = crop ? Math.max(0, Math.floor(crop.x * img.naturalWidth)) : 0;
		const sy = crop ? Math.max(0, Math.floor(crop.y * img.naturalHeight)) : 0;
		const sw = crop
			? Math.max(1, Math.min(img.naturalWidth - sx, Math.ceil(crop.width * img.naturalWidth)))
			: img.naturalWidth;
		const sh = crop
			? Math.max(1, Math.min(img.naturalHeight - sy, Math.ceil(crop.height * img.naturalHeight)))
			: img.naturalHeight;
		const scale = Math.min(1, CROP_MAX_EDGE / Math.max(sw, sh));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(sw * scale));
		canvas.height = Math.max(1, Math.round(sh * scale));
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;
		ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL("image/png");
	} catch {
		return null;
	}
}

function touchDistance(a: Touch, b: Touch): number {
	return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
	return Math.min(1, Math.max(0, value));
}

function rectFromDrag(drag: RegionDragState): NormalizedRect {
	const left = Math.min(drag.startX, drag.currentX);
	const top = Math.min(drag.startY, drag.currentY);
	const right = Math.max(drag.startX, drag.currentX);
	const bottom = Math.max(drag.startY, drag.currentY);
	return { x: left, y: top, width: right - left, height: bottom - top };
}

export interface ImagePreviewProps {
	rpc?: RpcClient | null;
	src: string;
	name: string;
	/** Natural size, when the host already knows it. */
	natural?: Size | null;
	/** The viewer's size, when the host measures it. */
	viewport?: Size | null;
	/** Persistent staged region annotations for this image. */
	annotations?: readonly ActiveImageAnnotation[];
	/** Annotation id requested by clicking a quote item in the composer. */
	activeAnnotationId?: string | null;
	/** Monotonic nonce to re-trigger revealing the same annotation. */
	activeAnnotationNonce?: number;
	/** Receives the preview `<img>` so the host can fly the lightbox from it. */
	onOpenLightbox?(el: HTMLElement | null): void;
	/** Submits a normalized region selection comment (plus optional cropped PNG) to the composer. */
	onQuoteRegion?(anchor: ImageQuoteAnchor, comment: string, cropDataUrl?: string | null): void;
	/** Updates an existing staged annotation's comment. */
	onUpdateAnnotation?(id: string, comment: string): void;
	/** Deletes an existing staged annotation. */
	onRemoveAnnotation?(id: string): void;
	/** Receives the exported PNG data URL and editable scene when finishing inline SketchPad edits. */
	onEditedImage?(dataUrl: string, scene?: SketchScene): void;
	/** Notifies the hosting tab whenever preview vs inline sketch mode changes. */
	onEditModeChange?(mode: "preview" | "sketch"): void;
}

export function ImagePreview({
	rpc = null,
	src,
	name,
	natural: naturalProp = null,
	annotations = [],
	activeAnnotationId = null,
	activeAnnotationNonce = 0,
	onOpenLightbox,
	onQuoteRegion,
	onUpdateAnnotation,
	onRemoveAnnotation,
	onEditedImage,
	onEditModeChange,
}: ImagePreviewProps): ReactNode {
	const [scale, setScale] = useState<number | null>(null);
	const [natural, setNatural] = useState<Size | null>(naturalProp);
	const [viewport, setViewport] = useState<Size | null>(null);
	const [dragging, setDragging] = useState(false);
	const [editMode, setEditMode] = useState<"preview" | "sketch">("preview");
	const [annotateMode, setAnnotateMode] = useState(false);
	const [regionDrag, setRegionDrag] = useState<RegionDragState | null>(null);
	const [pendingRegion, setPendingRegion] = useState<NormalizedRect | null>(null);
	const [commentDraft, setCommentDraft] = useState("");
	const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);
	const [editingSelected, setEditingSelected] = useState(false);
	const [editDraft, setEditDraft] = useState("");
	const [popoverPos, setPopoverPos] = useState<PopoverPosition | null>(null);
	const [popoverGliding, setPopoverGliding] = useState(false);

	const bodyRef = useRef<HTMLDivElement | null>(null);
	const viewportRef = useRef<HTMLDivElement | null>(null);
	const imageRef = useRef<HTMLImageElement | null>(null);
	const popoverRef = useRef<HTMLDivElement | null>(null);
	const commentInputRef = useRef<HTMLTextAreaElement | null>(null);
	const editInputRef = useRef<HTMLTextAreaElement | null>(null);
	const boxRefs = useRef(new Map<string, HTMLButtonElement | null>());
	const anchorRef = useRef<ZoomAnchor | null>(null);
	const dragRef = useRef<DragState | null>(null);
	const regionDragRef = useRef<RegionDragState | null>(null);
	const dictationBaseRef = useRef("");
	const wasPopoverOpenRef = useRef(false);

	// Voice dictation targeting whichever annotation draft is currently open.
	const editingTargetRef = useRef<"new" | "edit">("new");
	editingTargetRef.current = editingSelected ? "edit" : "new";
	const commentDraftRef = useRef(commentDraft);
	commentDraftRef.current = commentDraft;
	const editDraftRef = useRef(editDraft);
	editDraftRef.current = editDraft;

	const dictationEditor = useMemo(
		() => ({
			current: {
				writeDictation(committed: string, hypothesis: string, restart: boolean) {
					const target = editingTargetRef.current;
					if (restart) {
						dictationBaseRef.current = target === "edit" ? editDraftRef.current : commentDraftRef.current;
					}
					const prefix = dictationBaseRef.current;
					const spoken = [committed, hypothesis].filter(Boolean).join("");
					const merged = prefix && spoken ? `${prefix}${spoken}` : spoken || prefix;
					if (target === "edit") setEditDraft(merged);
					else setCommentDraft(merged);
				},
				commitDictation() {
					dictationBaseRef.current = "";
				},
				cancelDictation() {
					const prefix = dictationBaseRef.current;
					if (editingTargetRef.current === "edit") setEditDraft(prefix);
					else setCommentDraft(prefix);
					dictationBaseRef.current = "";
				},
			},
		}),
		[],
	);

	const dictation = useDictation({
		rpc,
		sttSubmitTrigger: "never",
		editor: dictationEditor,
		onSubmit: () => {},
	});

	useEffect(() => {
		setNatural(naturalProp);
		setScale(null);
		setEditMode("preview");
		setAnnotateMode(false);
		setRegionDrag(null);
		setPendingRegion(null);
		setCommentDraft("");
		setSelectedAnnotationId(null);
		setEditingSelected(false);
		setEditDraft("");
		setPopoverPos(null);
		setPopoverGliding(false);
		wasPopoverOpenRef.current = false;
	}, [src, naturalProp]);

	useEffect(() => {
		onEditModeChange?.(editMode);
	}, [editMode, onEditModeChange]);

	useEffect(() => {
		if (!activeAnnotationId) return;
		const exists = annotations.some(item => item.id === activeAnnotationId);
		if (!exists) return;
		setEditMode("preview");
		setPendingRegion(null);
		setSelectedAnnotationId(activeAnnotationId);
		setEditingSelected(false);
		requestAnimationFrame(() => {
			boxRefs.current
				.get(activeAnnotationId)
				?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
		});
	}, [activeAnnotationId, activeAnnotationNonce, annotations]);

	useEffect(() => {
		if (selectedAnnotationId && !annotations.some(item => item.id === selectedAnnotationId)) {
			setSelectedAnnotationId(null);
			setEditingSelected(false);
		}
	}, [annotations, selectedAnnotationId]);

	useEffect(() => {
		if (!pendingRegion) return;
		commentInputRef.current?.focus();
	}, [pendingRegion]);

	useEffect(() => {
		if (!editingSelected) return;
		editInputRef.current?.focus();
	}, [editingSelected]);

	useEffect(() => {
		const element = viewportRef.current;
		if (!element) return;
		const observer = new ResizeObserver(() => {
			setViewport({ width: element.clientWidth, height: element.clientHeight });
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [editMode]);

	const fitScale = natural && viewport ? fitImageScale(natural, viewport) : 1;
	const shownScale = scale ?? fitScale;
	const canPan =
		scale !== null &&
		natural !== null &&
		viewport !== null &&
		(natural.width * scale + IMAGE_VIEWPORT_PADDING * 2 > viewport.width ||
			natural.height * scale + IMAGE_VIEWPORT_PADDING * 2 > viewport.height);
	const canSelectRegion = Boolean(onQuoteRegion) && annotateMode;

	const selectedAnnotationIndex = selectedAnnotationId
		? annotations.findIndex(item => item.id === selectedAnnotationId)
		: -1;
	const selectedAnnotation = selectedAnnotationIndex >= 0 ? annotations[selectedAnnotationIndex] : null;
	const popoverAnchor: NormalizedRect | null =
		pendingRegion && onQuoteRegion ? pendingRegion : selectedAnnotation ? selectedAnnotation.anchor : null;
	const popoverOpen = editMode === "preview" && popoverAnchor !== null;

	const recomputePopoverPosition = useCallback((): void => {
		if (!popoverAnchor) return;
		const body = bodyRef.current;
		const image = imageRef.current;
		if (!body || !image) return;
		const bodyRect = body.getBoundingClientRect();
		const imageRect = image.getBoundingClientRect();
		if (bodyRect.width <= 0 || bodyRect.height <= 0 || imageRect.width <= 0 || imageRect.height <= 0) return;

		const popoverEl = popoverRef.current;
		const cardWidth = popoverEl?.offsetWidth || Math.min(312, Math.max(220, bodyRect.width - POPOVER_EDGE_PAD * 2));
		const cardHeight = popoverEl?.offsetHeight || 112;

		const anchorLeft = imageRect.left - bodyRect.left + popoverAnchor.x * imageRect.width;
		const anchorTop = imageRect.top - bodyRect.top + popoverAnchor.y * imageRect.height;
		const anchorWidth = popoverAnchor.width * imageRect.width;
		const anchorHeight = popoverAnchor.height * imageRect.height;
		const anchorCenterX = anchorLeft + anchorWidth / 2;
		const anchorBottom = anchorTop + anchorHeight;

		const maxX = Math.max(POPOVER_EDGE_PAD, bodyRect.width - cardWidth - POPOVER_EDGE_PAD);
		const x = clamp(anchorCenterX - cardWidth / 2, POPOVER_EDGE_PAD, maxX);

		const maxBottom = Math.max(POPOVER_EDGE_PAD, bodyRect.height - POPOVER_DOCK_RESERVE);
		const belowY = anchorBottom + POPOVER_GAP;
		const aboveY = anchorTop - cardHeight - POPOVER_GAP;
		const fitsBelow = belowY + cardHeight <= maxBottom;
		const fitsAbove = aboveY >= POPOVER_EDGE_PAD;

		const placement: "below" | "above" = fitsBelow || !fitsAbove ? "below" : "above";
		const rawY = placement === "below" ? belowY : aboveY;
		const maxY = Math.max(POPOVER_EDGE_PAD, maxBottom - cardHeight);
		const y = clamp(rawY, POPOVER_EDGE_PAD, maxY);

		setPopoverPos(prev =>
			prev && Math.abs(prev.x - x) < 0.5 && Math.abs(prev.y - y) < 0.5 && prev.placement === placement
				? prev
				: { x, y, placement },
		);
	}, [popoverAnchor]);

	useLayoutEffect(() => {
		if (!popoverOpen) {
			wasPopoverOpenRef.current = false;
			setPopoverGliding(false);
			return;
		}
		// Glide smoothly only when moving an already-open popover to another
		// annotation; first open snaps to its anchor and fades in cleanly.
		const alreadyOpen = wasPopoverOpenRef.current;
		setPopoverGliding(alreadyOpen);
		recomputePopoverPosition();
		wasPopoverOpenRef.current = true;
	}, [popoverOpen, recomputePopoverPosition, editingSelected, scale, viewport]);

	useEffect(() => {
		if (!popoverOpen) return;
		const vp = viewportRef.current;
		const body = bodyRef.current;
		const popoverEl = popoverRef.current;
		const onScroll = (): void => recomputePopoverPosition();
		vp?.addEventListener("scroll", onScroll, { passive: true });
		const observer = new ResizeObserver(() => recomputePopoverPosition());
		if (body) observer.observe(body);
		if (popoverEl) observer.observe(popoverEl);
		return () => {
			vp?.removeEventListener("scroll", onScroll);
			observer.disconnect();
		};
	}, [popoverOpen, recomputePopoverPosition]);

	const zoomTo = (nextScale: number, clientX: number, clientY: number): void => {
		const image = imageRef.current;
		if (!image || !natural) return;
		const rect = image.getBoundingClientRect();
		const rendered = image.clientWidth / natural.width;
		if (rendered <= 0) return;
		anchorRef.current = {
			imageX: (clientX - rect.left - image.clientLeft) / rendered,
			imageY: (clientY - rect.top - image.clientTop) / rendered,
			clientX,
			clientY,
		};
		flushSync(() => setScale(clampImageScale(nextScale, fitScale)));
	};

	const zoomAtCenter = (nextScale: number): void => {
		const element = viewportRef.current;
		if (!element) return;
		const rect = element.getBoundingClientRect();
		zoomTo(nextScale, rect.left + rect.width / 2, rect.top + rect.height / 2);
	};

	useLayoutEffect(() => {
		const anchor = anchorRef.current;
		const element = viewportRef.current;
		const image = imageRef.current;
		anchorRef.current = null;
		if (!anchor || !element || !image || scale === null || image.naturalWidth <= 0) return;
		const rect = image.getBoundingClientRect();
		const rendered = image.clientWidth / image.naturalWidth;
		element.scrollLeft += rect.left + image.clientLeft + anchor.imageX * rendered - anchor.clientX;
		element.scrollTop += rect.top + image.clientTop + anchor.imageY * rendered - anchor.clientY;
	}, [scale]);

	const gestureHandlersRef = useRef({ zoomTo, shownScale });
	gestureHandlersRef.current = { zoomTo, shownScale };
	useEffect(() => {
		const element = viewportRef.current;
		if (!element || editMode !== "preview") return;
		let touchCount = 0;
		let touchPinch: TouchPinch | null = null;
		let gestureBase: number | null = null;

		const onWheel = (event: WheelEvent): void => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			const handlers = gestureHandlersRef.current;
			handlers.zoomTo(
				handlers.shownScale * wheelZoomFactor(event.deltaY, event.deltaMode),
				event.clientX,
				event.clientY,
			);
		};
		const onTouchStart = (event: TouchEvent): void => {
			touchCount = event.touches.length;
			if (event.touches.length !== 2) return;
			touchPinch = {
				distance: touchDistance(event.touches[0], event.touches[1]),
				scale: gestureHandlersRef.current.shownScale,
			};
		};
		const onTouchMove = (event: TouchEvent): void => {
			if (!touchPinch || event.touches.length !== 2 || touchPinch.distance <= 0) return;
			event.preventDefault();
			const [first, second] = [event.touches[0], event.touches[1]];
			gestureHandlersRef.current.zoomTo(
				touchPinch.scale * (touchDistance(first, second) / touchPinch.distance),
				(first.clientX + second.clientX) / 2,
				(first.clientY + second.clientY) / 2,
			);
		};
		const onTouchEnd = (event: TouchEvent): void => {
			touchCount = event.touches.length;
			if (event.touches.length < 2) touchPinch = null;
		};
		const onGestureStart = (event: GestureEventLike): void => {
			event.preventDefault();
			gestureBase = touchCount > 0 ? null : gestureHandlersRef.current.shownScale;
		};
		const onGestureChange = (event: GestureEventLike): void => {
			event.preventDefault();
			if (gestureBase === null) return;
			gestureHandlersRef.current.zoomTo(gestureBase * event.scale, event.clientX, event.clientY);
		};
		const onGestureEnd = (event: GestureEventLike): void => {
			event.preventDefault();
			gestureBase = null;
		};

		element.addEventListener("wheel", onWheel, { passive: false });
		element.addEventListener("touchstart", onTouchStart, { passive: true });
		element.addEventListener("touchmove", onTouchMove, { passive: false });
		element.addEventListener("touchend", onTouchEnd, { passive: true });
		element.addEventListener("touchcancel", onTouchEnd, { passive: true });
		const gestureTarget = element as unknown as {
			addEventListener(type: string, listener: (event: GestureEventLike) => void): void;
			removeEventListener(type: string, listener: (event: GestureEventLike) => void): void;
		};
		gestureTarget.addEventListener("gesturestart", onGestureStart);
		gestureTarget.addEventListener("gesturechange", onGestureChange);
		gestureTarget.addEventListener("gestureend", onGestureEnd);
		return () => {
			element.removeEventListener("wheel", onWheel);
			element.removeEventListener("touchstart", onTouchStart);
			element.removeEventListener("touchmove", onTouchMove);
			element.removeEventListener("touchend", onTouchEnd);
			element.removeEventListener("touchcancel", onTouchEnd);
			gestureTarget.removeEventListener("gesturestart", onGestureStart);
			gestureTarget.removeEventListener("gesturechange", onGestureChange);
			gestureTarget.removeEventListener("gestureend", onGestureEnd);
		};
	}, [editMode]);

	const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
		if (
			(event.target as HTMLElement | null)?.closest(
				".gui-filepane-preview-image-popover, .gui-filepane-preview-image-saved, .gui-filepane-preview-image-dock",
			)
		)
			return;
		if (selectedAnnotationId && !(event.target as HTMLElement | null)?.closest(".gui-filepane-preview-image-stage")) {
			setSelectedAnnotationId(null);
			setEditingSelected(false);
		}
		if (!canPan || canSelectRegion || event.pointerType !== "mouse" || event.button !== 0) return;
		const element = event.currentTarget;
		const bounds = element.getBoundingClientRect();
		if (event.clientX - bounds.left >= element.clientWidth || event.clientY - bounds.top >= element.clientHeight)
			return;
		event.preventDefault();
		element.setPointerCapture(event.pointerId);
		dragRef.current = {
			pointerId: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			left: element.scrollLeft,
			top: element.scrollTop,
		};
		setDragging(true);
	};
	const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		event.currentTarget.scrollLeft = drag.left - (event.clientX - drag.x);
		event.currentTarget.scrollTop = drag.top - (event.clientY - drag.y);
	};
	const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
		if (dragRef.current?.pointerId !== event.pointerId) return;
		dragRef.current = null;
		setDragging(false);
	};
	const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
		if (annotateMode || pendingRegion || selectedAnnotationId) return;
		if (
			(event.target as HTMLElement | null)?.closest(
				".gui-filepane-preview-image-popover, .gui-filepane-preview-image-saved, .gui-filepane-preview-image-dock",
			)
		)
			return;
		if (scale === null) {
			zoomTo(1, event.clientX, event.clientY);
			return;
		}
		setScale(null);
	};

	const imagePointFromEvent = (event: React.PointerEvent<HTMLDivElement>): { x: number; y: number } | null => {
		const image = imageRef.current;
		if (!image) return null;
		const rect = image.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return null;
		return {
			x: clamp01((event.clientX - rect.left) / rect.width),
			y: clamp01((event.clientY - rect.top) / rect.height),
		};
	};

	const handleRegionPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
		if (
			(event.target as HTMLElement | null)?.closest(
				".gui-filepane-preview-image-popover, .gui-filepane-preview-image-saved",
			)
		)
			return;
		if (selectedAnnotationId) {
			setSelectedAnnotationId(null);
			setEditingSelected(false);
		}
		if (!canSelectRegion || event.button !== 0) return;
		const point = imagePointFromEvent(event);
		if (!point) return;
		event.preventDefault();
		event.stopPropagation();
		event.currentTarget.setPointerCapture(event.pointerId);
		setPendingRegion(null);
		setCommentDraft("");
		const next: RegionDragState = {
			pointerId: event.pointerId,
			startX: point.x,
			startY: point.y,
			currentX: point.x,
			currentY: point.y,
		};
		regionDragRef.current = next;
		setRegionDrag(next);
	};

	const handleRegionPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
		const drag = regionDragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		const point = imagePointFromEvent(event);
		if (!point) return;
		event.stopPropagation();
		const next: RegionDragState = { ...drag, currentX: point.x, currentY: point.y };
		regionDragRef.current = next;
		setRegionDrag(next);
	};

	const handleRegionPointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
		const drag = regionDragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		event.stopPropagation();
		regionDragRef.current = null;
		setRegionDrag(null);
		const image = imageRef.current;
		const rect = rectFromDrag(drag);
		if (!image || rect.width * image.clientWidth < 8 || rect.height * image.clientHeight < 8) {
			return;
		}
		setPendingRegion(rect);
		setCommentDraft("");
	};

	const cancelPendingRegion = (): void => {
		setPendingRegion(null);
		setCommentDraft("");
	};

	const submitRegionComment = (): void => {
		if (!pendingRegion || !onQuoteRegion) return;
		const trimmed = commentDraft.trim();
		if (!trimmed) return;
		const cropDataUrl = imageRef.current ? imageElementToDataUrl(imageRef.current, pendingRegion) : null;
		onQuoteRegion(
			{
				x: Number(pendingRegion.x.toFixed(4)),
				y: Number(pendingRegion.y.toFixed(4)),
				width: Number(pendingRegion.width.toFixed(4)),
				height: Number(pendingRegion.height.toFixed(4)),
				...(natural ? { naturalWidth: natural.width, naturalHeight: natural.height } : {}),
			},
			trimmed,
			cropDataUrl,
		);
		cancelPendingRegion();
	};

	const activeDraftRect = regionDrag ? rectFromDrag(regionDrag) : pendingRegion;
	const popoverContentKey = pendingRegion
		? "draft"
		: selectedAnnotation
			? `${selectedAnnotation.id}:${editingSelected ? "edit" : "view"}`
			: "closed";

	const micButton = rpc ? (
		<button
			type="button"
			className={`gui-filepane-preview-image-mic${dictation.phase === "recording" ? " is-recording" : ""}`}
			title={
				dictation.phase === "recording"
					? t("settings.previewImageStopDictation")
					: dictation.phase === "transcribing"
						? t("settings.previewImageTranscribing")
						: t("settings.voiceInput")
			}
			aria-label={
				dictation.phase === "recording" ? t("settings.previewImageStopDictation") : t("settings.voiceInput")
			}
			aria-pressed={dictation.phase === "recording"}
			disabled={dictation.phase === "transcribing"}
			onClick={() => dictation.toggle()}
		>
			{dictation.phase === "transcribing" ? (
				<Loader2 size={14} className="animate-spin" />
			) : dictation.phase === "recording" ? (
				<MicOff size={14} />
			) : (
				<Mic size={14} />
			)}
		</button>
	) : null;

	return (
		<div className="gui-filepane-preview-image">
			{editMode === "sketch" ? (
				<Suspense fallback={<div className="gui-pdf-status">{t("settings.previewImageLoadingSketchpad")}</div>}>
					<SketchPad
						inline
						initialImage={src}
						onClose={() => setEditMode("preview")}
						onDone={(dataUrl, scene) => {
							onEditedImage?.(dataUrl, scene);
							setEditMode("preview");
						}}
					/>
				</Suspense>
			) : (
				<div ref={bodyRef} className="gui-filepane-preview-image-body">
					<div
						ref={viewportRef}
						className={`gui-filepane-preview-image-viewport${canPan && !canSelectRegion ? (dragging ? " is-dragging" : " is-pannable") : ""}${canSelectRegion ? " is-annotating" : ""}`}
						onPointerDown={handlePointerDown}
						onPointerMove={handlePointerMove}
						onPointerUp={handlePointerEnd}
						onPointerCancel={handlePointerEnd}
						onDoubleClick={handleDoubleClick}
					>
						<div className={`gui-filepane-preview-image-inner${scale === null ? " is-fit" : " is-zoomed"}`}>
							{(canSelectRegion || natural) && (
								<div className="gui-filepane-preview-image-hint">
									{canSelectRegion && <span>{t("settings.previewImageRegionHint")}</span>}
									{canSelectRegion && natural && (
										<span className="gui-filepane-preview-image-hint-dot">·</span>
									)}
									{natural && (
										<span className="gui-filepane-preview-image-hint-size">
											{natural.width} × {natural.height}
										</span>
									)}
								</div>
							)}
							<div
								className="gui-filepane-preview-image-stage"
								onPointerDown={handleRegionPointerDown}
								onPointerMove={handleRegionPointerMove}
								onPointerUp={handleRegionPointerEnd}
								onPointerCancel={handleRegionPointerEnd}
							>
								<img
									ref={imageRef}
									key={src}
									src={src}
									alt={name}
									draggable={false}
									onLoad={event => {
										const image = event.currentTarget;
										setNatural({ width: image.naturalWidth, height: image.naturalHeight });
									}}
									style={
										scale !== null && natural
											? { width: natural.width * scale, height: natural.height * scale }
											: undefined
									}
									className="gui-filepane-preview-image-img"
								/>
								{annotations.map((item, idx) => {
									const isSelected = item.id === selectedAnnotationId;
									return (
										<button
											key={item.id}
											ref={el => {
												boxRefs.current.set(item.id, el);
											}}
											type="button"
											className={`gui-filepane-preview-image-saved${isSelected ? " is-selected" : ""}`}
											style={{
												left: `${item.anchor.x * 100}%`,
												top: `${item.anchor.y * 100}%`,
												width: `${item.anchor.width * 100}%`,
												height: `${item.anchor.height * 100}%`,
											}}
											title={item.comment}
											aria-label={t("settings.previewImageAnnotationLabel", {
												index: idx + 1,
												comment: item.comment,
											})}
											aria-pressed={isSelected}
											onPointerDown={event => event.stopPropagation()}
											onClick={event => {
												event.stopPropagation();
												cancelPendingRegion();
												setSelectedAnnotationId(curr => (curr === item.id ? null : item.id));
												setEditingSelected(false);
												setEditDraft(item.comment);
											}}
										>
											<span className="gui-filepane-preview-image-badge">#{idx + 1}</span>
										</button>
									);
								})}
								{activeDraftRect && (
									<div
										className="gui-filepane-preview-image-selection"
										style={{
											left: `${activeDraftRect.x * 100}%`,
											top: `${activeDraftRect.y * 100}%`,
											width: `${activeDraftRect.width * 100}%`,
											height: `${activeDraftRect.height * 100}%`,
										}}
									/>
								)}
							</div>
						</div>
					</div>

					{/* Single reused liquid-glass annotation popover — clamped inside body and glides between annotations. */}
					<div
						ref={popoverRef}
						className={`gui-filepane-preview-image-popover gui-liquid-glass gui-pane-thick${popoverOpen && popoverPos ? " is-open" : ""}${popoverGliding ? " is-gliding" : ""}`}
						data-placement={popoverPos?.placement ?? "below"}
						aria-hidden={!popoverOpen}
						style={
							popoverPos
								? { transform: `translate3d(${popoverPos.x}px, ${popoverPos.y}px, 0)` }
								: { transform: "translate3d(-9999px, -9999px, 0)" }
						}
						onPointerDown={event => event.stopPropagation()}
						onClick={event => event.stopPropagation()}
					>
						{popoverOpen && (
							<div key={popoverContentKey} className="gui-filepane-preview-image-popover-content">
								{pendingRegion && onQuoteRegion ? (
									<>
										<textarea
											ref={commentInputRef}
											className="gui-filepane-preview-image-card-input"
											rows={2}
											placeholder={t("annotation.commentPlaceholder")}
											value={commentDraft}
											onChange={event => setCommentDraft(event.target.value)}
											onKeyDown={event => {
												if (event.key === "Escape") {
													event.preventDefault();
													cancelPendingRegion();
												} else if (event.key === "Enter" && !event.shiftKey) {
													event.preventDefault();
													submitRegionComment();
												}
											}}
										/>
										<div className="gui-filepane-preview-image-card-actions">
											<button
												type="button"
												className="gui-filepane-preview-image-card-ghost"
												onClick={cancelPendingRegion}
											>
												{t("settings.cancel")}
											</button>
											<div className="gui-filepane-preview-image-card-right">
												{micButton}
												<button
													type="button"
													className="gui-filepane-preview-image-card-primary"
													disabled={!commentDraft.trim()}
													onClick={submitRegionComment}
												>
													{t("settings.previewImageAddAnnotation")}
												</button>
											</div>
										</div>
									</>
								) : selectedAnnotation ? (
									editingSelected ? (
										<>
											<textarea
												ref={editInputRef}
												className="gui-filepane-preview-image-card-input"
												rows={2}
												value={editDraft}
												placeholder={t("annotation.commentPlaceholder")}
												onChange={event => setEditDraft(event.target.value)}
												onKeyDown={event => {
													if (event.key === "Escape") {
														event.preventDefault();
														setEditingSelected(false);
													} else if (event.key === "Enter" && !event.shiftKey) {
														event.preventDefault();
														if (editDraft.trim()) {
															onUpdateAnnotation?.(selectedAnnotation.id, editDraft.trim());
															setEditingSelected(false);
														}
													}
												}}
											/>
											<div className="gui-filepane-preview-image-card-actions">
												<button
													type="button"
													className="gui-filepane-preview-image-card-ghost"
													onClick={() => setEditingSelected(false)}
												>
													{t("settings.cancel")}
												</button>
												<div className="gui-filepane-preview-image-card-right">
													{micButton}
													<button
														type="button"
														className="gui-filepane-preview-image-card-primary"
														disabled={!editDraft.trim()}
														onClick={() => {
															if (!editDraft.trim()) return;
															onUpdateAnnotation?.(selectedAnnotation.id, editDraft.trim());
															setEditingSelected(false);
														}}
													>
														{t("general.save")}
													</button>
												</div>
											</div>
										</>
									) : (
										<>
											<div className="gui-filepane-preview-image-card-head">
												<span className="gui-filepane-preview-image-card-tag">
													#{selectedAnnotationIndex + 1}
												</span>
												<div className="gui-filepane-preview-image-card-text">
													{selectedAnnotation.comment || t("annotation.commentPlaceholder")}
												</div>
											</div>
											<div className="gui-filepane-preview-image-card-actions">
												<button
													type="button"
													className="gui-filepane-preview-image-card-ghost"
													onClick={() => {
														onRemoveAnnotation?.(selectedAnnotation.id);
														setSelectedAnnotationId(null);
													}}
												>
													{t("settings.delete")}
												</button>
												<button
													type="button"
													className="gui-filepane-preview-image-card-primary"
													onClick={() => {
														setEditDraft(selectedAnnotation.comment);
														setEditingSelected(true);
													}}
												>
													{t("settings.previewImageEditComment")}
												</button>
											</div>
										</>
									)
								) : null}
							</div>
						)}
					</div>

					{/* Unified bottom-center floating liquid-glass dock */}
					<div
						className="gui-filepane-preview-image-dock gui-liquid-glass gui-pane-regular"
						role="toolbar"
						aria-label={t("settings.previewImageActions")}
					>
						<button
							type="button"
							className="gui-filepane-preview-image-dock-btn"
							disabled={!natural}
							title={t("settings.previewImageZoomOut")}
							aria-label={t("settings.previewImageZoomOut")}
							onClick={() => zoomAtCenter(stepImageScale(shownScale, -1))}
						>
							<Minus size={14} />
						</button>
						<button
							type="button"
							className="gui-filepane-preview-image-dock-readout"
							title={scale === null ? t("settings.previewImageZoomToActualSize") : t("settings.previewImageFit")}
							onClick={() => {
								if (scale === null) zoomAtCenter(1);
								else setScale(null);
							}}
						>
							{Math.round(shownScale * 100)}%
						</button>
						<button
							type="button"
							className="gui-filepane-preview-image-dock-btn"
							disabled={!natural}
							title={t("settings.previewImageZoomIn")}
							aria-label={t("settings.previewImageZoomIn")}
							onClick={() => zoomAtCenter(stepImageScale(shownScale, 1))}
						>
							<Plus size={14} />
						</button>
						<span className="gui-filepane-preview-image-dock-sep" aria-hidden />
						<button
							type="button"
							className="gui-filepane-preview-image-dock-btn"
							aria-pressed={scale === null}
							title={t("settings.previewImageFit")}
							aria-label={t("settings.previewImageFit")}
							onClick={() => setScale(null)}
						>
							<Maximize size={13} />
						</button>
						{onQuoteRegion && (
							<button
								type="button"
								className="gui-filepane-preview-image-dock-btn"
								aria-pressed={annotateMode}
								title={t("settings.previewImageAnnotateRegion")}
								aria-label={t("settings.previewImageAnnotateRegion")}
								onClick={() => setAnnotateMode(prev => !prev)}
							>
								<MessageSquarePlus size={13} />
							</button>
						)}
						<button
							type="button"
							className="gui-filepane-preview-image-dock-btn"
							title={t("settings.previewImageSketchpad")}
							aria-label={t("settings.previewImageSketchpad")}
							onClick={() => {
								cancelPendingRegion();
								setSelectedAnnotationId(null);
								setEditingSelected(false);
								setEditMode("sketch");
							}}
						>
							<PenTool size={13} />
						</button>
						{onOpenLightbox && (
							<button
								type="button"
								className="gui-filepane-preview-image-dock-btn"
								title={t("settings.previewImageExpand")}
								aria-label={t("settings.previewImageExpand")}
								onClick={() => onOpenLightbox(imageRef.current)}
							>
								<Expand size={13} />
							</button>
						)}
					</div>
				</div>
			)}
		</div>
	);
}
