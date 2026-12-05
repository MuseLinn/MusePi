/**
 * Seasonal art for the welcome box: a pixel scene folded two pixel rows per
 * terminal cell with the upper-half block, scaled to whatever column it is
 * given, plus the season's tagline.
 *
 * Every cell is `▀` with the top pixel as foreground and the bottom pixel as
 * background, which is what makes a pixel grid render without any image
 * protocol. `█` is only used when a pair collapses to one color, so a wide
 * palette stays legible in a terminal that reports 256 colors.
 */
import type { Component } from "@musepi/pi-tui";
import { TERMINAL, truncateToWidth } from "@musepi/pi-tui";
import { t } from "../../i18n/index.js";
import { colorToAnsi } from "./color";
import type { ColorMode } from "./schema";
import { getScene, type SceneName } from "./seasonal";
import { fgOrPlain, theme } from "./theme";

/** Upper/lower half block, and the full block for a same-color pair. */
const UPPER = "\u2580";
const FULL = "\u2588";

/** Below this column width the scene stops reading as a picture. */
const MIN_ART_WIDTH = 12;

/**
 * Convert a scene to cell rows with per-pixel escapes, scaled to `cellWidth`
 * cells. Spaces cover transparent cells and are emitted unpainted so the art
 * sits on the terminal's own background instead of a hard-coded night sky.
 *
 * Scaling is nearest-neighbour in pixel space, so a 36-row scene still reads as
 * the same scene in the ~8 rows a narrow column can spare: the moon stays round
 * and the ridge keeps its shape instead of being cropped or truncated.
 */
export function renderSceneRows(
	sceneName: SceneName,
	cellWidth: number,
	mode: ColorMode = terminalColorMode(),
): string[] {
	const scene = getScene(sceneName);
	const width = Math.max(1, Math.min(cellWidth, scene.width));
	const cellHeight = sceneCellHeightForWidth(width);
	// Two source pixel rows per target cell row, so the vertical sample step is
	// half the horizontal one — that is what keeps the aspect correct, since a
	// terminal cell is roughly twice as tall as it is wide.
	const rows: string[] = [];
	for (let cy = 0; cy < cellHeight; cy++) {
		let row = "";
		for (let cx = 0; cx < width; cx++) {
			const srcX = Math.min(scene.width - 1, Math.floor((cx * scene.width) / width));
			const topY = Math.min(scene.height - 1, Math.floor((cy * 2 * scene.height) / (cellHeight * 2)));
			const bottomY = Math.min(scene.height - 1, Math.floor(((cy * 2 + 1) * scene.height) / (cellHeight * 2)));
			const top = scene.palette[scene.rows[topY]![srcX]!];
			const bottom = scene.palette[scene.rows[bottomY]?.[srcX] ?? "-"];
			if (top === undefined && bottom === undefined) {
				row += " ";
				continue;
			}
			if (top !== undefined && bottom !== undefined && top === bottom) {
				row += `${colorToAnsi(top, mode)}${FULL}\u001b[39m`;
				continue;
			}
			// `▀` paints the upper half with the foreground color and the lower
			// half with the background color, so one cell carries two pixels.
			const fg = top === undefined ? colorToAnsi(bottom!, mode) : colorToAnsi(top, mode);
			const bg = bottom === undefined ? "\u001b[49m" : bgAnsiFor(bottom, mode);
			row += `${fg}${bg}${UPPER}\u001b[39m\u001b[49m`;
		}
		rows.push(row);
	}
	return rows;
}

function bgAnsiFor(hex: string, mode: ColorMode): string {
	return colorToAnsi(hex, mode).replace("\u001b[38;", "\u001b[48;");
}

function terminalColorMode(): ColorMode {
	return TERMINAL.trueColor ? "truecolor" : "256color";
}

/** Width of the widest scene row, in cells. */
export function sceneCellWidth(sceneName: SceneName): number {
	return getScene(sceneName).width;
}

/** Height of a scene in cells at its native width (two pixel rows per cell). */
export function sceneCellHeight(sceneName: SceneName): number {
	return Math.ceil(getScene(sceneName).height / 2);
}

/**
 * Cell height a scene occupies when scaled to `cellWidth`.
 *
 * Derived from the native 2:1 visual aspect (a 72x36 pixel grid renders as
 * 72x18 cells) rather than from the source row count, so a scaled-down scene
 * keeps the same proportions — the moon stays round instead of squashing.
 */
export function sceneCellHeightForWidth(cellWidth: number): number {
	const scene = getScene("first-snow");
	const nativeCellWidth = scene.width;
	const nativeCellHeight = Math.ceil(scene.height / 2);
	const scaled = Math.round((cellWidth * nativeCellHeight) / nativeCellWidth);
	return Math.max(3, Math.min(nativeCellHeight, scaled));
}

export interface SeasonalBannerOptions {
	scene: SceneName;
	/** i18n key for the tagline drawn under the art. */
	taglineKey: string;
}

/**
 * The seasonal art as a component: the scene scaled to the width it is given,
 * plus its tagline underneath.
 *
 * Welcoming layout matters here — the scene takes the place of the block logo
 * inside the welcome box's left column, so it sizes to that column rather than
 * to the terminal. That is the partner CLI's composition: art on one side,
 * session facts on the other. Stacking both would show two logos and push the
 * welcome box off the first screen.
 */
export class SeasonalArtComponent implements Component {
	#cachedWidth = -1;
	#cachedLines: readonly string[] | undefined;

	constructor(private readonly options: SeasonalBannerOptions) {}

	invalidate(): void {
		this.#cachedWidth = -1;
		this.#cachedLines = undefined;
	}

	/** Static art settles immediately, so it never pins the live-region seam. */
	isTranscriptBlockFinalized(): boolean {
		return true;
	}

	render(width: number): readonly string[] {
		const safeWidth = Math.max(1, width);
		if (this.#cachedLines && this.#cachedWidth === safeWidth) return this.#cachedLines;
		const lines = this.#renderLines(safeWidth);
		this.#cachedLines = lines;
		this.#cachedWidth = safeWidth;
		return lines;
	}

	#renderLines(width: number): string[] {
		if (width < MIN_ART_WIDTH) return [];
		const lines = renderSceneRows(this.options.scene, width);
		lines.push("");
		lines.push(this.#tagline(width));
		return lines;
	}

	/** Visible width of the tagline row, so the host can center it as one unit. */
	tagline(width: number): string {
		return this.#tagline(width);
	}

	#tagline(width: number): string {
		// Read through the plain fallback: this is also reachable from early-render
		// paths where the global theme is not assigned yet.
		const glyph = theme === undefined ? "*" : theme.symbol("status.pending");
		const plain = `${glyph} ${t(this.options.taglineKey)}`;
		// The tagline is prose, not art: truncate to the column rather than letting
		// it wrap and change the block's height.
		return truncateToWidth(fgOrPlain("accent", plain), width);
	}
}
