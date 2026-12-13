/** Deterministic dictation post-processing (cleanup, replacements, enhance guardrails). */
import { describe, expect, test } from "bun:test";
import {
	applyDictationPostprocess,
	applyWordReplacements,
	cleanupDictationText,
	parseWordReplacements,
	shouldSkipEnhance,
	suggestCorrection,
} from "@musepi/client-core/src/lib/dictation-postprocess";

describe("parseWordReplacements", () => {
	test("parses =>, ->, and → separators, skips comments and junk", () => {
		expect(
			parseWordReplacements(
				"扣子聘 => Cordis\n# comment\nmusepi pipe->MusePi\n旧词 → 新词\n无分隔符\n => 空左\n删除 =>",
			),
		).toEqual([
			{ from: "扣子聘", to: "Cordis" },
			{ from: "musepi pipe", to: "MusePi" },
			{ from: "旧词", to: "新词" },
			{ from: "删除", to: "" },
		]);
	});

	test("empty setting parses to no pairs", () => {
		expect(parseWordReplacements("")).toEqual([]);
		expect(parseWordReplacements("  \n\n")).toEqual([]);
	});
});

describe("applyWordReplacements", () => {
	test("replaces every occurrence literally and counts them", () => {
		const result = applyWordReplacements("用扣子聘部署，扣子聘是服务名", [{ from: "扣子聘", to: "Cordis" }]);
		expect(result.text).toBe("用Cordis部署，Cordis是服务名");
		expect(result.count).toBe(2);
	});

	test("longest heard term wins over its prefix", () => {
		const result = applyWordReplacements("open code app", [
			{ from: "open code", to: "OpenCode" },
			{ from: "open code app", to: "the app" },
		]);
		expect(result.text).toBe("the app");
		expect(result.count).toBe(1);
	});

	test("regex metacharacters in either side stay literal", () => {
		const result = applyWordReplacements("a+b=c", [{ from: "a+b", to: "x.y" }]);
		expect(result.text).toBe("x.y=c");
		expect(result.count).toBe(1);
	});
});

describe("cleanupDictationText", () => {
	test("removes standalone zh fillers at boundaries", () => {
		expect(cleanupDictationText("嗯，我觉得可以")).toBe("我觉得可以");
		expect(cleanupDictationText("这个，呃，就是这样")).toBe("这个，就是这样");
		expect(cleanupDictationText("嗯嗯，我们出发")).toBe("我们出发");
	});

	test("keeps a filler glued to content characters", () => {
		expect(cleanupDictationText("嗯好，就这样")).toBe("嗯好，就这样");
	});

	test("removes clause-initial 那个 only with a following comma", () => {
		expect(cleanupDictationText("那个，我想说的是那个方案")).toBe("我想说的是那个方案");
	});

	test("removes English filler words", () => {
		expect(cleanupDictationText("um, so the the deploy failed, uh, today")).toBe("so the deploy failed, today");
	});

	test("collapses repeated particles and tokens, keeps reduplication", () => {
		expect(cleanupDictationText("看看我的的方案好好的")).toBe("看看我的方案好好的");
	});

	test("self-correction keeps only the corrected clause", () => {
		expect(cleanupDictationText("会议改到周二，不对，周三上午")).toBe("会议改到周三上午");
		expect(cleanupDictationText("会议改到周二，不对是周三上午")).toBe("会议改到周三上午");
		expect(cleanupDictationText("明天不是后天发版")).toBe("明天不是后天发版");
	});

	test("tidies spacing around punctuation", () => {
		expect(cleanupDictationText("你好 ， 世界 。。")).toBe("你好，世界。");
	});
});

describe("shouldSkipEnhance", () => {
	test("numbers, code, and fragments skip", () => {
		expect(shouldSkipEnhance("4200")).toBe(true);
		expect(shouldSkipEnhance("1,234.5")).toBe(true);
		expect(shouldSkipEnhance("运行 `bun test` 看看")).toBe(true);
		expect(shouldSkipEnhance("const x = 1;\nreturn x;")).toBe(true);
		expect(shouldSkipEnhance("好的")).toBe(true);
	});

	test("ordinary sentences do not skip", () => {
		expect(shouldSkipEnhance("帮我把部署流程整理成一个清单发给小袁")).toBe(false);
	});
});

describe("suggestCorrection", () => {
	test("single-span zh and en corrections become pairs", () => {
		expect(suggestCorrection("Cordis放到周三", "Cordis放到周四")).toEqual({ from: "周三", to: "周四" });
		expect(suggestCorrection("把预算写成三千发下去", "把预算写成八千发下去")).toEqual({
			from: "成三千",
			to: "成八千",
		});
		expect(suggestCorrection("deploy it on Tuesday", "deploy it on Wednesday")).toEqual({
			from: "Tuesday",
			to: "Wednesday",
		});
	});

	test("identical, pure insertion, and pure deletion are not pairs", () => {
		expect(suggestCorrection("没有改动", "没有改动") === null).toBe(true);
		expect(suggestCorrection("部署到生产", "部署到生产环境") === null).toBe(true);
		expect(suggestCorrection("部署到生产环境", "部署到生产") === null).toBe(true);
	});

	test("broad rewrites are not pairs", () => {
		const long = "这是一个非常长的句子需要整体重写才能把意思完整清楚地表达出来";
		expect(suggestCorrection(long, "完全换了一种说法来表达同样的意思") === null).toBe(true);
	});
});

describe("applyDictationPostprocess", () => {
	test("cleanup runs before replacements", () => {
		const result = applyDictationPostprocess("嗯，扣子聘放到周二，不对，周三", {
			replacements: "扣子聘 => Cordis",
			cleanup: true,
		});
		expect(result.text).toBe("Cordis放到周三");
		expect(result.replacedCount).toBe(1);
		expect(result.cleaned).toBe(true);
	});

	test("cleanup skips code-like and numbers-only text, replacements still apply", () => {
		const code = applyDictationPostprocess("运行 `npm um run` 命令", {
			replacements: "npm => pnpm",
			cleanup: true,
		});
		expect(code.text).toBe("运行 `pnpm um run` 命令");
		expect(code.cleaned).toBe(false);
		const numbers = applyDictationPostprocess("4200", { replacements: "", cleanup: true });
		expect(numbers.text).toBe("4200");
		expect(numbers.cleaned).toBe(false);
	});

	test("cleanup off keeps fillers but still replaces", () => {
		const result = applyDictationPostprocess("嗯，扣子聘", {
			replacements: "扣子聘 => Cordis",
			cleanup: false,
		});
		expect(result.text).toBe("嗯，Cordis");
		expect(result.cleaned).toBe(false);
	});
});
