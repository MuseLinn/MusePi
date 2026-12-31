import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core/src/i18n";
import { dismissActionToast, getToasts } from "@musepi/client-core/src/lib/action-toast";
import { sessionNoticeForEvent } from "@musepi/client-core/src/lib/session-notice";

afterEach(() => {
	for (const toast of getToasts()) dismissActionToast(toast.id);
});

describe("sessionNoticeForEvent", () => {
	it("maps a daemon notice and keeps its source as the dedupe key", () => {
		expect(
			sessionNoticeForEvent({ type: "notice", level: "warning", message: "daemon says", source: "update" }),
		).toEqual({
			toast: { kind: "warning", message: "daemon says", dedupeKey: "session:notice:update" },
		});
	});

	it("defaults a source-less notice to the daemon source", () => {
		expect(sessionNoticeForEvent({ type: "notice", level: "info", message: "x" })).toEqual({
			toast: { kind: "info", message: "x", dedupeKey: "session:notice:daemon" },
		});
	});

	it("reports a retry attempt as an info toast", () => {
		expect(
			sessionNoticeForEvent({ type: "auto_retry_start", attempt: 2, maxAttempts: 3, errorMessage: "429" }),
		).toEqual({
			toast: {
				kind: "info",
				message: t("sessions.retryWithAttemptWithMaxWithReason", { attempt: "2", max: "3", reason: "429" }),
				dedupeKey: "session:retry",
			},
		});
	});

	it("clears the retry toast when the retry succeeds", () => {
		expect(sessionNoticeForEvent({ type: "auto_retry_end", success: true })).toEqual({ dismiss: "session:retry" });
	});

	it("turns a failed retry into a persistent error", () => {
		expect(sessionNoticeForEvent({ type: "auto_retry_end", success: false, finalError: "boom" })).toEqual({
			toast: { kind: "error", message: "boom", dedupeKey: "session:retry" },
		});
	});

	it("scopes retry and compaction keys to the session that raised them", () => {
		expect(
			sessionNoticeForEvent({ type: "auto_retry_start", attempt: 1, maxAttempts: 2, errorMessage: "429" }, "sess-a"),
		).toEqual({
			toast: {
				kind: "info",
				message: t("sessions.retryWithAttemptWithMaxWithReason", { attempt: "1", max: "2", reason: "429" }),
				dedupeKey: "session:retry:sess-a",
				sessionId: "sess-a",
			},
		});
		expect(sessionNoticeForEvent({ type: "auto_retry_end", success: true }, "sess-a")).toEqual({
			dismiss: "session:retry:sess-a",
		});
		expect(sessionNoticeForEvent({ type: "auto_compaction_start", reason: "threshold" }, "sess-b")).toEqual({
			toast: {
				kind: "info",
				message: t("sessions.compactingContextWithReason", { reason: "threshold" }),
				dedupeKey: "session:compaction:sess-b",
				sessionId: "sess-b",
			},
		});
	});

	it("reports compaction start, skip, abort, failure, and success", () => {
		expect(sessionNoticeForEvent({ type: "auto_compaction_start", reason: "threshold" })).toEqual({
			toast: {
				kind: "info",
				message: t("sessions.compactingContextWithReason", { reason: "threshold" }),
				dedupeKey: "session:compaction",
			},
		});
		expect(sessionNoticeForEvent({ type: "auto_compaction_end", aborted: false, skipped: true })).toEqual({
			dismiss: "session:compaction",
		});
		expect(sessionNoticeForEvent({ type: "auto_compaction_end", aborted: true })).toEqual({
			toast: { kind: "info", message: t("sessions.compactionAborted"), dedupeKey: "session:compaction" },
		});
		expect(sessionNoticeForEvent({ type: "auto_compaction_end", aborted: false, errorMessage: "nope" })).toEqual({
			toast: {
				kind: "error",
				message: t("sessions.compactionFailedWithReason", { reason: "nope" }),
				dedupeKey: "session:compaction",
			},
		});
		expect(sessionNoticeForEvent({ type: "auto_compaction_end", aborted: false })).toEqual({
			toast: { kind: "info", message: t("sessions.contextCompacted"), dedupeKey: "session:compaction" },
		});
	});
});

describe("rich notices", () => {
	it("title, details and a producer key travel onto the toast", () => {
		const action = sessionNoticeForEvent({
			type: "notice",
			level: "error",
			title: "Nightly build failed",
			message: "3 tests failed",
			details: "at foo.test.ts:12",
			key: "build",
		});
		if (!action || !("toast" in action)) throw new Error("expected a toast");
		expect(action.toast.title).toBe("Nightly build failed");
		expect(action.toast.details).toBe("at foo.test.ts:12");
		// A producer key is what `notice_dismiss` retracts, so it becomes the
		// dedupe identity.
		expect(action.toast.dedupeKey).toBe("notice:build");
	});

	it("a notice without a key keeps the source-derived identity", () => {
		const action = sessionNoticeForEvent({
			type: "notice",
			level: "info",
			message: "Collab focus moved",
			source: "collab",
		});
		if (!action || !("toast" in action)) throw new Error("expected a toast");
		expect(action.toast.title).toBeUndefined();
		expect(action.toast.dedupeKey).toBe("session:notice:collab");
	});

	it("a dismiss names the same identity its publish used", () => {
		const action = sessionNoticeForEvent({ type: "notice_dismiss", key: "build" });
		expect(action).toEqual({ dismiss: "notice:build" });
	});
});
