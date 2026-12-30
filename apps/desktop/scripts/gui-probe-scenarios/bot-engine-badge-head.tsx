import { BotEngineBadge } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
/**
 * Engine badge in the chat-head pill (BotEngineBadge after the island
 * name, dsbot header.js parity) and beside names on compact faces.
 *
 * The badge is an inline companion of the NAME — 15px disc on the name
 * line — never a face corner mark: island faces stay badge-free (#W231),
 * and a built-in bot (no `engine` binding) renders nothing.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function scene(): ReactNode {
	return (
		<div
			style={
				{
					width: 640,
					padding: 28,
					display: "flex",
					flexDirection: "column",
					gap: 28,
					background: "var(--color-background)",
					color: "var(--color-text)",
				} as CSSProperties
			}
		>
			{/* Island-shaped head: face (mark-free) + name line + engine badge. */}
			<div
				className="gui-agent-island"
				data-engine-head="bound"
				style={{ display: "flex", alignItems: "center", gap: 10 }}
			>
				<span className="gui-agent-island-avatar">
					<AgentAvatar state="listening" preset="pet" style="heart" size={28} seed="chief" tint="#7c5cd6" />
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-line">
						<span className="gui-agent-island-name">Whale·主理人</span>
						<BotEngineBadge engine="local:claude" />
					</span>
				</span>
			</div>
			{/* Built-in bot (no engine binding): no badge after the name. */}
			<div
				className="gui-agent-island"
				data-engine-head="builtin"
				style={{ display: "flex", alignItems: "center", gap: 10 }}
			>
				<span className="gui-agent-island-avatar">
					<AgentAvatar state="listening" preset="pet" style="heart" size={28} seed="fangxu" tint="#5b8def" />
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-line">
						<span className="gui-agent-island-name">方叙·编导</span>
						<BotEngineBadge engine={undefined} />
					</span>
				</span>
			</div>
			{/* Monogram fallback (custom engine id ships no LobeHub brand mark). */}
			<div
				className="gui-agent-island"
				data-engine-head="mono"
				style={{ display: "flex", alignItems: "center", gap: 10 }}
			>
				<span className="gui-agent-island-avatar">
					<AgentAvatar state="listening" preset="pet" style="heart" size={28} seed="leo" tint="#3da35d" />
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-line">
						<span className="gui-agent-island-name">Leo·研发</span>
						<BotEngineBadge engine="local:my-agent" />
					</span>
				</span>
			</div>
		</div>
	);
}

function headGeometry(head: Element | null | undefined) {
	const badge = head?.querySelector<HTMLElement>("[data-bot-engine-badge]");
	const name = head?.querySelector<HTMLElement>(".gui-agent-island-name");
	const b = badge?.getBoundingClientRect();
	const n = name?.getBoundingClientRect();
	if (!badge || !b || !n) return { present: false };
	return {
		present: true,
		discW: Math.round(b.width),
		discH: Math.round(b.height),
		gapAfterName: Math.round(b.left - n.right),
		sameLine: Math.abs(b.top + b.height / 2 - (n.top + n.height / 2)) < 10,
	};
}

export default {
	"engine badge in chat head": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(scene(), root);
			await sleep(200);
			return undefined;
		},
		measure() {
			const bound = headGeometry(document.querySelector("[data-engine-head='bound']"));
			const builtin = headGeometry(document.querySelector("[data-engine-head='builtin']"));
			const mono = headGeometry(document.querySelector("[data-engine-head='mono']"));
			const monoText =
				document.querySelector("[data-engine-head='mono'] .gui-bot-engine-badge-mono")?.textContent ?? "";
			return {
				boundPresent: bound.present,
				boundDiscW: bound.present ? bound.discW : -1,
				boundDiscH: bound.present ? bound.discH : -1,
				boundGapAfterName: bound.present ? bound.gapAfterName : -1,
				boundSameLine: bound.present ? bound.sameLine : false,
				builtinPresent: builtin.present,
				monoPresent: mono.present,
				monoDiscW: mono.present ? mono.discW : -1,
				monoText,
				// The island faces themselves stay mark-free (#W231): no
				// corner badge anywhere in this head scene.
				islandFaceBadgeCount: document.querySelectorAll(".gui-agent-island-avatar .gui-agent-avatar-badge").length,
			};
		},
		expect: {
			boundPresent: true,
			boundDiscW: { min: 18, max: 20 },
			boundDiscH: { min: 18, max: 20 },
			boundGapAfterName: { min: 2, max: 12 },
			boundSameLine: true,
			builtinPresent: false,
			monoPresent: true,
			monoDiscW: { min: 18, max: 20 },
			monoText: "MA",
			islandFaceBadgeCount: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
