#!/usr/bin/env bun

import { describe, expect, test } from "bun:test";
import {
	buildDownloadTable,
	buildReleaseLinks,
	buildUpdateNotes,
	countReleaseEntries,
	DEFAULT_REPO,
	findReleaseSection,
	formatReleaseSummary,
	formatReleaseSummaryEn,
	isBotLogin,
	listReleaseSections,
	mergeContributors,
	parseGitHubGeneratedNotes,
	renderReleaseNotes,
	resolveReleaseScope,
	resolveReleaseVersion,
} from "./render-release-notes.ts";

const CHANGELOG = [
	"# MusePi Changelog",
	"",
	"MusePi 的发布说明。",
	"",
	"## [Unreleased]",
	"",
	"### 新功能",
	"",
	"- 未发布条目。",
	"  - EN: Unreleased entry.",
	"",
	"## [1.2.0] - 2026-11-21",
	"",
	"### 新功能",
	"",
	"- **甲**：新东西。",
	"  - EN: A.",
	"",
	"- **乙**：另一个新东西。",
	"  - EN: B.",
	"",
	"### 改进",
	"",
	"- **丙**：更好用了。",
	"  - EN: C.",
	"",
	"### 修复",
	"",
	"- **丁**：修好了。",
	"  - EN: D.",
	"",
	"- **戊**：也修好了。",
	"  - EN: E.",
	"",
	"## [1.1.0] - 2026-10-01",
	"",
	"- 平铺旧条目。",
	"",
	"- 另一条平铺旧条目。",
	"",
	"## [1.0.0] - 2026-09-01",
	"",
	"### Added",
	"",
	"- **Old**：Shipped with the English heading.",
	"  - EN: Old.",
	"",
].join("\n");

describe("listReleaseSections", () => {
	test("lists released sections in document order and skips [Unreleased]", () => {
		const sections = listReleaseSections(CHANGELOG);
		expect(sections.map(section => section.version)).toEqual(["1.2.0", "1.1.0", "1.0.0"]);
		expect(sections[0]?.date).toBe("2026-11-21");
		expect(sections[0]?.body.startsWith("### 新功能")).toBe(true);
	});

	test("keeps a beta version section", () => {
		const sections = listReleaseSections("## [1.2.0-beta.2] - 2026-11-20\n\n- 条目。\n");
		expect(sections).toEqual([{ version: "1.2.0-beta.2", date: "2026-11-20", body: "- 条目。" }]);
	});
});

describe("countReleaseEntries", () => {
	test("counts one entry per top-level bullet, not per EN child", () => {
		const section = findReleaseSection(CHANGELOG, "1.2.0");
		expect(countReleaseEntries(section?.body ?? "")).toEqual({
			added: 2,
			improved: 1,
			fixed: 2,
			uncategorized: 0,
			total: 5,
		});
	});

	test("counts a flat section as uncategorized", () => {
		const section = findReleaseSection(CHANGELOG, "1.1.0");
		expect(countReleaseEntries(section?.body ?? "")).toEqual({
			added: 0,
			improved: 0,
			fixed: 0,
			uncategorized: 2,
			total: 2,
		});
	});

	test("counts the English headings of older releases", () => {
		const section = findReleaseSection(CHANGELOG, "1.0.0");
		expect(countReleaseEntries(section?.body ?? "").added).toBe(1);
	});
});

describe("formatReleaseSummary", () => {
	test("uses the canonical category line", () => {
		expect(formatReleaseSummary({ added: 2, improved: 1, fixed: 2, uncategorized: 0, total: 5 })).toBe(
			"本次发布：2 项新功能 · 1 项改进 · 2 项修复",
		);
	});

	test("omits zero categories", () => {
		expect(formatReleaseSummary({ added: 0, improved: 0, fixed: 1, uncategorized: 0, total: 1 })).toBe(
			"本次发布：1 项修复",
		);
	});

	test("labels flat sections as other changes", () => {
		expect(formatReleaseSummary({ added: 0, improved: 0, fixed: 0, uncategorized: 2, total: 2 })).toBe(
			"本次发布：2 项其他变更",
		);
	});
});

describe("formatReleaseSummaryEn", () => {
	test("handles singular and plural categories and omits zeroes", () => {
		expect(formatReleaseSummaryEn({ added: 1, improved: 2, fixed: 1, uncategorized: 0, total: 4 })).toBe(
			"**What's in this release:** 1 new feature · 2 improvements · 1 fix",
		);
		expect(formatReleaseSummaryEn({ added: 2, improved: 1, fixed: 2, uncategorized: 1, total: 6 })).toBe(
			"**What's in this release:** 2 new features · 1 improvement · 2 fixes · 1 other change",
		);
		expect(formatReleaseSummaryEn({ added: 0, improved: 0, fixed: 0, uncategorized: 0, total: 0 })).toBe(
			"**What's in this release:** No user-facing changes",
		);
	});
});

describe("renderReleaseNotes", () => {
	test("puts changes first without duplicating the release title, then Downloads", () => {
		const body = renderReleaseNotes({ changelog: CHANGELOG, version: "1.2.0", tag: "v1.2.0" });
		expect(body.startsWith("**What's in this release:** 2 new features · 1 improvement · 2 fixes\n")).toBe(true);
		expect(body).not.toContain("# MusePi 1.2.0");
		expect(body).not.toContain("## [1.2.0]");
		expect(body).toContain("### Downloads\n\n| Platform | Download |");
		expect(body.indexOf("### New Features")).toBeLessThan(body.indexOf("### Downloads"));
		expect(body.indexOf("<summary>中文更新日志")).toBeLessThan(body.indexOf("### Downloads"));
		expect(body).toContain(
			`[MusePi-1.2.0-arm64.dmg](https://github.com/${DEFAULT_REPO}/releases/download/v1.2.0/MusePi-1.2.0-arm64.dmg)`,
		);
	});

	test("bolds multi-part English leads up to 160 characters", () => {
		const lead =
			"Persist Bot/group session ownership in JSONL headers with cold-activation recovery, fix npm publish TS5055 collision, and roll up stable release notes";
		expect(lead.length).toBeGreaterThan(100);
		expect(lead.length).toBeLessThanOrEqual(160);
		const sample = [
			"## [1.3.0] - 2026-12-25",
			"",
			"### 修复",
			"",
			`- **综合修复**：说明。`,
			`  - EN: ${lead}: details follow.`,
			"",
		].join("\n");
		const body = renderReleaseNotes({ changelog: sample, version: "1.3.0", tag: "v1.3.0" });
		expect(body).toContain(`- **${lead}**: details follow.`);
	});

	test("renders English-first entries with a collapsible Chinese section", () => {
		const body = renderReleaseNotes({ changelog: CHANGELOG, version: "1.2.0", tag: "v1.2.0" });
		expect(body).toContain("**What's in this release:** 2 new features · 1 improvement · 2 fixes");
		expect(body).toContain("### New Features\n\n- A.\n\n- B.");
		expect(body).toContain("### Improvements\n\n- C.");
		expect(body).toContain("### Bug Fixes\n\n- D.\n\n- E.");
		expect(body).toContain("<summary>中文更新日志（本次发布：2 项新功能 · 1 项改进 · 2 项修复）</summary>");
		expect(body).toContain("### 新功能");
		expect(body).toContain("**甲**：新东西。");
		expect(body).not.toContain("  - EN: A.");
		expect(body).not.toContain("未发布条目");
	});

	test("links the full changelog and the previous release comparison", () => {
		const body = renderReleaseNotes({ changelog: CHANGELOG, version: "1.2.0", tag: "v1.2.0" });
		expect(body).toContain("[Full Changelog Site](https://muselinn.github.io/MusePi/changelog.html)");
		expect(body).toContain(
			`**Full Changelog**: [v1.1.0...v1.2.0](https://github.com/${DEFAULT_REPO}/compare/v1.1.0...v1.2.0)`,
		);
	});

	test("uses the asset tag for downloads but the release tag for comparison", () => {
		const beta = [
			"## [1.2.0-beta.1] - 2026-11-22",
			"",
			"### 修复",
			"",
			"- **乙**：beta 修复。",
			"",
			"## [1.1.0] - 2026-10-01",
			"",
			"### 修复",
			"",
			"- **甲**：上一条修复。",
			"",
		].join("\n");
		const body = renderReleaseNotes({
			changelog: beta,
			version: "1.2.0-beta.1",
			tag: "v1.2.0-beta.1",
			assetsTag: "channel-beta",
		});
		expect(body).toContain(`/releases/download/channel-beta/MusePi-1.2.0-beta.1-arm64.dmg`);
		expect(body).toContain("/compare/v1.1.0...v1.2.0-beta.1");
	});

	test("refuses a tag that does not match the version", () => {
		expect(() => renderReleaseNotes({ changelog: CHANGELOG, version: "1.2.0", tag: "v1.1.0" })).toThrow(
			'tag "v1.1.0" does not match version 1.2.0',
		);
	});

	test("falls back to the releases list when no older section exists", () => {
		const single = "## [1.0.0] - 2026-09-01\n\n### 新功能\n\n- **甲**：新东西。\n";
		const body = renderReleaseNotes({ changelog: single, version: "1.0.0", tag: "v1.0.0" });
		expect(body).toContain(`[All Releases](https://github.com/${DEFAULT_REPO}/releases)`);
	});

	test("throws when the released version has no section", () => {
		expect(() => renderReleaseNotes({ changelog: CHANGELOG, version: "9.9.9", tag: "v9.9.9" })).toThrow(
			"no `## [9.9.9]` section",
		);
	});
});

describe("buildUpdateNotes", () => {
	test("leads with the version heading and the category counts", () => {
		const section = findReleaseSection(CHANGELOG, "1.2.0");
		expect(section).toBeDefined();
		const notes = buildUpdateNotes(section!);
		const head = notes.slice(0, 200);
		expect(notes.startsWith("## [1.2.0] - 2026-11-21\n")).toBe(true);
		expect(head).toContain("本次发布：2 项新功能 · 1 项改进 · 2 项修复");
		expect(head).toContain("### 新功能");
		expect(notes).toContain("**甲**：新东西。");
		expect(notes).toContain("  - EN: A.");
	});
});

describe("resolveReleaseVersion", () => {
	test("derives the version from --tag when --version is omitted", () => {
		expect(resolveReleaseVersion({ tag: "v1.2.0", packageVersion: "1.1.0" })).toEqual({
			version: "1.2.0",
			tag: "v1.2.0",
		});
	});

	test("keeps a beta tag and its version aligned", () => {
		expect(resolveReleaseVersion({ tag: "v1.2.0-beta.1", packageVersion: "1.1.0" })).toEqual({
			version: "1.2.0-beta.1",
			tag: "v1.2.0-beta.1",
		});
	});

	test("falls back to the package version and v<version>", () => {
		expect(resolveReleaseVersion({ packageVersion: "1.2.0" })).toEqual({ version: "1.2.0", tag: "v1.2.0" });
	});

	test("rejects an explicit tag that differs from the version", () => {
		expect(() => resolveReleaseVersion({ version: "1.2.0", tag: "v1.1.0", packageVersion: "1.2.0" })).toThrow(
			'tag "v1.1.0" does not match version 1.2.0',
		);
	});

	test("rejects a tag without the v prefix", () => {
		expect(() => resolveReleaseVersion({ tag: "1.2.0", packageVersion: "1.2.0" })).toThrow(
			'must use the release form "v<version>"',
		);
	});
});

describe("building blocks", () => {
	test("download table follows the asset tag, with the APK under the mobile tag", () => {
		const table = buildDownloadTable("1.2.0", "channel-beta");
		expect(table).toContain("| Android |");
		expect(table).toContain("/releases/download/mobile-v1.2.0/MusePi-1.2.0-app-debug.apk");
		expect(table).toContain("/releases/download/channel-beta/MusePi-1.2.0-arm64.dmg");
	});

	test("release links honour a custom repository", () => {
		const links = buildReleaseLinks({ version: "1.2.0", tag: "v1.2.0", previousVersion: "1.1.0", repo: "o/r" });
		expect(links).toContain("https://github.com/o/r/compare/v1.1.0...v1.2.0");
		expect(links).toContain("https://github.com/o/r/blob/main/packages/coding-agent/CHANGELOG.musepi.md");
	});
});

describe("renderReleaseNotes --max-chars", () => {
	const enBody = "This is a long enough English entry sentence to force truncation across categories. "
		.repeat(6)
		.trim();
	const zhBody = "这是一段足够长的正文，用来把页面撑到需要截断的长度。".repeat(12);
	const entry = (title: string, enLead: string): string[] => [
		`- **${title}**：${zhBody}`,
		`  - EN: ${enLead}: ${enBody}`,
	];
	const LONG_CHANGELOG = [
		"## [2.0.0] - 2026-11-21",
		"",
		"### 新功能",
		"",
		...entry("甲", "Alpha"),
		"",
		...entry("乙", "Beta"),
		"",
		...entry("丙", "Gamma"),
		"",
		"### 改进",
		"",
		...entry("丁", "Delta"),
		"",
		...entry("戊", "Epsilon"),
		"",
		"### 修复",
		"",
		...entry("己", "Zeta"),
		"",
		"## [1.0.0] - 2026-09-01",
		"",
		"### 修复",
		"",
		...entry("庚", "Eta"),
		"",
	].join("\n");
	const chars = (text: string): number => [...text].length;
	const render = (maxChars?: number): string =>
		renderReleaseNotes({ changelog: LONG_CHANGELOG, version: "2.0.0", tag: "v2.0.0", maxChars });
	const SHOWN_TITLES = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"];

	test("keeps the body unchanged when it fits the budget", () => {
		const full = render();
		expect(render(chars(full))).toBe(full);
		expect(render(chars(full) + 1)).toBe(full);
	});

	test("drops Chinese details before trimming English entries, keeping counts consistent", () => {
		const full = render();
		const budget = Math.floor(chars(full) * 0.4);
		const capped = render(budget);
		expect(chars(capped)).toBeLessThanOrEqual(budget);
		expect(capped).not.toContain("中文更新日志");

		const shown = [...capped.matchAll(/^- \*\*(.+?)\*\*/gm)].map(match => match[1]!);
		const omitted = Number(/(\d+) more changes? (?:is|are) omitted here/.exec(capped)?.[1]);
		expect(shown.length).toBeGreaterThan(0);
		expect(shown.length).toBeLessThan(SHOWN_TITLES.length);
		expect(Number.isInteger(omitted)).toBe(true);
		expect(shown.length + omitted).toBe(SHOWN_TITLES.length);
		expect(capped).toContain("**What's in this release:** 3 new features · 2 improvements · 1 fix");
		expect(capped).toContain(
			`[full changelog](https://github.com/${DEFAULT_REPO}/blob/main/packages/coding-agent/CHANGELOG.musepi.md)`,
		);
	});

	test("never ends an entry mid-way", () => {
		const capped = render(Math.floor(chars(render()) * 0.4));
		const entries = capped.split("\n\n").filter(block => block.startsWith("- "));
		expect(entries.length).toBeGreaterThan(0);
		for (const block of entries) {
			expect(block.endsWith(".")).toBe(true);
		}
		const shown = new Set([...capped.matchAll(/^- \*\*(.+?)\*\*/gm)].map(match => match[1]));
		for (const title of SHOWN_TITLES) {
			if (!shown.has(title)) expect(capped).not.toContain(`- **${title}**`);
		}
	});

	test("refuses a budget that cannot hold the fixed blocks", () => {
		expect(() => render(100)).toThrow("nothing is left to fit --max-chars 100");
	});
});

describe("contributors and PR list", () => {
	test("isBotLogin filters bot suffix and known automation accounts", () => {
		expect(isBotLogin("dependabot[bot]")).toBe(true);
		expect(isBotLogin("github-actions[bot]")).toBe(true);
		expect(isBotLogin("copilot-pull-request-reviewer")).toBe(true);
		expect(isBotLogin("chatgpt-codex-connector")).toBe(true);
		expect(isBotLogin("MuseLinn")).toBe(false);
		expect(isBotLogin("alice-dev")).toBe(false);
	});

	test("parseGitHubGeneratedNotes extracts PRs, contributors, and new contributors without bots", () => {
		const notes = [
			"## What's Changed",
			"* feat: add foo by @alice in https://github.com/MuseLinn/MusePi/pull/101",
			"* chore: bump deps by @dependabot[bot] in https://github.com/MuseLinn/MusePi/pull/102",
			"* fix: bar by @Bob in https://github.com/MuseLinn/MusePi/pull/103",
			"",
			"## New Contributors",
			"* @Bob made their first contribution in https://github.com/MuseLinn/MusePi/pull/103",
			"* @dependabot[bot] made their first contribution in https://github.com/MuseLinn/MusePi/pull/102",
			"",
			"**Full Changelog**: https://github.com/MuseLinn/MusePi/compare/v1.0.0...v1.1.0",
		].join("\n");

		const parsed = parseGitHubGeneratedNotes(notes);
		expect(parsed.pullRequests).toEqual([
			{ number: 101, title: "feat: add foo", author: "alice" },
			{ number: 102, title: "chore: bump deps", author: undefined },
			{ number: 103, title: "fix: bar", author: "Bob" },
		]);
		expect(parsed.contributors).toEqual([{ login: "alice" }, { login: "Bob", firstPrNumber: 103 }]);
	});

	test("mergeContributors deduplicates case-insensitively and keeps firstPrNumber", () => {
		const merged = mergeContributors(
			[{ login: "Bob", firstPrNumber: 103 }, { login: "alice" }],
			["bob", "charlie", "github-actions[bot]"],
		);
		expect(merged).toEqual([{ login: "alice" }, { login: "Bob", firstPrNumber: 103 }, { login: "charlie" }]);
	});

	test("renderReleaseNotes renders contributor credits and drops PR details before entries under --max-chars", () => {
		const contributors = [{ login: "alice" }, { login: "Bob", firstPrNumber: 103 }];
		const pullRequests = [
			{ number: 101, title: "feat: a very long pull request title ".repeat(4).trim(), author: "alice" },
			{ number: 103, title: "fix: bar", author: "Bob" },
		];
		const full = renderReleaseNotes({
			changelog: CHANGELOG,
			version: "1.2.0",
			tag: "v1.2.0",
			contributors,
			pullRequests,
		});
		expect(full).toContain("### Contributors\n\nThanks to @alice · @Bob for contributing to this release!");
		expect(full).toContain(
			`### New Contributors\n\n- @Bob made their first contribution in [#103](https://github.com/${DEFAULT_REPO}/pull/103)`,
		);
		expect(full).toContain("<summary>Full PR List (2)</summary>");

		const withoutPrs = renderReleaseNotes({
			changelog: CHANGELOG,
			version: "1.2.0",
			tag: "v1.2.0",
			contributors,
		});
		const capped = renderReleaseNotes({
			changelog: CHANGELOG,
			version: "1.2.0",
			tag: "v1.2.0",
			contributors,
			pullRequests,
			maxChars: [...withoutPrs].length,
		});
		expect(capped).not.toContain("<summary>Full PR List");
		expect(capped).toContain("### Contributors");
		expect(capped).toContain("- A.");
		expect(capped).toContain("- E.");
		expect(capped).not.toContain("omitted here");
	});
});

describe("stable-to-stable rollup", () => {
	const STABLE_AFTER_BETAS = [
		"## [2.0.0] - 2026-12-25",
		"",
		"### 修复",
		"",
		"- **共享修复**：正式版定稿文案。",
		"  - EN: Shared fix final wording.",
		"",
		"- **正式版修复**：最后修好的。",
		"  - EN: Final fix.",
		"",
		"## [2.0.0-beta.2] - 2026-12-24",
		"",
		"### 新功能",
		"",
		"- **Beta 功能**：测试期新功能。",
		"  - EN: Beta feature.",
		"",
		"### 修复",
		"",
		"- **共享修复**：测试版旧文案。",
		"  - EN: Shared fix old wording.",
		"",
		"## [2.0.0-beta.1] - 2026-12-23",
		"",
		"### 改进",
		"",
		"- **Beta 改进**：测试期改进。",
		"  - EN: Beta improvement.",
		"",
		"## [1.9.0] - 2026-12-01",
		"",
		"### 修复",
		"",
		"- **上一正式版**：不要混入。",
		"  - EN: Previous stable.",
		"",
	].join("\n");

	test("stable release rolls up trailing beta sections back to previous stable and deduplicates titles", () => {
		const sections = listReleaseSections(STABLE_AFTER_BETAS);
		const scope = resolveReleaseScope(sections, "2.0.0");
		expect(scope.previousVersion).toBe("1.9.0");
		expect(scope.rolledUpVersions).toEqual(["2.0.0", "2.0.0-beta.2", "2.0.0-beta.1"]);

		const body = renderReleaseNotes({ changelog: STABLE_AFTER_BETAS, version: "2.0.0", tag: "v2.0.0" });
		expect(body).toContain("**What's in this release:** 1 new feature · 1 improvement · 2 fixes");
		expect(body).toContain("- Beta feature.");
		expect(body).toContain("- Beta improvement.");
		expect(body).toContain("- Shared fix final wording.");
		expect(body).not.toContain("Shared fix old wording.");
		expect(body).not.toContain("Previous stable.");
		expect(body).toContain("**共享修复**：正式版定稿文案。");
		expect(body).not.toContain("测试版旧文案");
		expect(body).not.toContain("**上一正式版**");
		expect(body).toContain(`/compare/v1.9.0...v2.0.0`);
	});

	test("beta release stays incremental against the immediately older section", () => {
		const sections = listReleaseSections(STABLE_AFTER_BETAS);
		const scope = resolveReleaseScope(sections, "2.0.0-beta.2");
		expect(scope.previousVersion).toBe("2.0.0-beta.1");
		expect(scope.rolledUpVersions).toEqual(["2.0.0-beta.2"]);
		expect(scope.body).not.toContain("**Beta 改进**");
	});
});
