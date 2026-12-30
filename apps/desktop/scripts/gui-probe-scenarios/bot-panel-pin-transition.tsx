/**
 * Bot lane panel: dragging a bot row onto the tile row pins it — the face
 * morphs between zones via View Transitions (every face carries a permanent
 * `bot-face-<id>` transition name so old/new snapshots pair up).
 *
 * Two entries: the mid-transition frame (the flags write is held back, so the
 * render can sample the panel while the drop is still unanswered and then
 * inside the one-take window) and the settled state (the bot is a pinned
 * tile, the flags write round-tripped). Center entries measure the tile block
 * against the panel: a short row (one ghost alone, the main tile alone, the
 * main+ghost pair) must sit on the panel's centre line, not a gutter's width
 * to its left.
 *
 * The mid entry also pins the two reported defects of this gesture: the
 * ghost preview must hold its column until the write lands (a main tile that
 * jumps right for the RPC and back on commit), and the transition must be
 * surface-only under this gesture's own class — the root snapshots dropped,
 * the tile/list zones named so their boxes stretch instead of teleporting.
 */
import BotLanePanel from "../../src/plugins/bot-lane/panel";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const BOTS = [
	{ id: "bot-main", name: "Main", main: true },
	{ id: "bot-b", name: "Beta" },
	{ id: "bot-c", name: "Gamma" },
];

let pinCalls: Array<Record<string, unknown>> = [];
let flagsDelayMs = 0;
let vtRunningAtDrop = false;
let faceTransitionName = "";
let tilePresentAfterSettle = false;
let pendingGhostPresent = false;
let pendingTileCols = "";
let mainTileLeftDuringDrag = -1;
let mainTileLeftDuringPending = -1;
let surfaceOnlyDuringVt = false;
let botPinClassDuringVt = false;
let tilesZoneName = "";
let listZoneName = "";
let activeBots = BOTS;
let centerMeasure: Record<string, number> = {};

const rpc = {
	request: async (method: string, params?: Record<string, unknown>) => {
		switch (method) {
			case "bot.list":
				return activeBots;
			case "group.list":
				return [];
			case "bot.flags":
				pinCalls.push(params ?? {});
				if (flagsDelayMs > 0) await sleep(flagsDelayMs);
				return {};
			case "fs.read":
				return { content: null };
			default:
				return [];
		}
	},
	addEventListener: () => () => {},
} as never;

function dragEvent(type: string, target: Element, dt: DataTransfer): void {
	const ev = new DragEvent(type, { bubbles: true, cancelable: true });
	Object.defineProperty(ev, "dataTransfer", { value: dt });
	target.dispatchEvent(ev);
}

function mainTileLeft(): number {
	const tile = document.querySelector<HTMLElement>('[data-bot-tile="main"]');
	return tile ? Math.round(tile.getBoundingClientRect().left) : -1;
}

async function drivePin(root: HTMLElement, settleMs: number, delayMs: number): Promise<void> {
	pinCalls = [];
	activeBots = BOTS;
	flagsDelayMs = delayMs;
	vtRunningAtDrop = false;
	faceTransitionName = "";
	tilePresentAfterSettle = false;
	pendingGhostPresent = false;
	pendingTileCols = "";
	mainTileLeftDuringDrag = -1;
	mainTileLeftDuringPending = -1;
	surfaceOnlyDuringVt = false;
	botPinClassDuringVt = false;
	tilesZoneName = "";
	listZoneName = "";
	await mount(
		<div style={{ width: 340, padding: 16 }}>
			<BotLanePanel
				rpc={rpc}
				onOpenSession={() => {}}
				onCloseSession={() => {}}
				collapsed={false}
				onExpandPanel={() => {}}
			/>
		</div>,
		root,
	);
	await sleep(700);

	const row = document.querySelector<HTMLElement>('[data-bot-id="bot-b"]:not([data-bot-tile])');
	const zone = document.querySelector<HTMLElement>('[data-bot-zone="tiles"]');
	if (!row || !zone) return;
	const dt = new DataTransfer();
	dragEvent("dragstart", row, dt);
	await sleep(60);
	dragEvent("dragover", zone, dt);
	await sleep(60);
	mainTileLeftDuringDrag = mainTileLeft();
	dragEvent("drop", zone, dt);
	await sleep(60);
	// The flags write is still in flight (delayMs): the preview must hold.
	pendingGhostPresent = document.querySelector("[data-bot-ghost]") !== null;
	pendingTileCols = zone.style.getPropertyValue("--tile-cols").trim();
	mainTileLeftDuringPending = mainTileLeft();

	await sleep(settleMs);

	const animations = document.getAnimations();
	vtRunningAtDrop = animations.some(a => a.playState === "running");
	const html = document.documentElement;
	surfaceOnlyDuringVt = html.classList.contains("gui-vt-surface-only");
	botPinClassDuringVt = html.classList.contains("gui-vt-bot-pin");
	const tilesZone = document.querySelector<HTMLElement>('[data-bot-zone="tiles"]');
	const listZone = document.querySelector<HTMLElement>('[data-bot-zone="list"]');
	tilesZoneName = tilesZone ? getComputedStyle(tilesZone).viewTransitionName : "";
	listZoneName = listZone ? getComputedStyle(listZone).viewTransitionName : "";
	const tile = document.querySelector<HTMLElement>('[data-bot-tile="pinned"][data-bot-id="bot-b"]');
	const face = tile?.querySelector<HTMLElement>("[data-bot-face]");
	faceTransitionName = face?.style.viewTransitionName ?? "";
	tilePresentAfterSettle = tile !== null;
}

const centerX = (rect: DOMRect): number => Math.round(rect.left + rect.width / 2);

/**
 * Centre-line offsets, in px, against the panel (`aside`) and the tile zone.
 * Positive is right of centre. `zoneInset` (offsetWidth − clientWidth) exposes
 * a reserved scrollbar gutter eating the zone's right side.
 */
function snapshotCenters(): Record<string, number> {
	const aside = document.querySelector<HTMLElement>("aside");
	const zone = document.querySelector<HTMLElement>('[data-bot-zone="tiles"]');
	const ghost = document.querySelector<HTMLElement>("[data-bot-ghost]");
	const mainTile = document.querySelector<HTMLElement>('[data-bot-tile="main"]');
	if (!aside || !zone) return {};
	const asideCx = centerX(aside.getBoundingClientRect());
	const zoneRect = zone.getBoundingClientRect();
	const ghostRect = ghost?.getBoundingClientRect();
	const mainRect = mainTile?.getBoundingClientRect();
	const blockLeft = mainRect ? mainRect.left : ghostRect?.left;
	const blockRight = ghostRect ? ghostRect.right : mainRect?.right;
	return {
		ghostDxVsAside: ghostRect ? centerX(ghostRect) - asideCx : 9999,
		ghostDxVsZone: ghostRect ? centerX(ghostRect) - centerX(zoneRect) : 9999,
		mainDxVsAside: mainRect ? centerX(mainRect) - asideCx : 9999,
		zoneDxVsAside: centerX(zoneRect) - asideCx,
		blockDxVsAside:
			blockLeft !== undefined && blockRight !== undefined
				? Math.round((blockLeft + blockRight) / 2) - asideCx
				: 9999,
		zoneW: Math.round(zoneRect.width),
		zoneInset: zone.offsetWidth - zone.clientWidth,
	};
}

async function driveCenter(
	root: HTMLElement,
	bots: Array<{ id: string; name: string; main?: boolean }>,
	dragRowId: string | null,
): Promise<void> {
	pinCalls = [];
	activeBots = bots;
	flagsDelayMs = 0;
	centerMeasure = {};
	await mount(
		<div style={{ width: 340, padding: 16 }}>
			<BotLanePanel
				rpc={rpc}
				onOpenSession={() => {}}
				onCloseSession={() => {}}
				collapsed={false}
				onExpandPanel={() => {}}
			/>
		</div>,
		root,
	);
	await sleep(700);
	if (dragRowId !== null) {
		const row = document.querySelector<HTMLElement>(`[data-bot-id="${dragRowId}"]:not([data-bot-tile])`);
		const zone = document.querySelector<HTMLElement>('[data-bot-zone="tiles"]');
		if (!row || !zone) return;
		const dt = new DataTransfer();
		dragEvent("dragstart", row, dt);
		await sleep(60);
		dragEvent("dragover", zone, dt);
		// Let the armed state commit and any height morph settle: this is the
		// steady hover frame a person reads while deciding where to drop.
		await sleep(600);
	}
	centerMeasure = snapshotCenters();
}

const pinCall = () => pinCalls.find(c => c.id === "bot-b")?.pinned === true;

export default {
	"bot-panel-pin-transition-mid": {
		capture: "viewport",
		async render(root) {
			// The write lands at ~600ms, the transition runs ~320ms after it;
			// ending 720ms after the drop samples inside that window, with the
			// pending samples already taken on the way.
			await drivePin(root, 660, 600);
		},
		measure() {
			return {
				// View-transition (or fallback) animations are actually running.
				vtRunningAtDrop,
				faceTransitionName,
				pinCall: pinCall(),
				// While the write was unanswered the ghost held its column: the
				// main tile sits where the drag put it, not back at the lone-tile
				// centre it would jump to if the preview died at drop.
				pendingGhostPresent,
				pendingTileCols,
				mainTileHeldDuringPending:
					mainTileLeftDuringPending === mainTileLeftDuringDrag && mainTileLeftDuringDrag >= 0,
				// The window itself never cross-fades (surface-only), and the
				// zones carry their names only under this gesture's class.
				surfaceOnlyDuringVt,
				botPinClassDuringVt,
				tilesZoneName,
				listZoneName,
			};
		},
		expect: {
			vtRunningAtDrop: true,
			faceTransitionName: "bot-face-bot-b",
			pinCall: true,
			pendingGhostPresent: true,
			pendingTileCols: "2",
			mainTileHeldDuringPending: true,
			surfaceOnlyDuringVt: true,
			botPinClassDuringVt: true,
			tilesZoneName: "bot-tiles-zone",
			listZoneName: "bot-list-zone",
		},
	},

	"bot-panel-pin-transition-settled": {
		capture: "viewport",
		async render(root) {
			await drivePin(root, 700, 0);
		},
		measure() {
			return {
				tilePresentAfterSettle,
				faceTransitionName,
				pinCall: pinCall(),
				// The gesture's classes leave with the transition: a settled
				// panel carries no zone names into the next, unrelated morph.
				surfaceOnlyAfterSettle: surfaceOnlyDuringVt,
				botPinClassAfterSettle: botPinClassDuringVt,
			};
		},
		expect: {
			tilePresentAfterSettle: true,
			faceTransitionName: "bot-face-bot-b",
			pinCall: true,
			surfaceOnlyAfterSettle: false,
			botPinClassAfterSettle: false,
		},
	},

	// The reported frame: a lane holding the main bot and one row bot, the row
	// dragged over the tile zone so the ghost preview highlights in its column.
	// The pair (main tile + ghost) is the block that must centre on the panel.
	"bot-panel-ghost-center-pair": {
		capture: "viewport",
		async render(root) {
			await driveCenter(
				root,
				[
					{ id: "bot-main", name: "Bot", main: true },
					{ id: "bot-b", name: "Bot" },
				],
				"bot-b",
			);
		},
		measure() {
			return centerMeasure;
		},
		expect: {
			blockDxVsAside: { min: -2, max: 2 },
		},
	},

	// No tile at all yet: the armed zone holds only the ghost, alone in its
	// column — the lone tile the column-count rule exists to centre.
	"bot-panel-ghost-center-alone": {
		capture: "viewport",
		async render(root) {
			await driveCenter(root, [{ id: "bot-b", name: "Bot" }], "bot-b");
		},
		measure() {
			return centerMeasure;
		},
		expect: {
			ghostDxVsAside: { min: -2, max: 2 },
			ghostDxVsZone: { min: -2, max: 2 },
		},
	},

	// The resting lone tile: a lane with only its main bot.
	"bot-panel-single-tile-center": {
		capture: "viewport",
		async render(root) {
			await driveCenter(root, [{ id: "bot-main", name: "Bot", main: true }], null);
		},
		measure() {
			return centerMeasure;
		},
		expect: {
			mainDxVsAside: { min: -2, max: 2 },
		},
	},
} satisfies Record<string, GuiScenario>;
