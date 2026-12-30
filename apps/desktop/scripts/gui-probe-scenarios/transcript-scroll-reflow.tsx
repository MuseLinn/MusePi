/**
 * "停下来才刷新全" — does the content reflow when scrolling stops?
 *
 * Virtualized rows are positioned from a per-kind ESTIMATE until they have been
 * measured. Scrolling into unmeasured territory replaces estimates with real
 * heights, which moves every row below and changes the document height under a
 * fixed scrollTop. The reader sees the view settle/catch up only after they
 * stop. This measures that drift directly:
 *
 *   - document height while scrolling vs. after settling,
 *   - where the row at a FIXED viewport point ends up after settling.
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

/** Row heights deliberately far from the estimate table (a tool result is
 *  estimated at 56px but can be hundreds). */
function longSession(rounds: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < rounds; r++) {
		out.push(userEntry(`第 ${r} 轮：把折叠逻辑再检查一遍。`));
		for (let i = 0; i < 2; i++) {
			out.push(callEntry(`r${r}c${i}`, "read", { path: `packages/client-core/src/f${r}-${i}.ts` }));
			const lines = 4 + ((r * 11 + i * 17) % 26);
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
				sessionKey="probe-scroll-reflow"
			/>
		</div>
	);
}

/** Key of the row covering a given viewport point, or "" when none does. */
function rowAt(body: ParentNode, scroller: HTMLElement, y: number): string {
	for (const row of body.querySelectorAll<HTMLElement>(".tr-vrow")) {
		const box = row.getBoundingClientRect();
		if (box.height > 0 && y >= box.top && y < box.bottom) return row.dataset.entryKey ?? "";
	}
	return "";
}

const scenarios = {
	"scroll-reflow": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(longSession(40)), root);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			const content = body.querySelector<HTMLElement>(".tr-root");
			if (scroller === null || content === null) return { elements: {}, found: false };
			const style = getComputedStyle(content);
			const padTop = Number.parseFloat(style.paddingTop) || 0;
			scroller.scrollTop = scroller.scrollHeight;
			scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
			await sleep(400);

			const probeY = scroller.getBoundingClientRect().top + 120;
			const heights: number[] = [];
			let markerAtStop = "";
			let markerY = 0;
			for (let i = 0; i < 60; i++) {
				await new Promise<void>(resolve =>
					requestAnimationFrame(() => {
						heights.push(scroller.scrollHeight);
						scroller.scrollTop -= 150;
						scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -150, bubbles: true }));
						resolve();
					}),
				);
			}
			// Freeze: remember what is under the probe point, then let everything
			// settle. If the content reflows, the same point shows a different row.
			markerAtStop = rowAt(body, scroller, probeY);
			markerY = Math.round(scroller.scrollTop);
			await sleep(900);
			const settledSame = rowAt(body, scroller, probeY) === markerAtStop;
			const settledHeight = scroller.scrollHeight;
			const stoppedHeight = heights.at(-1) ?? 0;
			const sortedHeights = [...heights].sort((a, b) => a - b);
			return {
				elements: {},
				found: true,
				frames: heights.length,
				// Document height moving while the reader scrolls = rows being
				// re-measured underneath them.
				heightMin: sortedHeights[0] ?? 0,
				heightMax: sortedHeights.at(-1) ?? 0,
				heightDriftPx: (sortedHeights.at(-1) ?? 0) - (sortedHeights[0] ?? 0),
				stoppedHeight,
				settledHeight,
				settleDriftPx: settledHeight - stoppedHeight,
				scrollTopAtStop: markerY,
				scrollTopSettled: Math.round(scroller.scrollTop),
				// Did the content under a fixed point change once scrolling stopped?
				rowAtProbeStable: settledSame,
				probeRowAtStop: markerAtStop,
				probeRowSettled: rowAt(body, scroller, probeY),
				paddingTop: padTop,
			};
		},
		expect: {
			found: true,
			// The row under the reader's eye must not be swapped out by a settle.
			rowAtProbeStable: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
