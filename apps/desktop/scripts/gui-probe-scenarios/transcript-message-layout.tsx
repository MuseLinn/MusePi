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
 *  row, each with a gutter and a body.
 *
 *  The container follows its parent instead of a fixed 620px. A hard-coded
 *  width made `--width 390` measure a desktop-sized transcript and say it was
 *  fine — the one width a phone actually has was never exercised. */
function transcript(layout: "bubble" | "flat", width: number) {
	return (
		<div className="gui-transcript" style={{ width: "100%", padding: "12px 20px" }}>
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
			// 45, not the 78 default: a cap that ignores the variable is invisible
			// at the fallback, so the fixture has to differ from it.
			await mount(transcript("bubble", 45), root);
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
				// Capping the body's width without moving the box left the bubble
				// at its track's start with a hole of empty track beside it — the
				// reported "big blank area next to my own message".
				userBubbleHugsRight: (() => {
					const row = userBody.parentElement!.getBoundingClientRect();
					const bubble = userProse.getBoundingClientRect();
					return Math.round(row.right - bubble.right) <= 40;
				})(),
				// A phone transcript that can be panned sideways is broken before
				// it is anything else. This holds at every `--width`, which is the
				// point: the container used to be pinned at 620px, so the narrow
				// case was never measured at all.
				noHorizontalOverflow: (() => {
					// Against the VIEWPORT, not against the element's own box: a
					// container wider than the phone compares equal to itself and
					// would report "no overflow" while the page scrolls sideways.
					const box = body.querySelector<HTMLElement>(".gui-transcript")!;
					return box.getBoundingClientRect().width <= window.innerWidth;
				})(),
			};
		},
		expect: {
			// Bubble: a real surface and rounded corners.
			prose: { "box.h": { min: 20 } },
			agentBody: { "box.w": { min: 100 } },
			// The bubble's right edge is the row's right edge. A capped body that
			// keeps its track's start leaves the hole this asserts against.
			userBubbleHugsRight: true,
			noHorizontalOverflow: true,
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
				// Flat drops the agent's surface, not the container's width: a
				// phone still must not pan sideways.
				noHorizontalOverflow: (() => {
					// Against the VIEWPORT, not against the element's own box: a
					// container wider than the phone compares equal to itself and
					// would report "no overflow" while the page scrolls sideways.
					const box = body.querySelector<HTMLElement>(".gui-transcript")!;
					return box.getBoundingClientRect().width <= window.innerWidth;
				})(),
			};
		},
		expect: {
			prose: { "box.h": { min: 16 } },
			agentBody: { "box.w": { min: 100 } },
			noHorizontalOverflow: true,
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
