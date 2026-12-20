import type { CSSProperties, ReactNode, RefObject } from "react";
import { useEffect, useRef } from "react";

/**
 * Dot-matrix audio level meter (9×3 pixel read): column weights mirror a
 * symmetric arc, row thresholds make loud speech light the top row first
 * at the center — the same dot-scope language as the splash orb, drawn
 * with transform/opacity only.
 *
 * Two drive modes:
 * - `level` prop: the CSS custom property follows the prop (10 Hz HUD
 *   state pushes fill in through the CSS transition).
 * - `levelRef`: a private rAF loop lerps a display value toward the ref
 *   (fast attack, slow release ballistics) and writes only the custom
 *   property — the surrounding React tree never re-renders per tick.
 *   This is the composer path, where the mic level arrives ~12×/s.
 */

const COL_WEIGHTS = [0.55, 0.8, 1, 0.9, 1, 0.9, 1, 0.8, 0.55];
const ROW_OFFSETS = [1.1, 0.55, 0]; // top, middle, bottom thresholds
const DOTS = ROW_OFFSETS.flatMap(t => COL_WEIGHTS.map(w => ({ w, t })));

function shapeLevel(raw: number): number {
	const clamped = Math.min(1, Math.max(0, raw));
	return clamped > 0.012 ? Math.min(1, clamped ** 0.65 * 1.28) : 0;
}

export function DotLevelMeter({
	level,
	levelRef,
	small = false,
	className,
}: {
	/** 0..1 display level (prop-driven surfaces). */
	level?: number;
	/** Live level source (ref-driven surfaces; wins over `level`). */
	levelRef?: RefObject<number>;
	small?: boolean;
	className?: string;
}): ReactNode {
	const rootRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!levelRef) return;
		let raf = 0;
		let display = 0;
		let last = performance.now();
		const loop = (now: number): void => {
			const dt = Math.min(50, now - last) / 16.7;
			last = now;
			const target = shapeLevel(levelRef.current ?? 0);
			const k = target > display ? 0.52 : 0.14;
			display += (target - display) * Math.min(1, k * dt);
			rootRef.current?.style.setProperty("--voice-level", display.toFixed(3));
			raf = requestAnimationFrame(loop);
		};
		raf = requestAnimationFrame(loop);
		return () => cancelAnimationFrame(raf);
	}, [levelRef]);

	const style =
		level !== undefined && !levelRef
			? ({ "--voice-level": shapeLevel(level).toFixed(3) } as CSSProperties)
			: undefined;

	return (
		<div
			ref={rootRef}
			className={`gui-dotlevel${small ? " gui-dotlevel--sm" : ""}${className ? ` ${className}` : ""}`}
			style={style}
			aria-hidden="true"
		>
			{DOTS.map((dot, index) => (
				<span
					key={index}
					className="gui-dotlevel-dot"
					style={{ "--dot-w": dot.w, "--dot-t": dot.t } as CSSProperties}
				/>
			))}
		</div>
	);
}
