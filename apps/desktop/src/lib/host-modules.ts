import * as clientCore from "@musepi/client-core";
import * as clientCoreI18n from "@musepi/client-core/src/i18n";
import * as notificationHistory from "@musepi/client-core/src/lib/notification-history";
import * as voice from "@musepi/client-core/src/lib/voice";
import * as dialogFrame from "@musepi/client-ui-primitives";
import * as seasonalTouches from "@musepi/client-ui-primitives";
import * as useFloatingMenu from "@musepi/client-ui-primitives";
import * as scrollbarSkins from "@musepi/client-ui-theme/skins";
import { EXTENSION_HOST_MODULES, type ExtensionHostModuleKey } from "@musepi/collab-proto/extension-host-modules";
import * as agentAvatar from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import * as avatars from "@musepi/client-ui-composer/src/composer/avatar-presets";
import * as actionToast from "./action-toast";
import * as agentSignals from "@musepi/client-core/src/lib/agent-signals";
import * as botFace from "./bot-face";
import * as botIdentity from "./bot-identity";
import * as botPhoto from "./bot-photo";
import * as capabilityNav from "./capability-nav";
import * as electron from "./electron";
import * as fileWorkspace from "@musepi/client-core/src/lib/file-workspace";
import * as managedBrowserHost from "./managed-browser-host";
import * as monacoLsp from "./monaco-lsp";
import * as monacoRuntime from "./monaco-runtime";
import * as motionPref from "./motion-pref";
import * as panelMaximize from "./panel-maximize";
import * as promptDialog from "@musepi/client-core/src/lib/prompt-dialog";
import * as scheduledTaskNav from "./scheduled-task-nav";
import * as suggestions from "@musepi/client-core/src/lib/suggestions";
import * as tooltips from "./tooltips";
import * as updateUx from "./update-ux";
import * as viewTransition from "@musepi/client-core/src/lib/view-transition";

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
 * {@link registerHostModule} while its module evaluates.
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
	"seasonal-touches": seasonalTouches,
	"task-nav": scheduledTaskNav,
	"capability-nav": capabilityNav,
	"client-core": clientCore,
	i18n: clientCoreI18n,
	"notification-history": notificationHistory,
} satisfies Omit<Record<ExtensionHostModuleKey, unknown>, "slot-host" | "composer">;

/**
 * Bind one instance into the published table.
 *
 * The compiler throws for a key with no instance, so a module whose import
 * would be circular registers itself instead of appearing in the literal.
 */
export function registerHostModule(key: ExtensionHostModuleKey, value: unknown): void {
	(hostModules as Record<ExtensionHostModuleKey, unknown>)[key] = value;
}

/**
 * Publish the table for compiled plugins. The two pre-table globals stay
 * aliases of the same namespace objects so already-compiled bundles keep
 * reading the host's context rather than a copy.
 */
export function exposeHostModules(): void {
	if (typeof window === "undefined") return;
	const target = window as unknown as {
		MusePiHostModules: Record<ExtensionHostModuleKey, unknown>;
		MusePiPromptDialog: unknown;
		MusePiManagedBrowserHost: unknown;
	};
	// Every key is bound by the time this runs: the shell imports `slot-host`,
	// which registers itself before calling this. Missing entries are a broken
	// supplier contract and must fail at publish, not at a later plugin import.
	// slot-host publishes this table and the composer pulls slot-host in, so
	// both bind themselves during their own evaluation.
	const selfRegistering = new Set(["slot-host", "composer"]);
	const missing = EXTENSION_HOST_MODULES.filter(({ key }) => !selfRegistering.has(key) && !(key in hostModules)).map(
		({ key }) => key,
	);
	if (missing.length > 0) {
		throw new Error(`MusePiHostModules is missing ${missing.map(key => `"${key}"`).join(", ")}`);
	}
	target.MusePiHostModules = hostModules as Record<ExtensionHostModuleKey, unknown>;
	target.MusePiPromptDialog = hostModules["prompt-dialog"];
	target.MusePiManagedBrowserHost = hostModules["managed-browser-host"];
}
