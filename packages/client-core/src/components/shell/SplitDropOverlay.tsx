import { ArrowLeftRight, Columns2, Maximize2, MessageSquarePlus, Rows2 } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { t } from "../../i18n/index.js";
import type { SplitDropZone } from "../../lib/split-tree";

/** Edge band fraction (28% on each side) that triggers a directional split;
 *  the inner 44% × 44% core triggers a center/replace drop. */
export const SPLIT_DROP_EDGE_RATIO = 0.28;

export interface SplitDropRect {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

export interface SplitDropZoneOptions {
	/** When `false` (e.g. dragging a session onto the pane already displaying it),
	 *  directional split zones (`left/right/top/bottom`) are suppressed. */
	readonly allowDirectionalSplit?: boolean;
	/** When `false`, the center/replace zone is also suppressed. */
	readonly allowCenter?: boolean;
}

/** Whether `draggedSessionId` is allowed to split against `targetSessionId`. */
export function canSplitDropSession(
	draggedSessionId: string | null | undefined,
	targetSessionId: string | null | undefined,
): boolean {
	if (!draggedSessionId) return false;
	if (!targetSessionId) return true;
	return draggedSessionId !== targetSessionId;
}

/**
 * Compute which 4-way split quadrant (or center) a pointer occupies inside
 * `rect`. Returns `null` when the pointer is outside `rect`, `rect` is empty,
 * or the resolved zone is disallowed by `options`.
 *
 * Corner overlaps resolve cleanly to whichever edge the pointer is closest to
 * (normalized by axis length), preventing edge flicker as the cursor moves.
 */
export function computeSplitDropZone(
	clientX: number,
	clientY: number,
	rect: SplitDropRect,
	edgeRatio: number = SPLIT_DROP_EDGE_RATIO,
	options?: SplitDropZoneOptions,
): SplitDropZone | null {
	if (rect.width <= 0 || rect.height <= 0) return null;
	if (
		clientX < rect.left ||
		clientX > rect.left + rect.width ||
		clientY < rect.top ||
		clientY > rect.top + rect.height
	) {
		return null;
	}
	const nx = (clientX - rect.left) / rect.width;
	const ny = (clientY - rect.top) / rect.height;
	const edges: ReadonlyArray<readonly [Exclude<SplitDropZone, "center">, number]> = [
		["left", nx],
		["right", 1 - nx],
		["top", ny],
		["bottom", 1 - ny],
	];
	let nearest: Exclude<SplitDropZone, "center"> = "left";
	let minDist = Number.POSITIVE_INFINITY;
	for (const [edge, dist] of edges) {
		if (dist < minDist) {
			minDist = dist;
			nearest = edge;
		}
	}
	const zone: SplitDropZone = minDist <= edgeRatio ? nearest : "center";
	if (zone !== "center" && options?.allowDirectionalSplit === false) return null;
	if (zone === "center" && options?.allowCenter === false) return null;
	return zone;
}

/**
 * Inset geometry for the translucent drop-preview rectangle corresponding to
 * each resulting split half (or full pane for center).
 */
export function splitDropPreviewStyle(zone: SplitDropZone): CSSProperties {
	switch (zone) {
		case "left":
			return { top: "6px", right: "50%", bottom: "6px", left: "6px" };
		case "right":
			return { top: "6px", right: "6px", bottom: "6px", left: "50%" };
		case "top":
			return { top: "6px", right: "6px", bottom: "50%", left: "6px" };
		case "bottom":
			return { top: "50%", right: "6px", bottom: "6px", left: "6px" };
		case "center":
			return { top: "6px", right: "6px", bottom: "6px", left: "6px" };
	}
}

export type SplitDropCenterMode = "reference" | "swap" | "replace";

function zoneLabel(zone: SplitDropZone, centerMode: SplitDropCenterMode): string {
	switch (zone) {
		case "left":
			return t("sessions.dropSplitLeft");
		case "right":
			return t("sessions.dropSplitRight");
		case "top":
			return t("sessions.dropSplitTop");
		case "bottom":
			return t("sessions.dropSplitBottom");
		case "center":
			if (centerMode === "swap") return t("sessions.swapPanes");
			if (centerMode === "replace") return t("sessions.dropReplacePane");
			return t("sessions.dropToReferenceSession");
	}
}

function zoneIcon(zone: SplitDropZone, centerMode: SplitDropCenterMode): ReactNode {
	switch (zone) {
		case "left":
		case "right":
			return <Columns2 className="h-4 w-4 shrink-0" aria-hidden="true" />;
		case "top":
		case "bottom":
			return <Rows2 className="h-4 w-4 shrink-0" aria-hidden="true" />;
		case "center":
			if (centerMode === "swap") return <ArrowLeftRight className="h-4 w-4 shrink-0" aria-hidden="true" />;
			if (centerMode === "replace") return <Maximize2 className="h-4 w-4 shrink-0" aria-hidden="true" />;
			return <MessageSquarePlus className="h-4 w-4 shrink-0" aria-hidden="true" />;
	}
}

export interface SplitDropOverlayProps {
	/** Whether a drag-to-split gesture is currently targeting this container. */
	readonly active: boolean;
	/** Active quadrant inside this pane/viewport. */
	readonly zone: SplitDropZone | null;
	/** Action semantics when dropping onto the full-pane center zone (default: `"reference"`). */
	readonly centerMode?: SplitDropCenterMode;
	/** Optional dragged session title shown in the preview badge. */
	readonly label?: string;
	/** Optional dragged session id — suppresses directional self-split when matching `targetSessionId`. */
	readonly draggedSessionId?: string | null;
	/** Optional current session id displayed in the target pane. */
	readonly targetSessionId?: string | null;
}

/**
 * Translucent glass drop-preview overlay rendered over a workbench viewport or
 * split leaf pane while dragging a session tab or sidebar row.
 */
export function SplitDropOverlay({
	active,
	zone,
	centerMode = "reference",
	label,
	draggedSessionId,
	targetSessionId,
}: SplitDropOverlayProps): ReactNode {
	if (!active || !zone) return null;
	if (draggedSessionId && targetSessionId && draggedSessionId === targetSessionId) {
		return null;
	}
	const actionText = zoneLabel(zone, centerMode);
	return (
		<div
			className="gui-split-drop-overlay"
			aria-hidden="true"
			data-split-drop-zone={zone}
			data-split-center-mode={zone === "center" ? centerMode : undefined}
		>
			<div className="gui-split-drop-preview" data-zone={zone} style={splitDropPreviewStyle(zone)}>
				<div className="gui-split-drop-badge">
					{zoneIcon(zone, centerMode)}
					<span className="gui-split-drop-action">{actionText}</span>
					{label ? <span className="gui-split-drop-session">{label}</span> : null}
				</div>
			</div>
		</div>
	);
}
