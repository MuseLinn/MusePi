import { afterEach, describe, expect, it } from "bun:test";
import { dismissActionToast, getToasts } from "@musepi/client-core/src/lib/action-toast";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { settle } from "./settle-store";

// Subagent transcript availability (SubagentPanel): the daemon attaches the
// subagent's session file to the progress/lifecycle envelopes
// (task/executor → TASK_SUBAGENT_*_CHANNEL → GUI stream); the store must
// land it on the AgentSnapshot.hasSessionFile flag, which gates the drawer's
// agents.transcript polling. Regression: the synthesized row previously
// hardcoded hasSessionFile:false, so the drawer always showed
// "no transcript available" even for subagents with real transcripts.

function progressFrame(id: string, agent: string, sessionFile?: string) {
	return {
		kind: "agent-progress",
		seq: 0,
		payload: {
			index: 0,
			agent,
			task: "t",
			sessionFile,
			progress: {
				index: 0,
				id,
				agent,
				status: "running",
				task: "t",
				recentTools: [],
				recentOutput: [],
				toolCount: 0,
				requests: 0,
				tokens: 0,
				cost: 0,
				durationMs: 0,
			},
		},
	};
}

function lifecycleFrame(id: string, agent: string, status: "started" | "completed", sessionFile?: string) {
	return { kind: "agent-lifecycle", seq: 0, payload: { id, agent, status, index: 0, sessionFile } };
}

/** apply() frame-coalesces — see ./settle-store for why two microtasks may
 * not be enough in full-suite runs. */

describe("GuiSessionStore subagent transcript availability", () => {
	it("synthesizes the agent row with hasSessionFile from the progress envelope", async () => {
		const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/tmp");
		store.apply(progressFrame("A", "worker-a", "/tmp/a.jsonl"));
		store.apply(progressFrame("B", "worker-b"));
		await settle();

		const snap = store.getSnapshot();
		expect(snap.agents.find(a => a.id === "A")?.hasSessionFile).toBe(true);
		expect(snap.agents.find(a => a.id === "B")?.hasSessionFile).toBe(false);
	});

	it("upgrades an existing row when the lifecycle envelope carries the session file", async () => {
		const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/tmp");
		store.apply(progressFrame("A", "worker-a"));
		await settle();
		expect(store.getSnapshot().agents.find(a => a.id === "A")?.hasSessionFile).toBe(false);

		store.apply(lifecycleFrame("A", "worker-a", "started", "/tmp/a.jsonl"));
		await settle();
		expect(store.getSnapshot().agents.find(a => a.id === "A")?.hasSessionFile).toBe(true);
	});

	it("keeps hasSessionFile on the row after a terminal lifecycle (drawer still readable)", async () => {
		const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/tmp");
		store.apply(progressFrame("A", "worker-a", "/tmp/a.jsonl"));
		await settle();

		store.apply(lifecycleFrame("A", "worker-a", "completed", "/tmp/a.jsonl"));
		await settle();

		const snap = store.getSnapshot();
		const row = snap.agents.find(a => a.id === "A");
		expect(row === undefined).toBe(false);
		expect(row?.hasSessionFile).toBe(true);
	});
});

/** Agent-event frame as the daemon forwards it ({ kind: "event" }). */
function agentEvent(type: string, extra: Record<string, unknown> = {}) {
	return { kind: "event", seq: 0, payload: { type, ...extra } };
}

afterEach(() => {
	for (const toast of getToasts()) dismissActionToast(toast.id);
});

describe("GuiSessionStore working-state machine (stop capsule)", () => {
	it("keeps working through mid-run turn boundaries and retires only at agent_end", async () => {
		const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/tmp");

		// User message lands → capsule on immediately.
		store.apply(
			agentEvent("message_start", {
				message: { role: "user", content: [], timestamp: Date.now() },
			}),
		);
		await settle();
		expect(store.getSnapshot().working).toBe(true);

		// Round 1 ends (assistant reply carried tool calls). turn_end fires
		// per tool batch INSIDE the run — the capsule must NOT flip back to
		// send while the next round's provider prep is in flight.
		store.apply(
			agentEvent("turn_end", {
				message: { role: "assistant", content: [], timestamp: Date.now() },
				toolResults: [],
			}),
		);
		await settle();
		expect(store.getSnapshot().working).toBe(true);

		// Round 2 opens, then the run finishes for real.
		store.apply(agentEvent("turn_start"));
		await settle();
		expect(store.getSnapshot().working).toBe(true);

		store.apply(
			agentEvent("agent_end", {
				messages: [{ role: "assistant", stopReason: "stop", timestamp: Date.now() }],
			}),
		);
		await settle();
		expect(store.getSnapshot().working).toBe(false);
	});

	it("still honors authoritative state frames after an abort without turn_end", async () => {
		const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/tmp");
		store.apply(agentEvent("turn_start"));
		await settle();
		expect(store.getSnapshot().working).toBe(true);

		store.apply({ kind: "state", seq: 0, payload: { isStreaming: false } });
		await settle();
		expect(store.getSnapshot().working).toBe(false);
	});
});

describe("GuiSessionStore round-duration key space (P0-2 shared recorder)", () => {
	// Contract: live agent_end freezes AND daemon snapshot seeding both use
	// the turn-START key (pi-wire roundDurationRecord) — one key space, so a
	// daemon-seeded total and a GUI-recorded total for the same round collapse
	// onto one key and the transcript's per-row lookup hits both. The old
	// assistant-ts key space made every daemon-seeded value invisible.
	const entry = (role: "user" | "assistant", ts: number): unknown => ({
		type: "message",
		id: `${role}-${ts}`,
		parentId: null,
		timestamp: new Date(ts).toISOString(),
		message: { role, content: [], timestamp: ts },
	});

	it("freezes a completed multi-step round under the user-message ts, wire-clock span", async () => {
		const store = new GuiSessionStore(
			"s1",
			{
				entries: [entry("user", 1_000), entry("assistant", 1_500), entry("assistant", 2_600)] as never[],
				cursor: 0,
			},
			"/tmp",
		);
		store.apply(agentEvent("agent_end"));
		await settle();
		// 2600 − 1000 from entry timestamps only — Date.now() would be
		// nondeterministic here.
		expect(store.getSnapshot().roundDurations.get(1_000)).toBe(1_600);
	});

	it("serves daemon-seeded turn-start keys through the same registry", () => {
		const store = new GuiSessionStore(
			"s1",
			{
				entries: [entry("user", 1_000), entry("assistant", 1_500)] as never[],
				cursor: 0,
				roundDurations: [[1_000, 1_600]],
			},
			"/tmp",
		);
		expect(store.getSnapshot().roundDurations.get(1_000)).toBe(1_600);
	});
});

describe("GuiSessionStore session notices", () => {
	it("routes a notice event into the toast stack", async () => {
		const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/tmp");
		store.apply(agentEvent("notice", { level: "warning", message: "daemon says" }));
		await settle();
		expect(getToasts().at(-1)).toMatchObject({ kind: "warning", message: "daemon says" });
	});

	it("keeps retry updates on one source key", async () => {
		const store = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/tmp");
		store.apply(agentEvent("auto_retry_start", { attempt: 1, maxAttempts: 3, delayMs: 100, errorMessage: "429" }));
		await settle();
		store.apply(agentEvent("auto_retry_end", { success: false, attempt: 1, finalError: "boom" }));
		await settle();
		const toasts = getToasts();
		expect(toasts).toHaveLength(1);
		expect(toasts[0]).toMatchObject({ kind: "error", message: "boom" });
	});
});

describe("GuiSessionStore bot part stitching", () => {
	const partEntry = (id: string, parentId: string | null, text: string): unknown => ({
		type: "message",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", content: text, timestamp: 1 },
	});

	it("seams the previous part's chain onto the current part's first entry", async () => {
		const store = new GuiSessionStore(
			"s-current",
			{ entries: [partEntry("c1", null, "current part")], cursor: 0 } as never,
			"/tmp",
		);
		const older = [partEntry("o1", null, "older part start"), partEntry("o2", "o1", "older part end")] as never[];
		expect(store.prependStitchedPart(older)).toBe(true);
		await settle();
		const entries = store.getSnapshot().entries;
		expect(entries.map(e => e.id)).toEqual(["o1", "o2", "c1"]);
		expect(entries[2]?.parentId).toBe("o2");

		// A second stitch chains onto the new oldest entry the same way.
		expect(store.prependStitchedPart([partEntry("z1", null, "oldest part")] as never)).toBe(true);
		await settle();
		const again = store.getSnapshot().entries;
		expect(again.map(e => e.id)).toEqual(["z1", "o1", "o2", "c1"]);
		expect(again[1]?.parentId).toBe("z1");
	});

	it("refuses an empty stitch and a fully-duplicate part", async () => {
		const store = new GuiSessionStore(
			"s-current",
			{ entries: [partEntry("c1", null, "current part")], cursor: 0 } as never,
			"/tmp",
		);
		expect(store.prependStitchedPart([])).toBe(false);
		expect(store.prependStitchedPart([partEntry("c1", null, "dup")] as never)).toBe(false);
	});
});

describe("GuiSessionStore compaction marks by lane", () => {
	it("hides a bot conversation's compaction toast and keeps the workbench's", async () => {
		// A bot's context rewrite is meant to be unnoticeable; the workbench
		// still tells the person it compacted. The store holds the policy, so
		// exercising `apply` proves the toast never reaches the stack.
		const bot = new GuiSessionStore("s-bot", { entries: [], cursor: 0 }, "/tmp", {
			showsCompactionMarks: () => false,
		});
		bot.apply(agentEvent("auto_compaction_start", { reason: "threshold", action: "compact" }));
		await settle();
		expect(getToasts()).toHaveLength(0);
		bot.apply(agentEvent("auto_compaction_end", { action: "compact", aborted: false, willRetry: false }));
		await settle();
		expect(getToasts()).toHaveLength(0);

		const bench = new GuiSessionStore("s-bench", { entries: [], cursor: 0 }, "/tmp", {
			showsCompactionMarks: () => true,
		});
		bench.apply(agentEvent("auto_compaction_start", { reason: "threshold", action: "compact" }));
		await settle();
		expect(getToasts().at(-1)).toMatchObject({ kind: "info" });
		expect(getToasts()).toHaveLength(1);
	});
});

describe("GuiSessionStore reloadFromSnapshot cwd repair", () => {
	it("repairs empty cwd from header or state on reload", () => {
		const store = new GuiSessionStore("s-cwd-header", { entries: [], cursor: 0 }, "");
		expect(store.cwd).toBe("");
		store.reloadFromSnapshot(
			{
				header: { cwd: "C:/bot/from-header" },
				entries: [],
				state: { cwd: "", isStreaming: false, queuedMessageCount: 0, participants: [] },
				cursor: 1,
			},
			{ allowStaleCursor: true },
		);
		expect(store.cwd).toBe("C:/bot/from-header");
		expect(store.getSnapshot().state?.cwd).toBe("C:/bot/from-header");

		const fromState = new GuiSessionStore("s-cwd-state", { entries: [], cursor: 0 }, "");
		fromState.reloadFromSnapshot(
			{
				header: { cwd: "" },
				entries: [],
				state: { cwd: "D:/bot/from-state", isStreaming: false, queuedMessageCount: 0, participants: [] },
				cursor: 1,
			},
			{ allowStaleCursor: true },
		);
		expect(fromState.cwd).toBe("D:/bot/from-state");
		expect(fromState.getSnapshot().state?.cwd).toBe("D:/bot/from-state");
	});
});
