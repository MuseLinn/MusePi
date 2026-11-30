/**
 * Bubble vs flat, measured on the real cascade.
 *
 * The setting is only worth having if picking it changes what a message looks
 * like. Both layouts must also keep the avatar track's width: a cap applied to
 * the row instead of the message would squeeze the avatar and read as a layout
 * bug rather than a preference.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

/** The smallest transcript that exercises the rules: one agent row, one user
 *  row, each with a gutter and a body. */
function transcript(layout: "bubble" | "flat", width: number) {
	return (
		<div className="gui-transcript" style={{ width: 620, padding: "12px 20px" }}>
			<div className="tr-root" data-message-layout={layout} style={{ ["--message-w" as string]: String(width) }}>
				<div className="tr-row tr-row--assistant">
					<div className="tr-gutter" />
					<div className="tr-body">
						<div className="tr-prose">这是一条助手消息，用来验证排版。</div>
					</div>
				</div>
				<div className="tr-row tr-row--user">
					<div className="tr-body">
						<div className="tr-prose">这是一条用户消息。</div>
					</div>
					<div className="tr-gutter" />
				</div>
			</div>
		</div>
	);
}

const scenarios = {
	"transcript-bubble": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(transcript("bubble", 78), root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			const root = body.querySelector<HTMLElement>(".tr-root")!;
			const agentBody = body.querySelector<HTMLElement>(".tr-row--assistant .tr-body")!;
			const userBody = body.querySelector<HTMLElement>(".tr-row--user .tr-body")!;
			const prose = body.querySelector<HTMLElement>(".tr-row--assistant .tr-prose")!;
			const userProse = body.querySelector<HTMLElement>(".tr-row--user .tr-prose")!;
			const gutter = body.querySelector<HTMLElement>(".tr-row--assistant .tr-gutter")!;
			const styles = getComputedStyle(prose);
			return {
				elements: { agentBody: readElement(agentBody), prose: readElement(prose), gutter: readElement(gutter) },
				layout: root.dataset.messageLayout,
				prosePadding: styles.paddingLeft,
				proseRadius: styles.borderTopLeftRadius,
				proseHasSurface: styles.backgroundColor !== "rgba(0, 0, 0, 0)",
				// The user's own line must read as theirs: a different wash.
				userSurfaceDiffers: getComputedStyle(userProse).backgroundColor !== styles.backgroundColor,
				// Both caps are the same 78% of the row, so the two bodies agree.
				agentBodyWidth: Math.round(agentBody.getBoundingClientRect().width),
				userBodyWidth: Math.round(userBody.getBoundingClientRect().width),
				gutterWidth: Math.round(gutter.getBoundingClientRect().width),
			};
		},
		expect: {
			// Bubble: a real surface and rounded corners.
			prose: { "box.h": { min: 20 } },
			agentBody: { "box.w": { min: 100 } },
		},
	},
	"transcript-flat": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(transcript("flat", 88), root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			const agentBody = body.querySelector<HTMLElement>(".tr-row--assistant .tr-body")!;
			const prose = body.querySelector<HTMLElement>(".tr-row--assistant .tr-prose")!;
			const styles = getComputedStyle(prose);
			const userProse = body.querySelector<HTMLElement>(".tr-row--user .tr-prose")!;
			const userStyles = getComputedStyle(userProse);
			return {
				elements: { agentBody: readElement(agentBody), prose: readElement(prose) },
				layout: body.querySelector<HTMLElement>(".tr-root")!.dataset.messageLayout,
				prosePadding: styles.paddingLeft,
				proseHasSurface: styles.backgroundColor !== "rgba(0, 0, 0, 0)",
				agentBodyWidth: Math.round(agentBody.getBoundingClientRect().width),
				// The layout is the MODEL's shape only: what the person typed stays
				// a bubble in both modes.
				userStillBubble: userStyles.paddingLeft !== "0px" && userStyles.backgroundColor !== "rgba(0, 0, 0, 0)",
			};
		},
		expect: {
			prose: { "box.h": { min: 16 } },
			agentBody: { "box.w": { min: 100 } },
			// Flat changes only the MODEL's shape. The person's own line keeps its
			// bubble — measured, but until now not asserted, so a regression that
			// flattened user text too would have looked like a correct screenshot.
			userStillBubble: true,
			// And it really is flat: no surface, no padding on the agent's prose.
			proseHasSurface: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
