/**
 * Composer dual form (frame default / capsule pill preference).
 *
 * Real ComposerFrame + real autosize probe: the form flips on measured
 * content (1.5-line threshold), rows fold away in pill form, spotlight
 * glow leaves with the pill, and the collapse path re-verifies on rAF.
 * Scenarios: pill rest, frame on two lines, delete-back-to-pill,
 * Shift+Enter forcing the frame, attachments forcing the frame, frame
 * preference never pill-ing, and a threshold oscillation count.
 */
import { ensureLiquidGlass } from "@musepi/client-core";
import { writeComposerInputStyle } from "@musepi/client-core/src/lib/composer-input-style";
import { ComposerFrame, type ComposerFrameAttachment } from "@musepi/client-core/src/lib/composer-frame";
import { autosize } from "@musepi/client-ui-composer/src/composer/composer-autosize";
import { useRef, type CSSProperties, type ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

interface DualState {
	ta: HTMLTextAreaElement | null;
}

function Scene({ attach }: { attach?: boolean }): ReactNode {
	const taRef = useRef<HTMLTextAreaElement | null>(null);
	world.ta = taRef.current;
	const attachments: ComposerFrameAttachment[] = attach
		? [{ id: 1, dataUrl: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/png", name: "shot.png" }]
		: [];
	return (
		<div className="gui-composer" style={{ width: 680, margin: "40px auto 24px" } as CSSProperties}>
			<ComposerFrame
				attachments={attachments}
				onRemoveAttachment={() => {}}
				onEditSketch={() => {}}
				onAddAttachment={() => {}}
				textLength={0}
				footerLeft={<span>模型</span>}
				footerRight={<span>发送</span>}
			>
				<textarea
					ref={taRef}
					rows={1}
					placeholder="输入消息，Shift+Enter 换行"
					onInput={() => autosize(taRef.current)}
				/>
			</ComposerFrame>
		</div>
	);
}

const world: DualState = { ta: null };

function setText(root: HTMLElement, value: string): void {
	const ta = root.querySelector<HTMLTextAreaElement>("textarea");
	if (!ta) throw new Error("composer textarea missing");
	ta.focus();
	document.execCommand("selectAll", false);
	document.execCommand("insertText", false, value);
	ta.dispatchEvent(new Event("input", { bubbles: true }));
}

function frameEl(root: ParentNode): HTMLElement | null {
	return root.querySelector<HTMLElement>(".gui-composer-frame");
}

function formOf(root: ParentNode): string {
	return frameEl(root)?.dataset.composerForm ?? "none";
}

function radiusOf(root: ParentNode): number {
	const f = frameEl(root);
	return f ? Number.parseFloat(getComputedStyle(f).borderTopLeftRadius) : -1;
}

function taHeight(root: ParentNode): number {
	const ta = root.querySelector<HTMLTextAreaElement>("textarea");
	return ta ? Math.round(ta.getBoundingClientRect().height) : -1;
}

function measureForm(root: ParentNode) {
	const footer = root.querySelector<HTMLElement>(".gui-composer-row");
	const attachRow = root.querySelector<HTMLElement>(".gui-attach-row");
	return {
		form: formOf(root),
		radius: Math.round(radiusOf(root)),
		taH: taHeight(root),
		footerShown: footer ? getComputedStyle(footer).display !== "none" : false,
		attachShown: attachRow ? getComputedStyle(attachRow).display !== "none" : false,
		spotlight: frameEl(root)?.classList.contains("gui-composer-spotlight") ?? false,
	};
}

async function settle(root: HTMLElement): Promise<void> {
	// autosize probe + rAF collapse re-verify + radius transition.
	await sleep(350);
	void root;
}

const scenarios = {
	"dual form: pill rest (1 line)": {
		capture: ".gui-composer",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			writeComposerInputStyle("pill");
			await mount(<Scene />, root);
			const ta = root.querySelector<HTMLTextAreaElement>("textarea")!;
			autosize(ta);
			await settle(root);
			return undefined;
		},
		measure: () => measureForm(document),
		expect: {
			form: "pill",
			radius: { min: 24 },
			taH: { min: 34, max: 40 },
			footerShown: false,
			attachShown: false,
			spotlight: false,
		},
	},
	"dual form: frame on two lines": {
		capture: ".gui-composer",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			writeComposerInputStyle("pill");
			await mount(<Scene />, root);
			setText(root, "第一行内容\n第二行内容，足够长到超过阈值的一点五倍行高。");
			await settle(root);
			return undefined;
		},
		measure: () => measureForm(document),
		expect: {
			form: "frame",
			radius: { min: 10, max: 14 },
			taH: { min: 50 },
			footerShown: true,
			spotlight: true,
		},
	},
	"dual form: delete back to pill": {
		capture: ".gui-composer",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			writeComposerInputStyle("pill");
			await mount(<Scene />, root);
			setText(root, "第一行内容\n第二行内容，足够长到超过阈值的一点五倍行高。");
			await settle(root);
			setText(root, "");
			await sleep(500);
			return undefined;
		},
		measure: () => measureForm(document),
		expect: {
			form: "pill",
			radius: { min: 24 },
			taH: { min: 34, max: 40 },
			footerShown: false,
		},
	},
	"dual form: Shift+Enter opens frame": {
		capture: ".gui-composer",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			writeComposerInputStyle("pill");
			await mount(<Scene />, root);
			const ta = root.querySelector<HTMLTextAreaElement>("textarea")!;
			ta.focus();
			document.execCommand("insertText", false, "一行");
			ta.dispatchEvent(new Event("input", { bubbles: true }));
			await sleep(120);
			// Shift+Enter inserts a newline (the composer's own handler does
			// this in the real editor; here the probe measures the result).
			document.execCommand("insertText", false, "\n");
			ta.dispatchEvent(new Event("input", { bubbles: true }));
			await settle(root);
			return undefined;
		},
		measure: () => measureForm(document),
		expect: {
			form: "frame",
			footerShown: true,
			spotlight: true,
		},
	},
	"dual form: attachments force frame": {
		capture: ".gui-composer",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			writeComposerInputStyle("pill");
			await mount(<Scene attach />, root);
			const ta = root.querySelector<HTMLTextAreaElement>("textarea")!;
			autosize(ta);
			await settle(root);
			return undefined;
		},
		measure: () => measureForm(document),
		expect: {
			form: "frame",
			attachShown: true,
			footerShown: true,
			spotlight: true,
		},
	},
	"dual form: frame preference never pills": {
		capture: ".gui-composer",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			writeComposerInputStyle("frame");
			await mount(<Scene />, root);
			const ta = root.querySelector<HTMLTextAreaElement>("textarea")!;
			autosize(ta);
			await settle(root);
			return undefined;
		},
		measure: () => measureForm(document),
		expect: {
			form: "frame",
			radius: { min: 10, max: 14 },
			// Frame floor is still one row (MIN_ROWS lowered 2 → 1).
			taH: { min: 34, max: 40 },
			footerShown: true,
			spotlight: true,
		},
	},
	"dual form: threshold oscillation count": {
		capture: "viewport",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			writeComposerInputStyle("pill");
			await mount(<Scene />, root);
			const flips: string[] = [];
			let last = "";
			const sample = (): void => {
				const f = formOf(root);
				if (f !== last) {
					flips.push(f);
					last = f;
				}
			};
			// Hammer the boundary: grow/shrink across 1↔2 lines repeatedly.
			for (let i = 0; i < 6; i++) {
				setText(root, "恰好一行半阈值附近的内容，用来测防震荡。");
				await sleep(90);
				sample();
				setText(root, "短");
				await sleep(90);
				sample();
			}
			await settle(root);
			document.documentElement.dataset.flipCount = String(flips.length);
			document.documentElement.dataset.flipSeq = flips.join(",");
			return undefined;
		},
		measure: () => ({
			flipCount: Number(document.documentElement.dataset.flipCount ?? -1),
			finalForm: formOf(document),
		}),
		expect: {
			// Growth may open the frame once per cycle; the hysteresis +
			// rAF re-verify must keep total flips in single digits without
			// same-state jitter pairs.
			flipCount: { min: 1, max: 9 },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
