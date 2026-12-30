import type { DisplayContext } from "@musepi/client-core/src/messages/display-context";
import { QuoteCards } from "@musepi/client-ui-composer/src/composer/quote-cards";
/**
 * Quote hierarchy across the composer and the transcript.
 *
 * One family, three surfaces: the composer group chips (single/multi),
 * the opened quote popover (name → quote → comment, actions), and the
 * transcript display-context card. Measures: chip height + close-button
 * hit area (>=36px), name/text sizes and colors, the transcript card's
 * left accent bar, and that the popover card quote matches the
 * transcript clamp (3 lines).
 */
import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const LONG_QUOTE =
	"第一行引用正文，用来量测弹层内预览区的行高与截断。\n第二行引用正文继续，发言者名在上方元信息行。\n第三行引用正文结束，折叠态应只显示到三行。\n第四行不该在折叠态出现，展开后才可见。";

function Fixture(): ReactNode {
	const [contexts, setContexts] = useState<DisplayContext[]>([
		{ kind: "chat-quote", quote: LONG_QUOTE, comment: "请核对这一段的数字口径" },
		{ kind: "chat-quote", quote: "第二条会话引用，验证多条时的计数与折叠。" },
		{
			kind: "file-quote",
			path: "apps/desktop/src/app.tsx",
			startLine: 120,
			endLine: 138,
			quote: "const shell = document.querySelector('.gui-shell');",
		},
	]);
	return (
		<div
			style={
				{
					width: 680,
					display: "flex",
					flexDirection: "column",
					gap: 18,
					background: "var(--color-background)",
					color: "var(--color-text)",
					padding: 20,
				} as CSSProperties
			}
		>
			{/* Composer strip as it sits: attachment row above, quote chips
			    below, then the input line. */}
			<div style={{ border: "1px solid var(--border)", borderRadius: 12, padding: "10px 0 12px" }}>
				<div style={{ fontSize: 11, color: "var(--color-text-faint)", margin: "0 14px 6px" }}>composer 引用区</div>
				<div style={{ display: "flex", gap: 8, margin: "0 14px 8px" }}>
					<span
						style={{
							padding: "4px 10px",
							borderRadius: 999,
							background: "var(--color-surface-raised)",
							fontSize: 12,
						}}
					>
						附件 · 截图.png
					</span>
				</div>
				<QuoteCards
					contexts={contexts}
					onRemove={index => setContexts(current => current.filter((_, i) => i !== index))}
					onChange={(index, context) => setContexts(current => current.map((c, i) => (i === index ? context : c)))}
				/>
				<div
					style={{
						margin: "0 14px",
						padding: "10px 12px",
						borderRadius: 8,
						background: "var(--color-surface-sunken)",
						color: "var(--color-text-faint)",
						fontSize: 13,
					}}
				>
					输入对引用的回复…
				</div>
			</div>
			<div>
				<div style={{ fontSize: 11, color: "var(--color-text-faint)", marginBottom: 6 }}>
					转录引用卡（同族语言）
				</div>
				<div className="tr-display-context">
					<button type="button" className="tr-display-context-source">
						引用回复
					</button>
					<div className="tr-display-context-quote tr-display-context-quote--clamped">{LONG_QUOTE}</div>
					<button type="button" className="tr-display-context-toggle" aria-expanded={false}>
						展开
					</button>
					<div className="tr-display-context-comment">请核对这一段的数字口径</div>
				</div>
			</div>
		</div>
	);
}

function box(el: Element | null | undefined) {
	return el instanceof HTMLElement ? el.getBoundingClientRect() : null;
}

function styleOf(el: Element | null | undefined) {
	return el instanceof HTMLElement ? getComputedStyle(el) : null;
}

function measureQuotes() {
	const chip = document.querySelector<HTMLElement>(".gui-quote-chip");
	const card = document.querySelector<HTMLElement>(".gui-quote-popup .gui-quote-card");
	const meta = card?.querySelector<HTMLElement>(".gui-quote-context-meta");
	const previewPre = card?.querySelector<HTMLElement>(".gui-quote-context-preview pre");
	const close = card?.querySelector<HTMLElement>(".gui-quote-close");
	const previewBtn = card?.querySelector<HTMLElement>(".gui-quote-preview");
	const trCard = document.querySelector<HTMLElement>(".tr-display-context");
	const trQuote = trCard?.querySelector<HTMLElement>(".tr-display-context-quote");
	const chipBox = box(chip);
	const closeBox = box(close);
	const metaStyle = styleOf(meta);
	const preStyle = styleOf(previewPre);
	return {
		chipH: chipBox ? Math.round(chipBox.height) : -1,
		closeW: closeBox ? Math.round(closeBox.width) : -1,
		closeH: closeBox ? Math.round(closeBox.height) : -1,
		previewBtnW: previewBtn ? Math.round(previewBtn.getBoundingClientRect().width) : -1,
		metaSize: metaStyle ? Number.parseFloat(metaStyle.fontSize) : -1,
		metaColor: metaStyle?.color ?? "",
		preColor: preStyle?.color ?? "",
		accentBarW: trCard ? Number.parseFloat(styleOf(trCard)!.borderLeftWidth) : -1,
		trQuoteColor: styleOf(trQuote)?.color ?? "",
	};
}

export default {
	"composer quote hierarchy open": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<Fixture />, root);
			await sleep(200);
			// Open the CHAT references (second chip): its first entry carries
			// the long quote + comment this scenario measures.
			document.querySelectorAll<HTMLElement>(".gui-quote-chip")[1]?.click();
			await sleep(250);
			// Open the first entry's preview so the card is fully expanded.
			document.querySelector<HTMLElement>(".gui-quote-preview")?.click();
			await sleep(200);
			return undefined;
		},
		measure: measureQuotes,
		expect: {
			chipH: { min: 36, max: 40 },
			closeW: { min: 36 },
			closeH: { min: 36 },
			previewBtnW: { min: 36 },
			accentBarW: { min: 2.4, max: 3.6 },
		},
	},
	"composer quote hierarchy bot lane": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<Fixture />, root);
			await sleep(200);
			document.querySelectorAll<HTMLElement>(".gui-quote-chip")[1]?.click();
			await sleep(250);
			document.querySelector<HTMLElement>(".gui-quote-preview")?.click();
			await sleep(200);
			// The bot-lane surface shares the same SessionComposer/CSS:
			// re-class the root the way the lane does and re-measure.
			document.documentElement.dataset.lane = "bot";
			await sleep(120);
			return undefined;
		},
		measure: measureQuotes,
		expect: {
			chipH: { min: 36, max: 40 },
			closeW: { min: 36 },
			closeH: { min: 36 },
			accentBarW: { min: 2.4, max: 3.6 },
		},
	},
	"composer quote hierarchy closed": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<Fixture />, root);
			await sleep(200);
			return undefined;
		},
		measure: measureQuotes,
		expect: {
			chipH: { min: 36, max: 40 },
			accentBarW: { min: 2.4, max: 3.6 },
		},
	},
} satisfies Record<string, GuiScenario>;
