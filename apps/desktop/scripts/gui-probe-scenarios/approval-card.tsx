/**
 * The inline approval card, at the three states a user actually meets.
 *
 * These scenarios exist because the card carries a policy decision: it is the
 * only place where a click widens what the agent may do. The risks a box and a
 * computed property can catch are the ones reading the JSX hid before — a third
 * button that crowds the row, a "quieter" action that still reads as a second
 * primary, and a prompt block that pushes the decision below the fold.
 *
 * Known limitation of this probe, not of the card: the semantic `--color-*`
 * tokens resolve to the same values in both themes here, so the dark capture
 * shows the light palette. Layout, hierarchy and geometry are still worth
 * checking on both; colour parity needs the real window.
 */
import { t } from "@musepi/client-core";
import { ApprovalCard } from "@musepi/client-core/src/components/ApprovalCard";
import { type GuiScenario, countAll, measure, mount, readElement } from "../gui-probe-helpers";

/**
 * The prompts below are built from the SAME translation keys the daemon uses, so
 * the fixture cannot drift from the real format in either language. Writing the
 * English literal once was enough to make the card's localized parser find
 * nothing — and to make a "safety" line look like part of the format.
 */
const label = (key: string): string => t(key as Parameters<typeof t>[0]);
const promptLine = (head: string, body: string): string => `${head}: ${body}`;

const CMD_PROMPT = [
	promptLine(label("Allow tool"), "bash"),
	promptLine(label("Reason"), "sync the working tree"),
	promptLine("Command", "git status --short"),
].join("\n");

/** An MCP tool: the prompt adds the origin line because approving crosses a server. */
const MCP_PROMPT = [
	promptLine(label("Allow tool"), "mcpsearch"),
	label("Origin: MCP server tool"),
	promptLine(label("Reason"), "find the issue that reported this"),
	promptLine("Command", "gh search issues --label bug"),
].join("\n");

const SELECTORS = {
	card: ".gui-approval-card",
	head: ".gui-ask-card-head",
	title: ".gui-approval-title",
	tool: ".gui-approval-tool",
	chevron: ".gui-ask-card-chevron",
	badge: ".gui-ask-card-badge",
	prompt: ".gui-approval-prompt",
	note: ".gui-approval-note",
	origin: ".gui-approval-origin",
	reason: ".gui-approval-reason",
	actions: ".gui-approval-actions",
	approve: ".gui-btn-approve",
	quiet: ".gui-btn-quiet",
	deny: ".gui-btn-stop",
};

export default {
	"approval-card-exec": {
		async render(root) {
			await mount(
				<ApprovalCard requestId="r1" tool="bash" prompt={CMD_PROMPT} onDecide={() => {}} onAllowForSession={() => {}} />,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				buttons: countAll(body, ".gui-approval-actions .gui-btn"),
				// The three actions share one row; a wrapped row would put Deny on a
				// second line, away from the decision it belongs to.
				actions: readElement(body.querySelector(SELECTORS.actions)),
				// On a touch surface the decision buttons must clear the 44px floor.
				// The probe emulates a phone below 600px, so this is the coarse-
				// pointer branch; at desktop widths it is trivially true.
				shortestAction: Math.round(
					Math.min(
						...[...body.querySelectorAll<HTMLElement>(".gui-approval-actions .gui-btn")].map(
							node => node.getBoundingClientRect().height,
						),
					),
				),
				// Boolean, because the floor depends on the pointer: 44 on a touch
				// surface, the desktop height otherwise. The probe emulates a phone
				// below 600px, so the narrow run is what actually exercises this.
				actionsMeetTouchFloor: (() => {
					const coarse = window.matchMedia("(pointer: coarse)").matches;
					const shortest = Math.min(
						...[...body.querySelectorAll<HTMLElement>(".gui-approval-actions .gui-btn")].map(
							node => node.getBoundingClientRect().height,
						),
					);
					return shortest >= (coarse ? 44 : 20);
				})(),
			};
		},
		expect: {
			// Title and tool each read as one line: a squeezed body used to break
			// the title one character per line while the buttons lost their width.
			title: { display: "block", "box.h": { min: 12, max: 32 }, "box.w": { min: 40 } },
			tool: { display: "block", "box.h": { min: 12, max: 32 } },
			// The command block is a bounded scroll area, not a page-wide wall.
			prompt: { "box.h": { min: 20, max: 180 } },
			// The reason reads as a sentence above the evidence, not as the first
			// line of the command block.
			reason: { display: "block", "box.h": { min: 12, max: 40 } },
			// All three actions stay on one row with a real hit area each.
			actions: { display: "flex", "box.h": { max: 60 } },
			approve: { "box.h": { min: 20, max: 44 }, "box.w": { min: 40 } },
			quiet: { "box.h": { min: 20, max: 44 }, "box.w": { min: 80 } },
			deny: { "box.h": { min: 20, max: 44 }, "box.w": { min: 40 } },
			// A fingertip, not a mouse pointer: the probe is in touch emulation
			// below 600px, where the coarse-pointer rule raises these to 44.
			actionsMeetTouchFloor: true,
		},
	},

	"approval-card-mcp-origin": {
		async render(root) {
			await mount(
				<ApprovalCard
					requestId="r3"
					tool="mcpsearch"
					prompt={MCP_PROMPT}
					onDecide={() => {}}
				/>,
				root,
			);
		},
		async measure(body) {
			// `Origin:` is real prompt data, so it has to survive into the card
			// rather than being flattened into the command well; `measure` reports
			// it as an element reading, which is what `expect` compares against.
			return { elements: measure(body, SELECTORS) };
		},
		expect: {
			// The origin tag rides the identity line at the quietest weight.
			origin: { display: "block", "box.h": { min: 10, max: 28 } },
			// The detail line keeps its own label — `Command:` says what follows.
			prompt: { display: "block", "box.h": { min: 14, max: 180 } },
		},
	},

	"approval-card-allow-only": {
		async render(root) {
			// No session allowance offered: the card must not leave a gap where the
			// button would be, and Approve/Deny must keep their order.
			await mount(<ApprovalCard requestId="r2" tool="write" prompt={CMD_PROMPT} onDecide={() => {}} />, root);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				buttons: countAll(body, ".gui-approval-actions .gui-btn"),
			};
		},
		expect: {
			actions: { display: "flex", "box.h": { max: 60 } },
			// Without a session allowance the row keeps Approve and Deny at full size.
			approve: { "box.w": { min: 40 } },
			deny: { "box.w": { min: 40 } },
		},
	},

	"approval-card-folded": {
		async render(root) {
			// The dock holds several approvals; the one not being answered folds
			// to its header. The alert role and the queue badge survive the fold.
			await mount(
				<ApprovalCard
					requestId="r4"
					tool="bash"
					prompt={CMD_PROMPT}
					onDecide={() => {}}
					onAllowForSession={() => {}}
					collapsed
					onToggleCollapsed={() => {}}
					badge="2 / 3"
				/>,
				root,
			);
		},
		async measure(body) {
			const card = readElement(body.querySelector(".gui-approval-card"));
			return {
				elements: measure(body, SELECTORS),
				cardHeight: card?.box.h ?? null,
				actionsPresent: body.querySelector(".gui-approval-actions") !== null,
				promptPresent: body.querySelector(".gui-approval-prompt") !== null,
			};
		},
		expect: {
			// Folded: the header (tool, badge, chevron) is all that is left.
			head: { display: "flex" },
			tool: { display: "block", "box.h": { min: 12, max: 32 } },
			badge: { display: "block" },
			chevron: { display: "block", "box.w": { min: 10, max: 20 } },
			actionsPresent: false,
			promptPresent: false,
		},
	},
} satisfies Record<string, GuiScenario>;
