/**
 * Inline path/mention chips in message prose (#W375): assistant markdown
 * (prose paths, strict inline-code files, fenced block untouched, @bot
 * mention) and user plain text (prose path + bare URL), real stylesheets.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { Markdown } from "../../../../packages/client-core/src/components/transcript/Markdown";
import { UserMsgContent } from "../../../../packages/client-core/src/components/transcript/transcript-content";

const ASSISTANT = [
	"结果在 variant-padfix/front-end-board.kicad_pcb，运行 `fill_zones.py` 后按 `src/main.ts:42` 复核，细节问 @marvin。",
	"",
	"```",
	"src/not-chipified.ts",
	"```",
].join("\n");

const USER = "报告在 src/main.ts:120-130，文档 https://example.com/a/b?x=1 ，裸文件名 fill_zones.py 保持纯文本。";

export default {
	"inline-chips": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(
				<div
					style={
						{
							width: 900,
							padding: 24,
							background: "var(--color-background)",
							display: "flex",
							flexDirection: "column",
							gap: 24,
						} as CSSProperties
					}
				>
					<div className="tr-md">
						<Markdown text={ASSISTANT} repair="off" onOpenBot={() => {}} />
					</div>
					<UserMsgContent content={USER} plain collapse={false} onOpenBot={() => {}} />
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
		async measure(body: ParentNode) {
			const pathChips = [...body.querySelectorAll<HTMLElement>("[data-open-path]")].map(el => el.dataset.openPath);
			return {
				elements: {
					firstPathChip: readElement(body.querySelector("[data-open-path]")),
				},
				pathChips,
				hasProsePath: pathChips.includes("variant-padfix/front-end-board.kicad_pcb"),
				hasInlineCodeFile: pathChips.includes("fill_zones.py"),
				hasLinedPath: pathChips.includes("src/main.ts"),
				fencedNotChipped: !pathChips.includes("src/not-chipified.ts"),
				hasBotChip: body.querySelector("[data-open-bot='marvin']") !== null,
				userPathChips: body.querySelectorAll(".tr-inline-ref--path").length,
				hasUserUrl: body.querySelector("a[href='https://example.com/a/b?x=1']") !== null,
			};
		},
		expect: {
			hasProsePath: true,
			hasInlineCodeFile: true,
			hasLinedPath: true,
			fencedNotChipped: true,
			hasBotChip: true,
			hasUserUrl: true,
		},
	},
} satisfies Record<string, GuiScenario>;
