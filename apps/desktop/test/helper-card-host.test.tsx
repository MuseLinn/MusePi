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

function helperCards(host: HTMLElement): HTMLElement[] {
	return [...host.querySelectorAll<HTMLElement>(".gui-helper-card")];
}

describe("ChatView helper card wiring (W514)", () => {
	test("events render live cards, update progress, and keep the settled card readable", async () => {
		const sessionId = "sess-helper-live";
		const store = makeStore(sessionId);
		const { rpc, emit } = makeRpc();
		const host = mount(store, rpc);
		await act(async () => {
			emit(
				helperEvent(sessionId, "helper-started", {
					helperId: "h-1",
					name: "Researcher",
					task: "Read the release notes\nand list every security fix.",
					status: "running",
				}),
			);
		});
		await until(() => helperCards(host).length === 1, "helper card");
		const card = helperCards(host)[0]!;
		expect(card.dataset.helperStatus).toBe("running");
		expect(card.textContent).toContain("Researcher");
		expect(card.textContent).toContain("运行中");
		expect(card.querySelector(".gui-helper-summary")?.textContent).toContain("Read the release notes");
		// Duplicate started/replay keeps one card; another helper adds one more.
		await act(async () => {
			emit(
				helperEvent(sessionId, "helper-started", {
					helperId: "h-1",
					name: "Researcher",
					task: "Read the release notes\nand list every security fix.",
					status: "running",
				}),
			);
			emit(
				helperEvent(sessionId, "helper-started", {
					helperId: "h-2",
					name: "Second",
					task: "Check the changelog.",
					status: "running",
				}),
			);
		});
		await flush();
		expect(helperCards(host)).toHaveLength(2);
		// Expand and show live progress.
		await act(async () => (card.querySelector(".gui-helper-toggle") as HTMLButtonElement).click());
		await act(async () => {
			emit(
				helperEvent(sessionId, "helper-updated", {
					helperId: "h-1",
					name: "Researcher",
					task: "Read the release notes\nand list every security fix.",
					status: "running",
					progress: "已读取 2 / 5 个页面",
				}),
			);
		});
		await until(
			() => card.querySelector(".gui-helper-progress")?.textContent?.includes("2 / 5") === true,
			"progress",
		);
		await act(async () => {
			emit(
				helperEvent(sessionId, "helper-completed", {
					helperId: "h-1",
					name: "Researcher",
					task: "Read the release notes\nand list every security fix.",
					status: "completed",
					result: "v1.2.0 fixed CVE-2026-0001.",
				}),
			);
		});
		await until(() => helperCards(host)[0]!.dataset.helperStatus === "completed", "completed status");
		expect(helperCards(host)[0]!.textContent).toContain("v1.2.0 fixed CVE-2026-0001.");
		expect(helperCards(host)[0]!.querySelector(".gui-helper-stop") === null).toBe(true);
		// Invalid payloads and foreign sessions are ignored.
		await act(async () => {
			emit(helperEvent(sessionId, "helper-started", { helperId: "bad", status: "running" }));
			emit(
				helperEvent("other-session", "helper-started", {
					helperId: "foreign",
					name: "Foreign",
					task: "Nope",
					status: "running",
				}),
			);
		});
		await flush();
		expect(helperCards(host)).toHaveLength(2);
		expect(host.textContent).not.toContain("Foreign");
	});

	test("Stop button calls helper.stop with the helper id and session, waits for the stopped event, and surfaces failures", async () => {
		const sessionId = "sess-helper-stop";
		const store = makeStore(sessionId);
		const { rpc, emit, stopCalls, pendingStops } = makeRpc({ failStop: "helper stop failed" });
		const host = mount(store, rpc);
		const payload = { helperId: "h-stop", name: "Runner", task: "Long job", status: "running" };
		await act(async () => emit(helperEvent(sessionId, "helper-started", payload)));
		await until(() => helperCards(host).length === 1, "helper card before stop");
		const card = helperCards(host)[0]!;
		// First stop attempt fails: card stays running, error is announced.
		await act(async () => (card.querySelector(".gui-helper-stop") as HTMLButtonElement).click());
		await until(
			() => card.querySelector(".gui-helper-error")?.textContent?.includes("helper stop failed") === true,
			"stop error",
		);
		expect(stopCalls[0]).toEqual({ helperId: "h-stop", sessionId });
		expect(card.dataset.helperStatus).toBe("running");
		expect((card.querySelector(".gui-helper-stop") as HTMLButtonElement).disabled).toBe(false);

		// Second attempt stays pending: button disabled + Stopping… until host pushes stopped.
		const okRpc = makeRpc({ pendingStop: true });
		const host2 = mount(makeStore("sess-helper-stop2"), okRpc.rpc);
		await act(async () =>
			okRpc.emit(helperEvent("sess-helper-stop2", "helper-started", { ...payload, helperId: "h-stop2" })),
		);
		await until(() => helperCards(host2).length === 1, "second helper card");
		const card2 = helperCards(host2)[0]!;
		await act(async () => (card2.querySelector(".gui-helper-stop") as HTMLButtonElement).click());
		await until(
			() => card2.querySelector(".gui-helper-stop")?.textContent?.includes("停止中") === true,
			"stopping text",
		);
		const stopButton = card2.querySelector(".gui-helper-stop") as HTMLButtonElement;
		expect(stopButton.disabled).toBe(true);
		expect(okRpc.stopCalls[0]).toEqual({ helperId: "h-stop2", sessionId: "sess-helper-stop2" });
		await act(async () =>
			okRpc.emit(
				helperEvent("sess-helper-stop2", "helper-completed", {
					helperId: "h-stop2",
					name: "Runner",
					task: "Long job",
					status: "stopped",
				}),
			),
		);
		await act(async () => okRpc.pendingStops[0]?.resolve());
		await until(() => helperCards(host2)[0]!.dataset.helperStatus === "stopped", "stopped status");
		expect(helperCards(host2)[0]!.querySelector(".gui-helper-stop") === null).toBe(true);
		await act(async () => (helperCards(host2)[0]!.querySelector(".gui-helper-toggle") as HTMLButtonElement).click());
		expect(helperCards(host2)[0]!.textContent).toContain("没有返回结果");
		// A late progress frame never reopens the stopped card.
		await act(async () =>
			okRpc.emit(
				helperEvent("sess-helper-stop2", "helper-updated", {
					helperId: "h-stop2",
					name: "Runner",
					task: "Long job",
					status: "running",
					progress: "late frame",
				}),
			),
		);
		await flush();
		expect(helperCards(host2)[0]!.dataset.helperStatus).toBe("stopped");
	});
});
