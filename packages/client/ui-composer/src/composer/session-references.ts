/**
 * `@`-referenced conversations, made legible to the model.
 *
 * The `@history://<id>` token in the draft paints a chip for the reader, but on
 * its own the model receives only an opaque id: no title, and nothing that says
 * "this is a conversation you should read". The reference client appends a
 * `<referenced_sessions>` block naming each cited conversation (id, title, and
 * a pointer the read tool resolves) before the prompt leaves. This is that
 * client-side step for MusePi — `history://<id>` is the pointer here, resolved
 * by the `read` tool.
 */

const SESSION_TOKEN_RE = /@history:\/\/([A-Za-z0-9_-]+)/g;
const PLUGIN_TOKEN_RE = /@plugin:\/\/([^\s/?#]+)/g;
const RULE_TOKEN_RE = /@rule:\/\/([^\s?#]+)/g;

export interface ReferencedSession {
	id: string;
	title: string;
}

export interface ReferencedPlugin {
	id: string;
	name: string;
	description?: string;
}

export interface ReferencedRule {
	id: string;
	name: string;
	filePath?: string;
	pluginName?: string;
	description?: string;
}

function decodeTokenId(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

function uniqueTokens(text: string, re: RegExp, decode = false): string[] {
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const match of text.matchAll(re)) {
		const raw = match[1];
		if (!raw) continue;
		const id = decode ? decodeTokenId(raw) : raw;
		if (!id || seen.has(id)) continue;
		seen.add(id);
		ids.push(id);
	}
	return ids;
}

/** Unique session ids cited by `@history://<id>` tokens, in first-seen order. */
export function extractReferencedSessions(text: string): string[] {
	return uniqueTokens(text, SESSION_TOKEN_RE);
}

/** Unique decoded plugin ids cited by `@plugin://<id>` tokens, in first-seen order. */
export function extractReferencedPlugins(text: string): string[] {
	return uniqueTokens(text, PLUGIN_TOKEN_RE, true);
}

/** Unique decoded rule ids cited by `@rule://<id>` tokens, in first-seen order. */
export function extractReferencedRules(text: string): string[] {
	return uniqueTokens(text, RULE_TOKEN_RE, true);
}

function xmlAttr(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function renderReferencedSessions(sessions: readonly ReferencedSession[]): string {
	if (sessions.length === 0) return "";
	const lines = sessions.map(
		session =>
			`<session id="${xmlAttr(session.id)}" title="${xmlAttr(session.title)}" ref="history://${xmlAttr(session.id)}" />`,
	);
	return ["<referenced_sessions>", ...lines, "</referenced_sessions>"].join("\n");
}

export function renderReferencedPlugins(plugins: readonly ReferencedPlugin[]): string {
	if (plugins.length === 0) return "";
	const lines = plugins.map(plugin => {
		const desc = plugin.description?.trim() ? ` description="${xmlAttr(plugin.description.trim())}"` : "";
		return `<plugin id="${xmlAttr(plugin.id)}" name="${xmlAttr(plugin.name)}"${desc} />`;
	});
	return ["<referenced_plugins>", ...lines, "</referenced_plugins>"].join("\n");
}

export function renderReferencedRules(rules: readonly ReferencedRule[]): string {
	if (rules.length === 0) return "";
	const lines = rules.map(rule => {
		const pathAttr = rule.filePath?.trim() ? ` path="${xmlAttr(rule.filePath.trim())}"` : "";
		const pluginAttr = rule.pluginName?.trim() ? ` plugin="${xmlAttr(rule.pluginName.trim())}"` : "";
		const descAttr = rule.description?.trim() ? ` description="${xmlAttr(rule.description.trim())}"` : "";
		return `<rule id="${xmlAttr(rule.id)}" name="${xmlAttr(rule.name)}"${pathAttr}${pluginAttr}${descAttr} />`;
	});
	return ["<referenced_rules>", ...lines, "</referenced_rules>"].join("\n");
}

/** Append the reference block for every `@history://<id>` in `text`. Returns
 *  `text` unchanged when it cites no conversation. */
export function withSessionReferences(text: string, titleOf: (id: string) => string | undefined): string {
	const ids = extractReferencedSessions(text);
	if (ids.length === 0) return text;
	const block = renderReferencedSessions(ids.map(id => ({ id, title: titleOf(id)?.trim() || id })));
	return block ? `${text}\n\n${block}` : text;
}

/** Append model-readable metadata blocks for every `@history://`, `@plugin://`,
 *  and `@rule://` token in `text`. Leaves plain text untouched. */
export function withComposerReferences(
	text: string,
	resolvers: {
		sessionTitle(id: string): string | undefined;
		pluginMeta?(id: string): ReferencedPlugin | undefined;
		ruleMeta?(id: string): ReferencedRule | undefined;
	},
): string {
	const blocks: string[] = [];
	const sessionIds = extractReferencedSessions(text);
	if (sessionIds.length > 0) {
		blocks.push(
			renderReferencedSessions(sessionIds.map(id => ({ id, title: resolvers.sessionTitle(id)?.trim() || id }))),
		);
	}
	const pluginIds = extractReferencedPlugins(text);
	if (pluginIds.length > 0) {
		blocks.push(
			renderReferencedPlugins(
				pluginIds.map(id => {
					const meta = resolvers.pluginMeta?.(id);
					return meta ? { ...meta, id } : { id, name: id };
				}),
			),
		);
	}
	const ruleIds = extractReferencedRules(text);
	if (ruleIds.length > 0) {
		blocks.push(
			renderReferencedRules(
				ruleIds.map(id => {
					const meta = resolvers.ruleMeta?.(id);
					return meta ? { ...meta, id } : { id, name: id };
				}),
			),
		);
	}
	return blocks.length > 0 ? `${text}\n\n${blocks.join("\n\n")}` : text;
}
