/**
 * Scrolling the real transcript, captured mid-scroll.
 *
 * The coverage counter in `transcript-virt-cost` says a window-mounted transcript
 * has ~23 frames with an 8px+ gap, while its own diagnostics report the entire
 * 240-row transcript mounted and the pane 520px tall. Those cannot both describe
 * the same render, so the number has to be settled by looking rather than by
 * trusting either.
 *
 * This scrolls the transcript and captures the middle of the scroll — the moment
 * the complaint is about ("it goes blank and then comes back"). A captured frame
 * shows what a reader would see.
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

/** A long conversation with real height variety: one-line replies and long ones. */
function mixedSession(rounds: number): SessionEntry[] {
	const out: SessionEntry[] = [];
	for (let r = 0; r < rounds; r++) {
		const ts = nt();
		out.push({
			type: "message",
			id: `u-${ts}`,
			parentId: null,
			timestamp: ni(),
			message: { role: "user", content: `第 ${r} 轮：检查这块界面的滚动是否连续。`, timestamp: ts },
		});
		for (let i = 0; i < 2; i++) {
			const ats = nt();
			out.push({
				type: "message",
				id: `a-${ats}`,
				parentId: null,
				timestamp: ni(),
				message: {
					role: "assistant",
					content: [
						{
							type: "text",
							text:
								i === 0
									? `简短回复 ${r}。`
									: `较长的回复 ${r}：${"这一行用来撑高行高，模拟真实会话里的长回答。".repeat(8)}`,
						},
					],
					api: "openai-responses",
					provider: "openai",
					model: "test",
					usage: usage(),
					stopReason: "stop",
					timestamp: ats,
				},
			});
		}
	}
	return out;
}

const scenarios = {
	"transcript-scroll-frame": {
		capture: "body",
		async render(root: HTMLElement) {
			const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
			const entries = mixedSession(140);
			await mount(
				(
					<div className="gui-transcript" style={{ width: "100%", maxWidth: 900, height: 520, overflow: "auto", padding: "12px 20px" }}>
						<Transcript
							entries={entries as never}
							stream={null}
							streamDone
							activeTools={new Map()}
							working={false}
							defaultRoundFoldExpanded
							sessionKey="probe-scroll-frame"
						/>
					</div>
				) as never,
				root,
			);
			await sleep(400);
			// Land the capture mid-scroll, which is the state the complaint describes.
			const scroller = root.querySelector<HTMLElement>(".gui-transcript");
			if (scroller !== null) {
				scroller.scrollTop = scroller.scrollHeight * 0.45;
				await sleep(120);
			}
		},
		async measure(body: ParentNode) {
			const scroller = body.querySelector<HTMLElement>(".gui-transcript");
			if (scroller === null) return { found: false };
			const pane = scroller.getBoundingClientRect();
			const rows = [...body.querySelectorAll<HTMLElement>(".tr-vrow")].map(r => {
				const box = r.getBoundingClientRect();
				return { index: Number(r.dataset.rowIndex), top: box.top - pane.top, bottom: box.bottom - pane.top };
			});
			const visible = rows.filter(r => r.bottom > 0 && r.top < pane.height).sort((a, b) => a.top - b.top);
			// Measure the pane as a reader sees it: contiguous covered bands.
			let cursor = 0;
			let worstGap = 0;
			for (const row of visible) {
				if (row.top > cursor) worstGap = Math.max(worstGap, row.top - cursor);
				cursor = Math.max(cursor, row.bottom);
			}
			if (cursor < pane.height) worstGap = Math.max(worstGap, pane.height - cursor);
			return {
				found: true,
				paneHeight: Math.round(pane.height),
				mountedRows: rows.length,
				visibleRows: visible.length,
				worstGapPx: Math.round(worstGap),
				// Nothing mounted above the pane's top edge that would leave the first
				// visible row short: a window that starts below the pane shows bare space.
				firstRowCoversTop: visible.length > 0 ? visible[0]!.top <= 1 : false,
			};
		},
		expect: {
			found: true,
			// The pane is fully covered by real rows at this scroll position.
			worstGapPx: 0,
			firstRowCoversTop: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
