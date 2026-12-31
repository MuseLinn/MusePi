/**
 * Board model: pure widget-board state operations for BoardPage —
 * placement, collision avoidance, persistence, cloning, and seed wiring.
 * Zero React; the only DOM touch is `localStorage` in {@link loadBoards}.
 */
import { t } from "@musepi/client-core";
import { type BoardWidget, widgetDef } from "@musepi/client-core/src/widgets/registry";
import {
	type BoardPreviewSpec,
	BUILTIN_BOARD_IDS,
	LEGACY_SEED_TITLES,
	RETIRED_FACE_BY_TYPE,
	SEED_BOARD_SPECS,
	SEED_FACES,
	type SeedCardSpec,
} from "./board-seeds";

export type { BoardPreviewKind, BoardPreviewSpec } from "./board-seeds";
export { BUILTIN_BOARD_IDS, SEED_BOARD_SPECS } from "./board-seeds";

export const BOARDS_KEY = "musepi-gui-board:boards";
export const ACTIVE_KEY = "musepi-gui-board:active";
/** Pixel snap — resize/drag adjustments land on multiples of 8. */
const SNAP = 8;
/** Board canvas base width: 12 columns × 92px grid − 12px gutter = 1092px. */
export const BASE_W = 1092;
export const SNAP_W = 92;
export const SNAP_H = 44;
export const GAP = 12;
export const MIN_W = 2 * SNAP_W - GAP;
export const MIN_H = 2 * SNAP_H - GAP;
export const MAX_H = 33 * SNAP_H - GAP;
const DEF_W = 340;
const DEF_H = 200;

export interface BoardData {
	id: string;
	title: string;
	widgets: BoardWidget[];
	/** Seed examples: protected (agents can't save, GUI can't delete). */
	builtin?: boolean;
	/** Optional visual theme hint for collection subtitle/badge. */
	subtitle?: string;
}

export interface Ghost {
	id: string;
	rect: { x: number; y: number; w: number; h: number };
}

let boardSeq = 0;
export function nextId(prefix: string): string {
	boardSeq += 1;
	return `${prefix}${Date.now().toString(36)}-${boardSeq}`;
}

function makeWidget(type: string, title?: string, w = DEF_W, h = DEF_H): BoardWidget {
	const def = widgetDef(type);
	return {
		id: nextId("w"),
		type,
		title: title ?? def?.label ?? t((def?.nameKey ?? "widget unknown") as never),
		data: def ? def.defaults() : {},
		pos: { x: 0, y: 0, w, h },
	};
}

function placeWidget(widgets: BoardWidget[], w: number, h: number): { x: number; y: number; w: number; h: number } {
	if (widgets.length === 0) return { x: 0, y: 0, w, h };
	const maxY = Math.max(...widgets.map(wg => wg.pos.y + wg.pos.h));
	const maxX = Math.max(...widgets.map(wg => wg.pos.x + wg.pos.w));
	const xLimit = Math.min(maxX, BASE_W - w);
	for (let y = 0; y <= maxY; y += SNAP) {
		for (let x = 0; x <= xLimit; x += SNAP) {
			let free = true;
			for (const wg of widgets) {
				if (x < wg.pos.x + wg.pos.w && x + w > wg.pos.x && y < wg.pos.y + wg.pos.h && y + h > wg.pos.y) {
					free = false;
					break;
				}
			}
			if (free) return { x, y, w, h };
		}
	}
	return { x: 0, y: maxY + GAP, w, h };
}

export function makeAndPlace(widgets: BoardWidget[], type: string, title?: string, w = DEF_W, h = DEF_H): BoardWidget {
	const wgt = makeWidget(type, title, w, h);
	return { ...wgt, pos: placeWidget(widgets, w, h) };
}

function at(
	_widgets: BoardWidget[],
	type: string,
	title: string,
	x: number,
	y: number,
	w: number,
	h: number,
	data: Record<string, unknown> = {},
): BoardWidget {
	const wgt = makeWidget(type, title, w, h);
	return { ...wgt, data: { ...wgt.data, ...data }, pos: { x, y, w, h } };
}

export function tickerFxPatch(data: Record<string, unknown>, cnyPerEur: number): Record<string, unknown> {
	const old = typeof data.value === "string" ? Number(data.value) : NaN;
	const base = Number.isFinite(old) && old > 0 ? old : 7.7945;
	const value = cnyPerEur + (Math.random() * 0.004 - 0.002);
	const delta = value - base;
	const step = Math.max(0.004, Math.abs(delta) * 2);
	const spark: number[] = [];
	let v = value - delta * 2;
	for (let i = 0; i < 7; i++) {
		v += (Math.random() - 0.5) * step;
		spark.push(Number(v.toFixed(4)));
	}
	spark.push(Number(value.toFixed(4)));
	return { value: value.toFixed(4), delta: Number(delta.toFixed(4)), spark };
}

function cloneInitial(value: Record<string, unknown>): Record<string, unknown> {
	return structuredClone(value);
}

export interface SampleTag {
	id: string;
	interactive: boolean;
}

function faceWidgetData(faceId: string, initial: Record<string, unknown>): Record<string, unknown> {
	const face = SEED_FACES[faceId]!;
	return {
		html: face.page(),
		data: initial,
		preview: structuredClone(face.preview),
		sample: { id: faceId, interactive: true },
	};
}

function legacyInitialFor(faceId: string, data: Record<string, unknown>): Record<string, unknown> {
	const face = SEED_FACES[faceId]!;
	const initial = cloneInitial(face.initial);
	if (faceId === "today") {
		let raw = data.items;
		if (typeof raw === "string") {
			try {
				raw = JSON.parse(raw);
			} catch {
				raw = [];
			}
		}
		if (Array.isArray(raw) && raw.length > 0) {
			initial.items = raw.map(item => {
				const value = item as { text?: unknown; done?: unknown } | string | null;
				return {
					text: String(typeof value === "string" ? value : (value?.text ?? "")),
					done: typeof value === "object" && value !== null && value.done === true,
				};
			});
		}
	}
	if (faceId === "focus") {
		const rounds = typeof data.rounds === "number" ? data.rounds : 0;
		initial.round = rounds + 1;
	}
	if (faceId === "fx") {
		const value = Number(data.value);
		if (Number.isFinite(value) && value > 0) initial.base = value;
	}
	if (faceId === "temp") {
		const value = Number(data.value);
		if (Number.isFinite(value)) initial.value = Math.max(0, Math.min(100, Math.round(value)));
	}
	if (faceId === "metric") {
		if (typeof data.label === "string") initial.label = data.label;
		const value = Number(data.value);
		if (Number.isFinite(value)) initial.value = value;
	}
	return initial;
}

const legacyFaceCache = new Map<string, Record<string, unknown>>();

export function legacyWidgetData(w: BoardWidget): Record<string, unknown> | null {
	if (widgetDef(w.type)) return null;
	const faceId = RETIRED_FACE_BY_TYPE[w.type];
	if (!faceId || !SEED_FACES[faceId]) return null;
	let key: string;
	try {
		key = `${w.type}\u0000${JSON.stringify(w.data)}`;
	} catch {
		return faceWidgetData(faceId, legacyInitialFor(faceId, w.data));
	}
	const cached = legacyFaceCache.get(key);
	if (cached) return cached;
	const next = faceWidgetData(faceId, legacyInitialFor(faceId, w.data));
	if (legacyFaceCache.size >= 64) legacyFaceCache.clear();
	legacyFaceCache.set(key, next);
	return next;
}

function legacyStaticFaceId(w: BoardWidget): string | null {
	if (w.type !== "html" || w.data.sample !== undefined) return null;
	const raw = w.data.html;
	if (typeof raw !== "string") return null;
	if (!raw.includes('<div class="wrap">') || !raw.includes("html,body{height:100%;overflow:hidden;")) return null;
	return LEGACY_SEED_TITLES[w.title.trim()] ?? null;
}

export function sampleTag(w: BoardWidget): SampleTag | null {
	const raw = w.data.sample as { id?: unknown; interactive?: unknown } | undefined;
	if (raw && typeof raw.id === "string") return { id: raw.id, interactive: raw.interactive !== false };
	const legacy = legacyStaticFaceId(w);
	return legacy ? { id: legacy, interactive: false } : null;
}

export function widgetPreviewSpec(w: BoardWidget): BoardPreviewSpec | null {
	const raw = w.data.preview as BoardPreviewSpec | undefined;
	if (raw && typeof raw === "object" && typeof raw.kind === "string" && typeof raw.label === "string") {
		return raw;
	}
	const tag = sampleTag(w);
	if (tag && SEED_FACES[tag.id]) return SEED_FACES[tag.id]!.preview;
	const legacyId = RETIRED_FACE_BY_TYPE[w.type];
	if (legacyId && SEED_FACES[legacyId]) return SEED_FACES[legacyId]!.preview;
	return null;
}

export function upgradeSampleWidget(w: BoardWidget): BoardWidget | null {
	const tag = sampleTag(w);
	if (!tag || tag.interactive) return null;
	const face = SEED_FACES[tag.id];
	if (!face) return null;
	const previous = typeof w.data.html === "string" ? { html: w.data.html, title: w.title, at: Date.now() } : null;
	return {
		...w,
		type: "html",
		data: {
			...w.data,
			html: face.page(),
			data: cloneInitial(face.initial),
			preview: structuredClone(face.preview),
			sample: { id: face.id, interactive: true },
			...(previous ? { previousSample: previous } : {}),
		},
	};
}

function seedCard(board: BoardWidget[], spec: SeedCardSpec): void {
	const face = SEED_FACES[spec.face];
	if (!face) return;
	board.push(
		at(
			board,
			"html",
			spec.title,
			spec.x,
			spec.y,
			spec.w,
			spec.h,
			faceWidgetData(spec.face, cloneInitial(face.initial)),
		),
	);
}

/** Seed showcase boards (first run): 4 curated, fully offline, interactive boards. */
export function seedBoards(): BoardData[] {
	return SEED_BOARD_SPECS.map(spec => {
		const widgets: BoardWidget[] = [];
		for (const card of spec.cards) seedCard(widgets, card);
		return {
			id: spec.id,
			title: t(spec.titleKey as never),
			subtitle: t(spec.subtitleKey as never),
			widgets,
			builtin: true,
		};
	});
}

/** Clone any board (typically a read-only builtin example) into an editable user board. */
export function forkBoard(source: BoardData, title: string): BoardData {
	return {
		id: nextId("b"),
		title,
		widgets: source.widgets.map(w => ({
			...w,
			id: nextId("w"),
			data: structuredClone(w.data),
			pos: { ...w.pos },
		})),
	};
}

function migrateCellPos(w: BoardWidget): BoardWidget {
	const p = w.pos as unknown as { c?: number; r?: number; w?: number; h?: number };
	if (p.c === undefined || p.r === undefined) return w;
	const colW = 96;
	return {
		...w,
		pos: {
			x: (p.c ?? 0) * colW,
			y: (p.r ?? 0) * 150,
			w: (p.w ?? 4) * colW,
			h: (p.h ?? 1) * 150,
		},
	};
}

export function restoreBuiltinBoards(boards: BoardData[]): BoardData[] {
	const seeds = seedBoards();
	return boards.map(b => {
		if (b.builtin !== true) return b;
		const seed = seeds.find(s => s.id === b.id);
		return seed ? { ...seed } : b;
	});
}

export function markBuiltin(b: BoardData): BoardData {
	if (b.builtin === true || BUILTIN_BOARD_IDS.has(b.id)) return { ...b, builtin: true };
	return b;
}

export function sanitizeBoard(b: BoardData): BoardData {
	const dirty = b.widgets.some(w => [w.pos.x, w.pos.y, w.pos.w, w.pos.h].some(v => v % 1 !== 0));
	if (!dirty) return markBuiltin(b);
	return markBuiltin({
		...b,
		widgets: b.widgets.map(w => ({
			...w,
			pos: {
				x: Math.round(w.pos.x),
				y: Math.round(w.pos.y),
				w: Math.round(w.pos.w),
				h: Math.round(w.pos.h),
			},
		})),
	});
}

export function ensureBuiltinSeeds(boards: BoardData[]): BoardData[] {
	if (boards.length === 0) return boards;
	const seeds = seedBoards();
	const have = new Set(boards.map(b => b.id));
	const missing = seeds.filter(s => !have.has(s.id));
	return missing.length > 0 ? [...boards, ...missing] : boards;
}

export function mergeDaemonBoards(local: BoardData[], daemon: BoardData[]): BoardData[] {
	const localIds = new Set(local.map(b => b.id));
	const fresh = daemon.filter(b => !localIds.has(b.id) && b.builtin !== true);
	if (fresh.length === 0) return local;
	return [...local, ...fresh.map(markBuiltin)];
}

export function loadBoards(): BoardData[] {
	try {
		const raw = localStorage.getItem(BOARDS_KEY);
		if (raw) {
			const parsed = JSON.parse(raw) as BoardData[];
			if (Array.isArray(parsed)) {
				if (parsed.length === 0) return [];
				let migrated = false;
				const next = parsed.map(b => {
					if (b.widgets.some(w => (w.pos as { c?: number }).c !== undefined)) {
						migrated = true;
						return { ...b, widgets: b.widgets.map(migrateCellPos) };
					}
					const san = sanitizeBoard(b);
					if (san !== b) migrated = true;
					return san;
				});
				if (migrated) {
					try {
						localStorage.setItem(BOARDS_KEY, JSON.stringify(next));
					} catch {
						// keep in-memory
					}
				}
				return ensureBuiltinSeeds(restoreBuiltinBoards(next));
			}
		}
	} catch {
		// corrupt — reseed
	}
	const seeded = seedBoards();
	try {
		localStorage.setItem(BOARDS_KEY, JSON.stringify(seeded));
	} catch {
		// storage unavailable
	}
	return seeded;
}

export function overlaps(
	a: { x: number; y: number; w: number; h: number },
	b: { x: number; y: number; w: number; h: number },
): boolean {
	const g = GAP - 4;
	return a.x < b.x + b.w - g && a.x + a.w - g > b.x && a.y < b.y + b.h - g && a.y + a.h - g > b.y;
}

/** Push colliding widgets down iteratively until zero overlaps remain. */
export function resolveCollisions(widgets: BoardWidget[], moved: BoardWidget, excludeId: string): BoardWidget[] {
	const next = widgets.map(w => ({ ...w, pos: { ...w.pos } }));
	const anchor = next.find(w => w.id === excludeId);
	if (anchor) anchor.pos = { ...moved.pos };

	const maxPasses = Math.max(12, next.length * 4);
	for (let pass = 0; pass < maxPasses; pass++) {
		let changed = false;
		const ordered = [...next].sort((a, b) => {
			if (a.id === excludeId) return -1;
			if (b.id === excludeId) return 1;
			return a.pos.y - b.pos.y || a.pos.x - b.pos.x;
		});
		for (let i = 0; i < ordered.length; i++) {
			const cur = ordered[i]!;
			for (let j = i + 1; j < ordered.length; j++) {
				const other = ordered[j]!;
				if (other.id === excludeId) continue;
				if (overlaps(cur.pos, other.pos)) {
					const targetY = cur.pos.y + cur.pos.h + GAP;
					if (other.pos.y < targetY) {
						other.pos = { ...other.pos, y: targetY };
						changed = true;
					}
				}
			}
		}
		if (!changed) break;
	}
	return next;
}

/** Pull widgets vertically upward into empty space while preserving each card's x column. */
export function compactBoard(widgets: BoardWidget[]): BoardWidget[] {
	const placed: BoardWidget[] = [];
	const ordered = widgets
		.map(w => ({ ...w, pos: { ...w.pos } }))
		.sort((a, b) => a.pos.y - b.pos.y || a.pos.x - b.pos.x);
	for (const w of ordered) {
		let y = 0;
		for (const p of placed) {
			const horizOverlap = w.pos.x < p.pos.x + p.pos.w + GAP - 4 && w.pos.x + w.pos.w > p.pos.x - (GAP - 4);
			if (horizOverlap && p.pos.y + p.pos.h + GAP > y) {
				y = p.pos.y + p.pos.h + GAP;
			}
		}
		w.pos = { ...w.pos, y };
		placed.push(w);
	}
	const byId = new Map(placed.map(w => [w.id, w]));
	return widgets.map(w => byId.get(w.id) ?? w);
}

/** Skyline 2D bin-packer over BASE_W: keeps reading order and interlocks smaller
 *  cards into the lowest free horizontal span with zero overlaps. */
export function packBoard(widgets: BoardWidget[]): BoardWidget[] {
	if (widgets.length === 0) return [];
	const ordered = [...widgets].sort(
		(a, b) => a.pos.y - b.pos.y || b.pos.w * b.pos.h - a.pos.w * a.pos.h || a.pos.x - b.pos.x,
	);
	const placed: BoardWidget[] = [];
	const candidatesX = (w: number): number[] => {
		const xs = new Set<number>([0]);
		for (const p of placed) {
			const right = p.pos.x + p.pos.w + GAP;
			if (right + w <= BASE_W) xs.add(right);
		}
		return [...xs].sort((a, b) => a - b);
	};
	for (const orig of ordered) {
		const w = Math.min(orig.pos.w, BASE_W);
		const h = orig.pos.h;
		let best = { x: 0, y: Number.POSITIVE_INFINITY };
		for (const x of candidatesX(w)) {
			let y = 0;
			for (const p of placed) {
				const hitsX = x < p.pos.x + p.pos.w + GAP - 4 && x + w > p.pos.x - (GAP - 4);
				if (hitsX && p.pos.y + p.pos.h + GAP > y) {
					y = p.pos.y + p.pos.h + GAP;
				}
			}
			if (y < best.y || (y === best.y && x < best.x)) {
				best = { x, y };
			}
		}
		placed.push({
			...orig,
			pos: { x: Math.round(best.x), y: Math.round(best.y), w: Math.round(w), h: Math.round(h) },
		});
	}
	const byId = new Map(placed.map(w => [w.id, w]));
	return widgets.map(w => byId.get(w.id) ?? w);
}

/** True when zero overlaps exist, all cards fit within BASE_W, and packing changes nothing. */
export function isBoardTidy(widgets: BoardWidget[]): boolean {
	for (let i = 0; i < widgets.length; i++) {
		const a = widgets[i]!;
		if (a.pos.x < 0 || a.pos.y < 0 || a.pos.x + a.pos.w > BASE_W) return false;
		for (let j = i + 1; j < widgets.length; j++) {
			if (overlaps(a.pos, widgets[j]!.pos)) return false;
		}
	}
	const packed = packBoard(widgets);
	return packed.every((w, i) => w.pos.x === widgets[i]!.pos.x && w.pos.y === widgets[i]!.pos.y);
}

export function snap(v: number): number {
	return Math.round(v / SNAP) * SNAP;
}
