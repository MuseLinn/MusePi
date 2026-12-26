#!/usr/bin/env bun

import { describe, expect, test } from "bun:test";
import { CHANGELOG_CATEGORIES, checkChangelogCategories } from "./check-changelog-categories.ts";
import { checkChangelogVoice } from "./check-changelog-voice.ts";

const HEADER = "# MusePi Changelog\n\n";

describe("checkChangelogCategories", () => {
	test("accepts entries filed under the three categories", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 新功能\n\n- 新条目。\n  - EN: A new entry.\n\n### 改进\n\n- 改进条目。\n  - EN: An improvement.\n\n### 修复\n\n- 修复条目。\n  - EN: A fix.\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toEqual([]);
		expect(result.checked).toBe(3);
		expect(result.counts).toEqual({ 新功能: 1, 改进: 1, 修复: 1 });
	});

	test("flags an entry directly under the section heading", () => {
		const content = `${HEADER}## [Unreleased]\n\n- 没有分类的条目。\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toHaveLength(1);
		expect(result.problems[0]?.line).toBe(5);
		expect(result.problems[0]?.message).toContain("not under");
	});

	test("flags an unknown category heading and the entry under it", () => {
		const content = `${HEADER}## [Unreleased]\n\n### Added\n\n- 旧分类条目。\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toHaveLength(2);
		expect(result.problems[0]?.line).toBe(5);
		expect(result.problems[0]?.message).toContain("unknown category");
		expect(result.problems[1]?.line).toBe(7);
		expect(result.problems[1]?.message).toContain("not under");
	});

	test("only judges the [Unreleased] section", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 修复\n\n- 甲。\n\n## [1.2.3] - 2026-01-01\n\n- 已发布的平铺条目，不改写。\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toEqual([]);
		expect(result.checked).toBe(1);
	});

	test("treats the nested EN child as part of its parent entry", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 新功能\n\n- 甲。\n  - EN: A.\n  - 续行。\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toEqual([]);
		expect(result.checked).toBe(1);
	});

	test("reports nothing when the file has no [Unreleased] section", () => {
		const result = checkChangelogCategories(`${HEADER}## [1.2.3] - 2026-01-01\n\n- 甲。\n`);
		expect(result.problems).toEqual([]);
		expect(result.checked).toBe(0);
	});

	test("keeps counting after a later category heading", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 新功能\n\n- 甲。\n\n### 修复\n\n- 乙。\n- 丙。\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toEqual([]);
		expect(result.counts).toEqual({ 新功能: 1, 改进: 0, 修复: 2 });
	});

	test("flags a title copied into a second category", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 新功能\n\n- **同一条目**：正文。\n  - EN: Same entry.\n\n### 修复\n\n- **同一条目**：另一处正文。\n  - EN: Same entry.\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toHaveLength(1);
		expect(result.problems[0]?.line).toBe(12);
		expect(result.problems[0]?.message).toContain("duplicate entry title");
		expect(result.problems[0]?.message).toContain("line 7");
	});

	test("compares titles after collapsing spacing and case", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 改进\n\n- **Fix  the Thing**：一。\n- **fix the thing**：二。\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toHaveLength(1);
		expect(result.problems[0]?.line).toBe(8);
		expect(result.problems[0]?.message).toContain("duplicate entry title");
	});

	test("flags repeated plain bullets without a bold title", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 修复\n\n- 甲。\n- 甲。\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toHaveLength(1);
		expect(result.problems[0]?.line).toBe(8);
		expect(result.problems[0]?.message).toContain("duplicate entry title");
	});

	test("ignores a title repeated only in the EN child or a continuation line", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 新功能\n\n- **甲条目**：正文。\n  - EN: **甲条目** in English.\n  - 续行也写 **甲条目**。\n\n- **乙条目**：正文。\n  - EN: **乙条目**.\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toEqual([]);
		expect(result.checked).toBe(2);
	});

	test("does not compare titles with or inside released sections", () => {
		const content = `${HEADER}## [Unreleased]\n\n### 修复\n\n- **同一条目**：未发布。\n\n## [1.2.3] - 2026-01-01\n\n- **同一条目**：已发布。\n\n- **同一条目**：已发布重复。\n`;
		const result = checkChangelogCategories(content);
		expect(result.problems).toEqual([]);
		expect(result.checked).toBe(1);
	});

	test("exposes the canonical category order", () => {
		expect(CHANGELOG_CATEGORIES).toEqual(["新功能", "改进", "修复"]);
	});

	test("accepts explicit product tags in bold or leading-tag form and keeps voice clean", () => {
		const content = [
			HEADER.trimEnd(),
			"",
			"## [Unreleased]",
			"",
			"### 新功能",
			"",
			"- **[HarmonyOS] 原生设置页统一**：全部子页改用 ArkUI 原生风格。",
			"  - EN: [HarmonyOS] Unified native settings: all subpages use native ArkUI styling.",
			"- **[移动端] 本地运行环境**：按需下载并测速选择镜像。",
			"  - EN: [Mobile] Local runtime: on-demand download with mirror racing.",
			"- [Desktop] **工作台监控卡片**：展示实时资源状态。",
			"  - EN: [Desktop] Workbench telemetry card: shows live resource status.",
			"",
			"### 修复",
			"",
			"- **[TUI] 快捷键导航修复**：方向键不再跳过折叠行。",
			"  - EN: [TUI] Shortcut navigation fix: arrow keys no longer skip folded rows.",
			"",
		].join("\n");
		const catResult = checkChangelogCategories(content);
		expect(catResult.problems).toEqual([]);
		expect(catResult.checked).toBe(4);
		expect(catResult.counts).toEqual({ 新功能: 3, 改进: 0, 修复: 1 });
		expect(checkChangelogVoice(content).problems).toEqual([]);
	});

	test("distinguishes identical headlines across different products while catching same-product duplicates", () => {
		const distinctProducts = [
			HEADER.trimEnd(),
			"",
			"## [Unreleased]",
			"",
			"### 新功能",
			"",
			"- **[移动端] 本地运行环境**：Android 实现。",
			"- **[鸿蒙] 本地运行环境**：HarmonyOS 实现。",
			"",
		].join("\n");
		expect(checkChangelogCategories(distinctProducts).problems).toEqual([]);

		const duplicateSameProduct = [
			HEADER.trimEnd(),
			"",
			"## [Unreleased]",
			"",
			"### 新功能",
			"",
			"- **[HarmonyOS] 原生设置页**：第一条。",
			"- [HarmonyOS] **原生设置页**：重复条目。",
			"",
		].join("\n");
		const dupResult = checkChangelogCategories(duplicateSameProduct);
		expect(dupResult.problems).toHaveLength(1);
		expect(dupResult.problems[0]?.message).toContain("duplicate entry title");
	});
});
