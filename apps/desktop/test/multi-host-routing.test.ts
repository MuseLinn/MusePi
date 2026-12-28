import { describe, expect, test } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import {
	resolveSessionOwnerRpc,
	shouldRefreshSecondaryHostOnEvent,
} from "@musepi/client-core/src/lib/connection/multi-host-routing";

function fakeRpc(tag: string): RpcClient {
	return { __tag: tag } as unknown as RpcClient;
}

describe("resolveSessionOwnerRpc", () => {
	test("routes local and unmapped sessions to fallbackRpc", () => {
		const localRpc = fakeRpc("local");
		const wslRpc = fakeRpc("wsl");
		expect(
			resolveSessionOwnerRpc({
				sessionId: null,
				activeTargetId: "local",
				sessionHostMap: { "s-wsl": "wsl-1" },
				poolStates: { "wsl-1": "open" },
				getPooledClient: id => (id === "wsl-1" ? wslRpc : null),
				fallbackRpc: localRpc,
			}),
		).toBe(localRpc);
		expect(
			resolveSessionOwnerRpc({
				sessionId: "s-local",
				activeTargetId: "local",
				sessionHostMap: { "s-local": "local", "s-wsl": "wsl-1" },
				poolStates: { "wsl-1": "open" },
				getPooledClient: id => (id === "wsl-1" ? wslRpc : null),
				fallbackRpc: localRpc,
			}),
		).toBe(localRpc);
	});

	test("routes remote split sessions to their open pooled client without touching fallbackRpc", () => {
		const localRpc = fakeRpc("local");
		const wslRpc = fakeRpc("wsl");
		expect(
			resolveSessionOwnerRpc({
				sessionId: "s-wsl",
				activeTargetId: "local",
				sessionHostMap: { "s-wsl": "wsl-1" },
				poolStates: { "wsl-1": "open" },
				getPooledClient: id => (id === "wsl-1" ? wslRpc : null),
				fallbackRpc: localRpc,
			}),
		).toBe(wslRpc);
	});

	test("returns null instead of leaking local fallbackRpc while remote host is still connecting", () => {
		const localRpc = fakeRpc("local");
		const wslRpc = fakeRpc("wsl");
		expect(
			resolveSessionOwnerRpc({
				sessionId: "s-wsl",
				activeTargetId: "local",
				sessionHostMap: { "s-wsl": "wsl-1" },
				poolStates: { "wsl-1": "connecting" },
				getPooledClient: id => (id === "wsl-1" ? wslRpc : null),
				fallbackRpc: localRpc,
			}),
		).toBeNull();
	});
});

describe("shouldRefreshSecondaryHostOnEvent", () => {
	test("matches session/workspace/title kinds and agent lifecycle payload types without token deltas", () => {
		expect(shouldRefreshSecondaryHostOnEvent({ kind: "title", seq: 1, payload: {} })).toBe(true);
		expect(shouldRefreshSecondaryHostOnEvent({ kind: "sessions.changed", seq: 2, payload: {} })).toBe(true);
		expect(shouldRefreshSecondaryHostOnEvent({ kind: "workspace.changed", seq: 3, payload: {} })).toBe(true);
		expect(shouldRefreshSecondaryHostOnEvent({ kind: "event", seq: 4, payload: { type: "agent_end" } })).toBe(true);
		expect(shouldRefreshSecondaryHostOnEvent({ kind: "event", seq: 5, payload: { type: "turn_end" } })).toBe(true);
		expect(shouldRefreshSecondaryHostOnEvent({ kind: "event", seq: 6, payload: { type: "message_update" } })).toBe(
			false,
		);
	});
});
