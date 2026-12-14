/**
 * The main bot's crown and the pinned default expression, rendered.
 *
 * Frame 1 is the lane row's shape: the main bot's face carries the crown
 * disc (AgentAvatar badge="crown") and a pinned mood, beside a plain bot
 * whose face derives from live state. Frame 2 is the look picker's new
 * bottom row: the automatic chip plus one tile per pinned mood, the
 * current face wearing each.
 */
import type { ReactNode } from "react";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { BotAppearancePicker } from "@musepi/client-ui-agents/src/client/appearance";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const row = (main: boolean): ReactNode => (
	<div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px" }}>
		<span style={{ position: "relative", display: "inline-flex" }}>
			<AgentAvatar
				state="working"
				pinnedMood={main ? "waiting" : undefined}
				badge={main ? "crown" : undefined}
				size={40}
				seed={main ? "chief" : "plain"}
				tint={main ? "#D9A441" : "#7A9CC4"}
			/>
		</span>
		<span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
			<span style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
				{main ? "Chief" : "Scout"}
				{main ? (
					<span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>主 Bot</span>
				) : null}
			</span>
			<span style={{ color: "var(--color-text-muted)", fontSize: 12 }}>
				{main ? "pinned: waiting" : "automatic"}
			</span>
		</span>
	</div>
);

const scenarios = {
	"avatar-badge-row": {
		async render(root: HTMLElement) {
			await mount(
				<div className="gui-side-panel" style={{ width: 340, padding: 8 }}>
					{row(true)}
					{row(false)}
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const badges = body.querySelectorAll(".gui-agent-avatar-badge").length;
			const moods = Array.from(body.querySelectorAll<HTMLElement>(".gui-agent-avatar")).map(node =>
				node.getAttribute("data-agent-mood"),
			);
			return { badges, moods };
		},
		expect: {
			badges: 1,
			moods: ["waiting", "working"],
		},
	},
	"avatar-mood-picker": {
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 420, padding: 12 }}>
					<BotAppearancePicker
						preset="orbs"
						seed="chief"
						color="#D9A441"
						mood="waiting"
						onPickMood={() => {}}
						onPickPreset={() => {}}
						onPickColor={() => {}}
						onRandom={() => {}}
					/>
				</div>,
				root,
			);
		},
		async measure(body: ParentNode) {
			const moods = Array.from(body.querySelectorAll<HTMLElement>("[data-bot-mood]")).map(node =>
				node.getAttribute("data-bot-mood"),
			);
			const auto = body.querySelector("[data-bot-mood-auto]") !== null;
			const active = body.querySelector("[data-bot-mood='waiting']")?.className.includes("--active") ?? false;
			return { moods, auto, active };
		},
		expect: {
			auto: true,
			active: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
