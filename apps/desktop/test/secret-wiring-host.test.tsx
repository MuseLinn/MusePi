import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { invalidateGitStatus } from "@musepi/client-core/src/lib/git-status-cache";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient, StreamEvent } from "../src/lib/rpc";

// W520: the real ChatView must carry every SecretRequestPayload field onto the
// card and every SecretAnswer field back through `secret.answer`.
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
	invalidateGitStatus();
	localStorage.clear();
	document.body.innerHTML = "";
});

function makeRpc(): {
	rpc: RpcClient;
	answers: Record<string, unknown>[];
	emit(event: StreamEvent): void;
} {
	const answers: Record<string, unknown>[] = [];
	const listeners = new Set<(event: StreamEvent) => void>();
	const rpc = {
		request: async (method: string, params?: unknown) => {
			if (method === "secret.answer") {
				answers.push({ ...(params as Record<string, unknown>) });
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
		emit: event => {
			for (const handler of listeners) handler(event);
		},
	};
}

function makeStore(sessionId: string): GuiSessionStore {
	const store = new GuiSessionStore(sessionId, { entries: [], cursor: 0 }, "C:/workspace");
	stores.add(store);
	return store;
}

function view(store: GuiSessionStore, rpc: RpcClient): ReturnType<typeof ChatView> {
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

interface Harness {
	host: HTMLElement;
	answers: Record<string, unknown>[];
	send(payload: Record<string, unknown>): Promise<void>;
}

async function mountChat(): Promise<Harness> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const { rpc, answers, emit } = makeRpc();
	const store = makeStore("session-a");
	await act(async () => root.render(view(store, rpc)));
	await flush();
	return {
		host,
		answers,
		send: async payload => {
			await act(async () =>
				emit({ kind: "secret-request", seq: 1, sessionId: "session-a", payload } as unknown as StreamEvent),
			);
			await flush();
		},
	};
}

function card(host: HTMLElement): HTMLElement {
	const found = host.querySelector<HTMLElement>(".gui-secret-card");
	if (!found) throw new Error("no secret card rendered");
	return found;
}

function button(scope: ParentNode, text: string): HTMLButtonElement {
	const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

function input(scope: ParentNode, selector: string): HTMLInputElement {
	const found = scope.querySelector<HTMLInputElement>(selector);
	if (!found) throw new Error(`no input ${selector}`);
	return found;
}

async function typeInto(field: HTMLInputElement, value: string): Promise<void> {
	const key = Object.keys(field).find(name => name.startsWith("__reactProps$"));
	const props = (field as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[key!];
	if (!props?.onChange) throw new Error("input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(field, value);
	await act(async () => props.onChange!({ target: field }));
	await flush(2);
}

describe("ChatView secret-request wiring — login fields and bot grant", () => {
	test("renders bot grant, extra fields, alsoOn, help link, provider hint and alternatives; save answers with bots + login extras/alsoOn", async () => {
		const { host, answers, send } = await mountChat();
		await send({
			requestId: "login-1",
			name: "IEEE_ACCOUNT",
			purpose: "Sign in to check the submission status.",
			kind: "login",
			delivery: "env",
			site: "author.ieee.org",
			helpUrl: "https://author.ieee.org/login",
			providerHint: "还没有保存的登录。",
			botId: "bot-researcher",
			botName: "Researcher",
			extraFields: [{ label: "PIN" }, { label: "会员号", hidden: false }],
			alsoOn: ["https://sso.example.org", "https://accounts.example.org:8443"],
			alternatives: [
				{ name: "IEEE_OLD", purpose: "older login", site: "author.ieee.org", username: "li@example.com" },
			],
		});

		const root = card(host);
		// Bot grant arrives with the friendly name and defaults to just this bot.
		const botRow = root.querySelector<HTMLElement>("[data-secret-bot-row]");
		expect(botRow !== null).toBe(true);
		const botOnly = button(botRow!, "仅 Researcher");
		expect(botOnly.getAttribute("aria-checked")).toBe("true");
		expect(button(botRow!, "所有 Bot").getAttribute("aria-checked")).toBe("false");
		// W521: the bot card has no workbench scope row.
		expect(root.querySelector(".gui-secret-scope-row") === null).toBe(true);
		expect(root.textContent).not.toContain("谁可以使用");

		// Extra fields arrive in payload order with their masking choices.
		const extras = [...root.querySelectorAll<HTMLElement>("[data-secret-extra-field]")];
		expect(extras.map(extra => extra.getAttribute("data-secret-extra-field"))).toEqual(["PIN", "会员号"]);
		expect(input(extras[0]!, "input").type).toBe("password");
		expect(input(extras[1]!, "input").type).toBe("text");

		// Also-on origins, help link, provider hint and saved alternatives are all present.
		expect([...root.querySelectorAll(".gui-secret-alsoon-chip")].map(chip => chip.textContent)).toEqual([
			"sso.example.org",
			"accounts.example.org:8443",
		]);
		expect(root.querySelector<HTMLAnchorElement>(".gui-secret-help")?.getAttribute("href")).toBe(
			"https://author.ieee.org/login",
		);
		expect(root.querySelector("[data-secret-provider-hint]")?.textContent).toBe("还没有保存的登录。");
		expect(root.querySelector(".gui-secret-alt-chip")?.textContent).toContain("IEEE_OLD");

		await typeInto(input(root, '[id$="-username"]'), "li@example.com");
		await typeInto(input(root, '[id$="-password"]'), "pw-value-123");
		await typeInto(input(root, '[data-secret-field="extra-0"]'), "4321");
		await typeInto(input(root, '[data-secret-field="extra-1"]'), "M-7788");
		await act(async () => button(root, "保存登录").click());
		await flush();

		expect(answers).toEqual([
			{
				requestId: "login-1",
				action: "save",
				value: "pw-value-123",
				scope: "all",
				bots: ["bot-researcher"],
				login: {
					site: "author.ieee.org",
					username: "li@example.com",
					extraFields: [
						{ label: "PIN", value: "4321", hidden: true },
						{ label: "会员号", value: "M-7788", hidden: false },
					],
					alsoOn: ["https://sso.example.org", "https://accounts.example.org:8443"],
				},
			},
		]);
	});
});

describe("ChatView secret-request wiring — allow, card and contact", () => {
	test("allow card keeps login/bot wording, does not send bots, and a picked alternative forwards picked", async () => {
		const { host, answers, send } = await mountChat();
		await send({
			requestId: "allow-1",
			name: "IEEE_ACCOUNT",
			purpose: "Sign in to the portal.",
			kind: "allow",
			delivery: "env",
			site: "author.ieee.org",
			botId: "bot-researcher",
			botName: "Researcher",
			alternatives: [{ name: "IEEE_OLD", purpose: "older login", site: "author.ieee.org" }],
		});
		const root = card(host);
		expect(root.querySelector(".gui-secret-title")?.textContent).toBe("允许使用这个已保存的登录");
		expect(root.querySelector("[data-secret-allow-bot]")?.textContent).toContain("Researcher");
		expect(root.querySelector("[data-secret-bot-row]") === null).toBe(true);

		const chip = root.querySelector<HTMLButtonElement>(".gui-secret-alt-chip");
		expect(chip !== null).toBe(true);
		await act(async () => chip!.click());
		await flush();
		expect(answers).toEqual([{ requestId: "allow-1", action: "allow", picked: "IEEE_OLD" }]);
	});

	test("card form arrives with billing contacts and bot grant; saving forwards the card object, scope all and bots [botId]", async () => {
		const { host, answers, send } = await mountChat();
		await send({
			requestId: "card-1",
			name: "VISA_PERSONAL",
			purpose: "Buy a book.",
			kind: "card",
			delivery: "env",
			billingContacts: ["HOME", "WORK"],
			billing: "HOME",
			botId: "bot-researcher",
			botName: "Researcher",
		});
		const root = card(host);
		expect(root.querySelector('[data-secret-form="card"]') !== null).toBe(true);
		expect(root.querySelector(".gui-select-trigger")?.textContent).toContain("HOME");
		// W523: a bot card keeps only the bot grant row, never the scope picker.
		expect(root.querySelector(".gui-secret-scope-row") === null).toBe(true);
		const botRow = root.querySelector<HTMLElement>("[data-secret-bot-row]");
		expect(botRow !== null).toBe(true);
		expect(button(botRow!, "仅 Researcher").getAttribute("aria-checked")).toBe("true");
		expect(button(botRow!, "所有 Bot").getAttribute("aria-checked")).toBe("false");

		await typeInto(input(root, '[data-secret-field="card-number"]'), "4242 4242 4242 4242");
		await typeInto(input(root, '[data-secret-field="card-exp-month"]'), "12");
		await typeInto(input(root, '[data-secret-field="card-exp-year"]'), "2028");
		await typeInto(input(root, '[data-secret-field="card-cvc"]'), "123");
		await act(async () => button(root, "保存支付卡").click());
		await flush();

		expect(answers).toEqual([
			{
				requestId: "card-1",
				action: "save",
				scope: "all",
				bots: ["bot-researcher"],
				card: {
					number: "4242424242424242",
					expMonth: 12,
					expYear: 2028,
					cvc: "123",
					billing: "HOME",
				},
			},
		]);
	});

	test("contact form arrives with bot grant; saving forwards the contact object with the chosen All bots grant", async () => {
		const { host, answers, send } = await mountChat();
		await send({
			requestId: "contact-1",
			name: "HOME_ADDRESS",
			purpose: "Shipping address.",
			kind: "contact",
			delivery: "env",
			billingContacts: ["HOME"],
			botId: "bot-researcher",
			botName: "Researcher",
		});
		const root = card(host);
		expect(root.querySelector('[data-secret-form="contact"]') !== null).toBe(true);
		expect(root.querySelector(".gui-secret-scope-row") === null).toBe(true);
		const botRow = root.querySelector<HTMLElement>("[data-secret-bot-row]");
		expect(botRow !== null).toBe(true);
		await act(async () => button(botRow!, "所有 Bot").click());
		await flush();
		expect(button(botRow!, "所有 Bot").getAttribute("aria-checked")).toBe("true");

		await typeInto(input(root, '[data-secret-field="contact-name"]'), "Li Lei");
		await typeInto(input(root, '[data-secret-field="contact-email"]'), "lilei@example.com");
		await typeInto(input(root, '[data-secret-field="contact-line1"]'), "No. 1 Main Street");
		await act(async () => button(root, "保存联系人").click());
		await flush();

		expect(answers).toEqual([
			{
				requestId: "contact-1",
				action: "save",
				scope: "all",
				bots: "all",
				contact: { name: "Li Lei", email: "lilei@example.com", line1: "No. 1 Main Street" },
			},
		]);
	});
});

describe("ChatView secret-answer wiring — delivery, http, bots and scope", () => {
	test("HTTP fill shows origins/header note, hides the scope row, accepts All bots, and answers with delivery + http + bots + scope all", async () => {
		const { host, answers, send } = await mountChat();
		await send({
			requestId: "http-1",
			name: "HTTP_API",
			purpose: "Call the API.",
			kind: "fill",
			delivery: "http",
			http: {
				scheme: "header",
				header: "X-API-Key",
				origins: ["https://api.example.com", "https://admin.example.com"],
			},
			botId: "bot-researcher",
			botName: "Researcher",
		});
		const root = card(host);
		expect(root.querySelector(".gui-secret-identity")?.textContent).toBe(
			"https://api.example.com、https://admin.example.com",
		);
		expect(root.querySelector(".gui-secret-private-note")?.textContent).toContain("（X-API-Key）");
		const botRow = root.querySelector<HTMLElement>("[data-secret-bot-row]");
		expect(botRow !== null).toBe(true);
		// W521: bot cards show only the bot grant; scope stays "all" and is not asked.
		expect(root.querySelector(".gui-secret-scope-row") === null).toBe(true);
		expect(root.textContent).not.toContain("仅本工作区");
		await act(async () => button(botRow!, "所有 Bot").click());
		await flush();

		await typeInto(input(root, ".gui-secret-inputrow input"), "api-key-value");
		await act(async () => button(root, "保存").click());
		await flush();

		expect(answers).toEqual([
			{
				requestId: "http-1",
				action: "save",
				value: "api-key-value",
				scope: "all",
				delivery: "http",
				http: {
					scheme: "header",
					header: "X-API-Key",
					origins: ["https://api.example.com", "https://admin.example.com"],
				},
				bots: "all",
			},
		]);
	});

	test("plain env fill forwards its delivery and the default bot-only grant", async () => {
		const { host, answers, send } = await mountChat();
		await send({
			requestId: "fill-1",
			name: "DEPLOY_KEY",
			purpose: "Sign the release.",
			kind: "fill",
			delivery: "env",
			botId: "bot-researcher",
			botName: "Researcher",
		});
		const root = card(host);
		expect(root.querySelector(".gui-secret-scope-row") === null).toBe(true);
		await typeInto(input(root, ".gui-secret-inputrow input"), "deploy-key-value");
		await act(async () => button(root, "保存").click());
		await flush();

		expect(answers).toEqual([
			{
				requestId: "fill-1",
				action: "save",
				value: "deploy-key-value",
				scope: "all",
				delivery: "env",
				bots: ["bot-researcher"],
			},
		]);
	});
});
