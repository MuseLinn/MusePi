import { beforeEach, describe, expect, test } from "bun:test";

/**
 * System-notification delivery on the Capacitor shell.
 *
 * The desktop path (Electron bridge / Web Notification) does not exist in
 * an Android WebView, so before this branch every dispatcher note
 * (approval-needed, error, completion, cron) silently vanished on mobile
 * even though the permission prompt and the tap router were already wired.
 * These cases pin the routing: native shell → LocalNotifications.schedule
 * under a per-event stable id (same source replaces, different sources
 * coexist — the desktop `tag: omp-<event>` semantics) + badge increment;
 * focused window → gated out entirely.
 *
 * The plugin surface is stubbed through the Capacitor Plugins registry —
 * the same injection face badgeBridge() in capacitor.ts reads — never via
 * module mocking (check-no-module-mocking: mock.module rewrites the shared
 * registry and leaks into later files). A namespace spyOn cannot intercept
 * the registerPlugin proxy the shell resolves, so the dispatcher reads the
 * registry entry first and the test owns that entry.
 */

class MemoryStorage {
	#map = new Map<string, string>();
	getItem(key: string): string | null {
		return this.#map.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		this.#map.set(key, value);
	}
	removeItem(key: string): void {
		this.#map.delete(key);
	}
	clear(): void {
		this.#map.clear();
	}
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

const scheduled: Array<{ notifications: Array<Record<string, unknown>> }> = [];
const badgeSets: Array<{ count: number }> = [];

type WindowStub = {
	Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, unknown> };
	Notification?: unknown;
	electronAPI?: unknown;
};

const win: WindowStub = {};
Object.defineProperty(globalThis, "window", { value: win, configurable: true });

function installCapacitorShell(): void {
	win.Capacitor = {
		isNativePlatform: () => true,
		Plugins: {
			LocalNotifications: {
				schedule: async (options: { notifications: Array<Record<string, unknown>> }) => {
					scheduled.push(options);
				},
			},
			Badge: {
				get: async () => ({ count: 2 }),
				set: async (options: { count: number }) => {
					badgeSets.push(options);
				},
				clear: async () => {},
			},
		},
	};
}

// Imported after the globals + plugin mock exist: the module graph reads
// window/localStorage at call time, but evaluating it first keeps ordering
// obvious (same pattern as secure-store.test.ts).
const { dispatchNotification, nativeNotificationId, resetNotifyRuntimeForTest } = await import("./notify");
const { setNotificationLink } = await import("./capacitor");

async function flushDelivery(expectedMinimum = 0): Promise<void> {
	// deliverCapacitorNotification is fire-and-forget from the dispatcher's
	// point of view and its first call pays the plugin module import, so
	// poll until the expected schedules land instead of sleeping a guessed
	// duration (a late landing would otherwise bleed into the next case).
	for (let i = 0; i < 200 && scheduled.length < expectedMinimum; i++) {
		await Bun.sleep(5);
	}
	// Zero-expectation cases still need a settle window so a wrongly
	// scheduled note has time to land before the length assertion.
	await Bun.sleep(expectedMinimum === 0 ? 25 : 0);
}

describe("notify dispatch on a Capacitor shell", () => {
	beforeEach(() => {
		storage.clear();
		// Keep the in-app toast out of these cases: delivery is what is pinned.
		storage.setItem("musepi-gui-notify-toast", "0");
		scheduled.length = 0;
		badgeSets.length = 0;
		win.Capacitor = undefined;
		win.Notification = undefined;
		delete (globalThis as unknown as { document?: unknown }).document;
		resetNotifyRuntimeForTest();
	});

	test("a question post schedules a native notification with the session deep link and bumps the badge", async () => {
		installCapacitorShell();
		dispatchNotification("question", { lastMessage: "approve the write?" }, { sessionId: "sess-42" });
		await flushDelivery(1);

		expect(scheduled).toHaveLength(1);
		const note = scheduled[0]?.notifications[0] as {
			id: number;
			title: string;
			body: string;
			extra?: { link?: string };
		};
		expect(note.id).toBe(nativeNotificationId("question", "sess-42"));
		expect(note.body).toContain("approve the write?");
		expect(note.extra?.link).toBe("musepi://session/sess-42");
		expect(badgeSets).toEqual([{ count: 3 }]);
	});

	test("a session-less note falls back to the registered connect link", async () => {
		installCapacitorShell();
		setNotificationLink("musepi://connect?link=wss%3A%2F%2Fhost%2Froom");
		dispatchNotification("error", { lastMessage: "boom" });
		await flushDelivery(1);

		expect(scheduled).toHaveLength(1);
		const note = scheduled[0]?.notifications[0] as { extra?: { link?: string } };
		expect(note.extra?.link).toBe("musepi://connect?link=wss%3A%2F%2Fhost%2Froom");
		setNotificationLink(null);
	});

	test("a focused window still gates the system note out", async () => {
		installCapacitorShell();
		Object.defineProperty(globalThis, "document", {
			value: { hidden: false, hasFocus: () => true, documentElement: { lang: "en" } },
			configurable: true,
		});
		dispatchNotification("completion", { lastMessage: "done" }, { sessionId: "sess-1" });
		await flushDelivery();

		expect(scheduled).toHaveLength(0);
		expect(badgeSets).toHaveLength(0);
	});

	test("different events coexist under different ids; the same event reuses its id", async () => {
		installCapacitorShell();
		dispatchNotification("question", { lastMessage: "approve?" }, { sessionId: "sess-1" });
		dispatchNotification("completion", { lastMessage: "done" }, { sessionId: "sess-2" });
		dispatchNotification("question", { lastMessage: "approve the retry?" }, { sessionId: "sess-1" });
		await flushDelivery(3);

		const ids = scheduled.map(call => (call.notifications[0] as { id: number }).id);
		const questionId = nativeNotificationId("question", "sess-1");
		const completionId = nativeNotificationId("completion", "sess-2");
		// question, completion, question-again: the second question must
		// REPLACE the first (same id), and must not overwrite completion.
		expect(ids).toEqual([questionId, completionId, questionId]);
		expect(new Set(ids).size).toBe(2);
	});

	test("the same session event replaces its card without bumping the badge again", async () => {
		installCapacitorShell();
		dispatchNotification("question", { lastMessage: "approve?" }, { sessionId: "sess-1" });
		await flushDelivery(1);
		dispatchNotification("question", { lastMessage: "approve the retry?" }, { sessionId: "sess-1" });
		await flushDelivery(2);
		expect(scheduled).toHaveLength(2);
		expect(badgeSets).toEqual([{ count: 3 }]);
	});

	test("two sessions posting the same event keep distinct native ids", async () => {
		installCapacitorShell();
		dispatchNotification("completion", { lastMessage: "a" }, { sessionId: "sess-a" });
		dispatchNotification("completion", { lastMessage: "b" }, { sessionId: "sess-b" });
		await flushDelivery(2);
		const ids = scheduled.map(call => (call.notifications[0] as { id: number }).id);
		expect(ids[0]).toBe(nativeNotificationId("completion", "sess-a"));
		expect(ids[1]).toBe(nativeNotificationId("completion", "sess-b"));
		expect(ids[0]).not.toBe(ids[1]);
	});

	test("without a native shell there is no Capacitor scheduling", async () => {
		win.Capacitor = undefined;
		dispatchNotification("completion", { lastMessage: "done" }, { sessionId: "sess-1" });
		await flushDelivery();

		expect(scheduled).toHaveLength(0);
	});
});
