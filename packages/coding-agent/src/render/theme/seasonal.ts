/**
 * Seasonal theming: the mid-winter and late-autumn windows, the palettes and
 * spinner frames they contribute to the active theme, and the pixel scenes the
 * startup banner is drawn from.
 *
 * The season is resolved once from the wall clock and pushed into module state
 * by the host (`setActiveSeason`). The theme layer reads that state through
 * {@link getSeasonalThemeOverride}, so a season change needs no settings or
 * theme plumbing of its own — it is one more input to `createTheme`.
 *
 * Scenes are built procedurally rather than shipped as image assets: every
 * pixel is a deterministic function of its coordinate, so the art costs a few
 * dozen lines of geometry instead of a binary, needs no decoder at runtime, and
 * composes with whatever the terminal reports for color depth.
 */
import type { ThemeBg, ThemeColor } from "./schema";

/** Seasons MusePi ships art and palettes for. */
export type SeasonName = "winter" | "halloween";

/** A month/day window on the calendar; `month` is 1-based. */
export interface SeasonWindow {
	/** Inclusive first day, in the year the window opens. */
	start: { month: number; day: number };
	/**
	 * Inclusive last day. A window whose end sorts before its start spans the
	 * new year (winter: December into January).
	 */
	end: { month: number; day: number };
}

/** One seasonal skin: an optional yearly window, a palette, spinner frames and a scene. */
export interface SeasonDefinition {
	name: SeasonName;
	window: SeasonWindow;
	/** Theme color overrides applied while the season is active. */
	colors: Partial<Record<ThemeColor | ThemeBg, string>>;
	/** Status/activity spinner frames replacing the symbol preset's own. */
	spinnerFrames: { status: string[]; activity: string[] };
	/** Scene used for the startup banner. */
	scene: SceneName;
	/** i18n key of the tagline drawn under the banner. */
	taglineKey: string;
}

/** Named pixel scenes the banner can draw. */
export type SceneName = "first-snow" | "fireside" | "moonrise";

/**
 * The shipped seasons. Order matters only for {@link resolveSeason} ties, which
 * cannot occur: the windows do not overlap.
 */
export const SEASONS: readonly SeasonDefinition[] = [
	{
		name: "winter",
		// Matches the window the partner CLI ships: the first snow of December
		// through New Year's Day.
		window: { start: { month: 12, day: 5 }, end: { month: 1, day: 1 } },
		colors: {
			accent: "#8fb8e8",
			border: "#3f5c86",
			borderAccent: "#a8cbf2",
			borderMuted: "#2c4162",
			mdHeading: "#c9dcf7",
			mdListBullet: "#8fb8e8",
			statusLineBg: "#101a33",
		},
		spinnerFrames: {
			status: ["❄", "❅", "❆", "✻"],
			activity: ["❄", "✳", "❆", "✽", "❅", "✻"],
		},
		scene: "first-snow",
		taglineKey: "seasonal.tagline.firstSnow",
	},
	{
		name: "halloween",
		window: { start: { month: 10, day: 24 }, end: { month: 11, day: 1 } },
		colors: {
			accent: "#f0a03c",
			border: "#6b3f7a",
			borderAccent: "#ffb457",
			borderMuted: "#4a2b57",
			mdHeading: "#ffc978",
			mdListBullet: "#f0a03c",
			statusLineBg: "#1b1226",
		},
		spinnerFrames: {
			status: ["◐", "◓", "◑", "◒"],
			activity: ["◐", "◓", "◑", "◒"],
		},
		scene: "moonrise",
		taglineKey: "seasonal.tagline.moonrise",
	},
];

/** Short month name for a 1-based month number. */
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Human-readable window of a season, e.g. `Dec 5 – Jan 1`.
 *
 * Derived from {@link SEASONS} when no argument is given, so the wizard cannot
 * advertise a window that drifted from the one actually applied.
 */
export function formatPeriod(start: { month: number; day: number }, end?: { month: number; day: number }): string {
	const label = (d: { month: number; day: number }) => `${MONTH_LABELS[d.month - 1] ?? "?"} ${d.day}`;
	return end === undefined ? label(start) : `${label(start)} – ${label(end)}`;
}

/** Every shipped season's window as a label, in declaration order. */
export const DEFAULT_SEASON_PERIODS: readonly string[] = SEASONS.map(season =>
	formatPeriod(season.window.start, season.window.end),
);

/** Compare a date against a month/day window, including new-year wraparound. */
export function isWithinWindow(month: number, day: number, window: SeasonWindow): boolean {
	const value = month * 100 + day;
	const start = window.start.month * 100 + window.start.day;
	const end = window.end.month * 100 + window.end.day;
	// A window that ends before it starts wraps the year end (Dec -> Jan).
	return start <= end ? value >= start && value <= end : value >= start || value <= end;
}

/** The season whose window contains the given date, or `undefined` out of season. */
export function resolveSeason(date: Date): SeasonDefinition | undefined {
	// Calendar arithmetic, not UTC: a December 5th in the user's timezone is the
	// date they expect the skin on, regardless of where the machine's clock sits
	// relative to Greenwich.
	const month = date.getMonth() + 1;
	const day = date.getDate();
	return SEASONS.find(season => isWithinWindow(month, day, season.window));
}

/**
 * Season currently applied to the theme and banner, or `undefined` when the
 * user is out of season or has the feature off. Loaded by the host so the theme
 * layer never reads settings (which would make this module depend on the config
 * graph for a purely visual concern).
 */
var activeSeason: SeasonDefinition | undefined;

/** Point the seasonal skin at `season`; `undefined` clears it. */
export function setActiveSeason(season: SeasonDefinition | undefined): void {
	activeSeason = season;
}

/** The season currently applied, if any. */
export function getActiveSeason(): SeasonDefinition | undefined {
	return activeSeason;
}

/** Theme-layer view of the active season (palette + spinner frames). */
export interface SeasonalThemeOverride {
	colors?: Partial<Record<ThemeColor | ThemeBg, string>>;
	spinnerFrames?: { status?: string[]; activity?: string[] };
}

/** Build the override `createTheme` merges over the resolved palette. */
export function getSeasonalThemeOverride(): SeasonalThemeOverride | undefined {
	const season = activeSeason;
	if (!season) return undefined;
	return { colors: season.colors, spinnerFrames: season.spinnerFrames };
}

// ============================================================================
// Pixel scenes
// ============================================================================

/** A scene pixel grid: one palette entry per cell, `-` for transparency. */
export interface PixelScene {
	width: number;
	height: number;
	/** Palette letter -> hex color. Absent letters are transparent. */
	palette: Record<string, string>;
	/**
	 * Row-major palette letters, `height` strings of `width` characters.
	 *
	 * A scene is a loop, not a still: each entry is one frame of the same grid,
	 * and the banner cycles through them. That is how the partner CLI's art
	 * moves — pre-rendered frames of one scene — so the layout never changes
	 * between frames, only the pixels do.
	 */
	frames: string[][];
}

/** Milliseconds per frame of the idle loop. */
export const SCENE_FRAME_MS = 420;

/** Scene canvas size in pixels. Two pixel rows fold into one terminal row. */
const SCENE_WIDTH = 72;
const SCENE_HEIGHT = 36;

/**
 * Frames in one idle loop. The partner CLI ships three pre-rendered frames per
 * scene; four here keeps the cycle smooth at the welcome screen's own cadence
 * while staying small enough that the loop does not read as a slideshow.
 */
const SCENE_FRAME_COUNT = 4;

/** Deterministic 32-bit hash, so a scene's speckle is stable across runs. */
function hash2(x: number, y: number, seed: number): number {
	let h = (x * 374761393 + y * 668265263 + seed * 2246822519) | 0;
	h = Math.imul(h ^ (h >>> 13), 1274126177);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Fill factor of a smooth pseudo-random field used for sky dithering. */
function skyField(x: number, y: number, seed: number): number {
	const a = hash2(Math.floor(x / 3), Math.floor(y / 3), seed);
	const b = hash2(Math.floor(x / 7), Math.floor(y / 7), seed + 17);
	return a * 0.65 + b * 0.35;
}

function blankCanvas(): string[][] {
	return Array.from({ length: SCENE_HEIGHT }, () => new Array<string>(SCENE_WIDTH).fill("-"));
}

function setPixel(canvas: string[][], x: number, y: number, letter: string): void {
	if (y < 0 || y >= SCENE_HEIGHT || x < 0 || x >= SCENE_WIDTH) return;
	canvas[y]![x] = letter;
}

/** Vertical sky bands from deep night at the top to a lighter horizon. */
function paintSky(canvas: string[][], bands: readonly string[], seed: number): void {
	for (let y = 0; y < SCENE_HEIGHT; y++) {
		const band = Math.min(bands.length - 1, Math.floor((y / SCENE_HEIGHT) * bands.length));
		for (let x = 0; x < SCENE_WIDTH; x++) {
			// Dither the seam so band edges read as atmosphere, not stripes.
			const lift = skyField(x, y, seed) > 0.82 ? 1 : 0;
			const next = Math.min(bands.length - 1, band + lift);
			canvas[y]![x] = bands[next] ?? bands[band]!;
		}
	}
}

/** A filled disc: the moon, with a soft ring for its halo. */
function paintDisc(canvas: string[][], cx: number, cy: number, radius: number, letter: string, halo?: string): void {
	for (let y = Math.floor(cy - radius - 2); y <= Math.ceil(cy + radius + 2); y++) {
		for (let x = Math.floor(cx - radius - 2); x <= Math.ceil(cx + radius + 2); x++) {
			const d = Math.hypot(x - cx, y - cy);
			if (d <= radius) setPixel(canvas, x, y, letter);
			else if (halo && d <= radius + 1.6) setPixel(canvas, x, y, halo);
		}
	}
}

/** A triangular pine: stacked bands narrowing to a point, over a short trunk. */
function paintPine(canvas: string[][], cx: number, baseY: number, height: number, letters: readonly string[]): void {
	for (let i = 0; i < height; i++) {
		const y = baseY - i;
		const half = Math.max(0, Math.floor((i / height) * (height * 0.42)));
		for (let x = cx - half; x <= cx + half; x++) {
			const shade = x < cx - half * 0.45 ? 0 : x > cx + half * 0.45 ? 2 : 1;
			setPixel(canvas, x, y, letters[Math.min(letters.length - 1, shade)]!);
		}
	}
	// Trunk: two pixels wide, sitting under the lowest band.
	for (let i = 1; i <= 2; i++) {
		setPixel(canvas, cx, baseY + i, "c");
		setPixel(canvas, cx + 1, baseY + i, "c");
	}
}

/** Rolling ground drift: a cosine ridge with a lit crest and a shaded face. */
function paintGround(canvas: string[][], topY: number, seed: number, tones: readonly string[]): void {
	for (let x = 0; x < SCENE_WIDTH; x++) {
		const ridge = Math.round(Math.sin(x / 9 + seed * 0.7) * 1.6) + topY;
		for (let y = ridge; y < SCENE_HEIGHT; y++) {
			const depth = y - ridge;
			setPixel(canvas, x, y, depth <= 1 ? tones[0]! : depth <= 3 ? tones[1]! : tones[2]!);
		}
	}
}

/**
 * Scatter snowflakes over the sky above `belowY`. `phase` (0..1) advances the
 * flakes one step down the fall, wrapping at the horizon.
 *
 * Each candidate cell is a flake with its own start row derived from its hash,
 * so the population is stable frame to frame and only the flakes move: a field
 * that re-randomises each frame reads as noise, not snow.
 */
function paintSnowfall(canvas: string[][], belowY: number, seed: number, phase = 0): void {
	const step = Math.round(phase * belowY);
	for (let x = 0; x < SCENE_WIDTH; x++) {
		for (let y = 0; y < belowY; y++) {
			const letter = canvas[y]![x]!;
			if (letter !== "1" && letter !== "2" && letter !== "3" && letter !== "4") continue;
			// Only a sparse, fixed subset of cells are flake spawn points; the hash
			// is over the cell, so the same columns stay snowy across frames.
			if (hash2(x, 0, seed) > 0.94) continue;
			const startRow = Math.floor(hash2(x, 1, seed) * belowY);
			// The flake's row advances with the step, wrapping at the horizon, which
			// is what makes the population look like it is falling rather than
			// blinking in place.
			const row = (startRow + step) % belowY;
			if (row === y) canvas[y]![x] = "S";
		}
	}
}

/** A cabin with a lit window: the fireside scene's subject. */
function paintCabin(canvas: string[][], cx: number, baseY: number, phase = 0): void {
	const halfWidth = 13;
	const wallTop = baseY - 14;
	for (let y = wallTop; y <= baseY; y++) {
		for (let x = cx - halfWidth; x <= cx + halfWidth; x++) {
			setPixel(canvas, x, y, "d");
		}
	}
	// Roof: two stepped slopes meeting at the ridge.
	for (let i = 0; i < 8; i++) {
		const y = wallTop - 1 - i;
		const spread = halfWidth + 3 - Math.floor(i * 1.8);
		for (let x = cx - spread; x <= cx + spread; x++) setPixel(canvas, x, y, "r");
	}
	// Lit windows. They alternate between two warm tones across the loop, the
	// closest a pixel grid gets to a fire flickering inside.
	const windowTone = Math.sin(phase * Math.PI * 2) > 0 ? "w" : "W";
	for (let wy = wallTop + 3; wy < wallTop + 8; wy++) {
		for (let wx = cx - 6; wx < cx - 2; wx++) setPixel(canvas, wx, wy, windowTone);
		for (let wx = cx + 2; wx < cx + 6; wx++) setPixel(canvas, wx, wy, windowTone);
	}
	// Chimney with a smoke plume.
	for (let y = wallTop - 10; y < wallTop - 4; y++) {
		for (let x = cx + 7; x <= cx + 9; x++) setPixel(canvas, x, y, "c");
	}
	for (let i = 0; i < 10; i++) {
		const sx = cx + 8 + Math.round(Math.sin(i / 1.7) * 2.2);
		const sy = wallTop - 14 - i;
		if (hash2(sx, sy, 7) > 0.35) setPixel(canvas, sx, sy, "S");
	}
}

/** A jack-o'-lantern: ribbed body, toothy grin, and a stem. */
function paintPumpkin(canvas: string[][], cx: number, baseY: number, radius: number): void {
	for (let y = baseY - radius * 2; y <= baseY; y++) {
		for (let x = cx - radius; x <= cx + radius; x++) {
			const nx = (x - cx) / radius;
			const ny = (y - (baseY - radius)) / radius;
			if (nx * nx + ny * ny > 1) continue;
			// Vertical ribs: darker where the squash curves away.
			const rib = Math.abs(Math.sin(nx * Math.PI * 2.2));
			setPixel(canvas, x, y, rib < 0.45 ? "o" : "O");
		}
	}
	// Stem.
	for (let y = baseY - radius * 2 - 3; y < baseY - radius * 2; y++) setPixel(canvas, cx, y, "t");
	// Face: two triangular eyes and a jagged grin.
	const eyeY = baseY - Math.round(radius * 1.25);
	for (let i = 0; i < 3; i++) {
		for (let x = cx - Math.round(radius * 0.62) + i; x <= cx - Math.round(radius * 0.62) + 2 + i; x++) {
			setPixel(canvas, x, eyeY + i, "0");
		}
		for (let x = cx + Math.round(radius * 0.62) - i - 2; x <= cx + Math.round(radius * 0.62) - i; x++) {
			setPixel(canvas, x, eyeY + i, "0");
		}
	}
	for (let x = cx - Math.round(radius * 0.7); x <= cx + Math.round(radius * 0.7); x++) {
		const tooth = Math.abs((x - cx) % 3) === 0;
		setPixel(canvas, x, baseY - 2 - (tooth ? 1 : 0), "0");
	}
}

/** A bat: two swept wing planes around a small body. */
function paintBat(canvas: string[][], cx: number, cy: number, span: number): void {
	for (let i = 0; i < span; i++) {
		const dy = Math.round(Math.sin((i / span) * Math.PI) * 1.6);
		setPixel(canvas, cx - i, cy - dy, "f");
		setPixel(canvas, cx + i, cy - dy, "f");
	}
	setPixel(canvas, cx, cy, "f");
	setPixel(canvas, cx, cy + 1, "f");
}

const CACHE = new Map<SceneName, PixelScene>();

/** Build (and memoize) the pixel grid for a named scene. */
export function getScene(name: SceneName): PixelScene {
	const cached = CACHE.get(name);
	if (cached) return cached;
	const scene = buildScene(name);
	CACHE.set(name, scene);
	return scene;
}

function buildScene(name: SceneName): PixelScene {
	const frames: string[][] = [];
	for (let f = 0; f < SCENE_FRAME_COUNT; f++) {
		const canvas = blankCanvas();
		// `phase` advances one scene step per frame; every moving element reads it
		// so the whole scene cycles together instead of each layer drifting on its
		// own clock.
		const phase = f / SCENE_FRAME_COUNT;
		switch (name) {
			case "first-snow": {
				paintSky(canvas, ["1", "2", "3", "4"], 3);
				// The moon rises a hair each frame, so the loop reads as a slow drift
				// rather than a slideshow reset.
				paintDisc(canvas, 54, 8 - Math.round(Math.sin(phase * Math.PI * 2) * 0.9), 4.2, "m", "M");
				paintSnowfall(canvas, 26, 11, phase);
				paintGround(canvas, 27, 1.2, ["S", "s", "x"]);
				paintPine(canvas, 14, 27, 17, ["P", "p", "q"]);
				paintPine(canvas, 26, 29, 11, ["P", "p", "q"]);
				paintPine(canvas, 64, 28, 13, ["P", "p", "q"]);
				break;
			}
			case "fireside": {
				paintSky(canvas, ["1", "2", "3"], 5);
				paintDisc(canvas, 12, 7, 3.4, "m", "M");
				paintSnowfall(canvas, 28, 23, phase);
				paintGround(canvas, 29, 2.6, ["S", "s", "x"]);
				// Flicker: the lit windows breathe between two warm tones.
				paintCabin(canvas, 38, 29, phase);
				paintPine(canvas, 8, 30, 12, ["P", "p", "q"]);
				paintPine(canvas, 66, 30, 14, ["P", "p", "q"]);
				break;
			}
			case "moonrise": {
				paintSky(canvas, ["5", "6", "7", "8"], 9);
				paintDisc(canvas, 50, 9 - Math.round(Math.sin(phase * Math.PI * 2) * 1.1), 6.4, "M", "m");
				paintSnowfall(canvas, 22, 31, phase);
				paintGround(canvas, 26, 4.1, ["7", "8", "9"]);
				// The bats flap: two wing poses per cycle, offset so the pair never
				// lands on the same pose and the loop has four distinct frames.
				const flap = [1, -1, 0, -1][f % 4]!;
				paintBat(canvas, 20, 8 + (flap < 0 ? 1 : 0), 7 + flap);
				paintBat(canvas, 30, 13 + (f % 2 === 0 ? 0 : 1), 5 + (f % 2 === 0 ? 0 : 2));
				paintPumpkin(canvas, 60, 33, 6);
				paintPumpkin(canvas, 72 - 8, 34, 4);
				break;
			}
		}
		frames.push(canvas.map(row => row.join("")));
	}
	return { width: SCENE_WIDTH, height: SCENE_HEIGHT, palette: SCENE_PALETTE, frames };
}

/** Shared palette across scenes. One character per entry: a cell holds exactly
 *  one letter, so multi-character keys would break the row grid. */
const SCENE_PALETTE: Record<string, string> = {
	// Winter night sky, darkest to horizon.
	1: "#0b1430",
	2: "#122043",
	3: "#1a2c56",
	4: "#233b6b",
	// Halloween night sky: violet rather than blue.
	5: "#170f26",
	6: "#221537",
	7: "#2e1c49",
	8: "#3d255c",
	// Moon body and halo.
	M: "#cfd8f0",
	m: "#f7f3d9",
	// Snow: lit crest, body, deep shade.
	S: "#eef5ff",
	s: "#c9d9ef",
	x: "#9fb6d4",
	// Pines: dark, mid, lit.
	P: "#10352a",
	p: "#1b5743",
	q: "#2a7a5c",
	// Trunk, cabin walls, roof, lit windows.
	c: "#3b2a1e",
	r: "#5d4430",
	d: "#4a3324",
	w: "#ffcf5e",
	W: "#ffb437",
	// Pumpkin body ribs, stem, carved features.
	O: "#f0821f",
	o: "#c25c12",
	t: "#5c3b1a",
	0: "#241505",
	// Dead ground under the moonrise: cold ash, not snow.
	9: "#241a33",
	// Bat.
	f: "#2c2140",
};
