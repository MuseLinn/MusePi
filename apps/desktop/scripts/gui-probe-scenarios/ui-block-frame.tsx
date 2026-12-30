/**
 * The ui fence root frame in both transcript morphologies: bubble (assistant
 * prose capped in its own bubble) and flat (no surface). The .tr-ui root
 * must carry the border/radius/inset surface in both, a direct Card must
 * lose its own frame, and a card nested inside that card must keep it.
 *
 * The interactive variants put one control at the very bottom of its block
 * (slider at its endpoint, the last tab page open, a native date input and a
 * focused text input, the steps connector, the final button) and measure
 * every target's box against its root: the root's overflow clipping must
 * not cut any of them. There is no custom select/dropdown renderer in the
 * block language — date/time popups are native UA surfaces outside CSS
 * overflow — so the native date input stands in for that family.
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

function transcript(layout: "bubble" | "flat", sources: string[] = [SOURCE]) {
	return (
		<div className="gui-transcript" style={{ width: "100%", padding: "12px 20px" }}>
			<div className="tr-root" data-message-layout={layout} style={{ ["--message-w" as string]: "88" }}>
				<div className="tr-row tr-row--assistant">
					<div className="tr-gutter" />
					<div className="tr-body">
						<div className="tr-prose">
							<p>结论如下：</p>
							{sources.map(source => (
								<div
									key={source.slice(0, 24)}
									dangerouslySetInnerHTML={{ __html: renderUiBlockFence(source) }}
								/>
							))}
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

/** Each block ends with the control under test at its bottom edge. */
const INTERACTIVE_SOURCES = [
	'root = Stack([Text("滑动到端点："), Slider("budget", 0, 100, "预算上限", 5, 100, "元")])',
	'root = Stack([Tabs([Tab("概览", [Text("第一页。")]), Tab("末页", [Text("最后一页贴底内容。"), Text("再补一行贴底。")])])])',
	'root = Stack([Text("日期与文本："), DateInput("when", "日期", true, "2026-12-31T23:59"), Input("memo", "备注", "写点什么")])',
	'root = Stack([Steps([{title: "构建", status: "done"}, {title: "灰度", status: "current"}, {title: "上线", status: "todo"}])])',
	'root = Stack([Choice("theme", ["浅色", "深色"], "主题"), Button("确认发布", "primary")])',
];

const INTERACTIVE_TARGETS = [
	".tr-ui-range",
	'.tr-ui-tab-panel[data-ui-tab-page="末页"]',
	".tr-ui-input[data-ui-kind='input']",
	".tr-ui-steps",
	".tr-ui-button",
];

/** "in" when the target box sits inside the root box, else the overflow in px. */
function insideRoot(rootEl: Element | null, target: Element | null): string {
	if (!rootEl || !target) return "missing";
	const r = rootEl.getBoundingClientRect();
	const t = target.getBoundingClientRect();
	const over = Math.max(r.top - t.top, t.bottom - r.bottom, r.left - t.left, t.right - r.right);
	return over <= 0.5 ? "in" : `out:${over.toFixed(1)}`;
}

function interactiveScenario(layout: "bubble" | "flat") {
	return {
		capture: ".tr-prose",
		async render(root: HTMLElement) {
			await mount(transcript(layout, INTERACTIVE_SOURCES), root);
			// Tab switching is host delegation in the real app; apply the open
			// state directly so the last page is the visible bottom content.
			const lastPanel = root.querySelector('.tr-ui-tab-panel[data-ui-tab-page="末页"]');
			const firstPanel = root.querySelector('.tr-ui-tab-panel[data-open="true"]');
			lastPanel?.removeAttribute("hidden");
			lastPanel?.setAttribute("data-open", "true");
			if (firstPanel && firstPanel !== lastPanel) {
				firstPanel.setAttribute("hidden", "");
				firstPanel.setAttribute("data-open", "false");
			}
			// Focus the bottom text input: its focus styling must not spill out.
			(root.querySelector(".tr-ui-input[data-ui-kind='input']") as HTMLElement | null)?.focus();
			await sleep(300);
		},
		async measure(body: ParentNode) {
			const roots = [...body.querySelectorAll(".tr-ui")];
			const prose = body.querySelector(".tr-prose");
			const proseRect = prose?.getBoundingClientRect();
			const firstRootRect = roots[0]?.getBoundingClientRect();
			const field = (index: number, selector: string) =>
				insideRoot(roots[index] ?? null, roots[index]?.querySelector(selector) ?? null);
			return {
				elements: { frame: readElement((roots[0] as HTMLElement | undefined) ?? null) },
				rootCount: roots.length,
				sliderIn: field(0, ".tr-ui-range"),
				tabsIn: field(1, INTERACTIVE_TARGETS[1] as string),
				dateIn: field(2, "input[type='datetime-local']"),
				inputIn: field(2, ".tr-ui-input[data-ui-kind='input']"),
				stepsIn: field(3, ".tr-ui-steps"),
				buttonIn: field(4, ".tr-ui-button"),
				// The root must sit inside the prose box horizontally: in the
				// bubble morphology it is narrower by the bubble's own padding,
				// in flat it is flush — either way it must never stick out.
				widthFit:
					proseRect && firstRootRect
						? firstRootRect.left >= proseRect.left - 0.5 && firstRootRect.right <= proseRect.right + 0.5
							? "fit"
							: `out:left=${(proseRect.left - firstRootRect.left).toFixed(1)} right=${(firstRootRect.right - proseRect.right).toFixed(1)}`
						: "missing",
			};
		},
		expect: {
			rootCount: 5,
			sliderIn: "in",
			tabsIn: "in",
			dateIn: "in",
			inputIn: "in",
			stepsIn: "in",
			buttonIn: "in",
			widthFit: "fit",
		},
	};
}

export default {
	"ui-block-frame-bubble": scenario("bubble"),
	"ui-block-frame-flat": scenario("flat"),
	"ui-block-frame-interactive-bubble": interactiveScenario("bubble"),
	"ui-block-frame-interactive-flat": interactiveScenario("flat"),
} satisfies Record<string, GuiScenario>;
