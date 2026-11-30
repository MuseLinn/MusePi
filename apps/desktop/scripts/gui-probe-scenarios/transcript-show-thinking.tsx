/**
 * `chat.showThinking`: a settled thought row is present or absent.
 *
 * Hidden must mean ABSENT, not collapsed: a collapsed row still tells the
 * reader a thought happened, which is the thing the setting turns off. The
 * rule lives on the transcript root so every lane shares one decision.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

function transcript(showThinking: boolean) {
	return (
		<div className="gui-transcript" style={{ width: 560, padding: "12px 20px" }}>
			<div
				className="tr-root"
				data-message-layout="bubble"
				{...(showThinking ? {} : { "data-show-thinking": "false" })}
				style={{ ["--message-w" as string]: "78" }}
			>
				<div className="tr-row tr-row--assistant">
					<div className="tr-gutter" />
					<div className="tr-body">
						<div className="tr-think">
							<button type="button" className="tr-think-head">
								<span className="tr-round-fold-icon" aria-hidden />
								<span className="tr-think-label tr-think-label--settled">思考过程</span>
							</button>
						</div>
						<div className="tr-prose">答复正文。</div>
					</div>
				</div>
			</div>
		</div>
	);
}

const scenarios = {
	"transcript-thinking-shown": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(transcript(true), root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			const think = body.querySelector<HTMLElement>(".tr-think")!;
			return {
				elements: { think: readElement(think) },
				visible: getComputedStyle(think).display !== "none",
				height: Math.round(think.getBoundingClientRect().height),
			};
		},
		expect: {
			// A thought row must actually occupy space, not be a zero-height ghost.
			think: { "box.h": { min: 14 } },
		},
	},
	"transcript-thinking-hidden": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(transcript(false), root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			const think = body.querySelector<HTMLElement>(".tr-think")!;
			const prose = body.querySelector<HTMLElement>(".tr-prose")!;
			return {
				elements: { think: readElement(think), prose: readElement(prose) },
				visible: getComputedStyle(think).display !== "none",
				height: Math.round(think.getBoundingClientRect().height),
				// The answer must still be there: hiding the thought is not hiding
				// the message.
				proseVisible: prose.getBoundingClientRect().height > 0,
			};
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
