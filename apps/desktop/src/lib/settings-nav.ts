/**
 * Settings navigation contract — which section ids exist, and how a REQUESTED
 * id maps onto the one that actually renders.
 *
 * Why this lives outside `SettingsView.tsx`: the pane pulls in the whole
 * settings-sections tree, so a mapping bug could only be caught by mounting
 * Electron. Here the rule is a pure function with a unit test.
 *
 * Background (regression 2026-09-14): the pane opened BLANK and only filled
 * in after the user clicked a nav row. Two causes, both fixed by making the
 * contract explicit:
 *   1. `openSettings` was handed to event props (`onSettings={openSettings}`,
 *      `onClick={onOpenSettings}`), so React passed a MouseEvent; it was
 *      stored as the active section and matched no content branch.
 *   2. Entry points name a section by CAPABILITY (`providers` from the
 *      composer's 添加供应商, `plugins` from the sidebar 扩展 row) while the nav
 *      names it by PAGE (`model`, `skills`). The alias was a member of the
 *      section union with no render branch — a state the type system allowed
 *      and the UI could not display.
 */

/** Nav ids that have BOTH a nav row and a content branch. These are the only
 *  ids the pane renders; anything else must resolve to one of them. */
export type SectionId =
	| "overview"
	| "general"
	| "appearance"
	| "bots"
	| "model"
	| "files"
	| "notifications"
	| "pet"
	| "session-memory"
	| "git"
	| "shortcuts"
	| "interaction"
	| "voice"
	| "context"
	| "shell"
	| "tools"
	| "media"
	| "skills"
	| "subagents"
	| "commands"
	| "connectors"
	| "external-api"
	| "secrets"
	| "hooks"
	| "indexes"
	| "usage"
	| "migration"
	| "browser"
	| "modes"
	| "project";

/** Capability names entry points use, which are NOT section ids: they must go
 *  through SECTION_ALIAS to reach a page. Kept in the type so `openSettings`
 *  call sites stay exhaustive, and OUT of SectionId so no call site can treat
 *  one as directly renderable. */
export type SectionAlias = "providers" | "plugins" | "sessions" | "memory" | "suggestions" | "mcp" | "composer" | "api";

/** What a caller may ask the settings pane to open. */
export type SectionRequest = SectionId | SectionAlias;

/** Capability name → page id. The pane lands on the page and highlights its
 *  nav row; the caller never needs to know the page's id. */
export const SECTION_ALIAS: Record<SectionAlias, SectionId> = {
	providers: "model",
	// 0.5.1: 设置侧「插件」独立 tab 已摘除（插件列表由一级能力中心承载）；
	// 存量 "plugins" 深链落到「扩展与诊断」控制中心（能力清单仍含插件泳道）。
	plugins: "skills",
	// 会话 / 记忆 / 预设提示词合并为「会话与记忆」一页：三个旧 id 继续作为
	// 能力名解析到该页，深链与扩展 slot 的存量目标不会失效。
	sessions: "session-memory",
	memory: "session-memory",
	suggestions: "session-memory",
	// 输入框 was a one-row page (paste-image mention); it now lives in
	// 会话与记忆 with the other input/session behaviour. The old id stays a
	// capability name so existing links land on the page that owns it.
	composer: "session-memory",
	// MCP servers are a connector kind, not a sibling of the catalog: the
	// connector page owns discovery, enablement and auth, and shows the
	// hand-configured servers as one of its sources. The old id keeps
	// deep links landing on the page that now holds them.
	mcp: "connectors",
	api: "external-api",
};

/** Section the pane lands on when nothing valid was requested: the
 *  attention overview (DS Bot parity). It is a shipped plugin page like
 *  the rest; if its contribution ever fails to register, the nav row is
 *  gated off and unknown ids resolve here to an unclaimed page — SettingsView
 *  falls back through the same resolver, so keep the plugin bundled. */
export const DEFAULT_SECTION: SectionId = "overview";

/** Extension-contributed tabs mount under this prefix; their ids are dynamic,
 *  so they are accepted on the prefix rather than looked up in the id set. */
const EXT_SECTION_PREFIX = "ext:";

/**
 * Resolve a REQUESTED section into the id the pane should render.
 *
 * `navIds` is the set of ids the nav actually exposes this render (built-ins
 * from `navGroups` plus resolved extension tabs) — the single source of truth
 * for "has a nav row", which is also "has a content branch".
 *
 * Anything unrecognised falls back to DEFAULT_SECTION rather than being used
 * verbatim: a non-string (a DOM event that reached `initialSection` through
 * `onX={openSettings}`), a retired id, or a stale extension tab would all
 * otherwise render an empty pane.
 */
export function resolveActiveSection(raw: unknown, navIds: ReadonlySet<string>): SectionId | string {
	if (typeof raw !== "string" || raw.length === 0) return DEFAULT_SECTION;
	const resolved = (SECTION_ALIAS as Record<string, SectionId | undefined>)[raw] ?? raw;
	if (resolved.startsWith(EXT_SECTION_PREFIX)) return resolved;
	return navIds.has(resolved) ? resolved : DEFAULT_SECTION;
}

/**
 * Parse a settings deep-link target. A page may carry an in-page sub-group
 * after a colon (`"session-memory:memory"`), which the host passes through to
 * the page as `settingsSection.group`; plain section ids keep their existing
 * behavior. Only the first colon splits, so ids containing one stay intact.
 */
export function splitSettingsTarget(raw: unknown): { section?: string; group?: string } {
	if (typeof raw !== "string" || raw.trim().length === 0) return {};
	const value = raw.trim();
	// Extension-contributed section ids are `ext:<id>`; the colon is part of
	// the id, not an in-page sub-group separator.
	if (value.startsWith(EXT_SECTION_PREFIX)) return { section: value };
	const colon = value.indexOf(":");
	if (colon <= 0) return { section: value };
	const section = value.slice(0, colon).trim();
	if (!section) return { section: value };
	const group = value.slice(colon + 1).trim();
	return { section, ...(group ? { group } : {}) };
}
