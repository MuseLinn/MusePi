#!/usr/bin/env bun

import { describe, expect, test } from "bun:test";
import {
	buildDownloadTable,
	buildReleaseLinks,
	buildUpdateNotes,
	buildUpdateRecentReleases,
	classifyReleaseEntry,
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
	test("download table follows the asset tag, with Android and HarmonyOS under their own tags", () => {
		const table = buildDownloadTable("1.2.0", "channel-beta");
		expect(table).toContain("| Android |");
		expect(table).toContain("/releases/download/mobile-v1.2.0/MusePi-1.2.0-android-arm64.apk");
		expect(table).toContain("signed release APK");
		expect(table).not.toContain("app-debug.apk");
		expect(table).toContain("| HarmonyOS (Phone / Tablet / 2in1) |");
		expect(table).toContain("/releases/download/harmony-v1.2.0/MusePi-1.2.0-harmony-universal-unsigned.hap");
		expect(table).toContain("deploy-harmony.mjs");
		expect(table).toContain("AppGallery invite-test");
		expect(table).toContain("/releases/download/channel-beta/MusePi-1.2.0-arm64.dmg");
	});

	test("product-scoped download tables include only that product's downloads", () => {
		const mobile = buildDownloadTable("1.2.0", "mobile-v1.2.0", DEFAULT_REPO, "mobile");
		expect(mobile).toContain("/releases/download/mobile-v1.2.0/MusePi-1.2.0-android-arm64.apk");
		expect(mobile).toContain("/releases/download/mobile-v1.2.0/SHA256SUMS.txt");
		expect(mobile).not.toContain("arm64.dmg");
		expect(mobile).not.toContain("harmony-universal-unsigned.hap");

		const harmony = buildDownloadTable("1.0.0", "harmony-v1.0.0", DEFAULT_REPO, "harmony");
		expect(harmony).toContain("/releases/download/harmony-v1.0.0/MusePi-1.0.0-harmony-universal-unsigned.hap");
		expect(harmony).toContain("/releases/download/harmony-v1.0.0/MusePi-1.0.0-harmony-sideload-bundle.tar.gz");
		expect(harmony).toContain("/releases/download/harmony-v1.0.0/SHA256SUMS.txt");
		expect(harmony).not.toContain("android-arm64.apk");
		expect(harmony).not.toContain("arm64.dmg");

		const desktop = buildDownloadTable("1.2.0", "v1.2.0", DEFAULT_REPO, "desktop");
		expect(desktop).toContain("MusePi-1.2.0-arm64.dmg");
		expect(desktop).not.toContain("| Android |");
		expect(desktop).not.toContain("| HarmonyOS");

		const tui = buildDownloadTable("0.5.0", "tui-v0.5.0", DEFAULT_REPO, "tui");
		expect(tui).toContain("| Terminal (TUI / CLI · npm) |");
		expect(tui).toContain("bun install -g @musepi/pi-coding-agent@0.5.0");
		expect(tui).toContain("npm install -g @musepi/pi-coding-agent@0.5.0");
		expect(tui.indexOf("bun install -g @musepi/pi-coding-agent@0.5.0")).toBeLessThan(
			tui.indexOf("npm install -g @musepi/pi-coding-agent@0.5.0"),
		);
		expect(tui.indexOf("Terminal (TUI / CLI · npm)")).toBeLessThan(tui.indexOf("musepi-darwin-arm64"));
		expect(tui).toContain("/releases/download/tui-v0.5.0/musepi-darwin-arm64");
		expect(tui).toContain("/releases/download/tui-v0.5.0/SHA256SUMS.txt");
		expect(tui).not.toContain("arm64.dmg");

		const stableAll = buildDownloadTable("1.2.0", "v1.2.0", DEFAULT_REPO, "all");
		expect(stableAll).toContain("bun install -g @musepi/pi-coding-agent@1.2.0");
		expect(stableAll).toContain("npm install -g @musepi/pi-coding-agent@1.2.0");
		expect(stableAll.indexOf("bun install -g @musepi/pi-coding-agent@1.2.0")).toBeLessThan(
			stableAll.indexOf("npm install -g @musepi/pi-coding-agent@1.2.0"),
		);

		const betaAll = buildDownloadTable("1.2.0-beta.1", "channel-beta", DEFAULT_REPO, "all");
		expect(betaAll).not.toContain("Terminal (TUI / CLI · npm)");
		const betaTui = buildDownloadTable("1.2.0-beta.1", "channel-beta", DEFAULT_REPO, "tui");
		expect(betaTui).not.toContain("Terminal (TUI / CLI · npm)");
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

	test("buildUpdateRecentReleases handles beta targets, same-cycle betas, older stable rollups, limit, and byte cap", () => {
		const history = [
			"## [0.9.3-beta.3] - 2027-01-03",
			"",
			"### 新功能",
			"",
			"- **Beta 3**：三。",
			"  - EN: Beta 3: three.",
			"",
			"## [0.9.3-beta.2] - 2027-01-02",
			"",
			"### 改进",
			"",
			"- **Beta 2**：二。",
			"  - EN: Beta 2: two.",
			"",
			"## [0.9.3-beta.1] - 2027-01-01",
			"",
			"### 修复",
			"",
			"- **Beta 1**：一。",
			"  - EN: Beta 1: one.",
			"",
			"## [0.9.2] - 2026-12-31",
			"",
			"### 新功能",
			"",
			"- **0.9.2 正式**：定稿。",
			"  - EN: 0.9.2 stable: final.",
			"",
			"## [0.9.2-beta.1] - 2026-12-30",
			"",
			"### 修复",
			"",
			"- **0.9.2 beta 项**：已并入 0.9.2。",
			"  - EN: 0.9.2 beta item: rolled into 0.9.2.",
			"",
			"## [0.9.1] - 2026-12-29",
			"",
			"### 修复",
			"",
			"- **0.9.1 正式**：旧正式版。",
			"  - EN: 0.9.1 stable: older stable.",
			"",
		].join("\n");
		const sections = listReleaseSections(history);

		// Targeting beta.3 emits beta.3, beta.2, beta.1 individually, then rolls up 0.9.2 (including 0.9.2-beta.1), then 0.9.1.
		const betaEntries = buildUpdateRecentReleases(sections, "0.9.3-beta.3");
		expect(betaEntries.map(entry => entry.version)).toEqual([
			"0.9.3-beta.3",
			"0.9.3-beta.2",
			"0.9.3-beta.1",
			"0.9.2",
			"0.9.1",
		]);
		expect(betaEntries[3]?.notes).toContain("0.9.2 beta 项");
		expect(betaEntries.some(entry => entry.version === "0.9.2-beta.1")).toBe(false);

		// Targeting stable 0.9.2 rolls up 0.9.2-beta.1 into 0.9.2, then 0.9.1.
		const stableEntries = buildUpdateRecentReleases(sections, "0.9.2");
		expect(stableEntries.map(entry => entry.version)).toEqual(["0.9.2", "0.9.1"]);
		expect(stableEntries[0]?.notes).toContain("0.9.2 beta 项");

		// Respects limit.
		expect(buildUpdateRecentReleases(sections, "0.9.3-beta.3", { limit: 2 }).map(e => e.version)).toEqual([
			"0.9.3-beta.3",
			"0.9.3-beta.2",
		]);

		// Respects byte budget while always keeping the first entry.
		const capped = buildUpdateRecentReleases(sections, "0.9.3-beta.3", { maxBytes: 1 });
		expect(capped).toHaveLength(1);
		expect(capped[0]?.version).toBe("0.9.3-beta.3");
	});
});

describe("multi-product classification and sectioned rendering", () => {
	const MULTI_PRODUCT_CHANGELOG = [
		"# MusePi Changelog",
		"",
		"## [2.1.0] - 2026-12-26",
		"",
		"### 新功能",
		"",
		"- **[桌面端] 工作台性能面板**：新增性能监控视图。",
		"  - EN: [Desktop] Workbench performance panel: added a live telemetry view.",
		"",
		"- **[移动端] 镜像测速本地运行环境**：支持自动选择最快镜像。",
		"  - EN: [Mobile] Mirror-racing local runtime: automatically selects the fastest mirror.",
		"",
		"- **[HarmonyOS] 原生设置页升级**：统一所有设置子页为原生 ArkUI 视觉。",
		"  - EN: [HarmonyOS] Native settings overhaul: unified all subpages on native ArkUI styling.",
		"",
		"- **[终端] 快捷键帮助浮层**：按 `?` 打开完整快捷键说明。",
		"  - EN: [TUI] Shortcut overlay: press `?` to open the full keymap.",
		"",
		"### 改进",
		"",
		"- **安卓：底部导航栏图标动效**：切换标签页时图标平滑形变。",
		"  - EN: Android: smooth icon morphing when switching bottom tabs.",
		"",
		"- **鸿蒙：导航栏原生图标动效**：使用原生 SymbolGlyph 动效。",
		"  - EN: HarmonyOS: native SymbolGlyph tab transitions.",
		"",
		"### 修复",
		"",
		"- **会话归属恢复**：重建缓存后不丢失归属。",
		"  - EN: Session ownership recovery: preserves ownership across cache rebuilds.",
		"",
		"- **手机设置页标题截断修复**：长标题不再溢出。",
		"  - EN: Mobile settings header truncation fix: long titles no longer clip.",
		"",
		"## [2.0.0] - 2026-12-20",
		"",
		"### 修复",
		"",
		"- **桌面旧修复**：旧版本修复。",
		"  - EN: Older desktop fix.",
		"",
	].join("\n");

	test("classifyReleaseEntry recognizes explicit tags and smart fallback prefixes without false positives", () => {
		expect(classifyReleaseEntry("- **[桌面端] 标题**：说明。\n  - EN: Desktop title.")).toBe("desktop");
		expect(classifyReleaseEntry("- **[Engine] 引擎优化**：说明。\n  - EN: Engine optimization.")).toBe("desktop");
		expect(classifyReleaseEntry("- **[移动端] 标题**：说明。\n  - EN: Mobile title.")).toBe("mobile");
		expect(classifyReleaseEntry("- [Android] **标题**：说明。\n  - EN: Android title.")).toBe("mobile");
		expect(classifyReleaseEntry("- **[鸿蒙] 标题**：说明。\n  - EN: Harmony title.")).toBe("harmony");
		expect(classifyReleaseEntry("- **[HarmonyOS] 标题**：说明。\n  - EN: HarmonyOS title.")).toBe("harmony");
		expect(classifyReleaseEntry("- **[TUI] 标题**：说明。\n  - EN: TUI title.")).toBe("tui");
		expect(classifyReleaseEntry("- **标题**：说明。\n  - EN: [HarmonyOS] Tagged in EN.")).toBe("harmony");

		// Smart fallbacks on untagged legacy entries
		expect(classifyReleaseEntry("- **鸿蒙：材质名称与实际材质对上了**：说明。")).toBe("harmony");
		expect(classifyReleaseEntry("- **鸿蒙连接页不再自成一派**：说明。")).toBe("harmony");
		expect(classifyReleaseEntry("- **安卓：品牌配色与通知渠道**：说明。")).toBe("mobile");
		expect(classifyReleaseEntry("- **手机设置页的三页终于有文案了**：说明。")).toBe("mobile");
		expect(classifyReleaseEntry("- **TUI 终端渲染提速**：说明。")).toBe("tui");

		// Desktop entries that mention Huawei/mobile in passing stay desktop
		expect(
			classifyReleaseEntry("- **华为负一屏改为官方生产推送协议**：桌面渠道适配。\n  - EN: Huawei Today push."),
		).toBe("desktop");
		expect(classifyReleaseEntry("- **computer 画中画：桌面窗口与移动端都能看到**：说明。")).toBe("desktop");
	});

	test("renders per-product chapters with Chinese mirror when a release spans multiple products", () => {
		const body = renderReleaseNotes({
			changelog: MULTI_PRODUCT_CHANGELOG,
			version: "2.1.0",
			tag: "v2.1.0",
		});

		expect(body).toContain("**What's in this release:** 4 new features · 2 improvements · 2 fixes");
		expect(body).toContain("## Desktop & Engine");
		expect(body).toContain("## Mobile (Android)");
		expect(body).toContain("## HarmonyOS");
		expect(body).toContain("## TUI");

		// Product chapters appear in canonical order
		expect(body.indexOf("## Desktop & Engine")).toBeLessThan(body.indexOf("## Mobile (Android)"));
		expect(body.indexOf("## Mobile (Android)")).toBeLessThan(body.indexOf("## HarmonyOS"));
		expect(body.indexOf("## HarmonyOS")).toBeLessThan(body.indexOf("## TUI"));

		// Matching Chinese <details> mirror uses Chinese chapter headings
		expect(body).toContain("## 桌面端与引擎");
		expect(body).toContain("## 移动端 (Android)");
		expect(body).toContain("## 鸿蒙 (HarmonyOS)");
		expect(body).toContain("## 终端 (TUI)");
		expect(body).toContain("<summary>中文更新日志（本次发布：4 项新功能 · 2 项改进 · 2 项修复）</summary>");

		// All-product download table includes desktop, signed Android APK, and HarmonyOS HAP
		expect(body).toContain("MusePi-2.1.0-arm64.dmg");
		expect(body).toContain("MusePi-2.1.0-android-arm64.apk");
		expect(body).toContain("MusePi-2.1.0-harmony-universal-unsigned.hap");
	});

	test("keeps flat-category layout for single-product releases unless groupByProduct is true", () => {
		const flat = renderReleaseNotes({ changelog: CHANGELOG, version: "1.2.0", tag: "v1.2.0" });
		expect(flat).not.toContain("## Desktop & Engine");
		expect(flat).toContain("### New Features");

		const grouped = renderReleaseNotes({
			changelog: CHANGELOG,
			version: "1.2.0",
			tag: "v1.2.0",
			groupByProduct: true,
		});
		expect(grouped).toContain("## Desktop & Engine\n\n### New Features");
		expect(grouped).toContain("## 桌面端与引擎\n\n### 新功能");
	});

	test("filters to a single product with product-specific summary, tags, and download table", () => {
		const mobile = renderReleaseNotes({
			changelog: MULTI_PRODUCT_CHANGELOG,
			version: "2.1.0",
			tag: "mobile-v2.1.0",
			product: "mobile",
		});
		expect(mobile).toContain("**What's in this release (Mobile (Android)):** 1 new feature · 1 improvement · 1 fix");
		expect(mobile).toContain("Mirror-racing local runtime");
		expect(mobile).toContain("smooth icon morphing");
		expect(mobile).toContain("Mobile settings header truncation fix");
		expect(mobile).not.toContain("Workbench performance panel");
		expect(mobile).not.toContain("Native settings overhaul");
		expect(mobile).not.toContain("Shortcut overlay");
		expect(mobile).toContain("/releases/download/mobile-v2.1.0/MusePi-2.1.0-android-arm64.apk");
		expect(mobile).not.toContain("arm64.dmg");
		expect(mobile).not.toContain("harmony-universal-unsigned.hap");
		expect(mobile).toContain("/compare/mobile-v2.0.0...mobile-v2.1.0");

		const harmony = renderReleaseNotes({
			changelog: MULTI_PRODUCT_CHANGELOG,
			version: "2.1.0",
			tag: "harmony-v2.1.0",
			product: "harmony",
		});
		expect(harmony).toContain("**What's in this release (HarmonyOS):** 1 new feature · 1 improvement");
		expect(harmony).toContain("Native settings overhaul");
		expect(harmony).toContain("native SymbolGlyph tab transitions");
		expect(harmony).not.toContain("Mirror-racing local runtime");
		expect(harmony).toContain("/releases/download/harmony-v2.1.0/MusePi-2.1.0-harmony-universal-unsigned.hap");
		expect(harmony).toContain("MusePi-2.1.0-harmony-sideload-bundle.tar.gz");
		expect(harmony).not.toContain("android-arm64.apk");
	});

	test("returns a clean minimal summary when no entries match a product or section is missing with allowMissingSection", () => {
		const emptyHarmony = renderReleaseNotes({
			changelog: CHANGELOG,
			version: "1.2.0",
			tag: "harmony-v1.2.0",
			product: "harmony",
		});
		expect(emptyHarmony).toContain(
			"**What's in this release (HarmonyOS):** Maintenance and packaging release (no product-specific changelog entries)",
		);
		expect(emptyHarmony).not.toContain("### New Features");
		expect(emptyHarmony).not.toContain("<details>");
		expect(emptyHarmony).toContain("MusePi-1.2.0-harmony-universal-unsigned.hap");

		const missingSection = renderReleaseNotes({
			changelog: CHANGELOG,
			version: "9.9.9",
			tag: "mobile-v9.9.9",
			product: "mobile",
			allowMissingSection: true,
		});
		expect(missingSection).toContain(
			"**What's in this release (Mobile (Android)):** Maintenance and packaging release (no product-specific changelog entries)",
		);
		expect(missingSection).toContain("/releases/download/mobile-v9.9.9/MusePi-9.9.9-android-arm64.apk");
	});

	test("resolveReleaseVersion accepts product-prefixed tags for mobile, harmony, and tui", () => {
		expect(resolveReleaseVersion({ tag: "mobile-v0.8.6", packageVersion: "0.8.5", product: "mobile" })).toEqual({
			version: "0.8.6",
			tag: "mobile-v0.8.6",
		});
		expect(resolveReleaseVersion({ packageVersion: "1.0.0", product: "harmony" })).toEqual({
			version: "1.0.0",
			tag: "harmony-v1.0.0",
		});
		expect(resolveReleaseVersion({ tag: "harmony-v1.0.0", packageVersion: "1.0.0", product: "harmony" })).toEqual({
			version: "1.0.0",
			tag: "harmony-v1.0.0",
		});
		expect(() =>
			resolveReleaseVersion({ version: "1.0.0", tag: "mobile-v1.0.0", packageVersion: "1.0.0", product: "harmony" }),
		).toThrow('tag "mobile-v1.0.0" does not match version 1.0.0 (expected "harmony-v1.0.0")');
	});

	test("--max-chars trims multi-product chapters cleanly at entry boundaries", () => {
		const full = renderReleaseNotes({
			changelog: MULTI_PRODUCT_CHANGELOG,
			version: "2.1.0",
			tag: "v2.1.0",
		});
		// Pick a budget smaller than English-only + downloads (which is ~2500 chars)
		// but larger than the fixed summary + downloads + footer (~1811 chars).
		const budget = Math.floor([...full].length * 0.72);
		const capped = renderReleaseNotes({
			changelog: MULTI_PRODUCT_CHANGELOG,
			version: "2.1.0",
			tag: "v2.1.0",
			maxChars: budget,
		});
		expect([...capped].length).toBeLessThanOrEqual(budget);
		expect(capped).not.toContain("中文更新日志");
		const omitted = Number(/(\d+) more changes? (?:is|are) omitted here/.exec(capped)?.[1] ?? "0");
		expect(omitted).toBeGreaterThan(0);
		const shown = capped.split("\n\n").filter(block => block.startsWith("- ")).length;
		expect(shown).toBeGreaterThan(0);
		expect(shown + omitted).toBe(8);
	});
});
