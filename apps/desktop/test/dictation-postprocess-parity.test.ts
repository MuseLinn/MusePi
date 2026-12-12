/**
 * The main-process CJS mirror (electron/dictation-postprocess.cjs) must
 * produce byte-identical results to the renderer's TS module — global
 * dictation post-processes in the main process, composer dictation in
 * the renderer, and the two must never drift apart.
 */
import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import {
	applyDictationPostprocess,
	cleanupDictationText,
	parseWordReplacements,
} from "@musepi/client-core/src/lib/dictation-postprocess";

const requireCjs = createRequire(import.meta.url);
const mirror = requireCjs("../electron/dictation-postprocess.cjs") as {
	parseWordReplacements(setting: string): { from: string; to: string }[];
	cleanupDictationText(text: string): string;
	applyDictationPostprocess(
		text: string,
		options: { replacements: string; cleanup: boolean },
	): { text: string; replacedCount: number; cleaned: boolean };
};

const SAMPLES = [
	"嗯，我觉得可以",
	"这个，呃，就是这样",
	"那个，我想说的是那个方案",
	"um, so the the deploy failed, uh, today",
	"看看我的的方案好好的",
	"会议改到周二，不对，周三上午",
	"会议改到周二，不对是周三上午",
	"把预算写成三千，不对，八千",
	"明天不是后天发版",
	"你好 ， 世界 。。",
	"嗯，扣子聘放到周二，不对，周三",
	"好，就这样嗯",
	"运行 `npm um run` 命令",
	"4200",
];

describe("dictation postprocess parity (renderer TS vs main-process CJS)", () => {
	test("cleanup agrees on every sample", () => {
		for (const sample of SAMPLES) {
			expect(mirror.cleanupDictationText(sample)).toBe(cleanupDictationText(sample));
		}
	});

	test("parsing and full pipeline agree", () => {
		const setting = "扣子聘 => Cordis\n# note\n删除 =>";
		expect(mirror.parseWordReplacements(setting)).toEqual(parseWordReplacements(setting));
		for (const sample of SAMPLES) {
			for (const cleanup of [true, false]) {
				expect(mirror.applyDictationPostprocess(sample, { replacements: setting, cleanup })).toEqual(
					applyDictationPostprocess(sample, { replacements: setting, cleanup }),
				);
			}
		}
	});
});
