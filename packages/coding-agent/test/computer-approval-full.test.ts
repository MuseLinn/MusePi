import { describe, expect, it } from "bun:test";
import { computerApprovalAtLevel } from "../src/tools/computer";

describe("computer approval at computer.level=full (#W364-2)", () => {
	it("full tier skips the approval prompt at both read and exec tiers", () => {
		expect(computerApprovalAtLevel("full", { read_only: true })).toEqual({ tier: "read", policy: "allow" });
		expect(computerApprovalAtLevel("full", { read_only: false })).toEqual({ tier: "exec", policy: "allow" });
		expect(computerApprovalAtLevel("full", {})).toEqual({ tier: "exec", policy: "allow" });
	});

	it("other tiers keep the tier-only decision (mode/user policy still apply downstream)", () => {
		for (const level of [undefined, "off", "view", "background", "foreground"] as const) {
			expect(computerApprovalAtLevel(level, { read_only: true })).toBe("read");
			expect(computerApprovalAtLevel(level, { read_only: false })).toBe("exec");
		}
	});
});
