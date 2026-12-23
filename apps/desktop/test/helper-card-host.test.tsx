import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { invalidateGitStatus } from "@musepi/client-core/src/lib/git-status-cache";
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

async function until(probe: () => boolean, label: string, ticks = 240): Promise<void> {
	for (let index = 0; index < ticks; index++) {
		if (probe()) return;
		await flush(1);
	}
	throw new Error(`until(${label}) timed out`);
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

function makeRpc(options: { failStop?: string; pendingStop?: boolean } = {}): {
	rpc: RpcClient;
	stopCalls: Record<string, unknown>[];
	pendingStops: Array<{ resolve: () => void; reject: (error: Error) => void }>;
	emit(event: StreamEvent): void;
} {
	const stopCalls: Record<string, unknown>[] = [];
	const pendingStops: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
	const listeners = new Set<(event: StreamEvent) => void>();
	const rpc = {
		request: async (method: string, params?: unknown) => {
			if (method === "helper.stop") {
				stopCalls.push(params as Record<string, unknown>);
				if (options.failStop) throw new Error(options.failStop);
				if (options.pendingStop) {
					return await new Promise((resolve, reject) =>
						pendingStops.push({ resolve: () => resolve({ ok: true }), reject }),
					);
				}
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
		stopCalls,
		pendingStops,
		emit: event => {
			for (const handler of listeners) handler(event);
		},
	};
}

function mount(store: GuiSessionStore, rpc: RpcClient): HTMLElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	act(() => {
		root.render(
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
			/>,
		);
	});
	return host;
}

function makeStore(sessionId: string): GuiSessionStore {
	const store = new GuiSessionStore(sessionId, { entries: [], cursor: 0 }, "C:/workspace");
	stores.add(store);
	return store;
}

function helperEvent(
	sessionId: string,
	kind: "helper-started" | "helper-updated" | "helper-completed",
	payload: Record<string, unknown>,
): StreamEvent {
	return { kind, seq: 0, sessionId, payload } as StreamEvent;
}

function helperPodButton(host: HTMLElement): HTMLButtonElement | null {
	return host.querySelector<HTMLButtonElement>('button.gui-island-pod[data-pod="helpers"]');
}

function helperIslandRows(host: HTMLElement): HTMLElement[] {
	return [...host.querySelectorAll<HTMLElement>(".gui-island-helper")];
}

describe("ChatView helper convergence to Agent Island", () => {
	test("running helpers appear in the top Agent Island pod (never stacked above the composer) and clear once settled", async () => {
		const sessionId = "sess-helper-island";
		const store = makeStore(sessionId);
		const { rpc, emit } = makeRpc();
		const host = mount(store, rpc);

		await act(async () => {
			emit(
				helperEvent(sessionId, "helper-started", {
					helperId: "h-1",
					name: "Researcher",
					task: "Read the release notes",
					status: "running",
				}),
			);
			emit(
				helperEvent(sessionId, "helper-started", {
					helperId: "h-2",
					name: "Verifier",
					task: "Check changelog",
					status: "running",
				}),
			);
		});

		await until(() => host.textContent?.includes("2/4 后台帮手运行中") === true, "island helper count");
		expect(host.querySelector(".gui-helper-stack") === null).toBe(true);

		const toggle =
			helperPodButton(host) ??
			[...host.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.includes("2/4")) ??
			null;
		expect(toggle !== null).toBe(true);
		await act(async () => {
			toggle?.click();
		});

		await until(() => helperIslandRows(host).length === 2, "expanded helper rows");

		await act(async () => {
			emit(
				helperEvent(sessionId, "helper-updated", {
					helperId: "h-1",
					name: "Researcher",
					task: "Read the release notes",
					status: "running",
					progress: "已读取 2 / 5 个页面",
				}),
			);
		});
		await until(() => host.textContent?.includes("2 / 5") === true, "helper live progress");

		// Settle both helpers: pod disappears and composer stays clean.
		await act(async () => {
			emit(
				helperEvent(sessionId, "helper-completed", {
					helperId: "h-1",
					name: "Researcher",
					task: "Read the release notes",
					status: "completed",
					result: "Done.",
				}),
			);
			emit(
				helperEvent(sessionId, "helper-completed", {
					helperId: "h-2",
					name: "Verifier",
					task: "Check changelog",
					status: "stopped",
				}),
			);
		});
		await until(() => host.textContent?.includes("后台帮手运行中") === false, "island pod cleared");
		expect(host.querySelector(".gui-helper-stack") === null).toBe(true);
	});

	test("Stop button in the island calls helper.stop and surfaces failures without losing the row", async () => {
		const sessionId = "sess-helper-island-stop";
		const store = makeStore(sessionId);
		const { rpc, emit, stopCalls } = makeRpc({ failStop: "island stop failed" });
		const host = mount(store, rpc);

		await act(async () => {
			emit(
				helperEvent(sessionId, "helper-started", {
					helperId: "h-stop",
					name: "Runner",
					task: "Long job",
					status: "running",
				}),
			);
		});
		await until(() => host.textContent?.includes("1/4 后台帮手运行中") === true, "1/4 pod");
		const toggle =
			helperPodButton(host) ??
			[...host.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.includes("1/4")) ??
			null;
		await act(async () => {
			toggle?.click();
		});
		await until(() => host.querySelector(".gui-island-helper-stop") !== null, "stop button");
		await act(async () => {
			(host.querySelector(".gui-island-helper-stop") as HTMLButtonElement).click();
		});
		await until(
			() => host.querySelector(".gui-island-helper-error")?.textContent?.includes("island stop failed") === true,
			"stop error",
		);
		expect(stopCalls[0]).toEqual({ helperId: "h-stop", sessionId });
	});
});
