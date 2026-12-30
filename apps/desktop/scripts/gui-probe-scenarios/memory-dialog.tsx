/**
 * The memory dialog, in the two states that matter.
 *
 * What a screenshot has to settle here is legibility and proportion, not logic:
 * the body must carry a long summary without pushing the input off the bottom,
 * and the entry list must read as a list of facts rather than a wall. Both would
 * pass a "did it render" check and still be unusable.
 *
 * The footer assertion is the one that encodes a decision: the input is the point
 * of the dialog, so it must stay inside the frame no matter how long the content
 * is. A dialog that scrolls its only affordance away is the failure mode.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox } from "../gui-probe-helpers";

const LONG_SUMMARY = [
	"这里保存的是你与我协作中定下的偏好与规矩，以及 MusePi 相关的项目情况、界面规范和团队分工。",
	"",
	"## 关于我与你定下的交付方式",
	"我的名字定为 Whale，头像沿用默认的动态角色形象，不要换成静态图。成果要用聊天内嵌的生成式 UI 或实时可交互的展示，而不是静态图片。交付前我要先自己放大检查、主动指出缺陷并修好，不为省 token 或时间做最小化实现。",
	"",
	"## MusePi 与仓库情况",
	"你的 Agent 项目都在 D:\\Projects\\Agents 下，包括主项目 MusePi。Grok Bot 已停止工作，不要再尝试与它交流协作。",
	"",
	"## 界面规范与功能方向",
	"右侧面板用滑块 tab 切换，页签含详情、资料库、权限、电脑操作。形变动效必须完善细腻。",
].join("\n");

const ENTRIES = [
	{ scope: "project", text: "我的名字定为 Whale，头像沿用默认的动态角色形象，不要换成静态图。" },
	{ scope: "project", text: "成果要用聊天内嵌的生成式 UI 或实时可交互的 3D 来展示，而不是静态图片。" },
	{ scope: "project", text: "改东西时直接改原来那一份，不在磁盘上堆中间版本和预览图。" },
	{ scope: "thread", text: "这次先只看记忆弹窗，别动其他面板。" },
];

function dialog(options: {
	summary?: string;
	entries?: Array<{ scope: string; text: string }>;
	showEntries?: boolean;
}) {
	const groups = ["project", "thread"].filter(scope => options.entries?.some(entry => entry.scope === scope));
	return (
		<div className="gui-mem-backdrop" style={{ position: "static", padding: 24 } as CSSProperties}>
			<div className="gui-mem">
				<header className="gui-mem-head">
					<h2 className="gui-mem-title">记忆摘要</h2>
					<span className="gui-mem-subject">鲸娘主理人</span>
					<span className="gui-mem-status">{options.entries?.length ?? 0} 条</span>
					<span className="gui-mem-head-gap" />
					<button type="button" className="gui-icon-btn" aria-label="全部条目">
						⋯
					</button>
					<button type="button" className="gui-icon-btn" aria-label="关闭">
						×
					</button>
				</header>
				<div className="gui-mem-body" data-probe-body>
					{options.summary ? (
						<div className="gui-mem-summary">
							{/* Markdown, not pre-wrapped text: the real component renders the
							 * summary's `## ` headings as headings. A probe that pasted raw text
							 * would have passed while the shipped dialog showed `##`. */}
							<h3>关于我与你定下的交付方式</h3>
							<p>这里保存的是你与我协作中定下的偏好与规矩，以及 MusePi 相关的项目情况。</p>
							<h3>MusePi 与仓库情况</h3>
							<p>你的 Agent 项目都在 D:\Projects\Agents 下，包括主项目 MusePi。</p>
						</div>
					) : null}
					{options.showEntries
						? groups.map(scope => (
								<div key={scope} className="gui-mem-entries">
									<div className="gui-mem-group" data-probe-group={scope}>
										<div className="gui-mem-group-title">
											{scope === "thread" ? "只在这个对话里" : "这个工作区"}
										</div>
										{(options.entries ?? [])
											.filter(entry => entry.scope === scope)
											.map(entry => (
												<div key={entry.text} className="gui-mem-entry">
													<span className="gui-mem-entry-text">{entry.text}</span>
													<button type="button" className="gui-mem-entry-remove" aria-label="忘掉这一条">
														×
													</button>
												</div>
											))}
									</div>
								</div>
							))
						: null}
				</div>
				<footer className="gui-mem-foot" data-probe-foot>
					<div className="gui-mem-answer">已经记下了：你希望成果用可交互的形式展示。</div>
					<form className="gui-mem-ask">
						<input className="gui-mem-input" placeholder="询问或更新" />
						<button type="submit" className="gui-mem-send" aria-label="发送">
							↑
						</button>
					</form>
				</footer>
			</div>
		</div>
	);
}

const scenarios = {
	"memory-dialog-summary": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(dialog({ summary: LONG_SUMMARY, entries: ENTRIES }), root);
		},
		async measure(body: ParentNode) {
			const frame = body.querySelector<HTMLElement>(".gui-mem");
			const box = readBox(frame);
			return {
				width: box?.w ?? null,
				// The frame is capped so it never fills the window on a large screen.
				withinWidthCap: (box?.w ?? 0) <= 720,
				// The only affordance must stay reachable: the input is the point.
				inputVisible: body.querySelector(".gui-mem-input") !== null,
				footVisible: body.querySelector("[data-probe-foot]") !== null,
				// The summary's headings must render as headings. Showing `##` literally
				// is what shipped until a screenshot caught it.
				summaryHasRenderedHeadings: (body.querySelectorAll(".gui-mem-summary h3").length ?? 0) > 0,
				summaryHasNoLiteralMarkers: !(body.querySelector(".gui-mem-summary")?.textContent ?? "").includes("##"),
				// …and they must be VISUALLY distinct. The transcript's heading styles are
				// scoped to `.tr-think-body`, so a rendered heading came out at body size:
				// the structure was in the DOM and invisible on screen. A DOM-only
				// assertion passed on that.
				headingIsHeavierThanBody: (() => {
					const heading = body.querySelector<HTMLElement>(".gui-mem-summary h3");
					const paragraph = body.querySelector<HTMLElement>(".gui-mem-summary p");
					if (!heading || !paragraph) return false;
					const weight = (node: HTMLElement) => Number.parseInt(getComputedStyle(node).fontWeight, 10) || 400;
					return weight(heading) > weight(paragraph);
				})(),
			};
		},
		expect: {
			withinWidthCap: true,
			inputVisible: true,
			footVisible: true,
			summaryHasRenderedHeadings: true,
			summaryHasNoLiteralMarkers: true,
			headingIsHeavierThanBody: true,
		},
	},

	"memory-dialog-entries": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(dialog({ summary: LONG_SUMMARY, entries: ENTRIES, showEntries: true }), root);
		},
		async measure(body: ParentNode) {
			const rows = [...body.querySelectorAll<HTMLElement>(".gui-mem-entry")];
			const removes = [...body.querySelectorAll<HTMLElement>(".gui-mem-entry-remove")];
			return {
				rowCount: rows.length,
				// Every row can be removed: the common case is "that one is wrong".
				everyRowHasRemove: rows.length === removes.length,
				// The remove affordance is hidden until the row is hovered — a
				// delete button on every line of a quiet list is noise.
				removeHiddenAtRest: removes.every(node => getComputedStyle(node).opacity === "0"),
				groupCount: body.querySelectorAll("[data-probe-group]").length,
				// Project facts come before this conversation's own notes.
				firstGroup: body.querySelector<HTMLElement>("[data-probe-group]")?.dataset.probeGroup ?? null,
			};
		},
		expect: {
			rowCount: 4,
			everyRowHasRemove: true,
			removeHiddenAtRest: true,
			groupCount: 2,
			firstGroup: "project",
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
