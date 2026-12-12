/**
 * Where the rail's icons land, collapsed vs expanded.
 *
 * The rail switches `align-items: center` (52px strip) to `stretch` plus extra
 * inline padding (208px). Those two models do not agree about the ICON's x
 * position: centring puts a 36px button at (52-36)/2 = 8, while the stretched
 * row starts after 6px of padding and puts its glyph 8px into the row — so the
 * icon's centre moves sideways as the rail opens. A reader sees that as the
 * icons sliding, which is the "跳动" report.
 *
 * This measures the glyph's centre in both states. The contract is that it does
 * not move: the row may grow, the contents must stay put.
 */
import type { CSSProperties, ReactNode } from "react";
import { AppRail } from "@musepi/client-ui-layout/src/client/AppRail";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const rail = (expanded: boolean): ReactNode => (
	<AppRail
		destinations={[
			{ id: "home", label: "general.home", icon: "home", active: true, onSelect: () => {} },
			{ id: "board", label: "settings.board", icon: "layout-column", onSelect: () => {} },
		]}
		panelAvailable
		onTogglePanel={() => {}}
		expanded={expanded}
		onToggleExpanded={() => {}}
	/>
);

const shell = (expanded: boolean) => (
	<div className="gui-main" style={{ width: 900, height: 600, padding: 8 }}>
		{rail(expanded)}
	</div>
);

/** The glyph's box relative to the rail: x says "slid sideways", y says "jumped". */
function glyphBox(body: ParentNode) {
	const railNode = body.querySelector(".gui-rail");
	if (!railNode) return null;
	const railBox = railNode.getBoundingClientRect();
	const round = (n: number) => Math.round(n * 100) / 100;
	// EVERY row, because a per-row change of a couple of pixels compounds: with
	// six destinations a 2px row-height difference moves the last row 10px, and
	// that accumulative shift is what a reader perceives as the rail jumping.
	const rows = Array.from(body.querySelectorAll<HTMLElement>(".gui-rail-btn")).map(row => {
		const box = row.getBoundingClientRect();
		return { top: round(box.top - railBox.top), left: round(box.left - railBox.left), h: round(box.height) };
	});
	return {
		rowCount: rows.length,
		firstTop: rows[0]?.top ?? null,
		lastTop: rows[rows.length - 1]?.top ?? null,
		lefts: rows.map(r => r.left),
		heights: rows.map(r => r.h),
	};
}

const scenarios = {
	"icon-anchor-collapsed": {
		capture: ".gui-rail",
		async render(root: HTMLElement) {
			await mount(shell(false), root);
		},
		async measure(body: ParentNode) {
			return { box: glyphBox(body) };
		},
	},
	"icon-anchor-expanded": {
		capture: ".gui-rail",
		async render(root: HTMLElement) {
			await mount(shell(true), root);
		},
		async measure(body: ParentNode) {
			return { box: glyphBox(body) };
		},
	},
	// The contract this file was written for — "the row may grow, the contents
	// must stay put" — cannot be read off two independent renders: each mounts
	// its own rail at its own place in a page, so an absolute `firstTop`
	// difference (57 vs 61 here) is just where each shell sat, not a jump. This
	// scenario mounts both states side by side and measures the DELTA, which is
	// the only form the contract can be stated in.
	"icon-anchor-stable": {
		capture: ".gui-probe-rails",
		async render(root: HTMLElement) {
			await mount(
				<div
					className="gui-probe-rails"
					style={{ display: "flex", alignItems: "flex-start", gap: 24, padding: 8, height: 600 } as CSSProperties}
				>
					{rail(false)}
					{rail(true)}
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 80));
		},
		async measure(body: ParentNode) {
			const rails = [...body.querySelectorAll<HTMLElement>(".gui-rail")];
			// The GLYPH, not the row: a row is `width: 100%`, so a padding change on
			// the rail widens it and drags its left edge along with the container —
			// measuring the row reported a rock-steady 0 while the icon inside had
			// moved. The thing a reader sees slide is the icon.
			const read = (index: number) => {
				const rail = rails[index];
				if (!rail) return null;
				const base = rail.getBoundingClientRect();
				return [...rail.querySelectorAll<HTMLElement>(".gui-rail-btn")].map(row => {
					const glyph = row.querySelector("svg") ?? row;
					const box = glyph.getBoundingClientRect();
					return {
						centreX: Math.round((box.left - base.left + box.width / 2) * 100) / 100,
						top: Math.round((box.top - base.top) * 100) / 100,
					};
				});
			};
			const collapsed = read(0);
			const expanded = read(1);
			const deltas =
				collapsed && expanded
					? collapsed.map((row, index) => ({
							dLeft: Math.round(((expanded[index]?.centreX ?? 0) - row.centreX) * 100) / 100,
							dTop: Math.round(((expanded[index]?.top ?? 0) - row.top) * 100) / 100,
						}))
					: null;
			return {
				elements: {},
				railCount: rails.length,
				// Horizontal is the reported "跳动": the icon slid sideways when the
				// rail opened, because centring and stretch disagree about its x.
				maxAbsDLeft: deltas ? Math.max(...deltas.map(d => Math.abs(d.dLeft))) : -1,
				// Vertical is recorded but NOT asserted: the brand mark grows from
				// 28 to 32px when the rail widens, so the stack below it legitimately
				// steps down. The contract this file exists for is the x axis.
				maxAbsDTop: deltas ? Math.max(...deltas.map(d => Math.abs(d.dTop))) : -1,
				deltas,
			};
		},
		expect: {
			railCount: 2,
			// A pixel is a real move on a 52px strip: the contract is "does not
			// move", and the old centring/stretch mismatch was an 8px slide.
			maxAbsDLeft: 0,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
