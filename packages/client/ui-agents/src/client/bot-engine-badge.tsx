/**
 * Engine badge: the 15px inline mark naming the local agent that drives a
 * bot (`BotIdentity.engine = "local:<engineId>"`), dsbot AgentBadge parity.
 *
 * Rendered BESIDE the bot's name (tile name line, chat-head pill) — it is
 * an inline companion of the text, not a corner badge on the face, so it
 * never competes with the crown/model/unread corner system. Message
 * speaker heads do not carry it (dsbot parity).
 *
 * Icon source: the vendored simple-icons single-icon deep imports (the
 * same collection the connector brand marks generate from) for the
 * builtin engines whose marks ship there; everything else — custom
 * local agents included — falls back to a two-letter monogram derived
 * from the engine id, on the shared token surface (no invented colors).
 */

import type { ReactNode } from "react";
import { type SimpleIcon, siClaudecode, siCodebuddy, siGithubcopilot, siKimi, siOpencode } from "simple-icons";

/** Engine id (the part after `local:`) → simple-icons slug, for the builtin
 *  local agents whose marks ship in the vendored collection. Mirrors the
 *  daemon's BUILTIN_LOCAL_AGENTS ids (registry.ts): claude / codex /
 *  copilot / antigravity / opencode / kimi / codebuddy. `codex` and
 *  `antigravity` have no simple-icons mark — they take the monogram. */
const ENGINE_ICONS: Readonly<Record<string, SimpleIcon>> = {
	claude: siClaudecode,
	copilot: siGithubcopilot,
	opencode: siOpencode,
	kimi: siKimi,
	codebuddy: siCodebuddy,
};

/** The binding route prefix, mirrored from the daemon's
 *  `localEngineIdOf` (local-agents/provider.ts) so the client never
 *  imports daemon code for one string rule. */
const LOCAL_ENGINE_PREFIX = "local:";

/** The engine id a bot is bound to, or null when it runs the built-in
 *  engine (no `engine` field) — the badge's render gate. */
export function engineBadgeId(engine: string | undefined | null): string | null {
	if (!engine?.startsWith(LOCAL_ENGINE_PREFIX)) return null;
	const id = engine.slice(LOCAL_ENGINE_PREFIX.length).trim();
	return id || null;
}

/** Two-letter monogram for an engine id without a shipped brand mark:
 *  first letters of the first two separator-delimited words, uppercased
 *  ("codex" → "CO", "my-agent" → "MA"); a one-letter/single-char id
 *  keeps its sole letter. */
export function engineMonogram(id: string): string {
	const parts = id
		.trim()
		.split(/[\s\-_/.]+/)
		.filter(Boolean);
	if (parts.length === 0) return "?";
	if (parts.length === 1) {
		const word = parts[0]!;
		return (word.length > 1 ? word.slice(0, 2) : word).toLocaleUpperCase();
	}
	return (([...parts[0]!][0] ?? "?") + ([...parts[1]!][0] ?? "")).toLocaleUpperCase();
}

/**
 * Inline engine badge. Returns null for a built-in bot (no `engine`
 * binding) — callers mount it unconditionally next to the name.
 */
export function BotEngineBadge({ engine }: { engine?: string | null }): ReactNode {
	const id = engineBadgeId(engine);
	if (id === null) return null;
	const icon = ENGINE_ICONS[id];
	return (
		<span className="gui-bot-engine-badge" data-bot-engine-badge={id} role="img" aria-label={id} title={id}>
			{icon ? (
				<svg viewBox="0 0 24 24" width={11} height={11} aria-hidden="true" focusable="false">
					<path d={icon.path} fill="currentColor" />
				</svg>
			) : (
				<span className="gui-bot-engine-badge-mono" aria-hidden="true">
					{engineMonogram(id)}
				</span>
			)}
		</span>
	);
}
