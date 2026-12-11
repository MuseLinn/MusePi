/**
 * The island's live-status stretch: a two-line pill becomes a one-line wide pill
 * while a notice is up, then shrinks back.
 *
 * The failure this guards is geometric, not logical. The island floats in a 52px
 * band the transcript reserves for it, so anything that grows it TALLER is
 * clipped or pushes content. The stretch must therefore be horizontal — and it
 * must be a real transition rather than a jump, or the effect reads as the pill
 * being replaced instead of the same object having something to say.
 *
 * Measured at both ends: the resting rectangle, the stretched one, and the
 * computed transition. A screenshot of either state alone would pass a broken
 * implementation.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readBox, readElement } from "../gui-probe-helpers";

/** The band's reserved height, from `.gui-transcript-head` — the ceiling the
 *  island must stay inside. */
const BAND = 52;

function island(notice: string | null, compact = false): React.ReactNode {
	return (
		<div style={{ padding: "6px 12px", background: "var(--bg)", width: 720 } as CSSProperties}>
			<button
				type="button"
				className="gui-agent-island"
				data-agent-status="idle"
				data-agent-role="bot"
				{...(notice ? { "data-notice": "memory" } : {})}
				{...(compact ? { "data-compact": "true" } : {})}
			>
				<span className="gui-agent-island-avatar">
					<span className="gui-agent-avatar" style={{ width: 28, height: 28, display: "block" }} />
				</span>
				<span className="gui-agent-island-copy">
					<span className="gui-agent-island-line">
						<span className="gui-agent-island-name">Forge</span>
						<span className="gui-agent-role-tag">Chief of Staff</span>
					</span>
					<span className="gui-agent-island-meta">
						{notice ? (
							<span className="gui-agent-island-notice" data-kind="memory">
								<span className="gui-agent-island-notice-icon" />
								<span className="gui-agent-island-notice-text">{notice}</span>
							</span>
						) : (
							<>
								<span className="gui-agent-island-dot" aria-hidden="true" />
								<span className="gui-agent-island-status">空闲</span>
								<span className="gui-agent-island-sep" aria-hidden="true" />
								<span className="gui-agent-island-time">2h</span>
							</>
						)}
					</span>
				</span>
				<span className="gui-agent-island-go" aria-hidden="true" />
			</button>
		</div>
	);
}

const scenarios = {
	"island-notice-stretch": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(island("记忆已更新"), root);
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const copy = body.querySelector<HTMLElement>(".gui-agent-island-copy");
			const meta = body.querySelector<HTMLElement>(".gui-agent-island-meta");
			const notice = body.querySelector<HTMLElement>(".gui-agent-island-notice");
			if (!pill) return { missing: true };
			const box = readBox(pill);
			return {
				box,
				// The whole point: wider, not taller.
				stillInsideBand: box !== null && box.h <= BAND,
				copyIsRow: copy ? getComputedStyle(copy).flexDirection === "row" : false,
				// A notice REPLACES the state line, so the meta row holds one child.
				metaChildren: meta?.children.length ?? -1,
				hasNotice: notice !== null,
				// The hairline that separates the notice from the name.
				hasSeparator: meta ? getComputedStyle(meta, "::before").width !== "auto" : false,
				// A jump would still measure right; the transition is what makes it
				// read as one control changing shape.
				transition: pill ? getComputedStyle(pill).transitionProperty : null,
				roleTagHidden: (() => {
					const tag = body.querySelector<HTMLElement>(".gui-agent-role-tag");
					// A MISSING tag is not "hidden" — the earlier version of this
					// returned true for null, so it passed while the tag was visible
					// in the screenshot. The tag must exist in this scene and compute
					// to display:none.
					if (!tag) return "absent" as const;
					return getComputedStyle(tag).display === "none";
				})(),
				readout: readElement(notice),
			};
		},
		expect: {
			stillInsideBand: true,
			copyIsRow: true,
			// One child: the notice, not the notice plus the state.
			metaChildren: 1,
			hasNotice: true,
			// The role tag gives up its space first — the notice is the transient
			// content and the name still identifies the bot.
			roleTagHidden: true,
		},
	},

	"island-notice-resting": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(island(null), root);
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const copy = body.querySelector<HTMLElement>(".gui-agent-island-copy");
			const box = readBox(pill);
			return {
				box,
				stillInsideBand: box !== null && box.h <= BAND,
				// Resting shape is the stacked column, unchanged by this feature.
				copyIsColumn: copy ? getComputedStyle(copy).flexDirection === "column" : false,
				hasNotice: body.querySelector(".gui-agent-island-notice") !== null,
				// The two-line content is what the 40px height was sized for.
				height: box?.h ?? null,
			};
		},
		expect: {
			stillInsideBand: true,
			copyIsColumn: true,
			hasNotice: false,
			height: 40,
		},
	},

	// Compact badge: idle with nothing to say, the pill rests as the avatar
	// alone (width animates back out on hover/focus via the same max-width
	// transition the notice stretch uses).
	"island-compact": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(island(null, true), root);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const pill = body.querySelector<HTMLElement>(".gui-agent-island");
			const copy = body.querySelector<HTMLElement>(".gui-agent-island-copy");
			const box = readBox(pill);
			return {
				box,
				compactWidth: box !== null && box.w <= 48,
				height: box?.h ?? null,
				copyHidden: copy ? getComputedStyle(copy).opacity === "0" : false,
				transition: pill ? getComputedStyle(pill).transitionProperty : null,
			};
		},
		expect: {
			compactWidth: true,
			height: 40,
			copyHidden: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
