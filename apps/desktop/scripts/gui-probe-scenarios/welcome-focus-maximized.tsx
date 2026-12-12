/**
 * Focus mode on the empty-state composer: ⌘⇧E must MAXIMIZE the input.
 *
 * The bug this pins down: `.gui-welcome[data-focused]` stretched the inner
 * column and the composer frame inside it, but the form between them kept its
 * content height — so the card stayed small and the extra space went unused.
 * A screenshot alone would show "a card in a big surface"; the assertion is
 * geometric: the input card has to occupy most of the surface's height, and
 * the focused textarea has to be far taller than its resting three rows.
 */
import type { CSSProperties } from "react";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

/**
 * A daemon that answers the two reads the welcome composer makes: the model
 * catalog and one model's ladder. Nothing here is persisted — the composer
 * only needs the answers to paint.
 */
const rpc = {
	request: async (method: string, params?: unknown) => {
		if (method === "models.listAvailable") {
			return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock", efforts: ["low", "high"] }];
		}
		if (method === "models.detail") {
			const id = (params as { id?: string } | undefined)?.id ?? "";
			return { id, efforts: ["low", "high", "max"], defaultLevel: "high" };
		}
		if (method === "models.list") return [];
		if (method === "git.branches") return { error: "not a repository" };
		return null;
	},
	addEventListener: () => () => {},
} as never;

const scene = (focused: boolean) => (
	// HeroComposer renders `.gui-welcome` itself, so this is only the seat the
	// chat shell would give it: a sized box, no centring (a centred column
	// child would shrink-to-fit instead of filling the surface).
	<div style={{ width: 1000, height: 620, background: "var(--color-surface)" } as CSSProperties}>
		<HeroComposer onSubmit={() => {}} rpc={rpc} presetModelId="mock/alpha" focused={focused} />
	</div>
);

const scenarios = {
	"welcome-focus-maximized": {
		capture: ".gui-welcome",
		async render(root) {
			await mount(scene(true), root);
			await sleep(420);
		},
		measure(body: ParentNode) {
			const surface = body.querySelector<HTMLElement>(".gui-welcome");
			const frame = body.querySelector<HTMLElement>(".gui-welcome-input");
			const editor = body.querySelector<HTMLElement>(".gui-welcome .cm-content");
			const surfaceBox = surface?.getBoundingClientRect();
			const frameBox = frame?.getBoundingClientRect();
			return {
				elements: {
					frame: readElement(frame),
					editor: readElement(editor),
				},
				// The decided number: how much of the surface the card actually
				// fills. Under ~0.7 the input is not "maximized", it is just a
				// card sitting in a large empty state.
				fill: surfaceBox && frameBox ? Math.round((frameBox.height / surfaceBox.height) * 100) / 100 : 0,
			};
		},
		expect: {
			fill: { min: 0.7 },
			// A maximized composer gives the editor hundreds of pixels; three
			// resting rows are ~62px, so this fails if the form stopped growing.
			editor: { "box.h": { min: 260 } },
			frame: { "box.h": { min: 380 } },
		},
	},
	// The same surface at rest, so the numbers above are a comparison rather
	// than an absolute: focus mode must ADD height, not merely render one card.
	"welcome-rest-comparison": {
		capture: ".gui-welcome",
		async render(root) {
			await mount(scene(false), root);
			await sleep(420);
		},
		measure(body: ParentNode) {
			const frame = body.querySelector<HTMLElement>(".gui-welcome-input");
			return {
				elements: { frame: readElement(frame) },
				fill: 0,
			};
		},
		expect: {
			// Unfocused, the card is its content height — well under half.
			frame: { "box.h": { max: 320 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
