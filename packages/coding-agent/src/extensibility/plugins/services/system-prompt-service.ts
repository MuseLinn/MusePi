/**
 * `systemPrompt` as a Cordis service — dsh's name and granularity for this seam.
 *
 * dsh registers it as a plugin row (`- id: system-prompt` /
 * `name: '@deepseek-ai/dsh-system-prompt'`) and exposes `section()`, `context()` and
 * `getSectionOrder()` on `ctx.systemPrompt`. MusePi's facade calls the same capability
 * `prompts.register`; the name here follows dsh rather than the facade, because the facade is
 * what is being retired.
 *
 * Registering a section only appends to the calling plugin's record: the prompt is assembled
 * later, from every mounted plugin's sections. Nothing renders at registration time, which is
 * why this needs no ordering or lifecycle of its own beyond the fiber that owns it.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ExtensionPromptSection } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** The `systemPrompt` service a plugin resolves. */
export class SystemPromptService extends Service {
	constructor(ctx: Context) {
		super(ctx, "systemPrompt");
	}

	/**
	 * Contribute one prompt section.
	 *
	 * A section is data — a name, an order, and the text (or a function producing it). The
	 * plugin owns it for as long as its fiber lives, which is what makes unloading a plugin
	 * remove its words from the prompt rather than leaving them behind.
	 */
	section(section: ExtensionPromptSection): void {
		pluginOf(this.ctx, "systemPrompt").promptSections.push(section);
	}
}

export default SystemPromptService;
