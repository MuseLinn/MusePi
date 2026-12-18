/**
 * W510: real ChatView dock wiring for the per-use CredentialUseCard (fill_card /
 * fill_contact confirmation). Emits `credential-use-request` with a stub RPC,
 * measures the card, and checks the `credential.useAnswer` payload.
 */
import type { RpcClient } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, sleep } from "../gui-probe-helpers";

type StreamHandler = (event: Record<string, unknown>) => void;

interface Capture {
	sessionId: string;
	listeners: StreamHandler[];
	useAnswers: Record<string, unknown>[];
}

let current: Capture | null = null;

function entries(): SessionEntry[] {
	return [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-12-18T03:00:00.000Z",
			message: { role: "user", timestamp: 1, content: "帮我下单《银河系漫游指南》，用我存的卡付。" },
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
				content: [{ type: "text", text: "结账页的支付信息已经填好了，先请你确认这一张卡。" }],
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
	return { sessionId, listeners: [], useAnswers: [] };
}

function rpcFor(capture: Capture): RpcClient {
	return {
		request: async (method: string, params?: unknown) => {
			if (method === "credential.useAnswer") {
				capture.useAnswers.push((params ?? {}) as Record<string, unknown>);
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
	await mount(<Stage capture={capture} />, root);
	for (let i = 0; i < 80; i++) {
		if (root.querySelector(".gui-chat-col")) break;
		await sleep(50);
	}
	await sleep(500);
	return capture;
}

function cardEvent(sessionId: string, requestId: string, kind: "card" | "contact" = "card"): Record<string, unknown> {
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

function metrics(): Record<string, unknown> {
	const capture = current;
	const card = document.querySelector<HTMLElement>(".gui-cred-card");
	const action = capture?.useAnswers[0];
	return {
		cardPresent: card !== null,
		cardIsUse: card?.classList.contains("gui-cred-card--use") ?? false,
		cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
		cardOverflow: card ? Math.max(card.scrollWidth - card.clientWidth, 0) : 0,
		titleText: document.querySelector(".gui-cred-title")?.textContent ?? null,
		identityText: document.querySelector(".gui-cred-identity")?.textContent ?? null,
		nameText: document.querySelector(".gui-cred-use-name")?.textContent ?? null,
		summaryText: document.querySelector(".gui-cred-use-summary")?.textContent ?? null,
		fieldsText: document.querySelector(".gui-cred-use-fields")?.textContent ?? null,
		primaryText: document.querySelector(".gui-cred-card .gui-btn-primary")?.textContent?.trim() ?? null,
		cancelText: document.querySelector(".gui-cred-card .gui-cred-cancel")?.textContent?.trim() ?? null,
		settledPresent: document.querySelector(".gui-cred-card--settled") !== null,
		statusText: document.querySelector(".gui-cred-status-text")?.textContent ?? null,
		useAnswerDecision: typeof action?.decision === "string" ? action.decision : null,
		useAnswerRequestId: typeof action?.requestId === "string" ? action.requestId : null,
		useAnswerCount: capture?.useAnswers.length ?? 0,
		useAnswerHasSessionId: action ? Object.hasOwn(action, "sessionId") : false,
		chatOverflow: (() => {
			const col = document.querySelector<HTMLElement>(".gui-chat-col");
			return col ? Math.max(col.scrollWidth - col.clientWidth, 0) : 0;
		})(),
	};
}

export default {
	"w510-credential-use-pending": {
		capture: ".gui-chat-col",
		async render(root) {
			const capture = await mountChat(root, "probe-cred-use-card");
			emit(capture, cardEvent(capture.sessionId, "use-card-1"));
			await sleep(420);
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardIsUse: true,
			cardOverflow: 0,
			titleText: "使用这张卡？",
			identityText: "shop.example.com",
			nameText: "VISA_PERSONAL",
			summaryText: "Visa •••• 4242 · 12/2028",
			primaryText: "允许这次使用",
			cancelText: "不用了",
			useAnswerCount: 0,
		},
	},
	"w510-credential-use-allowed": {
		capture: ".gui-chat-col",
		async render(root) {
			const capture = await mountChat(root, "probe-cred-use-allow");
			emit(capture, cardEvent(capture.sessionId, "use-card-2"));
			await sleep(380);
			await clickText(document.body, ".gui-cred-card--use button.gui-btn-primary", "允许这次使用");
			for (let i = 0; i < 40; i++) {
				if (document.querySelector(".gui-cred-card--settled")) break;
				await sleep(50);
			}
			await sleep(120);
		},
		measure: metrics,
		expect: {
			settledPresent: true,
			statusText: "已允许 · 仅填入当前页面",
			useAnswerDecision: "allow",
			useAnswerRequestId: "use-card-2",
			useAnswerCount: 1,
			useAnswerHasSessionId: false,
		},
	},
	"w510-credential-use-denied": {
		capture: ".gui-chat-col",
		async render(root) {
			const capture = await mountChat(root, "probe-cred-use-deny");
			emit(capture, cardEvent(capture.sessionId, "use-card-3", "contact"));
			await sleep(380);
			await clickText(document.body, ".gui-cred-card--use .gui-cred-cancel", "不用了");
			for (let i = 0; i < 40; i++) {
				if (document.querySelector(".gui-cred-card--settled")) break;
				await sleep(50);
			}
			await sleep(120);
		},
		measure: metrics,
		expect: {
			settledPresent: true,
			statusText: "已拒绝 · 不会写入页面",
			useAnswerDecision: "deny",
			useAnswerRequestId: "use-card-3",
			useAnswerCount: 1,
		},
	},
	"w510-credential-use-contact": {
		capture: ".gui-chat-col",
		async render(root) {
			const capture = await mountChat(root, "probe-cred-use-contact");
			emit(capture, cardEvent(capture.sessionId, "use-contact-1", "contact"));
			await sleep(420);
		},
		measure: metrics,
		expect: {
			cardPresent: true,
			cardIsUse: true,
			cardOverflow: 0,
			titleText: "使用联系人信息？",
			identityText: "shop.example.com",
			nameText: "HOME_ADDRESS",
			summaryText: "Li Lei · address · phone · email",
			primaryText: "允许这次使用",
			cancelText: "不用了",
			useAnswerCount: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
