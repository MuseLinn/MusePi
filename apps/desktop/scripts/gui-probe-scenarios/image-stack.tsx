import { ImageCardStack } from "@musepi/client-core/src/components/transcript/image-card-stack";
/**
 * The image stack, in the places it actually appears.
 *
 * The user's own pictures and the model's produced pictures both use the same
 * stacked card — one card when there is one, a fan when there are several — so
 * a message with four screenshots reads as one attachment rather than four
 * full-width images pushing the conversation apart.
 *
 * Measured: the stack keeps its compact size, the cards overlap (a stack, not a
 * column), and the count badge exists once there is more than one.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

/** 1×1 PNGs, so the cards resolve without a host. */
const PNG =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const items = (count: number) =>
	Array.from({ length: count }, (_, index) => ({ src: PNG, alt: `picture ${index + 1}`, dead: false }));

const stack = (count: number) => (
	<div style={{ width: 420, padding: 20, background: "var(--bg)" } as CSSProperties}>
		<ImageCardStack items={items(count)} onOpen={() => {}} />
	</div>
);

export default {
	"image-stack-many": {
		// The stack itself, not the page: a 240px card stack captured inside a
		// full-height div measures the div, not the thing under test.
		capture: ".tr-img-stack",
		async render(root: HTMLElement) {
			await mount(stack(4), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const cards = [...body.querySelectorAll<HTMLElement>(".tr-img-stack-card")];
			const boxes = cards.map(card => card.getBoundingClientRect());
			const target = body.querySelector<HTMLElement>(".tr-img-stack")?.getBoundingClientRect();
			// A STACK is one box: the cards fan INSIDE the frame by a few pixels of
			// lift per layer (`pos * 12`), so "inside" has to allow that offset —
			// a 2px tolerance called a correct fan an overflow.
			const insideFrame = boxes.every(
				box => !target || (box.top >= target.top - 24 && box.bottom <= target.bottom + 24),
			);
			const sameCentre = boxes.length > 1 && Math.abs(boxes[0]!.top - boxes[1]!.top) < 120;
			return {
				elements: { stack: readElement(body.querySelector(".tr-img-stack")), card: readElement(cards[0] ?? null) },
				cards: cards.length,
				// Every card is stacked in the same small frame…
				insideFrame,
				sameCentre,
				// …and the count badge exists only when there is more than one.
				hasCount: body.querySelector(".tr-img-stack-count") !== null,
				stackHeight: Math.round(target?.height ?? 0),
			};
		},
		expect: {
			cards: 4,
			insideFrame: true,
			sameCentre: true,
			hasCount: true,
		},
	},
} satisfies Record<string, GuiScenario>;
