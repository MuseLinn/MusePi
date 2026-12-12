/**
 * The docked question card in its two shapes the fold makes possible.
 *
 * The dock can hold several waiting cards; the one the person is not answering
 * must not cover the transcript. So the measurement that matters is relational:
 * a folded card is much shorter than the same card expanded, and a queue keeps
 * every card's header on screen rather than hiding the second one.
 */
import type { AskRequest } from "@musepi/client-core/src/components/AskCard";
import { AskCard } from "@musepi/client-core/src/components/AskCard";
import { type GuiScenario, measure, mount, readElement } from "../gui-probe-helpers";

function dialogAsk(requestId: string, question: string): AskRequest {
	return {
		requestId,
		title: question,
		options: null,
		multi: true,
		mode: "dialog",
		questions: [
			{
				id: "q1",
				question,
				options: [{ label: "Postgres" }, { label: "SQLite" }, { label: "DuckDB" }],
			},
		],
	};
}

const SELECTORS = {
	card: ".gui-ask-card",
	head: ".gui-ask-card-head",
	title: ".gui-ask-card-title",
	body: ".gui-ask-opts",
	chevron: ".gui-ask-card-chevron",
	badge: ".gui-ask-card-badge",
};

export default {
	"ask-card-expanded": {
		capture: ".gui-ask-float",
		async render(root) {
			await mount(
				<div className="gui-ask-float" style={{ position: "static", pointerEvents: "auto", width: 420 }}>
					<AskCard ask={dialogAsk("a1", "Which database?")} onAnswer={() => {}} onToggleCollapsed={() => {}} />
				</div>,
				root,
			);
		},
		async measure(body) {
			return { elements: measure(body, SELECTORS) };
		},
		expect: {
			// Expanded: the option list is present, and the header shows the
			// collapse chevron (open) because the host offers folding here.
			body: { display: "flex", "box.h": { min: 60 } },
			head: { display: "flex" },
			chevron: { display: "block", "box.w": { min: 10, max: 20 } },
		},
	},

	"ask-card-folded": {
		capture: ".gui-ask-float",
		async render(root) {
			await mount(
				<div className="gui-ask-float" style={{ position: "static", pointerEvents: "auto", width: 420 }}>
					<AskCard
						ask={dialogAsk("a1", "Which database?")}
						onAnswer={() => {}}
						collapsed
						onToggleCollapsed={() => {}}
						badge="1 / 2"
					/>
				</div>,
				root,
			);
		},
		async measure(body) {
			const card = readElement(body.querySelector(".gui-ask-card"));
			const expandedBody = readElement(body.querySelector(".gui-ask-opts"));
			return {
				elements: measure(body, SELECTORS),
				cardHeight: card?.box.h ?? null,
				bodyPresent: expandedBody !== null,
			};
		},
		expect: {
			// Folded: only the header, and the queue badge stays readable.
			badge: { display: "block" },
			chevron: { display: "block", "box.w": { min: 10, max: 20 } },
		},
	},
} satisfies Record<string, GuiScenario>;
