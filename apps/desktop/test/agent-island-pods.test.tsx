import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { jobsIslandPod, todoIslandPod } from "@musepi/client-ui-agents/src/client/island-pods";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * The agent island carries session status as pods (todo board, background jobs,
 * a pending approval) instead of the docks that used to sit above the composer.
 * These assertions are structural (happy-dom lays nothing out):
 *  - a pod appears only while it has something to say, with the count/label the
 *    reader needs;
 *  - only ONE pod's panel is open at a time, and Escape closes it;
 *  - the composer's old status docks are gone, because the island is now their
 *    single home.
 */

function todoEntries(status: "in_progress" | "completed", second: "pending" | "completed" = "pending"): SessionEntry[] {
	return [
		{
			type: "message",
			id: "user-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", timestamp: 1, content: "ship it" },
		},
		{
			type: "message",
			id: "assistant-1",
			parentId: "user-1",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: { role: "assistant", timestamp: 2, content: [{ type: "text", text: "on it" }] },
		},
		{
			type: "message",
			id: "tool-1",
			parentId: "assistant-1",
			timestamp: "2026-01-01T00:00:02.000Z",
			message: {
				role: "toolResult",
				toolName: "todo",
				timestamp: 3,
				content: "ok",
				details: {
					phases: [
						{
							name: "Ship",
							tasks: [
								{ content: "write the pod", status },
								{ content: "verify", status: second },
							],
						},
					],
				},
			},
		},
	] as unknown as SessionEntry[];
}

interface FakeRpc {
	rpc: RpcClient;
	calls: string[];
}

function makeRpc({ job = false }: { job?: boolean } = {}): FakeRpc {
	const calls: string[] = [];
	const rpc = {
		request: async (method: string) => {
			calls.push(method);
			if (method.startsWith("models.list")) return [];
			if (method === "git.branches") return { error: "not a repository" };
			if (method === "session.list") return [{ id: "session-1", agentRole: { id: "coder" } }];
			if (method === "session.jobs") {
				return job
					? {
							running: [
								{ id: "job-1", type: "bash", status: "running", label: "bun test", startTime: Date.now() },
							],
							recent: [],
						}
					: { running: [], recent: [] };
			}
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	return { rpc, calls };
}

async function mount(
	store: GuiSessionStore,
	rpc: RpcClient,
): Promise<{ host: HTMLElement; unmount: () => Promise<void> }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () =>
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
		),
	);
	return {
		host,
		unmount: async () => {
			await act(async () => root.unmount());
			host.remove();
			store.dispose();
		},
	};
}

beforeEach(() => {
	setLocale("en-US");
	localStorage.setItem("musepi-gui-avatars", "0");
});

afterEach(() => {
	localStorage.clear();
	document.body.innerHTML = "";
});

afterAll(() => {
	setLocale("en-US");
});

describe("island pods", () => {
	it("shows the session todo board as a pod and drops the composer dock", async () => {
		const { rpc } = makeRpc();
		const store = new GuiSessionStore(
			"session-1",
			{ entries: todoEntries("in_progress"), cursor: 0 },
			"C:/workspace",
		);
		const { host, unmount } = await mount(store, rpc);
		// The deck rests folded while idle (hover reveals it) — pods unmount
		// with it, so reveal first, the way a person's pointer would.
		await act(async () => {
			host
				.querySelector<HTMLElement>(".gui-agent-island-body")
				?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			host.querySelector<HTMLElement>(".gui-agent-island")?.focus();
		});
		const pod = host.querySelector<HTMLElement>('.gui-island-pod[data-pod="todo"]');
		expect(pod === null).toBe(false);
		// The open task is the row's label; the count is what the board says.
		expect(pod?.querySelector(".gui-island-pod-label")?.textContent).toBe("write the pod");
		expect(pod?.querySelector(".gui-island-pod-count")?.textContent).toBe("0/2");
		expect(pod?.getAttribute("aria-expanded")).toBe("false");
		// The island is the board's only home now.
		expect(host.querySelectorAll(".gui-todo-chip").length).toBe(0);
		expect(host.querySelectorAll(".gui-todo-popup").length).toBe(0);
		await unmount();
	});

	it("expands one pod at a time and Escape closes it", async () => {
		const { rpc } = makeRpc({ job: true });
		const store = new GuiSessionStore(
			"session-1",
			{
				entries: todoEntries("in_progress"),
				cursor: 0,
				pendingApprovals: [{ requestId: "approval-1", tool: "bash", prompt: "Run the tests?" }],
			},
			"C:/workspace",
		);
		const { host, unmount } = await mount(store, rpc);
		const todo = host.querySelector<HTMLButtonElement>('.gui-island-pod[data-pod="todo"]')!;
		const jobs = host.querySelector<HTMLButtonElement>('.gui-island-pod[data-pod="jobs"]')!;
		expect(jobs === null).toBe(false);

		await act(async () => todo.click());
		expect(todo.getAttribute("aria-expanded")).toBe("true");
		expect(host.querySelectorAll(".gui-island-pod-panel").length).toBe(1);

		// Opening the jobs pod closes the todo panel: the island holds one.
		await act(async () => jobs.click());
		expect(todo.getAttribute("aria-expanded")).toBe("false");
		expect(jobs.getAttribute("aria-expanded")).toBe("true");
		expect(host.querySelectorAll(".gui-island-pod-panel").length).toBe(1);

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(jobs.getAttribute("aria-expanded")).toBe("false");
		expect(host.querySelectorAll(".gui-island-pod-panel").length).toBe(0);
		await unmount();
	});

	it("hides the todo pod once every task is closed", async () => {
		const { rpc } = makeRpc();
		const store = new GuiSessionStore(
			"session-1",
			{ entries: todoEntries("completed", "completed"), cursor: 0 },
			"C:/workspace",
		);
		const { host, unmount } = await mount(store, rpc);
		expect(host.querySelector('.gui-island-pod[data-pod="todo"]') === null).toBe(true);
		await unmount();
	});

	it("jumps to the docked approval card instead of duplicating the decision", async () => {
		const { rpc } = makeRpc();
		const store = new GuiSessionStore(
			"session-1",
			{
				entries: todoEntries("in_progress"),
				cursor: 0,
				pendingApprovals: [{ requestId: "approval-1", tool: "bash", prompt: "Run the tests?" }],
			},
			"C:/workspace",
		);
		const { host, unmount } = await mount(store, rpc);
		const approvals = host.querySelector<HTMLButtonElement>('.gui-island-pod[data-pod="approvals"]');
		expect(approvals === null).toBe(false);
		expect(approvals?.getAttribute("aria-expanded") === null).toBe(true);
		expect(approvals?.querySelector(".gui-island-pod-count")?.textContent).toBe("1");
		let jumps = 0;
		const onJump = (): void => {
			jumps += 1;
		};
		window.addEventListener("musepi-gui-focus-approvals", onJump);
		try {
			await act(async () => approvals!.click());
			expect(jumps).toBe(1);
		} finally {
			window.removeEventListener("musepi-gui-focus-approvals", onJump);
		}
		await unmount();
	});

	it("leaves no background-job HUD above the composer", async () => {
		const { rpc } = makeRpc({ job: true });
		const store = new GuiSessionStore(
			"session-1",
			{ entries: todoEntries("in_progress"), cursor: 0 },
			"C:/workspace",
		);
		const { host, unmount } = await mount(store, rpc);
		await act(async () => {
			host
				.querySelector<HTMLElement>(".gui-agent-island-body")
				?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			host.querySelector<HTMLElement>(".gui-agent-island")?.focus();
		});
		expect(host.querySelector(".sh-jobbar") === null).toBe(true);
		expect(host.querySelector(".sh-jobs-chip") === null).toBe(true);
		const pod = host.querySelector('.gui-island-pod[data-pod="jobs"]');
		expect(pod === null).toBe(false);
		await unmount();
	});
});

describe("island pod builders", () => {
	it("todoIslandPod stays null while the board is empty or fully closed", () => {
		const base = { phases: [], total: 0, done: 0, appendText: "", onAppendChange: () => {}, onOp: () => {} };
		expect(todoIslandPod({ ...base, hasActive: false, current: "" }) === null).toBe(true);
		expect(
			todoIslandPod({
				...base,
				phases: [{ name: "P", done: 2, total: 2, tasks: [] }],
				total: 2,
				done: 2,
				hasActive: false,
				current: "P",
			}) === null,
		).toBe(true);
	});

	it("jobsIslandPod reads a single job by name and counts several", () => {
		const now = 10_000;
		const job = (id: string, label: string) => ({
			id,
			type: "bash",
			status: "running",
			label,
			startTime: now - 3_000,
		});
		const one = jobsIslandPod({ running: [job("a", "bun test")], now, onCancel: () => {}, onDetails: () => {} });
		expect(one?.label).toBe("bun test");
		expect(one?.meta).toBe("3.0s");
		expect(one?.count).toBeUndefined();
		const two = jobsIslandPod({
			running: [job("a", "bun test"), job("b", "bun build")],
			now,
			onCancel: () => {},
			onDetails: () => {},
		});
		expect(two?.count).toBe("2");
		expect(jobsIslandPod({ running: [], now, onCancel: () => {}, onDetails: () => {} }) === null).toBe(true);
	});
});
