import { describe, expect, test } from "bun:test";
import { localizeUpdateNotes, stripLeadingVersionHeading } from "@musepi/client-core/src/lib/update-notes";

/**
 * OTA notes contract: the manifest ships one bilingual string (Chinese bullet
 * + indented `- EN:` child). The update toast/dialog must pick one language
 * from the current locale, exactly like the what's-new panel does daemon-side.
 */
describe("localizeUpdateNotes", () => {
	const bilingual = "- **标题**：中文说明。\n  - EN: **Title**: English text.";

	test("zh-CN keeps the Chinese bullet and drops the EN child", () => {
		expect(localizeUpdateNotes(bilingual, "zh-CN")).toBe("- **标题**：中文说明。");
	});

	test("en-US swaps the Chinese bullet for the EN child", () => {
		expect(localizeUpdateNotes(bilingual, "en-US")).toBe("- **Title**: English text.");
	});

	test("en-US handles a multi-line bullet", () => {
		const multi = "- **标题**：第一行\n  第二行。\n  - EN: **Title**: line one\n  line two.";
		expect(localizeUpdateNotes(multi, "en-US")).toBe("- **Title**: line one\n  line two.");
	});

	test("a bullet without an EN child passes through in both locales", () => {
		const legacy = "- **旧条目**：只有中文。";
		expect(localizeUpdateNotes(legacy, "zh-CN")).toBe(legacy);
		expect(localizeUpdateNotes(legacy, "en-US")).toBe(legacy);
	});

	test("empty input stays empty", () => {
		expect(localizeUpdateNotes("", "en-US")).toBe("");
	});

	const OTA = `## [0.8.0] - 2026-11-21

本次发布：2 项新功能 · 1 项改进 · 1 项修复

### 新功能

- **标题**：中文说明。
  - EN: **Title**: English text.

### 改进

- **改进标题**：中文说明。
  - EN: **Improved title**: English text.

### 修复

- **修复标题**：中文说明。
  - EN: **Fixed title**: English text.
`;

	test("en-US translates the Chinese category headings and the release summary line", () => {
		const localized = localizeUpdateNotes(OTA, "en-US");
		expect(localized).toContain("This release: 2 new features · 1 improvement · 1 fix");
		expect(localized).toContain("### New features");
		expect(localized).toContain("### Improvements");
		expect(localized).toContain("### Fixes");
		expect(localized).not.toContain("本次发布");
		expect(localized).not.toMatch(/###\s+(新功能|改进|修复)/);
		expect(localized).toContain("- **Title**: English text.");
		expect(localized).not.toContain("中文说明");
	});

	test("zh-CN keeps the Chinese headings and summary line untouched", () => {
		const localized = localizeUpdateNotes(OTA, "zh-CN");
		expect(localized).toContain("本次发布：2 项新功能 · 1 项改进 · 1 项修复");
		expect(localized).toContain("### 新功能");
		expect(localized).toContain("### 改进");
		expect(localized).toContain("### 修复");
		expect(localized).not.toContain("EN:");
	});

	test("en-US pluralizes summary items and translates the empty-release line", () => {
		expect(localizeUpdateNotes("本次发布：1 项新功能 · 2 项改进 · 1 项修复", "en-US")).toBe(
			"This release: 1 new feature · 2 improvements · 1 fix",
		);
		expect(localizeUpdateNotes("本次发布：4 项其他变更", "en-US")).toBe("This release: 4 other changes");
		expect(localizeUpdateNotes("本次发布：无用户可见变更", "en-US")).toBe("This release: no user-visible changes");
	});

	test("normalizes CRLF, strips HTML comments, and collapses extra blank lines", () => {
		const dirty =
			"<!-- internal note -->\r\n## [0.8.5-beta.1] - 2026-12-23\r\n\r\n\r\n### Added\r\n\r\n- **标题**：中文。\r\n  - EN: **Title**: English.\r\n\r\n\r\n\r\n- **二**：第二条。";
		const zh = localizeUpdateNotes(dirty, "zh-CN", { stripVersionHeading: true });
		expect(zh).not.toContain("internal note");
		expect(zh).not.toContain("## [0.8.5-beta.1]");
		expect(zh).not.toContain("\r");
		expect(zh).not.toContain("\n\n\n");
		expect(zh).toContain("### 新功能");
		expect(zh).toContain("- **标题**：中文。");
		expect(zh).not.toContain("EN:");

		const en = localizeUpdateNotes(dirty, "en-US", { stripVersionHeading: true });
		expect(en).not.toContain("## [0.8.5-beta.1]");
		expect(en).toContain("### New features");
		expect(en).toContain("- **Title**: English.");
	});

	test("stripLeadingVersionHeading removes only the leading version heading", () => {
		expect(stripLeadingVersionHeading("## [0.8.5] - 2026-12-23\n\n### 修复\n\n- A")).toBe("### 修复\n\n- A");
		expect(stripLeadingVersionHeading("### 修复\n\n- A")).toBe("### 修复\n\n- A");
	});

	test("filters by surface, recomputes summary counts in zh-CN and en-US, and keeps multi-version headings", () => {
		const multi = `## [0.9.3-beta.1] - 2027-01-01

本次发布：2 项新功能 · 1 项修复

### 新功能

- **[桌面端] 桌面特性**：桌面说明。
  - EN: [Desktop] Desktop feature: desktop description.
- **[鸿蒙] 鸿蒙特性**：鸿蒙说明。
  - EN: [HarmonyOS] Harmony feature: harmony description.

### 修复

- **[移动端] 移动修复**：移动说明。
  - EN: [Mobile] Mobile fix: mobile description.

## [0.9.2] - 2026-12-31

本次发布：1 项新功能

### 新功能

- **[鸿蒙] 仅鸿蒙版本**：鸿蒙说明。
  - EN: [HarmonyOS] Harmony-only version: harmony description.

## [0.9.1] - 2026-12-30

本次发布：1 项修复

### 修复

- **通用修复**：所有端生效。
  - EN: Shared fix: applies everywhere.
`;

		const zh = localizeUpdateNotes(multi, "zh-CN", { surface: "desktop", stripVersionHeading: true });
		expect(zh).toContain("## [0.9.3-beta.1]");
		expect(zh).toContain("## [0.9.1]");
		expect(zh).not.toContain("## [0.9.2]");
		expect(zh).toContain("本次发布：1 项新功能");
		expect(zh).toContain("[桌面端] 桌面特性");
		expect(zh).not.toContain("[鸿蒙]");
		expect(zh).not.toContain("[移动端]");
		expect(zh).not.toContain("### 修复\n\n## [0.9.1]");
		expect(zh).toContain("通用修复");

		const en = localizeUpdateNotes(multi, "en-US", { surface: "desktop", stripVersionHeading: true });
		expect(en).toContain("## [0.9.3-beta.1]");
		expect(en).toContain("## [0.9.1]");
		expect(en).not.toContain("## [0.9.2]");
		expect(en).toContain("This release: 1 new feature");
		expect(en).toContain("[Desktop] Desktop feature: desktop description.");
		expect(en).not.toContain("[HarmonyOS]");
		expect(en).not.toContain("[Mobile]");
		expect(en).toContain("Shared fix: applies everywhere.");
	});

	test("falls back to unfiltered sections when surface filtering removes everything, and preserves prose-only notes", () => {
		const harmonyOnly = `## [0.9.2] - 2026-12-31

本次发布：1 项新功能

### 新功能

- **[鸿蒙] 鸿蒙特性**：仅鸿蒙。
  - EN: [HarmonyOS] Harmony feature: harmony only.
`;
		const fallback = localizeUpdateNotes(harmonyOnly, "zh-CN", { surface: "desktop" });
		expect(fallback).toContain("[鸿蒙] 鸿蒙特性");

		const proseOnly = "## [1.2.3]\n\n说明第一段出现了。";
		expect(localizeUpdateNotes(proseOnly, "zh-CN", { surface: "desktop" })).toBe(proseOnly);
	});
});
