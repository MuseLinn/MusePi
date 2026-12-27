import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { SessionEntry } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Transcript } from "../src/components/transcript/Transcript";
import { setFoldedReplies } from "../src/components/transcript/transcript-prefs";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const roots = new Set<Root>();

afterEach(async () => {
	setFoldedReplies("final");
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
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
		expect(span?.classList.contains("tr-fold-slot--open")).toBe(true);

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
		expect(span?.classList.contains("tr-fold-slot--open")).toBe(false);
		expect(span?.hasAttribute("inert")).toBe(true);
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

	it("immediately shows and hides sibling thinking and succeeded tools on an exempt failed row when toggling", async () => {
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

		const host = await mountTranscript(entries, { working: false, defaultRoundFoldExpanded: false });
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
});
