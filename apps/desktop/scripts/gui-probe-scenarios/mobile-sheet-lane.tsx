/**
 * The phone's session sheet, with the lane under it.
 *
 * The sheet is the only place a phone can find a bot at all — the directory
 * frame carries sessions, not identities — so a bot that has never spoken has
 * to appear here or not exist. Two things must be measurable: it renders as a
 * tappable row (not an empty slot), and it does NOT double a bot that already
 * has a session.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { SessionsSheet } from "@musepi/client-core/src/components/shell/SessionsSheet";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";

const session = (id: string, title: string, owner?: { kind: "bot" | "group"; id: string }): WorkspaceSessionInfo => ({
	id,
	title,
	cwd: null,
	messageCount: 3,
	working: false,
	paused: false,
	live: false,
	updatedAt: 1_700_000_000_000,
	...(owner ? { kind: owner.kind, owner } : {}),
});

/** One bot with a session, one bot without, one room without. */
const SESSIONS: WorkspaceSessionInfo[] = [
	session("s1", "整理调研结论", { kind: "bot", id: "spoken" }),
	session("s2", "ordinary project session"),
];

const LANE = [
	{ id: "spoken", name: "已说过话的 bot", kind: "bot" as const },
	{ id: "quiet", name: "还没说过话的 bot", kind: "bot" as const },
	{ id: "design", name: "设计组", kind: "group" as const },
];

const fakeClient = { rpc: async () => ({ ok: true }) } as never;

const sheet = (identities = LANE): ReactNode => (
	<div style={{ width: 430, height: 620, background: "var(--bg)" } as CSSProperties}>
		<SessionsSheet
			client={fakeClient}
			sessions={SESSIONS}
			currentId="s1"
			onSelect={() => {}}
			open
			onClose={() => {}}
			laneIdentities={identities}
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
	"mobile-sheet-lane": {
		capture: ".ss-card",
		async render(root: HTMLElement) {
			await mount(sheet(), root);
			await new Promise(resolve => setTimeout(resolve, 200));
		},
		async measure(body: ParentNode) {
			const rows = [...body.querySelectorAll<HTMLElement>("[data-lane-identity]")];
			// A session row is the reference height: an identity row that differs
			// reads as a different kind of thing, which it is not — both open a
			// conversation with one tap.
			const sessionRow = body.querySelector<HTMLElement>(".ss-item:not(.ss-item--lane)");
			const height = Math.round(rows[0]?.getBoundingClientRect().height ?? 0);
			const sessionHeight = Math.round(sessionRow?.getBoundingClientRect().height ?? 0);
			// Lane headings, in order. Two "Bot" titles read as two different
			// lists — the screenshot showed exactly that before the rows were
			// folded into their own lane.
			const headings = [...body.querySelectorAll<HTMLElement>(".ss-lane-title")].map(
				node => node.textContent?.trim() ?? "",
			);
			return {
				elements: { first: readElement(rows[0] ?? null) },
				// Only the two with no session: `spoken` already has a row above.
				identities: rows.map(row => row.dataset.laneIdentity ?? ""),
				rows: rows.length,
				// Same box as a conversation row: the sheet is one list of things
				// to open, so an identity must not be a sliver among rows.
				matchesSessionRow: sessionHeight > 0 && Math.abs(height - sessionHeight) <= 4,
				headings,
				noDuplicateHeadings: new Set(headings).size === headings.length,
				// The lane's one action: a phone must be able to make a bot, not only
				// open ones that already exist.
				hasCreateAction: body.querySelector("[data-lane-action='create-bot']") !== null,
				// …and to remove one it made by mistake. The control asks first.
				hasDeleteAction: body.querySelector("[data-lane-delete='ask']") !== null,
				// A room is a choice of members: the action must exist, and the
				// picker must stay closed until pressed.
				hasCreateGroupAction: body.querySelector("[data-lane-action='create-group']") !== null,
				pickerClosedByDefault: body.querySelector("[data-lane-picker='group']") === null,
				firstRowHeight: height,
				sessionRowHeight: sessionHeight,
			};
		},
		expect: {
			identities: ["bot:quiet", "group:design"],
			rows: 2,
			matchesSessionRow: true,
			noDuplicateHeadings: true,
			hasCreateAction: true,
			hasDeleteAction: true,
			hasCreateGroupAction: true,
			pickerClosedByDefault: true,
		},
	},
} satisfies Record<string, GuiScenario>;
