/**
 * Bot lane panel: dragging a bot row onto the tile row pins it — the face
 * morphs between zones via View Transitions (every face carries a permanent
 * `bot-face-<id>` transition name so old/new snapshots pair up).
 *
 * Two entries: the mid-transition frame (render ends ~120ms after drop, so
 * the screenshot catches the morph in flight) and the settled state (the
 * bot is a pinned tile, the flags write round-tripped).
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
let vtRunningAtDrop = false;
let faceTransitionName = "";
let tilePresentAfterSettle = false;

const rpc = {
	request: async (method: string, params?: Record<string, unknown>) => {
		switch (method) {
			case "bot.list":
				return BOTS;
			case "group.list":
				return [];
			case "bot.flags":
				pinCalls.push(params ?? {});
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

async function drivePin(root: HTMLElement, settleMs: number): Promise<void> {
	pinCalls = [];
	vtRunningAtDrop = false;
	faceTransitionName = "";
	tilePresentAfterSettle = false;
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
	dragEvent("drop", zone, dt);
	await sleep(settleMs);

	const animations = document.getAnimations();
	vtRunningAtDrop = animations.some(a => a.playState === "running");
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
			// End ~120ms after drop: inside the 280ms one-take window, so the
			// screenshot catches the face morph between row and tile.
			await drivePin(root, 120);
		},
		measure() {
			return {
				// View-transition (or fallback) animations are actually running.
				vtRunningAtDrop,
				faceTransitionName,
				pinCall: pinCall(),
			};
		},
		expect: {
			vtRunningAtDrop: true,
			faceTransitionName: "bot-face-bot-b",
			pinCall: true,
		},
	},

	"bot-panel-pin-transition-settled": {
		capture: "viewport",
		async render(root) {
			await drivePin(root, 700);
		},
		measure() {
			return {
				tilePresentAfterSettle,
				faceTransitionName,
				pinCall: pinCall(),
			};
		},
		expect: {
			tilePresentAfterSettle: true,
			faceTransitionName: "bot-face-bot-b",
			pinCall: true,
		},
	},
} satisfies Record<string, GuiScenario>;
