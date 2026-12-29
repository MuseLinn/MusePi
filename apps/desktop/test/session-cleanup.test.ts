import { describe, expect, test } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { runCleanupOnce } from "../src/lib/session-cleanup";

describe("runCleanupOnce", () => {
	test("archive closes sessions then compresses them in place", async () => {
		const calls: Array<{ method: string; params?: unknown }> = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				return { ok: true };
			},
		} as unknown as RpcClient;

		await runCleanupOnce(rpc, ["s1", { id: "s2" }], "archive");
		expect(calls).toEqual([
			{ method: "session.close", params: { sessionId: "s1" } },
			{ method: "session.close", params: { sessionId: "s2" } },
			{ method: "session.compress", params: { sessionIds: ["s1", "s2"] } },
		]);
	});

	test("delete removes sessions then sweeps orphan blobs and WAL", async () => {
		const calls: Array<{ method: string; params?: unknown }> = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				calls.push({ method, params });
				return { ok: true };
			},
		} as unknown as RpcClient;

		await runCleanupOnce(rpc, ["s1"], "delete");
		expect(calls).toEqual([
			{ method: "session.delete", params: { sessionId: "s1" } },
			{ method: "storage.gc", params: { apply: true, blobs: true, wal: true } },
		]);
	});
});
