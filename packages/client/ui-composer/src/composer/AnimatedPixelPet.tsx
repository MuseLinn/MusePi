import { type BlinkStage, blinkStageAt } from "@musepi/client-core/src/lib/companion-motion";
import {
	buildPixelPetCycleFrames,
	type PixelPetDefinition,
	type PixelPetFrameName,
} from "@musepi/client-core/src/lib/pixel-pets";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from "react";

const IDLE_BLINK_PERIOD_MS = 4200;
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

/**
 * Shared animated renderer for all pixel companions (Settings studio, gallery
 * cards, trigger thumbnail, pixel editor, composer dock, and subagent minis).
 *
 * Cycles crisp integer-grid frames via `buildPixelPetCycleFrames`, pauses when
 * the document is hidden, and freezes on frame 0 under reduced motion.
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
	const [frameIdx, setFrameIdx] = useState(0);
	const [blinkStage, setBlinkStage] = useState<BlinkStage>("open");

	useEffect(() => {
		setBlinkStage("open");
		if (paused || state !== "idle" || typeof window === "undefined" || prefersReducedMotion()) return;
		const start = performance.now();
		const id = window.setInterval(() => {
			if (document.hidden || prefersReducedMotion()) return;
			setBlinkStage(blinkStageAt(performance.now() - start, IDLE_BLINK_PERIOD_MS));
		}, 65);
		return () => window.clearInterval(id);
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
				if (!document.hidden && !prefersReducedMotion()) {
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
	const blinkStyle: CSSProperties | undefined =
		blinkStage === "open"
			? undefined
			: { transform: `scaleY(${BLINK_STAGE_SCALE_Y[blinkStage]})`, transformOrigin: "50% 65%" };
	return (
		<img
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
