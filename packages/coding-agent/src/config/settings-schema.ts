import { THINKING_EFFORTS } from "@musepi/pi-ai";
import { DEFAULT_SHARE_URL } from "@musepi/pi-wire";
import { SHAPE_VARIANT_NAMES } from "@musepi/snapcompact";
import {
	type BlobDestinationId,
	type BlobDestinationMetadata,
	BUILTIN_BLOB_DESTINATIONS,
} from "../blob-broker/destinations";
import { DEFAULT_RELAY_URL } from "../collab/protocol";
import { DEFAULT_LIVE_VOICE, LIVE_VOICE_OPTIONS, LIVE_VOICE_VALUES } from "../live/voices";
import { memoryBackendIds } from "../memory-backend/providers";
import {
	COMPACTION_METHOD_CHOICES,
	type CompactionMethod,
	DEFAULT_COMPACTION_METHOD_ORDER,
} from "../session/compaction-methods";
import { DEFAULT_STT_MODEL_KEY, STT_MODEL_OPTIONS, STT_MODEL_VALUES } from "../stt/models";
import { STT_SUBMIT_TRIGGER_OPTIONS, STT_SUBMIT_TRIGGER_VALUES } from "../stt/submit-trigger";
import { AUTO_THINKING, getConfiguredThinkingLevelMetadata, getThinkingLevelMetadata } from "../thinking";
import {
	TINY_MODEL_DEVICE_DEFAULT,
	TINY_MODEL_DEVICE_SETTING_OPTIONS,
	TINY_MODEL_DEVICE_SETTING_VALUES,
} from "../tiny/device";
import {
	TINY_MODEL_DTYPE_DEFAULT,
	TINY_MODEL_DTYPE_SETTING_OPTIONS,
	TINY_MODEL_DTYPE_SETTING_VALUES,
} from "../tiny/dtype";
import {
	AUTO_THINKING_MODEL_OPTIONS,
	AUTO_THINKING_MODEL_VALUES,
	ONLINE_AUTO_THINKING_MODEL_KEY,
	ONLINE_MEMORY_MODEL_KEY,
	ONLINE_TINY_TITLE_MODEL_KEY,
	TINY_MEMORY_MODEL_OPTIONS,
	TINY_MEMORY_MODEL_VALUES,
	TINY_TITLE_MODEL_OPTIONS,
	TINY_TITLE_MODEL_VALUES,
} from "../tiny/models";
import { IMAGE_PROVIDER_CHOICES, type ImageProvider } from "../tools/image-providers";
import { VIDEO_PROVIDER_CHOICES, type VideoProvider } from "../tools/video-providers";
import { DEFAULT_EDGE_TTS_VOICE, EDGE_TTS_VOICE_OPTIONS, EDGE_TTS_VOICE_VALUES } from "../tts/edge-tts";
import {
	DEFAULT_TTS_LOCAL_MODEL_KEY,
	DEFAULT_TTS_VOICE,
	TTS_LOCAL_MODEL_OPTIONS,
	TTS_LOCAL_MODEL_VALUES,
	TTS_LOCAL_VOICE_OPTIONS,
	TTS_LOCAL_VOICE_VALUES,
} from "../tts/models";
import { EDIT_MODES } from "../utils/edit-mode";
import {
	DEFAULT_WEB_SEARCH_TIMEOUT_SECONDS,
	SEARCH_PROVIDER_CHOICES,
	type SearchProviderId,
} from "../web/search/types";
import {
	SERVICE_TIER_ANTHROPIC_OPTIONS,
	SERVICE_TIER_ANTHROPIC_VALUES,
	SERVICE_TIER_GOOGLE_OPTIONS,
	SERVICE_TIER_GOOGLE_VALUES,
	SERVICE_TIER_INHERIT_OPTIONS,
	SERVICE_TIER_INHERIT_SETTING_VALUES,
	SERVICE_TIER_OPENAI_OPTIONS,
	SERVICE_TIER_OPENAI_VALUES,
} from "./service-tier";
import { type SettingCondition, type SettingDescriptor, settingsRegistry } from "./settings-registry";

/** Unified settings schema - single source of truth for all settings.
 *
 * Each setting is defined once here with:
 * - Type and default value
 * - Optional UI metadata (label, description, tab, group)
 *
 * UI metadata places the setting in the settings panel: `tab` picks the
 * panel tab, `group` the titled section within it (registered in
 * TAB_GROUPS). Sections render in TAB_GROUPS order; settings within a
 * section keep declaration order.
 *
 * The Settings singleton provides type-safe path-based access:
 *   settings.get("compaction.enabled")  // => boolean
 *   settings.set("theme.dark", "titanium")  // sync, saves in background
 */

// ═══════════════════════════════════════════════════════════════════════════
// Schema Definition Types
// ═══════════════════════════════════════════════════════════════════════════

export type ModelRoleStorage = "global" | "project";

const BUILTIN_BLOB_DESTINATION_METADATA: readonly BlobDestinationMetadata<BlobDestinationId>[] =
	Object.values(BUILTIN_BLOB_DESTINATIONS);

const BLOB_BACKEND_CHOICES = BUILTIN_BLOB_DESTINATION_METADATA.filter(
	destination =>
		destination.id === "provider-files" ||
		(destination.directImage && destination.status !== "incompatible" && destination.status !== "defunct"),
).map(destination => ({
	value: destination.id,
	label: destination.label,
	description: destination.reason ?? destination.family,
}));

/** Composer shape id; extensions may register additional values at runtime. */
export type ComposerShape = string;

/** Built-in composer choices and their shared settings/setup copy. */
export const BUILTIN_COMPOSER_SHAPES = [
	{
		value: "box",
		label: "Rounded Box (Default)",
		description: "Status line embedded in top border, compact 2-line prompt",
	},
	{
		value: "claude",
		label: "Claude Code",
		description: "Full-width horizontal rules above and below, status line at bottom",
	},
	{
		value: "pi",
		label: "Pi",
		description: "Framed horizontal rules with status line at bottom",
	},
	{
		value: "borderless",
		label: "Borderless",
		description: "Clean prompt glyph with status line at bottom, no box borders",
	},
	{
		value: "rule",
		label: "Top Rule Dock",
		description: "Single top rule with status docked onto it and below",
	},
	{
		value: "field",
		label: "Compact Field",
		description: "Filled one-row field with accent end caps",
	},
	{
		value: "rail",
		label: "Accent Rail",
		description: "Filled one-row field anchored by a single accent rail",
	},
] as const;

/** Built-in composer ids used by tests and non-runtime consumers. */
export const COMPOSER_SHAPE_VALUES = BUILTIN_COMPOSER_SHAPES.map(shape => shape.value);

/** How the status line gap reacts to context usage. */
export type ContextLineMode = "off" | "percentage" | "annotated" | "embedded";
export const CONTEXT_LINE_MODE_VALUES = ["off", "percentage", "annotated", "embedded"] as const;

export type SettingTab =
	| "appearance"
	| "model"
	| "interaction"
	| "voice"
	| "context"
	| "memory"
	| "files"
	| "shell"
	| "tools"
	| "tasks"
	| "providers"
	| "general";

/** Tab display metadata - icon is resolved via theme.symbol() */
export type TabMetadata = { label: string; icon: `tab.${string}` };

/** Ordered list of tabs for UI rendering */
export const SETTING_TABS: SettingTab[] = [
	"appearance",
	"model",
	"interaction",
	"voice",
	"context",
	"memory",
	"files",
	"shell",
	"tools",
	"tasks",
	"providers",
	"general",
];

/** Tab display metadata - icon is a symbol key from theme.ts (tab.*) */
export const TAB_METADATA: Record<SettingTab, { label: string; icon: `tab.${string}` }> = {
	appearance: { label: "Appearance", icon: "tab.appearance" },
	model: { label: "Model", icon: "tab.model" },
	interaction: { label: "Interaction", icon: "tab.interaction" },
	voice: { label: "Voice", icon: "tab.voice" },
	context: { label: "Context", icon: "tab.context" },
	memory: { label: "Memory", icon: "tab.memory" },
	files: { label: "Files", icon: "tab.files" },
	shell: { label: "Shell", icon: "tab.shell" },
	tools: { label: "Tools", icon: "tab.tools" },
	tasks: { label: "Tasks", icon: "tab.tasks" },
	providers: { label: "Providers", icon: "tab.providers" },
	general: { label: "General", icon: "tab.general" },
};

/**
 * Ordered section groups per tab. Settings declare their section via `ui.group`;
 * the settings UI renders groups in this order with a heading row between them.
 * Ungrouped settings render first, before any section heading.
 */
export const TAB_GROUPS: Record<SettingTab, readonly string[]> = {
	appearance: ["Theme", "Messages", "Composer", "Status Line", "Display", "Images", "Terminal", "Goal Display"],
	model: ["Thinking", "Sampling", "Prompt", "Retry & Fallback", "Advisor", "Prewalk", "Vision", "Groups", "Bots"],
	interaction: [
		"Input",
		"Approvals",
		"Notifications",
		"Collab",
		"Magic Keywords",
		"Startup & Updates",
		"Agent",
		"Language",
		"Git",
		"Code Review",
		"Privacy",
	],
	voice: ["Speech"],
	context: [
		"General",
		"settings.compaction.group.core",
		"settings.compaction.group.behavior",
		"settings.compaction.group.limits",
		"Rules (TTSR)",
		"settings.context.group.experimental",
	],
	memory: ["settings.memory.group.backend", "Auto-Learn", "Mnemopi", "Hindsight", "settings.memory.group.maintenance"],
	files: ["Editing", "Reading", "Read Summaries", "LSP"],
	shell: ["Bash", "Bash Advanced", "Eval & Runtimes"],
	tools: [
		"Available Tools",
		"Todos",
		"Presentation",
		"Grep & Browser",
		"Computer",
		"GitHub",
		"Output Limits",
		"Execution",
		"Discovery & MCP",
		"Extensions",
		"Plugin Sources",
		"Developer",
	],
	tasks: ["Modes", "Subagents", "Isolation", "Commands & Skills"],
	providers: ["Services", "Fireworks", "Tiny Model", "Protocol", "Timeouts", "Privacy"],
	general: ["Power"],
};

/** Status line segment identifiers */
export type StatusLineSegmentId =
	| "preset"
	| "pi"
	| "model"
	| "mode"
	| "path"
	| "git"
	| "pr"
	| "subagents"
	| "token_in"
	| "token_out"
	| "token_total"
	| "token_rate"
	| "cost"
	| "context_pct"
	| "context_total"
	| "time_spent"
	| "time"
	| "session"
	| "hostname"
	| "cache_read"
	| "cache_write"
	| "cache_hit"
	| "session_name"
	| "usage"
	| "collab";

/** Submenu choice metadata. */
export type SubmenuOption<V extends string = string> = {
	value: V;
	label: string;
	description?: string;
};

interface UiBase {
	tab: SettingTab;
	/** Section within the tab; must be listed in TAB_GROUPS[tab]. Ungrouped settings render at the top. */
	group?: string;
	label: string;
	description: string;
	/** Condition function name - setting only shown when true */
	condition?: SettingCondition;
	/**
	 * Hide the setting from every settings UI (TUI panel + desktop GUI).
	 * For dead/placeholder keys whose feature does not exist yet: the key
	 * stays readable/writable (config.yml, CLI config) and keeps its
	 * schema-defined default, but no settings surface lists it.
	 */
	hidden?: boolean;
	/**
	 * Terminal-only effect: the setting only affects the TUI/terminal rendering
	 * (theme registry, status line, OSC sequences, terminal title…). The desktop
	 * GUI settings panel still lists it (muted, with a note) so the TUI can be
	 * configured from either surface, but it has no effect on the desktop UI.
	 */
	tuiOnly?: boolean;
}

interface UiBoolean extends UiBase {}

interface UiEnum<T extends readonly string[]> extends UiBase {
	/** Submenu options. When omitted, the enum renders as an inline toggle derived from `values`. */
	options?: ReadonlyArray<SubmenuOption<T[number]>>;
}

interface UiNumber extends UiBase {
	/** Submenu options. Without options, a numeric setting has no UI representation (intentional hide). */
	options?: ReadonlyArray<SubmenuOption>;
	/**
	 * Free-number affordance hints (settings without `options`). The desktop
	 * panel uses them for the stepper/slider; omitted means "derive from the
	 * stored value". The TUI ignores them.
	 */
	min?: number;
	max?: number;
	step?: number;
}

interface UiString extends UiBase {
	/** Mask the value in both the settings row and text editor. */
	secret?: boolean;
	/**
	 * Submenu options.
	 *  - Array  → submenu with these choices.
	 *  - "runtime" → submenu populated by the runtime layer (theme registry, etc.).
	 *  - Omitted → renders as a free text input.
	 */
	options?: ReadonlyArray<SubmenuOption> | "runtime";
}

interface UiArray extends UiBase {
	/** Membership choices. Without options, an array setting has no UI representation (config-file only). */
	options?: ReadonlyArray<SubmenuOption>;
	/** Selection order is meaningful; the editor renders positions and supports reordering. */
	ordered?: boolean;
	/**
	 * Element shape for free-form arrays (no `options`), so an editor can pick
	 * a row list for strings and a JSON list for objects. Omitted means
	 * `"string"`; an object array MUST declare it, because a comma-separated
	 * editor would split every element into garbage.
	 */
	item?: "string" | "record";
}

/** Wide ui shape exposed to consumers that walk the schema generically. */
export type AnyUiMetadata = UiBase & {
	options?: ReadonlyArray<SubmenuOption> | "runtime";
	secret?: boolean;
	ordered?: boolean;
	item?: "string" | "record";
	min?: number;
	max?: number;
	step?: number;
};

/**
 * Marks a setting whose value is a credential.
 *
 * Lives at the top level rather than inside `ui` so it can also describe a
 * setting the settings panel never shows and therefore cannot carry
 * `ui.secret`. Read it through `isCredential`, which is the single accessor
 * both the CLI and the settings panel consult.
 */
interface CredentialMarker {
	credential?: true;
}

interface BooleanDef extends CredentialMarker {
	type: "boolean";
	default: boolean | undefined;
	ui?: UiBoolean;
}

interface StringDef extends CredentialMarker {
	type: "string";
	default: string | undefined;
	ui?: UiString;
}

interface NumberDef extends CredentialMarker {
	/** `integer` renders as a whole-number field; both store a JS number, so they
	 *  share this definition and differ only in the UI affordance. */
	type: "number" | "integer";
	default: number | undefined;
	ui?: UiNumber;
}

interface EnumDef<T extends readonly string[]> extends CredentialMarker {
	type: "enum";
	values: T;
	default: T[number];
	ui?: UiEnum<T>;
}

interface ArrayDef<T> extends CredentialMarker {
	type: "array";
	default: T[];
	ui?: UiArray;
}

interface RecordDef<T> extends CredentialMarker {
	type: "record";
	default: Record<string, T>;
	ui?: UiBase;
}

type SettingDef =
	BooleanDef | StringDef | NumberDef | EnumDef<readonly string[]> | ArrayDef<unknown> | RecordDef<unknown>;

// ═══════════════════════════════════════════════════════════════════════════
// Schema Definition
// ═══════════════════════════════════════════════════════════════════════════

export interface ModelTagDef {
	name: string;
	color?: string;
	/** If true, the role is functional but not shown in the model selector UI. */
	hidden?: boolean;
}

export interface ModelTagsSettings {
	[key: string]: ModelTagDef;
}

// Typed defaults for array/record settings — named constants avoid `as` casts
// under `as const` while still letting SettingValue infer the correct element type.
const EMPTY_STRING_ARRAY: string[] = [];
const EMPTY_STRING_RECORD: Record<string, string> = {};
const EMPTY_NUMBER_RECORD: Record<string, number> = {};
const DEFAULT_CYCLE_ORDER: string[] = ["smol", "default", "slow"];
const DEFAULT_TOOL_CALL_LOOP_EXEMPT_TOOLS: string[] = ["process"];
const EMPTY_MODEL_TAGS_RECORD: ModelTagsSettings = {};
const HINDSIGHT_RECALL_TYPES_DEFAULT: string[] = ["world", "experience"];
export const DEFAULT_BASH_INTERCEPTOR_RULES: BashInterceptorRule[] = [
	{
		pattern: "^\\s*(cat|head|tail|less|more)\\s+",
		tool: "read",
		message: "Use the `read` tool instead of cat/head/tail. It provides better context and handles binary files.",
	},
	{
		pattern: "^\\s*(grep|rg|ripgrep|ag|ack)\\s+",
		tool: "grep",
		message: "Use the `grep` tool instead of grep/rg. It respects .gitignore and provides structured output.",
	},
	{
		pattern: "^\\s*(find|fd|locate)\\s+.*(-name|-iname|-type|--type|-glob)",
		tool: "glob",
		message: "Use the `glob` tool instead of find/fd. It respects .gitignore and is faster for glob patterns.",
	},
	{
		pattern: "^\\s*sed\\s+(-i|--in-place)",
		tool: "edit",
		message: "Use the `edit` tool instead of sed -i. It provides diff preview and fuzzy matching.",
	},
	{
		pattern: "^\\s*perl\\s+.*-[pn]?i",
		tool: "edit",
		message: "Use the `edit` tool instead of perl -i. It provides diff preview and fuzzy matching.",
	},
	{
		pattern: "^\\s*awk\\s+.*-i\\s+inplace",
		tool: "edit",
		message: "Use the `edit` tool instead of awk -i inplace. It provides diff preview and fuzzy matching.",
	},
	{
		// `>` must sit outside quoted regions (so `echo "a -> b"` passes) and be
		// followed by a plausible filename — including `$VAR` targets; `>|`
		// (clobber) counts as a redirect; `>&2`/`2>&1` style fd duplication is
		// not matched. Allowed device sinks are consumed while looking for later
		// real file redirects because the write tool cannot replace shell
		// output/discard targets.
		pattern:
			"^\\s*(echo|printf|cat\\s*<<)\\s+(?:(?:[^\"'>]|\"[^\"]*\"|'[^']*')|(?<!\\|)>{1,2}\\|?\\s*(?:\"/dev/(?:null|tty|stdout|stderr)\"|'/dev/(?:null|tty|stdout|stderr)'|/dev/(?:null|tty|stdout|stderr))(?:[\\s;&|]|$))*(?<!\\|)>{1,2}\\|?\\s*(?!(?:\"/dev/(?:null|tty|stdout|stderr)\"|'/dev/(?:null|tty|stdout|stderr)'|/dev/(?:null|tty|stdout|stderr))(?:[\\s;&|]|$))[$\\w./~\"'-]",
		tool: "write",
		message: "Use the `write` tool instead of echo/cat redirection. It handles encoding and provides confirmation.",
	},
	{
		pattern: "^\\s*nohup\\s+|(?<!&)\\&\\s*$",
		tool: "process",
		message:
			'Use the `process` tool (`op:"start"`) instead of nohup or background shell syntax so the process stays observable and managed.',
	},
	{
		pattern:
			"^\\s*(?:(?:bun|npm|pnpm|yarn)\\s+(?:run\\s+)?(?:dev|start)(?:\\s|$)|(?:vite|next\\s+dev|nuxt\\s+dev|nodemon|lldb|gdb|tail\\s+-f)(?:\\s|$)|docker\\s+compose\\s+up(?!.*(?:\\s-d(?:\\s|$)|--detach))(?:\\s|$))",
		tool: "process",
		message:
			'Use the `process` tool (`op:"start"`) for services, watchers, and debuggers so other musepi instances can observe and control them.',
	},
	{
		pattern:
			"^\\s*(?:(?:bun|npm|pnpm|yarn)\\s+(?:run\\s+)?\\S+|cargo\\s+watch|watchexec|pytest|vitest|jest|tsc)(?:.|\\n)*(?:--watch|-w)(?:\\s|$)",
		tool: "process",
		message: 'Use the `process` tool (`op:"start"`) for watch mode so its output, input, and lifecycle stay managed.',
	},
];

const DEFAULT_AGENT_MODEL_OVERRIDES: Record<string, string | string[]> = {};

export const SETTINGS_SCHEMA = {
	// ────────────────────────────────────────────────────────────────────────
	// General settings (no UI)
	// ────────────────────────────────────────────────────────────────────────
	setupVersion: { type: "number", default: 0 },

	// Auth broker — credentials proxied through a remote `musepi auth-broker serve`
	// host. Hidden from the UI; populate via env vars or hand-edited config.yml.
	// Env (`MUSEPI_AUTH_BROKER_URL` / `MUSEPI_AUTH_BROKER_TOKEN`) takes precedence so
	// per-machine overrides remain trivial.
	"auth.broker.url": { type: "string", default: undefined },
	"auth.broker.token": { type: "string", default: undefined, credential: true },

	autoResume: {
		type: "boolean",
		default: false,
		ui: {
			tab: "interaction",
			group: "Startup & Updates",
			label: "Auto Resume (CLI)",
			description:
				"CLI only: reopen the most recent session in the current directory on launch (does not auto-continue interrupted desktop turns)",
		},
	},

	// Lid-open sleep prevention while the session runs an agent turn. macOS
	// backs it with IOKit assertions; other platforms record the choice and
	// never take one.
	"power.sleepPrevention": {
		type: "enum",
		values: ["off", "sleep", "display"] as const,
		default: "sleep",
		ui: {
			tab: "general",
			group: "Power",
			label: "Prevent sleep with the lid open",
			description: "Choose sleep and display behavior when your computer is idle with the lid open",
			options: [
				{
					value: "off",
					label: "Off",
					description: "Follow system sleep settings. Agent pauses tasks when your computer sleeps",
				},
				{
					value: "sleep",
					label: "Prevent sleep, allow display sleep",
					description: "Plugged in, Agent keeps running tasks. On battery, sleep may still pause tasks",
				},
				{
					value: "display",
					label: "Prevent sleep and display sleep",
					description: "Agent keeps running on battery or AC power. The display stays on, using more energy",
				},
			],
		},
	},
	// Lid-closed half of Power. Only the desktop shell can apply it (its main
	// process owns the platform helpers that keep the machine awake with the
	// lid shut), so `condition: "lidPower"`: surfaces without that capability
	// hide the row rather than offer a switch that cannot act.
	"power.preventLidSleep": {
		type: "boolean",
		default: false,
		ui: {
			tab: "general",
			group: "Power",
			condition: "lidPower",
			label: "Prevent sleep after closing the lid",
			description:
				"Agent keeps working with the lid closed. Open-lid settings stay unchanged. Keep it plugged in. Windows asks for administrator approval the first time",
		},
	},
	"bots.codeMode": {
		type: "enum",
		values: ["off", "hybrid", "script", "code-only"] as const,
		default: "off",
		ui: {
			tab: "model",
			group: "Bots",
			label: "Bot code mode (default)",
			description:
				"Default code-mode call tier for bots that do not pin their own: off = direct calls only; hybrid = direct calls alongside run_code; script = program tools only inside run_code scripts (everything else direct); code-only = run_code is the only direct tool. This tier never changes which tools a bot may use — the bot lane denylist applies at every tier. Legacy boolean values migrate true→hybrid, false→off.",
			options: [
				{ value: "off", label: "Off", description: "Call tools directly, one by one" },
				{
					value: "hybrid",
					label: "Hybrid",
					description: "Direct calls alongside run_code; MCP tools run inside scripts",
				},
				{
					value: "script",
					label: "Script",
					description: "Orchestrate tools via run_code; interactive tools stay direct",
				},
				{ value: "code-only", label: "Code only", description: "Every visible tool runs inside run_code" },
			],
		},
	},
	"bots.experimentalHelper": {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Bots",
			label: "Background helpers for bots (experimental)",
			description:
				"Let a bot start up to four background helpers with run_subagent in its private chat. Each helper has its own fresh context, shares the bot's workspace, tools, permissions and grants, cannot delegate, and returns its result as a new turn in the bot's chat. Off by default; coding sessions and group rooms never get run_subagent. Stopping a helper from its card discards the result, and clearing or archiving the chat removes its helpers.",
		},
	},
	// User-registered custom local agents (name/command/args/kind/env).
	// Machine data on the settings surface — the Local agents settings page
	// owns its editor; there is deliberately no schema-driven row for it.
	"localAgents.custom": {
		type: "array",
		default: [] as unknown[],
	},
	// Named-account profiles (engineId/id/name/configDir, W338). Machine
	// data on the settings surface — the Local agents settings page owns
	// its editor; there is deliberately no schema-driven row for it.
	"localAgents.profiles": {
		type: "array",
		default: [] as unknown[],
	},
	"runtime.defaultEngine": {
		type: "enum",
		values: ["musepi", "dsh"] as const,
		default: "musepi",
		ui: {
			tab: "interaction",
			group: "Agent",
			label: "Default runtime engine",
			description:
				"Select the default agent runtime engine for new sessions. MusePi runs natively in-process; DeepSeek Harness (dsh) delegates over ACP (`dsh --profile acp`).",
			options: [
				{ value: "musepi", label: "MusePi (Native)" },
				{ value: "dsh", label: "DeepSeek Harness (dsh / ACP)" },
			],
		},
	},
	"advisor.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Advisor",
			label: "Enable Advisor",
			description:
				"Pair a second model (assigned to the 'advisor' role) that passively reviews each turn and injects notes.",
		},
	},
	"chat.messageLayout": {
		type: "enum",
		values: ["bubble", "flat"] as const,
		default: "bubble",
		ui: {
			tab: "appearance",
			group: "Messages",
			label: "Message layout",
			description:
				"Bubble puts each message in a rounded surface; flat runs it edge to edge in the column. A bot or room conversation starts on bubble, where several voices need their own shape.",
			options: [
				{ value: "bubble", label: "Bubble" },
				{ value: "flat", label: "Flat" },
			],
		},
	},
	"chat.botMessageLayout": {
		type: "enum",
		values: ["bubble", "flat"] as const,
		default: undefined,
		ui: {
			tab: "appearance",
			group: "Messages",
			label: "Bot message layout",
			description:
				"Bot or room conversations only: overrides the global message layout for bot/room chats. Unset follows the global layout, then the lane default (bubble).",
			options: [
				{ value: "bubble", label: "Bubble" },
				{ value: "flat", label: "Flat" },
			],
		},
	},

	"chat.bubbleWidth": {
		type: "number",
		default: 78,
		minimum: 40,
		maximum: 100,
		ui: {
			tab: "appearance",
			group: "Messages",
			label: "Bubble width",
			description: "How much of the column a bubble may take, in percent.",
		},
	},
	"chat.flatWidth": {
		type: "number",
		default: 88,
		minimum: 40,
		maximum: 100,
		ui: {
			tab: "appearance",
			group: "Messages",
			label: "Text width",
			description: "How much of the column flat text may take, in percent. Used when the layout is flat.",
		},
	},
	"chat.showThinking": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			group: "Messages",
			label: "Show thinking",
			description:
				"Show the model's reasoning above its answer. A bot conversation hides it by default, because the lane reads as a chat between identities.",
		},
	},
	"groups.deciderModel": {
		type: "string",
		default: "",
		ui: {
			tab: "model",
			group: "Groups",
			label: "Room decision model",
			description:
				"Model that picks which bot answers in a room set to 'auto'. Leave it empty to let the room decide with its own model; set a decision endpoint instead if you run one, and a model named here wins over both.",
			placeholder: "@smol",
			presets: [
				{ value: "", label: "Room default" },
				{ value: "@smol", label: "@smol" },
			],
		},
	},
	"groups.deciderEndpoint": {
		type: "string",
		default: "",
		ui: {
			tab: "model",
			group: "Groups",
			label: "Room decision endpoint",
			description:
				"Optional gateway speaking JEV /systemone or OpenAI /decisions. Its key is read from MUSEPI_DECIDER_KEY, because a credential does not belong in a plain-text settings file. Leave empty to decide with the model above instead — the deterministic rules (mention, everyone, a fixed bot) never need either.",
		},
	},
	"prewalk.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Prewalk",
			label: "Enable Orchestrator (Prewalk)",
			description:
				"Pair a read-only Planner (@default) with a faster Execution model (@executor, falling back to @smol) using explicit handoff/re-plan tools and optional final review. Overridable per session with --prewalk / --no-prewalk.",
		},
	},
	"prewalk.mode": {
		type: "enum",
		values: ["orchestrator", "legacy"] as const,
		default: "orchestrator",
		ui: {
			tab: "model",
			group: "Prewalk",
			label: "Orchestrator Mode",
			description:
				"Choose bidirectional Planner ⇄ Executor ⇄ Review orchestration or legacy one-way switching after the first edit/write.",
			options: [
				{
					value: "orchestrator",
					label: "Orchestrator",
					description: "Read-only planning, structured handoff/re-plan tools, and final review.",
				},
				{
					value: "legacy",
					label: "Legacy one-way",
					description: "Switch one-way after the first edit/write once the todo gate opens.",
				},
			],
			condition: { key: "prewalk.enabled", equals: true },
		},
	},
	"prewalk.reviewInterval": {
		type: "number",
		default: 6,
		ui: {
			tab: "model",
			group: "Prewalk",
			label: "Review Checkpoint Interval",
			description:
				"Return to the Planner after this many consecutive Executor turns for a mid-run check. Set to 0 to avoid extra cross-provider switches.",
			options: [
				{ value: "0", label: "Off (0)", description: "Only return on re-plan, repeated errors, or user input." },
				{ value: "4", label: "4 turns" },
				{ value: "6", label: "6 turns", description: "Default." },
				{ value: "10", label: "10 turns" },
			],
			condition: { key: "prewalk.enabled", equals: true },
		},
	},
	"prewalk.finalReview": {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			group: "Prewalk",
			label: "Planner Final Review",
			description:
				"Return to the read-only Planner for a final check after the Executor mutates files. Skipped automatically for read-only tasks.",
			condition: { key: "prewalk.enabled", equals: true },
		},
	},
	"advisor.syncBacklog": {
		type: "enum",
		values: ["off", "1", "3", "5"] as const,
		default: "off",
		ui: {
			options: [
				{ value: "off", label: "Off" },
				{ value: "1", label: "1" },
				{ value: "3", label: "3" },
				{ value: "5", label: "5" },
			],
			tab: "model",
			group: "Advisor",
			label: "Advisor Sync Backlog",
			description:
				"Pause the main agent for up to 30 seconds if the advisor falls behind by this many turns. Off disables catch-up delays.",
			condition: "advisorEnabled",
		},
	},
	"advisor.immuneTurns": {
		type: "number",
		default: 3,
		ui: {
			tab: "model",
			group: "Advisor",
			label: "Advisor Immune Turns",
			description:
				"After an advisor concern or blocker interrupts, route further concerns/blockers non-interruptingly for this many primary turns.",
			options: [
				{ value: "0", label: "0 turns", description: "Allow every concern/blocker to interrupt." },
				{ value: "1", label: "1 turn" },
				{ value: "2", label: "2 turns" },
				{ value: "3", label: "3 turns", description: "Default." },
				{ value: "4", label: "4 turns" },
				{ value: "5", label: "5 turns" },
			],
			condition: "advisorEnabled",
		},
	},
	shellPath: { type: "string", default: undefined },
	"git.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			tuiOnly: true,
			group: "Git",
			label: "Enable Git Integration",
			description: "Show git branch, status, and PR information in the TUI and watch repository metadata.",
		},
	},
	"codeReview.collapseTestFiles": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Code Review",
			label: "Collapse Test Files by Default",
			description: "Collapse test and spec file diffs when opening a pull request review.",
		},
	},
	"codeReview.triggerPolicy": {
		type: "enum",
		values: ["mention", "pr_open", "every_push"] as const,
		default: "mention",
		ui: {
			tab: "interaction",
			group: "Code Review",
			label: "Default Auto-Review Trigger",
			description: "Default trigger policy inherited by repositories that do not specify an override.",
			options: [
				{ value: "mention", label: "@musepi mention only" },
				{ value: "pr_open", label: "On PR open" },
				{ value: "every_push", label: "On every push" },
			],
		},
	},
	"codeReview.severityThreshold": {
		type: "enum",
		values: ["critical", "high", "medium", "low"] as const,
		default: "medium",
		ui: {
			tab: "interaction",
			group: "Code Review",
			label: "Minimum Finding Severity",
			description: "Default minimum severity reported during automated PR reviews.",
			options: [
				{ value: "critical", label: "Critical" },
				{ value: "high", label: "High" },
				{ value: "medium", label: "Medium" },
				{ value: "low", label: "Low" },
			],
		},
	},
	"codeReview.instructions": {
		type: "string",
		default: "",
		ui: {
			tab: "interaction",
			group: "Code Review",
			label: "Global Review Instructions",
			description: "Default instructions appended to automated code reviews across repositories.",
		},
	},

	extensions: { type: "array", default: EMPTY_STRING_ARRAY },

	enabledModels: { type: "array", default: EMPTY_STRING_ARRAY },

	/** `provider/id` selectors pinned by the model hub (alt+f); favorites
	 *  sort first in the browser's unfiltered list. */
	modelFavorites: { type: "array", default: EMPTY_STRING_ARRAY },

	disabledProviders: { type: "array", default: EMPTY_STRING_ARRAY },

	"providers.maxInFlightRequests": {
		type: "record",
		default: EMPTY_NUMBER_RECORD,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Max In-Flight Requests",
			description:
				'Maximum concurrent LLM requests per provider id (for example "openai" or "anthropic"), shared across local MusePi processes with this config root. Omitted providers are unlimited.',
		},
	},

	disabledExtensions: { type: "array", default: EMPTY_STRING_ARRAY },
	enabledOptionalExtensions: { type: "array", default: EMPTY_STRING_ARRAY },

	/** 插件安装源的三态选择（registry 回退链的上游）。
	 *  - `auto`：先问官方源，遇到「换源可能有救」的失败再试公开镜像。不测
	 *    延迟——能快速应答小请求的源不代表拉 tarball 也快。
	 *  - `custom`：用 `pluginRegistryUrl` 指定的源；地址为空或不是 http(s)
	 *    时退回 `bun`，不留一个装不上的设置。
	 *  - `bun`：完全不干预，走包管理器自己的配置（.npmrc / bunfig.toml）。
	 *  键名不带点号：点号键会被 Settings 当嵌套路径解析。 */
	pluginRegistryMode: {
		type: "enum",
		values: ["auto", "custom", "bun"] as const,
		default: "auto",
		ui: {
			tab: "tools",
			group: "Plugin Sources",
			label: "Plugin Install Source",
			description:
				"Which package registry installs plugins from. Auto asks the official registry first and tries the public mirror when a failure is one it could answer; Custom uses the URL below; Package manager leaves it to the package manager's own configuration.",
			options: [
				{
					value: "auto",
					label: "Auto",
					description:
						"Ask the official registry first, then try the public mirror if the failure is one it could answer",
				},
				{
					value: "custom",
					label: "Custom",
					description: "Always use the URL configured below",
				},
				{
					value: "bun",
					label: "Package manager",
					description: "Use whatever the package manager is configured with (.npmrc, bunfig.toml)",
				},
			],
		},
	},

	/** 自定义插件安装源。仅在 pluginRegistryMode = "custom" 时被读。留空或
	 *  不是 http(s) 地址则该模式等同于 `bun`——一个问不到地址的"自定义"
	 *  没有可问的源，而让一个设置写错直接装不上更糟。 */
	pluginRegistryUrl: {
		type: "string",
		default: undefined,
		ui: {
			tab: "tools",
			group: "Plugin Sources",
			label: "Custom Plugin Registry URL",
			description:
				"Registry URL used when the install source is set to Custom. Takes effect on the next plugin install.",
			inputKind: "url",
			placeholder: "https://registry.npmjs.org",
		},
	},

	/** 安装失败后的换源回退。只有 `auto` 与 `custom` 模式会走到回退：
	 *  一个私有源不会因为公网镜像更快而跳过——私有包名不能发给公有索引。 */
	pluginRegistryFallbacks: { type: "array", default: EMPTY_STRING_ARRAY },

	/** Individual tools excluded from the agent tool set. This tool-level
	 *  filter is separate from Cordis package/component lifecycle. */
	"tools.disabled": { type: "array", default: EMPTY_STRING_ARRAY },
	/** Preset-level hard allowlist: when set, only these tool names are
	 *  exposed to the model, mountable under `xd://`, and callable from
	 *  `run_code` scripts. Absent = no allowlist. */
	"tools.allow": { type: "array", default: undefined },

	/** Cordis component enablement for bundled and external plugins. Each
	 *  entry is `<package>/<component>`; the runtime unloads matching entry
	 *  fibers and their effects. The dotless key avoids Settings path nesting. */
	disabledExtensionComponents: { type: "array", default: EMPTY_STRING_ARRAY },

	modelRoleStorage: {
		type: "enum",
		values: ["global", "project"] as const,
		default: "global",
		ui: {
			tab: "model",
			group: "Prompt",
			label: "Model Role Storage",
			description: "Where model selector role assignments are saved",
			options: [
				{
					value: "global",
					label: "Global",
					description: "Save role models in the active profile config (current behavior)",
				},
				{
					value: "project",
					label: "Per-project",
					description: "Save project role models in .musepi/config.yml; missing project roles use global defaults",
				},
			],
		},
	},

	modelRoles: { type: "record", default: EMPTY_STRING_RECORD },

	modelTags: { type: "record", default: EMPTY_MODEL_TAGS_RECORD },

	modelProviderOrder: { type: "array", default: EMPTY_STRING_ARRAY },

	cycleOrder: { type: "array", default: DEFAULT_CYCLE_ORDER },

	// GUI-only side-channel model override (selection→ask / prompt enhance /
	// idle recap / auto titles): empty = follow the session model (TUI
	// parity). No TUI UI; the GUI 行为 tab renders its own picker.
	sideChannelModel: { type: "string", default: "" },

	// Busy-state plain-Enter behavior: steer (insert into the
	// running turn immediately — the TUI default) or queue (follow-up,
	// delivered after the turn yields). Cmd/Ctrl+Enter uses the opposite.
	busyEnter: { type: "string", default: "steer" },

	// ────────────────────────────────────────────────────────────────────────
	// Appearance
	// ────────────────────────────────────────────────────────────────────────

	// Theme
	"theme.dark": {
		type: "string",
		default: "musepi",
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Theme",
			label: "Dark Theme",
			description: "Theme used when the terminal has a dark background",
			options: "runtime",
		},
	},

	"theme.light": {
		type: "string",
		default: "musepi-light",
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Theme",
			label: "Light Theme",
			description: "Theme used when the terminal has a light background",
			options: "runtime",
		},
	},

	symbolPreset: {
		type: "enum",
		values: ["unicode", "nerd", "ascii"] as const,
		default: "unicode",
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Theme",
			label: "Symbol Preset",
			description: "Glyph set for icons and symbols (Unicode, Nerd Font, or ASCII)",
			options: [
				{ value: "unicode", label: "Unicode", description: "Standard symbols (default)" },
				{ value: "nerd", label: "Nerd Font", description: "Requires Nerd Font" },
				{ value: "ascii", label: "ASCII", description: "Maximum compatibility" },
			],
		},
	},

	colorBlindMode: {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			group: "Theme",
			label: "Color-Blind Mode",
			description: "Use blue instead of green for diff additions",
		},
	},
	// Composer
	"composer.shape": {
		type: "string",
		default: "box",
		ui: {
			tab: "appearance",
			group: "Composer",
			label: "Composer Shape",
			description: "Visual layout of the input editor and status line",
			tuiOnly: true,
			options: "runtime",
		},
	},

	// Status line
	"statusLine.preset": {
		type: "enum",
		values: ["default", "minimal", "compact", "full", "nerd", "ascii", "custom"] as const,
		default: "default",
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Status Line",
			label: "Status Line Preset",
			description: "Pre-built status line configurations",
			options: [
				{ value: "default", label: "Default", description: "Model, path, git, context, tokens, cost" },
				{ value: "minimal", label: "Minimal", description: "Path and git only" },
				{ value: "compact", label: "Compact", description: "Model, git, cost, context" },
				{ value: "full", label: "Full", description: "All segments including time" },
				{ value: "nerd", label: "Nerd", description: "Maximum info with Nerd Font icons" },
				{ value: "ascii", label: "ASCII", description: "No special characters" },
				{ value: "custom", label: "Custom", description: "User-defined segments" },
			],
		},
	},

	"statusLine.separator": {
		type: "enum",
		values: ["powerline", "powerline-thin", "slash", "pipe", "block", "none", "ascii"] as const,
		default: "powerline-thin",
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Status Line",
			label: "Status Line Separator",
			description: "Style of separators between segments",
			options: [
				{ value: "powerline", label: "Powerline", description: "Solid arrows (Nerd Font)" },
				{ value: "powerline-thin", label: "Thin chevron", description: "Thin arrows (Nerd Font)" },
				{ value: "slash", label: "Slash", description: "Forward slashes" },
				{ value: "pipe", label: "Pipe", description: "Vertical pipes" },
				{ value: "block", label: "Block", description: "Solid blocks" },
				{ value: "none", label: "None", description: "Space only" },
				{ value: "ascii", label: "ASCII", description: "Greater-than signs" },
			],
		},
	},

	"statusLine.contextLine": {
		type: "enum",
		values: CONTEXT_LINE_MODE_VALUES,
		default: "embedded",
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Status Line",
			label: "Context-Reactive Line",
			description: "How the line between the left and right segments reflects context usage (box composer only)",
			options: [
				{ value: "off", label: "Off", description: "Solid accent line, no context feedback" },
				{
					value: "percentage",
					label: "Percentage",
					description: "Used portion in accent color, remainder dimmed",
				},
				{
					value: "annotated",
					label: "Annotated",
					description: "Percentage plus ticks at the speculative and auto-compaction boundaries",
				},
				{
					value: "embedded",
					label: "Embedded",
					description: "Annotated line with the context percentage and window embedded in the gauge",
				},
			],
		},
	},

	"statusLine.sessionAccent": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Status Line",
			label: "Session Accent",
			description: "Use the session name color for the editor border and status line gap",
		},
	},

	"statusLine.transparent": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Status Line",
			label: "Transparent Status Line",
			description:
				"Use the terminal's default background for the status line instead of the theme's `statusLineBg`. Powerline end caps are dropped because they need a contrasting fill to bridge into the surrounding terminal.",
		},
	},
	"statusLine.compactThinkingLevel": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Status Line",
			label: "Compact Thinking Level",
			description:
				"Show the thinking level as a single icon on the model name instead of a separate ` · <level>` suffix.",
		},
	},
	"tools.artifactSpillThreshold": {
		type: "number",
		default: 50,
		ui: {
			tab: "tools",
			group: "Output Limits",
			label: "Artifact Spill Threshold (KB)",
			description: "Tool output above this size is saved as an artifact; tail is kept inline",
			options: [
				{ value: "1", label: "1 KB", description: "~250 tokens" },
				{ value: "2.5", label: "2.5 KB", description: "~625 tokens" },
				{ value: "5", label: "5 KB", description: "~1.25K tokens" },
				{ value: "10", label: "10 KB", description: "~2.5K tokens" },
				{ value: "20", label: "20 KB", description: "~5K tokens" },
				{ value: "30", label: "30 KB", description: "~7.5K tokens" },
				{ value: "50", label: "50 KB", description: "Default; ~12.5K tokens" },
				{ value: "75", label: "75 KB", description: "~19K tokens" },
				{ value: "100", label: "100 KB", description: "~25K tokens" },
				{ value: "200", label: "200 KB", description: "~50K tokens" },
				{ value: "500", label: "500 KB", description: "~125K tokens" },
				{ value: "1000", label: "1 MB", description: "~250K tokens" },
			],
		},
	},
	"tools.artifactTailBytes": {
		type: "number",
		default: 20,
		ui: {
			tab: "tools",
			group: "Output Limits",
			label: "Artifact Tail Size (KB)",
			description: "Amount of tail content kept inline when output spills to artifact",
			options: [
				{ value: "1", label: "1 KB", description: "~250 tokens" },
				{ value: "2.5", label: "2.5 KB", description: "~625 tokens" },
				{ value: "5", label: "5 KB", description: "~1.25K tokens" },
				{ value: "10", label: "10 KB", description: "~2.5K tokens" },
				{ value: "20", label: "20 KB", description: "Default; ~5K tokens" },
				{ value: "50", label: "50 KB", description: "~12.5K tokens" },
				{ value: "100", label: "100 KB", description: "~25K tokens" },
				{ value: "200", label: "200 KB", description: "~50K tokens" },
			],
		},
	},
	"tools.artifactHeadBytes": {
		type: "number",
		default: 20,
		ui: {
			tab: "tools",
			group: "Output Limits",
			label: "Artifact Head Size (KB)",
			description:
				"Amount of head content kept inline alongside the tail when output spills to artifact (middle elision). 0 disables — keep tail only.",
			options: [
				{ value: "0", label: "0 KB", description: "Disabled; tail-only truncation" },
				{ value: "1", label: "1 KB", description: "~250 tokens" },
				{ value: "2.5", label: "2.5 KB", description: "~625 tokens" },
				{ value: "5", label: "5 KB", description: "~1.25K tokens" },
				{ value: "10", label: "10 KB", description: "~2.5K tokens" },
				{ value: "20", label: "20 KB", description: "Default; ~5K tokens" },
				{ value: "50", label: "50 KB", description: "~12.5K tokens" },
				{ value: "100", label: "100 KB", description: "~25K tokens" },
				{ value: "200", label: "200 KB", description: "~50K tokens" },
			],
		},
	},
	"tools.outputMaxColumns": {
		type: "number",
		default: 768,
		ui: {
			tab: "tools",
			group: "Output Limits",
			label: "Output Column Cap",
			description:
				"Per-line byte cap for streaming tool outputs (bash, python, js eval) and `read`. Lines wider than this are ellipsis-truncated; remaining bytes up to the next newline are dropped. 0 disables.",
			options: [
				{ value: "0", label: "Off", description: "No per-line cap" },
				{ value: "256", label: "256", description: "Tight" },
				{ value: "512", label: "512" },
				{ value: "768", label: "768", description: "Default" },
				{ value: "1024", label: "1024" },
				{ value: "2048", label: "2048" },
				{ value: "4096", label: "4096", description: "Loose" },
			],
		},
	},
	"tools.artifactTailLines": {
		type: "number",
		default: 500,
		ui: {
			tab: "tools",
			group: "Output Limits",
			label: "Artifact Tail Lines",
			description: "Maximum lines of tail content kept inline when output spills to artifact",
			options: [
				{ value: "50", label: "50 lines", description: "~250 tokens" },
				{ value: "100", label: "100 lines", description: "~500 tokens" },
				{ value: "250", label: "250 lines", description: "~1.25K tokens" },
				{ value: "500", label: "500 lines", description: "Default; ~2.5K tokens" },
				{ value: "1000", label: "1000 lines", description: "~5K tokens" },
				{ value: "2000", label: "2000 lines", description: "~10K tokens" },
				{ value: "5000", label: "5000 lines", description: "~25K tokens" },
			],
		},
	},

	"statusLine.showHookStatus": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Status Line",
			label: "Show Hook Status",
			description: "Display hook status messages below the status line",
		},
	},

	"statusLine.leftSegments": { type: "array", default: [] as StatusLineSegmentId[] },

	"statusLine.rightSegments": { type: "array", default: [] as StatusLineSegmentId[] },

	"statusLine.segmentOptions": { type: "record", default: {} as Record<string, unknown> },

	// Images and terminal
	"terminal.showImages": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Images",
			label: "Show Inline Images",
			description: "Render images inline in the terminal",
			condition: "hasImageProtocol",
		},
	},
	// Terminal backend seam: explicit provider overrides the default auto-fallback.
	"terminal.provider": {
		type: "enum",
		values: ["auto", "bun-pty", "node-pty"] as const,
		default: "auto",
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Terminal",
			label: "Terminal Provider",
			description:
				"Explicit terminal backend selection. 'auto' falls back to node-pty on bun-pty failure; 'bun-pty' or 'node-pty' fail loud on unsupported platforms.",
			options: [
				{ value: "auto", label: "Auto (bun-pty → node-pty fallback)" },
				{ value: "bun-pty", label: "Bun pty (native, lowest latency)" },
				{ value: "node-pty", label: "Node pty (bridge process, more portable)" },
			],
		},
	},

	"images.autoResize": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			group: "Images",
			label: "Auto-Resize Images",
			description: "Resize large images to 2000x2000 max for better model compatibility",
		},
	},

	"images.blockImages": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			group: "Images",
			label: "Block Images",
			description: "Prevent images from being sent to LLM providers",
		},
	},

	"images.describeForTextModels": {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			group: "Vision",
			label: "Describe Images for Text Models",
			description:
				"When an image is attached to a model without vision support, save it under local:// and inject a description from a vision-capable model instead of dropping it",
		},
	},

	"images.urls.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Vision",
			label: "Serve Images as URLs",
			description:
				"Publish outgoing images through the configured backend chain and send URL-fetching providers short URLs instead of inline base64. Falls back to inline automatically when every backend or a provider fetch fails",
		},
	},

	"images.urls.backends": {
		type: "array",
		default: ["provider-files", "tailscale", "cloudflared", "litterbox"] as BlobDestinationId[],
		ui: {
			tab: "model",
			group: "Vision",
			label: "Image URL Backends",
			description: "Ordered destinations tried when publishing images for provider access",
			options: BLOB_BACKEND_CHOICES,
			ordered: true,
		},
	},

	"images.urls.options": {
		type: "record",
		default: {} as Partial<Record<BlobDestinationId, Record<string, unknown>>>,
	},

	"images.urls.credentials": {
		type: "record",
		default: {} as Partial<Record<BlobDestinationId, Record<string, string>>>,
		credential: true,
	},

	"images.urls.command": {
		type: "string",
		default: undefined,
		ui: {
			tab: "model",
			group: "Vision",
			label: "Image Upload Command",
			description:
				"Argv template for the command backend; {file} is the image path, {mime}/{ext} optional. The last URL printed on stdout is used (e.g. pasta -b -f {file})",
		},
	},

	"images.urls.publicBaseUrl": {
		type: "string",
		default: undefined,
		ui: {
			tab: "model",
			group: "Vision",
			label: "Image URL Public Base",
			description: "Externally reachable base URL fronting the blob server (required for ssh, optional for direct)",
		},
	},

	"images.urls.ttlHours": {
		type: "number",
		default: 72,
		ui: {
			tab: "model",
			group: "Vision",
			label: "Image URL Lifetime (hours)",
			description:
				"Serving window for locally hosted image URLs, measured from the last time a conversation sent them; resuming a conversation re-arms the window at the same link. 0 keeps links alive while the broker runs",
		},
	},

	"images.urls.bindHost": {
		type: "string",
		default: "127.0.0.1",
		ui: {
			tab: "model",
			group: "Vision",
			label: "Image URL Bind Host",
			description: "Host the blob server binds to; loopback for tunnels, 0.0.0.0 for direct serving",
		},
	},

	"images.urls.sshTarget": {
		type: "string",
		default: undefined,
		ui: {
			tab: "model",
			group: "Vision",
			label: "Image URL SSH Target",
			description: "user@host destination for the ssh reverse forward",
		},
	},

	"images.urls.sshRemotePort": {
		type: "number",
		default: 8787,
		ui: {
			tab: "model",
			group: "Vision",
			label: "Image URL SSH Remote Port",
			description: "Remote listen port of the ssh reverse forward that your web server proxies to",
		},
	},

	"tui.maxInlineImageColumns": {
		type: "number",
		default: 100,
		description:
			"Maximum width in terminal columns for inline images (default 100). Set to 0 for unlimited (bounded only by terminal width).",
	},

	"tui.maxInlineImageRows": {
		type: "number",
		default: 20,
		description:
			"Maximum height in terminal rows for inline images (default 20). Set to 0 to use only the viewport-based limit (60% of terminal height).",
	},

	"tui.maxInlineImages": {
		type: "number",
		default: 8,
		description:
			"Maximum number of inline images kept as live terminal graphics (default 8). Older images fall back to a text placeholder via a full redraw once the limit is exceeded. Set to 0 to keep every image (no limit).",
	},
	"tui.resizeScrollback": {
		type: "enum",
		values: ["append", "rebuild", "preserve"] as const,
		default: "rebuild",
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Resize Scrollback",
			description: "How a settled terminal resize refreshes transcript rows retained in terminal scrollback",
			options: [
				{
					value: "append",
					label: "Append",
					description: "Replay the transcript at the new width below retained history",
				},
				{
					value: "rebuild",
					label: "Rebuild",
					description: "Erase all terminal scrollback, then replay one current-width transcript",
				},
				{
					value: "preserve",
					label: "Preserve",
					description: "Repaint only the viewport and keep history wrapped at its old width",
				},
			],
		},
	},

	"terminal.showProgress": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Native Terminal Progress",
			description: "Emit OSC 9;4 indeterminate progress while the agent or context maintenance is running",
		},
	},

	"tui.textSizing": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Large Headings (Kitty)",
			description:
				"Render Markdown H1 headings at 2x scale using Kitty's OSC 66 text-sizing protocol. Only takes effect on Kitty terminals; ignored everywhere else. Off by default.",
		},
	},

	"tui.renderMermaid": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Render Mermaid Diagrams",
			description:
				"Render Mermaid fenced code blocks as ASCII diagrams (TUI). The desktop transcript renders mermaid blocks as SVG via its own chat preference.",
		},
	},

	"tui.codexResetFireworks": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Codex Reset Fireworks",
			description:
				"Celebrate unscheduled Codex weekly usage resets and newly banked saved resets with a top-third fireworks overlay that remains until Escape",
		},
	},

	"tui.titleState": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Terminal Title Run State",
			description:
				"Show the agent run state in the terminal title's separator — an animated spinner while working (a static ':' on Windows), '>' when it's your turn, '!' when the agent is waiting on you",
		},
	},

	"terminal.programStatus": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Terminal Program Status (OSC 7501)",
			description:
				"Report agent run state, current activity, blocked prompts, and running background jobs to terminals that support the OSC 7501 Program Status Protocol",
		},
	},

	"tui.hyperlinks": {
		type: "enum",
		values: ["off", "auto", "always"] as const,
		default: "auto",
		ui: {
			options: [
				{ value: "off", label: "Off" },
				{ value: "auto", label: "Auto" },
				{ value: "always", label: "Always" },
			],
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Terminal Hyperlinks",
			description:
				"Wrap paths and URLs in OSC 8 hyperlinks for terminal-native click-to-open (auto: detect support; off: never; always: unconditional)",
		},
	},
	"tui.tight": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Tight Layout",
			description: "Remove the 1-character horizontal padding from the left and right of the terminal output",
		},
	},
	"tui.scrollbackRebuild": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Rewrite Scrollback",
			description:
				"Erase and replay terminal scrollback when a block's final form replaces its live preview. When off (default), stale preview copies remain in history and the final content is appended below.",
		},
	},

	"tui.fullscreen": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Fullscreen Session",
			description:
				"Render the session on the terminal's alternate screen and scroll it in-app (the vim/less idiom) instead of using native scrollback. PgUp/PgDn and the mouse wheel browse the transcript while the composer stays pinned to the bottom.",
		},
	},

	"display.shimmer": {
		type: "enum",
		values: ["classic", "kitt", "disabled"] as const,
		default: "classic",
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Shimmer",
			description: "Animation style for working/loading messages",
			options: [
				{ value: "classic", label: "Classic", description: "Soft cosine wave sweeping across the text" },
				{ value: "kitt", label: "KITT Scanner", description: "Knight Rider 1982 red light bouncing left-right" },
				{ value: "disabled", label: "Disabled", description: "No animation; static muted text" },
			],
		},
	},

	"display.smoothStreaming": {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Streaming rendering",
			description: "Reveal assistant text and streamed tool input smoothly while chunks arrive",
		},
	},

	"display.hideToolActivity": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Hide Tool Activity",
			description: "Hide model-initiated tool calls and results from the transcript",
		},
	},
	"display.hideToolActivity.bot": {
		type: "boolean",
		// A bot's conversation is the product and its process is noise, so this
		// lane hides by default — the opposite of the workbench above. The key
		// existed in the transcript's own preferences before the setting did, so
		// the lane was permanently hidden with no way to turn the process on.
		default: true,
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Hide Tool Activity in Bot Chats",
			description:
				"A bot conversation reads as a chat, so its steps are hidden by default. Show them to follow what the bot did; a failed call is always shown either way.",
		},
	},

	"display.showTokenUsage": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Show Token Usage",
			description: "Show per-turn token usage on assistant messages",
		},
	},

	notifyUser: {
		type: "boolean",
		default: true,
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Progress updates",
			description:
				"Let the agent post progress updates in the conversation while it works. Applies only to sessions created after the change — the tool set is fixed when a session starts",
		},
	},

	"display.cacheMissMarker": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Cache Miss Marker",
			description: "Show a divider above an assistant turn whose request lost (missed) the prompt cache",
		},
	},

	"display.liveActivityRows": {
		// An enum of NAMED choices rather than a bare number: "0" reads to a user
		// as "show nothing", not as "no limit", and a free integer lets a stray
		// keystroke hide the whole running turn.
		type: "enum",
		values: ["all", "3", "5", "7", "10"] as const,
		default: "all",
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Running Turn Detail",
			description:
				"How much of a RUNNING turn to keep in view. 'Show all' (default) streams every row; a number keeps only the latest N and folds the rest into a '+N more' line, so a long task holds still. Finished turns always fold into the activity summary, whatever this is set to",
			options: [
				{ value: "all", label: "Show all", description: "Every row stays visible while the agent works." },
				{ value: "3", label: "Latest 3 rows" },
				{ value: "5", label: "Latest 5 rows" },
				{ value: "7", label: "Latest 7 rows", description: "Holds a long task's tail in view." },
				{ value: "10", label: "Latest 10 rows" },
			],
		},
	},

	"display.collapseCompacted": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Collapse Compacted History",
			description:
				"Collapse pre-compaction history behind the summary divider on the live transcript; disable (default) to keep the full transcript inline with dividers at each compaction point — folding compacted history hides entries from the navigation tree and trajectory jumps",
		},
	},

	showHardwareCursor: {
		type: "boolean",
		default: true, // will be computed based on platform if undefined
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "Show Hardware Cursor",
			description: "Show terminal cursor for IME support",
		},
	},

	"tui.imeSafeCursor": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			tuiOnly: true,
			group: "Display",
			label: "IME-Safe Prompt Layout",
			description: "Move the prompt's bottom border to a separate row so macOS IME preedit cannot displace it",
		},
	},

	// ────────────────────────────────────────────────────────────────────────
	// Model
	// ────────────────────────────────────────────────────────────────────────

	// Reasoning and prompts
	defaultThinkingLevel: {
		type: "enum",
		values: [...THINKING_EFFORTS, AUTO_THINKING],
		default: "high",
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Thinking Level",
			description: "Reasoning depth for thinking-capable models",
			options: [
				getConfiguredThinkingLevelMetadata(AUTO_THINKING),
				...THINKING_EFFORTS.map(getThinkingLevelMetadata),
			],
		},
	},

	hideThinkingBlock: {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			tuiOnly: true,
			group: "Thinking",
			label: "Hide Thinking Blocks",
			description: "Hide thinking blocks in assistant responses",
		},
	},
	proseOnlyThinking: {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			tuiOnly: true,
			group: "Thinking",
			label: "Prose Only Thinking",
			description: "Omit code blocks from thinking summaries and replace them with an ellipsis",
		},
	},

	omitThinking: {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Omit Thinking summaries",
			description:
				"Instruct upstream providers to completely omit thinking summaries from responses (where supported)",
		},
	},

	externalThinking: {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "External Thinking",
			description: "Private scratchpad; not shown to user. Disables supported GPT, Claude, and Gemini reasoning",
		},
	},

	"model.loopGuard.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Loop Guard",
			description: "Enable automatic stream loop detection for model reasoning and prose",
		},
	},

	"model.loopGuard.checkAssistantContent": {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Loop Guard Scan Prose",
			description: "Apply loop guard to assistant prose messages in addition to thinking logs",
		},
	},

	"model.loopGuard.toolCallReminder": {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Loop Guard Tool-Call Reminder",
			description:
				"When a Gemini reasoning stream emits many consecutive planning headers without calling a tool, interrupt it and inject a reminder to issue a tool call (requires Loop Guard)",
		},
	},

	"model.toolCallLoopGuard.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Tool-Call Loop Guard",
			description: "Detect consecutive identical tool calls across turns and inject a corrective steer",
		},
	},

	"model.toolCallLoopGuard.threshold": {
		type: "number",
		default: 5,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Tool-Call Loop Threshold",
			description: "Consecutive identical tool calls required before the corrective steer is injected",
		},
	},

	"model.toolCallLoopGuard.exemptTools": {
		type: "array",
		default: DEFAULT_TOOL_CALL_LOOP_EXEMPT_TOOLS,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Tool-Call Loop Exempt Tools",
			description: "Tool names that may repeat consecutively without triggering the cross-turn loop guard",
		},
	},

	inlineToolDescriptors: {
		type: "enum",
		values: ["auto", "on", "off"] as const,
		default: "auto",
		ui: {
			tab: "model",
			group: "Prompt",
			label: "Inline Tool Descriptors",
			description:
				"Render full tool descriptors in the system prompt and strip top-level/nested descriptions from provider tool schemas so descriptor text is sent once. Auto enables this for Gemini models and disables it otherwise",
			options: [
				{
					value: "auto",
					label: "Auto",
					description: "Inline descriptors for Gemini models; keep them in tool schemas otherwise",
				},
				{ value: "on", label: "On", description: "Always inline descriptors in the system prompt" },
				{ value: "off", label: "Off", description: "Keep descriptors in provider tool schemas only" },
			],
		},
	},

	includeModelInPrompt: {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			group: "Prompt",
			label: "Include Model in Prompt",
			description: "Surface the active model identifier in the system prompt so the agent knows which model it is",
		},
	},

	includeWorkspaceTree: {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Prompt",
			label: "Include Workspace Tree",
			description:
				"Render the workspace directory tree in the system prompt. WARNING: This can bust prompt caching across sessions when files are modified.",
		},
	},

	"workspace.additionalDirectories": {
		type: "array",
		default: [] as string[],
		ui: {
			tab: "context",
			group: "General",
			label: "Additional Workspace Dirs",
			description:
				"Extra workspace directories added to every session as additional roots (multi-root workspace). Managed live via /add-dir and /remove-dir. Paths resolve relative to cwd; absolute paths recommended. The agent is told these roots exist and can read/grep/glob them.",
		},
	},

	// 用户全局提示词区块(Modes §5.4/决策 #7):注入 composer,优先级高于一切预设(同名覆盖)。
	// 键名 prompt.sections 与 mode 文件的 prompt 字段同构(区块数组),位置在 settings 标识
	// 用户级、mode 文件标识预设级 —— 与 DSH 用户 patch 层 > bundle 层语义一致。
	"prompt.sections": {
		type: "array",
		default: [],
		ui: {
			tab: "model",
			group: "Prompt",
			label: "Custom prompt sections",
			description:
				"User-level system-prompt sections ({name, order, text}); applied to every session, overriding same-named preset sections",
			item: "record",
		},
	},
	personality: {
		type: "enum",
		values: ["default", "friendly", "pragmatic", "none"] as const,
		default: "default",
		ui: {
			tab: "model",
			group: "Prompt",
			label: "Personality",
			description: "Communication style rendered into the system prompt's personality block",
			options: [
				{
					value: "default",
					label: "Default",
					description: "Terse, evidence-first engineer; dense, action-oriented replies",
				},
				{
					value: "friendly",
					label: "Friendly",
					description: "Warm, encouraging collaborator focused on momentum and morale",
				},
				{
					value: "pragmatic",
					label: "Pragmatic",
					description: "Direct, efficient engineer focused on clarity and rigor",
				},
				{ value: "none", label: "None", description: "Omit the personality block entirely" },
			],
		},
	},

	// Sampling
	temperature: {
		type: "number",
		default: -1,
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Temperature",
			description: "Sampling temperature (0 = deterministic, 1 = creative, -1 = provider default)",
			options: [
				{ value: "-1", label: "Default", description: "Use provider default" },
				{ value: "0", label: "0", description: "Deterministic" },
				{ value: "0.2", label: "0.2", description: "Focused" },
				{ value: "0.5", label: "0.5", description: "Balanced" },
				{ value: "0.7", label: "0.7", description: "Creative" },
				{ value: "1", label: "1", description: "Maximum variety" },
			],
		},
	},

	topP: {
		type: "number",
		default: -1,
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Top P",
			description: "Nucleus sampling cutoff (0-1, -1 = provider default)",
			options: [
				{ value: "-1", label: "Default", description: "Use provider default" },
				{ value: "0.1", label: "0.1", description: "Very focused" },
				{ value: "0.3", label: "0.3", description: "Focused" },
				{ value: "0.5", label: "0.5", description: "Balanced" },
				{ value: "0.9", label: "0.9", description: "Broad" },
				{ value: "1", label: "1", description: "No nucleus filtering" },
			],
		},
	},

	topK: {
		type: "number",
		default: -1,
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Top K",
			description: "Sample from top-K tokens (-1 = provider default)",
			options: [
				{ value: "-1", label: "Default", description: "Use provider default" },
				{ value: "1", label: "1", description: "Greedy top token" },
				{ value: "20", label: "20", description: "Focused" },
				{ value: "40", label: "40", description: "Balanced" },
				{ value: "100", label: "100", description: "Broad" },
			],
		},
	},

	minP: {
		type: "number",
		default: -1,
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Min P",
			description: "Minimum probability threshold (0-1, -1 = provider default)",
			options: [
				{ value: "-1", label: "Default", description: "Use provider default" },
				{ value: "0.01", label: "0.01", description: "Very permissive" },
				{ value: "0.05", label: "0.05", description: "Balanced" },
				{ value: "0.1", label: "0.1", description: "Strict" },
			],
		},
	},

	presencePenalty: {
		type: "number",
		default: -1,
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Presence Penalty",
			description: "Penalty for introducing already-present tokens (-1 = provider default)",
			options: [
				{ value: "-1", label: "Default", description: "Use provider default" },
				{ value: "0", label: "0", description: "No penalty" },
				{ value: "0.5", label: "0.5", description: "Mild novelty" },
				{ value: "1", label: "1", description: "Encourage novelty" },
				{ value: "2", label: "2", description: "Strong novelty" },
			],
		},
	},

	repetitionPenalty: {
		type: "number",
		default: -1,
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Repetition Penalty",
			description: "Penalty for repeated tokens (-1 = provider default)",
			options: [
				{ value: "-1", label: "Default", description: "Use provider default" },
				{ value: "0.8", label: "0.8", description: "Allow repetition" },
				{ value: "1", label: "1", description: "No penalty" },
				{ value: "1.1", label: "1.1", description: "Mild penalty" },
				{ value: "1.2", label: "1.2", description: "Balanced" },
				{ value: "1.5", label: "1.5", description: "Strong penalty" },
			],
		},
	},

	textVerbosity: {
		type: "enum",
		values: ["low", "medium", "high"] as const,
		default: "medium",
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Text Verbosity",
			description: "OpenAI Responses and Codex response verbosity (low, medium, or high)",
			options: [
				{ value: "low", label: "Low", description: "Prefer concise responses" },
				{ value: "medium", label: "Medium", description: "Balance brevity and detail (default)" },
				{ value: "high", label: "High", description: "Prefer detailed responses" },
			],
		},
	},

	"tier.openai": {
		type: "enum",
		values: SERVICE_TIER_OPENAI_VALUES,
		default: "none",
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Service Tier — OpenAI",
			description:
				"Processing tier for OpenAI / OpenAI-Codex requests, and OpenAI-family models routed via OpenRouter (none = omit). Sent as `service_tier`.",
			options: SERVICE_TIER_OPENAI_OPTIONS,
		},
	},

	"tier.anthropic": {
		type: "enum",
		values: SERVICE_TIER_ANTHROPIC_VALUES,
		default: "none",
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Service Tier — Anthropic",
			description:
				'Processing tier for Claude requests. `priority` realizes fast mode (`speed: "fast"`) on supported direct Anthropic models; ignored on Bedrock/Vertex Claude and via OpenRouter.',
			options: SERVICE_TIER_ANTHROPIC_OPTIONS,
		},
	},

	"tier.google": {
		type: "enum",
		values: SERVICE_TIER_GOOGLE_VALUES,
		default: "none",
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Service Tier — Google",
			description:
				"Processing tier for Gemini (Google AI Studio + Vertex) requests, and Google-family models routed via OpenRouter (none = omit). Sent as the top-level `serviceTier` field.",
			options: SERVICE_TIER_GOOGLE_OPTIONS,
		},
	},

	"tier.subagent": {
		type: "enum",
		values: SERVICE_TIER_INHERIT_SETTING_VALUES,
		default: "inherit",
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Service Tier — Subagent",
			description:
				"Service Tier for spawned task/eval subagents. Inherit = match the main agent's live per-family tiers (tracks /fast); pick a value to apply it to whichever family the subagent's model belongs to.",
			options: SERVICE_TIER_INHERIT_OPTIONS,
		},
	},

	"tier.advisor": {
		type: "enum",
		values: SERVICE_TIER_INHERIT_SETTING_VALUES,
		default: "none",
		ui: {
			tab: "model",
			group: "Sampling",
			label: "Service Tier — Advisor",
			description:
				"Service Tier for the advisor model. None = standard processing; Inherit = match the main agent's live per-family tiers; pick a value to apply it to the advisor model's family.",
			options: SERVICE_TIER_INHERIT_OPTIONS,
			condition: "advisorEnabled",
		},
	},

	// Retries
	"retry.enabled": { type: "boolean", default: true },

	"retry.maxRetries": {
		type: "number",
		default: 10,
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Retry Attempts",
			description: "Maximum retry attempts on API errors",
			options: [
				{ value: "1", label: "1 retry" },
				{ value: "2", label: "2 retries" },
				{ value: "3", label: "3 retries" },
				{ value: "5", label: "5 retries" },
				{ value: "10", label: "10 retries" },
			],
		},
	},

	"retry.baseDelayMs": { type: "number", default: 500 },
	"retry.maxDelayMs": {
		type: "number",
		default: 5 * 60 * 1000,
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Max Retry Delay",
			description:
				"Maximum wait between retries, in ms. When the provider asks us to wait longer than this and no credential or model fallback succeeds, the request fails fast instead of sleeping (e.g. 3-hour Anthropic rate-limit windows).",
		},
	},
	"retry.modelFallback": {
		type: "boolean",
		default: true,
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Retry Model Fallback",
			description: "Allow retry recovery to switch to configured fallback models",
		},
	},
	"retry.usageAwareFallback": {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Usage-Aware Fallback",
			description:
				"Use reliable coding-plan quota reports to prefer same-provider accounts, then configured fallback models, before a hard usage limit. Ordinary configured API keys are excluded.",
		},
	},
	"retry.usageReservePct": {
		type: "number",
		default: 10,
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Reserve Margin",
			description:
				"Treat a coding-plan model as near its limit below this remaining percentage. Unknown or unmapped usage keeps the primary model.",
			condition: "usageAwareFallbackEnabled",
			options: [
				{ value: "5", label: "5%", description: "Act only when nearly exhausted" },
				{ value: "10", label: "10%", description: "Balanced safety margin" },
				{ value: "15", label: "15%", description: "Conservative" },
				{ value: "20", label: "20%", description: "Early protection" },
				{ value: "25", label: "25%", description: "Very conservative" },
			],
		},
	},
	"retry.usageReservePolicy": {
		type: "enum",
		values: ["confirm", "auto", "fail-closed"] as const,
		default: "confirm",
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Reserve Policy",
			description: "What to do when every same-provider coding-plan account is inside the reserve margin.",
			condition: "usageAwareFallbackEnabled",
			options: [
				{
					value: "confirm",
					label: "Confirm interactively",
					description: "Keep interactive sessions on the primary until confirmed; background agents auto-fallback",
				},
				{
					value: "auto",
					label: "Auto-fallback",
					description: "Always select the next eligible configured fallback",
				},
				{
					value: "fail-closed",
					label: "Fail closed",
					description: "Do not spend reserve quota or select a fallback",
				},
			],
		},
	},
	"retry.fallbackChains": {
		type: "record",
		default: {} as Record<string, string[]>,
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Retry Fallback Chains",
			description:
				'JSON object mapping model roles, model selectors ("provider/model-id"), or provider wildcards ("provider/*") to ordered fallback selectors, e.g. {"default":["openai/gpt-4o-mini"],"google-antigravity/*":["google/*","google-vertex/*"]}. Model-oriented keys apply whenever that model/provider is active, regardless of role; a "provider/*" entry keeps the failing model\'s id and swaps the provider. An id-prefixed wildcard ("openrouter/google/*") re-prefixes the failing model\'s bare id (google-antigravity/gemini-x -> openrouter/google/gemini-x) and, used as a key, matches only that provider\'s ids under the prefix.',
		},
	},
	"retry.fallbackRevertPolicy": {
		type: "enum",
		values: ["cooldown-expiry", "never"] as const,
		default: "cooldown-expiry",
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Fallback Revert Policy",
			description: "When to return to the primary model after a fallback",
			options: [
				{
					value: "cooldown-expiry",
					label: "Cooldown expiry",
					description: "Return to the primary model after its suppression window ends",
				},
				{ value: "never", label: "Never", description: "Stay on the fallback model until manually changed" },
			],
		},
	},

	"providers.anthropic.serverSideFallback": {
		type: "boolean",
		default: false,
		ui: {
			tab: "model",
			group: "Retry & Fallback",
			label: "Anthropic Server-Side Fallback (Fable 5)",
			description:
				"When a Claude Fable 5 / Mythos 5 request is blocked by Anthropic's safety classifier, retry it on Claude Opus 4.8 server-side (Anthropic `server-side-fallback-2026-06-01` beta). Opt-in — leaving this off preserves the pre-fallback behavior for every request.",
		},
	},

	// ────────────────────────────────────────────────────────────────────────
	// Interaction
	// ────────────────────────────────────────────────────────────────────────

	// Conversation flow
	steeringMode: {
		type: "enum",
		values: ["all", "one-at-a-time"] as const,
		default: "one-at-a-time",
		ui: {
			options: [
				{ value: "all", label: "All" },
				{ value: "one-at-a-time", label: "One at a time" },
			],
			tab: "interaction",
			group: "Input",
			label: "Steering Mode",
			description: "How to process queued messages while agent is working",
		},
	},

	followUpMode: {
		type: "enum",
		values: ["all", "one-at-a-time"] as const,
		default: "one-at-a-time",
		ui: {
			options: [
				{ value: "all", label: "All" },
				{ value: "one-at-a-time", label: "One at a time" },
			],
			tab: "interaction",
			group: "Input",
			label: "Follow-Up Mode",
			description: "How to drain follow-up messages after a turn completes",
		},
	},

	interruptMode: {
		type: "enum",
		values: ["immediate", "wait"] as const,
		default: "immediate",
		ui: {
			options: [
				{ value: "immediate", label: "Immediate" },
				{ value: "wait", label: "Wait" },
			],
			tab: "interaction",
			group: "Input",
			label: "Interrupt Mode",
			description: "When steering messages interrupt tool execution",
		},
	},

	"loop.mode": {
		type: "enum",
		values: ["prompt", "compact", "reset"] as const,
		default: "prompt",
		ui: {
			tab: "interaction",
			group: "Input",
			label: "Loop Mode",
			description: "What happens between /loop iterations before re-submitting the prompt",
			options: [
				{
					value: "prompt",
					label: "Prompt",
					description: "Re-submit the prompt as a follow-up message (current behavior)",
				},
				{
					value: "compact",
					label: "Compact",
					description: "Compact the session context, then re-submit the prompt",
				},
				{ value: "reset", label: "Reset", description: "Start a new session, then re-submit the prompt" },
			],
		},
	},

	// Input and startup
	doubleEscapeAction: {
		type: "enum",
		values: ["branch", "tree", "none"] as const,
		default: "tree",
		ui: {
			options: [
				{ value: "branch", label: "Branch" },
				{ value: "tree", label: "Tree" },
				{ value: "none", label: "None" },
			],
			tab: "interaction",
			group: "Input",
			label: "Double-Escape Action",
			description: "Action when pressing Escape twice with empty editor",
		},
	},

	treeFilterMode: {
		type: "enum",
		values: ["default", "no-tools", "user-only", "labeled-only", "all"] as const,
		default: "default",
		ui: {
			options: [
				{ value: "default", label: "Default" },
				{ value: "no-tools", label: "No tools" },
				{ value: "user-only", label: "User only" },
				{ value: "labeled-only", label: "Labeled only" },
				{ value: "all", label: "All" },
			],
			tab: "interaction",
			tuiOnly: true,
			group: "Input",
			label: "Session Tree Filter",
			description: "Default filter mode when opening the session tree",
		},
	},

	autocompleteMaxVisible: {
		type: "number",
		default: 10,
		ui: {
			tab: "interaction",
			tuiOnly: true,
			group: "Input",
			label: "Autocomplete Items",
			description: "Max visible items in autocomplete dropdown (3-20)",
			options: [
				{ value: "3", label: "3 items" },
				{ value: "5", label: "5 items" },
				{ value: "7", label: "7 items" },
				{ value: "10", label: "10 items" },
				{ value: "15", label: "15 items" },
				{ value: "20", label: "20 items" },
			],
		},
	},

	"spelling.typoDetection": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Input",
			label: "Typo Detection (macOS)",
			description: "Mark misspelled prompt words with the active macOS dictionaries",
			condition: "macOS",
			// Feature not implemented anywhere yet (no settings.get consumer) —
			// hidden from the settings UIs until the spelling engine ships.
			hidden: true,
		},
	},

	"spelling.autocomplete": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Input",
			label: "Word Autocomplete (macOS)",
			description: "Show macOS dictionary word completions as inline hints accepted with Tab",
			condition: "macOS",
			hidden: true,
		},
	},

	"spelling.autocorrect": {
		type: "boolean",
		default: false,
		ui: {
			tab: "interaction",
			group: "Input",
			label: "Autocorrect (macOS)",
			description: "Apply confident macOS spelling corrections after completed words",
			condition: "macOS",
			hidden: true,
		},
	},

	emojiAutocomplete: {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			tuiOnly: true,
			group: "Input",
			label: "Emoji Autocomplete",
			description: "Suggest emojis from `:name:` shortcodes and expand text emoticons like `:D` or `:-)`",
		},
	},

	"paste.largeMenuThreshold": {
		type: "number",
		default: 100,
		ui: {
			tab: "interaction",
			tuiOnly: true,
			group: "Input",
			label: "Large Paste Menu",
			description:
				"When a paste reaches this many lines, offer a menu to wrap it in a code block, wrap it in XML tags, or save it to a file. 0 disables the menu (large pastes still collapse to a [Paste] marker).",
			options: [
				{ value: "0", label: "Off" },
				{ value: "100", label: "100 lines" },
				{ value: "250", label: "250 lines" },
				{ value: "500", label: "500 lines" },
				{ value: "1000", label: "1000 lines" },
			],
		},
	},

	"startup.quiet": {
		type: "boolean",
		default: false,
		ui: {
			tab: "interaction",
			group: "Startup & Updates",
			label: "Quiet Startup",
			description: "Skip welcome screen and startup status messages",
		},
	},

	"startup.seasonalThemes": {
		type: "boolean",
		default: false,
		ui: {
			tab: "interaction",
			tuiOnly: true,
			group: "Startup & Updates",
			label: "Seasonal Themes",
			description:
				"Swap in seasonal colors, spinner and startup banner while a holiday window is in season. The row only appears while one is.",
			condition: "seasonalThemeInSeason",
		},
	},

	"startup.showSplash": {
		type: "boolean",
		default: false,
		ui: {
			tab: "interaction",
			tuiOnly: true,
			group: "Startup & Updates",
			label: "Show Startup Splash",
			description:
				"Show the full animated setup splash on normal interactive startup without rerunning setup. Quiet Startup still suppresses it.",
		},
	},

	"startup.setupWizard": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			tuiOnly: true,
			group: "Startup & Updates",
			label: "Setup Wizard",
			description: "Show newly added onboarding steps once per setup version",
		},
	},

	"startup.checkUpdate": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Startup & Updates",
			label: "Check for Updates",
			description: "Check for musepi updates on startup",
		},
	},
	"update.channel": {
		type: "enum",
		values: ["stable", "beta"] as const,
		default: "stable",
		ui: {
			tab: "interaction",
			group: "Startup & Updates",
			label: "Update Channel",
			description: "Update channel followed by the desktop app, musepi update and the startup update check",
			options: [
				{ value: "stable", label: "Stable" },
				{ value: "beta", label: "Beta" },
			],
		},
	},

	"update.autoRestart": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Startup & Updates",
			label: "Restart When Idle After Downloading",
			description:
				"Restart the desktop app to finish an update once no session, background job or approval is running",
		},
	},

	"marketplace.autoUpdate": {
		type: "enum",
		values: ["off", "notify", "auto"] as const,
		default: "notify",
		ui: {
			tab: "interaction",
			group: "Startup & Updates",
			label: "Marketplace Auto-Update",
			description: "Check for plugin updates on startup",
			options: [
				{ value: "off", label: "Off", description: "Don't check for plugin updates" },
				{ value: "notify", label: "Notify", description: "Check on startup and notify when updates are available" },
				{ value: "auto", label: "Auto", description: "Check on startup and auto-install updates" },
			],
		},
	},

	"startup.changelogMode": {
		type: "enum",
		values: ["summary", "expanded", "hidden"] as const,
		default: "summary",
		ui: {
			tab: "interaction",
			group: "Startup & Updates",
			label: "Startup Changelog",
			description: "Choose whether update notes start as a summary, full details, or stay hidden",
			options: [
				{
					value: "summary",
					label: "Summary",
					description: "Show release and change counts with a /changelog hint",
				},
				{
					value: "expanded",
					label: "Expanded",
					description: "Show the recent release notes in full",
				},
				{
					value: "hidden",
					label: "Hidden",
					description: "Do not show release notes on startup",
				},
			],
		},
	},

	"magicKeywords.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Magic Keywords",
			label: "Magic Keywords",
			description: "Enable hidden notices for standalone ultrathink, orchestrate, and workflowz keywords",
		},
	},

	"magicKeywords.ultrathink": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Magic Keywords",
			label: "Ultrathink Keyword",
			description: "Let standalone ultrathink request maximum automatic thinking and append its hidden notice",
		},
	},

	"magicKeywords.orchestrate": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Magic Keywords",
			label: "Orchestrate Keyword",
			description: "Let standalone orchestrate append its hidden multi-agent orchestration notice",
		},
	},

	"magicKeywords.workflow": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Magic Keywords",
			label: "Workflow Keyword",
			description: "Let standalone workflowz append its hidden eval workflow notice",
		},
	},

	// Notifications
	"completion.notify": {
		type: "enum",
		values: ["on", "off"] as const,
		default: "on",
		ui: {
			options: [
				{ value: "on", label: "On" },
				{ value: "off", label: "Off" },
			],
			tab: "interaction",
			tuiOnly: true,
			group: "Notifications",
			label: "Completion Notification",
			description: "Notify when the agent finishes a turn",
		},
	},

	"error.notify": {
		type: "enum",
		values: ["on", "off"] as const,
		default: "off",
		ui: {
			options: [
				{ value: "on", label: "On" },
				{ value: "off", label: "Off" },
			],
			tab: "interaction",
			tuiOnly: true,
			group: "Notifications",
			label: "Error Notification",
			description: "Notify when the agent stops with an error",
		},
	},

	"ask.timeout": {
		type: "number",
		default: 0,
		ui: {
			tab: "interaction",
			group: "Notifications",
			label: "Ask Timeout",
			description: "Auto-select the recommended ask option after this many seconds (0 disables)",
			options: [
				{ value: "0", label: "Disabled" },
				{ value: "15", label: "15 seconds" },
				{ value: "30", label: "30 seconds" },
				{ value: "60", label: "60 seconds" },
				{ value: "120", label: "120 seconds" },
			],
		},
	},

	"ask.notify": {
		type: "enum",
		values: ["on", "off"] as const,
		default: "on",
		ui: {
			options: [
				{ value: "on", label: "On" },
				{ value: "off", label: "Off" },
			],
			tab: "interaction",
			tuiOnly: true,
			group: "Notifications",
			label: "Ask Notification",
			description: "Notify when the ask tool is waiting for input",
		},
	},

	"recap.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Notifications",
			label: "Idle Recap",
			description: "Generate a brief LLM recap of where things stand after the terminal has been idle",
		},
	},

	"recap.idleSeconds": {
		type: "number",
		default: 240,
		ui: {
			tab: "interaction",
			group: "Notifications",
			label: "Idle Recap Delay",
			description: "Seconds to wait while idle before showing the recap",
			options: [
				{ value: "60", label: "1 minute" },
				{ value: "120", label: "2 minutes" },
				{ value: "240", label: "4 minutes" },
				{ value: "300", label: "5 minutes" },
				{ value: "600", label: "10 minutes" },
			],
		},
	},

	"suggestion.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Input",
			label: "Input Suggestions",
			description: "Predict the user's next message after a turn completes and offer it in the empty input box",
		},
	},

	// Collab
	"collab.relayUrl": {
		type: "string",
		default: DEFAULT_RELAY_URL,
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Relay URL",
			description:
				"Relay a share connects through (wss://host[:port]). Empty by default: this build ships no relay. Point it at a self-hosted relay, a LAN address, or a tunnel origin you control",
			inputKind: "url",
			placeholder: "wss://relay.example.com",
		},
	},

	"collab.webUrl": {
		type: "string",
		default: "",
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Web UI URL",
			description:
				"Browser UI used by /collab links; empty derives from collab.relayUrl; explicit http:// is allowed only for localhost or a private address",
			inputKind: "url",
			placeholder: "https://collab.example.com",
		},
	},

	"collab.displayName": {
		type: "string",
		default: "",
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Display Name",
			description: "Name shown to other collab participants (default: OS username)",
		},
	},

	"collab.exposure": {
		type: "enum",
		values: ["cloudflared", "tailscale", "cpolar", "ngrok"] as const,
		default: "cloudflared",
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Remote Exposure",
			description:
				"Transport used when a share leaves the local network (LAN is always available in the share dialog)",
			options: [
				{
					value: "cloudflared",
					label: "Cloudflare Tunnel",
					description: "Quick tunnel with no account, or a named tunnel when a hostname and token are configured",
				},
				{
					value: "tailscale",
					label: "Tailscale Serve",
					description: "HTTPS link with a real certificate for devices on your tailnet; peers need Tailscale",
				},
				{
					value: "cpolar",
					label: "cpolar",
					description: "China-friendly public HTTPS tunnel without a custom domain (needs free Authtoken)",
				},
				{ value: "ngrok", label: "ngrok", description: "Public URL; free tier needs a one-time authtoken" },
			],
		},
	},

	"collab.cloudflaredHostname": {
		type: "string",
		default: "",
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Cloudflare Hostname",
			description:
				"Hostname routed to a named Cloudflare tunnel, e.g. collab.example.com; empty uses a quick tunnel. Save that tunnel's token with `musepi cloudflared save <token>`.",
		},
	},

	"collab.shareTtlMinutes": {
		type: "number",
		default: 0,
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Share Time Limit (Minutes)",
			description: "Stop a LAN or tunnel share automatically after this many minutes; 0 keeps sharing until stopped",
			options: [
				{ value: "0", label: "No limit", description: "Share until you stop it" },
				{ value: "15", label: "15 minutes" },
				{ value: "30", label: "30 minutes" },
				{ value: "60", label: "1 hour" },
				{ value: "120", label: "2 hours" },
			],
		},
	},

	"share.serverUrl": {
		type: "string",
		default: DEFAULT_SHARE_URL,
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Share Server",
			description:
				"Share viewer/upload base used by /share (encrypted blob upload + viewer; links are <base>/<id>#<key>). Empty by default: this build ships no share server, so set your own or use the gist store",
			inputKind: "url",
			placeholder: "https://share.example.com",
		},
	},

	"share.store": {
		type: "enum",
		values: ["blob", "gist"] as const,
		default: "blob",
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Share Store",
			description: "Where /share uploads the encrypted session blob",
			options: [
				{
					value: "blob",
					label: "Encrypted Blob",
					description: "Upload to the share server (no GitHub account needed; avoids gist API rate limits)",
				},
				{
					value: "gist",
					label: "GitHub Gist",
					description: "Push to a secret gist (needs authenticated gh), falling back to the share server",
				},
			],
		},
	},

	"share.redactSecrets": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Collab",
			label: "Share Secret Redaction",
			description: "Run the secret obfuscator over /share snapshots before upload (uses the secrets.* config)",
		},
	},

	// Plaintext PII in a prompt. The secret obfuscator only knows values that
	// were registered (typed into a secret card, pasted as a key); an ID number
	// or card number a person types in passing is outside it by construction.
	"privacy.redactPii": {
		type: "boolean",
		default: true,
		ui: {
			tab: "interaction",
			group: "Privacy",
			label: "Mask personal data in prompts",
			description:
				"Replace identity-card numbers, bank cards, phone numbers and email addresses in what you send with labelled placeholders before it reaches the model. Values are checked against their own rules (GB 11643 checksum, Luhn), so an ordinary order number is not touched, and code blocks are never scanned.",
		},
	},

	"privacy.redactPiiKinds": {
		type: "array",
		default: ["cn-id", "bank-card", "phone", "email"],
		ui: {
			tab: "interaction",
			group: "Privacy",
			label: "Which personal data to mask",
			description:
				"Which kinds to detect. IP addresses are off by default because a version number looks exactly like an intranet address and version numbers are far more common.",
		},
	},

	// Speech-to-text
	"stt.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech-to-Text",
			description: "Enable speech-to-text input via microphone",
		},
	},

	// Desktop-only: dictate into whichever application has focus, from a
	// global shortcut. Requires the native AudioCapture + typeText bridge in
	// the Electron main process; the TUI ignores both keys.
	"dictation.globalEnabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Global dictation",
			description: "Dictate into the focused application with a global shortcut",
		},
	},

	"dictation.globalShortcut": {
		type: "string",
		default: "CommandOrControl+Alt+Space",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Global dictation shortcut",
			description: "Electron accelerator that starts and stops global dictation",
		},
	},

	"dictation.globalTrigger": {
		type: "enum",
		values: ["toggle", "hold", "doubleTap", "holdOrDoubleTap"] as const,
		default: "toggle",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Global dictation trigger",
			description:
				"How the global shortcut triggers dictation: tap to toggle, hold to talk, double-tap for hands-free, or hold with double-tap lock (hold modes need Windows, macOS, or Linux/X11)",
			options: [
				{ value: "toggle", label: "Press twice to toggle" },
				{ value: "hold", label: "Hold while speaking" },
				{ value: "doubleTap", label: "Double-tap to talk hands-free" },
				{ value: "holdOrDoubleTap", label: "Hold or double-tap to talk hands-free" },
			],
		},
	},

	"stt.language": {
		type: "string",
		// "" (auto-detect) — the shipped tiers are multilingual Whisper
		// checkpoints, and the old "en" default force-decoded Chinese speech
		// into English mush. Consumers treat empty as "omit the hint"
		// (stt-controller: `language || undefined`; GUI trims and passes).
		default: "",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech Language Hint",
			description:
				"BCP-47 hint passed to the speech model (e.g. zh, yue, en, ja). Empty = auto-detect — the shipped models are multilingual and usually need no hint.",
			condition: "sttPluginEnabled",
			placeholder: "自动检测",
			presets: [
				{ value: "", label: "Auto-detect" },
				{ value: "zh", label: "Chinese" },
				{ value: "en", label: "English" },
				{ value: "ja", label: "Japanese" },
			],
		},
	},
	"stt.vadEndMs": {
		type: "number",
		default: 700,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Silence threshold (ms)",
			description: "How long of a pause counts as the end of dictation.",
			condition: "sttPluginEnabled",
		},
	},

	"stt.modelName": {
		type: "enum",
		values: STT_MODEL_VALUES,
		default: DEFAULT_STT_MODEL_KEY,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech Model",
			description:
				"Local on-device speech model. Whisper base/small/large-v3-turbo tiers (transformers.js) are multilingual — Chinese ready (Whisper small is the default); SenseVoiceSmall (sherpa-onnx, INT8) is Chinese-optimized for Mandarin/Cantonese and mixed zh/en speech (auto/zh/en/yue/ja/ko); Parakeet TDT v3 (sherpa-onnx) tops accuracy/speed for English and European languages but does not support Chinese; Qwen3-ASR 0.6B / 1.7B (sherpa-onnx, INT8) offer flagship Chinese, dialect, and 52-language code-switching accuracy (~940 MB / ~2.3 GB). Downloaded on first use.",
			options: STT_MODEL_OPTIONS,
			condition: "sttPluginEnabled",
		},
	},
	"stt.provider": {
		type: "enum",
		values: ["local", "cloud"],
		default: "local",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech Recognition Provider",
			description:
				"Choose on-device local transcription (offline, zero API cost) or an OpenAI-compatible cloud ASR API (higher accuracy for mixed zh/en and technical terms).",
			options: [
				{
					value: "local",
					label: "Local (On-device)",
					description: "Run local SenseVoice / Qwen3-ASR / Whisper / Parakeet models",
				},
				{
					value: "cloud",
					label: "Cloud (OpenAI-compatible)",
					description: "Use OpenAI, Groq, SiliconFlow, or any /audio/transcriptions API",
				},
			],
			condition: "sttPluginEnabled",
		},
	},
	"stt.cloudBaseUrl": {
		type: "string",
		default: "",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Cloud STT Base URL",
			description:
				"OpenAI-compatible API base URL (empty = https://api.openai.com/v1 or OPENAI_BASE_URL; e.g. https://api.groq.com/openai/v1).",
			condition: { key: "stt.provider", equals: "cloud" },
			inputKind: "url",
			placeholder: "https://api.openai.com/v1",
			presets: [
				{ value: "", label: "Default" },
				{ value: "https://api.openai.com/v1", label: "OpenAI" },
				{ value: "https://api.groq.com/openai/v1", label: "Groq" },
			],
		},
	},
	"stt.cloudApiKey": {
		type: "string",
		default: "",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Cloud STT API Key",
			description: "API key for cloud transcription (empty = falls back to OPENAI_API_KEY / GROQ_API_KEY).",
			secret: true,
			condition: { key: "stt.provider", equals: "cloud" },
		},
	},
	"stt.cloudModel": {
		type: "string",
		default: "gpt-4o-mini-transcribe",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Cloud STT Model",
			description:
				"Model ID sent to /audio/transcriptions (e.g. gpt-4o-mini-transcribe, gpt-4o-transcribe, whisper-large-v3-turbo).",
			condition: { key: "stt.provider", equals: "cloud" },
		},
	},
	"stt.cloudPrompt": {
		type: "string",
		default: "",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Cloud STT Vocabulary Hint",
			description:
				"Optional domain terms / hotwords sent as transcription prompt (automatically merged with target terms from Word Replacements).",
			condition: { key: "stt.provider", equals: "cloud" },
		},
	},
	"stt.cloudFallbackLocal": {
		type: "boolean",
		default: true,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Fallback to Local Model on Cloud Error",
			description:
				"Automatically fall back to the selected local model if the cloud transcription API fails or times out.",
			condition: { key: "stt.provider", equals: "cloud" },
		},
	},
	"stt.speakerMode": {
		type: "enum",
		values: ["off", "prefer", "strict"],
		default: "off",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speaker Verification",
			description:
				"Verify the enrolled speaker before transcription. Prefer allows uncertain text as a draft without auto-submit; strict requires confirmed target speech. Off preserves the existing behavior.",
			options: [
				{ value: "off", label: "Off", description: "Do not verify the speaker" },
				{
					value: "prefer",
					label: "Prefer enrolled voice",
					description: "Allow uncertain text as a draft without auto-submit",
				},
				{ value: "strict", label: "Strict", description: "Transcribe only confirmed target speech" },
			],
			condition: "sttPluginEnabled",
		},
	},
	"stt.enhanceAudio": {
		type: "boolean",
		default: false,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech Enhancement",
			description: "Apply local DPDFNet noise suppression before speaker verification and transcription.",
			condition: "sttPluginEnabled",
		},
	},
	"stt.submitTrigger": {
		type: "enum",
		values: STT_SUBMIT_TRIGGER_VALUES,
		default: "never",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech-to-Text Submit Trigger",
			description:
				"Choose when speech dictation automatically submits: Never, Release (2+ words), Release with complete sentence, or When I Say Submit.",
			options: STT_SUBMIT_TRIGGER_OPTIONS,
			condition: "sttPluginEnabled",
		},
	},
	// Dictation output pipeline (desktop steps UI owns these rows; the keys
	// stay in the schema so TUI parity and settings persistence hold).
	"stt.wordReplacements": {
		type: "string",
		default: "",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Word replacements",
			description:
				"One replacement per line, heard text => replacement text (e.g. 扣子聘 => Cordis). Applied to finished dictation after cleanup, before it lands in the editor.",
			condition: "sttPluginEnabled",
		},
	},
	"stt.cleanupFillers": {
		type: "boolean",
		default: true,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Clean up fillers",
			description: "Remove spoken fillers, immediate repeats, and simple self-corrections from finished dictation.",
			condition: "sttPluginEnabled",
		},
	},
	"stt.autoEnhance": {
		type: "boolean",
		default: false,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Auto-enhance dictation",
			description:
				"Rewrite finished dictation with the session model automatically (numbers, code, and very short text skip; failures keep the original). The manual Enhance button still works.",
			condition: "sttPluginEnabled",
		},
	},
	// Dictation history (desktop history section owns these rows).
	"stt.historyEnabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Dictation history",
			description:
				"Keep finished dictations (raw and final text) so they can be searched and reused. Audio is never stored.",
			condition: "sttPluginEnabled",
		},
	},
	"stt.historyRetentionDays": {
		type: "number",
		default: 7,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "History retention (days)",
			description: "Days to keep dictation history entries. 0 keeps them until cleared manually.",
			condition: "sttPluginEnabled",
		},
	},

	// ────────────────────────────────────────────────────────────────────────
	// Context
	// ────────────────────────────────────────────────────────────────────────

	// Context promotion
	"contextPromotion.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "context",
			group: "General",
			label: "Auto-Promote Context",
			description: "Promote to a larger-context model on context overflow instead of compacting",
		},
	},

	// Premium long-context tiers (OpenAI GPT-5.6 bills 2x input / 1.5x output
	// above 272K input tokens). Off keeps the standard-pricing window so
	// compaction fires before a request crosses into premium billing; a model
	// whose own `compaction.modelThresholds` entry needs more room, or whose
	// user override sets the window, still gets it.
	extendedContext: {
		type: "boolean",
		default: false,
		ui: {
			tab: "context",
			group: "General",
			label: "Extended Context",
			description:
				"Use larger context windows where supported; may incur premium pricing. Off keeps default or standard-pricing windows.",
		},
	},

	// Compaction
	"compaction.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "settings.compaction.group.core",
			label: "settings.compaction.autoCompact.title",
			description: "settings.compaction.autoCompact.desc",
		},
	},

	"compaction.thresholdPercent": {
		type: "number",
		default: -1,
		ui: {
			tab: "context",
			group: "settings.compaction.group.core",
			label: "settings.compaction.threshold.title",
			description: "settings.compaction.threshold.desc",
			condition: "compactionNoTokenCap",
			options: [
				{
					value: "default",
					label: "settings.compaction.threshold.option.default",
					description: "settings.compaction.threshold.option.default.desc",
				},
				{ value: "10", label: "10%" },
				{ value: "20", label: "20%" },
				{ value: "30", label: "30%" },
				{ value: "40", label: "40%" },
				{ value: "50", label: "50%" },
				{ value: "60", label: "60%" },
				{ value: "70", label: "70%" },
				{ value: "75", label: "75%" },
				{ value: "80", label: "80%" },
				{ value: "85", label: "85%" },
				{ value: "90", label: "90%" },
				{ value: "95", label: "95%" },
			],
		},
	},
	"compaction.thresholdTokens": {
		type: "number",
		default: -1,
		ui: {
			tab: "context",
			group: "settings.compaction.group.core",
			label: "settings.compaction.tokenLimit.title",
			description: "settings.compaction.tokenLimit.desc",
			options: [
				{
					value: "default",
					label: "settings.compaction.tokenLimit.option.default",
					description: "settings.compaction.tokenLimit.option.default.desc",
				},
				{
					value: "25000",
					label: "settings.compaction.tokenLimit.option.25k",
					description: "settings.compaction.tokenLimit.option.25k.desc",
				},
				{
					value: "50000",
					label: "settings.compaction.tokenLimit.option.50k",
					description: "settings.compaction.tokenLimit.option.50k.desc",
				},
				{
					value: "100000",
					label: "settings.compaction.tokenLimit.option.100k",
					description: "settings.compaction.tokenLimit.option.100k.desc",
				},
				{
					value: "150000",
					label: "settings.compaction.tokenLimit.option.150k",
					description: "settings.compaction.tokenLimit.option.150k.desc",
				},
				{
					value: "190000",
					label: "settings.compaction.tokenLimit.option.190k",
					description: "settings.compaction.tokenLimit.option.190k.desc",
				},
				{
					value: "200000",
					label: "settings.compaction.tokenLimit.option.200k",
					description: "settings.compaction.tokenLimit.option.200k.desc",
				},
				{
					value: "300000",
					label: "settings.compaction.tokenLimit.option.300k",
					description: "settings.compaction.tokenLimit.option.300k.desc",
				},
				{
					value: "500000",
					label: "settings.compaction.tokenLimit.option.500k",
					description: "settings.compaction.tokenLimit.option.500k.desc",
				},
			],
		},
	},

	"compaction.methodOrder": {
		type: "array",
		default: [...DEFAULT_COMPACTION_METHOD_ORDER],
		ui: {
			tab: "context",
			group: "settings.compaction.group.core",
			label: "settings.compaction.methodOrder.title",
			description: "settings.compaction.methodOrder.desc",
			options: COMPACTION_METHOD_CHOICES,
			ordered: true,
		},
	},

	"compaction.midTurnEnabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "settings.compaction.group.core",
			label: "settings.compaction.midTurn.title",
			description: "settings.compaction.midTurn.desc",
		},
	},

	"compaction.asyncEnabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "settings.compaction.group.behavior",
			label: "settings.compaction.backgroundPre.title",
			description: "settings.compaction.backgroundPre.desc",
		},
	},

	"compaction.speculationCacheGuard": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "settings.compaction.group.behavior",
			label: "settings.compaction.speculationCacheGuard.title",
			description: "settings.compaction.speculationCacheGuard.desc",
		},
	},

	"compaction.remoteStreamingV2Enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "settings.compaction.group.behavior",
			label: "settings.compaction.remoteV2.title",
			description: "settings.compaction.remoteV2.desc",
			condition: "compactionRemoteMethod",
		},
	},

	"compaction.handoffSaveToDisk": {
		type: "boolean",
		default: false,
		ui: {
			tab: "context",
			group: "settings.compaction.group.behavior",
			label: "settings.compaction.handoffDocs.title",
			description: "settings.compaction.handoffDocs.desc",
			condition: "compactionHandoffMethod",
		},
	},

	"compaction.supersedeReads": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "settings.compaction.group.behavior",
			label: "settings.compaction.supersedeReads.title",
			description: "settings.compaction.supersedeReads.desc",
		},
	},

	"compaction.dropUseless": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "settings.compaction.group.behavior",
			label: "settings.compaction.dropUseless.title",
			description: "settings.compaction.dropUseless.desc",
		},
	},

	"compaction.modelThresholdsEnabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "settings.compaction.group.limits",
			label: "settings.compaction.perModelEnabled.title",
			description: "settings.compaction.perModelEnabled.desc",
		},
	},

	"compaction.modelThresholds": {
		type: "record",
		default: {} as Record<string, number | string | null>,
		ui: {
			tab: "context",
			group: "settings.compaction.group.limits",
			label: "settings.compaction.perModel.title",
			description: "settings.compaction.perModel.desc",
			condition: "compactionModelOverrides",
		},
	},

	"compaction.experimentalContextManagement": {
		type: "boolean",
		default: false,
		ui: {
			tab: "context",
			group: "settings.context.group.experimental",
			label: "settings.compaction.notesBacked.title",
			description: "settings.compaction.notesBacked.desc",
		},
	},

	// No default: an unset reserve tells the compaction layer the user never
	// chose one, so small-window recovery may swap in the proportional reserve
	// (see resolveBudgetReserveTokens). A materialized 16384 here would make
	// every session look explicitly configured.
	"compaction.reserveTokens": { type: "number", default: undefined },

	"compaction.keepRecentTokens": { type: "number", default: 20000 },

	"compaction.autoContinue": { type: "boolean", default: true },

	"compaction.remoteEndpoint": { type: "string", default: undefined },

	"compaction.v2RetainedMessageBudget": { type: "number", default: 64000 },

	// Idle compaction
	"compaction.idleEnabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "context",
			group: "settings.compaction.group.limits",
			label: "settings.compaction.idle.title",
			description: "settings.compaction.idle.desc",
		},
	},

	"compaction.idleThresholdTokens": {
		type: "number",
		default: 200000,
		ui: {
			tab: "context",
			group: "settings.compaction.group.limits",
			label: "settings.compaction.idleThreshold.title",
			description: "settings.compaction.idleThreshold.desc",
			condition: "compactionIdleEnabled",
			options: [
				{ value: "100000", label: "settings.compaction.idleThreshold.option.100k" },
				{ value: "200000", label: "settings.compaction.idleThreshold.option.200k" },
				{ value: "300000", label: "settings.compaction.idleThreshold.option.300k" },
				{ value: "400000", label: "settings.compaction.idleThreshold.option.400k" },
				{ value: "500000", label: "settings.compaction.idleThreshold.option.500k" },
				{ value: "600000", label: "settings.compaction.idleThreshold.option.600k" },
				{ value: "700000", label: "settings.compaction.idleThreshold.option.700k" },
				{ value: "800000", label: "settings.compaction.idleThreshold.option.800k" },
				{ value: "900000", label: "settings.compaction.idleThreshold.option.900k" },
			],
		},
	},

	"compaction.idleTimeoutSeconds": {
		type: "number",
		default: 300,
		ui: {
			tab: "context",
			group: "settings.compaction.group.limits",
			label: "settings.compaction.idleDelay.title",
			description: "settings.compaction.idleDelay.desc",
			condition: "compactionIdleEnabled",
			options: [
				{ value: "60", label: "settings.compaction.idleDelay.option.1m" },
				{ value: "120", label: "settings.compaction.idleDelay.option.2m" },
				{ value: "300", label: "settings.compaction.idleDelay.option.5m" },
				{ value: "600", label: "settings.compaction.idleDelay.option.10m" },
				{ value: "1800", label: "settings.compaction.idleDelay.option.30m" },
				{ value: "3600", label: "settings.compaction.idleDelay.option.1h" },
			],
		},
	},

	// Experimental: snapcompact inline imaging (transient, per-request; never persisted)
	"snapcompact.systemPrompt": {
		type: "enum",
		values: ["none", "agents-md", "all"] as const,
		default: "none",
		ui: {
			tab: "context",
			group: "settings.context.group.experimental",
			label: "Snapcompact System Prompt",
			description:
				"Experimental: render selected system prompt text as dense PNG image(s) and attach to the first user message (vision models only). Saves tokens; loses prompt caching for imaged text.",
			options: [
				{ value: "none", label: "None", description: "Keep the system prompt as text." },
				{
					value: "agents-md",
					label: "AGENTS.md",
					description: "Only move loaded context-file instructions to images, when that saves tokens.",
				},
				{
					value: "all",
					label: "All",
					description: "Move the full system prompt to images, when that saves tokens.",
				},
			],
		},
	},

	"snapcompact.toolResults": {
		type: "boolean",
		default: false,
		ui: {
			tab: "context",
			group: "settings.context.group.experimental",
			label: "Snapcompact Tool Results",
			description:
				"Experimental: render large historical tool results as dense PNG image(s) instead of text (vision models only). Saves tokens on accumulated read/search output.",
		},
	},

	"tools.format": {
		type: "enum",
		values: [
			"auto",
			"native",
			"glm",
			"hermes",
			"kimi",
			"xml",
			"anthropic",
			"deepseek",
			"harmony",
			"qwen3",
			"gemini",
			"gemma",
			"minimax",
		] as const,
		default: "auto",
		ui: {
			tab: "context",
			group: "settings.context.group.experimental",
			label: "Tool Calling Mode",
			description:
				"Controls how tools are exposed to the model. Auto uses provider-native tool calls unless the selected model is marked as not supporting them, then falls back to the GLM owned dialect. Native forces provider-native tools; the other values force the named owned dialect. Applies on session start.",
			options: [
				{
					value: "auto",
					label: "Auto",
					description: "Use native tool calls unless the model is known not to support them.",
				},
				{ value: "native", label: "Native", description: "Use provider-native tool calls." },
				{ value: "glm", label: "GLM", description: "Use GLM-style in-band tool calls." },
				{ value: "hermes", label: "Hermes", description: "Use Hermes-style in-band tool calls." },
				{ value: "kimi", label: "Kimi", description: "Use Kimi-style in-band tool calls." },
				{ value: "xml", label: "XML", description: "Use generic XML in-band tool calls." },
				{ value: "anthropic", label: "Anthropic", description: "Use Anthropic-style in-band tool calls." },
				{ value: "deepseek", label: "DeepSeek", description: "Use DeepSeek-style in-band tool calls." },
				{ value: "harmony", label: "Harmony", description: "Use Harmony-style in-band tool calls." },
				{ value: "qwen3", label: "Qwen3", description: "Use the Qwen3 owned dialect." },
				{ value: "gemini", label: "Gemini", description: "Use the Gemini owned dialect." },
				{ value: "gemma", label: "Gemma", description: "Use the Gemma owned dialect." },
				{ value: "minimax", label: "MiniMax", description: "Use the MiniMax owned dialect." },
			],
		},
	},

	"snapcompact.shape": {
		type: "enum",
		values: ["auto", ...SHAPE_VARIANT_NAMES] as const,
		default: "auto",
		ui: {
			tab: "context",
			group: "settings.context.group.experimental",
			label: "Snapcompact Shape",
			description:
				"Frame shape snapcompact prints text with (compaction archive and inline imaging). Auto picks a shape tuned for the current model.",
			options: [
				{
					value: "auto",
					label: "Auto",
					description: "Picks a shape tuned for the current model, falling back to its provider family.",
				},
				{
					value: "8x8r-bw",
					label: "8x8 repeated, black",
					description:
						"unscii square cell, black ink, every line printed twice with the copy on a pale highlight band.",
				},
				{
					value: "8x8r-sent",
					label: "8x8 repeated, sentence hues",
					description: "Repeated grid with ink cycling six hues at sentence boundaries.",
				},
				{
					value: "8x8u-bw",
					label: "8x8, black",
					description: "Plain unscii square cell, single-printed lines, black ink.",
				},
				{
					value: "8x8u-sent",
					label: "8x8, sentence hues",
					description: "Plain unscii square cell with sentence-hue ink.",
				},
				{
					value: "6x6u-bw",
					label: "6x6 dense, black",
					description: "unscii squeezed to 6x6 — densest readable cell, fewest frames — in black ink.",
				},
				{
					value: "6x6u-sent",
					label: "6x6 dense, sentence hues",
					description: "Densest cell with sentence-hue ink.",
				},
				{
					value: "5x8-bw",
					label: "5x8 legacy, black",
					description: "Original X.org 5x8 glyphs on the 2576px frame, black ink.",
				},
				{
					value: "5x8-sent",
					label: "5x8 legacy, sentence hues",
					description: "The original snapcompact shape (pre-shape-table sessions rendered this).",
				},
				{
					value: "6x12-dim",
					label: "6x12, dimmed stopwords",
					description: "X.org 6x12 glyphs, black ink, function words dimmed gray.",
				},
				{
					value: "8x13-bw",
					label: "8x13, black",
					description: "X.org 8x13 glyphs, black ink.",
				},
				{
					value: "8on16-bw",
					label: "8x13 on 16px pitch, black",
					description: "8x13 glyphs on an 8x16 cell (extra leading), black ink.",
				},
				{
					value: "8on22-bw",
					label: "8x13 on 22px pitch (leading), black",
					description:
						"8x13 glyphs on an 8x22 cell — extra line spacing so rows don't crowd. Default for OpenAI/Google.",
				},
				{
					value: "11on16-bw",
					label: "8x13 on 11px advance (tracking), black",
					description:
						"8x13 glyphs on an 11x16 cell — extra letter spacing so characters don't merge. Default for Anthropic.",
				},
				{
					value: "silver16-bw",
					label: "Silver 16, CJK",
					description: "Embedded Silver TrueType font on a 16px grid for CJK and other non-Latin text.",
				},
				{
					value: "doc-8on16-bw",
					label: "Doc 8on16, black",
					description: "Two word-wrapped newspaper columns of 8x13 glyphs on a 16px pitch, black ink.",
				},
				{
					value: "doc-8on16-sent",
					label: "Doc 8on16, sentence hues",
					description: "Two-column doc layout with sentence-hue ink.",
				},
				{
					value: "doc-8on16-sent-dim",
					label: "Doc 8on16, sentence hues + dimmed stopwords",
					description: "Two-column doc layout, sentence-hue ink, function words dimmed gray.",
				},
			],
		},
	},

	// Branch summaries
	"branchSummary.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "context",
			group: "General",
			label: "Branch Summaries",
			description: "Prompt to summarize when leaving a branch",
		},
	},

	"branchSummary.reserveTokens": { type: "number", default: 16384 },

	// Memories
	// Legacy local-memory enable flag kept only for back-compat migration.
	// Hidden from UI — users should use `memory.backend` instead.
	"memories.enabled": {
		type: "boolean",
		default: false,
	},

	"memories.maxRolloutsPerStartup": { type: "number", default: 64 },

	"memories.maxRolloutAgeDays": { type: "number", default: 30 },

	"memories.minRolloutIdleHours": { type: "number", default: 12 },

	"memories.threadScanLimit": { type: "number", default: 300 },

	"memories.maxRawMemoriesForGlobal": { type: "number", default: 200 },

	"memories.stage1Concurrency": { type: "number", default: 8 },

	"memories.stage1LeaseSeconds": { type: "number", default: 120 },

	"memories.stage1RetryDelaySeconds": { type: "number", default: 120 },

	"memories.phase2LeaseSeconds": { type: "number", default: 180 },

	"memories.phase2RetryDelaySeconds": { type: "number", default: 180 },

	"memories.phase2HeartbeatSeconds": { type: "number", default: 30 },

	"memories.rolloutPayloadPercent": { type: "number", default: 0.7 },

	"memories.phase1InputTokenLimit": { type: "number", default: 4000 },

	"memories.fallbackTokenLimit": { type: "number", default: 16000 },

	"memories.summaryInjectionTokenLimit": { type: "number", default: 5000 },

	// Memory backend selector — picks between the MuseMem rollout-summary pipeline,
	// Mnemopi local SQLite, Hindsight remote memory, or off. The legacy
	// `memories.enabled` flag is migration input only; `memory.backend: "local"`
	// migrates to `musemem`; see config/settings.ts.
	"memory.backend": {
		type: "enum",
		values: ["off", "musemem", "hindsight", "mnemopi", "sharpshooter"] as const,
		// On by default: memory is what makes the agent's second conversation better
		// than its first, and a feature nobody turns on is a feature nobody has. The
		// local file store costs no network, no credentials, and nothing at startup
		// (its maintenance runs unawaited), so the default is the quiet option rather
		// than a commitment to a service.
		default: "musemem",
		ui: {
			tab: "memory",
			group: "settings.memory.group.backend",
			label: "Memory Backend",
			description:
				"Off, MuseMem summaries, Mnemopi SQLite, Hindsight remote memory, or Sharpshooter. Bot and room sessions always use MuseMem — their identity memory is the file store regardless of this setting.",
			options: [
				{ value: "off", label: "Off", description: "No memory subsystem runs" },
				{
					value: "musemem",
					label: "MuseMem (recommended)",
					description: "Recommended: project summaries plus optional cross-project lessons, on this machine",
				},
				{ value: "hindsight", label: "Hindsight", description: "Vectorize Hindsight remote memory service" },
				{
					value: "mnemopi",
					label: "Mnemopi",
					description: "Local SQLite recall/retain backend with optional embeddings",
				},
				{
					value: "sharpshooter",
					label: "Sharpshooter",
					description:
						"Friction-gated project decision files (architecture/product/style), consolidated in the background",
				},
			],
		},
	},

	// Idle consolidation: after a quiet spell, ask the active backend to fold its
	// aged working memory into durable summaries. Off by default; the backend's own
	// cutoff decides what is eligible, so a run with nothing old enough is a no-op.
	"memory.idleEnqueueEnabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "memory",
			group: "settings.memory.group.maintenance",
			label: "settings.memory.idleEnqueue.title",
			description: "settings.memory.idleEnqueue.desc",
		},
	},

	"memory.idleEnqueueMinutes": {
		type: "number",
		default: 60,
		ui: {
			tab: "memory",
			group: "settings.memory.group.maintenance",
			label: "settings.memory.idleEnqueueMinutes.title",
			description: "settings.memory.idleEnqueueMinutes.desc",
			condition: "memoryIdleEnqueueEnabled",
			options: [
				{ value: "15", label: "settings.memory.idleEnqueueMinutes.option.15m" },
				{ value: "30", label: "settings.memory.idleEnqueueMinutes.option.30m" },
				{ value: "60", label: "settings.memory.idleEnqueueMinutes.option.1h" },
				{ value: "180", label: "settings.memory.idleEnqueueMinutes.option.3h" },
				{ value: "720", label: "settings.memory.idleEnqueueMinutes.option.12h" },
				{ value: "1440", label: "settings.memory.idleEnqueueMinutes.option.24h" },
			],
		},
	},

	// Auto-Learn (experimental): post-stop nudge to capture lessons to memory
	// and mint/enhance isolated managed skills under ~/.musepi/agent/managed-skills.
	// Master flag is default-off → zero footprint; sub-flags gate behaviour.
	"autolearn.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "memory",
			group: "Auto-Learn",
			label: "Auto-Learn",
			description:
				"Let the agent save what it learns to memory, and nudge it to capture lessons after a turn. The bot lane turns this on already; a workbench session now starts with it too.",
		},
	},
	"autolearn.autoContinue": {
		type: "boolean",
		default: false,
		ui: {
			tab: "memory",
			group: "Auto-Learn",
			label: "Auto-run capture at stop",
			description:
				"When on, auto-run one private capture turn at stop (uses extra tokens). When off, only standing auto-learn guidance remains.",
			condition: "autolearnActive",
		},
	},
	// Config-file-only knob (numbers without `options` are hidden from the UI).
	"autolearn.minToolCalls": { type: "number", default: 5 },

	"sharpshooter.model": { type: "string", default: undefined },
	"sharpshooter.minPromptLength": { type: "number", default: 16 },
	"sharpshooter.intervalMinutes": { type: "number", default: 5 },
	"sharpshooter.injectionTokenLimit": { type: "number", default: 15000 },

	// TTSR
	"ttsr.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "Rules (TTSR)",
			label: "TTSR",
			description: "Interrupt the agent mid-stream when output matches rule patterns (Time-Traveling Stream Rules)",
		},
	},

	"ttsr.contextMode": {
		type: "enum",
		values: ["discard", "keep"] as const,
		default: "discard",
		ui: {
			options: [
				{ value: "discard", label: "Discard" },
				{ value: "keep", label: "Keep" },
			],
			tab: "context",
			group: "Rules (TTSR)",
			label: "TTSR Context Mode",
			description: "What to do with partial output when TTSR triggers",
		},
	},

	"ttsr.interruptMode": {
		type: "enum",
		values: ["never", "prose-only", "tool-only", "always"] as const,
		default: "always",
		ui: {
			tab: "context",
			group: "Rules (TTSR)",
			label: "TTSR Interrupt Mode",
			description: "When to interrupt mid-stream vs inject warning after completion",
			options: [
				{ value: "always", label: "Always", description: "Interrupt on prose and tool streams" },
				{ value: "prose-only", label: "Prose only", description: "Interrupt only on reply/thinking matches" },
				{ value: "tool-only", label: "Tool only", description: "Interrupt only on tool-call argument matches" },
				{ value: "never", label: "Never", description: "Never interrupt; inject warning after completion" },
			],
		},
	},

	"ttsr.repeatMode": {
		type: "enum",
		values: ["once", "after-gap"] as const,
		default: "once",
		ui: {
			options: [
				{ value: "once", label: "Once" },
				{ value: "after-gap", label: "After a gap" },
			],
			tab: "context",
			group: "Rules (TTSR)",
			label: "TTSR Repeat Mode",
			description: "How rules can repeat: once per session or after a message gap",
		},
	},

	"ttsr.repeatGap": {
		type: "number",
		default: 10,
		ui: {
			tab: "context",
			group: "Rules (TTSR)",
			label: "TTSR Repeat Gap",
			description: "Messages before a rule can trigger again",
			options: [
				{ value: "5", label: "5 messages" },
				{ value: "10", label: "10 messages" },
				{ value: "15", label: "15 messages" },
				{ value: "20", label: "20 messages" },
				{ value: "30", label: "30 messages" },
			],
		},
	},

	"ttsr.builtinRules": {
		type: "boolean",
		default: true,
		ui: {
			tab: "context",
			group: "Rules (TTSR)",
			label: "Built-in Rules",
			description: "Load the default rules shipped with the agent (override individually with ttsr.disabledRules)",
		},
	},

	"ttsr.disabledRules": {
		type: "array",
		default: [] as string[],
		ui: {
			tab: "context",
			group: "Rules (TTSR)",
			label: "Disabled Rules",
			description: "Rule names to ignore entirely (applies to bundled defaults and your own rules)",
		},
	},

	// ────────────────────────────────────────────────────────────────────────
	// Editing
	// ────────────────────────────────────────────────────────────────────────

	// Edit tool
	"edit.mode": {
		type: "enum",
		values: EDIT_MODES,
		default: "hashline",
		ui: {
			options: [
				{ value: "apply_patch", label: "Apply patch" },
				{ value: "hashline", label: "Hashline" },
				{ value: "patch", label: "Patch" },
				{ value: "replace", label: "Replace" },
			],
			tab: "files",
			group: "Editing",
			label: "Edit Mode",
			description: "Select the edit tool variant (replace, patch, hashline, or apply_patch)",
		},
	},

	"edit.fuzzyMatch": {
		type: "boolean",
		default: true,
		ui: {
			tab: "files",
			group: "Editing",
			label: "Fuzzy Match",
			description: "Accept high-confidence fuzzy matches for whitespace differences",
		},
	},

	"edit.fuzzyThreshold": {
		type: "number",
		default: 0.95,
		ui: {
			tab: "files",
			group: "Editing",
			label: "Fuzzy Match Threshold",
			description: "Similarity threshold (0-1) for accepting fuzzy matches",
			options: [
				{ value: "0.85", label: "0.85", description: "Lenient" },
				{ value: "0.90", label: "0.90", description: "Moderate" },
				{ value: "0.95", label: "0.95", description: "Default" },
				{ value: "0.98", label: "0.98", description: "Strict" },
			],
		},
	},

	"edit.streamingAbort": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "Editing",
			label: "Abort on Failed Preview",
			description: "Abort streaming edit tool calls when patch preview fails",
		},
	},

	"edit.blockAutoGenerated": {
		type: "boolean",
		default: true,
		ui: {
			tab: "files",
			group: "Editing",
			label: "Block Auto-Generated Files",
			description: "Prevent editing of files that appear to be auto-generated (protoc, sqlc, swagger, etc.)",
		},
	},

	"edit.enforceSeenLines": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "Editing",
			label: "Enforce Seen-Line Guard",
			description: "Reject edits anchored on lines a prior read/search never displayed in full",
		},
	},
	"edit.blackbox.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "Editing",
			label: "Record Parse Regressions",
			description: "Append full before/after source when an edit introduces an AST parse failure",
		},
	},
	"edit.autoRepair.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "Editing",
			label: "Auto-Repair Syntax Errors",
			description:
				"Automatically fix syntax errors introduced by edits using AST-based localization and a small model",
		},
	},

	readLineNumbers: {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "Reading",
			label: "Line Numbers",
			description: "Prepend line numbers to read tool output by default",
		},
	},

	"read.defaultLimit": {
		type: "number",
		default: 300,
		ui: {
			tab: "files",
			group: "Reading",
			label: "Default Read Limit",
			description: "Default number of lines returned when agent calls read without a limit",
			options: [
				{ value: "200", label: "200 lines" },
				{ value: "300", label: "300 lines" },
				{ value: "500", label: "500 lines" },
				{ value: "1000", label: "1000 lines" },
				{ value: "5000", label: "5000 lines" },
			],
		},
	},

	"read.renderMarkdown": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "Reading",
			label: "Markdown Previews",
			description: "Render Markdown read results as formatted terminal Markdown previews instead of raw source",
		},
	},

	"read.summarize.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "files",
			group: "Read Summaries",
			label: "Read Summaries",
			description: "Return structural code summaries when read is called without an explicit selector",
		},
	},

	"read.summarize.prose": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "Read Summaries",
			label: "Prose Summaries",
			condition: "summarizeActive",
			description: "Return structural summaries for Markdown and plain text reads",
		},
	},

	"read.summarize.minBodyLines": {
		type: "number",
		default: 4,
		ui: {
			tab: "files",
			group: "Read Summaries",
			label: "Read Summary Body Lines",
			condition: "summarizeActive",
			description: "Minimum multiline body or literal length before read summaries collapse it",
		},
	},

	"read.summarize.minCommentLines": {
		type: "number",
		default: 6,
		ui: {
			tab: "files",
			group: "Read Summaries",
			label: "Read Summary Comment Lines",
			condition: "summarizeActive",
			description: "Minimum multiline block comment length before read summaries collapse it",
		},
	},

	"read.summarize.minTotalLines": {
		type: "number",
		default: 100,
		ui: {
			tab: "files",
			group: "Read Summaries",
			label: "Read Summary Minimum File Length",
			condition: "summarizeActive",
			description: "Files with fewer total lines are read verbatim instead of structurally summarized",
		},
	},

	"read.summarize.unfoldUntil": {
		type: "number",
		default: 50,
		ui: {
			tab: "files",
			group: "Read Summaries",
			label: "Read Summary Unfold Target",
			description:
				"BFS-unfold elidable spans until the summary is at least this many visible lines. 0 keeps only the outermost elisions.",
			condition: "summarizeActive",
		},
	},

	"read.summarize.unfoldLimit": {
		type: "number",
		default: 100,
		ui: {
			tab: "files",
			group: "Read Summaries",
			label: "Read Summary Unfold Ceiling",
			description:
				"Hard ceiling on summary size while BFS-unfolding. An unfold whose revealed lines would exceed this is skipped (that span stays folded) and unfolding continues with the remaining spans.",
			condition: "summarizeActive",
		},
	},

	"read.toolResultPreview": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "Reading",
			label: "Inline Read Previews",
			description: "Render read tool results inline in the transcript instead of summary rows",
		},
	},

	// LSP
	"lsp.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "files",
			group: "LSP",
			label: "LSP",
			description: "Enable the lsp tool for code intelligence (definitions, references, diagnostics, rename)",
		},
	},

	"lsp.lazy": {
		type: "boolean",
		default: true,
		ui: {
			tab: "files",
			group: "LSP",
			label: "Lazy LSP Startup",
			description:
				"Start language servers on first use (lsp tool or editing a matching file type) instead of at session startup",
			condition: "lspActive",
		},
	},

	"lsp.shared": {
		type: "boolean",
		default: true,
		ui: {
			tab: "files",
			group: "LSP",
			label: "Shared Language Servers",
			description:
				"Share one language server per project across musepi instances via the daemon broker (falls back to private servers when unavailable)",
			condition: "lspActive",
		},
	},

	"lsp.formatOnWrite": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "LSP",
			label: "Format on Write",
			condition: "lspActive",
			description: "Automatically format code files using LSP after writing",
		},
	},

	"lsp.diagnosticsOnWrite": {
		type: "boolean",
		default: true,
		ui: {
			tab: "files",
			group: "LSP",
			label: "Diagnostics on Write",
			condition: "lspActive",
			description: "Return LSP diagnostics after writing code files",
		},
	},

	"lsp.diagnosticsOnEdit": {
		type: "boolean",
		default: false,
		ui: {
			tab: "files",
			group: "LSP",
			label: "Diagnostics on Edit",
			condition: "lspActive",
			description: "Return LSP diagnostics after editing code files",
		},
	},

	"lsp.diagnosticsDeduplicate": {
		type: "boolean",
		default: true,
		ui: {
			tab: "files",
			group: "LSP",
			label: "Deduplicate Diagnostics",
			condition: "lspActive",
			description: "Suppress post-edit LSP diagnostics already shown for a file; only surface new or changed ones",
		},
	},

	"bash.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "shell",
			group: "Bash",
			label: "Bash",
			description: "Enable the bash tool for shell command execution",
		},
	},

	"bash.autoBackground.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "shell",
			group: "Bash",
			label: "Bash Auto-Background",
			description: "Automatically background long-running bash commands and deliver the result later",
		},
	},
	"bash.patterns": {
		type: "array",
		default: [],
		ui: {
			tab: "shell",
			group: "Bash",
			label: "Bash Approval Patterns",
			description:
				"Ordered bash command approval rules. Each item has match and approval fields; only '*' wildcards are supported.",
			item: "record",
		},
	},

	// Bash interceptor
	"bashInterceptor.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "shell",
			group: "Bash",
			label: "Bash Interceptor",
			description: "Block shell commands that have dedicated tools",
		},
	},
	"bashInterceptor.patterns": { type: "array", default: DEFAULT_BASH_INTERCEPTOR_RULES },

	"bash.direnv": {
		type: "enum",
		values: ["auto", "off"] as const,
		default: "auto",
		ui: {
			options: [
				{ value: "auto", label: "Auto" },
				{ value: "off", label: "Off" },
			],
			tab: "shell",
			group: "Bash",
			label: "direnv Auto-Load",
			description:
				"Auto-load a repo's direnv/devenv `.envrc` into the bash session so devenv tools and env vars are present without manual `direnv exec`. Honors direnv's allow list: an `.envrc` you haven't `direnv allow`ed is never executed",
		},
	},
	"bash.direnvLoadTimeoutMs": {
		type: "number",
		default: 30_000,
		ui: {
			tab: "shell",
			group: "Bash",
			label: "direnv Load Timeout (ms)",
			description:
				"Max wait for the first `direnv export` (a cold devenv shell can be slow); on timeout the session runs without the direnv env",
		},
	},
	// Shell output minimizer
	"shellMinimizer.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "shell",
			group: "Bash",
			label: "Shell Minimizer",
			description: "Compress verbose shell output (git, npm, cargo, etc.) before returning it to the agent",
		},
	},
	"shellMinimizer.settingsPath": {
		type: "string",
		default: undefined,
		ui: {
			tab: "shell",
			group: "Bash Advanced",
			label: "Custom Minimizer TOML",
			description: "Optional TOML file with user-defined minimizer filters and overrides",
			inputKind: "file",
			placeholder: "~/.musepi/minimizer.toml",
		},
	},
	"shellMinimizer.only": {
		type: "array",
		default: EMPTY_STRING_ARRAY,
		ui: {
			tab: "shell",
			group: "Bash Advanced",
			label: "Minimized Commands Only",
			description: "Comma-separated command allowlist; empty enables every built-in filter",
		},
	},
	"shellMinimizer.except": {
		type: "array",
		default: EMPTY_STRING_ARRAY,
		ui: {
			tab: "shell",
			group: "Bash Advanced",
			label: "Excluded Minimized Commands",
			description: "Comma-separated commands that always return unminimized output",
		},
	},
	"shellMinimizer.maxCaptureBytes": {
		type: "number",
		default: 4 * 1024 * 1024,
		ui: {
			tab: "shell",
			group: "Bash Advanced",
			label: "Maximum Capture Bytes",
			description: "Outputs larger than this limit bypass the minimizer unchanged",
		},
	},
	"shellMinimizer.sourceOutlineLevel": {
		type: "enum",
		values: ["default", "aggressive"] as const,
		default: "default",
		ui: {
			options: [
				{ value: "default", label: "Default" },
				{ value: "aggressive", label: "Aggressive" },
			],
			tab: "shell",
			group: "Bash",
			label: "Shell Minimizer Source Outline",
			description: "Source outline mode for cat/read of source files: default or aggressive",
		},
	},
	"shellMinimizer.legacyFilters": {
		type: "boolean",
		default: undefined,
		ui: {
			tab: "shell",
			group: "Bash Advanced",
			label: "Use Legacy Minimizer Filters",
			description: "Fall back to the conservative legacy routing and filter behavior",
		},
	},

	// Eval (per-backend toggles; add more as new backends ship, e.g. eval.ts)
	"eval.py": {
		type: "boolean",
		default: true,
		ui: {
			tab: "shell",
			group: "Eval & Runtimes",
			label: "Python Eval Backend",
			description: "Allow the eval tool to dispatch Python cells to the IPython kernel",
		},
	},

	"eval.js": {
		type: "boolean",
		default: true,
		ui: {
			tab: "shell",
			group: "Eval & Runtimes",
			label: "JavaScript Eval Backend",
			description: "Allow the eval tool to dispatch JavaScript cells to the in-process runtime",
		},
	},

	"eval.rb": {
		type: "boolean",
		default: false,
		ui: {
			tab: "shell",
			group: "Eval & Runtimes",
			label: "Ruby Eval Backend",
			description: "Allow the eval tool to dispatch Ruby cells to the persistent Ruby kernel",
		},
	},

	"eval.jl": {
		type: "boolean",
		default: false,
		ui: {
			tab: "shell",
			group: "Eval & Runtimes",
			label: "Julia Eval Backend",
			description: "Allow the eval tool to dispatch Julia cells to the persistent Julia kernel",
		},
	},

	// Runtime knobs (consumed by eval backends and the /python slash command)
	"python.kernelMode": {
		type: "enum",
		values: ["session", "per-call"] as const,
		default: "session",
		ui: {
			options: [
				{ value: "session", label: "Session" },
				{ value: "per-call", label: "Per call" },
			],
			tab: "shell",
			group: "Eval & Runtimes",
			label: "Python Kernel Mode",
			description: "Keep the IPython kernel alive across eval calls or start fresh each time",
		},
	},
	"python.interpreter": {
		type: "string",
		default: "",
		ui: {
			tab: "shell",
			group: "Eval & Runtimes",
			label: "Python Interpreter",
			description:
				"Optional path to an exact Python executable. When set, automatic Python runtime discovery is skipped.",
			inputKind: "executable",
			placeholder: "自动探测 python",
		},
	},
	"ruby.interpreter": {
		type: "string",
		default: "",
		ui: {
			tab: "shell",
			group: "Eval & Runtimes",
			label: "Ruby Interpreter",
			description:
				"Optional path to an exact Ruby executable. When set, automatic Ruby runtime discovery is skipped.",
			inputKind: "executable",
			placeholder: "自动探测 ruby",
		},
	},
	"julia.interpreter": {
		type: "string",
		default: "",
		ui: {
			tab: "shell",
			group: "Eval & Runtimes",
			label: "Julia Interpreter",
			description:
				"Optional path to an exact Julia executable. When set, automatic Julia runtime discovery is skipped.",
			inputKind: "executable",
			placeholder: "自动探测 julia",
		},
	},

	// ────────────────────────────────────────────────────────────────────────
	// Tools
	// ────────────────────────────────────────────────────────────────────────

	// Tool approval policies
	"tools.approval": {
		type: "record",
		default: {},
		ui: {
			tab: "interaction",
			group: "Approvals",
			label: "Tool Approval Policies",
			description:
				"Per-tool approval policies. Set to 'allow' to auto-approve, 'prompt' to require confirmation, or 'deny' to block. Overrides are honored in every approval mode.",
		},
	},

	// Default tool approval mode (interaction tab, but governs the tool wrapper).
	//   "always-ask" — auto-approves read-tier tools only; prompts for write/exec.
	//   "write"      — auto-approves read and write-tier tools; prompts for exec.
	//   "review"     — like "write", but an exec call the model can grade is
	//                  decided by the approval model instead of interrupting;
	//                  anything it cannot grade still opens the card.
	//   "yolo"       — auto-approves every tier.
	"tools.approvalMode": {
		type: "enum",
		values: ["always-ask", "write", "review", "yolo"] as const,
		default: "yolo",
		ui: {
			tab: "interaction",
			group: "Approvals",
			label: "Tool Approval",
			description:
				"Default approval behavior for tool calls. 'Always ask' auto-approves read-only tools only. 'Write' auto-approves read and workspace-write tools. 'Review' lets the approval model decide exec calls it can grade, and asks you about the rest. 'Yolo' auto-approves all tiers; user policy may still prompt or block.",
			options: [
				{
					value: "always-ask",
					label: "Always ask",
					description: "Auto-approve read-only tools; require confirmation for write and exec tools.",
				},
				{
					value: "write",
					label: "Write",
					description:
						"Auto-approve read-only and write tools; require confirmation for exec tools such as bash, eval, browser, and task.",
				},
				{
					value: "review",
					label: "Review for me",
					description:
						"Auto-approve read and write tools. For exec tools, the approval model grades the action first: low and medium risk run without asking, and anything it cannot grade or that needs your authorization still opens the card.",
				},
				{
					value: "yolo",
					label: "Yolo",
					description:
						"Auto-approve read, write, and exec tools. User policy can still require confirmation or block calls.",
				},
			],
		},
	},

	// Independent sandbox knob (DSH-style): overrides the confinement mode the
	// approval level derives. "auto" keeps the approval-derived mode.
	"tools.sandboxMode": {
		type: "enum",
		values: ["auto", "read-only", "workspace-write", "danger-full-access"] as const,
		default: "auto",
		ui: {
			tab: "interaction",
			group: "Approvals",
			label: "Sandbox Mode",
			description:
				"Process confinement independent of approval level. 'Auto' derives it from the approval level (review confines to workspace-write; other levels run unconfined). 'Read-only' confines processes read-only and refuses file-tool writes everywhere. 'Workspace-write' confines writes to the workspace. 'Danger-full-access' disables confinement.",
			options: [
				{
					value: "auto",
					label: "Auto (from approval)",
					description: "Derive confinement from the approval level.",
				},
				{
					value: "read-only",
					label: "Read only",
					description: "Processes cannot write anywhere; file tools refuse all writes.",
				},
				{
					value: "workspace-write",
					label: "Workspace write",
					description: "Processes may write only inside the workspace (and private temp).",
				},
				{
					value: "danger-full-access",
					label: "Full access",
					description: "No process confinement.",
				},
			],
		},
	},

	// The model that grades an exec call in "review" mode. Empty keeps the
	// session's own model — a workspace that never configured one still gets
	// automatic review through the provider stack it already runs on.
	"approval.model": {
		type: "string",
		default: "",
		ui: {
			tab: "interaction",
			group: "Approvals",
			label: "Approval model",
			description:
				"The model that reviews exec calls under 'Review for me'. Name a model or a model role ('@smol'); leave it empty to review with the session's own model, or set 'none' to always ask. The review is one read-only call: it grades risk and your authorization, and the host decides.",
			placeholder: "留空使用当前会话模型",
			presets: [
				{ value: "", label: "Session model" },
				{ value: "@smol", label: "@smol" },
				{ value: "none", label: "Always ask" },
			],
		},
	},

	// How long an automatic review may take before the card opens instead.
	"approval.timeoutSeconds": {
		type: "number",
		default: 30,
		ui: {
			tab: "interaction",
			group: "Approvals",
			label: "Approval review timeout",
			description:
				"Seconds an automatic review may take before the request goes to you instead. A review that runs out of time is not a verdict on the action.",
			options: [
				{ value: "10", label: "10 seconds" },
				{ value: "20", label: "20 seconds" },
				{ value: "30", label: "30 seconds", description: "Default." },
				{ value: "60", label: "60 seconds" },
			],
		},
	},

	// Todo tool
	"todo.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Todos",
			description: "Enable the todo tool for task tracking",
		},
	},

	// Display tools. These two had no gate at all: `widget` and `board` were
	// registered unconditionally, so a user could not turn off an agent that
	// draws cards in the transcript or writes to the desktop board. Both are
	// presentation surfaces — removing them costs nothing but the drawing, and
	// some users do not want an agent writing cards.
	"widget.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Presentation",
			label: "Widgets",
			description: "Enable the widget tool: draw a live card inline in the transcript",
		},
	},

	"board.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Presentation",
			label: "Board",
			description: "Enable the board tool: read and write the desktop board's card wall",
		},
	},

	// Project knowledge (the right panel's notes / todos / plans). The tool is
	// how the agent reaches data the panel already shows; without it the agent
	// could not read or write any of it.
	"knowledge.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Project knowledge",
			description: "Enable the knowledge tool: read and write the project's notes, todos and plans",
		},
	},

	"todo.reminders": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Todos",
			label: "Todo Reminders",
			description: "Remind the agent to complete todos before stopping",
		},
	},

	"todo.remindersMax": {
		type: "number",
		default: 3,
		ui: {
			tab: "tools",
			group: "Todos",
			label: "Todo Reminder Limit",
			description: "Maximum number of todo reminders before giving up",
			options: [
				{ value: "1", label: "1 reminder" },
				{ value: "2", label: "2 reminders" },
				{ value: "3", label: "3 reminders" },
				{ value: "5", label: "5 reminders" },
			],
		},
	},

	"todo.eager": {
		type: "enum",
		values: ["default", "preferred", "always"] as const,
		default: "default",
		ui: {
			tab: "tools",
			group: "Todos",
			label: "Create Todos Automatically",
			description: "How strongly to push automatic todo-list creation after the first message",
			options: [
				{ value: "default", label: "Default", description: "Model decides; no automatic todo list" },
				{
					value: "preferred",
					label: "Preferred",
					description: "Suggests a todo list on the first message (reminder, not forced)",
				},
				{ value: "always", label: "Always", description: "Forces a comprehensive todo list on the first message" },
			],
		},
	},

	// Grep, glob, and AST tools
	"glob.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Glob",
			description: "Enable the glob tool for glob-based file lookup",
		},
	},

	"grep.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Grep",
			description: "Enable the grep tool for regex content search",
		},
	},

	"grep.contextBefore": {
		type: "number",
		default: 1,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Grep Context Before",
			description: "Lines of context before each grep match",
			options: [
				{ value: "0", label: "0 lines" },
				{ value: "1", label: "1 line" },
				{ value: "2", label: "2 lines" },
				{ value: "3", label: "3 lines" },
				{ value: "5", label: "5 lines" },
			],
		},
	},

	"grep.contextAfter": {
		type: "number",
		default: 3,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Grep Context After",
			description: "Lines of context after each grep match",
			options: [
				{ value: "0", label: "0 lines" },
				{ value: "1", label: "1 line" },
				{ value: "2", label: "2 lines" },
				{ value: "3", label: "3 lines" },
				{ value: "5", label: "5 lines" },
				{ value: "10", label: "10 lines" },
			],
		},
	},

	"astGrep.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "AST Grep",
			description: "Enable the ast_grep tool for structural AST search",
		},
	},

	"astEdit.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "AST Edit",
			description: "Enable the ast_edit tool for structural AST rewrites",
		},
	},

	// Optional tools

	"debug.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Debug",
			description: "Enable the debug tool for DAP-based debugging",
		},
	},

	"launch.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Launch",
			description: "Enable the launch tool for supervising shared long-running project processes",
		},
	},

	"speechgen.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Speech Generation",
			description: "Enable the tts tool for on-device (Kokoro) or xAI Grok Voice speech-file synthesis",
		},
	},
	"agnes_video_gen.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Agnes Video Generation",
			description: "Enable the agnes_video_gen tool for Agnes AI video generation",
		},
	},
	"generate_image.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Generate Image",
			description:
				"Enable the generate_image tool (text-to-image generation and editing). Exposed as an xd:// device when tools.xdev is on.",
		},
	},

	// Legacy boolean kept only for back-compat migration to `inspect_image.mode`
	// (see config/settings.ts). Hidden from UI.
	"inspect_image.enabled": {
		type: "boolean",
		default: false,
	},

	"inspect_image.mode": {
		type: "enum",
		values: ["auto", "on", "off"] as const,
		default: "auto",
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Inspect Image",
			description:
				"Controls the inspect_image tool, which delegates image understanding to a vision-capable model. 'auto' exposes it only when the active model lacks native image input; 'on' always exposes it; 'off' never does.",
			options: [
				{ value: "auto", label: "Auto (only for models without vision)" },
				{ value: "on", label: "On" },
				{ value: "off", label: "Off" },
			],
		},
	},

	"computer.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Computer",
			description: "Enable the scriptable host-desktop control tool (screenshots, input, accessibility)",
		},
	},

	"computer.display": {
		type: "string",
		default: "all",
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Computer Display",
			description: "Composite all displays or select a native display id",
			condition: "computerPluginEnabled",
			placeholder: "all",
			presets: [
				{ value: "all", label: "All displays" },
				{ value: "primary", label: "Primary display" },
			],
		},
	},

	"computer.maxWidth": {
		type: "number",
		default: 3840,
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Computer Screenshot Width",
			description: "Maximum composite screenshot width in pixels",
			condition: "computerPluginEnabled",
		},
	},

	"computer.maxHeight": {
		type: "number",
		default: 2400,
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Computer Screenshot Height",
			description: "Maximum composite screenshot height in pixels",
		},
	},

	// Per-bot computer-control tier, folded into bot sessions at create time
	// (bots/lane-policy `botComputerLevelSettings`): off/view/background/
	// foreground/full. Global default absent = unset; bot sessions always
	// carry an explicit tier (identity pin or the background default), while
	// workbench/group sessions never see the key — the worker treats an
	// absent tier as unlimited. There is deliberately no settings-page UI
	// for this machine-level key: the tier is per-bot, edited on the bot.
	"computer.level": {
		type: "enum",
		values: ["off", "view", "background", "foreground", "full"] as const,
	},

	// Per-bot execution surface ("Works on", orthogonal to which daemon host
	// owns the bot / "Lives on"). Absent in workbench & group sessions.
	"session.workSurface": {
		type: "enum",
		values: ["auto", "browser", "local", "off"] as const,
	},

	"computer.backgroundFallback": {
		type: "enum",
		values: ["takeover", "refuse"] as const,
		default: "takeover",
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Computer Input Fallback",
			description:
				"What happens when a target window cannot take background input: takeover lets the agent bring it forward for that action, refuse keeps the agent in the background and fails the action instead",
			options: [
				{ value: "takeover", label: "Takeover" },
				{ value: "refuse", label: "Refuse" },
			],
		},
	},

	"computer.glow": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Screen Glow Indicator",
			description:
				"While the computer tool performs real input on the host desktop, show the full-screen glow edge, target highlight and virtual pointer on your displays; who is operating, the timer and Stop stay in the floating top capsule",
		},
	},

	"computer.blockPreview": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Block Desktop Preview",
			description:
				"Computer-use plugin preference: never show the picture-in-picture desktop preview while the tool runs",
			condition: "computerPluginEnabled",
		},
	},

	"computer.blockAnimations": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Block Glow Animations",
			description:
				"Computer-use plugin preference: suppress the full-screen glow overlay. This sits under the Screen Glow Indicator master switch — either one off keeps the overlay hidden",
			condition: "computerPluginEnabled",
		},
	},

	"computer.blockSystemInput": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Block System Input",
			description:
				"Computer-use plugin preference: refuse actions that request foreground (system) input delivery instead of running them in the background",
			condition: "computerPluginEnabled",
		},
	},

	"computer.viewer": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Computer",
			label: "Desktop Preview",
			description:
				"While the computer tool runs, keep a compact in-chat desktop preview chip that expands to the frame and last action on demand; turning it off stops preview captures entirely",
		},
	},

	"inspect_image.timeoutMs": {
		type: "number",
		default: 300_000,
		ui: {
			tab: "tools",
			group: "Execution",
			label: "Inspect Image Timeout",
			description:
				"Per-request timeout for the inspect_image vision-model call, in milliseconds. A stalled provider fails fast with a timeout error instead of blocking until manual abort. Set to 0 to disable the timeout.",
			options: [
				{ value: "0", label: "Disabled" },
				{ value: "60000", label: "1 minute" },
				{ value: "120000", label: "2 minutes" },
				{ value: "180000", label: "3 minutes" },
				{ value: "300000", label: "5 minutes" },
			],
		},
	},

	"checkpoint.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Checkpoint/Rewind",
			description: "Enable the checkpoint and rewind tools for context checkpointing",
		},
	},

	// Fetching and browser
	"fetch.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Read URLs",
			description: "Allow the read tool to fetch and process URLs",
		},
	},

	"vault.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Obsidian Vault",
			description:
				"Enable the vault:// internal URL for reading and editing Obsidian vault content via the Obsidian CLI. When disabled, vault:// resolution is refused and the vault:// entry is omitted from the system prompt.",
		},
	},

	"github.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "GitHub CLI",
			description:
				"Enable the github tool (op-based dispatch for repository, issue, pull request, diff, search, checkout, push, and Actions watch workflows)",
		},
	},

	"github.cache.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "GitHub",
			label: "GitHub View Cache",
			description:
				"Cache rendered issue/PR view output in ~/.musepi/cache/github-cache.db so repeated reads are free",
		},
	},

	"github.cache.softTtlSec": {
		type: "number",
		default: 300,
		ui: {
			tab: "tools",
			group: "GitHub",
			label: "GitHub Cache Soft TTL",
			description:
				"Within this window, cached issue/PR view rows are returned directly (seconds; default 5 minutes)",
		},
	},

	"github.cache.hardTtlSec": {
		type: "number",
		default: 604800,
		ui: {
			tab: "tools",
			group: "GitHub",
			label: "GitHub Cache Hard TTL",
			description:
				"Past the soft TTL the cached row is returned and refreshed in the background; past the hard TTL it is dropped (seconds; default 7 days)",
		},
	},

	"web_search.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Web Search",
			description: "Enable the web_search tool for live web results",
		},
	},

	"security.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Security",
			description:
				"Enable MusePi-native security scan planning, execution, and the read-only security:// resource namespace",
		},
	},

	// MusePi customization: interface language for the TUI and setup wizard.
	// Persisted here so the setup wizard and runtime share one source of truth
	// (the i18n module accepts it as the highest-precedence locale input).
	"settings.locale": {
		type: "enum",
		values: ["en-US", "zh-CN"] as const,
		default: "en-US",
		ui: {
			tab: "interaction",
			group: "Language",
			label: "Interface Language",
			description: "Language for the TUI and the setup wizard",
			options: [
				{
					value: "en-US",
					label: "English",
					description: "Use English for the interface",
				},
				{
					value: "zh-CN",
					label: "简体中文",
					description: "使用中文界面",
				},
			],
		},
	},

	"ask.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Ask",
			description: "Enable the ask tool for interactive user questions",
		},
	},

	"browser.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Available Tools",
			label: "Browser",
			description: "Enable the browser tool for scripted Chromium automation (puppeteer)",
		},
	},

	"browser.mainSessionMode": {
		type: "enum",
		values: ["subagent-only", "allow-all"] as const,
		default: "subagent-only",
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Main Session Browser Mode",
			description:
				'Control whether live browser tools are delegated to the isolated browser subagent ("subagent-only") or also exposed directly in the main session ("allow-all").',
			condition: "browserPluginEnabled",
			options: [
				{
					value: "subagent-only",
					label: "Subagent only",
					description:
						"Hide browser tools in the main session and delegate web interaction to the browser subagent",
				},
				{
					value: "allow-all",
					label: "Allow in main session",
					description: "Expose browser tools directly in the main session as well as subagents",
				},
			],
		},
	},

	"browser.cdpUrl": {
		type: "string",
		default: undefined,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Browser CDP URL",
			description:
				"Default HTTP CDP discovery endpoint (for example http://127.0.0.1:9222) to attach to instead of launching a browser. Explicit app.cdp_url or app.path on the tool call take precedence.",
			condition: "browserPluginEnabled",
			inputKind: "url",
			placeholder: "http://127.0.0.1:9222",
			presets: [
				{ value: "", label: "Auto-launch" },
				{ value: "http://127.0.0.1:9222", label: "Local 9222" },
			],
		},
	},

	"browser.relay": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Browser Relay",
			description:
				"Drive your own Chrome tabs through the musepi browser relay. Install the extension once (`musepi browser-relay install`); the relay server auto-starts when the browser tool needs it. Takes precedence over Browser CDP URL; set PI_BROWSER_RELAY=0 or PI_BROWSER_RELAY=1 to override.",
		},
	},

	"browser.relayUrl": {
		type: "string",
		default: undefined,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Browser Relay URL",
			description: "musepi browser relay endpoint (default http://127.0.0.1:9224).",
		},
	},

	"browser.headless": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Headless Browser",
			description: "Launch browser in headless mode (disable to show browser UI)",
			condition: "browserPluginEnabled",
		},
	},

	"browser.cmux": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "cmux Browser",
			description:
				"Use cmux WKWebView surfaces for browser automation when a cmux socket is available. Set PI_BROWSER_CMUX=0 or PI_BROWSER_CMUX=1 to override.",
		},
	},
	"browser.gui": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "GUI Managed Browser",
			description:
				"Drive the in-app managed browser (the desktop GUI's right-pane browser, Electron WebContentsView over a local CDP bridge) instead of launching a separate Chromium: the agent's pages are visible in the panel and share its persistent login state. OFF by default in the CLI/TUI; while the desktop app is running its bridge is live and this turns ON by default — set it to false explicitly to force a headless browser. Takes precedence over Headless Browser; explicit app.cdp_url/path and Browser Relay still win.",
		},
	},
	"browser.guiUrl": {
		type: "string",
		default: "http://127.0.0.1:9230",
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "GUI Managed Browser URL",
			description:
				"Local CDP endpoint of the desktop GUI's managed browser (default http://127.0.0.1:9230). The running app's bridge binds the first free port in 9230-9239 and that ACTUAL port is what gets used; this value only applies when no bridge is up.",
		},
	},
	"browser.policy.restrictToPublic": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Public Internet Only",
			description:
				"Restrict browser navigation to public http/https sites: block localhost, private networks and credentials-in-URL, and re-check DNS before navigating (DNS-rebinding guard). OFF by default because navigating localhost dev servers is a core feature; enable for workflows that need a strictly public browser surface.",
		},
	},
	"browser.screenshotDir": {
		type: "string",
		default: undefined,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Screenshot Directory",
			description:
				"Directory to save screenshots. If unset, screenshots go to a temp file. Supports ~. Examples: ~/Downloads, ~/Desktop, /sdcard/Download (Android)",
			inputKind: "directory",
			placeholder: "默认使用临时目录",
		},
	},
	"browser.agentControl": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Agent Control",
			description:
				"Allow the agent to drive the built-in browser. When off, the agent's browser tool refuses immediately; panel browsing keeps working.",
		},
	},
	"browser.searchEngine": {
		type: "string",
		default: "google",
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Default Search Engine",
			description: "Search engine for the built-in browser's address bar: google, bing, duckduckgo or baidu.",
			placeholder: "google",
			presets: [
				{ value: "google", label: "Google" },
				{ value: "bing", label: "Bing" },
				{ value: "duckduckgo", label: "DuckDuckGo" },
				{ value: "baidu", label: "Baidu" },
			],
		},
	},
	"browser.zoom": {
		type: "number",
		default: 1,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Default Zoom",
			description: "Default zoom level applied to open and new browser tabs (0.25-3).",
			min: 0.25,
			max: 3,
			step: 0.05,
		},
	},
	"browser.userAgent": {
		type: "string",
		default: "",
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "User Agent",
			description: "Custom user agent for managed browser tabs. Empty uses the default browser user agent.",
		},
	},
	"browser.download.askWhereToSave": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Ask Where to Save",
			description: "Ask for a save location before every browser download.",
		},
	},
	"browser.download.dir": {
		type: "string",
		default: "",
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Download Directory",
			description:
				"Download folder for the built-in browser. Empty uses the system Downloads folder; agent downloads default here.",
			inputKind: "directory",
			placeholder: "默认使用系统下载目录",
		},
	},
	"browser.download.agentMaxBytes": {
		type: "number",
		default: 5368709120,
		ui: {
			tab: "tools",
			group: "Grep & Browser",
			label: "Agent Download Limit",
			description:
				"Maximum size in bytes for an agent-initiated browser download; larger downloads are cancelled and deleted. Default 5 GB.",
		},
	},

	// Tool execution
	"tools.intentTracing": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Execution",
			label: "Intent Tracing",
			description: "Ask the agent to describe the intent of each tool call before executing it",
		},
	},
	// Creation ring (read-only cordis_inspect plus extension_load/reload/
	// status/validate/rollback) starts default-inactive so ordinary sessions
	// never pay for its schemas; preset/mode settings overrides can flip this on
	// (the creator preset does) to give the agent its plugin-authoring ring from
	// session start.
	"tools.extensionMetaTools": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Execution",
			label: "Creation Tools",
			description:
				"Activate the plugin creation ring from session start: read-only cordis_inspect for runtime contracts, plus extension_load/reload/status/validate/rollback to load and verify a plugin package on disk. Default-off keeps their schemas out of ordinary sessions; the creator preset enables them automatically.",
		},
	},

	"tools.abortOnFabricatedResult": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Execution",
			label: "Abort On Fabricated Tool Result",
			description:
				"With in-band tool calls, stop the model immediately when it starts hallucinating a tool result mid-turn. Disable to let the model finish generating and discard the fabricated continuation instead.",
		},
	},

	"tools.maxTimeout": {
		type: "number",
		default: 0,
		ui: {
			tab: "tools",
			group: "Execution",
			label: "Max Tool Timeout",
			// Issue #32: this also shortens the DEFAULT when the agent omits
			// `timeout` — not just explicit per-call values — which is exactly
			// how a user caps the eval kernel's built-in 30s. Say so, or the
			// one lever that solves their problem reads as irrelevant.
			description:
				"Ceiling in seconds for every tool, applied to the agent's explicit timeout AND to the tool's default when it omits one (0 = no limit). Lowering it is how you cut the eval kernel's 30s default; raise it for long-running Python/Julia cells (per-session, no restart).",
			options: [
				{ value: "0", label: "No limit" },
				{ value: "5", label: "5 seconds" },
				{ value: "10", label: "10 seconds" },
				{ value: "30", label: "30 seconds" },
				{ value: "60", label: "60 seconds" },
				{ value: "120", label: "120 seconds" },
				{ value: "300", label: "5 minutes" },
				{ value: "600", label: "10 minutes" },
			],
		},
	},

	// Async jobs
	"async.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Execution",
			label: "Async Execution",
			description: "Enable async bash commands and background task execution",
		},
	},

	"async.maxJobs": {
		type: "number",
		default: 100,
	},

	"async.pollWaitDuration": {
		type: "enum",
		values: ["5s", "10s", "30s", "1m", "5m", "smart"] as const,
		default: "smart",
		ui: {
			tab: "tools",
			group: "Execution",
			label: "Max Poll Time",
			description:
				"How long `job_output` watches background jobs before returning the current state. A fixed value waits that exact duration every time. `smart` adapts: it starts at 5s and lengthens with each back-to-back wait (up to 5m), then resets to 5s after about a minute without waiting.",
			options: [
				{ value: "5s", label: "5 seconds" },
				{ value: "10s", label: "10 seconds" },
				{ value: "30s", label: "30 seconds" },
				{ value: "1m", label: "1 minute" },
				{ value: "5m", label: "5 minutes" },
				{ value: "smart", label: "Smart", description: "Default — adaptive 5s→5m, resets when you stop polling" },
			],
		},
	},

	"irc.timeoutMs": {
		type: "number",
		default: 120_000,
		ui: {
			tab: "tools",
			group: "Execution",
			label: "IRC Timeout",
			description:
				"Default timeout for hub message waits (and send await:true) in milliseconds; 0 disables the timeout",
			options: [
				{ value: "0", label: "Disabled" },
				{ value: "30000", label: "30 seconds" },
				{ value: "60000", label: "1 minute" },
				{ value: "120000", label: "2 minutes" },
				{ value: "300000", label: "5 minutes" },
			],
		},
	},

	"bash.autoBackground.thresholdMs": {
		type: "number",
		default: 60_000,
	},

	"tools.xdev": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Discovery & MCP",
			label: "xd:// Tools",
			description:
				"Mount rarely-used (discoverable) tools under xd:// device URLs driven via read/write instead of shipping their schemas on every request. Sessions without a granted write tool skip mounting and expose every tool top-level. Disable to expose every enabled tool top-level.",
		},
	},

	"tools.xdevDocs": {
		type: "enum",
		values: ["inline", "builtins", "catalog"] as const,
		default: "builtins",
		ui: {
			tab: "tools",
			group: "Discovery & MCP",
			label: "xd:// Prompt Docs",
			description:
				"Choose which mounted-device docs and schemas are inlined in the system prompt. Built-ins keeps core tools inline while MCP and extension tools stay on-demand.",
			options: [
				{ value: "inline", label: "All Devices", description: "Inline docs and schemas for every mounted device." },
				{
					value: "builtins",
					label: "Built-ins Only",
					description: "Inline built-in docs; fetch MCP and extension docs on demand.",
				},
				{ value: "catalog", label: "Catalog Only", description: "List every device; fetch all docs on demand." },
			],
		},
	},

	"tools.xdevInlineDevices": {
		type: "array",
		default: EMPTY_STRING_ARRAY,
		ui: {
			tab: "tools",
			group: "Discovery & MCP",
			label: "xd:// Inline Devices",
			description:
				"When xd:// Prompt Docs is Built-ins Only, inline dynamic devices whose names match these glob patterns (for example mcp__context_mode_*). Catalog Only ignores this setting.",
		},
	},

	// MCP
	"mcp.enableProjectConfig": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Discovery & MCP",
			label: "MCP Project Config",
			description: "Load .mcp.json/mcp.json from project root",
		},
	},

	"mcp.renderMarkdownResults": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tools",
			group: "Discovery & MCP",
			label: "MCP Markdown Results",
			description: "Render non-JSON MCP text results as Markdown in the transcript",
		},
	},

	"mcp.notifications": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tools",
			group: "Discovery & MCP",
			label: "MCP Update Injection",
			description: "Inject MCP resource updates into the agent conversation",
		},
	},

	"mcp.notificationDebounceMs": {
		type: "number",
		default: 500,
		ui: {
			tab: "tools",
			group: "Discovery & MCP",
			label: "MCP Notification Debounce",
			description:
				"Debounce window in milliseconds for MCP resource updates before injecting them into the conversation",
		},
	},

	// ────────────────────────────────────────────────────────────────────────
	// Tasks
	// ────────────────────────────────────────────────────────────────────────

	// Plan mode
	"plan.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Modes",
			label: "Plan Mode",
			description: "Enable plan mode for read-only exploration and planning before execution",
		},
	},

	"plan.defaultOnStartup": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tasks",
			group: "Modes",
			label: "Start in Plan Mode",
			description: "Automatically enter plan mode at the start of every new session",
			condition: "planModeEnabled",
		},
	},

	"goal.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Modes",
			label: "Goal Mode",
			description: "Enable per-session goal mode and the hidden goal tool",
		},
	},

	"goal.statusInFooter": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Modes",
			label: "Goal Status in Footer",
			description: "Show token budget alongside the goal indicator in the status line",
		},
	},

	"goal.continuationModes": {
		type: "array",
		default: ["interactive"],
		ui: {
			tab: "tasks",
			group: "Modes",
			label: "Goal Continuation Modes",
			description: "Run modes where active goals may auto-continue between turns (interactive, daemon)",
			// Declared membership (TUI MultiSelectSubmenu parity): without it the
			// key is config-file-only in the TUI and renders as a free-form comma
			// input in the GUI. `interactive` drives the terminal/GUI editor loop;
			// `daemon` drives the background session host used by the desktop app
			// and unattended runs. Unchecking both disables auto-continuation.
			options: [
				{
					value: "interactive",
					label: "Interactive sessions",
					description: "Auto-continue active goals in terminal/GUI sessions",
				},
				{
					value: "daemon",
					label: "Daemon sessions",
					description: "Auto-continue active goals in the background daemon / desktop GUI",
				},
			],
		},
	},

	"title.refreshOnReplan": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Modes",
			label: "Refresh Title on Replan",
			description: "Refresh generated session titles after todo init replans unless the title was set by the user",
		},
	},
	"session.summary.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Modes",
			label: "Session Intent Summaries",
			description:
				"Summarize each session by intent after a turn ends, so returning to it does not mean rereading the transcript. The summary is a derived artifact stored beside the session, never inside it",
		},
	},
	// Which model writes those summaries. Empty follows the role chain
	// (smol, then tiny, then the session model) — deliberately NOT the title
	// chain: a title extracts a few words, a summary reads a whole transcript
	// and segments it, where a small model invents confidently.
	"session.summary.model": {
		type: "string",
		default: "",
		ui: {
			tab: "tasks",
			group: "Modes",
			label: "Summary Model",
			description:
				"Empty uses @smol then @tiny then the session model. Accepts a role alias (@smol) or provider/model-id",
			placeholder: "@smol",
			presets: [
				{ value: "", label: "Auto" },
				{ value: "@smol", label: "@smol" },
				{ value: "@tiny", label: "@tiny" },
			],
		},
	},

	// Delegation
	"task.isolation.mode": {
		type: "enum",
		values: [
			"none",
			"auto",
			"apfs",
			"btrfs",
			"zfs",
			"reflink",
			"overlayfs",
			"projfs",
			"block-clone",
			"rcopy",
		] as const,
		default: "none",
		ui: {
			tab: "tasks",
			group: "Isolation",
			label: "Isolation Mode",
			description:
				'Isolation backend for subagents. "auto" lets the native PAL pick the best available backend (CoW-aware filesystems, then overlayfs/ProjFS, then a git worktree / recursive-copy fallback).',
			options: [
				{ value: "none", label: "None", description: "No isolation" },
				{ value: "auto", label: "Auto", description: "Let the PAL pick the best available backend" },
				{ value: "apfs", label: "APFS", description: "macOS clonefile reflink (APFS)" },
				{ value: "btrfs", label: "btrfs", description: "btrfs subvolume snapshot" },
				{ value: "zfs", label: "ZFS", description: "ZFS snapshot + clone" },
				{ value: "reflink", label: "Reflink", description: "Linux FICLONE per-file reflink" },
				{
					value: "overlayfs",
					label: "Overlayfs",
					description: "Linux kernel overlay (or fuse-overlayfs fallback)",
				},
				{ value: "projfs", label: "ProjFS", description: "Windows Projected File System" },
				{
					value: "block-clone",
					label: "Block clone",
					description: "Windows FSCTL_DUPLICATE_EXTENTS_TO_FILE (NTFS/ReFS)",
				},
				{
					value: "rcopy",
					label: "Recursive copy",
					description: "git worktree if available, otherwise recursive copy",
				},
			],
		},
	},

	"task.isolation.apply": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Isolation",
			label: "Apply Isolated Changes",
			description:
				"Automatically apply successful isolated task changes to the parent checkout; disable to retain patch or branch artifacts",
		},
	},

	"task.isolation.merge": {
		type: "enum",
		values: ["patch", "branch"] as const,
		default: "patch",
		ui: {
			tab: "tasks",
			group: "Isolation",
			label: "Isolation Merge Strategy",
			description: "How isolated task changes are integrated (patch apply or branch merge)",
			options: [
				{ value: "patch", label: "Patch", description: "Combine diffs and git apply" },
				{ value: "branch", label: "Branch", description: "Commit per task, merge with --no-ff" },
			],
		},
	},

	"task.isolation.commits": {
		type: "enum",
		values: ["generic", "ai"] as const,
		default: "generic",
		ui: {
			tab: "tasks",
			group: "Isolation",
			label: "Isolation Commit Style",
			description: "Commit message style for nested repo changes (generic or AI-generated)",
			options: [
				{ value: "generic", label: "Generic", description: "Static commit message" },
				{ value: "ai", label: "AI", description: "AI-generated commit message from diff" },
			],
		},
	},

	"worktree.base": {
		type: "string",
		default: undefined,
		ui: {
			tab: "tasks",
			group: "Isolation",
			label: "Worktree Base Directory",
			description:
				"Base directory for agent-managed worktrees — task-isolation copies, `github` PR checkouts, and `musepi worktree` cleanup all live here. Unset uses ~/.musepi/wt. Must be an absolute or ~-relative path; relative paths are ignored. The MUSEPI_WORKTREE_DIR env var overrides this.",
			inputKind: "directory",
			placeholder: "~/.musepi/wt",
		},
	},

	"task.subagentModel": {
		type: "string",
		default: "",
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Subagent Model",
			description:
				"Default model for subagents. Precedence: a model passed by the parent, then a per-agent override, then this value, then the agent definition's own role. Empty keeps each agent's role — specialized agents stay on their role chain, and the general task agent follows the session model. Use @task to make every subagent follow the session's active model; other role aliases such as @smol keep that role's retry fallback chain, while a concrete model runs without one.",
			placeholder: "留空沿用角色默认",
			presets: [
				{ value: "", label: "Inherit role" },
				{ value: "@task", label: "@task" },
				{ value: "@smol", label: "@smol" },
			],
		},
	},

	"task.eager": {
		type: "enum",
		values: ["default", "preferred", "always"] as const,
		default: "default",
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Prefer Task Delegation",
			description: "How strongly to push delegating work to subagents",
			options: [
				{ value: "default", label: "Default", description: "Model decides when to delegate" },
				{ value: "preferred", label: "Preferred", description: "Adds delegation guidance to the system prompt" },
				{ value: "always", label: "Always", description: "Prompt guidance plus a first-turn delegation reminder" },
			],
		},
	},

	"task.batch": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Batch Task Calls",
			description:
				"Switch the task tool to its batch shape: one call carries { context, tasks[] } — one subagent per item, with an optional per-item agent (defaulting to the session spawn-policy agent), per-item isolation, and a required shared context prepended to every assignment. With async.enabled=true, each spawn runs as an independent background agent with the normal idle/parked lifecycle; otherwise the call blocks for merged results. Disable to restore the flat single-spawn schema.",
		},
	},

	"task.enableEffort": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Per-Task Effort",
			description:
				"Expose the optional effort parameter on task spawns, allowing callers to override each subagent's thinking level",
		},
	},

	"task.maxConcurrency": {
		type: "number",
		default: 32,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Max Concurrent Tasks",
			description: "Maximum number of subagents running concurrently",
			options: [
				{ value: "0", label: "Unlimited" },
				{ value: "1", label: "1 task" },
				{ value: "2", label: "2 tasks" },
				{ value: "4", label: "4 tasks" },
				{ value: "8", label: "8 tasks" },
				{ value: "16", label: "16 tasks" },
				{ value: "32", label: "32 tasks" },
				{ value: "64", label: "64 tasks" },
			],
		},
	},

	"task.enableLsp": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "LSP in Subagents",
			description:
				"Allow subagents spawned via the task tool to use the lsp tool. Off by default to keep subagents cheap; enable when LSP-aware delegation is worth the extra tokens.",
		},
	},

	"task.maxRecursionDepth": {
		type: "number",
		default: 2,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Max Task Recursion",
			description: "How many levels deep subagents can spawn their own subagents",
			options: [
				{ value: "-1", label: "Unlimited" },
				{ value: "0", label: "None" },
				{ value: "1", label: "Single" },
				{ value: "2", label: "Double" },
				{ value: "3", label: "Triple" },
			],
		},
	},

	"task.approvalMode": {
		type: "enum",
		values: ["inherit", "yolo"] as const,
		default: "inherit",
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Subagent Approval",
			description:
				"Approval behavior for spawned subagents. 'Inherit' reuses the parent session's tools.approvalMode and routes prompts to the parent's UI (the subagent shows as awaiting approval). 'Yolo' keeps the previous headless behavior and auto-approves every tier. When the parent has no UI to answer prompts, 'inherit' falls back to 'yolo'.",
			options: [
				{
					value: "inherit",
					label: "Inherit",
					description: "Match the parent session's approval mode and surface prompts in its UI",
				},
				{
					value: "yolo",
					label: "Yolo",
					description: "Auto-approve every tier; subagents never block on a UI prompt",
				},
			],
		},
	},

	"task.maxRuntimeMs": {
		type: "number",
		default: 0,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Max Subagent Runtime",
			description:
				"Hard wall-clock limit per subagent (ms). 0 disables it. Defense-in-depth against provider-side stream hangs that escape the inference-layer watchdog; triggers a normal subagent abort with a 'timed out' reason.",
			options: [
				{ value: "0", label: "Unlimited", description: "Default" },
				{ value: "300000", label: "5 minutes" },
				{ value: "900000", label: "15 minutes" },
				{ value: "1800000", label: "30 minutes" },
				{ value: "3600000", label: "1 hour" },
			],
		},
	},

	"task.agentIdleTtlMs": {
		type: "number",
		default: 420_000,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Agent Idle TTL",
			description:
				"How long an idle subagent stays live in memory before being parked to disk (ms). Parked agents are revived automatically when messaged or resumed. 0 keeps idle agents live until exit.",
		},
	},

	"task.softRequestBudget": {
		type: "number",
		default: 200,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Soft Subagent Request Budget",
			description:
				"Soft per-subagent request budget (assistant requests per run). Crossing it injects a wrap-up steering notice (see task.softRequestBudgetNotice); at 1.5x the budget the run is force-stopped and the agent must yield its partial findings. 0 disables the guard. Bundled scout/sonic agents cap out at a lower built-in budget, so a value below that cap still applies to them.",
			options: [
				{ value: "0", label: "Disabled" },
				{ value: "90", label: "90 requests" },
				{ value: "150", label: "150 requests" },
				{ value: "200", label: "200 requests", description: "Default" },
			],
		},
	},

	"task.softRequestBudgetNotice": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Soft Request Budget Notice",
			description:
				"Inject one steering notice when a subagent crosses its soft request budget, asking it to wrap up before the 1.5x forced-yield stop.",
		},
	},

	"task.maxEffort": {
		type: "enum",
		values: THINKING_EFFORTS,
		default: "max",
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Maximum Per-Spawn Effort",
			description:
				"Maximum reasoning effort allowed for the task tool's per-spawn effort hint. Lower values prevent callers from escalating subagents above this ceiling; the default preserves the model's full range.",
			options: THINKING_EFFORTS.map(getThinkingLevelMetadata),
		},
	},

	"task.disabledAgents": {
		type: "array",
		default: [] as string[],
	},

	"task.agentModelOverrides": {
		type: "record",
		default: DEFAULT_AGENT_MODEL_OVERRIDES,
	},
	"task.agentPrewalk": {
		type: "record",
		default: {} as Record<string, string>,
	},
	"task.agentAdvisor": {
		type: "record",
		default: {} as Record<string, string>,
	},
	"task.prewalk": {
		type: "boolean",
		default: false,
		ui: {
			tab: "tasks",
			group: "Subagents",
			label: "Generic Task Prewalk",
			description:
				"Arm prewalk for the bundled generic `task` subagent: it starts on its resolved model, plans and begins the implementation, then hands off to the 'smol' role at its first edit/write. Per-agent overrides (task.agentPrewalk, configured from the /agents hub) and user agent `prewalk` frontmatter apply regardless of this toggle.",
		},
	},

	"tasks.todoClearDelay": {
		type: "number",
		default: 60,
		ui: {
			tab: "tools",
			group: "Todos",
			label: "Todo Auto-Clear Delay",
			description: "Delay before completed or abandoned todos are removed from the todo widget",
			options: [
				{ value: "0", label: "Instant" },
				{ value: "60", label: "1 minute", description: "Default" },
				{ value: "300", label: "5 minutes" },
				{ value: "900", label: "15 minutes" },
				{ value: "1800", label: "30 minutes" },
				{ value: "3600", label: "1 hour" },
				{ value: "-1", label: "Never" },
			],
		},
	},

	"task.showResolvedModelBadge": {
		type: "boolean",
		default: false,
		ui: {
			tab: "appearance",
			group: "Display",
			label: "Show Resolved Model Badge",
			description: "Display the actual model ID used by each subagent in the task widget status line",
		},
	},

	// Skills
	"skills.enabled": { type: "boolean", default: true },

	"skills.enableSkillCommands": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Commands & Skills",
			label: "Skill Commands",
			description: "Register skills as /skill:name commands",
		},
	},

	"skills.enableCodexUser": { type: "boolean", default: true },

	"skills.enableClaudeUser": { type: "boolean", default: true },

	"skills.enableClaudeProject": { type: "boolean", default: true },

	"skills.enablePiUser": { type: "boolean", default: true },

	"skills.enablePiProject": { type: "boolean", default: true },

	"skills.enableAgentsUser": { type: "boolean", default: true },

	"skills.enableAgentsProject": { type: "boolean", default: true },

	"skills.customDirectories": { type: "array", default: [] as string[] },

	"skills.ignoredSkills": { type: "array", default: [] as string[] },

	"skills.includeSkills": { type: "array", default: [] as string[] },

	// Commands
	"commands.enableClaudeUser": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Commands & Skills",
			label: "Claude User Commands",
			description: "Load commands from ~/.claude/commands/",
		},
	},

	"commands.enableClaudeProject": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Commands & Skills",
			label: "Claude Project Commands",
			description: "Load commands from .claude/commands/",
		},
	},

	"commands.enableOpencodeUser": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Commands & Skills",
			label: "OpenCode User Commands",
			description: "Load commands from ~/.config/opencode/commands/",
		},
	},

	"commands.enableOpencodeProject": {
		type: "boolean",
		default: true,
		ui: {
			tab: "tasks",
			group: "Commands & Skills",
			label: "OpenCode Project Commands",
			description: "Load commands from .opencode/commands/",
		},
	},

	// ────────────────────────────────────────────────────────────────────────
	// Providers
	// ────────────────────────────────────────────────────────────────────────

	// Secret handling
	"secrets.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "providers",
			group: "Privacy",
			label: "Hide Secrets",
			description: "Obfuscate configured secrets and redact credential-shaped tokens before sending to AI providers",
		},
	},

	"secrets.bashInjection": {
		type: "enum",
		values: ["all", "referenced"] as const,
		default: "all",
		ui: {
			tab: "providers",
			group: "Privacy",
			label: "Bash secret injection",
			description: "Every saved secret, or only the ones the command names",
			options: [
				{
					value: "all",
					label: "Every saved secret",
					description: "Compatible with scripts that read the variables themselves",
				},
				{
					value: "referenced",
					label: "Only named secrets",
					description: "Inject only $MUSEPI_SECRET_<NAME> names present in the command",
				},
			],
		},
	},

	"secrets.proxyApprovalTimeoutMs": {
		type: "number",
		default: 120000,
		ui: {
			tab: "providers",
			group: "Privacy",
			label: "Local proxy approval timeout",
			description: "Milliseconds to wait for a proxy access card before denying real-value injection",
		},
	},

	"secrets.proxyDenyMode": {
		type: "enum",
		values: ["forward", "reject"] as const,
		default: "forward",
		ui: {
			tab: "providers",
			group: "Privacy",
			label: "Local proxy deny behavior",
			description: "What a denied or timed-out request does: keep forwarding the fake value or reject with 403",
			options: [
				{
					value: "forward",
					label: "Forward fake",
					description: "The request continues with the useless fake value",
				},
				{ value: "reject", label: "Reject locally", description: "Return 403 without forwarding the request" },
			],
		},
	},

	"secrets.proxyAuditRetentionDays": {
		type: "number",
		default: 90,
		ui: {
			tab: "providers",
			group: "Privacy",
			label: "Local proxy audit retention",
			description: "Days to keep proxy usage ledger rows before pruning",
		},
	},

	// Provider selection
	"providers.ollama-cloud.maxConcurrency": {
		type: "number",
		default: 3,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Ollama Cloud Max Concurrency",
			description:
				"Maximum concurrent Ollama Cloud subagent runs per process; 0 disables the provider-specific limit",
		},
	},
	"providers.webSearchOrder": {
		type: "array",
		default: [] as SearchProviderId[],
		ui: {
			tab: "providers",
			group: "Services",
			label: "Web Search Provider Order",
			description:
				"Prioritized providers for the web_search tool; unlisted providers retain their default order afterward",
			options: SEARCH_PROVIDER_CHOICES,
			ordered: true,
		},
	},
	"providers.webSearchExclude": {
		type: "array",
		default: [] as SearchProviderId[],
		ui: {
			tab: "providers",
			group: "Services",
			label: "Excluded Web Search Providers",
			description: "Providers that web_search should never use, even as fallbacks",
			options: SEARCH_PROVIDER_CHOICES,
		},
	},
	"providers.webSearchTimeoutSeconds": {
		type: "number",
		default: DEFAULT_WEB_SEARCH_TIMEOUT_SECONDS,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Web Search Timeout",
			// A template literal cannot be a dictionary key: `t()` looks up
			// exact text, so an interpolated sentence matched nothing and the
			// panel printed English under zh-CN. The ceiling is a validation
			// detail the number field already enforces, so the copy stays static.
			description:
				"Hard timeout for each provider's search transport before web_search advances to the next fallback, in seconds",
			options: [
				{ value: "30", label: "30 seconds" },
				{ value: "60", label: "1 minute" },
				{ value: "120", label: "2 minutes" },
				{ value: "180", label: "3 minutes" },
				{ value: "300", label: "5 minutes" },
			],
		},
	},
	"providers.webSearchGeminiModel": {
		type: "string",
		default: undefined,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Gemini web_search model",
			description: "Model ID for Gemini Google Search grounding. Defaults to gemini-helium.",
		},
	},
	"providers.antigravityEndpoint": {
		type: "enum",
		values: ["auto", "production", "sandbox"] as const,
		default: "auto",
		ui: {
			tab: "providers",
			group: "Services",
			label: "Antigravity Endpoint Mode",
			description: "Endpoint routing strategy for google-antigravity providers (chat, search, image, discovery)",
			options: [
				{
					value: "auto",
					label: "Auto",
					description: "Try production endpoint, fail over to sandbox on 5xx/429",
				},
				{
					value: "production",
					label: "Production Only",
					description: "Force production endpoint only",
				},
				{
					value: "sandbox",
					label: "Sandbox Only",
					description: "Force sandbox endpoint only",
				},
			],
		},
	},
	"providers.imageOrder": {
		type: "array",
		default: [] as ImageProvider[],
		ui: {
			tab: "providers",
			group: "Services",
			label: "Image Provider Order",
			description:
				"Prioritized providers for image generation; unlisted providers follow the active session provider and the built-in order",
			options: IMAGE_PROVIDER_CHOICES,
			ordered: true,
		},
	},
	"providers.imageModels": {
		type: "record",
		default: EMPTY_STRING_RECORD,
	},
	"providers.videoOrder": {
		type: "array",
		default: [] as VideoProvider[],
		ui: {
			tab: "providers",
			group: "Services",
			label: "Video Provider Order",
			description:
				"Prioritized providers for video generation; unlisted providers follow the active session provider and the built-in order",
			options: VIDEO_PROVIDER_CHOICES,
			ordered: true,
		},
	},
	"providers.videoModels": {
		type: "record",
		default: EMPTY_STRING_RECORD,
	},
	"providers.customMedia": {
		type: "array",
		default: [] as Array<{
			id: string;
			label: string;
			kind: "image" | "video";
			kinds?: Array<"image" | "video">;
			apiStyle?: "openai-images" | "openai-videos";
			baseUrl: string;
			models?: string[];
		}>,
	},
	"providers.fireworksTier": {
		type: "enum",
		values: ["standard", "priority"] as const,
		default: "standard",
		ui: {
			tab: "providers",
			group: "Fireworks",
			label: "Fireworks Tier",
			description:
				'Serving path for Fireworks requests. Priority sends `service_tier: "priority"` for higher reliability during peak traffic at a higher price; Standard omits it. Fast (`-fast`) models ignore this — Fast is its own serving path.',
			options: [
				{ value: "standard", label: "Standard", description: "Default serving path (no service_tier)" },
				{
					value: "priority",
					label: "Priority",
					description: "Priority serving path: higher reliability, premium per-token pricing",
				},
			],
		},
	},
	"live.voice": {
		type: "enum",
		values: LIVE_VOICE_VALUES,
		default: DEFAULT_LIVE_VOICE,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Live Voice",
			description: "Voice used by Codex-backed realtime voice sessions",
			options: LIVE_VOICE_OPTIONS,
		},
	},
	"providers.tts": {
		type: "enum",
		values: ["auto", "local", "edge", "gemini", "xai"] as const,
		default: "auto",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Text-to-Speech Provider",
			description:
				"Backend for the tts tool: local on-device neural TTS (Matcha-TTS / Kokoro-82M), Edge Neural TTS (free online), Gemini 3.8 Flash TTS, or xAI Grok Voice",
			options: [
				{
					value: "auto",
					label: "Auto",
					description: "Prefer local on-device TTS; route .mp3 output to xAI when credentials exist",
				},
				{
					value: "local",
					label: "Local",
					description: "On-device neural TTS (Matcha-TTS 中文 / Kokoro-82M / MeloTTS 中文); output is WAV/PCM16",
				},
				{
					value: "edge",
					label: "Edge Neural TTS",
					description: "Free online Microsoft neural voices (Xiaoxiao/Yunxi, low latency, no API key)",
				},
				{
					value: "gemini",
					label: "Gemini 3.8 Flash TTS",
					description:
						"Requires GEMINI_API_KEY (Free tier available); WAV output, style directions & multi-speaker",
				},
				{
					value: "xai",
					label: "xAI Grok Voice",
					description: "Requires xAI Grok OAuth or XAI_API_KEY; MP3 or WAV",
				},
			],
		},
	},
	"tts.edgeVoice": {
		type: "enum",
		values: EDGE_TTS_VOICE_VALUES,
		default: DEFAULT_EDGE_TTS_VOICE,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Edge TTS Voice",
			description: "Default voice for free Microsoft Edge Neural TTS",
			condition: { key: "providers.tts", equals: "edge" },
			options: EDGE_TTS_VOICE_OPTIONS,
		},
	},
	"tts.geminiModel": {
		type: "enum",
		values: ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"] as const,
		default: "gemini-3.8-flash-tts",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Gemini TTS Model",
			description: "Gemini 3.8 TTS model for speech generation and read-aloud (Free tier: 10 req/day)",
			condition: { key: "providers.tts", equals: "gemini" },
			options: [
				{
					value: "gemini-3.8-flash-tts",
					label: "Flash",
					description: "Highest expressiveness, style directions & multi-speaker",
				},
				{
					value: "gemini-3.8-flash-lite-tts",
					label: "Flash Lite",
					description: "Lower latency, lighter quota footprint",
				},
			],
		},
	},
	"tts.geminiVoice": {
		type: "enum",
		values: ["Kore", "Puck", "Charon", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"] as const,
		default: "Kore",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Gemini TTS Voice",
			description: "Default preset voice for Gemini 3.8 Flash TTS",
			condition: { key: "providers.tts", equals: "gemini" },
			options: [
				{ value: "Kore", label: "Kore" },
				{ value: "Puck", label: "Puck" },
				{ value: "Charon", label: "Charon" },
				{ value: "Fenrir", label: "Fenrir" },
				{ value: "Aoede", label: "Aoede" },
				{ value: "Leda", label: "Leda" },
				{ value: "Orus", label: "Orus" },
				{ value: "Zephyr", label: "Zephyr" },
			],
		},
	},
	"tts.localModel": {
		type: "enum",
		values: TTS_LOCAL_MODEL_VALUES,
		default: DEFAULT_TTS_LOCAL_MODEL_KEY,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Local TTS Model",
			description:
				"On-device neural TTS model (Kokoro-82M v1.1 Chinese multi-voice, Matcha-TTS 中文 ultra-fast, Kokoro-82M English-first, or legacy MeloTTS 中文) used by the local TTS backend",
			options: TTS_LOCAL_MODEL_OPTIONS,
			condition: "ttsPluginEnabled",
		},
	},
	"voice.cpuThreads": {
		type: "number",
		default: 0,
		ui: {
			hidden: true,
			tab: "voice",
			group: "Speech",
			label: "Local Voice CPU Threads",
			description: "CPU threads for Sherpa-ONNX local speech workers (0 = auto, 2–4 recommended)",
			min: 0,
			max: 16,
			step: 1,
		},
	},
	"voice.dmlDeviceId": {
		type: "number",
		default: -1,
		ui: {
			hidden: true,
			tab: "voice",
			group: "Speech",
			label: "DirectML GPU Adapter",
			description: "Windows DirectML adapter index for ONNX Runtime (-1 = auto-select discrete GPU)",
			min: -1,
			max: 16,
			step: 1,
		},
	},
	"voice.sherpaRuntimeDir": {
		type: "string",
		default: "",
		ui: {
			hidden: true,
			tab: "voice",
			group: "Speech",
			label: "External Sherpa CUDA Runtime Directory",
			description:
				"Optional path to a prebuilt sherpa-onnx CUDA runtime directory (e.g. k2-fsa Windows CUDA release). Leave empty to use the bundled runtime.",
		},
	},
	"tts.localVoice": {
		type: "enum",
		values: TTS_LOCAL_VOICE_VALUES,
		default: DEFAULT_TTS_VOICE,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Local TTS Voice",
			description:
				"Voice used by the local TTS backend — the voice picker under each tier in Settings → Voice writes this (Kokoro v1.1-zh 10 curated voices, Kokoro EN 12 voices, MeloTTS-zh single ZH voice)",
			options: TTS_LOCAL_VOICE_OPTIONS,
			condition: "ttsPluginEnabled",
		},
	},
	"tts.autoRead": {
		type: "boolean",
		default: false,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Auto-read new replies",
			description:
				"Read assistant replies aloud — the desktop speaks the settled reply sentence-by-sentence, the terminal speaks it as it streams",
			condition: "ttsPluginEnabled",
		},
	},
	"tts.rate": {
		type: "number",
		default: 1,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech rate (0.5–2)",
			description: "Pitch-preserving native speech rate for local TTS (0.5×–2.0×).",
			condition: "ttsPluginEnabled",
			min: 0.5,
			max: 2,
			step: 0.05,
		},
	},
	"tts.inputMode": {
		type: "enum",
		values: ["raw", "sanitize", "summarize"],
		default: "sanitize",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Read content",
			description:
				"How the assistant reply is prepared before synthesis: raw, sanitized (strip code/markdown), or summarized.",
			// Enum values without declared options get synthesized by the
			// daemon as { value, label: value }, so the dropdown painted the
			// bare ids "raw"/"sanitize"/"summarize" with no translation. These
			// source sentences are the same ones the built-in TTS plugin's
			// config panel uses, and both locales carry their translations.
			options: [
				{ value: "raw", label: "Raw text" },
				{ value: "sanitize", label: "Sanitized (no code/markdown)" },
				{ value: "summarize", label: "Summarized" },
			],
			condition: "ttsPluginEnabled",
		},
	},
	"tts.bargeIn": {
		type: "enum",
		values: ["duck", "pause"],
		default: "duck",
		ui: {
			options: [
				{ value: "duck", label: "Duck" },
				{ value: "pause", label: "Pause" },
			],
			tab: "voice",
			group: "Speech",
			label: "Dictation barge-in",
			description: "What happens to playback when dictation starts: duck (drop volume) or pause.",
			// DictateOptions.bargeIn has no caller passing it yet — hidden
			// until barge-in detection actually wires into dictation.
			hidden: true,
		},
	},
	// ── Unified read-aloud controls ────────────────────────────────────
	// The desktop (tts.synthesize, sentence-streamed) and the terminal
	// (vocalizer, delta-streamed) used to own two independent config
	// groups. Both now read these tts.* keys, so one switch, one scope and
	// one voice drive both shells. speech.* below stays as hidden legacy
	// aliases: Settings.get() falls back to them when a tts.* key was never
	// written, so an older config.yml keeps working without a migration.
	"tts.readMode": {
		type: "enum",
		values: ["all", "assistant", "yield"] as const,
		default: "assistant",
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech Vocalization Mode",
			description:
				"What to speak: all = assistant messages + thinking; assistant = messages only; yield = only the final message at turn end",
			options: [
				{ value: "all", label: "All (messages + thinking)" },
				{ value: "assistant", label: "Assistant messages" },
				{ value: "yield", label: "Final message only" },
			],
			condition: "ttsAutoReadActive",
		},
	},
	"tts.enhanced": {
		type: "boolean",
		default: false,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Enhanced Speech Rewriting",
			description:
				"Rewrite assistant output into natural spoken prose with the tiny/smol model before synthesis (describes code, drops links and markdown). Falls back to mechanical cleanup on failure",
			// Both shells use the same SpeechEnhancer: the terminal wires it
			// directly into the vocalizer, the desktop calls tts.rewrite over
			// RPC. Not terminal-only.
			condition: "ttsPluginEnabled",
		},
	},
	"speech.enabled": {
		type: "boolean",
		default: false,
		ui: {
			tab: "voice",
			group: "Speech",
			label: "Speech Vocalization",
			description: "Speak the assistant's output aloud through the speakers as it streams",
			hidden: true,
		},
	},
	"speech.mode": {
		type: "enum",
		values: ["all", "assistant", "yield"] as const,
		default: "assistant",
		ui: {
			hidden: true,
			tab: "voice",
			group: "Speech",
			label: "Speech Vocalization Mode",
			description:
				"What to speak: all = assistant messages + thinking; assistant = messages only; yield = only the final message at turn end",
			options: [
				{ value: "all", label: "All (messages + thinking)" },
				{ value: "assistant", label: "Assistant messages" },
				{ value: "yield", label: "Final message only" },
			],
			condition: "ttsPluginEnabled",
		},
	},
	"speech.enhanced": {
		type: "boolean",
		default: false,
		ui: {
			hidden: true,
			tab: "voice",
			group: "Speech",
			label: "Enhanced Speech Rewriting",
			description:
				"Rewrite assistant output into natural spoken prose with the tiny/smol model before synthesis (describes code, drops links and markdown). Falls back to mechanical cleanup on failure",
			condition: "ttsPluginEnabled",
		},
	},
	"speech.voice": {
		type: "enum",
		values: TTS_LOCAL_VOICE_VALUES,
		default: DEFAULT_TTS_VOICE,
		ui: {
			hidden: true,
			tab: "voice",
			group: "Speech",
			label: "Speech Vocalization Voice",
			description: "Kokoro voice used when speaking the assistant's output aloud",
			options: TTS_LOCAL_VOICE_OPTIONS,
			condition: "ttsPluginEnabled",
		},
	},
	"providers.tinyModel": {
		type: "enum",
		values: TINY_TITLE_MODEL_VALUES,
		default: ONLINE_TINY_TITLE_MODEL_KEY,
		ui: {
			tab: "providers",
			group: "Tiny Model",
			label: "Tiny Model",
			description:
				"Session-title model: online (the TINY role from /models, else @smol) by default, or a local on-device model",
			options: TINY_TITLE_MODEL_OPTIONS,
		},
	},
	"providers.tinyModelDevice": {
		type: "enum",
		values: TINY_MODEL_DEVICE_SETTING_VALUES,
		default: TINY_MODEL_DEVICE_DEFAULT,
		ui: {
			tab: "providers",
			group: "Tiny Model",
			label: "Tiny Model Device",
			description:
				"ONNX execution provider for local tiny models (titles + memory). Default uses CPU-only inference. The PI_TINY_DEVICE env var overrides this.",
			options: TINY_MODEL_DEVICE_SETTING_OPTIONS,
		},
	},
	"providers.tinyModelDtype": {
		type: "enum",
		values: TINY_MODEL_DTYPE_SETTING_VALUES,
		default: TINY_MODEL_DTYPE_DEFAULT,
		ui: {
			tab: "providers",
			group: "Tiny Model",
			label: "Tiny Model Precision",
			description:
				"ONNX quantization/precision for local tiny models. Default uses each model's shipped dtype (q4); lower precision is faster, higher is more faithful. The PI_TINY_DTYPE env var overrides this.",
			options: TINY_MODEL_DTYPE_SETTING_OPTIONS,
		},
	},
	"providers.memoryModel": {
		type: "enum",
		values: TINY_MEMORY_MODEL_VALUES,
		default: ONLINE_MEMORY_MODEL_KEY,
		ui: {
			tab: "memory",
			group: "Mnemopi",
			label: "Memory Model",
			description:
				"Mnemopi LLM for fact extraction + consolidation: online (the TINY role from /models, else smol/remote) by default, or a local on-device model",
			condition: "mnemopiActive",
			options: TINY_MEMORY_MODEL_OPTIONS,
		},
	},

	"providers.autoThinkingModel": {
		type: "enum",
		values: AUTO_THINKING_MODEL_VALUES,
		default: ONLINE_AUTO_THINKING_MODEL_KEY,
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Auto Thinking Model",
			description:
				"Difficulty classifier for the `auto` thinking level: online (the TINY role from /models, else smol) by default, or a local on-device model",
			condition: "autoThinkingActive",
			options: AUTO_THINKING_MODEL_OPTIONS,
		},
	},
	"providers.autoThinkingMaxEffort": {
		type: "enum",
		values: ["xhigh", "max"] as const,
		default: "xhigh",
		ui: {
			tab: "model",
			group: "Thinking",
			label: "Auto Thinking Ceiling",
			description:
				"Highest effort the `auto` classifier may resolve. `xhigh` keeps the classifier one tier below the top, so only an explicit `ultrathink` reaches `max`; `max` lets a turn the classifier judges exceptional bill the top tier on models that expose it.",
			condition: "autoThinkingActive",
			options: [
				{ value: "xhigh", label: "xhigh", description: "Classifier stops at xhigh (default)" },
				{ value: "max", label: "max", description: "Classifier may resolve max where the model supports it" },
			],
		},
	},
	"features.unexpectedStopDetection": {
		type: "enum",
		values: ["none", "mechanical", "smart"] as const,
		default: "mechanical",
		ui: {
			tab: "interaction",
			group: "Agent",
			label: "Unexpected Stops",
			description:
				"Automatically recover when the assistant stops without a visible message. Smart also classifies text-only stops with a small model.",
			options: [
				{ value: "none", label: "None", description: "Disabled" },
				{
					value: "mechanical",
					label: "Mechanical",
					description: "Retry stops with no visible assistant message; tool calls are excluded (default)",
				},
				{
					value: "smart",
					label: "Smart",
					description: "Mechanical + small-model classification of text-only stops",
				},
			],
		},
	},
	"providers.unexpectedStopModel": {
		type: "enum",
		values: TINY_MEMORY_MODEL_VALUES,
		default: ONLINE_MEMORY_MODEL_KEY,
		ui: {
			tab: "providers",
			group: "Tiny Model",
			label: "Unexpected Stop Model",
			description:
				"Classifier for Smart unexpected-stop detection: online (the TINY role from /models, else smol) by default, or a local on-device model.",
			condition: "unexpectedStopSmart",
			options: TINY_MEMORY_MODEL_OPTIONS,
		},
	},

	"providers.kimiApiFormat": {
		type: "enum",
		values: ["auto", "openai", "anthropic"] as const,
		default: "auto",
		ui: {
			tab: "providers",
			group: "Protocol",
			label: "Kimi API Format",
			description: "API format for Kimi Code provider (auto follows live model metadata)",
			options: [
				{ value: "auto", label: "Auto", description: "Use the model's server-declared protocol" },
				{ value: "openai", label: "OpenAI", description: "api.kimi.com" },
				{ value: "anthropic", label: "Anthropic", description: "api.moonshot.ai" },
			],
		},
	},

	"providers.openaiWebsockets": {
		type: "enum",
		values: ["auto", "off", "on"] as const,
		default: "auto",
		ui: {
			tab: "providers",
			group: "Protocol",
			label: "OpenAI WebSockets",
			description: "Websocket policy for OpenAI Codex models (auto uses model defaults, on forces, off disables)",
			options: [
				{ value: "auto", label: "Auto", description: "Use model/provider default websocket behavior" },
				{ value: "off", label: "Off", description: "Disable websockets for OpenAI Codex models" },
				{ value: "on", label: "On", description: "Force websockets for OpenAI Codex models" },
			],
		},
	},

	"providers.geminiStreamToolArguments": {
		type: "boolean",
		default: false,
		ui: {
			tab: "providers",
			group: "Protocol",
			label: "Gemini Stream Tool Arguments",
			description:
				"Stream Gemini 3+ tool-call arguments as they are generated on Vertex AI; long calls show progress instead of a silent stream, but are more likely to fail as malformed",
		},
	},

	"providers.cacheWarming": {
		type: "enum",
		values: ["off", "streaming", "idle"] as const,
		default: "idle",
		ui: {
			tab: "providers",
			group: "Protocol",
			label: "Cache Warming",
			description:
				"Re-send the last request with a one-token output budget shortly before its prompt-cache entry expires",
			options: [
				{ value: "off", label: "Off", description: "Disable cache warming" },
				{
					value: "streaming",
					label: "Streaming",
					description: "Protect expensive prefixes during long tool executions; stops when the agent settles",
				},
				{
					value: "idle",
					label: "Idle",
					description: "Also refresh between runs while the expected savings stay above the cost floor",
				},
			],
		},
	},

	"providers.streamFirstEventTimeoutSeconds": {
		type: "number",
		default: -1,
		ui: {
			tab: "providers",
			group: "Timeouts",
			label: "Stream First Event Timeout",
			description:
				"Seconds to wait for the first model stream event; -1 uses provider/env defaults, 0 disables the watchdog",
			options: [
				{ value: "-1", label: "Auto", description: "Use provider defaults and PI_* timeout env vars" },
				{ value: "0", label: "Off", description: "Disable first-event timeout" },
				{ value: "300", label: "5 minutes" },
				{ value: "600", label: "10 minutes" },
				{ value: "1800", label: "30 minutes" },
			],
		},
	},

	"providers.streamIdleTimeoutSeconds": {
		type: "number",
		default: -1,
		ui: {
			tab: "providers",
			group: "Timeouts",
			label: "Stream Idle Timeout",
			description:
				"Seconds a model stream may stay silent between events; -1 uses provider/env defaults, 0 disables the watchdog",
			options: [
				{ value: "-1", label: "Auto", description: "Use provider defaults and PI_* timeout env vars" },
				{ value: "0", label: "Off", description: "Disable idle timeout" },
				{ value: "300", label: "5 minutes" },
				{ value: "600", label: "10 minutes" },
				{ value: "1800", label: "30 minutes" },
			],
		},
	},

	"providers.openrouterVariant": {
		type: "enum",
		values: ["default", "nitro", "floor", "online", "exacto"] as const,
		default: "default",
		ui: {
			tab: "providers",
			group: "Protocol",
			label: "OpenRouter Routing",
			description:
				"Default routing-variant suffix appended to OpenRouter model IDs (overridden when the selector already names a variant)",
			options: [
				{ value: "default", label: "Default", description: "No suffix; use OpenRouter's default routing" },
				{ value: "nitro", label: ":nitro", description: "Prioritize throughput / lowest latency" },
				{ value: "floor", label: ":floor", description: "Prioritize cheapest available provider" },
				{ value: "online", label: ":online", description: "Enable OpenRouter's web-search plugin" },
				{
					value: "exacto",
					label: ":exacto",
					description: "Cherry-picked high-quality providers (only defined for select models)",
				},
			],
		},
	},
	"providers.fetch": {
		type: "enum",
		values: ["auto", "native", "trafilatura", "lynx", "parallel", "jina"] as const,
		default: "auto",
		ui: {
			tab: "providers",
			group: "Services",
			label: "Fetch Provider",
			description: "Reader backend priority for the fetch/read URL tool",
			options: [
				{
					value: "auto",
					label: "Auto",
					description: "Priority: native > trafilatura > lynx > parallel > jina",
				},
				{ value: "native", label: "Native", description: "In-process HTML→Markdown converter (always available)" },
				{ value: "trafilatura", label: "Trafilatura", description: "Auto-installs via uv/pip" },
				{ value: "lynx", label: "Lynx", description: "Requires lynx system package" },
				{ value: "parallel", label: "Parallel", description: "Requires PARALLEL_API_KEY" },
				{ value: "jina", label: "Jina", description: "Uses r.jina.ai reader (JINA_API_KEY optional)" },
			],
		},
	},
	// Codex saved rate-limit resets (auto-redeem)
	"codexResets.autoRedeem": {
		type: "enum",
		values: ["unset", "yes", "no"] as const,
		default: "unset" as const,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Codex Auto-Redeem Saved Resets",
			description:
				"Spend saved Codex rate-limit resets automatically: restore an account blocked by an exhausted 5h or weekly window when a turn is stuck and no other account can take over, and salvage credits that are about to expire. unset asks before the first spend, yes spends without prompting, and no disables both checks.",
			options: [
				{
					value: "unset",
					label: "Unset",
					description: "Check eligibility, then ask before spending the first saved reset.",
				},
				{ value: "yes", label: "Yes", description: "Spend eligible saved resets without prompting." },
				{ value: "no", label: "No", description: "Do not run the saved-reset auto-redeem check." },
			],
		},
	},
	"codexResets.minBlockedMinutes": {
		type: "number",
		default: 60,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Codex Auto-Redeem Min Block",
			description:
				"Only auto-redeem when the natural unblock — the latest reset among the exhausted 5h/weekly windows — is at least this many minutes away (don't spend a scarce credit to save a short wait). Raise it (e.g. 360) to ignore 5h-only blocks.",
		},
	},
	"codexResets.keepCredits": {
		type: "number",
		default: 0,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Codex Auto-Redeem Reserve",
			description:
				"Never auto-spend below this many saved resets (0 = the last credit may be spent automatically). Credits about to expire are exempt — a reserved credit that expires preserves nothing.",
		},
	},
	"codexResets.salvageHorizonHours": {
		type: "number",
		default: 12,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Codex Reset Salvage Horizon",
			description:
				"Spend a saved Codex reset automatically when it would otherwise expire within this many hours and either chat window (5h or weekly) has meaningful usage to restore (0 disables expiry salvage).",
		},
	},
	"provider.appendOnlyContext": {
		type: "enum",
		values: ["auto", "on", "off"] as const,
		default: "auto",
		ui: {
			tab: "providers",
			group: "Protocol",
			label: "Append-Only Context",
			description:
				"Cache system prompt + tool specs and keep an append-only message log so provider prefix caches (DeepSeek, Xiaomi/SGLang, Anthropic) hit at maximum rate. Auto enables for known prefix-cache providers.",
			options: [
				{ value: "auto", label: "Auto", description: "Enable for known prefix-cache providers (recommended)" },
				{ value: "on", label: "On", description: "Always enable append-only context" },
				{ value: "off", label: "Off", description: "Disable append-only context" },
			],
		},
	},

	// Exa
	"exa.enabled": {
		type: "boolean",
		default: true,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Exa",
			description: "Enable the Exa web search provider",
		},
	},

	"exa.searchDelayMs": {
		type: "number",
		default: 1_000,
		ui: {
			tab: "providers",
			group: "Services",
			label: "Exa Search Delay",
			description: "Minimum delay between Exa web search requests in milliseconds; set 0 to disable pacing",
		},
	},

	// SearXNG
	"searxng.endpoint": {
		type: "string",
		default: undefined,
		ui: {
			tab: "providers",
			group: "Services",
			label: "SearXNG Endpoint",
			description: "Base URL of a self-hosted SearXNG instance used for web search",
			inputKind: "url",
			placeholder: "http://127.0.0.1:8080",
		},
	},

	"searxng.token": {
		type: "string",
		default: undefined,
		credential: true,
	},

	"searxng.basicUsername": {
		type: "string",
		default: undefined,
	},

	"searxng.basicPassword": {
		type: "string",
		default: undefined,
		credential: true,
	},

	"searxng.categories": {
		type: "string",
		default: undefined,
	},

	"searxng.engines": {
		type: "string",
		default: undefined,
	},

	"searxng.language": {
		type: "string",
		default: undefined,
	},

	"searxng.safesearch": {
		type: "number",
		default: undefined,
	},

	"commit.mapReduceEnabled": { type: "boolean", default: true },

	"commit.mapReduceMinFiles": { type: "number", default: 4 },

	"commit.mapReduceMaxFileTokens": { type: "number", default: 50000 },

	"commit.mapReduceTimeoutMs": { type: "number", default: 120000 },

	"commit.mapReduceMaxConcurrency": { type: "number", default: 5 },

	"commit.changelogMaxDiffChars": { type: "number", default: 120000 },

	"extensionHandlers.toolCallTimeoutMs": {
		type: "number",
		default: 30_000,
		ui: {
			tab: "tools",
			group: "Extensions",
			label: "Tool Call Handler Timeout (ms)",
			description:
				"Positive finite active-work timeout for extension tool_call handlers; invalid values use 30000ms, and time awaiting MusePi-owned dialogs does not count",
		},
	},

	// Manual-push destination for `musepi grievances push` — the ONLY push
	// path left after the omp auto-QA chain was removed. No default endpoint:
	// unconfigured means push refuses rather than shipping anywhere. No `ui`
	// block: this key is not rendered in settings surfaces.
	"dev.autoqaPush.endpoint": {
		type: "string",
		default: undefined,
	},

	"dev.autoqaPush.token": {
		type: "string",
		default: undefined,
		credential: true,
	},

	"gc.blobs": { type: "boolean", default: true },

	"gc.compress": { type: "boolean", default: true },

	"gc.spills": { type: "boolean", default: true },

	"gc.archive": { type: "boolean", default: true },

	"gc.wal": { type: "boolean", default: true },

	"gc.reports": { type: "boolean", default: true },

	"gc.logs": { type: "boolean", default: true },

	"gc.tmpSessions": { type: "boolean", default: true },

	"gc.autoRun": { type: "boolean", default: true },

	"gc.autoIntervalHours": { type: "number", default: 24 },

	"gc.compressAfterDays": { type: "number", default: 7 },

	"gc.compressMinBytes": { type: "number", default: 4096 },

	"gc.spillRetentionDays": { type: "number", default: 30 },

	"gc.coldArchiveAfterDays": { type: "number", default: 30 },

	"gc.retainNewestGlobal": { type: "number", default: 20 },

	"gc.retainNewestPerCwd": { type: "number", default: 10 },

	"gc.reportRetentionDays": { type: "number", default: 30 },

	"gc.logRetentionDays": { type: "number", default: 5 },

	"gc.tmpSessionRetentionHours": { type: "number", default: 168 },

	"thinkingBudgets.minimal": { type: "number", default: 1024 },

	"thinkingBudgets.low": { type: "number", default: 2048 },

	"thinkingBudgets.medium": { type: "number", default: 8192 },

	"thinkingBudgets.high": { type: "number", default: 16384 },

	"thinkingBudgets.xhigh": { type: "number", default: 32768 },

	"thinkingBudgets.max": { type: "number", default: 32768 },
} as const;

// ── Core descriptors ───────────────────────────────────────────────────────
// Seed the registry before any consumer reads it: the module body below only
// declares types and accessors, so registration here precedes every import site.
settingsRegistry.registerMany(
	Object.entries(SETTINGS_SCHEMA).map(([key, def]) => {
		const entry = def as {
			type: SettingDescriptor["type"];
			default: unknown;
			values?: readonly string[];
			ui?: SettingDescriptor["ui"];
			credential?: boolean;
		};
		const descriptor: SettingDescriptor = { key, type: entry.type, default: entry.default };
		if (entry.values) descriptor.values = entry.values;
		if (entry.ui) descriptor.ui = entry.ui;
		if (entry.credential === true) descriptor.credential = true;
		return descriptor;
	}),
	"core",
);

// ═══════════════════════════════════════════════════════════════════════════
// Type Inference
// ═══════════════════════════════════════════════════════════════════════════

type Schema = typeof SETTINGS_SCHEMA;

/** All valid setting paths */
export type SettingPath = keyof Schema;

/** Infer the value type for a setting path */
export type SettingValue<P extends SettingPath> = Schema[P] extends { type: "boolean"; default: undefined }
	? boolean | undefined
	: Schema[P] extends { type: "boolean" }
		? boolean
		: Schema[P] extends { type: "string" }
			? string | undefined
			: Schema[P] extends { type: "number"; default: undefined }
				? number | undefined
				: Schema[P] extends { type: "number" }
					? number
					: Schema[P] extends { type: "enum"; values: infer V }
						? V extends readonly string[]
							? V[number]
							: never
						: Schema[P] extends { type: "array"; default: undefined }
							? string[] | undefined
							: Schema[P] extends { type: "array"; default: infer D }
								? D
								: Schema[P] extends { type: "record"; default: infer D }
									? D
									: never;

/** Get the default value for a setting path */
export function getDefault<P extends SettingPath>(path: P | string): SettingValue<P> {
	const descriptor = settingsRegistry.get(path);
	const core = (SETTINGS_SCHEMA as Record<string, { default?: unknown } | undefined>)[path]?.default;
	return (descriptor?.default ?? core) as SettingValue<P>;
}

/** Check if a path has UI metadata (should appear in settings panel) */
export function hasUi(path: string): boolean {
	return settingsRegistry.get(path)?.ui !== undefined;
}

/**
 * Whether a setting holds a credential and must never be printed or exported
 * without an explicit request. Drives both CLI redaction and settings-panel
 * masking, so the two cannot disagree.
 */
export function isCredential(path: string): boolean {
	const descriptor = settingsRegistry.get(path);
	if (descriptor?.credential === true) return true;
	if (descriptor) return descriptor.ui?.secret === true;
	const def = SETTINGS_SCHEMA[path as SettingPath];
	if ("credential" in def && def.credential === true) return true;
	// `ui.secret` predates this marker and still means "never display". Reading
	// both here keeps ONE accessor, so the two spellings cannot produce
	// different behaviour on different surfaces.
	return getUi(path)?.secret === true;
}

/** Get UI metadata for a path (undefined if no UI) */
export function getUi(path: string): AnyUiMetadata | undefined {
	return settingsRegistry.get(path)?.ui as AnyUiMetadata | undefined;
}

/** Get all paths for a specific tab */
export function getPathsForTab(tab: SettingTab): SettingPath[] {
	return settingsRegistry.pathsForTab(tab) as SettingPath[];
}

/** All paths marked `ui.tuiOnly` — settings that only affect the terminal
 *  interface (TUI).
 *
 *  No longer feeds the GUI-session system prompt: that note used to enumerate
 *  every one of these keys (~40 paths, ~250 tokens per request) and was cut
 *  back to a one-line marker (issue #40). The GUI settings renderer does not
 *  need this either — it reads the `ui.tuiOnly` flag straight off the RPC
 *  schema and badges those rows (`SchemaSettings.tsx`). Kept as the single
 *  source of truth for "which settings are TUI-only" so a future consumer
 *  (e.g. a settings-panel filter or a CLI `--tui-only` listing) has one place
 *  to ask instead of re-deriving it from SETTINGS_SCHEMA. */
export function tuiOnlySettingKeys(): SettingPath[] {
	return settingsRegistry.keys().filter(path => getUi(path)?.tuiOnly === true) as SettingPath[];
}

/** Get the type of a setting */
export function getType(path: string): SettingDef["type"] {
	const descriptor = settingsRegistry.get(path);
	if (descriptor) return descriptor.type as SettingDef["type"];
	return SETTINGS_SCHEMA[path as SettingPath].type as SettingDef["type"];
}

/** Get enum values for an enum setting. `memory.backend` also accepts ids a
 *  plugin contributed, so its list is composed from the provider registry. */
export function getEnumValues(path: string): readonly string[] | undefined {
	const descriptor = settingsRegistry.get(path);
	const values =
		descriptor?.values ??
		(SETTINGS_SCHEMA[path as SettingPath] as { values?: readonly string[] } | undefined)?.values;
	if (!values) return undefined;
	return path === "memory.backend" ? memoryBackendIds(values) : values;
}

// ═══════════════════════════════════════════════════════════════════════════
// Derived Types from Schema
// ═══════════════════════════════════════════════════════════════════════════

/** Status line preset - derived from schema */
export type StatusLinePreset = SettingValue<"statusLine.preset">;

/** Status line separator style - derived from schema */
export type StatusLineSeparatorStyle = SettingValue<"statusLine.separator">;

/** Tree selector filter mode - derived from schema */
export type TreeFilterMode = SettingValue<"treeFilterMode">;

/** Personality preset - derived from schema */
export type Personality = SettingValue<"personality">;

// ═══════════════════════════════════════════════════════════════════════════
// Typed Group Definitions
// ═══════════════════════════════════════════════════════════════════════════

export interface CompactionSettings {
	enabled: boolean;
	methodOrder: CompactionMethod[];
	thresholdPercent: number;
	thresholdTokens: number;
	/** A model entry's token base standing in for the window; never configured directly. */
	baseWindowTokens?: number;
	reserveTokens: number | undefined;
	keepRecentTokens: number;
	midTurnEnabled: boolean;
	asyncEnabled: boolean;
	/** Skip background pre-compaction once the last response's prompt cache has gone cold. */
	speculationCacheGuard: boolean;
	modelThresholdsEnabled: boolean;
	modelThresholds: Record<string, number | string | null>;
	experimentalContextManagement: boolean;
	handoffSaveToDisk: boolean;
	autoContinue: boolean;
	remoteEndpoint: string | undefined;
	remoteStreamingV2Enabled: boolean;
	v2RetainedMessageBudget: number;
	idleEnabled: boolean;
	idleThresholdTokens: number;
	idleTimeoutSeconds: number;
	supersedeReads: boolean;
	dropUseless: boolean;
}

export interface RecapSettings {
	enabled: boolean;
	idleSeconds: number;
}

export interface TitleSettings {
	refreshOnReplan: boolean;
}

export interface ContextPromotionSettings {
	enabled: boolean;
}
export interface RetrySettings {
	enabled: boolean;
	maxRetries: number;
	baseDelayMs: number;
	maxDelayMs: number;
	modelFallback: boolean;
	usageAwareFallback: boolean;
	usageReservePct: number;
	usageReservePolicy: "confirm" | "auto" | "fail-closed";
}

export interface MemoriesSettings {
	enabled: boolean;
	maxRolloutsPerStartup: number;
	maxRolloutAgeDays: number;
	minRolloutIdleHours: number;
	threadScanLimit: number;
	maxRawMemoriesForGlobal: number;
	stage1Concurrency: number;
	stage1LeaseSeconds: number;
	stage1RetryDelaySeconds: number;
	phase2LeaseSeconds: number;
	phase2RetryDelaySeconds: number;
	phase2HeartbeatSeconds: number;
	rolloutPayloadPercent: number;
	fallbackTokenLimit: number;
	summaryInjectionTokenLimit: number;
}

export interface TodoCompletionSettings {
	enabled: boolean;
	maxReminders: number;
}

export interface BranchSummarySettings {
	enabled: boolean;
	reserveTokens: number;
}

export interface SkillsSettings {
	enabled?: boolean;
	enableSkillCommands?: boolean;
	enableCodexUser?: boolean;
	enableClaudeUser?: boolean;
	enableClaudeProject?: boolean;
	enablePiUser?: boolean;
	enablePiProject?: boolean;
	enableAgentsUser?: boolean;
	enableAgentsProject?: boolean;
	customDirectories?: string[];
	ignoredSkills?: string[];
	includeSkills?: string[];
	disabledExtensions?: string[];
	enabledOptionalExtensions?: string[];
}

export interface CommitSettings {
	mapReduceEnabled: boolean;
	mapReduceMinFiles: number;
	mapReduceMaxFileTokens: number;
	mapReduceTimeoutMs: number;
	mapReduceMaxConcurrency: number;
	changelogMaxDiffChars: number;
}

export interface TtsrSettings {
	enabled: boolean;
	contextMode: "discard" | "keep";
	interruptMode: "never" | "prose-only" | "tool-only" | "always";
	repeatMode: "once" | "after-gap";
	repeatGap: number;
	/** Bucketing-only (read by bucketRules, not the TtsrManager). */
	builtinRules?: boolean;
	/** Bucketing-only (read by bucketRules, not the TtsrManager). */
	disabledRules?: string[];
}

export interface ExaSettings {
	enabled: boolean;
	searchDelayMs: number;
}

export interface StatusLineSettings {
	preset: StatusLinePreset;
	separator: StatusLineSeparatorStyle;
	showHookStatus: boolean;
	leftSegments: StatusLineSegmentId[];
	rightSegments: StatusLineSegmentId[];
	segmentOptions: Record<string, unknown>;
}

export interface ThinkingBudgetsSettings {
	minimal: number;
	low: number;
	medium: number;
	high: number;
	xhigh: number;
	max: number;
}

export interface SttSettings {
	enabled: boolean;
	language: string | undefined;
	modelName: string;
	streaming: boolean;
}

export interface BashInterceptorRule {
	pattern: string;
	flags?: string;
	tool: string;
	message: string;
	allowSubcommands?: string[];
}

export interface ShellMinimizerSettings {
	enabled: boolean;
	settingsPath: string | undefined;
	only: string[];
	except: string[];
	maxCaptureBytes: number;
	sourceOutlineLevel: "default" | "aggressive";
	legacyFilters: boolean | undefined;
}
export type CodexAutoRedeemMode = "unset" | "yes" | "no";

export interface CodexResetsSettings {
	autoRedeem: CodexAutoRedeemMode;
	minBlockedMinutes: number;
	keepCredits: number;
	salvageHorizonHours: number;
}

export interface GcSettings {
	blobs: boolean;
	compress: boolean;
	spills: boolean;
	archive: boolean;
	wal: boolean;
	autoRun: boolean;
	autoIntervalHours: number;
	compressAfterDays: number;
	compressMinBytes: number;
	spillRetentionDays: number;
	coldArchiveAfterDays: number;
	retainNewestGlobal: number;
	retainNewestPerCwd: number;
}

/** Map group prefix -> typed settings interface */
export interface GroupTypeMap {
	compaction: CompactionSettings;
	recap: RecapSettings;
	title: TitleSettings;
	contextPromotion: ContextPromotionSettings;
	retry: RetrySettings;
	memories: MemoriesSettings;
	branchSummary: BranchSummarySettings;
	skills: SkillsSettings;
	commit: CommitSettings;
	ttsr: TtsrSettings;
	exa: ExaSettings;
	statusLine: StatusLineSettings;
	thinkingBudgets: ThinkingBudgetsSettings;
	stt: SttSettings;
	modelRoles: Record<string, string>;
	modelTags: ModelTagsSettings;
	cycleOrder: string[];
	shellMinimizer: ShellMinimizerSettings;
	codexResets: CodexResetsSettings;
	gc: GcSettings;
}

export type GroupPrefix = keyof GroupTypeMap;
