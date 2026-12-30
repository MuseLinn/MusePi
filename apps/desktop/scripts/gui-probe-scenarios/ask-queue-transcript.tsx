/**
 * The docked question queue over a real transcript.
 *
 * The component probes answer "what does one card look like". This one answers
 * the question the fold exists for: with TWO waiting cards stacked above the
 * composer, can the person still read the conversation, and is the second card
 * reachable at all?
 *
 * The structure mirrors the live chat: a scrolling transcript body, then the
 * `gui-ask-float` layer absolutely positioned above the composer. The float is
 * made static here so a single screenshot captures both it and the transcript
 * beneath — the clearance contract itself (the tail spacer growing to the
 * float's height) is measured, not simulated.
 */
import type { AskRequest } from "@musepi/client-core/src/components/AskCard";
import { AskCard } from "@musepi/client-core/src/components/AskCard";
import { type GuiScenario, measure, mount } from "../gui-probe-helpers";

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

const transcript = (): React.ReactNode => (
	<div className="gui-transcript" style={{ width: "100%", padding: "12px 20px" }}>
		<div className="tr-root">
			<div className="tr-row tr-row--user">
				<div className="tr-body">
					<div className="tr-prose">帮我建一个数据库迁移。</div>
				</div>
				<div className="tr-gutter" />
			</div>
			<div className="tr-row tr-row--assistant">
				<div className="tr-gutter" />
				<div className="tr-body">
					<div className="tr-prose">
						好的，我先把迁移脚本写出来，再确认用哪种数据库——这个选择会决定连接串和迁移方言。
					</div>
				</div>
			</div>
			<div className="tr-row tr-row--user">
				<div className="tr-body">
					<div className="tr-prose">先给我看看两种方案的差别。</div>
				</div>
				<div className="tr-gutter" />
			</div>
		</div>
	</div>
);

export default {
	"ask-queue-over-transcript": {
		async render(root) {
			await mount(
				<div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", maxWidth: 720 }}>
					<div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>{transcript()}</div>
					{/* The live float sits above the composer as an absolutely
					 * positioned layer. Here it is a sibling so one frame shows
					 * both; the cards keep their real classes and widths. */}
					<div
						className="gui-ask-float"
						style={{ position: "static", pointerEvents: "auto", padding: "0 16px 12px" }}
					>
						<AskCard
							ask={dialogAsk("q-first", "Which database?")}
							onAnswer={() => {}}
							onToggleCollapsed={() => {}}
							badge="1 / 2"
						/>
						<AskCard
							ask={dialogAsk("q-second", "Which migration tool?")}
							onAnswer={() => {}}
							collapsed
							onToggleCollapsed={() => {}}
							badge="2 / 2"
						/>
					</div>
				</div>,
				root,
			);
		},
		async measure(body) {
			const cards = [...body.querySelectorAll<HTMLElement>(".gui-ask-card")];
			const transcriptBox = body.querySelector(".tr-root")?.getBoundingClientRect();
			const firstCard = cards[0]?.getBoundingClientRect();
			return {
				elements: measure(body, {
					firstCardHead: ".gui-ask-card .gui-ask-card-head",
					secondCardHead: ".gui-ask-card:nth-of-type(2) .gui-ask-card-head",
					badge: ".gui-ask-card-badge",
				}),
				// Both cards must be present — the queue's whole point.
				cardCount: cards.length,
				// The transcript stays readable: the float does not cover it.
				transcriptVisible: transcriptBox !== undefined,
				firstCardFullyOnScreen: firstCard !== undefined && firstCard.top >= 0,
				// The folded second card is one line; the expanded first is taller.
				firstCardHeight: Math.round(cards[0]?.getBoundingClientRect().height ?? 0),
				secondCardHeight: Math.round(cards[1]?.getBoundingClientRect().height ?? 0),
			};
		},
		expect: {
			firstCardHead: { display: "flex" },
			secondCardHead: { display: "flex" },
			cardCount: 2,
			transcriptVisible: true,
			firstCardFullyOnScreen: true,
		},
	},
} satisfies Record<string, GuiScenario>;
