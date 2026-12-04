/**
 * Does a fast scroll leave the pane uncovered (*blank*) — not at the tail, in
 * the middle of history?
 *
 * The earlier `transcript-scroll-gap` probe walked the pane in fixed steps and
 * read coverage at each painted frame, which misses the case the reader
 * reports: a FLING whose landing position has never been measured. The window
 * is computed from `itemSizeCache` plus per-kind estimates; while estimates are
 * still in play the virtualizer can place rows outside the pane the scroller
 * just landed on, and the space between them is background.
 *
 * This probe therefore measures per frame:
 *   - coverage of the SCROLLER's content box, and
 *   - whether the topmost mounted row is where the scroll offset says it is.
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

/** Rows whose heights are far from any per-kind estimate — the condition that
 *  keeps the estimate in play across the whole scroll. */
function session(rounds: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < rounds; r++) {
		out.push(userEntry(`第 ${r} 轮：检查折叠逻辑`));
		for (let i = 0; i < 3; i++) {
			out.push(callEntry(`r${r}c${i}`, "read"));
			const lines = 1 + ((r * 17 + i * 23) % 26);
			out.push(
				resultEntry(`r${r}c${i}`, "read", Array.from({ length: lines }, (_, k) => `line ${k}`).join("\n")),
			);
		}
		out.push(textEntry(r % 5 === 0 ? "较长的回答。".repeat(30) : "改好了。"));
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
				sessionKey="probe-fling-gap"
			/>
		</div>
	);
}

interface Frame {
	/** Largest uncovered band of the pane's content box, px. */
	gap: number;
	/** Rows mounted. */
	rows: number;
	/** Where the topmost mounted row sits relative to the pane top, px. */
	topRowOffset: number;
}

/** Jump the scroller and sample coverage once the scroll has landed. */
async function jumpAndSample(scroller: HTMLElement, content: HTMLElement, fraction: number): Promise<Frame[]> {
	const style = getComputedStyle(content);
	const padTop = Number.parseFloat(style.paddingTop) || 0;
	const padBottom = Number.parseFloat(style.paddingBottom) || 0;
	const frames: Frame[] = [];
	// A fling: one large offset change with no intermediate frames, which is what
	// a trackpad flick produces after the browser coalesces it.
	scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) * fraction);
	scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
	for (let i = 0; i < 8; i++) {
		const frame = await new Promise<Frame>(resolve =>
			requestAnimationFrame(() => {
				const pane = scroller.getBoundingClientRect();
				const box = content.getBoundingClientRect();
				const top = Math.max(box.top + padTop, pane.top);
				const bottom = Math.min(box.bottom - padBottom, pane.bottom);
				const rows = [...content.querySelectorAll<HTMLElement>(".tr-vrow")]
					.map(row => row.getBoundingClientRect())
					.filter(b => b.height > 0 && b.bottom > top && b.top < bottom)
					.sort((a, b) => a.top - b.top);
				let cursor = top;
				let worst = 0;
				for (const b of rows) {
					const rowTop = Math.max(b.top, top);
					if (rowTop > cursor) worst = Math.max(worst, Math.min(rowTop, bottom) - cursor);
					cursor = Math.max(cursor, Math.min(b.bottom, bottom));
				}
				if (cursor < bottom) worst = Math.max(worst, bottom - cursor);
				// Coverage can look complete while the whole window sits BELOW the
				// pane (nothing mounted where the reader landed): the topmost row's
				// offset exposes that.
				const topRowOffset = rows[0] === undefined ? Number.NaN : Math.round(rows[0].top - top);
				resolve({ gap: Math.round(worst), rows: rows.length, topRowOffset });
			}),
		);
		frames.push(frame);
	}
	return frames;
}

const scenarios = {
	"fling-coverage": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(session(45)), root);
			await sleep(600);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			const content = body.querySelector<HTMLElement>(".tr-root");
			if (scroller === null || content === null) return { elements: {}, found: false };
			const jumps: Record<string, Frame[]> = {};
			// A continuous fling: many large steps with a frame between each, which is
			// what a trackpad flick or a scrollbar drag produces.
			const fling: Frame[] = [];
			scroller.scrollTop = scroller.scrollHeight;
			scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
			await sleep(300);
			for (let i = 0; i < 60; i++) {
				const sampled = await new Promise<Frame>(resolve =>
					requestAnimationFrame(() => {
						const pane = scroller.getBoundingClientRect();
						const box = content.getBoundingClientRect();
						const style = getComputedStyle(content);
						const padTop = Number.parseFloat(style.paddingTop) || 0;
						const padBottom = Number.parseFloat(style.paddingBottom) || 0;
						const top = Math.max(box.top + padTop, pane.top);
						const bottom = Math.min(box.bottom - padBottom, pane.bottom);
						const rows = [...content.querySelectorAll<HTMLElement>(".tr-vrow")]
							.map(row => row.getBoundingClientRect())
							.filter(b => b.height > 0 && b.bottom > top && b.top < bottom)
							.sort((a, b) => a.top - b.top);
						let cursor = top;
						let worst = 0;
						for (const b of rows) {
							const rowTop = Math.max(b.top, top);
							if (rowTop > cursor) worst = Math.max(worst, Math.min(rowTop, bottom) - cursor);
							cursor = Math.max(cursor, Math.min(b.bottom, bottom));
						}
						if (cursor < bottom) worst = Math.max(worst, bottom - cursor);
						scroller.scrollTop -= 260;
						scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -260, bubbles: true }));
						resolve({
							gap: Math.round(worst),
							rows: rows.length,
							topRowOffset: rows[0] === undefined ? Number.NaN : Math.round(rows[0].top - top),
						});
					}),
				);
				fling.push(sampled);
			}
			jumps.fling = fling;
			for (const [label, fraction] of [
				["to-0.9", 0.9],
				["to-0.6", 0.6],
				["to-0.3", 0.3],
				["to-0.05", 0.05],
			] as const) {
				jumps[label] = await jumpAndSample(scroller, content, fraction);
				await sleep(250);
			}
			const all = Object.values(jumps).flat();
			return {
				elements: {},
				found: true,
				// First frame after each jump is the one the reader sees land.
				gapOnLanding: Object.fromEntries(Object.entries(jumps).map(([k, v]) => [k, v[0]?.gap ?? -1])),
				worstGap: Math.max(...all.map(f => f.gap)),
				framesWithGap: all.filter(f => f.gap > 8).length,
				totalFrames: all.length,
				minRowsMounted: Math.min(...all.map(f => f.rows)),
			};
		},
		expect: {
			found: true,
			// The pane must be covered on the frame the reader lands on.
			worstGap: { max: 8 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
