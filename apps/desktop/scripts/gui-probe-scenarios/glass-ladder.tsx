/**
 * Liquid-glass thickness ladder + hue modifiers (KiroCrew parity):
 *  - five tint steps paired with blur steps (host picks .gui-pane-<step>);
 *  - hue modifiers (.gui-pane-danger/.gui-pane-accent) tint the lit bands
 *    too, not only the fill;
 *  - dialogs sit on the thick blur rung, menus on regular;
 *  - the destructive-confirm dialog modifier tints fill and edge.
 *
 * Computed-style assertions only — the ladder's contract is token math,
 * and a step that silently stops applying (wrong selector/order) must redden.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const seat = { display: "flex", flexWrap: "wrap", gap: 16, padding: 24 } as CSSProperties;
const paneStyle = { width: 170, height: 52, borderRadius: 12 } as CSSProperties;

function pane(id: string, cls: string) {
	return (
		<div id={id} className={`gui-liquid-glass ${cls}`} style={paneStyle}>
			<span className="gui-liquid-glass-warp">
				<span className="gui-liquid-glass-frost" />
			</span>
		</div>
	);
}

function fixture() {
	return (
		<div style={seat}>
			{pane("pane-thin", "gui-pane-thin")}
			{pane("pane-ultrathick", "gui-pane-ultrathick")}
			{pane("pane-danger", "gui-pane-thick gui-pane-danger")}
			<div
				id="dlg-plain"
				className="gui-dialog"
				style={{ width: 260, height: "auto", minHeight: 60 } as CSSProperties}
			/>
			<div
				id="dlg-danger"
				className="gui-dialog gui-dialog--danger"
				style={{ width: 260, height: "auto", minHeight: 60 } as CSSProperties}
			/>
			<div
				id="menu"
				className="gui-menu-popup gui-menu-popup--entered"
				style={{ position: "relative", width: 200, height: 60 } as CSSProperties}
			/>
		</div>
	);
}

let reads: Record<string, string> = {};

function blurPx(value: string): number {
	const match = /blur\(([\d.]+)px\)/.exec(value);
	return match ? Number.parseFloat(match[1]) : -1;
}

export default {
	"glass-ladder": {
		capture: "viewport",
		async render(root) {
			await mount(fixture(), root);
			await sleep(120);
			const bg = (id: string) => getComputedStyle(document.getElementById(id)!).backgroundColor;
			const frostBlur = (id: string) =>
				blurPx(
					getComputedStyle(document.querySelector(`#${id} .gui-liquid-glass-frost`)!).backdropFilter,
				);
			const bandShadow = (id: string) =>
				getComputedStyle(document.getElementById(id)!, "::after").boxShadow;
			reads = {
				thinBg: bg("pane-thin"),
				thickBg: bg("pane-ultrathick"),
				thinBlur: String(frostBlur("pane-thin")),
				ultraBlur: String(frostBlur("pane-ultrathick")),
				thinBand: bandShadow("pane-thin"),
				dangerBand: bandShadow("pane-danger"),
				dangerBg: bg("pane-danger"),
				dlgPlainBg: bg("dlg-plain"),
				dlgDangerBg: bg("dlg-danger"),
				dlgPlainBorder: getComputedStyle(document.getElementById("dlg-plain")!).borderTopColor,
				dlgDangerBorder: getComputedStyle(document.getElementById("dlg-danger")!).borderTopColor,
				menuBlur: String(blurPx(getComputedStyle(document.getElementById("menu")!).backdropFilter)),
			};
		},
		measure() {
			return {
				// Tint actually moves when the step changes (28%…78% ladder) and
				// blur tracks it (thin 4px → ultrathick 28px).
				tintStepsDiffer: reads.thinBg !== reads.thickBg,
				blurStepsDiffer: Number(reads.ultraBlur) - Number(reads.thinBlur) >= 20,
				// The hue reaches the lit bands, not only the fill.
				dangerBandTinted: reads.dangerBand !== reads.thinBand,
				dangerTinted: reads.dangerBg !== reads.thickBg,
				// Destructive dialog modifier tints fill and edge.
				dialogDangerDiffers: reads.dlgDangerBg !== reads.dlgPlainBg,
				dialogDangerBorderDiffers: reads.dlgDangerBorder !== reads.dlgPlainBorder,
				menuBlurPx: Number(reads.menuBlur),
				reads,
			};
		},
		expect: {
			tintStepsDiffer: true,
			blurStepsDiffer: true,
			dangerBandTinted: true,
			dangerTinted: true,
			dialogDangerDiffers: true,
			dialogDangerBorderDiffers: true,
			// Menus sit on the regular rung (8px), below the dialog thick rung.
			menuBlurPx: { min: 7, max: 9 },
		},
	},
} satisfies Record<string, GuiScenario>;
