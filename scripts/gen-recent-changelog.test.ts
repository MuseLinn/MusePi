import { describe, expect, test } from "bun:test";
import { buildRecentChangelog } from "./gen-recent-changelog.ts";

const SAMPLE = [
	"# MusePi Changelog",
	"",
	"## [Unreleased]",
	"",
	"### 新功能",
	"",
	"- **未发布**：不应出现在精简包里。",
	"  - EN: Unreleased: should not appear.",
	"",
	"## [1.2.0] - 2026-12-03",
	"",
	"### 新功能",
	"",
	"- **版本三**：最新。",
	"  - EN: Release three.",
	"",
	"## [1.1.0-beta.1] - 2026-12-02",
	"",
	"### 修复",
	"",
	"- **版本二**：测试版。",
	"  - EN: Release two.",
	"",
	"## [1.0.0] - 2026-12-01",
	"",
	"### 新功能",
	"",
	"- **版本一**：旧版。",
	"  - EN: Release one.",
	"",
].join("\r\n");

describe("buildRecentChangelog", () => {
	test("slices only the latest N released sections, skips [Unreleased], and emits LF", async () => {
		const out = await buildRecentChangelog(SAMPLE, 2);
		expect(out).not.toContain("\r\n");
		expect(out).not.toContain("## [Unreleased]");
		expect(out).not.toContain("未发布");
		expect(out).toContain("## [1.2.0] - 2026-12-03");
		expect(out).toContain("## [1.1.0-beta.1] - 2026-12-02");
		expect(out).not.toContain("## [1.0.0]");
		expect(out).toContain("- **版本三**：最新。\n  - EN: Release three.");
		expect(out).toContain("https://muselinn.github.io/MusePi/changelog.html");
		expect(out.endsWith("\n")).toBe(true);
	});
});
