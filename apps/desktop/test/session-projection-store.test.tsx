import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import type { ContextUsageProjection } from "@musepi/pi-wire";

const initial = (): ContextUsageProjection => ({
	model: "prov/m",
	tokens: 100,
	contextWindow: 1000,
	percent: 10,
	usage: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100, cost: 0, cacheHitRate: null },
});

afterEach(() => {
	document.body.innerHTML = "";
});

describe("session projection store", () => {
	it("applies projection envelopes and seeds from the resume snapshot", () => {
		const store = new GuiSessionStore(
			"s1",
			{
				entries: [],
				cursor: 0,
				projections: { values: { contextUsage: initial() }, seq: 0 },
			},
			"C:/workspace",
		);
		expect(store.getSnapshot().projections.get("contextUsage")).toEqual(initial());
		store.apply({
			kind: "projection",
			seq: 0,
			payload: { changes: [{ key: "contextUsage", value: { ...initial(), tokens: 400, percent: 40 } }] },
		});
		expect((store.getSnapshot().projections.get("contextUsage") as ContextUsageProjection).tokens).toBe(400);
		store.dispose();
	});
});
