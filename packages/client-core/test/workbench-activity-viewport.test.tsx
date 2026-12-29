import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { SessionEntry } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildRoundFolds, classifyFoldEntry } from "../src/components/transcript/round-collapse";
import { Transcript } from "../src/components/transcript/Transcript";
import { setFoldedReplies, setTranscriptView } from "../src/components/transcript/transcript-prefs";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const roots = new Set<Root>();

afterEach(async () => {
	setFoldedReplies("final");
	setTranscriptView("standard");
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	window.localStorage.clear();
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };

function user(id: string, text = "do work"): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-07-09T00:00:00Z",
		message: { role: "user", content: text, timestamp: 1 },
	} as unknown as SessionEntry;
}

function assistant(
	id: string,
	content: Array<Record<string, unknown>>,
	ts: number,
	stopReason: "toolUse" | "stop" = "toolUse",
	duration = 4_000,
): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: new Date(ts).toISOString(),
		message: {
			role: "assistant",
			content,
			model: "test/model",
			usage,
			stopReason,
			timestamp: ts,
			duration,
		},
	} as unknown as SessionEntry;
}

function toolResult(id: string, callId: string, toolName: string, ts: number): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: new Date(ts).toISOString(),
		message: {
			role: "toolResult",
			toolCallId: callId,
			toolName,
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: ts,
			durationMs: 250,
		},
	} as unknown as SessionEntry;
}

async function mountTranscript(
	entries: SessionEntry[],
	opts: { working?: boolean; lane?: "workbench" | "bot"; botChat?: boolean; defaultRoundFoldExpanded?: boolean } = {},
): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(
			createElement(Transcript, {
				entries,
				branchEntries: entries,
				stream: null,
				streamDone: !opts.working,
				activeTools: new Map(),
				working: opts.working ?? false,
				sessionKey: `wb-activity-${opts.lane ?? "workbench"}-${opts.working ? "live" : "done"}`,
				lane: opts.lane ?? "workbench",
				botChat: opts.botChat ?? false,
				toolCallSummary: false,
				defaultRoundFoldExpanded: opts.defaultRoundFoldExpanded ?? true,
				onOpenTrace: () => {},
			}),
		);
	});
	await act(async () => {
		await Bun.sleep(20);
	});
	return host;
}

describe("Workbench chronological thinking and activity viewport", () => {
	it("interleaves thinking blocks and tool calls in chronological order inside one live scrolling viewport", async () => {
		const entries: SessionEntry[] = [
			user("u1"),
			assistant(
				"a1",
				[
					{ type: "thinking", thinking: "step one thought" },
					{ type: "toolCall", id: "c1", name: "read", arguments: { path: "alpha.ts" } },
				],
				2_000,
			),
			toolResult("r1", "c1", "read", 2_500),
			assistant(
				"a2",
				[
					{ type: "thinking", thinking: "step two thought" },
					{ type: "toolCall", id: "c2", name: "edit", arguments: { path: "beta.ts", oldText: "a", newText: "b" } },
				],
				3_000,
			),
			toolResult("r2", "c2", "edit", 3_500),
			assistant(
				"a3",
				[
					{ type: "thinking", thinking: "step three thought" },
					{ type: "toolCall", id: "c3", name: "bash", arguments: { command: "echo verify" } },
				],
				4_000,
			),
			toolResult("r3", "c3", "bash", 4_500),
		];

		const host = await mountTranscript(entries, { working: true });
		// No hoisted ThinkingGroup in Workbench.
		expect(host.querySelector("[data-thinking-group]")).toBeNull();

		const span = host.querySelector<HTMLElement>("[data-activity-span]");
		expect(span).not.toBeNull();
		expect(span?.getAttribute("data-live")).toBe("true");
		expect(span?.getAttribute("data-open")).toBe("true");

		const scroller = span?.querySelector<HTMLElement>("[data-activity-scroll]");
		expect(scroller).not.toBeNull();
		expect(scroller?.getAttribute("data-live")).toBe("true");

		// Strict interleaved chronological order inside the single viewport,
		// including the in-flight tool-only final row (a3).
		const ordered = [...(scroller?.querySelectorAll(".tr-think-head, .tv-card") ?? [])].map(node => {
			if (node.classList.contains("tr-think-head")) return "think";
			const text = node.textContent ?? "";
			if (text.includes("alpha.ts")) return "read";
			if (text.includes("beta.ts")) return "edit";
			if (text.includes("echo verify")) return "bash";
			return "tool";
		});
		expect(ordered).toEqual(["think", "read", "think", "edit", "think", "bash"]);

		// Toggling the activity header collapses the entire viewport as one unit.
		const header = host.querySelector<HTMLButtonElement>(".tr-round-fold");
		expect(header?.getAttribute("aria-expanded")).toBe("true");
		await act(async () => {
			header?.click();
			await Bun.sleep(20);
		});
		const collapsedHeader = host.querySelector<HTMLButtonElement>(".tr-round-fold");
		expect(collapsedHeader?.getAttribute("aria-expanded")).toBe("false");
		expect(host.querySelector<HTMLElement>("[data-activity-span]")).toBe(span);
		expect(span?.getAttribute("data-open")).toBe("false");
		const foldRegion = span?.querySelector<HTMLElement>(".fold-region");
		expect(foldRegion?.hasAttribute("inert")).toBe(true);
		// Wait past FoldRegion's 200ms close animation: inner rows unmount cleanly.
		await act(async () => {
			await Bun.sleep(240);
		});
		expect(span?.querySelector("[data-activity-scroll]")).toBeNull();
	});

	it("lazily skips mounting closed historical activity-span children until expanded", async () => {
		const entries: SessionEntry[] = [
			user("u1"),
			assistant(
				"a1",
				[
					{ type: "thinking", thinking: "heavy thought" },
					{ type: "toolCall", id: "c1", name: "read", arguments: { path: "heavy-file.ts" } },
				],
				2_000,
			),
			toolResult("r1", "c1", "read", 2_500),
			assistant("afinal", [{ type: "text", text: "summary" }], 3_000, "stop"),
		];
		const host = await mountTranscript(entries, { working: false, defaultRoundFoldExpanded: false });
		const span = host.querySelector<HTMLElement>("[data-activity-span]");
		expect(span?.getAttribute("data-open")).toBe("false");
		expect(span?.querySelector("[data-activity-scroll]")).toBeNull();
		expect(host.textContent).not.toContain("heavy-file.ts");
		expect(host.textContent).toContain("summary");

		// Expanding mounts the viewport and rows on demand.
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".tr-round-fold")?.click();
		});
		expect(span?.getAttribute("data-open")).toBe("true");
		expect(span?.querySelector("[data-activity-scroll]")).not.toBeNull();
		expect(host.textContent).toContain("heavy-file.ts");

		// Collapsing unmounts them again after FoldRegion's close delay.
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".tr-round-fold")?.click();
		});
		await act(async () => {
			await Bun.sleep(260);
		});
		expect(span?.getAttribute("data-open")).toBe("false");
		expect(span?.querySelector("[data-activity-scroll]")).toBeNull();
		expect(host.textContent).not.toContain("heavy-file.ts");
	});

	it("splits process bursts around visible intermediate replies when foldedReplies is all", async () => {
		setFoldedReplies("all");
		const entries: SessionEntry[] = [
			user("u1"),
			assistant(
				"a1",
				[
					{ type: "thinking", thinking: "inspect first" },
					{ type: "toolCall", id: "c1", name: "read", arguments: { path: "first.ts" } },
				],
				2_000,
			),
			toolResult("r1", "c1", "read", 2_500),
			assistant("amid", [{ type: "text", text: "中间进展说明" }], 3_000, "toolUse"),
			assistant(
				"a2",
				[
					{ type: "thinking", thinking: "run next" },
					{ type: "toolCall", id: "c2", name: "bash", arguments: { command: "echo next" } },
				],
				3_500,
			),
			toolResult("r2", "c2", "bash", 4_000),
			assistant("afinal", [{ type: "text", text: "最终答复" }], 4_500, "stop"),
		];

		const host = await mountTranscript(entries, { working: false, defaultRoundFoldExpanded: true });
		const spans = [...host.querySelectorAll<HTMLElement>("[data-activity-span]")];
		expect(spans).toHaveLength(2);
		expect(spans[0]?.textContent).toContain("first.ts");
		expect(spans[1]?.textContent).toContain("echo next");
		expect(host.textContent).toContain("中间进展说明");
		expect(host.textContent).toContain("最终答复");
	});

	it("immediately shows and hides sibling thinking and succeeded tools on an exempt failed row in Bot/hidden-tools mode", async () => {
		const entries: SessionEntry[] = [
			user("u1"),
			assistant(
				"a-mixed",
				[
					{ type: "thinking", thinking: "reason before mixed tools" },
					{ type: "toolCall", id: "c-ok", name: "grep", arguments: { pattern: "Needle" } },
					{ type: "toolCall", id: "c-err", name: "read", arguments: { path: "missing.ts" } },
				],
				2_000,
			),
			toolResult("r-ok", "c-ok", "grep", 2_500),
			{
				type: "message",
				id: "r-err",
				parentId: null,
				timestamp: new Date(2_600).toISOString(),
				message: {
					role: "toolResult",
					toolCallId: "c-err",
					toolName: "read",
					content: [{ type: "text", text: "ENOENT missing.ts" }],
					isError: true,
					timestamp: 2_600,
					durationMs: 120,
				},
			} as unknown as SessionEntry,
			assistant("afinal", [{ type: "text", text: "done" }], 3_000, "stop"),
		];

		const host = await mountTranscript(entries, {
			lane: "bot",
			botChat: true,
			working: false,
			defaultRoundFoldExpanded: false,
		});
		// Closed: only the failed tool survives on the exempt row; sibling thinking & grep stay hidden.
		expect(host.textContent).toContain("ENOENT missing.ts");
		expect(host.textContent).not.toContain("Needle");
		expect(host.querySelectorAll(".tr-think-head")).toHaveLength(0);

		// Expand: sibling thinking & succeeded tool must appear synchronously on the same commit.
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".tr-round-fold")?.click();
		});
		expect(host.textContent).toContain("Needle");
		expect(host.querySelectorAll(".tr-think-head")).toHaveLength(1);
		expect(host.textContent).toContain("ENOENT missing.ts");

		// Collapse again: sibling thinking & succeeded tool must disappear synchronously.
		await act(async () => {
			host.querySelector<HTMLButtonElement>(".tr-round-fold")?.click();
		});
		expect(host.textContent).not.toContain("Needle");
		expect(host.querySelectorAll(".tr-think-head")).toHaveLength(0);
		expect(host.textContent).toContain("ENOENT missing.ts");
	});

	it("keeps recovered mid-turn errors inside one unified workbench viewport while surfacing terminal errors", async () => {
		const recovered: SessionEntry[] = [
			user("u1"),
			assistant(
				"a1",
				[
					{ type: "thinking", thinking: "first" },
					{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
				],
				2_000,
			),
			toolResult("r1", "c1", "read", 2_200),
			assistant(
				"a2",
				[
					{ type: "thinking", thinking: "second" },
					{ type: "toolCall", id: "c2", name: "bash", arguments: { command: "false" } },
				],
				3_000,
			),
			{
				type: "message",
				id: "r2",
				parentId: null,
				timestamp: new Date(3_200).toISOString(),
				message: {
					role: "toolResult",
					toolCallId: "c2",
					toolName: "bash",
					content: [{ type: "text", text: "exit 1" }],
					isError: true,
					timestamp: 3_200,
					durationMs: 120,
				},
			} as unknown as SessionEntry,
			assistant(
				"a3",
				[
					{ type: "thinking", thinking: "recover" },
					{ type: "toolCall", id: "c3", name: "read", arguments: { path: "b.ts" } },
				],
				4_000,
			),
			toolResult("r3", "c3", "read", 4_200),
			assistant("afinal", [{ type: "text", text: "已修复" }], 5_000, "stop"),
		];
		const host = await mountTranscript(recovered, { working: false, defaultRoundFoldExpanded: true });
		// Single unified scrolling viewport — recovered mid-turn failure never shatters the span!
		const spans = host.querySelectorAll<HTMLElement>("[data-activity-span]");
		expect(spans).toHaveLength(1);
		expect(host.querySelector(".tr-round-fold-failed")).not.toBeNull();
		const ordered = [...(spans[0]?.querySelectorAll(".tr-think-head, .tv-card") ?? [])].map(node =>
			node.classList.contains("tr-think-head") ? "think" : "tool",
		);
		expect(ordered).toEqual(["think", "tool", "think", "tool", "think", "tool"]);

		// Exhaustive policy-matrix invariants across lane × botChat × hideTools × live × recovery.
		const lanes = ["workbench", "bot"] as const;
		const recoveredFolds = buildRoundFolds(recovered, false);
		const terminalEntries: SessionEntry[] = [
			user("u2"),
			assistant("b1", [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "false" } }], 2_000),
			{
				type: "message",
				id: "rt1",
				parentId: null,
				timestamp: new Date(2_200).toISOString(),
				message: {
					role: "toolResult",
					toolCallId: "t1",
					toolName: "bash",
					content: [{ type: "text", text: "fatal" }],
					isError: true,
					timestamp: 2_200,
				},
			} as unknown as SessionEntry,
			assistant("bfinal", [{ type: "text", text: "failed" }], 3_000, "stop"),
		];
		terminalEntries[3] = {
			...terminalEntries[3]!,
			message: {
				...(terminalEntries[3] as unknown as { message: Record<string, unknown> }).message,
				stopReason: "error",
			},
		} as unknown as SessionEntry;
		const terminalFolds = buildRoundFolds(terminalEntries, false);

		for (const lane of lanes) {
			for (const botChat of [false, true]) {
				for (const hideTools of [false, true]) {
					for (const isLiveFold of [false, true]) {
						const opts = { lane, botChat, hideTools, isLiveFold };
						const recRole = classifyFoldEntry(recovered, recoveredFolds[0]!, 3, opts);
						const termRole = classifyFoldEntry(terminalEntries, terminalFolds[0]!, 1, opts);
						const replyRole = classifyFoldEntry(recovered, recoveredFolds[0]!, 7, opts);
						// Invariant: final text reply is never swallowed as process.
						expect(replyRole).toBe("reply");
						if (lane === "bot" || botChat || hideTools) {
							// Invariant: hidden-tool lanes never hide any failed call.
							expect(recRole).toBe("error-exempt");
							expect(termRole).toBe("error-exempt");
						} else if (isLiveFold) {
							// Invariant: live workbench keeps failures inline inside the single rolling viewport.
							expect(recRole).toBe("process");
							expect(termRole).toBe("process");
						} else {
							// Invariant: settled workbench folds recovered mid-turn errors, keeps terminal errors outside.
							expect(recRole).toBe("process");
							expect(termRole).toBe("error-exempt");
						}
					}
				}
			}
		}
	});

	it("exposes view mode on root and omits tool duration noise in compact mode", async () => {
		const entries: SessionEntry[] = [
			user("u1"),
			assistant("a1", [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "echo hi" } }], 2_000),
			{
				type: "message",
				id: "r1",
				parentId: null,
				timestamp: new Date(4_000).toISOString(),
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "bash",
					content: [{ type: "text", text: "hi" }],
					isError: false,
					timestamp: 4_000,
					durationMs: 2_400,
				},
			} as unknown as SessionEntry,
			assistant("afinal", [{ type: "text", text: "done" }], 5_000, "stop"),
		];

		setTranscriptView("compact");
		const compactHost = await mountTranscript(entries, { working: false, defaultRoundFoldExpanded: false });
		expect(compactHost.querySelector(".tr-root")?.getAttribute("data-view-mode")).toBe("compact");
		expect(compactHost.textContent).not.toMatch(/工具耗时|Tool time/);

		setTranscriptView("standard");
		const stdHost = await mountTranscript(entries, { working: false, defaultRoundFoldExpanded: false });
		expect(stdHost.querySelector(".tr-root")?.getAttribute("data-view-mode")).toBe("standard");
		expect(stdHost.textContent).toMatch(/工具耗时|Tool time/);

		setTranscriptView("detailed");
		const detailHost = await mountTranscript(entries.slice(0, 3), { working: true });
		expect(detailHost.querySelector(".tr-root")?.getAttribute("data-view-mode")).toBe("detailed");
		// Detailed mode leaves the live running turn flat with no fold header.
		expect(detailHost.querySelector(".tr-round-fold")).toBeNull();
	});
});
