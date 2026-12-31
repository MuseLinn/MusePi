import { afterAll, describe, expect, it } from "bun:test";
import { extractLiveSubCalls, livePhraseFor, phraseAt } from "../src/components/transcript/live-phrase";
import { setLocale } from "../src/i18n/index.js";
import { agentSignalsFromSnapshot, type AgentSignalSource } from "../src/lib/agent-signals";

afterAll(() => {
	setLocale("en-US");
});

describe("livePhraseFor run_code subCall piercing", () => {
	it("pierces specialized streaming subCalls instead of staying on generic code execution", () => {
		setLocale("zh-CN");
		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "generate_image", running: true }] } },
			}).phase,
		).toBe("subcall:generate-image");

		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "generate_video", running: true }] } },
			}).phase,
		).toBe("subcall:generate-video");

		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "widget", running: true }] } },
			}).phase,
		).toBe("subcall:widget");

		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "task", running: true }] } },
			}).phase,
		).toBe("subcall:task");

		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "ask_user", running: true }] } },
			}).phase,
		).toBe("awaiting");
	});

	it("maps generic inner subCalls (read/grep/bash) through toolActivityKind", () => {
		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "read", running: true }] } },
			}).phase,
		).toBe("tool:reading");

		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "grep", running: true }] } },
			}).phase,
		).toBe("tool:searching");

		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "bash", running: true }] } },
			}).phase,
		).toBe("tool:running-commands");
	});

	it("prefers the newest running subCall over a later completed subCall", () => {
		const phrase = livePhraseFor({
			working: true,
			streaming: false,
			approvals: 0,
			paused: false,
			toolName: "run_code",
			partialResult: {
				details: {
					subCalls: [
						{ name: "read", running: false },
						{ name: "generate_image", running: true },
						{ name: "grep", running: false },
					],
				},
			},
		});
		expect(phrase.phase).toBe("subcall:generate-image");
		expect(phrase.phrases[0]).toBe("正在生成图片");
	});

	it("falls back to the latest subCall when none is marked running, and to run_code when empty", () => {
		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [{ name: "write", running: false }] } },
			}).phase,
		).toBe("tool:writing");

		expect(
			livePhraseFor({
				working: true,
				streaming: false,
				approvals: 0,
				paused: false,
				toolName: "run_code",
				partialResult: { details: { subCalls: [] } },
			}).phase,
		).toBe("tool:working");
	});

	it("preserves deterministic seeded shuffle ordering", () => {
		const phrases = ["A", "B", "C", "D"];
		expect(phraseAt(phrases, "seed-1", 0)).toBe("A");
		expect(phraseAt(phrases, "seed-1", 1)).toBe(phraseAt(phrases, "seed-1", 1));
		expect(phraseAt(phrases, "seed-1", 2)).toBe(phraseAt(phrases, "seed-1", 2));
	});

	it("ignores malformed subCall entries", () => {
		expect(
			extractLiveSubCalls({
				partialResult: { details: { subCalls: [null, { name: "" }, { name: "read", running: true }] } },
			}),
		).toEqual([{ name: "read", running: true }]);
	});

	it("pierces run_code subCalls and statusEvents inside agentSignalsFromSnapshot for avatar islands", () => {
		const subCallSig = agentSignalsFromSnapshot({
			working: true,
			activeTools: new Map([
				[
					"rc-1",
					{
						toolName: "run_code",
						startedAt: 100,
						partialResult: {
							details: {
								subCalls: [
									{ name: "read", running: false },
									{ name: "bash", running: true },
								],
							},
						},
					},
				],
			]),
		});
		expect(subCallSig.toolName).toBe("bash");
		expect(subCallSig.activity).toBe("running-commands");

		const statusSig = agentSignalsFromSnapshot({
			working: true,
			activeTools: new Map([
				[
					"rc-2",
					{
						toolName: "run_code",
						startedAt: 200,
						partialResult: {
							details: {
								statusEvents: [
									{ op: "__subcall__", status: "running" },
									{ tool: "grep", status: "running" },
								],
							},
						},
					},
				],
			]),
		});
		expect(statusSig.toolName).toBe("grep");
		expect(statusSig.activity).toBe("searching");

		const emptySig = agentSignalsFromSnapshot({
			working: true,
			activeTools: new Map([["rc-3", { toolName: "run_code", startedAt: 300 }]]),
		});
		expect(emptySig.toolName).toBe("run_code");
		expect(emptySig.activity).toBe("working");
	});

	it("derives idleMs from the newest transcript timestamp", () => {
		const sig = agentSignalsFromSnapshot(
			{
				entries: [
					{
						type: "message",
						id: "u1",
						parentId: null,
						timestamp: "2026-01-01T00:00:00.000Z",
						message: { role: "user", content: "hi", timestamp: 1_000 },
					},
					{
						type: "message",
						id: "a1",
						parentId: "u1",
						timestamp: "2026-01-01T00:00:05.000Z",
						message: { role: "assistant", content: "hello", timestamp: 5_000 },
					},
				] as AgentSignalSource["entries"],
			},
			{ now: 8_000 },
		);
		expect(sig.idleMs).toBe(3_000);
	});
});
