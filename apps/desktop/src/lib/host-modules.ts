import * as dndKitCore from "@dnd-kit/core";
import * as clientCore from "@musepi/client-core";
import * as modelBrandIcon from "@musepi/client-core/src/components/model-brand-icon";
import * as sourceGlyph from "@musepi/client-core/src/components/source-glyph";
import * as transcriptMarkdown from "@musepi/client-core/src/components/transcript/Markdown";
import * as transcriptMath from "@musepi/client-core/src/components/transcript/math";
import * as transcript from "@musepi/client-core/src/components/transcript/Transcript";
import * as clientCoreI18n from "@musepi/client-core/src/i18n/index.js";
import * as actionToast from "@musepi/client-core/src/lib/action-toast";
import * as agentRole from "@musepi/client-core/src/lib/agent-role";
import * as agentSignals from "@musepi/client-core/src/lib/agent-signals";
import * as botFace from "@musepi/client-core/src/lib/bot-face";
import * as botIdentity from "@musepi/client-core/src/lib/bot-identity";
import * as botPhoto from "@musepi/client-core/src/lib/bot-photo";
import * as btwStore from "@musepi/client-core/src/lib/btw-store";
import * as capabilityNav from "@musepi/client-core/src/lib/capability-nav";
import * as devServerAnnounced from "@musepi/client-core/src/lib/dev-server-announced";
import * as fileWorkspace from "@musepi/client-core/src/lib/file-workspace";
import * as imageAnnotations from "@musepi/client-core/src/lib/image-annotations";
import * as managedBrowserHost from "@musepi/client-core/src/lib/managed-browser-host";
import * as notificationHistory from "@musepi/client-core/src/lib/notification-history";
import * as notificationRequests from "@musepi/client-core/src/lib/notification-requests";
import * as panelMaximize from "@musepi/client-core/src/lib/panel-maximize";
import * as promptDialog from "@musepi/client-core/src/lib/prompt-dialog";
import * as scheduledTaskNav from "@musepi/client-core/src/lib/scheduled-task-nav";
import * as sendFlight from "@musepi/client-core/src/lib/send-flight";
import * as slotCore from "@musepi/client-core/src/lib/slot-core";
import * as slotHostEngine from "@musepi/client-core/src/lib/slot-host-engine";
import * as slotRegistry from "@musepi/client-core/src/lib/slot-registry";
import * as suggestions from "@musepi/client-core/src/lib/suggestions";
import * as tooltips from "@musepi/client-core/src/lib/tooltips";
import * as updateUx from "@musepi/client-core/src/lib/update-ux";
import * as viewTransition from "@musepi/client-core/src/lib/view-transition";
import * as voice from "@musepi/client-core/src/lib/voice";
import * as toolView from "@musepi/client-core/src/tool-render/ToolView";
import * as toolTask from "@musepi/client-core/src/tool-render/tools/task";
import * as clientLocale from "@musepi/client-locale/use-locale";
import * as clientMotion from "@musepi/client-motion";
import * as motionPresets from "@musepi/client-motion/effects";
import * as agentAvatar from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import * as aoraAvatar from "@musepi/client-ui-composer/src/composer/AoraAvatar";
import * as avatars from "@musepi/client-ui-composer/src/composer/avatar-presets";
import * as sketchPad from "@musepi/client-ui-composer/src/composer/SketchPad";
import * as dialogFrame from "@musepi/client-ui-primitives";
import * as seasonalTouches from "@musepi/client-ui-primitives";
import * as useFloatingMenu from "@musepi/client-ui-primitives";
import * as ocIconsSprite from "@musepi/client-ui-primitives/src/client/oc-icons/sprite";
import * as scrollbarSkins from "@musepi/client-ui-theme/skins";
import type { ExtensionHostModuleKey } from "@musepi/collab-proto/extension-host-modules";
import * as electron from "./electron";
import * as filePreviewLoaders from "./file-preview-loaders";
import * as markdownDocx from "./markdown-docx";
import * as monacoLsp from "./monaco-lsp";
import * as monacoRuntime from "./monaco-runtime";
import * as motionPref from "./motion-pref";

/**
 * Instances a compiled plugin binds to through `window.MusePiHostModules`.
 *
 * Keys are the contract's `EXTENSION_HOST_MODULES` keys; the artifact compiler
 * rewrites each matching plugin import to this table, so plugin and shell share
 * one React context and one module-level store instead of a bundled copy.
 *
 * `i18n` is the same module instance `client-core` re-exports, so a plugin's
 * `setLocale` reaches the host's `t` — the shared locale state, not a copy.
 *
 * `slot-host` is absent here on purpose: it publishes this table, so importing
 * it would close a module cycle back through itself. It binds itself through
 * {@link registerHostModule} while its module evaluates. The three client-core
 * slot modules a compiled surface imports directly (`slot-host-engine`,
 * `slot-registry`, `slot-core`) are bound here to their own namespaces — the
 * same module instances the desktop shim re-exports, so engine, registry store
 * and selectors remain the one shared copy.
 */
const hostModules = {
	"prompt-dialog": promptDialog,
	"managed-browser-host": managedBrowserHost,
	"action-toast": actionToast,
	"file-workspace": fileWorkspace,
	"floating-menu": useFloatingMenu,
	"update-ux": updateUx,
	tooltips: tooltips,
	avatars,
	"agent-avatar": agentAvatar,
	"agent-signals": agentSignals,
	"agent-role": agentRole,
	"bot-face": botFace,
	"bot-photo": botPhoto,
	"bot-identity": botIdentity,
	electron: electron,
	"view-transition": viewTransition,
	"dialog-frame": dialogFrame,
	"monaco-runtime": monacoRuntime,
	"motion-pref": motionPref,
	"monaco-lsp": monacoLsp,
	voice: voice,
	"panel-maximize": panelMaximize,
	suggestions: suggestions,
	"scrollbar-skins": scrollbarSkins,
	"motion-presets": motionPresets,
	"client-motion": clientMotion,
	"send-flight": sendFlight,
	"seasonal-touches": seasonalTouches,
	"task-nav": scheduledTaskNav,
	"capability-nav": capabilityNav,
	"slot-core": slotCore,
	"slot-host-engine": slotHostEngine,
	"slot-registry": slotRegistry,
	"client-core": clientCore,
	transcript,
	"transcript-markdown": transcriptMarkdown,
	"model-brand-icon": modelBrandIcon,
	"source-glyph": sourceGlyph,
	"composer-agent-avatar": agentAvatar,
	"composer-avatars": avatars,
	"i18n-use-locale": clientLocale,
	i18n: clientCoreI18n,
	"notification-history": notificationHistory,
	"image-annotations": imageAnnotations,
	"btw-store": btwStore,
	"notification-requests": notificationRequests,
	"dev-server-announced": devServerAnnounced,
	"composer-aora-avatar": aoraAvatar,
	"sketch-pad": sketchPad,
	"transcript-math": transcriptMath,
	"markdown-docx": markdownDocx,
	"file-preview-loaders": filePreviewLoaders,
	"oc-icons-sprite": ocIconsSprite,
	"dnd-kit-core": dndKitCore,
	"tool-view": toolView,
	"tool-task": toolTask,
} satisfies Omit<Record<ExtensionHostModuleKey, unknown>, "slot-host" | "composer">;

import { exposeHostModules, registerHostModule } from "@musepi/client-core/src/lib/host-modules";

export { exposeHostModules, registerHostModule };

/**
 * Register the concrete supplier instances into the shared table (the
 * mechanism and the window publish live in client-core; the desktop shell
 * owns which instances exist). Runs at module load, before the slot engine
 * publishes the table, so every key is bound by publish time.
 */
for (const [key, value] of Object.entries(hostModules)) {
	registerHostModule(key as ExtensionHostModuleKey, value);
}
