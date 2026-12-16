import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	clearNotificationHistory,
	listNotificationHistory,
	recordNotificationHistory,
	unreadNotificationHistoryCount,
} from "@musepi/client-core/src/lib/notification-history";
import {
	OPEN_NOTIFICATION_CHAT_EVENT,
	OPEN_NOTIFICATION_INBOX_EVENT,
	OPEN_NOTIFICATION_SESSION_EVENT,
	openNotificationNote,
	subscribeNotificationSheetState,
} from "@musepi/client-core/src/lib/notification-nav";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { INSERT_TEXT_EVENT } from "../src/lib/composer-prefill";
import NotificationCenter from "../src/plugins/notification-center/bell";
import { indexBotRoster } from "../src/plugins/notification-center/parts/bot-roster";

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
		// The store requires a headline; a caller that means "no headline" passes
		// the placeholder, exactly as `pushActionToast` does for a message-only
		// toast.
		title: "Notice",
		message: `Notice ${id}`,
		createdAt: Date.now(),
		...overrides,
	});
}

async function openPopover(): Promise<void> {
	await act(async () => trigger().click());
	await settle();
}

/** A bell mounted the way the shell mounts it: with the daemon RPC bridge. */
async function renderWithRpc(rpc: { request(method: string, params: unknown): Promise<unknown> }): Promise<void> {
	await act(async () => root.render(<NotificationCenter rpc={rpc as never} />));
	await settle();
}

function approvalRecord(id: number): void {
	record(id, {
		message: "bash",
		kind: "warning",
		source: "approval:sess-1:r1",
		sessionId: "sess-1",
		meta: { approvalRequestId: "r1", approvalTool: "bash" },
	});
}

describe("NotificationCenter", () => {
	test("an approval row decides inline through the same RPC the chat card uses", async () => {
		// The feed row is not a dead button: it carries the request identity the
		// producer stamped, and Approve answers it via tool.approve — the chat
		// card's own channel — then the settled row leaves the feed.
		const calls: Array<{ method: string; params: unknown }> = [];
		await renderWithRpc({
			request: async (method, params) => {
				calls.push({ method, params });
				return {};
			},
		});
		await act(async () => approvalRecord(1));
		await openPopover();
		const approve = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-approval-btn")].find(node =>
			node.textContent?.includes("Approve tool"),
		);
		const deny = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-approval-btn")].find(node =>
			node.textContent?.includes("Deny tool"),
		);
		expect(approve === undefined).toBe(false);
		expect(deny === undefined).toBe(false);
		await act(async () => approve!.click());
		await settle();
		expect(calls.filter(call => call.method.startsWith("tool."))).toEqual([
			{ method: "tool.approve", params: { sessionId: "sess-1", requestId: "r1" } },
		]);
		expect(listNotificationHistory()).toHaveLength(0);
	});

	test("a failed decision keeps the row and says why, so it can be retried", async () => {
		await renderWithRpc({
			request: async () => {
				throw new Error("daemon unreachable");
			},
		});
		await act(async () => approvalRecord(1));
		await openPopover();
		const deny = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-approval-btn")].find(node =>
			node.textContent?.includes("Deny tool"),
		)!;
		await act(async () => deny.click());
		await settle();
		expect(listNotificationHistory()).toHaveLength(1);
		expect(document.querySelector(".gui-notification-approval-error")?.textContent).toContain("daemon unreachable");
	});

	test("without a daemon bridge an approval row offers no decision it cannot send", async () => {
		await act(async () => approvalRecord(1));
		await openPopover();
		expect(document.querySelector(".gui-notification-approval-btn") === null).toBe(true);
	});

	test("the detail decides too, on the same row identity", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		await renderWithRpc({
			request: async (method, params) => {
				calls.push({ method, params });
				return {};
			},
		});
		await act(async () => approvalRecord(1));
		await openPopover();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		const deny = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-approval-btn")].find(node =>
			node.textContent?.includes("Deny tool"),
		);
		expect(deny === undefined).toBe(false);
		await act(async () => deny!.click());
		await settle();
		expect(calls.filter(call => call.method.startsWith("tool."))).toEqual([
			{ method: "tool.deny", params: { sessionId: "sess-1", requestId: "r1" } },
		]);
	});

	test("a note from a known bot wears the bot's face instead of the origin glyph", async () => {
		// The sender stamp alone gave the row a text label; the reference
		// centres face a crewmate's notes with the crewmate. The roster comes
		// from bot.list over the same bridge the shell hands the bell.
		await renderWithRpc({
			request: async (method: string) =>
				method === "bot.list" ? [{ id: "bot-1", name: "砥柱", avatar: "orbs", color: "#4f7cff" }] : {},
		});
		await act(async () => record(1, { message: "from a bot", meta: { member: "bot-1", memberLabel: "砥柱" } }));
		await openPopover();
		const row = document.querySelector(".gui-notification-row-open")!;
		expect(row.querySelector(".gui-notification-avatar") === null).toBe(false);
		const senderLabel = row.querySelector<HTMLElement>(".gui-notification-sender-label");
		expect(senderLabel?.textContent).toBe("砥柱");
		// The bot's configured tint colours its name, so the label and the face
		// agree on who sent the note.
		expect(senderLabel?.style.color === "#4f7cff" || senderLabel?.style.color === "rgb(79, 124, 255)").toBe(true);
	});

	test("a renamed bot's older note shows its current name while keeping its face and tint", async () => {
		// The note stamped `memberLabel` at raise time; the resolver's live roster
		// row is the truth once the bot has been renamed. Face + colour already
		// came from the resolver; the sender label and the filter chips must too.
		await renderWithRpc({
			request: async (method: string) =>
				method === "bot.list" ? [{ id: "bot-1", name: "新名字", avatar: "orbs", color: "#4f7cff" }] : {},
		});
		await act(async () => record(1, { message: "from a bot", meta: { member: "bot-1", memberLabel: "旧名字" } }));
		await openPopover();
		const row = document.querySelector(".gui-notification-row-open")!;
		const senderLabel = row.querySelector<HTMLElement>(".gui-notification-sender-label");
		expect(senderLabel?.textContent).toBe("新名字");
		expect(row.textContent).not.toContain("旧名字");
		expect(row.querySelector(".gui-notification-avatar") === null).toBe(false);
		expect(senderLabel?.style.color === "#4f7cff" || senderLabel?.style.color === "rgb(79, 124, 255)").toBe(true);
	});

	test("an unknown sender keeps the origin glyph (no roster, no face)", async () => {
		await renderWithRpc({
			request: async () => [],
		});
		await act(async () => record(1, { message: "from a stranger", meta: { member: "ghost", memberLabel: "Ghost" } }));
		await openPopover();
		const row = document.querySelector(".gui-notification-row-open")!;
		expect(row.querySelector(".gui-notification-avatar") === null).toBe(true);
		expect(row.querySelector(".gui-notification-kind") === null).toBe(false);
	});

	test("the roster index keeps only rows that name a bot", () => {
		// bot.list crosses a process boundary and outlives builds; a malformed
		// row must degrade to "no face", never to a crash in the feed.
		const roster = indexBotRoster([
			{ id: "bot-1", name: "砥柱", avatar: "aora/blob", color: "#123456" },
			{ name: "no id" },
			"id-less straight string",
			null,
		] as never);
		expect(roster.get("bot-1")?.name).toBe("砥柱");
		expect(roster.size).toBe(1);
		expect(indexBotRoster(undefined as never).size).toBe(0);
		expect(indexBotRoster({ bots: [] } as never).size).toBe(0);
	});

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

	test("clear-all dusts the cards away before the store empties", async () => {
		// The trash can is a destructive act on every visible card: they turn
		// to dust first (the same exit a single row's dismiss plays), and the
		// store clears only once the dust lands — clearing synchronously
		// underneath the animation would strand it or skip it entirely.
		// happy-dom has no layout, so cards report a real box or the dust
		// helper (correctly) finds nothing worth eroding.
		const originalRect = HTMLElement.prototype.getBoundingClientRect;
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			if (this.classList.contains("gui-notification-card")) {
				return { x: 0, y: 0, top: 0, left: 0, bottom: 60, right: 380, width: 380, height: 60 } as DOMRect;
			}
			return originalRect.call(this);
		});
		try {
			await act(async () => {
				record(1);
				record(2);
			});
			await openPopover();
			const clear = document.querySelector<HTMLButtonElement>('.gui-notification-icon-btn[aria-label="Clear all"]')!;
			await act(async () => clear.click());
			expect(listNotificationHistory().length).toBe(2);
			// One shared dust layer for the whole sweep, not one per card:
			// per-card layers/tweens made a full-list clear visibly jank.
			expect(document.querySelectorAll(".gui-disintegrate-layer")).toHaveLength(1);
			await settle();
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 700));
			});
			expect(listNotificationHistory().length).toBe(0);
		} finally {
			vi.restoreAllMocks();
		}
	});

	test("clearing leaves the empty state and keeps the panel open", async () => {
		await act(async () => {
			record(1);
			record(2);
		});
		await openPopover();
		// Icon-only controls: the accessible name is the only handle.
		const clear = document.querySelector<HTMLButtonElement>('.gui-notification-icon-btn[aria-label="Clear all"]')!;
		await act(async () => clear.click());
		await settle();
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(0);
		expect(document.querySelector(".gui-notification-empty-title")?.textContent).toBe("No notifications");
	});

	test("the sheet parks off the right edge and lands at rest", async () => {
		await act(async () => record(1));
		await openPopover();
		const sheet = document.querySelector<HTMLElement>(".gui-notification-sheet")!;
		// The slide is a CSS transition driven by `data-slid`, and the parked
		// offset lives in the stylesheet (a transform this test cannot compute in
		// happy-dom). What the component owns is the state that selects the two
		// ends: `true` is the resting frame, `false` the off-edge one — and a
		// dismissal must flip it back to `false`, or the exit has no motion.
		expect(sheet.dataset.slid).toBe("true");
		await act(async () => trigger().click());
		await settle();
		const parking = document.querySelector<HTMLElement>(".gui-notification-sheet");
		// The panel is still mounted through its 240ms exit; it must already be
		// heading off the edge rather than counting down at rest.
		expect(parking === null || parking.dataset.slid === "false").toBe(true);
	});

	test("unmounting with the sheet open publishes closed, so the deck cannot stay retired", async () => {
		// The settings shell mounts its own bell; leaving settings unmounts it.
		// If it unmounts mid-sheet without publishing closed, the live deck
		// reads "sheet open" forever and never renders again.
		await act(async () => record(1));
		const states: boolean[] = [];
		const unsubscribe = subscribeNotificationSheetState(open => states.push(open));
		try {
			await openPopover();
			expect(states.at(-1)).toBe(true);
			await act(async () => root.unmount());
		} finally {
			unsubscribe();
		}
		expect(states.at(-1)).toBe(false);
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

	test("the bell toggles the sheet closed as well as open", async () => {
		await act(async () => record(1));
		await openPopover();
		expect(trigger().getAttribute("aria-expanded")).toBe("true");
		await act(async () => trigger().click());
		await act(async () => {
			const deadline = Date.now() + 1200;
			while (document.querySelector("#gui-notification-sheet") !== null && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 40));
			}
		});
		expect(trigger().getAttribute("aria-expanded")).toBe("false");
		expect(document.querySelector("#gui-notification-sheet") === null).toBe(true);
	});

	test("a press anywhere outside the sheet dismisses it", async () => {
		await act(async () => record(1));
		await openPopover();
		// The page behind the sheet: a pointerdown outside the panel closes it.
		await act(async () => {
			document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		});
		await act(async () => {
			const deadline = Date.now() + 1200;
			while (document.querySelector("#gui-notification-sheet") !== null && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 40));
			}
		});
		expect(document.querySelector("#gui-notification-sheet") === null).toBe(true);
	});

	test("every row reads as a headline plus a body", async () => {
		await act(async () => {
			record(1, { title: "Reload failed", message: "Could not reload" });
			// No title: the kind becomes the headline, and the message is still
			// the body rather than repeated above itself.
			record(2, { kind: "warning", title: "Notification", message: "Dictation is off" });
		});
		await openPopover();
		const rows = Array.from(document.querySelectorAll(".gui-notification-row-open"));
		const titled = rows.find(row => row.textContent?.includes("Reload failed"));
		expect(titled?.querySelector(".gui-notification-title")?.textContent).toBe("Reload failed");
		expect(titled?.querySelector(".gui-notification-message")?.textContent).toBe("Could not reload");
		const bare = rows.find(row => row.textContent?.includes("Dictation is off"));
		// The store stores a placeholder headline; the view translates it.
		expect(bare?.querySelector(".gui-notification-title")?.textContent).toBe("Notification");
		expect(bare?.querySelector(".gui-notification-message")?.textContent).toBe("Dictation is off");
	});

	test("notes sharing a source stack, and the head opens the stack", async () => {
		await act(async () => {
			for (let id = 1; id <= 4; id++) {
				record(id, { message: `Retry ${id}`, source: "session:retry" });
			}
		});
		await openPopover();
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(1);
		expect(document.querySelector(".gui-notification-stack-count")?.textContent).toBe("4");
		// The stack's section header is ALWAYS there (label + count while
		// collapsed, controls instead once open): appearing only on expand let
		// the head card jump down by the header's height in the expand commit.
		const collapsedHead = document.querySelector('[data-collapsed-stack="true"]')!.closest(".gui-notification-item")!;
		const stackHead = collapsedHead.querySelector(".gui-notification-stack-head");
		expect(stackHead !== null).toBe(true);
		expect(stackHead?.querySelector(".gui-notification-stack-label")?.textContent).toBe("Retry");
		// A collapsed deck shows BOTH card shells behind its head, nested —
		// the same scaled-card backing the live deck uses.
		expect(document.querySelectorAll(".gui-notification-stack-shell").length).toBe(2);
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		// The head opens the stack instead of the note.
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(4);
		expect(document.querySelectorAll('[data-child="true"]').length).toBe(3);
		// No count pill anywhere once expanded: the count lives in the
		// collapsed header, and an open stack's members ARE the count — a
		// badge on the head contradicted the visible pile (reported).
		expect(document.querySelectorAll(".gui-notification-stack-count").length).toBe(0);
		// An open stack is named BY ITS SOURCE above the head card, and the
		// group's two controls live there — not below the last note.
		const head = document.querySelector(".gui-notification-stack-head");
		expect(head !== null).toBe(true);
		// `session:retry` names the daemon feature that raised the notes, which is
		// a real author; a dedupe key or a message body is not, and reading one as
		// an author is what put a whole sentence in this row.
		expect(head?.querySelector(".gui-notification-stack-label")?.textContent).toBe("Retry");
		const actions = Array.from(head?.querySelectorAll(".gui-notification-stack-action") ?? []).map(
			node => node.textContent,
		);
		expect(actions).toEqual(["Show fewer", "Clear"]);
		// Expanding is not indenting: members keep the head's left edge.
		const rows = Array.from(document.querySelectorAll(".gui-notification-row-open"));
		expect(rows[1]?.getAttribute("style") ?? "").not.toContain("margin-left");
	});

	test("the open stack's header clears every note in the group", async () => {
		await act(async () => {
			for (let id = 1; id <= 3; id++) {
				record(id, { message: `Retry ${id}`, source: "session:retry" });
			}
			record(9, { message: "Unrelated" });
		});
		await openPopover();
		// The unrelated note is newer, so it heads the list: open the stacked
		// row by its own marker rather than by position.
		const stackHead = document.querySelector<HTMLButtonElement>('[data-collapsed-stack="true"]')!;
		await act(async () => stackHead.click());
		await settle();
		const clear = Array.from(document.querySelectorAll<HTMLButtonElement>(".gui-notification-stack-action")).find(
			node => node.textContent === "Clear",
		)!;
		// Two presses: the first arms the control and deletes nothing.
		await act(async () => clear.click());
		await settle();
		expect(listNotificationHistory().length).toBe(4);
		expect(clear.textContent).toBe("Confirm");
		await act(async () => clear.click());
		await settle();
		// The whole group is gone and the unrelated note survives.
		expect(listNotificationHistory().map(entry => entry.message)).toEqual(["Unrelated"]);
	});

	test("a collapsed stack's × clears the whole group, not only its head", async () => {
		// The collapsed head REPRESENTS the group: its × reads as "delete this
		// stack" (and says so), so it must take every member with it — deleting
		// only the visible head left the rest of the deck behind invisibly.
		await act(async () => {
			for (let id = 1; id <= 3; id++) record(id, { message: `Retry ${id}`, source: "session:retry" });
			record(9, { message: "Unrelated" });
		});
		await openPopover();
		const head = document.querySelector<HTMLButtonElement>('[data-collapsed-stack="true"]')!;
		// The count lives in the stack header now (permanent in both states).
		expect(head.closest(".gui-notification-item")?.querySelector(".gui-notification-stack-count")?.textContent).toBe(
			"3",
		);
		const dismiss = head
			.closest(".gui-notification-item")!
			.querySelector<HTMLButtonElement>(".gui-notification-row-dismiss")!;
		expect(dismiss.getAttribute("aria-label")).toBe("Delete this group of notifications");
		await act(async () => dismiss.click());
		await settle();
		expect(listNotificationHistory().map(entry => entry.message)).toEqual(["Unrelated"]);
	});

	test("the feed fades its scroll edges only while content hides beyond them", async () => {
		await act(async () => {
			for (let id = 1; id <= 4; id++) record(id);
		});
		await openPopover();
		const feed = document.querySelector<HTMLElement>(".gui-notification-feed")!;
		expect(feed.dataset.topScroll).toBe("false");
		expect(feed.dataset.bottomScroll).toBe("false");
		for (const [prop, value] of [
			["scrollHeight", 1000],
			["clientHeight", 200],
		] as const) {
			Object.defineProperty(feed, prop, { configurable: true, value });
		}
		const scrollTop = { value: 0 };
		Object.defineProperty(feed, "scrollTop", {
			configurable: true,
			get: () => scrollTop.value,
			set: (next: number) => {
				scrollTop.value = next;
			},
		});
		await act(async () => feed.dispatchEvent(new Event("scroll")));
		expect(feed.dataset.bottomScroll).toBe("true");
		expect(feed.dataset.topScroll).toBe("false");

		scrollTop.value = 400;
		await act(async () => feed.dispatchEvent(new Event("scroll")));
		expect(feed.dataset.topScroll).toBe("true");
		expect(feed.dataset.bottomScroll).toBe("true");
	});

	test("silenced notes hide behind a disclosure until asked for", async () => {
		// Muted-channel notes are readable on demand, not part of the default
		// list (and never badged — covered in the store suite).
		await act(async () => {
			record(1, { message: "Loud one" });
			record(2, { message: "Muted one", silenced: true });
		});
		await openPopover();
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(1);
		const disclosure = [...document.querySelectorAll<HTMLButtonElement>("button")].find(node =>
			node.textContent?.includes("Show muted"),
		)!;
		expect(disclosure === undefined).toBe(false);
		await act(async () => disclosure.click());
		await settle();
		expect(document.querySelectorAll(".gui-notification-row-open")).toHaveLength(2);
	});

	test("a day's clear button empties only that day, armed by a first press", async () => {
		await act(async () => {
			record(1, { message: "Today note" });
			record(2, { message: "Yesterday note", createdAt: Date.now() - 86_400_000 });
		});
		await openPopover();
		const clearButtons = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-day-clear")];
		expect(clearButtons.length).toBeGreaterThan(0);
		const yesterdayClear = clearButtons.find(button => button.getAttribute("aria-label")?.includes("Yesterday"))!;
		expect(yesterdayClear === undefined).toBe(false);
		await act(async () => yesterdayClear.click());
		await settle();
		// First press only arms: nothing deleted yet. (The dust exit runs on
		// the confirming press — allow it to land before asserting the clear.)
		expect(listNotificationHistory().length).toBe(2);
		await act(async () => yesterdayClear.click());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 700));
		});
		expect(listNotificationHistory().map(entry => entry.message)).toEqual(["Today note"]);
	});

	test("arrow keys step between rows, pressing the neighbour like a click", async () => {
		await act(async () => {
			record(1, { message: "First" });
			record(2, { message: "Second" });
			record(3, { message: "Third" });
		});
		await openPopover();
		const rows = [...document.querySelectorAll<HTMLButtonElement>(".gui-notification-row-open")];
		await act(async () => rows[0]!.focus());
		await act(async () => {
			rows[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
		});
		await settle();
		// The neighbour was pressed (its detail opened) and took focus.
		expect(document.activeElement).toBe(rows[1]);
		expect(document.querySelector(".gui-notification-detail")?.textContent).toContain("Second");
	});

	test("opening a note inside a collapsed stack expands and reveals its row", async () => {
		await act(async () => {
			for (let id = 1; id <= 3; id++) record(id, { message: `Retry ${id}`, source: "session:retry" });
		});
		// A live card click asks the bell to show THAT note (a stack member):
		// the sheet opens on it, its stack expands, and its row is revealed.
		await act(async () => openNotificationNote(2));
		await settle();
		expect(document.querySelector(".gui-notification-detail")?.textContent).toContain("Retry 2");
		expect(document.querySelector('[data-flip-key="2"]') !== null).toBe(true);
	});

	test("the detail renders the note body as markdown, not raw syntax", async () => {
		await act(async () => record(1, { message: "The **bold** result and `code`" }));
		await openPopover();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		const body = document.querySelector(".gui-notification-detail-message")!;
		expect(body.querySelector("strong")?.textContent).toBe("bold");
	});

	test("a row offers its note's actions and its conversation jump inline", async () => {
		// The actions a producer attached (and the conversation a note came
		// from) are one click from the row — not buried behind opening the
		// detail first, as the reference centre's card actions are.
		await act(async () =>
			record(1, {
				message: "With actions",
				actions: [{ id: "open", label: "Open route", url: "/sessions" }],
				sessionId: "sess-1",
			}),
		);
		await openPopover();
		const actionsRow = document.querySelector(".gui-notification-row-actions")!;
		expect(actionsRow !== null).toBe(true);
		const link = actionsRow.querySelector<HTMLAnchorElement>("a[href='/sessions']");
		expect(link?.textContent).toContain("Open route");

		const opened: string[] = [];
		const listener = (event: Event): void => {
			const id = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
			if (id) opened.push(id);
		};
		window.addEventListener(OPEN_NOTIFICATION_SESSION_EVENT, listener);
		try {
			const jump = [...actionsRow.querySelectorAll<HTMLButtonElement>("button")].find(node =>
				node.textContent?.includes("Go to chat"),
			)!;
			expect(jump === undefined).toBe(false);
			await act(async () => jump.click());
		} finally {
			window.removeEventListener(OPEN_NOTIFICATION_SESSION_EVENT, listener);
		}
		expect(opened).toEqual(["sess-1"]);
	});

	test("a note carrying its sender shows the sender label above the title", async () => {
		await act(async () => record(1, { message: "from a bot", meta: { member: "bot-1", memberLabel: "砥柱" } }));
		await openPopover();
		const label = document.querySelector(".gui-notification-sender-label");
		expect(label?.textContent).toBe("砥柱");
	});

	test("the detail offers a hand-off that stages the note as a prompt", async () => {
		await act(async () => {
			record(1, {
				kind: "error",
				title: "Reload failed",
				message: "Could not reload",
				details: "TypeError: boom",
				source: "session:notice:daemon",
			});
		});
		await openPopover();
		await act(async () => document.querySelector<HTMLButtonElement>(".gui-notification-row-open")!.click());
		await settle();
		const fix = document.querySelector<HTMLButtonElement>(".gui-notification-detail-fix")!;
		expect(fix.textContent).toContain("Fix with agent");
		let chatRequests = 0;
		const onChat = (): void => {
			chatRequests += 1;
		};
		// The hand-off delivers through the channel both composer skins listen on.
		// A listener here stands in for the composer: what matters is that the
		// prompt actually leaves, which is what silently did not happen while the
		// code looked for a class no surface renders.
		const delivered: string[] = [];
		const onInsert = (event: Event): void => {
			const text = (event as CustomEvent<{ text?: string }>).detail?.text;
			if (text) delivered.push(text);
		};
		window.addEventListener(OPEN_NOTIFICATION_CHAT_EVENT, onChat);
		window.addEventListener(INSERT_TEXT_EVENT, onInsert);
		// A mounted composer is the condition the hand-off keys on.
		const host = document.createElement("div");
		host.className = "gui-composer-editor gui-composer-editor--session";
		document.body.appendChild(host);
		try {
			await act(async () => fix.click());
			await settle();
		} finally {
			window.removeEventListener(OPEN_NOTIFICATION_CHAT_EVENT, onChat);
			window.removeEventListener(INSERT_TEXT_EVENT, onInsert);
			host.remove();
		}
		expect(chatRequests).toBe(1);
		expect(delivered).toHaveLength(1);
		// The prompt is fenced data, and it carries this note's own facts.
		expect(delivered[0]).toContain("```notification");
		expect(delivered[0]).toContain("Reload failed");
		expect(delivered[0]).toContain("TypeError: boom");
	});
});

describe("a routine's runs in the feed", () => {
	test("stack by task even though every run has its own source", async () => {
		// KiroCrew's rule: the producer's group key wins over the sender. Without
		// it a routine firing hourly would push one row per run and bury the list,
		// because each run is a distinct note with a distinct dedupe key.
		await act(async () => {
			record(1, {
				message: "run one",
				title: "Morning queue check",
				origin: "cron",
				group: "cron:task-1",
				source: "cron:task-1:run-1",
			});
			record(2, {
				message: "run two",
				title: "Morning queue check",
				origin: "cron",
				group: "cron:task-1",
				source: "cron:task-1:run-2",
			});
			record(3, {
				message: "another routine",
				title: "Nightly",
				origin: "cron",
				group: "cron:task-2",
				source: "cron:task-2:run-9",
			});
		});
		await openPopover();
		// One deck for the two runs, plus the other routine's single row.
		expect(document.querySelectorAll(".gui-notification-row-open").length).toBe(2);
		expect(document.querySelector(".gui-notification-stack-count")?.textContent).toBe("2");
		await act(async () => document.querySelector<HTMLButtonElement>('[data-collapsed-stack="true"]')!.click());
		await settle();
		// The header names the sender: for a routine that is its origin, not the
		// run id hiding in the source's tail.
		const head = document.querySelector(".gui-notification-stack-head");
		expect(head?.querySelector(".gui-notification-stack-label")?.textContent).toBe("Routine");
	});
});
