import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { clearNotificationHistory, listNotificationHistory } from "@musepi/client-core/src/lib/notification-history";
import { sessionNoticeForEvent } from "@musepi/client-core/src/lib/session-notice";

let previousLocale: string;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("en-US");
	clearNotificationHistory();
});

afterEach(() => {
	clearNotificationHistory();
	setLocale(previousLocale);
});

/**
 * The path the feature actually depends on: a producer raises a toast, the
 * toast's own text and technical context end up in history, and the entry holds
 * enough for the detail panel to render it after the toast is gone.
 */
describe("toast → history", () => {
	test("a toast with details reaches history intact", () => {
		const id = pushActionToast({
			kind: "error",
			title: "Reload failed",
			message: "The session could not be reloaded",
			details: "TypeError: cannot read properties of undefined",
			dedupeKey: "session:retry",
		});
		const entry = listNotificationHistory()[0];
		expect(entry?.id).toBe(id);
		expect(entry?.severity).toBe("error");
		expect(entry?.title).toBe("Reload failed");
		expect(entry?.message).toBe("The session could not be reloaded");
		expect(entry?.details).toBe("TypeError: cannot read properties of undefined");
		expect(entry?.source).toBe("session:retry");
		expect(entry?.read).toBe(false);
	});

	test("a message-only toast still records a source", () => {
		pushActionToast({ message: "Saved" });
		expect(listNotificationHistory()[0]?.source).toBe("message:Saved");
	});

	test("a failed retry arrives in history with its error text", () => {
		const action = sessionNoticeForEvent({
			type: "auto_retry_end",
			success: false,
			finalError: "provider returned 429",
		});
		if (!action || !("toast" in action)) throw new Error("expected a toast");
		pushActionToast(action.toast);
		const entry = listNotificationHistory()[0];
		expect(entry?.severity).toBe("error");
		expect(entry?.message).toContain("429");
		expect(entry?.source).toBe("session:retry");
	});

	test("a replacement from one source adds a second history row rather than hiding the first", () => {
		pushActionToast({ kind: "info", message: "Retrying…", dedupeKey: "session:retry" });
		pushActionToast({ kind: "error", message: "Retry failed", dedupeKey: "session:retry" });
		const history = listNotificationHistory();
		expect(history.length).toBe(2);
		expect(history[0]?.message).toBe("Retry failed");
		expect(history[1]?.message).toBe("Retrying…");
	});

	test("a live progress replacement keeps one unread history row", () => {
		pushActionToast({ kind: "info", message: "Retrying…", dedupeKey: "session:retry" });
		pushActionToast({ kind: "info", message: "Retrying again…", dedupeKey: "session:retry" });
		const history = listNotificationHistory();
		expect(history).toHaveLength(1);
		expect(history[0]?.message).toBe("Retrying again…");
		expect(history[0]?.replaced).toBe(true);
	});
});

describe("ids across a restart", () => {
	test("a stored history's ids are not handed out again", () => {
		// The defect: the toast counter started at 0 every launch while history
		// persists, so the first note of a new session took id 1 — an id the
		// stored history already owned — and the store refused it as a duplicate.
		// The note painted as a toast and never reached the bell, which is why the
		// two surfaces looked like two systems.
		const KEY = "musepi-notification-history";
		window.localStorage.setItem(
			KEY,
			JSON.stringify({
				version: 2,
				entries: [
					{ id: 7, kind: "info", message: "older", createdAt: Date.now(), read: false },
					{ id: 3, kind: "info", message: "oldest", createdAt: Date.now(), read: false },
				],
			}),
		);
		// A fresh module instance is what a relaunch is: the module state, the
		// counter included, is created again against the stored history.
		const load = (): typeof import("@musepi/client-core/src/lib/notification-history") & {
			nextNotificationHistoryId(): number;
		} =>
			// `require` bypasses the module cache only via the query suffix below.
			require(`@musepi/client-core/src/lib/notification-history?restart=${Math.random()}`);
		const revived = load();
		const id = revived.nextNotificationHistoryId();
		expect(id).toBeGreaterThan(7);
		revived.recordNotificationHistory({
			id,
			kind: "error",
			title: "After a restart",
			message: "should be kept",
			createdAt: Date.now(),
		} as never);
		expect(revived.listNotificationHistory().some(entry => entry.message === "should be kept")).toBe(true);
	});
});
