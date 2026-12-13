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

	test("a slow pre-reset read cannot pollute the post-reset cache, listeners, or in-flight slot", async () => {
		let resolveOld: (value: unknown) => void = () => {};
		const oldClient = fakeClient(
			() =>
				new Promise<unknown>(resolve => {
					resolveOld = resolve;
				}),
		);
		const seen: string[] = [];
		const unsubscribe = subscribeSlotSnapshot(snapshot => {
			seen.push(snapshot.seats.map(seat => seat.extensionId).join(",") || "empty");
		});
		const stale = loadSlotSnapshot(oldClient);
		resetSlotSnapshot();
		let newCalls = 0;
		const newClient = fakeClient(async () => {
			newCalls++;
			return { slots: [{ slot: "new.slot", extensionId: "ext-new" }], version: "2" };
		});
		const fresh = loadSlotSnapshot(newClient);
		const freshAgain = loadSlotSnapshot(newClient);
		resolveOld(seatReply);
		await stale;
		const freshResult = await fresh;
		await freshAgain;
		unsubscribe();
		// One fetch for the new host (its in-flight slot survived the stale
		// read landing), the cache holds only the new host's seats, and
		// listeners never heard the previous host's ext-1.
		expect(newCalls).toBe(1);
		expect(freshResult.seats.map(seat => seat.extensionId)).toEqual(["ext-new"]);
		expect(slotSnapshot().seats.map(seat => seat.extensionId)).toEqual(["ext-new"]);
		expect(seen).toEqual(["empty", "ext-new"]);
	});
});
