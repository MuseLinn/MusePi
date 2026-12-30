/**
 * Tile FLIP on pin/unpin gestures.
 *
 * Pinning changes the tile grid's column count (`--tile-cols` follows the
 * armed ghost) and unpinning removes a tile — both reflow the survivors.
 * The panel FLIPs them (measure → invert → play on the shared spring), so
 * a neighbour's centre travels through intermediate positions instead of
 * teleporting. This scenario drives the REAL drag plumbing with synthetic
 * DragEvents, then polls the surviving tile's centre every frame of the
 * transition: a FLIP shows many small steps and intermediate positions;
 * a teleport shows one step covering the whole travel.
 */
import type { CSSProperties } from "react";
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

interface FakeBot {
	id: string;
	name: string;
	main?: boolean;
	pinned?: boolean;
	activity: { text: string; working: boolean; updatedAt: number };
}

function freshDb(): FakeBot[] {
	return [
		{
			id: "chief",
			name: "Whale·主理人",
			main: true,
			pinned: true,
			activity: { text: "刚整理完", working: false, updatedAt: 9_000 },
		},
		{ id: "other", name: "阮青·画师", pinned: true, activity: { text: "在画图", working: false, updatedAt: 8_000 } },
		{
			id: "fangxu",
			name: "方叙·编导",
			pinned: false,
			activity: { text: "等你确认", working: false, updatedAt: 7_000 },
		},
	];
}

function makeRpc(db: FakeBot[]) {
	return {
		request: async (method: string, params?: Record<string, unknown>) => {
			if (method === "bot.list") return db.map(b => ({ ...b, activity: { ...b.activity } }));
			if (method === "group.list") return [];
			if (method === "bot.get") return db.find(b => b.id === params?.id) ?? null;
			if (method === "bot.upsert") {
				const id = String(params?.id ?? "");
				const found = db.find(b => b.id === id);
				if (found && params) Object.assign(found, params);
				return found ?? { ok: true };
			}
			return { ok: true };
		},
		addEventListener: () => () => {},
	} as never;
}

const pane = (db: FakeBot[]) => (
	<div className="gui-side-keeper" data-panel="bot" style={{ "--gui-side-w": "300px", height: 640 } as CSSProperties}>
		<BotLanePanel rpc={makeRpc(db)} />
	</div>
);

function fakeDataTransfer(id: string) {
	return {
		types: ["application/x-musepi-bot"],
		setData: () => {},
		getData: () => id,
		setDragImage: () => {},
		effectAllowed: "move",
		dropEffect: "move",
	};
}

function fireDrag(el: HTMLElement, type: string, dt: unknown): void {
	const event = new DragEvent(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", { value: dt });
	el.dispatchEvent(event);
}

function centreOf(el: Element | null | undefined): { x: number; y: number } | null {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { x: Math.round((r.left + r.width / 2) * 10) / 10, y: Math.round((r.top + r.height / 2) * 10) / 10 };
}

function tileById(root: ParentNode, id: string): HTMLElement | null {
	return root.querySelector<HTMLElement>(`.gui-bot-tiles [data-bot-id='${id}']`);
}

interface SeqResult {
	before: { x: number; y: number } | null;
	samples: Array<{ x: number; y: number }>;
	after: { x: number; y: number } | null;
}

/** Poll the watched tile's centre every frame for `ms` (transition window). */
async function pollCentre(root: HTMLElement, watchId: string, ms: number): Promise<Array<{ x: number; y: number }>> {
	const samples: Array<{ x: number; y: number }> = [];
	const end = performance.now() + ms;
	while (performance.now() < end) {
		const c = centreOf(tileById(root, watchId));
		if (c) samples.push(c);
		await sleep(16);
	}
	return samples;
}

async function runSequence(
	root: HTMLElement,
	db: FakeBot[],
	opts: { fromId: string; watchId: string; zone: string; drop: boolean; pollAfterDrop?: boolean },
): Promise<void> {
	await mount(pane(db), root);
	await sleep(300);
	const result: SeqResult = { before: centreOf(tileById(root, opts.watchId)), samples: [], after: null };
	const fromEl = root.querySelector<HTMLElement>(`[data-bot-id='${opts.fromId}']`);
	if (!fromEl) throw new Error(`drag source ${opts.fromId} not found`);
	const dt = fakeDataTransfer(opts.fromId);
	fireDrag(fromEl, "dragstart", dt);
	// The pin layout change happens at dragstart (cols follow the armed
	// ghost); the unpin layout change happens at the drop commit. Poll the
	// window that contains the change.
	if (!opts.pollAfterDrop) {
		result.samples = await pollCentre(root, opts.watchId, 380);
	}
	const zoneEl = root.querySelector<HTMLElement>(`[data-bot-zone='${opts.zone}']`);
	if (!zoneEl) throw new Error(`drop zone ${opts.zone} not found`);
	fireDrag(zoneEl, "dragover", dt);
	await sleep(30);
	if (opts.drop) {
		fireDrag(zoneEl, "drop", dt);
		if (opts.pollAfterDrop) {
			result.samples = await pollCentre(root, opts.watchId, 450);
		}
		await sleep(500);
	}
	result.after = centreOf(tileById(root, opts.watchId));
	document.documentElement.dataset.flipSeq = JSON.stringify(result);
}

function measureFlip() {
	const raw = document.documentElement.dataset.flipSeq;
	const seq = (raw ? JSON.parse(raw) : null) as SeqResult | null;
	if (!seq?.before || !seq.after || seq.samples.length === 0) {
		return { totalAbsDx: -1, maxStep: -1, maxStepShare: -1, intermediateCount: -1 };
	}
	const total = seq.after.x - seq.before.x;
	const steps: number[] = [];
	let prevX = seq.before.x;
	for (const s of seq.samples) {
		steps.push(Math.abs(s.x - prevX));
		prevX = s.x;
	}
	steps.push(Math.abs(seq.after.x - prevX));
	const maxStep = Math.max(...steps);
	const intermediates = seq.samples.filter(s => {
		const f = Math.abs(total) < 1 ? -1 : (s.x - seq.before!.x) / total;
		return f > 0.05 && f < 0.95;
	}).length;
	return {
		totalAbsDx: Math.round(Math.abs(total)),
		maxStep: Math.round(maxStep * 10) / 10,
		maxStepShare: Math.abs(total) < 1 ? -1 : Math.round((maxStep / Math.abs(total)) * 100) / 100,
		intermediateCount: intermediates,
	};
}

const flipExpect = {
	// The tile really travelled (grid reflowed)…
	totalAbsDx: { min: 8 },
	// …in small steps: no single frame covers most of the travel (a
	// teleport would read maxStepShare ≈ 1)…
	maxStepShare: { max: 0.65 },
	// …passing through intermediate positions (a teleport has none).
	intermediateCount: { min: 2 },
};

export default {
	// Drag the unpinned row INTO the tiles zone and drop: the armed ghost
	// widens the grid (2→3 cols) at dragstart, so both existing tiles travel.
	"tile drag-in flip": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.clear();
			await runSequence(root, freshDb(), { fromId: "fangxu", watchId: "other", zone: "tiles", drop: true });
			return undefined;
		},
		measure: measureFlip,
		expect: flipExpect,
	},
	// Frozen mid-gesture: ~90ms after dragstart the surviving tile is
	// visibly between its old and new cells (the screenshot is the frame).
	"tile drag-in mid frame": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.clear();
			const db = freshDb();
			await mount(pane(db), root);
			await sleep(300);
			const before = centreOf(tileById(root, "other"));
			const fromEl = root.querySelector<HTMLElement>("[data-bot-id='fangxu']");
			if (!fromEl) throw new Error("drag source fangxu not found");
			fireDrag(fromEl, "dragstart", fakeDataTransfer("fangxu"));
			await sleep(90);
			const mid = centreOf(tileById(root, "other"));
			document.documentElement.dataset.flipSeq = JSON.stringify({
				before,
				samples: mid ? [mid] : [],
				after: before,
			});
			return undefined;
		},
		measure() {
			const raw = document.documentElement.dataset.flipSeq;
			const seq = (raw ? JSON.parse(raw) : null) as SeqResult | null;
			return {
				midDx: seq?.before && seq.samples[0] ? Math.round(Math.abs(seq.samples[0].x - seq.before.x)) : -1,
				ghostPresent: document.querySelector(".gui-bot-tile--ghost") !== null,
			};
		},
		expect: {
			// Travelled some of the 45px but not all of it, with the ghost
			// already occupying the new cell beside it.
			midDx: { min: 4, max: 44 },
			ghostPresent: true,
		},
	},
	// Drag a pinned tile OUT to the list zone and drop: the remaining tile
	// recentres as the grid shrinks 2→1 cols — FLIP at the drop commit.
	"tile drag-out flip": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.clear();
			await runSequence(root, freshDb(), {
				fromId: "chief",
				watchId: "other",
				zone: "list",
				drop: true,
				pollAfterDrop: true,
			});
			return undefined;
		},
		measure: measureFlip,
		expect: flipExpect,
	},
} satisfies Record<string, GuiScenario>;
