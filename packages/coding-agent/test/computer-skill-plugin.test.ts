import { describe, expect, it } from "bun:test";
import type { ExtensionSkillDeclaration } from "../src/extensibility/extensions/types";
import { apply } from "../src/plugins/io/computer/index";

describe("computer plugin skill", () => {
	it("registers the computer-use skill with mandatory-read guidance", () => {
		const skills: ExtensionSkillDeclaration[] = [];
		const ctx = {
			effect: () => () => {},
			skills: {
				register: (skill: ExtensionSkillDeclaration) => {
					skills.push(skill);
				},
			},
		};
		apply(ctx as never);
		expect(skills).toHaveLength(1);
		expect(skills[0]?.name).toBe("computer-use");
		expect(skills[0]?.description).toContain("MUST read and follow this entire skill before any computer tool call");
		expect(skills[0]?.content).toContain("Mandatory prerequisite");
		expect(skills[0]?.content).toContain("Before the first access to an application");
		expect(skills[0]?.content).toContain("sendKeyEvent");
	});
});
