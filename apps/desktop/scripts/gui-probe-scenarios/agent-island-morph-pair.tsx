import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
/**
 * W444: the island avatar → panel head avatar shared-element morph, run as a
 * REAL view transition (not a static naming fixture).
 *
 * Pins the contract that regressed: the island stays mounted behind the open
 * panel, so CSS must name ONLY the destination head. `morphSurfaceFrom`
 * names the island avatar inline for the OLD snapshot only and clears it
 * before the update; a CSS rule naming `.gui-agent-island-avatar` as well
 * puts two `agent-island-surface` claimants into the NEW snapshot and
 * Chromium drops the transition ("Unexpected duplicate view-transition-name").
 *
 * The scenario opens and closes the pair through the shared helpers and
 * samples the view-transition animations while the window is live.
 */
import { useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const NAME = "agent-island-surface";
const CLASS = "gui-vt-agent-island";

let measured: Record<string, unknown> = {};

function PairHost(): React.ReactNode {
	const [open, setOpen] = useState(false);
	// Handlers look the elements up on click: the panel head mounts only while
	// open, and the island avatar is always in the chat behind it.
	const openPair = (): void => {
		const island = document.querySelector<HTMLElement>(".gui-agent-island-avatar");
		morphSurfaceFrom(island, NAME, () => setOpen(true), { surfaceOnly: true, extraClass: CLASS });
	};
	const closePair = (): void => {
		const head = document.querySelector<HTMLElement>(".gui-agent-info-head > .gui-agent-avatar");
		const island = document.querySelector<HTMLElement>(".gui-agent-island-avatar");
		morphSurfaceBack(head, island, NAME, () => setOpen(false), { surfaceOnly: true, extraClass: CLASS });
	};
	return (
		<div style={{ display: "flex", gap: 24, padding: 24, alignItems: "flex-start" }}>
			<div className="gui-agent-island">
				<span className="gui-agent-island-avatar">
					<span className="gui-agent-avatar" style={{ width: 28, height: 28, display: "block" }} />
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-name">Kimi</span>
				</span>
			</div>
			<div className={`gui-pane-right--inner${open ? "" : " gui-pane-right--inner--closed"}`} style={{ width: 320 }}>
				<div className="gui-bot-manage">
					<header className="gui-agent-info-head gui-bot-manage-head" data-bot-face="punk">
						<span
							className="gui-agent-avatar gui-bot-settings-face--pop"
							style={{ width: 72, height: 72, display: "block" }}
						/>
						<span className="gui-agent-info-identity">
							<span className="gui-agent-info-name">Kimi</span>
						</span>
					</header>
				</div>
			</div>
			<button type="button" data-pair-open="" onClick={openPair} style={{ display: "none" }}>
				open
			</button>
			<button type="button" data-pair-close="" onClick={closePair} style={{ display: "none" }}>
				close
			</button>
			<pre
				data-island-morph-readout=""
				style={{ position: "fixed", left: 24, bottom: 24, fontSize: 11, whiteSpace: "pre-wrap", opacity: 0.85 }}
			/>
		</div>
	);
}

function liveAnims(): string[] {
	return document.getAnimations().map(a => {
		const effect = a.effect as (KeyframeEffect & { pseudoElement?: string | null }) | null;
		const animName = (a as unknown as { animationName?: string }).animationName ?? "";
		return `${animName}|${effect?.pseudoElement ?? ""}`;
	});
}

function claimants(): string[] {
	return [
		...document.querySelectorAll<HTMLElement>(".gui-agent-island-avatar, .gui-agent-info-head > .gui-agent-avatar"),
	]
		.filter(el => getComputedStyle(el).viewTransitionName !== "none")
		.map(el => `${el.className}:${getComputedStyle(el).viewTransitionName}`);
}

function summarize(anims: string[], names: string[]): Record<string, unknown> {
	const group = anims.find(line => line.includes("::view-transition-group(agent-island-surface)"));
	return {
		group: anims.filter(line => line.includes("::view-transition-group(agent-island-surface)")),
		old: anims.find(line => line.includes("::view-transition-old(agent-island-surface)")) ?? null,
		new: anims.find(line => line.includes("::view-transition-new(agent-island-surface)")) ?? null,
		groupRan: group !== undefined,
		claimants: names,
		claimantCount: names.length,
	};
}

function writeReadout(data: Record<string, unknown>): void {
	const pre = document.querySelector<HTMLElement>("[data-island-morph-readout]");
	if (pre) pre.textContent = JSON.stringify(data, null, 2);
}

const scenarios = {
	"agent-island-morph-pair": {
		capture: "body",
		async render(root: HTMLElement) {
			measured = {};
			await mount(<PairHost />, root);
			await sleep(120);

			// OPEN: island folds out, panel head rises. The origin is named
			// inline for the old snapshot; only the head may be named in the
			// new snapshot.
			root.querySelector<HTMLButtonElement>("[data-pair-open]")?.click();
			await sleep(36);
			const openAnims = liveAnims();
			const openNames = claimants();
			const openHtmlClass = document.documentElement.classList.contains(CLASS);
			await sleep(420);
			const openSettled = !root
				.querySelector(".gui-pane-right--inner")
				?.classList.contains("gui-pane-right--inner--closed");

			// CLOSE: head folds back into the island. morphSurfaceBack names
			// the island inline for the new snapshot and clears the head.
			root.querySelector<HTMLButtonElement>("[data-pair-close]")?.click();
			await sleep(36);
			const closeAnims = liveAnims();
			const closeNames = claimants();
			await sleep(420);
			const closeSettled = Boolean(
				root.querySelector(".gui-pane-right--inner")?.classList.contains("gui-pane-right--inner--closed"),
			);

			const openSummary = summarize(openAnims, openNames);
			const closeSummary = summarize(closeAnims, closeNames);
			measured = {
				openHtmlClass,
				openGroupRan: openSummary.groupRan,
				openClaimantCount: openSummary.claimantCount,
				openClaimants: openSummary.claimants,
				openOld: openSummary.old,
				openNew: openSummary.new,
				openGroup: openSummary.group,
				openSettled,
				closeGroupRan: closeSummary.groupRan,
				closeClaimantCount: closeSummary.claimantCount,
				closeClaimants: closeSummary.claimants,
				closeOld: closeSummary.old,
				closeNew: closeSummary.new,
				closeGroup: closeSummary.group,
				closeSettled,
				// One snapshot, one claimant; both ends are never named at once.
				maxClaimants: Math.max(openNames.length, closeNames.length),
			};
			writeReadout(measured);
		},
		measure() {
			return measured;
		},
		expect: {
			openHtmlClass: true,
			openGroupRan: true,
			openClaimantCount: 1,
			openSettled: true,
			closeGroupRan: true,
			closeClaimantCount: 1,
			closeSettled: true,
			maxClaimants: 1,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
