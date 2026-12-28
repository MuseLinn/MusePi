import { describe, expect, it } from "bun:test";
import { foldAcpModelFamilies, formatLocalAgentModelLabel, splitAcpModelVariant } from "../src/lib/acp-model-variants";
import { type HubStreamEvent, onDaemonEvent, onStreamKind } from "../src/lib/daemon-events-hub";
import {
	getLocalAgentsController,
	LOCAL_AGENTS_CACHE_KEY,
	setLocalAgentsCacheScope,
} from "../src/lib/local-agents-store";
import { getSessionEngineController, parseSessionEngineEnvelope } from "../src/lib/session-engine-store";
import { getSessionRequestsController, type SessionRequestStreamEvent } from "../src/lib/session-requests-store";
import { capSidebarVisualIndent, resolveSessionRowState } from "../src/lib/session-row-state";
import {
	applySidebarPendingOverlay,
	beginSidebarPendingWrite,
	clearSidebarPendingWrites,
	settleSidebarPendingWrite,
} from "../src/lib/sidebar-pending-layer";

describe("local-agents-store (headless, zero React)", () => {
	it("deduplicates concurrent list loads and ignores stale responses", async () => {
		const resolvers: Array<(value: unknown) => void> = [];
		const calls: string[] = [];
		const rpc = {
			request: <T>(method: string): Promise<T> => {
				calls.push(method);
				return new Promise(resolve => {
					resolvers.push(resolve as (value: unknown) => void);
				});
			},
		};
		const controller = getLocalAgentsController(rpc);
		const p1 = controller.load({ persist: false });
		const p2 = controller.load({ persist: false });
		expect(p1).toBe(p2);
		expect(calls).toEqual(["localAgents.list"]);

		// Trigger a newer refresh before the initial list resolves.
		const pRefresh = controller.load({ refresh: true, persist: false });
		expect(calls).toEqual(["localAgents.list", "localAgents.refresh"]);

		// Resolve refresh FIRST with fresh data, then resolve stale list.
		resolvers[1]!([{ id: "codex", name: "Codex", kind: "codex", detected: true, signedIn: true, drivable: true }]);
		await pRefresh;
		resolvers[0]!([{ id: "old", name: "Old", kind: "acp", detected: true, signedIn: false, drivable: true }]);
		await p1;

		const snap = controller.getSnapshot();
		expect(snap.loaded).toBe(true);
		expect(snap.rows.map(r => r.id)).toEqual(["codex"]);
		expect(snap.rows[0]?.loginState).toBe(true);
		expect(snap.rows[0]?.signedIn).toBe(true);
	});

	it("performs one bounded refresh when a model-capable row returns empty models", async () => {
		const calls: string[] = [];
		const rpc = {
			request: async <T>(method: string): Promise<T> => {
				calls.push(method);
				if (method === "localAgents.list") {
					return [
						{
							id: "opencode",
							name: "OpenCode",
							kind: "acp",
							detected: true,
							loginState: true,
							drivable: true,
							modelsCapable: true,
							models: [],
						},
					] as T;
				}
				return [
					{
						id: "opencode",
						name: "OpenCode",
						kind: "acp",
						detected: true,
						loginState: true,
						drivable: true,
						modelsCapable: true,
						models: [{ id: "m1", label: "M1" }],
					},
				] as T;
			},
		};
		const controller = getLocalAgentsController(rpc);
		const snap = await controller.load({ retryEmptyModels: true, persist: false });
		expect(calls).toEqual(["localAgents.list", "localAgents.refresh"]);
		expect(snap.rows[0]?.models).toHaveLength(1);
		// Re-loading without resetting does not retry a second time.
		await controller.load({ retryEmptyModels: true, persist: false });
		expect(calls).toEqual(["localAgents.list", "localAgents.refresh", "localAgents.list"]);
		expect(LOCAL_AGENTS_CACHE_KEY).toBe("musepi-gui-local-agents-cache-v1");
	});

	it("isolates persisted local-agents caches per host scope so remote RPCs never inherit local CLIs", async () => {
		const store = new Map<string, string>();
		const prevWindow = (globalThis as { window?: unknown }).window;
		(globalThis as { window?: unknown }).window = {
			localStorage: {
				getItem: (k: string) => store.get(k) ?? null,
				setItem: (k: string, v: string) => {
					store.set(k, v);
				},
				removeItem: (k: string) => {
					store.delete(k);
				},
			},
		};
		try {
			store.set(
				LOCAL_AGENTS_CACHE_KEY,
				JSON.stringify({
					at: Date.now(),
					rows: [
						{ id: "claude", name: "Claude Code", kind: "claude", detected: true, signedIn: true, drivable: true },
					],
				}),
			);
			const localRpc = {
				request: async <T>(): Promise<T> =>
					[
						{ id: "claude", name: "Claude Code", kind: "claude", detected: true, signedIn: true, drivable: true },
					] as T,
			};
			const wslRpc = {
				request: async <T>(): Promise<T> =>
					[{ id: "codex", name: "Codex", kind: "codex", detected: false, signedIn: false, drivable: false }] as T,
			};
			setLocalAgentsCacheScope(wslRpc, "target-wsl-1");

			const localCtrl = getLocalAgentsController(localRpc);
			const wslCtrl = getLocalAgentsController(wslRpc);
			expect(localCtrl.getSnapshot().rows.map(r => r.id)).toEqual(["claude"]);
			expect(wslCtrl.getSnapshot().rows).toEqual([]);
			expect(wslCtrl.getSnapshot().fromPersistence).toBe(false);

			await wslCtrl.load();
			expect(wslCtrl.getSnapshot().rows.map(r => r.id)).toEqual(["codex"]);
			// Local cache remains untouched and WSL writes to its own scoped key.
			expect(JSON.parse(store.get(LOCAL_AGENTS_CACHE_KEY) ?? "{}").rows[0]?.id).toBe("claude");
			expect(JSON.parse(store.get(`${LOCAL_AGENTS_CACHE_KEY}:target-wsl-1`) ?? "{}").rows[0]?.id).toBe("codex");
		} finally {
			if (prevWindow === undefined) {
				delete (globalThis as { window?: unknown }).window;
			} else {
				(globalThis as { window?: unknown }).window = prevWindow;
			}
		}
	});
});

describe("session-engine-store (headless, zero React)", () => {
	it("parses both top-level and nested session-engine envelopes", () => {
		expect(
			parseSessionEngineEnvelope({
				kind: "session-engine",
				payload: { sessionId: "s1", engine: "local:codex", localAgent: null },
			}),
		).toEqual({
			sessionId: "s1",
			engine: "local:codex",
			hasLocalAgent: true,
			localAgent: null,
		});
		expect(
			parseSessionEngineEnvelope({
				kind: "event",
				payload: {
					kind: "session-engine",
					payload: { sessionId: "s2", engine: "local:claude" },
				},
			}),
		).toEqual({
			sessionId: "s2",
			engine: "local:claude",
			hasLocalAgent: false,
			localAgent: null,
		});
		expect(parseSessionEngineEnvelope({ kind: "other", payload: {} })).toBeNull();
	});

	it("multiplexes one stream listener and blocks stale getEngine overwrites", async () => {
		let activeListeners = 0;
		const listeners = new Set<(event: unknown) => void>();
		let resolveGetEngine: ((value: unknown) => void) | null = null;
		const rpc = {
			request: <T>(): Promise<T> =>
				new Promise(resolve => {
					resolveGetEngine = resolve as (value: unknown) => void;
				}),
			addEventListener: (listener: (event: unknown) => void): (() => void) => {
				activeListeners += 1;
				listeners.add(listener);
				return () => {
					activeListeners -= 1;
					listeners.delete(listener);
				};
			},
		};
		const controller = getSessionEngineController(rpc);
		let notifications = 0;
		const off1 = controller.subscribe("s1", () => {
			notifications += 1;
		});
		const off2 = controller.subscribe("s1", () => {});
		expect(activeListeners).toBe(1);

		const hydratePromise = controller.hydrate("s1");
		for (const listener of listeners) {
			listener({ kind: "session-engine", payload: { sessionId: "s1", engine: "local:codex", localAgent: null } });
		}
		expect(controller.getSnapshot("s1").engine).toBe("local:codex");
		expect(notifications).toBe(1);

		// Late stale response must not revert back to native.
		resolveGetEngine!({ ok: true, sessionId: "s1", engine: "native", localAgent: null });
		await hydratePromise;
		expect(controller.getSnapshot("s1").engine).toBe("local:codex");

		off1();
		expect(activeListeners).toBe(1);
		off2();
		expect(activeListeners).toBe(0);
	});
});

describe("session-requests-store (headless, zero React)", () => {
	it("multiplexes all request families, guards echoes and late helpers, and cleans up on idle", async () => {
		let activeListeners = 0;
		const listeners = new Set<(event: SessionRequestStreamEvent) => void>();
		const emit = (event: SessionRequestStreamEvent): void => {
			for (const listener of listeners) listener(event);
		};
		const rpc = {
			request: async <T>(): Promise<T> => ({ ok: true }) as T,
			addEventListener: (listener: (event: SessionRequestStreamEvent) => void): (() => void) => {
				activeListeners += 1;
				listeners.add(listener);
				return () => {
					activeListeners -= 1;
					listeners.delete(listener);
				};
			},
		};

		const controller = getSessionRequestsController(rpc, "session-a");
		const detachDecoders = controller.attachDecoders({
			decodeSecretRequest: raw => {
				const r = raw as { requestId: string; name: string; purpose: string };
				return { requestId: r.requestId, name: r.name, purpose: r.purpose, kind: "fill", delivery: "env" };
			},
		});
		const unsub1 = controller.subscribe(() => {});
		const unsub2 = controller.subscribe(() => {});
		expect(activeListeners).toBe(1);

		// Foreign session event is ignored.
		emit({
			kind: "secret-request",
			sessionId: "session-b",
			payload: { requestId: "foreign", name: "X", purpose: "p" },
		});
		expect(controller.getSnapshot().secretRequests).toHaveLength(0);

		// Own session secret request is added once.
		emit({
			kind: "secret-request",
			sessionId: "session-a",
			payload: { requestId: "sec-1", name: "API_KEY", purpose: "auth" },
		});
		expect(controller.getSnapshot().secretRequests).toHaveLength(1);

		// In-flight local settle suppresses echoed secret-request-end broadcast.
		let rejectAnswer: ((err: Error) => void) | null = null;
		const settleFail = controller.settle(
			"secret",
			"sec-1",
			() =>
				new Promise<void>((_resolve, reject) => {
					rejectAnswer = reject;
				}),
		);
		emit({ kind: "secret-request-end", sessionId: "session-a", payload: { requestId: "sec-1" } });
		expect(controller.getSnapshot().secretRequests).toHaveLength(1);

		// Failure rolls back the answered guard so a subsequent end broadcast removes it.
		rejectAnswer!(new Error("boom"));
		await expect(settleFail).rejects.toThrow("boom");
		emit({ kind: "secret-request-end", sessionId: "session-a", payload: { requestId: "sec-1" } });
		expect(controller.getSnapshot().secretRequests).toHaveLength(0);

		// Late running helper frame never reopens a completed card.
		emit({
			kind: "helper-started",
			sessionId: "session-a",
			payload: { helperId: "h1", name: "Scout", task: "scan", status: "running" },
		});
		emit({
			kind: "helper-completed",
			sessionId: "session-a",
			payload: { helperId: "h1", name: "Scout", task: "scan", status: "completed", result: "done" },
		});
		emit({
			kind: "helper-updated",
			sessionId: "session-a",
			payload: { helperId: "h1", name: "Scout", task: "scan", status: "running", progress: "late" },
		});
		expect(controller.getSnapshot().helperCards[0]?.status).toBe("completed");

		unsub1();
		expect(activeListeners).toBe(1);
		unsub2();
		detachDecoders();
		expect(activeListeners).toBe(0);
	});
});

describe("daemon-events-hub (headless, zero React)", () => {
	it("multiplexes payload.type and event.kind over one listener and detaches on idle", () => {
		let active = 0;
		const listeners = new Set<(event: HubStreamEvent) => void>();
		const rpc = {
			addEventListener: (listener: (event: HubStreamEvent) => void): (() => void) => {
				active += 1;
				listeners.add(listener);
				return () => {
					active -= 1;
					listeners.delete(listener);
				};
			},
		};
		const emit = (event: HubStreamEvent): void => {
			for (const listener of listeners) listener(event);
		};
		const seen: string[] = [];
		const offA = onDaemonEvent(rpc, "models.changed", () => seen.push("models"));
		const offB = onDaemonEvent(rpc, "bots.changed", () => seen.push("bots"));
		const offC = onStreamKind(rpc, "terminal-output", () => seen.push("term"));
		expect(active).toBe(1);

		emit({ payload: { type: "models.changed" } });
		emit({ payload: { type: "other" } });
		emit({ kind: "terminal-output", payload: { data: "hi" } });
		emit({ payload: { type: "bots.changed" } });
		expect(seen).toEqual(["models", "term", "bots"]);

		offA();
		offB();
		expect(active).toBe(1);
		offC();
		expect(active).toBe(0);
	});
});

describe("acp-model-variants (Orca-style family folding)", () => {
	it("folds only multi-variant effort families and leaves singletons untouched", () => {
		const families = foldAcpModelFamilies([
			{ id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (high)" },
			{ id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (low)" },
			{ id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (medium)" },
			{ id: "foo-max", label: "Foo Max" },
			{ id: "gpt-5", label: "GPT-5" },
		]);
		expect(families).toHaveLength(3);
		expect(families[0]?.folded).toBe(true);
		expect(families[0]?.id).toBe("gemini-4-hydrogen");
		expect(families[0]?.label).toBe("Gemini 4 Hydrogen");
		expect(families[0]?.variants.map(v => v.effort)).toEqual(["low", "medium", "high"]);
		expect(families[1]?.folded).toBe(false);
		expect(families[1]?.id).toBe("foo-max");
		expect(families[2]?.folded).toBe(false);

		const split = splitAcpModelVariant("gemini-4-hydrogen-medium", families);
		expect(split?.family.id).toBe("gemini-4-hydrogen");
		expect(split?.effort).toBe("medium");

		expect(
			formatLocalAgentModelLabel(
				{
					name: "OpenCode",
					currentModelId: "gemini-4-hydrogen-high",
					availableModels: [{ id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (high)" }],
				},
				"CLI default",
			),
		).toBe("OpenCode · Gemini 4 Hydrogen (high)");
		expect(formatLocalAgentModelLabel({ name: "OpenCode" }, "CLI default")).toBe("OpenCode (CLI default)");
	});
});

describe("session-row-state & sidebar-pending-layer (headless, zero React)", () => {
	it("enforces verdict precedence and caps visual indentation at depth 1", () => {
		expect(resolveSessionRowState({ working: true, failed: true, needsYou: true })).toBe("failed");
		expect(resolveSessionRowState({ working: true, needsYou: true })).toBe("waiting");
		expect(resolveSessionRowState({ paused: true, working: true })).toBe("working");
		expect(resolveSessionRowState({ monitoring: true, unread: true })).toBe("monitoring");
		expect(resolveSessionRowState({ paused: true, unread: true })).toBe("paused");
		expect(resolveSessionRowState({ unread: true })).toBe("unread");
		expect(resolveSessionRowState({})).toBe("idle");

		expect(capSidebarVisualIndent(0, [])).toEqual({ visualIndent: 0, visualContinuations: [] });
		expect(capSidebarVisualIndent(1, [true])).toEqual({ visualIndent: 1, visualContinuations: [true] });
		expect(capSidebarVisualIndent(3, [true, false, true])).toEqual({
			visualIndent: 1,
			visualContinuations: [true],
		});
	});

	it("applies optimistic row patches, settles them, and expires stale writes after TTL", () => {
		clearSidebarPendingWrites();
		const op1 = beginSidebarPendingWrite("s1", { label: "Renamed", unread: false }, 1_000);
		const op2 = beginSidebarPendingWrite("s1", { pinned: true }, 1_000);
		const oldRow: { label: string; unread: boolean; pinned: boolean } = { label: "Old", unread: true, pinned: false };
		expect(applySidebarPendingOverlay("s1", oldRow, 2_000)).toEqual({
			label: "Renamed",
			unread: false,
			pinned: true,
		});
		// Expired past 10s TTL reverts cleanly to server truth.
		expect(applySidebarPendingOverlay("s1", oldRow, 20_000)).toEqual({
			label: "Old",
			unread: true,
			pinned: false,
		});
		settleSidebarPendingWrite(op1);
		expect(applySidebarPendingOverlay("s1", oldRow, 2_000)).toEqual({
			label: "Old",
			unread: true,
			pinned: true,
		});
		settleSidebarPendingWrite(op2);
		clearSidebarPendingWrites();
	});
});
