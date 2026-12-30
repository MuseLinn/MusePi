/**
 * A posted `@Name` renders as a chip, and only becomes a button where a roster
 * exists.
 *
 * Two failure modes this pins, both invisible to a unit test that checks text:
 *   - the chip reads as a piece of CONTENT (accent filled, like an image ref)
 *     when it names a person;
 *   - a chip looks clickable where the host cannot resolve it (peer, export,
 *     workbench session), which is a dead control the reader only discovers by
 *     clicking.
 */
import { UserMsgContent } from "@musepi/client-core/src/components/transcript/transcript-content";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const TEXT = "让 @阮青 看一下这版，@鲸娘 也过一眼。";

function frame(onOpenBot?: (name: string) => void) {
	return (
		<div className="gui-transcript" style={{ width: 640, padding: "12px 20px" }}>
			<div className="tr-root" data-message-layout="bubble">
				<div className="tr-row tr-row--user">
					<div className="tr-body">
						<UserMsgContent content={TEXT} plain={false} collapse={false} onOpenBot={onOpenBot} />
					</div>
				</div>
			</div>
		</div>
	);
}

async function measure(body: ParentNode) {
	const chips = [...body.querySelectorAll<HTMLElement>(".tr-inline-ref--bot")];
	const buttons = chips.filter(c => c.tagName === "BUTTON");
	const spans = chips.filter(c => c.tagName === "SPAN");
	const first = chips[0];
	const cs = first ? getComputedStyle(first) : null;
	return {
		chipCount: chips.length,
		buttonCount: buttons.length,
		spanCount: spans.length,
		// A chip is inline: it must not break the sentence into blocks.
		chipDisplay: cs?.display ?? "",
		chipCursor: cs?.cursor ?? "",
		// The label is the name, without the sigil (the chip reads "@name").
		labels: chips.map(c => c.textContent ?? ""),
	};
}

export default {
	// Where a roster exists: every mention is a real button.
	"mention-chip-actionable": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(
				frame(() => undefined),
				root,
			);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			return await measure(body);
		},
		expect: {
			chipCount: 2,
			buttonCount: 2,
			spanCount: 0,
			chipCursor: "pointer",
			// The sigil is the chip; the label is the name.
			labels: ["阮青", "鲸娘"],
		},
	},
	// No roster (peer / export / workbench): the same chips, inert, and they must
	// not wear the pointer cursor that would claim otherwise.
	"mention-chip-inert": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(frame(undefined), root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			return await measure(body);
		},
		expect: {
			chipCount: 2,
			buttonCount: 0,
			spanCount: 2,
		},
	},
} satisfies Record<string, GuiScenario>;
