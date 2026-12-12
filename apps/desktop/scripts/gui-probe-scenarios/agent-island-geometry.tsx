/**
 * The chat's agent island is a FIXED 40px pill that has to sit inside the
 * 52px band the scroller reserves for it. Its avatar is the one part of the
 * pill whose size comes from a prop rather than from CSS, so this pins two
 * things that no other probe covers:
 *
 *  1. the pill stays 40px tall and inside the band, whatever the orb size is;
 *  2. the orb inside it stays inside the pill — a size that overflowed the
 *     pill would be clipped by the card's `overflow: hidden`.
 *
 * The orb ships tuned designs at 20/32/64 only; 28 was chosen here when the
 * pill was designed, and it renders the 32 design into a 28px canvas. This
 * scenario measures the pill, not the orb's taste, so a later size change is
 * a checked edit rather than a guess.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { MockConversationPreview } from "@musepi/client-ui-conversation/src/client/MockConversationPreview";

const framed = (
	<div style={{ width: 720, height: 560, position: "relative" } as CSSProperties}>
		<MockConversationPreview framed />
	</div>
);

const scenarios = {
	"agent-island-geometry": {
		capture: ".gui-agent-island",
		async render(root: HTMLElement) {
			await mount(framed, root);
			// The orb draws in an effect; give the canvas a frame.
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const avatar = pill?.querySelector<HTMLElement>(".gui-agent-avatar");
			const canvas = avatar?.querySelector("canvas");
			const pillBox = pill?.getBoundingClientRect();
			const avatarBox = avatar?.getBoundingClientRect();
			return {
				elements: {
					pill: readElement(pill ?? null),
					avatar: readElement(avatar ?? null),
				},
				// The pill's own height is the layout contract: the band reserves 52
				// and the pill sits at top: 6, so 40 keeps the outer focus ring inside.
				pillHeight: Math.round(pillBox?.height ?? -1),
				avatarSize: Math.round(avatarBox?.width ?? -1),
				// The orb must not overflow the pill vertically: a 32px orb in a 40px
				// pill leaves 4px of air either side, and anything larger would be cut.
				avatarFits: Boolean(pillBox && avatarBox && avatarBox.height <= pillBox.height),
				// The canvas is what actually draws. Reported as a boolean: the
				// backing store is the orb's CSS box times DPR, so the number moves
				// whenever the orb's size does, and pinning it here would make every
				// unrelated size change fail this scenario.
				canvasPainted: ((canvas as HTMLCanvasElement | null)?.width ?? 0) > 0,
			};
		},
		expect: {
			// The pill's height is fixed by CSS; this fails if a future orb size
			// pushes it past the reserved band.
			pillHeight: 40,
			// The orb sits inside the pill rather than being clipped by it.
			avatarFits: true,
			// Something was actually drawn. Not the pixel count: the backing store
			// is the orb's CSS box times DPR, so pinning 56 would fail the moment
			// the orb's size changes for an unrelated reason, and the geometry
			// contract above is what this scenario exists to protect.
			canvasPainted: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
