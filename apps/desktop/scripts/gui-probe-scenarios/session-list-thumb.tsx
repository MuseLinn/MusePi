/**
 * The session list's traveling thumb (shared useSlidingThumb mechanism):
 * switching the open session slides one wash instead of repainting a
 * second row. The harness mirrors app.tsx's controlled selectedId, so a
 * real row click drives the slide across the grouped list; assertions
 * read the settled geometry against the selected row's box and the
 * declared transform transition.
 */
import { useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount, sleep } from "../gui-probe-helpers";
import { SessionSidebar } from "../../src/components/SessionSidebar";
import type { SessionListNode } from "../../src/components/SessionList";

const node = (id: string, label: string, hoursAgo: number): SessionListNode => ({
	entry: {
		type: "session",
		id,
		parentId: null,
		timestamp: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
		updatedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
		label,
	},
	children: [],
});

const NODES = [
	node("s1", "Alpha session", 1),
	node("s2", "Beta session", 2),
	node("s3", "Gamma session", 3),
	node("s4", "Delta session", 4),
	node("s5", "Epsilon session", 5),
];

function Harness() {
	const [selectedId, setSelectedId] = useState<string | null>("s1");
	return (
		<SessionSidebar
			nodes={NODES}
			sessionMeta={new Map()}
			selectedId={selectedId}
			onSelect={setSelectedId}
			onNewSession={() => {}}
			onDisconnect={() => {}}
			onOpenConnect={() => {}}
			onOpenSettings={() => {}}
			onOpenInstanceManager={() => {}}
			onOpenRemoteDisclaimer={() => {}}
			onOpenSearch={() => {}}
			onDeleteArchived={async () => true}
			collapsed={false}
			connected
			daemonUrl="ws://localhost:8300"
			onReconnect={() => {}}
			hosts={[]}
			onSwitchHost={() => {}}
			onRemoveHost={() => {}}
		/>
	);
}

const scenarios = {
	"session-list-thumb": {
		capture: ".session-list-thumb-probe",
		async render(root: HTMLElement) {
			await mount(
				<div className="session-list-thumb-probe" style={{ width: 300, height: 640 }}>
					<Harness />
				</div>,
				root,
			);
			await sleep(200);
			// Click the fourth session's main button and let the glide settle.
			root.querySelectorAll<HTMLButtonElement>(".gui-session-row-main")[3]?.click();
			await sleep(420);
		},
		async measure(body: ParentNode) {
			const thumb = body.querySelector<HTMLElement>(".gui-sessions-list .gui-slide-thumb");
			const active = body.querySelector<HTMLElement>("[data-thumb-active]");
			const t = thumb?.getBoundingClientRect();
			const a = active?.getBoundingClientRect();
			return {
				elements: measure(body, { thumb: ".gui-sessions-list .gui-slide-thumb" }),
				activeCount: countAll(body, ".gui-sessions-list [data-thumb-active]"),
				thumbOpacity: thumb ? Number(getComputedStyle(thumb).opacity) : -1,
				thumbTransition: thumb ? getComputedStyle(thumb).transitionProperty : "",
				dy: t && a ? Math.round(Math.abs(t.top - a.top)) : -1,
				dx: t && a ? Math.round(Math.abs(t.left - a.left)) : -1,
				dh: t && a ? Math.round(Math.abs(t.height - a.height)) : -1,
				activeLabel: active?.textContent ?? "",
			};
		},
		expect: {
			activeCount: 1,
			thumbOpacity: 1,
			thumbTransition: "transform, opacity",
			dy: { max: 2 },
			dx: { max: 2 },
			dh: { max: 2 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
