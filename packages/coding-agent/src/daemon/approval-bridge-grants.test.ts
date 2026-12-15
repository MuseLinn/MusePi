import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { ApprovalGrant } from "../approval/grants";
import { createApprovalBridge } from "./approval-bridge";
import { addApprovalGrant, readApprovalGrants, removeApprovalGrant } from "./approval-grants-store";

let base: string;
let workspace: string;
let outside: string;
let stored: ApprovalGrant[];
let committed: string[][];

function makeBridge(owner: { kind: "bot" | "group"; id: string } | null) {
	return createApprovalBridge(
		() => {},
		() => {},
		undefined,
		undefined,
		{
			timeoutMs: 0,
			grants: {
				owner: () => owner,
				roots: () => [workspace],
				list: () => stored,
				prepare: async (_owner, dirs) => {
					committed.push(dirs);
					return {
						verifySync: () => true,
						commit: async () => {
							for (const dir of dirs) {
								stored = [
									...stored,
									{
										dir,
										scope: _owner.kind,
										...(_owner.kind === "group" ? { roomId: _owner.id } : {}),
										createdAt: 1,
									},
								];
							}
						},
					};
				},
			},
		},
	);
}

function selectWrite(bridge: ReturnType<typeof createApprovalBridge>, target: string, tool = "write") {
	return bridge.uiContext.select(`Allow tool: ${tool}`, ["Approve", "Deny"], {
		purpose: "approval",
		toolArgs: { path: target },
	});
}

beforeEach(() => {
	base = fs.mkdtempSync(path.join(tmpdir(), "musepi-grants-"));
	workspace = path.join(base, "ws");
	outside = path.join(base, "outside");
	fs.mkdirSync(workspace, { recursive: true });
	fs.mkdirSync(outside, { recursive: true });
	stored = [];
	committed = [];
});

afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

describe("folder grants in the approval bridge (#W360 item 1)", () => {
	it("auto-approves a direct bot file write covered by a stored grant, no card", async () => {
		stored = [{ dir: outside, scope: "bot", createdAt: 1 }];
		const bridge = makeBridge({ kind: "bot", id: "marvin" });
		const answer = await selectWrite(bridge, path.join(outside, "note.txt"));
		expect(answer).toBe("Approve");
		expect(bridge.pending.size).toBe(0);
	});

	it("offers always-allow on an escaping write; answering it persists the grant", async () => {
		const bridge = makeBridge({ kind: "bot", id: "marvin" });
		const pending = selectWrite(bridge, path.join(outside, "note.txt"));
		const record = [...bridge.pending.values()][0]!;
		expect(record.alwaysAllow?.dirs).toEqual([outside]);
		await bridge.resolveAlways(record.requestId);
		expect(await pending).toBe("Approve");
		expect(committed).toEqual([[outside]]);
		expect(stored.map(g => g.dir)).toEqual([outside]);
	});

	it("does not offer or match for subagent (ownerless) and non-file tools", async () => {
		const sub = makeBridge(null);
		const p1 = selectWrite(sub, path.join(outside, "note.txt"));
		const r1 = [...sub.pending.values()][0]!;
		expect(r1.alwaysAllow).toBeUndefined();
		sub.resolve(r1.requestId, true);
		expect(await p1).toBe("Approve");

		const bot = makeBridge({ kind: "bot", id: "marvin" });
		const p2 = bot.uiContext.select("Allow tool: bash", ["Approve", "Deny"], {
			purpose: "approval",
			toolArgs: { command: "ls" },
		});
		const r2 = [...bot.pending.values()][0]!;
		expect(r2.alwaysAllow).toBeUndefined();
		bot.resolve(r2.requestId, false);
		await expect(p2).resolves.toBe("Deny");
	});

	it("a `..` escape out of a granted dir does not match (normalization wins)", async () => {
		stored = [{ dir: outside, scope: "bot", createdAt: 1 }];
		const bridge = makeBridge({ kind: "bot", id: "marvin" });
		const sneaky = path.join(outside, "sub", "..", "..", "ws", "note.txt");
		// Resolves inside the workspace: no grant needed and none matched —
		// the request must still card (workspace is not covered by the grant
		// either, so this asserts normalization, not coverage).
		const pending = selectWrite(bridge, sneaky);
		expect(bridge.pending.size).toBe(1);
		const record = [...bridge.pending.values()][0]!;
		expect(record.alwaysAllow).toBeUndefined();
		bridge.resolve(record.requestId, false);
		await expect(pending).resolves.toBe("Deny");
	});

	it("group grants cover member sessions, bot grants do not leak across scopes", async () => {
		stored = [{ dir: outside, scope: "group", roomId: "room1", createdAt: 1 }];
		const asBot = makeBridge({ kind: "bot", id: "marvin" });
		const p1 = selectWrite(asBot, path.join(outside, "note.txt"));
		expect(asBot.pending.size).toBe(1);
		const r1 = [...asBot.pending.values()][0]!;
		asBot.resolve(r1.requestId, false);
		await p1;

		const asGroup = makeBridge({ kind: "group", id: "room1" });
		expect(await selectWrite(asGroup, path.join(outside, "note.txt"))).toBe("Approve");
	});
});

describe("grant file store", () => {
	it("adds, lists and revokes per owner domain", () => {
		const agentDir = path.join(base, "agent");
		addApprovalGrant(agentDir, { dir: outside, scope: "bot", createdAt: 7, ownerId: "marvin" });
		addApprovalGrant(agentDir, { dir: outside, scope: "bot", createdAt: 7, ownerId: "marvin" });
		expect(readApprovalGrants(agentDir, "bot", "marvin")).toEqual([{ dir: outside, scope: "bot", createdAt: 7 }]);
		expect(readApprovalGrants(agentDir, "group", "room1")).toEqual([]);
		removeApprovalGrant(agentDir, "bot", "marvin", outside);
		expect(readApprovalGrants(agentDir, "bot", "marvin")).toEqual([]);
	});
});
