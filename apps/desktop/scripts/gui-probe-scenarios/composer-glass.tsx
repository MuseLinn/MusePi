/**
 * Where the liquid-glass material sits versus the pane it is clipped to.
 *
 * The reported artifact was a mismatch between the composer's boundary and the
 * glass painted inside it. This renders the real composer frame over a
 * high-contrast backdrop and reports the box, the radius, the warp layer and
 * the pane's own displacement filter, so "the glass does not match the edge"
 * becomes a measurement instead of an impression.
 *
 * What this pins: the lit edges must follow the pane's outline. They used to be
 * two rectangular linear gradients, which a rounded clip cuts off at the corner
 * arc; they are inset shadows now, and inset shadows follow the border-radius.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const STRIPES: CSSProperties = {
	position: "absolute",
	inset: 0,
	background:
		"repeating-linear-gradient(90deg, #ff5f6d 0 14px, #ffc371 14px 28px, #2af598 28px 42px, #009efd 42px 56px, #a044ff 56px 70px, #fff 70px 84px)",
};

const shell = (width = 820): ReactNode => (
	<div
		className="relative"
		style={
			{
				width: width + 80,
				height: 320,
				"--gui-card-gutter": "8px",
			} as CSSProperties
		}
	>
		<div style={STRIPES} />
		<div className="gui-composer" style={{ width, margin: "80px auto 0" }}>
			<div
				className="gui-composer-frame gui-liquid-glass"
				data-chat-input="true"
				data-composer-input=""
				style={{ height: 140 }}
			>
				<textarea readOnly placeholder="描述你想完成的任务..." style={{ resize: "none" }} />
				<div className="gui-composer-row">
					<div className="gui-composer-left">
						<span className="gui-composer-ico" aria-hidden="true" />
					</div>
					<div className="gui-composer-right" />
				</div>
			</div>
		</div>
	</div>
);

const scenarios = {
	"composer-glass": {
		capture: ".gui-composer-frame",
		async render(root: HTMLElement) {
			await mount(shell(), root);
		},
		async measure(body: ParentNode) {
			const frame = body.querySelector<HTMLElement>(".gui-composer-frame");
			if (!frame) throw new Error("composer frame missing");
			const rect = frame.getBoundingClientRect();
			const rim = getComputedStyle(frame, "::after");
			return {
				elements: {
					result: {
						box: { w: Math.round(rect.width), h: Math.round(rect.height) },
						radius: getComputedStyle(frame).borderRadius,
						warpInset: getComputedStyle(frame, "::before").inset,
						warpRadius: getComputedStyle(frame, "::before").borderRadius,
						rimInset: rim.inset,
						rimRadius: rim.borderRadius,
						rimBackground: rim.backgroundImage,
						rimShadowCount: rim.boxShadow.split(",").length,
						rimBackgroundNone: rim.backgroundImage === "none",
					},
				},
			};
		},
		expect: {
			result: {
				warpInset: "0px",
				rimInset: "0px",
				rimBackground: "none",
				rimBackgroundNone: true,
				// 2 side lines + 2 crisp band pixels + 2 hairlines + 2 spill
				// shadows: the lit edges are shadows, so they curve with the radius.
				rimShadowCount: 8,
			},
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
