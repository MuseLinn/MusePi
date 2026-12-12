/**
 * Session list + custom groups reorder settle (FLIP):
 * - SessionList rows slide from their previous slot when the order changes
 *   (recency rise, group-member drag, neighbour shifts), instead of
 *   teleporting.
 * - Custom group blocks slide into place after a header drag-reorder.
 *
 * Both scenarios drive a real reorder and sample the running WAAPI
 * transform animations ~60ms later (inside the 220ms settle window).
 */
import { useState } from "react";
import { CustomGroups, type CustomGroup } from "@musepi/client-ui-sidebar/src/client/CustomGroups";
import { SessionList, type SessionListNode } from "@musepi/client-ui-sidebar/src/client/SessionList";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, sleep } from "../gui-probe-helpers";

const TS = "2026-01-01T00:00:00.000Z";

function node(id: string): SessionListNode {
	return {
		entry: { type: "session", id, parentId: null, timestamp: TS, updatedAt: TS, label: `Session ${id}` },
		children: [],
	};
}

function hasRunningTransform(el: Element): boolean {
	return el.getAnimations().some(a => {
		if (a.playState !== "running") return false;
		const effect = a.effect as KeyframeEffect | null;
		return (effect?.getKeyframes?.() ?? []).some(k => "transform" in k);
	});
}

let listFlipRunning = false;
let listFirstRow = "";
let groupFlipRunning = false;
let groupFirstKey = "";
let crossFlipRunning = false;
let crossRowInBeta = false;

function SwapList() {
	const [rev, setRev] = useState(false);
	const ids = rev ? ["s4", "s3", "s2", "s1"] : ["s1", "s2", "s3", "s4"];
	return (
		<div style={{ width: 320, padding: 16 }}>
			<button type="button" onClick={() => setRev(true)}>
				swap-rows
			</button>
			<SessionList nodes={ids.map(node)} selectedId={null} onSelect={() => {}} sort="none" />
		</div>
	);
}

function GroupBoard() {
	const [groups, setGroups] = useState<CustomGroup[]>([
		{ name: "Alpha", sessions: ["s1"] },
		{ name: "Beta", sessions: ["s2"] },
		{ name: "Gamma", sessions: ["s3"] },
	]);
	return (
		<div style={{ width: 340, padding: 16 }}>
			<CustomGroups
				groups={groups}
				nodes={["s1", "s2", "s3"].map(node)}
				selectedId={null}
				onSelect={() => {}}
				onAddGroup={() => {}}
				onNewSession={() => {}}
				onDropSession={() => {}}
				onContextMenu={() => {}}
				onReorder={(from, to) =>
					setGroups(prev => {
						const next = [...prev];
						const [moved] = next.splice(from, 1);
						next.splice(to, 0, moved!);
						return next;
					})
				}
			/>
		</div>
	);
}

function CrossBoard() {
	const [groups, setGroups] = useState<CustomGroup[]>([
		{ name: "Alpha", sessions: ["s1"] },
		{ name: "Beta", sessions: ["s2"] },
	]);
	return (
		<div style={{ width: 340, padding: 16 }}>
			<CustomGroups
				groups={groups}
				nodes={["s1", "s2"].map(node)}
				selectedId={null}
				onSelect={() => {}}
				onAddGroup={() => {}}
				onNewSession={() => {}}
				onDropSession={(i, id) =>
					setGroups(prev =>
						prev.map((g, gi) =>
							gi !== i ? g : { ...g, sessions: g.sessions.includes(id) ? g.sessions : [...g.sessions, id] },
						),
					)
				}
				onContextMenu={() => {}}
			/>
		</div>
	);
}

function dragEvent(type: string, target: Element, dt: DataTransfer): void {
	const ev = new DragEvent(type, { bubbles: true, cancelable: true });
	Object.defineProperty(ev, "dataTransfer", { value: dt });
	target.dispatchEvent(ev);
}

export default {
	"session-list-reorder-flip": {
		capture: "viewport",
		async render(root) {
			listFlipRunning = false;
			listFirstRow = "";
			await mount(<SwapList />, root);
			await sleep(500);
			await clickText(document.body, "button", "swap-rows");
			await sleep(40);
			const rows = [...document.querySelectorAll<HTMLElement>("[data-session-id]")];
			listFlipRunning = rows.some(hasRunningTransform);
			listFirstRow = rows[0]?.getAttribute("data-session-id") ?? "";
		},
		measure() {
			return { listFlipRunning, listFirstRow };
		},
		expect: { listFlipRunning: true, listFirstRow: "s4" },
	},

	"custom-groups-reorder-flip": {
		capture: "viewport",
		async render(root) {
			groupFlipRunning = false;
			groupFirstKey = "";
			await mount(<GroupBoard />, root);
			await sleep(600);
			const heads = [...document.querySelectorAll<HTMLElement>(".gui-group-head")];
			const dt = new DataTransfer();
			dragEvent("dragstart", heads[0]!, dt);
			await sleep(60);
			dragEvent("drop", heads[2]!, dt);
			await sleep(60);
			const blocks = [...document.querySelectorAll<HTMLElement>("[data-group-key]")];
			groupFlipRunning = blocks.some(hasRunningTransform);
			groupFirstKey = blocks[0]?.getAttribute("data-group-key") ?? "";
		},
		measure() {
			return { groupFlipRunning, groupFirstKey };
		},
		expect: { groupFlipRunning: true, groupFirstKey: "Beta" },
	},

	"custom-groups-cross-drop-flip": {
		capture: "viewport",
		async render(root) {
			crossFlipRunning = false;
			crossRowInBeta = false;
			await mount(<CrossBoard />, root);
			await sleep(600);
			const row = document.querySelector<HTMLElement>('[data-session-id="s1"]');
			const beta = document.querySelector<HTMLElement>('[data-group-key="Beta"]');
			if (!row || !beta) return;
			// The draggable handler lives on the inner row div; an event
			// dispatched on the <li> carrying data-session-id never reaches it.
			const dragEl = row.querySelector<HTMLElement>(".gui-session-row") ?? row;
			const dt = new DataTransfer();
			dragEvent("dragstart", dragEl, dt);
			await sleep(60);
			dragEvent("drop", beta, dt);
			await sleep(60);
			const arrived = document.querySelector<HTMLElement>('[data-group-key="Beta"] [data-session-id="s1"]');
			crossRowInBeta = arrived !== null;
			crossFlipRunning = arrived !== null && hasRunningTransform(arrived);
		},
		measure() {
			return { crossFlipRunning, crossRowInBeta };
		},
		expect: { crossFlipRunning: true, crossRowInBeta: true },
	},
} satisfies Record<string, GuiScenario>;
