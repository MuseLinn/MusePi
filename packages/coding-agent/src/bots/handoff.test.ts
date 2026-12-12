import { describe, expect, it } from "bun:test";
import { buildPartHandoff, type HandoffEntry } from "./handoff";

const msg = (role: string, content: unknown): HandoffEntry => ({ type: "message", message: { role, content } });

describe("buildPartHandoff", () => {
	it("packs the compaction summary and the most recent exchanges", () => {
		const entries: HandoffEntry[] = [
			msg("user", "old question"),
			{ type: "compaction", summary: "Decided: ship the draft. Remaining: polish intro." },
			msg("user", "polish the intro please"),
			msg("assistant", [{ type: "text", text: "Done, intro tightened." }]),
			msg("toolResult", "skip me"),
		];
		const pack = buildPartHandoff(entries, { botName: "Chief", partIndex: 2, reason: "context" });
		expect(pack).toContain("[New conversation part 2]");
		expect(pack).toContain("Chief");
		expect(pack).toContain("filled its context window");
		expect(pack).toContain("Decided: ship the draft");
		expect(pack).toContain("- User: polish the intro please");
		expect(pack).toContain("- You: Done, intro tightened.");
		expect(pack).not.toContain("skip me");
	});

	it("caps to the last 10 exchanges and truncates long messages", () => {
		const entries: HandoffEntry[] = Array.from({ length: 20 }, (_, i) => msg("user", `q${i} ${"x".repeat(500)}`));
		const pack = buildPartHandoff(entries, { botName: "B", partIndex: 3, reason: "manual" });
		expect(pack).toContain("started a fresh part");
		expect(pack).not.toContain("q0 ");
		expect(pack).toContain("- User: q19");
		expect(pack).not.toContain("x".repeat(450));
	});

	it("stays honest with no entries at all", () => {
		const pack = buildPartHandoff([], { botName: "B", partIndex: 2, reason: "workspace" });
		expect(pack).toContain("working folder changed");
		expect(pack).not.toContain("Most recent exchanges");
	});
});
