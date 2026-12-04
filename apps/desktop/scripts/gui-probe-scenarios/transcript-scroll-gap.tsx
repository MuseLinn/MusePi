/**
 * Blank bands during scrolling, measured on PAINTED frames.
 *
 * A virtualized transcript derives row positions from cached measurements plus
 * a per-kind estimate for rows it has never measured. When scrolling into
 * unmeasured territory the window can fail to cover the pane, and the reader
 * sees background until scrolling stops and measurement catches up. That is
 * the reported "滚动时看到空白，停下来才刷新全".
 *
 * The sample below is taken at the frame the browser paints (at the START of
 * each rAF, i.e. after the previous scroll's re-render committed) — measuring
 * immediately after writing `scrollTop` would only ever describe React's
 * pending work, not what the reader sees.
 */
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function usage(): AssistantMessage["usage"] {
	return { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };
}

const BASE = 1_700_000_000_000;
let seq = 0;
const nt = (): number => BASE + ++seq * 1000;
const ni = (): string => new Date(nt()).toISOString();

function userEntry(text: string): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `user-${ts}`,
		parentId: null,
		timestamp: ni(),
		message: { role: "user", content: text, timestamp: ts },
	};
}

function callEntry(id: string, name: string, args: Record<string, unknown>): SessionEntry {
	const ts = nt();
	return {
		type: "message",
		id: `assistant-${id}`,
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
		id: `result-${id}`,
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
		id: `at-${ts}`,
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

/** Rows whose real heights vary wildly — the condition that makes a per-kind
 *  estimate diverge from reality (a tool card can be 20x a one-line row). */
function longSession(rounds: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < rounds; r++) {
		out.push(userEntry(`第 ${r} 轮：把折叠逻辑再检查一遍，顺手跑一下测试。`));
		const tools = 1 + (r % 4);
		for (let i = 0; i < tools; i++) {
			out.push(callEntry(`r${r}-read${i}`, "read", { path: `packages/client-core/src/file-${r}-${i}.ts` }));
			const lines = 1 + ((r * 7 + i * 13) % 24);
			out.push(
				resultEntry(
					`r${r}-read${i}`,
					"read",
					Array.from({ length: lines }, (_, k) => `line ${k}`).join("\n"),
				),
			);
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
				sessionKey="probe-scroll-gap"
			/>
		</div>
	);
}

interface Frame {
	/** Largest uncovered vertical band inside the pane's content box. */
	gap: number;
	/** Rows mounted this frame. */
	rows: number;
}

/**
 * Walk up through history one step per frame and record, at each painted
 * frame, the largest vertical band of the transcript's content box that no
 * mounted row covers.
 */
async function walkUp(body: ParentNode, stepPx: number, frames: number): Promise<Frame[]> {
	const scroller = body.querySelector<HTMLElement>(".gui-transcript");
	const content = body.querySelector<HTMLElement>(".tr-root");
	if (scroller === null || content === null) return [];
	// Coverage is judged against the CONTENT BOX of the scrolling column, not
	// the scroller's border box: `.tr-root` carries `padding: 12px 16px 24px`,
	// so an empty band at the very bottom is the column's own padding, not a
	// missing row. Measuring the border box counted it as a 31px gap.
	const style = getComputedStyle(content);
	const padTop = Number.parseFloat(style.paddingTop) || 0;
	const padBottom = Number.parseFloat(style.paddingBottom) || 0;
	const paneOf = (): { top: number; bottom: number } => {
		const box = content.getBoundingClientRect();
		const pane = scroller.getBoundingClientRect();
		return {
			top: Math.max(box.top + padTop, pane.top),
			bottom: Math.min(box.bottom - padBottom, pane.bottom),
		};
	};
	/** Largest band of the visible content box that no mounted row covers. */
	const gapOf = (): { gap: number; rows: number } => {
		const pane = paneOf();
		const boxes = [...body.querySelectorAll<HTMLElement>(".tr-vrow")]
			.map(row => row.getBoundingClientRect())
			.filter(box => box.height > 0 && box.bottom > pane.top && box.top < pane.bottom)
			.sort((a, b) => a.top - b.top);
		let cursor = pane.top;
		let worst = 0;
		for (const box of boxes) {
			const top = Math.max(box.top, pane.top);
			if (top > cursor) worst = Math.max(worst, Math.min(top, pane.bottom) - cursor);
			cursor = Math.max(cursor, Math.min(box.bottom, pane.bottom));
		}
		if (cursor < pane.bottom) worst = Math.max(worst, pane.bottom - cursor);
		return { gap: Math.round(worst), rows: boxes.length };
	};
	scroller.scrollTop = scroller.scrollHeight;
	scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -stepPx, bubbles: true }));
	// Let the tail's `follow` release and the first window settle.
	await sleep(400);
	const out: Frame[] = [];
	for (let i = 0; i < frames; i++) {
		// Present the state this frame will paint, then advance for the next one.
		// Reading after the advance would describe React's pending work instead.
		const frame = await new Promise<Frame>(resolve => {
			requestAnimationFrame(() => {
				const shown = gapOf();
				scroller.scrollTop -= stepPx;
				scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -stepPx, bubbles: true }));
				resolve(shown);
			});
		});
		out.push(frame);
	}
	return out;
}

function summarize(frames: Frame[]): Record<string, number> {
	const gaps = frames.map(frame => frame.gap);
	const sorted = [...gaps].sort((a, b) => a - b);
	const pick = (q: number): number => Math.round(sorted[Math.floor(sorted.length * q)] ?? 0);
	return {
		frames: frames.length,
		gapFrames: gaps.filter(gap => gap > 8).length,
		medianGapPx: pick(0.5),
		p90GapPx: pick(0.9),
		worstGapPx: Math.round(Math.max(...gaps, 0)),
		minRowsMounted: Math.min(...frames.map(frame => frame.rows)),
		maxRowsMounted: Math.max(...frames.map(frame => frame.rows)),
	};
}

const scenarios = {
	"scroll-slow": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(longSession(40)), root);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const frames = await walkUp(body, 120, 70);
			await sleep(300);
			return { elements: {}, ...summarize(frames) };
		},
		expect: {
			// A band taller than a line of text is the blank the reader reports.
			worstGapPx: { max: 8 },
		},
	},

	"scroll-fling": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(longSession(40)), root);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const frames = await walkUp(body, 600, 40);
			await sleep(300);
			return { elements: {}, ...summarize(frames) };
		},
		expect: {
			worstGapPx: { max: 8 },
		},
	},

	/** Control: the same measurement with the scroller held still. If this shows
	 *  a gap, the gap is the layout's, not the scroll's. */
	"scroll-static": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(longSession(40)), root);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const frames = await walkUp(body, 0, 40);
			await sleep(300);
			return { elements: {}, ...summarize(frames) };
		},
		expect: {
			worstGapPx: { max: 8 },
		},
	},

	/** Settled state must always be complete — this is the control: if even a
	 *  settled frame has a gap, the gap is not a scroll-timing artifact. */
	"scroll-settled": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(longSession(40)), root);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			const frames = await walkUp(body, 120, 12);
			// Stop moving and let measurement settle, then measure one frame.
			await sleep(600);
			const last = frames.at(-1) ?? { gap: -1, rows: -1 };
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			let settledGap = -1;
			if (scroller !== null) {
				const pane = scroller.getBoundingClientRect();
				const boxes = [...body.querySelectorAll<HTMLElement>(".tr-vrow")]
					.map(row => row.getBoundingClientRect())
					.filter(box => box.height > 0 && box.bottom > pane.top && box.top < pane.bottom)
					.sort((a, b) => a.top - b.top);
				let cursor = pane.top;
				let worst = 0;
				for (const box of boxes) {
					const top = Math.max(box.top, pane.top);
					if (top > cursor) worst = Math.max(worst, Math.min(top, pane.bottom) - cursor);
					cursor = Math.max(cursor, Math.min(box.bottom, pane.bottom));
				}
				if (cursor < pane.bottom) worst = Math.max(worst, pane.bottom - cursor);
				settledGap = Math.round(worst);
			}
			return { elements: {}, duringScrollGapPx: last.gap, settledGapPx: settledGap };
		},
		expect: {
			settledGapPx: { max: 8 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
