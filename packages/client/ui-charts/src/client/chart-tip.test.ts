import { describe, expect, test } from "bun:test";
import { tipRowsFor, tipStyleFor } from "./chart-tip";

describe("tipRowsFor (dsbot tooltip rules)", () => {
	test("filters zero rows, sorts descending, and shows share only for multi-row buckets", () => {
		const { rows, total } = tipRowsFor(
			[
				{ name: "m0", color: "#111", value: 700 },
				{ name: "m1", color: "#222", value: 200 },
				{ name: "more", color: "#333", value: 100 },
				{ name: "zero", color: "#444", value: 0 },
			],
			n => `${n}`,
		);
		expect(total).toBe(1000);
		expect(rows.map(r => r.name)).toEqual(["m0", "m1", "more"]);
		expect(rows.map(r => r.shareLabel)).toEqual(["70%", "20%", "10%"]);
	});

	test("single positive series omits the redundant 100% share", () => {
		const { rows } = tipRowsFor([{ name: "only", color: "#111", value: 500 }], n => `${n}`);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.shareLabel).toBeUndefined();
	});

	test("all-zero bucket yields no rows and a zero total", () => {
		const { rows, total } = tipRowsFor([{ name: "a", color: "#111", value: 0 }], n => `${n}`);
		expect(rows).toEqual([]);
		expect(total).toBe(0);
	});
});

describe("tipStyleFor (flip at the midpoint)", () => {
	test("left half anchors left of the point, right half anchors right", () => {
		expect(tipStyleFor(1, 10, 100, 800)).toEqual({ left: 108 });
		expect(tipStyleFor(9, 10, 700, 800)).toEqual({ right: 108 });
	});
});
