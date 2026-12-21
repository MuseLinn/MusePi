#!/usr/bin/env bun
/**
 * Generate `web/data/companions.json` from the live MusePi companion sources:
 * - All built-in 16×14 pixel pets (`pixel-pets.ts`) compiled to crisp RLE SVG paths
 * - All real vector body silhouettes (`companion-body-outlines.json` + sphere + capsule)
 * - The real 12-shape 48-point face engine (`companion-face.ts` + `companion-motion.ts`)
 *
 * Keeps the GitHub Pages animated companion stage in exact sync with the app
 * without shipping any heavy raster spritesheets or duplicating pixel grids by hand.
 *
 * Usage:
 *   bun scripts/build-site-companions.ts
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
	COMPANION_INTERACTIONS,
	COMPANION_STATE_DIRECTION,
	DEFAULT_DRIFT_MS,
	driftMsForState,
	type EyeShape,
	FACE_BOX,
	faceFor,
	interactionDirection,
	MOUTH_STROKE,
	mouthSpecFor,
	SPHERE_C,
	SPHERE_R,
} from "../packages/client-core/src/lib/companion-face.ts";
import {
	COMPANION_INTERACTION_MOTION,
	COMPANION_STATE_MOTION,
} from "../packages/client-core/src/lib/companion-motion.ts";
import {
	BUILTIN_PIXEL_PETS,
	PIXEL_PET_FRAMES,
	type PixelPetFrameName,
} from "../packages/client-core/src/lib/pixel-pets.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const OUTLINES_PATH = path.join(REPO_ROOT, "packages/client-core/src/lib/companion-body-outlines.json");
const OUTPUT_PATH = path.join(REPO_ROOT, "web/data/companions.json");

interface RawBodyOutline {
	name: string;
	poly: Array<[number, number]>;
}

const PET_EN_META: Record<string, { nameEn: string; tagZh: string; tagEn: string }> = {
	"pixel:musepi": { nameEn: "Miu", tagZh: "品牌像素精灵 · 音符律动", tagEn: "Brand pixel sprite · musical notes" },
	"pixel:deepy": { nameEn: "Deepy", tagZh: "像素小鲸 · 喷水伴读", tagEn: "Pixel whale · water spout" },
	"pixel:crab": { nameEn: "Crab", tagZh: "珊瑚小蟹 · 双钳节拍", tagEn: "Coral crab · rhythmic claws" },
	"pixel:cat": { nameEn: "Mochi", tagZh: "墨团小猫 · 竖耳打字", tagEn: "Ink cat · perked ears" },
	"pixel:fox": { nameEn: "Kitsune", tagZh: "赤灵小狐 · 轻摆双耳", tagEn: "Crimson fox · flicking ears" },
	"pixel:slime": { nameEn: "Dewdrop", tagZh: "星露团 · 果冻弹跳", tagEn: "Sky slime · jelly bounce" },
};

const BODY_META: Record<
	string,
	{ nameZh: string; nameEn: string; tagZh: string; tagEn: string; colors: [string, string, string]; ring?: boolean }
> = {
	sphere: {
		nameZh: "香槟球体",
		nameEn: "Gold Sphere",
		tagZh: "默认矢量球体 · 耳机高光",
		tagEn: "Signature vector orb · headphones",
		colors: ["#f5d99c", "#d9a441", "#8d6319"],
		ring: true,
	},
	capsule: {
		nameZh: "翡翠胶囊",
		nameEn: "Jade Capsule",
		tagZh: "解析胶囊体 · 主题随色",
		tagEn: "Analytic capsule · accent-tinted",
		colors: ["#9ce8d8", "#3ec5a8", "#1c6f5d"],
	},
	pebble: {
		nameZh: "卵石",
		nameEn: "Pebble",
		tagZh: "圆润石形轮廓 · 稳稳当当",
		tagEn: "Rounded pebble contour · grounded and calm",
		colors: ["#f2e3c6", "#c9a86a", "#7a5c2e"],
	},
	bean: {
		nameZh: "珊瑚豆",
		nameEn: "Bean",
		tagZh: "圆润豆形轮廓 · 灵动歪头",
		tagEn: "Soft bean contour · lively tilt",
		colors: ["#ffcdc4", "#ee7b68", "#963b2d"],
	},
	egg: {
		nameZh: "蛋",
		nameEn: "Egg",
		tagZh: "饱满蛋形轮廓 · 软乎乎的",
		tagEn: "Full egg contour · soft and round",
		colors: ["#fff3da", "#ecc27a", "#9a712f"],
	},
	squircle: {
		nameZh: "圆角方",
		nameEn: "Squircle",
		tagZh: "方圆兼备的轮廓 · 中正平和",
		tagEn: "Rounded-square contour · balanced and calm",
		colors: ["#d9e8ff", "#7aa7e8", "#33548a"],
	},
	tablet: {
		nameZh: "横板",
		nameEn: "Tablet",
		tagZh: "横置板形轮廓 · 舒展平稳",
		tagEn: "Wide tablet contour · open and steady",
		colors: ["#ffe3c2", "#e89a5a", "#8a5226"],
	},
	cylinder: {
		nameZh: "圆柱",
		nameEn: "Cylinder",
		tagZh: "挺拔圆柱轮廓 · 稳重端正",
		tagEn: "Upright cylinder contour · steady and formal",
		colors: ["#e2e6ff", "#8d9bf0", "#454f9e"],
	},
	hex: {
		nameZh: "六边形",
		nameEn: "Hexagon",
		tagZh: "六边轮廓 · 几何利落",
		tagEn: "Hexagonal contour · crisp geometry",
		colors: ["#d3f4e2", "#5cc79a", "#256b4c"],
	},
	gem: {
		nameZh: "宝石",
		nameEn: "Gem",
		tagZh: "切面宝石轮廓 · 闪亮夺目",
		tagEn: "Faceted gem contour · bright and sharp",
		colors: ["#ffd9f2", "#e87fc4", "#8a3670"],
	},
	crystal: {
		nameZh: "晶体",
		nameEn: "Crystal",
		tagZh: "棱角晶体轮廓 · 通透闪耀",
		tagEn: "Angular crystal contour · clear and shining",
		colors: ["#d9f6ff", "#6fc7e8", "#2a6b8a"],
	},
	wedge: {
		nameZh: "楔形",
		nameEn: "Wedge",
		tagZh: "楔形轮廓 · 向前倾斜",
		tagEn: "Wedge contour · leaning forward",
		colors: ["#ffe8c9", "#eda94f", "#8a5a1e"],
	},
	shield: {
		nameZh: "盾",
		nameEn: "Shield",
		tagZh: "盾牌轮廓 · 安心可靠",
		tagEn: "Shield contour · safe and sturdy",
		colors: ["#dbe4ff", "#7d94e8", "#3a4a8a"],
	},
	dome: {
		nameZh: "穹顶",
		nameEn: "Dome",
		tagZh: "半圆穹顶轮廓 · 圆润饱满",
		tagEn: "Domed contour · round and full",
		colors: ["#fdecc9", "#e8bd6e", "#8a6826"],
	},
	arch: {
		nameZh: "拱",
		nameEn: "Arch",
		tagZh: "拱形轮廓 · 庄重典雅",
		tagEn: "Arched contour · graceful and formal",
		colors: ["#e6dcff", "#a68ae8", "#563d8a"],
	},
	cloud: {
		nameZh: "云朵团",
		nameEn: "Cloud",
		tagZh: "柔边云朵轮廓 · 轻盈悬浮",
		tagEn: "Soft cloud contour · airy float",
		colors: ["#c8d8ff", "#6e8ff5", "#354b9e"],
	},
	teardrop: {
		nameZh: "水滴",
		nameEn: "Teardrop",
		tagZh: "水滴轮廓 · 晶莹柔软",
		tagEn: "Droplet contour · glossy and soft",
		colors: ["#d9f1ff", "#6db9e8", "#2a5f8a"],
	},
	leaf: {
		nameZh: "叶",
		nameEn: "Leaf",
		tagZh: "叶片轮廓 · 清新自然",
		tagEn: "Leaf contour · fresh and natural",
		colors: ["#dcffd9", "#77d96a", "#3c7a2e"],
	},
	square: {
		nameZh: "方",
		nameEn: "Square",
		tagZh: "正方轮廓 · 工整利落",
		tagEn: "Square contour · neat and crisp",
		colors: ["#ffe3de", "#e88a7d", "#8a3d33"],
	},
	sparkle: {
		nameZh: "火花",
		nameEn: "Sparkle",
		tagZh: "四角星火轮廓 · 灵动闪烁",
		tagEn: "Four-point sparkle contour · lively glints",
		colors: ["#fff3c9", "#eecf4f", "#8a7420"],
	},
	clover: {
		nameZh: "四叶草",
		nameEn: "Clover",
		tagZh: "对称四叶轮廓 · 幸运徽章",
		tagEn: "Four-leaf contour · lucky charm",
		colors: ["#dcd1ff", "#9b7bf7", "#4f379c"],
	},
	flower: {
		nameZh: "花",
		nameEn: "Flower",
		tagZh: "花瓣轮廓 · 明媚绽放",
		tagEn: "Petal contour · bright and blooming",
		colors: ["#ffd9e8", "#e87fa8", "#8a3659"],
	},
	heart: {
		nameZh: "心",
		nameEn: "Heart",
		tagZh: "心形轮廓 · 温暖亲近",
		tagEn: "Heart contour · warm and close",
		colors: ["#ffd9d9", "#e86a6a", "#8a2e2e"],
	},
	house: {
		nameZh: "屋",
		nameEn: "House",
		tagZh: "小屋轮廓 · 温馨安稳",
		tagEn: "House contour · cozy and snug",
		colors: ["#ffe9d2", "#e8a05f", "#8a5526"],
	},
	star: {
		nameZh: "星",
		nameEn: "Star",
		tagZh: "五角星轮廓 · 星光闪耀",
		tagEn: "Star contour · starlight bright",
		colors: ["#fff0c9", "#e8c34f", "#8a6d1e"],
	},
};


/** Compile one pixel frame into color -> SVG path `d` with horizontal run-length merging. */
function compileFramePaths(rows: string[], palette: Record<string, string>): Array<[string, string]> {
	const byColor = new Map<string, string[]>();
	for (let y = 0; y < rows.length; y++) {
		const row = rows[y] ?? "";
		let x = 0;
		while (x < row.length) {
			const key = row[x]!;
			const color = palette[key];
			if (!color || key === "." || key === " ") {
				x += 1;
				continue;
			}
			let run = 1;
			while (x + run < row.length && row[x + run] === key) run += 1;
			let cmds = byColor.get(color);
			if (!cmds) {
				cmds = [];
				byColor.set(color, cmds);
			}
			cmds.push(`M${x} ${y}h${run}v1h-${run}z`);
			x += run;
		}
	}
	return [...byColor.entries()].map(([color, cmds]) => [color, cmds.join("")]);
}

function normalizePolyToPath(poly: Array<[number, number]>, stride = 2): string {
	const xs = poly.map(p => p[0]);
	const ys = poly.map(p => p[1]);
	const minX = Math.min(...xs);
	const maxX = Math.max(...xs);
	const minY = Math.min(...ys);
	const maxY = Math.max(...ys);
	const span = Math.max(maxX - minX, maxY - minY, 1e-6);
	const scale = 72 / span;
	const cx = (minX + maxX) / 2;
	const cy = (minY + maxY) / 2;
	const sampled = poly.filter((_, i) => i % stride === 0);
	const cmds = sampled.map((p, i) => {
		const sx = (50 + (p[0] - cx) * scale).toFixed(1);
		const sy = (50 + (p[1] - cy) * scale).toFixed(1);
		return `${i === 0 ? "M" : "L"}${sx} ${sy}`;
	});
	return `${cmds.join(" ")} Z`;
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): string {
	return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 -${rx * 2} 0Z`;
}

function capsulePath(cx: number, cy: number, w: number, h: number): string {
	const r = w / 2;
	const x0 = cx - r;
	const y0 = cy - h / 2;
	const yMid = h - w;
	return `M${x0} ${y0 + r}a${r} ${r} 0 0 1 ${w} 0v${yMid}a${r} ${r} 0 0 1 -${w} 0Z`;
}

const EYE_SHAPES: readonly EyeShape[] = [
	"open",
	"closed",
	"happy",
	"half",
	"wide",
	"squint",
	"tense",
	"sad",
	"bored",
	"dizzy",
	"cross",
	"star",
];

function flattenRing(ring: Array<[number, number]>): number[] {
	const out: number[] = [];
	for (const [x, y] of ring) {
		out.push(Number(x.toFixed(1)), Number(y.toFixed(1)));
	}
	return out;
}

function buildFaceEngine() {
	const shapes: Record<string, { eyes: [number[], number[]]; mouth: number[] }> = {};
	for (const shape of EYE_SHAPES) {
		const pair = faceFor(shape);
		shapes[shape] = {
			eyes: [flattenRing(pair[0]), flattenRing(pair[1])],
			mouth: mouthSpecFor(shape),
		};
	}

	const states: Record<string, { eyes: EyeShape; drift?: EyeShape; blinkMs: number; look: number; driftMs?: number }> =
		{};
	for (const [state, dir] of Object.entries(COMPANION_STATE_DIRECTION)) {
		const driftMs = driftMsForState(state);
		states[state] = {
			eyes: dir.eyes,
			...(dir.drift ? { drift: dir.drift } : {}),
			blinkMs: dir.blinkMs,
			look: dir.look,
			...(driftMs !== DEFAULT_DRIFT_MS ? { driftMs } : {}),
		};
	}

	const interactions: Record<string, { eyes: EyeShape; drift?: EyeShape; blinkMs: number; look: number }> = {};
	for (const it of COMPANION_INTERACTIONS) {
		const dir = interactionDirection(it);
		interactions[it] = {
			eyes: dir.eyes,
			...(dir.drift ? { drift: dir.drift } : {}),
			blinkMs: dir.blinkMs,
			look: dir.look,
		};
	}

	return {
		box: FACE_BOX,
		sphereC: SPHERE_C,
		sphereR: SPHERE_R,
		mouthStroke: MOUTH_STROKE,
		defaultDriftMs: DEFAULT_DRIFT_MS,
		shapes,
		states,
		interactions,
		stateMotion: COMPANION_STATE_MOTION,
		interactionMotion: COMPANION_INTERACTION_MOTION,
	};
}

function buildCompanionsData() {
	const pixelPets = BUILTIN_PIXEL_PETS.map(pet => {
		const meta = PET_EN_META[pet.id] ?? { nameEn: pet.name, tagZh: pet.description, tagEn: pet.description };
		const frames = {} as Record<PixelPetFrameName, Array<[string, string]>>;
		for (const frame of PIXEL_PET_FRAMES) {
			frames[frame] = compileFramePaths(pet.frames[frame], pet.palette);
		}
		return {
			id: pet.id,
			nameZh: pet.name,
			nameEn: meta.nameEn,
			tagZh: meta.tagZh,
			tagEn: meta.tagEn,
			source: pet.source ?? "musepi",
			width: pet.width,
			height: pet.height,
			frames,
		};
	});

	const rawOutlines = JSON.parse(fs.readFileSync(OUTLINES_PATH, "utf8")) as RawBodyOutline[];
	const outlineByName = new Map(rawOutlines.map(entry => [entry.name, entry.poly]));

	const vectorBodies = Object.entries(BODY_META).map(([id, meta]) => {
		let d = "";
		if (id === "sphere") d = ellipsePath(50, 50, 35, 35);
		else if (id === "capsule") d = capsulePath(50, 50, 60, 74);
		else {
			const poly = outlineByName.get(id);
			d =
				poly && poly.length > 4
					? normalizePolyToPath(poly, Math.max(1, Math.floor(poly.length / 48)))
					: ellipsePath(50, 50, 34, 34);
		}
		return {
			id,
			nameZh: meta.nameZh,
			nameEn: meta.nameEn,
			tagZh: meta.tagZh,
			tagEn: meta.tagEn,
			colors: meta.colors,
			ring: Boolean(meta.ring),
			path: d,
		};
	});

	return { pixelPets, vectorBodies, faceEngine: buildFaceEngine() };
}

if (import.meta.main) {
	const data = buildCompanionsData();
	fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
	fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(data)}\n`, "utf8");
	const bytes = fs.statSync(OUTPUT_PATH).size;
	console.log(
		`[site-companions] ${data.pixelPets.length} pixel pets + ${data.vectorBodies.length} vector bodies + ${Object.keys(data.faceEngine.shapes).length} face shapes -> web/data/companions.json (${bytes} bytes)`,
	);
}
