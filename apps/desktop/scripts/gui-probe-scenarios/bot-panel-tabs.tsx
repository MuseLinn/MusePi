/**
 * The bot panel's four tabs, at the width the panel actually runs in.
 *
 * The panel is the surface where a person decides what a bot may do without
 * asking — so the two things that matter to measure are layout and reach:
 *
 * 1. Every tab's label fits its share of the strip (four Chinese labels in a
 *    0.42-fraction panel are the tight case, not the wide one).
 * 2. The permission rows are whole-row targets of a comfortable height, and
 *    exactly one of them reads as selected.
 *
 * A screenshot cannot tell "the fourth tab was dropped" from "the fourth tab
 * is off-screen"; these measurements can.
 */
import type { CSSProperties } from "react";
import { useState } from "react";
import { SegmentedTabs } from "../../src/components/SegmentedTabs";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, sleep } from "../gui-probe-helpers";
import { act } from "react";

type TabId = "details" | "library" | "permission" | "computer";

const TABS = [
	{ id: "details" as const, label: "详情" },
	{ id: "library" as const, label: "资料库", badge: 3 },
	{ id: "permission" as const, label: "权限" },
	{ id: "computer" as const, label: "电脑操作" },
];

/** A permission list as the real component lays it out (five tiers). */
const TIERS = [
	{ id: "inherit", label: "跟随全局", detail: "沿用设置里的工具审批档位。" },
	{ id: "always-ask", label: "每次问我", detail: "只放行只读操作；写文件和执行命令都要你点头。" },
	{ id: "write", label: "自动写、问执行", detail: "读写文件不用问；执行命令、跑脚本仍然问你。" },
	{ id: "review", label: "替我审", detail: "执行前先让审批模型看一遍：低风险直接跑，拿不准的再问你。" },
	{ id: "yolo", label: "全放行", detail: "任何工具都不问。只给完全信任的 Bot 用。" },
];

function Panel(): React.ReactNode {
	const [active, setActive] = useState<TabId>("permission");
	return (
		<div style={{ width: 380, background: "var(--color-background)" } as CSSProperties}>
			<div className="gui-bot-manage-tabs" style={{ margin: 0, padding: "0 12px 8px" }}>
				<SegmentedTabs tabs={TABS} active={active} onChange={setActive} ariaLabel="Bot 面板" />
			</div>
			<div className="bm-page" style={{ padding: "10px 12px" }}>
				<div className="bm-permission-list" role="radiogroup" aria-label="权限">
					{TIERS.map(tier => (
						<button
							key={tier.id}
							type="button"
							role="radio"
							aria-checked={tier.id === "review"}
							className="bm-permission-row"
							data-permission={tier.id}
							data-selected={tier.id === "review" ? "" : undefined}
						>
							<span className="bm-permission-mark" aria-hidden="true" />
							<span className="bm-permission-copy">
								<span className="bm-permission-label">{tier.label}</span>
								<span className="bm-permission-detail">{tier.detail}</span>
							</span>
						</button>
					))}
				</div>
			</div>
		</div>
	);
}

const scenarios = {
	"bot-panel-tabs": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(<Panel />, root);
			await act(async () => {
				await sleep(90);
			});
		},
		async measure(body: ParentNode) {
			const track = body.querySelector<HTMLElement>(".gui-segmented");
			const thumb = body.querySelector<HTMLElement>(".gui-segmented-thumb");
			const buttons = [...body.querySelectorAll<HTMLElement>('[role="tab"]')];
			const rows = [...body.querySelectorAll<HTMLElement>(".bm-permission-row")];
			if (!track || !thumb || buttons.length === 0) return { missing: true };
			// Does any label overflow its own tab? A truncated label is a real
			// failure here: the four names must be readable at panel width.
			const truncated = buttons.filter(button => {
				const label = button.querySelector<HTMLElement>(".gui-segmented-tab-label");
				return label ? label.scrollWidth > label.clientWidth + 1 : false;
			}).length;
			const checked = body.querySelectorAll('[role="radio"][aria-checked="true"]').length;
			const heights = rows.map(row => Math.round(row.getBoundingClientRect().height));
			return {
				tabCount: buttons.length,
				trackWidth: Math.round(track.getBoundingClientRect().width),
				// Four labels in 380px: the trough must stay inside it.
				withinParent: track.getBoundingClientRect().width <= 356,
				truncatedLabels: truncated,
				tabWidths: buttons.map(button => Math.round(button.getBoundingClientRect().width)),
				rowCount: rows.length,
				rowHeights: heights,
				// A derived scalar, because an expectation applies to one value:
				// the shortest row is the one a padding/line-height regression
				// would collapse first.
				shortestRow: heights.length > 0 ? Math.min(...heights) : 0,
				checked,
				// The badge rides inside its tab rather than widening it.
				badgeCount: body.querySelectorAll(".gui-segmented-tab-badge").length,
				thumbOnActive: (() => {
					const active = buttons.find(button => button.getAttribute("aria-selected") === "true");
					if (!active) return false;
					const a = active.getBoundingClientRect();
					const t = thumb.getBoundingClientRect();
					return Math.round(t.left - a.left) === 0 && Math.round(t.width - a.width) === 0;
				})(),
			};
		},
		expect: {
			tabCount: 4,
			// The failure this exists for: two of four Chinese labels ellipsised
			// at panel width while the longest tab had slack the others could
			// not spend. Every label must be whole.
			truncatedLabels: 0,
			withinParent: true,
			rowCount: 5,
			// Exactly one tier reads as selected — a radiogroup with two
			// checked rows is a state the daemon can never be in.
			checked: 1,
			badgeCount: 1,
			// The thumb sits on the selected tab, edge to edge.
			thumbOnActive: true,
			// A permission row is a label plus its explanation, so its height
			// follows the copy. The shortest row must still be a comfortable
			// target — a collapsed sliver is what a broken padding or
			// line-height change produces, and 44px is the floor where a row
			// stops reading as one.
			shortestRow: { min: 44 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
