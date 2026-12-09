/**
 * `skills` as a Cordis service — skill declarations a plugin contributes.
 *
 * A skill is data on the plugin's record (name, description, SKILL.md body); discovery and
 * listing read the record later, so the service only needs to know which plugin is calling.
 * Unloading that plugin therefore removes its skills with it.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ExtensionSkillDeclaration } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** The `skills` service a plugin resolves. */
export class SkillsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "skills");
	}

	/** Contribute one virtual skill (no backing SKILL.md file). */
	register(skill: ExtensionSkillDeclaration): void {
		if (!skill || typeof skill.name !== "string" || skill.name.length === 0) {
			throw new TypeError("registerSkill: skill.name is required");
		}
		pluginOf(this.ctx, "skills").skills.push(skill);
	}
}
