import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	clearNotificationHistory,
	listNotificationHistory,
	markNotificationHistoryUnread,
	recordNotificationHistory,
	unreadNotificationHistoryCount,
} from "@musepi/client-core/src/lib/notification-history";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NotificationInbox } from "../src/components/notifications/NotificationInbox";

let host: HTMLDivElement;
let root: Root;
let previousLocale: string;

const SETTLE_MS = 160;

async function settle(): Promise<void> {
	await act(async () => {
		await new Promise<void>(resolve =>
			requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
		);
		await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
	});
}

async function render(): Promise<void> {
	await act(async () => root.render(<NotificationInbox onBack={() => {}} />));
	await settle();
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

function statLabels(): string[] {
	return Array.from(document.querySelectorAll(".gui-notification-stat-label")).map(node => node.textContent ?? "");
}

function statValues(): string[] {
	return Array.from(document.querySelectorAll(".gui-notification-stat-value")).map(node => node.textContent ?? "");
}

/**
 * Type into the controlled search field the way this suite does elsewhere:
 * React's own `onChange` is called with the element after its DOM value moves,
 * because a synthetic `input` event does not reach the controlled handler here.
 */
async function typeSearch(value: string): Promise<void> {
	const input = document.querySelector<HTMLInputElement>(".gui-notification-search input")!;
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	const props = (input as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[
		propsKey!
	];
	if (!props?.onChange) throw new Error("search input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
	await act(async () => props.onChange!({ target: input }));
	await settle();
}

beforeEach(async () => {
	previousLocale = getLocaleSnapshot();
	setLocale("en-US");
	clearNotificationHistory();
	host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => {
		root.unmount();
	});
	host.remove();
	clearNotificationHistory();
	setLocale(previousLocale);
});

describe("NotificationInbox", () => {
	test("summarises the history without marking anything read", async () => {
		await act(async () => {
			record(1, { kind: "error", message: "Broken" });
			record(2, { kind: "warning", message: "Careful" });
			record(3, { kind: "info", message: "FYI" });
		});
		await render();
		// A page is visited; reading is per row, as in the bell.
		expect(unreadNotificationHistoryCount()).toBe(3);
		expect(statLabels()).toEqual(["Total", "Unread", "Error", "Warning", "Info"]);
		expect(statValues()).toEqual(["3", "3", "1", "1", "1"]);
	});

	test("searches title, message and details", async () => {
		await act(async () => {
			record(1, { message: "Compaction failed", details: "context window exceeded" });
			record(2, { message: "Retry succeeded" });
		});
		await render();
		await typeSearch("context window");
		const rows = document.querySelectorAll(".gui-notification-row-open");
		expect(rows.length).toBe(1);
		expect(rows[0]?.textContent).toContain("Compaction failed");
	});

	test("an empty search result says so, distinctly from an empty inbox", async () => {
		await act(async () => record(1, { message: "Something" }));
		await render();
		await typeSearch("nothing matches this");
		expect(document.querySelector(".gui-notification-empty-title")?.textContent).toBe(
			"No matching notifications",
		);
	});

	test("groups rows by day", async () => {
		const now = Date.now();
		await act(async () => {
			record(1, { message: "Today", createdAt: now - 60_000 });
			record(2, { message: "Yesterday", createdAt: now - 86_400_000 });
			record(3, { message: "Long ago", createdAt: now - 40 * 86_400_000 });
		});
		await render();
		const labels = Array.from(document.querySelectorAll(".gui-notification-group-label")).map(
			node => node.textContent,
		);
		expect(labels).toEqual(["Today", "Yesterday", "Earlier"]);
	});

	test("opens a detail beside the list and toggles its read state", async () => {
		await act(async () => record(1, { message: "Readable", details: "Some context" }));
		await render();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		const detail = document.querySelector(".gui-notification-detail")!;
		expect(detail.textContent).toContain("Readable");
		expect(detail.textContent).toContain("Some context");
		expect(unreadNotificationHistoryCount()).toBe(0);
		// The master/detail split stays: the list is still beside the detail.
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(1);
		const toggle = document.querySelector<HTMLButtonElement>(".gui-notification-detail-toggle")!;
		await act(async () => toggle.click());
		await settle();
		expect(unreadNotificationHistoryCount()).toBe(1);
		expect(document.querySelector(".gui-notification-detail-toggle")?.textContent).toBe("Mark as read");
	});

	test("deleting from the detail closes it and drops the entry", async () => {
		await act(async () => {
			record(1, { message: "First" });
			record(2, { message: "Second" });
		});
		await render();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-detail-delete")!.click());
		await settle();
		expect(document.querySelector(".gui-notification-detail") === null).toBe(true);
		expect(listNotificationHistory().length).toBe(1);
	});

	test("an unread row keeps its dot after a manual unread", async () => {
		await act(async () => record(1, { message: "Once read" }));
		await render();
		// Nothing is read yet, so the dot is already there.
		expect(document.querySelector(".gui-notification-unread-dot") === null).toBe(false);
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		expect(document.querySelector(".gui-notification-unread-dot") === null).toBe(true);
		await act(async () => markNotificationHistoryUnread(1));
		await settle();
		expect(document.querySelector(".gui-notification-unread-dot") === null).toBe(false);
	});

	test("the empty inbox explains what it is for and offers the select hint", async () => {
		await render();
		expect(document.querySelector(".gui-notification-empty-title")?.textContent).toBe("No notifications");
		expect(document.querySelector(".gui-notification-empty-hint")?.textContent).toContain("stay readable");
	});

	test("mark-all-read clears every dot from the page", async () => {
		await act(async () => {
			record(1);
			record(2);
		});
		await render();
		const markAll = Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-notification-clear")).find(button =>
			button.textContent?.includes("Mark all as read"),
		)!;
		await act(async () => markAll.click());
		await settle();
		expect(unreadNotificationHistoryCount()).toBe(0);
		expect(document.querySelectorAll(".gui-notification-unread-dot").length).toBe(0);
	});
});
