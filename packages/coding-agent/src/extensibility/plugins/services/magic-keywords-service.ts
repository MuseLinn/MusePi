/**
 * `magicKeywords` as a Cordis service — a plugin's declared magic keywords.
 *
 * Before this seam the registration went through the loader's runtime queue: the façade pushed
 * into a shared `pendingMagicKeywordRegistrations` array, the loader drained it after each
 * factory, and a mirror list on the façade let `loadExtensions` report one factory's
 * contributions. The keyword therefore belonged to whoever drained it, not to the plugin that
 * declared it.
 *
 * Keeping the keywords on the plugin's own record makes the attribution real: unloading a
 * plugin removes its words with it, and every consumer (the session host, the SDK preload)
 * reads the same list instead of a queue that has to be emptied in the right order.
 *
 * Validation stays exactly where it was — a keyword needs a name and a non-empty notice — so a
 * malformed registration still fails at the factory instead of surfacing as a dead prefix.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { Extension, ExtensionMagicKeyword } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** Register one magic keyword on an extension's record. */
export function registerMagicKeywordFor(extension: Extension, keyword: ExtensionMagicKeyword): void {
	if (!keyword || typeof keyword.name !== "string" || keyword.name.length === 0) {
		throw new TypeError("registerMagicKeyword: keyword.name is required");
	}
	if (typeof keyword.notice !== "string" || keyword.notice.trim().length === 0) {
		throw new TypeError(`registerMagicKeyword: notice required for "${keyword.name}"`);
	}
	extension.magicKeywords.push({ ...keyword, sourceId: extension.path });
}

/** The `magicKeywords` service a plugin resolves. */
export class MagicKeywordsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "magicKeywords");
	}

	register(keyword: ExtensionMagicKeyword): void {
		registerMagicKeywordFor(pluginOf(this.ctx, "magicKeywords"), keyword);
	}
}
