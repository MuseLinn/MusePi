/**
 * A mermaid diagram as React nodes.
 *
 * The diagram's SVG is produced by the host (beautiful-mermaid synchronously,
 * official mermaid when the sync renderer cannot draw the type), but the block
 * wrapper and its toolbar belong to React. Two things follow from that:
 *
 * - A finished diagram is never rebuilt by a stream tick, so its zoom level and
 *   scroll position survive — the string version re-serialized it every frame.
 * - The asynchronous render is awaited HERE, as state, instead of being patched
 *   into the DOM by a MutationObserver watching for placeholders. A block that
 *   knows it is pending cannot be mistaken for a stale one.
 */

import { Check, Copy, Download, Maximize2, Minus, Plus, X, ZoomIn, ZoomOut } from "lucide";
import { MorphIcon } from "morphicons/react";
import {
	type CSSProperties,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import type { MarkdownBlockProps } from "../registry";
import { sanitizeMarkdownHtml, sanitizeMermaidSvg } from "../sanitize";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const ZOOM_STEP = 1.2;

function nextZoom(current: number, factor: number): number {
	const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current * factor));
	// Snap back to exact fit when stepping back across 100% (1 * 1.2 / 1.2).
	return Math.abs(clamped - 1) < 0.02 ? 1 : clamped;
}

function downloadSvgFromContainer(container: HTMLElement | null): void {
	const target = container?.querySelector<SVGElement>("svg");
	if (!target) return;
	const xml = new XMLSerializer().serializeToString(target);
	const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml;charset=utf-8" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = "diagram.svg";
	link.click();
	URL.revokeObjectURL(url);
}

export interface MarkdownMermaidBlockProps extends MarkdownBlockProps {
	/** Source of the diagram, as it was fenced. */
	diagram: string;
	/** Synchronous render (SVG markup, or `<pre>` in ASCII mode). */
	svg: string | null;
	/** True when the sync renderer produced a usable diagram. */
	usable: boolean;
	/** Resolves the diagram when `usable` is false (official mermaid). */
	renderAsync?(source: string): Promise<string>;
	/** Fallback markup when every renderer fails. */
	fallback?(source: string): string;
}

export function MarkdownMermaidBlock(props: MarkdownBlockProps): ReactNode {
	if (props.diagram === undefined) return null;
	return <MermaidBlock {...props} diagram={props.diagram} />;
}

function useScaledDiagram(safeHtml: string | null) {
	const [zoom, setZoom] = useState(1);
	const [baseWidth, setBaseWidth] = useState<number | null>(null);
	const [isSvg, setIsSvg] = useState(true);
	const canvasRef = useRef<HTMLDivElement | null>(null);
	const zoomRef = useRef(1);
	zoomRef.current = zoom;

	// Reset base measurement whenever the rendered markup changes so a newly
	// resolved async diagram measures its own resting width.
	useEffect(() => {
		setBaseWidth(null);
		const el = canvasRef.current;
		if (!el) return;
		setIsSvg(el.querySelector("svg") !== null);
	}, [safeHtml]);

	const zoomBy = useCallback((factor: number): void => {
		const current = zoomRef.current;
		const target = nextZoom(current, factor);
		if (target === 1) {
			zoomRef.current = 1;
			setBaseWidth(null);
			setZoom(1);
			return;
		}
		const svgEl = canvasRef.current?.querySelector<SVGElement>("svg") ?? null;
		if (svgEl) {
			setIsSvg(true);
			if (current === 1) {
				const width = svgEl.getBoundingClientRect().width;
				setBaseWidth(width > 0 ? width : null);
			}
		} else {
			setIsSvg(false);
			setBaseWidth(null);
		}
		zoomRef.current = target;
		setZoom(target);
	}, []);

	const resetZoom = useCallback((): void => {
		zoomRef.current = 1;
		setZoom(1);
		setBaseWidth(null);
	}, []);

	const isZoomed = zoom !== 1;
	const hasMeasuredSvg = isZoomed && isSvg && baseWidth !== null && baseWidth > 0;
	const style = useMemo<CSSProperties | undefined>(() => {
		if (!isZoomed) return undefined;
		if (isSvg && baseWidth !== null && baseWidth > 0) {
			return { "--tr-mm-w": `${Math.round(baseWidth * zoom)}px` } as CSSProperties;
		}
		if (!isSvg) {
			return { zoom };
		}
		return undefined;
	}, [baseWidth, isSvg, isZoomed, zoom]);

	return {
		zoom,
		isZoomed,
		hasMeasuredSvg,
		canvasRef,
		style,
		zoomBy,
		resetZoom,
	};
}

function MermaidBlock({
	diagram,
	svg,
	usable,
	renderAsync,
	fallback,
	labels,
	fly,
	motionDisabled,
}: MarkdownBlockProps & { diagram: string; svg?: string | null; usable?: boolean }): ReactNode {
	const [resolved, setResolved] = useState<string | null>(usable ? (svg ?? null) : null);
	const [failed, setFailed] = useState(false);
	const [copied, setCopied] = useState(false);
	const [copyFailed, setCopyFailed] = useState(false);
	const [full, setFull] = useState(false);
	const copyTimer = useRef<number | null>(null);
	const inlineRef = useRef<HTMLDivElement | null>(null);

	// The type the sync renderer cannot draw resolves once, behind an async
	// renderer; a stale result is dropped by the `live` flag rather than by
	// comparing DOM nodes.
	useEffect(() => {
		if (usable) {
			setResolved(svg ?? null);
			return;
		}
		if (!renderAsync) {
			setFailed(true);
			return;
		}
		let live = true;
		void renderAsync(diagram)
			.then(html => {
				if (live) setResolved(html);
			})
			.catch(() => {
				if (live) setFailed(true);
			});
		return () => {
			live = false;
		};
	}, [diagram, svg, usable, renderAsync]);

	useEffect(
		() => () => {
			if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
		},
		[],
	);

	const copySource = useCallback((): void => {
		void navigator.clipboard.writeText(diagram).then(
			() => {
				setCopied(true);
				setCopyFailed(false);
				if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
				copyTimer.current = window.setTimeout(() => setCopied(false), 1400);
			},
			() => {
				setCopied(false);
				setCopyFailed(true);
				if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
				copyTimer.current = window.setTimeout(() => setCopyFailed(false), 1800);
			},
		);
	}, [diagram]);

	const safeResolved = useMemo(() => (resolved === null ? null : sanitizeMermaidSvg(resolved)), [resolved]);
	const inlineScale = useScaledDiagram(safeResolved);

	const downloadDiagram = useCallback((): void => {
		downloadSvgFromContainer(inlineScale.canvasRef.current);
	}, [inlineScale.canvasRef]);

	const resetLabel = labels.resetZoom ?? "100%";

	if (failed && fallback) {
		return (
			<div className="tr-mermaid-block tr-mermaid-block--failed">
				<p className="tr-mermaid-failed" role="status">
					{labels.diagramFailed ?? labels.renderingDiagram}
				</p>
				<div className="tr-mermaid-bar">
					<button
						type="button"
						className="tr-code-btn tr-mermaid-copy"
						aria-label={copyFailed ? (labels.copyFailed ?? labels.copy) : copied ? labels.copied : labels.copy}
						title={copyFailed ? (labels.copyFailed ?? labels.copy) : copied ? labels.copied : labels.copy}
						onClick={copySource}
					>
						<MorphIcon icon={copied ? Check : Copy} size={14} spring="snappy" />
					</button>
				</div>
				<span dangerouslySetInnerHTML={{ __html: sanitizeMarkdownHtml(fallback(diagram)) }} />
			</div>
		);
	}

	return (
		<div className="tr-mermaid-block" data-zoomed={inlineScale.isZoomed ? "true" : undefined}>
			<div className="tr-mermaid-bar">
				<button
					type="button"
					className="tr-code-btn tr-mermaid-copy"
					aria-label={copyFailed ? (labels.copyFailed ?? labels.copy) : copied ? labels.copied : labels.copy}
					title={copyFailed ? (labels.copyFailed ?? labels.copy) : copied ? labels.copied : labels.copy}
					onClick={copySource}
				>
					<MorphIcon icon={copied ? Check : Copy} size={14} spring="snappy" />
				</button>
				<button
					type="button"
					className="tr-code-btn tr-mermaid-zoom"
					aria-label={labels.zoomOut}
					title={labels.zoomOut}
					disabled={inlineScale.zoom <= MIN_ZOOM}
					onClick={() => inlineScale.zoomBy(1 / ZOOM_STEP)}
				>
					<MorphIcon icon={ZoomOut} size={14} spring="snappy" />
				</button>
				{inlineScale.isZoomed && (
					<button
						type="button"
						className="tr-code-btn tr-mermaid-pct"
						aria-label={resetLabel}
						title={resetLabel}
						onClick={inlineScale.resetZoom}
					>
						{Math.round(inlineScale.zoom * 100)}%
					</button>
				)}
				<button
					type="button"
					className="tr-code-btn tr-mermaid-zoom"
					aria-label={labels.zoomIn}
					title={labels.zoomIn}
					disabled={inlineScale.zoom >= MAX_ZOOM}
					onClick={() => inlineScale.zoomBy(ZOOM_STEP)}
				>
					<MorphIcon icon={ZoomIn} size={14} spring="snappy" />
				</button>
				<button
					type="button"
					className="tr-code-btn tr-mermaid-fs"
					aria-label={labels.expand}
					title={labels.expand}
					onClick={() => setFull(true)}
				>
					<MorphIcon icon={Maximize2} size={14} spring="snappy" />
				</button>
				<button
					type="button"
					className="tr-code-btn tr-mermaid-dl"
					aria-label={labels.download}
					title={labels.download}
					onClick={downloadDiagram}
				>
					<MorphIcon icon={Download} size={14} spring="snappy" />
				</button>
			</div>
			{safeResolved === null ? (
				<div className="tr-mermaid-loading">{labels.renderingDiagram}</div>
			) : (
				<div className="tr-mermaid" ref={inlineRef} data-mermaid-svg={String(diagram.length)}>
					<div
						className="tr-mermaid-canvas"
						ref={inlineScale.canvasRef}
						data-zoomed={inlineScale.hasMeasuredSvg ? "true" : undefined}
						style={inlineScale.style}
						dangerouslySetInnerHTML={{ __html: safeResolved }}
					/>
				</div>
			)}
			{full &&
				safeResolved !== null &&
				createPortal(
					<MermaidFullscreen
						safeHtml={safeResolved}
						labels={labels}
						copied={copied}
						onCopy={copySource}
						onDownload={downloadDiagram}
						originRect={() => inlineRef.current?.getBoundingClientRect() ?? null}
						fly={fly}
						motionDisabled={motionDisabled}
						onClose={() => setFull(false)}
					/>,
					document.body,
				)}
		</div>
	);
}

/**
 * Fullscreen diagram preview, portaled to `document.body` so transcript scroll
 * containers (`container-type: size`, `overflow`, `backdrop-filter`) can never
 * trap or clip `position: fixed`. Shares `.tr-widget-fs` chrome and the
 * shared-element open/close flight with `WidgetFullscreen`, plus a bottom zoom
 * bar matching `ImageLightbox`.
 */
function MermaidFullscreen({
	safeHtml,
	labels,
	copied,
	onCopy,
	onDownload,
	originRect,
	fly,
	motionDisabled,
	onClose,
}: {
	safeHtml: string;
	labels: MarkdownBlockProps["labels"];
	copied: boolean;
	onCopy(): void;
	onDownload(): void;
	originRect(): DOMRect | null;
	fly?: MarkdownBlockProps["fly"];
	motionDisabled?(): boolean;
	onClose(): void;
}): ReactNode {
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const openAnimRef = useRef<Animation | null>(null);
	const closingRef = useRef(false);
	const latestRef = useRef({ originRect, fly, motionDisabled });
	latestRef.current = { originRect, fly, motionDisabled };

	const [flying, setFlying] = useState(false);
	const [morphActive, setMorphActive] = useState(false);
	const [closing, setClosing] = useState(false);

	const scale = useScaledDiagram(safeHtml);
	const resetLabel = labels.resetZoom ?? "100%";

	useLayoutEffect(() => {
		const body = bodyRef.current;
		const { originRect, fly, motionDisabled } = latestRef.current;
		const origin = originRect();
		if (!body || !origin || !fly || (motionDisabled?.() ?? false)) return;
		const anim = fly(body, origin, body.getBoundingClientRect());
		if (!anim) return;
		openAnimRef.current = anim;
		setMorphActive(true);
		setFlying(true);
		anim.onfinish = () => {
			openAnimRef.current = null;
			if (!closingRef.current) setFlying(false);
		};
		return () => {
			anim.cancel();
			if (openAnimRef.current === anim) openAnimRef.current = null;
		};
	}, []);

	const requestClose = useCallback(() => {
		if (closingRef.current) return;
		const body = bodyRef.current;
		const { originRect, fly, motionDisabled } = latestRef.current;
		const origin = originRect();
		if (!body || !origin || !fly || (motionDisabled?.() ?? false)) {
			onClose();
			return;
		}
		const currentVisual = body.getBoundingClientRect();
		if (openAnimRef.current) {
			openAnimRef.current.cancel();
			openAnimRef.current = null;
		}
		const layoutRect = body.getBoundingClientRect();
		const anim = fly(body, origin, layoutRect, { reverse: true, fill: "forwards" });
		if (!anim) {
			onClose();
			return;
		}
		if (Math.abs(currentVisual.width - layoutRect.width) > 1 || Math.abs(currentVisual.top - layoutRect.top) > 1) {
			const totalSpan = Math.abs(layoutRect.width - origin.width) + Math.abs(layoutRect.height - origin.height);
			const remainingSpan =
				Math.abs(currentVisual.width - origin.width) + Math.abs(currentVisual.height - origin.height);
			if (totalSpan > 1) {
				const fractionDone = Math.max(0, Math.min(0.95, 1 - remainingSpan / totalSpan));
				const duration = Number(anim.effect?.getTiming().duration ?? 0);
				if (duration > 0) anim.currentTime = duration * fractionDone;
			}
		}
		closingRef.current = true;
		setClosing(true);
		setFlying(true);
		anim.onfinish = () => onClose();
	}, [onClose]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.preventDefault();
				requestClose();
			} else if (event.key === "+" || event.key === "=") {
				event.preventDefault();
				scale.zoomBy(ZOOM_STEP);
			} else if (event.key === "-") {
				event.preventDefault();
				scale.zoomBy(1 / ZOOM_STEP);
			} else if (event.key === "0") {
				event.preventDefault();
				scale.resetZoom();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [requestClose, scale.resetZoom, scale.zoomBy]);

	useEffect(() => {
		const scroller = scrollRef.current;
		if (!scroller) return;
		const onWheel = (event: WheelEvent): void => {
			if (!(event.ctrlKey || event.metaKey)) return;
			event.preventDefault();
			scale.zoomBy(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
		};
		scroller.addEventListener("wheel", onWheel, { passive: false });
		return () => scroller.removeEventListener("wheel", onWheel);
	}, [scale.zoomBy]);

	return (
		<div
			className={`tr-widget-fs tr-mm-lb${morphActive ? " tr-widget-fs--morph" : ""}${closing ? " tr-widget-fs--closing" : ""}`}
			role="dialog"
			aria-modal="true"
			aria-label={labels.expand}
			data-flying={flying ? "true" : "false"}
			onClick={event => {
				if (event.target === event.currentTarget) requestClose();
			}}
		>
			<div className="tr-widget-fs-backdrop" aria-hidden="true" onClick={requestClose} />
			<div className="tr-mm-lb-actions">
				<button
					type="button"
					className="tr-mm-lb-action"
					aria-label={copied ? labels.copied : labels.copy}
					title={copied ? labels.copied : labels.copy}
					onClick={onCopy}
				>
					<MorphIcon icon={copied ? Check : Copy} size={16} spring="snappy" />
				</button>
				<button
					type="button"
					className="tr-mm-lb-action"
					aria-label={labels.download}
					title={labels.download}
					onClick={onDownload}
				>
					<MorphIcon icon={Download} size={16} spring="snappy" />
				</button>
				<button
					type="button"
					className="tr-mm-lb-action"
					aria-label={labels.close}
					title={labels.close}
					onClick={requestClose}
				>
					<MorphIcon icon={X} size={16} spring="snappy" />
				</button>
			</div>
			<div className="tr-mm-lb-body" ref={bodyRef}>
				<div className="tr-mm-lb-scroll" ref={scrollRef}>
					<div
						className="tr-mm-lb-svg"
						ref={scale.canvasRef}
						data-zoomed={scale.hasMeasuredSvg ? "true" : undefined}
						style={scale.style}
						dangerouslySetInnerHTML={{ __html: safeHtml }}
					/>
				</div>
			</div>
			<div className="tr-mm-lb-zoombar">
				<button
					type="button"
					className="tr-mm-lb-zoombar-btn"
					aria-label={labels.zoomOut}
					title={labels.zoomOut}
					disabled={scale.zoom <= MIN_ZOOM}
					onClick={() => scale.zoomBy(1 / ZOOM_STEP)}
				>
					<MorphIcon icon={Minus} size={14} spring="snappy" />
				</button>
				<button
					type="button"
					className="tr-mm-lb-zoombar-pct"
					aria-label={resetLabel}
					title={resetLabel}
					onClick={scale.resetZoom}
				>
					{Math.round(scale.zoom * 100)}%
				</button>
				<button
					type="button"
					className="tr-mm-lb-zoombar-btn"
					aria-label={labels.zoomIn}
					title={labels.zoomIn}
					disabled={scale.zoom >= MAX_ZOOM}
					onClick={() => scale.zoomBy(ZOOM_STEP)}
				>
					<MorphIcon icon={Plus} size={14} spring="snappy" />
				</button>
				<button
					type="button"
					className="tr-mm-lb-zoombar-btn"
					aria-label={labels.close}
					title={labels.close}
					onClick={requestClose}
				>
					<MorphIcon icon={X} size={14} spring="snappy" />
				</button>
			</div>
		</div>
	);
}
