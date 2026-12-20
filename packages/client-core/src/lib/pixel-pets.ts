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
		name: "音符球",
		description: "MusePi 品牌像素吉祥物，暖金音符天线随思考节奏闪烁。",
		width: 16,
		height: 14,
		source: "musepi",
		palette: {
			d: "#36312d",
			s: "#574e45",
			g: "#e5b44a",
			l: "#ffebb0",
			e: "#fff9ec",
			c: "#f29d87",
		},
		frames: {
			idle: [
				"........gg......",
				"........g.g.....",
				".......gg.......",
				"....ssssssss....",
				"..ssddddddddss..",
				"..sdddddddddds..",
				".sddeeddddeedds.",
				".sddeeddddeedds.",
				".sdccddddddccds.",
				".sddssssssssdds.",
				"..sdddgddgddds..",
				"...ssddssddss...",
				"....dd....dd....",
				"................",
			],
			working: [
				"........ll..g...",
				"........lg......",
				".......gg.......",
				"....dddddddd....",
				"..dddddddddddd..",
				".dddllddddllddd.",
				".dddggddddggddd.",
				".ddccddddddccdd.",
				".ddssssssssssdd.",
				"..ddddgddgdddd..",
				"...ddssssssdd...",
				"...dd......dd...",
				"................",
				"................",
			],
			happy: [
				"..g.....ll....g.",
				"........g.g.....",
				".......gg.......",
				"....dddddddd....",
				"..dddddddddddd..",
				".dddeeddddeeddd.",
				".ddde.dddd.eddd.",
				".ddccddddddccdd.",
				".ddsssllllsssdd.",
				"..ddddgddgdddd..",
				"...ddssssssdd...",
				"..dd........dd..",
				"................",
				"................",
			],
			sleep: [
				"................",
				"........gg......",
				"........g.g.....",
				".......gg.......",
				"....dddddddd....",
				"..dddddddddddd..",
				".dddddddddddddd.",
				".ddsggddddggsdd.",
				".ddccddddddccdd.",
				".ddssssssssssdd.",
				"..dddddddddddd..",
				"...ssssssssss...",
				"................",
				"................",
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
				"...bbbbbbbbbb...",
				"..bbbbbbbbbbbb..",
				"..bbobbbbbbobbb.",
				"..bbobbbbbbobbb.",
				".bbbbbbbbbbbbbb.",
				"..bbuuuuuuuubb..",
				"..ssuuuuuuuuss..",
				"...ssssssssss...",
				"................",
				"................",
			],
			working: [
				".....w...w......",
				"......www.......",
				".......t........",
				".......w........",
				"...bbbbbbbbbb...",
				"..bbbbbbbbbbbb..",
				"..bbobbbbbbobbb.",
				"..bbobbbbbbobbb.",
				".bbbbbbbbbbbbbb.",
				"..bbuuuuuuuubb..",
				"..ssuuuuuuuuss..",
				"...ssssssssss...",
				"................",
				"................",
			],
			happy: [
				"...w..w.w..w....",
				"....w..w..w.....",
				"......ttt.......",
				".......w........",
				"...bbbbbbbbbb...",
				"..bbbbbbbbbbbb..",
				"..bbobbbbbbobbb.",
				"..boboobbboobob.",
				".bbbbbbbbbbbbbb.",
				"..bbuuuuuuuubb..",
				"..ssuuuuuuuuss..",
				"...ssssssssss...",
				"................",
				"................",
			],
			sleep: [
				"................",
				"................",
				"................",
				"................",
				"................",
				"...bbbbbbbbbb...",
				"..bbbbbbbbbbbb..",
				"..bboobbbboobbb.",
				".bbbbbbbbbbbbbb.",
				"..bbuuuuuuuubb..",
				"..ssuuuuuuuuss..",
				"...ssssssssss...",
				"................",
				"................",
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
			s: "#b65a3c",
			e: "#181513",
			y: "#ffd166",
		},
		frames: {
			idle: [
				"................",
				"................",
				"...oooooooooo...",
				"...oooooooooo...",
				"...ooeooooeeo...",
				"...ooeooooeeo...",
				".oooooooooooooo.",
				".oooooooooooooo.",
				"...oooooooooo...",
				"...so.s..s.os...",
				"...s..s..s..s...",
				"................",
				"................",
				"................",
			],
			working: [
				".oo..........oo.",
				".oo.oooooooo.oo.",
				"...oooooooooo...",
				"...ooeooooeeo...",
				"...ooeooooeeo...",
				"...oooooooooo...",
				"...oooooooooo...",
				"...os.s..s.so...",
				"...s..s..s..s...",
				"................",
				"................",
				"................",
				"................",
				"................",
			],
			happy: [
				".oo....yy....oo.",
				".oo.oooooooo.oo.",
				"...oooooooooo...",
				"...oeoooooooe...",
				"...o.eooooe.o...",
				"...oooooooooo...",
				"...oooooooooo...",
				"..os..s..s..so..",
				"..s...s..s...s..",
				"................",
				"................",
				"................",
				"................",
				"................",
			],
			sleep: [
				"................",
				"................",
				"................",
				"...oooooooooo...",
				"...oooooooooo...",
				"...ooeeooeeoo...",
				".oooooooooooooo.",
				"...osssssssso...",
				"...s..s..s..s...",
				"................",
				"................",
				"................",
				"................",
				"................",
			],
		},
	},
	{
		id: "pixel:cat",
		name: "墨团猫",
		description: "圆耳像素小猫，打字时竖耳陪伴，空闲时打盹。",
		width: 16,
		height: 14,
		source: "musepi",
		palette: {
			k: "#2a2538",
			p: "#6b5ca5",
			l: "#9b8cd6",
			e: "#f7f5ff",
			c: "#f0a6ca",
			y: "#ffd166",
		},
		frames: {
			idle: [
				"................",
				"...kk......kk...",
				"..kpkp....kpkp..",
				"..kplkkkkkklpk..",
				".kppppppppppppk.",
				".kpppeeppeepppk.",
				".kpppeeppeepppk.",
				".kppcpkppkpcpkk.",
				"..kppppppppppk..",
				"..kplpppppplpk..",
				"...kppppppppk...",
				"...kp.k..k.pk...",
				"...kk.kk.kk.kk..",
				"................",
			],
			working: [
				"...kk......kk...",
				"..kpkp....kpkp..",
				"..kplkkkkkklpk..",
				".kppppppppppppk.",
				".kpppyyppyypppk.",
				".kpppyyppyypppk.",
				".kppcppkkppcppk.",
				"..kppppppppppk..",
				"..kplpppppplpk..",
				"...kppppppppk...",
				"..kp..k..k..pk..",
				"..kk..kk.kk.kk..",
				"................",
				"................",
			],
			happy: [
				"................",
				"...kk..yy..kk...",
				"..kpkp.yy.kpkp..",
				"..kplkkkkkklpk..",
				".kppppppppppppk.",
				".kppkeekkeekppk.",
				".kppkppkkppkppk.",
				".kppcpkppkpcpkk.",
				"..kppppppppppk..",
				"..kplpppppplpk..",
				"...kppppppppk...",
				"..kp..k..k..pk..",
				"...k..k..k..k...",
				"................",
			],
			sleep: [
				"................",
				"................",
				"...kk......kk...",
				"..kpkp....kpkp..",
				"..kplkkkkkklpk..",
				".kppppppppppppk.",
				".kppkkkkpkkkkpk.",
				".kppcpkppkpcpkk.",
				"..kppppppppppk..",
				"..kplpppppplpk..",
				"..kppppppppppk..",
				"...kkkkkkkkkk...",
				"................",
				"................",
			],
		},
	},
	{
		id: "pixel:fox",
		name: "赤灵狐",
		description: "暖橙尖耳小狐狸，尾巴会随工作节奏轻摆。",
		width: 16,
		height: 14,
		palette: {
			k: "#3d2218",
			o: "#e07a3d",
			l: "#f4a261",
			w: "#fff6ec",
			e: "#231917",
			c: "#f48c99",
		},
		frames: {
			idle: [
				"................",
				"..kk........kk..",
				".koko......okok.",
				".kolokkkkkkolok.",
				".kooooooooooook.",
				".koowweooewwook.",
				".kooeeooooeeook.",
				".kwwcoowwoocwwk.",
				"..kwwwowwwowwk..",
				"..koooowwoooook.",
				"...koooooooook..",
				"...ko.k..k.ok...",
				"...kk.kk.kk.kk..",
				"................",
			],
			working: [
				"..kk........kk..",
				".koko......okok.",
				".kolokkkkkkolok.",
				".kooooooooooook.",
				".kooeeooooeeook.",
				".koowwoooowwook.",
				".kwwcoowwoocwwk.",
				"..kwwwowwwowwk..",
				"..koooowwoooook.",
				"..kkoooooooowwk.",
				"...ko.k..k.owk..",
				"...kk.kk.kk.kk..",
				"................",
				"................",
			],
			happy: [
				"..kk........kk..",
				".koko......okok.",
				".kolokkkkkkolok.",
				".kooooooooooook.",
				".kookeokkoekook.",
				".kwwcoowwoocwwk.",
				"..kwwwowwwowwk..",
				"..koooowwoooook.",
				"..koooooooooook.",
				"...ko.k..k.ok...",
				"...kk.kk.kk.kk..",
				"................",
				"................",
				"................",
			],
			sleep: [
				"................",
				"................",
				"..kk........kk..",
				".koko......okok.",
				".kolokkkkkkolok.",
				".kooooooooooook.",
				".kookkkoookkkok.",
				".kwwcoowwoocwwk.",
				"..kwwwowwwowwk..",
				"..koooowwoooook.",
				"...kkkkkkkkkk...",
				"................",
				"................",
				"................",
			],
		},
	},
	{
		id: "pixel:slime",
		name: "星露团",
		description: "通透蓝青像素史莱姆，随思考起伏轻轻弹跳。",
		width: 16,
		height: 14,
		palette: {
			k: "#1f3a5f",
			b: "#4ea8de",
			l: "#90e0ef",
			w: "#f1fbff",
			e: "#182436",
			y: "#ffe066",
		},
		frames: {
			idle: [
				"................",
				"................",
				".....kkkkkk.....",
				"...kkllllllkk...",
				"..kllwwbbbbllk..",
				".klwbbbbbbbbbblk",
				".kbbbbbbbbbbbbbk",
				".kbbbeebbebeebbk",
				".kbbbeebbebeebbk",
				".kbbbbbbbbbbbbbk",
				".kbbbbllllbbbbbk",
				"..kbbbbbbbbbbbk.",
				"...kkkkkkkkkkk..",
				"................",
			],
			working: [
				".....kkkkkk.....",
				"...kkllllllkk...",
				"..kllwwbbbbllk..",
				".klwbbbbbbbbbblk",
				".kbbbyybbyybbbbk",
				".kbbbyybbyybbbbk",
				".kbbbbbbbbbbbbbk",
				".kbbbbllllbbbbbk",
				"..kbbbbbbbbbbbk.",
				"...kkkkkkkkkkk..",
				"................",
				"................",
				"................",
				"................",
			],
			happy: [
				".......yy.......",
				".....kkkkkk.....",
				"...kkllllllkk...",
				"..kllwwbbbbllk..",
				".klwbbbbbbbbbblk",
				".kbbkbbkkbbkbbbk",
				".kbbbkbbbbkbbbbk",
				".kbbbbllllbbbbbk",
				"..kbbbbbbbbbbbk.",
				"...kkkkkkkkkkk..",
				"................",
				"................",
				"................",
				"................",
			],
			sleep: [
				"................",
				"................",
				"................",
				"....kkkkkkkk....",
				"..kkllllllllkk..",
				".kllwwbbbbbbllk.",
				".kbbbbbbbbbbbbbk",
				".kbbbkkkbbkkbbbk",
				".kbbbbbbbbbbbbbk",
				"..kbbbbllllbbbk.",
				"...kkkkkkkkkkk..",
				"................",
				"................",
				"................",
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

function shiftRowsVertical(rows: readonly string[], width: number, deltaY: -1 | 1): string[] {
	const blank = ".".repeat(width);
	if (deltaY === -1) return [...rows.slice(1), blank];
	return [blank, ...rows.slice(0, -1)];
}

export interface PixelPetCycle {
	urls: string[];
	durationsMs: number[];
}

/**
 * Compile integer-grid multi-frame animation cycles for any pixel pet
 * (built-in or user-created): `idle` blinks gently, `working` hops on the
 * pixel grid, `happy` bounces, and `sleep` breathes slowly.
 */
export function buildPixelPetCycleFrames(pet: PixelPetDefinition, state: PixelPetFrameName): PixelPetCycle {
	const base = svgTextToDataUrl(compilePixelFrameToSvg(pet, pet.frames[state]));
	if (state === "idle") {
		const blink = svgTextToDataUrl(compilePixelFrameToSvg(pet, pet.frames.sleep));
		return { urls: [base, blink], durationsMs: [2100, 190] };
	}
	if (state === "working") {
		const hop = svgTextToDataUrl(compilePixelFrameToSvg(pet, shiftRowsVertical(pet.frames.working, pet.width, -1)));
		return { urls: [base, hop], durationsMs: [280, 220] };
	}
	if (state === "happy") {
		const bounce = svgTextToDataUrl(compilePixelFrameToSvg(pet, shiftRowsVertical(pet.frames.happy, pet.width, -1)));
		return { urls: [base, bounce], durationsMs: [240, 240] };
	}
	const rest = svgTextToDataUrl(compilePixelFrameToSvg(pet, shiftRowsVertical(pet.frames.sleep, pet.width, 1)));
	return { urls: [base, rest], durationsMs: [920, 920] };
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
 * or refine a pixel pet matching the exact importable schema.
 */
export function buildPixelPetDesignPrompt(opts: { brief: string; name?: string; palette?: string }): string {
	const brief = opts.brief.trim() || "一只戴着暖金耳机的圆滚滚像素小猫";
	const nameLine = opts.name?.trim() ? `\n- 名称：${opts.name.trim()}` : "";
	const paletteLine = opts.palette?.trim() ? `\n- 配色偏好：${opts.palette.trim()}` : "";
	return [
		"请为 MusePi 设计一个原创的 16x14 像素宠物，**只输出一个可直接导入的 ```json 代码块**。",
		`- 角色想法：${brief}${nameLine}${paletteLine}`,
		"- 风格约束：参考简洁可爱的零描边像素方块语法（2–3 个主色调 + 柔和暗部色 + 清晰的 1x2 竖瞳），不要多余噪点。",
		"- 必须包含 4 个等长 16x14 帧：`idle`、`working`、`happy`、`sleep`（`.` 表示透明像素，调色板 key 为单个字符，颜色仅限 #rgb/#rrggbb）。",
		'- JSON 结构：{ id: "custom-<slug>", name, description, width: 16, height: 14, palette: { ... }, frames: { idle: [...14 rows], working: [...14 rows], happy: [...14 rows], sleep: [...14 rows] } }',
		"- 请先核对每一行恰好 16 个字符、每帧恰好 14 行、所有字符都存在于 palette 或 `.`。",
	].join("\n");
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
