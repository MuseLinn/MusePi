import { describe, expect, it } from "bun:test";
import type { HandoffEntry } from "./handoff";
import { buildStewardPrompt, parseStewardVerdict } from "./steward";

const msg = (role: string, content: unknown): HandoffEntry => ({ type: "message", message: { role, content } });

describe("buildStewardPrompt", () => {
	it("keeps newest exchanges in chronological order under budget", () => {
		const entries: HandoffEntry[] = [
			msg("user", "old"),
			msg("assistant", "answer one"),
			msg("user", "newer ask"),
			msg("assistant", [{ type: "text", text: "newest answer" }]),
			msg("toolResult", "not conversation"),
		];
		const prompt = buildStewardPrompt(entries);
		expect(prompt).toContain("User: old");
		expect(prompt).toContain("Bot: newest answer");
		expect(prompt).not.toContain("not conversation");
		expect(prompt.indexOf("User: old")).toBeLessThan(prompt.indexOf("Bot: newest answer"));
	});

	it("truncates per message and drops what exceeds the budget, newest first", () => {
		const entries: HandoffEntry[] = Array.from({ length: 5 }, (_, i) => msg("user", `m${i} ${"x".repeat(4000)}`));
		const prompt = buildStewardPrompt(entries);
		// Per-message cap (1500) × budget (6000): the newest three survive
		// (clipped), the earliest no longer fit and are dropped whole.
		expect(prompt).toContain("User: m4");
		expect(prompt).toContain("User: m3");
		expect(prompt).not.toContain("User: m0");
		expect(prompt.length).toBeLessThanOrEqual(6100);
	});

	it("is empty when there is no conversation", () => {
		expect(buildStewardPrompt([])).toBe("");
		expect(buildStewardPrompt([msg("toolResult", "x")])).toBe("");
	});
});

describe("parseStewardVerdict", () => {
	it("parses switch and compact verdicts", () => {
		expect(parseStewardVerdict('{"action":"switch"}')).toBe("switch");
		expect(parseStewardVerdict('{"action":"compact","reason":"mid-task"}')).toBe("compact");
	});

	it("finds the JSON object inside surrounding prose", () => {
		expect(parseStewardVerdict('Verdict: {"action":"compact"} — work in flight')).toBe("compact");
	});

	it("returns null for anything else", () => {
		expect(parseStewardVerdict("switch")).toBeNull();
		expect(parseStewardVerdict('{"action":"later"}')).toBeNull();
		expect(parseStewardVerdict("{not json")).toBeNull();
		expect(parseStewardVerdict("")).toBeNull();
	});
});
