/**
 * A room's settings dialog.
 *
 * Two things must be true at a glance: the shared notice reads as the whole
 * room's instruction (not a member's persona), and "who answers" offers the
 * four rules with the chosen one visibly selected.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { RoomSettingsDialog } from "../../src/plugins/bot-lane/room-settings";

const room = {
	id: "design",
	name: "设计组",
	memberIds: ["hagen", "leo", "dan"],
	members: [
		{ id: "hagen", name: "Hagen·统筹" },
		{ id: "leo", name: "Leo·研发" },
		{ id: "dan", name: "蛋总·HR" },
	],
	bulletin: "只在工作日回复。跨模块的改动先找 Hagen 编排。",
	responder: { kind: "member" as const, botId: "hagen" },
};

const host = (
	<div style={{ width: 900, height: 760, background: "var(--color-background)" } as CSSProperties}>
		<RoomSettingsDialog rpc={{ request: async () => room } as never} room={room} open onClose={() => {}} />
	</div>
);

const scenarios = {
	"bot-room-settings": {
		async render(root: HTMLElement) {
			await mount(host, root);
		},
		async measure(body: ParentNode) {
			const dialog = body.querySelector<HTMLElement>(".gui-bot-settings");
			const rules = dialog ? [...dialog.querySelectorAll<HTMLElement>("[data-rule]")] : [];
			const selected = rules.find(rule => rule.getAttribute("aria-checked") === "true");
			const picker = dialog?.querySelector<HTMLSelectElement>("select");
			return {
				elements: {
					dialog: readElement(dialog),
					notice: readElement(dialog?.querySelector(".gui-bot-settings-textarea") ?? null),
					firstRule: readElement(rules[0] ?? null),
				},
				rules: rules.map(rule => rule.dataset.rule ?? ""),
				selectedRule: selected?.dataset.rule ?? null,
				// The member rule names a bot, so a picker must be present with the
				// room's own members as its options.
				pickerOptions: picker ? [...picker.options].map(option => option.value) : [],
				noticeText: (dialog?.querySelector<HTMLTextAreaElement>(".gui-bot-settings-textarea")?.value ?? "").slice(0, 12),
			};
		},
		expect: {
			// The notice needs room to read a real sentence, not a one-line field.
			notice: { "box.h": { min: 60 } },
			dialog: { "box.w": { min: 300 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
