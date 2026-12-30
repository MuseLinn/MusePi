// happy-dom, not the minimal shim: this file swaps `document` for a focus stub
// and restores it afterwards, and restoring a minimal shim document over a real
// one leaves every LATER file in a full run with fake elements — "the suite goes
// red while every file passes alone", the exact failure define-global.ts warns
// about.
import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { defineGlobal } from "./define-global";
import { settle } from "./settle-store";

// dom-shim installs a document but no localStorage / window — provide both so
// the renderer-local prefs and the Electron notification bridge are testable.
// Bun runs every test FILE in one process, so these globals are swapped in per
// test and restored after: leaving a stub `document` behind silently changed
// what the subagent-completion tests in session-store.test.ts concluded about
// window focus.
const globals = globalThis as Record<string, unknown>;
const savedDoc = globals.document;
const savedWindow = globals.window;

const store = new Map<string, string>();
const shown: Array<{ title: string; body: string }> = [];

function installGlobals(): void {
	defineGlobal("localStorage", {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k),
	});
	defineGlobal("window", {
		// The approval path also raises companion activity on the real window;
		// the stub only needs to swallow it.
		dispatchEvent: () => true,
		addEventListener: () => {},
		removeEventListener: () => {},
		electronAPI: {
			showNotification: (title: string, body: string) => {
				shown.push({ title, body });
				return Promise.resolve({ ok: true });
			},
		},
	});
}

function restoreGlobals(): void {
	defineGlobal("document", savedDoc);
	defineGlobal("window", savedWindow);
}

import { dismissActionToast, getToasts } from "@musepi/client-core/src/lib/action-toast";
import { clearNotificationHistory, listNotificationHistory } from "@musepi/client-core/src/lib/notification-history";
import {
	buildNotification,
	dispatchScheduledRun,
	type FocusReport,
	saveEventPrefs,
	saveNotifyTemplates,
	sendTestNotification,
	shouldNotify,
} from "@musepi/client-core/src/lib/notify";
import { scheduledRunNote } from "@musepi/client-core/src/lib/scheduled-note";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";

/**
 * Issue #14 — "启用通知" produced no desktop toast for real work.
 *
 * Gap 1: `shouldNotify` suppressed whenever `visibilityState !== "hidden"`, so a
 * window that was merely on screen (user switched to a browser) never notified.
 * Gap 2: only a text-only `message_end` dispatched "completion" — a run that
 * used tools (i.e. almost every coding task) got no toast at all, and
 * `agent_end` never dispatched one.
 */

const VISIBLE_UNFOCUSED: FocusReport = { hidden: false, hasFocus: () => false };
const VISIBLE_FOCUSED: FocusReport = { hidden: false, hasFocus: () => true };
const HIDDEN: FocusReport = { hidden: true, hasFocus: () => false };

function prefs(notify: boolean, focused: boolean): void {
	localStorage.setItem("musepi-gui-notify", notify ? "1" : "0");
	localStorage.setItem("musepi-gui-notify-focused", focused ? "1" : "0");
}

/** Route {last_message} into the body so the payload is assertable (the
 *  shipped default is "{model_name} 已完成任务"). */
function useLastMessageTemplate(): void {
	saveNotifyTemplates({
		completion: { title: "done", message: "{last_message}" },
		subtask: { title: "sub", message: "{last_message}" },
		error: { title: "err", message: "{last_message}" },
		question: { title: "q", message: "{last_message}" },
	});
}

describe("notify focus gate (issue #14 gap 1)", () => {
	beforeEach(() => {
		installGlobals();
		prefs(true, false);
	});
	afterEach(restoreGlobals);

	it("delivers when the window is visible but NOT focused", () => {
		// The regression: on screen behind another app is exactly when the
		// user needs the toast, and the old visibilityState gate dropped it.
		expect(shouldNotify("completion", VISIBLE_UNFOCUSED)).toBe(true);
	});

	it("still suppresses when the window has focus and 聚焦时也通知 is off", () => {
		expect(shouldNotify("completion", VISIBLE_FOCUSED)).toBe(false);
	});

	it("delivers while focused when the user opted into 聚焦时也通知", () => {
		prefs(true, true);
		expect(shouldNotify("completion", VISIBLE_FOCUSED)).toBe(true);
	});

	it("delivers for a hidden window (minimized / other desktop)", () => {
		expect(shouldNotify("completion", HIDDEN)).toBe(true);
	});

	it("buildNotification renders a real payload in the visible-unfocused case", () => {
		useLastMessageTemplate();
		const built = buildNotification("completion", { lastMessage: "rsme 0.96" }, VISIBLE_UNFOCUSED);
		expect(built === null).toBe(false);
		expect(built?.body).toContain("rsme 0.96");
	});
});

describe("agent_end completion notification (issue #14 gap 2)", () => {
	beforeEach(() => {
		installGlobals();
		shown.length = 0;
		prefs(true, false);
		useLastMessageTemplate();
		// Visible but NOT focused — the case the old gate dropped.
		globals.document = { hidden: false, hasFocus: () => false };
	});
	afterEach(restoreGlobals);

	const agentEnd = (stopReason: string) => ({
		kind: "event" as const,
		seq: 1,
		payload: {
			type: "agent_end",
			messages: [{ role: "assistant", stopReason, content: [{ type: "text", text: "LOYO RMSE 0.96" }] }],
		},
	});

	it("notifies once when the run finishes", async () => {
		const s = new GuiSessionStore("s1", { entries: [], cursor: 0 }, "/tmp/proj");
		s.apply(agentEnd("stop") as never);
		await settle();
		expect(shown.length).toBe(1);
		expect(shown[0]?.body).toContain("LOYO RMSE 0.96");
	});

	it("does not notify an aborted run", async () => {
		const s = new GuiSessionStore("s2", { entries: [], cursor: 0 }, "/tmp/proj");
		s.apply(agentEnd("aborted") as never);
		await settle();
		expect(shown.length).toBe(0);
	});

	it("does not notify an errored run", async () => {
		const s = new GuiSessionStore("s3", { entries: [], cursor: 0 }, "/tmp/proj");
		s.apply(agentEnd("error") as never);
		await settle();
		expect(shown.length).toBe(0);
	});

	it("stays silent when the master notification switch is off", async () => {
		prefs(false, false);
		const s = new GuiSessionStore("s4", { entries: [], cursor: 0 }, "/tmp/proj");
		s.apply(agentEnd("stop") as never);
		await settle();
		expect(shown.length).toBe(0);
	});
});

describe("approval and completion notes carry the identity a surface needs", () => {
	beforeEach(() => {
		installGlobals();
		shown.length = 0;
		prefs(true, false);
		useLastMessageTemplate();
		globals.document = { hidden: false, hasFocus: () => false };
		for (const toast of [...getToasts()]) dismissActionToast(toast.id);
		clearNotificationHistory();
		localStorage.setItem("musepi-gui-notify-toast", "1");
	});
	afterEach(() => {
		for (const toast of [...getToasts()]) dismissActionToast(toast.id);
		clearNotificationHistory();
		restoreGlobals();
	});

	const approvalEvent = (requestId: string, tool = "bash") =>
		({
			kind: "approval-request",
			payload: { requestId, tool, prompt: `Allow tool: ${tool}` },
		}) as never;

	it("an approval lands in the center decidable: session, request id and tool stamped", () => {
		// The chat card is not the only place an approval can be answered from:
		// the reference centre decides right on the feed row, and that row is
		// this history entry. It can only do so if the producer stamps WHAT it
		// decides — before this, the dispatch dropped sessionId and requestId,
		// so the row in the bell was a dead button by construction.
		const s = new GuiSessionStore("sess-a", { entries: [], cursor: 0 }, "/tmp/proj");
		s.apply(approvalEvent("r1"));
		const entry = listNotificationHistory().find(row => row.source === "approval:sess-a:r1");
		expect(entry === undefined).toBe(false);
		expect(entry?.sessionId).toBe("sess-a");
		expect(entry?.meta?.approvalRequestId).toBe("r1");
		expect(entry?.meta?.approvalTool).toBe("bash");
	});

	it("approval-request-end takes the note out of the center (decided anywhere)", () => {
		const s = new GuiSessionStore("sess-b", { entries: [], cursor: 0 }, "/tmp/proj");
		s.apply(approvalEvent("r2"));
		expect(listNotificationHistory().some(row => row.source === "approval:sess-b:r2")).toBe(true);
		s.apply({ kind: "approval-request-end", payload: { requestId: "r2", approved: true } } as never);
		expect(listNotificationHistory().some(row => row.source === "approval:sess-b:r2")).toBe(false);
	});

	it("a snapshot-seeded approval gets its note once, however often the session reopens", () => {
		// Session switches recreate the store, so the hydration seed runs again
		// on every open. Without the guard each open minted another row for the
		// same still-pending request.
		const seeded = {
			entries: [],
			cursor: 0,
			pendingApprovals: [{ requestId: "r9", tool: "edit", prompt: "Allow tool: edit" }],
		};
		const first = new GuiSessionStore("sess-c", seeded, "/tmp/proj");
		const second = new GuiSessionStore("sess-c", seeded, "/tmp/proj");
		void first;
		void second;
		const rows = listNotificationHistory().filter(row => row.source === "approval:sess-c:r9");
		expect(rows).toHaveLength(1);
		expect(rows[0]?.meta?.approvalRequestId).toBe("r9");
	});

	it("a bot session's notes carry the sender the feed labels and faces them with", () => {
		const s = new GuiSessionStore("sess-bot", { entries: [], cursor: 0 }, "/tmp/proj", {
			notifySender: () => ({ member: "bot-1", memberLabel: "砥柱" }),
		} as never);
		s.apply(approvalEvent("r3"));
		const entry = listNotificationHistory().find(row => row.source === "approval:sess-bot:r3");
		expect(entry?.meta?.member).toBe("bot-1");
		expect(entry?.meta?.memberLabel).toBe("砥柱");
	});

	it("a completion note names its conversation, so its row can jump to the chat", async () => {
		const s = new GuiSessionStore("sess-d", { entries: [], cursor: 0 }, "/tmp/proj");
		s.apply({
			kind: "event",
			seq: 1,
			payload: {
				type: "agent_end",
				messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "LOYO RMSE 0.96" }] }],
			},
		} as never);
		await settle();
		const entry = listNotificationHistory().find(row => row.message.includes("LOYO RMSE 0.96"));
		expect(entry?.sessionId).toBe("sess-d");
	});

	it("clears a stale completion toast for the same session when a new turn starts", async () => {
		const s1 = new GuiSessionStore("sess-e", { entries: [], cursor: 0 }, "/tmp/proj");
		const s2 = new GuiSessionStore("sess-f", { entries: [], cursor: 0 }, "/tmp/proj");
		s1.apply({
			kind: "event",
			seq: 1,
			payload: {
				type: "agent_end",
				messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "turn 1 done" }] }],
			},
		} as never);
		await settle();
		expect(
			getToasts().some(toast => toast.sessionId === "sess-e" && toast.dedupeKey === "notify:completion:sess-e"),
		).toBe(true);
		// Starting a turn in a different session keeps sess-e's toast intact.
		s2.apply({ kind: "event", seq: 1, payload: { type: "agent_start" } } as never);
		await settle();
		expect(
			getToasts().some(toast => toast.sessionId === "sess-e" && toast.dedupeKey === "notify:completion:sess-e"),
		).toBe(true);
		// Starting a new turn in sess-e clears the obsolete completion toast.
		s1.apply({ kind: "event", seq: 2, payload: { type: "agent_start" } } as never);
		await settle();
		expect(
			getToasts().some(toast => toast.sessionId === "sess-e" && toast.dedupeKey === "notify:completion:sess-e"),
		).toBe(false);
	});

	it("keeps completion toasts from two sessions instead of replacing across them", async () => {
		const s1 = new GuiSessionStore("sess-g", { entries: [], cursor: 0 }, "/tmp/proj");
		const s2 = new GuiSessionStore("sess-h", { entries: [], cursor: 0 }, "/tmp/proj");
		s1.apply({
			kind: "event",
			seq: 1,
			payload: {
				type: "agent_end",
				messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "first done" }] }],
			},
		} as never);
		s2.apply({
			kind: "event",
			seq: 1,
			payload: {
				type: "agent_end",
				messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "second done" }] }],
			},
		} as never);
		await settle();
		expect(getToasts().some(toast => toast.dedupeKey === "notify:completion:sess-g")).toBe(true);
		expect(getToasts().some(toast => toast.dedupeKey === "notify:completion:sess-h")).toBe(true);
	});
});

describe("test notification", () => {
	beforeEach(() => {
		installGlobals();
		for (const toast of [...getToasts()]) dismissActionToast(toast.id);
		localStorage.setItem("musepi-gui-notify-toast", "1");
	});
	afterEach(() => {
		for (const toast of [...getToasts()]) dismissActionToast(toast.id);
		localStorage.removeItem("musepi-gui-notify-toast");
		restoreGlobals();
	});

	it("sends the system notification and the in-app toast", async () => {
		const before = shown.length;
		const result = await sendTestNotification();
		expect(result.ok).toBe(true);
		expect(shown.length).toBe(before + 1);
		expect(getToasts().some(toast => toast.dedupeKey?.startsWith("notify:test:"))).toBe(true);
	});

	it("repeated sends stack as separate notes instead of replacing each other", async () => {
		// The button exists so a reader can SEE the notification surface,
		// deck included. One shared dedupe key made every press replace the
		// last card: clicking repeatedly never showed a stack at all.
		await sendTestNotification();
		await sendTestNotification();
		const tests = getToasts().filter(toast => toast.dedupeKey?.startsWith("notify:test:"));
		expect(tests).toHaveLength(2);
		expect(new Set(tests.map(toast => toast.dedupeKey)).size).toBe(2);
		// One feed group, so the history reads them as one test run's stack.
		expect(tests.every(toast => toast.group === "notify:test")).toBe(true);
	});

	it("skips the in-app toast when in-app notifications are off", async () => {
		localStorage.setItem("musepi-gui-notify-toast", "0");
		await sendTestNotification();
		expect(getToasts().some(toast => toast.dedupeKey?.startsWith("notify:test:"))).toBe(false);
	});
});

describe("a scheduled run's notification", () => {
	beforeEach(() => {
		installGlobals();
		shown.length = 0;
		prefs(true, false);
		globals.document = { hidden: false, hasFocus: () => false };
		for (const toast of [...getToasts()]) dismissActionToast(toast.id);
		clearNotificationHistory();
		localStorage.setItem("musepi-gui-notify-toast", "1");
	});
	afterEach(() => {
		for (const toast of [...getToasts()]) dismissActionToast(toast.id);
		clearNotificationHistory();
		restoreGlobals();
	});

	it("lands in the center as a cron note, not as an app completion", () => {
		dispatchScheduledRun(
			scheduledRunNote({
				taskId: "task-1",
				taskName: "Morning queue check",
				runId: "run-1",
				status: "success",
				summary: "queue is empty",
				sessionId: "session-1",
				fallbackTitle: "Task Center",
				fallbackBody: "Scheduled task completed",
			}),
		);
		const [note] = listNotificationHistory();
		expect(note?.origin).toBe("cron");
		expect(note?.title).toBe("Morning queue check");
		expect(note?.message).toBe("queue is empty");
		expect(note?.group).toBe("cron:task-1");
		// The detail panel's "go to chat" reads this; without it the note names
		// a routine but not the place its work lives.
		expect(note?.sessionId).toBe("session-1");
	});

	it("reports the outcome to the system as well", () => {
		dispatchScheduledRun(
			scheduledRunNote({
				taskId: "task-2",
				taskName: "Nightly",
				runId: "run-9",
				status: "error",
				error: "model refused",
				fallbackTitle: "Task Center",
				fallbackBody: "Scheduled task completed",
			}),
		);
		expect(shown.at(-1)?.title).toBe("Nightly");
		expect(shown.at(-1)?.body).toBe("model refused");
	});

	it("keeps one row per run instead of replacing the previous one", () => {
		for (const runId of ["run-a", "run-b"]) {
			dispatchScheduledRun(
				scheduledRunNote({
					taskId: "task-3",
					taskName: "Hourly",
					runId,
					status: "success",
					summary: runId,
					fallbackTitle: "Task Center",
					fallbackBody: "Scheduled task completed",
				}),
			);
		}
		const mine = listNotificationHistory().filter(note => note.group === "cron:task-3");
		expect(mine.map(note => note.message).sort()).toEqual(["run-a", "run-b"]);
	});

	it("follows its own switch, not the chat completion one", () => {
		// A reader who silences routines has not asked to silence chat turns,
		// and the reverse: the two switches are independent.
		saveEventPrefs({ completion: true, subtask: true, error: true, question: true, cron: false });
		dispatchScheduledRun(
			scheduledRunNote({
				taskId: "task-4",
				taskName: "Muted",
				runId: "run-1",
				status: "success",
				summary: "quiet",
				fallbackTitle: "Task Center",
				fallbackBody: "Scheduled task completed",
			}),
		);
		expect(listNotificationHistory()).toHaveLength(0);
		saveEventPrefs({ completion: true, subtask: true, error: true, question: true, cron: true });
	});
});
