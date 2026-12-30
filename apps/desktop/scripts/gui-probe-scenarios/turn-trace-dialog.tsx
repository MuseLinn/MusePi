import type { TraceStep, TurnTrace } from "@musepi/client-core/src/components/transcript/turn-trace";
/**
 * W466: the turn trace as a formal dialog over the conversation.
 *
 * Desktop (`--width 1180 --height 780`) and phone (`--width 390 --height 760`,
 * separate out dirs). Two scenarios:
 *  - `turn-trace-dialog`: the short live trace (fits, scrolls if needed).
 *  - `turn-trace-long`: many rounds; rendered mid-scroll so both the top and
 *    bottom mask feathers + data-top/bottom-scroll are visible and measured.
 *
 * DialogFrame supplies the glass shell/focus/Escape; TurnTracePanel supplies a
 * header with title + close, the six-cell statistics strip, and one bounded
 * inner scroller with the shared scroll-shadow mask. Content is never clipped
 * by the dialog box.
 */
import { TurnTracePanel } from "@musepi/client-core/src/components/transcript/TurnTracePanel";
import { DialogFrame } from "@musepi/client-ui-primitives";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, sleep } from "../gui-probe-helpers";

const trace: TurnTrace = {
	startedAt: 0,
	endedAt: 16 * 60_000,
	live: true,
	steps: [
		{
			id: "m1",
			kind: "model",
			label: "group/deepseek-v4.1-flash",
			startedAt: 1_000,
			durationMs: 5_100,
			status: "ok",
			offsetPct: 0,
			widthPct: 1,
			tokens: { input: 61_000, output: 643, cached: 0 },
			cost: 0.04,
		},
		{
			id: "c1",
			kind: "tool",
			label: "read",
			detail: "D:/Projects",
			startedAt: 7_000,
			durationMs: 52,
			status: "ok",
			offsetPct: 1,
			widthPct: 1,
		},
		{
			id: "c2",
			kind: "tool",
			label: "bash",
			detail: "ls /d/Projects/*/skills/kimix-website",
			startedAt: 9_000,
			durationMs: 87_000,
			status: "ok",
			offsetPct: 1,
			widthPct: 9,
		},
		{
			id: "m2",
			kind: "model",
			label: "group/deepseek-v4.1-flash",
			startedAt: 100_000,
			durationMs: 4_000,
			status: "ok",
			offsetPct: 10,
			widthPct: 1,
			tokens: { input: 8_200, output: 787, cached: 0 },
		},
		{
			id: "c3",
			kind: "tool",
			label: "bash",
			detail: 'cd "C:/Users/universe/.kimi-code"',
			startedAt: 110_000,
			durationMs: 284,
			status: "error",
			offsetPct: 11,
			widthPct: 1,
		},
		// The call the turn is waiting on right now.
		{
			id: "c4",
			kind: "tool",
			label: "bash",
			detail: "bun test",
			startedAt: 700_000,
			durationMs: 260_000,
			status: "ok",
			running: true,
			offsetPct: 72,
			widthPct: 27,
		},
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

function longTrace(): TurnTrace {
	const steps: TraceStep[] = [];
	for (let i = 0; i < 28; i++) {
		steps.push({
			id: `lm${i}`,
			kind: "model",
			label: `group/deepseek-v4.1-flash`,
			startedAt: i * 20_000,
			durationMs: 2_000 + (i % 5) * 1_100,
			status: "ok",
			offsetPct: i,
			widthPct: 1,
			tokens: { input: 12_000 + i * 300, output: 600 + i * 20, cached: 1_000 },
			cost: 0.01,
		});
		steps.push({
			id: `lc${i}`,
			kind: "tool",
			label: i % 3 === 0 ? "bash" : "read",
			detail:
				i % 3 === 0
					? `bun test test/some-long-suite-${i}.test.ts --filter "case ${i}"`
					: `packages/client-core/src/components/transcript/section-${i}.tsx`,
			startedAt: i * 20_000 + 4_000,
			durationMs: 8_000 + (i % 7) * 2_500,
			status: i === 11 ? "error" : "ok",
			offsetPct: i + 2,
			widthPct: 2,
		});
	}
	steps.push({
		id: "lfinal",
		kind: "model",
		label: "group/deepseek-v4.1-flash",
		startedAt: 740_000,
		durationMs: 4_200,
		status: "ok",
		offsetPct: 90,
		widthPct: 2,
		tokens: { input: 88_000, output: 1_200, cached: 0 },
		cost: 0.04,
	});
	return {
		startedAt: 0,
		endedAt: 760_000,
		steps,
		totals: {
			modelMs: 212_000,
			toolMs: 488_000,
			timedSteps: steps.length,
			untimedSteps: 0,
			failed: 1,
			input: 480_000,
			output: 24_000,
			cached: 20_000,
			cost: 0.42,
		},
	};
}

function stage(traceData: TurnTrace, onClose?: () => void) {
	return (
		<div
			className="gui-transcript"
			style={{
				position: "relative",
				width: "100%",
				minHeight: 760,
				boxSizing: "border-box",
				padding: 24,
				background: "var(--color-bg)",
			}}
		>
			<div className="tr-root">
				<div className="tr-row tr-row--user">
					<div className="tr-body">
						<div className="tr-prose">帮我把这个网站发布出去，并检查失败的测试。</div>
					</div>
					<div className="tr-gutter" />
				</div>
			</div>
			<DialogFrame open onClose={onClose ?? (() => {})} label="本轮轨迹" className="gui-dialog--turn-trace">
				<div className="gui-turn-trace-body">
					<TurnTracePanel trace={traceData} onClose={onClose} />
				</div>
			</DialogFrame>
		</div>
	);
}

function measureDialog(body: ParentNode) {
	const dialog = body.querySelector<HTMLElement>(".gui-dialog--turn-trace");
	const scroller = body.querySelector<HTMLElement>(".tr-trace-scroll");
	const traceEl = body.querySelector<HTMLElement>(".tr-trace");
	const head = body.querySelector<HTMLElement>(".tr-trace-head");
	const stats = [...body.querySelectorAll<HTMLElement>(".tr-trace-stat")];
	const close = body.querySelector<HTMLElement>(".tr-trace-close");
	const dialogBox = readBox(dialog);
	const scrollerBox = readBox(scroller);
	const styles = dialog ? getComputedStyle(dialog) : null;
	const scrollerStyle = scroller ? getComputedStyle(scroller) : null;
	return {
		elements: {
			dialog: dialogBox,
			scroller: scrollerBox,
			trace: readBox(traceEl),
			head: readBox(head),
			traceTitle: readBox(body.querySelector<HTMLElement>(".tr-trace-title-name")),
		},
		viewport: { w: window.innerWidth, h: window.innerHeight },
		dialogWidth: styles?.width ?? "",
		dialogHeight: dialogBox?.h ?? 0,
		scrollerOverflow: scrollerStyle?.overflowY ?? "",
		contentScrolls: Boolean(scroller && scroller.scrollHeight > scroller.clientHeight + 1),
		// Vertical overflow belongs to the inner scroller; the dialog body may
		// never be clipped sideways or lose reachable content.
		traceClipped: Boolean(scroller && scroller.scrollWidth > scroller.clientWidth + 1),
		scrollerFocusable: scroller?.tabIndex === 0,
		centered: dialogBox
			? Math.abs(dialogBox.left + dialogBox.w / 2 - window.innerWidth / 2) < 2 &&
				Math.abs(dialogBox.top + dialogBox.h / 2 - window.innerHeight / 2) < 2
			: false,
		dialogW: dialogBox?.w ?? 0,
		dialogH: dialogBox?.h ?? 0,
		scrollerH: scrollerBox?.h ?? 0,
		headH: head?.getBoundingClientRect().height ?? 0,
		statsCount: stats.length,
		statLabels: stats.map(stat => stat.querySelector(".tr-trace-stat-label")?.textContent?.trim() ?? ""),
		statValues: stats.map(stat => stat.querySelector(".tr-trace-stat-value")?.textContent?.trim() ?? ""),
		errorTone: body.querySelector<HTMLElement>(".tr-trace-stat--danger") !== null,
		closePresent: close !== null,
		closeBox: readBox(close),
		closeLabel: close?.getAttribute("aria-label") ?? null,
		titleText: body.querySelector(".tr-trace-title-name")?.textContent?.trim() ?? null,
		topScrollAttr: scroller?.dataset.topScroll ?? null,
		bottomScrollAttr: scroller?.dataset.bottomScroll ?? null,
		maskImage: scrollerStyle?.maskImage ?? scrollerStyle?.webkitMaskImage ?? "",
		scrollTop: scroller?.scrollTop ?? -1,
		scrollHeight: scroller?.scrollHeight ?? -1,
		clientHeight: scroller?.clientHeight ?? -1,
	};
}

export default {
	"turn-trace-dialog": {
		capture: "viewport",
		async render(root) {
			await mount(
				stage(trace, () => {}),
				root,
			);
			await sleep(380);
		},
		measure: measureDialog,
		expect: {
			// Responsive: 720px desktop, 430px at the probe's 450px phone viewport.
			dialogW: { min: 360, max: 730 },
			dialogH: { min: 480, max: 660 },
			scrollerH: { min: 300 },
			scrollerOverflow: "auto",
			scrollerFocusable: true,
			centered: true,
			statsCount: 6,
			statLabels: ["时长", "花费", "输入 / 输出", "AI 步骤", "工具调用", "错误"],
			statValues: ["16m00s", "$0.12", "111k ↓ / 158k ↑", "2", "4", "1"],
			errorTone: true,
			closePresent: true,
			titleText: "本轮轨迹",
			traceClipped: false,
		},
	},
	"turn-trace-long": {
		capture: "viewport",
		async render(root) {
			await mount(
				stage(longTrace(), () => {}),
				root,
			);
			await sleep(320);
			// DialogFrame portals to document.body, not the mount container.
			const scroller = document.querySelector<HTMLElement>(".tr-trace-scroll");
			if (scroller) {
				scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) * 0.45);
				scroller.dispatchEvent(new Event("scroll", { bubbles: false }));
			}
			await sleep(260);
		},
		measure: measureDialog,
		expect: {
			contentScrolls: true,
			scrollerOverflow: "auto",
			topScrollAttr: "true",
			bottomScrollAttr: "true",
			errorTone: true,
			statsCount: 6,
			traceClipped: false,
		},
	},
} satisfies Record<string, GuiScenario>;
