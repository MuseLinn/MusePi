import { describe, expect, test } from "bun:test";
import { discoverBundledPluginPaths } from "../../src/discovery/builtin";
import { getExtensionNameFromPath } from "../../src/discovery/helpers";

/**
 * The real registry, not a fixture: the bell vanished once because a bundled
 * plugin resolved to an id another one already owned, so the loser was marked
 * shadowed and its slots never mounted. This asserts the notification centre
 * is a DISTINCT id in the same list the daemon reads.
 */
describe("bundled plugin inventory", () => {
	test("the notification centre resolves to its own id", async () => {
		const paths = await discoverBundledPluginPaths({ scope: "all" });
		const ids = paths.map(getExtensionNameFromPath);
		expect(ids).toContain("notification-center");
		// Exactly one entry owns that id: a duplicate would shadow one of them.
		expect(ids.filter(id => id === "notification-center").length).toBe(1);
	});

	test("no bundled id is claimed twice", async () => {
		const paths = await discoverBundledPluginPaths({ scope: "all" });
		const ids = paths.map(getExtensionNameFromPath);
		const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
		expect([...new Set(duplicates)]).toEqual([]);
	});
});
