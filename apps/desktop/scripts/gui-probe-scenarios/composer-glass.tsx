/**
 * The composer's liquid-glass material: does the pane's own displacement filter
 * actually bend its backdrop, and does it land on the pane's boundary?
 *
 * Two scenarios render the same composer over page-anchored stripes and differ
 * only in the filter's `scale` (as shipped vs 0), so a pixel diff of the two
 * screenshots isolates the refraction. The measurements pin the wiring that
 * makes it work: a per-pane filter sized to the pane, a SQUARE `data:` map
 * (Chromium drops a non-square feImage here), and the region equal to the pane.
 */
import type { CSSProperties, ReactNode } from "react";
import { ensureLiquidGlass } from "@musepi/client-core";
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
			{/* The tray is the pane (it is what floats over the stripes), and the
			 * inner card repeats the material's 1px edge — exactly the app's
			 * structure. */}
			<div className="gui-composer-shell gui-liquid-glass">
				<div
					className="gui-composer-frame"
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
	</div>
);

function paneFacts(pane: HTMLElement) {
	const reference = getComputedStyle(pane).getPropertyValue("--gui-liquid-glass-filter").trim();
	const id = reference.replace(/^url\(#?|\)$/g, "");
	const filter = id ? document.getElementById(id) : null;
	const image = filter?.querySelector("feImage") ?? null;
	const displace = filter?.querySelector("feDisplacementMap") ?? null;
	const attr = (node: Element | null, name: string) => node?.getAttribute(name) ?? null;
	return {
		reference,
		hasFilter: pane.dataset.lgFilter !== undefined,
		filterRegion: filter ? ["x", "y", "width", "height"].map(name => attr(filter, name)).join(",") : null,
		mapWidth: attr(image, "width"),
		mapHeight: attr(image, "height"),
		mapAspect: attr(image, "preserveAspectRatio"),
		mapHref: (attr(image, "href") ?? "").startsWith("data:image/png") ? "data-url" : "other",
		scale: attr(displace, "scale"),
		frostBackdrop: getComputedStyle(pane.querySelector(".gui-liquid-glass-frost") ?? pane).backdropFilter,
	};
}

const scenario = (scale: number, width = 820) => ({
	capture: ".gui-composer-shell",
	async render(root: HTMLElement) {
		ensureLiquidGlass();
		await mount(shell(width), root);
		// Let the observer attach the pane's filter, then switch the bend off for
		// the control run. The shipped scale is the band's, per pane.
		await new Promise(resolve => setTimeout(resolve, 120));
		const pane = root.querySelector<HTMLElement>(".gui-composer-shell");
		if (!pane || scale !== 0) return;
		const reference = getComputedStyle(pane).getPropertyValue("--gui-liquid-glass-filter").trim();
		const filter = document.getElementById(reference.replace(/^url\(#?|\)$/g, ""));
		filter?.querySelector("feDisplacementMap")?.setAttribute("scale", "0");
	},
	async measure(body: ParentNode) {
		const pane = body.querySelector<HTMLElement>(".gui-composer-shell");
		if (!pane) throw new Error("composer frame missing");
		const rect = pane.getBoundingClientRect();
		const rim = getComputedStyle(pane, "::after");
		const warp = getComputedStyle(pane, "::before");
		return {
			elements: {
				result: {
					box: { w: Math.round(rect.width), h: Math.round(rect.height) },
					radius: getComputedStyle(pane).borderRadius,
					rimInset: rim.inset,
					rimBackgroundNone: rim.backgroundImage === "none",
					rimShadowCount: rim.boxShadow.split(",").length,
					rimShadow: rim.boxShadow,
					paneIsolation: getComputedStyle(pane).isolation,
					...paneFacts(pane),
					// The frost rides a real child; `overflow: hidden` there is what
					// clips the oversampled blur back to the pane's corners.
					frostCount: pane.querySelectorAll(".gui-liquid-glass-frost").length,
					warpOverflow: getComputedStyle(pane.querySelector(".gui-liquid-glass-warp") ?? pane).overflow,
					// A composer wider than the viewport is the one failure a phone
					// cannot work around: the send button ends up off-screen.
					fitsViewport: rect.width <= window.innerWidth,
				},
			},
		};
	},
});

const EXPECT = {
	result: {
		hasFilter: true,
		filterRegion: "0,0,100%,100%",
		// Derived from the pane's own box plus the oversampling inset (2× the
		// 14px frost on each side): the tray is the inner card plus the 4px
		// bezel, so these move with that geometry rather than a pin.
		mapWidth: "844",
		mapHeight: "204",
		mapAspect: "none",
		mapHref: "data-url",
		scale: "23.4",
		rimInset: "0px",
		rimBackgroundNone: true,
		rimShadowCount: 10,
	},
};

const scenarios = {
	// `bend` is the shipped value (the runtime sizes the band per pane); `flat`
	// is the same pane with the displacement switched off, so the pixel diff of
	// the two screenshots isolates the refraction.
	"composer-bend": { ...scenario(1), expect: EXPECT },
	"composer-flat": scenario(0),
	// The same pane at the width a phone gives it. `--width 390` alone does not
	// cover this: the fixture used to hard-code 820, so a narrow run measured a
	// desktop composer and passed.
	"composer-phone": {
		...scenario(1, 300),
		expect: { result: { hasFilter: true, fitsViewport: true } },
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;