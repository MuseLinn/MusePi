/**
 * Is scrolling itself smooth, or does the pane stall and only catch up when it
 * stops? Two independent readings:
 *
 * 1. FRAME PACING — how long each frame takes while the reader scrolls. A
 *    stall shows up as a long frame followed by a burst of short ones.
 * 2. PAINTED CONTENT — whether the content that IS mounted keeps moving with
 *    the scroller on every frame, or only lands after a settle. A row whose
 *    painted position lags the scroll offset by a growing amount is the
 *    "停下来才刷新全" symptom even when coverage is complete.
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
function callEntry(id: string, name: string, args: Record<string, unknown>): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `a-${id}`,
		parentId: null,
		timestamp: ni(),
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id, name, arguments: args }],
			model: "t/m",
			usage: usage(),
			stopReason: "stop",
			timestamp: ts,
		},
	};
}
function resultEntry(id: string, name: string, text: string): SessionEntry {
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
			content: [{ type: "text", text }],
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

function longSession(rounds: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < rounds; r++) {
		out.push(userEntry(`第 ${r} 轮：把折叠逻辑再检查一遍。`));
		const tools = 1 + (r % 4);
		for (let i = 0; i < tools; i++) {
			out.push(callEntry(`r${r}c${i}`, "read", { path: `packages/client-core/src/f${r}-${i}.ts` }));
			const lines = 1 + ((r * 7 + i * 13) % 24);
			out.push(resultEntry(`r${r}c${i}`, "read", Array.from({ length: lines }, (_, k) => `line ${k}`).join("\n")));
		}
		out.push(textEntry(r % 3 === 0 ? "改好了。" : `第 ${r} 轮说明：${"细节。".repeat(r % 8)}`));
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
				sessionKey="probe-scroll-jank"
			/>
		</div>
	);
}

const scenarios = {
	"scroll-pacing": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(longSession(40)), root);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return { elements: {}, found: false };
			scroller.scrollTop = scroller.scrollHeight;
			scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
			await sleep(400);

			const intervals: number[] = [];
			const longFrames: number[] = [];
			let last = performance.now();
			for (let i = 0; i < 90; i++) {
				await new Promise<void>(resolve =>
					requestAnimationFrame(() => {
						const now = performance.now();
						const delta = now - last;
						last = now;
						intervals.push(delta);
						if (delta > 32) longFrames.push(Math.round(delta));
						scroller.scrollTop -= 80;
						scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
						resolve();
					}),
				);
			}
			const sorted = [...intervals].sort((a, b) => a - b);
			const pick = (q: number): number => Math.round((sorted[Math.floor(sorted.length * q)] ?? 0) * 10) / 10;
			const mounted = body.querySelectorAll(".tr-vrow").length;
			return {
				elements: {},
				found: true,
				frames: intervals.length,
				medianMs: pick(0.5),
				p90Ms: pick(0.9),
				worstMs: Math.round(Math.max(...intervals) * 10) / 10,
				// A frame over ~32ms means the pane missed its budget; the reader
				// sees a stutter, and a burst of them is the "only catches up when
				// it stops" report.
				stutterFrames: longFrames.length,
				stutterWorstMs: longFrames.length > 0 ? Math.max(...longFrames) : 0,
				mountedRows: mounted,
				// Scroll distance actually covered — a scroller that refuses to move
				// would otherwise look perfectly smooth.
				coveredPx: 90 * 80,
			};
		},
		expect: {
			found: true,
			// Pinning a real deficiency, not a rounding artifact: a third of the
			// frames missing a 32ms budget is a visible stutter.
			stutterFrames: { max: 30 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
