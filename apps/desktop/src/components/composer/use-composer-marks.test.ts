import { describe, expect, test } from "bun:test";
import { buildSessionTitleMap } from "@musepi/client-ui-composer/src/composer/use-composer-marks";

/** The regression behind `@history://<id>` chips painting `01a2401e`: the old
 *  lookup read ONLY `session.tree` labels and dropped the `title` that
 *  `session.list` already carries, so a tree that came up short (or a session
 *  only present in the list) fell straight through to the 8-char id slice. */

const list = (rows: Array<{ id: string; title?: string; cwd?: string }>) => rows;
const tree = (nodes: Array<{ id: string; label?: string; children?: unknown[] }>) =>
	nodes.map(node => ({
		entry: { id: node.id, label: node.label },
		children: (node.children ?? []) as never[],
	}));

describe("buildSessionTitleMap", () => {
	test("uses session.list.title when the tree has no label", () => {
		const titles = buildSessionTitleMap(list([{ id: "s1", title: "Three.js:实现3d动态骑自行车" }]), tree([]));
		expect(titles.get("s1")).toBe("Three.js:实现3d动态骑自行车");
	});

	test("prefers the tree label when both exist (rename wins)", () => {
		const titles = buildSessionTitleMap(
			list([{ id: "s1", title: "stale title" }]),
			tree([{ id: "s1", label: "fresh title" }]),
		);
		expect(titles.get("s1")).toBe("fresh title");
	});

	test("falls back to the cwd basename, splitting Windows paths", () => {
		const titles = buildSessionTitleMap(list([{ id: "s1", cwd: "D:\\Projects\\Agents\\MusePi" }]), tree([]));
		expect(titles.get("s1")).toBe("MusePi");
	});

	test("keeps a tree-only session that the list omitted", () => {
		const titles = buildSessionTitleMap(list([]), tree([{ id: "s2", label: "Only in tree" }]));
		expect(titles.get("s2")).toBe("Only in tree");
	});

	test("a blank title does not win over the cwd basename", () => {
		const titles = buildSessionTitleMap(list([{ id: "s1", title: "   ", cwd: "/work/pi" }]), tree([]));
		expect(titles.get("s1")).toBe("pi");
	});

	test("survives malformed (non-array) responses", () => {
		expect(buildSessionTitleMap(undefined, undefined).size).toBe(0);
	});
});
