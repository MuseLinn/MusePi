/**
 * A brand-new bot's first screen — the "what am I for" step inside its own
 * conversation.
 *
 * The failure this guards against is not cosmetic: a bot created here opened
 * onto an empty transcript with nothing to click, so its identity note stayed
 * empty and it answered as a generic assistant. The reference clients ask this
 * question under a new bot's greeting.
 *
 * What is measured: the block is centred and bounded (a door, not a banner over
 * a blank column), the sentence field has room to read, and the action is
 * content-sized so it does not read as the form's purpose. The behavioural
 * half — that it writes ONE persona part — is a unit test, not a screenshot.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { BotIntro } from "../../src/components/BotIntro";

const rpc = { request: async () => ({ ok: true }) } as never;

/** The transcript column the empty slot is drawn inside. */
const host = (element: React.ReactNode) => (
	<div
		className="gui-chat-column"
		style={{ width: 640, height: 620, background: "var(--color-surface)", display: "flex" } as CSSProperties}
	>
		{element}
	</div>
);

const scenarios = {
	"bot-intro": {
		async render(root: HTMLElement) {
			await mount(host(<BotIntro rpc={rpc} bot={{ botId: "hagen", name: "Hagen·统筹" }} hasMessages={false} />), root);
		},
		async measure(body: ParentNode) {
			const intro = body.querySelector<HTMLElement>(".gui-bot-intro");
			const field = body.querySelector<HTMLInputElement>(".gui-bot-intro-input");
			const action = body.querySelector<HTMLElement>(".gui-bot-intro-form button");
			const column = body.querySelector<HTMLElement>(".gui-chat-column");
			const introBox = intro?.getBoundingClientRect();
			const columnBox = column?.getBoundingClientRect();
			return {
				elements: {
					intro: readElement(intro),
					face: readElement(body.querySelector(".gui-bot-intro-face")),
					field: readElement(field),
					action: readElement(action),
				},
				// Centred means the block's own centre sits on the column's.
				centred:
					introBox && columnBox
						? Math.abs((introBox.left + introBox.right) / 2 - (columnBox.left + columnBox.right) / 2) < 6
						: false,
				// The title names the bot, so the screen is recognisably about THAT
				// bot rather than "a bot".
				title: body.querySelector(".gui-bot-intro-title")?.textContent ?? "",
				// The action is disabled until there is something to save: a button
				// that writes an empty identity note is worse than no button.
				actionDisabled: action?.hasAttribute("disabled") ?? null,
				fieldWidth: Math.round(field?.getBoundingClientRect().width ?? 0),
				actionWidth: Math.round(action?.getBoundingClientRect().width ?? 0),
			};
		},
		expect: {
			// Bounded: a full-width strip over a blank column reads as a notice
			// nobody dismissed. 420 + padding is the ceiling.
			intro: { "box.w": { min: 240, max: 480 } },
			// A sentence needs room; 160 is two short words.
			field: { "box.w": { min: 160 }, "box.h": { min: 26 } },
			action: { "box.h": { min: 24 } },
			// The mark is the orb at one of the engine's tuned sizes (64). A
			// smaller box would be a different design rendered into it, which reads
			// as a denser, off-scale orb rather than a smaller one.
			face: { "box.w": { min: 64 }, "box.h": { min: 64 } },
		},
	},
	// A conversation that already has lines is not a first run: the block must
	// be absent rather than a permanent header over an ongoing chat.
	"bot-intro-after-first-message": {
		async render(root: HTMLElement) {
			await mount(host(<BotIntro rpc={rpc} bot={{ botId: "hagen", name: "Hagen·统筹" }} hasMessages />), root);
		},
		async measure(body: ParentNode) {
			return { present: body.querySelector(".gui-bot-intro") !== null };
		},
	},
	// Every other lane draws its own empty state; the bot intro must not leak
	// into a project session.
	"bot-intro-outside-the-lane": {
		async render(root: HTMLElement) {
			await mount(host(<BotIntro rpc={rpc} bot={null} hasMessages={false} />), root);
		},
		async measure(body: ParentNode) {
			return { present: body.querySelector(".gui-bot-intro") !== null };
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
