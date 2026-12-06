/**
 * A long thought is a bounded inline scroller, not an expanding block.
 *
 * Two shapes this pins, both reported from real sessions:
 *   - an unbounded body pushed the answer it belonged to far below the fold, so
 *     reading the response meant scrolling past a wall of reasoning;
 *   - the old 展开全部 button only reached the same page-tall block one click
 *     later, and that click was the reader's only way in.
 *
 * The markup below is the block's real structure with the real classes, so the
 * real stylesheet decides the outcome. What is asserted is the COMPUTED result:
 * a `max-height` that never applies (wrong element, overridden by the fold
 * track) looks exactly like a working one in a screenshot.
 */
import { mount } from "../gui-probe-helpers";

const LONG = Array.from(
	{ length: 200 },
	(_, i) =>
		`第 ${i + 1} 步：先把接口的返回形状确认清楚，再看缓存命中率是否会因为分页而变化。这里继续补一句让它足够长，模拟真实的长推理。`,
).join(" ");
const SHORT = "先读一遍接口定义，然后开始实现。";

/** The block as ThinkingBlock renders an OPEN fold: head + scroll box + body. */
const frame = (text: string) => (
	<div className="gui-transcript" style={{ width: 560, padding: "12px 20px" }}>
		<div className="tr-root" data-message-layout="bubble" style={{ ["--message-w" as string]: "78" }}>
			<div className="tr-row tr-row--assistant">
				<div className="tr-gutter" />
				<div className="tr-body">
					<div className="tr-think">
						<button type="button" className="tr-think-head">
							<span className="tr-round-fold-icon" aria-hidden />
							<span className="tr-think-label tr-think-label--settled">思考过程 · 4.2s</span>
						</button>
						<div className="tr-think-scroll">
							<div className="tr-think-body">
								<div className="tr-think-sentence">
									<div className="tr-md">
										<p style={{ whiteSpace: "pre-wrap" }}>{text}</p>
									</div>
								</div>
							</div>
						</div>
					</div>
					<div className="tr-prose">答复正文在这里，必须留在视野内。</div>
				</div>
			</div>
		</div>
	</div>
);

async function measureCap(root: HTMLElement) {
	const scroller = root.querySelector<HTMLElement>(".tr-think-scroll");
	const body = root.querySelector<HTMLElement>(".tr-think-body");
	if (!scroller || !body) return { present: false };
	const cs = getComputedStyle(scroller);
	return {
		present: true,
		scrollerH: Math.round(scroller.getBoundingClientRect().height),
		bodyH: Math.round(body.getBoundingClientRect().height),
		isCapped: scroller.scrollHeight > scroller.clientHeight + 4,
		overflowsY: cs.overflowY === "auto",
		axisDeclared: cs.overflowX === "hidden" || cs.overflowX === "clip",
		scrollbarHidden: cs.scrollbarWidth === "none",
		hasExpandButton: root.querySelector(".tr-think-more") !== null,
	};
}

export default {
	"transcript-think-capped": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(frame(LONG), root);
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body: ParentNode) {
			return await measureCap(body as HTMLElement);
		},
		expect: {
			present: true,
			isCapped: true,
			overflowsY: true,
			axisDeclared: true,
			scrollbarHidden: true,
			hasExpandButton: false,
		},
	},
	// A SHORT thought must not become a scrollbox: a two-line reason with a
	// scrollbar reads as broken chrome.
	"transcript-think-short": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(frame(SHORT), root);
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body: ParentNode) {
			return await measureCap(body as HTMLElement);
		},
		expect: {
			present: true,
			isCapped: false,
			hasExpandButton: false,
		},
	},
};
