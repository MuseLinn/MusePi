/**
 * The new-room picker: a name and the bots that join.
 *
 * What this must prove is the decision it exists for — the members are CHOSEN,
 * not inherited. The panel used to put every bot in a new room; a tick list that
 * arrived pre-filled would be the same behaviour wearing a form, so the probe
 * reads the unticked state as well as the layout.
 *
 * Measured: the dialog is bounded (its list can scroll without pushing the
 * action row out), every candidate is a target, and the commit stays quiet until
 * the choice is valid.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { CreateRoomDialog } from "../../src/plugins/bot-lane/create-room";

const candidates = [
	{ id: "hagen", name: "Hagen·统筹" },
	{ id: "ruanqing", name: "阮青·画师" },
	{ id: "leo", name: "Leo·研发" },
	{ id: "dan", name: "蛋总·HR" },
	{ id: "fangxu", name: "方叙·编导" },
];

const host = (element: React.ReactNode) => (
	<div style={{ width: 640, height: 620, background: "var(--color-background)" } as CSSProperties}>{element}</div>
);

const scenarios = {
	"bot-room-create": {
		async render(root: HTMLElement) {
			await mount(
				host(
					<CreateRoomDialog
						open
						candidates={candidates}
						busy={false}
						onClose={() => {}}
						onCreate={() => {}}
					/>,
				),
				root,
			);
		},
		async measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>(".gui-room-create");
			const rows = [...(dialog?.querySelectorAll<HTMLElement>("[data-room-candidate]") ?? [])];
			const submit = dialog?.querySelector<HTMLElement>("[data-room-create-submit]");
			return {
				elements: {
					dialog: readElement(dialog),
					name: readElement(dialog?.querySelector(".gui-room-create-input") ?? null),
					firstCandidate: readElement(rows[0] ?? null),
					submit: readElement(submit ?? null),
				},
				// Every bot is offered, and NONE starts ticked: choosing is the
				// dialog's whole job.
				candidateIds: rows.map(row => row.dataset.roomCandidate ?? ""),
				tickedCount: rows.filter(row => row.getAttribute("aria-checked") === "true").length,
				// The commit is quiet and unaccented until two members and a name
				// exist — a primary button that cannot be pressed invites the click
				// that does nothing.
				submitReady: submit?.dataset.roomCreateSubmit ?? null,
				submitDisabled: submit?.hasAttribute("disabled") ?? null,
				countText: dialog?.querySelector(".gui-room-create-count")?.textContent ?? "",
			};
		},
		expect: {
			// A name field must read as one line, and a candidate must be a target
			// a finger can hit.
			name: { "box.h": { min: 26 } },
			firstCandidate: { "box.h": { min: 24 }, "box.w": { min: 200 } },
			submit: { "box.h": { min: 24 } },
			dialog: { "box.w": { min: 280, max: 620 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
