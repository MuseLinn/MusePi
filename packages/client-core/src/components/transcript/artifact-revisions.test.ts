import { describe, expect, test } from "bun:test";
import { hashUiBlockSource } from "../../ui-blocks/render.js";
import { computeArtifactRevisions, widgetArtifactKey } from "./artifact-revisions.js";

function userEntry(id: string, text: string) {
	return {
		type: "message",
		id,
		timestamp: "2026-12-30T08:00:00Z",
		message: { role: "user", content: [{ type: "text", text }] },
	};
}

function assistantWidgetEntry(id: string, callId: string, args: Record<string, unknown>, text = "") {
	const content: Array<Record<string, unknown>> = [];
	if (text) content.push({ type: "text", text });
	content.push({ type: "toolCall", id: callId, name: "widget", arguments: args });
	return {
		type: "message",
		id,
		timestamp: "2026-12-30T08:00:01Z",
		message: { role: "assistant", content },
	};
}

function assistantTextEntry(id: string, text: string) {
	return {
		type: "message",
		id,
		timestamp: "2026-12-30T08:00:02Z",
		message: { role: "assistant", content: [{ type: "text", text }] },
	};
}

function widgetResultEntry(callId: string, details: Record<string, unknown>, isError = false) {
	return {
		type: "message",
		id: `res-${callId}`,
		timestamp: "2026-12-30T08:00:02Z",
		message: {
			role: "toolResult",
			toolCallId: callId,
			toolName: "widget",
			content: [{ type: "text", text: isError ? "preflight failed" : "Rendered page" }],
			details,
			isError,
		},
	};
}

function repairEntry(details: Record<string, unknown>, content: string) {
	return {
		type: "custom_message",
		id: `rep-${Math.random()}`,
		customType: "ui-block-repair",
		content,
		display: false,
		details,
		timestamp: "2026-12-30T08:00:03Z",
	};
}

describe("widgetArtifactKey", () => {
	test("prefers explicit id over title", () => {
		expect(widgetArtifactKey({ id: "Lever-Demo", title: "旧标题" })).toBe("id:lever-demo");
	});

	test("normalizes whitespace and casing for title fallback", () => {
		expect(widgetArtifactKey({ title: "  杠杆原理  ·  演示 " })).toBe("title:杠杆原理 · 演示");
	});

	test("does not auto-merge already answered awaitAnswer pages by title alone", () => {
		expect(widgetArtifactKey({ title: "选方案", awaitAnswer: true, answered: true })).toBeNull();
		expect(widgetArtifactKey({ id: "plan-pick", title: "选方案", awaitAnswer: true, answered: true })).toBe(
			"id:plan-pick",
		);
	});
});

describe("computeArtifactRevisions — widget grouping", () => {
	test("suppresses earlier same-turn widget calls and keeps version history on winner", () => {
		const entries = [
			userEntry("u1", "画杠杆原理"),
			assistantWidgetEntry("a1", "c1", { id: "lever", title: "杠杆原理" }),
			widgetResultEntry("c1", { type: "html", id: "lever", title: "杠杆原理", data: { html: "<p>v1</p>" } }),
			assistantWidgetEntry("a2", "c2", { id: "lever", title: "杠杆原理" }),
			widgetResultEntry("c2", { type: "html", id: "lever", title: "杠杆原理", data: { html: "<p>v2</p>" } }),
		];
		const rev = computeArtifactRevisions(entries);
		const first = rev.widgetByCallId.get("c1");
		const second = rev.widgetByCallId.get("c2");
		expect(first?.sameTurnSuperseded).toBe(true);
		expect(first?.isLatest).toBe(false);
		expect(first?.version).toBe(1);
		expect(second?.isLatest).toBe(true);
		expect(second?.version).toBe(2);
		expect(second?.totalVersions).toBe(2);
		expect(second?.versions.map(v => v.toolCallId)).toEqual(["c1", "c2"]);
	});

	test("groups cross-turn updates by normalized title even without explicit id", () => {
		const entries = [
			userEntry("u1", "画杠杆"),
			assistantWidgetEntry("a1", "c1", { title: "杠杆原理 · 交互演示" }),
			widgetResultEntry("c1", { type: "html", title: "杠杆原理 · 交互演示", data: { html: "<p>v1</p>" } }),
			userEntry("u2", "修一下文字重叠"),
			assistantWidgetEntry("a2", "c2", { title: "杠杆原理 · 交互演示" }),
			widgetResultEntry("c2", { type: "html", title: "杠杆原理 · 交互演示", data: { html: "<p>v2</p>" } }),
		];
		const rev = computeArtifactRevisions(entries);
		const first = rev.widgetByCallId.get("c1");
		const second = rev.widgetByCallId.get("c2");
		expect(first?.isLatest).toBe(false);
		expect(first?.sameTurnSuperseded).toBe(false);
		expect(first?.repairedByLater).toBe(false);
		expect(second?.isLatest).toBe(true);
		expect(second?.latestVersion).toBe(2);
	});

	test("marks cross-turn widget superseded by a hidden ui-block-repair turn", () => {
		const entries = [
			userEntry("u1", "画杠杆"),
			assistantWidgetEntry("a1", "c1", { id: "lever", title: "杠杆" }),
			widgetResultEntry("c1", { type: "html", id: "lever", title: "杠杆", data: { html: "<p>broken</p>" } }),
			repairEntry({ auto: true, targetKind: "widget", artifactKey: "id:lever", toolCallId: "c1" }, "fix it"),
			assistantWidgetEntry("a2", "c2", { id: "lever", title: "杠杆" }),
			widgetResultEntry("c2", { type: "html", id: "lever", title: "杠杆", data: { html: "<p>fixed</p>" } }),
		];
		const rev = computeArtifactRevisions(entries);
		expect(rev.widgetByCallId.get("c1")?.repairedByLater).toBe(true);
		expect(rev.widgetByCallId.get("c1")?.sameTurnSuperseded).toBe(false);
		expect(rev.widgetByCallId.get("c2")?.versions[1]?.repaired).toBe(true);
	});

	test("a trailing failed call does not hide the last valid widget", () => {
		const entries = [
			userEntry("u1", "画图"),
			assistantWidgetEntry("a1", "c1", { id: "demo", title: "Demo" }),
			widgetResultEntry("c1", { type: "html", id: "demo", title: "Demo", data: { html: "<p>ok</p>" } }),
			assistantWidgetEntry("a2", "c2", { id: "demo", title: "Demo" }),
			widgetResultEntry("c2", {}, true),
		];
		const rev = computeArtifactRevisions(entries);
		expect(rev.widgetByCallId.get("c1")?.isLatest).toBe(true);
		expect(rev.widgetByCallId.get("c2")).toBeUndefined();
	});

	test("failed preflight before a valid call in the same turn is suppressed", () => {
		const entries = [
			userEntry("u1", "画图"),
			assistantWidgetEntry("a1", "c1", { id: "demo", title: "Demo" }),
			widgetResultEntry("c1", {}, true),
			assistantWidgetEntry("a2", "c2", { id: "demo", title: "Demo" }),
			widgetResultEntry("c2", { type: "html", id: "demo", title: "Demo", data: { html: "<p>ok</p>" } }),
		];
		const rev = computeArtifactRevisions(entries);
		expect(rev.widgetByCallId.get("c1")?.sameTurnSuperseded).toBe(true);
		expect(rev.widgetByCallId.get("c1")?.version).toBe(0);
		expect(rev.widgetByCallId.get("c2")?.isLatest).toBe(true);
		expect(rev.widgetByCallId.get("c2")?.version).toBe(1);
	});
});

describe("computeArtifactRevisions — ui-block superseding", () => {
	test("marks targeted broken ```ui block superseded once repair turn emits a replacement", () => {
		const broken = "BrokenWidget(123\n";
		const fixed = 'root = Stack([Text("ok")])\n';
		const oldHash = hashUiBlockSource(broken);
		const entries = [
			userEntry("u1", "展示指标"),
			assistantTextEntry("a1", `\`\`\`ui\n${broken}\`\`\``),
			repairEntry(
				{ auto: true, targetKind: "ui-block", blockHash: oldHash },
				`fix:\n\n\`\`\`text\n${broken.trim()}\n\`\`\``,
			),
			assistantTextEntry("a2", `\`\`\`ui\n${fixed}\`\`\``),
		];
		const rev = computeArtifactRevisions(entries);
		expect(rev.supersededUiBlocks.has(oldHash)).toBe(true);
	});

	test("falls back to quoted source matching for legacy ui-block-repair entries without blockHash", () => {
		const broken = "LegacyBroken(\n";
		const fixed = 'root = Stack([Text("done")])\n';
		const oldHash = hashUiBlockSource(broken);
		const entries = [
			userEntry("u1", "展示"),
			assistantTextEntry("a1", `\`\`\`ui\n${broken}\`\`\``),
			repairEntry({ auto: true }, `请修好：\n\n\`\`\`text\n${broken.trim()}\n\`\`\``),
			assistantTextEntry("a2", `\`\`\`ui\n${fixed}\`\`\``),
		];
		const rev = computeArtifactRevisions(entries);
		expect(rev.supersededUiBlocks.has(oldHash)).toBe(true);
	});

	test("does not supersede when repair turn emitted no replacement ```ui block", () => {
		const broken = "StillBroken(\n";
		const oldHash = hashUiBlockSource(broken);
		const entries = [
			userEntry("u1", "展示"),
			assistantTextEntry("a1", `\`\`\`ui\n${broken}\`\`\``),
			repairEntry({ auto: true, targetKind: "ui-block", blockHash: oldHash }, "fix"),
			assistantTextEntry("a2", "抱歉，我暂时无法修复。"),
		];
		const rev = computeArtifactRevisions(entries);
		expect(rev.supersededUiBlocks.has(oldHash)).toBe(false);
	});
});
