/**
 * The ui fence root frame in both transcript morphologies: bubble (assistant
 * prose capped in its own bubble) and flat (no surface). The .tr-ui root
 * must carry the border/radius/inset surface in both, a direct Card must
 * lose its own frame, and a card nested inside that card must keep it.
 */
import { renderUiBlockFence } from "@musepi/client-core/src/ui-blocks/render";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const SOURCE = `root = Stack([
	Card("部署窗口", [Text("今晚发布，连同影子写一起上线。"), Stat("延迟", 42)]),
	Code("fn main() {}", "rust", "main.rs"),
	Table(["项目", "成本"], [["影子写", 120], ["双读", 80]]),
	Card("外层", [Card("内层", [Text("嵌套卡保留自己的框。")])]),
])`;

function transcript(layout: "bubble" | "flat") {
	return (
		<div className="gui-transcript" style={{ width: "100%", padding: "12px 20px" }}>
			<div className="tr-root" data-message-layout={layout} style={{ ["--message-w" as string]: "88" }}>
				<div className="tr-row tr-row--assistant">
					<div className="tr-gutter" />
					<div className="tr-body">
						<div className="tr-prose">
							<p>结论如下：</p>
							<div dangerouslySetInnerHTML={{ __html: renderUiBlockFence(SOURCE) }} />
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

function bordersOf(el: Element | null): string {
	if (!el) return "missing";
	const s = getComputedStyle(el);
	return `${s.borderTopWidth} ${s.borderTopStyle} radius=${s.borderTopLeftRadius}`;
}

function scenario(layout: "bubble" | "flat") {
	return {
		capture: ".tr-ui",
		async render(root: HTMLElement) {
			await mount(transcript(layout), root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			const frame = body.querySelector(".tr-ui");
			const directCard = body.querySelector(".tr-ui-stack > .tr-ui-card");
			const cards = body.querySelectorAll(".tr-ui-card");
			const nested = cards[2] ?? null;
			const frameStyle = frame ? getComputedStyle(frame) : null;
			return {
				elements: { frame: readElement(frame as HTMLElement | null) },
				rootBorder: bordersOf(frame),
				rootBackground: frameStyle?.backgroundColor ?? "",
				directCardBorder: bordersOf(directCard),
				nestedCardBorder: bordersOf(nested),
				cardCount: cards.length,
			};
		},
		expect: {
			rootBorder: "1px solid radius=8px",
			directCardBorder: "0px none radius=0px",
			nestedCardBorder: "1px solid radius=8px",
			cardCount: 3,
		},
	};
}

export default {
	"ui-block-frame-bubble": scenario("bubble"),
	"ui-block-frame-flat": scenario("flat"),
} satisfies Record<string, GuiScenario>;
