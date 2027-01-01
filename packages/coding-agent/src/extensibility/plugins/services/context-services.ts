/**
 * Declare the plugin-facing services on the Cordis `Context`.
 *
 * This is the shape dsh uses: capabilities are services, and a plugin reaches them as
 * `ctx.tools` / `ctx.commands` / `ctx.settings` on the real context. Declaring them here is
 * what makes that spelling type-check without any facade in between.
 *
 * The classes themselves live in `core-services.ts`; this file only adds the names, so a
 * plugin author's editor sees `ctx.tools.register(…)` and the implementation stays free to
 * change.
 */

// Side-effect import: declares MusePi's domain events on the Cordis `Events` interface, so a
// plugin holding the real `Context` can subscribe with `ctx.on('session_start', …)`.
import "../domain-events";
import type { HmrService } from "../hmr/service";
import type { AgentService } from "./agent-service";
import type { PluginCommandsService } from "./commands-service";
import type { CompactionService } from "./compaction-service";
import type { CompatService } from "./compat-service";
import type { DesignSystemsService } from "./design-systems-service";
import type { DestinationsService } from "./destinations-service";
import type { FilesService } from "./files-service";
import type { FlagsService } from "./flags-service";
import type { FsService } from "./fs-service";
import type { LlmBridgeService } from "./llm-service";
import type { MagicKeywordsService } from "./magic-keywords-service";
import type { MediaProvidersService } from "./media-providers-service";
import type { MemoryService } from "./memory-service";
import type { ModesService } from "./modes-service";
import type { MotionService } from "./motion-service";
import type { ProvidersService } from "./providers-service";
import type { RpcService } from "./rpc-service";
import type { SearchService } from "./search-service";
import type { ServicesService } from "./services-service";
import type { SessionActionsService } from "./session-actions-service";
import type { SessionService } from "./session-service";
import type { SettingsService } from "./settings-service";
import type { ShellService } from "./shell-service";
import type { SkillsService } from "./skills-service";
import type { SkinsService } from "./skins-service";
import type { SlotsService } from "./slots-service";
import type { SubagentsService } from "./subagents-service";
import type { SystemPromptService } from "./system-prompt-service";
import type { ToolManagementService } from "./tool-management-service";
import type { PluginToolsService } from "./tools-service";
import type { UiService } from "./ui-service";
import type { WorkingDirectoryService } from "./working-directory-service";

declare module "@deepseek-ai/cordis" {
	interface Context {
		/** Per-instance display label the mount records (`cordis_inspect` shows it). */
		setLabel(label: string): void;
		readonly tools: PluginToolsService;
		readonly commands: PluginCommandsService;
		readonly settings: SettingsService;
		readonly systemPrompt: SystemPromptService;
		readonly memory: MemoryService;
		readonly subagents: SubagentsService;
		readonly workingDirectory: WorkingDirectoryService;
		readonly slots: SlotsService;
		readonly rpc: RpcService;
		readonly skins: SkinsService;
		readonly motion: MotionService;
		readonly destinations: DestinationsService;
		readonly magicKeywords: MagicKeywordsService;
		readonly sessionActions: SessionActionsService;
		readonly toolManagement: ToolManagementService;
		readonly skills: SkillsService;
		readonly compaction: CompactionService;
		readonly providers: ProvidersService;
		readonly flags: FlagsService;
		readonly search: SearchService;
		readonly session: SessionService;
		readonly hmr: HmrService;
		readonly ui: UiService;
		readonly files: FilesService;
		readonly fs: FsService;
		readonly shell: ShellService;
		readonly llm: LlmBridgeService;
		readonly services: ServicesService;
		readonly modes: ModesService;
		readonly designSystems: DesignSystemsService;
		readonly mediaProviders: MediaProvidersService;
		readonly agent: AgentService;
		/**
		 * The host-side foreign-format registry (`services/compat-service.ts`).
		 *
		 * A root row like the other services, but narrower by registry: absent
		 * from `PLUGIN_SERVICE_NAMES`, and named only by the host-scope
		 * registry. A host-scope plugin may inject it to register a format;
		 * session and preset plugins are refused by their mount gate.
		 */
		readonly compat: CompatService;
	}
}
