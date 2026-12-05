import { describe, expect, test } from "bun:test";
import { type MarketplaceCollection, resolveCollections } from "./collections";
import type { MarketplaceCardEntry } from "./types";

const entry = (name: string, extra: Partial<MarketplaceCardEntry> = {}): MarketplaceCardEntry => ({
	name,
	...extra,
});

const collection = (over: Partial<MarketplaceCollection> & { appRefs: string[] }): MarketplaceCollection => ({
	id: over.id ?? "c",
	title: over.title ?? "A set",
	blurb: undefined,
	...over,
});

describe("resolveCollections", () => {
	test("keeps the members the catalog actually has, in the collection's order", () => {
		const entries = [entry("b"), entry("a"), entry("c")];
		const [hit] = resolveCollections([collection({ appRefs: ["c", "a"] })], entries);
		expect(hit?.entries.map(e => e.name)).toEqual(["c", "a"]);
	});

	test("drops a collection that lost members below the pair", () => {
		const entries = [entry("a"), entry("z")];
		expect(resolveCollections([collection({ appRefs: ["a", "b"] })], entries)).toEqual([]);
	});

	test("drops a collection with no title", () => {
		const entries = [entry("a"), entry("b")];
		expect(resolveCollections([collection({ appRefs: ["a", "b"], title: "   " })], entries)).toEqual([]);
	});

	test("refuses a single-member collection and caps a long one at six", () => {
		const entries = Array.from({ length: 9 }, (_, i) => entry(`p${i}`));
		expect(resolveCollections([collection({ appRefs: ["p0"] })], entries)).toEqual([]);
		const [long] = resolveCollections([collection({ appRefs: entries.map(e => e.name) })], entries);
		expect(long?.entries.length).toBe(6);
	});

	test("dedupes repeated refs instead of counting them twice", () => {
		const entries = [entry("a"), entry("b")];
		expect(resolveCollections([collection({ appRefs: ["a", "a", "b"] })], entries)).toHaveLength(1);
		expect(resolveCollections([collection({ appRefs: ["a", "a"] })], entries)).toEqual([]);
	});

	test("resolves against the catalog's own names, not against ids", () => {
		const entries = [entry("alpha"), entry("beta", { marketplace: "other" })];
		const [hit] = resolveCollections([collection({ appRefs: ["alpha", "beta"] })], entries);
		expect(hit?.entries.map(e => e.marketplace ?? "")).toEqual(["", "other"]);
	});
});
