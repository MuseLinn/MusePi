/**
 * The phone's session sheet, measured at the narrowest width the app ships on.
 *
 * The reference app is one codebase across phone / foldable / tablet, and the
 * layout changes with the width rather than scaling. The probe runs with
 * `--width 360` for the phone case (see the runner), so this file only has to
 * assert what must hold there: the card uses the width it is given, every row
 * stays a tap target, and the lane rows survive instead of being dropped.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { SessionsSheet } from "@musepi/client-core/src/components/shell/SessionsSheet";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";

const session = (id: string, title: string): WorkspaceSessionInfo => ({
	id,
	title,
	cwd: null,
	messageCount: 3,
	working: false,
	paused: false,
	live: false,
	updatedAt: 1_700_000_000_000,
});

const SESSIONS: WorkspaceSessionInfo[] = [session("s1", "整理调研结论"), session("s2", "重构支付模块")];

const LANE = [
	{ id: "a", name: "Hagen·统筹", kind: "bot" as const },
	{ id: "b", name: "阮青·画师", kind: "bot" as const },
	{ id: "c", name: "方叙·编导", kind: "bot" as const },
];

const sheet: ReactNode = (
	<div style={{ height: 720, background: "var(--bg)" } as CSSProperties}>
		<SessionsSheet
			client={{ rpc: async () => ({ ok: true }) } as never}
			sessions={SESSIONS}
			currentId="s1"
			onSelect={() => {}}
			open
			onClose={() => {}}
			laneIdentities={LANE}
			onOpenBot={() => {}}
			onOpenGroup={() => {}}
			onCreateBot={() => {}}
			onCreateGroup={() => {}}
			onDeleteBot={() => {}}
			onDeleteGroup={() => {}}
		/>
	</div>
);

export default {
	"mobile-sheet-phone": {
		capture: ".ss-card",
		async render(root: HTMLElement) {
			await mount(sheet, root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const card = body.querySelector<HTMLElement>(".ss-card")?.getBoundingClientRect();
			const rows = [...body.querySelectorAll<HTMLElement>(".ss-item")];
			const heights = rows.map(row => Math.round(row.getBoundingClientRect().height));
			const identities = [...body.querySelectorAll<HTMLElement>("[data-lane-identity]")];
			return {
				elements: { first: readElement(rows[0] ?? null), identity: readElement(identities[0] ?? null) },
				cardWidth: Math.round(card?.width ?? 0),
				// A tap target, not a hairline, at a phone's width.
				allTappable: heights.length > 0 && heights.every(h => h >= 40),
				minRowHeight: heights.length > 0 ? Math.min(...heights) : 0,
				rows: rows.length,
				// The lane rows survive at this width rather than being dropped.
				identities: identities.length,
			};
		},
		expect: {
			allTappable: true,
			identities: 3,
		},
	},
} satisfies Record<string, GuiScenario>;

