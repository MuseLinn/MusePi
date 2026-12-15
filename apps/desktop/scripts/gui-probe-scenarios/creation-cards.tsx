/**
 * Creation start-from cards (#W302): the real StartFromPicker — startcards
 * and template rows are static content cards and must wear the solid
 * raised face, not the glass tint. Asserts the card background resolves
 * opaque (alpha 1) in the light theme.
 */
import type { RpcClient } from "@musepi/client-core";
import { StartFromPicker } from "@musepi/client-ui-composer/src/composer/start-from-picker";
import { useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep } from "../gui-probe-helpers";

const rpc = {
	request: async (method: string) => {
		if (method === "creation.templates.bundled") {
			return {
				templates: [
					{
						id: "deck-1",
						tab: "deck",
						title: { en: "Quarterly deck", zh: "季度演示" },
						description: { en: "Slides", zh: "幻灯片" },
					},
				],
			};
		}
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

function Picker(): React.ReactNode {
	const [value, setValue] = useState<string | null>(null);
	return <StartFromPicker rpc={rpc} value={value} onChange={setValue} tab="deck" />;
}

export default {
	"creation-startfrom-cards": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 640, padding: 24 }}>
					<Picker />
				</div>,
				root,
			);
			await sleep(400);
			return undefined;
		},
		async measure(body: ParentNode) {
			const card = body.querySelector<HTMLElement>(".gui-creation-startcard");
			const bg = card ? getComputedStyle(card).backgroundColor : "";
			// oklch with a slash alpha, rgba() with a 4th channel, else opaque.
			const slashAlpha = bg.split("/")[1]?.trim().replace(")", "");
			const parts = bg.match(/[\d.]+/g)?.map(Number) ?? [];
			const alpha = slashAlpha ? Number(slashAlpha) : bg.startsWith("rgba") ? (parts[3] ?? 1) : 1;
			return {
				cards: countAll(body, ".gui-creation-startcard"),
				rows: countAll(body, ".gui-creation-template-row"),
				cardBgAlpha: alpha,
				cardBg: bg,
			};
		},
		expect: {
			cards: { min: 1 },
			cardBgAlpha: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
