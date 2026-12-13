import { describe, expect, test } from "bun:test";
import { componentCounts } from "./PluginDetailDialog";

/**
 * The components header counts (dsh parity: 共N个 · x运行中 · y已停用).
 * 运行中 means the parent plugin is live and the component is enabled;
 * a component under a stopped parent counts as stopped even when its own
 * switch is on, because it cannot run.
 */
describe("componentCounts", () => {
	const mix = [{ enabled: true }, { enabled: true }, { enabled: false }];

	test("counts running only while the parent is active", () => {
		expect(componentCounts(mix, true)).toEqual({ total: 3, running: 2, stopped: 1 });
		expect(componentCounts(mix, false)).toEqual({ total: 3, running: 0, stopped: 3 });
	});

	test("empty set is all zeros", () => {
		expect(componentCounts([], true)).toEqual({ total: 0, running: 0, stopped: 0 });
	});
});
