import { describe, expect, test } from "bun:test";
import type { SessionEntry } from "@musepi/pi-wire";
import {
	buildSessionMarkdown,
	finalAssistantText,
	hasSessionConversation,
	type MarkdownLabels,
	markdownFileName,
} from "@musepi/client-core/src/lib/session-markdown";

/**
 * Session → Markdown export.
 *
 * The failure this defends: the export filtered to `type === "message"`, so a
 * session with advisor notes produced a Markdown file with every card silently
 * gone — no placeholder, no error, and the re-shared transcript no longer
 * explained what happened. The second failure is quieter still: reading text
 * from the wrong field exports the model-facing `<advisory severity=…>` XML
 * instead of the note.
 */

const LABELS: MarkdownLabels = {
	user: "用户",
	assistant: "助手",
	advisor: "顾问",
	ircMe: "我",
};

let seq = 0;
function nextId(): string {
	seq += 1;
	return `e${seq}`;
}
function user(text: string): SessionEntry {
	return {
		type: "message",
		id: nextId(),
		parentId: null,
		timestamp: "2026-10-03T00:00:00.000Z",
		message: { role: "user", timestamp: 1, content: text },
	} as unknown as SessionEntry;
}
function assistant(text: string): SessionEntry {
	return {
		type: "message",
		id: nextId(),
		parentId: null,
		timestamp: "2026-10-03T00:00:01.000Z",
		message: {
			role: "assistant",
			timestamp: 2,
			content: [{ type: "text", text }],
		},
	} as unknown as SessionEntry;
}
function toolResult(text: string): SessionEntry {
	return {
		type: "message",
		id: nextId(),
		parentId: null,
		timestamp: "2026-10-03T00:00:02.000Z",
		message: {
			role: "toolResult",
			timestamp: 3,
			content: text,
			toolName: "bash",
		},
	} as unknown as SessionEntry;
}
/** Real advisor shape: XML in `content`, human text in `details.notes[].note`. */
function advisor(note: string, display = true): SessionEntry {
	return {
		type: "custom_message",
		id: nextId(),
		parentId: null,
		timestamp: "2026-10-03T00:00:03.000Z",
		customType: "advisor",
		display,
		content: `<advisory severity="concern" guidance="weigh">${note}</advisory>`,
		details: { notes: [{ note, severity: "concern" }] },
		attribution: "agent",
	} as unknown as SessionEntry;
}

/** Real relay shape: the bracketed route lives in `content`, the clean body in
 *  `details.body`. */
function irc(
	from: string | undefined,
	to: string | undefined,
	body: string,
	customType = from && to ? "irc:relay" : from ? "irc:incoming" : "irc:autoreply",
	display = true,
): SessionEntry {
	const details: Record<string, unknown> = { body };
	if (from) details.from = from;
	if (to) details.to = to;
	if (customType === "irc:incoming") {
		details.message = body;
		delete details.body;
	}
	return {
		type: "custom_message",
		id: nextId(),
		parentId: null,
		timestamp: "2026-10-03T00:00:04.000Z",
		customType,
		display,
		content: `[IRC ${from ?? "you"} → ${to ?? "me"}]\n\n${body}`,
		details,
		attribution: "agent",
	} as unknown as SessionEntry;
}

describe("buildSessionMarkdown", () => {
	test("exports advisor cards — a message-only filter dropped them silently", () => {
		const md = buildSessionMarkdown("优化时间范围", [user("问题"), advisor("ms→points 要用 round()")], LABELS);
		expect(md).toContain("ms→points 要用 round()");
		expect(md).toContain("## 顾问");
	});

	test("exports the note text, never the model-facing XML", () => {
		const md = buildSessionMarkdown("t", [advisor("别用 floor")], LABELS);
		expect(md).not.toContain("<advisory");
		expect(md).not.toContain("severity=");
		expect(md).not.toContain("guidance=");
	});

	test("keeps a hidden advisor note out", () => {
		const md = buildSessionMarkdown("t", [user("q"), advisor("内部的计划推 nudge", false)], LABELS);
		expect(md).not.toContain("nudge");
	});

	test("exports IRC relay traffic with its route and clean body", () => {
		const md = buildSessionMarkdown(
			"t",
			[user("q"), irc("Alice", "Bob", "第 1 轮：带上水电解制氧机。"), assistant("a")],
			LABELS,
		);
		expect(md).toContain("## IRC · Alice → Bob");
		expect(md).toContain("第 1 轮：带上水电解制氧机。");
		expect(md).not.toContain("[IRC");
	});

	test("exports a received DM and an autoreply with the reader's side named", () => {
		const md = buildSessionMarkdown(
			"t",
			[irc("Alice", undefined, "你好"), irc(undefined, "Bob", "稍后回你")],
			LABELS,
		);
		expect(md).toContain("## IRC · Alice → 我");
		expect(md).toContain("## IRC · 我 → Bob (auto)");
		expect(md).toContain("你好");
		expect(md).toContain("稍后回你");
	});

	test("keeps a hidden IRC row out", () => {
		const md = buildSessionMarkdown("t", [irc("Alice", "Bob", "内部旁观", "irc:relay", false)], LABELS);
		expect(md).not.toContain("内部旁观");
		expect(md).not.toContain("IRC ·");
	});

	test("keeps user and assistant prose, in order, and skips tool results", () => {
		const md = buildSessionMarkdown(
			"t",
			[user("第一个问题"), assistant("第一答"), toolResult("bash output"), user("第二个问题")],
			LABELS,
		);
		expect(md).toContain("## 用户\n\n第一个问题");
		expect(md).toContain("## 助手\n\n第一答");
		expect(md).toContain("第二个问题");
		expect(md).not.toContain("bash output");
		expect(md.indexOf("第一个问题")).toBeLessThan(md.indexOf("第一答"));
	});

	test("joins multiple notes so none is lost", () => {
		const multi = {
			...advisor("first"),
			details: {
				notes: [{ note: "第一条" }, { note: "  " }, { note: "第二条" }],
			},
		} as SessionEntry;
		const md = buildSessionMarkdown("t", [multi], LABELS);
		expect(md).toContain("第一条; 第二条");
	});

	test("skips bookkeeping entries but keeps the conversation", () => {
		const md = buildSessionMarkdown(
			"t",
			[
				{
					type: "model_change",
					id: "m1",
					parentId: null,
					timestamp: "x",
					model: "m",
				} as unknown as SessionEntry,
				user("q"),
				{
					type: "label",
					id: "l1",
					parentId: null,
					timestamp: "x",
					targetId: "e1",
					label: "x",
				} as unknown as SessionEntry,
			],
			LABELS,
		);
		expect(md).toContain("q");
		expect(md).not.toContain("model_change");
	});

	test("an advisor note with no notes payload exports as nothing, not as XML", () => {
		const bare = {
			type: "custom_message",
			id: "x",
			parentId: null,
			timestamp: "x",
			customType: "advisor",
			display: true,
			content: "<advisory>raw</advisory>",
		} as unknown as SessionEntry;
		const md = buildSessionMarkdown("t", [bare], LABELS);
		expect(md).not.toContain("raw");
		expect(md).not.toContain("## 顾问");
	});

	test("a session with no conversation still yields a titled document", () => {
		expect(buildSessionMarkdown("空会话", [], LABELS)).toBe("# 空会话\n");
	});
});

describe("markdownFileName", () => {
	test("keeps CJK and word characters, drops the rest", () => {
		expect(markdownFileName("优化 数据 输入/时间范围")).toBe("优化-数据-输入-时间范围");
	});

	test("falls back to a usable name instead of an empty one", () => {
		expect(markdownFileName("///")).toBe("session");
		expect(markdownFileName("")).toBe("session");
	});
});

describe("hasSessionConversation", () => {
	test("is false until something a reader would see exists", () => {
		expect(hasSessionConversation([])).toBe(false);
		expect(
			hasSessionConversation([
				{ type: "model_change", id: "m1", parentId: null, timestamp: "x", model: "m" } as unknown as SessionEntry,
				toolResult("bash output"),
				advisor("hidden nudge", false),
			]),
		).toBe(false);
	});

	test("counts user text, assistant text and a visible advisor note", () => {
		expect(hasSessionConversation([user("q")])).toBe(true);
		expect(hasSessionConversation([assistant("a")])).toBe(true);
		expect(hasSessionConversation([advisor("note")])).toBe(true);
	});
});

describe("finalAssistantText", () => {
	test("returns the last reply, not the first", () => {
		expect(finalAssistantText([user("q"), assistant("first"), user("q2"), assistant("second")])).toBe("second");
	});

	test("is empty when the session has no reply yet", () => {
		expect(finalAssistantText([])).toBe("");
		expect(finalAssistantText([user("q")])).toBe("");
	});

	test("a trailing advisor card is not the summary", () => {
		expect(finalAssistantText([assistant("answer"), advisor("later nudge")])).toBe("answer");
	});

	test("joins block content and trims it", () => {
		const blocks = {
			...assistant("ignored"),
			message: {
				role: "assistant",
				timestamp: 9,
				content: [
					{ type: "text", text: "  line one\n" },
					{ type: "text", text: "line two  " },
				],
			},
		} as unknown as SessionEntry;
		expect(finalAssistantText([blocks])).toBe("line one\n\nline two");
	});
});
