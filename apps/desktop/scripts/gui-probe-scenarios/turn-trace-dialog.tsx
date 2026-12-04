/**
 * The turn trace as a centred dialog over a still-visible transcript.
 *
 * The bug this pins: the trace opened inside the shared 600×420 settings box,
 * which clipped a 590px trace with no scroll, on an opaque full-window
 * backdrop — so a short card floated in a large empty window instead of a
 * proper turn-trace dialog over the chat. The scenario mounts the real
 * `DialogFrame` + real trace over a transcript tail and measures that the
 * card is centred, scrolls when its content is tall, and never clips.
 */
import { TurnTracePanel } from "@musepi/client-core/src/components/transcript/TurnTracePanel";
import type { TurnTrace } from "@musepi/client-core/src/components/transcript/turn-trace";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, sleep } from "../gui-probe-helpers";
import { DialogFrame } from "../../src/components/DialogFrame";

const trace: TurnTrace = {
	startedAt: 0,
	endedAt: 16 * 60_000,
	live: true,
	steps: [
		{ id: "m1", kind: "model", label: "group/deepseek-v4.1-flash", startedAt: 1_000, durationMs: 5_100, status: "ok", offsetPct: 0, widthPct: 1, tokens: { input: 61_000, output: 643, cached: 0 }, cost: 0.04 },
		{ id: "c1", kind: "tool", label: "read", detail: "D:/Projects", startedAt: 7_000, durationMs: 52, status: "ok", offsetPct: 1, widthPct: 1 },
		{ id: "c2", kind: "tool", label: "bash", detail: "ls /d/Projects/*/skills/kimix-website", startedAt: 9_000, durationMs: 87_000, status: "ok", offsetPct: 1, widthPct: 9 },
		{ id: "m2", kind: "model", label: "group/deepseek-v4.1-flash", startedAt: 100_000, durationMs: 4_000, status: "ok", offsetPct: 10, widthPct: 1, tokens: { input: 8_200, output: 787, cached: 0 } },
		{ id: "c3", kind: "tool", label: "bash", detail: 'cd "C:/Users/universe/.kimi-code"', startedAt: 110_000, durationMs: 284, status: "error", offsetPct: 11, widthPct: 1 },
		// The call the turn is waiting on right now.
		{ id: "c4", kind: "tool", label: "bash", detail: "bun test", startedAt: 700_000, durationMs: 260_000, status: "ok", running: true, offsetPct: 72, widthPct: 27 },
	],
	totals: {
		modelMs: 791_000,
		toolMs: 188_000,
		timedSteps: 6,
		untimedSteps: 0,
		failed: 1,
		input: 111_000,
		output: 158_000,
		cached: 0,
		cost: 0.12,
	},
};

export default {
	"turn-trace-dialog": {
		// The backdrop is fixed; capture what is painted.
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 1180, minHeight: 780, background: "var(--color-bg)", padding: 24 }}>
					{/* The chat the dialog sits over. */}
					<div className="gui-transcript">
						<div className="tr-root">
							<div className="tr-row tr-row--user">
								<div className="tr-body">
									<div className="tr-prose">帮我把这个网站发布出去。</div>
								</div>
								<div className="tr-gutter" />
							</div>
						</div>
					</div>
					<DialogFrame open onClose={() => {}} label="本轮轨迹" className="gui-dialog--turn-trace">
						<div className="gui-turn-trace-body">
							<TurnTracePanel trace={trace} />
						</div>
					</DialogFrame>
				</div>,
				root,
			);
			await sleep(360);
		},
		async measure(body) {
			const dialog = body.querySelector<HTMLElement>(".gui-dialog--turn-trace");
			const scroller = body.querySelector<HTMLElement>(".gui-turn-trace-body");
			const traceEl = body.querySelector<HTMLElement>(".tr-trace");
			const backdrop = body.querySelector<HTMLElement>(".gui-dialog-backdrop");
			const dialogBox = readBox(dialog);
			const scrollerBox = readBox(scroller);
			const styles = dialog ? getComputedStyle(dialog) : null;
			return {
				elements: { dialog: dialogBox, scroller: scrollerBox, trace: readBox(traceEl) },
				viewport: { w: window.innerWidth, h: window.innerHeight },
				dialogWidth: styles?.width ?? "",
				dialogHeight: dialogBox?.h ?? 0,
				scrollerOverflow: scroller ? getComputedStyle(scroller).overflowY : "",
				// Content taller than the box must scroll inside it, not be clipped
				// by the dialog: this is the difference between the two bugs.
				contentScrolls: scroller ? scroller.scrollHeight > scroller.clientHeight : false,
				traceClipped: scroller && traceEl ? traceEl.scrollHeight > scroller.clientHeight + 1 : null,
				backdropBackdropFilter: backdrop ? getComputedStyle(backdrop).backdropFilter : "",
				centered: dialogBox ? Math.abs(dialogBox.left + dialogBox.w / 2 - window.innerWidth / 2) < 2 : false,
				// Flattened scalars: the expectation checker only applies a
				// `{min,max}` bound to a top-level number, never inside `elements`.
				dialogW: dialogBox?.w ?? 0,
				scrollerH: scrollerBox?.h ?? 0,
			};
		},
		expect: {
			dialogW: { min: 560, max: 640 },
			scrollerH: { min: 120 },
			scrollerOverflow: "auto",
			centered: true,
			traceClipped: false,
		},
	},
} satisfies Record<string, GuiScenario>;
