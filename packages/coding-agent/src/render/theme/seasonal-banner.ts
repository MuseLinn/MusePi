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
import { getScene, SCENE_FRAME_MS, type SceneName } from "./seasonal";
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
	progress = 1,
	frame = 0,
): string[] {
	const scene = getScene(sceneName);
	const width = Math.max(1, Math.min(cellWidth, scene.width));
	const cellHeight = sceneCellHeightForWidth(width);
	// The idle loop and the one-shot intro are separate inputs: `frame` picks
	// which pre-rendered pose to draw, `progress` gates how much has been
	// revealed. Wrapping keeps the loop seamless — the partner CLI loops a
	// handful of pre-rendered frames exactly this way.
	const pose = scene.frames[((frame % scene.frames.length) + scene.frames.length) % scene.frames.length]!;
	// Two source pixel rows per target cell row, so the vertical sample step is
	// half the horizontal one — that is what keeps the aspect correct, since a
	// terminal cell is roughly twice as tall as it is wide.
	const eased = easeOutCubic(Math.max(0, Math.min(1, progress)));
	const rows: string[] = [];
	for (let cy = 0; cy < cellHeight; cy++) {
		let row = "";
		for (let cx = 0; cx < width; cx++) {
			const srcX = Math.min(scene.width - 1, Math.floor((cx * scene.width) / width));
			const topY = Math.min(scene.height - 1, Math.floor((cy * 2 * scene.height) / (cellHeight * 2)));
			const bottomY = Math.min(scene.height - 1, Math.floor(((cy * 2 + 1) * scene.height) / (cellHeight * 2)));
			// The sweep reveals the scene top-down as a soft diagonal front, so the
			// night sky fills first and the ground/foreground settle last — the same
			// top-to-bottom reading order the static art has.
			const revealAt = revealThreshold(cx, cy, width, cellHeight);
			const shown = eased >= revealAt;
			let top = shown ? scene.palette[pose[topY]![srcX]!] : undefined;
			let bottom = shown ? scene.palette[pose[bottomY]?.[srcX] ?? "-"] : undefined;
			// Before the front reaches a cell, its pixels are dimmed toward the
			// background instead of blanked: a hard pop-in reads as a redraw glitch,
			// a fade reads as the art arriving.
			const dim = shown ? 1 : 0;
			if (dim === 0) {
				const srcTop = scene.palette[pose[topY]![srcX]!];
				const srcBottom = scene.palette[pose[bottomY]?.[srcX] ?? "-"];
				top = srcTop === undefined ? undefined : fadeToward(srcTop, BACKGROUND, 0.86);
				bottom = srcBottom === undefined ? undefined : fadeToward(srcBottom, BACKGROUND, 0.86);
			}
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

/** Ease-out cubic, matching the welcome logo's intro deceleration. */
function easeOutCubic(progress: number): number {
	return 1 - (1 - progress) ** 3;
}

/**
 * Reveal front for a cell: a diagonal from the top-left, so the sky arrives
 * first and the ground last. Rows dominate the mix because the grid is wider
 * than it is tall — a pure diagonal would finish the top band almost instantly.
 */
function revealThreshold(cx: number, cy: number, width: number, cellHeight: number): number {
	const across = width <= 1 ? 0 : cx / (width - 1);
	const down = cellHeight <= 1 ? 0 : cy / (cellHeight - 1);
	return Math.min(1, down * 0.72 + across * 0.28);
}

/** The terminal's own background, as a fade target. */
const BACKGROUND = "#101014";

/** Blend `hex` toward `toward` by `amount` (0 = unchanged, 1 = fully toward). */
function fadeToward(hex: string, toward: string, amount: number): string {
	if (!hex.startsWith("#") || !toward.startsWith("#")) return hex;
	const a = hexToRgb(hex);
	const b = hexToRgb(toward);
	if (!a || !b) return hex;
	const mix = (x: number, y: number) => Math.round(x + (y - x) * amount);
	return `#${[mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2])].map(v => v.toString(16).padStart(2, "0")).join("")}`;
}

function hexToRgb(hex: string): [number, number, number] | undefined {
	if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return undefined;
	return [
		Number.parseInt(hex.slice(1, 3), 16),
		Number.parseInt(hex.slice(3, 5), 16),
		Number.parseInt(hex.slice(5, 7), 16),
	];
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

/** Total length of the art's intro, matching the welcome logo's intro. */
export const ART_INTRO_MS = 3000;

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
	/** Normalized intro progress; 1 is the resting frame. */
	#progress = 1;
	/** Current frame of the idle loop. */
	#frame = 0;
	#loopTimer: NodeJS.Timeout | undefined;
	#requestRender: (() => void) | undefined;

	constructor(private readonly options: SeasonalBannerOptions) {}

	/**
	 * Start the idle loop. The scene keeps moving while the welcome box is on
	 * screen — that is the point of it — so this runs until {@link stopLoop} or
	 * the component is disposed. Safe to call repeatedly.
	 */
	startLoop(requestRender: () => void): void {
		this.stopLoop();
		this.#requestRender = requestRender;
		this.#loopTimer = setInterval(() => {
			this.#frame = (this.#frame + 1) % getScene(this.options.scene).frames.length;
			this.invalidate();
			this.#requestRender?.();
		}, SCENE_FRAME_MS);
		// Never hold the process open for a decorative loop.
		this.#loopTimer.unref?.();
	}

	/** Stop the idle loop, leaving the current frame on screen. */
	stopLoop(): void {
		if (this.#loopTimer !== undefined) {
			clearInterval(this.#loopTimer);
			this.#loopTimer = undefined;
		}
		this.#requestRender = undefined;
	}

	/** Whether the idle loop is running. */
	isLoopRunning(): boolean {
		return this.#loopTimer !== undefined;
	}

	/** Current loop frame index. */
	getFrame(): number {
		return this.#frame;
	}

	dispose(): void {
		this.stopLoop();
	}

	invalidate(): void {
		this.#cachedWidth = -1;
		this.#cachedLines = undefined;
	}

	/**
	 * Driven by the welcome box's own intro clock, so the art and the logo it
	 * replaced arrive together at the same cadence. `progress` is normalized to
	 * the intro's length; 1 settles on the resting frame.
	 */
	setIntroProgress(progress: number): void {
		const next = Math.max(0, Math.min(1, progress));
		if (next === this.#progress) return;
		this.#progress = next;
		this.invalidate();
	}

	/** Intro progress currently rendered. */
	getIntroProgress(): number {
		return this.#progress;
	}

	/** Settles immediately once the intro is over, so it never pins the seam. */
	isTranscriptBlockFinalized(): boolean {
		return this.#progress >= 1;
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
		const lines = renderSceneRows(this.options.scene, width, terminalColorMode(), this.#progress, this.#frame);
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
