import { describe, expect, it } from "bun:test";
import { WELCOME_MODES_FALLBACK } from "../src/lib/welcome-modes";

describe("welcome composer preset chip fallback", () => {
	it("lists every builtin preset in seat order, including ptc and minimal", () => {
		expect(WELCOME_MODES_FALLBACK.map(mode => mode.id)).toEqual([
			"work",
			"chat",
			"ptc",
			"minimal",
			"design",
			"creator",
		]);
		expect(WELCOME_MODES_FALLBACK.map(mode => mode.label)).toEqual([
			"Work",
			"Chat",
			"PTC",
			"Minimal",
			"Design",
			"Creator",
		]);
	});
});
