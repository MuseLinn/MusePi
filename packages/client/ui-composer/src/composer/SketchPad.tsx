import type { SketchScene } from "@musepi/client-core/src/lib/sketch-scene";
import { lazy, type ReactNode, Suspense } from "react";

const LazySketchPad = lazy(() => import("./SketchPadImpl").then(mod => ({ default: mod.SketchPadImpl })));

export interface SketchPadProps {
	/** Image (data URL / remote URL) mounted as the editable base layer.
	 *  Ignored when `initialScene` is set — a scene already carries the
	 *  objects, and importing the chip's own PNG on top would paste the
	 *  exported picture (with its baked background) over the live drawing. */
	initialImage?: string | null;
	/** Saved board to reopen (from a board-drawn chip). Restored as live
	 *  strokes, so every object stays individually editable. */
	initialScene?: SketchScene | null;
	/** Embed inside a side-panel tab instead of opening a modal overlay. */
	inline?: boolean;
	/** `scene` is the editable snapshot: the composer stores it on the chip so
	 *  the next click reopens these very strokes instead of the PNG. */
	onDone(dataUrl: string, scene: SketchScene): void;
	onClose(): void;
}

/** Lazy wrapper keeping `konva`, `react-konva`, `react-reconciler`, and
 *  `perfect-freehand` out of the cold-boot renderer bundle until the user
 *  actually opens the sketch board. */
export function SketchPad(props: SketchPadProps): ReactNode {
	return (
		<Suspense fallback={null}>
			<LazySketchPad {...props} />
		</Suspense>
	);
}
