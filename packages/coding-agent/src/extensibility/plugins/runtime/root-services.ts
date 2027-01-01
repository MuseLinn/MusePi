/**
 * The process root's service rows: every plugin-facing service, one instance
 * each, mounted once on the single Cordis root.
 *
 * dsh mounts each service as a row in `cordis.patch.yml`, so a service's
 * lifetime is its fiber and a bundle can enable, replace or disable it on its
 * own. MusePi keeps that relation by passing each class to `ctx.plugin` on the
 * root instead of `new`ing it onto a bus, where it would live exactly as long
 * as the bus and could not be removed.
 *
 * This module is the single mounting owner for root services. `compat` is a
 * row like the other twenty-eight, but it belongs to **Track B** (foreign-format
 * compatibility, not the dsh-aligned Track A runtime) and its injectability is
 * narrower: it is
 * not in `PLUGIN_SERVICE_NAMES` (the Track B legacy pool), and only the host
 * registry names it as a host service. A session or preset plugin therefore
 * cannot inject it, while a host-scope plugin can register another foreign
 * format into the same registry the host readers use.
 *
 * The dsh bundle provider is registered after all service fibers settle, so
 * "the root is ready" and "the dsh format is describable" are the same fact.
 * `describeDshBundle` itself stays a plain exported function — the provider
 * is a registration, not a replacement.
 */

import type { Context } from "@deepseek-ai/cordis";
import { formatCompatProviders } from "../compat/format-providers";
import { dshBundleCompatProvider } from "../dsh/dsh-bundle";
import { AgentService } from "../services/agent-service";
import { PluginCommandsService } from "../services/commands-service";
import { CompactionService } from "../services/compaction-service";
import { CompatService } from "../services/compat-service";
import { CredentialsService } from "../services/credentials-service";
import { DesignSystemsService } from "../services/design-systems-service";
import { DestinationsService } from "../services/destinations-service";
import { FilesService } from "../services/files-service";
import { FlagsService } from "../services/flags-service";
import { FsService } from "../services/fs-service";
import { LlmBridgeService } from "../services/llm-service";
import { MagicKeywordsService } from "../services/magic-keywords-service";
import { MediaProvidersService } from "../services/media-providers-service";
import { MemoryService } from "../services/memory-service";
import { ModesService } from "../services/modes-service";
import { MotionService } from "../services/motion-service";
import { ProvidersService } from "../services/providers-service";
import { RpcService } from "../services/rpc-service";
import { SearchService } from "../services/search-service";
import { ServicesService } from "../services/services-service";
import { SessionActionsService } from "../services/session-actions-service";
import { SessionService } from "../services/session-service";
import { SettingsService } from "../services/settings-service";
import { ShellService } from "../services/shell-service";
import { SkillsService } from "../services/skills-service";
import { SkinsService } from "../services/skins-service";
import { SlotsService } from "../services/slots-service";
import { SubagentsService } from "../services/subagents-service";
import { SystemPromptService } from "../services/system-prompt-service";
import { ToolManagementService } from "../services/tool-management-service";
import { PluginToolsService } from "../services/tools-service";
import { UiService } from "../services/ui-service";
import { WorkingDirectoryService } from "../services/working-directory-service";
import { hostRoot } from "./host-root";

const SERVICES_INSTALLED = Symbol.for("musepi.pluginServices");

const ROOT_SERVICES = [
	PluginToolsService,
	PluginCommandsService,
	SystemPromptService,
	MemoryService,
	CredentialsService,
	SubagentsService,
	WorkingDirectoryService,
	SettingsService,
	SlotsService,
	RpcService,
	SkinsService,
	MotionService,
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
	FsService,
	ShellService,
	LlmBridgeService,
	ServicesService,
	ModesService,
	DesignSystemsService,
	MediaProvidersService,
	AgentService,
] as const;

type RootMarkedContext = Context & {
	[SERVICES_INSTALLED]?: Promise<void>;
	compatReady?: Promise<CompatService>;
};

/**
 * Mount every root service once, awaiting their fibers.
 *
 * Cordis starts a fiber pending and activates it a microtask later; a plugin
 * fiber created in the same tick finds no implementation to commit, stays
 * PENDING, and `fiber.await()` still resolves — so the factory silently never
 * ran. Awaiting all service fibers makes every injected name resolvable
 * before the first plugin fiber is created.
 *
 * `compat` is not in this list: it has its own on-demand owner
 * ({@link ensureCompatService}) because a host reader may need only a format
 * answer, and mounting twenty-eight unrelated fibers for it would charge a
 * profile listing or an install report for services it never reads.
 *
 * The promise is keyed on the root itself, so a fresh root after
 * `resetHostRoot()` mounts a fresh set instead of resolving to the detached
 * tree's promise.
 */
export function ensureRootServices(): Promise<void> {
	const marked = hostRoot() as RootMarkedContext;
	marked[SERVICES_INSTALLED] ??= (async () => {
		const fibers = ROOT_SERVICES.map(service => marked.plugin(service as never, undefined as never));
		await Promise.all(fibers);
		// Compat is a root row too, just mounted by its own owner. Awaiting it
		// here keeps the promise's meaning: every root service resolves.
		await ensureCompatService();
	})();
	return marked[SERVICES_INSTALLED];
}

/**
 * The process's `compat` service, mounted alone on first use.
 *
 * This is the single mounting owner for the row, and it also registers the
 * built-in providers exactly once. A host reader (capability report, profile
 * inventory) can therefore ask for a format without paying for the other
 * service fibers; a plugin mount calls `ensureRootServices`, which awaits this
 * promise so the name is resolvable before the first plugin fiber is created.
 */
export function ensureCompatService(): Promise<CompatService> {
	const marked = hostRoot() as RootMarkedContext;
	marked.compatReady ??= (async () => {
		let compat = marked.get("compat", false) as CompatService | undefined;
		if (compat === undefined) {
			await marked.plugin(CompatService);
			compat = marked.get("compat", false) as CompatService | undefined;
		}
		if (compat === undefined) {
			throw new Error("compat service did not provide itself on the host root");
		}
		compat.register(dshBundleCompatProvider);
		for (const provider of formatCompatProviders) compat.register(provider);
		return compat;
	})();
	return marked.compatReady;
}
