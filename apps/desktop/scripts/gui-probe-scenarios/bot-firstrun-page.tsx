import { BotLaneLanding } from "@musepi/client-ui-agents/src/client/BotLaneLanding";
/**
 * The bot lane's first-run page, and the rule that gates it.
 *
 * Two states matter, and only one is a page:
 *
 *  - zero bots -> the column owns the door (mark, sentence, create action);
 *  - bots exist, no chat open -> the landing page (pick a bot): entering the
 *    lane opens nothing unasked. Whether a CHAT is open is not the question
 *    for the first-run claim: 0.8.0 keyed the page on `selectedId`, so a
 *    populated lane with no chat open claimed "还没有 bot" beside its own
 *    bot list.
 *
 * The first scenario measures the page because a centred block in a 260px
 * column is a different design, not a smaller one. The second asserts the rule
 * itself, which no stylesheet can express.
 */
import type { CSSProperties } from "react";
import { botFirstRunVisible, laneOpenLeavesLane } from "../../src/lib/bot-lane-open";
import { BotLaneFirstRun } from "../../src/plugins/bot-lane/BotLaneFirstRun";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const page = (
	<div style={{ width: 900, height: 620, display: "flex", background: "var(--color-background)" } as CSSProperties}>
		<BotLaneFirstRun rpc={{ request: async () => [] } as never} onCreated={() => {}} />
	</div>
);

/** The lane the rule is asked about, in each state a person can be in. */
const laneStates = [
	{ label: "no bots", destinationId: "bot", selectedId: null, botCount: 0 },
	{ label: "bots, no chat", destinationId: "bot", selectedId: null, botCount: 2 },
	{ label: "bots, chat open", destinationId: "bot", selectedId: "s1", botCount: 2 },
	{ label: "list not read yet", destinationId: "bot", selectedId: null, botCount: null },
	{ label: "another destination", destinationId: "home", selectedId: null, botCount: 0 },
] as const;

let createdFor = "";
let openedSession = "";

export default {
	"bot-firstrun-page": {
		capture: "div",
		async render(root: HTMLElement) {
			await mount(page, root);
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			const pageEl = body.querySelector<HTMLElement>(".gui-bot-firstrun");
			const mark = body.querySelector<HTMLElement>(".gui-bot-firstrun-mark");
			const action = body.querySelector<HTMLElement>("[data-bot-firstrun-action='create']");
			const pageBox = pageEl?.getBoundingClientRect();
			const titleBox = body.querySelector<HTMLElement>(".gui-bot-firstrun-title")?.getBoundingClientRect();
			// Centred on the COLUMN's centre line: this is a page, so its block
			// sits in the middle of the surface rather than at the top edge.
			const centred =
				pageBox && titleBox
					? Math.abs((titleBox.left + titleBox.right) / 2 - (pageBox.left + pageBox.right) / 2) < 6
					: false;
			return {
				elements: { page: readElement(pageEl), mark: readElement(mark), action: readElement(action) },
				hasMark: mark !== null && (mark.getBoundingClientRect().width ?? 0) >= 60,
				centred,
				// The headline is a page headline, not a panel label.
				titleSize: Number.parseFloat(
					getComputedStyle(body.querySelector<HTMLElement>(".gui-bot-firstrun-title")!).fontSize,
				),
				actionIsReachable: (action?.getBoundingClientRect().height ?? 0) >= 28,
			};
		},
		expect: {
			hasMark: true,
			centred: true,
			actionIsReachable: true,
		},
	},
	"bot-firstrun-only-when-empty": {
		// Nothing to photograph: this scenario asserts the RULE. The viewport
		// capture still works on an empty page (an element capture of `#root`
		// would have zero width and throw).
		capture: "viewport",
		async render(root) {
			// A blank page is the point: the decision needs no DOM.
			root.style.width = "900px";
			root.style.height = "120px";
		},
		measure() {
			return {
				// Any label here means that lane state shows the page when it
				// should not (or hides it when the list is empty).
				wrong: laneStates
					.filter(state => botFirstRunVisible(state) !== (state.label === "no bots"))
					.map(state => state.label),
			};
		},
		expect: {
			// Empty list = the only state that may show the page. A populated or
			// not-yet-read lane claiming no bot exists is the 0.8.0 regression.
			wrong: [],
		},
	},
	// The populated lane's landing: faces to pick from (main first), and a
	// pick opens that bot's conversation through the shell's one open path.
	// Entering the lane must not open any of them unasked — that cold-opened
	// the first/main bot on every switch.
	"bot-lane-landing": {
		capture: "div",
		async render(root: HTMLElement) {
			createdFor = "";
			openedSession = "";
			const rpc = {
				request: async (method: string, params?: Record<string, unknown>) => {
					if (method === "bot.list") {
						return [
							{ id: "bot-b", name: "Beta" },
							{ id: "bot-main", name: "Main", main: true },
						];
					}
					if (method === "session.create") {
						createdFor = String(params?.botId ?? "");
						return { sessionId: `sess-${createdFor}` };
					}
					return {};
				},
			} as never;
			await mount(
				<div
					style={
						{ width: 900, height: 620, display: "flex", background: "var(--color-background)" } as CSSProperties
					}
				>
					<BotLaneLanding
						rpc={rpc}
						onOpenBot={sessionId => {
							openedSession = sessionId;
						}}
					/>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 300));
			document.querySelector<HTMLElement>('[data-bot-landing-face="bot-b"]')?.click();
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		measure(body: ParentNode) {
			const faces = [...body.querySelectorAll<HTMLElement>("[data-bot-landing-face]")];
			return {
				faceCount: faces.length,
				firstFaceId: faces[0]?.dataset.botLandingFace ?? "",
				createdFor,
				openedSession,
			};
		},
		expect: {
			faceCount: 2,
			// Main bot first, the lane's own order — the list order is not.
			firstFaceId: "bot-main",
			createdFor: "bot-b",
			openedSession: "sess-bot-b",
		},
	},
	"bot-click-keeps-the-lane": {
		// The click contract, not a picture: opening a bot from the lane must
		// leave the destination selected. Clearing it here is what turned the
		// rail, header, island and right pane into the workbench's on one click.
		capture: "viewport",
		async render(root) {
			root.style.width = "900px";
			root.style.height = "120px";
		},
		measure() {
			const destinations = [{ id: "bot", keepsLane: true }];
			return {
				leaves: laneOpenLeavesLane(destinations, "bot"),
				// A page destination still hands its session to the workbench; the
				// lane rule must not have been wired to every contribution.
				pageLeaves: laneOpenLeavesLane([{ id: "pages" }], "pages"),
			};
		},
		expect: {
			leaves: false,
			pageLeaves: true,
		},
	},
} satisfies Record<string, GuiScenario>;
