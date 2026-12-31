import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { dismissActionToast, getToasts } from "./action-toast";
import {
	clearNotificationHistory,
	listNotificationHistory,
	unreadNotificationHistoryCount,
} from "./notification-history";
import { dispatchNotification, notifyDedupeKey, resetNotifyRuntimeForTest, setViewedNotifySession } from "./notify";
import { setQuietHoursPref } from "./sfx";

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

const shown: Array<{ title: string; body: string; tag?: string; sessionId?: string }> = [];

function installWindow(focused: boolean): void {
	Object.defineProperty(globalThis, "document", {
		value: { hidden: false, hasFocus: () => focused, documentElement: { lang: "en" } },
		configurable: true,
	});
	Object.defineProperty(globalThis, "window", {
		value: {
			electronAPI: {
				showNotification: (
					title: string,
					body: string,
					options?: { silent?: boolean; tag?: string; sessionId?: string },
				) => {
					shown.push({ title, body, tag: options?.tag, sessionId: options?.sessionId });
					return Promise.resolve({ ok: true });
				},
			},
		},
		configurable: true,
	});
}

describe("notification noise reduction", () => {
	beforeEach(() => {
		storage.clear();
		storage.setItem("musepi-gui-notify", "1");
		storage.setItem("musepi-gui-notify-toast", "1");
		shown.length = 0;
		resetNotifyRuntimeForTest();
		clearNotificationHistory();
		for (const toast of [...getToasts()]) dismissActionToast(toast.id);
		installWindow(false);
	});
	afterEach(() => {
		resetNotifyRuntimeForTest();
		setQuietHoursPref(null);
		clearNotificationHistory();
		for (const toast of [...getToasts()]) dismissActionToast(toast.id);
	});

	test("session-scoped completion keys keep two sessions from replacing each other", () => {
		dispatchNotification("completion", { lastMessage: "a" }, { sessionId: "sess-a" });
		dispatchNotification("completion", { lastMessage: "b" }, { sessionId: "sess-b" });
		expect(
			getToasts()
				.map(toast => toast.dedupeKey)
				.sort(),
		).toEqual([notifyDedupeKey("completion", "sess-a"), notifyDedupeKey("completion", "sess-b")]);
	});

	test("watching the session that finished records a read row and skips the live card", () => {
		installWindow(true);
		setViewedNotifySession("sess-view");
		dispatchNotification("completion", { lastMessage: "done" }, { sessionId: "sess-view" });
		expect(getToasts()).toHaveLength(0);
		expect(shown).toHaveLength(0);
		const row = listNotificationHistory()[0];
		expect(row?.sessionId).toBe("sess-view");
		expect(row?.read).toBe(true);
		expect(unreadNotificationHistoryCount()).toBe(0);
	});

	test("a background session still toasts while another session is on screen", () => {
		installWindow(true);
		storage.setItem("musepi-gui-notify-focused", "1");
		setViewedNotifySession("sess-view");
		dispatchNotification("completion", { lastMessage: "other" }, { sessionId: "sess-other" });
		expect(getToasts().some(toast => toast.sessionId === "sess-other")).toBe(true);
	});

	test("quiet hours keep the in-app toast and skip the OS banner", () => {
		setQuietHoursPref({ from: "00:00", to: "23:59" });
		dispatchNotification("completion", { lastMessage: "done" }, { sessionId: "sess-q" });
		expect(getToasts().some(toast => toast.sessionId === "sess-q")).toBe(true);
		expect(shown).toHaveLength(0);
	});

	test("an unfocused completion carries a session tag the OS can replace", async () => {
		dispatchNotification("completion", { lastMessage: "done" }, { sessionId: "sess-os" });
		await Bun.sleep(10);
		expect(shown).toHaveLength(1);
		expect(shown[0]?.tag).toBe("omp-completion-sess-os");
		expect(shown[0]?.sessionId).toBe("sess-os");
	});
});
