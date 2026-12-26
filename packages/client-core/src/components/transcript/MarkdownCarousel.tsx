import { ChevronLeft, ChevronRight } from "lucide-react";
import type {
	KeyboardEvent as ReactKeyboardEvent,
	MouseEvent as ReactMouseEvent,
	ReactNode,
	TouchEvent as ReactTouchEvent,
} from "react";
import { useCallback, useRef, useState } from "react";
import { getLocaleSnapshot } from "../../i18n/index.js";
import { extractSingleImageAlt } from "./markdown-shared";
import "./markdown.css";

export interface MarkdownCarouselProps {
	slides: readonly string[];
	/** Render one slide's Markdown body using the host Markdown pipeline. */
	renderSlide: (slideMarkdown: string, index: number) => ReactNode;
	/** Optional image preview / lightbox handler (used to stop duplicate bubbling). */
	onImagePreview?: (img: HTMLImageElement) => void;
}

const SWIPE_THRESHOLD_PX = 40;

/**
 * Interactive multi-slide Markdown carousel for fenced `carousel` blocks
 * (`<!-- slide -->` delimiter). Supports Prev/Next pill controls, dot
 * indicators, slide counter (`1 / N`), Left/Right keyboard navigation when
 * focused, horizontal touch swipe on mobile/HarmonyOS, automatic italic
 * alt captions for standalone images, and clean lightbox image clicks.
 */
export function MarkdownCarousel({ slides, renderSlide, onImagePreview }: MarkdownCarouselProps): ReactNode {
	const [activeIndex, setActiveIndex] = useState(0);
	const touchStartRef = useRef<{ x: number; y: number } | null>(null);

	const total = slides.length;
	const safeIndex = total === 0 ? 0 : Math.min(activeIndex, total - 1);

	const goPrev = useCallback((): void => {
		if (total <= 1) return;
		setActiveIndex(prev => (prev - 1 + total) % total);
	}, [total]);

	const goNext = useCallback((): void => {
		if (total <= 1) return;
		setActiveIndex(prev => (prev + 1) % total);
	}, [total]);

	const onKeyDown = useCallback(
		(event: ReactKeyboardEvent<HTMLDivElement>): void => {
			if (total <= 1) return;
			const target = event.target as HTMLElement | null;
			if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
			switch (event.key) {
				case "ArrowLeft":
					event.preventDefault();
					goPrev();
					break;
				case "ArrowRight":
					event.preventDefault();
					goNext();
					break;
				case "Home":
					event.preventDefault();
					setActiveIndex(0);
					break;
				case "End":
					event.preventDefault();
					setActiveIndex(total - 1);
					break;
				default:
					break;
			}
		},
		[goNext, goPrev, total],
	);

	const onTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>): void => {
		const touch = event.touches[0];
		if (!touch) return;
		touchStartRef.current = { x: touch.clientX, y: touch.clientY };
	}, []);

	const onTouchEnd = useCallback(
		(event: ReactTouchEvent<HTMLDivElement>): void => {
			const start = touchStartRef.current;
			touchStartRef.current = null;
			if (!start || total <= 1) return;
			const touch = event.changedTouches[0];
			if (!touch) return;
			const dx = touch.clientX - start.x;
			const dy = touch.clientY - start.y;
			if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy) * 1.2) {
				if (dx < 0) goNext();
				else goPrev();
			}
		},
		[goNext, goPrev, total],
	);

	const onStageClick = useCallback(
		(event: ReactMouseEvent<HTMLDivElement>): void => {
			// Inner <Markdown> already invokes onImagePreview for clicked <img>;
			// stop propagation here so an outer <Markdown> never fires it twice.
			if (!onImagePreview) return;
			const target = event.target as HTMLElement | null;
			if (target?.closest("img")) {
				event.stopPropagation();
			}
		},
		[onImagePreview],
	);

	if (total === 0) return null;

	const currentSlide = slides[safeIndex] ?? "";
	const autoCaption = extractSingleImageAlt(currentSlide);
	const isZh = getLocaleSnapshot().toLowerCase().startsWith("zh");
	const prevLabel = isZh ? "上一张" : "Prev";
	const nextLabel = isZh ? "下一张" : "Next";
	const regionLabel = isZh ? "幻灯片轮播" : "Slide carousel";
	const slideAriaLabel = (idx: number): string =>
		isZh ? `第 ${idx + 1} 张，共 ${total} 张` : `Slide ${idx + 1} of ${total}`;

	return (
		<div
			className="tr-md-carousel"
			role="region"
			aria-roledescription="carousel"
			aria-label={regionLabel}
			tabIndex={0}
			onKeyDown={onKeyDown}
			onTouchStart={onTouchStart}
			onTouchEnd={onTouchEnd}
		>
			<div className="tr-md-carousel-stage" onClick={onStageClick}>
				<div key={safeIndex} className="tr-md-carousel-slide" aria-live="polite">
					{renderSlide(currentSlide, safeIndex)}
					{autoCaption && <p className="tr-md-carousel-caption">{autoCaption}</p>}
				</div>
			</div>
			<div className="tr-md-carousel-controls">
				<button
					type="button"
					className="tr-md-carousel-btn tr-md-carousel-btn--prev"
					disabled={total <= 1}
					aria-label={prevLabel}
					onClick={goPrev}
				>
					<ChevronLeft size={14} aria-hidden="true" />
					<span>{prevLabel}</span>
				</button>
				<div className="tr-md-carousel-mid">
					<div className="tr-md-carousel-dots" role="tablist" aria-label={regionLabel}>
						{slides.map((_, idx) => (
							<button
								key={idx}
								type="button"
								role="tab"
								aria-selected={idx === safeIndex}
								aria-current={idx === safeIndex ? "true" : undefined}
								aria-label={slideAriaLabel(idx)}
								className={`tr-md-carousel-dot${idx === safeIndex ? " tr-md-carousel-dot--active" : ""}`}
								onClick={() => setActiveIndex(idx)}
							/>
						))}
					</div>
					<span className="tr-md-carousel-counter">
						{safeIndex + 1} / {total}
					</span>
				</div>
				<button
					type="button"
					className="tr-md-carousel-btn tr-md-carousel-btn--next"
					disabled={total <= 1}
					aria-label={nextLabel}
					onClick={goNext}
				>
					<span>{nextLabel}</span>
					<ChevronRight size={14} aria-hidden="true" />
				</button>
			</div>
		</div>
	);
}
