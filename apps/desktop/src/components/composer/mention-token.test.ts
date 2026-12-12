import { describe, expect, test } from "bun:test";
import { pastedImageMentionLabels } from "@musepi/client-ui-composer/src/composer/attachment-mention-paste";
import {
	deleteMentionTokenAfter,
	deleteMentionTokenBefore,
	mentionReferenceContexts,
	removeMentionTokens,
	spliceMentionToken,
	spliceMentionTokenAfterSelection,
	spliceMentionTokens,
} from "@musepi/client-ui-composer/src/composer/mention-token";
import type { ComposerAttachment } from "@musepi/client-ui-composer/src/composer/use-attachments";

const liveImages = (name: string): boolean => /^(image|图片)[1-9]\d*$/i.test(name);

describe("spliceMentionTokens (paste intake)", () => {
	test("inserts every ordinal at the caret, each closing itself with a space", () => {
		expect(spliceMentionTokens("看图：", 3, 3, ["image1", "image2"])).toEqual({
			next: "看图：@image1 @image2 ",
			caret: 19,
		});
	});

	test("replaces a selection and keeps the ASCII glue rule", () => {
		expect(spliceMentionTokens("hello world", 5, 11, ["image1"]).next).toBe("hello @image1 ");
	});

	test("no tokens leaves the value and caret untouched", () => {
		expect(spliceMentionTokens("abc", 2, 2, [])).toEqual({ next: "abc", caret: 2 });
	});

	test("matches the single-token splice for one name", () => {
		expect(spliceMentionTokens("x", 1, 1, ["image1"]).next).toBe(spliceMentionToken("x", 1, 1, "image1").next);
	});
});

describe("spliceMentionTokenAfterSelection (file menu add-to-chat)", () => {
	test("a collapsed caret keeps its position and gains the token after it", () => {
		expect(spliceMentionTokenAfterSelection("hello", 5, 5, "file1")).toEqual({
			next: "hello @file1 ",
			selection: { start: 5, end: 5 },
		});
	});

	test("selected text is preserved, not replaced", () => {
		const result = spliceMentionTokenAfterSelection("keep me", 0, 7, "file1");
		expect(result.next).toBe("keep me @file1 ");
		// The same characters stay selected; the end offset is unchanged
		// because the token lands after it.
		expect(result.selection).toEqual({ start: 0, end: 7 });
		expect(result.next.slice(result.selection.start, result.selection.end)).toBe("keep me");
	});

	test("the caret sits before the token when the selection end is mid-text", () => {
		const result = spliceMentionTokenAfterSelection("前缀 tail", 3, 3, "file2");
		expect(result.next).toBe("前缀 @file2 tail");
		expect(result.selection).toEqual({ start: 3, end: 3 });
	});

	test("reversed and out-of-range offsets are normalized", () => {
		expect(spliceMentionTokenAfterSelection("abc", 3, 1, "file1")).toEqual({
			next: "abc @file1 ",
			selection: { start: 1, end: 3 },
		});
		expect(spliceMentionTokenAfterSelection("abc", 99, 99, "file1")).toEqual({
			next: "abc @file1 ",
			selection: { start: 3, end: 3 },
		});
	});
});

describe("pastedImageMentionLabels (paste intake ordinals)", () => {
	const chip = (kind: "image" | "file", name: string): ComposerAttachment =>
		({ id: 1, kind, dataUrl: "", mimeType: "", name, size: 0 }) as ComposerAttachment;

	test("continues numbering from the images staged before the batch", () => {
		const added = [chip("image", "a.png"), chip("file", "b.pdf"), chip("image", "c.png")];
		expect(pastedImageMentionLabels(added, 2)).toEqual(["image3", "image4"]);
	});

	test("a batch without images produces no mentions", () => {
		expect(pastedImageMentionLabels([chip("file", "b.pdf")], 4)).toEqual([]);
	});
});

describe("atomic mention deletion", () => {
	test("Backspace after the trailing space removes token + space", () => {
		const value = "看图 @image1 然后";
		const caret = "看图 @image1 ".length;
		expect(deleteMentionTokenBefore(value, caret, liveImages)).toEqual({
			next: "看图 然后",
			caret: 3,
		});
	});

	test("Backspace immediately after the token (no trailing space) also removes it", () => {
		const value = "看图@image2";
		expect(deleteMentionTokenBefore(value, value.length, liveImages)).toEqual({
			next: "看图",
			caret: 2,
		});
	});

	test("Delete at the token start removes the token and its following space", () => {
		const value = "看图 @image1 然后";
		expect(deleteMentionTokenAfter(value, 3, liveImages)).toEqual({
			next: "看图 然后",
			caret: 3,
		});
	});

	test("an unresolved token stays prose — ordinary character deletion", () => {
		expect(deleteMentionTokenBefore("mail @图片9 ", "mail @图片9 ".length, name => name === "image1")).toBeNull();
		expect(deleteMentionTokenAfter("@draft text", 0, liveImages)).toBeNull();
	});

	test("a caret inside the token is not an atomic boundary", () => {
		expect(deleteMentionTokenBefore("@image1", 2, liveImages)).toBeNull();
	});
});

describe("removeMentionTokens (chip removal sync)", () => {
	test("removes the token and one trailing space", () => {
		expect(removeMentionTokens("看图：@image1 @image2 ", "image1")).toBe("看图：@image2 ");
	});

	test("removes several references to the same chip", () => {
		expect(removeMentionTokens("@image1 和 @image1 都看", "image1")).toBe("和 都看");
	});

	test("a token at the end takes the space before it", () => {
		expect(removeMentionTokens("看这个 @image2", "image2")).toBe("看这个");
	});

	test("a longer ordinal is never mistaken for a prefix", () => {
		expect(removeMentionTokens("@image10 @image1", "image1")).toBe("@image10");
	});

	test("no matching token leaves the draft untouched", () => {
		expect(removeMentionTokens("普通文本", "image1")).toBe("普通文本");
	});
});

describe("mentionReferenceContexts", () => {
	const chips = [
		{ kind: "image" as const, name: "shot.png" },
		{ kind: "image" as const, name: "second.png" },
		{ kind: "file" as const, name: "app.ts" },
	];

	test("an image token records its ordinal and name", () => {
		expect(mentionReferenceContexts("看图 @image2", chips)).toEqual([
			{ kind: "attachment-ref", attachmentKind: "image", ordinal: 2, name: "second.png" },
		]);
	});

	test("a file token records the name the pointer carries", () => {
		expect(mentionReferenceContexts("见 @file1", chips)).toEqual([
			{ kind: "attachment-ref", attachmentKind: "file", name: "app.ts" },
		]);
	});

	test("one record per attachment however often it is named", () => {
		expect(mentionReferenceContexts("@image1 和 @image1", chips)).toHaveLength(1);
	});

	test("a token that does not resolve records nothing", () => {
		expect(mentionReferenceContexts("@图片9", chips)).toEqual([]);
	});

	test("a path is not a reference and records nothing", () => {
		expect(mentionReferenceContexts("@src/app.ts", chips)).toEqual([]);
	});

	test("text with no token costs nothing", () => {
		expect(mentionReferenceContexts("普通消息", chips)).toEqual([]);
	});
});
