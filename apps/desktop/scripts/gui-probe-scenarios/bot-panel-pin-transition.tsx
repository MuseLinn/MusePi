/**
 * Bot lane panel: dragging a bot row onto the tile row pins it — the face
 * morphs between zones via View Transitions (every face carries a permanent
 * `bot-face-<id>` transition name so old/new snapshots pair up).
 *
 * Two entries: the mid-transition frame (the flags write is held back, so the
 * render can sample the panel while the drop is still unanswered and then
 * inside the one-take window) and the settled state (the bot is a pinned
 * tile, the flags write round-tripped).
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

const rpc = {
	request: async (method: string, params?: Record<string, unknown>) => {
		switch (method) {
			case "bot.list":
				return BOTS;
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
				mainTileHeldDuringPending: mainTileLeftDuringPending === mainTileLeftDuringDrag && mainTileLeftDuringDrag >= 0,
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
} satisfies Record<string, GuiScenario>;
