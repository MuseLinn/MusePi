import { ensureLiquidGlass } from "@musepi/client-core";
import type { CSSProperties } from "react";
import { ComposerFrame } from "../../src/lib/composer-frame";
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
				borderWidth: "1px",
			},
			frame: {
				radius: "12px",
				borderWidth: "1px",
				overflow: "visible",
			},
			snow: {
				canvasWidth: { min: 1 },
				canvasHeight: { min: 1 },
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
								<button type="button" className="gui-project-chip gui-liquid-glass">
									MusePi
								</button>
								<button type="button" className="gui-project-chip gui-liquid-glass">
									工作模式
								</button>
								<button type="button" className="gui-project-chip gui-liquid-glass">
									main
								</button>
								<button type="button" className="gui-memory-chip gui-liquid-glass">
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
			return {
				elements: {
					shell: {
						box: { w: Math.round(shellRect.width), h: Math.round(shellRect.height) },
						radius: getComputedStyle(shell).borderRadius,
					},
					head: {
						box: { w: Math.round(headRect.width), h: Math.round(headRect.height) },
						insideShell: headRect.top >= shellRect.top && headRect.bottom <= frameRect.top + 1,
						chipCount: chips.length,
						sameRow: chips.every(c => Math.abs(c.getBoundingClientRect().top - chips[0].getBoundingClientRect().top) <= 1),
					},
					frame: {
						box: { w: Math.round(frameRect.width), h: Math.round(frameRect.height) },
						radius: getComputedStyle(frame).borderRadius,
					},
				},
			};
		},
		expect: {
			shell: { radius: "16px" },
			head: { insideShell: true, chipCount: 4, sameRow: true },
			frame: { radius: "12px" },
		},
	},
} satisfies Record<string, GuiScenario>;
