import { describe, expect, it, mock } from "bun:test";
import {
	buildVoiceCallSummary,
	createSpokenReplyCache,
	prepareSpokenReply,
	stripMarkdownForSpeech,
} from "./call-summary";

describe("call-summary", () => {
	it("strips markdown fences, links, inline code, and headings", () => {
		const raw = [
			"## Summary",
			"- Updated [file-badge.ts](file:///D:/repo/file-badge.ts) and `transcript.css`.",
			"```ts",
			"const x = 1;",
			"```",
		].join("\n");
		const plain = stripMarkdownForSpeech(raw);
		expect(plain).toContain("Summary");
		expect(plain).toContain("file-badge.ts");
		expect(plain).toContain("transcript.css");
		expect(plain).not.toContain("const x = 1");
		expect(plain).not.toContain("file:///");
	});

	it("returns short plain answers verbatim without calling summarizer", async () => {
		const summarize = mock(async () => "should not be called");
		const res = await prepareSpokenReply("已修复边框问题，70 个测试全部通过。", summarize);
		expect(res.summarized).toBe(false);
		expect(res.spokenText).toBe("已修复边框问题，70 个测试全部通过。");
		expect(summarize).toHaveBeenCalledTimes(0);
	});

	it("summarizes long or code-heavy replies and caches by content hash", async () => {
		const cache = createSpokenReplyCache(10);
		const summarize = mock(async () => "已重构图标并统一胶囊描边，详情已发在对话中。");
		const raw = `说明：\n\`\`\`ts\n${"const line = 1;\n".repeat(40)}\`\`\``;
		const first = await prepareSpokenReply(raw, summarize, { cache });
		const second = await prepareSpokenReply(raw, summarize, { cache });
		expect(first.summarized).toBe(true);
		expect(first.spokenText).toBe("已重构图标并统一胶囊描边，详情已发在对话中。");
		expect(second).toEqual(first);
		expect(summarize).toHaveBeenCalledTimes(1);
	});

	it("falls back cleanly when spoken summarizer throws", async () => {
		const summarize = mock(async () => {
			throw new Error("timeout");
		});
		const raw = `${"这是一段很长的回复内容。".repeat(40)}\n\`\`\`ts\nconst a = 1;\n\`\`\``;
		const res = await prepareSpokenReply(raw, summarize);
		expect(res.summarized).toBe(false);
		expect(res.spokenText.length).toBeGreaterThan(0);
		expect(res.spokenText.length).toBeLessThanOrEqual(481);
	});

	it("parses JSON post-call summary and falls back deterministically on failure", async () => {
		const lines = [
			{ id: "u1", role: "user" as const, text: "帮我检查 file-badge 图标", timestamp: 1, final: true },
			{ id: "a1", role: "assistant" as const, text: "已去掉 TS/JS/CSS 的实心底框", timestamp: 2, final: true },
		];
		const ok = await buildVoiceCallSummary(
			lines,
			async () =>
				'```json\n{"title":"优化文件类型图标与胶囊样式","bullets":["去掉 TS/JS/CSS 实心底框","统一可跳转胶囊细描边"]}\n```',
			"MusePi",
		);
		expect(ok.title).toBe("优化文件类型图标与胶囊样式");
		expect(ok.bullets).toEqual(["去掉 TS/JS/CSS 实心底框", "统一可跳转胶囊细描边"]);

		const fallback = await buildVoiceCallSummary(
			lines,
			async () => {
				throw new Error("offline");
			},
			"MusePi",
		);
		expect(fallback.title).toContain("file-badge");
		expect(fallback.bullets.length).toBe(2);
	});
});
