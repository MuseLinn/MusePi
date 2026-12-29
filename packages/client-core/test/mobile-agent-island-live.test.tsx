import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ComponentType } from "react";
import { setLocale } from "../src/i18n/index.js";
import type { PeerSnapshot, SessionClient } from "../src/lib/client";
import * as haptics from "../src/lib/haptics";

let Island: ComponentType<{ client: SessionClient; sessionId: string | null; sessionTitle: string }>;
let createRoot: typeof import("react-dom/client").createRoot;
let act: typeof import("react").act;
let resetBackLayers: typeof import("../src/lib/back-stack").resetBackLayers;

beforeAll(async () => {
	GlobalRegistrator.register();
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	setLocale("en-US");
	Island = (await import("../src/components/shell/MobileAgentIsland")).MobileAgentIsland;
	({ createRoot } = await import("react-dom/client"));
	act = (await import("react")).act;
	({ resetBackLayers } = await import("../src/lib/back-stack"));
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	vi.restoreAllMocks();
	resetBackLayers();
	document.body.innerHTML = "";
});

function makeSnapshot(over: Record<string, unknown> = {}): PeerSnapshot {
	return {
		phase: "live",
		endedReason: null,
		header: { id: "s1" },
		entries: [],
		state: null,
		agents: [],
		progress: new Map(),
		lifecycle: new Map(),
		stream: null,
		streamDone: false,
		activeTools: new Map(),
		working: false,
		compacting: false,
		roundDurations: new Map(),
		readOnly: false,
		workspace: null,
		focusedSessionId: "s1",
		uiRequest: null,
		uiRequestPending: false,
		approvalRequest: null,
		...over,
	} as unknown as PeerSnapshot;
}

function makeClient(initial: PeerSnapshot) {
	let current = initial;
	const listeners = new Set<() => void>();
	const respondApproval = vi.fn((_requestId: string, _approve: boolean) => {});
	const client = {
		getSnapshot: () => current,
		subscribe: (cb: () => void) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		rpc: async () => ({}),
		respondApproval,
	} as unknown as SessionClient;
	return {
		client,
		respondApproval,
		emit(next: PeerSnapshot) {
			current = next;
			for (const cb of listeners) cb();
		},
	};
}

describe("MobileAgentIsland live-activity phases and inline approval", () => {
	it("reflects thinking, tool, approval, and idle phases and fires transition haptics", async () => {
		const hapticSpy = vi.spyOn(haptics, "hapticSemantic").mockImplementation(() => {});
		const fake = makeClient(makeSnapshot());
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		try {
			await act(async () => {
				root.render(<Island client={fake.client} sessionId="s1" sessionTitle="Chat" />);
			});
			const island = (): HTMLElement | null => container.querySelector(".gui-agent-island");
			expect(island()?.dataset.livePhase).toBe("idle");
			expect(hapticSpy).toHaveBeenCalledTimes(0);

			await act(async () => {
				fake.emit(makeSnapshot({ working: true }));
			});
			expect(island()?.dataset.livePhase).toBe("thinking");

			await act(async () => {
				fake.emit(
					makeSnapshot({
						working: true,
						activeTools: new Map([["t1", { toolCallId: "t1", toolName: "bash", startedAt: Date.now() }]]),
					}),
				);
			});
			expect(island()?.dataset.livePhase).toBe("tool");

			await act(async () => {
				fake.emit(
					makeSnapshot({
						working: true,
						approvalRequest: { requestId: "req-9", tool: "bash", prompt: "echo hi" },
					}),
				);
			});
			expect(island()?.dataset.livePhase).toBe("approval");
			expect(hapticSpy).toHaveBeenCalledWith("warning");

			await act(async () => {
				fake.emit(makeSnapshot({ working: false }));
			});
			expect(island()?.dataset.livePhase).toBe("idle");
			expect(hapticSpy).toHaveBeenCalledWith("success");
		} finally {
			await act(async () => root.unmount());
			container.remove();
		}
	});

	it("renders one-tap approve and deny actions inside the approval pod and closes the deck", async () => {
		const hapticSpy = vi.spyOn(haptics, "hapticSemantic").mockImplementation(() => {});
		const fake = makeClient(
			makeSnapshot({
				working: true,
				approvalRequest: { requestId: "req-7", tool: "bash", prompt: "git status" },
			}),
		);
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		try {
			await act(async () => {
				root.render(<Island client={fake.client} sessionId="s1" sessionTitle="Chat" />);
			});

			const trigger = container.querySelector<HTMLButtonElement>("button.gui-agent-island-main");
			if (!trigger) throw new Error("island trigger missing");
			await act(async () => {
				trigger.click();
			});

			const podRow = container.querySelector<HTMLButtonElement>(".gui-island-pod");
			if (!podRow) throw new Error("approval pod row missing");
			await act(async () => {
				podRow.click();
			});

			const approveBtn = container.querySelector<HTMLButtonElement>(".sh-mobile-island-pod-btn--approve");
			const denyBtn = container.querySelector<HTMLButtonElement>(".sh-mobile-island-pod-btn--deny");
			expect(approveBtn !== null && denyBtn !== null).toBe(true);

			await act(async () => {
				approveBtn?.click();
			});
			expect(fake.respondApproval).toHaveBeenCalledWith("req-7", true);
			expect(hapticSpy).toHaveBeenCalledWith("confirm");
			expect(container.querySelector(".sh-mobile-island-deckwrap") === null).toBe(true);

			// Re-open and test deny.
			await act(async () => {
				trigger.click();
			});
			await act(async () => {
				container.querySelector<HTMLButtonElement>(".gui-island-pod")?.click();
			});
			await act(async () => {
				container.querySelector<HTMLButtonElement>(".sh-mobile-island-pod-btn--deny")?.click();
			});
			expect(fake.respondApproval).toHaveBeenCalledWith("req-7", false);
		} finally {
			await act(async () => root.unmount());
			container.remove();
		}
	});

	it("marks high-risk approvals inside the island pod as hold-to-confirm", async () => {
		const fake = makeClient(
			makeSnapshot({
				working: true,
				approvalRequest: {
					requestId: "req-hi",
					tool: "bash",
					prompt: "git push --force",
					review: { decision: "manual", reasonCode: "crit", reason: "force push", riskLevel: "critical" },
				},
			}),
		);
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		try {
			await act(async () => {
				root.render(<Island client={fake.client} sessionId="s1" sessionTitle="Chat" />);
			});
			await act(async () => {
				container.querySelector<HTMLButtonElement>("button.gui-agent-island-main")?.click();
			});
			await act(async () => {
				container.querySelector<HTMLButtonElement>(".gui-island-pod")?.click();
			});
			const approveBtn = container.querySelector<HTMLButtonElement>(".sh-mobile-island-pod-btn--approve");
			expect(approveBtn !== null).toBe(true);
			expect(approveBtn?.dataset.holdRequired).toBe("true");
		} finally {
			await act(async () => root.unmount());
			container.remove();
		}
	});

	it("renders approval queue pager, todos, group goal/hold, learnings, and works pods", async () => {
		const fake = makeClient(
			makeSnapshot({
				working: true,
				approvals: [
					{ requestId: "r1", tool: "bash", prompt: "echo 1" },
					{ requestId: "r2", tool: "write", prompt: "save a.ts" },
				],
				approvalRequest: { requestId: "r1", tool: "bash", prompt: "echo 1" },
				projections: new Map<string, unknown>([
					["todos", [{ id: "t1", text: "Ship Wave 2", done: false }]],
					["group.goal", "Coordinate mobile QA"],
					["pendingLearnings", ["Prefer var(--radius-*)"]],
					["delegatedWorks", ["Audit split layout"]],
				]),
			}),
		);
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		try {
			await act(async () => {
				root.render(<Island client={fake.client} sessionId="s1" sessionTitle="Chat" />);
			});
			await act(async () => {
				container.querySelector<HTMLButtonElement>("button.gui-agent-island-main")?.click();
			});
			const podButtons = [...container.querySelectorAll<HTMLButtonElement>(".gui-island-pod")];
			expect(podButtons.length).toBeGreaterThanOrEqual(5);

			await act(async () => {
				podButtons[0]?.click();
			});
			expect(container.querySelector("[data-island-approval-pager]")?.textContent).toContain("1/2");
			await act(async () => {
				container.querySelector<HTMLButtonElement>('[aria-label="Next"]')?.click();
			});
			expect(container.querySelector("[data-island-approval-pager]")?.textContent).toContain("2/2");
			expect(container.querySelector(".sh-mobile-island-pod-prompt")?.textContent).toContain("save a.ts");
		} finally {
			await act(async () => root.unmount());
			container.remove();
		}
	});
});
