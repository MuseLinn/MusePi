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
import AntigravityColor from "@lobehub/icons/es/Antigravity/components/Color";
import AntigravityMono from "@lobehub/icons/es/Antigravity/components/Mono";
import ClaudeCode from "@lobehub/icons/es/ClaudeCode";
import ClaudeCodeColor from "@lobehub/icons/es/ClaudeCode/components/Color";
import ClaudeCodeMono from "@lobehub/icons/es/ClaudeCode/components/Mono";
import Cline from "@lobehub/icons/es/Cline";
import ClineMono from "@lobehub/icons/es/Cline/components/Mono";
import CodeBuddy from "@lobehub/icons/es/CodeBuddy";
import CodeBuddyColor from "@lobehub/icons/es/CodeBuddy/components/Color";
import CodeBuddyMono from "@lobehub/icons/es/CodeBuddy/components/Mono";
import Codex from "@lobehub/icons/es/Codex";
import CodexColor from "@lobehub/icons/es/Codex/components/Color";
import CodexMono from "@lobehub/icons/es/Codex/components/Mono";
import Cursor from "@lobehub/icons/es/Cursor";
import CursorMono from "@lobehub/icons/es/Cursor/components/Mono";
import Devin from "@lobehub/icons/es/Devin";
import DevinColor from "@lobehub/icons/es/Devin/components/Color";
import DevinMono from "@lobehub/icons/es/Devin/components/Mono";
import GeminiCLI from "@lobehub/icons/es/GeminiCLI";
import GeminiCLIColor from "@lobehub/icons/es/GeminiCLI/components/Color";
import GeminiCLIMono from "@lobehub/icons/es/GeminiCLI/components/Mono";
import GithubCopilot from "@lobehub/icons/es/GithubCopilot";
import GithubCopilotMono from "@lobehub/icons/es/GithubCopilot/components/Mono";
import Goose from "@lobehub/icons/es/Goose";
import GooseMono from "@lobehub/icons/es/Goose/components/Mono";
import Grok from "@lobehub/icons/es/Grok";
import GrokMono from "@lobehub/icons/es/Grok/components/Mono";
import Junie from "@lobehub/icons/es/Junie";
import JunieColor from "@lobehub/icons/es/Junie/components/Color";
import JunieMono from "@lobehub/icons/es/Junie/components/Mono";
import KiloCode from "@lobehub/icons/es/KiloCode";
import KiloCodeMono from "@lobehub/icons/es/KiloCode/components/Mono";
import Kimi from "@lobehub/icons/es/Kimi";
import KimiColor from "@lobehub/icons/es/Kimi/components/Color";
import KimiMono from "@lobehub/icons/es/Kimi/components/Mono";
import Kiro from "@lobehub/icons/es/Kiro";
import KiroColor from "@lobehub/icons/es/Kiro/components/Color";
import KiroMono from "@lobehub/icons/es/Kiro/components/Mono";
import Minimax from "@lobehub/icons/es/Minimax";
import MinimaxColor from "@lobehub/icons/es/Minimax/components/Color";
import MinimaxMono from "@lobehub/icons/es/Minimax/components/Mono";
import Mistral from "@lobehub/icons/es/Mistral";
import MistralColor from "@lobehub/icons/es/Mistral/components/Color";
import MistralMono from "@lobehub/icons/es/Mistral/components/Mono";
import OpenCode from "@lobehub/icons/es/OpenCode";
import OpenCodeMono from "@lobehub/icons/es/OpenCode/components/Mono";
import Qoder from "@lobehub/icons/es/Qoder";
import QoderColor from "@lobehub/icons/es/Qoder/components/Color";
import QoderMono from "@lobehub/icons/es/Qoder/components/Mono";
import Qwen from "@lobehub/icons/es/Qwen";
import QwenColor from "@lobehub/icons/es/Qwen/components/Color";
import QwenMono from "@lobehub/icons/es/Qwen/components/Mono";
import Windsurf from "@lobehub/icons/es/Windsurf";
import WindsurfMono from "@lobehub/icons/es/Windsurf/components/Mono";
import Zhipu from "@lobehub/icons/es/Zhipu";
import ZhipuColor from "@lobehub/icons/es/Zhipu/components/Color";
import ZhipuMono from "@lobehub/icons/es/Zhipu/components/Mono";
import { useBrandIconStyle } from "@musepi/client-core/src/lib/brand-icon-style";
import { memo, type ReactNode } from "react";

type BrandGlyph = (props: { size?: number; className?: string }) => ReactNode;

interface BrandPair {
	mono: BrandGlyph;
	color?: BrandGlyph;
}

function glyph(component: unknown): BrandGlyph {
	return component as BrandGlyph;
}

function pair(mono: unknown, color?: unknown): BrandPair {
	return color ? { mono: glyph(mono), color: glyph(color) } : { mono: glyph(mono) };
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

const ENGINE_BRAND_PAIRS: Readonly<Record<string, BrandPair>> = {
	claude: pair(ClaudeCodeMono, ClaudeCodeColor),
	codex: pair(CodexMono, CodexColor),
	devin: pair(DevinMono, DevinColor),
	cursor: pair(CursorMono),
	copilot: pair(GithubCopilotMono),
	gemini: pair(GeminiCLIMono, GeminiCLIColor),
	antigravity: pair(AntigravityMono, AntigravityColor),
	opencode: pair(OpenCodeMono),
	cline: pair(ClineMono),
	kilo: pair(KiloCodeMono),
	goose: pair(GooseMono),
	grok: pair(GrokMono),
	kimi: pair(KimiMono, KimiColor),
	qwen: pair(QwenMono, QwenColor),
	codebuddy: pair(CodeBuddyMono, CodeBuddyColor),
	qoder: pair(QoderMono, QoderColor),
	minimax: pair(MinimaxMono, MinimaxColor),
	glm: pair(ZhipuMono, ZhipuColor),
	kiro: pair(KiroMono, KiroColor),
	"mistral-vibe": pair(MistralMono, MistralColor),
	junie: pair(JunieMono, JunieColor),
	windsurf: pair(WindsurfMono),
};

/** Normalize `local:claude@work/sonnet` or `claude@work` down to base engine id (`claude`). */
function baseLocalEngineId(engineId: string): string {
	let id = engineId.trim();
	if (id.startsWith(LOCAL_ENGINE_PREFIX)) id = id.slice(LOCAL_ENGINE_PREFIX.length);
	const slash = id.indexOf("/");
	if (slash >= 0) id = id.slice(0, slash);
	const at = id.indexOf("@");
	if (at > 0) id = id.slice(0, at);
	return id.trim();
}

/** Whether a built-in engine id resolves to a LobeHub brand mark. */
export function hasLocalEngineIcon(engineId: string): boolean {
	return ENGINE_BRAND_PAIRS[baseLocalEngineId(engineId)] !== undefined;
}

/**
 * Shared local-agent brand logo honoring the global Mono/Color icon style.
 * Profiled ids (e.g. `claude@work`) inherit their parent engine's mark; custom
 * or unmapped ids fall back to a rounded monogram derived from `name`/`engineId`.
 */
export const LocalEngineIcon = memo(function LocalEngineIcon({
	engineId,
	name,
	size = 18,
	className,
}: {
	engineId: string;
	name?: string;
	size?: number;
	className?: string;
}): ReactNode {
	const style = useBrandIconStyle();
	const baseId = baseLocalEngineId(engineId);
	const brand = ENGINE_BRAND_PAIRS[baseId];
	const BrandIcon = style === "color" ? (brand?.color ?? brand?.mono) : brand?.mono;
	if (BrandIcon) {
		return <BrandIcon size={size} className={className ? `flex-shrink-0 ${className}` : "flex-shrink-0"} />;
	}
	return (
		<span
			className={`local-agent-icon-initials${className ? ` ${className}` : ""}`}
			style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.54)) }}
			aria-hidden="true"
		>
			{engineMonogram(name || baseId)}
		</span>
	);
});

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
