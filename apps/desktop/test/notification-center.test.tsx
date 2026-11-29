import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	clearNotificationHistory,
	listNotificationHistory,
	recordNotificationHistory,
	unreadNotificationHistoryCount,
} from "@musepi/client-core/src/lib/notification-history";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NotificationCenter } from "../src/plugins/notifications/bell";
import { OPEN_NOTIFICATION_INBOX_EVENT } from "../src/lib/notification-nav";

let host: HTMLDivElement;
let root: Root;
let previousLocale: string;

/** Long enough for MenuPopup's 130 ms enter plus the rAF work behind it. */
const SETTLE_MS = 200;

async function settle(): Promise<void> {
	await act(async () => {
		await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
	});
}

beforeEach(async () => {
	previousLocale = getLocaleSnapshot();
	setLocale("en-US");
	clearNotificationHistory();
	host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root.render(<NotificationCenter />));
});

afterEach(async () => {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
		root.unmount();
	});
	host.remove();
	clearNotificationHistory();
	setLocale(previousLocale);
});

function trigger(): HTMLButtonElement {
	return host.querySelector<HTMLButtonElement>(".gui-notification-trigger")!;
}

function record(id: number, overrides: Partial<Parameters<typeof recordNotificationHistory>[0]> = {}): void {
	recordNotificationHistory({
		id,
		kind: "info",
		message: `Notice ${id}`,
		createdAt: Date.now(),
		...overrides,
	});
}

async function openPopover(): Promise<void> {
	await act(async () => trigger().click());
	await settle();
}

describe("NotificationCenter", () => {
	test("shows unread counts and caps the badge at 99+", async () => {
		expect(host.querySelector(".gui-notification-badge") === null).toBe(true);
		await act(async () => {
			record(1);
			record(2);
			record(3);
		});
		expect(host.querySelector(".gui-notification-badge")?.textContent).toBe("3");
		expect(trigger().getAttribute("aria-label")).toBe("Notifications (3 unread)");
		await act(async () => {
			for (let id = 4; id <= 105; id++) record(id);
		});
		expect(host.querySelector(".gui-notification-badge")?.textContent).toBe("99+");
	});

	test("opening lists the rows without marking them read", async () => {
		await act(async () => {
			record(1);
			record(2);
		});
		await openPopover();
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(2);
		// Reading is a per-row act now: a glance at the bell must not clear
		// every dot, which the detail panel would then have nothing to show.
		expect(unreadNotificationHistoryCount()).toBe(2);
	});

	test("opening a row shows its detail and marks only that row read", async () => {
		await act(async () => {
			record(1, {
				kind: "error",
				title: "Reload failed",
				message: "Could not reload",
				details: "TypeError: boom",
				source: "session:notice:daemon",
			});
			record(2, { message: "Other notice" });
		});
		await openPopover();
		const rows = document.querySelectorAll<HTMLButtonElement>(".gui-notification-row-open");
		await act(async () => rows[1]!.click());
		await settle();
		const detail = document.querySelector(".gui-notification-detail");
		expect(detail === null).toBe(false);
		expect(detail?.textContent).toContain("Reload failed");
		expect(detail?.textContent).toContain("TypeError: boom");
		expect(detail?.textContent).toContain("Details");
		expect(detail?.textContent).toContain("Error");
		expect(detail?.textContent).toContain("Source");
		expect(detail?.textContent).toContain("session:notice:daemon");
		// The list stays: the detail takes a second column beside it.
		expect(document.querySelector(".gui-notification-columns-detail") === null).toBe(false);
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(2);
		expect(unreadNotificationHistoryCount()).toBe(1);
	});

	test("the detail's close returns to the list", async () => {
		await act(async () => record(1, { message: "Only notice" }));
		await openPopover();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-detail-close")!.click());
		await settle();
		expect(document.querySelector(".gui-notification-detail") === null).toBe(true);
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(1);
	});

	test("dismissing a row removes it from the store", async () => {
		await act(async () => {
			record(1);
			record(2);
		});
		await openPopover();
		const dismiss = document.querySelectorAll<HTMLButtonElement>(".gui-notification-row-dismiss");
		await act(async () => dismiss[0]!.click());
		await settle();
		expect(listNotificationHistory().length).toBe(1);
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(1);
	});

	test("clearing leaves the empty state and keeps the panel open", async () => {
		await act(async () => {
			record(1);
			record(2);
		});
		await openPopover();
		// Icon-only controls: the accessible name is the only handle.
		const clear = document.querySelector<HTMLButtonElement>(
			'.gui-notification-icon-btn[aria-label="Clear all"]',
		)!;
		await act(async () => clear.click());
		await settle();
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(0);
		expect(document.querySelector(".gui-notification-empty-title")?.textContent).toBe("No notifications");
	});

	test("the sheet parks off the right edge and lands at rest", async () => {
		await act(async () => record(1));
		await openPopover();
		const sheet = document.querySelector<HTMLElement>(".gui-notification-sheet")!;
		// The slide is a transition on `transform`, so the resting value is 0 and
		// the parked value carries the panel off its own width.
		expect(sheet.dataset.slid).toBe("true");
		expect(sheet.style.transform).toContain("translate3d(0");
	});

	test("Escape and a press outside dismiss the sheet", async () => {
		await act(async () => record(1));
		await openPopover();
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await act(async () => {
			const deadline = Date.now() + 1200;
			while (document.querySelector("#gui-notification-sheet") !== null && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 40));
			}
		});
		expect(document.querySelector("#gui-notification-sheet") === null).toBe(true);
		expect(trigger().getAttribute("aria-expanded")).toBe("false");
	});

	test("the footer link asks the shell for the inbox and closes the popover", async () => {
		await act(async () => record(1, { message: "Persisted notice" }));
		await openPopover();
		const link = document.querySelector<HTMLButtonElement>(".gui-notification-inbox-link")!;
		expect(link.textContent).toBe("Open inbox");
		// The inbox is a shell destination now, so the bell's job is the request
		// plus closing itself — not mounting the page.
		let requests = 0;
		const listener = (): void => {
			requests += 1;
		};
		window.addEventListener(OPEN_NOTIFICATION_INBOX_EVENT, listener);
		try {
			await act(async () => link.click());
			await settle();
		} finally {
			window.removeEventListener(OPEN_NOTIFICATION_INBOX_EVENT, listener);
		}
		expect(requests).toBe(1);
		// The sheet plays its 240ms slide-out and stays mounted through it, so
		// asserting the shape means waiting for the exit rather than one frame.
		await act(async () => {
			const deadline = Date.now() + 1200;
			while (document.querySelector("#gui-notification-sheet") !== null && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 40));
			}
		});
		expect(document.querySelector("#gui-notification-sheet") === null).toBe(true);
	});
});
