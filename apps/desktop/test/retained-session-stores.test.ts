import { describe, expect, it } from "bun:test";
import type { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { RetainedSessionStores } from "../src/lib/retained-session-stores";

/**
 * Warm-retention pool contracts: switching away parks the store instead of
 * disposing it, switching back takes it for foreground use untouched, and
 * bounds (cap / idle TTL) evict whole sessions — protected ones overflow
 * rather than lose live work.
 */

interface FakeStore {
	readonly sessionId: string;
	resyncTriggered: boolean;
	working: boolean;
	approvals: unknown[];
	historyLoading?: boolean;
	disposed: number;
	getSnapshot(): { working: boolean; approvals: unknown[]; historyLoading?: boolean };
	dispose(): void;
}

function fakeStore(sessionId: string, flags: Partial<FakeStore> = {}): FakeStore {
	const store: FakeStore = {
		sessionId,
		resyncTriggered: false,
		working: false,
		approvals: [],
		disposed: 0,
		...flags,
		getSnapshot() {
			return { working: store.working, approvals: store.approvals, historyLoading: store.historyLoading };
		},
		dispose() {
			store.disposed += 1;
		},
	};
	return store;
}

function pool(now: () => number, retained: string[] = [], released: string[] = []): RetainedSessionStores {
	return new RetainedSessionStores({
		maxInactive: 2,
		idleTtlMs: 1_000,
		now,
		onRetain: store => retained.push(store.sessionId),
		onRelease: store => released.push(store.sessionId),
	});
}

const asStore = (store: FakeStore): GuiSessionStore => store as unknown as GuiSessionStore;

describe("RetainedSessionStores", () => {
	it("parks a store, registers it with the pump, and take() returns it undisposed", () => {
		const retained: string[] = [];
		const released: string[] = [];
		const stores = pool(() => 0, retained, released);
		const a = fakeStore("a");

		expect(stores.retain(asStore(a))).toBe(true);
		expect(retained).toEqual(["a"]);
		expect(stores.has("a")).toBe(true);

		expect(stores.take("a")).toBe(asStore(a));
		expect(released).toEqual(["a"]);
		expect(a.disposed).toBe(0);
		expect(stores.has("a")).toBe(false);
		expect(stores.take("a")).toBeUndefined();
	});

	it("evicts the oldest unprotected store past the cap, whole-session", () => {
		const stores = pool(() => 0);
		const a = fakeStore("a");
		const b = fakeStore("b");
		const c = fakeStore("c");
		stores.retain(asStore(a));
		stores.retain(asStore(b));
		stores.retain(asStore(c));

		expect(stores.size).toBe(2);
		expect(a.disposed).toBe(1);
		expect(b.disposed).toBe(0);
		expect(c.disposed).toBe(0);
		expect(stores.has("a")).toBe(false);
	});

	it("never evicts a protected store — the pool overflows instead", () => {
		const stores = pool(() => 0);
		const busy = fakeStore("busy", { working: true });
		const asking = fakeStore("asking", { approvals: [{ requestId: "r1" }] });
		const loading = fakeStore("loading", { historyLoading: true });
		stores.retain(asStore(busy));
		stores.retain(asStore(asking));
		stores.retain(asStore(loading));

		expect(stores.size).toBe(3);
		expect(busy.disposed).toBe(0);
		expect(asking.disposed).toBe(0);
		expect(loading.disposed).toBe(0);

		// Once protection ends, the next retain sweeps back under the cap.
		busy.working = false;
		const d = fakeStore("d");
		stores.retain(asStore(d));
		expect(busy.disposed).toBe(1);
	});

	it("expires idle entries past the TTL on sweep, keeping protected ones", () => {
		let now = 0;
		const stores = pool(() => now);
		const idle = fakeStore("idle");
		const busy = fakeStore("busy", { working: true });
		stores.retain(asStore(idle));
		stores.retain(asStore(busy));

		now = 999;
		stores.sweepIdle();
		expect(idle.disposed).toBe(0);

		now = 1_000;
		stores.sweepIdle();
		expect(idle.disposed).toBe(1);
		expect(busy.disposed).toBe(0);
		expect(stores.has("idle")).toBe(false);
		expect(stores.has("busy")).toBe(true);
	});

	it("disposes a spent (resync-triggered) store instead of retaining it", () => {
		const retained: string[] = [];
		const stores = pool(() => 0, retained);
		const spent = fakeStore("spent", { resyncTriggered: true });

		expect(stores.retain(asStore(spent))).toBe(false);
		expect(spent.disposed).toBe(1);
		expect(retained).toEqual([]);
		expect(stores.size).toBe(0);
	});

	it("replacing a session's pooled store disposes the older instance", () => {
		const stores = pool(() => 0);
		const first = fakeStore("a");
		const second = fakeStore("a");
		stores.retain(asStore(first));
		stores.retain(asStore(second));

		expect(first.disposed).toBe(1);
		expect(second.disposed).toBe(0);
		expect(stores.size).toBe(1);
		expect(stores.take("a")).toBe(asStore(second));
	});

	it("evicts unkept stores before kept ones under cap pressure; kept entries are idle-exempt until unkept", () => {
		let now = 0;
		let kept = true;
		const stores = new RetainedSessionStores({
			maxInactive: 2,
			idleTtlMs: 1_000,
			now: () => now,
			onRetain: () => {},
			onRelease: () => {},
			isKept: sessionId => kept && sessionId === "pinned",
		});
		const pinned = fakeStore("pinned");
		const plain = fakeStore("plain");
		const newest = fakeStore("newest");
		stores.retain(asStore(pinned));
		stores.retain(asStore(plain));
		stores.retain(asStore(newest));

		// Cap pressure evicts the unkept oldest (plain), not the kept one
		// retained earlier.
		expect(plain.disposed).toBe(1);
		expect(pinned.disposed).toBe(0);
		expect(stores.has("pinned")).toBe(true);

		// While kept (pinned / tab open), idle expiry does not apply.
		now = 1_000;
		stores.sweepIdle();
		expect(pinned.disposed).toBe(0);

		// Once unkept (pin removed / tab closed), the next sweep expires it.
		kept = false;
		stores.sweepIdle();
		expect(pinned.disposed).toBe(1);
	});

	it("drop() and disposeAll() unregister and dispose pooled stores", () => {
		const released: string[] = [];
		const stores = pool(() => 0, [], released);
		const a = fakeStore("a");
		const b = fakeStore("b");
		stores.retain(asStore(a));
		stores.retain(asStore(b));

		stores.drop("a");
		expect(a.disposed).toBe(1);
		expect(released).toEqual(["a"]);

		stores.disposeAll();
		expect(b.disposed).toBe(1);
		expect(released).toEqual(["a", "b"]);
		expect(stores.size).toBe(0);
	});
});
