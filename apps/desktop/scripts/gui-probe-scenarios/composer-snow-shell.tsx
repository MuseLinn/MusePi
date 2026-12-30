import { ensureLiquidGlass } from "@musepi/client-core";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

export default {
	"composer-snow-shell": {
		capture: ".gui-composer",
		async render(root) {
			ensureLiquidGlass();
			await mount(
				<div
					className="gui-composer"
					// gui-probe appends pet-window.css after tokens.css, which overrides
					// :root --radius-xl to 20px; restore the real index.html token (12px).
					style={{ width: 680, margin: "88px auto 24px", paddingTop: 72, "--radius-xl": "12px" } as CSSProperties}
				>
					<ComposerFrame
						hero
						heroActive={false}
						attachments={[]}
						onRemoveAttachment={() => {}}
						onEditSketch={() => {}}
						footerLeft={
							<>
								<button type="button" className="gui-composer-ico" aria-label="Attach">
									+
								</button>
								<span className="gui-model-capsule">Gemini 4 Hydrogen</span>
							</>
						}
						footerRight={
							<button type="button" className="gui-send-btn" aria-label="Send">
								→
							</button>
						}
					>
						<textarea readOnly placeholder="Ask anything, @ to mention, / for actions" rows={2} />
					</ComposerFrame>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 420));
		},
		async measure(body) {
			const shell = body.querySelector<HTMLElement>(".gui-composer-shell");
			const frame = body.querySelector<HTMLElement>(".gui-composer-frame");
			const snow = body.querySelector<HTMLCanvasElement>(".gui-composer-snow-canvas");
			const frost = body.querySelector<HTMLElement>(".gui-composer-frost");
			const frostCanvas = body.querySelector<HTMLCanvasElement>(".gui-composer-frost-canvas");
			if (!shell || !frame || !snow || !frost || !frostCanvas) {
				throw new Error("Missing composer shell or snow/frost elements");
			}
			const shellRect = shell.getBoundingClientRect();
			const frameRect = frame.getBoundingClientRect();
			const shellStyle = getComputedStyle(shell);
			const frameStyle = getComputedStyle(frame);
			return {
				elements: {
					shell: {
						box: {
							x: Math.round(shellRect.x),
							y: Math.round(shellRect.y),
							w: Math.round(shellRect.width),
							h: Math.round(shellRect.height),
						},
						radius: shellStyle.borderRadius,
						padding: shellStyle.paddingTop,
						borderWidth: shellStyle.borderTopWidth,
					},
					frame: {
						box: {
							x: Math.round(frameRect.x),
							y: Math.round(frameRect.y),
							w: Math.round(frameRect.width),
							h: Math.round(frameRect.height),
						},
						radius: frameStyle.borderRadius,
						borderWidth: frameStyle.borderTopWidth,
						overflow: frameStyle.overflow,
					},
					snow: {
						canvasWidth: snow.width,
						canvasHeight: snow.height,
						pointerEvents: getComputedStyle(snow).pointerEvents,
					},
					frost: {
						overflow: getComputedStyle(frost).overflow,
						pointerEvents: getComputedStyle(frost).pointerEvents,
						canvasWidth: frostCanvas.width,
						canvasHeight: frostCanvas.height,
					},
				},
			};
		},
		expect: {
			shell: {
				radius: "16px",
				padding: "4px",
				// The tray is the glass pane: its edge is the material's inset
				// shadows, never a CSS border (a border here double-draws it).
				borderWidth: "0px",
			},
			frame: {
				radius: "12px",
				borderWidth: "0px",
				// SpotlightCard clips its own glow to the card's radius.
				overflow: "hidden",
			},
			snow: {
				canvasWidth: { min: 1 },
				canvasHeight: 216,
				pointerEvents: "none",
			},
			frost: {
				overflow: "hidden",
				pointerEvents: "none",
				canvasWidth: { min: 1 },
				canvasHeight: { min: 1 },
			},
		},
	},
	"composer-welcome-header": {
		capture: ".gui-composer",
		async render(root) {
			ensureLiquidGlass();
			await mount(
				<div
					className="gui-composer"
					style={{ width: 680, margin: "88px auto 24px", paddingTop: 72, "--radius-xl": "12px" } as CSSProperties}
				>
					<ComposerFrame
						hero
						heroActive={false}
						shellHeader={
							<div className="gui-project-row flex w-full min-w-0 items-center gap-1.5">
								<button type="button" className="gui-project-chip">
									MusePi
								</button>
								<button type="button" className="gui-project-chip">
									工作模式
								</button>
								<button type="button" className="gui-project-chip">
									main
								</button>
								<button type="button" className="gui-memory-chip">
									选择记忆模式
								</button>
							</div>
						}
						attachments={[]}
						onRemoveAttachment={() => {}}
						onEditSketch={() => {}}
						footerLeft={
							<>
								<button type="button" className="gui-composer-ico" aria-label="Attach">
									+
								</button>
								<span className="gui-model-capsule">Gemini 4 Hydrogen</span>
							</>
						}
						footerRight={
							<button type="button" className="gui-send-btn" aria-label="Send">
								→
							</button>
						}
					>
						<textarea readOnly placeholder="描述你想完成的任务..." rows={2} />
					</ComposerFrame>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 420));
		},
		async measure(body) {
			const shell = body.querySelector<HTMLElement>(".gui-composer-shell");
			const head = shell?.querySelector<HTMLElement>(":scope > .gui-composer-shell-head");
			const frame = shell?.querySelector<HTMLElement>(":scope > .gui-composer-frame");
			const chips = Array.from(body.querySelectorAll<HTMLElement>(".gui-project-row > button"));
			if (!shell || !head || !frame || chips.length < 4) {
				throw new Error("Missing shell header or liquid-glass chips");
			}
			const shellRect = shell.getBoundingClientRect();
			const headRect = head.getBoundingClientRect();
			const frameRect = frame.getBoundingClientRect();
			const frost = shell.querySelector(".gui-liquid-glass-frost");
			const warp = shell.querySelector(".gui-liquid-glass-warp");
			return {
				elements: {
					shell: {
						box: { w: Math.round(shellRect.width), h: Math.round(shellRect.height) },
						radius: getComputedStyle(shell).borderRadius,
						// The tray floats over the page, so IT is the pane: without
						// the material the composer is a flat box again.
						isPane: shell.classList.contains("gui-liquid-glass"),
						frost: frost ? getComputedStyle(frost).backdropFilter : "none",
						warpOverflow: warp ? getComputedStyle(warp).overflow : "none",
					},
					head: {
						box: { w: Math.round(headRect.width), h: Math.round(headRect.height) },
						insideShell: headRect.top >= shellRect.top && headRect.bottom <= frameRect.top + 1,
						chipCount: chips.length,
						sameRow: chips.every(
							c => Math.abs(c.getBoundingClientRect().top - chips[0].getBoundingClientRect().top) <= 1,
						),
						// Fills on the tray, never panes: a nested backdrop-filter would
						// sample the tray's own fill and bend nothing.
						paneChips: chips.filter(c => c.classList.contains("gui-liquid-glass")).length,
						chipFrosts: chips.reduce((n, c) => n + c.querySelectorAll(".gui-liquid-glass-frost").length, 0),
					},
					frame: {
						box: { w: Math.round(frameRect.width), h: Math.round(frameRect.height) },
						radius: getComputedStyle(frame).borderRadius,
						isPane: frame.classList.contains("gui-liquid-glass"),
						warpCount: frame.querySelectorAll(".gui-liquid-glass-warp").length,
					},
				},
			};
		},
		expect: {
			shell: { radius: "16px", isPane: true, warpOverflow: "hidden" },
			head: { insideShell: true, chipCount: 4, sameRow: true, paneChips: 0, chipFrosts: 0 },
			frame: { radius: "12px", isPane: false, warpCount: 0 },
		},
	},
} satisfies Record<string, GuiScenario>;
