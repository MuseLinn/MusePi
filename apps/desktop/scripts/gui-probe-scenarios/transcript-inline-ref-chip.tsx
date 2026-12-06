/**
 * Transcript chip audit: the sent-message bubble draws the same icon+label
 * chip the composer shows. The stored pointer is the wire grammar the model and
 * the tools read (`[Image #N]`, `[Attachment:name]`); the chip's copy is
 * localized, so this scenario pins both the baseline and the label language.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";
import { UserMsgContent } from "@musepi/client-core/src/components/transcript/transcript-content";

export default {
	"transcript-inline-ref-chip": {
		capture: ".tr-user-body, .tr-user-text, .gui-msg",
		async render(root) {
			root.style.width = "620px";
			root.style.padding = "24px";
			await mount(
				<UserMsgContent
					content="看看 [Image #1] 和 [Attachment:app.ts] 这两处"
					plain
					collapse={false}
					displayContext={[
						{ kind: "attachment-ref", attachmentKind: "image", ordinal: 1, name: "shot.png" },
						{ kind: "attachment-ref", attachmentKind: "file", name: "app.ts" },
					]}
				/>,
				root,
			);
		},
		async measure(body) {
			const chips = [...body.querySelectorAll<HTMLElement>(".tr-inline-ref")];
			const host = body.querySelector<HTMLElement>(".w-full") ?? body;
			const box = (el: Element | null) => {
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
			};
			// Locate the trailing prose run to get the real glyph box.
			let textBox: ReturnType<typeof box> = null;
			const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				if ((node.textContent ?? "").includes("这两处")) {
					const range = document.createRange();
					range.selectNodeContents(node);
					const rects = range.getClientRects();
					const r = rects.length > 0 ? rects[0]! : range.getBoundingClientRect();
					textBox = { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
					break;
				}
			}
			const role = (chip: HTMLElement) => (chip.classList.contains("tr-inline-ref--image") ? "image" : "file");
			const byRole = new Map(chips.map(chip => [role(chip), chip]));
			const textMid = textBox ? textBox.top + textBox.height / 2 : null;
			const delta = (chip: HTMLElement | undefined) => {
				if (!chip || textMid === null) return null;
				const b = box(chip);
				return b ? textMid - (b.top + b.height / 2) : null;
			};
			return {
				elements: { image: box(byRole.get("image") ?? null), file: box(byRole.get("file") ?? null) },
				chipCount: chips.length,
				labels: chips.map(chip => chip.textContent),
				imageCentreDelta: delta(byRole.get("image")),
				fileCentreDelta: delta(byRole.get("file")),
				displays: chips.map(chip => getComputedStyle(chip).display),
			};
		},
		expect: {
			chipCount: 2,
			labels: ["图片 1", "app.ts"],
			imageCentreDelta: { min: -2, max: 2 },
			fileCentreDelta: { min: -2, max: 2 },
		},
	},
} satisfies Record<string, GuiScenario>;
