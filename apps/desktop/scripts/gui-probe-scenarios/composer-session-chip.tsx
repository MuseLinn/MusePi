/**
 * Proof for the reported "@ 会话引用 chip 与文字光标中心没对齐": measure the chip
 * box against the TEXT glyph box of the same line, in the real stylesheet.
 *
 * An inline-block whose `overflow` is not `visible` takes its BOTTOM MARGIN
 * EDGE as its baseline (CSS 2.1 §10.8.1), so the chip rides above the text
 * baseline and the line box grows past the caret. Measuring against the
 * line's text rect (not its line-height) is what exposes the drift.
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { marksField, referenceAtomicRanges } from "@musepi/client-core/src/components/composer/composer-editor-code";
import type { EditorMark } from "@musepi/client-core/src/components/composer/composer-editor-types";
import type { GuiScenario } from "../gui-probe-helpers";

const RAW = "@history://01a2401e-f643-7669-9f39-622b5776392c";
const TAIL = " 请参考这个会话";

export default {
	"composer-session-chip": {
		capture: ".musepi-composer-editor",
		async render(root) {
			const host = document.createElement("div");
			host.className = "musepi-composer-editor musepi-composer-editor--session";
			host.style.width = "560px";
			host.style.margin = "40px auto";
			root.appendChild(host);

			const marks: EditorMark[] = [
				{
					from: 0,
					to: RAW.length,
					className: "gui-ta-ref",
					revealAs: { label: "Three.js:实现3d动态骑自行车", kind: "session" },
				},
			];
			const ref = { current: marks };
			const view = new EditorView({
				state: EditorState.create({
					doc: `${RAW}${TAIL}`,
					extensions: [EditorView.lineWrapping, marksField(ref), referenceAtomicRanges(ref)],
				}),
				parent: host,
			});
			view.requestMeasure();
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body) {
			const chip = body.querySelector<HTMLElement>(".gui-ta-ref");
			const line = body.querySelector<HTMLElement>(".cm-line");
			const box = (el: Element | null) => {
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { top: r.top, bottom: r.bottom, height: r.height, left: r.left, width: r.width };
			};
			// The tail text follows the chip in the same line; a Range over it
			// yields the real glyph box the caret is centred on.
			let textBox: ReturnType<typeof box> = null;
			if (line) {
				const after = Array.from(line.childNodes).find(
					node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").includes("请参考"),
				);
				if (after && after.textContent) {
					const range = document.createRange();
					range.selectNodeContents(after);
					const rects = range.getClientRects();
					const r = rects.length > 0 ? rects[0]! : range.getBoundingClientRect();
					textBox = { top: r.top, bottom: r.bottom, height: r.height, left: r.left, width: r.width };
				}
			}
			const chipBox = box(chip);
			return {
				elements: { chip: chipBox, line: box(line) },
				chipStyle: chip
					? {
							display: getComputedStyle(chip).display,
							overflow: getComputedStyle(chip).overflow,
							verticalAlign: getComputedStyle(chip).verticalAlign,
							lineHeight: getComputedStyle(chip).lineHeight,
							fontSize: getComputedStyle(chip).fontSize,
						}
					: null,
				textBox,
				selfAligned: textBox?.top !== undefined && textBox?.bottom !== undefined && textBox.height > 0,
				// Positive = the chip sits HIGHER than the text it replaces.
				centreDelta:
					chipBox && textBox && textBox.height > 0
						? textBox.top + textBox.height / 2 - (chipBox.top + chipBox.height / 2)
						: null,
				chipText: chip?.textContent ?? null,
			};
		},
		expect: {
			chipText: "Three.js:实现3d动态骑自行车",
			selfAligned: true,
			// The chip's centre must sit within 1.5px of the text centre.
			centreDelta: { min: -1.5, max: 1.5 },
		},
	},
} satisfies Record<string, GuiScenario>;
