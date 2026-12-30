import { BotDirectMessageButton } from "@musepi/client-ui-agents/src/client/BotDirectMessageButton";
/**
 * The private-chat entry that lives in a bot's own conversation.
 *
 * What this must prove is that the picker is a menu over the header, not a
 * panel: it must sit under its trigger, stay narrow, and list peers with a
 * face each — a full-width drawer would read as leaving the conversation.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const peers = [
	{ id: "leo", name: "Leo·研发" },
	{ id: "dan", name: "蛋总·HR" },
	{ id: "fangxu", name: "方叙·编导" },
];

const host = (
	<div
		style={
			{
				width: 520,
				height: 260,
				position: "relative",
				background: "var(--color-background)",
				padding: "12px 16px",
			} as CSSProperties
		}
	>
		<div style={{ display: "flex", justifyContent: "flex-end" }}>
			<BotDirectMessageButton
				rpc={{ request: async () => ({ ok: true }) } as never}
				fromBotId="hagen"
				others={peers}
			/>
		</div>
	</div>
);

const scenarios = {
	"bot-direct-message": {
		capture: "body > div",
		async render(root: HTMLElement) {
			await mount(host, root);
			const trigger = root.querySelector<HTMLElement>("[data-bot-action='direct-message']")!;
			trigger.click();
			await new Promise(resolve => setTimeout(resolve, 80));
		},
		async measure(body: ParentNode) {
			const menu = body.querySelector<HTMLElement>(".gui-dm-menu");
			const items = menu ? Array.from(menu.querySelectorAll<HTMLElement>("[data-dm-peer]")) : [];
			const trigger = body.querySelector<HTMLElement>("[data-bot-action='direct-message']");
			const triggerBox = trigger?.getBoundingClientRect();
			const menuBox = menu?.getBoundingClientRect();
			return {
				elements: {
					trigger: readElement(trigger),
					menu: readElement(menu),
					firstItem: readElement(items[0] ?? null),
				},
				peers: items.map(item => item.dataset.dmPeer ?? ""),
				// A menu opens BELOW and right-aligned to its trigger; a drawer would
				// not be anchored at all.
				belowTrigger: Boolean(triggerBox && menuBox && menuBox.top >= triggerBox.bottom - 1),
				rightAligned: Boolean(triggerBox && menuBox && Math.abs(menuBox.right - triggerBox.right) < 2),
				itemsHaveFaces: items.every(item => item.querySelector(".gui-dm-face") !== null),
			};
		},
		expect: {
			// Narrow enough to read as a menu beside the conversation, and tall
			// enough for three peers to be tappable.
			menu: { "box.w": { min: 160, max: 300 } },
			firstItem: { "box.h": { min: 24 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
