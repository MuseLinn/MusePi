/**
 * The two "am I at the bottom?" answers, measured against the same scroll
 * position. The reader sees them as ONE state, but three different numbers
 * decide it:
 *
 *   navigation highlight — `NEAR_BOTTOM_PX = 32` (TurnNavigator)
 *   back-to-bottom button — `BOTTOM_ANCHOR_EPSILON_PX = 48`, via `scrolledAway`
 *   follow release — the same 48
 *
 * So between 32px and 48px the navigator says "you are at the last turn" while
 * the button says "you have scrolled away", and past 48px a small upscroll also
 * yanks the highlight to the top turn. This probe walks the pane up in small
 * steps from the bottom and records, per step, what each affordance reports.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}
const BASE = 1_700_000_000_000;
let seq = 0;
const nt = () => BASE + ++seq * 1000;
const ni = () => new Date(nt()).toISOString();

function userEntry(text: string): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `u-${ts}`,
		parentId: null,
		timestamp: ni(),
		message: { role: "user", content: text, timestamp: ts },
	};
}
function callEntry(id: string, name: string): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `a-${id}`,
		parentId: null,
		timestamp: ni(),
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id, name, arguments: { path: `pkg/${id}.ts` } }],
			model: "t/m",
			usage: usage(),
			stopReason: "stop",
			timestamp: ts,
		},
	};
}
function resultEntry(id: string, name: string): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `r-${id}`,
		parentId: null,
		timestamp: ni(),
		message: {
			role: "toolResult",
			toolCallId: id,
			toolName: name,
			content: [{ type: "text", text: "line\nline\nline" }],
			isError: false,
			timestamp: ts,
		},
	} as unknown as SessionEntry;
}
function textEntry(text: string): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `t-${ts}`,
		parentId: null,
		timestamp: ni(),
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			model: "t/m",
			usage: usage(),
			stopReason: "stop",
			timestamp: ts,
		},
	};
}

/** Enough turns that the pane scrolls, each with a distinct identity. */
function session(turns: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < turns; r++) {
		out.push(userEntry(`第 ${r} 轮：检查折叠逻辑，确认导航高亮与滚动位置一致。`));
		out.push(callEntry(`r${r}c0`, "read"));
		out.push(resultEntry(`r${r}c0`, "read"));
		out.push(textEntry(`第 ${r} 轮改好了：${"细节说明。".repeat(4 + (r % 5))}`));
	}
	return out;
}

async function transcript(entries: SessionEntry[]): Promise<React.ReactNode> {
	const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
	return (
		<div className="gui-transcript" style={{ width: 760, height: 520, overflow: "auto" }}>
			<Transcript
				entries={entries as never}
				stream={null}
				streamDone
				activeTools={new Map()}
				working={false}
				defaultRoundFoldExpanded
				sessionKey="probe-bottom-state"
			/>
		</div>
	);
}

interface Step {
	/** Pixels scrolled up from the very bottom. */
	upBy: number;
	/** Distance to the bottom as the scroller reports it. */
	remaining: number;
	backToBottomVisible: boolean;
	/** True when the scroll position still counts as "at the bottom". */
	atBottom48: boolean;
	atBottom32: boolean;
	/** Which turn marker the navigator would highlight, computed the way
	 *  `TurnNavigator.computeActive` does it (reading line = 20% of the pane). */
	navIndex: number;
	/** Total turns in the transcript, so "highlight is the first turn" is
	 *  distinguishable from "there is only one turn". */
	turnCount: number;
}

const scenarios = {
	"bottom-state-ladder": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(session(8)), root);
			await sleep(500);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return { elements: {}, found: false };
			// Start at the very tail, as a session opens.
			scroller.scrollTop = scroller.scrollHeight;
			scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
			await sleep(350);

			const steps: Step[] = [];
			// Walk up in 20px steps, well past both thresholds.
			for (const upBy of [0, 10, 20, 30, 40, 50, 70, 100, 150, 220]) {
				scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - upBy;
				scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -20, bubbles: true }));
				await sleep(160);
				const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
				// Mirror TurnNavigator.computeActive's fall-through exactly.
				const markers = [...body.querySelectorAll<HTMLElement>(
					".tr-row[data-turn-start-ts], .tr-round-fold[data-turn-start-ts]",
				)];
				const rootTop = scroller.getBoundingClientRect().top;
				// TurnNavigator: min(READING_LINE_MAX_PX=96, 20% of the pane).
				const line = Math.min(96, scroller.clientHeight * 0.2);
				const tolerance = Math.max(48, Math.round(scroller.clientHeight * 0.1));
				let navIndex = 0;
				for (const el of markers) {
					if (el.getBoundingClientRect().top - rootTop > line) break;
					navIndex++;
				}
				steps.push({
					upBy,
					remaining: Math.round(remaining),
					backToBottomVisible: body.querySelector(".tr-back-bottom") !== null,
					atBottom48: remaining <= 48,
					atBottom32: remaining <= tolerance,
					navIndex,
					turnCount: markers.length,
				});
			}
			// The disjoint band: still "at the last turn" by the navigator's rule,
			// already "scrolled away" by the button's rule.
			const disjoint = steps.filter(s => s.atBottom32 && !s.atBottom48);
			return {
				elements: {},
				found: true,
				steps,
				disjointBandSteps: disjoint.map(s => s.upBy),
				// The first offset where the button appears, and where the navigator
				// stops calling it the last turn.
				buttonAppearsAtUpBy: steps.find(s => s.backToBottomVisible)?.upBy ?? null,
			};
		},
		expect: {
			found: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
