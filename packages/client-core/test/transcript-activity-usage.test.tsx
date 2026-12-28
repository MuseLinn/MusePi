/**
 * W525: activity-fold / work-row alignment, blank work rows in bot chat,
 * per-turn usage footer (single clock line, no wall-clock inside the stats)
 * and the grouped usage popover.
 */
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Transcript } from "../src/components/transcript/Transcript";
import { toolActivityPolicy } from "../src/components/transcript/tool-activity-policy";
import { hasVisibleAssistantBody, showsTurnUsage } from "../src/components/transcript/transcript-content";
import { getLocaleSnapshot, setLocale } from "../src/i18n/index.js";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const initialLocale = getLocaleSnapshot();

afterEach(async () => {
	for (const root of mounted.splice(0)) await act(async () => root.unmount());
	setLocale("zh-CN");
	document.body.innerHTML = "";
});

afterAll(() => {
	setLocale(initialLocale);
	GlobalRegistrator.unregister();
});

const Tx = Transcript as unknown as (props: Record<string, unknown>) => ReactNode;
const mounted: Root[] = [];
async function wait(ms = 260): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}
async function mount(element: ReactNode): Promise<{ container: HTMLElement; root: Root }> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.push(root);
	await act(async () => {
		root.render(element);
	});
	return { container, root };
}

function usage(over: Partial<AssistantMessage["usage"]> = {}): AssistantMessage["usage"] {
	return {
		input: 1400,
		output: 341,
		cacheRead: 82700,
		cacheWrite: 1200,
		totalTokens: 85641,
		cost: { total: 0.02 },
		...over,
	};
}

const T = 1_798_000_000_000;
function userEntry(text = "我想看看你使用电脑时的效果"): SessionEntry {
	return {
		type: "message",
		id: "u1",
		parentId: null,
		timestamp: new Date(T).toISOString(),
		message: { role: "user", content: text, timestamp: T },
	} as unknown as SessionEntry;
}

function workEntry(id: string, text: string, extra: Record<string, unknown> = {}): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: new Date(T + 1000).toISOString(),
		message: {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "先看一下桌面窗口。" },
				{ type: "text", text },
				{ type: "toolCall", id: `${id}-call`, name: "bash", arguments: { command: "ls" } },
			],
			model: "test/model",
			usage: usage({ input: 2000, output: 90, cacheRead: 4000, cacheWrite: 500, totalTokens: 6590 }),
			stopReason: "toolUse",
			timestamp: T + 1000,
			duration: 1200,
			...extra,
		},
	} as unknown as SessionEntry;
}

function toolResult(id: string): SessionEntry {
	return {
		type: "message",
		id: `result-${id}`,
		parentId: null,
		timestamp: new Date(T + 1500).toISOString(),
		message: {
			role: "toolResult",
			toolCallId: `${id}-call`,
			toolName: "bash",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: T + 1500,
		},
	} as unknown as SessionEntry;
}

function replyEntry(over: Partial<AssistantMessage> = {}): SessionEntry {
	return {
		type: "message",
		id: "final",
		parentId: null,
		timestamp: new Date(T + 5000).toISOString(),
		message: {
			role: "assistant",
			provider: "openrouter",
			model: "deepseek/deepseek-v4.1-flash",
			content: [
				{ type: "thinking", thinking: "整理结果。" },
				{ type: "text", text: "我已经做了一轮演示，功能都正常。" },
			],
			usage: usage(),
			stopReason: "stop",
			timestamp: T + 5000,
			duration: 4600,
			ttft: 320,
			...over,
		},
	} as unknown as SessionEntry;
}

function transcriptProps(entries: SessionEntry[], extras: Record<string, unknown> = {}) {
	return {
		entries,
		stream: null,
		streamDone: true,
		activeTools: new Map(),
		working: false,
		sessionKey: "w525-test",
		lane: "bot",
		botChat: true,
		userGutter: "",
		agentGutter: "",
		...extras,
	};
}

async function expandFold(container: HTMLElement): Promise<void> {
	const header = container.querySelector<HTMLButtonElement>(".tr-round-fold");
	if (!header) throw new Error("fold header missing");
	await act(async () => {
		header.click();
	});
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 30));
	});
}

function emptyTextBubbles(container: HTMLElement): number {
	return [...container.querySelectorAll<HTMLElement>(".tr-md")].filter(node => (node.textContent ?? "").trim() === "")
		.length;
}

describe("W525 work rows under hidden tool activity", () => {
	it("drops empty-bubble / orphan-clock work rows and keeps the ThinkingGroup in the message column", async () => {
		setLocale("zh-CN");
		const entries = [
			userEntry(),
			workEntry("a1", "\n"),
			toolResult("a1"),
			workEntry("a2", ""),
			toolResult("a2"),
			workEntry("a3", "   "),
			toolResult("a3"),
			replyEntry(),
		];
		const { container } = await mount(
			createElement(Tx, transcriptProps(entries, { hideBotToolActivity: true, showTokenUsage: true })),
		);
		await expandFold(container);

		// Thinking group exists and renders; the whitespace-only work rows do not.
		const thinkGroup = container.querySelector<HTMLElement>(".tr-think-group");
		expect(thinkGroup).not.toBeNull();
		expect(emptyTextBubbles(container)).toBe(0);

		// No row whose body contains only the bot-chat clock (the blank grey bars
		// with an orphan `HH:MM` in the user's screenshot).
		const orphanRows = [...container.querySelectorAll<HTMLElement>(".tr-row")].filter(row => {
			const body = row.querySelector<HTMLElement>(":scope > .tr-body");
			if (!body) return false;
			const kids = [...body.children].filter(child => !child.classList.contains("tr-bot-time"));
			return kids.length === 0 && body.querySelector(".tr-bot-time") !== null;
		});
		const orphanCount = orphanRows.length;
		expect(orphanCount).toBe(0);
		// Only the user message and the reply carry a clock (the reply's rides the
		// usage footer inline); three work rows add none.
		const clocks = [...container.querySelectorAll(".tr-bot-time")].map(
			node =>
				`${node.closest(".tr-row")?.className} :: ${(node.closest(".tr-row")?.textContent ?? "").replace(/\s+/g, " ").slice(0, 30)}`,
		);
		expect(clocks).toHaveLength(2);

		// With no host avatar rail (agentGutter="") neither the fold header nor
		// the synthetic thinking row reserves a rail column: all sit in the same
		// message column as the reply.
		const foldRow = container.querySelector(".tr-round-fold")?.closest(".tr-row");
		const thinkRow = thinkGroup?.closest(".tr-row");
		const replyRow = [...container.querySelectorAll<HTMLElement>(".tr-row--assistant")].find(row =>
			row.textContent?.includes("我已经做了一轮演示"),
		);
		expect(foldRow?.classList.contains("tr-row--railed")).toBe(false);
		expect(thinkRow?.classList.contains("tr-row--railed")).toBe(false);
		expect(replyRow).toBeDefined();
		expect(container.querySelectorAll(".tr-row--railed")).toHaveLength(0);
		expect(container.textContent).toContain("我已经做了一轮演示，功能都正常。");
	});

	it("keeps the thinking rail only when the host actually paints a gutter rail (agentGutter non-empty)", async () => {
		const entries = [userEntry(), workEntry("a1", "\n"), toolResult("a1"), replyEntry()];
		const { container } = await mount(
			createElement(
				Tx,
				transcriptProps(entries, {
					hideBotToolActivity: true,
					botChat: false,
					userGutter: "ME",
					agentGutter: "AGT",
					sessionKey: "w525-rail",
				}),
			),
		);
		await expandFold(container);
		const thinkRow = container.querySelector(".tr-think-group")?.closest(".tr-row");
		expect(thinkRow?.classList.contains("tr-row--railed")).toBe(true);
	});

	it("keeps visible work rows when tools are shown: whitespace text never makes an empty bubble", async () => {
		const entries = [userEntry(), workEntry("a1", " \n "), toolResult("a1"), replyEntry()];
		const { container } = await mount(
			createElement(
				Tx,
				transcriptProps(entries, { hideBotToolActivity: false, showTokenUsage: false, sessionKey: "w525-shown" }),
			),
		);
		await expandFold(container);
		expect(emptyTextBubbles(container)).toBe(0);
		expect(container.textContent).toContain("我已经做了一轮演示，功能都正常。");
		// The run summary / tool card still represents the work row's call.
		expect(container.querySelector(".tr-run-summary, .tv-card")).not.toBeNull();
	});
});

describe("W525 usage footer line", () => {
	it("has no wall-clock in the stats and carries the bot-chat clock inline on the same line", async () => {
		setLocale("zh-CN");
		const { container } = await mount(
			createElement(Tx, transcriptProps([userEntry(), replyEntry()], { showTokenUsage: true })),
		);
		const usageEl = container.querySelector<HTMLButtonElement>(".tr-usage");
		if (!usageEl) throw new Error("usage row missing");
		const text = usageEl.textContent ?? "";
		expect(text).toContain("本轮用量");
		expect(text).toContain("输入");
		expect(text).toContain("2.6K");
		expect(text).toContain("输出");
		expect(text).toContain("341");
		expect(text).toContain("缓存");
		expect(text).toContain("98%");
		expect(text).toContain("4.6s");
		expect(text).toContain("74.1 tok/s");
		// Chronology is not part of the stats row.
		expect(/\d{1,2}:\d{2}/.test(text)).toBe(false);
		// The permanent bot-chat clock rides the usage footer line; there is no
		// second clock line under the reply.
		const wrap = container.querySelector<HTMLElement>(".tr-usage-wrap")!;
		const inlineClock = wrap.querySelector<HTMLElement>(":scope > .tr-bot-time");
		expect(inlineClock).not.toBeNull();
		expect(inlineClock?.classList.contains("tr-bot-time--inline")).toBe(true);
		expect(inlineClock?.textContent ?? "").toMatch(/^\d{2}:\d{2}$/);
		const replyRow = usageEl.closest<HTMLElement>(".tr-row")!;
		expect(replyRow.querySelectorAll(".tr-bot-time")).toHaveLength(1);
		expect(replyRow.querySelector(".tr-body > .tr-bot-time")).toBeNull();
		expect(usageEl.getAttribute("aria-expanded")).toBe("false");
		expect(usageEl.getAttribute("aria-haspopup")).toBe("dialog");
		const aria = usageEl.getAttribute("aria-label") ?? "";
		expect(aria).toContain("本轮用量");
		expect(aria).toContain("输入");
		expect(aria).toContain("缓存命中 98%");
		expect(aria).toContain("74.1 tok/s");
	});

	it("without the usage row the clock is still a separate line; without a clock the footer has none", async () => {
		const noUsage = await mount(
			createElement(Tx, transcriptProps([userEntry(), replyEntry()], { showTokenUsage: false })),
		);
		expect(noUsage.container.querySelector(".tr-usage")).toBeNull();
		const replyRow = [...noUsage.container.querySelectorAll<HTMLElement>(".tr-row--assistant")].at(-1)!;
		const rowClock = replyRow.querySelector<HTMLElement>(".tr-body > .tr-bot-time");
		expect(rowClock).not.toBeNull();
		expect(rowClock?.textContent ?? "").toMatch(/^\d{2}:\d{2}$/);

		// Non-bot-chat transcript: usage row renders, but no bot clock rides it.
		const plain = await mount(
			createElement(Tx, {
				...transcriptProps([userEntry(), replyEntry()], { showTokenUsage: true }),
				botChat: false,
				sessionKey: "w525-plain",
			}),
		);
		expect(plain.container.querySelector(".tr-usage")).not.toBeNull();
		expect(plain.container.querySelector(".tr-usage-wrap > .tr-bot-time")).toBeNull();
		expect(plain.container.querySelector(".tr-bot-time")).toBeNull();
	});

	it("first turn without cache omits the cache item; inline clock still shares the footer", async () => {
		const first = replyEntry({
			usage: usage({ input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1200 }),
			duration: 800,
			ttft: undefined,
			provider: undefined,
			model: "m1",
		});
		const { container } = await mount(
			createElement(Tx, transcriptProps([userEntry(), first], { showTokenUsage: true })),
		);
		const usageEl = container.querySelector(".tr-usage")!;
		expect(usageEl.querySelector('[data-usage-item="cache"]')).toBeNull();
		expect(usageEl.textContent).not.toContain("缓存");
		expect(usageEl.textContent).toContain("输入");
		expect(usageEl.textContent).toContain("输出");
		expect(container.querySelector(".tr-usage-wrap > .tr-bot-time")).not.toBeNull();
	});
});

describe("W525 usage popover", () => {
	it("groups input / output / time & speed / model with title, total, aria and toggle", async () => {
		setLocale("zh-CN");
		const { container } = await mount(
			createElement(Tx, transcriptProps([userEntry(), replyEntry()], { showTokenUsage: true })),
		);
		const button = container.querySelector<HTMLButtonElement>(".tr-usage")!;
		expect(document.body.querySelector(".tr-usage-pop")).toBeNull();
		await act(async () => {
			button.click();
		});
		expect(button.getAttribute("aria-expanded")).toBe("true");
		const pop = document.body.querySelector<HTMLElement>(".tr-usage-pop");
		if (!pop) throw new Error("usage popover missing");
		expect(pop.getAttribute("role")).toBe("dialog");
		expect(pop.getAttribute("aria-label")).toBe("本轮用量");
		expect(pop.querySelector(".tr-usage-pop-title")?.textContent).toBe("本轮用量");
		expect(pop.querySelector(".tr-usage-pop-total-label")?.textContent).toBe("总用量");
		expect(pop.querySelector(".tr-usage-pop-total-value")?.textContent).toBe("85,641 tok");
		expect(pop.querySelector(".tr-usage-pop-badge")?.textContent).toBe("缓存命中 98%");

		const groups = [...pop.querySelectorAll<HTMLElement>(".tr-usage-pop-group")];
		expect(groups.map(group => group.dataset.usageGroup)).toEqual(["input", "output", "speed", "model"]);
		expect(groups.map(group => group.querySelector(".tr-usage-pop-group-label")?.textContent)).toEqual([
			"输入",
			"输出",
			"耗时与速度",
			"模型与提供方",
		]);
		const rowsOf = (group: HTMLElement) =>
			[...group.querySelectorAll<HTMLElement>(".tr-usage-pop-row")].map(row => [
				row.querySelector(".tr-usage-pop-label")?.textContent,
				row.querySelector(".tr-usage-pop-value")?.textContent,
			]);
		expect(rowsOf(groups[0]!)).toEqual([
			["未缓存输入", "1,400"],
			["缓存读取", "82,700"],
			["缓存写入", "1,200"],
		]);
		expect(rowsOf(groups[1]!)).toEqual([["输出", "341"]]);
		expect(rowsOf(groups[2]!)).toEqual([
			["耗时", "4.6s"],
			["首 token", "320ms"],
			["生成速度", "74.1 tok/s"],
		]);
		expect(rowsOf(groups[3]!)).toEqual([
			["提供方", "openrouter"],
			["模型", "deepseek/deepseek-v4.1-flash"],
		]);

		// Keyboard/re-open: click toggles closed (after the exit animation),
		// a second open is closed by Escape.
		await act(async () => {
			button.click();
		});
		expect(button.getAttribute("aria-expanded")).toBe("false");
		await wait();
		expect(document.body.querySelector(".tr-usage-pop")).toBeNull();
		await act(async () => {
			button.click();
		});
		expect(document.body.querySelector(".tr-usage-pop")).not.toBeNull();
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await wait();
		expect(document.body.querySelector(".tr-usage-pop")).toBeNull();
	});

	it("first turn without cache or first-token: only applicable rows and groups are shown", async () => {
		const first = replyEntry({
			usage: usage({ input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1200 }),
			duration: 800,
			ttft: undefined,
			provider: undefined,
			model: "m1",
		});
		const { container } = await mount(
			createElement(Tx, transcriptProps([userEntry(), first], { showTokenUsage: true })),
		);
		const button = container.querySelector<HTMLButtonElement>(".tr-usage")!;
		await act(async () => {
			button.click();
		});
		const pop = document.body.querySelector<HTMLElement>(".tr-usage-pop")!;
		expect(pop.querySelector(".tr-usage-pop-badge")).toBeNull();
		const groups = [...pop.querySelectorAll<HTMLElement>(".tr-usage-pop-group")];
		expect(groups.map(group => group.dataset.usageGroup)).toEqual(["input", "output", "speed", "model"]);
		const inputRows = [...groups[0]!.querySelectorAll(".tr-usage-pop-label")].map(node => node.textContent);
		expect(inputRows).toEqual(["未缓存输入"]);
		const speedRows = [...groups[2]!.querySelectorAll<HTMLElement>(".tr-usage-pop-row")].map(row => [
			row.querySelector(".tr-usage-pop-label")?.textContent,
			row.querySelector(".tr-usage-pop-value")?.textContent,
		]);
		expect(speedRows).toEqual([
			["耗时", "0.8s"],
			["生成速度", "250.0 tok/s"],
		]);
		const modelRows = [...groups[3]!.querySelectorAll(".tr-usage-pop-label")].map(node => node.textContent);
		expect(modelRows).toEqual(["模型"]);
		expect(pop.textContent).not.toContain("缓存命中");
		expect(pop.textContent).not.toContain("首 token");
		expect([...pop.querySelectorAll(".tr-usage-pop-label")].map(node => node.textContent)).not.toContain("提供方");
	});
});

describe("hasVisibleAssistantBody predicate", () => {
	const results = new Map();
	const hiddenPolicy = toolActivityPolicy({ hideToolActivity: false, toolCallSummary: true }, "bot");
	const shownPolicy = toolActivityPolicy(
		{ hideToolActivity: false, hideBotToolActivity: false, toolCallSummary: true },
		"bot",
	);
	const msg = (content: AssistantMessage["content"], extra: Partial<AssistantMessage> = {}) =>
		({
			role: "assistant",
			content,
			model: "m",
			usage: usage(),
			stopReason: "stop",
			timestamp: T,
			...extra,
		}) as AssistantMessage;

	it("hides work rows whose every block is hidden and keeps any visible block or tail surface", () => {
		const blank = msg(
			[
				{ type: "thinking", thinking: "x" },
				{ type: "text", text: "\n  " },
				{ type: "toolCall", id: "c", name: "bash", arguments: {} },
			] as AssistantMessage["content"],
			{ duration: 4600 },
		);
		expect(hasVisibleAssistantBody(blank, { results, toolPolicy: hiddenPolicy, suppressThinking: true })).toBe(false);
		// Shown tool card → visible.
		expect(hasVisibleAssistantBody(blank, { results, toolPolicy: shownPolicy, suppressThinking: true })).toBe(true);
		// Thinking not suppressed → visible.
		expect(hasVisibleAssistantBody(blank, { results, toolPolicy: hiddenPolicy, suppressThinking: false })).toBe(true);
		// Real answer text → visible even with tools hidden.
		const answer = msg([
			{ type: "text", text: "\n" },
			{ type: "text", text: "answer" },
		] as AssistantMessage["content"]);
		expect(hasVisibleAssistantBody(answer, { results, toolPolicy: hiddenPolicy, suppressThinking: true })).toBe(true);
		// Tail surfaces: frozen round timer or the usage row keep the row alive.
		expect(
			hasVisibleAssistantBody(blank, {
				results,
				toolPolicy: hiddenPolicy,
				suppressThinking: true,
				roundDuration: 1200,
			}),
		).toBe(true);
		expect(
			hasVisibleAssistantBody(blank, {
				results,
				toolPolicy: hiddenPolicy,
				suppressThinking: true,
				showTokenUsage: true,
				usageHere: true,
			}),
		).toBe(true);
		// A message_bot call is a conversation capsule, never hidden as process.
		const botEvent = msg([
			{ type: "toolCall", id: "m", name: "message_bot", arguments: {} },
		] as AssistantMessage["content"]);
		expect(hasVisibleAssistantBody(botEvent, { results, toolPolicy: hiddenPolicy, suppressThinking: true })).toBe(
			true,
		);
	});
});

describe("W533 local engine usage footer", () => {
	it("renders the local turn's real usage buckets, timing, provider and model", async () => {
		setLocale("zh-CN");
		const localReply = replyEntry({ provider: "local", model: "custom-fake" });
		const { container } = await mount(
			createElement(Tx, transcriptProps([userEntry(), localReply], { showTokenUsage: true })),
		);
		const usageEl = container.querySelector<HTMLButtonElement>(".tr-usage");
		if (!usageEl) throw new Error("local usage row missing");
		const text = usageEl.textContent ?? "";
		expect(text).toContain("本轮用量");
		expect(text).toContain("输入");
		expect(text).toContain("2.6K");
		expect(text).toContain("输出");
		expect(text).toContain("341");
		expect(text).toContain("缓存");
		expect(text).toContain("98%");
		expect(text).toContain("4.6s");
		expect(text).toContain("74.1 tok/s");
		expect(/\d{1,2}:\d{2}/.test(text)).toBe(false);
		// The bot-chat clock still rides the same footer line only.
		const replyRow = usageEl.closest<HTMLElement>(".tr-row")!;
		expect(replyRow.querySelectorAll(".tr-bot-time")).toHaveLength(1);
		expect(replyRow.querySelector(".tr-usage-wrap > .tr-bot-time")).not.toBeNull();

		await act(async () => {
			usageEl.click();
		});
		const pop = document.body.querySelector<HTMLElement>(".tr-usage-pop");
		if (!pop) throw new Error("local usage popover missing");
		const rows = [...pop.querySelectorAll<HTMLElement>(".tr-usage-pop-row")].map(row => [
			row.querySelector(".tr-usage-pop-label")?.textContent,
			row.querySelector(".tr-usage-pop-value")?.textContent,
		]);
		expect(rows).toContainEqual(["提供方", "local"]);
		expect(rows).toContainEqual(["模型", "custom-fake"]);
		expect(pop.textContent).toContain("总用量");
		expect(pop.textContent).toContain("85,641 tok");
	});

	it("hides the usage footer when a local turn reports duration but no token usage, keeping the clock line", async () => {
		setLocale("zh-CN");
		const noUsage = replyEntry({
			provider: "local",
			model: "custom-fake",
			duration: 500,
			ttft: undefined,
			usage: usage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }),
		});
		const { container } = await mount(
			createElement(Tx, transcriptProps([userEntry(), noUsage], { showTokenUsage: true })),
		);
		expect(container.querySelector(".tr-usage")).toBeNull();
		const replyRow = [...container.querySelectorAll<HTMLElement>(".tr-row--assistant")].at(-1)!;
		const rowClock = replyRow.querySelector<HTMLElement>(".tr-body > .tr-bot-time");
		expect(rowClock).not.toBeNull();
		expect(rowClock?.textContent ?? "").toMatch(/^\d{2}:\d{2}$/);

		// The visibility predicate mirrors the same rule.
		const zero = {
			role: "assistant",
			content: [{ type: "text", text: "answer" }],
			model: "custom-fake",
			usage: usage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }),
			stopReason: "stop",
			timestamp: T,
			duration: 500,
		} as unknown as AssistantMessage;
		expect(showsTurnUsage(zero)).toBe(false);
	});

	it("renders duration, model meta and usage footer on a proactive bot opening message even after user turns follow", async () => {
		setLocale("zh-CN");
		const openingReply = {
			...replyEntry({
				model: "opencode-go/muse-ember-1.1",
				duration: 2400,
				timestamp: T - 10_000,
				content: [{ type: "text", text: "主人好，我是小紫，你希望我先专注做哪件事？" }],
			}),
			id: "opening-1",
		} as unknown as SessionEntry;
		const laterReply = {
			...replyEntry({
				model: "opencode-go/muse-ember-1.1",
				duration: 3200,
				timestamp: T + 5000,
			}),
			id: "reply-2",
		} as unknown as SessionEntry;
		const { container } = await mount(
			createElement(
				Tx,
				transcriptProps([openingReply, userEntry("自我介绍一下吧"), laterReply], {
					showTokenUsage: true,
					thinkingLevel: "high",
				}),
			),
		);
		const assistantRows = [...container.querySelectorAll<HTMLElement>(".tr-row--assistant")];
		expect(assistantRows).toHaveLength(2);
		const openingRow = assistantRows[0]!;
		expect(openingRow.querySelector(".tr-working")?.textContent ?? "").toContain("opencode-go/muse-ember-1.1");
		expect(openingRow.querySelector(".tr-usage")?.textContent ?? "").toContain("本轮用量");
	});
});

describe("W525 usage footer touch target", () => {
	it("gives the clickable footer a 44px floor on coarse pointers only", () => {
		const css = fs
			.readFileSync(path.resolve(import.meta.dir, "../src/components/transcript/transcript.css"), "utf8")
			.replace(/\/\*[\s\S]*?\*\//g, "");
		const coarse = /@media \(pointer: coarse\)\s*\{\s*\.tr-usage\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(coarse).toContain("min-width: 44px");
		expect(coarse).toContain("min-height: 44px");
		// The fine-pointer base rule stays dense; the touch floor is an override.
		const base = /\.tr-usage \{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(base).not.toContain("min-height: 44px");
	});

	it("keeps workbench usage footer single-line despite negative left margin", () => {
		const css = fs
			.readFileSync(path.resolve(import.meta.dir, "../src/components/transcript/transcript.css"), "utf8")
			.replace(/\/\*[\s\S]*?\*\//g, "");
		const wrap = /\.tr-usage-wrap \{([^}]*)\}/.exec(css)?.[1] ?? "";
		const base = /\.tr-usage \{([^}]*)\}/.exec(css)?.[1] ?? "";
		// Without align-self: stretch on .tr-usage-wrap, .tr-body's flex-start
		// shrink-wraps .tr-usage-wrap to W - 8px (from .tr-usage's -8px left margin),
		// causing max-width: 100% on .tr-usage to force the trailing tok/s onto a second line
		// whenever no .tr-bot-time sibling widens the wrapper (workbench mode).
		expect(wrap).toContain("align-self: stretch");
		expect(base).toContain("max-width: calc(100% + 8px)");
	});
});

describe("per-turn usage footer anchors", () => {
	it("renders under every completed text-only round, not only the newest reply", async () => {
		setLocale("zh-CN");
		const first = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: new Date(T).toISOString(),
				message: { role: "user", content: "first prompt", timestamp: T },
			},
			{
				type: "message",
				id: "a1",
				parentId: null,
				timestamp: new Date(T + 1000).toISOString(),
				message: {
					role: "assistant",
					provider: "openrouter",
					model: "test/model",
					content: [{ type: "text", text: "first answer" }],
					usage: usage(),
					stopReason: "stop",
					timestamp: T + 1000,
					duration: 900,
					ttft: 100,
				},
			},
		] as unknown as SessionEntry[];
		const second = [
			{
				type: "message",
				id: "u2",
				parentId: null,
				timestamp: new Date(T + 10000).toISOString(),
				message: { role: "user", content: "second prompt", timestamp: T + 10000 },
			},
			{
				type: "message",
				id: "a2",
				parentId: null,
				timestamp: new Date(T + 11000).toISOString(),
				message: {
					role: "assistant",
					provider: "openrouter",
					model: "test/model",
					content: [{ type: "text", text: "second answer" }],
					usage: usage(),
					stopReason: "stop",
					timestamp: T + 11000,
					duration: 1100,
					ttft: 100,
				},
			},
		] as unknown as SessionEntry[];
		const { container } = await mount(
			createElement(Tx, transcriptProps([...first, ...second], { showTokenUsage: true })),
		);
		expect(container.querySelectorAll(".tr-round-fold")).toHaveLength(0);
		const rows = [...container.querySelectorAll<HTMLElement>(".tr-row--assistant")];
		expect(rows).toHaveLength(2);
		expect(rows.every(row => row.querySelector(".tr-usage") !== null)).toBe(true);
	});
});
