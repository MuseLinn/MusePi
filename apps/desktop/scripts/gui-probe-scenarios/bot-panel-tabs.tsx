/**
 * The bot panel's four tabs use the shared `Segmented` control.
 *
 * This scenario exists because a hand-rolled copy of that control shipped here
 * once and drifted: it sized segments equally, so four Chinese labels clipped at
 * panel width while the longest tab still had slack the others could not spend.
 * The shared control measures the widest label and publishes `--seg-min` for
 * exactly that case, so the assertion is "no label truncates at the panel's own
 * width" — measured on the real component, not a replica.
 */
import { Segmented } from "@musepi/client-core";
import type { CSSProperties } from "react";
import { useState } from "react";
import { act } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, sleep } from "../gui-probe-helpers";

type TabId = "details" | "library" | "permission" | "computer";

const TABS: ReadonlyArray<{ value: TabId; label: string; title: string }> = [
	{ value: "details", label: "详情", title: "详情" },
	{ value: "library", label: "资料库", title: "资料库 · 3 个记忆文件" },
	{ value: "permission", label: "权限", title: "权限" },
	{ value: "computer", label: "电脑操作", title: "电脑操作" },
];

function Harness({ width }: { width: number }) {
	const [tab, setTab] = useState<TabId>("permission");
	return (
		<div style={{ width, background: "var(--color-background)" } as CSSProperties}>
			<div className="gui-bot-manage-tabs" style={{ margin: 0, padding: "0 12px 8px" }}>
				<Segmented<TabId>
					value={tab}
					options={TABS}
					onChange={setTab}
					ariaLabel="Bot 面板"
					className="gui-seg--wide"
				/>
			</div>
		</div>
	);
}

const scenarios = {
	"bot-panel-tabs": {
		capture: "body",
		async render(root: HTMLElement) {
			// The panel's real width at its default fraction of a 720px chat row.
			await mount(<Harness width={380} />, root);
			await act(async () => {
				await sleep(120);
			});
		},
		async measure(body: ParentNode) {
			const seg = body.querySelector<HTMLElement>(".gui-seg");
			const thumb = body.querySelector<HTMLElement>(".gui-seg-thumb");
			const items = [...body.querySelectorAll<HTMLElement>(".gui-seg-item")];
			if (!seg || !thumb || items.length === 0) return { missing: true };
			// A clipped label reports the full text width through scrollWidth —
			// the exact signal the shared control's measurement keys on.
			const truncated = items.filter(item => {
				const label = item.querySelector<HTMLElement>(".gui-seg-item-label");
				return label ? label.scrollWidth > label.clientWidth + 1 : false;
			}).length;
			const checked = body.querySelectorAll('[role="radio"][aria-checked="true"]').length;
			return {
				itemCount: items.length,
				truncatedLabels: truncated,
				checked,
				// Roving tabindex: exactly one stop.
				tabIndexes: items.map(item => item.tabIndex),
				// `--seg-min` is the control's own measured floor; without it the
				// equal-width segments clip.
				segMin: seg.style.getPropertyValue("--seg-min") || null,
				segWidth: readBox(seg)?.w ?? null,
				thumbPresent: thumb !== null,
				thumbOnActive: (() => {
					const active = items.find(item => item.getAttribute("aria-checked") === "true");
					if (!active || !seg) return false;
					const a = active.getBoundingClientRect();
					const t = thumb.getBoundingClientRect();
					// The thumb is positioned by index, not by pixels, so compare
					// centres rather than edges.
					return Math.abs(a.left + a.width / 2 - (t.left + t.width / 2)) <= 2;
				})(),
			};
		},
		expect: {
			itemCount: 4,
			// The failure this guards: two of four labels ellipsised at panel
			// width while the longest tab had room the others could not use.
			truncatedLabels: 0,
			checked: 1,
			tabIndexes: [-1, -1, 0, -1],
			thumbPresent: true,
			thumbOnActive: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
