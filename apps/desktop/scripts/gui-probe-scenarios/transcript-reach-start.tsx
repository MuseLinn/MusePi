/**
 * Can the reader reach the beginning of a long conversation?
 *
 * The window mounts 120 rows; the conversation has 420. Scrolling up slides the
 * window and adds older rows, and the scroll compensation keeps the view still. The
 * question this answers is whether that chain actually terminates at the first row —
 * a window that slides but never resolves the oldest row leaves the beginning of the
 * conversation unreachable, which is worse than the blank frames it replaced.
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

function conversation(rounds: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < rounds; r++) {
		const ts = nt();
		out.push({
			type: "message",
			id: `u-${ts}`,
			parentId: null,
			timestamp: ni(),
			message: {
				role: "user",
				content: `第 ${r} 轮：请检查这块界面的滚动是否连续，并确认长会话能一路读回开头。`,
				timestamp: ts,
			},
		});
		const ats = nt();
		out.push({
			type: "message",
			id: `a-${ats}`,
			parentId: null,
			timestamp: ni(),
			message: {
				role: "assistant",
				content: [{ type: "text", text: `回复 ${r}：${"内容。".repeat(6)}` }],
				model: "test",
				usage: usage(),
				stopReason: "stop",
				timestamp: ats,
			},
		});
	}
	return out;
}

const scenarios = {
	"transcript-reach-start": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
			await mount(
				(
					<div
						className="gui-transcript"
						style={{ width: "100%", maxWidth: 900, height: 520, overflow: "auto", padding: "12px 20px" }}
					>
						<Transcript
							entries={conversation(210) as never}
							stream={null}
							streamDone
							activeTools={new Map()}
							working={false}
							defaultRoundFoldExpanded
							sessionKey="probe-reach-start"
						/>
					</div>
				) as never,
				root,
			);
			await sleep(400);
			// Scroll up in steps, the way a reader does, and let the window slide each
			// time. Enough steps to cross 420 rows at a viewport per step.
			const scroller = root.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return;
			for (let i = 0; i < 120; i++) {
				scroller.scrollTop = Math.max(0, scroller.scrollTop - scroller.clientHeight);
				scroller.dispatchEvent(new Event("scroll"));
				await new Promise<void>(r => requestAnimationFrame(() => r()));
			}
			await sleep(200);
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return { found: false };
			const rows = [...body.querySelectorAll<HTMLElement>(".tr-vrow")].map(r => Number(r.dataset.rowIndex));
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
			// The pane's own vertical padding is chrome, not an uncovered gap: the first
			// row starts below it by design. Subtracting it measures only the space that
			// should have held a row and did not.
			const ownPadding = (() => {
				const style = getComputedStyle(scroller);
				return (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
			})();
			return {
				found: true,
				// After scrolling all the way up, row 0 must be mounted: that is the
				// beginning of the conversation.
				reachedRowZero: rows.includes(0),
				firstMountedRow: rows.length > 0 ? Math.min(...rows) : -1,
				mountedRows: rows.length,
				scrollTop: Math.round(scroller.scrollTop),
				// And the pane must still be covered at that position.
				worstGapPx: Math.max(0, Math.round(worst - ownPadding) - 1),
			};
		},
		expect: {
			found: true,
			reachedRowZero: true,
			firstMountedRow: 0,
			worstGapPx: 0,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
