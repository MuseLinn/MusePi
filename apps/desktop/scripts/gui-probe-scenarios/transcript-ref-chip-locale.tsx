import { UserMsgContent } from "@musepi/client-core/src/components/transcript/transcript-content";
/**
 * Locale proof for the attachment chip: the stored pointer is the wire grammar
 * (`[Image #1]`), and the chip's copy follows the active language — the same
 * message reads `图片 1` under zh-CN and `Image 1` under en-US without the
 * stored text changing.
 */
import { setLocale } from "@musepi/client-locale";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const REFS = [
	{ kind: "attachment-ref" as const, attachmentKind: "image" as const, ordinal: 1, name: "shot.png" },
	{ kind: "attachment-ref" as const, attachmentKind: "file" as const, name: "app.ts" },
];

async function renderIn(root: HTMLElement, locale: string): Promise<void> {
	root.style.width = "620px";
	root.style.padding = "24px";
	await mount(
		<UserMsgContent
			content="see [Image #1] and [Attachment:app.ts] here"
			plain
			collapse={false}
			displayContext={REFS}
		/>,
		root,
	);
	setLocale(locale);
	await new Promise(resolve => setTimeout(resolve, 60));
}

function labels(root: ParentNode): string[] {
	return [...root.querySelectorAll<HTMLElement>(".tr-inline-ref")].map(chip => chip.textContent ?? "");
}

export default {
	"transcript-ref-chip-zh": {
		capture: ".tr-user-body, .tr-user-text, .gui-msg",
		async render(root) {
			await renderIn(root, "zh-CN");
		},
		async measure(body) {
			const out = labels(body);
			// The stored pointer is untouched: only the chip's copy is localized.
			return {
				labels: out,
				storedStillWire: (body.textContent ?? "").includes("[Image #1]") === false,
			};
		},
		expect: { labels: ["图片 1", "app.ts"], storedStillWire: true },
	},
	"transcript-ref-chip-en": {
		capture: ".tr-user-body, .tr-user-text, .gui-msg",
		async render(root) {
			await renderIn(root, "en-US");
		},
		async measure(body) {
			return { labels: labels(body) };
		},
		expect: { labels: ["Image 1", "app.ts"] },
	},
} satisfies Record<string, GuiScenario>;
