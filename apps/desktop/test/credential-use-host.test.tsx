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
			if (method === "credential.useAnswer") {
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

function useEvent(sessionId: string, requestId: string, kind: "card" | "contact" = "card"): StreamEvent {
	return {
		kind: "credential-use-request",
		seq: 1,
		sessionId,
		payload:
			kind === "card"
				? {
						requestId,
						kind: "card",
						name: "VISA_PERSONAL",
						origin: "https://shop.example.com",
						summary: "Visa •••• 4242 · 12/2028",
						fields: ["Card number", "Expiry", "Security code", "Name on card", "Billing postal code"],
					}
				: {
						requestId,
						kind: "contact",
						name: "HOME_ADDRESS",
						origin: "https://shop.example.com",
						summary: "Li Lei · address · phone · email",
						fields: ["Name", "Email", "Phone", "Address line 1", "City", "Postal code"],
					},
	};
}

function cardEls(host: HTMLElement): HTMLElement[] {
	return [...host.querySelectorAll<HTMLElement>(".gui-cred-card--use")];
}

function button(scope: HTMLElement, text: string): HTMLButtonElement {
	const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

describe("CredentialUseCard host wiring (W510)", () => {
	test("only the current session's request renders; allow and deny answer credential.useAnswer", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, answers, emit } = makeRpc();
		await act(async () => root.render(view(makeStore("session-a"), rpc)));

		// A foreign session's request never shows in this chat.
		await emit(useEvent("session-b", "foreign"));
		expect(cardEls(host)).toHaveLength(0);

		// The current session's card request renders the confirmation card.
		await emit(useEvent("session-a", "u1"));
		expect(cardEls(host)).toHaveLength(1);
		const card = cardEls(host)[0]!;
		expect(card.getAttribute("aria-label")).toBe("使用这张卡？");
		expect(card.textContent).toContain("shop.example.com");
		expect(card.textContent).toContain("VISA_PERSONAL");
		expect(card.textContent).toContain("Visa •••• 4242 · 12/2028");
		expect(card.textContent).toContain("将填入：");
		expect(card.textContent).toContain("Card number · Expiry · Security code");
		expect(card.textContent).not.toContain("4242424242424242");

		// Allow answers with { requestId, decision: "allow" } and shows the settled line.
		await act(async () => button(card, "允许这次使用").click());
		await flush();
		expect(answers).toEqual([{ requestId: "u1", decision: "allow" }]);
		expect(host.textContent).toContain("已允许 · 仅填入当前页面");
		expect(cardEls(host)).toHaveLength(0);

		// A second request asks again (no always-allow) — contact kind this time.
		await emit(useEvent("session-a", "u2", "contact"));
		const contactCard = cardEls(host)[0]!;
		expect(contactCard.getAttribute("aria-label")).toBe("使用联系人信息？");
		expect(contactCard.textContent).toContain("HOME_ADDRESS");
		expect(contactCard.textContent).toContain("Li Lei · address · phone · email");
		await act(async () => button(contactCard, "不用了").click());
		await flush();
		expect(answers.at(-1)).toEqual({ requestId: "u2", decision: "deny" });
		expect(host.textContent).toContain("已拒绝 · 不会写入页面");
		expect(cardEls(host)).toHaveLength(0);
	});

	test("a request ended by another device or timeout clears the card without answering", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		const { rpc, answers, emit } = makeRpc();
		await act(async () => root.render(view(makeStore("session-a"), rpc)));
		await emit(useEvent("session-a", "u3"));
		expect(cardEls(host)).toHaveLength(1);
		await emit({ kind: "credential-use-request-end", seq: 2, sessionId: "session-a", payload: { requestId: "u3" } });
		expect(cardEls(host)).toHaveLength(0);
		expect(answers).toEqual([]);
	});
});
