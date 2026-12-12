/**
 * Session tab strip settle (FLIP): when the tab order changes by state
 * (reorder drop, neighbour shifts on close), tabs slide from their previous
 * slot instead of teleporting. dnd-kit already transitions during the drag
 * itself; this pins the post-change snap.
 */
import { useState } from "react";
import { SessionTabsStrip, type SessionTabRow } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, sleep } from "../gui-probe-helpers";

function row(id: string): SessionTabRow {
	return { id, label: `Tab ${id}`, working: false, unread: false };
}

const noop = (): void => {};

function TabBoard() {
	const [rev, setRev] = useState(false);
	const ids = rev ? ["d", "c", "b", "a"] : ["a", "b", "c", "d"];
	return (
		<div style={{ width: 640, padding: 16 }}>
			<button type="button" onClick={() => setRev(true)}>
				reverse-tabs
			</button>
			<SessionTabsStrip
				tabs={ids.map(row)}
				activeId="a"
				previewTabId={null}
				onSelect={noop}
				onKeepOpen={noop}
				onRename={noop}
				onCopyId={noop}
				onExport={noop}
				onOpenMiniChat={noop}
				onMoveToWorktree={noop}
				onArchive={noop}
				onDelete={noop}
				onCloseOthers={noop}
				onClose={noop}
				onReorder={noop}
			/>
		</div>
	);
}

let flipRunning = false;
let firstTab = "";

export default {
	"session-tabs-reorder-flip": {
		capture: "viewport",
		async render(root) {
			flipRunning = false;
			firstTab = "";
			await mount(<TabBoard />, root);
			await sleep(500);
			await clickText(document.body, "button", "reverse-tabs");
			await sleep(40);
			const tabs = [...document.querySelectorAll<HTMLElement>("[data-session-tab-id]")];
			flipRunning = tabs.some(el =>
				el.getAnimations().some(a => {
					if (a.playState !== "running") return false;
					const effect = a.effect as KeyframeEffect | null;
					return (effect?.getKeyframes?.() ?? []).some(k => "transform" in k);
				}),
			);
			firstTab = tabs[0]?.getAttribute("data-session-tab-id") ?? "";
		},
		measure() {
			return { flipRunning, firstTab };
		},
		expect: { flipRunning: true, firstTab: "d" },
	},
} satisfies Record<string, GuiScenario>;
