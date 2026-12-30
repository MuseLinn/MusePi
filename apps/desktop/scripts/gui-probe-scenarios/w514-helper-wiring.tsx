/**
 * W514: real ChatView wiring for background bot helpers (`HelperCard`, W515).
 *
 * Emits helper-started / helper-updated / helper-completed session-stream
 * events into a mounted ChatView with a stub RPC, clicks the real Stop helper
 * button and measures the rendered stack/cards.
 */
import type { RpcClient } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

type StreamHandler = (event: Record<string, unknown>) => void;

interface Capture {
	sessionId: string;
	listeners: StreamHandler[];
	stopCalls: Record<string, unknown>[];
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
				content: "帮我查一下最近三次发布说明里涉及安全修复的条目，把版本和影响范围列出来。",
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
				content: [{ type: "text", text: "我先派一个后台帮手去翻发布说明，同时继续和你核对范围。" }],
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

function rpcFor(capture: Capture): RpcClient {
	return {
		request: async (method: string, params?: unknown) => {
			if (method === "helper.stop") {
				capture.stopCalls.push((params ?? {}) as Record<string, unknown>);
				return { ok: true, status: "stopped" };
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
						height: 640,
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
	const capture: Capture = { sessionId, listeners: [], stopCalls: [] };
	current = capture;
	await mount(<Stage capture={capture} />, root);
	for (let i = 0; i < 80; i++) {
		if (root.querySelector(".gui-chat-col")) break;
		await sleep(50);
	}
	await sleep(500);
	return capture;
}

async function waitFor(predicate: () => boolean, ticks = 40): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		if (predicate()) return;
		await sleep(50);
	}
}

function helperPayload(
	helperId: string,
	name: string,
	task: string,
	status: string,
	extra: Record<string, unknown> = {},
): Record<string, unknown> {
	return { helperId, name, task, status, ...extra };
}

function metrics(): Record<string, unknown> {
	const cards = [...document.querySelectorAll<HTMLElement>(".gui-helper-card")];
	const first = cards[0];
	const stack = document.querySelector<HTMLElement>(".gui-helper-stack");
	const stop = first?.querySelector<HTMLButtonElement>(".gui-helper-stop");
	return {
		stackPresent: stack !== null,
		cardCount: cards.length,
		firstStatus: first?.dataset.helperStatus ?? null,
		firstExpanded: first?.querySelector(".gui-helper-toggle")?.getAttribute("aria-expanded") === "true",
		firstName: first?.querySelector(".gui-helper-name")?.textContent ?? null,
		firstStatusText: first?.querySelector(".gui-helper-status-text")?.textContent ?? null,
		completeResult: first?.querySelector(".gui-helper-result")?.textContent ?? null,
		progressText: first?.querySelector(".gui-helper-progress")?.textContent ?? null,
		stoppedNote: first?.querySelector(".gui-helper-note")?.textContent ?? null,
		stopPresent: Boolean(stop),
		stackWidth: stack ? Math.round(stack.getBoundingClientRect().width) : 0,
		cardWidths: cards.map(card => Math.round(card.getBoundingClientRect().width)),
		cardOverflow: cards.reduce((max, card) => Math.max(max, card.scrollWidth - card.clientWidth), 0),
		cardsOverflowX: cards
			.map(card => Math.round(card.getBoundingClientRect().right - (stack?.getBoundingClientRect().right ?? 0)))
			.filter(v => v > 1).length,
		stopCalls: current?.stopCalls.length ?? 0,
		stopCallHasSessionId: Boolean(current?.stopCalls[0] && Object.hasOwn(current.stopCalls[0], "sessionId")),
		stopCallHelperId: typeof current?.stopCalls[0]?.helperId === "string" ? current?.stopCalls[0]?.helperId : null,
	};
}

const LONG_TASK =
	"查看最近三次发布说明，整理出所有涉及安全修复的条目，并标注对应版本与影响范围。\n第二段：只报告有证据的条目，忽略没有出处的转述。";

export default {
	"w514-helper-running": {
		capture: ".gui-chat-col",
		async render(root: HTMLElement) {
			const capture = await mountChat(root, "probe-helper-running");
			emit(capture, {
				kind: "helper-started",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h1", "Researcher", LONG_TASK, "running"),
			});
			emit(capture, {
				kind: "helper-updated",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h1", "Researcher", LONG_TASK, "running", {
					progress: "已读取 2 / 5 个页面，正在核对变更记录…",
				}),
			});
			await sleep(350);
			return undefined;
		},
		measure: metrics,
		expect: {
			stackPresent: true,
			cardCount: 1,
			firstStatus: "running",
			firstName: "Researcher",
			stopPresent: true,
			cardOverflow: 0,
			cardsOverflowX: 0,
			stackWidth: { min: 250, max: 780 },
			stopCalls: 0,
		},
	},
	"w514-helper-stopped": {
		capture: ".gui-chat-col",
		async render(root: HTMLElement) {
			const capture = await mountChat(root, "probe-helper-stopped");
			emit(capture, {
				kind: "helper-started",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h2", "Runner", LONG_TASK, "running"),
			});
			await sleep(250);
			document.querySelector<HTMLButtonElement>(".gui-helper-stop")?.click();
			await waitFor(() => capture.stopCalls.length > 0);
			emit(capture, {
				kind: "helper-completed",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h2", "Runner", LONG_TASK, "stopped"),
			});
			await waitFor(
				() => document.querySelector<HTMLElement>(".gui-helper-card")?.dataset.helperStatus === "stopped",
			);
			document.querySelector<HTMLButtonElement>(".gui-helper-toggle")?.click();
			await sleep(250);
			return undefined;
		},
		measure: metrics,
		expect: {
			stackPresent: true,
			cardCount: 1,
			firstStatus: "stopped",
			firstExpanded: true,
			stopPresent: false,
			stopCalls: 1,
			stopCallHasSessionId: true,
			stopCallHelperId: "probe-h2",
			cardOverflow: 0,
			cardsOverflowX: 0,
		},
	},
	"w514-helper-completed": {
		capture: ".gui-chat-col",
		async render(root: HTMLElement) {
			const capture = await mountChat(root, "probe-helper-completed");
			emit(capture, {
				kind: "helper-started",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h3", "Researcher", LONG_TASK, "running"),
			});
			emit(capture, {
				kind: "helper-updated",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h3", "Researcher", LONG_TASK, "running", {
					progress: "已读取 5 / 5 个页面",
				}),
			});
			emit(capture, {
				kind: "helper-completed",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h3", "Researcher", LONG_TASK, "completed", {
					result: "当前发布说明里涉及安全修复的版本是 v1.2.4 与 v1.3.1；已核对对应的 CVE 条目。",
				}),
			});
			await waitFor(
				() => document.querySelector<HTMLElement>(".gui-helper-card")?.dataset.helperStatus === "completed",
			);
			document.querySelector<HTMLButtonElement>(".gui-helper-toggle")?.click();
			await sleep(250);
			return undefined;
		},
		measure: metrics,
		expect: {
			stackPresent: true,
			cardCount: 1,
			firstStatus: "completed",
			firstExpanded: true,
			stopPresent: false,
			completeResult: "当前发布说明里涉及安全修复的版本是 v1.2.4 与 v1.3.1；已核对对应的 CVE 条目。",
			cardOverflow: 0,
			cardsOverflowX: 0,
		},
	},
	"w514-helper-two": {
		capture: ".gui-chat-col",
		async render(root: HTMLElement) {
			const capture = await mountChat(root, "probe-helper-two");
			emit(capture, {
				kind: "helper-started",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h4", "Researcher", LONG_TASK, "running"),
			});
			emit(capture, {
				kind: "helper-started",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h5", "Reviewer", "复核变更记录并给第二意见。", "running"),
			});
			emit(capture, {
				kind: "helper-completed",
				seq: 0,
				sessionId: capture.sessionId,
				payload: helperPayload("probe-h5", "Reviewer", "复核变更记录并给第二意见。", "completed", {
					result: "没有问题，证据一致。",
				}),
			});
			await sleep(350);
			return undefined;
		},
		measure: metrics,
		expect: {
			stackPresent: true,
			cardCount: 2,
			firstStatus: "running",
			stopPresent: true,
			cardOverflow: 0,
			cardsOverflowX: 0,
			stackWidth: { min: 250, max: 780 },
		},
	},
} satisfies Record<string, GuiScenario>;
