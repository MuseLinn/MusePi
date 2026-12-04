import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import {
	estimateRowHeight,
	HEIGHT_MAX_KEYS,
	RowHeightMean,
	readRowHeights,
	writeRowHeights,
} from "../src/components/transcript/row-heights";

describe("RowHeightMean", () => {
	it("prices unmeasured rows from real measurements, not the cold guess", () => {
		// The whole point of the mean: a transcript's rows are nothing like a
		// per-kind constant (here 200px rows against a 40px guess), and every row
		// whose guess is replaced shifts the content below it.
		const mean = new RowHeightMean();
		expect(mean.average(40)).toBe(40);
		mean.set("a", 200);
		mean.set("b", 200);
		expect(mean.average(40)).toBe(200);
	});

	it("replaces a row's contribution instead of counting it twice", () => {
		// A row that resizes (a fold collapsing, a widget reporting) is one row,
		// not two samples.
		const mean = new RowHeightMean();
		mean.set("a", 100);
		mean.set("a", 300);
		expect(mean.size).toBe(1);
		expect(mean.average(0)).toBe(300);
	});

	it("stops retired rows from pricing their siblings", () => {
		// A collapsed fold is 33px and correct for itself; as a guess for the
		// reply below it, it is worse than no information.
		const mean = new RowHeightMean();
		mean.set("big", 400);
		mean.set("fold", 33);
		expect(mean.average(0)).toBeCloseTo(216.5, 1);
		mean.retire("fold");
		expect(mean.average(0)).toBe(400);
	});

	it("clamps the mean so one pathological row cannot inflate everything", () => {
		const mean = new RowHeightMean();
		mean.set("widget", 500_000);
		expect(mean.average(40)).toBe(4000);
	});

	it("ignores non-finite and negative heights", () => {
		const mean = new RowHeightMean();
		mean.set("a", Number.NaN);
		mean.set("b", -5);
		expect(mean.size).toBe(0);
		expect(mean.average(40)).toBe(40);
	});
});

describe("estimateRowHeight", () => {
	it("keeps structural rows on their own constant", () => {
		// A divider is a divider: the content mean would be wrong for it in the
		// other direction, and there are enough of them to matter.
		const mean = new RowHeightMean();
		mean.set("reply", 400);
		expect(estimateRowHeight("compaction", 36, mean)).toBe(36);
		expect(estimateRowHeight("model_change", 24, mean)).toBe(24);
	});

	it("uses the transcript's own mean for content rows", () => {
		const mean = new RowHeightMean();
		mean.set("reply", 300);
		expect(estimateRowHeight("assistant", 96, mean)).toBe(300);
	});

	it("prices unmeasured rows from their own kind, not the tall-tail mean", () => {
		// A frozen global mean from tall assistant replies used to overprice
		// every short toolResult on the first pass (virt-cost ~112px median
		// estimate error). Kind buckets keep the guesses local.
		const mean = new RowHeightMean();
		for (let i = 0; i < 12; i++) mean.set("a-" + i, 400, "assistant");
		mean.set("t-0", 60, "toolResult");
		expect(estimateRowHeight("assistant", 96, mean)).toBe(400);
		expect(estimateRowHeight("toolResult", 56, mean)).toBe(60);
	});

});

// Same storage stub the fold-persistence suite uses: the module reads
// `localStorage` at CALL time, so swapping the binding for this file is enough,
// and it is restored afterwards so later files in the process are unaffected.
const realLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
	configurable: true,
	value: {
		getItem: (key: string): string | null => store.get(key) ?? null,
		setItem: (key: string, value: string): void => void store.set(key, String(value)),
		removeItem: (key: string): void => void store.delete(key),
	},
});
afterAll(() => {
	if (realLocalStorage === undefined) {
		Reflect.deleteProperty(globalThis, "localStorage");
		return;
	}
	Object.defineProperty(globalThis, "localStorage", { configurable: true, value: realLocalStorage });
});

describe("persistence", () => {
	beforeEach(() => {
		store.clear();
	});

	it("round-trips a session's heights", () => {
		const mean = new RowHeightMean();
		mean.set("u-1", 59);
		mean.set("a-2", 240);
		writeRowHeights("session-a", mean);

		const restored = readRowHeights("session-a");
		expect(restored.size).toBe(2);
		expect(restored.average(0)).toBeCloseTo(149.5, 1);
	});

	it("serves a seeded row's EXACT height, not the mean", () => {
		// A warm revisit must price known rows from their real height: one row can
		// be 30x another, so the mean is no substitute. This is the difference
		// between a persisted blob that does something and one that is only
		// averaged and thrown away.
		const mean = new RowHeightMean();
		mean.set("tiny", 33);
		mean.set("huge", 900);
		writeRowHeights("warm", mean);
		const restored = readRowHeights("warm");
		expect(restored.get("tiny")).toBe(33);
		expect(restored.get("huge")).toBe(900);
		// An unmeasured row still falls back to a guess.
		expect(restored.get("never-seen")).toBeUndefined();
	});

	it("distinguishes a row's open and closed states", () => {
		// folds and runs change height when toggled, so their keys carry the
		// state; serving the collapsed 33px to the expanded row would make the
		// window wrong by hundreds of pixels.
		const mean = new RowHeightMean();
		mean.set("fold:12:closed", 33);
		mean.set("fold:12:open", 480);
		writeRowHeights("disclosure", mean);
		const restored = readRowHeights("disclosure");
		expect(restored.get("fold:12:closed")).toBe(33);
		expect(restored.get("fold:12:open")).toBe(480);
	});

	it("keeps sessions separate", () => {
		const a = new RowHeightMean();
		a.set("x", 100);
		writeRowHeights("session-a", a);
		const b = new RowHeightMean();
		b.set("x", 900);
		writeRowHeights("session-b", b);

		expect(readRowHeights("session-a").average(0)).toBe(100);
		expect(readRowHeights("session-b").average(0)).toBe(900);
	});

	it("caps what it writes, keeping the newest measurements", () => {
		const mean = new RowHeightMean();
		for (let i = 0; i < HEIGHT_MAX_KEYS + 50; i++) mean.set(`k${i}`, 100);
		writeRowHeights("big", mean);

		const raw = localStorage.getItem("musepi-transcript-heights:big");
		expect(raw).not.toBeNull();
		expect(Object.keys(JSON.parse(raw as string) as object).length).toBe(HEIGHT_MAX_KEYS);
	});

	it("survives corrupt storage instead of breaking the transcript", () => {
		localStorage.setItem("musepi-transcript-heights:broken", "{not json");
		expect(readRowHeights("broken").size).toBe(0);
	});

	it("skips invalid entries but keeps the usable ones", () => {
		localStorage.setItem(
			"musepi-transcript-heights:mixed",
			JSON.stringify({ good: 120, bad: "tall", negative: -4, nan: null }),
		);
		const restored = readRowHeights("mixed");
		expect(restored.size).toBe(1);
		expect(restored.average(0)).toBe(120);
	});
});
