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

import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";
import type { Extension, ExtensionPromptSection } from "../../extensions/types";
import { PLUGIN_KEY } from "./core-services";

/** The record for the fiber making this call. Throws outside a plugin mount. */
function pluginOf(ctx: Context): Extension {
	const record = (ctx as Context & { [PLUGIN_KEY]?: Extension })[PLUGIN_KEY];
	if (record === undefined) {
		throw new Error(
			"ctx.systemPrompt was used outside a plugin mount: the service resolves the calling plugin from its fiber context.",
		);
	}
	return record;
}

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
		pluginOf(this.ctx).promptSections.push(section);
	}
}

export default SystemPromptService;
