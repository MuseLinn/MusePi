/**
 * The `learn` row in the transcript — rendered through the REAL `ToolView`.
 *
 * This tool had no renderer, so a saved lesson fell through to the generic tool
 * card: the tool name and a blob of text. That is the wrong shape for the one line
 * a person may actually want to check — a wrong lesson keeps steering every later
 * conversation.
 *
 * The first version of this probe hand-built the DOM with the `tv-` classes, and
 * passed every assertion while the screenshot showed an unstyled run-on sentence:
 * `tv-badge` gets its background from `tool-render.css`, which only loads when
 * `ToolView` does. A lookalike proves nothing about what ships. This renders the
 * component, so the styles, the separators and the summary slot are all the real
 * ones.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";
import { ToolView } from "../../../../packages/client-core/src/tool-render/ToolView";

/** One settled `learn` call. */
function learnCall(kind: "saved" | "unchanged" | "failed"): React.ReactNode {
	const result =
		kind === "failed"
			? { isError: true, content: [{ type: "text", text: "Memory backend is not writable." }] }
			: kind === "unchanged"
				? { content: [{ type: "text", text: "Already saved to learned.md." }] }
				: { content: [{ type: "text", text: "Lesson saved to learned.md." }] };
	return (
		<div style={{ padding: 12, background: "var(--bg)", width: 720 } as CSSProperties}>
			<ToolView
				name="learn"
				args={{
					memory: "用户要求做 UI 前先查仓库里已有的规范组件并复用，不要手写重复控件。",
					context: "来自 MusePi 的 GUI 规范讨论",
					scope: "thread",
				}}
				result={result as never}
			/>
		</div>
	);
}

const scenarios = {
	"memory-learn-row": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(learnCall("saved"), root);
		},
		async measure(body: ParentNode) {
			const badge = body.querySelector<HTMLElement>(".tv-badge");
			const summary = body.querySelector<HTMLElement>(".tv-sum");
			const style = badge ? getComputedStyle(badge) : null;
			return {
				hasBadge: badge !== null,
				// The label must say memory changed, not name the tool.
				badgeSaysMemory: (badge?.textContent ?? "").includes("记忆"),
				badgeNotToolName: !(badge?.textContent ?? "").includes("learn"),
				// A badge that renders without its own background is a word, not a
				// badge. The accent tone is a 16% `color-mix`, so the computed value is
				// a translucent colour — "not fully transparent" is the right test, not
				// "not the empty string".
				badgePainted: style !== null && !/^rgba?\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(style.backgroundColor),
				// Every part of the summary is separated; without this the badge, the
				// scope and the lesson read as one run-on sentence.
				guardSeparators: (summary?.textContent ?? "").split("·").length - 1,
			};
		},
		expect: {
			hasBadge: true,
			badgeSaysMemory: true,
			badgeNotToolName: true,
			badgePainted: true,
			// Scope and lesson both follow the badge.
			guardSeparators: 2,
		},
	},

	"memory-learn-failed": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(learnCall("failed"), root);
		},
		async measure(body: ParentNode) {
			const badge = body.querySelector<HTMLElement>(".tv-badge");
			return {
				// A failed write must not read as a success: different tone class and
				// different words, so the two are distinguishable at a glance.
				errorTone: badge?.classList.contains("tv-badge--err") ?? false,
				saysFailure: /没能|失败/.test(badge?.textContent ?? ""),
			};
		},
		expect: {
			errorTone: true,
			saysFailure: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
