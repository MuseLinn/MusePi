import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboundSeenStore } from "./inbound-seen";

/**
 * The persisted seen-key store behind webhook idempotency and channel
 * replay suppression. Its contract is restart-shaped: a key claimed before
 * a daemon restart must still be claimed after it, expired keys must free
 * up, and a corrupt store file must degrade to in-memory dedupe instead of
 * refusing traffic.
 */

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function freshFile(): string {
	const dir = mkdtempSync(join(tmpdir(), "musepi-inbound-seen-"));
	dirs.push(dir);
	return join(dir, "seen.json");
}

describe("InboundSeenStore", () => {
	test("a key claims once, and the claim survives a new instance on the same file", () => {
		const file = freshFile();
		const first = new InboundSeenStore({ file, ttlMs: 60_000 });
		expect(first.claim("delivery-1")).toBe(true);
		expect(first.claim("delivery-1")).toBe(false);

		const restarted = new InboundSeenStore({ file, ttlMs: 60_000 });
		expect(restarted.has("delivery-1")).toBe(true);
		expect(restarted.claim("delivery-1")).toBe(false);
		expect(restarted.claim("delivery-2")).toBe(true);
	});

	test("an expired key can be claimed again", () => {
		const file = freshFile();
		let now = 1_000_000;
		const store = new InboundSeenStore({ file, ttlMs: 1_000, now: () => now });
		expect(store.claim("k")).toBe(true);
		expect(store.claim("k")).toBe(false);
		now += 1_001;
		expect(store.has("k")).toBe(false);
		expect(store.claim("k")).toBe(true);
	});

	test("expired entries are pruned from the persisted file on load", () => {
		const file = freshFile();
		writeFileSync(file, JSON.stringify({ stale: 500, live: 9_999_999 }), "utf8");
		const store = new InboundSeenStore({ file, ttlMs: 1_000, now: () => 1_000 });
		expect(store.has("stale")).toBe(false);
		expect(store.has("live")).toBe(true);
		expect(store.size()).toBe(1);
	});

	test("the bound evicts oldest-first instead of growing without limit", () => {
		const file = freshFile();
		const store = new InboundSeenStore({ file, ttlMs: 60_000, maxEntries: 2 });
		expect(store.claim("a")).toBe(true);
		expect(store.claim("b")).toBe(true);
		expect(store.claim("c")).toBe(true);
		expect(store.has("a")).toBe(false);
		expect(store.has("b")).toBe(true);
		expect(store.has("c")).toBe(true);
		expect(store.size()).toBe(2);
	});

	test("a corrupt store file starts empty and still claims", () => {
		const file = freshFile();
		writeFileSync(file, "not json{", "utf8");
		const store = new InboundSeenStore({ file, ttlMs: 60_000 });
		expect(store.claim("k")).toBe(true);
		// The claim rewrites the file as valid JSON for the next restart.
		const persisted = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		expect(typeof persisted.k).toBe("number");
	});
});
