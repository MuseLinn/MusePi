/**
 * Built-in pixel companions, custom pixel-pet CRUD, multi-frame pixel-grid
 * animation compilation, session prompt helpers, and crisp RLE SVG output
 * (zero scripts, zero external assets).
 *
 * Provenance:
 * - `pixel:musepi`, `pixel:cat`, `pixel:crab`, `pixel:fox`, `pixel:slime` are
 *   clean-room Apache-2.0 originals authored for MusePi.
 * - `pixel:deepy` takes visual concept inspiration (cobalt-blue + white-belly
 *   pixel whale with water spout) from `wp3171216237/dsh-TUI`
 *   (Copyright (c) 2026 chimney / @wp3171216237, MIT License).
 */

export const PIXEL_PET_PREFIX = "pixel:";
export const PIXEL_PETS_STORAGE_KEY = "musepi-gui-pixel-pets";
export const PIXEL_PET_DEFAULT_ID = "pixel:musepi";
export const PIXEL_PET_MIN_SIZE = 8;
export const PIXEL_PET_MAX_SIZE = 24;

export const PIXEL_PET_FRAMES = ["idle", "working", "happy", "sleep"] as const;
export type PixelPetFrameName = (typeof PIXEL_PET_FRAMES)[number];

const PIXEL_SLEEP_STATES = new Set(["drowsy", "powering-down"]);
const PIXEL_HAPPY_STATES = new Set(["happy", "celebrate", "proud", "playful", "excited", "bouncing"]);
const PIXEL_WORKING_MOODS = new Set(["working", "analyzing", "dragging"]);
const PIXEL_WORKING_STATES = new Set([
	"thinking",
	"working",
	"searching",
	"writing",
	"sending",
	"receiving",
	"uploading",
	"loading",
	"progress",
	"orbit",
	"radar",
	"thinking-dots",
	"dictating",
]);

/**
 * Project the companion session/gesture axes onto the four pixel-pet frames.
 * Waiting and error stay awake (`idle`) so an AskCard or failure never reads
 * as sleep; poke/hover play `happy`; live work plays `working`.
 */
export function pixelFrameFromCompanion(input: {
	mood?: string | null;
	state?: string | null;
	interaction?: string | null;
}): PixelPetFrameName {
	if (input.interaction) return "happy";
	if (input.mood === "hover") return "happy";
	if (input.mood === "waiting" || input.mood === "error") return "idle";
	if (input.state && PIXEL_SLEEP_STATES.has(input.state)) return "sleep";
	if (input.state && PIXEL_HAPPY_STATES.has(input.state)) return "happy";
	if (input.mood && PIXEL_WORKING_MOODS.has(input.mood)) return "working";
	if (input.state && PIXEL_WORKING_STATES.has(input.state)) return "working";
	return "idle";
}

/** Snap a host box to an integer multiple of the pet's pixel grid so HiDPI
 *  scaling stays crisp (`image-rendering: pixelated`). */
export function integerPixelPetSize(
	pet: { width: number; height: number },
	box: number,
): { width: number; height: number; scale: number } {
	const grid = Math.max(1, pet.width, pet.height);
	const scale = Math.max(1, Math.floor(Math.max(1, box) / grid));
	return { scale, width: pet.width * scale, height: pet.height * scale };
}

export type PixelPetSource = "musepi" | "mit" | "custom";

export interface PixelPetDefinition {
	id: string;
	name: string;
	description: string;
	width: number;
	height: number;
	/** Map single-character keys (never "." or " ") to #rgb / #rrggbb hex colors. */
	palette: Record<string, string>;
	/** Equal-length rows of palette keys; "." denotes transparent pixel. */
	frames: Record<PixelPetFrameName, string[]>;
	/** Optional attribution / origin badge shown in settings. */
	source?: PixelPetSource;
	/** True for user-created or forked pets stored in localStorage. */
	custom?: boolean;
	updatedAt?: number;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isValidHexColor(value: string): boolean {
	return HEX_COLOR_RE.test(value.trim());
}

export function isPixelPetId(id: string | null | undefined): boolean {
	return typeof id === "string" && id.startsWith(PIXEL_PET_PREFIX);
}

/**
 * Hand-authored original 16x14 pixel companions (idle / working / happy / sleep).
 * Kept compact and charming so they read crisply perched atop the composer.
 */
export const BUILTIN_PIXEL_PETS: readonly PixelPetDefinition[] = [
	{
		id: "pixel:musepi",
		name: "缪灵",
		description: "MusePi 暖金极简品牌像素精灵，呼应应用标志，工作与开心时飘出小音符。",
		width: 16,
		height: 14,
		source: "musepi",
		palette: {
			g: "#e5b046",
			s: "#b98324",
			w: "#fff8e8",
			y: "#d9912b",
			m: "#ffda75",
		},
		frames: {
			idle: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"...gggggggggg...",
				"..gggggggggggg..",
				"..gggggggggggg..",
				"..gggwggggwggg..",
				"..gggwggggwggg..",
				"..gggggggggggg..",
				"..ssggggggggss..",
				"...ssssssssss...",
				"...ss......ss...",
			],
			working: [
				"............yy..",
				"............ym..",
				"...........my...",
				"...........yy...",
				"................",
				"...gggggggggg...",
				"..gggggggggggg..",
				"..gggggggggggg..",
				"..gggwggggwggg..",
				"..gggwggggwggg..",
				"..gggggggggggg..",
				"..ssggggggggss..",
				"...ssssssssss...",
				"..ss........ss..",
			],
			happy: [
				"......yyyyy.....",
				"......y...y.....",
				".....my..my.....",
				".....yy..yy.....",
				"................",
				"...gggggggggg...",
				"..gggggggggggg..",
				"..gggggggggggg..",
				"..gggwggggwggg..",
				"..ggwgwggwgwgg..",
				"..gggggggggggg..",
				"..ssggggggggss..",
				"...ssssssssss...",
				"..ss........ss..",
			],
			sleep: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"...gggggggggg...",
				"..gggggggggggg..",
				"..gggssggssggg..",
				"..gggggggggggg..",
				"..ssggggggggss..",
				"...ssssssssss...",
				"...ss......ss...",
			],
		},
	},
	{
		id: "pixel:deepy",
		name: "小深鲸",
		description: "钴蓝白肚零描边像素小鲸（灵感源自 dsh-TUI MIT），工作时喷出小水柱。",
		width: 16,
		height: 14,
		source: "mit",
		palette: {
			b: "#4e6fff",
			s: "#334fc7",
			u: "#e6f0ff",
			t: "#9cc3ff",
			w: "#d6ecff",
			o: "#141824",
		},
		frames: {
			idle: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"...bbbbbbbbbb...",
				"..bbbbbbbbbbbb..",
				"..bbobbbbbbobb..",
				"..bbobbbbbbobb..",
				".bbbbbbbbbbbbbb.",
				"..bbuuuuuuuubb..",
				"..ssuuuuuuuuss..",
				"...ssssssssss...",
			],
			working: [
				"................",
				"................",
				".....w....w.....",
				"......wwww......",
				".......tt.......",
				".......ww.......",
				"...bbbbbbbbbb...",
				"..bbbbbbbbbbbb..",
				"..bbobbbbbbobb..",
				"..bbobbbbbbobb..",
				".bbbbbbbbbbbbbb.",
				"..bbuuuuuuuubb..",
				"..ssuuuuuuuuss..",
				"...ssssssssss...",
			],
			happy: [
				"................",
				"................",
				"...w..w..w..w...",
				"....w..ww..w....",
				"......tttt......",
				".......ww.......",
				"...bbbbbbbbbb...",
				"..bbbbbbbbbbbb..",
				"..bbobbbbbbobb..",
				"..bobobbbbobob..",
				".bbbbbbbbbbbbbb.",
				"..bbuuuuuuuubb..",
				"..ssuuuuuuuuss..",
				"...ssssssssss...",
			],
			sleep: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"...bbbbbbbbbb...",
				"..bbbbbbbbbbbb..",
				"..bboobbbboobb..",
				".bbbbbbbbbbbbbb.",
				"..bbuuuuuuuubb..",
				"..ssuuuuuuuuss..",
				"...ssssssssss...",
			],
		},
	},
	{
		id: "pixel:crab",
		name: "珊瑚蟹",
		description: "零描边方正珊瑚小蟹，双钳随生成节奏轻轻律动。",
		width: 16,
		height: 14,
		source: "musepi",
		palette: {
			o: "#d97757",
			s: "#b45638",
			e: "#1f1613",
			y: "#ffd166",
		},
		frames: {
			idle: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"...oooooooooo...",
				"..oooooooooooo..",
				"..oooeooooeooo..",
				"..oooeooooeooo..",
				".oooooooooooooo.",
				".oooooooooooooo.",
				"..osssssssssso..",
				"..s..s....s..s..",
				"..s..s....s..s..",
			],
			working: [
				"................",
				"................",
				"................",
				"................",
				"................",
				".oo..........oo.",
				".oo.oooooooo.oo.",
				"..oooooooooooo..",
				"..oooeooooeooo..",
				"..oooeooooeooo..",
				"..oooooooooooo..",
				"..oooooooooooo..",
				"..osssssssssso..",
				"..s..s....s..s..",
			],
			happy: [
				"................",
				"................",
				"................",
				"................",
				"................",
				".oo...y..y...oo.",
				".oo.oooooooo.oo.",
				"..oooooooooooo..",
				"..oooeooooeooo..",
				"..ooeoeoooeoeo..",
				"..oooooooooooo..",
				"..oooooooooooo..",
				"..osssssssssso..",
				".s...s....s...s.",
			],
			sleep: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"...oooooooooo...",
				"..oooooooooooo..",
				"..ooossoosssoo..",
				".oooooooooooooo.",
				"..osssssssssso..",
				"..s..s....s..s..",
			],
		},
	},
	{
		id: "pixel:cat",
		name: "墨团猫",
		description: "零描边软紫像素小猫，打字时竖耳陪伴，空闲时打盹。",
		width: 16,
		height: 14,
		source: "musepi",
		palette: {
			p: "#7a68b8",
			s: "#56478a",
			l: "#a596db",
			e: "#fff9ff",
			c: "#f4a3c4",
			y: "#ffd166",
		},
		frames: {
			idle: [
				"................",
				"................",
				"................",
				"................",
				"..pp........pp..",
				"..plp......plp..",
				"..pppppppppppp..",
				"..pppppppppppp..",
				"..pppeppppeppp..",
				"..pppeppppeppp..",
				"..ppcppppppcpp..",
				"..plpppppppplp..",
				"...ssssssssss...",
				"...ss......ss...",
			],
			working: [
				"................",
				"................",
				"................",
				"................",
				"..pp........pp..",
				"..plp......plp..",
				"..pppppppppppp..",
				"..pppppppppppp..",
				"..pppyppppyppp..",
				"..pppyppppyppp..",
				"..ppcppppppcpp..",
				"..plpppppppplp..",
				"...ssssssssss...",
				"..ss........ss..",
			],
			happy: [
				"................",
				"................",
				"................",
				"................",
				"..pp..y..y..pp..",
				"..plp......plp..",
				"..pppppppppppp..",
				"..pppppppppppp..",
				"..pppeppppeppp..",
				"..ppepepppepep..",
				"..ppcppppppcpp..",
				"..plpppppppplp..",
				"...ssssssssss...",
				"..ss........ss..",
			],
			sleep: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"..pp........pp..",
				"..plp......plp..",
				"..pppppppppppp..",
				"..pppssppppssp..",
				"..ppcppppppcpp..",
				"..plpppppppplp..",
				"...ssssssssss...",
			],
		},
	},
	{
		id: "pixel:fox",
		name: "赤灵狐",
		description: "暖橙零描边尖耳小狐狸，奶油白面颊与轻摆双耳。",
		width: 16,
		height: 14,
		source: "musepi",
		palette: {
			o: "#e37e3f",
			s: "#b85c26",
			w: "#fff4e6",
			e: "#221815",
			c: "#f48f9c",
		},
		frames: {
			idle: [
				"................",
				"................",
				"................",
				"................",
				".oo..........oo.",
				".owo........owo.",
				".oooooooooooooo.",
				"..oooooooooooo..",
				"..oooeooooeooo..",
				"..oooeooooeooo..",
				"..wocowwwwocow..",
				"..wwwwwwwwwwww..",
				"...sswwwwwwss...",
				"...ss......ss...",
			],
			working: [
				"................",
				"................",
				"................",
				"................",
				".oo..........oo.",
				".owo........owo.",
				".oooooooooooooo.",
				"..oooooooooooo..",
				"..oooeooooeooo..",
				"..oooeooooeooo..",
				"..wocowwwwocow..",
				"..wwwwwwwwwwww..",
				"...sswwwwwwss...",
				"..ss........ss..",
			],
			happy: [
				"................",
				"................",
				"................",
				"................",
				".oo..........oo.",
				".owo........owo.",
				".oooooooooooooo.",
				"..oooooooooooo..",
				"..oooeooooeooo..",
				"..ooeoeoooeoeo..",
				"..wocowwwwocow..",
				"..wwwwwwwwwwww..",
				"...sswwwwwwss...",
				"..ss........ss..",
			],
			sleep: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				".oo..........oo.",
				".owo........owo.",
				".oooooooooooooo.",
				"..ooossoosssoo..",
				"..wocowwwwocow..",
				"..wwwwwwwwwwww..",
				"...sswwwwwwss...",
			],
		},
	},
	{
		id: "pixel:slime",
		name: "星露团",
		description: "零描边通透天青水滴史莱姆，随思考起伏轻轻弹跳。",
		width: 16,
		height: 14,
		source: "musepi",
		palette: {
			b: "#4ea8de",
			s: "#2d7fb3",
			l: "#9be3f5",
			w: "#f0fbff",
			e: "#172536",
			y: "#ffe066",
		},
		frames: {
			idle: [
				"................",
				"................",
				"................",
				"................",
				"................",
				".....llllll.....",
				"...llwbbbblll...",
				"..lbbbbbbbbbbl..",
				".bbbbbbbbbbbbbb.",
				".bbbbebbbbebbbb.",
				".bbbbebbbbebbbb.",
				".bbbbbbbbbbbbbb.",
				"..ssbbbbbbbbss..",
				"...ssssssssss...",
			],
			working: [
				"................",
				"................",
				"................",
				"................",
				"................",
				".....llllll.....",
				"...llwbbbblll...",
				"..lbbbbbbbbbbl..",
				".bbbbbbbbbbbbbb.",
				".bbbbybbbbybbbb.",
				".bbbbybbbbybbbb.",
				".bbbbbbbbbbbbbb.",
				"..ssbbbbbbbbss..",
				"...ssssssssss...",
			],
			happy: [
				"................",
				"................",
				"................",
				"................",
				".......yy.......",
				".....llllll.....",
				"...llwbbbblll...",
				"..lbbbbbbbbbbl..",
				".bbbbbbbbbbbbbb.",
				".bbbbebbbbebbbb.",
				".bbbebebbebebbb.",
				".bbbbbbbbbbbbbb.",
				"..ssbbbbbbbbss..",
				"...ssssssssss...",
			],
			sleep: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				"................",
				".....llllll.....",
				"...llwbbbblll...",
				"..lbbbbbbbbbbl..",
				".bbbssbbbbssbbb.",
				".bbbbbbbbbbbbbb.",
				"..ssbbbbbbbbss..",
				"...ssssssssss...",
			],
		},
	},
];

export function sanitizePixelPet(raw: unknown): PixelPetDefinition | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	const rawId = typeof obj.id === "string" ? obj.id.trim() : "";
	if (!rawId) return null;
	const id = rawId.startsWith(PIXEL_PET_PREFIX) ? rawId : `${PIXEL_PET_PREFIX}${rawId}`;
	const name = typeof obj.name === "string" ? obj.name.trim().slice(0, 48) : "";
	if (!name) return null;
	const description = typeof obj.description === "string" ? obj.description.trim().slice(0, 160) : "";

	const widthRaw = Number(obj.width);
	const heightRaw = Number(obj.height);
	const width = Number.isFinite(widthRaw)
		? Math.max(PIXEL_PET_MIN_SIZE, Math.min(PIXEL_PET_MAX_SIZE, Math.round(widthRaw)))
		: 16;
	const height = Number.isFinite(heightRaw)
		? Math.max(PIXEL_PET_MIN_SIZE, Math.min(PIXEL_PET_MAX_SIZE, Math.round(heightRaw)))
		: 14;

	const palette: Record<string, string> = {};
	if (obj.palette && typeof obj.palette === "object" && !Array.isArray(obj.palette)) {
		for (const [key, val] of Object.entries(obj.palette as Record<string, unknown>)) {
			if (key.length !== 1 || key === "." || key === " ") continue;
			if (typeof val === "string" && isValidHexColor(val)) {
				palette[key] = val.trim();
			}
		}
	}

	const rawFrames =
		obj.frames && typeof obj.frames === "object" && !Array.isArray(obj.frames)
			? (obj.frames as Record<string, unknown>)
			: null;
	if (!rawFrames) return null;

	const normalizeRows = (value: unknown, fallback: string[]): string[] => {
		if (!Array.isArray(value) || value.length === 0) return fallback.map(r => r);
		const rows: string[] = [];
		for (let y = 0; y < height; y += 1) {
			const src = typeof value[y] === "string" ? (value[y] as string) : "";
			let row = "";
			for (let x = 0; x < width; x += 1) {
				const ch = src[x] ?? ".";
				row += ch !== "." && palette[ch] ? ch : ".";
			}
			rows.push(row);
		}
		return rows;
	};

	const blankRows = Array.from({ length: height }, () => ".".repeat(width));
	const idle = normalizeRows(rawFrames.idle, blankRows);
	const frames: Record<PixelPetFrameName, string[]> = {
		idle,
		working: normalizeRows(rawFrames.working, idle),
		happy: normalizeRows(rawFrames.happy, idle),
		sleep: normalizeRows(rawFrames.sleep, idle),
	};

	return {
		id,
		name,
		description,
		width,
		height,
		palette,
		frames,
		custom: true,
		updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
	};
}

/**
 * Compile a pixel grid frame to a compact RLE-merged crisp SVG data URL.
 * Pure XML rects, zero scripts, zero external references.
 */
export function compilePixelFrameToSvg(
	pet: Pick<PixelPetDefinition, "width" | "height" | "palette">,
	rows: readonly string[],
): string {
	const rects: string[] = [];
	const w = pet.width;
	const h = pet.height;

	for (let y = 0; y < h; y += 1) {
		const row = rows[y] ?? "";
		let x = 0;
		while (x < w) {
			const ch = row[x] ?? ".";
			const color = ch === "." ? undefined : pet.palette[ch];
			if (!color || !isValidHexColor(color)) {
				x += 1;
				continue;
			}
			let run = 1;
			while (x + run < w && row[x + run] === ch) {
				run += 1;
			}
			rects.push(`<rect x="${x}" y="${y}" width="${run}" height="1" fill="${color}"/>`);
			x += run;
		}
	}

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w * 4}" height="${h * 4}" shape-rendering="crispEdges">${rects.join("")}</svg>`;
}

export function svgTextToDataUrl(svg: string): string {
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function compilePixelPetToSvgStates(pet: PixelPetDefinition): {
	spritesheet: string;
	svgStates: Record<string, string>;
} {
	const idle = svgTextToDataUrl(compilePixelFrameToSvg(pet, pet.frames.idle));
	const working = svgTextToDataUrl(compilePixelFrameToSvg(pet, pet.frames.working));
	const happy = svgTextToDataUrl(compilePixelFrameToSvg(pet, pet.frames.happy));
	const sleep = svgTextToDataUrl(compilePixelFrameToSvg(pet, pet.frames.sleep));
	return {
		spritesheet: idle,
		svgStates: {
			idle,
			working,
			waiting: sleep,
			failed: working,
			idle_random_1: happy,
			idle_random_2: sleep,
		},
	};
}

function shiftGrid(rows: readonly string[], width: number, height: number, dx: number, dy: number): string[] {
	const blank = ".".repeat(width);
	const out: string[] = [];
	for (let y = 0; y < height; y += 1) {
		const srcY = y - dy;
		if (srcY < 0 || srcY >= rows.length) {
			out.push(blank);
			continue;
		}
		const src = rows[srcY] ?? blank;
		let row = "";
		for (let x = 0; x < width; x += 1) {
			const srcX = x - dx;
			row += srcX >= 0 && srcX < src.length ? (src[srcX] ?? ".") : ".";
		}
		out.push(row);
	}
	return out;
}

/** Crisp integer-grid squash: removes one middle torso row and lowers top by 1px
 *  so breathing/landing reads as true 8-bit pixel motion rather than CSS blur. */
function squashGrid(rows: readonly string[], width: number, height: number): string[] {
	const blank = ".".repeat(width);
	let first = -1;
	let last = -1;
	for (let y = 0; y < rows.length; y += 1) {
		if (/[^.]/.test(rows[y] ?? "")) {
			if (first === -1) first = y;
			last = y;
		}
	}
	if (first === -1 || last - first < 4) return [...rows];
	const dropIdx = Math.round((first + last) / 2);
	const compacted: string[] = [];
	for (let y = 0; y < rows.length; y += 1) {
		if (y === dropIdx) continue;
		compacted.push(rows[y] ?? blank);
	}
	// Pad blank row at the top so feet stay grounded on the exact baseline.
	compacted.unshift(blank);
	return compacted.slice(0, height);
}

function topRowOf(rows: readonly string[]): number {
	const idx = rows.findIndex(row => /[^.]/.test(row));
	return idx === -1 ? 0 : idx;
}

/** Crisp integer-grid stretch: duplicates one middle torso row upward while
 *  keeping feet locked flush on the baseline. */
function stretchGrid(rows: readonly string[], width: number, height: number): string[] {
	let first = -1;
	let last = -1;
	for (let y = 0; y < rows.length; y += 1) {
		if (/[^.]/.test(rows[y] ?? "")) {
			if (first === -1) first = y;
			last = y;
		}
	}
	if (first <= 0 || last - first < 4) return [...rows];
	const dupIdx = Math.round((first + last) / 2);
	const out: string[] = [];
	for (let y = 0; y < rows.length; y += 1) {
		out.push(rows[y] ?? ".".repeat(width));
		if (y === dupIdx) out.push(rows[y] ?? ".".repeat(width));
	}
	// Drop one blank top row so feet stay grounded on row height - 1.
	return out.slice(out.length - height);
}

/** Dynamically blend the eye band halfway between open (`idle`) and closed (`sleep`). */
function halfBlinkGrid(idleRows: readonly string[], sleepRows: readonly string[]): string[] {
	const out = [...idleRows];
	const idleTop = topRowOf(idleRows);
	const eyeRow = Math.min(idleRows.length - 2, idleTop + 3);
	const sleepTop = topRowOf(sleepRows);
	const closedRow = sleepRows[Math.min(sleepRows.length - 1, sleepTop + 2)];
	if (closedRow && eyeRow >= 0 && eyeRow < out.length) {
		out[eyeRow] = closedRow;
	}
	return out;
}

const ACCENT_PALETTE: Record<string, string> = {
	"~": "#9cc3ff",
	"^": "#e6f4ff",
	"*": "#ffe066",
	"!": "#fff7cc",
	"+": "#f48fb1",
	z: "#94a3b8",
	Z: "#cbd5e1",
	m: "#f6c95b",
};

function overlayGridPixels(
	rows: readonly string[],
	width: number,
	pixels: ReadonlyArray<readonly [number, number, string]>,
): string[] {
	const grid = rows.map(row => row.split(""));
	for (const [x, y, ch] of pixels) {
		if (y >= 0 && y < grid.length && x >= 0 && x < width) {
			grid[y]![x] = ch;
		}
	}
	return grid.map(chars => chars.join(""));
}

/** Crisp 4x4 pixel eighth note (♪): rounded 2x2 notehead with warm sheen `m`,
 *  3px stem, and curved flag extending right. Anchored at top-left (ox, oy). */
function eighthNotePixels(ox: number, oy: number): Array<readonly [number, number, string]> {
	return [
		[ox + 2, oy, "y"],
		[ox + 3, oy, "y"],
		[ox + 2, oy + 1, "y"],
		[ox + 3, oy + 1, "m"],
		[ox + 1, oy + 2, "m"],
		[ox + 2, oy + 2, "y"],
		[ox + 1, oy + 3, "y"],
		[ox + 2, oy + 3, "y"],
	];
}

/** Compact 3x3 pixel eighth note (♪) for paired / echo note motion. */
function miniNotePixels(ox: number, oy: number): Array<readonly [number, number, string]> {
	return [
		[ox + 1, oy, "y"],
		[ox + 2, oy, "m"],
		[ox + 1, oy + 1, "y"],
		[ox, oy + 2, "m"],
		[ox + 1, oy + 2, "y"],
	];
}

/** Crisp 6x4 beamed double eighth note (♫) with glinting dual noteheads. */
function beamedNotePixels(ox: number, oy: number): Array<readonly [number, number, string]> {
	return [
		[ox + 1, oy, "y"],
		[ox + 2, oy, "y"],
		[ox + 3, oy, "y"],
		[ox + 4, oy, "y"],
		[ox + 5, oy, "y"],
		[ox + 1, oy + 1, "y"],
		[ox + 5, oy + 1, "y"],
		[ox, oy + 2, "m"],
		[ox + 1, oy + 2, "y"],
		[ox + 4, oy + 2, "m"],
		[ox + 5, oy + 2, "y"],
		[ox, oy + 3, "y"],
		[ox + 1, oy + 3, "y"],
		[ox + 4, oy + 3, "y"],
		[ox + 5, oy + 3, "y"],
	];
}

function compileAnimatedFrame(
	pet: Pick<PixelPetDefinition, "width" | "height" | "palette">,
	rows: readonly string[],
): string {
	// Overlay reserved non-alphanumeric accent keys only when absent from user palette.
	const palette: Record<string, string> = { ...ACCENT_PALETTE, ...pet.palette };
	return svgTextToDataUrl(compilePixelFrameToSvg({ width: pet.width, height: pet.height, palette }, rows));
}

export interface PixelPetCycle {
	urls: string[];
	durationsMs: number[];
}

/**
 * Compile rich crisp integer-grid multi-frame animation cycles (4–7 frames per
 * state) for both built-in and custom pixel pets:
 * - `idle`: natural half/full blink + gentle inhale/exhale + signature glint
 * - `working`: per-pet animated action (spout fountain / drifting note / crab
 *   scuttle / slime squash-bounce / thinking sparkles & side steps)
 * - `happy`: anticipation squash + bounce + rising sparkles & hearts
 * - `sleep`: grounded breathing squash + floating pixel `z → zZ → Z` trail
 */
export function buildPixelPetCycleFrames(pet: PixelPetDefinition, state: PixelPetFrameName): PixelPetCycle {
	const w = pet.width;
	const h = pet.height;
	const f = (rows: readonly string[]) => compileAnimatedFrame(pet, rows);
	const idleBase = pet.frames.idle;
	const workBase = pet.frames.working;
	const happyBase = pet.frames.happy;
	const sleepBase = pet.frames.sleep;

	if (state === "idle") {
		const idleTop = topRowOf(idleBase);
		const halfBlink = halfBlinkGrid(idleBase, sleepBase);
		const inhale = shiftGrid(idleBase, w, h, 0, -1);
		const exhale = squashGrid(idleBase, w, h);
		const quirk =
			pet.id === "pixel:deepy"
				? overlayGridPixels(idleBase, w, [
						[7, Math.max(0, idleTop - 2), "~"],
						[8, Math.max(0, idleTop - 3), "^"],
					])
				: pet.id === "pixel:musepi"
					? overlayGridPixels(idleBase, w, eighthNotePixels(10, Math.max(0, idleTop - 5)))
					: pet.id === "pixel:crab"
						? shiftGrid(idleBase, w, h, -1, 0)
						: pet.id === "pixel:slime"
							? stretchGrid(idleBase, w, h)
							: overlayGridPixels(inhale, w, [[w - 2, Math.max(0, idleTop - 2), "!"]]);
		return {
			urls: [f(idleBase), f(halfBlink), f(sleepBase), f(idleBase), f(quirk), f(exhale), f(idleBase)],
			durationsMs: [1500, 80, 130, 820, 460, 320, 680],
		};
	}

	if (state === "working") {
		const idleTop = topRowOf(idleBase);
		const workTop = topRowOf(workBase);
		if (pet.id === "pixel:deepy") {
			const spout1 = overlayGridPixels(idleBase, w, [
				[7, Math.max(0, idleTop - 1), "^"],
				[8, Math.max(0, idleTop - 1), "^"],
				[7, Math.max(0, idleTop - 2), "~"],
			]);
			const spout2 = overlayGridPixels(workBase, w, [
				[6, Math.max(0, workTop - 1), "^"],
				[9, Math.max(0, workTop - 1), "^"],
			]);
			const spout3 = overlayGridPixels(shiftGrid(idleBase, w, h, 0, -1), w, [
				[4, Math.max(0, idleTop - 3), "~"],
				[11, Math.max(0, idleTop - 3), "~"],
				[7, Math.max(0, idleTop - 4), "^"],
				[8, Math.max(0, idleTop - 4), "^"],
			]);
			const spout4 = overlayGridPixels(squashGrid(idleBase, w, h), w, [
				[3, Math.max(0, idleTop - 1), "~"],
				[12, Math.max(0, idleTop - 1), "~"],
			]);
			return {
				urls: [f(idleBase), f(spout1), f(workBase), f(spout2), f(spout3), f(spout4)],
				durationsMs: [210, 180, 200, 180, 210, 200],
			};
		}
		if (pet.id === "pixel:musepi") {
			// Delicate amber + gold-glint ♪ and ♫ notes floating in musical cadence.
			const notePair = overlayGridPixels(idleBase, w, [...eighthNotePixels(11, 0), ...miniNotePixels(2, 1)]);
			const noteBeamed = overlayGridPixels(shiftGrid(idleBase, w, h, 0, -1), w, beamedNotePixels(5, 0));
			const noteLeft = overlayGridPixels(shiftGrid(idleBase, w, h, 1, 0), w, eighthNotePixels(1, 0));
			const squat = overlayGridPixels(squashGrid(idleBase, w, h), w, eighthNotePixels(10, 1));
			return {
				urls: [f(workBase), f(notePair), f(noteBeamed), f(noteLeft), f(squat), f(idleBase)],
				durationsMs: [210, 200, 220, 200, 190, 180],
			};
		}
		if (pet.id === "pixel:crab") {
			const stepL = shiftGrid(workBase, w, h, -1, 0);
			const stepR = shiftGrid(workBase, w, h, 1, 0);
			const snapUp = shiftGrid(workBase, w, h, 0, -1);
			const settle = squashGrid(idleBase, w, h);
			return {
				urls: [f(workBase), f(stepL), f(snapUp), f(stepR), f(settle), f(idleBase)],
				durationsMs: [190, 200, 170, 200, 180, 180],
			};
		}
		if (pet.id === "pixel:cat") {
			// Rhythmic typing tap + ear-tip sparkle rising above the brow.
			const earSpark = overlayGridPixels(workBase, w, [
				[2, Math.max(0, workTop - 1), "*"],
				[w - 3, Math.max(0, workTop - 1), "!"],
			]);
			const tapHop = overlayGridPixels(shiftGrid(workBase, w, h, 0, -1), w, [
				[Math.floor(w / 2), Math.max(0, workTop - 2), "*"],
			]);
			const pawL = shiftGrid(workBase, w, h, -1, 0);
			const pawR = shiftGrid(workBase, w, h, 1, 0);
			const focusSquat = overlayGridPixels(squashGrid(workBase, w, h), w, [[w - 2, Math.max(0, workTop), "!"]]);
			return {
				urls: [f(workBase), f(earSpark), f(tapHop), f(pawL), f(pawR), f(focusSquat)],
				durationsMs: [180, 170, 180, 160, 160, 180],
			};
		}
		if (pet.id === "pixel:fox") {
			// Curious ear-flick + alternating trot step + warm amber glint.
			const flickR = overlayGridPixels(shiftGrid(workBase, w, h, 1, 0), w, [[w - 2, Math.max(0, workTop - 1), "*"]]);
			const perk = overlayGridPixels(stretchGrid(workBase, w, h), w, [
				[Math.floor(w / 2), Math.max(0, workTop - 2), "!"],
			]);
			const flickL = overlayGridPixels(shiftGrid(workBase, w, h, -1, 0), w, [[1, Math.max(0, workTop - 1), "*"]]);
			const pounce = shiftGrid(workBase, w, h, 0, -1);
			const settle = squashGrid(idleBase, w, h);
			return {
				urls: [f(workBase), f(flickR), f(perk), f(flickL), f(pounce), f(settle)],
				durationsMs: [190, 180, 190, 180, 170, 190],
			};
		}
		if (pet.id === "pixel:slime") {
			// True 8-bit gelatinous squash-wide ↔ stretch-tall bounce + bubble glint.
			const squash = squashGrid(workBase, w, h);
			const stretch = overlayGridPixels(stretchGrid(workBase, w, h), w, [
				[Math.floor(w / 2), Math.max(0, workTop - 2), "^"],
			]);
			const hop = overlayGridPixels(shiftGrid(workBase, w, h, 0, -1), w, [
				[w - 4, Math.max(0, workTop - 2), "!"],
				[3, Math.max(0, workTop - 1), "~"],
			]);
			const bubble = overlayGridPixels(squash, w, [[Math.floor(w / 2) + 1, Math.max(0, workTop - 1), "~"]]);
			return {
				urls: [f(workBase), f(squash), f(stretch), f(hop), f(stretch), f(bubble)],
				durationsMs: [170, 160, 170, 190, 160, 180],
			};
		}
		const hop = shiftGrid(workBase, w, h, 0, -1);
		const leanL = overlayGridPixels(shiftGrid(workBase, w, h, -1, 0), w, [[w - 2, Math.max(0, workTop - 1), "*"]]);
		const leanR = overlayGridPixels(shiftGrid(workBase, w, h, 1, 0), w, [[1, Math.max(0, workTop - 1), "!"]]);
		const squat = squashGrid(workBase, w, h);
		const glint = overlayGridPixels(hop, w, [
			[w - 2, Math.max(0, workTop - 2), "*"],
			[w - 3, Math.max(0, workTop - 1), "!"],
		]);
		return {
			urls: [f(workBase), f(hop), f(leanL), f(glint), f(leanR), f(squat)],
			durationsMs: [210, 180, 190, 190, 190, 190],
		};
	}

	if (state === "happy") {
		if (pet.id === "pixel:musepi") {
			// Keep 缪灵's signature musical notes (♪ / ♫) crisp without generic confetti dots.
			const happyBody = happyBase.map((row, idx) => (idx < 5 ? ".".repeat(w) : row));
			const prep = overlayGridPixels(squashGrid(happyBody, w, h), w, miniNotePixels(11, 2));
			const jumpDual = overlayGridPixels(shiftGrid(happyBody, w, h, 0, -1), w, [
				...miniNotePixels(1, 1),
				...eighthNotePixels(11, 0),
			]);
			const jumpPeak = overlayGridPixels(shiftGrid(happyBody, w, h, 0, -1), w, beamedNotePixels(5, 0));
			const swayL = overlayGridPixels(shiftGrid(happyBody, w, h, -1, 0), w, eighthNotePixels(10, 0));
			const swayR = overlayGridPixels(shiftGrid(happyBody, w, h, 1, 0), w, eighthNotePixels(2, 0));
			return {
				urls: [f(prep), f(happyBase), f(jumpDual), f(jumpPeak), f(swayL), f(swayR)],
				durationsMs: [160, 210, 190, 210, 180, 180],
			};
		}
		const happyTop = topRowOf(happyBase);
		const prep = squashGrid(happyBase, w, h);
		const jump1 = overlayGridPixels(shiftGrid(happyBase, w, h, 0, -1), w, [
			[2, Math.max(0, happyTop - 1), "*"],
			[w - 3, Math.max(0, happyTop - 1), "+"],
		]);
		const jump2 = overlayGridPixels(shiftGrid(happyBase, w, h, 0, -1), w, [
			[1, Math.max(0, happyTop - 2), "+"],
			[w - 2, Math.max(0, happyTop - 2), "*"],
			[Math.floor(w / 2), Math.max(0, happyTop - 2), "!"],
		]);
		const swayL = overlayGridPixels(shiftGrid(happyBase, w, h, -1, 0), w, [
			[w - 2, Math.max(0, happyTop - 1), "+"],
			[w - 3, Math.max(0, happyTop), "*"],
		]);
		const swayR = overlayGridPixels(shiftGrid(happyBase, w, h, 1, 0), w, [
			[1, Math.max(0, happyTop - 1), "*"],
			[2, Math.max(0, happyTop), "+"],
		]);
		return {
			urls: [f(prep), f(happyBase), f(jump1), f(jump2), f(swayL), f(swayR)],
			durationsMs: [150, 160, 170, 180, 170, 170],
		};
	}

	const sleepTop = topRowOf(sleepBase);
	const sleepSquat = overlayGridPixels(squashGrid(sleepBase, w, h), w, [[w - 3, Math.max(0, sleepTop - 1), "z"]]);
	const sleepZ2 = overlayGridPixels(sleepBase, w, [
		[w - 3, Math.max(0, sleepTop - 2), "z"],
		[w - 2, Math.max(0, sleepTop - 3), "Z"],
		[w - 1, Math.max(0, sleepTop - 3), "Z"],
	]);
	const sleepZ3 = overlayGridPixels(shiftGrid(sleepBase, w, h, 0, -1), w, [
		[w - 2, Math.max(0, sleepTop - 4), "Z"],
		[w - 1, Math.max(0, sleepTop - 4), "Z"],
	]);
	return {
		urls: [f(sleepBase), f(sleepSquat), f(sleepZ2), f(sleepZ3)],
		durationsMs: [760, 720, 680, 680],
	};
}

/**
 * Parse a pixel pet JSON payload pasted directly from a MusePi session reply
 * (accepts raw JSON or a ```json fenced block) and sanitize it safely.
 */
export function parsePixelPetFromText(rawText: string): PixelPetDefinition | null {
	const trimmed = rawText.trim();
	if (!trimmed) return null;
	const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
	const candidate = fenceMatch ? fenceMatch[1]!.trim() : trimmed;
	try {
		const parsed: unknown = JSON.parse(candidate);
		const clean = sanitizePixelPet(parsed);
		if (!clean) return null;
		return { ...clean, source: "custom", custom: true };
	} catch {
		return null;
	}
}

/**
 * Build a ready-to-send prompt so users can ask any MusePi session to generate
 * or refine a pixel pet matching the exact MusePi minimal 2-tone house style
 * (optional reference-image abstraction instructions included).
 */
export function buildPixelPetDesignPrompt(opts: {
	brief: string;
	name?: string;
	palette?: string;
	hasReferenceImage?: boolean;
}): string {
	const brief =
		opts.brief.trim() || (opts.hasReferenceImage ? "根据我附上的参考图提炼一只像素伙伴" : "一只圆润暖萌的像素小海獭");
	const nameLine = opts.name?.trim() ? `\n- 名称：${opts.name.trim()}` : "";
	const paletteLine = opts.palette?.trim() ? `\n- 配色偏好：${opts.palette.trim()}` : "";
	const refLines = opts.hasReferenceImage
		? [
				"- 参考图转绘约束：我会随消息附上一张参考图。请只提取它的核心轮廓特征（耳朵/冠毛/尾巴/壳纹/标志配色或小物），彻底舍弃照片噪点、复杂光影与细碎描边，用下面的 MusePi 极简双色方块语法重新设计，不要机械缩图。",
			]
		: [];
	return [
		"/skill:companion-design 请为 MusePi 设计一个原创的 16x14 像素宠物，**只输出一个可直接导入的 ```json 代码块**。",
		`- 角色想法：${brief}${nameLine}${paletteLine}`,
		...refLines,
		"- MusePi 统一像素语法规范（务必与内置 `缪灵` / `小深鲸` / `珊瑚蟹` / `墨团猫` 保持同画风）：",
		"  1. **零描边、扁平色块**：禁止黑色外轮廓、禁止渐变与抖动噪点、不要画复杂高光顶边和腮红杂色。",
		"  2. **2–4 个颜色封顶**：1 个主色 + 1 个略暗的底部阴影/脚色 `s` + 1 个实心眼睛色（深底浅瞳或浅底深瞳）+ 最多 1 个点缀色（如肚皮/耳尖/音符）。",
		"  3. **统一的 `1x2` 竖条实心眼**：双眼间距 4–6 列（例如第 5 与第 10 列），`sleep` 变成水平短线，`happy` 变成对称 `^ ^`（各占 2 行），尽量保持对称。",
		"  4. **扁圆稳重剪影**：主体大致落在第 4–13 行、宽约 12–14 列，且每一帧的最后一行（第 13 行）必须贴地着落（不可悬空留白行）。",
		"  5. **参考示例（`缪灵` idle 帧，仅展示风格节奏，请按目标角色重新绘制）**：",
		'     `palette: { "g": "#e5b046", "s": "#b98324", "w": "#fff8e8", "y": "#d9912b" }`',
		"     `idle` rows 5–13: `...gggggggggg...` / `..gggggggggggg..` / `..gggggggggggg..` / `..gggwggggwggg..` / `..gggwggggwggg..` / `..gggggggggggg..` / `..ssggggggggss..` / `...ssssssssss...` / `...ss......ss...`",
		"- 必须包含 4 个等长 16x14 帧：`idle`、`working`、`happy`、`sleep`（`.` 表示透明像素，调色板 key 为单个字符，颜色仅限 #rgb/#rrggbb）。",
		'- JSON 结构：{ "id": "custom-<slug>", "name": "...", "description": "...", "width": 16, "height": 14, "palette": { ... }, "frames": { "idle": [...14 rows], "working": [...14 rows], "happy": [...14 rows], "sleep": [...14 rows] } }',
		"- 输出前请自检：每帧恰好 14 行、每行恰好 16 个字符、第 13 行非全 `.`、所有字符都存在于 palette 或 `.`。",
	].join("\n");
}

function rgbToHex(r: number, g: number, b: number): string {
	const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
	return `#${[clampByte(r), clampByte(g), clampByte(b)].map(v => v.toString(16).padStart(2, "0")).join("")}`;
}

function rgbDistSq(a: readonly [number, number, number], b: readonly [number, number, number]): number {
	const dr = a[0] - b[0];
	const dg = a[1] - b[1];
	const db = a[2] - b[2];
	return dr * dr + dg * dg + db * db;
}

export interface PixelQuantizeOptions {
	name?: string;
	width?: number;
	height?: number;
	maxColors?: number;
}

/**
 * Deterministically convert an RGBA image buffer into a grounded 16x14 MusePi
 * minimal flat-palette pixel pet draft (2–6 colors, auto edge-background strip
 * via border flood-fill so internal white eyes/bellies survive).
 */
export function quantizeRgbaGridToPixelPet(
	rgba: Uint8ClampedArray | readonly number[],
	srcW: number,
	srcH: number,
	opts: PixelQuantizeOptions = {},
): PixelPetDefinition | null {
	if (srcW <= 0 || srcH <= 0 || rgba.length < srcW * srcH * 4) return null;
	const tw = Math.max(PIXEL_PET_MIN_SIZE, Math.min(PIXEL_PET_MAX_SIZE, Math.round(opts.width ?? 16)));
	const th = Math.max(PIXEL_PET_MIN_SIZE, Math.min(PIXEL_PET_MAX_SIZE, Math.round(opts.height ?? 14)));
	const maxColors = Math.max(2, Math.min(6, Math.round(opts.maxColors ?? 4)));

	// Step 1: Area-average downsample keeping alpha coverage clean.
	const cells: Array<[number, number, number] | null> = new Array(tw * th).fill(null);
	for (let ty = 0; ty < th; ty += 1) {
		const y0 = Math.floor((ty * srcH) / th);
		const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * srcH) / th));
		for (let tx = 0; tx < tw; tx += 1) {
			const x0 = Math.floor((tx * srcW) / tw);
			const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * srcW) / tw));
			let sumR = 0;
			let sumG = 0;
			let sumB = 0;
			let opaque = 0;
			let total = 0;
			for (let sy = y0; sy < y1 && sy < srcH; sy += 1) {
				for (let sx = x0; sx < x1 && sx < srcW; sx += 1) {
					const idx = (sy * srcW + sx) * 4;
					total += 1;
					if ((rgba[idx + 3] ?? 0) >= 96) {
						sumR += rgba[idx] ?? 0;
						sumG += rgba[idx + 1] ?? 0;
						sumB += rgba[idx + 2] ?? 0;
						opaque += 1;
					}
				}
			}
			if (opaque > 0 && opaque / Math.max(1, total) >= 0.35) {
				cells[ty * tw + tx] = [sumR / opaque, sumG / opaque, sumB / opaque];
			}
		}
	}

	// Step 2: Remove uniform edge-connected background (flood-fill preserves internal whites).
	const cornerCoords = [
		[0, 0],
		[tw - 1, 0],
		[0, th - 1],
		[tw - 1, th - 1],
	] as const;
	const cornerColors = cornerCoords
		.map(([x, y]) => cells[y * tw + x])
		.filter((c): c is [number, number, number] => c !== null);
	if (cornerColors.length >= 3) {
		const bg: [number, number, number] = [
			cornerColors.reduce((s, c) => s + c[0], 0) / cornerColors.length,
			cornerColors.reduce((s, c) => s + c[1], 0) / cornerColors.length,
			cornerColors.reduce((s, c) => s + c[2], 0) / cornerColors.length,
		];
		const cornersUniform = cornerColors.every(c => rgbDistSq(c, bg) <= 44 * 44);
		if (cornersUniform) {
			const queue: number[] = [];
			const seen = new Uint8Array(tw * th);
			const push = (x: number, y: number) => {
				if (x < 0 || x >= tw || y < 0 || y >= th) return;
				const i = y * tw + x;
				if (seen[i]) return;
				const col = cells[i];
				if (col && rgbDistSq(col, bg) <= 46 * 46) {
					seen[i] = 1;
					queue.push(i);
				}
			};
			for (let x = 0; x < tw; x += 1) {
				push(x, 0);
				push(x, th - 1);
			}
			for (let y = 0; y < th; y += 1) {
				push(0, y);
				push(tw - 1, y);
			}
			while (queue.length > 0) {
				const i = queue.pop()!;
				cells[i] = null;
				const x = i % tw;
				const y = Math.floor(i / tw);
				push(x - 1, y);
				push(x + 1, y);
				push(x, y - 1);
				push(x, y + 1);
			}
		}
	}

	const fgPixels = cells.filter((c): c is [number, number, number] => c !== null);
	if (fgPixels.length === 0) return null;

	// Step 3: Deterministic farthest-point seeding (starting from most frequent color) + k-means.
	const buckets = new Map<string, { color: [number, number, number]; count: number }>();
	for (const c of fgPixels) {
		const hex = rgbToHex(Math.round(c[0] / 8) * 8, Math.round(c[1] / 8) * 8, Math.round(c[2] / 8) * 8);
		const prev = buckets.get(hex);
		if (prev) prev.count += 1;
		else buckets.set(hex, { color: [c[0], c[1], c[2]], count: 1 });
	}
	const sortedBuckets = [...buckets.values()].sort((a, b) => b.count - a.count);
	const k = Math.min(maxColors, sortedBuckets.length);
	const centroids: Array<[number, number, number]> = [[...sortedBuckets[0]!.color]];
	while (centroids.length < k) {
		let bestScore = -1;
		let bestColor: [number, number, number] = sortedBuckets[0]!.color;
		for (const bucket of sortedBuckets) {
			const minDist = Math.min(...centroids.map(ct => rgbDistSq(bucket.color, ct)));
			const score = minDist * Math.sqrt(bucket.count);
			if (score > bestScore) {
				bestScore = score;
				bestColor = bucket.color;
			}
		}
		centroids.push([...bestColor]);
	}
	for (let iter = 0; iter < 8; iter += 1) {
		const sums: Array<[number, number, number, number]> = centroids.map(() => [0, 0, 0, 0]);
		for (const px of fgPixels) {
			let best = 0;
			let bestD = Infinity;
			for (let ci = 0; ci < centroids.length; ci += 1) {
				const d = rgbDistSq(px, centroids[ci]!);
				if (d < bestD) {
					bestD = d;
					best = ci;
				}
			}
			sums[best]![0] += px[0];
			sums[best]![1] += px[1];
			sums[best]![2] += px[2];
			sums[best]![3] += 1;
		}
		for (let ci = 0; ci < centroids.length; ci += 1) {
			const s = sums[ci]!;
			if (s[3] > 0) centroids[ci] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
		}
	}

	const keys = ["a", "b", "c", "d", "f", "g"];
	const palette: Record<string, string> = {};
	centroids.forEach((c, idx) => {
		palette[keys[idx]!] = rgbToHex(c[0], c[1], c[2]);
	});

	// Step 4: Build rows and anchor flush onto the bottom baseline row (th - 1).
	const rawRows: string[] = [];
	let lastNonBlank = -1;
	for (let y = 0; y < th; y += 1) {
		let row = "";
		for (let x = 0; x < tw; x += 1) {
			const px = cells[y * tw + x];
			if (!px) {
				row += ".";
				continue;
			}
			let best = 0;
			let bestD = Infinity;
			for (let ci = 0; ci < centroids.length; ci += 1) {
				const d = rgbDistSq(px, centroids[ci]!);
				if (d < bestD) {
					bestD = d;
					best = ci;
				}
			}
			row += keys[best]!;
		}
		if (/[^.]/.test(row)) lastNonBlank = y;
		rawRows.push(row);
	}
	const drop = Math.max(0, th - 1 - lastNonBlank);
	const grounded =
		drop > 0 ? [...Array.from({ length: drop }, () => ".".repeat(tw)), ...rawRows.slice(0, th - drop)] : rawRows;

	const slug = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
	return {
		id: `${PIXEL_PET_PREFIX}custom-${slug}`,
		name: opts.name?.trim() || "参考图像素宠物",
		description: "由参考图提炼生成的 MusePi 极简风格像素草稿，可在编辑器中微调细节与表情。",
		width: tw,
		height: th,
		palette,
		frames: {
			idle: [...grounded],
			working: [...grounded],
			happy: [...grounded],
			sleep: [...grounded],
		},
		source: "custom",
		custom: true,
		updatedAt: Date.now(),
	};
}

export function loadCustomPixelPets(): PixelPetDefinition[] {
	try {
		const raw = localStorage.getItem(PIXEL_PETS_STORAGE_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const out: PixelPetDefinition[] = [];
		for (const item of parsed) {
			const clean = sanitizePixelPet(item);
			if (clean) out.push(clean);
		}
		return out;
	} catch {
		return [];
	}
}

export function saveCustomPixelPets(pets: readonly PixelPetDefinition[]): void {
	localStorage.setItem(PIXEL_PETS_STORAGE_KEY, JSON.stringify(pets));
}

export function listAllPixelPets(): PixelPetDefinition[] {
	return [...BUILTIN_PIXEL_PETS, ...loadCustomPixelPets()];
}

export function findPixelPetById(id: string): PixelPetDefinition | null {
	return loadCustomPixelPets().find(pet => pet.id === id) ?? BUILTIN_PIXEL_PETS.find(pet => pet.id === id) ?? null;
}

export function upsertCustomPixelPet(pet: PixelPetDefinition): PixelPetDefinition[] {
	const clean = sanitizePixelPet(pet);
	if (!clean) throw new Error("Invalid pixel pet definition");
	const current = loadCustomPixelPets();
	const exists = current.some(item => item.id === clean.id);
	const next = exists
		? current.map(item => (item.id === clean.id ? { ...clean, updatedAt: Date.now() } : item))
		: [...current, { ...clean, updatedAt: Date.now() }];
	saveCustomPixelPets(next);
	return next;
}

export function deleteCustomPixelPet(id: string): PixelPetDefinition[] {
	const next = loadCustomPixelPets().filter(item => item.id !== id);
	saveCustomPixelPets(next);
	return next;
}

export function clonePixelPetAsCustom(source: PixelPetDefinition, customName?: string): PixelPetDefinition {
	const slug = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
	return {
		id: `${PIXEL_PET_PREFIX}custom-${slug}`,
		name: customName ?? `${source.name} 副本`,
		description: source.description,
		width: source.width,
		height: source.height,
		palette: { ...source.palette },
		frames: {
			idle: [...source.frames.idle],
			working: [...source.frames.working],
			happy: [...source.frames.happy],
			sleep: [...source.frames.sleep],
		},
		custom: true,
		updatedAt: Date.now(),
	};
}

export function createBlankPixelPet(size = 16): PixelPetDefinition {
	const safeSize = Math.max(PIXEL_PET_MIN_SIZE, Math.min(PIXEL_PET_MAX_SIZE, Math.round(size)));
	const blank = Array.from({ length: safeSize }, () => ".".repeat(safeSize));
	const slug = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
	return {
		id: `${PIXEL_PET_PREFIX}custom-${slug}`,
		name: "新像素宠物",
		description: "自定义创作的像素伙伴。",
		width: safeSize,
		height: safeSize,
		palette: {
			k: "#27272a",
			a: "#6366f1",
			l: "#a5b4fc",
			w: "#ffffff",
			p: "#f472b6",
			y: "#fbbf24",
		},
		frames: {
			idle: [...blank],
			working: [...blank],
			happy: [...blank],
			sleep: [...blank],
		},
		custom: true,
		updatedAt: Date.now(),
	};
}
