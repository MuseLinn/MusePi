/**
 * Startup banner for the seasonal skin: a pixel scene folded two pixel rows per
 * terminal cell with the upper-half block, then the scene's tagline.
 *
 * Every cell is `▀` with the top pixel as foreground and the bottom pixel as
 * background, which is what makes a 72x36 grid fit a 72x18 cell block without
 * any image protocol. `▄` and `█` are only used when a pair simplifies to one
 * color, so a wide palette stays legible in a terminal that reports 256 colors.
 */
import type { Component } from "@musepi/pi-tui";
import { padding, TERMINAL, truncateToWidth, visibleWidth } from "@musepi/pi-tui";
import { t } from "../../i18n/index.js";
import { colorToAnsi } from "./color";
import type { ColorMode } from "./schema";
import { getScene, type SceneName } from "./seasonal";
import { fgOrPlain, theme } from "./theme";

/** Upper/lower half block, and the full block for a same-color pair. */
const UPPER = "\u2580";
const FULL = "\u2588";

/**
 * Convert a scene to cell rows with per-pixel escapes. Spaces cover transparent
 * cells and are emitted unpainted so the banner sits on the terminal's own
 * background instead of a hard-coded night sky.
 */
export function renderSceneRows(sceneName: SceneName, width: number, mode: ColorMode = terminalColorMode()): string[] {
	const scene = getScene(sceneName);
	const rows: string[] = [];
	// Two pixel rows per cell row.
	for (let y = 0; y < scene.height; y += 2) {
		let row = "";
		for (let x = 0; x < Math.min(width, scene.width); x++) {
			const top = scene.palette[scene.rows[y]![x]!];
			const bottom = scene.palette[scene.rows[y + 1]?.[x] ?? "-"];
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

/** Height of a scene in cells (two pixel rows per cell row). */
export function sceneCellHeight(sceneName: SceneName): number {
	return Math.ceil(getScene(sceneName).height / 2);
}

export interface SeasonalBannerOptions {
	scene: SceneName;
	/** i18n key for the tagline under the scene. */
	taglineKey: string;
}

/**
 * The banner block: scene rows plus a `❄`-prefixed tagline, both horizontally
 * centered. Narrow terminals drop the art below a minimum width and keep the
 * tagline, so a small window still says what season it is.
 */
export class SeasonalBannerComponent implements Component {
	#cachedWidth = -1;
	#cachedLines: readonly string[] | undefined;

	constructor(private readonly options: SeasonalBannerOptions) {}

	invalidate(): void {
		this.#cachedWidth = -1;
		this.#cachedLines = undefined;
	}

	/**
	 * Finalized immediately: the scene is static art, so the block retires to
	 * native scrollback with the rest of the startup output and never keeps the
	 * live-region seam open.
	 */
	isTranscriptBlockFinalized(): boolean {
		return true;
	}

	render(termWidth: number): readonly string[] {
		if (this.#cachedLines && this.#cachedWidth === termWidth) return this.#cachedLines;
		const lines = this.#renderLines(Math.max(1, termWidth));
		this.#cachedLines = lines;
		this.#cachedWidth = termWidth;
		return lines;
	}

	#renderLines(termWidth: number): string[] {
		const sceneWidth = sceneCellWidth(this.options.scene);
		const lines: string[] = [];
		// Art needs its full cell width to read as a scene; below that, the
		// tagline alone is the honest rendering. On a wider terminal the art is
		// centered like the welcome box below it — left-aligned, a fixed-width
		// block reads as a fragment glued to the transcript edge instead of a
		// title card.
		if (termWidth >= sceneWidth) {
			const gutter = Math.max(0, Math.floor((termWidth - sceneWidth) / 2));
			for (const row of renderSceneRows(this.options.scene, sceneWidth)) {
				lines.push(gutter > 0 ? `${padding(gutter)}${row}` : row);
			}
		}
		lines.push(...this.#tagline(termWidth));
		return lines;
	}

	#tagline(termWidth: number): string[] {
		// Read through the plain fallbacks: this component is also reachable from
		// early-render paths where the global theme is not assigned yet.
		const glyph = theme === undefined ? "*" : theme.symbol("status.pending");
		const text = t(this.options.taglineKey);
		const plain = `${glyph} ${text}`;
		// Center on the visible text, then paint: measuring the styled string would
		// count escape bytes as columns.
		const textWidth = visibleWidth(plain);
		if (textWidth > termWidth) return [fgOrPlain("accent", truncateToWidth(plain, termWidth))];
		const left = Math.max(1, Math.floor((termWidth - textWidth) / 2));
		return [`${" ".repeat(left)}${fgOrPlain("accent", plain)}`];
	}
}
