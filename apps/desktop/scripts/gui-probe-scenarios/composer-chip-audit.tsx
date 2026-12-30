/**
 * Chip audit: does every reference chip sit on the text baseline the same way?
 * Both are written by `ReferenceChipWidget`, so any difference here would mean
 * the CSS diverged between the image and the path/session kind.
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { marksField, referenceAtomicRanges } from "@musepi/client-core/src/components/composer/composer-editor-code";
import type { EditorMark } from "@musepi/client-core/src/components/composer/composer-editor-types";
import type { GuiScenario } from "../gui-probe-helpers";

const RAW = "@history://01a2401e-f643-7669-9f39-622b5776392c";
const MENTION = "@图片1";

export default {
	"composer-chip-audit": {
		capture: ".musepi-composer-editor",
		async render(root) {
			const host = document.createElement("div");
			host.className = "musepi-composer-editor musepi-composer-editor--session";
			host.style.width = "620px";
			host.style.margin = "30px auto";
			root.appendChild(host);
			const doc = `${MENTION} 与 ${RAW} 之后`;
			const marks: EditorMark[] = [
				{ from: 0, to: MENTION.length, className: "gui-ta-ref", revealAs: { label: "图片1", kind: "image" } },
				{
					from: MENTION.length + 3,
					to: MENTION.length + 3 + RAW.length,
					className: "gui-ta-ref",
					revealAs: { label: "Three.js", kind: "session" },
				},
			];
			const ref = { current: marks };
			const view = new EditorView({
				state: EditorState.create({
					doc,
					extensions: [EditorView.lineWrapping, marksField(ref), referenceAtomicRanges(ref)],
				}),
				parent: host,
			});
			view.requestMeasure();
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body) {
			const box = (el: Element | null) => {
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
			};
			const line = body.querySelector<HTMLElement>(".cm-line");
			let textBox: ReturnType<typeof box> = null;
			if (line) {
				const after = Array.from(line.childNodes).find(
					node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").includes("之后"),
				);
				if (after) {
					const range = document.createRange();
					range.selectNodeContents(after);
					const rects = range.getClientRects();
					const r = rects.length > 0 ? rects[0]! : range.getBoundingClientRect();
					textBox = { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
				}
			}
			const chips = [...body.querySelectorAll<HTMLElement>(".gui-ta-ref")];
			const image = chips.find(chip => chip.classList.contains("gui-ta-ref--image")) ?? null;
			const session = chips.find(chip => chip.classList.contains("gui-ta-ref--session")) ?? null;
			const mid = (b: ReturnType<typeof box>) => (b ? b.top + b.height / 2 : null);
			const textMid = textBox ? textBox.top + textBox.height / 2 : null;
			return {
				elements: { image: box(image), session: box(session), line: box(line) },
				chipCount: chips.length,
				imageCentreDelta: image && textMid !== null ? textMid - mid(box(image))! : null,
				sessionCentreDelta: session && textMid !== null ? textMid - mid(box(session))! : null,
				// Both chips must be the same widget: identical display and metrics.
				imageDisplay: image ? getComputedStyle(image).display : null,
				sessionDisplay: session ? getComputedStyle(session).display : null,
				sameHeight: box(image)?.height === box(session)?.height,
			};
		},
		expect: {
			chipCount: 2,
			imageCentreDelta: { min: -2, max: 2 },
			sessionCentreDelta: { min: -2, max: 2 },
			imageDisplay: "inline-flex",
			sessionDisplay: "inline-flex",
			sameHeight: true,
		},
	},
} satisfies Record<string, GuiScenario>;
