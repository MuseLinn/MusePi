/**
 * Frozen host module table for compiled extension components.
 *
 * A compiled component is a standalone ESM bundle: anything imported from the
 * app would otherwise be copied into that bundle. Copies are harmless for pure
 * helpers, but React context and module-level state must be ONE instance across
 * the shell and every plugin — a second copy reads its own default context (a
 * plugin's confirm silently resolves `false`), subscribes to its own toast
 * store, or owns a second floating-menu mutex.
 *
 * The compiler resolves a matching import to `window.MusePiHostModules[key]`
 * instead of bundling it. Add an entry here when identity must be shared (one
 * React context / module-level store) OR when one shared renderer dominates
 * every plugin artifact's bundle: the host's instance keeps its dependency
 * stack (markdown → math/diagram, brand-icon → icon/UI barrels) out of all
 * compiled plugins. Pure leaf helpers stay bundled. `path` matches a relative
 * app import by normalized suffix (`../lib/action-toast`), `specifier` matches
 * an exact bare import.
 */
export interface ExtensionHostModuleDeclaration {
	/** Key in `window.MusePiHostModules`. */
	readonly key: string;
	/** Relative app module path, without extension. */
	readonly path?: string;
	/** Exact bare package specifier. */
	readonly specifier?: string;
}

/**
 * Single authority for compiler externals and the renderer's exposed table.
 * Keep the list minimal: every entry is a module whose identity the host
 * promises to every compiled plugin.
 */
export const EXTENSION_HOST_MODULES = [
	{ key: "prompt-dialog", path: "lib/prompt-dialog" },
	{ key: "managed-browser-host", path: "lib/managed-browser-host" },
	{ key: "action-toast", path: "lib/action-toast" },
	/** The preload bridge. A compiled panel that opens a native picker must use
	 *  the shell's one Electron API object, not a bundled copy that assumes a
	 *  different preload surface. */
	{ key: "electron", path: "lib/electron" },
	/** The motion preference: the shell, the companion window and every avatar
	 *  resolve it, and a settings toggle has to reach all three at once. */
	{ key: "motion-pref", path: "lib/motion-pref" },
	{ key: "file-workspace", path: "lib/file-workspace" },
	{ key: "floating-menu", path: "lib/use-floating-menu" },
	{ key: "update-ux", path: "lib/update-ux" },
	{ key: "tooltips", path: "lib/tooltips" },
	{ key: "slot-host", path: "lib/slot-host" },
	/** The mount engine, registry subscription and pure selection moved to
	 *  client-core; surfaces compiled from packages import those subpaths
	 *  directly. Each subpath has its own key naming its own module namespace
	 *  (published from the same module graph the desktop shim re-exports, so
	 *  there is still ONE engine, ONE registry store and ONE selector table),
	 *  rather than folding four import spellings onto the desktop shim's key:
	 *  the shim's flat bindings object is a different module from the three
	 *  client-core modules. A key is one published namespace; four spellings
	 *  under one key made every consumer share the same window slot while the
	 *  table read as four declarations of one key. */
	{ key: "slot-host-engine", specifier: "@musepi/client-core/src/lib/slot-host-engine" },
	{ key: "slot-registry", specifier: "@musepi/client-core/src/lib/slot-registry" },
	{ key: "slot-core", specifier: "@musepi/client-core/src/lib/slot-core" },
	/** The unified input card: the chat-view plugin's composer seat and the
	 *  host must render the SAME component module (one copy of its hooks and
	 *  state wiring), and the artifact must not re-bundle it. */
	{ key: "composer", path: "components/Composer" },
	/** Identity avatars: a compiled panel shows the same face the shell does,
	 *  seeded the same way, instead of bundling a second generator. */
	{ key: "avatars", path: "components/avatar-presets" },
	/** The state-aware avatar: a panel that draws an agent's face needs the same
	 *  component the chat uses, or a bot's expression in the lane would not
	 *  follow its state in the conversation. */
	{ key: "agent-avatar", path: "components/AgentAvatar" },
	/** The presence contract those avatars read. `AgentSignals` is the one
	 *  vocabulary every renderer projects from, so a lane deriving it must bind
	 *  this module rather than carry a second copy of the same projection —
	 *  two copies would be two answers to "what does `tool` mean". */
	{ key: "agent-signals", path: "lib/agent-signals" },
	/** The lane-role contract and its synchronous open seeds. The compiled
	 *  bot-lane panel calls `seedAgentRole` for the session it just created
	 *  before the shell switches to it; the shell's `peekAgentRoleSeed` reads
	 *  the SAME module-level seed map. A bundled copy of `agent-role` in the
	 *  panel left the seed invisible to the shell, so the new bot chat's first
	 *  frame fell back to `coder` and the lane sync had no seed to follow. */
	{ key: "agent-role", path: "lib/agent-role" },
	/** How an identity's `avatar` string resolves to a face. The lane, the room
	 *  capsule and the settings preview all draw the same bot, so they must all
	 *  read the one grammar; a bundled copy per surface would let a bot look
	 *  like two different bots on two screens. */
	{ key: "bot-face", path: "lib/bot-face" },
	/** An uploaded photo face's bytes, fetched once and cached module-wide. The
	 *  lane, the manage pane and the chat island must read the ONE cache, or an
	 *  upload in one surface leaves a stale letter disc on another. */
	{ key: "bot-photo", path: "lib/bot-photo" },
	/** Bot identity import/export grammar: the lane, the first-run page and the
	 *  settings dialog all read files through it, and a bundled copy per surface
	 *  would let one entry point accept a file another rejects. */
	{ key: "bot-identity", path: "lib/bot-identity" },
	/** Shared-element transitions: a compiled panel that morphs an element must
	 *  run through the shell's one suppression and lifecycle helper, not a
	 *  bundled copy that fights it. */
	{ key: "view-transition", path: "lib/view-transition" },
	/** The modal dialog shell: six plugins import it, and its focus trap reads
	 *  ONE `useModalFocus` stack — a bundled copy per plugin gave each its own
	 *  idea of which dialog is on top, so Escape closed the wrong one. */
	{ key: "dialog-frame", path: "components/DialogFrame" },
	{ key: "monaco-runtime", path: "lib/monaco-runtime" },
	{ key: "monaco-lsp", path: "lib/monaco-lsp" },
	{ key: "voice", path: "lib/voice" },
	{ key: "panel-maximize", path: "lib/panel-maximize" },
	{ key: "suggestions", path: "lib/suggestions" },
	/** Shared scrollbar-skin registry: the overlay may run inside a compiled
	 *  plugin bundle, and it must read the SAME contributed/imported catalog
	 *  the appearance picker writes. */
	{ key: "scrollbar-skins", specifier: "@musepi/client-ui-theme/skins" },
	/** Shared motion preset & classic effect registries (curves + landing effects). */
	{ key: "client-motion", specifier: "@musepi/client-motion" },
	{ key: "motion-presets", specifier: "@musepi/client-motion/effects" },
	/** Shared send-flight pending handoff & active flight registry across
	 *  HeroComposer, SessionComposer, ChatView, and Transcript. */
	{ key: "send-flight", path: "lib/send-flight" },
	{ key: "seasonal-touches", path: "lib/seasonal-touches" },
	/** Shared task-center nav store: a compiled sidebar panel must read the
	 *  SAME snapshot the page publishes, not a bundled copy of the store. */
	{ key: "task-nav", path: "lib/scheduled-task-nav" },
	/** Shared capability-center nav store: the compiled main.capability page
	 *  publishes the tab/counts and the compiled sidebar.panel.capability
	 *  panel reads them; both must bind the ONE host instance. */
	{ key: "capability-nav", path: "lib/capability-nav" },
	{ key: "client-core", specifier: "@musepi/client-core" },
	/** The transcript renderer: several plugin surfaces (panel, settings,
	 *  side sessions) render it; bundled per plugin it carried its own copy of
	 *  the markdown/math/diagram stack (katex, mermaid, emoji data), the
	 *  largest repeated chunk in every plugin artifact. The shell binds its
	 *  one instance so the compiled surfaces render the host's transcript.
	 *  A `path` rule (not a bare specifier) also covers the deep import from
	 *  sibling UI packages, which is the spelling every consumer uses. */
	{ key: "transcript", path: "components/transcript/Transcript" },
	/** The markdown renderer keeps the math/diagram stack (katex, mermaid,
	 *  emoji data) behind it; tool views and cards import it through the
	 *  tool-render registry. Sharing the shell's instance keeps that stack
	 *  out of every plugin artifact. */
	{ key: "transcript-markdown", path: "components/transcript/Markdown" },
	/** The brand-icon lookup imports ~40 @lobehub/icons entries; each entry's
	 *  Avatar pulls the @lobehub/ui barrel (Markdown/Mermaid/syntax stack) into
	 *  every plugin that renders a model/provider badge. One host instance
	 *  keeps that chain out of the compiled artifacts. */
	{ key: "model-brand-icon", path: "components/model-brand-icon" },
	/** Brand glyph for foreign session sources: imports the @lobehub/icons
	 *  barrel (whose entries pull the @lobehub/ui barrel), the other half of
	 *  that chain. One host instance keeps the whole stack out of plugins. */
	{ key: "source-glyph", path: "components/source-glyph" },
	/** The composer's state-aware avatar component: the same instance the
	 *  `agent-avatar` key exposes, reached by sibling packages through the
	 *  package specifier (the app-relative path rule does not match it).
	 *  Bundled, it carried the Aora avatar engine into every plugin that
	 *  renders a room, bot lane or message face. */
	{ key: "composer-agent-avatar", specifier: "@musepi/client-ui-composer/src/composer/AgentAvatar" },
	/** The avatar preset list sibling packages import by package specifier
	 *  (the same instance the `avatars` key exposes to app-relative imports);
	 *  its own imports reach the Aora avatar engine, which otherwise rides
	 *  into every plugin that shows a bot or room face. */
	{ key: "composer-avatars", specifier: "@musepi/client-ui-composer/src/composer/avatar-presets" },
	{ key: "i18n", specifier: "@musepi/client-core/src/i18n" },
	/** The sibling locale packages import useLocale from here, not from the
	 *  client-core i18n re-export; **as the host's instance** it also reads the
	 *  host's shared locale store instead of a bundled copy's private state. */
	{ key: "i18n-use-locale", specifier: "@musepi/client-locale/use-locale" },
	/** The notification history store: the bell, the inbox page and the shell
	 *  must read/write ONE list. Their deep import bundled a private copy
	 *  initialized from the localStorage snapshot, so the centre and the
	 *  inbox drifted to different truths (empty sheet over a full inbox). */
	{ key: "notification-history", specifier: "@musepi/client-core/src/lib/notification-history" },
	/** Staged image region annotations shared between ChatView / HeroComposer
	 *  and the compiled file-workspace plugin preview. */
	{ key: "image-annotations", specifier: "@musepi/client-core/src/lib/image-annotations" },
	/** Per-session `/btw` side-question store shared between the floating card
	 *  (chat-view) and the docked right-panel tab without globalThis bypasses. */
	{ key: "btw-store", specifier: "@musepi/client-core/src/lib/btw-store" },
	/** Live pending-request mirrors (secret, connector, MCP auth, mail, handoff)
	 *  written by the shell and read by the compiled notification-center plugin. */
	{ key: "notification-requests", specifier: "@musepi/client-core/src/lib/notification-requests" },
	/** Announced dev-server URLs written by the header dev runner and read by
	 *  the compiled browser-ui start page. */
	{ key: "dev-server-announced", specifier: "@musepi/client-core/src/lib/dev-server-announced" },
	/** Aora avatar renderer: pulls @aora-bot/engine (~2.1 MB raw) + @aora-bot/react.
	 *  Matched by `composer/AoraAvatar` path suffix so both bare specifier and
	 *  relative `./AoraAvatar` imports from CompanionArt resolve to the host. */
	{ key: "composer-aora-avatar", path: "composer/AoraAvatar" },
	/** SketchPad drawing overlay: pulls konva + react-reconciler (~1.1 MB raw)
	 *  into file-workspace, chat-view and panel when bundled per plugin. */
	{ key: "sketch-pad", path: "composer/SketchPad" },
	/** KaTeX math renderer (~1.66 MB raw) plus its single-shot CSS loader flag. */
	{ key: "transcript-math", path: "components/transcript/math" },
	/** Markdown-to-DOCX exporter: its dynamic `import("docx")` (~985 KB raw) is
	 *  inlined into single-file plugin builds unless delegated to the split host. */
	{ key: "markdown-docx", path: "lib/markdown-docx" },
	/** Heavy file-preview engines (PDFium, docx-preview, xlsx): delegated here
	 *  so the split host serves them on demand instead of inlining megabytes
	 *  into `file-workspace-page.js`. */
	{ key: "file-preview-loaders", path: "lib/file-preview-loaders" },
	/** Shared SVG icon sprite dictionary (~112 KB raw, already in the desktop
	 *  renderer bundle; previously duplicated into 56/66 compiled plugins). */
	{ key: "oc-icons-sprite", path: "oc-icons/sprite" },
	/** Drag-and-drop runtime (~102 KB raw, already in the desktop renderer
	 *  bundle; previously duplicated into 16/66 compiled plugins). */
	{ key: "dnd-kit-core", specifier: "@dnd-kit/core" },
	/** Task-card style preview pulls `ToolView` and `taskRenderer` into every
	 *  settings plugin using `ui-settings-form` (~470 KB duplicated per plugin).
	 *  Sharing the host's one instance keeps the tool-render stack out of them. */
	{ key: "tool-view", path: "tool-render/ToolView" },
	{ key: "tool-task", path: "tool-render/tools/task" },
] as const satisfies readonly ExtensionHostModuleDeclaration[];

/** One table key. */
export type ExtensionHostModuleKey = (typeof EXTENSION_HOST_MODULES)[number]["key"];

const MODULE_EXTENSION = /\.(?:tsx?|m?js|cjs)$/;

/** client-core sources reach their own i18n through relative imports, so the
 *  importer's location is what establishes identity. */
const CLIENT_CORE_I18N_KEY = "i18n";
const CLIENT_CORE_I18N_SUFFIX = "/i18n";
const CLIENT_CORE_SRC_SEGMENT = "/client-core/src/";
const CLIENT_LOCALE_PKG_SPECIFIERS = new Set(["@musepi/client-locale", "@musepi/client-locale/client"]);
const CLIENT_LOCALE_SRC_SUFFIX = "/client/locale/src/client";

function normalize(request: string): string {
	const path = request.split(/[?#]/)[0] ?? request;
	return path
		.replace(/\\/g, "/")
		.replace(MODULE_EXTENSION, "")
		.replace(/\/index$/, "")
		.replace(/\/+$/, "");
}

/**
 * Collapse `.` / `..` segments in an app-relative path (no Node `path` here:
 * this module is shared with the renderer bundle).
 */
function collapseSegments(value: string): string {
	const out: string[] = [];
	for (const segment of value.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") out.pop();
		else out.push(segment);
	}
	return out.join("/");
}

/**
 * Resolve an import request to a host module key.
 *
 * Relative requests match by path suffix because a plugin may sit at any
 * directory depth (`../lib/x`, `../../lib/x`). A sibling import from another
 * module inside `lib` (`./x`) is the same module identity, so it resolves to
 * the `lib/x` entry when the importer lives under a `lib` directory; any other
 * sibling import resolves against the importer's directory so a bundle can
 * own a shared module in its own folder (`ui-theme/settings.tsx` → `./skins`).
 * Bare requests match exactly. Returns undefined when the import stays bundled.
 */
export function matchExtensionHostModule(request: string, importer?: string): ExtensionHostModuleKey | undefined {
	const normalized = normalize(request);
	const normalizedImporter = importer === undefined ? undefined : normalize(importer);
	// A relative `../i18n` is only the shared module when the importer lives
	// inside client-core: another package's `../i18n` is a different module
	// and must keep its own copy.
	if (CLIENT_LOCALE_PKG_SPECIFIERS.has(normalized)) {
		return CLIENT_CORE_I18N_KEY;
	}
	if (normalized.endsWith(CLIENT_CORE_I18N_SUFFIX) && normalizedImporter?.includes(CLIENT_CORE_SRC_SEGMENT)) {
		return CLIENT_CORE_I18N_KEY;
	}
	const candidates = [normalized];
	if (normalized.startsWith("./") && normalizedImporter?.includes("/lib/")) {
		candidates.push(`lib/${normalized.slice(2)}`);
	}
	if (normalized.startsWith(".") && normalizedImporter !== undefined) {
		const dir = normalizedImporter.slice(0, normalizedImporter.lastIndexOf("/"));
		if (dir.length > 0) candidates.push(collapseSegments(`${dir}/${normalized}`));
	}
	if (candidates.some(candidate => candidate.endsWith(CLIENT_LOCALE_SRC_SUFFIX))) {
		return CLIENT_CORE_I18N_KEY;
	}
	for (const entry of EXTENSION_HOST_MODULES) {
		if ("specifier" in entry && entry.specifier !== undefined) {
			if (normalized === entry.specifier) return entry.key;
			continue;
		}
		const path = (entry as { path?: string }).path;
		if (path === undefined) continue;
		if (candidates.some(candidate => candidate === path || candidate.endsWith(`/${path}`))) return entry.key;
	}
	return undefined;
}
