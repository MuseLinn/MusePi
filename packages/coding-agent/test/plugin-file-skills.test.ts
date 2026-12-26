import { describe, expect, it } from "bun:test";
import * as path from "node:path";
import { loadSkills } from "../src/extensibility/skills";
import { PRODUCT_SKILL_NAMES as DECLARED_PRODUCT_SKILLS } from "../src/plugins/prompt/product-skills/index";

const DISABLE_THIRD_PARTY_SKILLS = {
	enableCodexUser: false,
	enableClaudeUser: false,
	enableClaudeProject: false,
	enablePiUser: false,
	enablePiProject: false,
	enableAgentsUser: false,
	enableAgentsProject: false,
} as const;

const PRODUCT_SKILL_NAMES = new Set<string>(DECLARED_PRODUCT_SKILLS);

describe("MusePi plugin file skills", () => {
	it("loads package resources and removes the package skills when its plugin is disabled", async () => {
		const enabled = await loadSkills({ ...DISABLE_THIRD_PARTY_SKILLS });
		const product = enabled.skills.filter(skill => PRODUCT_SKILL_NAMES.has(skill.name));
		expect(product.map(skill => skill.name).sort()).toEqual([...DECLARED_PRODUCT_SKILLS].sort());

		for (const name of ["musepi-customizations", "musepi-theme"] as const) {
			const skill = product.find(item => item.name === name);
			expect(skill).toBeDefined();
			expect(skill?.filePath).toBe(
				path.resolve(import.meta.dir, `../src/plugins/prompt/product-skills/skills/${name}/SKILL.md`),
			);
			expect(skill?.description.trim().length).toBeGreaterThan(20);
			expect(skill?.version).toBe("1.0.0");
		}

		const design = product.find(skill => skill.name === "ui-ux-pro-max");
		expect(design?.filePath).toBe(
			path.resolve(import.meta.dir, "../src/plugins/prompt/product-skills/skills/ui-ux-pro-max/SKILL.md"),
		);
		expect(await Bun.file(path.join(design?.baseDir ?? "", "scripts/search.py")).exists()).toBe(true);

		const disabled = await loadSkills({
			...DISABLE_THIRD_PARTY_SKILLS,
			disabledExtensions: ["musepi-product-skills"],
		});
		expect(disabled.skills.some(skill => PRODUCT_SKILL_NAMES.has(skill.name))).toBe(false);
		// musepi-android-emulator is default-OFF until opted in via enabledOptionalExtensions.
		expect(disabled.skills.some(skill => skill.name === "android-emulator")).toBe(false);
	});
});
