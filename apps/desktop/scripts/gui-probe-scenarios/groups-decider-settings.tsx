/**
 * A room's decision settings, as the real model page renders them.
 *
 * These two are the group lane's only model-tab settings, and they were once a
 * field with a reader and no UI. Reading the schema export proves the metadata
 * exists; only rendering the page's own `SchemaTabSection` proves the row
 * reaches a person — a `ui.group` the page filters out, or a tab the page never
 * fetches, would look identical in the schema and invisible in the app.
 *
 * The two rows are copied from the schema rather than imported: importing it
 * pulls Node-only modules (`bun:ffi`, `bun:sqlite`) into a browser bundle and
 * the probe cannot even start. The copy is kept honest by a unit test that
 * asserts these are exactly the schema's `model`-tab rows in the `Groups`
 * group — rendering here, provenance there.
 *
 * The RPC stand-in answers `settings.schema` for the `model` tab exactly as the
 * daemon does (a `{ [tab]: rows }` map), so what gets measured is the page's
 * rendering of real rows rather than a fixture shaped for the assertion.
 */
import { t } from "@musepi/client-core";
import type { CSSProperties } from "react";
import { type GuiScenario, mount, readElement } from "../gui-probe-helpers";
import { SchemaTabSection } from "../../src/components/settings-sections/schema";

type Row = { key: string; type: string; default: unknown; ui?: Record<string, unknown> };

/** The group lane's two settings, as `settings-schema.ts` declares them. */
const DECIDER_ROWS: Row[] = [
	{
		key: "groups.deciderModel",
		type: "string",
		default: "",
		ui: {
			tab: "model",
			group: "Groups",
			label: "Room decision model",
			description: "Model that picks which bot answers in a room set to 'auto'.",
		},
	},
	{
		key: "groups.deciderEndpoint",
		type: "string",
		default: "",
		ui: {
			tab: "model",
			group: "Groups",
			label: "Room decision endpoint",
			description: "Optional gateway speaking JEV /systemone or OpenAI /decisions.",
		},
	},
];

/** One unrelated row on the same tab, so "the page rendered something" is not
 *  the same as "the page rendered the group" — a page that dropped only this
 *  group would still look populated without it. */
const NEIGHBOUR_ROW: Row = {
	key: "prewalk.enabled",
	type: "boolean",
	default: false,
	ui: { tab: "model", group: "Prewalk", label: "Enable Prewalk", description: "Hand off to a faster model." },
};

function modelRows(): Row[] {
	return [...DECIDER_ROWS, NEIGHBOUR_ROW];
}

function stubRpc(rows: Row[]): never {
	return {
		request: async (method: string) => {
			if (method === "settings.schema") return { model: rows };
			if (method === "settings.get") return Object.fromEntries(rows.map(row => [row.key, row.default]));
			if (method === "models.list" || method === "models.catalog") return [];
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

const pane = (rows: Row[]) => (
	<div style={{ width: 820, background: "var(--color-background)" } as CSSProperties}>
		<div className="gui-schema-card">
			<SchemaTabSection rpc={stubRpc(rows)} tabs={["model"]} />
		</div>
	</div>
);

export default {
	"groups-decider-settings": {
		async render(root: HTMLElement) {
			await mount(pane(modelRows()), root);
		},
		async measure(body: ParentNode) {
			// A row is identified by its label text: the schema's `ui.label` is
			// what the page prints, so matching it is what proves these two keys
			// are the rows a person sees rather than two anonymous inputs.
			const rows = [...body.querySelectorAll<HTMLElement>(".gui-settings-row")];
			const text = body.textContent ?? "";
			// Matched on the TRANSLATED label: the page renders through `t()`, so a
			// key missing from the locale would silently show English in a zh-CN
			// app. Matching the raw English would pass while that bug shipped.
			const rowFor = (label: string) => rows.find(row => (row.textContent ?? "").includes(label)) ?? null;
			const decider = rowFor(t("Room decision model"));
			const endpoint = rowFor(t("Room decision endpoint"));
			return {
				elements: {
					decider: readElement(decider),
					endpoint: readElement(endpoint),
				},
				// Both rows present is the assertion that matters; the booleans keep
				// the failure readable ("which one vanished") instead of a diff.
				hasDecider: decider !== null,
				hasEndpoint: endpoint !== null,
				// A row's control must be a text field, not a checkbox or a select:
				// these two settings are strings (a model id and a URL).
				deciderInputs: decider?.querySelectorAll("input[type='text'], input:not([type])").length ?? 0,
				endpointInputs: endpoint?.querySelectorAll("input[type='text'], input:not([type])").length ?? 0,
				// The heading goes through `t()` too, so its presence proves the
				// group is translated rather than only the rows.
				mentionsGroups: text.includes(t("Groups")),
				groupHeading: body.querySelector(".gui-settings-group-h")?.textContent ?? null,
			};
		},
		expect: {
			// The failure this test exists for: rows declared with a `ui.group` the
			// page filters out. Measured heights below one line mean the row is
			// there but collapsed, which reads as a spacing bug in the app.
			decider: { "box.h": { min: 20 } },
			endpoint: { "box.h": { min: 20 } },
		},
	},
} satisfies Record<string, GuiScenario>;
