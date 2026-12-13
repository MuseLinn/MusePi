import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { reportSessionHover, SessionHoverCard } from "@musepi/client-ui-sidebar/src/client/SessionHoverCard";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * 悬浮卡「需要你」区块的行为契约。
 *
 * 这组测试钉的是"点下去会发生什么",不是"有没有渲染出按钮":批准打的是不是
 * 目标会话、终态是不是就地显示、换行时上一行的结果会不会串到下一行。这三件
 * 都是靠肉眼看截图发现不了的。
 */

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
	window.localStorage.clear();
});

async function flush(frames = 10): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

type Call = { method: string; params: unknown };

/** 假 RPC：记录调用，按方法返回预设响应。
 *
 *  `session.summary` 默认返回 null：这正是"还没有摘要"的真实状态，卡片据此回落
 *  到最后一条回复。用一个假对象冒充摘要会让这一组测试变成在测假数据。 */
function fakeRpc(snapshot: unknown, approveError?: string): { rpc: RpcClient; calls: Call[] } {
	const calls: Call[] = [];
	const rpc = {
		request: async (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "session.snapshot") return snapshot;
			if (method === "session.summary") return null;
			if (approveError && (method === "tool.approve" || method === "tool.deny")) throw new Error(approveError);
			return { ok: true };
		},
	} as unknown as RpcClient;
	return { rpc, calls };
}

const anchor = new DOMRect(10, 10, 200, 24);

async function hover(options: {
	snapshot?: unknown;
	needsYou?: boolean;
	advisor?: boolean;
	approveError?: string;
	onQuickReply?: (sessionId: string, text: string) => void | Promise<boolean>;
	id?: string;
}): Promise<{ calls: Call[]; card: HTMLElement }> {
	const { rpc, calls } = fakeRpc(
		options.snapshot ?? { entries: [], pendingApprovals: [], pendingAsks: [] },
		options.approveError,
	);
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () =>
		root.render(
			<SessionHoverCard
				meta={new Map()}
				rpc={rpc}
				{...(options.onQuickReply ? { onQuickReply: options.onQuickReply } : {})}
			/>,
		),
	);
	await act(async () => {
		reportSessionHover({
			id: options.id ?? "s1",
			label: "并行调研与大纲会话",
			forked: false,
			parentLabel: null,
			timestamp: new Date().toISOString(),
			needsYou: options.needsYou ?? true,
			advisor: options.advisor ?? false,
			anchor,
		});
		await Bun.sleep(420);
	});
	await flush();
	const card = document.querySelector<HTMLElement>(".gui-session-hover-card");
	if (!card) throw new Error("hover card did not render");
	return { calls, card };
}

const APPROVAL_SNAPSHOT = {
	entries: [
		{
			type: "message",
			id: "m1",
			timestamp: new Date().toISOString(),
			message: { role: "assistant", content: [{ type: "text", text: "第二个大纲任务还在排队。" }] },
		},
	],
	pendingApprovals: [
		{
			requestId: "req-1",
			tool: "bash",
			prompt: ["Allow tool: bash", "Command: git worktree add ../outline -b feat/outline"].join("\n"),
		},
	],
	pendingAsks: [],
};

describe("needs-me card", () => {
	it("renders the recap sentence above the pending ask", async () => {
		const { card } = await hover({ snapshot: APPROVAL_SNAPSHOT });
		expect(card.textContent).toContain(t("general.needsMeRecap"));
		expect(card.textContent).toContain("第二个大纲任务还在排队。");
		expect(card.textContent).toContain(t("general.needsMeTitle"));
	});

	it("shows the exact command, never a summary", async () => {
		const { card } = await hover({ snapshot: APPROVAL_SNAPSHOT });
		expect(card.querySelector(".gui-needs-ask-detail")?.textContent).toBe(
			"Command: git worktree add ../outline -b feat/outline",
		);
	});

	it("approves against the hovered session, not a selected one", async () => {
		const { calls, card } = await hover({ snapshot: APPROVAL_SNAPSHOT, id: "target-9" });
		const approve = [...card.querySelectorAll<HTMLButtonElement>("button")].find(button =>
			button.textContent?.includes(t("settings.approve")),
		);
		expect(approve !== undefined).toBe(true);
		await act(async () => {
			approve?.click();
			await Bun.sleep(20);
		});
		const call = calls.find(entry => entry.method === "tool.approve");
		// 会话 id 与 requestId 都必须来自被悬停的那一行——这是整张卡能在不打开
		// 会话的前提下处理请求的全部依据。
		expect(call?.params).toEqual({ sessionId: "target-9", requestId: "req-1" });
	});

	it("turns the row into Approved in place, with no reload", async () => {
		const { card } = await hover({ snapshot: APPROVAL_SNAPSHOT });
		const approve = [...card.querySelectorAll<HTMLButtonElement>("button")].find(button =>
			button.textContent?.includes(t("settings.approve")),
		);
		await act(async () => {
			approve?.click();
			await Bun.sleep(20);
		});
		await flush();
		expect(card.textContent).toContain(t("general.needsMeApproved"));
		// 终态之后不该还留着可点的批准按钮。
		const stillApprovable = [...card.querySelectorAll<HTMLButtonElement>("button")].some(button =>
			button.textContent?.includes(t("settings.approve")),
		);
		expect(stillApprovable).toBe(false);
	});

	it("marks a vanished request as gone, not as a failure", async () => {
		const { card } = await hover({
			snapshot: APPROVAL_SNAPSHOT,
			approveError: "Unknown approval request: req-1",
		});
		const approve = [...card.querySelectorAll<HTMLButtonElement>("button")].find(button =>
			button.textContent?.includes(t("settings.approve")),
		);
		await act(async () => {
			approve?.click();
			await Bun.sleep(20);
		});
		await flush();
		// 请求已不在 pending（别处已答或已失效）时显示中性终态,不亮失败红。
		expect(card.textContent).toContain(t("general.needsMeGone"));
		expect(card.textContent).not.toContain(t("general.needsMeDecideFailed"));
	});

	it("denies against the same addressing", async () => {
		const { calls, card } = await hover({ snapshot: APPROVAL_SNAPSHOT });
		const deny = [...card.querySelectorAll<HTMLButtonElement>("button")].find(button =>
			button.textContent?.includes(t("settings.deny")),
		);
		await act(async () => {
			deny?.click();
			await Bun.sleep(20);
		});
		expect(calls.find(entry => entry.method === "tool.deny")?.params).toEqual({
			sessionId: "s1",
			requestId: "req-1",
		});
	});

	it("offers no buttons for a question: it needs the session", async () => {
		const { card } = await hover({
			snapshot: {
				entries: [],
				pendingApprovals: [],
				pendingAsks: [
					{
						requestId: "q1",
						title: "用哪个分支名？",
						options: ["a", "b"],
						multi: false,
						mode: "select",
						questions: null,
					},
				],
			},
		});
		expect(card.querySelector('[data-kind="question"]') !== null).toBe(true);
		expect(card.textContent).toContain(t("general.needsMeAnswerInSession"));
		expect(card.querySelector('[data-kind="question"] button') === null).toBe(true);
	});

	it("sends a quick reply to the hovered session", async () => {
		const sent: Array<{ sessionId: string; text: string }> = [];
		const { card } = await hover({
			snapshot: APPROVAL_SNAPSHOT,
			id: "target-7",
			onQuickReply: (sessionId, text) => sent.push({ sessionId, text }),
		});
		const input = card.querySelector<HTMLTextAreaElement>(".gui-needs-reply-input");
		expect(input !== null).toBe(true);
		await act(async () => {
			if (!input) return;
			// React 自己跟踪受控值,所以走它的 onChange prop 才是真的"用户输入"。
			// happy-dom 下原生 value setter + input 事件不会让 React 更新 state。
			const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
			const props = propsKey
				? (input as unknown as Record<string, { onChange?: (event: unknown) => void }>)[propsKey]
				: undefined;
			if (!props?.onChange) throw new Error("reply box has no React onChange handler");
			input.value = "先跑 research 那条";
			props.onChange({ target: input, currentTarget: input });
		});
		await flush();
		const send = card.querySelector<HTMLButtonElement>(".gui-needs-reply-send");
		await act(async () => {
			send?.click();
			await Bun.sleep(20);
		});
		expect(sent).toEqual([{ sessionId: "target-7", text: "先跑 research 那条" }]);
	});

	it("fetches nothing for a session that owes nothing", async () => {
		const { calls } = await hover({ needsYou: false, snapshot: APPROVAL_SNAPSHOT });
		// 不欠东西的行不该为一张卡付一次 RPC——而且明细段也不该出现。
		expect(calls.some(entry => entry.method === "session.snapshot")).toBe(false);
	});

	it("shows no quick reply (and fetches no detail) for an advisor row", async () => {
		const sent: string[] = [];
		const { calls, card } = await hover({
			snapshot: APPROVAL_SNAPSHOT,
			needsYou: true,
			advisor: true,
			onQuickReply: (sessionId, text) => sent.push(`${sessionId}:${text}`),
		});
		// 顾问 transcript 是用户只读镜像：卡可以看元信息，但不给回复框、
		// 不拉明细、不显示待决卡操作。
		expect(card.querySelector(".gui-needs-reply-input") === null).toBe(true);
		expect(calls.some(entry => entry.method === "session.snapshot")).toBe(false);
		expect(card.textContent).toContain(t("general.advisorSession"));
	});

	it("hides the reply box entirely when the session owes nothing and there is no draft", async () => {
		const { card } = await hover({
			needsYou: false,
			snapshot: APPROVAL_SNAPSHOT,
			onQuickReply: () => {},
		});
		// 元信息卡还在（标题/模式在），但没有可以随手发错会话的输入框。
		expect(card.querySelector(".gui-needs-reply-input") === null).toBe(true);
		expect(card.textContent).toContain("并行调研与大纲会话");
	});

	async function typeReply(card: HTMLElement, text: string): Promise<HTMLTextAreaElement> {
		const input = card.querySelector<HTMLTextAreaElement>(".gui-needs-reply-input");
		if (!input) throw new Error("reply box did not render");
		await act(async () => {
			const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
			const props = propsKey
				? (input as unknown as Record<string, { onChange?: (event: unknown) => void }>)[propsKey]
				: undefined;
			if (!props?.onChange) throw new Error("reply box has no React onChange handler");
			input.value = text;
			props.onChange({ target: input, currentTarget: input });
		});
		await flush();
		return input;
	}

	it("does not send on Enter while IME composition is active", async () => {
		const sent: string[] = [];
		const { card } = await hover({
			snapshot: APPROVAL_SNAPSHOT,
			onQuickReply: (_sessionId, text) => sent.push(text),
		});
		const input = await typeReply(card, "先查");
		await act(async () => {
			const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
			const props = propsKey
				? (input as unknown as Record<string, { onKeyDown?: (event: unknown) => void }>)[propsKey]
				: undefined;
			if (!props?.onKeyDown) throw new Error("reply box has no React onKeyDown handler");
			props.onKeyDown({
				key: "Enter",
				shiftKey: false,
				preventDefault: () => {},
				nativeEvent: { isComposing: true },
			});
			await Bun.sleep(10);
		});
		expect(sent).toEqual([]);
	});

	it("keeps the draft and shows failure when the send is refused", async () => {
		const { card } = await hover({
			snapshot: APPROVAL_SNAPSHOT,
			onQuickReply: async () => false,
		});
		const input = await typeReply(card, "保留这句话");
		const send = card.querySelector<HTMLButtonElement>(".gui-needs-reply-send");
		await act(async () => {
			send?.click();
			await Bun.sleep(20);
		});
		await flush();
		// 失败不是静默清空：原文还在框里，错误态可见——可以改完直接重发。
		expect(input.value).toBe("保留这句话");
		expect(card.textContent).toContain(t("general.needsMeSendFailed"));
	});
});
