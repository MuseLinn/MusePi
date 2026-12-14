/**
 * Conversation-chrome faces carry NO corner marks.
 *
 * The island pill (single-bot face and room face stack) and the DM head
 * capsule are wayfinding chrome, not identity surfaces: the main bot's
 * crown disc used to render on the island face (ChatView passed
 * badge="crown" there), crowding a 28px face. Identity surfaces (tiles,
 * rows, panes, settings heads) keep the crown; these mounts must not.
 * The ChatView mount itself is pinned by avatar-badge-contract.test.ts;
 * this scenario frames the two shared face components the island and DM
 * head actually render through.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";
import { BotDmCapsule } from "@musepi/client-ui-agents/src/client/BotDirectMessageButton";
import { RoomFaceStack } from "@musepi/client-ui-agents/src/client/RoomFaceStack";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";

const bots = [
	{ id: "chief", name: "Whale·主理人", avatar: "pet/heart", color: "#7c5cd6" },
	{ id: "leo", name: "Leo·研发", avatar: "orbs", color: "#5b8def" },
];

function scene(): ReactNode {
	return (
		<div
			style={
				{
					width: 640,
					height: 300,
					padding: 28,
					display: "flex",
					flexDirection: "column",
					gap: 36,
					background: "var(--color-background)",
					color: "var(--color-text)",
				} as CSSProperties
			}
		>
			<div style={{ display: "flex", alignItems: "center", gap: 12 }}>
				<span className="gui-agent-island-avatar" data-island-face="">
					<AgentAvatar state="listening" preset="pet" style="heart" size={28} seed="chief" tint="#7c5cd6" />
				</span>
				<span>岛单 bot 头像（28px）</span>
			</div>
			<div style={{ display: "flex", alignItems: "center", gap: 12 }}>
				<RoomFaceStack members={bots} direct viewerId="chief" size={20} />
				<span>房间叠脸（岛 DM 对）</span>
			</div>
			<div style={{ display: "flex", alignItems: "center", gap: 12 }}>
				<BotDmCapsule bots={bots} />
				<span>DM 头胶囊</span>
			</div>
		</div>
	);
}

export default {
	"island and dm faces carry no badges": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(scene(), root);
			await sleep(250);
			return undefined;
		},
		measure() {
			return {
				islandBadgeCount: document.querySelectorAll("[data-island-face] .gui-agent-avatar-badge").length,
				roomStackBadgeCount: document.querySelectorAll(".gui-room-faces .gui-agent-avatar-badge").length,
				dmCapsuleBadgeCount: document.querySelectorAll(".gui-bot-dm-capsule .gui-agent-avatar-badge").length,
				islandFacePresent: document.querySelectorAll("[data-island-face] .gui-agent-avatar").length,
			};
		},
		expect: {
			islandBadgeCount: 0,
			roomStackBadgeCount: 0,
			dmCapsuleBadgeCount: 0,
			islandFacePresent: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
