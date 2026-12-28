import { describe, expect, it } from "bun:test";
import { isInlineCodeFilePath, parseFileTarget, scanPathRefs, scanUrlRefs } from "./path-refs";

describe("inline-code file paths (#W375)", () => {
	it("chipifies bare filenames with known extensions and explicit paths", () => {
		expect(isInlineCodeFilePath("fill_zones.py")?.path).toBe("fill_zones.py");
		expect(isInlineCodeFilePath("make_pcb.py")?.path).toBe("make_pcb.py");
		expect(isInlineCodeFilePath("front-end-board.kicad_pcb")?.path).toBe("front-end-board.kicad_pcb");
		expect(isInlineCodeFilePath("variant-padfix/front-end-board.kicad_pcb")?.path).toBe(
			"variant-padfix/front-end-board.kicad_pcb",
		);
		expect(isInlineCodeFilePath("src/app.ts:42")).toMatchObject({ path: "src/app.ts", line: 42 });
		expect(isInlineCodeFilePath("./local.md")?.path).toBe("./local.md");
		expect(isInlineCodeFilePath("src/")?.isDir).toBe(true);
	});

	it("rejects lookalikes: versions, member access, MIME, dates, commands, URLs", () => {
		for (const raw of [
			"v1.2.3",
			"10.0.0.1",
			"console.log",
			"text/plain",
			"2026/01/15",
			"--force",
			"npm install",
			"https://example.com/a.py",
			"example.com/a.py",
			"@scope/pkg",
			"a.b",
			"2.5",
		]) {
			expect(isInlineCodeFilePath(raw), raw).toBeNull();
		}
	});
});

describe("prose path scan (#W375)", () => {
	it("finds explicit relative/absolute/dir paths with line suffixes", () => {
		const text =
			"结果在 variant-padfix/front-end-board.kicad_pcb，报告见 REPORT-DRC.md 与 src/main.ts:120-130，还有 /tmp/out/report.pdf 和 ./notes/todo.md。";
		const refs = scanPathRefs(text);
		const paths = refs.map(r => r.target.display);
		expect(paths).toContain("variant-padfix/front-end-board.kicad_pcb");
		expect(paths).toContain("src/main.ts:120-130");
		expect(paths).toContain("/tmp/out/report.pdf");
		expect(paths).toContain("./notes/todo.md");
		// Bare filename in prose stays text (explicit forms only).
		expect(paths).not.toContain("REPORT-DRC.md");
	});

	it("never chipifies inside URLs, and strips trailing punctuation", () => {
		const text = "see https://example.com/a/b.py or src/x.ts.";
		const refs = scanPathRefs(text);
		expect(refs.map(r => r.target.path)).toEqual(["src/x.ts"]);
	});

	it("admits @path only with allowAt (user text), plus quoted forms", () => {
		const text = 'look at @src/app.ts and @"my file.md" please';
		expect(scanPathRefs(text).map(r => r.target.path)).toEqual([]);
		const user = scanPathRefs(text, { allowAt: true });
		expect(user.map(r => r.target.path)).toEqual(["src/app.ts", "my file.md"]);
	});

	it("does not chipify a bare folder name or a lone word", () => {
		expect(scanPathRefs("the ms-thesis-2027 folder and hello world")).toEqual([]);
		// A single-segment trailing-slash dir needs inline code (DS scan parity).
		expect(scanPathRefs("open src/ now")).toEqual([]);
		expect(isInlineCodeFilePath("src/")?.isDir).toBe(true);
	});

	it("Windows drive paths parse with backslash normalization", () => {
		const refs = scanPathRefs("edit C:\\repo\\src\\app.ts:9 please");
		expect(refs[0]?.target).toMatchObject({ path: "C:/repo/src/app.ts", line: 9 });
	});

	it("strips a URL-style leading slash before Windows drive letters", () => {
		expect(
			parseFileTarget(
				"/D:/Projects/Agents/MusePi/apps/desktop/scripts/gui-probe-scenarios/model-menu-thinking-ladder.tsx",
			),
		).toMatchObject({
			path: "D:/Projects/Agents/MusePi/apps/desktop/scripts/gui-probe-scenarios/model-menu-thinking-ladder.tsx",
			isDir: false,
		});
		expect(parseFileTarget("/C:/Users/universe/.musepi/agent/models.yml:18-24")).toMatchObject({
			path: "C:/Users/universe/.musepi/agent/models.yml",
			line: 18,
			endLine: 24,
		});
	});
});

describe("url scan", () => {
	it("finds bare urls and trims trailing punctuation", () => {
		const refs = scanUrlRefs("go to https://example.com/a/b?x=1, then (https://foo.dev/bar).");
		expect(refs.map(r => r.url)).toEqual(["https://example.com/a/b?x=1", "https://foo.dev/bar"]);
	});
});
