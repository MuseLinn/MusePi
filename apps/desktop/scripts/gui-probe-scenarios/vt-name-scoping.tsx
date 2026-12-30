import { withViewTransition } from "@musepi/client-core/src/lib/view-transition";
/**
 * View-transition name scoping: a name exists only under its own gesture's
 * class, never under the generic transition window.
 *
 * Reported defects this pins: during the bot-pin morph the composer flickered
 * (its `composer-surface` name matched every transition, so the browser
 * cross-faded its top-layer group while the root stayed surface-only), and
 * during the command palette's one-take the bot faces and the composer stayed
 * crisp over the washed-out page (permanent `bot-face-*` names plus the
 * generic-window composer/island names capture into the top layer of ANY
 * morph). Each entry runs one real transition (Chromium has the API) and
 * reads the computed names mid-window; classes are retained synchronously by
 * the helper, so the read lands inside the window.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

/**
 * W444: the island segment below mounts BOTH ends at once — the state the
 * opening morph's NEW snapshot really has (the island stays mounted behind
 * the open panel). CSS must name only the panel head; the island avatar is
 * named inline by `morphSurfaceFrom` for the OLD snapshot only. A CSS name on
 * the island avatar would put two `agent-island-surface` claimants in one
 * snapshot and Chromium skips the whole transition.
 */
function scene(variant: "both" | "island-only" | "head-only" = "both"): React.ReactNode {
	return (
		<div style={{ display: "flex", gap: 16, padding: 16, background: "var(--bg)" } as CSSProperties}>
			<div className="gui-composer-wrap" style={{ width: 200, height: 80 } as CSSProperties} />
			{variant !== "head-only" ? (
				<div className="gui-agent-island">
					<span className="gui-agent-island-avatar">
						<span className="gui-agent-avatar" style={{ width: 28, height: 28, display: "block" }} />
					</span>
				</div>
			) : null}
			{variant !== "island-only" ? (
				<div className="gui-pane-right--inner" style={{ width: 200 } as CSSProperties}>
					<div className="gui-agent-info-head">
						<span className="gui-agent-avatar" style={{ width: 64, height: 64, display: "block" }} />
					</div>
				</div>
			) : null}
			{/* A bot face exactly as panel.tsx renders it: permanent inline name. */}
			<span
				data-bot-face="bot-b"
				style={{ viewTransitionName: "bot-face-bot-b", width: 32, height: 32, display: "block" } as CSSProperties}
			/>
		</div>
	);
}

function computedName(selector: string): string {
	const el = document.querySelector<HTMLElement>(selector);
	return el ? getComputedStyle(el).viewTransitionName : "missing";
}

let measured: Record<string, string> = {};

async function drive(
	root: HTMLElement,
	extraClass?: string,
	variant: "both" | "island-only" | "head-only" = "both",
): Promise<void> {
	measured = {};
	await mount(scene(variant), root);
	withViewTransition(() => {}, { surfaceOnly: true, ...(extraClass ? { extraClass } : {}) });
	measured = {
		composer: computedName(".gui-composer-wrap"),
		islandAvatar: computedName(".gui-agent-island-avatar"),
		headAvatar: computedName(".gui-agent-info-head > .gui-agent-avatar"),
		botFace: computedName("[data-bot-face]"),
	};
	await sleep(450);
}

const entry = (
	extraClass: string | undefined,
	expect: Record<string, string>,
	variant: "both" | "island-only" | "head-only" = "both",
) => ({
	capture: "viewport",
	async render(root: HTMLElement) {
		await drive(root, extraClass, variant);
	},
	measure() {
		return measured;
	},
	expect,
});

export default {
	// The palette morph's shape: surface-only, no gesture class of its own
	// for these elements. NOTHING but the palette surface may be named.
	"vt-names-palette-like": entry(undefined, {
		composer: "none",
		islandAvatar: "none",
		headAvatar: "none",
		botFace: "none",
	}),
	// Focus toggle: only the composer travels.
	"vt-names-focus": entry("gui-vt-focus", {
		composer: "composer-surface",
		islandAvatar: "none",
		headAvatar: "none",
		botFace: "none",
	}),
	// Island morph, both ends mounted (the opening morph's new snapshot):
	// the island avatar is NOT named in CSS (the origin's name is inline for
	// the old snapshot only), so only the panel head claims the name.
	"vt-names-agent-island": entry(
		"gui-vt-agent-island",
		{
			composer: "none",
			islandAvatar: "none",
			headAvatar: "agent-island-surface",
			botFace: "none",
		},
		"both",
	),
	// Island morph, destination end alone (the closed panel has no head).
	"vt-names-agent-island-head": entry(
		"gui-vt-agent-island",
		{
			composer: "none",
			islandAvatar: "missing",
			headAvatar: "agent-island-surface",
			botFace: "none",
		},
		"head-only",
	),
	// Bot pin: only the bot faces travel.
	"vt-names-bot-pin": entry("gui-vt-bot-pin", {
		composer: "none",
		islandAvatar: "none",
		headAvatar: "none",
		botFace: "bot-face-bot-b",
	}),
} satisfies Record<string, GuiScenario>;
