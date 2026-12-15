/**
 * Turn file-change cards (#W380): single-file, multi-file (mixed diff/plain
 * writes), and the collapsed multi state — real stylesheets, both themes.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { TurnFilesCard } from "../../../../packages/client-core/src/components/transcript/turn-files-card";

const MULTI = [
	{ path: "src/main.ts", added: 120, removed: 40, hasDiff: true },
	{ path: "src/util/helpers.ts", added: 18, removed: 3, hasDiff: true },
	{ path: "docs/REPORT-DRC.md", added: 0, removed: 0, hasDiff: false },
	{ path: "variant-padfix/front-end-board.kicad_pcb", added: 745, removed: 0, hasDiff: true },
	{ path: "scripts/fill_zones.py", added: 0, removed: 0, hasDiff: false },
	{ path: "src/deep/nested/component.tsx", added: 12, removed: 9, hasDiff: true },
	{ path: "package.json", added: 2, removed: 1, hasDiff: true },
	{ path: "README.md", added: 0, removed: 0, hasDiff: false },
	{ path: "assets/logo.svg", added: 30, removed: 0, hasDiff: true },
	{ path: "src/legacy.ts", added: 0, removed: 44, hasDiff: true },
];

function Stage({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div>
			<div style={{ fontSize: 12, color: "var(--color-text-muted)", marginBottom: 6 }}>{label}</div>
			{children}
		</div>
	);
}

export default {
	"change-cards": {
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
							gap: 28,
						} as CSSProperties
					}
				>
					<Stage label="single">
						<TurnFilesCard files={[{ path: "src/main.ts", added: 12, removed: 3, hasDiff: true }]} />
					</Stage>
					<Stage label="multi collapsed">
						<TurnFilesCard files={MULTI} />
					</Stage>
					<Stage label="with failed write">
						<TurnFilesCard
							files={[
								{ path: "src/main.ts", added: 12, removed: 3, hasDiff: true },
								{ path: "src/broken.ts", added: 0, removed: 0, hasDiff: false, failed: true },
							]}
						/>
					</Stage>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
		async measure(body: ParentNode) {
			const cards = [...body.querySelectorAll<HTMLElement>(".tr-turn-files")];
			return {
				elements: {
					firstCard: readElement(cards[0] ?? null),
					multiCard: readElement(cards[1] ?? null),
				},
				cardCount: cards.length,
				rowCount: body.querySelectorAll(".tr-turn-file-main").length,
				hasMoreButton: body.textContent?.includes("个文件") ?? false,
				failedRows: body.querySelectorAll(".tr-turn-file--failed").length,
				openButtons: body.querySelectorAll(".tr-turn-file-open").length,
			};
		},
		expect: {
			cardCount: 3,
			failedRows: 1,
			openButtons: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
