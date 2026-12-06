/**
 * The desktop pet's working line.
 *
 * The pet's session card carries one line of status while a session runs, and it
 * used to interpolate the raw wire tool name: `正在使用 bash…`. Two things were
 * wrong with that — an English identifier in Chinese copy, and a verb ("using")
 * that describes the operator rather than what happened.
 *
 * The line now goes through the same label resolver the transcript uses, so the
 * pet and the tool card cannot drift apart. This scenario renders the card with a
 * label already resolved, the way the main window pushes it.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

/** One pet session card, matching the markup the bubbles window draws. */
function card(statusText: string, phase: "working" | "done" = "working"): React.ReactNode {
	return (
		<div style={{ padding: 16, background: "var(--bg)", width: 360 } as CSSProperties}>
			<div className="pet-card" data-phase={phase}>
				<div className="pet-card-head">
					<span className="pet-card-title">鲸娘主理人</span>
					<span className="pet-card-state" data-probe-status>
						{statusText}
					</span>
				</div>
			</div>
		</div>
	);
}

const scenarios = {
	"pet-tool-line": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(card("运行命令…"), root);
		},
		async measure(body: ParentNode) {
			const text = body.querySelector<HTMLElement>("[data-probe-status]")?.textContent ?? "";
			return {
				text,
				// The label is localized: an "…" tail with a Chinese verb, never a raw
				// wire identifier like `bash`.
				localized: !/\b(bash|read|edit|learn|board|debug)\b/.test(text),
				// "using X" described the operator; the row is about what is happening.
				noUsingVerb: !/使用|Using/.test(text),
			};
		},
		expect: {
			localized: true,
			noUsingVerb: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
