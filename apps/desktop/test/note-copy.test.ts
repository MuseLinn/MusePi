import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, registerTranslations, setLocale } from "@musepi/client-core";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { noteCopy } from "../src/lib/note-copy";

const entry = (over: Partial<NotificationHistoryEntry> = {}): NotificationHistoryEntry => ({
	id: 1,
	origin: "app",
	severity: "info",
	title: "Stored headline",
	message: "Stored body",
	createdAt: Date.now(),
	read: false,
	priority: "default",
	...over,
});

let previous: string;
beforeEach(() => {
	previous = getLocaleSnapshot();
	setLocale("zh-CN");
	registerTranslations("zh-CN", {
		"note.test": "标题",
		"note.test.body": "正文 {count} 条",
	} as never);
});
afterEach(() => setLocale(previous));

describe("a note's copy", () => {
	test("keeps the producer's text when it carried no i18n ref", () => {
		expect(noteCopy(entry())).toEqual({ title: "Stored headline", message: "Stored body" });
	});

	test("renders the reader's language from an id and its params", () => {
		// The defect: `i18n` was stored and persisted, and no view ever read it —
		// so a note that went to the trouble of sending an id showed its stored
		// English instead.
		const copy = noteCopy(entry({ i18n: { id: "note.test", params: { count: 3 } } }));
		expect(copy.title).toBe("标题");
		expect(copy.message).toBe("正文 3 条");
	});

	test("falls back to the producer's text for an id this build does not know", () => {
		// A translation that misses must not blank the note: the translator would
		// answer with the key itself, and a key is not a sentence.
		const copy = noteCopy(entry({ i18n: { id: "note.unknown" } }));
		expect(copy).toEqual({ title: "Stored headline", message: "Stored body" });
	});

	test("passes only strings and numbers to the translator", () => {
		// A stored row is untrusted; a nested value would render as an object.
		const copy = noteCopy(
			entry({ i18n: { id: "note.test", params: { count: 2, nested: { a: 1 } as never } } }),
		);
		expect(copy.message).toBe("正文 2 条");
	});
});
