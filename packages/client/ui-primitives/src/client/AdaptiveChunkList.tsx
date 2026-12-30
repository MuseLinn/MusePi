import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface AdaptiveChunkGridProps<T> {
	readonly items: readonly T[];
	readonly getKey: (item: T, index: number) => string;
	readonly renderItem: (item: T, index: number) => ReactNode;
	/** CSS class applied to the grid container (e.g. `"gui-plugin-cards"` or `"gui-cap-grid"`). */
	readonly className: string;
	/** Below or equal to this count, items render directly with zero windowing overhead. */
	readonly threshold?: number;
	/** Number of items per observed chunk when windowing activates. */
	readonly chunkSize?: number;
	/** Initial chunks always mounted eagerly so the first screen never flashes blank. */
	readonly eagerChunks?: number;
	/** Pre-mount margin around the scroll viewport (`IntersectionObserver.rootMargin`). */
	readonly rootMargin?: string;
	/** Fallback height (px) for unmeasured off-screen chunks before first paint. */
	readonly estimateChunkHeight?: number;
	/** Vertical gap between chunk containers (matches grid row gap). */
	readonly chunkGap?: number;
}

function findScrollParent(node: HTMLElement | null): HTMLElement | null {
	let cur = node?.parentElement ?? null;
	while (cur) {
		const style = getComputedStyle(cur);
		if (/(auto|scroll)/.test(style.overflowY)) return cur;
		cur = cur.parentElement;
	}
	return null;
}

function ChunkSlot<T>({
	chunk,
	startIndex,
	getKey,
	renderItem,
	className,
	eager,
	rootMargin,
	estimateChunkHeight,
	getRoot,
}: {
	chunk: readonly T[];
	startIndex: number;
	getKey: (item: T, index: number) => string;
	renderItem: (item: T, index: number) => ReactNode;
	className: string;
	eager: boolean;
	rootMargin: string;
	estimateChunkHeight: number;
	getRoot: () => HTMLElement | null;
}): ReactNode {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const canObserve = typeof IntersectionObserver === "function";
	const [active, setActive] = useState(() => eager || !canObserve);
	const [measuredHeight, setMeasuredHeight] = useState<number>(estimateChunkHeight);

	useEffect(() => {
		if (!canObserve) {
			setActive(true);
			return;
		}
		const el = hostRef.current;
		if (!el) return;
		const root = getRoot();
		const observer = new IntersectionObserver(
			entries => {
				const hit = entries[0];
				if (!hit) return;
				if (hit.isIntersecting) {
					setActive(true);
				} else if (!eager) {
					// Keep the last rendered height so unmounting off-screen rows never
					// collapses the scrollbar or shifts the user's scroll position.
					const h = el.offsetHeight;
					if (h > 0) setMeasuredHeight(h);
					setActive(false);
				}
			},
			{ root, rootMargin },
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, [canObserve, eager, rootMargin, getRoot]);

	useEffect(() => {
		if (!active) return;
		const el = hostRef.current;
		if (!el) return;
		const h = el.offsetHeight;
		if (h > 0 && Math.abs(h - measuredHeight) > 8) {
			setMeasuredHeight(h);
		}
	}, [active, chunk.length, measuredHeight]);

	if (!active) {
		return <div ref={hostRef} style={{ height: measuredHeight, gridColumn: "1 / -1" }} aria-hidden="true" />;
	}
	return (
		<div
			ref={hostRef}
			className={className}
			style={{ gridColumn: "1 / -1", marginTop: 0, paddingTop: 0, paddingBottom: 0 }}
		>
			{chunk.map((item, offset) => {
				const index = startIndex + offset;
				return <Fragment key={getKey(item, index)}>{renderItem(item, index)}</Fragment>;
			})}
		</div>
	);
}

/**
 * Adaptive chunk-windowed grid/list primitive for responsive multi-column card
 * surfaces inside any ancestor scroller. Small collections (`<= threshold`)
 * render directly with zero wrapper or observer cost; large collections split
 * into `chunkSize` bands that mount/unmount via `IntersectionObserver` while
 * preserving measured heights and leaving outer hover shadows unclipped.
 */
export function AdaptiveChunkGrid<T>({
	items,
	getKey,
	renderItem,
	className,
	threshold = 24,
	chunkSize = 12,
	eagerChunks = 2,
	rootMargin = "520px 0px",
	estimateChunkHeight = 360,
	chunkGap = 10,
}: AdaptiveChunkGridProps<T>): ReactNode {
	const rootRef = useRef<HTMLDivElement | null>(null);
	const scrollRootRef = useRef<HTMLElement | null | undefined>(undefined);
	const getRoot = useCallback((): HTMLElement | null => {
		if (scrollRootRef.current === undefined) {
			scrollRootRef.current = findScrollParent(rootRef.current);
		}
		return scrollRootRef.current;
	}, []);

	const chunks = useMemo(() => {
		if (items.length <= threshold || chunkSize <= 0) return null;
		const out: Array<{ start: number; rows: readonly T[] }> = [];
		for (let i = 0; i < items.length; i += chunkSize) {
			out.push({ start: i, rows: items.slice(i, i + chunkSize) });
		}
		return out;
	}, [items, threshold, chunkSize]);

	if (chunks === null) {
		return (
			<div className={className}>
				{items.map((item, index) => (
					<Fragment key={getKey(item, index)}>{renderItem(item, index)}</Fragment>
				))}
			</div>
		);
	}

	return (
		<div
			ref={rootRef}
			className="gui-adaptive-chunk-stack"
			style={{ display: "flex", flexDirection: "column", gap: chunkGap }}
		>
			{chunks.map((chunk, chunkIndex) => (
				<ChunkSlot
					key={`chunk:${chunk.start}`}
					chunk={chunk.rows}
					startIndex={chunk.start}
					getKey={getKey}
					renderItem={renderItem}
					className={className}
					eager={chunkIndex < eagerChunks}
					rootMargin={rootMargin}
					estimateChunkHeight={estimateChunkHeight}
					getRoot={getRoot}
				/>
			))}
		</div>
	);
}
