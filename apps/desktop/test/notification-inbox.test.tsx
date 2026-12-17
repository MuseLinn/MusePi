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
import { OPEN_NOTIFICATION_SESSION_EVENT } from "@musepi/client-core/src/lib/notification-nav";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { INSERT_TEXT_EVENT } from "../src/lib/composer-prefill";
import NotificationInbox from "../src/plugins/notification-center/page";

let host: HTMLDivElement;
let root: Root;
let previousLocale: string;

const SETTLE_MS = 160;

async function settle(): Promise<void> {
	await act(async () => {
		await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
	});
}

async function render(
	rpc?: {
		request(method: string, params: unknown): Promise<unknown>;
		addEventListener?: unknown;
	},
	onBack: () => void = () => {},
): Promise<void> {
	await act(async () => root.render(<NotificationInbox onBack={onBack} rpc={rpc as never} />));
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
	const props = (input as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[propsKey!];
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
		// The summary counts by ORIGIN, not severity: "what has been talking to
		// me" is the question a reader has looking at a long history.
		expect(statLabels()).toEqual(["Total", "Unread", "Session"]);
		expect(statValues()).toEqual(["3", "3", "3"]);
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
		expect(document.querySelector(".gui-notification-empty-title")?.textContent).toBe("No matching notifications");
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
		// The delete dusts the row first; removal (and the detail closing on
		// the missing entry) lands when the dust resolves.
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 500));
		});
		expect(document.querySelector(".gui-notification-detail") === null).toBe(true);
		expect(listNotificationHistory().length).toBe(1);
	});

	test("sender chips appear only when notes carry a sender, and filter by it", async () => {
		await act(async () => {
			record(1, { message: "From the bot", meta: { member: "bot-1", memberLabel: "砥柱" } });
			record(2, { message: "From the app" });
		});
		await render();
		const chip = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-filter-chip[data-member]")].find(
			node => node.textContent?.includes("砥柱"),
		);
		expect(chip === undefined).toBe(false);
		await act(async () => chip!.click());
		await settle();
		const rows = [...document.querySelectorAll(".gui-notification-row-open")];
		expect(rows).toHaveLength(1);
		expect(rows[0]?.textContent).toContain("From the bot");
	});

	test("a renamed sender updates old notes' row label and filter chip from the live roster", async () => {
		let name = "旧名字";
		const listeners: Array<(event: { payload?: { type?: string } }) => void> = [];
		const rpc = {
			request: async (method: string) =>
				method === "bot.list" ? [{ id: "bot-1", name, avatar: "orbs", color: "#4f7cff" }] : {},
			addEventListener: (listener: (event: { payload?: { type?: string } }) => void) => {
				listeners.push(listener);
				return () => {
					const index = listeners.indexOf(listener);
					if (index >= 0) listeners.splice(index, 1);
				};
			},
		};
		await act(async () => {
			record(1, { message: "From the bot", meta: { member: "bot-1", memberLabel: "旧名字" } });
		});
		await render(rpc);
		const chip = (): HTMLButtonElement | undefined =>
			[...document.querySelectorAll<HTMLButtonElement>(".gui-notification-filter-chip[data-member]")].find(
				node => node.dataset.member === "bot-1",
			);
		expect(chip()?.textContent).toContain("旧名字");
		expect(document.querySelector(".gui-notification-sender-label")?.textContent).toBe("旧名字");

		// Rename in the roster, then let the surface hear the same bots.changed
		// broadcast the bot lane sends: old notes regroup under the current name.
		name = "新名字";
		await act(async () => {
			for (const listener of [...listeners]) listener({ payload: { type: "bots.changed" } });
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		await settle();
		expect(chip()?.textContent).toContain("新名字");
		expect(chip()?.textContent).not.toContain("旧名字");
		const row = document.querySelector(".gui-notification-row-open")!;
		expect(row.querySelector(".gui-notification-sender-label")?.textContent).toBe("新名字");
		expect(row.textContent).not.toContain("旧名字");

		// The chip still filters by the stable member id, not by its old label.
		await act(async () => chip()!.click());
		await settle();
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(1);
	});

	test("the waiting tab isolates live approvals from settled history", async () => {
		// ds-bot's inbox splits "waiting for you" (live, derived) from the rest.
		// Here the waits ARE rows — an approval note is live exactly while its
		// entry stands — so the tab is a filter over them, with the count.
		await act(async () => {
			record(1, {
				message: "bash",
				kind: "warning",
				source: "approval:sess-1:r1",
				sessionId: "sess-1",
				meta: { approvalRequestId: "r1", approvalTool: "bash" },
			});
			record(2, { message: "Settled news" });
		});
		await render();
		const tab = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-tab")].find(node =>
			node.textContent?.includes("Waiting for you"),
		);
		expect(tab === undefined).toBe(false);
		expect(tab?.textContent).toContain("1");
		await act(async () => tab!.click());
		await settle();
		const rows = [...document.querySelectorAll(".gui-notification-row-open")];
		expect(rows).toHaveLength(1);
		expect(rows[0]?.textContent).toContain("bash");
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

	test("filters the list by kind, and All restores it", async () => {
		await act(async () => {
			record(1, { kind: "error", message: "Boom" });
			record(2, { kind: "info", message: "Note" });
			record(3, { kind: "info", message: "Other" });
		});
		await render();
		const chip = (label: string): HTMLButtonElement =>
			Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-notification-filter-chip")).find(
				node => node.textContent === label,
			)!;
		// One chip per ORIGIN present, plus "All", which starts pressed. The three
		// notes below come from one origin (a session) and differ only in
		// severity, so there is one chip besides All.
		expect(document.querySelectorAll(".gui-notification-filter-chip").length).toBe(2);
		expect(chip("All").getAttribute("aria-pressed")).toBe("true");
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(3);
		await act(async () => chip("Session").click());
		await settle();
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(3);
		expect(chip("Session").getAttribute("aria-pressed")).toBe("true");
		// Pressing the active chip again releases it, so a filter is never a trap.
		await act(async () => chip("Session").click());
		await settle();
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(3);
	});

	test("clears every note from the toolbar", async () => {
		await act(async () => {
			record(1);
			record(2);
		});
		await render();
		const clearAll = Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-notification-clear")).find(
			button => button.textContent?.includes("Clear all"),
		)!;
		await act(async () => clearAll.click());
		await settle();
		expect(listNotificationHistory().length).toBe(0);
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(0);
	});

	test("the detail offers a jump to the conversation that raised the note", async () => {
		await act(async () => {
			record(1, { kind: "error", message: "boom", sessionId: "session-abc" } as never);
		});
		await render();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		const jump = document.querySelector<HTMLButtonElement>(".gui-notification-detail-jump");
		expect(jump !== null).toBe(true);
		const opened: string[] = [];
		const listener = (event: Event): void => {
			const id = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
			if (id) opened.push(id);
		};
		window.addEventListener(OPEN_NOTIFICATION_SESSION_EVENT, listener);
		try {
			await act(async () => jump!.click());
			await settle();
		} finally {
			window.removeEventListener(OPEN_NOTIFICATION_SESSION_EVENT, listener);
		}
		expect(opened).toEqual(["session-abc"]);
	});

	test("no jump is offered when the note names no conversation", async () => {
		await act(async () => record(1, { kind: "info", message: "FYI" }));
		await render();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		// A button that lands on whichever chat happens to be open looks like it
		// worked; absent is the honest state.
		expect(document.querySelector(".gui-notification-detail-jump") === null).toBe(true);
	});

	test("the detail's hand-off asks the shell for the chat and stages the prompt", async () => {
		let backs = 0;
		await act(async () => {
			record(1, { kind: "error", title: "Reload failed", message: "Could not reload", details: "TypeError: boom" });
		});
		await render(undefined, () => backs++);
		// Inbox is a first-class destination: its header carries no back button,
		// while post-action hand-off still asks the shell to show the chat.
		expect(document.querySelector(".gui-workspace-header-back") === null).toBe(true);
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		const delivered: string[] = [];
		const onInsert = (event: Event): void => {
			const text = (event as CustomEvent<{ text?: string }>).detail?.text;
			if (text) delivered.push(text);
		};
		window.addEventListener(INSERT_TEXT_EVENT, onInsert);
		const host = document.createElement("div");
		host.className = "gui-composer-editor gui-composer-editor--welcome";
		document.body.appendChild(host);
		try {
			const fix = document.querySelector<HTMLButtonElement>(".gui-notification-detail-fix")!;
			await act(async () => fix.click());
			await settle();
		} finally {
			window.removeEventListener(INSERT_TEXT_EVENT, onInsert);
			host.remove();
		}
		expect(backs).toBe(1);
		expect(delivered).toHaveLength(1);
		expect(delivered[0]).toContain("Reload failed");
	});
});

describe("a scheduled run in the inbox", () => {
	test("is counted and shown under the scheduled-task origin", async () => {
		// The complaint this pins: a routine's result used to arrive as an "app"
		// completion, so the inbox had no origin for it and the row read as a
		// generic notice rather than "the morning check said this".
		await act(async () => {
			record(1, {
				kind: "success",
				title: "Morning queue check",
				message: "queue is empty",
				origin: "cron",
				group: "cron:task-1",
			});
		});
		await render();
		expect(statLabels()).toContain("Routine");
		const rows = document.querySelectorAll(".gui-notification-row-open");
		expect(rows[0]?.textContent).toContain("Morning queue check");
		expect(rows[0]?.textContent).toContain("queue is empty");
	});
});

describe("a scheduled run's detail", () => {
	test("offers the task center on the routine it came from", async () => {
		// The note names a task, not just a conversation: the schedule, its next
		// run and its history live in the task center, and one occurrence's
		// conversation is not the whole of it.
		await act(async () => {
			record(1, {
				kind: "success",
				title: "Morning queue check",
				message: "queue is empty",
				origin: "cron",
				meta: { taskId: "task-1" },
			});
		});
		await render();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-notification-detail-jump"));
		const openTask = buttons.find(node => node.textContent?.includes("Task Center"));
		expect(openTask !== undefined).toBe(true);
		const opened: string[] = [];
		const listener = (event: Event): void => {
			const id = (event as CustomEvent<{ id?: string }>).detail?.id;
			if (id) opened.push(id);
		};
		window.addEventListener("musepi-open-scheduled-task", listener);
		try {
			await act(async () => openTask!.click());
			await settle();
		} finally {
			window.removeEventListener("musepi-open-scheduled-task", listener);
		}
		expect(opened).toEqual(["task-1"]);
	});

	test("offers no task button for a note that names none", async () => {
		await act(async () => record(1, { kind: "error", message: "boom" }));
		await render();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-notification-detail-jump"));
		expect(buttons.some(node => node.textContent?.includes("Task Center"))).toBe(false);
	});
});

describe("a long body", () => {
	test("is excerpted in the row and whole in the detail", async () => {
		// A routine's answer can be a whole report. The row is a line, so it shows
		// an excerpt; the detail is where the rest is read, and it must not be the
		// excerpt that is stored.
		const long = "finding: ".repeat(150);
		await act(async () => record(1, { message: long }));
		await render();
		const row = document.querySelector(".gui-notification-message");
		expect(row?.textContent?.length ?? 0).toBeLessThan(300);
		expect(row?.textContent?.endsWith("…")).toBe(true);
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		// The detail renders markdown now: a block paragraph's trailing newline
		// joins the text, so compare trimmed.
		expect(document.querySelector(".gui-notification-detail-message")?.textContent?.trim()).toBe(long.trim());
	});
});
