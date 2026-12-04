/**
 * What virtualization actually costs while the reader scrolls.
 *
 * The overscan difference between Kimi (`max(400px, viewport × 1.5)` — a
 * DISTANCE) and MusePi (a fixed 8 ROWS) only matters if rows vary in height:
 * 8 rows is 264px over summary lines and 1600px over long replies, so no single
 * row count is right for both. This measures the two things that make that
 * difference visible — how many rows are mounted, and how many mount/unmount
 * per frame while scrolling — plus frame cost, so the comparison is decided by
 * numbers rather than by copying a constant.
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

/** Row heights spanning the real range: a 33px summary line next to a reply
 *  hundreds of px tall. This is the shape that makes a row-count overscan
 *  wrong in both directions at once. */
function mixedSession(rounds: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < rounds; r++) {
		out.push(userEntry(`第 ${r} 轮：检查折叠逻辑`));
		for (let i = 0; i < 2; i++) {
			out.push(callEntry(`r${r}c${i}`, "read", { path: `pkg/f${r}-${i}.ts` }));
			// Wildly varying result lengths — 1 line vs 30.
			const lines = 1 + ((r * 13 + i * 29) % 30);
			out.push(
				resultEntry(
					`r${r}c${i}`,
					"read",
					Array.from({ length: lines }, (_, k) => `line ${k}`).join("\n"),
				),
			);
		}
		// Every fourth round gets a long reply (a multi-paragraph answer).
		out.push(textEntry(r % 4 === 0 ? `${"较长的回答段落。".repeat(40)}` : "改好了。"));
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
				sessionKey="probe-virt-cost"
			/>
		</div>
	);
}

const scenarios = {
	"virt-cost": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(mixedSession(40)), root);
			await sleep(500);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return { elements: {}, found: false };
			scroller.scrollTop = scroller.scrollHeight;
			scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
			await sleep(400);

			const keyOf = (row: Element): string => (row as HTMLElement).dataset.entryKey ?? "?";
			let uncoveredCount = 0;
			let previous = new Set([...body.querySelectorAll(".tr-vrow")].map(keyOf));
			const mountedCounts: number[] = [];
			const churn: number[] = [];
			const intervals: number[] = [];
			let last = performance.now();

			for (let i = 0; i < 70; i++) {
				await new Promise<void>(resolve =>
					requestAnimationFrame(() => {
						const now = performance.now();
						intervals.push(now - last);
						last = now;
						const current = new Set([...body.querySelectorAll(".tr-vrow")].map(keyOf));
						mountedCounts.push(current.size);
						// Churn = rows added + removed since the previous frame. Each one is
						// a mount or unmount: React reconciliation plus layout for a row
						// that may be hundreds of px tall.
						let changed = 0;
						for (const key of current) if (!previous.has(key)) changed++;
						for (const key of previous) if (!current.has(key)) changed++;
						churn.push(changed);
						previous = current;
						// Coverage of the pane's visible band this frame.
						const pane = scroller.getBoundingClientRect();
						const boxes = [...body.querySelectorAll<HTMLElement>(".tr-vrow")]
							.map(r => r.getBoundingClientRect())
							.filter(b => b.height > 0 && b.bottom > pane.top && b.top < pane.bottom)
							.sort((a, b) => a.top - b.top);
						let cursor = pane.top;
						let worst = 0;
						for (const b of boxes) {
							const top = Math.max(b.top, pane.top);
							if (top > cursor) worst = Math.max(worst, Math.min(top, pane.bottom) - cursor);
							cursor = Math.max(cursor, Math.min(b.bottom, pane.bottom));
						}
						if (cursor < pane.bottom) worst = Math.max(worst, pane.bottom - cursor);
						if (worst > 8) uncoveredCount++;
						scroller.scrollTop -= 110;
						scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -110, bubbles: true }));
						resolve();
					}),
				);
			}
			// Document height moving under a fixed scrollTop = estimates being replaced
			// by real measurements. This is the cost the reader feels as "the page
			// settles after I stop", and it is driven by estimate error, not overscan.
			const finalHeight = scroller.scrollHeight;
			const sortedIntervals = [...intervals].sort((a, b) => a - b);
			const pick = (list: number[], q: number): number =>
				Math.round((list[Math.floor(list.length * q)] ?? 0) * 10) / 10;
			const sortedChurn = [...churn].sort((a, b) => a - b);
			return {
				elements: {},
				found: true,
				frames: churn.length,
				mountedMin: Math.min(...mountedCounts),
				mountedMax: Math.max(...mountedCounts),
				mountedMedian: [...mountedCounts].sort((a, b) => a - b)[Math.floor(mountedCounts.length / 2)] ?? 0,
				// Per-frame mount+unmount count: the direct cost of the window sliding.
				churnMedian: sortedChurn[Math.floor(sortedChurn.length / 2)] ?? 0,
				churnP90: sortedChurn[Math.floor(sortedChurn.length * 0.9)] ?? 0,
				churnTotal: churn.reduce((a, b) => a + b, 0),
				medianFrameMs: pick(sortedIntervals, 0.5),
				p90FrameMs: pick(sortedIntervals, 0.9),
				worstFrameMs: Math.round(Math.max(...intervals) * 10) / 10,
				// A frame over ~32ms missed a 30fps budget; the reader sees a stutter.
				slowFrames: intervals.filter(ms => ms > 32).length,
				// What placeholders would actually remove: frames where the pane is
				// not fully covered by real rows. If this is already ~0, a second
				// rendering path buys nothing.
				uncoveredFrames: uncoveredCount,
				scrollHeight: finalHeight,
				// Estimate accuracy: a row whose estimate is far from its real height
				// is a row the virtualizer must re-measure, which shifts everything
				// below it under a fixed scrollTop. Sampled over the mounted window.
				estimateError: (() => {
					// Group measured heights by the row's first element class so the
					// per-kind estimate can be compared with what each kind really is.
					const byKind: Record<string, number[]> = {};
					for (const row of body.querySelectorAll<HTMLElement>(".tr-vrow")) {
						const inner = row.firstElementChild;
						const kind = inner?.className?.toString().split(" ")[0] ?? "?";
						const h = Math.round(row.getBoundingClientRect().height);
						(byKind[kind] ??= []).push(h);
					}
					const summary: Record<string, { n: number; median: number; p90: number }> = {};
					for (const [kind, list] of Object.entries(byKind)) {
						const sorted = [...list].sort((a, b) => a - b);
						summary[kind] = {
							n: sorted.length,
							median: sorted[Math.floor(sorted.length / 2)] ?? 0,
							p90: sorted[Math.floor(sorted.length * 0.9)] ?? 0,
						};
					}
					return summary;
				})(),
			};
		},
		expect: {
			found: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
