import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SessionClient } from "../src/lib/client";
import { loadSlotSnapshot, resetSlotSnapshot, slotSnapshot, subscribeSlotSnapshot } from "../src/lib/slot-snapshot";

/**
 * The snapshot cache's failure policy:
 *
 * - a FAILED read is not cached — the next load retries, so a transient
 *   link/route failure cannot pin an empty snapshot for the page lifetime;
 * - a SUCCESSFUL empty reply IS cached — an older host with no seats must
 *   not re-pay the cold compile on every mount;
 * - a host switch resets: seats belong to the machine that declared them,
 *   and listeners hear the clear immediately.
 */

function fakeClient(rpc: (method: string, params?: unknown) => Promise<unknown>): SessionClient {
	return { rpc } as unknown as SessionClient;
}

const seatReply = { slots: [{ slot: "panel.shell", extensionId: "ext-1", label: "Panel" }], version: "1" };

let warnings: string[] = [];
const originalWarn = console.warn;

beforeEach(() => {
	resetSlotSnapshot();
	warnings = [];
	console.warn = (...args: unknown[]): void => {
		warnings.push(args.map(String).join(" "));
	};
});

afterEach(() => {
	console.warn = originalWarn;
	resetSlotSnapshot();
});

describe("slot snapshot failure policy", () => {
	test("a failed read is not cached — the next load retries and logs", async () => {
		let calls = 0;
		const client = fakeClient(async () => {
			calls++;
			if (calls === 1) throw new Error("route down");
			return seatReply;
		});
		const first = await loadSlotSnapshot(client);
		expect(first.seats).toEqual([]);
		expect(warnings.some(line => line.includes("slot snapshot fetch failed"))).toBe(true);

		const second = await loadSlotSnapshot(client);
		expect(calls).toBe(2);
		expect(second.seats).toHaveLength(1);
		expect(second.seats[0]?.extensionId).toBe("ext-1");
	});

	test("a successful read is cached across loads", async () => {
		let calls = 0;
		const client = fakeClient(async () => {
			calls++;
			return seatReply;
		});
		await loadSlotSnapshot(client);
		const again = await loadSlotSnapshot(client);
		expect(calls).toBe(1);
		expect(again.seats).toHaveLength(1);
		expect(slotSnapshot().seats).toHaveLength(1);
	});

	test("a successful EMPTY reply is cached (older host, no seats)", async () => {
		let calls = 0;
		const client = fakeClient(async () => {
			calls++;
			return {};
		});
		await loadSlotSnapshot(client);
		await loadSlotSnapshot(client);
		expect(calls).toBe(1);
		expect(slotSnapshot().seats).toEqual([]);
	});

	test("reset clears the cache and notifies listeners with empty", async () => {
		const client = fakeClient(async () => seatReply);
		await loadSlotSnapshot(client);
		const seen: number[] = [];
		const unsubscribe = subscribeSlotSnapshot(snapshot => {
			seen.push(snapshot.seats.length);
		});
		resetSlotSnapshot();
		unsubscribe();
		expect(seen).toEqual([0]);
		expect(slotSnapshot().seats).toEqual([]);
	});
});
