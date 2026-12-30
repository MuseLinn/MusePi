import { describe, expect, it } from "bun:test";
import { clearMermaidCache, resolveMermaidAscii } from "../../../src/render/theme/mermaid-cache";

describe("mermaid ASCII cache", () => {
	it("keeps resolving diagrams after the cache fills past its bound", () => {
		clearMermaidCache();
		const first = resolveMermaidAscii("graph TD; A-->B");
		expect(first === null || typeof first === "string").toBe(true);
		for (let i = 0; i < 120; i++) {
			resolveMermaidAscii(`graph TD; N${i}-->N${i + 1}`);
		}
		const again = resolveMermaidAscii("graph TD; A-->B");
		expect(again === null || typeof again === "string").toBe(true);
		clearMermaidCache();
	});
});
