import { beforeEach, describe, expect, mock, test } from "bun:test";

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

mock.module("@capacitor/local-notifications", () => ({
	LocalNotifications: {
		schedule: async (options: { notifications: Array<Record<string, unknown>> }) => {
			scheduled.push(options);
		},
		checkPermissions: async () => ({ display: "granted" }),
		requestPermissions: async () => ({ display: "granted" }),
		addListener: async () => ({}),
	},
}));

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
const { dispatchNotification } = await import("./notify");
const { setNotificationLink } = await import("./capacitor");

async function flushDelivery(): Promise<void> {
	// deliverCapacitorNotification is fire-and-forget from the dispatcher's
	// point of view; let its awaits settle.
	for (let i = 0; i < 10; i++) await Promise.resolve();
	await Bun.sleep(0);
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
	});

	test("a question post schedules a native notification with the session deep link and bumps the badge", async () => {
		installCapacitorShell();
		dispatchNotification("question", { lastMessage: "approve the write?" }, { sessionId: "sess-42" });
		await flushDelivery();

		expect(scheduled).toHaveLength(1);
		const note = scheduled[0]?.notifications[0] as {
			id: number;
			title: string;
			body: string;
			extra?: { link?: string };
		};
		// Per-event native id (question), mirroring the desktop tag omp-question.
		expect(note.id).toBe(5);
		expect(note.body).toContain("approve the write?");
		expect(note.extra?.link).toBe("musepi://session/sess-42");
		expect(badgeSets).toEqual([{ count: 3 }]);
	});

	test("a session-less note falls back to the registered connect link", async () => {
		installCapacitorShell();
		setNotificationLink("musepi://connect?link=wss%3A%2F%2Fhost%2Froom");
		dispatchNotification("error", { lastMessage: "boom" });
		await flushDelivery();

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
		await flushDelivery();

		const ids = scheduled.map(call => (call.notifications[0] as { id: number }).id);
		// question, completion, question-again: the second question must
		// REPLACE the first (same id), and must not overwrite completion.
		expect(ids).toEqual([5, 2, 5]);
		expect(new Set(ids).size).toBe(2);
	});

	test("without a native shell there is no Capacitor scheduling", async () => {
		win.Capacitor = undefined;
		dispatchNotification("completion", { lastMessage: "done" }, { sessionId: "sess-1" });
		await flushDelivery();

		expect(scheduled).toHaveLength(0);
	});
});
