import { type BlinkStage, blinkStageAt } from "@musepi/client-core/src/lib/companion-motion";
import {
	buildPixelPetCycleFrames,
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
	return Boolean(el && (!el.isConnected || el.closest("[hidden], [inert]")));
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
	className = "",
	style,
	alt,
}: {
	pet: PixelPetDefinition;
	state?: PixelPetFrameName;
	size?: number;
	paused?: boolean;
	className?: string;
	style?: CSSProperties;
	alt?: string;
}): ReactNode {
	const cycle = useMemo(() => buildPixelPetCycleFrames(pet, state), [pet, state]);
	const imgRef = useRef<HTMLImageElement | null>(null);
	const [frameIdx, setFrameIdx] = useState(0);
	const [blinkStage, setBlinkStage] = useState<BlinkStage>("open");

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
		let timer = 0;
		let current = 0;
		let cancelled = false;
		const tick = (): void => {
			if (cancelled) return;
			const waitMs = cycle.durationsMs[current] ?? 420;
			timer = window.setTimeout(() => {
				if (cancelled) return;
				if (!document.hidden && !prefersReducedMotion() && !isHiddenSubtree(imgRef.current)) {
					current = (current + 1) % cycle.urls.length;
					setFrameIdx(current);
				}
				tick();
			}, waitMs);
		};
		tick();
		return () => {
			cancelled = true;
			if (timer) window.clearTimeout(timer);
		};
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
			width={size}
			height={size}
			className={`gui-pixel-stage${animClass}${className ? ` ${className}` : ""}`}
			style={{
				width: size,
				height: size,
				imageRendering: "pixelated",
				objectFit: "contain",
				...blinkStyle,
				...style,
			}}
			draggable={false}
			data-pixel-pet={pet.id}
			data-pixel-state={state}
			data-blink-stage={blinkStage}
		/>
	);
}
