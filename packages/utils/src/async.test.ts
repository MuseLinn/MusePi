import { describe, expect, test } from "bun:test";
import { mapWithConcurrency } from "./async";

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe("mapWithConcurrency", () => {
	test("preserves input order regardless of completion order", async () => {
		const delays = [25, 5, 15, 0];
		const results = await mapWithConcurrency(delays, 4, async delay => {
			await sleep(delay);
			return delay * 2;
		});
		expect(results).toEqual([50, 10, 30, 0]);
	});

	test("never exceeds the limit in flight, and does run in parallel", async () => {
		let active = 0;
		let peak = 0;
		const results = await mapWithConcurrency([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 3, async value => {
			active++;
			peak = Math.max(peak, active);
			await sleep(5);
			active--;
			return value;
		});
		expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect(peak).toBe(3);
	});

	test("empty input resolves empty and a zero limit still runs serially", async () => {
		expect(await mapWithConcurrency([], 4, async (value: number) => value)).toEqual([]);
		expect(await mapWithConcurrency([1, 2], 0, async value => value * 10)).toEqual([10, 20]);
	});
});
