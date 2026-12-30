/**
 * Core types for the capability-based config discovery system.
 *
 * This architecture inverts control: instead of callers knowing about paths like
 * `.claude`, `.codex`, `.gemini`, they simply ask for `load("mcps")` and get back
 * a unified array of MCP servers.
 */

/**
 * Context passed to every provider loader.
 */
export interface LoadContext {
	/** Current working directory (project root) */
	cwd: string;
	/** User home directory */
	home: string;
	/** Git repository root (directory containing .git), or null if not in a repo */
	repoRoot: string | null;
}

/**
 * Result from a provider's load function.
 */
export interface LoadResult<T> {
	items: T[];
	/** Warnings encountered during loading (parse errors, etc.) */
	warnings?: string[];
}

/**
 * A provider that can load items for a capability.
 */
export interface Provider<T> {
	/** Unique provider ID (e.g., "claude", "musepi", "mcp-json", "agents-md") */
	id: string;

	/** Human-readable name for UI display (e.g., "Claude Code", "OpenAI Codex") */
	displayName: string;

	/** Short description for settings UI (e.g., "Load config from ~/.claude and .claude/") */
	description: string;

	/**
	 * Priority (higher = checked first, wins on conflicts).
	 * Suggested ranges:
	 *   100+ : Primary providers (omp, pi)
	 *   50-99: Tool-specific providers (claude, codex, gemini)
	 *   1-49 : Shared standards (mcp-json, agents-md)
	 */
	priority: number;

	/**
	 * Load items for this capability.
	 * Returns items in provider's preferred order (usually project before user).
	 */
	load(ctx: LoadContext): Promise<LoadResult<T>>;

	/**
	 * Optional pre-flight probe. Runs before `load()` and lets providers do
	 * setup that must succeed for the load itself to make sense (remote ping,
	 * config schema check, sandbox unlock, …). Rejection marks the provider
	 * failed in the readiness map without invoking `load`. Defaults to a
	 * pass-through when absent — the capability readiness module treats
	 * `load()`'s outcome as authoritative.
	 */
	ready?(ctx: LoadContext): Promise<void> | void;
}

/**
 * Options for loading a capability.
 */
export interface LoadOptions<T = unknown> {
	/** Only use these providers (by ID). Default: all registered */
	providers?: string[];
	/** Exclude these providers (by ID). Default: none */
	excludeProviders?: string[];
	/** Custom cwd. Default: getProjectDir() */
	cwd?: string;
	/**
	 * Override the user home the providers resolve against (`ctx.home`).
	 * Default: os.homedir(). Exists for redirected-home consumers (the
	 * local-discovery import scan enumerates a caller-supplied home
	 * against provider roots without touching the real one); providers
	 * that resolve from their own env seam (claude, kimi-code) keep
	 * reading it, so callers set both.
	 */
	home?: string;
	/** Include items even if they fail validation. Default: false */
	includeInvalid?: boolean;
	/** Include items disabled via settings. Default: false */
	includeDisabled?: boolean;
	/** Explicit disabled extension IDs to apply instead of settings. */
	disabledExtensions?: string[];
	/**
	 * Extra cache-key material for the capability TTL cache. Callers whose
	 * provider output depends on invocation state not captured in the key
	 * (cwd/repoRoot/disabled sets) — e.g. extension-root scope mode or the
	 * session's effective `extensions` snapshot — pass a fingerprint here so
	 * repeated loads from distinct invocations never collide.
	 */
	cacheKeyExtra?: string;
	/**
	 * 显式启用集(omp 生态智能兼容):同名去重冲突时,forceEnabled 项
	 * 反转默认的"高优先级胜出"——它存活并反向 shadow 胜者。agent 感知层
	 * 分析 shadowedBy 详情后可主动启用低优先级的 omp 兼容项。
	 */
	forceEnabledIds?: string[];
	/**
	 * Drop items before deduplication as if they never existed (e.g. scope
	 * exclusions). A dropped item neither survives nor claims its dedupe key,
	 * so it cannot shadow anything. Receives the item with its attached
	 * `_source`.
	 */
	filter?(item: T & { _source: SourceMeta }): boolean;
	/**
	 * Exclude items from the results while letting them claim their dedupe key.
	 * A suppressed higher-priority item still shadows same-key lower-priority
	 * items (a disabled project server keeps the same-named user server off),
	 * but never equivalence-shadows a differently-keyed survivor — so a
	 * suppressed alias cannot starve an enabled equivalent connection.
	 * Return `true` to suppress. Receives the item with its attached `_source`.
	 */
	suppress?(item: T & { _source: SourceMeta }): boolean;
}

/**
 * Source metadata attached to every loaded item.
 */
export interface SourceMeta {
	/** Provider ID that loaded this item */
	provider: string;
	/** Provider display name (for UI) */
	providerName: string;
	/** Absolute path to the source file */
	path: string;
	/** Whether this came from user-level, project-level, or native config */
	level: "user" | "project" | "native";
	/** Owning plugin package name when this item was discovered inside a plugin. */
	pluginId?: string;
}

/**
 * Merged result from loading a capability across all providers.
 */
export interface CapabilityResult<T> {
	/** Deduplicated items in priority order */
	items: Array<T & { _source: SourceMeta }>;
	/** All items including shadowed duplicates (for diagnostics) */
	all: Array<T & { _source: SourceMeta; _shadowed?: boolean }>;
	/** Warnings from all providers */
	warnings: string[];
	/** Which providers contributed items (IDs) */
	providers: string[];
}

/**
 * Definition of a capability.
 */
export interface Capability<T> {
	/** Capability ID (e.g., "mcps", "skills", "context-files") */
	id: string;

	/** Human-readable name for UI display (e.g., "MCP Servers", "Skills") */
	displayName: string;

	/** Short description for settings/status UI */
	description: string;

	/**
	 * Internal discovery surface: still loadable and introspectable by ID, but
	 * omitted from the capability list/settings UI. Used for surfaces that are
	 * composition details of another feature (e.g. `host-plugins`) rather than
	 * a user-selectable capability.
	 */
	hidden?: boolean;

	/**
	 * Extract a unique key from an item for deduplication.
	 * Items with the same key: first one wins (highest priority provider).
	 * Return undefined to never deduplicate (all items kept).
	 */
	key(item: T): string | undefined;

	/** Treat items with different keys as aliases; the first equivalent item wins. */
	equivalent?(left: T, right: T): boolean;

	/**
	 * Optional validation. Return error message if invalid, undefined if valid.
	 */
	validate?(item: T): string | undefined;

	/**
	 * Optional disabledExtensions ID for this item.
	 * When present, loadCapability() can hide items disabled via settings.
	 */
	toExtensionId?(item: T): string | undefined;

	/** Registered providers, sorted by priority (highest first) */
	providers: Provider<T>[];
}

/**
 * Metadata about a capability (for introspection/UI).
 */
export interface CapabilityInfo {
	id: string;
	displayName: string;
	description: string;
	providers: Array<{
		id: string;
		displayName: string;
		description: string;
		priority: number;
		enabled: boolean;
	}>;
}

/**
 * Metadata about a provider (for introspection/UI).
 */
export interface ProviderInfo {
	id: string;
	displayName: string;
	description: string;
	priority: number;
	/** Which capabilities this provider is registered for */
	capabilities: string[];
	/** Whether this provider is currently enabled */
	enabled: boolean;
}
