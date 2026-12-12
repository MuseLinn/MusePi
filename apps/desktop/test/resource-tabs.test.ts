import { afterEach, describe, expect, it } from "bun:test";
import {
	panelPatternToRegExp,
	registerPanelTabPattern,
	resetPanelTabPatternsForTest,
	resolvePanelTabForPath,
} from "@musepi/client-core/src/lib/resource-tabs";

/**
 * Panel-tab resource resolver contract (dsh sidebarRightTabs parity):
 * glob match over normalized paths, priority bands extension > builtin >
 * fallback, longer pattern wins inside a band, `canOpen` vetoes, disposer
 * unregisters, and the files surface remains the catch-all.
 */

afterEach(() => {
	resetPanelTabPatternsForTest();
});

describe("panelPatternToRegExp", () => {
	it("matches `*` within one segment and `**` across segments, case-insensitively", () => {
		expect(panelPatternToRegExp("*.md").test("docs/readme.MD")).toBe(true);
		expect(panelPatternToRegExp("src/*.ts").test("src/deep/x.ts")).toBe(false);
		expect(panelPatternToRegExp("src/**").test("src/deep/x.ts")).toBe(true);
		expect(panelPatternToRegExp("**").test("anything/at/all.txt")).toBe(true);
	});

	it("escapes regex metacharacters in literal segments", () => {
		expect(panelPatternToRegExp("a+b.txt").test("a+b.txt")).toBe(true);
		expect(panelPatternToRegExp("a+b.txt").test("aaab.txt")).toBe(false);
	});
});

describe("resolvePanelTabForPath", () => {
	it("falls back to the files surface with no registrations", () => {
		expect(resolvePanelTabForPath("src/index.ts")).toBe("files");
	});

	it("ranks extension over builtin over fallback, longer pattern first within a band", () => {
		registerPanelTabPattern({ pattern: "**", surfaceId: "ext:generic", priority: "fallback" });
		registerPanelTabPattern({ pattern: "*.md", surfaceId: "ext:docs", priority: "builtin" });
		registerPanelTabPattern({ pattern: "docs/**", surfaceId: "files", priority: "builtin" });
		registerPanelTabPattern({ pattern: "*.md", surfaceId: "ext:markdown-ai", priority: "extension" });
		expect(resolvePanelTabForPath("docs/guide.md")).toBe("ext:markdown-ai");
		expect(resolvePanelTabForPath("docs/notes.txt")).toBe("files");
		expect(resolvePanelTabForPath("src/code.ts")).toBe("ext:generic");
	});

	it("honors canOpen vetoes and separator normalization", () => {
		registerPanelTabPattern({
			pattern: "*.log",
			surfaceId: "ext:logs",
			priority: "extension",
			canOpen: path => !path.includes("skip"),
		});
		expect(resolvePanelTabForPath("var\\app.log")).toBe("ext:logs");
		expect(resolvePanelTabForPath("var/skip.log")).toBe("files");
	});

	it("disposer removes the registration", () => {
		const off = registerPanelTabPattern({ pattern: "*.drawio", surfaceId: "ext:draw", priority: "extension" });
		expect(resolvePanelTabForPath("a.drawio")).toBe("ext:draw");
		off();
		expect(resolvePanelTabForPath("a.drawio")).toBe("files");
	});
});
