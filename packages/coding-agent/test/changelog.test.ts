import { describe, expect, test } from "bun:test";
import { getChangelogPath } from "../src/config";
import {
	formatChangelogVersion,
	getNewEntries,
	parseChangelog,
	parseChangelogVersion,
	renderChangelogEntries,
	selectStartupChangelog,
} from "../src/utils/changelog.js";

const entry = (
	v: string,
	content = `## [${v}] - 2026-08-16\n\n### Added\n\n- something`,
): Parameters<typeof selectStartupChangelog>[0][number] => {
	const parsed = parseChangelogVersion(v)!;
	return { ...parsed, content };
};

describe("changelog — one source", () => {
	test("parseChangelog reads the slim bundled recent release notes with no upstream fallback", async () => {
		// packages/coding-agent/CHANGELOG.recent.md is the slim in-app/npm bundle
		// generated from the newest 10 releases of CHANGELOG.musepi.md; older
		// sections live in CHANGELOG.archive.md for the site history and are not
		// bundled.
		const entries = await parseChangelog(getChangelogPath());
		const versions = entries.map(e => formatChangelogVersion(e));
		// The first shipped section is the current release; derive it from the
		// package version so a version bump does not rot this assertion.
		const pkg = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as { version: string };
		expect(versions[0]).toBe(pkg.version);
		expect(versions.length).toBeLessThanOrEqual(10);
		expect(versions.some(v => v.startsWith("0.4."))).toBe(false);
		const archive = await Bun.file(new URL("../CHANGELOG.archive.md", import.meta.url)).text();
		expect(archive).toContain("## [0.7.8] -");
		expect(archive).toContain("## [0.7.6] -");
		expect(archive).toContain("## [0.4.17] -");
	});

	test("getChangelogPath points at CHANGELOG.recent.md", () => {
		expect(getChangelogPath()).toEndWith("CHANGELOG.recent.md");
	});

	test("parses prerelease versions and orders beta releases before the stable release", () => {
		expect(parseChangelogVersion("0.8.3-beta.1")).toMatchObject({
			major: 0,
			minor: 8,
			patch: 3,
			prerelease: "beta.1",
		});
		expect(parseChangelogVersion("0.8.3+build.5")).toMatchObject({ major: 0, minor: 8, patch: 3 });
		expect(parseChangelogVersion("not-a-version")).toBeUndefined();
		const entry = (version: string) => {
			const parsed = parseChangelogVersion(version)!;
			return { ...parsed, content: `## [${version}]` };
		};
		const entries = [entry("0.8.3-beta.2"), entry("0.8.3")];
		expect(getNewEntries(entries, "0.8.3-beta.1").map(formatChangelogVersion)).toEqual(["0.8.3-beta.2", "0.8.3"]);
		expect(getNewEntries(entries, "0.8.3-beta.2").map(formatChangelogVersion)).toEqual(["0.8.3"]);
		expect(getNewEntries(entries, "0.8.3")).toEqual([]);
	});
});

describe("renderChangelogEntries — locale projection", () => {
	const flat = (): Parameters<typeof selectStartupChangelog>[0][number] => ({
		major: 0,
		minor: 7,
		patch: 5,
		content: `## [0.7.5] - 2026-11-13

- **子代理会话保持可见**：名册改由磁盘记录派生。
  - EN: Subagent sessions stay visible. The roster now derives from disk.`,
	});

	test("English keeps the bold title when it promotes the EN child", () => {
		// The what's-new card turns a bold span into its heading; dropping it
		// here left every English highlight without a title (and therefore
		// without a card) — the panel showed "0 changes" for every version.
		const rendered = renderChangelogEntries([flat()], { locale: "en-US", oldestFirst: false });
		expect(rendered.markdown).toContain("- **子代理会话保持可见**：Subagent sessions stay visible.");
		expect(rendered.markdown).not.toContain("EN:");
	});

	test("Chinese keeps the main bullet and drops the EN child", () => {
		const rendered = renderChangelogEntries([flat()], { locale: "zh-CN", oldestFirst: false });
		expect(rendered.markdown).toContain("- **子代理会话保持可见**：名册改由磁盘记录派生。");
		expect(rendered.markdown).not.toContain("Subagent sessions stay visible");
	});
});

describe("selectStartupChangelog — marker handling", () => {
	test("marker newer than current (version-system switch) shows the series entries", () => {
		// Pre-split upstream marker 17.3.0 vs MusePi changelog 0.4.x — the
		// naive >-filter would hide everything forever; treat as first-seen.
		const entries = [entry("0.4.0"), entry("0.4.1")];
		const sel = selectStartupChangelog(entries, "17.3.0", "0.4.1");
		expect(sel.markdown).toContain("0.4.1");
		expect(sel.persistCurrentVersion).toBe(true);
	});

	test("normal upgrade shows only entries above the marker", () => {
		const entries = [entry("0.4.0"), entry("0.4.1")];
		const sel = selectStartupChangelog(entries, "0.4.0", "0.4.1");
		expect(sel.markdown).toContain("0.4.1");
		expect(sel.markdown).not.toContain("0.4.0");
		expect(sel.persistCurrentVersion).toBe(true);
	});

	test("marker equal to current is a no-op", () => {
		const entries = [entry("0.4.1")];
		const sel = selectStartupChangelog(entries, "0.4.1", "0.4.1");
		expect(sel.markdown).toBeUndefined();
		expect(sel.persistCurrentVersion).toBe(false);
	});

	test("stable upgrade rolls up trailing beta entries so none are dropped by the 3-entry cap", () => {
		const entries = [
			entry("0.8.5", "## [0.8.5] - 2026-12-25\n\n### 修复\n\n- **正式修复**：定稿。\n  - EN: Final fix."),
			entry(
				"0.8.5-beta.4",
				"## [0.8.5-beta.4] - 2026-12-24\n\n### 修复\n\n- **正式修复**：旧文案。\n  - EN: Old fix.",
			),
			entry(
				"0.8.5-beta.3",
				"## [0.8.5-beta.3] - 2026-12-23\n\n### 新功能\n\n- **B3 功能**：描述。\n  - EN: B3 feature.",
			),
			entry(
				"0.8.5-beta.2",
				"## [0.8.5-beta.2] - 2026-12-22\n\n### 改进\n\n- **B2 改进**：描述。\n  - EN: B2 improvement.",
			),
			entry(
				"0.8.5-beta.1",
				"## [0.8.5-beta.1] - 2026-12-21\n\n### 新功能\n\n- **B1 功能**：描述。\n  - EN: B1 feature.",
			),
			entry("0.8.4", "## [0.8.4] - 2026-12-01\n\n### 修复\n\n- **旧版**：不应出现。"),
		];
		const zh = selectStartupChangelog(entries, "0.8.4", "0.8.5", "zh-CN");
		expect(zh.selectedEntries).toBe(1);
		expect(zh.changeCount).toBe(4);
		expect(zh.markdown).toContain("**正式修复**：定稿。");
		expect(zh.markdown).not.toContain("旧文案");
		expect(zh.markdown).toContain("**B1 功能**");
		expect(zh.markdown).toContain("**B2 改进**");
		expect(zh.markdown).toContain("**B3 功能**");
		expect(zh.markdown).not.toContain("**旧版**");

		const en = selectStartupChangelog(entries, "0.8.4", "0.8.5", "en-US");
		expect(en.markdown).toContain("**正式修复**：Final fix.");
		expect(en.markdown).toContain("**B1 功能**：B1 feature.");
		expect(en.markdown).not.toContain("EN:");
	});

	test("beta upgrade remains incremental", () => {
		const entries = [
			entry("0.8.5-beta.2", "## [0.8.5-beta.2]\n\n### 修复\n\n- **B2**：new."),
			entry("0.8.5-beta.1", "## [0.8.5-beta.1]\n\n### 修复\n\n- **B1**：old."),
		];
		const sel = selectStartupChangelog(entries, "0.8.5-beta.1", "0.8.5-beta.2");
		expect(sel.selectedEntries).toBe(1);
		expect(sel.markdown).toContain("**B2**");
		expect(sel.markdown).not.toContain("**B1**");
	});
});
