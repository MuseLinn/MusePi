/**
 * The computer tab's preview stage: three states, one fixed proportion.
 *
 * Why this needs a probe and not just a unit test: the failure it guards is a
 * LAYOUT one. A live frame arrives at the display's own aspect ratio, so a
 * stage that simply wraps the image grows and shrinks as frames arrive and the
 * whole panel jumps twice a second. Measuring the stage's box in all three
 * states is what proves the proportion is fixed rather than inherited from
 * whatever pixels happened to arrive.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox } from "../gui-probe-helpers";

/** A 1x1 PNG: enough to make the element an image, cheap to inline. */
const PIXEL =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const stage = (state: "live" | "idle" | "retained") => (
	<div style={{ width: 340, padding: 12, background: "var(--color-background)" } as CSSProperties}>
		<div className="bm-computer-stage" data-live={state === "live" ? "" : undefined} data-empty={state === "idle" ? "" : undefined}>
			{state === "idle" ? (
				<div className="bm-computer-idle">
					<span className="bm-computer-idle-text">现在没有在用它的电脑</span>
				</div>
			) : (
				<img
					className="bm-computer-frame"
					src={PIXEL}
					// The live frame's OWN aspect is the thing being normalised:
					// an ultrawide source must not stretch the stage.
					style={{ aspectRatio: "32 / 9" } as CSSProperties}
					alt=""
				/>
			)}
			{state === "live" ? (
				<span className="bm-computer-live">
					<span className="bm-computer-live-dot" />
					正在操作桌面
				</span>
			) : null}
		</div>
	</div>
);

const scenarios = {
	"computer-preview": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(stage("live"), root);
		},
		async measure(body: ParentNode) {
			const box = readBox(body.querySelector(".bm-computer-stage"));
			const img = readBox(body.querySelector(".bm-computer-frame"));
			return {
				stage: box,
				frame: img,
				// 340 wide, 12 padding each side → 316. 16:10 → 197.5.
				aspectRatio: box && box.h > 0 ? Number((box.w / box.h).toFixed(2)) : null,
				// The frame fills the stage exactly: `object-fit: cover` crops
				// rather than letterboxing, so no background shows through.
				frameFillsStage: box && img ? Math.round(img.w) === Math.round(box.w) && Math.round(img.h) === Math.round(box.h) : false,
				liveBadge: body.querySelectorAll(".bm-computer-live").length,
				// The badge sits inside the stage's bottom-right corner.
				badgeInside: (() => {
					const badge = readBox(body.querySelector(".bm-computer-live"));
					if (!badge || !box) return false;
					return (
						badge.left + badge.w <= box.left + box.w + 1 &&
						badge.top + badge.h <= box.top + box.h + 1
					);
				})(),
			};
		},
		expect: {
			// 16:10, and NOT the source image's 32:9 — the stage owns the ratio.
			aspectRatio: 1.6,
			frameFillsStage: true,
			liveBadge: 1,
			badgeInside: true,
		},
	},

	"computer-preview-idle": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(stage("idle"), root);
		},
		async measure(body: ParentNode) {
			const box = readBox(body.querySelector(".bm-computer-stage"));
			return {
				stage: box,
				// The empty state keeps the SAME proportion: a stage that
				// collapsed when idle would make the panel jump the moment the
				// agent finished.
				aspectRatio: box && box.h > 0 ? Number((box.w / box.h).toFixed(2)) : null,
				hasFrame: body.querySelectorAll(".bm-computer-frame").length,
				idleText: body.querySelector(".bm-computer-idle-text")?.textContent?.trim() ?? null,
				liveBadge: body.querySelectorAll(".bm-computer-live").length,
			};
		},
		expect: {
			aspectRatio: 1.6,
			// No frame and no live badge while idle.
			hasFrame: 0,
			liveBadge: 0,
			idleText: "现在没有在用它的电脑",
		},
	},

	"computer-preview-retained": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(stage("retained"), root);
		},
		async measure(body: ParentNode) {
			const box = readBox(body.querySelector(".bm-computer-stage"));
			return {
				stage: box,
				// A finished run keeps its last frame but drops the live badge:
				// the picture is still evidence of where it worked, and the badge
				// would claim it is moving when it is not.
				aspectRatio: box && box.h > 0 ? Number((box.w / box.h).toFixed(2)) : null,
				hasFrame: body.querySelectorAll(".bm-computer-frame").length,
				liveBadge: body.querySelectorAll(".bm-computer-live").length,
			};
		},
		expect: {
			aspectRatio: 1.6,
			hasFrame: 1,
			liveBadge: 0,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
