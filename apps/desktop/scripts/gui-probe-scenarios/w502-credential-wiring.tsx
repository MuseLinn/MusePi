/**
 * W502: real ChatView dock wiring for the W504 credential cards.
 *
 * Emits `code-request` / `browser-handoff` session-stream events into a mounted
 * ChatView with a stub RPC and a real managed-browser host tab, then measures
 * the rendered card, the answer RPC payload, and the real takeover call.
 */
import * as managedBrowser from "@musepi/client-core/src/lib/managed-browser-host";
import type { RpcClient } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, measure, mount, sleep, typeInto } from "../gui-probe-helpers";

type StreamHandler = (event: Record<string, unknown>) => void;

interface Capture {
	sessionId: string;
	listeners: StreamHandler[];
	codeAnswers: Record<string, unknown>[];
	handoffAnswers: Record<string, unknown>[];
	takeoverCalls: string[];
	handBackCalls: string[];
	panelExpandCalls: number;
}

let current: Capture | null = null;

function entries(): SessionEntry[] {
	return [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-12-18T03:00:00.000Z",
			message: {
				role: "user",
				timestamp: 1,
				content: "帮我登录控制台，把账单导出一下。",
			},
		},
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-12-18T03:00:02.000Z",
			message: {
				role: "assistant",
				timestamp: 2,
				provider: "agnes",
				model: "agnes-3.0-flash",
				api: "openai-completions",
				content: [{ type: "text", text: "登录页需要你的短信验证码，填完我继续导出。" }],
				usage: {
					input: 10,
					output: 8,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 18,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
			},
		},
	] as SessionEntry[];
}

function makeCapture(sessionId: string): Capture {
	return {
		sessionId,
		listeners: [],
		codeAnswers: [],
		handoffAnswers: [],
		takeoverCalls: [],
		handBackCalls: [],
		panelExpandCalls: 0,
	};
}

function rpcFor(capture: Capture): RpcClient {
	return {
		request: async (method: string, params?: unknown) => {
			if (method === "code.answer") {
				capture.codeAnswers.push((params ?? {}) as Record<string, unknown>);
				return { ok: true };
			}
			if (method === "browser.handoffAnswer") {
				capture.handoffAnswers.push((params ?? {}) as Record<string, unknown>);
				return { ok: true };
			}
			if (method.startsWith("models.list")) return [];
			if (method === "session.list") return [{ id: capture.sessionId, agentRole: { id: "coder" } }];
			if (method === "settings.get") return {};
			if (method === "git.status" || method === "git.branches") return { error: "not a repository" };
			return {};
		},
		addEventListener: (handler: StreamHandler) => {
			capture.listeners.push(handler);
			return () => {
				const index = capture.listeners.indexOf(handler);
				if (index >= 0) capture.listeners.splice(index, 1);
			};
		},
	} as unknown as RpcClient;
}

function Stage({ capture }: { capture: Capture }): ReactNode {
	const store = new GuiSessionStore(capture.sessionId, { entries: entries(), cursor: 0 }, "C:/workspace");
	const narrow = typeof window !== "undefined" && window.innerWidth < 1000;
	const width = narrow ? Math.min(360, window.innerWidth - 60) : 760;
	return (
		<div style={{ padding: 12, background: "var(--color-background)" }}>
			<div
				className="gui-chat-col"
				style={
					{
						width,
						height: 600,
						display: "flex",
						flexDirection: "column",
						overflow: "hidden",
						borderRadius: 16,
						border: "1px solid var(--border)",
					} as CSSProperties
				}
			>
				<ChatView
					store={store}
					rpc={rpcFor(capture)}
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
					sessionInfoOpen={false}
					onToggleSessionInfo={() => {}}
					onExpandRightPanel={() => {
						capture.panelExpandCalls++;
					}}
				/>
			</div>
		</div>
	);
}

function emit(capture: Capture, event: Record<string, unknown>): void {
	for (const handler of [...capture.listeners]) handler(event);
}

async function mountChat(root: HTMLElement, sessionId: string): Promise<Capture> {
	const capture = makeCapture(sessionId);
	current = capture;
	(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI = {
		managedBrowserTakeover: async (tabId?: string) => {
			capture.takeoverCalls.push(String(tabId ?? ""));
			return {};
		},
		managedBrowserHandBack: async (tabId: string) => {
			capture.handBackCalls.push(String(tabId));
			return {};
		},
		managedBrowserActiveTab: async () => ({ ok: true }),
	};
	await mount(<Stage capture={capture} />, root);
	for (let i = 0; i < 80; i++) {
		if (root.querySelector(".gui-chat-col")) break;
		await sleep(50);
	}
	await sleep(500);
	return capture;
}

async function seedHandoffTab(capture: Capture): Promise<void> {
	for (const tab of [...managedBrowser.getHostState().tabs]) managedBrowser.closeTab(tab.id, { notifyMain: false });
	managedBrowser.setBrowserSession(capture.sessionId);
	void managedBrowser
		.createTab("https://login.example.com/checkout", {
			tabId: "probe-bot-tab",
			agent: true,
			agentId: "bot-1",
			agentName: "Bot",
			sessionId: capture.sessionId,
		})
		.catch(() => {});
	await sleep(200);
}

function metrics(): Record<string, unknown> {
	const capture = current;
	const card = document.querySelector<HTMLElement>(".gui-cred-card");
	const input = document.querySelector<HTMLInputElement>(".gui-cred-code-input");
	const chip = document.querySelector<HTMLElement>(".gui-cred-chip");
	const primary = document.querySelector<HTMLButtonElement>(".gui-cred-card .gui-btn-primary");
	const action = capture?.codeAnswers[0];
	const handoff = capture?.handoffAnswers[0];
	return {
		cardPresent: card !== null,
		cardKind: card?.classList.contains("gui-cred-card--handoff") ? "handoff" : "code",
		cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
		cardOverflow: card ? Math.max(card.scrollWidth - card.clientWidth, 0) : 0,
		titleText: document.querySelector(".gui-cred-title")?.textContent ?? null,
		titleTextNonEmpty: Boolean(document.querySelector(".gui-cred-title")?.textContent?.trim()),
		statusHasReceived: /已收到验证码|Code received/.test(
			document.querySelector(".gui-cred-status-text")?.textContent ?? "",
		),
		identityText: document.querySelector(".gui-cred-identity")?.textContent ?? null,
		chipText: chip?.textContent ?? null,
		chipActive: chip?.classList.contains("gui-cred-chip--active") ?? false,
		primaryText: primary?.textContent?.trim() ?? null,
		inputPresent: input !== null,
		inputFocused: input !== null && document.activeElement === input,
		inputAutocomplete: input?.getAttribute("autocomplete") ?? null,
		settledPresent: document.querySelector(".gui-cred-card--settled") !== null,
		statusText: document.querySelector(".gui-cred-status-text")?.textContent ?? null,
		alertText: document.querySelector(".gui-cred-error[role='alert']")?.textContent ?? null,
		codeAnswerAction: typeof action?.action === "string" ? action.action : null,
		codeAnswerValueLength: typeof action?.value === "string" ? action.value.length : 0,
		codeAnswerHasSessionId: action ? Object.hasOwn(action, "sessionId") : false,
		handoffDecision: typeof handoff?.decision === "string" ? handoff.decision : null,
		handoffAnswerHasSessionId: handoff ? Object.hasOwn(handoff, "sessionId") : false,
		takeoverCalls: capture?.takeoverCalls.length ?? 0,
		takeoverTarget: capture?.takeoverCalls[0] ?? null,
		handBackCalls: capture?.handBackCalls.length ?? 0,
		panelExpandCalls: capture?.panelExpandCalls ?? 0,
		activeTabId: managedBrowser.getHostState().activeId,
		elements: measure(document.body, {
			card: ".gui-cred-card",
			input: ".gui-cred-code-input",
			primary: ".gui-cred-card .gui-btn-primary",
			settled: ".gui-cred-card--settled",
		}),
	};
}

const codeBaseExpect = {
	cardPresent: true,
	cardKind: "code",
	cardOverflow: 0,
	cardWidth: { max: 480 },
	inputPresent: true,
	inputFocused: true,
	inputAutocomplete: "one-time-code",
	alertText: null,
	codeAnswerAction: null,
	codeAnswerValueLength: 0,
	codeAnswerHasSessionId: false,
};

export default {
	"w502-chat-code-form": {
		capture: ".gui-chat-col",
		async render(root: HTMLElement) {
			const capture = await mountChat(root, "probe-code-form");
			emit(capture, {
				kind: "code-request",
				seq: 1,
				sessionId: capture.sessionId,
				payload: {
					requestId: "probe-code-1",
					purpose: "登录 MusePi 控制台需要的一次性验证码",
					origin: "https://login.example.com",
				},
			});
			await sleep(400);
			return undefined;
		},
		measure: metrics,
		expect: { ...codeBaseExpect, titleTextNonEmpty: true, identityText: "login.example.com" },
	},
	"w502-chat-code-received": {
		capture: ".gui-chat-col",
		async render(root: HTMLElement) {
			const capture = await mountChat(root, "probe-code-received");
			emit(capture, {
				kind: "code-request",
				seq: 1,
				sessionId: capture.sessionId,
				payload: {
					requestId: "probe-code-2",
					purpose: "登录 MusePi 控制台需要的一次性验证码",
					origin: "https://login.example.com",
				},
			});
			await sleep(350);
			const input = document.querySelector<HTMLInputElement>(".gui-cred-code-input");
			if (input) {
				await typeInto(input, "12-34 56");
				await sleep(100);
			}
			await clickText(document.body, ".gui-cred-card button.gui-btn-primary", "填入并继续");
			for (let i = 0; i < 40; i++) {
				if (document.querySelector(".gui-cred-card--settled")) break;
				await sleep(50);
			}
			await sleep(150);
			return undefined;
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardKind: "code",
			settledPresent: true,
			cardOverflow: 0,
			codeAnswerAction: "save",
			codeAnswerValueLength: 6,
			codeAnswerHasSessionId: false,
			statusHasReceived: true,
		},
	},
	"w502-chat-handoff-pending": {
		capture: ".gui-chat-col",
		async render(root: HTMLElement) {
			const capture = await mountChat(root, "probe-handoff-pending");
			await seedHandoffTab(capture);
			emit(capture, {
				kind: "browser-handoff",
				seq: 1,
				sessionId: capture.sessionId,
				payload: {
					requestId: "probe-handoff-1",
					reason: "请完成登录页的人机验证，然后继续导出账单",
					origin: "https://login.example.com",
					botId: "bot-1",
				},
			});
			await sleep(400);
			return undefined;
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardKind: "handoff",
			cardOverflow: 0,
			cardWidth: { max: 480 },
			identityText: "login.example.com",
			chipActive: false,
			takeoverCalls: 0,
			handBackCalls: 0,
			handoffDecision: null,
		},
	},
	"w502-chat-handoff-taken": {
		capture: ".gui-chat-col",
		async render(root: HTMLElement) {
			const capture = await mountChat(root, "probe-handoff-taken");
			await seedHandoffTab(capture);
			emit(capture, {
				kind: "browser-handoff",
				seq: 1,
				sessionId: capture.sessionId,
				payload: {
					requestId: "probe-handoff-2",
					reason: "请完成登录页的人机验证，然后继续导出账单",
					origin: "https://login.example.com",
					botId: "bot-1",
				},
			});
			await sleep(350);
			await clickText(
				document.body,
				".gui-cred-card--handoff button.gui-btn-primary",
				"接管浏览器",
			);
			for (let i = 0; i < 40; i++) {
				if (document.querySelector(".gui-cred-chip--active")) break;
				await sleep(50);
			}
			await sleep(200);
			return undefined;
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardKind: "handoff",
			cardOverflow: 0,
			identityText: "login.example.com",
			chipActive: true,
			takeoverCalls: 1,
			takeoverTarget: "probe-bot-tab",
			activeTabId: "probe-bot-tab",
			panelExpandCalls: { min: 1 },
			handBackCalls: 0,
			handoffDecision: null,
		},
	},
} satisfies Record<string, GuiScenario>;
