/**
 * Fold-collapse visibility contracts:
 * - Workbench: a closed round fold keeps the header + final reply visible;
 *   process rows collapse.
 * - Bot lane: spoken replies are the conversation, so EVERY text reply stays
 *   visible while closed (not just the final one), and `message_bot`
 *   deliveries stay visible too.
 * - Live tail trim (either lane): the boundary lands between tool units, the
 *   "+N more" line reveals the whole span on click, and hidden units render
 *   no summary row of their own.
 */
import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { SessionEntry } from "@musepi/pi-wire";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Transcript } from "../src/components/transcript/Transcript";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0 } };

function entries(): SessionEntry[] {
	return [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-07-09T00:00:00Z",
			message: { role: "user", content: "ping the group", timestamp: 1 },
		},
		{
			type: "message",
			id: "a1",
			parentId: null,
			timestamp: "2026-07-09T00:00:01Z",
			message: {
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "c1",
						name: "read",
						arguments: { path: "notes.md" },
					},
					{
						type: "toolCall",
						id: "c2",
						name: "message_bot",
						arguments: { to: "group-1", text: "hello from the bot" },
					},
				],
				model: "test/model",
				usage,
				stopReason: "toolUse",
				timestamp: 2,
			},
		},
		{
			type: "message",
			id: "r1",
			parentId: null,
			timestamp: "2026-07-09T00:00:02Z",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "read",
				content: [{ type: "text", text: "file contents" }],
				isError: false,
				timestamp: 3,
			},
		},
		{
			type: "message",
			id: "r2",
			parentId: null,
			timestamp: "2026-07-09T00:00:03Z",
			message: {
				role: "toolResult",
				toolCallId: "c2",
				toolName: "message_bot",
				content: [{ type: "text", text: "delivered" }],
				isError: false,
				timestamp: 4,
			},
		},
		{
			type: "message",
			id: "a2",
			parentId: null,
			timestamp: "2026-07-09T00:00:04Z",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "已发送。" }],
				model: "test/model",
				usage,
				stopReason: "stop",
				timestamp: 5,
			},
		},
		{
			type: "message",
			id: "u2",
			parentId: null,
			timestamp: "2026-07-09T00:00:05Z",
			message: { role: "user", content: "thanks", timestamp: 6 },
		},
	] as unknown as SessionEntry[];
}

async function mount(extras: Record<string, unknown>): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const el: ReactNode = createElement(Transcript, {
		entries: entries(),
		stream: null,
		streamDone: true,
		activeTools: new Map(),
		working: false,
		...extras,
	});
	await act(async () => root.render(el));
	return host;
}

function intermediateEntries(): SessionEntry[] {
	const base = entries().slice(0, 4) as unknown as SessionEntry[];
	// a1(read+message_bot) r1 r2, then a SECOND delivery step, then final text, then next prompt.
	return [
		...base,
		{
			type: "message",
			id: "a15",
			parentId: null,
			timestamp: "2026-07-09T00:00:03Z",
			message: {
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "c3",
						name: "message_bot",
						arguments: { to: "group-2", text: "second delivery" },
					},
				],
				model: "test/model",
				usage,
				stopReason: "toolUse",
				timestamp: 45,
			},
		},
		{
			type: "message",
			id: "r3",
			parentId: null,
			timestamp: "2026-07-09T00:00:04Z",
			message: {
				role: "toolResult",
				toolCallId: "c3",
				toolName: "message_bot",
				content: [{ type: "text", text: "delivered 2" }],
				isError: false,
				timestamp: 46,
			},
		},
		...entries().slice(4),
	] as unknown as SessionEntry[];
}

async function mountEntries(list: SessionEntry[], extras: Record<string, unknown>): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const el: ReactNode = createElement(Transcript, {
		entries: list,
		stream: null,
		streamDone: true,
		activeTools: new Map(),
		working: false,
		...extras,
	});
	await act(async () => root.render(el));
	return host;
}

const slotVisible = (host: HTMLElement, selector: string): boolean[] =>
	[...host.querySelectorAll(selector)].map(el => {
		const slot = el.closest(".tr-fold-slot");
		return slot === null || slot.classList.contains("tr-fold-slot--open");
	});

describe("bot reply survives fold collapse", () => {
	it("bot lane: message_bot delivery and final text stay visible", async () => {
		const host = await mount({ botChat: true, defaultRoundFoldExpanded: false });
		const header = [...host.querySelectorAll<HTMLButtonElement>("button")].find(el =>
			el.textContent?.includes("explored the codebase"),
		);
		// The fold starts closed; collapsed rows stay MOUNTED inside zero-height
		// slots, so visibility is the slot state, not textContent presence.
		expect(header?.getAttribute("aria-expanded")).toBe("false");
		const visible = (el: Element | null): boolean => {
			if (el === null) return false;
			const slot = el.closest(".tr-fold-slot");
			return slot === null || slot.classList.contains("tr-fold-slot--open");
		};
		const marker = host.querySelector("[data-bot-marker]");
		expect(visible(marker)).toBe(true);
		const replyEl = [...host.querySelectorAll("*")].find(el => el.textContent === "已发送。");
		expect(visible(replyEl ?? null)).toBe(true);
		expect(host.textContent).toContain("已发送");
	});

	it("bot lane: intermediate deliveries stay visible while the fold is closed", async () => {
		const host = await mountEntries(intermediateEntries(), {
			botChat: true,
			defaultRoundFoldExpanded: false,
		});
		const header = [...host.querySelectorAll<HTMLButtonElement>("button")].find(el =>
			el.textContent?.includes("explored the codebase"),
		);
		expect(header?.getAttribute("aria-expanded")).toBe("false");
		const markers = slotVisible(host, "[data-bot-marker]");
		// Both deliveries (intermediate step + first step) are the bot's replies:
		// process folds away, deliveries do not.
		expect(markers.length).toBeGreaterThanOrEqual(2);
		expect(markers.every(Boolean)).toBe(true);
	});

	it("bot lane: intermediate spoken replies stay visible while the fold is closed", async () => {
		const list = intermediateEntries();
		// Insert an intermediate spoken reply between the two deliveries.
		list.splice(4, 0, {
			type: "message",
			id: "a12",
			parentId: null,
			timestamp: "2026-07-09T00:00:03Z",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "中间回复行" }],
				model: "test/model",
				usage,
				stopReason: "toolUse",
				timestamp: 44,
			},
		} as unknown as SessionEntry);
		const host = await mountEntries(list, { botChat: true, defaultRoundFoldExpanded: false });
		const header = [...host.querySelectorAll<HTMLButtonElement>("button")].find(el =>
			el.textContent?.includes("explored the codebase"),
		);
		expect(header?.getAttribute("aria-expanded")).toBe("false");
		const replyEl = [...host.querySelectorAll("*")].find(el => el.textContent === "中间回复行");
		const slot = replyEl?.closest(".tr-fold-slot");
		expect(replyEl !== undefined).toBe(true);
		expect(slot === null || slot === undefined || slot.classList.contains("tr-fold-slot--open")).toBe(true);
	});

	it("workbench: final text stays visible", async () => {
		const host = await mount({ defaultRoundFoldExpanded: false });
		expect(host.textContent).toContain("已发送");
	});
});

describe("live tail trim rendering", () => {
	function pair(id: string, name: string, args: Record<string, unknown>, ts: number): SessionEntry[] {
		return [
			{
				type: "message",
				id: `a-${id}`,
				parentId: null,
				timestamp: "2026-07-09T00:00:00Z",
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id, name, arguments: args }],
					model: "test/model",
					usage,
					stopReason: "toolUse",
					timestamp: ts,
				},
			},
			{
				type: "message",
				id: `r-${id}`,
				parentId: null,
				timestamp: "2026-07-09T00:00:00Z",
				message: {
					role: "toolResult",
					toolCallId: id,
					toolName: name,
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: ts + 1,
				},
			},
		] as unknown as SessionEntry[];
	}

	it("hides whole early units behind the indicator and reveals them on click", async () => {
		const list: SessionEntry[] = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-07-09T00:00:00Z",
				message: { role: "user", content: "work a lot", timestamp: 1 },
			} as unknown as SessionEntry,
			...pair("e1", "read", { path: "early-1.md" }, 2),
			...pair("e2", "read", { path: "early-2.md" }, 4),
			...pair("e3", "read", { path: "early-3.md" }, 6),
			{
				type: "message",
				id: "amid",
				parentId: null,
				timestamp: "2026-07-09T00:00:00Z",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "midway" }],
					model: "test/model",
					usage,
					stopReason: "toolUse",
					timestamp: 8,
				},
			} as unknown as SessionEntry,
			...pair("b1", "bash", { command: "echo run2-a" }, 9),
			...pair("b2", "bash", { command: "echo run2-b" }, 11),
			...pair("b3", "bash", { command: "echo run2-c" }, 13),
		];
		const host = await mountEntries(list, { working: true, liveActivityRows: 3 });
		const more = host.querySelector<HTMLButtonElement>(".tr-live-more");
		expect(more !== null).toBe(true);
		// Trimmed units render no body at all (and no orphan summary toggle).
		expect(host.textContent).not.toContain("early-1.md");
		await act(async () => more?.click());
		expect(host.querySelector(".tr-live-more")).toBeNull();
		expect(host.textContent).toContain("early-1.md");
	});
});
