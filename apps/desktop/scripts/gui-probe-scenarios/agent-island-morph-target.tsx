/**
 * The island-to-panel morph moves the AVATAR, not the pill.
 *
 * This exists because the pill was named once and it looked wrong: naming the
 * whole 40px control made the transition read as a rectangle stretching into the
 * panel's identity band, carrying the island's own text with it. The gesture
 * says "this face is now the panel's head", so the face is what should travel —
 * same identity at both ends, a short hop, no text.
 *
 * A screenshot cannot settle which element carries the name (both are small
 * faces in a busy header), and CSS `view-transition-name` is invisible to
 * `getComputedStyle`. So the scenario reads the inline style — the same way
 * `morphSurfaceFrom` sets it — off both ends, and checks that nothing else in
 * the pane claims the name. Two elements with one name make the browser pair
 * neither, which is the "sometimes it just fades" failure.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox } from "../gui-probe-helpers";

const NAME = "agent-island-surface";

/** An island and a panel head, laid out the way the shell mounts them. */
function scene(): React.ReactNode {
	return (
		<div style={{ display: "flex", gap: 16, padding: 16, background: "var(--bg)" } as CSSProperties}>
			<div className="gui-agent-island">
				<span className="gui-agent-island-avatar">
					<span className="gui-agent-avatar" style={{ width: 28, height: 28, display: "block" }} />
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-name">Forge</span>
				</span>
			</div>
			<div className="gui-pane-right--inner" style={{ width: 320 } as CSSProperties}>
				<div className="gui-agent-info-head">
					<span className="gui-agent-avatar" style={{ width: 64, height: 64, display: "block" }} />
					<span className="gui-agent-info-identity">
						<span className="gui-agent-info-name">Forge</span>
					</span>
				</div>
			</div>
		</div>
	);
}

const scenarios = {
	"agent-island-morph-target": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(scene(), root);
			// `morphSurfaceFrom` writes the name inline on the element it moves;
			// do the same to both ends so the measurement reflects the transition
			// rather than the resting state.
			const origin = root.querySelector<HTMLElement>(".gui-agent-island-avatar");
			const destination = root.querySelector<HTMLElement>(".gui-agent-info-head > .gui-agent-avatar");
			if (origin) origin.style.viewTransitionName = NAME;
			if (destination) destination.style.viewTransitionName = NAME;
		},
		async measure(body: ParentNode) {
			const origin = body.querySelector<HTMLElement>(".gui-agent-island-avatar");
			const destination = body.querySelector<HTMLElement>(".gui-agent-info-head > .gui-agent-avatar");
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const head = body.querySelector<HTMLElement>(".gui-agent-info-head");
			// Everything that carries the name, so a second claimant is visible.
			const named = [...body.querySelectorAll<HTMLElement>("*")].filter(
				node => node.style.viewTransitionName === NAME,
			);
			return {
				namedCount: named.length,
				namedClasses: named.map(node => node.className),
				originIsAvatar: origin !== null && named.includes(origin),
				destinationIsAvatar: destination !== null && named.includes(destination),
				// The pill and the head must NOT carry it — that was the bug.
				pillNamed: pill !== null && pill.style.viewTransitionName === NAME,
				headNamed: head !== null && head.style.viewTransitionName === NAME,
				// A face-to-face move is a size step, not a slab stretch: 28 → 64.
				originSize: readBox(origin)?.w ?? null,
				destinationSize: readBox(destination)?.w ?? null,
				// The copy stays behind on the island; it must not be inside the
				// shared element or it would travel too.
				copyInsideShared: (() => {
					const copy = body.querySelector<HTMLElement>(".gui-agent-island-copy");
					return copy !== null && origin !== null ? origin.contains(copy) : false;
				})(),
			};
		},
		expect: {
			// Exactly two claimants, both faces: one leaving, one arriving.
			namedCount: 2,
			originIsAvatar: true,
			destinationIsAvatar: true,
			pillNamed: false,
			headNamed: false,
			originSize: 28,
			destinationSize: 64,
			copyInsideShared: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
