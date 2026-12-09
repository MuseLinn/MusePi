import * as path from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { type } from "@musepi/musepi-type";
import * as zod from "@musepi/musepi-type/zod";
import type { ThinkingLevel } from "@musepi/pi-agent-core";
import type {
	ImageContent,
	Model,
	ServiceTier,
	ServiceTierByFamily,
	ServiceTierFamily,
	TextContent,
	TSchema,
} from "@musepi/pi-ai";
import { isBuiltinComposerStyle, type KeyId } from "@musepi/pi-tui";
import { logger } from "@musepi/pi-utils";
import type { ConfigFieldDesc } from "@musepi/pi-wire";
import { coerceConfigValues } from "@musepi/pi-wire";
import { isServiceTierFamily, isServiceTierForFamily } from "../../config/service-tier";
import { getExtensionNameFromPath } from "../../discovery/helpers";
import type { ExecOptions } from "../../exec/exec";
import { execCommand } from "../../exec/exec";
// Runtime self-reference: dereference this namespace only inside loader functions to keep the index.ts cycle safe.
import * as PiCodingAgent from "../../index";
import { registerMemoryBackendProvider as registerMemoryProvider } from "../../memory-backend/providers";
import type { StoredPluginCredential } from "../../plugin-credentials";
import { getPluginCredentialManager } from "../../plugin-credentials";
import type { PromptHostSurface, ScopedPromptHostLedger } from "../../prompts/host";
import type { CompactionMethodProvider } from "../../session/compaction-method-provider";
import { registerCompactionMethodProvider as registerCompactionMethod } from "../../session/compaction-method-provider";
import {
	type CompactionThresholdStrategy,
	registerCompactionThresholdStrategy as registerThresholdStrategy,
} from "../../session/compaction-threshold-strategy";
import type { CustomMessagePayload } from "../../session/messages";
import { normalizeSubagentDefinition, type SubagentDefinition } from "../../task/types";
import type { FileDeleteFallbackHandler, FileWriteFallbackHandler } from "../../tools/file-write-fallback";
import type { EventBus } from "../../utils/event-bus";
import {
	registerSearchProvider as registerWebSearchProvider,
	type SearchProviderDescriptor,
	unregisterSearchProvider as unregisterWebSearchProvider,
} from "../../web/search/registry";
import { handlerTimeoutForEvent } from "../extensions/handler-timeout";
import { readExtensionPluginMeta } from "../extensions/plugin-manifest";
import { injectSeat } from "../extensions/seat-lifecycle";
import { currentSessionScope, PRESET_SCOPE_TAG } from "../extensions/session-dispatch";
import { sessionStopContinues } from "../extensions/session-stop-result";
import { applyToolResultPatch } from "../extensions/tool-result-patch";
import type {
	AssistantThinkingRenderer,
	ComposerShapeDefinition,
	DesignSystemConfig,
	Extension,
	ExtensionAPI,
	ExtensionComponent,
	ExtensionContext,
	ExtensionCredential,
	ExtensionCredentialStore,
	ExtensionDestination,
	ExtensionFactory,
	ExtensionMagicKeyword,
	ExtensionMarkdownBlock,
	ExtensionModeDefinition,
	ExtensionNotificationMessage,
	ExtensionPromptSection,
	ExtensionRpcHandler,
	ExtensionScrollbarSkin,
	ExtensionService,
	ExtensionSetting,
	ExtensionSkillDeclaration,
	ExtensionWidget,
	ExtensionRuntime as IExtensionRuntime,
	MediaProviderConfig,
	MessageRenderer,
	PluginContextNamespaces,
	ProviderConfig,
	RegisteredCommand,
	RegisteredDesignSystem,
	RegisteredMediaProvider,
	ToolDefinition,
	ToolInfo,
	ToolResultEvent,
	ToolResultEventResult,
} from "../extensions/types";
import type { PluginWebRouteRequest } from "../extensions/web-route-scope";
import { readPluginConfigStore } from "../extensions-center/plugin-config-store";
import * as TypeBox from "../legacy-typebox";
import type { PluginAPI } from "../plugins/api";
import type { HmrService } from "../plugins/hmr/service";
import { registerEffect } from "../plugins/runtime/cordis-primitives";
import type { ServiceRegistry } from "../plugins/runtime/cordis-entry";
import { pluginConfigStoreKey } from "../plugins/runtime/declared-config";
import { getHostService } from "../plugins/runtime/host-services";
import { PluginCommandsService } from "../plugins/services/commands-service";
import { AgentService } from "../plugins/services/agent-service";
import { CompactionService } from "../plugins/services/compaction-service";
import { DesignSystemsService } from "../plugins/services/design-systems-service";
import { DestinationsService, registerDestinationFor } from "../plugins/services/destinations-service";
import { FilesService } from "../plugins/services/files-service";
import { FlagsService } from "../plugins/services/flags-service";
import { PluginHmrService } from "../plugins/services/hmr-service";
import { MagicKeywordsService, registerMagicKeywordFor } from "../plugins/services/magic-keywords-service";
import { MemoryService } from "../plugins/services/memory-service";
import { MediaProvidersService } from "../plugins/services/media-providers-service";
import { ModesService } from "../plugins/services/modes-service";
import { PLUGIN_KEY, PLUGIN_RUNTIME_KEY } from "../plugins/services/plugin-carrier";
import { ProvidersService } from "../plugins/services/providers-service";
import { RpcService, registerRpcFor, registerWebRouteFor } from "../plugins/services/rpc-service";
import { SearchService } from "../plugins/services/search-service";
import { SessionActionsService } from "../plugins/services/session-actions-service";
import { SessionService } from "../plugins/services/session-service";
import { registerExtensionSetting, SettingsService } from "../plugins/services/settings-service";
import { SkillsService } from "../plugins/services/skills-service";
import { ServicesService } from "../plugins/services/services-service";
import { registerScrollbarSkinFor, SkinsService } from "../plugins/services/skins-service";
import {
	registerComponentFor,
	registerMarkdownBlockFor,
	registerWidgetFor,
	SlotsService,
} from "../plugins/services/slots-service";
import { SubagentsService } from "../plugins/services/subagents-service";
import { SystemPromptService } from "../plugins/services/system-prompt-service";
import { UiService } from "../plugins/services/ui-service";
import { ToolManagementService } from "../plugins/services/tool-management-service";
import { PluginToolsService } from "../plugins/services/tools-service";
import { WorkingDirectoryService } from "../plugins/services/working-directory-service";

/** Cancelable pre-events: `cancel: true` stops the chain (serial bail); any
 *  other result is remembered and the chain continues, as the old loop did. */
const CANCELABLE_PRE_EVENTS: ReadonlySet<string> = new Set([
	"session_before_switch",
	"session_before_branch",
	"session_before_compact",
	"session_before_tree",
]);

type HandlerFn = (...args: unknown[]) => Promise<unknown>;

export class PluginRuntimeNotInitializedError extends Error {
	constructor() {
		super("Extension runtime not initialized. Action methods cannot be called during extension loading.");
	}
}

/**
 * Extension runtime with throwing stubs for action methods.
 * These are replaced with real implementations during initialization.
 */
export class PluginRuntime implements IExtensionRuntime {
	/** The generation this runtime's tool-provider registrations belong to. */
	pluginScope?: string;
	/** Service names this session's plugins publish to each other. */
	sessionServices?: IExtensionRuntime["sessionServices"];
	flagValues = new Map<string, boolean | string>();
	/** Cordis event context for lifecycle events already migrated off the
	 *  hand-written loops (`session_start`, `session_shutdown`). */
	readonly eventBus: IExtensionRuntime["eventBus"] = new Context() as unknown as IExtensionRuntime["eventBus"];
	/** The host EventBus this runtime's session plugins were created with. */
	sessionEventBus?: EventBus;
	readonly eventHandlerCounts = new Map<string, number>();
	readonly beforeEventResults = new WeakMap<object, unknown>();
	pendingProviderRegistrations: Array<{ name: string; config: ProviderConfig; sourceId: string }> = [];
	readonly promptHostLedgers = new Map<string, ScopedPromptHostLedger>();
	/** Session prompt host; set by the owning session before factories run. */
	promptHost?: PromptHostSurface;
	pendingMediaProviderRegistrations: RegisteredMediaProvider[] = [];
	pendingDesignSystemRegistrations: RegisteredDesignSystem[] = [];
	/** The runner's error channel for migrated lifecycle listeners. */
	eventErrorSink?: (error: { extensionPath: string; event: string; error: string }) => void;

	/**
	 * Bound one lifecycle listener by its per-event budget. A session's
	 * `ExtensionRunner` replaces this with its registration-scope executor, so a
	 * handler's budget also aborts the tool activations it started; runtimes
	 * loaded without a runner keep the plain timeout.
	 */
	handlerExecutor: NonNullable<IExtensionRuntime["handlerExecutor"]> = async (
		handler,
		event,
		ctx,
		extension,
		timeoutMs,
	) => {
		let timer: Timer | undefined;
		const timeout = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error(`handler timed out after ${timeoutMs}ms`)), timeoutMs);
			timer.unref?.();
		});
		try {
			return await Promise.race([handler(event as never, ctx), timeout]);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (message.startsWith("handler timed out")) {
				logger.warn("Extension handler timed out", {
					extensionPath: extension.path,
					event: event.type,
					timeoutMs,
				});
			}
			const report = this.eventErrorSink;
			if (report) report({ extensionPath: extension.path, event: event.type, error: message });
			else
				logger.warn("extension lifecycle listener failed", {
					path: extension.path,
					event: event.type,
					error: message,
				});
		} finally {
			if (timer) clearTimeout(timer);
		}
	};

	registerProvider(name: string, config: ProviderConfig, sourceId: string): void {
		this.pendingProviderRegistrations.push({ name, config, sourceId });
	}

	unregisterProvider(name: string): void {
		const remaining = this.pendingProviderRegistrations.filter(registration => registration.name !== name);
		this.pendingProviderRegistrations.splice(0, this.pendingProviderRegistrations.length, ...remaining);
	}

	registerMediaProvider(config: MediaProviderConfig, sourceId: string): void {
		this.pendingMediaProviderRegistrations.push({ config, sourceId });
	}

	unregisterMediaProvider(id: string, sourceId: string): void {
		const remaining = this.pendingMediaProviderRegistrations.filter(
			registration => registration.config.id !== id || registration.sourceId !== sourceId,
		);
		this.pendingMediaProviderRegistrations.splice(0, this.pendingMediaProviderRegistrations.length, ...remaining);
	}

	registerDesignSystem(config: DesignSystemConfig, sourceId: string): void {
		this.pendingDesignSystemRegistrations.push({ config, sourceId });
	}

	unregisterDesignSystem(id: string, sourceId: string): void {
		const remaining = this.pendingDesignSystemRegistrations.filter(
			registration => registration.config.id !== id || registration.sourceId !== sourceId,
		);
		this.pendingDesignSystemRegistrations.splice(0, this.pendingDesignSystemRegistrations.length, ...remaining);
	}

	sendMessage(): void {
		throw new PluginRuntimeNotInitializedError();
	}

	sendUserMessage(): void {
		throw new PluginRuntimeNotInitializedError();
	}

	appendEntry(): void {
		throw new PluginRuntimeNotInitializedError();
	}

	setLabel(): void {
		throw new PluginRuntimeNotInitializedError();
	}

	getActiveTools(): string[] {
		throw new PluginRuntimeNotInitializedError();
	}

	getAllTools(): ToolInfo[] {
		throw new PluginRuntimeNotInitializedError();
	}

	setActiveTools(): Promise<void> {
		throw new PluginRuntimeNotInitializedError();
	}

	getCommands(): never {
		throw new PluginRuntimeNotInitializedError();
	}

	setModel(): Promise<boolean> {
		throw new PluginRuntimeNotInitializedError();
	}

	getThinkingLevel(): ThinkingLevel {
		throw new PluginRuntimeNotInitializedError();
	}

	setThinkingLevel(): void {
		throw new PluginRuntimeNotInitializedError();
	}

	getServiceTiers(): ServiceTierByFamily {
		throw new PluginRuntimeNotInitializedError();
	}

	setServiceTier(): void {
		throw new PluginRuntimeNotInitializedError();
	}

	getSessionName(): string | undefined {
		throw new PluginRuntimeNotInitializedError();
	}

	setSessionName(): Promise<void> {
		throw new PluginRuntimeNotInitializedError();
	}

	emitNotification(): void {
		throw new PluginRuntimeNotInitializedError();
	}
}

/**
 * The extension event context, created on first use.
 *
 * Shared by the lazy `on` path and the factory loader that starts the
 * extension's own fiber on the same context.
 */
/**
 * Install the plugin-facing services on the bus, once.
 *
 * A service instance is created per bus and published on the host context, so every plugin
 * fiber under it resolves the SAME instance — which is what lets one `PluginToolsService`
 * attribute each registration to its caller through `this.ctx`.
 *
 * Guarded by a flag on the context: reinstalling would throw ("already provided"), and the
 * bus outlives individual plugins on purpose.
 */
const SERVICES_INSTALLED = Symbol.for("musepi.pluginServices");

/**
 * The plugin-facing services, each its own plugin row.
 *
 * dsh mounts every service as a row in `cordis.patch.yml` (`- id: settings` /
 * `name: '@deepseek-ai/dsh-settings'`), so a service's lifetime is its fiber and a bundle can
 * enable, replace or disable it on its own. Passing the class to `ctx.plugin` here gives the
 * same relation: the service is constructed in a fiber of its own instead of being `new`ed onto
 * the bus, where it would live exactly as long as the bus and could not be removed.
 */
const PLUGIN_SERVICES = [
	PluginToolsService,
	PluginCommandsService,
	SystemPromptService,
	MemoryService,
	SubagentsService,
	WorkingDirectoryService,
	SettingsService,
	SlotsService,
	RpcService,
	SkinsService,
	DestinationsService,
	MagicKeywordsService,
	SessionActionsService,
	ToolManagementService,
	SkillsService,
	CompactionService,
	ProvidersService,
	FlagsService,
	SearchService,
	SessionService,
	UiService,
	FilesService,
	ServicesService,
	ModesService,
	DesignSystemsService,
	MediaProvidersService,
	PluginHmrService,
	AgentService,
] as const;

function ensurePluginServices(bus: Context): Promise<void> {
	const marked = bus as Context & { [SERVICES_INSTALLED]?: Promise<void> };
	// Await the service fibers, not only their creation. Cordis starts a fiber pending and
	// activates it a microtask later; a plugin fiber created in the same tick finds no
	// implementation to commit, stays PENDING, and `fiber.await()` still resolves — so the
	// factory silently never ran and the mount looked successful. Awaiting the services is what
	// makes every injected name resolvable before the first plugin fiber is created.
	marked[SERVICES_INSTALLED] ??= (async () => {
		const fibers = PLUGIN_SERVICES.map(service => bus.plugin(service as never, undefined as never));
		await Promise.all(fibers);
	})();
	return marked[SERVICES_INSTALLED];
}

function ensurePluginEventBus(runtime: IExtensionRuntime): NonNullable<IExtensionRuntime["eventBus"]> {
	let bus = runtime.eventBus;
	if (!bus) {
		bus = new Context() as unknown as NonNullable<IExtensionRuntime["eventBus"]>;
		runtime.eventBus = bus;
	}
	return bus;
}

/**
 * Compatibility adapter for foreign extensions (Track B).
 *
 * **The plugin pipeline never calls this.** A plugin mount hands the entry its
 * real `Context`; only `export default function (pi)` entries reach here, through
 * the extension loader that acts as the compatibility base. The adapter writes
 * the same `Extension` records the services write, and its namespaces resolve to
 * the services whenever a fiber context exists, so there is one implementation of
 * each seam, not one per API shape.
 */
export function createPluginAPI(
	extension: Extension,
	runtime: IExtensionRuntime,
	cwd: string,
	eventBus: EventBus,
	/** The extension's fiber context; listeners registered through it are owned
	 *  by the fiber (a plugin is a fiber). Absent for loaders that run the
	 *  factory outside one — the listener ledger still covers those. */
	ownContext?: Context,
): ExtensionAPI {
	return new ConcretePluginAPI(PiCodingAgent, extension, runtime, cwd, eventBus, ownContext);
}

/**
 * ExtensionAPI implementation for an extension.
 * Registration methods write to the extension object.
 * Action methods delegate to the shared runtime.
 */
/**
 * The `name` of the nearest `package.json` above an extension entry.
 *
 * Walks up rather than reading one fixed level, because an extension may be a
 * single file dropped into a directory that is not itself a package. Stops at
 * the first manifest that actually declares a name — a `package.json` with no
 * `name` is not the extension's identity and keeps the walk going.
 *
 * Returns `null` when there is none, which is the case for an unpackaged
 * single-file extension; the caller falls back to the directory name.
 */
async function readPackageNameNear(entryPath: string): Promise<string | null> {
	let dir = path.dirname(entryPath);
	// Bounded so a malformed path cannot walk to the filesystem root forever.
	// Eight levels covers a pnpm store layout (`.pnpm/<pkg>@<ver>/node_modules/…`)
	// with room to spare.
	for (let depth = 0; depth < 8; depth++) {
		const manifest = path.join(dir, "package.json");
		if (await Bun.file(manifest).exists()) {
			try {
				const parsed = JSON.parse(await Bun.file(manifest).text()) as { name?: unknown };
				if (typeof parsed.name === "string" && parsed.name.trim() !== "") return parsed.name.trim();
			} catch {
				// An unreadable manifest is not this extension's identity; keep
				// walking rather than failing a credential read over it.
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return null;
}

/** Map a stored credential onto the shape an extension sees. */
function toExtensionCredential(stored: StoredPluginCredential): ExtensionCredential {
	return {
		value: stored.value,
		...(stored.refreshToken === undefined ? {} : { refreshToken: stored.refreshToken }),
		...(stored.expiresAt === undefined ? {} : { expiresAt: stored.expiresAt }),
		...(stored.clientId === undefined ? {} : { clientId: stored.clientId }),
		...(stored.clientSecret === undefined ? {} : { clientSecret: stored.clientSecret }),
		...(stored.metadata === undefined ? {} : { metadata: stored.metadata }),
	};
}

// Re-exported so the host-side callers (runner, sdk) keep one import path; the definition lives
// beside the services that use it, because a service importing this module would close a cycle.
import { PLUGIN_SERVICE_NAMES, pluginHostOwner } from "../plugins/services/plugin-carrier";

export { pluginHostOwner };

/**
 * Bind one cleanup to a Cordis fiber.
 *
 * Cordis settles a fiber teardown asynchronously, so a disposer that only calls
 * `fiber.effect`'s handle can still run the cleanup when a plugin unloads right
 * after `off()`. The wrapper marks the cleanup cancelled synchronously; the
 * fiber dispose then sees the flag and skips it.
 */
function bindFiberEffect(context: Context, cleanup: () => void | Promise<void>, label?: string): () => void {
	let active = true;
	const dispose = context.effect(
		() => () => {
			if (!active) return;
			return cleanup();
		},
		label,
	);
	return () => {
		active = false;
		try {
			void Promise.resolve(dispose()).catch(() => {});
		} catch {
			// A failed teardown must not throw out of a plugin's own disposer.
		}
	};
}

let settingOwnerSequence = 0;

class ConcretePluginAPI implements ExtensionAPI, IExtensionRuntime {
	/** Unique owner token: two sessions may mount the same extension path. */
	readonly #settingOwner = `extension-instance:${settingOwnerSequence++}`;
	readonly logger = logger;
	readonly typebox = TypeBox;
	readonly arktype = type;
	readonly zod = zod;
	readonly flagValues = new Map<string, boolean | string>();
	readonly pendingProviderRegistrations: Array<{
		name: string;
		config: ProviderConfig;
		sourceId: string;
	}> = [];
	readonly pendingMediaProviderRegistrations: RegisteredMediaProvider[] = [];
	readonly pendingDesignSystemRegistrations: RegisteredDesignSystem[] = [];

	readonly tools: ExtensionAPI["tools"];
	readonly commands: ExtensionAPI["commands"];
	readonly settings: ExtensionAPI["settings"];
	readonly slots: ExtensionAPI["slots"];
	readonly rpc: ExtensionAPI["rpc"];
	readonly subagents: ExtensionAPI["subagents"];
	readonly magicKeywords: ExtensionAPI["magicKeywords"];
	readonly memory: ExtensionAPI["memory"];
	readonly skins: ExtensionAPI["skins"];
	readonly destinations: ExtensionAPI["destinations"];
	readonly hmr: ExtensionAPI["hmr"];
	readonly sessionActions: ExtensionAPI["sessionActions"];
	readonly toolManagement: ExtensionAPI["toolManagement"];
	readonly flags: ExtensionAPI["flags"];
	readonly providers: ExtensionAPI["providers"];
	readonly search: ExtensionAPI["search"];
	readonly skills: ExtensionAPI["skills"];
	readonly compaction: ExtensionAPI["compaction"];
	readonly ui: ExtensionAPI["ui"];
	readonly files: ExtensionAPI["files"];
	readonly services: ExtensionAPI["services"];
	readonly modes: ExtensionAPI["modes"];
	readonly designSystems: ExtensionAPI["designSystems"];
	readonly mediaProviders: ExtensionAPI["mediaProviders"];
	readonly agent: ExtensionAPI["agent"];
	/**
	 * The plugin's own Cordis context — the real one its fiber was mounted under.
	 *
	 * Upstream plugins are written `class Foo extends Service` and publish with
	 * `super(ctx, 'name')`, which needs a genuine Cordis `Context`. This host has always
	 * mounted plugins in a fiber (so that context existed) but handed the entry a facade
	 * instead, which is why no plugin here could publish that way.
	 *
	 * Exposing it changes nothing for an existing plugin: the facade and this context
	 * coexist, and only a plugin that reaches for `ctx.cordis` sees it.
	 */
	get cordis(): ExtensionAPI["cordis"] {
		return this.ownContext as ExtensionAPI["cordis"];
	}

	/**
	 * Cordis's `ctx.get(name)` for a plugin mounted through the façade.
	 *
	 * Track B's façade has no `inject` ledger, so the name resolves through the
	 * same `service()` seam the mount puts on the fiber's context — present only
	 * when the mount had a plugin service registry. A name this mount cannot see
	 * reads as `undefined`, which is what the optional `ctx.service?.()` returned
	 * before the migration and what a bundled Track A source gets when the legacy
	 * extension loader mounts it for a session.
	 */
	get<T = unknown>(name: string): T | undefined {
		try {
			const resolve = (this.ownContext as unknown as { service?: unknown } | undefined)?.service;
			return typeof resolve === "function" ? (resolve as (n: string) => T | undefined)(name) : undefined;
		} catch {
			// A Cordis context refuses reads it was never given (the mount's
			// `service` seam is an own property of the fiber's tagged context, not
			// an injected name). Track-B code gets `undefined` instead of a throw.
			return undefined;
		}
	}

	/**
	 * Prompt contribution through the `systemPrompt` Cordis service.
	 *
	 * The service is installed on the bus every plugin fiber hangs under
	 * (`ensurePluginServices`), so this is the real thing rather than a second
	 * implementation: a migrated plugin and a façade-era plugin append to the same
	 * `promptSections` record. Reading it through `this.cordis` is what lets a plugin move
	 * off `ctx.prompts` one at a time instead of in one flag day.
	 */
	get systemPrompt(): PluginContextNamespaces["systemPrompt"] {
		const ctx = this.cordis as unknown as { systemPrompt?: PluginContextNamespaces["systemPrompt"] };
		if (ctx?.systemPrompt === undefined) {
			throw new Error(
				"ctx.systemPrompt is unavailable: the plugin was mounted outside a Cordis fiber that carries the service.",
			);
		}
		return ctx.systemPrompt;
	}

	/**
	 * The session's working directory through the `workingDirectory` Cordis service.
	 *
	 * `cwd` below is the directory the plugin was mounted from — the launch directory — and a
	 * session that recorded its own directory is not that directory. dsh resolves every path
	 * through `ctx.workingDirectory`, so this seam keeps a migrated plugin's skill roots, hook
	 * configs and artifact paths anchored to the session instead of the daemon.
	 */
	get workingDirectory(): PluginContextNamespaces["workingDirectory"] {
		const ctx = this.cordis as unknown as { workingDirectory?: PluginContextNamespaces["workingDirectory"] };
		if (ctx?.workingDirectory === undefined) {
			throw new Error(
				"ctx.workingDirectory is unavailable: the plugin was mounted outside a Cordis fiber that carries the service.",
			);
		}
		return ctx.workingDirectory;
	}

	constructor(
		public readonly pi: typeof PiCodingAgent,
		private readonly extension: Extension,
		private readonly runtime: IExtensionRuntime,
		public readonly cwd: string,
		public readonly events: EventBus,
		private readonly ownContext?: Context,
	) {
		this.extension.eventBus = this.events;
		// `tools` and `commands` are already Cordis services on this plugin's fiber context. Read
		// them from there when the context has them, and keep the local objects only for the
		// loaders that run a factory outside a fiber — one implementation of a seam, reached
		// through whichever door the caller has.
		const services = this.ownContext as unknown as Partial<PluginContextNamespaces> | undefined;
		this.tools = services?.tools ?? {
			register: this.registerTool.bind(this),
			registerView: this.registerToolView.bind(this),
		};
		this.commands = services?.commands ?? {
			register: this.registerCommand.bind(this),
			registerShortcut: this.registerShortcut.bind(this),
		};
		// Same rule as `tools`/`commands`: the seam is a Cordis service on this fiber context.
		this.settings = services?.settings ?? { register: this.registerSetting.bind(this) };
		// Same rule as `tools`/`commands`: the seam is a Cordis service on this fiber context.
		this.slots = services?.slots ?? {
			register: this.registerComponent.bind(this),
			registerWidget: this.registerWidget.bind(this),
			registerMarkdownBlock: this.registerMarkdownBlock.bind(this),
			inject: (slot: string, register: () => () => void) => injectSeat(slot, register),
		};
		// Same rule as `tools`/`commands`: the seam is already a service on this fiber context.
		this.rpc = services?.rpc ?? {
			register: this.registerRpc.bind(this),
			webRoute: this.registerWebRoute.bind(this),
		};
		this.subagents = services?.subagents ?? { register: this.registerSubagent.bind(this) };
		this.magicKeywords = services?.magicKeywords ?? { register: this.registerMagicKeyword.bind(this) };
		this.memory = { registerBackendProvider: this.registerMemoryBackendProvider.bind(this) };
		this.skins = services?.skins ?? { register: this.registerScrollbarSkin.bind(this) };
		this.destinations = services?.destinations ?? { register: this.registerDestination.bind(this) };
		this.sessionActions = services?.sessionActions ?? {
			appendEntry: this.appendEntry.bind(this),
			sendMessage: this.sendMessage.bind(this),
			sendUserMessage: this.sendUserMessage.bind(this),
		};
		this.toolManagement = services?.toolManagement ?? {
			getActiveTools: this.getActiveTools.bind(this),
			setActiveTools: this.setActiveTools.bind(this),
			getAllTools: this.getAllTools.bind(this),
			getCommands: this.getCommands.bind(this),
		};
		// The remaining seams are services too. Reading them from this fiber context keeps ONE
		// implementation per seam: a Track B extension and a Track A plugin reach the same
		// registry, so a flag or provider registered through either spelling is one entry.
		this.flags = services?.flags ?? { register: this.registerFlag.bind(this) };
		this.providers = services?.providers ?? {
			register: this.registerProvider.bind(this),
			unregister: this.unregisterProvider.bind(this),
		};
		this.search = services?.search ?? {
			register: this.registerSearchProvider.bind(this),
			unregister: this.unregisterSearchProvider.bind(this),
		};
		this.skills = services?.skills ?? { register: this.registerSkill.bind(this) };
		this.compaction = services?.compaction ?? {
			registerThresholdStrategy: this.registerCompactionThresholdStrategy.bind(this),
			registerMethodProvider: this.registerCompactionMethodProvider.bind(this),
		};
		// The contribution seams that used to be flat-only. A Track B extension reads them as
		// namespaces, and a Track A plugin reads the same service; both write one record.
		this.ui = services?.ui ?? {
			message: (customType, renderer) => this.registerMessageRenderer(customType, renderer),
			assistantThinking: renderer => this.registerAssistantThinkingRenderer(renderer),
			composerShape: definition => this.registerComposerShape(definition),
			notificationChannel: (channel, options) => this.registerNotificationChannel(channel, options),
			themeToken: (key, value) => this.registerThemeToken(key, value),
			statusBarSegment: (id, options) => this.registerStatusBarSegment(id, options),
		};
		this.files = services?.files ?? {
			onWrite: this.registerFileWriteFallback.bind(this),
			onDelete: this.registerFileDeleteFallback.bind(this),
		};
		this.services = services?.services ?? { register: this.registerService.bind(this) };
		this.modes = services?.modes ?? { register: this.registerMode.bind(this) };
		this.designSystems = services?.designSystems ?? {
			register: this.registerDesignSystem.bind(this),
			unregister: this.unregisterDesignSystem.bind(this),
		};
		this.mediaProviders = services?.mediaProviders ?? {
			register: this.registerMediaProvider.bind(this),
			unregister: this.unregisterMediaProvider.bind(this),
		};
		this.agent = services?.agent ?? {
			setModel: this.setModel.bind(this),
			getThinkingLevel: this.getThinkingLevel.bind(this),
			setThinkingLevel: this.setThinkingLevel.bind(this),
			getServiceTiers: this.getServiceTiers.bind(this),
			setServiceTier: this.setServiceTier.bind(this),
			getSessionName: this.getSessionName.bind(this),
			setSessionName: this.setSessionName.bind(this),
		};
		// `ctx.hmr` is process-level, not per-extension: the host starts one
		// watcher and every plugin subscribes to the same batches. A plugin's
		// disposer is its own; hosts that start no watcher report enabled=false
		// and hand back a no-op disposer rather than forcing a branch.
		this.hmr = {
			get enabled() {
				return getHostService<HmrService>("hmr")?.enabled ?? false;
			},
			on: (event, listener, options?: { prepend?: boolean }) =>
				getHostService<HmrService>("hmr")?.on(event, listener, options) ?? (() => {}),
			onChange: listener => getHostService<HmrService>("hmr")?.onChange(listener) ?? (() => {}),
			get restartRequired() {
				return getHostService<HmrService>("hmr")?.restartRequired ?? null;
			},
			requestRestart: requirement => getHostService<HmrService>("hmr")?.requestRestart(requirement),
			onRestartRequired: listener => getHostService<HmrService>("hmr")?.onRestartRequired(listener) ?? (() => {}),
			reload: async () => {
				await getHostService<HmrService>("hmr")?.reload();
			},
			runExclusive: async transaction =>
				(await getHostService<HmrService>("hmr")?.runExclusive(transaction)) ?? (await transaction()),
			getLinked: file => getHostService<HmrService>("hmr")?.getLinked(file) ?? [],
			getOuterStack: file => getHostService<HmrService>("hmr")?.getOuterStack(file) ?? [],
		};
	}

	/**
	 * The live session's registration scope (the agent-scoped context).
	 * Undefined outside a session, so a listener wired in `session_start` cannot
	 * silently outlive it. Registration goes through the session fiber's
	 * `effect`, so Cordis — not a hand-kept ledger — owns disposal.
	 */
	get session(): PluginContextNamespaces["session"] {
		const scope = currentSessionScope();
		if (!scope) return undefined;
		const on = ((event: string, handler: HandlerFn, options?: { prepend?: boolean }) =>
			scope.context.effect(() =>
				this.#registerListener(
					scope.context as NonNullable<IExtensionRuntime["eventBus"]>,
					event,
					handler,
					options,
				),
			)) as ExtensionAPI["on"];
		return { on };
	}

	/**
	 * Session prompt host scoped to THIS extension.
	 *
	 * The scoping itself now lives in `SystemPromptService.host` — one implementation, reached
	 * from here so a façade-era plugin keeps calling `ctx.promptHost` and a migrated one calls
	 * `ctx.systemPrompt.host`, both landing on the same ledger.
	 */
	get promptHost(): PromptHostSurface | undefined {
		const services = this.ownContext as unknown as { systemPrompt?: { host?: PromptHostSurface } } | undefined;
		return services?.systemPrompt?.host;
	}

	/** The owning runtime's per-owner ledgers, shared so sessions replay this API's records. */
	get promptHostLedgers(): Map<string, ScopedPromptHostLedger> {
		return this.runtime.promptHostLedgers;
	}

	/**
	 * Manifest-declared config 的运行时读取(pi.config)。清单 meta 按实例
	 * 缓存(HMR 重载会新建 API 实例,天然刷新);存储值每次现读——写穿透
	 * 更新进程内缓存,restart=none 的"最新写入立即可见"由此成立。
	 */
	readonly config: ExtensionAPI["config"] = {
		get: async <T>(key: string): Promise<T | undefined> => (await this.#configValues())[key] as T | undefined,
		getAll: async (): Promise<Record<string, unknown>> => ({ ...(await this.#configValues()) }),
	};

	#configFieldsPromise: Promise<ConfigFieldDesc[]> | null = null;

	#configFields(): Promise<ConfigFieldDesc[]> {
		this.#configFieldsPromise ??= readExtensionPluginMeta(this.extension.path).then(meta => meta?.fields ?? []);
		return this.#configFieldsPromise;
	}

	async #configValues(): Promise<Record<string, unknown>> {
		const [fields, store] = await Promise.all([this.#configFields(), readPluginConfigStore()]);
		return coerceConfigValues(fields, store[pluginConfigStoreKey(this.extension.path)]);
	}

	/** Register a cleanup owned by this extension (the effect ledger); the
	 *  disposer removes just this record. Unloading the plugin runs them all. */
	effect(cleanup: () => void | Promise<void>, label?: string): () => void {
		// Ownership follows the call site: an effect registered in
		// `apply` belongs to the extension's fiber, one registered inside a
		// session handler belongs to the session's fiber. No third ledger.
		const scope = currentSessionScope();
		if (scope) return bindFiberEffect(scope.context as unknown as Context, cleanup, label);
		if (this.ownContext) return bindFiberEffect(this.ownContext, cleanup, label);
		return registerEffect(this.extension, cleanup, label);
	}

	/** Register one listener; the return value removes it again (Cordis
	 *  `ctx.on`). The extension unload still clears every listener it owns.
	 *
	 *  Registration goes through the extension's own fiber when it has one, so
	 *  unloading is `fiber.dispose()`; the listener ledger stays as the exact
	 *  count and as the path for factories loaded without a fiber. The runner
	 *  picks `serial` / `parallel` per event; the timeout is wrapped inside the
	 *  listener, leaving bail/serial results intact. */
	on<F extends HandlerFn>(event: string, handler: F, options?: { prepend?: boolean }): () => void {
		// One registry for every event: unknown names still work because the
		// dispatcher only cares about the name at emit time.
		const bus = this.ownContext
			? (this.ownContext as unknown as NonNullable<IExtensionRuntime["eventBus"]>)
			: ensurePluginEventBus(this.runtime);
		const dispose = this.#registerListener(bus, event, handler, options);
		// Fiber ownership: the disposer becomes an effect of this extension's
		// fiber, so a reload/unload/rollback reclaims it with the instance.
		if (this.ownContext) this.ownContext.effect(() => dispose);
		return dispose;
	}

	/**
	 * The listener body shared by `on` (instance scope) and `ctx.session.on`
	 * (session-fiber scope). Registering on a different Cordis context changes
	 * only who owns the disposer — timeout, result and error contracts stay the
	 * same, because they live in this wrapper.
	 */
	#registerListener(
		bus: NonNullable<IExtensionRuntime["eventBus"]>,
		event: string,
		handler: HandlerFn,
		options?: { prepend?: boolean },
	): () => void {
		const wrapped = async (...args: unknown[]): Promise<unknown> => {
			// `tool_call` is fail-closed: timeout or throw blocks the tool. That
			// gate is the runner's executor (signal, registration drain, error
			// channel), not the generic timeout wrapper below.
			if (event === "tool_call") {
				const options = args[2] as { timeoutMs: number; signal?: AbortSignal } | undefined;
				const timeoutMs = options?.timeoutMs ?? handlerTimeoutForEvent(event);
				const execute = this.runtime.handlerExecutor;
				if (!execute) return undefined;
				const result = await execute(
					handler as (event: unknown, ctx: ExtensionContext) => unknown,
					args[0] as { type: string },
					args[1] as ExtensionContext,
					this.extension,
					timeoutMs,
					(kind, message) => ({
						block: true,
						reason:
							kind === "timeout"
								? `Extension ${this.extension.path} timed out after ${timeoutMs}ms`
								: `Extension ${this.extension.path} failed: ${message}`,
					}),
					options?.signal,
				);
				if ((result as { block?: boolean } | undefined)?.block === true) return result;
				if (result !== undefined) this.runtime.beforeEventResults?.set(args[0] as object, result);
				return undefined;
			}

			// `session_stop` owns a settle signal; the executor composes it with the
			// budget and reports timeout/errors exactly as the legacy path did.
			if (event === "session_stop") {
				const ev = args[0] as { signal?: AbortSignal };
				const execute = this.runtime.handlerExecutor;
				if (!execute) return undefined;
				const result = await execute(
					handler as (event: unknown, ctx: ExtensionContext) => unknown,
					ev as { type: string },
					args[1] as ExtensionContext,
					this.extension,
					handlerTimeoutForEvent(event),
					() => undefined,
					ev.signal,
				);
				if (sessionStopContinues(result as never)) return result;
				if (result !== undefined) this.runtime.beforeEventResults?.set(ev as object, result);
				return undefined;
			}

			// Read the budget at dispatch time: tests and hosts change it after
			// the plugin has loaded.
			const timeoutMs = handlerTimeoutForEvent(event);
			// `context` / `input` handlers receive an event built from the
			// dispatch-scoped state, so each listener sees the previous
			// listener's rewrite (the accumulated value lives in args[2]).
			let callArgs = args;
			if (event === "context") {
				const state = args[2] as { messages: unknown[] };
				callArgs = [{ type: "context", messages: state.messages }, args[1]] as unknown[];
			} else if (event === "input") {
				const state = args[2] as { text: string; images: unknown; source: string };
				callArgs = [
					{ type: "input", text: state.text, images: state.images, source: state.source },
					args[1],
				] as unknown[];
			} else if (event === "before_agent_start") {
				const state = args[2] as { systemPrompt: string[] };
				callArgs = [{ ...(args[0] as object), systemPrompt: state.systemPrompt }, args[1]] as unknown[];
			} else if (event === "before_provider_request") {
				const state = args[2] as { payload: unknown };
				callArgs = [{ type: "before_provider_request", payload: state.payload }, args[1]] as unknown[];
			}
			try {
				const execute = this.runtime.handlerExecutor;
				if (!execute) return undefined;
				const result = await execute(
					handler as (event: unknown, ctx: ExtensionContext) => unknown,
					(callArgs[0] ?? { type: event }) as { type: string },
					callArgs[1] as ExtensionContext,
					this.extension,
					timeoutMs,
					() => undefined,
				);
				if (event === "context") {
					const state = args[2] as { messages: unknown[] };
					const patch = result as { messages?: unknown[] } | undefined;
					if (patch?.messages !== undefined) state.messages = patch.messages;
					return undefined;
				}
				if (event === "input") {
					const state = args[2] as { text: string; images: unknown; source: string };
					const patch = result as { handled?: boolean; text?: string; images?: unknown } | undefined;
					if (patch?.handled) return patch;
					if (patch?.text !== undefined) state.text = patch.text;
					if (patch?.images !== undefined) state.images = patch.images;
					return undefined;
				}
				if (event === "tool_result") {
					// The dispatcher owns the accumulated event; the listener only
					// returns its patch, exactly like the old loop.
					const state = args[2] as { event: ToolResultEvent; modified: boolean } | undefined;
					if (state && applyToolResultPatch(state.event, result as ToolResultEventResult | undefined)) {
						state.modified = true;
					}
					return undefined;
				}
				if (event === "before_agent_start") {
					const state = args[2] as {
						messages: unknown[];
						systemPrompt: string[];
						systemPromptModified: boolean;
						cancelled: boolean;
						reason?: string;
					};
					const patch = result as
						| { message?: unknown; systemPrompt?: string | string[]; cancel?: boolean; reason?: string }
						| undefined;
					if (patch?.message) state.messages.push(patch.message);
					if (patch?.systemPrompt !== undefined) {
						state.systemPrompt =
							typeof patch.systemPrompt === "string" ? [patch.systemPrompt] : patch.systemPrompt;
						state.systemPromptModified = true;
					}
					// First refusal wins. Later handlers still run so their own
					// cleanup/fiber bookkeeping is not skipped, but they cannot
					// turn the refusal back into a delivery.
					if (patch?.cancel === true && !state.cancelled) {
						state.cancelled = true;
						if (typeof patch.reason === "string" && patch.reason.trim()) state.reason = patch.reason.trim();
					}
					return undefined;
				}
				if (event === "before_provider_request") {
					const state = args[2] as { payload: unknown };
					if (result !== undefined) state.payload = result;
					return undefined;
				}
				if (event === "cache_warming_decision") {
					const state = args[2] as { action: unknown };
					const patch = result as { action?: unknown } | undefined;
					if (patch?.action !== undefined) state.action = patch.action;
					return undefined;
				}
				if (event === "session.compacting") {
					if (result !== undefined) this.runtime.beforeEventResults?.set(args[0] as object, result);
					return undefined;
				}
				if (event === "user_bash" || event === "user_python") {
					// First non-empty result wins (the old loop's bail).
					return result ?? undefined;
				}
				if (event === "resources_discover") {
					const state = args[2] as {
						skillPaths: Array<{ path: string; extensionPath: string }>;
						promptPaths: Array<{ path: string; extensionPath: string }>;
						themePaths: Array<{ path: string; extensionPath: string }>;
					};
					const patch = result as
						| { skillPaths?: string[]; promptPaths?: string[]; themePaths?: string[] }
						| undefined;
					for (const path of patch?.skillPaths ?? []) {
						state.skillPaths.push({ path, extensionPath: this.extension.path });
					}
					for (const path of patch?.promptPaths ?? []) {
						state.promptPaths.push({ path, extensionPath: this.extension.path });
					}
					for (const path of patch?.themePaths ?? []) {
						state.themePaths.push({ path, extensionPath: this.extension.path });
					}
					return undefined;
				}
				if (CANCELABLE_PRE_EVENTS.has(event)) {
					const cancels = (result as { cancel?: unknown } | undefined)?.cancel === true;
					if (cancels) return result;
					if (result !== undefined) this.runtime.beforeEventResults?.set(args[0] as object, result);
				}
				return undefined;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (message.startsWith("handler timed out")) {
					logger.warn("Extension handler timed out", {
						extensionPath: this.extension.path,
						event,
						timeoutMs,
					});
				}
				const report = this.runtime.eventErrorSink;
				if (report) report({ extensionPath: this.extension.path, event, error: message });
				else
					logger.warn("extension lifecycle listener failed", {
						path: this.extension.path,
						event,
						error: message,
					});
			}
		};
		const off = bus.on(event, wrapped, options);
		const counts = this.runtime.eventHandlerCounts;
		counts?.set(event, (counts.get(event) ?? 0) + 1);
		let disposed = false;
		const dispose = () => {
			// Session close and plugin unload can both reach one listener; a
			// second decrement would under-count and disable later dispatches.
			if (disposed) return;
			disposed = true;
			off();
			const live = counts?.get(event);
			if (live !== undefined && counts) counts.set(event, Math.max(0, live - 1));
			// Drop the record as well: the list is the exact live-listener count
			// (diagnostics read it), and a fiber disposal must not leave it stale.
			const listeners = this.extension.eventListenerDisposers;
			const index = listeners?.indexOf(dispose) ?? -1;
			if (listeners && index >= 0) listeners.splice(index, 1);
		};
		this.extension.eventListenerDisposers ??= [];
		this.extension.eventListenerDisposers.push(dispose);
		return dispose;
	}

	registerTool<TParams extends TSchema = TSchema, TDetails = unknown>(tool: ToolDefinition<TParams, TDetails>): void {
		const registered = {
			definition: tool,
			extensionPath: this.extension.path,
		};
		this.extension.tools.set(tool.name, registered);
		for (const listener of this.extension.toolRegistrationListeners ?? []) listener(tool.name);
	}

	registerFileWriteFallback(handler: FileWriteFallbackHandler): void {
		this.extension.fileWriteFallbackHandlers.push(handler);
	}

	registerFileDeleteFallback(handler: FileDeleteFallbackHandler): void {
		this.extension.fileDeleteFallbackHandlers.push(handler);
	}

	registerCommand(
		name: string,
		options: {
			description?: string;
			getArgumentCompletions?: RegisteredCommand["getArgumentCompletions"];
			handler: RegisteredCommand["handler"];
		},
	): void {
		this.extension.commands.set(name, { name, ...options });
	}

	registerSetting(setting: ExtensionSetting): void {
		// The service owns registration; this fallback exists for loaders that run a factory
		// outside a fiber (no services). One function, so the two cannot drift.
		registerExtensionSetting(this.extension, setting, this.#settingOwner);
	}

	registerMemoryBackendProvider(provider: Parameters<typeof registerMemoryProvider>[0]): () => void {
		const dispose = registerMemoryProvider(provider);
		this.extension.memoryBackendProviders.push(dispose);
		return dispose;
	}

	/**
	 * The extension's own credential slots, namespaced to it.
	 *
	 * The namespace is the extension's label, falling back to its derived name —
	 * never its path. A path would give the same extension a different set of
	 * slots depending on where it happens to be installed, so an account someone
	 * logged into would silently vanish after a move or a reinstall.
	 *
	 * Slots are stored as the id's `scope`, not its `name`. That is what the
	 * store's key format means by a two-part id: `plugin::scope` parses back as
	 * a scope, and `plugin::name` parses back as one too — so a slot written as
	 * a name would be read back under a field nothing here reads, and
	 * `list()` would come back empty while `get()` and `delete()` kept working.
	 *
	 * Filtering happens here rather than in the store, so an extension cannot
	 * enumerate another one's secrets by naming them.
	 */
	readonly credentials: ExtensionCredentialStore = {
		get: async (name: string) => {
			const stored = await getPluginCredentialManager().get({
				pluginId: await this.#credentialNamespace(),
				scope: name,
			});
			return stored ? toExtensionCredential(stored) : null;
		},
		set: async (name: string, credential: ExtensionCredential) => {
			await getPluginCredentialManager().set(
				{ pluginId: await this.#credentialNamespace(), scope: name },
				{
					value: credential.value,
					refreshToken: credential.refreshToken,
					expiresAt: credential.expiresAt,
					clientId: credential.clientId,
					clientSecret: credential.clientSecret,
					metadata: credential.metadata,
				},
			);
		},
		delete: async (name: string) =>
			getPluginCredentialManager().delete({ pluginId: await this.#credentialNamespace(), scope: name }),
		list: async () => {
			const ids = await getPluginCredentialManager().list({ pluginId: await this.#credentialNamespace() });
			return ids.map(id => id.scope).filter((scope): scope is string => typeof scope === "string");
		},
		health: async () => {
			const status = await getPluginCredentialManager().health();
			return { healthy: status.healthy, issues: status.issues.map(issue => ({ message: issue.message })) };
		},
	};

	/**
	 * Stable per-extension namespace for credential slots.
	 *
	 * The package name, read from the nearest `package.json` above the entry —
	 * never the path, and never `label`. A path would hand back an empty store
	 * after the extension is reinstalled somewhere else, and `label` is a
	 * display string a person (or `setLabel`) can change at will, which would
	 * silently orphan every secret the extension owns. The package name is the
	 * one identifier that travels with the code.
	 *
	 * Read once and cached: it is on the credential path, which a login flow
	 * calls several times.
	 */
	#credentialNamespacePromise: Promise<string> | null = null;
	#credentialNamespace(): Promise<string> {
		this.#credentialNamespacePromise ??= readPackageNameNear(this.extension.path).then(
			// A single-file extension with no manifest still needs a namespace
			// that is stable across restarts, and its directory name is.
			name => name ?? getExtensionNameFromPath(this.extension.path),
		);
		return this.#credentialNamespacePromise;
	}

	registerComponent(component: ExtensionComponent): void {
		// The service owns the seam; this fallback runs for loaders that mount outside a fiber.
		registerComponentFor(this.extension, component);
	}

	registerRpc(method: string, handler: ExtensionRpcHandler): void {
		registerRpcFor(this.extension, method, handler);
	}

	registerWebRoute(route: PluginWebRouteRequest): () => void {
		return registerWebRouteFor(this.extension, route);
	}

	registerSkill(skill: ExtensionSkillDeclaration): void {
		if (!skill || typeof skill.name !== "string" || skill.name.length === 0) {
			throw new TypeError("registerSkill: skill.name is required");
		}
		this.extension.skills.push(skill);
	}

	registerSubagent(def: SubagentDefinition): { name: string } {
		const agent = normalizeSubagentDefinition(def);
		this.extension.subagents.set(agent.name, agent);
		return { name: agent.name };
	}

	unregisterSubagent(name: string): boolean {
		return this.extension.subagents.delete(name);
	}

	registerSearchProvider(provider: SearchProviderDescriptor): { id: string } {
		const registered = registerWebSearchProvider(provider, {
			owner: this.extension.path,
			generation: this.extension,
		});
		return { id: registered.id };
	}

	unregisterSearchProvider(id: string): boolean {
		return unregisterWebSearchProvider(id, { owner: this.extension.path });
	}

	registerCompactionMethodProvider(provider: CompactionMethodProvider): () => void {
		// Ownership rides the extension's effect registry: unload, hot reload and
		// session shutdown release the method through the same pass that releases
		// every other registration this extension made.
		const dispose = registerCompactionMethod(provider);
		return registerEffect(this.extension, dispose, `compaction method ${provider.id}`);
	}

	registerCompactionThresholdStrategy(strategy: CompactionThresholdStrategy): () => void {
		const dispose = registerThresholdStrategy(strategy);
		return registerEffect(this.extension, dispose, `compaction threshold strategy ${strategy.id}`);
	}

	registerMagicKeyword(keyword: ExtensionMagicKeyword): void {
		registerMagicKeywordFor(this.extension, keyword);
	}

	registerToolView(tool: string, options: { moduleUrl: string; label?: string }): void {
		if (typeof tool !== "string" || tool.length === 0) {
			throw new TypeError("registerToolView: tool name is required");
		}
		if (!options?.moduleUrl || typeof options.moduleUrl !== "string") {
			throw new TypeError(`registerToolView: moduleUrl required for tool "${tool}"`);
		}
		this.extension.toolViews.push({
			tool,
			moduleUrl: options.moduleUrl,
			...(options.label ? { label: options.label } : {}),
		});
	}

	registerWidget(widget: ExtensionWidget): void {
		registerWidgetFor(this.extension, widget);
	}

	/** Contribute a markdown block renderer. Same validation shape as
	 *  `registerWidget`: the module is compiled by the daemon and imported by
	 *  the GUI, so the parts the host cannot infer are required up front. */
	registerMarkdownBlock(block: ExtensionMarkdownBlock): void {
		registerMarkdownBlockFor(this.extension, block);
	}

	registerPrompt(section: ExtensionPromptSection): void {
		this.extension.promptSections.push(section);
	}

	registerMode(mode: ExtensionModeDefinition): void {
		this.extension.modes.push(mode);
	}

	setLabel(label: string): void {
		this.extension.label = label;
	}

	registerShortcut(
		shortcut: KeyId,
		options: {
			description?: string;
			handler: (ctx: ExtensionContext) => Promise<void> | void;
		},
	): void {
		this.extension.shortcuts.set(shortcut, { shortcut, extensionPath: this.extension.path, ...options });
	}

	registerFlag(
		name: string,
		options: { description?: string; type: "boolean" | "string"; default?: boolean | string },
	): void {
		this.extension.flags.set(name, { name, extensionPath: this.extension.path, ...options });
		if (options.default !== undefined) {
			this.runtime.flagValues.set(name, options.default);
		}
	}

	registerMessageRenderer<T>(customType: string, renderer: MessageRenderer<T>): void {
		this.extension.messageRenderers.set(customType, renderer as MessageRenderer);
	}

	registerAssistantThinkingRenderer(renderer: AssistantThinkingRenderer): void {
		this.extension.assistantThinkingRenderers.push(renderer);
	}
	registerComposerShape(definition: ComposerShapeDefinition): void {
		const id = definition.style.id;
		if (id.length === 0 || id !== id.trim()) {
			throw new TypeError("Composer shape id must be a non-empty trimmed string");
		}
		if (definition.label.trim().length === 0) {
			throw new TypeError(`Composer shape "${id}" must have a label`);
		}
		if (isBuiltinComposerStyle(id)) {
			throw new Error(`Cannot replace built-in composer shape "${id}"`);
		}
		this.extension.composerShapes.set(id, definition);
	}
	registerNotificationChannel(
		channel: string,
		options?: { label?: string },
	): (message: ExtensionNotificationMessage) => void {
		if (typeof channel !== "string" || channel.length === 0) {
			throw new TypeError("registerNotificationChannel: channel must be a non-empty string");
		}
		const send = (message: ExtensionNotificationMessage) => {
			this.runtime.emitNotification?.(channel, message);
		};
		this.extension.notificationChannels.push({
			channel,
			...(options?.label ? { label: options.label } : {}),
			send,
		});
		return send;
	}

	registerService(name: string, service: ExtensionService): void {
		if (typeof name !== "string" || name.length === 0) {
			throw new TypeError("registerService: name must be a non-empty string");
		}
		if (typeof service !== "object" || service === null) {
			throw new TypeError(`registerService: service for "${name}" must be an object`);
		}
		const start = typeof service.start === "function" ? service.start : undefined;
		const stop = typeof service.stop === "function" ? service.stop : undefined;
		this.extension.services.push({ name, ...(start ? { start } : {}), ...(stop ? { stop } : {}) });
	}

	registerThemeToken(key: string, value: string): void {
		if (typeof key !== "string" || key.length === 0) {
			throw new TypeError("registerThemeToken: key must be a non-empty string");
		}
		if (typeof value !== "string") {
			throw new TypeError(`registerThemeToken: value for "${key}" must be a string`);
		}
		this.extension.themeTokens.push({ key, value });
	}
	registerStatusBarSegment(id: string, options: { label: string; order?: number; renderKey?: string }): void {
		if (typeof id !== "string" || id.length === 0) {
			throw new TypeError("registerStatusBarSegment: id must be a non-empty string");
		}
		if (typeof options?.label !== "string" || options.label.length === 0) {
			throw new TypeError(`registerStatusBarSegment: label for "${id}" must be a non-empty string`);
		}
		this.extension.statusBarSegments.push({
			id,
			label: options.label,
			...(options.order !== undefined ? { order: options.order } : {}),
			...(options.renderKey !== undefined ? { renderKey: options.renderKey } : {}),
		});
	}

	registerScrollbarSkin(skin: ExtensionScrollbarSkin): void {
		registerScrollbarSkinFor(this.extension, skin);
	}

	registerDestination(destination: ExtensionDestination): void {
		registerDestinationFor(this.extension, destination);
	}

	getFlag(name: string): boolean | string | undefined {
		if (!this.extension.flags.has(name)) return undefined;
		return this.runtime.flagValues.get(name);
	}

	sendMessage<T = unknown>(
		message: CustomMessagePayload<T>,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): void {
		this.runtime.sendMessage(message, options);
	}

	sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp" },
	): void {
		this.runtime.sendUserMessage(content, options);
	}

	appendEntry(customType: string, data?: unknown): void {
		this.runtime.appendEntry(customType, data);
	}

	exec(command: string, args: string[], options?: ExecOptions) {
		return execCommand(command, args, options?.cwd ?? this.cwd, options);
	}

	getActiveTools(): string[] {
		return this.runtime.getActiveTools();
	}

	getAllTools(): ToolInfo[] {
		return this.runtime.getAllTools();
	}

	setActiveTools(toolNames: string[]): Promise<void> {
		return this.runtime.setActiveTools(toolNames);
	}

	getCommands() {
		return this.runtime.getCommands();
	}

	setModel(model: Model): Promise<boolean> {
		return this.runtime.setModel(model);
	}

	getThinkingLevel(): ThinkingLevel | undefined {
		return this.runtime.getThinkingLevel();
	}

	setThinkingLevel(level: ThinkingLevel, persist?: boolean): void {
		this.runtime.setThinkingLevel(level, persist);
	}

	getServiceTiers(): Readonly<ServiceTierByFamily> {
		return { ...this.runtime.getServiceTiers() };
	}

	setServiceTier(family: ServiceTierFamily, tier: ServiceTier | undefined): void {
		if (!isServiceTierFamily(family) || (tier !== undefined && !isServiceTierForFamily(family, tier))) {
			throw new TypeError(`Invalid service tier "${String(tier)}" for family "${String(family)}"`);
		}
		this.runtime.setServiceTier(family, tier);
	}

	getSessionName(): string | undefined {
		return this.runtime.getSessionName();
	}

	setSessionName(name: string): Promise<void> {
		return this.runtime.setSessionName(name);
	}

	registerProvider(name: string, config: ProviderConfig): void {
		this.runtime.registerProvider(name, config, this.extension.path);
	}

	unregisterProvider(name: string): void {
		this.runtime.unregisterProvider(name, this.extension.path);
	}

	registerMediaProvider(config: MediaProviderConfig): void {
		this.extension.mediaProviders.push({ config, sourceId: this.extension.path });
		this.runtime.registerMediaProvider(config, this.extension.path);
	}

	unregisterMediaProvider(id: string): void {
		this.extension.mediaProviders = this.extension.mediaProviders.filter(entry => entry.config.id !== id);
		this.runtime.unregisterMediaProvider(id, this.extension.path);
	}

	registerDesignSystem(config: DesignSystemConfig): void {
		this.extension.designSystems.push({ config, sourceId: this.extension.path });
		this.runtime.registerDesignSystem(config, this.extension.path);
	}

	unregisterDesignSystem(id: string): void {
		this.extension.designSystems = this.extension.designSystems.filter(entry => entry.config.id !== id);
		this.runtime.unregisterDesignSystem(id, this.extension.path);
	}
}

/**
 * Create an Extension object with empty collections.
 */
export function createPluginRecord(extensionPath: string, resolvedPath: string): Extension {
	return {
		path: extensionPath,
		resolvedPath,
		track: "extension",
		tools: new Map(),
		toolRegistrationListeners: new Set(),
		assistantThinkingRenderers: [],
		fileWriteFallbackHandlers: [],
		fileDeleteFallbackHandlers: [],
		messageRenderers: new Map(),
		composerShapes: new Map(),
		commands: new Map(),
		flags: new Map(),
		shortcuts: new Map(),
		settings: new Map(),
		components: [],
		promptSections: [],
		modes: [],
		rpcs: new Map(),
		webRoutes: [],
		skills: [],
		subagents: new Map(),
		toolViews: [],
		widgets: [],
		markdownBlocks: [],
		notificationChannels: [],
		services: [],
		memoryBackendProviders: [],
		eventListenerDisposers: [],
		themeTokens: [],
		mediaProviders: [],
		designSystems: [],
		statusBarSegments: [],
		scrollbarSkins: [],
		destinations: [],
		magicKeywords: [],
	};
}

/**
 * Runs an extension factory with provider registration rollback on failure.
 * Restores the complete registration queue when the factory throws because an
 * extension may unregister entries queued by an earlier extension.
 */
type PluginFactoryApi = PluginAPI | ExtensionAPI;

async function runExtensionFactory(
	factory: ExtensionFactory,
	api: PluginFactoryApi,
	runtime: IExtensionRuntime,
	config?: Record<string, unknown>,
): Promise<unknown> {
	const providerRegistrationCheckpoint = [...runtime.pendingProviderRegistrations];
	const mediaProviderCheckpoint = [...runtime.pendingMediaProviderRegistrations];
	const designSystemCheckpoint = [...runtime.pendingDesignSystemRegistrations];

	try {
		// The factory's return value is the object its `provide` names refer to
		// (Cordis `apply` contract); host-scope loading publishes it.
		return await factory(api as never, config);
	} catch (error) {
		runtime.pendingProviderRegistrations.splice(
			0,
			runtime.pendingProviderRegistrations.length,
			...providerRegistrationCheckpoint,
		);
		runtime.pendingMediaProviderRegistrations.splice(
			0,
			runtime.pendingMediaProviderRegistrations.length,
			...mediaProviderCheckpoint,
		);
		runtime.pendingDesignSystemRegistrations.splice(
			0,
			runtime.pendingDesignSystemRegistrations.length,
			...designSystemCheckpoint,
		);
		throw error;
	}
}

export async function runPluginInFiber(
	extension: Extension,
	runtime: IExtensionRuntime,
	cwd: string,
	eventBus: EventBus,
	factory: ExtensionFactory,
	createApi: (ownContext: Context) => PluginFactoryApi,
	config?: Record<string, unknown>,
	/** Tag the instance's context as part of one preset generation. */
	scopeTag?: object,
	/**
	 * The `inject`/`provide` ledger this mount's dependencies resolve through.
	 *
	 * Delivery needs it: a name a sibling plugin published is reachable through
	 * `ctx.service(name)` on the SAME registry the gate consulted, so a dependency
	 * that passed the gate cannot be unreachable at use time. Omitted for mounts with
	 * no plugin-to-plugin services (inline factories, one-off loads).
	 */
	serviceRegistry?: ServiceRegistry,
	/**
	 * The names this entry declares in `provide`.
	 *
	 * A plugin that publishes a name the bus also installs a placeholder for (a host
	 * plugin providing the very service its consumers inject) keeps its provision in
	 * its own isolated scope: consumers read the bus placeholder, which delegates to
	 * the host registry the mount publishes into, and the provision itself never
	 * collides with the placeholder.
	 */
	provideNames?: readonly string[],
): Promise<unknown> {
	const bus = ensurePluginEventBus(runtime) as unknown as Context;
	// Install the plugin-facing services once per bus, before any entry runs. `provide` on the
	// host context makes each name resolvable from every plugin fiber under it, which is how a
	// plugin's `inject: ["tools"]` is satisfied by the SAME instance every other plugin sees.
	// Awaiting the installation matters: a fiber created before its services activate commits
	// nothing, and Cordis settles `await fiber` anyway, so the entry would never run.
	await ensurePluginServices(bus);
	extension.config = config;
	let published: unknown;
	let ran = false;
	// Every plugin fiber injects the services this host publishes. Cordis refuses to read a
	// service a context has not declared, and the façade reads them on the plugin's behalf, so
	// declaring them here is what keeps "a plugin may just use ctx.tools" true while still going
	// through the framework's own dependency check.
	const fiber = bus.inject(PLUGIN_SERVICE_NAMES as unknown as string[], async scope => {
		// The plugin record rides on the fiber's own context, which is how a shared service
		// learns whose registration it is handling: Cordis binds `this.ctx` to the RESOLVING
		// fiber, so `ctx.tools.register()` inside a plugin sees this context and can read its
		// own record from it. One service instance then serves every plugin without a wrapper
		// object per plugin — which is what the facade's `bind(this)` was imitating.
		//
		// `setLabel` rides here for the same reason: it names ONE plugin instance, so it is
		// per-fiber metadata like the record itself, not a capability a service provides.
		const tagged = (scope as Context).extend({
			[PLUGIN_KEY]: extension,
			[PLUGIN_RUNTIME_KEY]: runtime,
			setLabel: (label: string) => {
				extension.label = label;
			},
		});
		// Ownership follows the call site, which is the rule the facade implemented for
		// `pi.effect`: an effect registered in `apply` belongs to the plugin's fiber, one
		// registered inside a session handler belongs to the session's fiber. Cordis's own
		// `ctx.effect` has no ambient scope, so the plugin context carries this one method
		// that resolves the live session first.
		Object.defineProperty(tagged, "effect", {
			value: (execute: () => unknown, label?: string) => {
				const session = currentSessionScope();
				// `scope` is the fiber's own context: its `effect` is Cordis's, not this
				// override (which lives on the derived `tagged` object).
				return (session?.context ?? scope).effect(execute as never, label);
			},
			configurable: true,
			enumerable: true,
		});
		if (serviceRegistry) {
			// The delivery half of `inject`, on the same ledger the mount gate reads. A host
			// service is a capability the plugin already holds, so asking for one by name
			// stays a declaration error; an unknown plugin name is `undefined` so a
			// provider that unloads can be noticed rather than crash the consumer.
			Object.defineProperty(tagged, "service", {
				value: <T = unknown>(name: string): T | undefined =>
					serviceRegistry.host.has(name) ? undefined : serviceRegistry.resolve<T>(name),
				configurable: true,
				enumerable: true,
			});
		}
		const ownContext = (() => {
			let scoped = tagged;
			for (const name of provideNames ?? []) scoped = scoped.isolate(name);
			return scopeTag ? (scoped as Context).extend({ [PRESET_SCOPE_TAG]: scopeTag }) : scoped;
		})();
		const api = createApi(ownContext);
		ran = true;
		published = await runExtensionFactory(factory, api, runtime, config);
	});
	// Errors from the factory reject the fiber; awaiting it keeps the load-time
	// error contract (`Failed to load extension: …`) unchanged. A failed load
	// still disposes the half-started fiber so it cannot linger in the registry.
	try {
		await fiber;
	} catch (error) {
		await fiber.dispose().catch(() => {});
		throw error;
	}
	if (!ran) {
		// The fiber was born with a dependency it could not commit and Cordis settled the
		// await without entering the body. Report it instead of returning a half-mounted
		// extension whose factory never ran.
		const unresolved = (Object.keys(fiber.inject ?? {}) as string[]).filter(
			name => fiber.committed?.[name] === undefined,
		);
		await fiber.dispose().catch(() => {});
		throw new Error(
			`plugin never activated: unresolved dependenc${unresolved.length === 1 ? "y" : "ies"} ${
				unresolved.length > 0 ? unresolved.join(", ") : "(no inject declared)"
			}`,
		);
	}
	extension.fiber = {
		get state() {
			return fiber.state;
		},
		getEffects: () => fiber.getEffects().map(effect => ({ label: effect.label })),
		dispose: async () => {
			// Seats collapse before the fiber does: a contribution riding one of
			// this component's seats must stop while its plugin code is still loaded
			// (its disposer may touch module state), not after the fiber tore down.
			for (const release of extension.seatDeclarations ?? []) release();
			extension.seatDeclarations = [];
			await fiber.dispose();
		},
	};
	return published;
}

export async function loadPluginFromFactory(
	factory: ExtensionFactory,
	cwd: string,
	eventBus: EventBus,
	runtime: IExtensionRuntime,
	name = "<inline>",
	/** Optional sink for the factory's return value (the `provide` payload). */
	capture?: { published?: unknown },
	/** Coerced `musepi.config` values, handed to `apply(ctx, config)`. */
	config?: Record<string, unknown>,
): Promise<Extension> {
	const extension = createPluginRecord(name, name);
	const published = await runPluginInFiber(
		extension,
		runtime,
		cwd,
		eventBus,
		factory,
		// An inline factory is Track A: the same real context a file entry receives.
		ownContext => ownContext as unknown as PluginAPI,
		config,
	);
	if (capture) capture.published = published;
	return extension;
}

/** 已知组件槽位(单一权威 @musepi/collab-proto/extension-slots,与 GUI 侧共用)。
 *  daemon 是校验权威,GUI 按同样规则挂载。 */
