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
	{ id: "leo", name: "Leo·研发", kind: "bot" as const },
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
	// The picker OPEN, with one member chosen: the closed state proves nothing
	// about the chips, the disabled action or what "not enough members" looks
	// like — those only exist once it is expanded.
	"mobile-sheet-picker": {
		capture: ".ss-card",
		async render(root: HTMLElement) {
			await mount(sheet(), root);
			await new Promise(resolve => setTimeout(resolve, 200));
			const open = document.querySelector<HTMLElement>("[data-lane-action='create-group']");
			open?.click();
			await new Promise(resolve => setTimeout(resolve, 150));
			const chip = document.querySelector<HTMLElement>("[data-lane-chip='quiet']");
			chip?.click();
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const picker = body.querySelector<HTMLElement>("[data-lane-picker='group']");
			const chips = [...body.querySelectorAll<HTMLElement>("[data-lane-chip]")];
			const on = chips.filter(chip => chip.getAttribute("aria-pressed") === "true");
			const action = body.querySelector<HTMLButtonElement>("[data-lane-picker-create='group']");
			const actionBox = action?.getBoundingClientRect();
			const chipBox = chips[0]?.getBoundingClientRect();
			return {
				elements: { picker: readElement(picker), action: readElement(action), chip: readElement(chips[0] ?? null) },
				chips: chips.length,
				picked: on.map(chip => chip.dataset.laneChip ?? ""),
				// One member is not enough: the daemon refuses fewer than two, and the
				// action must say so instead of failing after the press.
				actionDisabled: action?.disabled === true,
				// A chip must be a real target, not a hairline.
				chipIsTappable: (chipBox?.height ?? 0) >= 24,
				actionIsReachable: (actionBox?.height ?? 0) >= 32,
			};
		},
		expect: {
			chips: 3,
			picked: ["quiet"],
			actionDisabled: true,
			chipIsTappable: true,
			actionIsReachable: true,
		},
	},
	// The delete control AFTER its first press: it must be visibly asking, not
	// merely narrower — a confirmation nobody can see is a trap.
	"mobile-sheet-remove-confirm": {
		capture: ".ss-card",
		async render(root: HTMLElement) {
			await mount(sheet(), root);
			await new Promise(resolve => setTimeout(resolve, 200));
			document.querySelector<HTMLElement>("[data-lane-delete='ask']")?.click();
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const confirm = body.querySelector<HTMLElement>("[data-lane-delete='confirm']");
			const box = confirm?.getBoundingClientRect();
			return {
				elements: { confirm: readElement(confirm) },
				// Exactly ONE control entered the asking state: the press must be
				// about that row, not every row at once.
				askingCount: body.querySelectorAll("[data-lane-delete='confirm']").length,
				label: (confirm?.textContent ?? "").trim(),
				// It grew: a glyph became a word, which is what makes it readable.
				isWideEnough: (box?.width ?? 0) >= 40,
			};
		},
		expect: {
			askingCount: 1,
			isWideEnough: true,
		},
	},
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
				// The search pill must actually be STYLED. Its sheet is imported by
				// the component rather than by a page entry, so a probe that misses
				// it renders a bare label: no border, no fill, and the magnifier
				// stacked above the input. That reads exactly like a layout bug —
				// it was chased as one before the missing sheet was found.
				searchIsStyled: (() => {
					const search = body.querySelector<HTMLElement>(".gui-search");
					if (!search) return false;
					const style = getComputedStyle(search);
					return parseFloat(style.borderTopWidth) > 0 && style.borderRadius !== "0px";
				})(),
				// Every row's title must share one weight. Only the ACTIVE row is
				// allowed to differ, so a heavier inactive row would read as
				// selected when nothing is — which on a dark surface looks like a
				// rendering fault rather than emphasis.
				titleWeights: [
					...new Set(
						rows.map(row => {
							const title = row.querySelector<HTMLElement>(".ss-item-title");
							return title ? getComputedStyle(title).fontWeight : "";
						}),
					),
				],
				firstRowHeight: height,
				sessionRowHeight: sessionHeight,
			};
		},
		expect: {
			identities: ["bot:quiet", "bot:leo", "group:design"],
			rows: 3,
			matchesSessionRow: true,
			noDuplicateHeadings: true,
			hasCreateAction: true,
			hasDeleteAction: true,
			hasCreateGroupAction: true,
			// One weight across the lane's inactive rows. (A one-off report of a
			// "blurry" title turned out to be downscale resampling, not a weight
			// jump — this pins the property that would have caused one.)
			titleWeights: ["500"],
			pickerClosedByDefault: true,
			searchIsStyled: true,
		},
	},
} satisfies Record<string, GuiScenario>;
