/**
 * The three error faces (docs/gui/design.md §Error surfaces): the root crash
 * page, a region face inside a working shell, and a per-entry slot face.
 *
 * What this probe can answer: the faces are styled, sized and in the right
 * place, and a region crash leaves its siblings mounted. What it cannot: the
 * retry interaction (covered by the boundary unit tests) and copy-to-clipboard.
 */
import { ErrorBoundary as GuiErrorBoundary } from "@musepi/client-core";
import { LongErrorText } from "@musepi/client-core/src/components/transcript/long-error-text";
import { ErrorBoundary, RegionBoundary } from "../../src/components/ErrorBoundary";
import { type GuiScenario, clickText, countAll, measure, mount } from "../gui-probe-helpers";

const LONG_TEXT = `${"provider failure body line. ".repeat(120)}ENDTAIL`;

function Thrower(): never {
	throw new Error("probe crash: session.thinkingInfo is null");
}

const SELECTORS = {
	screen: ".gui-crash-screen",
	card: ".gui-crash-card",
	brand: ".gui-crash-brand",
	title: ".gui-crash-title",
	message: ".gui-crash-message",
	actions: ".gui-crash-actions",
	reload: ".gui-crash-btn--primary",
	details: ".gui-crash-details",
	face: ".gui-inline-error",
	faceTitle: ".gui-inline-error-title",
	faceRetry: ".gui-inline-error-retry",
	sibling: ".probe-sibling",
};

export default {
	"crash-page": {
		capture: ".gui-crash-screen",
		async render(root) {
			await mount(
				<ErrorBoundary>
					<Thrower />
				</ErrorBoundary>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				// Reload + Export diagnostics + Restart app ride the same row.
				actionButtons: countAll(body, ".gui-crash-actions button"),
				copyButtons: countAll(body, ".gui-crash-copy"),
			};
		},
		expect: {
			screen: { display: "flex" },
			card: { "box.w": { min: 300, max: 600 } },
			title: { display: "block", "box.h": { min: 16 } },
			message: { display: "block", "box.h": { min: 12 } },
			actions: { display: "flex" },
			actionButtons: { min: 3 },
			copyButtons: { min: 1 },
		},
	},

	"region-face-keeps-shell": {
		async render(root) {
			await mount(
				<div style={{ display: "flex", flexDirection: "column", height: "420px", width: "640px" }}>
					<RegionBoundary scope="session">
						<Thrower />
					</RegionBoundary>
					<div className="probe-sibling" style={{ padding: "8px" }}>
						shell sibling still mounted
					</div>
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				regions: countAll(body, ".gui-inline-error--region"),
				screens: countAll(body, ".gui-crash-screen"),
			};
		},
		expect: {
			// The region face replaces only its own surface: the sibling row
			// stays mounted beside it and no root crash page appears.
			face: { display: "flex" },
			faceRetry: { display: "block", "box.h": { min: 20 } },
			sibling: { display: "block" },
			regions: 1,
			screens: 0,
		},
	},

	"inline-face": {
		async render(root) {
			await mount(
				<div style={{ width: "520px", padding: "12px" }}>
					<GuiErrorBoundary variant="inline" scope="probe.slot" label="Probe Plugin">
						<Thrower />
					</GuiErrorBoundary>
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, SELECTORS),
				faces: countAll(body, ".gui-inline-error"),
			};
		},
		expect: {
			face: { display: "flex", "box.h": { min: 36, max: 220 } },
			faceTitle: { display: "block" },
			faceRetry: { display: "block", "box.h": { min: 20 } },
			faces: 1,
		},
	},
	"long-error-fold-collapsed": {
		async render(root) {
			await mount(
				<div style={{ width: "520px" }}>
					<LongErrorText text={LONG_TEXT}>{visible => <div className="probe-long-text">{visible}</div>}</LongErrorText>
				</div>,
				root,
			);
		},
		async measure(body) {
			return {
				elements: measure(body, { box: ".probe-long-text", toggle: ".tr-error-fold-toggle" }),
				tailVisible: (body.querySelector(".probe-long-text")?.textContent ?? "").includes("ENDTAIL"),
			};
		},
		expect: {
			// Collapsed: only the preview renders, so the tail is absent and
			// the box stays at preview height.
			box: { "box.h": { max: 200 } },
			tailVisible: false,
		},
	},

	"long-error-fold-expanded": {
		async render(root) {
			await mount(
				<div style={{ width: "520px" }}>
					<LongErrorText text={LONG_TEXT}>{visible => <div className="probe-long-text">{visible}</div>}</LongErrorText>
				</div>,
				root,
			);
			await clickText(root, "button", "展开");
			// Let the HeightMorph spring settle (0.32s) before measuring.
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body) {
			return {
				elements: measure(body, { box: ".tr-error-fold-full", toggle: ".tr-error-fold-toggle" }),
				tailVisible: (body.querySelector(".probe-long-text")?.textContent ?? "").includes("ENDTAIL"),
			};
		},
		expect: {
			// Expanded: the full body shows (capped at the 24rem scroll box)
			// with the tail reachable, morphed rather than snapped.
			box: { "box.h": { min: 200, max: 400 } },
			tailVisible: true,
		},
	},
} satisfies Record<string, GuiScenario>;
