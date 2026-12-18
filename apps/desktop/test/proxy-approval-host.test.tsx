import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient, StreamEvent } from "../src/lib/rpc";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const mounted = new Set<Root>();
const stores = new Set<GuiSessionStore>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	for (const store of stores) store.dispose();
	stores.clear();
	document.body.innerHTML = "";
});

function makeRpc() {
	const answers: Record<string, unknown>[] = [];
	const listeners = new Set<(event: StreamEvent) => void>();
	const rpc = {
		request: async (method: string, params?: unknown) => {
			if (method === "secret.proxyApprovalAnswer") {
				answers.push(params as Record<string, unknown>);
				return { ok: true };
			}
			if (method.startsWith("models.list")) return [];
			if (method === "git.branches") return { error: "not a repository" };
			return {};
		},
		addEventListener: (handler: (event: StreamEvent) => void) => {
			listeners.add(handler);
			return () => {
				listeners.delete(handler);
			};
		},
	} as unknown as RpcClient;
	return {
		rpc,
		answers,
		emit: async (event: StreamEvent) => {
			await act(async () => {
				for (const handler of listeners) handler(event);
			});
			await flush();
		},
	};
}

function makeStore(sessionId: string): GuiSessionStore {
	const store = new GuiSessionStore(sessionId, { entries: [], cursor: 0 }, "C:/workspace");
	stores.add(store);
	return store;
}

function view(store: GuiSessionStore | null, rpc: RpcClient) {
	return (
		<ChatView
			store={store}
			rpc={rpc}
			onSend={() => {}}
			onStop={() => {}}
			onDecideApproval={() => {}}
			busy={false}
			project="C:/workspace"
			onProject={() => {}}
			onSubmitNewSession={() => {}}
			rightPanelOpen={false}
			terminalOpen={false}
			focusMode={false}
			onToggleFocus={() => {}}
			sessionInfoOpen
			onToggleSessionInfo={() => {}}
		/>
	);
}

function approvalEvent(sessionId: string, requestId: string): StreamEvent {
	return {
		kind: "secret-proxy-approval",
		seq: 1,
		sessionId,
		payload: {
			requestId,
			grantId: "grant-1",
			sessionId,
			botId: "hagen",
			botName: "Hagen",
			entryName: "GITHUB_TOKEN",
			purpose: "拉取私有仓库与提交发布状态",
			method: "POST",
			host: "api.github.com",
			path: "/v1/items?token=QUERY_SECRET#frag",
			proposedRule: { host: "api.github.com", pathPrefix: "/v1", methods: ["POST"] },
			timeoutMs: 120_000,
			createdAt: Date.now(),
		},
	};
}

function cardEls(host: HTMLElement): HTMLElement[] {
	return [...host.querySelectorAll<HTMLElement>("[data-proxy-approval-card]")];
}

function button(scope: HTMLElement, decision: string): HTMLButtonElement {
	const found = scope.querySelector<HTMLButtonElement>(`[data-proxy-approval-action="${decision}"]`);
	if (!found) throw new Error(`no action button ${decision}`);
	return found;
}

describe("ProxyApprovalCard host wiring (W536/W537)", () => {
	test("only the current session's request renders; the answer goes to secret.proxyApprovalAnswer and clears the card", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, answers, emit } = makeRpc();
		await act(async () => root.render(view(makeStore("session-a"), rpc)));

		// A foreign session's request never shows in this chat.
		await emit(approvalEvent("session-b", "foreign"));
		expect(cardEls(host)).toHaveLength(0);

		await emit(approvalEvent("session-a", "p1"));
		expect(cardEls(host)).toHaveLength(1);
		const card = cardEls(host)[0]!;
		expect(card.getAttribute("aria-label")).toContain("Hagen");
		expect(card.getAttribute("aria-label")).toContain("GITHUB_TOKEN");
		expect(card.textContent).toContain("拉取私有仓库与提交发布状态");
		expect(card.textContent).toContain("POST");
		expect(card.textContent).toContain("https://api.github.com/v1/items");
		expect(card.textContent).not.toContain("QUERY_SECRET");
		expect(card.querySelectorAll("[data-proxy-approval-action]")).toHaveLength(3);

		await act(async () => button(card, "add").click());
		await flush();
		expect(answers).toEqual([{ requestId: "p1", decision: "add", sessionId: "session-a" }]);
		expect(cardEls(host)).toHaveLength(0);
	});

	test("an end broadcast from another device or timeout clears the card without answering", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, answers, emit } = makeRpc();
		await act(async () => root.render(view(makeStore("session-a"), rpc)));
		await emit(approvalEvent("session-a", "p2"));
		expect(cardEls(host)).toHaveLength(1);
		await emit({
			kind: "secret-proxy-approval-end",
			seq: 2,
			sessionId: "session-a",
			payload: { requestId: "p2" },
		});
		expect(cardEls(host)).toHaveLength(0);
		expect(answers).toEqual([]);
	});
});
