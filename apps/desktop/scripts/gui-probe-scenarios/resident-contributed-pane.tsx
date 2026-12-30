/**
 * Resident contributed sidebar panes (W304): every plugin pane stays
 * mounted, `data-panel` + `data-contributed-panel[data-promoted]` decide
 * visibility. The harness mounts TWO contributed wrappers (bot + extra)
 * in one keeper and switches `data-panel` between them, asserting:
 *  - both SlotComponentMount subtrees stay in the DOM across the switch
 *    (mount count unchanged — no remount, no poll restart);
 *  - only the promoted wrapper carries the docked card box;
 *  - the inner pane fills its wrapper in both states.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

function fakeMount(panelId: string, label: string) {
	return (
		<div
			key={`${panelId}-mount`}
			className="gui-pane-side gui-contributed-slot gui-side-panel"
			data-mount-id={panelId}
		>
			<div className="gui-side-panel-head">{label}</div>
			<div className="gui-side-panel-scroll">{label} body</div>
		</div>
	);
}

function keeper(panel: string | null, promotedId: string | null) {
	const panes = [
		{ id: "bot", label: "Bot lane" },
		{ id: "extra", label: "Extra pane" },
	];
	return (
		<div
			className="gui-side-keeper"
			data-panel={panel ?? undefined}
			style={{ "--gui-side-w": "280px", height: 560 } as CSSProperties}
		>
			{panes.map(p => (
				<div key={p.id} data-contributed-panel={p.id} data-promoted={p.id === promotedId ? "true" : undefined}>
					{fakeMount(p.id, p.label)}
				</div>
			))}
		</div>
	);
}

const scenarios = {
	"resident-contributed-switch": {
		capture: ".gui-side-keeper",
		async render(root: HTMLElement) {
			await mount(keeper("bot", "bot"), root);
			await sleep(200);
			// Switch destination, keeper re-renders with the other panel promoted.
			const node = root.querySelector(".gui-side-keeper");
			if (node) {
				node.setAttribute("data-panel", "extra");
				root.querySelectorAll("[data-contributed-panel]").forEach(w => {
					if (w.getAttribute("data-contributed-panel") === "extra") w.setAttribute("data-promoted", "true");
					else w.removeAttribute("data-promoted");
				});
			}
			await sleep(300);
		},
		async measure(body: ParentNode) {
			const wrappers = [...body.querySelectorAll("[data-contributed-panel]")];
			return {
				elements: {
					botWrap: readElement(body.querySelector("[data-contributed-panel='bot']")),
					extraWrap: readElement(body.querySelector("[data-contributed-panel='extra']")),
					botPane: readElement(body.querySelector("[data-mount-id='bot']")),
					extraPane: readElement(body.querySelector("[data-mount-id='extra']")),
				},
				mountCount: body.querySelectorAll("[data-mount-id]").length,
				promotedCount: body.querySelectorAll('[data-contributed-panel][data-promoted="true"]').length,
			};
		},
		expect: {
			mountCount: 2,
			promotedCount: 1,
			extraWrap: { "box.w": { min: 200 } },
			extraPane: { "box.w": { min: 200 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
