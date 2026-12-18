import { beforeEach, describe, expect, it } from "bun:test";
import { clearGitUserCacheForTests, readGitUser } from "../src/lib/git-user";

describe("readGitUser uses daemon git.identity across platforms", () => {
	beforeEach(() => {
		clearGitUserCacheForTests();
	});

	for (const cwd of [
		"C:\\Users\\alice\\src\\repo",
		"D:/Projects/Agents/repo",
		"/Users/alice/src/repo",
		"/home/alice/src/repo",
	]) {
		it(`passes the cwd verbatim to git.identity: ${cwd}`, async () => {
			const calls: Array<{ method: string; params: unknown }> = [];
			const rpc = {
				request: async (method: string, params: unknown) => {
					calls.push({ method, params });
					return { name: "Alice", email: "alice@example.com", source: "local" };
				},
			} as never;
			expect(await readGitUser(rpc, cwd)).toEqual({ name: "Alice", email: "alice@example.com" });
			expect(calls).toEqual([{ method: "git.identity", params: { cwd } }]);
			expect(calls.some(call => call.method === "fs.read")).toBe(false);
		});
	}

	it("returns null when git.identity reports no identity or rejects, and caches the result", async () => {
		let calls = 0;
		const rpc = {
			request: async () => {
				calls++;
				return { name: null, email: null, source: "global" };
			},
		} as never;
		expect(await readGitUser(rpc, "C:\\empty")).toBeNull();
		expect(await readGitUser(rpc, "C:\\empty")).toBeNull();
		expect(calls).toBe(1);

		const failing = {
			request: async () => {
				throw new Error("old daemon");
			},
		} as never;
		expect(await readGitUser(failing, "C:\\older-daemon")).toBeNull();
		expect(await readGitUser(rpc, "")).toBeNull();
	});
});
