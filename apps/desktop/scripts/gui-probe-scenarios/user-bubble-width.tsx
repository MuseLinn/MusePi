/**
 * A short user message must read as a bubble, not a vertical strip.
 *
 * Reported: a two-character message ("说中文") rendered one glyph per line in a
 * narrow column on the right. This measures the chain that decides the bubble's
 * width and, separately, the width the text actually needs — so a fix can be
 * judged by "does the box now fit its content", not by eyeballing a screenshot.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const PANE_W = 880;
const TEXT = "说中文";

const LONG = "这是一条比较长的用户消息，用来确认气泡仍然会在百分比上限处换行，而不是把整行铺满或者被压成一列。";

function transcript(withEmptyGutter: boolean, text: string = TEXT) {
	return (
		<div className="gui-transcript" style={{ width: PANE_W, padding: "12px 20px" }}>
			<div className="tr-root" data-message-layout="bubble" style={{ ["--message-w" as string]: "78" }}>
				<div className="tr-row tr-row--user">
					{withEmptyGutter ? <div className="tr-gutter" /> : null}
					<div className="tr-body">
						<div className="tr-md">
							<p>{text}</p>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

/** The width the text needs on one line, at the same computed font. */
function naturalTextWidth(sample: HTMLElement): number {
	const cs = getComputedStyle(sample);
	const probe = document.createElement("span");
	probe.textContent = TEXT;
	probe.style.position = "absolute";
	probe.style.visibility = "hidden";
	probe.style.whiteSpace = "nowrap";
	probe.style.font = cs.font;
	probe.style.letterSpacing = cs.letterSpacing;
	probe.style.wordBreak = "normal";
	document.body.appendChild(probe);
	const width = probe.getBoundingClientRect().width;
	probe.remove();
	return Math.round(width);
}

async function measureBubble(body: ParentNode) {
	const row = body.querySelector<HTMLElement>(".tr-row--user")!;
	const bodyEl = body.querySelector<HTMLElement>(".tr-row--user .tr-body")!;
	const md = body.querySelector<HTMLElement>(".tr-row--user .tr-md")!;
	const p = md.querySelector<HTMLElement>("p")!;
	const mdBox = md.getBoundingClientRect();
	const cs = getComputedStyle(md);
	const pcs = getComputedStyle(p);
	return {
		rowWidth: Math.round(row.getBoundingClientRect().width),
		bodyWidth: Math.round(bodyEl.getBoundingClientRect().width),
		mdWidth: Math.round(mdBox.width),
		mdHeight: Math.round(mdBox.height),
		pWidth: Math.round(p.getBoundingClientRect().width),
		pFontSize: pcs.fontSize,
		pLineHeight: pcs.lineHeight,
		bodyDisplay: getComputedStyle(bodyEl).display,
		bodyAlignItems: getComputedStyle(bodyEl).alignItems,
		mdAlignSelf: cs.alignSelf,
		rowGridColumns: getComputedStyle(row).gridTemplateColumns,
		bodyGridColumn: `${String(getComputedStyle(bodyEl).gridColumnStart)} / ${String(getComputedStyle(bodyEl).gridColumnEnd)}`,
		bodyJustifySelf: getComputedStyle(bodyEl).justifySelf,
		gutterDisplay: (() => {
			const g = row.querySelector<HTMLElement>(".tr-gutter");
			return g ? getComputedStyle(g).display : "(none)";
		})(),
		mdDisplay: cs.display,
		// What the text wants on one line, at its own computed font.
		neededWidth: naturalTextWidth(p),
		// The reported shape.
		looksVertical: mdBox.width < 60 && mdBox.height > 40,
		maxContentWidth: (() => {
			const prev = md.style.width;
			md.style.width = "max-content";
			const w = Math.round(md.getBoundingClientRect().width);
			md.style.width = prev;
			return w;
		})(),
		pWordBreak: pcs.wordBreak,
		pWordWrap: pcs.overflowWrap,
		expNormalWordBreak: (() => {
			p.style.wordBreak = "normal";
			const w = Math.round(md.getBoundingClientRect().width);
			p.style.wordBreak = "";
			return w;
		})(),
		expNowrap: (() => {
			p.style.whiteSpace = "nowrap";
			const w = Math.round(md.getBoundingClientRect().width);
			p.style.whiteSpace = "";
			return w;
		})(),
	};
}

export default {
	"user-bubble-long-text": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(transcript(true, LONG), root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			const row = body.querySelector<HTMLElement>(".tr-row--user")!;
			const md = body.querySelector<HTMLElement>(".tr-row--user .tr-md")!;
			const rowWidth = Math.round(row.getBoundingClientRect().width);
			const mdWidth = Math.round(md.getBoundingClientRect().width);
			return {
				rowWidth,
				mdWidth,
				// Long text wraps at the cap instead of running the whole row.
				withinCap: mdWidth <= Math.round(rowWidth * 0.8),
				notAColumn: mdWidth > 200,
			};
		},
		expect: { withinCap: true, notAColumn: true },
	},
	"user-bubble-empty-gutter": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(transcript(true), root);
			await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
		},
		async measure(body: ParentNode) {
			return await measureBubble(body);
		},
		expect: { looksVertical: false },
	},
} satisfies Record<string, GuiScenario>;
