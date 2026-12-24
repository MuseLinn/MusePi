import { describe, expect, test } from "bun:test";
import {
	archiveExcessChangelogSections,
	mergeFragmentsIntoChangelog,
	normalizeCategory,
	parseFragment,
	validateFragmentsAndChangelog,
} from "./changelog-fragments.ts";

const BASE_CHANGELOG = [
	"# MusePi Changelog",
	"",
	"## [Unreleased]",
	"",
	"### 修复",
	"",
	"- **已有修复**：旧问题已解决。",
	"  - EN: Existing fix: old issue resolved.",
	"",
	"## [1.0.0] - 2026-12-01",
	"",
	"### 新功能",
	"",
	"- **初版**：发布。",
	"  - EN: Initial release.",
	"",
].join("\n");

describe("normalizeCategory", () => {
	test("accepts canonical Chinese names and English aliases", () => {
		expect(normalizeCategory("新功能")).toBe("新功能");
		expect(normalizeCategory("added")).toBe("新功能");
		expect(normalizeCategory("feat # inline comment")).toBe("新功能");
		expect(normalizeCategory("改进")).toBe("改进");
		expect(normalizeCategory("Changed")).toBe("改进");
		expect(normalizeCategory("perf")).toBe("改进");
		expect(normalizeCategory("修复")).toBe("修复");
		expect(normalizeCategory("fix")).toBe("修复");
		expect(normalizeCategory("unknown")).toBeNull();
	});
});

describe("parseFragment", () => {
	test("parses a valid fragment with bold title and indented EN line", () => {
		const raw = [
			"---",
			"category: 新功能 # 新功能 | 改进 | 修复",
			"---",
			"",
			"- **新能力**：用户可以这样做。",
			"  - EN: New capability: users can do this.",
			"",
		].join("\n");
		const parsed = parseFragment("new-cap.md", raw);
		expect(parsed.problems).toEqual([]);
		expect(parsed.category).toBe("新功能");
		expect(parsed.entries).toHaveLength(1);
	});

	test("rejects missing frontmatter, invalid category, and missing EN child", () => {
		expect(parseFragment("a.md", "- **标题**：无头。\n  - EN: No header.").problems[0]?.message).toContain(
			"frontmatter",
		);
		const badCat = "---\ncategory: misc\n---\n\n- **标题**：说明。\n  - EN: Desc.\n";
		expect(parseFragment("b.md", badCat).problems.some(p => p.message.includes("invalid category"))).toBe(true);
		const noEn = "---\ncategory: 修复\n---\n\n- **标题**：缺英文。\n";
		expect(parseFragment("c.md", noEn).problems.some(p => p.message.includes("missing its indented"))).toBe(true);
		const noBold = "---\ncategory: 改进\n---\n\n- 普通条目。\n  - EN: Plain entry.\n";
		expect(parseFragment("d.md", noBold).problems.some(p => p.message.includes("bold title"))).toBe(true);
	});

	test("rejects duplicate EN child lines in one entry", () => {
		const raw = ["---", "category: 修复", "---", "", "- **标题**：说明。", "  - EN: First.", "  - EN: Second."].join(
			"\n",
		);
		const parsed = parseFragment("dup-en.md", raw);
		expect(parsed.problems.some(p => p.message.includes("more than one"))).toBe(true);
	});
});

describe("mergeFragmentsIntoChangelog", () => {
	test("merges entries into canonical category order and skips duplicate titles", () => {
		const result = mergeFragmentsIntoChangelog(BASE_CHANGELOG, [
			{
				filename: "b-fix.md",
				category: "修复",
				entries: ["- **已有修复**：重复条目。\n  - EN: Duplicate existing fix."],
			},
			{
				filename: "a-feat.md",
				category: "新功能",
				entries: ["- **搜索过滤**：支持按标签筛选。\n  - EN: Search filter: filter by tag."],
			},
		]);
		expect(result.addedCount).toBe(1);
		expect(result.skippedDuplicates).toBe(1);
		const featIdx = result.content.indexOf("### 新功能");
		const fixIdx = result.content.indexOf("### 修复");
		expect(featIdx).toBeGreaterThan(-1);
		expect(fixIdx).toBeGreaterThan(featIdx);
		expect(result.content).toContain("搜索过滤");
		expect(result.content).not.toContain("重复条目");
	});
});

describe("validateFragmentsAndChangelog", () => {
	test("catches duplicates across fragments and against Unreleased", () => {
		const res = validateFragmentsAndChangelog(BASE_CHANGELOG, [
			{
				filename: "one.md",
				content: "---\ncategory: 新功能\n---\n\n- **同步标题**：第一份。\n  - EN: First copy.\n",
			},
			{
				filename: "two.md",
				content: "---\ncategory: 改进\n---\n\n- **同步标题**：第二份。\n  - EN: Second copy.\n",
			},
			{
				filename: "three.md",
				content:
					"---\ncategory: 修复\n---\n\n- **已有修复**：撞上了 Unreleased。\n  - EN: Collides with Unreleased.\n",
			},
		]);
		expect(res.problems.some(p => p.file === "two.md" && p.message.includes("duplicate"))).toBe(true);
		expect(res.problems.some(p => p.file === "three.md" && p.message.includes("duplicate"))).toBe(true);
	});

	test("enforces changelog voice rules on fragment titles", () => {
		const res = validateFragmentsAndChangelog(BASE_CHANGELOG, [
			{
				filename: "voice.md",
				content: "---\ncategory: 改进\n---\n\n- **对标 openchamber 改写菜单**：用户说明。\n  - EN: Menu tweak.\n",
			},
		]);
		expect(res.problems.some(p => p.file === "voice.md" && p.message.includes("provenance"))).toBe(true);
	});
});

describe("archiveExcessChangelogSections", () => {
	test("moves oldest released sections verbatim while respecting minRetainedReleases", () => {
		const pad = "内容".repeat(40);
		const main = [
			"# MusePi Changelog",
			"",
			"## [Unreleased]",
			"",
			"## [1.3.0] - 2026-12-03",
			`- **新**：${pad}`,
			"",
			"## [1.2.0] - 2026-12-02",
			`- **中**：${pad}`,
			"",
			"## [1.1.0] - 2026-12-01",
			`- **旧**：${pad}`,
			"",
		].join("\n");
		const archive = [
			"# MusePi 更新日志归档（1.0.0 及更早）",
			"",
			"Archive of release sections moved out of `CHANGELOG.musepi.md` (1.0.0 and older).",
			"",
			"## [1.0.0] - 2026-11-01",
			"- **最早**：初始版本。",
			"",
		].join("\n");

		const moved = archiveExcessChangelogSections(main, archive, {
			maxBytes: 250,
			minRetainedReleases: 1,
		});
		expect(moved.movedVersions).toEqual(["1.2.0", "1.1.0"]);
		expect(moved.mainContent).toContain("## [1.3.0]");
		expect(moved.mainContent).not.toContain("## [1.2.0]");
		expect(moved.mainContent).not.toContain("## [1.1.0]");
		expect(moved.archiveContent).toContain("（1.2.0 及更早）");
		expect(moved.archiveContent).toContain("(1.2.0 and older)");
		expect(moved.archiveContent.indexOf("## [1.2.0]")).toBeLessThan(moved.archiveContent.indexOf("## [1.1.0]"));
		expect(moved.archiveContent.indexOf("## [1.1.0]")).toBeLessThan(moved.archiveContent.indexOf("## [1.0.0]"));
	});

	test("keeps at least minRetainedReleases even when over maxBytes", () => {
		const main = "## [Unreleased]\n\n## [1.2.0] - 2026-12-02\n- big\n\n## [1.1.0] - 2026-12-01\n- big\n";
		const archive = "# MusePi 更新日志归档（1.0.0 及更早）\n\n## [1.0.0] - 2026-11-01\n- old\n";
		const res = archiveExcessChangelogSections(main, archive, { maxBytes: 10, minRetainedReleases: 2 });
		expect(res.movedVersions).toEqual([]);
	});
});
