import { type BlinkStage, blinkStageAt } from "@musepi/client-core/src/lib/companion-motion";
import {
	buildPixelPetCycleFrames,
	integerPixelPetSize,
	type PixelPetDefinition,
	type PixelPetFrameName,
} from "@musepi/client-core/src/lib/pixel-pets";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

const IDLE_BLINK_PERIOD_MS = 4200;
const BLINK_TICK_MS = 65;
const BLINK_STAGE_SCALE_Y: Record<BlinkStage, number> = { open: 1, half: 0.93, closed: 0.86 };

function prefersReducedMotion(): boolean {
	if (typeof window === "undefined") return false;
	if (document.documentElement.classList.contains("gui-motion-off")) return true;
	try {
		return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	} catch {
		return false;
	}
}

function isHiddenSubtree(el: HTMLElement | null): boolean {
	return Boolean(
		el &&
		(!el.isConnected ||
			el.closest("[hidden], [inert]") ||
			el.closest("[data-offscreen='true'], [data-paused='true']")),
	);
}

interface BlinkSubscriber {
	start: number;
	last: BlinkStage;
	isHidden: () => boolean;
	onStage: (next: BlinkStage) => void;
}

const blinkSubscribers = new Set<BlinkSubscriber>();
let blinkTimer = 0;

function ensureBlinkTicker(): void {
	if (blinkTimer || typeof window === "undefined" || blinkSubscribers.size === 0) return;
	blinkTimer = window.setInterval(() => {
		if (blinkSubscribers.size === 0) {
			window.clearInterval(blinkTimer);
			blinkTimer = 0;
			return;
		}
		if (document.hidden || prefersReducedMotion()) return;
		const now = performance.now();
		for (const sub of blinkSubscribers) {
			if (sub.isHidden()) continue;
			const next = blinkStageAt(now - sub.start, IDLE_BLINK_PERIOD_MS);
			if (next !== sub.last) {
				sub.last = next;
				sub.onStage(next);
			}
		}
	}, BLINK_TICK_MS);
}

function subscribeBlink(sub: BlinkSubscriber): () => void {
	blinkSubscribers.add(sub);
	ensureBlinkTicker();
	return () => {
		blinkSubscribers.delete(sub);
		if (blinkSubscribers.size === 0 && blinkTimer && typeof window !== "undefined") {
			window.clearInterval(blinkTimer);
			blinkTimer = 0;
		}
	};
}

/**
 * Shared animated renderer for all pixel companions (Settings studio, gallery
 * cards, trigger thumbnail, pixel editor, composer dock, and subagent minis).
 *
 * Cycles crisp integer-grid frames via `buildPixelPetCycleFrames`, shares a
 * single blink clock across all visible idle instances, pauses inside hidden
 * keep-alive tabs / hidden documents, and composes blink `scale` separately
 * from CSS keyframe `transform`.
 */
export function AnimatedPixelPet({
	pet,
	state = "idle",
	size = 44,
	paused = false,
	fill = false,
	className = "",
	style,
	alt,
}: {
	pet: PixelPetDefinition;
	state?: PixelPetFrameName;
	size?: number;
	paused?: boolean;
	/** Fill the host box (composer dock) and snap to an integer pixel scale. */
	fill?: boolean;
	className?: string;
	style?: CSSProperties;
	alt?: string;
}): ReactNode {
	const cycle = useMemo(() => buildPixelPetCycleFrames(pet, state), [pet, state]);
	const imgRef = useRef<HTMLImageElement | null>(null);
	const [frameIdx, setFrameIdx] = useState(0);
	const [blinkStage, setBlinkStage] = useState<BlinkStage>("open");
	const [hostBox, setHostBox] = useState(size);
	const display = integerPixelPetSize(pet, fill ? hostBox : size);

	useEffect(() => {
		if (!fill) {
			setHostBox(size);
			return;
		}
		const node = imgRef.current?.parentElement ?? imgRef.current;
		if (!node || typeof ResizeObserver === "undefined") {
			setHostBox(size);
			return;
		}
		const read = (): void => {
			const box = Math.min(node.clientWidth || size, node.clientHeight || size);
			setHostBox(box > 0 ? box : size);
		};
		read();
		const ro = new ResizeObserver(read);
		ro.observe(node);
		return () => ro.disconnect();
	}, [fill, size]);

	useEffect(() => {
		setBlinkStage("open");
		if (paused || state !== "idle" || typeof window === "undefined" || prefersReducedMotion()) return;
		return subscribeBlink({
			start: performance.now(),
			last: "open",
			isHidden: () => isHiddenSubtree(imgRef.current),
			onStage: setBlinkStage,
		});
	}, [paused, state]);

	useEffect(() => {
		setFrameIdx(0);
		if (paused || cycle.urls.length <= 1 || typeof window === "undefined") return;
		if (prefersReducedMotion()) return;
		return subscribeFrameCycle({
			durationsMs: cycle.durationsMs,
			frameCount: cycle.urls.length,
			isHidden: () => document.hidden || prefersReducedMotion() || isHiddenSubtree(imgRef.current),
			onFrame: setFrameIdx,
		});
	}, [cycle, paused]);

	const src = cycle.urls[frameIdx % cycle.urls.length] ?? cycle.urls[0]!;
	const animClass = paused ? "" : ` gui-pixel-anim--${state}`;
	// CSS individual `scale` composes cleanly on top of `.gui-pixel-anim--*`
	// keyframe `transform` instead of colliding with it.
	const blinkStyle: CSSProperties | undefined =
		blinkStage === "open" ? undefined : { scale: `1 ${BLINK_STAGE_SCALE_Y[blinkStage]}` };
	return (
		<img
			ref={imgRef}
			src={src}
			alt={alt ?? pet.name}
			width={display.width}
			height={display.height}
			className={`gui-pixel-stage${animClass}${fill ? " gui-pixel-stage--fill" : ""}${className ? ` ${className}` : ""}`}
			style={{
				width: display.width,
				height: display.height,
				imageRendering: "pixelated",
				objectFit: "contain",
				...blinkStyle,
				...style,
			}}
			draggable={false}
			data-pixel-pet={pet.id}
			data-pixel-state={state}
			data-pixel-scale={display.scale}
			data-blink-stage={blinkStage}
		/>
	);
}

interface FrameCycleSubscriber {
	durationsMs: readonly number[];
	frameCount: number;
	index: number;
	elapsed: number;
	isHidden: () => boolean;
	onFrame: (next: number) => void;
}

const frameCycleSubscribers = new Set<FrameCycleSubscriber>();
let frameCycleTimer = 0;
const FRAME_CYCLE_TICK_MS = 50;

function ensureFrameCycleTicker(): void {
	if (frameCycleTimer || typeof window === "undefined" || frameCycleSubscribers.size === 0) return;
	frameCycleTimer = window.setInterval(() => {
		if (frameCycleSubscribers.size === 0) {
			window.clearInterval(frameCycleTimer);
			frameCycleTimer = 0;
			return;
		}
		if (document.hidden || prefersReducedMotion()) return;
		for (const sub of frameCycleSubscribers) {
			if (sub.isHidden() || sub.frameCount <= 1) continue;
			sub.elapsed += FRAME_CYCLE_TICK_MS;
			const waitMs = sub.durationsMs[sub.index] ?? 420;
			if (sub.elapsed < waitMs) continue;
			sub.elapsed = 0;
			sub.index = (sub.index + 1) % sub.frameCount;
			sub.onFrame(sub.index);
		}
	}, FRAME_CYCLE_TICK_MS);
}

function subscribeFrameCycle(sub: Omit<FrameCycleSubscriber, "index" | "elapsed">): () => void {
	const entry: FrameCycleSubscriber = { ...sub, index: 0, elapsed: 0 };
	frameCycleSubscribers.add(entry);
	ensureFrameCycleTicker();
	return () => {
		frameCycleSubscribers.delete(entry);
		if (frameCycleSubscribers.size === 0 && frameCycleTimer && typeof window !== "undefined") {
			window.clearInterval(frameCycleTimer);
			frameCycleTimer = 0;
		}
	};
}
