import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { invalidateGitStatus } from "@musepi/client-core/src/lib/git-status-cache";
import * as managedBrowser from "@musepi/client-core/src/lib/managed-browser-host";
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
let originalElectron: unknown;

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

async function until(probe: () => boolean, label: string, ticks = 240): Promise<void> {
	for (let index = 0; index < ticks; index++) {
		if (probe()) return;
		await flush(1);
	}
	throw new Error(`until(${label}) timed out`);
}

beforeEach(() => {
	originalElectron = (window as unknown as { electronAPI?: unknown }).electronAPI;
	(window as unknown as { electronAPI?: unknown }).electronAPI = {
		managedBrowserTakeover: async () => ({}),
		managedBrowserHandBack: async () => ({}),
		managedBrowserActiveTab: async () => ({ ok: true }),
	};
});

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	for (const store of stores) store.dispose();
	stores.clear();
	invalidateGitStatus();
	localStorage.clear();
	for (const tab of [...managedBrowser.getHostState().tabs]) managedBrowser.closeTab(tab.id, { notifyMain: false });
	managedBrowser.setBrowserSession(null);
	if (originalElectron === undefined) delete (window as unknown as { electronAPI?: unknown }).electronAPI;
	else (window as unknown as { electronAPI?: unknown }).electronAPI = originalElectron;
	document.body.innerHTML = "";
});

interface MakeRpcResult {
	rpc: RpcClient;
	codeAnswers: Record<string, unknown>[];
	handoffAnswers: Record<string, unknown>[];
	emit(event: StreamEvent): void;
}

function makeRpc(failCode?: (requestId: string) => string | undefined): MakeRpcResult {
	const codeAnswers: Record<string, unknown>[] = [];
	const handoffAnswers: Record<string, unknown>[] = [];
	const listeners = new Set<(event: StreamEvent) => void>();
	const rpc = {
		request: async (method: string, params?: unknown) => {
			if (method === "code.answer") {
				const answer = params as Record<string, unknown>;
				codeAnswers.push(answer);
				const failure = typeof answer.requestId === "string" ? failCode?.(answer.requestId) : undefined;
				if (failure) throw new Error(failure);
				return { ok: true };
			}
			if (method === "browser.handoffAnswer") {
				handoffAnswers.push(params as Record<string, unknown>);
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
		codeAnswers,
		handoffAnswers,
		emit: event => {
			for (const handler of listeners) handler(event);
		},
	};
}

function view(
	store: GuiSessionStore | null,
	rpc: RpcClient,
	onExpandRightPanel?: () => void,
): ReturnType<typeof ChatView> {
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
			onExpandRightPanel={onExpandRightPanel}
		/>
	);
}

function makeStore(sessionId: string): GuiSessionStore {
	const store = new GuiSessionStore(sessionId, { entries: [], cursor: 0 }, "C:/workspace");
	stores.add(store);
	return store;
}

async function emit(emitEvent: (event: StreamEvent) => void, event: StreamEvent): Promise<void> {
	await act(async () => emitEvent(event));
	await flush();
}

function codeEvent(sessionId: string, requestId: string, origin = "https://login.example.com"): StreamEvent {
	return {
		kind: "code-request",
		seq: 1,
		sessionId,
		payload: { requestId, purpose: `Sign in to ${new URL(origin).hostname}`, origin },
	};
}

function handoffEvent(sessionId: string, requestId: string, reason = "完成验证码后继续"): StreamEvent {
	return {
		kind: "browser-handoff",
		seq: 1,
		sessionId,
		payload: { requestId, reason, origin: "https://login.example.com" },
	};
}

async function setCodeInput(card: HTMLElement, value: string): Promise<void> {
	const input = card.querySelector<HTMLInputElement>("input[autocomplete='one-time-code']")!;
	const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	const props = propsKey
		? (
				input as unknown as Record<
					string,
					{ onChange?(event: { target: HTMLInputElement; currentTarget: HTMLInputElement }): void }
				>
			)[propsKey]
		: undefined;
	if (props?.onChange) {
		await act(async () => props.onChange!({ target: input, currentTarget: input }));
	} else {
		input.dispatchEvent(new Event("input", { bubbles: true }));
	}
}

function button(card: HTMLElement, text: string): HTMLButtonElement {
	const found = [...card.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

function codeCards(host: HTMLElement): HTMLElement[] {
	return [...host.querySelectorAll<HTMLElement>(".gui-cred-card:not(.gui-cred-card--handoff)")];
}

function handoffCards(host: HTMLElement): HTMLElement[] {
	return [...host.querySelectorAll<HTMLElement>(".gui-cred-card--handoff")];
}

describe("OneTimeCodeCard host wiring", () => {
	test("only the current session's code-request renders; save/cancel answer code.answer; foreign end clears; own end waits for settle", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, codeAnswers, emit: emitEvent } = makeRpc();
		const store = makeStore("session-a");
		await act(async () => root.render(view(store, rpc)));

		// Foreign session and ownerless events never render here.
		await emit(emitEvent, codeEvent("session-b", "foreign"));
		expect(codeCards(host)).toHaveLength(0);
		await emit(emitEvent, {
			kind: "code-request",
			seq: 1,
			payload: { requestId: "x", purpose: "x", origin: "https://a.example" },
		});
		expect(codeCards(host)).toHaveLength(0);

		await emit(emitEvent, codeEvent("session-a", "c1"));
		expect(codeCards(host)).toHaveLength(1);
		const card = codeCards(host)[0]!;
		expect(card.textContent).toContain("需要一次性验证码");
		expect(card.textContent).toContain("login.example.com");

		await setCodeInput(card, "12-34 56");
		await flush();
		await act(async () => button(card, "填入并继续").click());
		await until(() => codeAnswers.length === 1, "save answer");
		expect(codeAnswers).toEqual([{ requestId: "c1", action: "save", value: "123456" }]);
		// Success line, but the host keeps it until onSettled after the linger.
		await until(() => card.textContent?.includes("已收到验证码") === true, "received line");
		expect(codeAnswers[0]).not.toHaveProperty("sessionId");
		// The daemon end broadcast for our own answer must not clear the settled line early.
		await emit(emitEvent, { kind: "code-request-end", seq: 2, sessionId: "session-a", payload: { requestId: "c1" } });
		expect(codeCards(host)).toHaveLength(1);
		await until(() => codeCards(host).length === 0, "linger settle", 400);

		// Cancel: answers immediately and clears the card at once.
		await emit(emitEvent, codeEvent("session-a", "c2"));
		const cancelCard = codeCards(host)[0]!;
		await act(async () => cancelCard.querySelector<HTMLButtonElement>(".gui-cred-cancel")!.click());
		await until(() => codeAnswers.length === 2, "cancel answer");
		expect(codeAnswers[1]).toEqual({ requestId: "c2", action: "cancel" });
		await until(() => codeCards(host).length === 0, "cancel clears");

		// A foreign/end broadcast clears an unanswered card.
		await emit(emitEvent, codeEvent("session-a", "c3"));
		expect(codeCards(host)).toHaveLength(1);
		await emit(emitEvent, { kind: "code-request-end", seq: 3, sessionId: "session-a", payload: { requestId: "c3" } });
		expect(codeCards(host)).toHaveLength(0);
	});

	test("a rejected code.answer keeps the card open with role=alert and does not mark it answered", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, emit: emitEvent } = makeRpc(id => (id === "c-bad" ? "验证码无效，请重试" : undefined));
		const store = makeStore("session-a");
		await act(async () => root.render(view(store, rpc)));
		await emit(emitEvent, codeEvent("session-a", "c-bad"));
		const card = codeCards(host)[0]!;
		await setCodeInput(card, "123456");
		await flush();
		await act(async () => card.querySelector<HTMLButtonElement>(".gui-cred-primary")!.click());
		await until(() => card.querySelector("[role='alert']") !== null, "code error alert");
		expect(card.querySelector("[role='alert']")?.textContent).toContain("验证码无效");
		expect(codeCards(host)).toHaveLength(1);
		// A later end broadcast (timeout/other device) can still drop the unanswered card.
		await emit(emitEvent, {
			kind: "code-request-end",
			seq: 2,
			sessionId: "session-a",
			payload: { requestId: "c-bad" },
		});
		expect(codeCards(host)).toHaveLength(0);
	});

	test("switching sessions drops the pending card and renders the other session's request", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, emit: emitEvent } = makeRpc();
		const a = makeStore("session-a");
		const b = makeStore("session-b");
		await act(async () => root.render(view(a, rpc)));
		await emit(emitEvent, codeEvent("session-a", "c-a"));
		expect(codeCards(host)).toHaveLength(1);
		await act(async () => root.render(view(b, rpc)));
		await flush();
		expect(codeCards(host)).toHaveLength(0);
		await emit(emitEvent, codeEvent("session-b", "c-b"));
		expect(codeCards(host)).toHaveLength(1);
		expect(codeCards(host)[0]?.textContent).toContain("需要一次性验证码");
	});
});

describe("BrowserHandoffCard host wiring", () => {
	function seedSessionTab(sessionId = "session-a", tabId = "bot-tab", url = "https://login.example.com/page"): void {
		managedBrowser.setBrowserSession(sessionId);
		void managedBrowser
			.createTab(url, { tabId, agent: true, agentId: "bot-1", agentName: "Bot", sessionId })
			.catch(() => {});
	}

	test("takeover calls the real managed-tab takeover, opens/focuses the browser panel, done hands back and answers the RPC", async () => {
		const takeoverCalls: Array<string | undefined> = [];
		const handBackCalls: Array<string> = [];
		(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.managedBrowserTakeover = async (
			tabId?: string,
		) => {
			takeoverCalls.push(tabId);
			return {};
		};
		(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.managedBrowserHandBack = async (
			tabId: string,
		) => {
			handBackCalls.push(tabId);
			return {};
		};
		seedSessionTab();
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, handoffAnswers, emit: emitEvent } = makeRpc();
		let expandCalls = 0;
		const store = makeStore("session-a");
		await act(async () => root.render(view(store, rpc, () => expandCalls++)));

		// Foreign session hand-off is ignored.
		await emit(emitEvent, handoffEvent("session-b", "h-foreign"));
		expect(handoffCards(host)).toHaveLength(0);

		await emit(emitEvent, handoffEvent("session-a", "h1"));
		expect(handoffCards(host)).toHaveLength(1);
		const card = handoffCards(host)[0]!;
		expect(card.textContent).toContain("需要接管浏览器");
		expect(card.textContent).toContain("完成验证码后继续");
		expect(card.textContent).toContain("login.example.com");

		// The card only reaches the taken-over state after the real takeover resolves.
		await act(async () => button(card, "接管浏览器").click());
		await until(() => card.textContent?.includes("已接管浏览器") === true, "taken over state");
		expect(takeoverCalls).toEqual(["bot-tab"]);
		expect(expandCalls).toBeGreaterThan(0);
		expect(managedBrowser.getHostState().activeId).toBe("bot-tab");
		expect(handBackCalls).toEqual([]);

		await act(async () => button(card, "处理完了，交还").click());
		await until(() => handoffAnswers.length === 1, "handoff answer");
		expect(handBackCalls).toEqual(["bot-tab"]);
		expect(handoffAnswers).toEqual([{ requestId: "h1", decision: "done" }]);
		expect(handoffAnswers[0]).not.toHaveProperty("sessionId");
		await until(() => card.textContent?.includes("已交还控制") === true, "done settled line");
		await until(() => handoffCards(host).length === 0, "handoff linger settle", 400);
	});

	test("a failed takeover stays in the pending state with an alert, and a retry can proceed", async () => {
		let fail = true;
		const takeoverCalls: Array<string | undefined> = [];
		const handBackCalls: Array<string> = [];
		(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.managedBrowserTakeover = async (
			tabId?: string,
		) => {
			takeoverCalls.push(tabId);
			if (fail) throw new Error("IPC takeover failed");
			return {};
		};
		(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.managedBrowserHandBack = async (
			tabId: string,
		) => {
			handBackCalls.push(tabId);
			return {};
		};
		seedSessionTab("session-a", "bot-tab-2");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, handoffAnswers, emit: emitEvent } = makeRpc();
		const store = makeStore("session-a");
		await act(async () => root.render(view(store, rpc)));

		await emit(emitEvent, handoffEvent("session-a", "h-fail"));
		const card = handoffCards(host)[0]!;
		await act(async () => button(card, "接管浏览器").click());
		await until(() => card.querySelector("[role='alert']") !== null, "takeover alert");
		expect(card.querySelector("[role='alert']")?.textContent).toContain("IPC takeover failed");
		expect(card.textContent).toContain("待接管");
		expect(card.textContent).not.toContain("已接管浏览器");
		expect(button(card, "接管浏览器").disabled).toBe(false);
		expect(handoffAnswers).toEqual([]);

		// Retry succeeds; "skip this time" then hands the tab back and declines.
		fail = false;
		await act(async () => button(card, "接管浏览器").click());
		await until(() => card.textContent?.includes("已接管浏览器") === true, "retry taken over");
		await act(async () => button(card, "跳过这次").click());
		await until(() => handoffAnswers.length === 1, "skip after takeover");
		expect(handBackCalls).toEqual(["bot-tab-2"]);
		expect(handoffAnswers).toEqual([{ requestId: "h-fail", decision: "decline" }]);
	});

	test("skip before takeover answers decline without hand-back; foreign end clears and releases a taken-over tab", async () => {
		const handBackCalls: Array<string> = [];
		(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.managedBrowserHandBack = async (
			tabId: string,
		) => {
			handBackCalls.push(tabId);
			return {};
		};
		seedSessionTab("session-a", "bot-tab-3");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, handoffAnswers, emit: emitEvent } = makeRpc();
		const store = makeStore("session-a");
		await act(async () => root.render(view(store, rpc)));

		await emit(emitEvent, handoffEvent("session-a", "h-skip"));
		const skipCard = handoffCards(host)[0]!;
		await act(async () => button(skipCard, "跳过").click());
		await until(() => handoffAnswers.length === 1, "skip answer");
		expect(handoffAnswers[0]).toEqual({ requestId: "h-skip", decision: "decline" });
		expect(handBackCalls).toEqual([]);
		await until(() => handoffCards(host).length === 0, "skip linger settle", 400);

		// Timeout / another-device end after a takeover releases the tab and clears the card.
		await emit(emitEvent, handoffEvent("session-a", "h-end"));
		const endCard = handoffCards(host)[0]!;
		await act(async () => button(endCard, "接管浏览器").click());
		await until(() => endCard.textContent?.includes("已接管浏览器") === true, "end taken over");
		await emit(emitEvent, {
			kind: "browser-handoff-end",
			seq: 2,
			sessionId: "session-a",
			payload: { requestId: "h-end" },
		});
		expect(handBackCalls).toEqual(["bot-tab-3"]);
		expect(handoffCards(host)).toHaveLength(0);
		expect(handoffAnswers).toHaveLength(1);
	});
});
