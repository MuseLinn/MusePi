import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { clearNotificationHistory, listNotificationHistory } from "@musepi/client-core/src/lib/notification-history";
import { sessionNoticeForEvent } from "../src/lib/session-notice";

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
});
