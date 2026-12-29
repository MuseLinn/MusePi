import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const TRANSCRIPT_CSS = readFileSync(join(import.meta.dir, "../src/components/transcript/transcript.css"), "utf8");
const TRANSCRIPT_TSX = readFileSync(join(import.meta.dir, "../src/components/transcript/Transcript.tsx"), "utf8");

describe("transcript tail-to-tool motion and turn-settled sheen", () => {
	test("Transcript reuses entryViewKey for data-turn-settled and wraps tail ToolCards", () => {
		expect(TRANSCRIPT_TSX).toContain("key = entryViewKey(entry, i);");
		expect(TRANSCRIPT_TSX).toContain(
			'data-turn-settled={row.kind === "entry" && settledKey === row.key ? "true" : undefined}',
		);
		expect(TRANSCRIPT_TSX).toContain('className="tr-tail-tool-enter"');
	});

	test("transcript.css uses shared motion tokens, radius token, compositor-only keyframes, and full degradation", () => {
		expect(TRANSCRIPT_CSS).toContain("var(--motion-spatial-fast, ease-out)");
		expect(TRANSCRIPT_CSS).toContain("var(--ease-dismiss, ease-in)");
		expect(TRANSCRIPT_CSS).toContain(".tr-tail-tool-enter");
		expect(TRANSCRIPT_CSS).toContain("var(--motion-spatial-default, var(--spring, ease-out))");
		expect(TRANSCRIPT_CSS).toContain('.tr-vrow[data-turn-settled="true"] .tr-row::after');
		expect(TRANSCRIPT_CSS).toContain("border-radius: var(--radius-lg);");
		expect(TRANSCRIPT_CSS).toContain("@keyframes tr-turn-settled-sheen");
		expect(TRANSCRIPT_CSS).toContain("translate3d(-100%, 0, 0)");
		expect(TRANSCRIPT_CSS).toContain("translate3d(100%, 0, 0)");

		const reducedBlock = TRANSCRIPT_CSS.slice(TRANSCRIPT_CSS.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
		expect(reducedBlock).toContain(".tr-tail-tool-enter");
		expect(reducedBlock).toContain('.tr-vrow[data-turn-settled="true"] .tr-row::after');
		expect(reducedBlock).toContain(":root.gui-motion-off .tr-tail-tool-enter");
		expect(reducedBlock).toContain(':root.gui-motion-off .tr-vrow[data-turn-settled="true"] .tr-row::after');
	});
});
