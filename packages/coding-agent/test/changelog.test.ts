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
	return { major: parsed.major, minor: parsed.minor, patch: parsed.patch, content };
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
});
