/**
 * Engine badge: the 15px inline mark naming the local agent that drives a
 * bot (`BotIdentity.engine = "local:<engineId>"`), dsbot AgentBadge parity.
 *
 * Rendered BESIDE the bot's name (tile name line, chat-head pill) — it is
 * an inline companion of the text, not a corner badge on the face, so it
 * never competes with the crown/model/unread corner system. Message
 * speaker heads do not carry it (dsbot parity).
 *
 * Icon source: the vendored `@lobehub/icons` Mono brand components (the same
 * icon family as the workbench `ModelBrandIcon`), mapped by built-in local
 * engine id. Unknown/custom engine ids, named-account profile ids
 * (`codex@work`) and the few built-in engines that have no LobeHub mark yet
 * (`factory-droid`, `auggie`, `iflow` in icons 6.16) keep the two-letter
 * monogram on the shared token surface (no invented colors).
 */

import Antigravity from "@lobehub/icons/es/Antigravity";
import ClaudeCode from "@lobehub/icons/es/ClaudeCode";
import Cline from "@lobehub/icons/es/Cline";
import CodeBuddy from "@lobehub/icons/es/CodeBuddy";
import Codex from "@lobehub/icons/es/Codex";
import Cursor from "@lobehub/icons/es/Cursor";
import Devin from "@lobehub/icons/es/Devin";
import GeminiCLI from "@lobehub/icons/es/GeminiCLI";
import GithubCopilot from "@lobehub/icons/es/GithubCopilot";
import Goose from "@lobehub/icons/es/Goose";
import Grok from "@lobehub/icons/es/Grok";
import Junie from "@lobehub/icons/es/Junie";
import KiloCode from "@lobehub/icons/es/KiloCode";
import Kimi from "@lobehub/icons/es/Kimi";
import Kiro from "@lobehub/icons/es/Kiro";
import Minimax from "@lobehub/icons/es/Minimax";
import Mistral from "@lobehub/icons/es/Mistral";
import OpenCode from "@lobehub/icons/es/OpenCode";
import Qoder from "@lobehub/icons/es/Qoder";
import Qwen from "@lobehub/icons/es/Qwen";
import Windsurf from "@lobehub/icons/es/Windsurf";
import Zhipu from "@lobehub/icons/es/Zhipu";
import type { ReactNode } from "react";

type BrandGlyph = (props: { size?: number; className?: string }) => ReactNode;

function glyph(component: unknown): BrandGlyph {
	return component as BrandGlyph;
}

/** Built-in engine id → LobeHub Mono brand mark (the product the CLI ships
 *  as: Claude Code, Codex, Gemini CLI, GitHub Copilot, Kilo Code, Zhipu's GLM
 *  Agent, Mistral Vibe, …). Mirrors the daemon's BUILTIN_LOCAL_AGENTS ids in
 *  local-agents/registry.ts; `windsurf` is mapped too so a future/legacy
 *  engine id keeps its brand mark. Ids absent here fall back to monogram. */
const ENGINE_ICONS: Readonly<Record<string, BrandGlyph>> = {
	claude: glyph(ClaudeCode),
	codex: glyph(Codex),
	devin: glyph(Devin),
	cursor: glyph(Cursor),
	copilot: glyph(GithubCopilot),
	gemini: glyph(GeminiCLI),
	antigravity: glyph(Antigravity),
	opencode: glyph(OpenCode),
	cline: glyph(Cline),
	kilo: glyph(KiloCode),
	goose: glyph(Goose),
	grok: glyph(Grok),
	kimi: glyph(Kimi),
	qwen: glyph(Qwen),
	codebuddy: glyph(CodeBuddy),
	qoder: glyph(Qoder),
	minimax: glyph(Minimax),
	glm: glyph(Zhipu),
	kiro: glyph(Kiro),
	"mistral-vibe": glyph(Mistral),
	junie: glyph(Junie),
	windsurf: glyph(Windsurf),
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
 *  ("my-agent" → "MA"); a one-letter/single-char id keeps its sole letter.
 *  Profile ids (`codex@work`, `claude@work`) are not in the brand table and
 *  take the monogram like any custom engine. */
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
	const Glyph = ENGINE_ICONS[id];
	return (
		<span className="gui-bot-engine-badge" data-bot-engine-badge={id} role="img" aria-label={id} title={id}>
			{Glyph ? (
				<span className="gui-bot-engine-badge-glyph" aria-hidden="true">
					<Glyph size={11} className="gui-bot-engine-badge-svg" />
				</span>
			) : (
				<span className="gui-bot-engine-badge-mono" aria-hidden="true">
					{engineMonogram(id)}
				</span>
			)}
		</span>
	);
}
