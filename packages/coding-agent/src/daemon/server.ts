/**
 * MusePi daemon — `musepi serve`.
 *
 * Independent process exposing the @musepi/sdk JSON-RPC method table over a
 * unix socket (newline-delimited JSON frames — the same framing the launch
 * broker uses). First-run scope (Phase 3 minimal surface): system.* +
 * session.create/list/subscribe/cancel/resume against a real AgentSession,
 * so the daemon boundary, RPC transport, method table and the session event
 * stream are all exercised end to end.
 *
 * Transport note: this server is local-only (unix socket), so auth is
 * effectively local for every method. The public/session/local matrix in
 * @musepi/sdk becomes a real gate when a remote transport (relay/tunnel) is
 * added — see the daemon design decisions.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
	LibraryAppPinParams,
	LibraryAppRenameParams,
	LibraryAppSaveParams,
	LibraryAppUpdateParams,
	LibraryListParams,
	LibraryReadParams,
} from "@musepi/library";
import type { AgentEvent } from "@musepi/pi-agent-core";
import { agentPauseGate } from "@musepi/pi-agent-core";
import { resolveUsedFraction, type UsageReport } from "@musepi/pi-ai";
import { resolveModelCapabilities } from "@musepi/pi-catalog/identity";
import type { DesktopSession } from "@musepi/pi-natives";
import {
	compareVersions,
	getAgentDir,
	getApprovalAuditPath,
	getBlobsDir,
	getConfigRootDir,
	getMCPConfigPath,
	getSessionsDir,
	logger,
	prompt,
	updateManifestUrlForVersion,
	VERSION,
	withTimeout,
} from "@musepi/pi-utils";
import { interceptUnhandledRejections } from "@musepi/pi-utils/postmortem";
import type {
	AgentEvent as WireAgentEvent,
	ConnectorRequestAnswerParams,
	MessageDisplayContext,
	SecretAnswerParams,
	SecretDeleteParams,
	SecretPassphraseParams,
	SecretProviderConnectParams,
	SecretProviderDisconnectParams,
	SecretProviderRefreshParams,
	SecretProviderSetBotsParams,
	SecretProxyApprovalAnswerParams,
	SecretProxyUsesParams,
	SecretRephraseParams,
	SecretSetMcpGrantParams,
	SecretSetParams,
	SecretUpdateParams,
	SessionEntry,
	WireMessage,
} from "@musepi/pi-wire";
import { messageKey } from "@musepi/sdk";
import { YAML } from "bun";
import { ApprovalLedger } from "../approval/ledger";
import { JobLedger } from "../async/job-ledger";
import { AsyncJobManager } from "../async/job-manager";
import { transcriptHasBegun } from "../bots/opening";
import { reset as resetCapabilities } from "../capability";
import {
	ChannelAccess,
	ChannelCommandHandler,
	channelFailureText,
	type ChannelKind,
	type ChannelMessageOrigin,
	ChannelRegistry,
	type ChannelReplyTarget,
	ChannelStreamBridge,
	ChannelTurnRouter,
	DingtalkChannel,
	DiscordChannel,
	FeishuChannel,
	type FeishuEdition,
	FeishuRegistrationManager,
	HuaweiTodayChannel,
	materializeIncomingFiles,
	peerKeyOfTarget,
	QqChannel,
	SlackChannel,
	TelegramChannel,
	WechatChannel,
	WecomChannel,
} from "../channels";
import { loadChannelBindings, saveChannelBindings } from "../channels/bindings";
import { BUILTIN_PLUGINS, loadChannelPlugins } from "../channels/plugins";
import { deleteCpolarAuthtoken, storeCpolarAuthtoken } from "../collab/cpolar";
import { CollabDeviceDirectory } from "../collab/device-directory";
import { exposureRegistry, type ExposureStatus, LAN_EXPOSURE, lanExposureStatus } from "../collab/exposure";
import { CollabHost } from "../collab/host";
import { type LanBeaconHandle, startLanBeacon } from "../collab/lan-beacon";
import {
	configuredExposure,
	ensureBuiltinExposures,
	findLanIpv4,
	LocalShareManager,
	shareCandidateUrls,
} from "../collab/local-share";
import { configureNgrokAuthtoken } from "../collab/ngrok";
import { PairCodes, PairResolveLimiter } from "../collab/pair-codes";
import { PairRequestLimiter, PairRequests } from "../collab/pair-requests";
import { startTailscaleLogin } from "../collab/tailscale-serve";
import {
	deleteCloudflaredTunnelToken,
	listCloudflaredTunnelIds,
	normalizeTunnelHostname,
	startCloudflaredLogin,
	storeCloudflaredTunnelToken,
	tunnelIdFromToken,
} from "../collab/tunnel";
import { findConfigFile } from "../config";
import { resolvePrewalkTarget, resolveProviderModelReference } from "../config/model-resolver";
import type { Settings } from "../config/settings";
// TUI /debug selector parity (desktop adaptation): the same pure helpers the
// TUI debug menu uses, exposed as debug.* RPCs so the GUI can render its own
// diagnostics panel. Only TUI-free modules are imported here (report-bundle,
// system-info, profiler, remote-debugger, raw-sse-buffer — no pi-tui).
import { type CpuProfile, generateHeapSnapshotData, type ProfilerSession, startCpuProfile } from "../debug/profiler";
import { getRemoteDebugger, startRemoteDebuggerServer } from "../debug/remote-debugger";
import { clearArtifactCache, createReportBundle, getArtifactCacheStats, getLogText } from "../debug/report-bundle";
import { collectSystemInfo, formatSystemInfo } from "../debug/system-info";
import { clearPluginRootsAndCaches, resolveActiveProjectRegistryPath } from "../discovery/helpers";
import { extensionEntriesNeedingReload } from "../extensibility/plugins/compat/legacy-pi-compat";
import type { HmrChange, HmrService } from "../extensibility/plugins/hmr/service";
import { getHostService } from "../extensibility/plugins/runtime/host-services";
import { buildSkillPromptMessage, parseSkillInvocation } from "../extensibility/skills";
import { expandSlashCommand, loadSlashCommands } from "../extensibility/slash-commands";
import { copyLocalArtifacts, resolveLocalRoot, resolveLocalUrlToPath } from "../internal-urls/local-protocol";
import { MemoryReviewScheduler } from "../memories/review-scheduler";
import { memoryDirectoryFor } from "../memory-backend/memory-directory";
import { resolveApprovedPlan, resolvePlanTitle } from "../plan-mode/approved-plan";
import { listPlanFiles, readPlanFile, writePlanFile } from "../plan-mode/plan-files";
import { getDesignSystem } from "../presets/design-systems";
import { presetsDir } from "../presets/locations";
import guidedGoalInterviewPrompt from "../prompts/goals/guided-goal-interview.md" with { type: "text" };
import manualContinuePrompt from "../prompts/system/manual-continue.md" with { type: "text" };
import planModeApprovedPrompt from "../prompts/system/plan-mode-approved.md" with { type: "text" };
import planModeCompactInstructionsPrompt from "../prompts/system/plan-mode-compact-instructions.md" with { type: "text" };
import { createRemoteApprovalProvider } from "../remote-access/approval-provider";
import { agentRoleOf, sessionRowTitle } from "../session/agent-role";
import type { PrewalkSnapshot } from "../session/agent-session-types";
import { BlobStore, isBlobRef, resolveImageData } from "../session/blob-store";
import type { CompactMode } from "../session/compact-modes";
import { collectPendingToolCalls } from "../session/exit-diagnostics";
import {
	createForeignSessionStore,
	foreignSessionRow,
	foreignSessionSourceName,
	foreignSessionSources,
	persistForeignSession,
} from "../session/foreign-session-import";
import type { ForeignSessionInfo, ForeignSessionSource } from "../session/foreign-session-store";
import { importedRecord, loadImportLedger, recordImportedSession } from "../session/import-ledger";
import {
	countUiRepairChainAttempts,
	hasUiBlockRepairSignature,
	MAX_AUTO_UI_REPAIRS_PER_CHAIN,
	normalizeUiBlockRepairDetails,
	SKILL_PROMPT_MESSAGE_TYPE,
	UI_BLOCK_REPAIR_MESSAGE_TYPE,
} from "../session/messages";
import { botAgentFacts, groupAgentFacts, isBotHeader, sessionKindOf, sessionOwnerOf } from "../session/session-kind";
import { executeAcpBuiltinSlashCommand } from "../slash-commands/acp-builtins";
import { lookupBuiltinSlashCommand } from "../slash-commands/builtin-registry";
import { parseSlashCommand } from "../slash-commands/helpers/parse";
import { resolvePromptInput } from "../system-prompt";
import { refreshAgentDiscovery } from "../task";
import { RUN_HISTORY_LIMIT } from "../task/run-record";
import type { ConfiguredThinkingLevel } from "../thinking";
import { parseConfiguredThinkingLevel } from "../thinking";
import type { CollabToolHandle } from "../tools/collab";
import {
	DEFAULT_IMAGE_MODELS,
	extractCustomMediaProvidersFromModelsConfig,
	getExtensionMediaProviders,
	IMAGE_PROVIDER_CHOICES,
	IMAGE_PROVIDER_MODELS,
	mergeCustomMediaProviders,
	parseCustomMediaProviders,
	VIDEO_PROVIDER_CHOICES,
} from "../tools/image-providers";
import type { ScheduledTaskHandle } from "../tools/schedule-task";
import type { TodoPhase } from "../tools/todo";
import { listVideoProviders } from "../tools/video-providers";
import { installTool, removeManagedTool } from "../utils/tools-manager";

/** The scanner reads the persisted entries behind the snapshot's JSON boundary. */
type AgentSessionEntries = Parameters<typeof collectPendingToolCalls>[0];

import { createSessionWorktree } from "../utils/session-worktree";
import { readArtifactEntryText, scanWorkspaceArtifacts } from "./artifact-scan.js";
import type { CordisDynamicPluginRuntime } from "./cordis-dynamic-plugins";
import { writeProjectMirror } from "./creation";
import { DaemonHostContext, mountRegistryServices } from "./host-context";
import { catchupPlan, catchupRecordsPlan } from "./journal";
import { projectOnlySessions } from "./session-list-kind";

/**
 * TUI parity for daemon sessions: merge project/global SYSTEM.md and
 * APPEND_SYSTEM.md into the session prompt inputs (the CLI's
 * buildSessionOptions does the same via applyResolvedSystemPromptInputs).
 * Project-level files win over global ones, matching discoverSystemPromptFile.
 */
export async function sessionPromptInputs(
	cwd: string,
): Promise<{ customSystemPrompt?: string; appendSystemPrompt?: string }> {
	const out: { customSystemPrompt?: string; appendSystemPrompt?: string } = {};
	const projectSystem = findConfigFile("SYSTEM.md", { user: false, cwd });
	const globalSystem = projectSystem ? undefined : findConfigFile("SYSTEM.md", { user: true, cwd });
	const systemPath = projectSystem ?? globalSystem;
	if (systemPath) {
		const resolved = await resolvePromptInput(systemPath, "system prompt");
		if (resolved) out.customSystemPrompt = resolved;
	}
	const projectAppend = findConfigFile("APPEND_SYSTEM.md", { user: false, cwd });
	const globalAppend = projectAppend ? undefined : findConfigFile("APPEND_SYSTEM.md", { user: true, cwd });
	const appendPath = projectAppend ?? globalAppend;
	if (appendPath) {
		const resolved = await resolvePromptInput(appendPath, "append system prompt");
		if (resolved) out.appendSystemPrompt = resolved;
	}
	return out;
}

/** sessionPromptInputs + a one-line desktop-interface marker.
 *
 *  The daemon serves the GUI/browser, so a GUI-session agent should know it
 *  is not driving a terminal — some settings it might otherwise try to change
 *  (theme.*, statusLine.*, terminal.*, tui.*, …) are TUI-only and would be
 *  no-ops here.
 *
 *  Issue #40: this note used to spell out all ~40 `ui.tuiOnly` setting names
 *  (~250 tokens every request). The model has no reason to know desktop-GUI
 *  software's terminal-only key names, and a 40-entry negative list buys
 *  essentially nothing — the agent rarely volunteers `tui.codexResetFireworks`
 *  in the first place. The GUI surfaces the same information where it belongs:
 *  `SchemaSettings.tsx` badges TUI-only rows from the `ui.tuiOnly` flag on the
 *  RPC schema, so a human editing settings still sees which ones are no-ops.
 *  Keep the marker, drop the enumeration. */

/** Lazy native desktop session singleton: `computer.capabilities` RPC reads
 *  macOS Screen Recording / Accessibility / Input permissions without
 *  spinning a new worker thread per call. The first call initializes the
 *  backend (worker thread stays resident for the daemon lifetime). */
const EMPTY_PREWALK_SNAPSHOT: PrewalkSnapshot = { enabled: false, target: null, thinkingLevel: null };

let desktopCapabilitiesSession: DesktopSession | undefined;
async function getDesktopCapabilities() {
	if (!desktopCapabilitiesSession) {
		const { DesktopSession } = await import("@musepi/pi-natives");
		desktopCapabilitiesSession = new DesktopSession();
		await desktopCapabilitiesSession.listDisplays().catch(() => {});
	}
	return desktopCapabilitiesSession.capabilities;
}

async function desktopSessionPromptInputs(
	cwd: string,
): Promise<{ customSystemPrompt?: string; appendSystemPrompt?: string }> {
	const base = await sessionPromptInputs(cwd);
	const note =
		"当前为桌面界面（GUI）会话。部分设置仅对终端界面（TUI）生效，在本次会话中修改不会影响当前界面；" +
		"设置面板中这些项已标注。";
	return {
		...base,
		appendSystemPrompt: base.appendSystemPrompt ? `${base.appendSystemPrompt}\n\n${note}` : note,
	};
}

/**
 * Slash-command grouping for the GUI completion tags (category badges). Keys are stable English ids; the GUI translates them.
 */
const SLASH_CATEGORY: Record<string, string> = {
	// Session & context
	session: "session",
	new: "session",
	fresh: "session",
	clear: "session",
	drop: "session",
	compact: "session",
	resume: "session",
	retry: "session",
	rename: "session",
	jobs: "session",
	context: "session",
	copy: "session",
	move: "session",
	memory: "session",
	handoff: "session",
	shake: "session",
	share: "session",
	collab: "session",
	join: "session",
	leave: "session",
	live: "session",
	pause: "session",
	todo: "session",
	// Goals & plans
	goal: "goal",
	"guided-goal": "goal",
	plan: "goal",
	"plan-review": "goal",
	vibe: "goal",
	prewalk: "goal",
	loop: "goal",
	queue: "goal",
	force: "goal",
	// Model & runtime
	model: "model",
	switch: "model",
	fast: "model",
	computer: "model",
	vision: "model",
	advisor: "model",
	// System
	settings: "system",
	setup: "system",
	security: "system",
	hotkeys: "system",
	changelog: "system",
	exit: "system",
	quit: "system",
	usage: "system",
	stats: "system",
	tools: "system",
	extensions: "system",
	agents: "system",
	plugins: "system",
	"reload-plugins": "system",
	marketplace: "system",
	dump: "system",
	debug: "system",
	export: "system",
	// Account & network
	login: "account",
	logout: "account",
	browser: "network",
	ssh: "network",
	mcp: "network",
	// Git & workspace
	branch: "git",
	fork: "git",
	tree: "git",
	dirs: "workspace",
	"add-dir": "workspace",
	"remove-dir": "workspace",
};

function slashCommandCategory(name: string): string {
	return SLASH_CATEGORY[name] ?? "system";
}

/** How long a tree mutation waits for an in-flight run to unwind before it
 *  refuses with `SESSION_BUSY`. Longer than a normal abort (provider stream
 *  teardown plus tool cleanup), short enough that a stuck run surfaces as a
 *  retryable message instead of a hung RPC. */
const BRANCH_SETTLE_TIMEOUT_MS = 20_000;

/** Snapshot text extraction for revert-restore (string or content blocks). */
function extractSnapshotText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map(block =>
				block && typeof block === "object" && "text" in block ? String((block as { text: string }).text) : "",
			)
			.filter(Boolean)
			.join("\n");
	}
	return "";
}

/**
 * Project an SDK transcript (jsonl of final entries, `session` header line,
 * optional leading `title` slot line) into the session-snapshot shape.
 * Canonical implementation lives in ./jsonl-snapshot (P0-5: full record
 * families preserved + view-key rekeying — one copy, two call sites).
 */
export { snapshotFromJsonl } from "./jsonl-snapshot";

import type { ActivitySessionEntry } from "../bots/activity";
import { listComputerAccessGrants, revokeComputerAccessGrant } from "../computer/access-store";
import { ModelsConfigFile } from "../config/models-config";
import {
	readCompatibilityExemptions,
	resolveCompatibilityPath,
	setVersionExemption,
} from "../extensibility/plugins/compat/compatibility-store";
import { mergePluginTrackRows, uninstallIdentityOf } from "../extensibility/plugins/profile/plugin-management";
import { buildProjectPromptOverlay, estimateTextTokens } from "../extensibility/token-budget";
import { setKnowledgeChangeListener } from "../knowledge/store";
import {
	disposeLocalDrivers,
	disposeLocalDriversForSession,
	disposeSharedAcpServers,
	steerLocalSession,
} from "../local-agents/provider";
import { LocalAgentsService } from "../local-agents/service";
import { USER_INTERRUPT_LABEL } from "../session/messages";
import { collectTurns } from "../session/summary-transcript";
import { dropManagedBrowserBridge } from "../tools/browser/managed-bridge";
import { computerHolders } from "../tools/computer/holder";
import { isFileIndexBackendEnabled } from "../tools/file-backend";
import type { PluginEntryRow, PluginManagementHandle } from "../tools/plugin-manager";
import { openPath } from "../utils/open";
import { installWindowsSpawnGuard } from "../utils/windows-spawn-guard";
import { isMethodAllowedForScope, RemoteAccessGrantStore } from "./access-grants";
import {
	approvalRequestPayload,
	askRequestPayload,
	browserHandoffRequestPayload,
	computerHandoffRequestPayload,
} from "./approval-bridge";
import { type ArtifactServerHandle, startArtifactServer, tryStartArtifactServer } from "./artifact-server";
import type { InboundEventLike } from "./crons";
import { type ExternalApiGatewayController, startExternalApiServer } from "./external-api/gateway";
import { applyPendingFullRestore } from "./full-backup";
import { applyPluginChangeToSessions, type LiveApplySummary, type LiveApplyTarget } from "./live-plugin-apply";
import { startBotMcpServer } from "./mcp-server";
import { readPauseSidecar } from "./pause-sidecar";
import { AgendaService } from "./services/agenda-service";
import { AgentsService } from "./services/agents-service";
import { ApprovalService } from "./services/approval-service";
import { ArchiveService } from "./services/archive-service";
import {
	type AttachmentAbortParams,
	type AttachmentBeginParams,
	type AttachmentChunkParams,
	type AttachmentCommitParams,
	type AttachmentGetParams,
	type AttachmentPutFileParams,
	type AttachmentPutParams,
	AttachmentService,
} from "./services/attachment-service";
import { BoardService } from "./services/board-service";
import { BotService } from "./services/bot-service";
import { BrowserService } from "./services/browser-service";
import { BundleService } from "./services/bundle-service";
import { CompanionDesignService } from "./services/companion-design-service";
import { ConnectorCatalogService } from "./services/connector-catalog-service";
import { ConnectorRequestService } from "./services/connector-request-service";
import { ConnectorService } from "./services/connector-service";
import { CreationService } from "./services/creation-service";
import { CredentialService } from "./services/credential-service";
import { DeepseekChatImportService } from "./services/deepseek-chat-import-service";
import { DesignSystemsService } from "./services/design-systems-service";
import { DiagnosticsService } from "./services/diagnostics-service";
import { EditorService } from "./services/editor-service";
import { EventService } from "./services/event-service";
import { ExtensionService } from "./services/extension-service";
import { ExternalApiService } from "./services/external-api-service";
import { FileService } from "./services/file-service";
import { FullBackupService } from "./services/full-backup-service";
import { GitContextService } from "./services/git-context-service";
import { GitService } from "./services/git-service";
import { GitWatchService } from "./services/git-watch-service";
import { GitHubService } from "./services/github-service";
import { GoalService } from "./services/goal-service";
import { GroupService } from "./services/group-service";
import { KnowledgeService } from "./services/knowledge-service";
import { type LibraryMemoryFileRead, type LibraryMemoryWorkspace, LibraryService } from "./services/library-service";
import { LivenessService } from "./services/liveness-service";
import { MailDaemonService } from "./services/mail-service";
import { MarketplaceService } from "./services/marketplace-service";
import { formatMcpAppModelContextBlock, McpAppsService } from "./services/mcp-apps-service";
import { McpOAuthService } from "./services/mcp-oauth-service";
import { McpServersService } from "./services/mcp-servers-service";
import { MemoryService } from "./services/memory-service";
import { ModelsService } from "./services/models-service";
import { PlanModeService } from "./services/plan-mode-service";
import { PluginInstallService } from "./services/plugin-install-service";
import { PresetsService } from "./services/presets-service";
import { type BaseExtensionSnapshot, ProjectConfigService } from "./services/project-config-service";
import { ProvidersService } from "./services/providers-service";
import { HostServices } from "./services/registry";
import { RemoteService } from "./services/remote-service";
import { ResourcesService } from "./services/resources-service";
import { ScheduleService } from "./services/schedule-service";
import { SecretService } from "./services/secret-service";
import { SessionInspectionService } from "./services/session-inspection-service";
import { SessionPresenceService } from "./services/session-presence-service";
import { SessionProjectionService } from "./services/session-projection-service";
import { SessionReadStateService } from "./services/session-read-state-service";
import { SessionService } from "./services/session-service";
import { SettingsService } from "./services/settings-service";
import { SpeechService } from "./services/speech-service";
import { type StorageGcParams, StorageMaintenanceService } from "./services/storage-maintenance-service";
import { SummaryService } from "./services/summary-service";
import { SyncService } from "./services/sync-service";
import { TerminalService, type TerminalServiceDeps } from "./services/terminal-service";
import { UiThemeService } from "./services/ui-theme-service";
import { type UsageLedgerParams, UsageService } from "./services/usage-service";
import { ViewStoreService } from "./services/view-store-service";
import { VoiceCallService } from "./services/voice-call-service";
import { VoiceService } from "./services/voice-service";
import { WidgetService } from "./services/widget-service";
import {
	filterSafeWorkspaceDirectories,
	resolveWorkspaceDirectories,
	sessionHiddenByWorkspace,
	WorkspaceRegistry,
	WorkspaceService,
} from "./services/workspace-registry";
import type { DaemonConnection, DaemonOptions, LiveSession, RpcRequest } from "./session-host";
import {
	assistantReplyText,
	buildDaemonTurnIndex,
	DaemonSessionHost,
	DEFAULT_SOCKET,
	extractEntryText,
	isLiveSessionBusy,
	JOURNAL_DIR,
	MAX_REQUEST_BYTES,
	modesOf,
	pageHistoryEntries,
	PAIR_PORT,
	renderDebugTranscript,
	SOCKET_DIR,
	TAIL_ENTRIES,
} from "./session-host";
import { type DaemonWebHandle, startDaemonWeb } from "./static-web";
import { generateAndStore, transcriptPathForSession, transcriptSignature } from "./summary-service";
import { createTerminalCorePlugin } from "./terminal-core-plugin";
import { projectTrayBots } from "./tray-bots";
import { UpdateAdmissionLock } from "./update-admission";
import { summarizeUpdateTasks } from "./update-tasks";
import { mcpWatchToolPort } from "./watch-tool-port";
import type { WebRouteRegistry } from "./web-routes";
import {
	readWorkbenchWebhookSecret,
	revokeWorkbenchWebhookSecret,
	rotateWorkbenchWebhookSecret,
	startBotWebhookServer,
} from "./webhook-server";
import { type DaemonWsHandle, startDaemonWs } from "./ws-transport";

export type { DaemonConnection, DaemonOptions, IdleCandidate, IdleDisposeDecision, LiveSession } from "./session-host";
export {
	buildDaemonTurnIndex,
	DaemonSessionHost,
	IDLE_SCAN_INTERVAL_MS,
	IDLE_TIMEOUT_MS,
	idleDisposePlan,
	isLiveSessionBusy,
	JOURNAL_DIR,
	journalFilePath,
	MAX_REQUEST_BYTES,
	planIdleDisposal,
	TAIL_ENTRIES,
} from "./session-host";

// ── Method dispatch ─────────────────────────────────────────────────────────
/** How the last share ended, kept after the live record is cleared. */
interface ShareEnd {
	/** Exposure id ("lan" for a same-network share). */
	exposure: string;
	/** Health at the moment it ended (degraded for a lost tunnel). */
	health: ExposureStatus["health"];
	/** ISO timestamp. */
	at: string;
	/** Why it ended: "exposure degraded", "session switched", "share time limit reached", … */
	reason: string;
	/** Transport's reason when the exposure failed. */
	detail?: string;
	/** What the user can do next. */
	hint?: string;
}

/** One live share: the host, its transport, and the scope it was started for. */
interface CollabShare {
	host: CollabHost;
	transport: LocalShareManager;
	mode: "session" | "workspace";
	/** Session the share is bound to; absent for a workspace share. */
	sessionId?: string;
	/** Exposure id ("lan" for a same-network share). */
	exposure: string;
	/** Latest exposure health; null until the transport reports one. */
	health: ExposureStatus | null;
	/** Configuration warning that outlived relay startup (currently an unusable `collab.webUrl`). */
	warning?: string;
}

/**
 * Resolve content-addressed image parts before they reach the agent.
 *
 * `session.send` accepts either inline base64 or a `blob:sha256:` reference, so
 * a remote client can address an image it never has in memory. A reference that
 * no longer resolves is a stale attachment: fail the send instead of handing the
 * provider an empty image.
 */
async function resolveImageRefs<T extends { data: string }>(images: T[] | undefined): Promise<T[] | undefined> {
	if (!images?.some(image => isBlobRef(image.data))) return images;
	const store = new BlobStore(getBlobsDir());
	return Promise.all(
		images.map(async image => {
			if (!isBlobRef(image.data)) return image;
			const data = await resolveImageData(store, image.data);
			if (isBlobRef(data)) {
				throw new Error("Attachment expired: the image blob is gone; attach it again");
			}
			return { ...image, data };
		}),
	);
}

function lastEntryIdOf(lines: readonly string[]): string | null {
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i];
		if (!line?.trim()) continue;
		try {
			const rec = JSON.parse(line) as { id?: unknown };
			if (typeof rec.id === "string" && rec.id) return rec.id;
		} catch {
			// malformed trailing line — continue walking backwards
		}
	}
	return null;
}

function resolveForkParentTitle(header: Record<string, unknown>, titleLines: readonly string[]): string | undefined {
	if (typeof header.title === "string" && header.title.trim()) return header.title.trim();
	for (const line of titleLines) {
		if (!line?.trim()) continue;
		try {
			const rec = JSON.parse(line) as { type?: unknown; title?: unknown };
			if (rec.type === "title" && typeof rec.title === "string" && rec.title.trim()) {
				return rec.title.trim();
			}
		} catch {
			// malformed title slot line — skip
		}
	}
	return undefined;
}

function buildForkBoundaryLine(opts: {
	id: string;
	parentId: string | null;
	timestamp: string;
	source: "session" | "message" | "btw";
	parentSessionId: string;
	parentTitle?: string;
	workspaceMode: "current" | "worktree";
	worktreePath?: string;
	worktreeBranch?: string;
	forkedAtMessageId?: string;
}): string {
	return JSON.stringify({
		type: "custom",
		customType: "fork_boundary",
		id: opts.id,
		parentId: opts.parentId,
		timestamp: opts.timestamp,
		data: {
			source: opts.source,
			parentSessionId: opts.parentSessionId,
			...(opts.parentTitle ? { parentTitle: opts.parentTitle } : {}),
			workspaceMode: opts.workspaceMode,
			...(opts.worktreePath ? { worktreePath: opts.worktreePath } : {}),
			...(opts.worktreeBranch ? { worktreeBranch: opts.worktreeBranch } : {}),
			...(opts.forkedAtMessageId ? { forkedAtMessageId: opts.forkedAtMessageId } : {}),
		},
	});
}

export class DaemonServer {
	readonly #host: DaemonSessionHost;
	/** Served compat renderer origin (set by startDaemon after startDaemonWeb
	 *  binds; null when --web-port is absent or the dist is missing). The
	 *  desktop-shell extension reports it so the GUI shell knows where the
	 *  runtime-served content lives. */
	#webUrl: string | null = null;
	#webSurface: "desktop" | "compat" | null = null;
	readonly #gatewayGrants = new RemoteAccessGrantStore();
	/** Loopback bot-MCP endpoint (set by startDaemon after the MCP listener
	 *  binds; null when it could not). Reported to the settings face so the
	 *  person can point an MCP client at this bot. */
	#botMcpUrl: string | null = null;
	#externalApi: ExternalApiGatewayController | null = null;
	/** Loopback bot-webhook base URL (set by startDaemon after the webhook
	 *  listener binds; null when it could not). Reported to the settings
	 *  face next to each bot's inbound path. */
	#botWebhookUrl: string | null = null;
	/** Plugin-contributed HTTP route table (set once the web server is up). */
	#webRoutes: WebRouteRegistry | null = null;
	/** Loopback origin serving compiled extension artifacts as resources. */
	#artifacts: ArtifactServerHandle | null = null;

	setWebUrl(url: string | null): void {
		this.#webUrl = url;
	}

	setWebSurface(surface: "desktop" | "compat" | null): void {
		this.#webSurface = surface;
	}

	#ensureGatewayGrantsPersistence(): void {
		const agentDir = this.#host.agentDir?.();
		if (typeof agentDir === "string" && agentDir.trim()) {
			this.#gatewayGrants.attachPersistence(path.join(agentDir, "remote-access-grants.json"));
		}
	}

	gatewayGrants(): RemoteAccessGrantStore {
		this.#ensureGatewayGrantsPersistence();
		return this.#gatewayGrants;
	}

	setBotMcpUrl(url: string | null): void {
		this.#botMcpUrl = url;
	}

	getBotMcpUrl(): string | null {
		return this.#botMcpUrl;
	}

	setExternalApi(controller: ExternalApiGatewayController | null): void {
		this.#externalApi = controller;
	}

	setBotWebhookUrl(url: string | null): void {
		this.#botWebhookUrl = url;
	}

	getBotWebhookUrl(): string | null {
		return this.#botWebhookUrl;
	}

	/** A verified inbound delivery from the webhook listener: fire the
	 *  bot's (or workbench's when `botId` is omitted) matching routines through
	 *  the schedule service (the one occurrence path). */
	deliverRoutineInbound(input: {
		botId?: string;
		kind: "git" | "webhook";
		event: InboundEventLike;
		note: string;
		promptExtra: string;
		eventPayload?: Record<string, unknown>;
	}): string[] {
		return this.#services.get<ScheduleService>("schedule").deliverInbound(input);
	}

	/**
	 * Hand the artifact origin to the extension service: `extensions.list`
	 * publishes compiled modules here and answers with their URLs instead of
	 * inline code. Absent server ⇒ inline delivery, exactly as before.
	 */
	setArtifactServer(handle: ArtifactServerHandle | null): void {
		this.#artifacts = handle;
	}

	getWebUrl(): string | null {
		return this.#webUrl;
	}

	/**
	 * Hand the loopback web route table to the extension service so plugin
	 * routes can be mounted. Absent web server ⇒ plugin routes simply do not
	 * mount (the renderer falls back to its local bundle in that case too).
	 */
	setWebRoutes(routes: WebRouteRegistry | null): void {
		this.#webRoutes = routes;
	}

	/** Daemon socket path (set by startDaemon; used for the web.port
	 *  discovery file that sits beside daemon.sock). */
	#socketPath: string = "";

	setSocketPath(p: string): void {
		this.#socketPath = p;
	}

	/**
	 * Cooperative-shutdown hook, injected by startDaemon once the listener is
	 * up (it closes the servers, releases handles, unlinks socket/port files).
	 *
	 * `system.shutdown` exists because a GUI cannot otherwise ask the daemon to
	 * stop politely: POSIX SIGTERM is catchable, but on Windows Node's SIGTERM
	 * is TerminateProcess — uncatchable — so `process.on("SIGTERM")` in
	 * commands/serve.ts never runs there and every teardown was a hard kill that
	 * lost in-flight turns. An RPC travels the channel the daemon already
	 * serves, on every platform.
	 */
	#onShutdown: (() => Promise<void>) | null = null;

	setShutdownHook(fn: () => Promise<void>): void {
		this.#onShutdown = fn;
	}

	/** Update handoff admission lock: refuses new work while the shell hands the
	 *  process to the installer. */
	readonly #updateAdmission = new UpdateAdmissionLock();

	/** Live work counts, shared by quit inspection and the update handoff. */
	#updateTaskSummary() {
		const sessions = [...this.#host.allSessions()].map(live => ({
			busy: isLiveSessionBusy(live),
			queuedMessages: live.agentSession.queuedMessageCount,
			runningJobs: live.agentSession.getAsyncJobSnapshot({ recentLimit: 0 })?.running.length ?? 0,
			pendingApprovals: live.approvals.pending.size,
			armedSchedules: live.agentSession.extensionRunner?.hasArmedSchedules() ? 1 : 0,
		}));
		return summarizeUpdateTasks(sessions, AsyncJobManager.instance()?.runningCount() ?? 0);
	}
	/** L2 宿主服务注册表（P1 服务抽取）。服务的 case 委托入口见构造函数。 */
	readonly #services = new HostServices();
	/** Cached unified subscription quota reports for the 5s tray poll. */
	#trayUsageCache: { expiresAt: number; reports: UsageReport[] } | null = null;
	#trayUsageInflight: Promise<UsageReport[]> | null = null;
	async #getTrayUsageReports(): Promise<UsageReport[]> {
		const now = Date.now();
		if (this.#trayUsageCache && this.#trayUsageCache.expiresAt > now) {
			return this.#trayUsageCache.reports;
		}
		if (this.#trayUsageInflight) return this.#trayUsageInflight;
		const run = (async (): Promise<UsageReport[]> => {
			try {
				const liveIds = Array.from(this.#host.sessions());
				const liveSessionId = liveIds.find(
					id => typeof this.#host.get(id)?.agentSession?.fetchUsageReports === "function",
				);
				const result = await this.#services
					.get<UsageService>("usage")
					.reports(liveSessionId ? { sessionId: liveSessionId } : {});
				const reports = Array.isArray(result.reports) ? result.reports : [];
				this.#trayUsageCache = { expiresAt: Date.now() + (reports.length > 0 ? 45_000 : 15_000), reports };
				return reports;
			} catch {
				return this.#trayUsageCache?.reports ?? [];
			} finally {
				this.#trayUsageInflight = null;
			}
		})();
		this.#trayUsageInflight = run;
		return run;
	}
	/** Sessions with an in-flight reload; a second request is rejected instead of
	 *  interleaving abort/switch/reminder work on the same AgentSession. */
	readonly #reloadingSessions = new Set<string>();
	/** cordis 组合内核（P2 首刀，ADR 0001）：注册表双跑——服务同源挂载进
	 *  根 Context（provide + 检视 + 可回滚拆卸），路由分发权威仍在注册表；
	 *  双跑期挂载不代调 start/stop（P1 代码是生命周期权威）。 */
	readonly #hostContext = new DaemonHostContext();
	/** 终端注册表在宿主构造时创建；动态运行时发布同一实例，能力中心可先于
	 *  terminal.open 装配 provider 组件。 */
	readonly #terminalCore = createTerminalCorePlugin();
	/** P2：L2 服务在 cordis 宿主 Context 上的挂载落定 promise（构造器发起，
	 *  startDaemon 在开监听前 await）。见 settleHostServices。 */
	readonly #hostServicesMounted: Promise<unknown>;
	/** 宿主级 user 插件 cordis 运行时（收编第二刀）——惰性动态 import
	 *  （cordis-dynamic-plugins 静态引 loader 会拉进 ../../index 大环，
	 *  与 getExtensionRuntimeLoad 保持同一惰性口径）；组 fiber 挂在根
	 *  Context 下，宿主拆卸随根 fiber 回收。 */
	#dynamicPlugins?: Promise<CordisDynamicPluginRuntime>;

	/** Source sessions with a snapshot fork in flight. A fork reads a
	 *  settled prefix while the source may keep streaming, so two forks of
	 *  one session could interleave their snapshot cuts; the second is
	 *  rejected as retryable instead of queued. */
	readonly #forkInFlight = new Set<string>();

	/** Drop a connection from the global-event targets (called on close —
	 *  the host's disconnect handles the session subscription side). Also
	 *  withdraws that connection's managed-browser bridge registration: a
	 *  bridge only exists while the GUI that owns it is connected, and a
	 *  stale one would point the agent's browser at a dead port. */
	dropGlobalEventTarget(connectionId: string): void {
		this.#services.get<EventService>("events").dropTarget(connectionId);
		this.#services.get<GitWatchService>("gitWatch").dropTarget(connectionId);
		dropManagedBrowserBridge(connectionId);
	}

	/** Shutdown/dispose guard and coalesced in-flight startup for the pair endpoint + LAN beacon. */
	#pairServerPromise: Promise<void> | null = null;
	#pairDisposed = false;

	async #closePairEndpoint(): Promise<void> {
		if (this.#pairWs) {
			await this.#pairWs.close().catch(() => {});
			this.#pairWs = null;
		}
		if (this.#lanBeacon) {
			await this.#lanBeacon.close().catch(() => {});
			this.#lanBeacon = null;
		}
	}

	/** 拆卸 cordis 根 Context（daemon close 路径调用；双跑期幂等且不触碰
	 *  服务 stop——回滚后 P1 代码路径不受影响）。 */
	async disposeHostContext(): Promise<void> {
		this.#pairDisposed = true;
		this.#pairRequests.clear();
		this.#pairRequestByConn.clear();
		// The HMR plugin owns the watcher; the daemon only releases its
		// subscription so the process-level service can outlive a daemon instance.
		this.#hmrUnsubscribe?.();
		this.#hmrUnsubscribe = null;
		await this.#services.get<UiThemeService>("ui-themes").stopWatcher();
		if (this.#pairServerPromise) {
			await this.#pairServerPromise.catch(() => {});
		}
		await this.#closePairEndpoint();
		await this.#hostContext.dispose();
	}

	/**
	 * 等待 L2 服务在 cordis 宿主 Context 上全部挂载落定；任一服务挂载失败则
	 * 拆掉已挂载的 fiber 并把错误抛给启动方——daemon 启动失败。
	 *
	 * 失败路径先 dispose 再抛：半装配的 Context 不该留给 GC 之外的东西，
	 * 且回滚语义（Context 拆掉即回 P1 形态）要求不留半挂载纤维。
	 */
	async settleHostServices(): Promise<void> {
		try {
			await this.#hostServicesMounted;
		} catch (err) {
			await this.#hostContext.dispose();
			throw err;
		}
		// Route plugin `ext.call` RPCs to the CORDIS-MANAGED instance of each
		// plugin instead of letting the artifact compiler load a second copy.
		//
		// `loadLegacyPiModule` stamps every load with `?mtime=<tag>` (that is
		// what makes HMR work), so the compiler's copy and the session's copy
		// are separate module instances. Any module-level state a plugin keeps is
		// then split in two — a real bug this session hit: a plugin captured the
		// session context on one instance and its RPC answered from the other,
		// which saw `null`.
		//
		// Registering here (rather than changing the loader, which would break
		// HMR) keeps ONE instance for both faces. The dispatcher returns
		// `found: false` for anything the runtime does not manage, so bare
		// extension files keep the old path.
		const { setExtensionRpcDispatcher } = await import("./extension-artifact-compiler");
		setExtensionRpcDispatcher(async (entryPath, method, params, ctx) => {
			const runtime = await this.#getDynamicPlugins().catch(() => null);
			if (runtime === null) return { found: false as const };
			return runtime.invokeRpc(entryPath, method, params, ctx);
		});
		this.#services.get<UiThemeService>("ui-themes").startWatcher();
		if (process.env.MUSEPI_DISABLE_LAN_BEACON !== "1" && process.env.NODE_ENV !== "test") {
			void this.#ensurePairServer().catch(() => {});
		}
	}
	/** 宿主级 user 插件 cordis 运行时（收编第二刀）——惰性装配：首个
	 *  session-less 装载请求到达时才动态 import 并挂到宿主根 Context。 */
	#getDynamicPlugins(): Promise<CordisDynamicPluginRuntime> {
		this.#dynamicPlugins ??= import("./cordis-dynamic-plugins").then(module => {
			const runtime = new module.CordisDynamicPluginRuntime(this.#hostContext);
			runtime.provideHostService("terminal:backends", this.#terminalCore.registry);
			return runtime;
		});
		return this.#dynamicPlugins;
	}
	/** In-flight CPU profilers started by debug.profileStart (TUI /debug
	 *  performance-report parity: profile spans two RPC calls so the GUI can
	 *  hold "reproduce, then stop" between them). */
	#debugProfilers = new Map<number, ProfilerSession>();
	#nextDebugProfilerId = 1;

	constructor(host: DaemonSessionHost, options: { workspaceRegistry?: WorkspaceRegistry } = {}) {
		host.setCollabToolProvider(() => this.#collabToolHandle());
		host.setScheduledTaskProvider((sessionCwd, botId, currentSessionId) =>
			this.scheduledTaskHandle(sessionCwd, botId, currentSessionId),
		);
		host.setPluginManagementProvider(() => this.pluginManagementHandle());
		host.setOnBotsChanged(() => this.#services.get<EventService>("events").broadcastBotsChanged());
		// Optional capability: structural/fake hosts built by focused tests predate
		// the activity push; the real DaemonSessionHost always provides it.
		host.setOnBotsActivity?.(() => this.#services.get<EventService>("events").broadcastBotsActivity());
		host.setOnReactionsChanged?.((sessionId, entryId, reactions) => {
			this.#services.get<EventService>("events").broadcastSessionReactionsChanged(sessionId, entryId, reactions);
		});
		host.setOnExtensionNotification((channel, message) => {
			this.#services.get<EventService>("events").broadcastExtensionNotification(channel, message);
		});
		this.#host = host;
		// L2 宿主服务注册表（P1 服务抽取，docs/review/0.5.0-m2-daemon-host-layering.md）：
		// 巨型 switch 的 case 逐个委托给注册表中的服务；未委托 case 必须
		// 登记在 services/legacy-routes.ts（路由覆盖快照测试强制闭包）。
		this.#services.register(
			new UsageService({
				get: sessionId => this.#host.get(sessionId),
				ensureRegistry: () => this.#host.ensureRegistry(),
				ensureOwnerUsageBackfilled: ledgerPath => this.#host.ensureOwnerUsageBackfilled(ledgerPath),
				localQuotaReports: opts => this.#services.get<LocalAgentsService>("localAgents").quotaReports(opts),
			}),
		);
		this.#services.register(
			new EventService({
				emitEvent: (conn, event) => this.#host.emitEvent(conn as DaemonConnection, event),
				catchupFrom: (sessionId, afterSeq, conn) =>
					this.#host.catchupFrom(sessionId, afterSeq, conn as DaemonConnection),
			}),
		);
		this.#services.register(
			new GitWatchService({
				broadcast: payload => this.#services.get<EventService>("events").broadcast(payload),
			}),
		);
		// Liveness probe shared by every transport: `ping` is the peer client's
		// single method name, `system.ping` the GUI keepalive.
		this.#services.register(new LivenessService());
		// Resource sampler for the GUI's session info card. Lazy CPU deltas
		// (no timer): each call measures the interval since the previous one,
		// so the caller's poll interval is the sampling interval. The host's
		// live-session budget diagnostics ride along for tuning/observability.
		this.#services.register(
			new ResourcesService({
				liveBudget: () => this.#host.liveBudgetDiagnostics(),
			}),
		);
		// Session-scoped git snapshot for review surfaces (base/fork point,
		// divergence, changed files with kinds). Stateless and read-only.
		this.#services.register(
			new GitContextService({
				cwd: () => this.#host.cwd(),
			}),
		);
		// Views service: the store plus a way to seed a session this daemon
		// never adopted. `host.snapshot` is the right reader — for a session
		// with no live runtime it already projects the jsonl transcript
		// (`jsonl-snapshot.ts`, read-only, no adoption) instead of failing,
		// which is exactly the history `session.search` was missing. The write
		// is the ordinary `upsert` the persist paths use, so the row behaves
		// like any other materialized session afterwards.
		this.#services.register(
			new ViewStoreService(host.viewStore, async sessionId => {
				const snapshot = await host.snapshot(sessionId);
				host.viewStore.upsert(sessionId, snapshot as never, null, { force: true });
				return { ok: host.viewStore.hasSession(sessionId) };
			}),
		);
		this.#services.register(
			new BoardService({
				extensionRuntimeLoad: () => this.#services.get<ExtensionService>("extensions").getExtensionRuntimeLoad(),
			}),
		);
		this.#services.register(
			new CreationService({
				loadHeader: sessionId => host.viewStore.load(sessionId)?.header ?? null,
			}),
		);
		this.#services.register(
			new DesignSystemsService({
				extensionRuntimeLoad: () => this.#services.get<ExtensionService>("extensions").getExtensionRuntimeLoad(),
			}),
		);
		this.#services.register(
			new FileService({
				fallbackCwd: () => host.workspaceFallbackCwd,
				ensureFileIndex: () => host.ensureFileIndex(),
			}),
		);
		this.#services.register(new AttachmentService());
		this.#services.register(new EditorService());
		this.#services.register(new WidgetService());
		// ArchiveService 无宿主依赖：归档落 agent dir 下，随会话隔离走。
		this.#services.register(new ArchiveService());
		this.#services.register(new StorageMaintenanceService({ agentDir: () => this.#host.agentDir() }));
		this.#services.register(
			new ExternalApiService(
				() => this.#host.agentDir(),
				() => this.#externalApi,
			),
		);
		// FullBackupService：整安装加密备份（#W350）——导出读 agentDir、
		// preview 只写 .backups job 目录、commit 只写 pending 标记；真正的
		// 数据替换在下次启动 applyPendingFullRestore（见 startDaemon）。
		this.#services.register(new FullBackupService());
		// SyncService：跨端加密同步（MUSESYNC-1 + GitHub 私有仓库 / WebDAV / Google Drive seam）。
		this.#services.register(
			new SyncService({
				agentDir: () => this.#host.agentDir(),
				host: {
					ensureRegistry: () => this.#host.ensureRegistry(),
					settings: () => this.#host.settings(),
					broadcastModelsChanged: () => this.#services.get<EventService>("events").broadcastModelsChanged(),
				},
			}),
		);
		// DeepseekChatImportService：官网导出导入是 daemon 本地文件面（与 import.*
		// 同命名空间）；账号凭据只从环境读，GUI 不接触令牌。活实例归
		// `musepi-deepseek-chat-import` host 插件；本注册是其回退（插件未挂载
		// 时自建核心），prepare 先挂 host 插件再解析。
		this.#services.register(
			new DeepseekChatImportService({
				hostCwd: () => this.#host.cwd() ?? undefined,
				accountToken: () => process.env.MUSEPI_DEEPSEEK_CHAT_TOKEN || undefined,
				accountOrigin: process.env.MUSEPI_DEEPSEEK_CHAT_ORIGIN || undefined,
				hostedCore: () => getHostService<{ core: DeepseekChatImportService }>("deepseekChatImport")?.core,
				prepare: async () => {
					await this.#getDynamicPlugins();
					await this.#services.get<ExtensionService>("extensions").getExtensionRuntimeLoad();
				},
			}),
		);
		// BotService：身份目录随 agent dir，会话面接宿主——删除要连带 bot 自己的
		// 会话（按 owner 认，不按目录），工作目录保留（见服务头注释）。
		this.#services.register(
			new BotService(() => this.#host.agentDir(), {
				deleteBotEverywhere: async botId => {
					await this.#host.deleteBotEverywhere(botId);
				},
				botSession: botId => this.#host.findBotSession(botId),
				deleteSession: sessionId => this.#host.deleteSession(sessionId),
				botActivity: botId => this.#host.botActivity(botId),
				onChanged: () => this.#services.get<EventService>("events").broadcastBotsChanged(),
				onBotModelWritten: botId => {
					void this.#host.refreshBotSessionModel?.(botId);
				},
				onBotCodeModeWritten: botId => {
					this.#host.refreshBotSessionCodeMode?.(botId);
				},
				onBotPermissionWritten: botId => {
					this.#host.refreshBotSessionPermission?.(botId);
				},
				onBotWorkSurfaceWritten: botId => {
					this.#host.refreshBotSessionWorkSurface?.(botId);
				},
				onBotComputerLevelWritten: botId => {
					this.#host.refreshBotSessionComputerLevel?.(botId);
				},
				onBotPersonaWritten: botId => {
					this.#host.refreshBotSessionPersona?.(botId);
				},
				ensureBotSession: async botId => (await this.#host.createSession({ botId })).sessionId,
				startBotPart: botId => this.#host.startNewBotPart(botId, "manual"),
				sessionIsFresh: sessionId => {
					const live = this.#host.get(sessionId);
					if (!live) return true;
					// "Fresh" is "empty", not "the person has not spoken": the
					// opening kickoff is stored as a `developer` message, so a
					// user-only gate never saw the greeting it had just sent and
					// greeted again on every reopen. The predicate is shared with
					// its test in `bots/opening.ts`.
					return !transcriptHasBegun(live.agentSession.sessionManager.getEntries());
				},
				promptOpening: async (sessionId, text) => {
					const live = this.#host.get(sessionId) ?? (await this.#host.activate(sessionId));
					const agent = live.agentSession;
					if (agent.isStreaming) await agent.followUp(text, undefined, { synthetic: true });
					else await agent.prompt(text, { synthetic: true });
				},
				listAllRoutines: () => this.#services.get<ScheduleService>("schedule").list().tasks,
				upsertRoutine: task => this.#services.get<ScheduleService>("schedule").upsert({ task }).task,
				listAllRoutineRuns: () => this.#services.get<ScheduleService>("schedule").allRuns(),
				botSessionIds: botId => {
					const ids = new Set<string>();
					const primary = this.#host.findBotSession(botId);
					if (primary) ids.add(primary);
					for (const row of this.#host.viewStore.list()) {
						if (row.owner?.kind === "bot" && row.owner.id === botId) ids.add(row.sessionId);
					}
					return [...ids];
				},
				readSessionEntries: sessionId => {
					const live = this.#host.get(sessionId);
					if (live) {
						return live.agentSession.sessionManager.getEntries() as unknown as ActivitySessionEntry[];
					}
					const loaded = this.#host.viewStore.load(sessionId);
					return (loaded?.entries ?? []) as unknown as ActivitySessionEntry[];
				},
				mcpEndpoint: () => this.#botMcpUrl,
				webhookEndpoint: () => this.#botWebhookUrl,
				cancelBotWork: workId => this.#host.cancelWorkById(workId),
				resumeBotWork: workId => this.#host.resumeWorkById(workId),
				abandonBotWork: workId => this.#host.abandonWorkById(workId),
				nudgeBotWork: (workId, text) => this.#host.nudgeWorkById(workId, text),
				// Avatar generation (#W245): run the existing generate_image
				// tool face on the bot's own live session — same provider
				// order, credentials and timeouts as the agent tool; the
				// picker click is the consent surface (no model-initiated
				// call, so no agent approval gate to reuse). One execute per
				// candidate; the caller keeps whatever succeeded.
				generateAvatarImage: async (botId, prompt, count) => {
					const { imageGenTool } = await import("../tools/image-gen");
					const sessionId =
						this.#host.findBotSession(botId) ?? (await this.#host.createSession({ botId })).sessionId;
					const live = this.#host.get(sessionId) ?? (await this.#host.activate(sessionId));
					const agent = live.agentSession;
					const ctx = {
						sessionManager: agent.sessionManager,
						modelRegistry: agent.modelRegistry,
						model: agent.model,
						isIdle: () => !agent.isStreaming,
						hasQueuedMessages: () => false,
						abort: () => {
							void agent.abort?.();
						},
					};
					const dataUrls: string[] = [];
					const failures: string[] = [];
					for (let index = 0; index < count; index++) {
						try {
							const result = await imageGenTool.execute(
								`avatar-generate-${Date.now()}-${index}`,
								{ subject: prompt, aspect_ratio: "1:1" },
								() => {},
								ctx as never,
								new AbortController().signal,
							);
							const first = result.details?.images?.[0];
							if (!first) failures.push("image provider returned no image");
							else dataUrls.push(`data:${first.mimeType};base64,${first.data}`);
						} catch (error) {
							failures.push(error instanceof Error ? error.message : String(error));
						}
					}
					return { dataUrls, failures };
				},
				// Preset hard-check for bot.duplicate: the authoritative
				// enumeration is the presets service's; the store stays pure.
				presetUsable: async presetId => {
					const { listAllPresets, presetUsableIn } = await import("./services/presets-service");
					const rows = await listAllPresets({
						modesDir: () => this.#modesDir(),
						homeDir: () => process.env.MUSEPI_HOME ?? os.homedir(),
						cwd: () => this.#host.cwd(),
						knownExtensions: async () => this.#services.get<ExtensionService>("extensions").getExtensions(),
					});
					return presetUsableIn(rows, presetId);
				},
			}),
		);
		// LocalAgentsService：本机 coding CLI 的检测面（版本/登录态）+
		// 自定义 agent 的设置面存储。只检测不驱动（第二期接 ACP）。设置面走
		// 与 SettingsService 同款懒引导：会话前先 ensureRegistry 再取实例。
		this.#services.register(
			new LocalAgentsService({
				boundBots: () =>
					this.#services
						.get<BotService>("bots")
						.list()
						.map(bot => ({ id: bot.id, name: bot.name, engine: bot.engine })),
				settings: {
					get: async (key: "localAgents.custom") => {
						if (!this.#host.settings()) await this.#host.ensureRegistry();
						const settings = this.#host.settings();
						if (!settings) throw new Error("settings unavailable");
						return settings.get(key);
					},
					set: async (key: "localAgents.custom", value: unknown) => {
						if (!this.#host.settings()) await this.#host.ensureRegistry();
						const settings = this.#host.settings();
						if (!settings) throw new Error("settings unavailable");
						settings.set(key, value as never);
						await settings.flush();
					},
				} as never,
			}),
		);
		// MailDaemonService：邮箱账号（用户邮箱 + bot 公共地址），凭据走 connector vault。
		this.#services.register(
			new MailDaemonService(() => this.#host.agentDir(), {
				get: sessionId => this.#host.get(sessionId),
				allSessions: () => this.#host.allSessions(),
			}),
		);
		// GroupService：房间身份 + 路由，会话面接宿主。房间自己的会话与 bot 的
		// 一样由宿主按 owner 标记解析——「哪个会话属于这个房间」只有一个判据。
		this.#services.register(
			new GroupService(() => this.#host.agentDir(), {
				groupSession: groupId => this.#host.findGroupSession(groupId),
				scrubGroupMemory: groupId => this.#host.clearGroupMemory(groupId),
				groupActivity: groupId => this.#host.groupActivity(groupId),
				deleteSession: sessionId => this.#host.deleteSession(sessionId),
				deleteGroupEverywhere: groupId => this.#host.deleteGroupEverywhere(groupId),
				onChanged: () => this.#services.get<EventService>("events").broadcastBotsChanged(),
				decide: async input => this.#host.decideGroupResponder(input),
				roomSession: async groupId => (await this.#host.createSession({ groupId })).sessionId,
				runMemberTurn: input => this.#host.runRoomMemberTurn(input),
				appendRoomMessage: (sessionId, message) => this.#host.appendRoomMessage(sessionId, message),
				kickGoalRun: groupId => this.#host.startGoalRun(groupId),
				startGroupPart: groupId => this.#host.startNewGroupPart(groupId, "manual"),
			}),
		);
		// 收编第四刀（设计稿 §2 目标形态）：terminal-core builtin 插件单元——
		// pty backend 注册表收进插件 fiber（provide terminal:backends），
		// bun-pty / node-pty 两个 provider 子单元经 cordis inject 注册
		// backend，注册挂 ctx.effect 账本（fiber 拆卸 = 反注册，禁用兜底
		// 归因（§3.③）的真实数据源）。宿主只保留 RPC 薄层 + terminal:deps
		// 宿主能力（envelope seq / 连接 emit / settings——与 DaemonServer
		// 共享编号空间是既有契约，不随插件迁移）。RPC 名与 pty 语义不变。
		const terminalRegistry = this.#terminalCore.registry;
		this.#hostContext.plugin(this.#terminalCore.definition);
		const terminalDeps: TerminalServiceDeps = {
			nextSeq: () => ++this.#eventSeq,
			emit: (conn, envelope) => this.#host.emitEvent(conn as DaemonConnection, envelope),
			settings: () => this.#settingsForRpc().catch(() => null),
			prepare: async () => {
				await this.#getDynamicPlugins();
				await this.#services.get<ExtensionService>("extensions").getExtensionRuntimeLoad();
			},
		};
		this.#hostContext.plugin({
			name: "terminal-host-wiring",
			apply: ctx => {
				ctx.provide("terminal:deps", terminalDeps);
			},
		});
		this.#services.register(new TerminalService(terminalDeps, { registry: terminalRegistry }));
		this.#services.register(
			new ApprovalService({
				get: sessionId => this.#host.get(sessionId),
				allSessions: () => this.#host.allSessions(),
				ledger: () => this.#host.approvalLedger(),
				settings: () => this.#settingsForRpc(),
			}),
		);
		this.#services.register(
			new SecretService({
				agentDir: () => this.#host.settings()?.getAgentDir() ?? getAgentDir(),
				get: sessionId => this.#host.get(sessionId),
				allSessions: () => this.#host.allSessions(),
				mcpServers: async () => (await this.#services.get<McpServersService>("mcpServers").list()).servers,
			}),
		);
		this.#services.register(
			new ConnectorRequestService({
				get: sessionId => this.#host.get(sessionId),
				allSessions: () => this.#host.allSessions(),
			}),
		);
		this.#services.register(
			new BrowserService({
				settings: () => this.#settingsForRpc(),
				cwd: () => this.#host.cwd(),
			}),
		);
		this.#services.register(new RemoteService());
		const schedule = new ScheduleService({
			// Routine ignition is new-work admission like any prompt: while
			// the update handoff holds the lock, a firing creates nothing —
			// the run records the refusal and the task keeps its next run.
			createSession: opts => {
				this.#updateAdmission.assertAdmitted();
				return this.#host.createSession(opts);
			},
			get: sessionId => this.#host.get(sessionId),
			activate: sessionId => this.#host.activate(sessionId),
			deleteSession: sessionId => this.#host.deleteSession(sessionId),
			onCronsChanged: () => this.#services.get<EventService>("events").broadcastCronsChanged(),
			// Tool watches (#W297): resolve the cwd's shared MCP manager
			// (built lazily, connections land in the background) per check.
			watchToolPort: async cwd => mcpWatchToolPort(await this.#host.ensureMcpManagerForCwd(cwd)),
			// Mail triggers: incremental read-only check through the mail
			// service's short-lived IMAP search (no persistent connection).
			mailRecent: query => this.#services.get<MailDaemonService>("mail").recentMessages(query),
		});
		this.#services.register(schedule);
		this.#services.register(
			new AgendaService({
				agentDir: () => this.#host.agentDir(),
				onAgendaChanged: () => this.#services.get<EventService>("events").broadcastAgendaChanged(),
				listTasks: () => schedule.list().tasks,
				credentials: () => this.#services.get<CredentialService>("credentials"),
			}),
		);
		// Bot deletion disables the bot's routines through the schedule
		// service that owns the in-memory task list (the host cannot reach it).
		// Optional on the host seam: test stubs (and any host that cannot
		// delete bots) omit it; the real session host always implements it.
		this.#host.setBotRoutineDisabler?.(botId => schedule.disableForBot(botId));
		this.#host.setGroupRoutineDisabler?.(sessionIds => schedule.disableForSessions(sessionIds));
		// Chat triggers (#W249): room lines the host appends are offered to
		// the schedule service, whose chat triggers decide whether they
		// fire a routine. The sink only forwards; matching lives there.
		this.#host.setChatEventSink?.(event =>
			schedule.noteChatMessage({
				fromBotId: event.speakerBotId,
				speakerName: event.speakerName,
				channelId: event.roomId,
				channelName: event.roomName,
				text: event.text,
				at: event.at,
			}),
		);
		this.#services.register(
			new ExtensionService({
				settings: () => this.#host.settings(),
				ensureRegistry: () => this.#host.ensureRegistry(),
				cwd: () => this.#host.cwd(),
				webUrl: () => this.#webUrl,
				webRoutes: () => this.#webRoutes ?? undefined,
				artifacts: () => this.#artifacts ?? undefined,
				webPortFile: () => path.join(path.dirname(this.#socketPath || DEFAULT_SOCKET), "web.port"),
				modesDir: () => this.#modesDir(),
				dynamicRuntime: () => this.#getDynamicPlugins(),
				runtimeTargets: () => this.#services.get<BundleService>("bundles").runtimeTargets(),
				onChanged: () => {
					this.#services.get<UiThemeService>("ui-themes").invalidate();
					this.#services.get<EventService>("events").broadcastExtensionsChanged();
					this.#services.get<EventService>("events").broadcastThemesChanged();
				},
				applyLive: target => this.applyPluginEntriesLive(target),
				applyVolatileConfig: async (entryPath, key, value) => {
					const resolved = path.resolve(entryPath);
					let seen = false;
					let all = true;
					for (const live of this.#host.allSessions()) {
						const loaded = live.agentSession
							.listLoadedExtensions()
							.some(extension => path.resolve(extension.path) === resolved);
						if (!loaded) continue;
						seen = true;
						all = all && (await live.agentSession.updatePluginConfig(entryPath, key, value));
					}
					return seen && all;
				},
				reloadHostPluginConfigs: async () => {
					const [{ reloadHostPlugins }, { getPluginConfigPath }] = await Promise.all([
						import("../extensibility/plugins/runtime/host-runtime"),
						import("../extensibility/extensions-center/plugin-config-store"),
					]);
					await reloadHostPlugins([getPluginConfigPath()], this.#host.settings() ?? undefined);
				},
			}),
		);
		this.#services.register(
			new MarketplaceService({
				cwd: () => this.#host.cwd(),
				settings: () => this.#host.settings(),
				extensionEntries: () => this.#services.get<ExtensionService>("extensions").getExtensions(),
				invalidateExtensionsCache: () =>
					this.#services.get<ExtensionService>("extensions").invalidateExtensionsCache(),
				invalidatePluginCaches: () => this.#services.get<ExtensionService>("extensions").invalidatePluginCaches(),
				onChanged: () => {
					this.#services.get<UiThemeService>("ui-themes").invalidate();
					this.#services.get<EventService>("events").broadcastExtensionsChanged();
					this.#services.get<EventService>("events").broadcastThemesChanged();
				},
				onInstallState: payload => {
					this.#services.get<EventService>("events").broadcast(payload);
					// A finished skill install changes the catalog live sessions see.
					if (payload.state === "done") this.#refreshLiveSkillCatalogs();
				},
				resolvePackagePaths: name => this.resolvePackageExtensionPaths(name),
				applyLive: target => this.applyPluginEntriesLive(target),
				onApplyState: payload => this.#services.get<EventService>("events").broadcast(payload),
			}),
		);
		this.#services.register(
			new PluginInstallService({
				cwd: () => this.#host.cwd(),
				invalidatePluginCaches: () => this.#services.get<ExtensionService>("extensions").invalidatePluginCaches(),
				onChanged: () => {
					this.#services.get<UiThemeService>("ui-themes").invalidate();
					this.#services.get<EventService>("events").broadcastExtensionsChanged();
					this.#services.get<EventService>("events").broadcastThemesChanged();
				},
				onInstallState: payload => this.#services.get<EventService>("events").broadcast(payload),
				onInstallOutput: payload => this.#services.get<EventService>("events").broadcast(payload),
				resolvePackagePaths: name => this.resolvePackageExtensionPaths(name),
				applyLive: target => this.applyPluginEntriesLive(target),
				onApplyState: payload => this.#services.get<EventService>("events").broadcast(payload),
			}),
		);
		this.#services.register(
			new BundleService({
				cwd: () => this.#host.cwd(),
				home: () => os.homedir(),
				// The plugin inventory and the composition are the same fact read
				// two ways (what is installed / what this profile stacks), so one
				// watcher invalidation busts both — an edited patch file or a
				// newly installed bundle shows up on the same tick.
				invalidate: () => this.#services.get<ExtensionService>("extensions").invalidatePluginCaches(),
				// A row toggle changes what should be mounted, so the extension
				// scan is re-run and the change is broadcast — otherwise the
				// profile patch says "on" while the runtime never heard about it.
				refreshExtensions: async () => {
					this.#services.get<ExtensionService>("extensions").invalidateCaches();
					void import("./extension-artifact-compiler").then(m => m.invalidateExtensionCaches());
					// A composition change must recompose now, not wait for the next
					// runtime read: re-run the reconciling host load so enabling a
					// bundle actually mounts it and disabling it actually disposes its
					// fiber. `loadAll` owns the diff (new rows load, absent rows unload,
					// edited entries reload).
					try {
						await this.#services.get<ExtensionService>("extensions").getExtensionRuntimeLoad();
					} catch (error) {
						logger.warn("bundle composition reconcile failed", {
							error: error instanceof Error ? error.message : String(error),
						});
					}
					this.#services.get<UiThemeService>("ui-themes").invalidate();
					this.#services.get<EventService>("events").broadcastExtensionsChanged();
					this.#services.get<EventService>("events").broadcastThemesChanged();
					this.#services.get<EventService>("events").broadcastModelsChanged();
					this.#reloadChangedSessionExtensions();
				},
			}),
		);
		this.#services.register(
			new ConnectorService({
				connectorsSnapshot: sessionId => this.#host.connectorsSnapshot(sessionId),
				connectorsSnapshotForCwd: cwd => this.#host.connectorsSnapshotForCwd(cwd),
				readSelection: sessionId => this.#host.readSessionConnectors(sessionId),
				setSelection: (sessionId, servers) => this.#host.setSessionConnectors(sessionId, servers),
				applyBotConnectorOff: (botId, connectorId, off) => this.#host.applyBotConnectorOff(botId, connectorId, off),
				mcpResourcesSnapshot: (sessionId, cwd) => this.#host.mcpResourcesSnapshot(sessionId, cwd),
				mcpComplete: (sessionId, cwd, serverName, params) =>
					this.#host.mcpComplete(sessionId, cwd, serverName, params),
				onChanged: () => this.#services.get<EventService>("events").broadcastExtensionsChanged(),
			}),
		);
		// User-scope connector file (integrations page add/remove). The path is
		// the same one discovery and `/mcp add` read, so an install lands where
		// every other connector consumer looks.
		this.#services.register(
			new McpServersService({
				userConfigPath: () => getMCPConfigPath("user", this.#host.cwd()),
				agentDir: () => this.#host.settings()?.getAgentDir() ?? getAgentDir(),
				reloadConnectors: () => this.#host.reloadMcpConnectors(),
				// Probe by name resolves the session's workspace first (project
				// config lives there), then falls back to the daemon cwd whose
				// manager the connectors page already uses.
				probeCwd: request =>
					request.cwd ??
					(request.sessionId ? this.#host.get(request.sessionId)?.cwd : undefined) ??
					this.#host.cwd(),
				probeManager: cwd => this.#host.mcpManagerForCwd(cwd),
			}),
		);
		// SEP-1865 MCP Apps bridge (`io.modelcontextprotocol/ui`): resource reads,
		// visibility-gated app tool calls, and silent per-session model context.
		this.#services.register(
			new McpAppsService({
				resolveCwd: request =>
					request.cwd ??
					(request.sessionId ? this.#host.get(request.sessionId)?.cwd : undefined) ??
					this.#host.cwd(),
				getManager: cwd => this.#host.mcpManagerForCwd(cwd),
			}),
		);
		// Browser OAuth login for one configured http/sse server (settings → MCP
		// 「登录」): the grant lands in auth-storage under the URL-keyed id the
		// manager already resolves, then connectors reload.
		this.#services.register(
			new McpOAuthService({
				cwd: () => this.#host.cwd(),
				authStorage: () => this.#host.authStorage(),
				reloadConnectors: () => this.#host.reloadMcpConnectors(),
			}),
		);
		// A tool call that hits an MCP server's 401 parks on a session card. The
		// flow lives in McpOAuthService; the card is the requesting session's.
		this.#host.setMcpAuthFlow({
			start: async serverName => {
				return await this.#services.get<McpOAuthService>("mcpOAuth").startFlow({ name: serverName });
			},
			settle: async (flowId): Promise<{ status: "success" | "error" | "cancelled"; error?: string }> => {
				const settled = await this.#services.get<McpOAuthService>("mcpOAuth").whenSettled(flowId);
				if (settled.status === "success") return { status: "success" };
				return {
					status: settled.cancelled ? "cancelled" : "error",
					...(settled.error ? { error: settled.error } : {}),
				};
			},
			cancel: flowId => {
				this.#services.get<McpOAuthService>("mcpOAuth").cancel({ flowId });
			},
		});
		// A `connector_catalog` request parks on a session card; the user's yes
		// runs the same `connect` the settings page runs.
		this.#host.setConnectorConnectPort(async id => {
			const result = await this.#services.get<ConnectorCatalogService>("connectorCatalog").connect({ id });
			return {
				ok: result.ok,
				...(result.needsAuth ? { needsAuth: true } : {}),
				...(result.needsDeviceAuth ? { needsDeviceAuth: true } : {}),
				...(result.needsTokenConfig ? { needsTokenConfig: true } : {}),
				...(result.needsApproval ? { needsApproval: true } : {}),
				...(result.needsCliAuth ? { needsCliAuth: true } : {}),
				status: result.status,
			};
		});
		// Catalog discovery and enablement: connecting an entry writes the
		// connector state file, the connector-catalog provider turns it into an
		// MCP server, and mcp.oauth.* performs the browser grant for it.
		this.#services.register(
			new ConnectorCatalogService({
				cwd: () => this.#host.cwd(),
				connectorsSnapshotForCwd: cwd => this.#host.connectorsSnapshotForCwd(cwd),
				reloadConnectors: () => this.#host.reloadMcpConnectors(),
				authStorage: () => this.#host.authStorage(),
			}),
		);
		// 投影注册表是一个 L2 服务：它只负责
		// 驱动与存放，不认识任何具体域。域单元由拥有该状态的服务在自己的 start
		// 里注册——注册点跟着状态走，因此新增一个域不会改这里，也不会改注册表。
		const projectionService = new SessionProjectionService(this.#host.projectionRegistry);
		this.#services.register(projectionService);
		// goal / plan 各自成服务：它们拥有自己
		// 的会话状态，因此在自己的 start 里向 sessionProjections 注册投影单元——
		// 注册点跟着状态走，注册表本身不认识任何具体域。历史会话以 snapshot-only
		// 打开（session.resume 不激活），写入类操作按需 activate 并补订当前连接。
		const ensureModeSubscribed = async (sessionId: string, conn: unknown): Promise<void> => {
			const daemonConn = conn as DaemonConnection | undefined;
			if (!daemonConn?.id) return;
			if (this.#host.get(sessionId)?.subscribers?.has(daemonConn.id)) return;
			await this.#host.subscribe(sessionId, daemonConn);
		};
		this.#services.register(
			new GoalService({
				get: sessionId => this.#host.get(sessionId) as never,
				activate: sessionId => this.#host.activate(sessionId) as never,
				subscribe: ensureModeSubscribed,
				publishSessionModeProjection: sessionId => this.#host.publishSessionModeProjection(sessionId),
				modesOf: session => modesOf(session),
				renderGuidedKickoff: input => prompt.render(guidedGoalInterviewPrompt, { initial: input.objective }),
				resolveMedia: async input => ({
					images: await resolveImageRefs(input.images),
					videos: input.videos,
				}),
			}),
		);
		this.#services.register(
			new PlanModeService({
				get: sessionId => this.#host.get(sessionId) as never,
				activate: sessionId => this.#host.activate(sessionId) as never,
				subscribe: ensureModeSubscribed,
				publishSessionModeProjection: sessionId => this.#host.publishSessionModeProjection(sessionId),
				modesOf: session => modesOf(session),
				files: {
					read: (planFilePath, options) => readPlanFile(planFilePath, options as never),
					list: options => listPlanFiles(options as never),
					write: (planFilePath, content, options) => writePlanFile(planFilePath, content, options as never),
					resolveTitle: input => resolvePlanTitle(input),
					resolveApproved: input => resolveApprovedPlan(input as never),
				},
				local: {
					root: options => resolveLocalRoot(options as never),
					copy: (from, to) => copyLocalArtifacts(from, to),
					urlToPath: (url, options) => resolveLocalUrlToPath(url, options as never),
				},
				renderApprovedPrompt: input => prompt.render(planModeApprovedPrompt, input),
				renderCompactNote: input => prompt.render(planModeCompactInstructionsPrompt, input),
				resolveExecutionModel: input =>
					input.executionModel.provider
						? resolveProviderModelReference(
								input.executionModel.provider,
								input.executionModel.id,
								input.models as never,
							)
						: input.models.find(m => m.id === input.executionModel.id),
				writeFile: (path, content, encoding) => fs.promises.writeFile(path, content, encoding),
				readFile: (path, encoding) => fs.promises.readFile(path, encoding),
				mkdir: (path, options) => fs.promises.mkdir(path, options),
				writePlanViaLocal: (url, content, options) => writePlanFile(url, content, options as never),
			}),
		);
		this.#services.register(
			new SessionService({
				knownSessions: () => this.#host.knownSessions(),
				getSession: sessionId => this.#host.get(sessionId),
				snapshot: (sessionId, opts) => this.#host.snapshot(sessionId, opts),
				checkpointSeq: sessionId => this.#host.checkpointSeq(sessionId),
				setResumeLive: (conn, live) => {
					// Per-connection attribution (P0-7): see #resumeLiveByConn.
					if (live) this.#resumeLiveByConn.set(conn, live as LiveSession);
					else this.#resumeLiveByConn.delete(conn);
				},
				resolveLive: sessionId => this.#host.get(sessionId),
				projectionsSnapshot: sessionId => this.#host.projectionsSnapshot(sessionId),
				cronSessionIds: () => this.#services.get<ScheduleService>("schedule").sessionIds(),
				firstUserMessage: sessionId => this.#services.get<ViewStoreService>("views").firstUserMessage(sessionId),
				firstUserMessages: sessionIds =>
					this.#services.get<ViewStoreService>("views").firstUserMessages(sessionIds),
				deletedWorkspaces: () => this.#services.get<WorkspaceService>("workspaces").deletedWorkspaces(),
				...(typeof this.#host.getSessionEngine === "function"
					? { getSessionEngine: sessionId => this.#host.getSessionEngine(sessionId) }
					: {}),
				...(typeof this.#host.setSessionEngine === "function"
					? { setSessionEngine: params => this.#host.setSessionEngine(params) }
					: {}),
			}),
		);
		// Public per-session presence; mounted on the cordis host as
		// `ctx.sessionPresence` and claimed as the `session.presence` route.
		this.#services.register(new SessionPresenceService(this.#host));
		// Host-owned per-session read state: completed turns (success/failure),
		// read cursors and manual-unread pins. Persisted in the daemon dir, so
		// every connected client and every restart see the same unread/failed
		// markers instead of each deriving a private localStorage cursor.
		this.#services.register(
			new SessionReadStateService({ storePath: path.join(SOCKET_DIR, "session-read-state.json") }),
		);
		// Agent control surface (roster, live progress, transcript, lifecycle
		// actions); mounted as `ctx.agents` on the cordis host.
		this.#services.register(new AgentsService(this.#host));
		// Settings surface: effective settings, schema, project overrides.
		this.#services.register(new SettingsService(this.#host));
		this.#services.register(new GitService({ cwd: () => this.#host.cwd() }));
		// GitHub PR/issue center, gh auth, and host accounts.
		this.#services.register(new GitHubService(this.#host));
		// Read-only discovery of agent-proposed companion designs (staging dir).
		this.#services.register(new CompanionDesignService());
		// Declarative GUI theme plugins & user themes under pluginsDir + agentDir/themes/gui.
		this.#services.register(
			new UiThemeService({
				settings: () => this.#host.settings(),
				onChanged: () => this.#services.get<EventService>("events").broadcastThemesChanged(),
				onPreferenceChanged: preference =>
					this.#services.get<EventService>("events").broadcastThemesPreferenceChanged(preference),
				cordisThemes: () => this.#services.get<ExtensionService>("extensions").collectActiveCordisThemes(),
			}),
		);
		// Read-only live-session state: context usage and thinking controls.
		this.#services.register(new SessionInspectionService(this.#host));
		// Intent summaries: the derived "what is this session doing" artifact.
		this.#services.register(
			new SummaryService(
				Object.assign(this.#host, { summaryDir: () => JOURNAL_DIR }),
				// Absent settings (before the first live session) means the shipped
				// default, which is on.
				() => (this.#host.settings()?.get as (k: string) => unknown)?.("session.summary.enabled") !== false,
			),
		);
		// Speech: local STT/TTS model downloads, transcription, synthesis.
		this.#services.register(
			new SpeechService({
				get: sessionId => this.#host.get(sessionId),
				broadcast: payload => this.#services.get<EventService>("events").broadcast(payload),
				ensureRegistry: () => this.#host.ensureRegistry(),
			}),
		);
		// Memory backend status/stats plus the workspace browser.
		this.#services.register(new MemoryService(this.#host));
		// Unified resource library: apps, artifacts, boards, bot files, skills.
		// Reuses bot.skills and the memory workspace browser instead of reading
		// those stores a second way.
		this.#services.register(
			new LibraryService({
				agentDir: () => this.#host.agentDir(),
				cwd: () => this.#host.cwd(),
				botSkills: botId => this.#services.get<BotService>("bots").skills({ id: botId }),
				memoryWorkspace: async params =>
					(await this.#services
						.get<MemoryService>("memory")
						.workspace({ botId: params.botId })) as LibraryMemoryWorkspace | null,
				memoryRead: async params =>
					(await this.#services
						.get<MemoryService>("memory")
						.workspaceRead({ botId: params.botId, name: params.name })) as LibraryMemoryFileRead | null,
			}),
		);
		// Project notes/plans/todos (right-panel knowledge), stored under the agent dir.
		this.#services.register(new KnowledgeService(this.#host));
		// Every knowledge write (panel RPC and the `knowledge` tool share the
		// store) broadcasts so mounted panels re-read instead of going stale.
		setKnowledgeChangeListener(() => this.#services.get<EventService>("events").broadcastKnowledgeChanged());
		// Agent presets: modes editor surface + agentPresets parity routes.
		this.#services.register(
			new PresetsService({
				cwd: () => this.#host.cwd(),
				get: sessionId => this.#host.get(sessionId),
				persistHeaderPatch: (sessionId, patch) => this.#host.persistHeaderPatch(sessionId, patch),
				modesDir: () => this.#modesDir(),
				homeDir: () => process.env.MUSEPI_HOME ?? os.homedir(),
				knownExtensions: () => this.#services.get<ExtensionService>("extensions").getExtensions(),
				broadcastModesChanged: () => this.#services.get<EventService>("events").broadcastModesChanged(),
				presetRegistry: this.#host.presetRegistry,
			}),
		);
		// Model picker rows, provider-grouped catalog, and models.yml edits.
		this.#services.register(
			new ModelsService({
				get: sessionId => this.#host.get(sessionId),
				ensureRegistry: () => this.#host.ensureRegistry(),
				broadcastModelsChanged: () => this.#services.get<EventService>("events").broadcastModelsChanged(),
				localModelEfforts: selector => this.#services.get<LocalAgentsService>("localAgents").modelEfforts(selector),
				localModelDetails: selector => this.#services.get<LocalAgentsService>("localAgents").modelDetails(selector),
			}),
		);
		// Provider catalog, OAuth login flow, and credential rows.
		this.#services.register(
			new ProvidersService({
				ensureRegistry: () => this.#host.ensureRegistry(),
				emitEvent: (conn, event) => this.#host.emitEvent(conn, event),
				nextEventSeq: () => ++this.#eventSeq,
				broadcastModelsChanged: () => this.#services.get<EventService>("events").broadcastModelsChanged(),
			}),
		);
		// Speech frontend (speaker enrollment + streaming transcription): the
		// engine singleton stays in voice/frontend/service; partial/segment
		// results ride the same global event channel as every other broadcast.
		this.#services.register(
			new VoiceService({
				broadcast: payload => this.#services.get<EventService>("events").broadcast(payload),
				resolveGeminiApiKey: async () => {
					const registry = await this.#host.ensureRegistry?.().catch(() => undefined);
					if (!registry) return undefined;
					for (const provider of ["google", "gemini", "google-gemini-cli"] as const) {
						const key = await registry.getApiKeyForProvider(provider).catch(() => undefined);
						if (key?.trim()) return key.trim();
					}
					return undefined;
				},
			}),
		);
		// Two-layer live voice calls (Workbench + Bot + Group): realtime Talker
		// with universal STT/TTS turn fallback and post-call summary cards.
		this.#services.register(
			new VoiceCallService({
				host: this.#host,
				broadcast: payload => this.#services.get<EventService>("events").broadcast(payload),
			}),
		);
		this.#services.register(
			new WorkspaceService({
				registry: options.workspaceRegistry ?? new WorkspaceRegistry(),
				knownSessionCwds: async () => {
					const rows = projectOnlySessions(await this.#host.knownSessions());
					return [
						...new Set(
							rows.map(row => row.cwd).filter((cwd): cwd is string => typeof cwd === "string" && cwd.length > 0),
						),
					];
				},
				sessionDirectories: sessionId => {
					const live = this.#host.get(sessionId);
					if (!live) return undefined;
					const manager = live.agentSession.sessionManager;
					return {
						cwd: manager.getCwd(),
						list: () => manager.getAdditionalDirectories(),
						add: directory => manager.addWorkspaceDirectory(directory),
						remove: directory => manager.removeWorkspaceDirectory(directory),
					};
				},
			}),
		);
		this.#services.register(
			new ProjectConfigService({
				onChanged: projectId => {
					this.#services.get<ExtensionService>("extensions").invalidateCaches();
					this.#services.get<EventService>("events").broadcast({
						type: "extensions.changed",
						projectId,
					});
					void this.#host.refreshProjectConfigForProject(projectId);
				},
				isReadonlyExtension: async extensionId => {
					const all = await this.#services.get<ExtensionService>("extensions").getExtensions();
					return all.some(ext => {
						const mappedId =
							ext.kind === "plugin-module" || ext.kind === "extension-module"
								? `plugin:${ext.packageName ?? ext.name}`
								: `${ext.kind}:${ext.name}`;
						return (
							(mappedId === extensionId || ext.id === extensionId) &&
							(ext.readonly === true || ext.host?.readonly === true)
						);
					});
				},
				resolveProjectRoot: async projectId => {
					const { workspaces } = await this.#services.get<WorkspaceService>("workspaces").listWorkspaces();
					return workspaces.find(w => w.id === projectId)?.root;
				},
				listBaseExtensions: async (_projectId, primaryRoot) => {
					const all = await this.#services.get<ExtensionService>("extensions").getExtensions();
					const mcpManager =
						typeof this.#host.mcpManagerForCwd === "function"
							? (this.#host.mcpManagerForCwd(primaryRoot ?? this.#host.cwd()) ?? null)
							: null;
					const out: BaseExtensionSnapshot[] = [];
					const seen = new Set<string>();
					for (const ext of all) {
						const kind =
							ext.kind === "plugin-module" || ext.kind === "extension-module"
								? "plugin"
								: ext.kind === "skill" || ext.kind === "rule" || ext.kind === "mcp" || ext.kind === "hook"
									? ext.kind
									: null;
						if (!kind) continue;
						const name = kind === "plugin" ? (ext.packageName ?? ext.name) : ext.name;
						const id = `${kind}:${name}`;
						if (seen.has(id)) continue;
						seen.add(id);
						const sourceScope =
							ext.builtin === true || ext.source.level === "native"
								? "builtin"
								: ext.source.level === "project"
									? "project"
									: "global";
						const approxIndex = Math.max(8, Math.ceil((name.length + (ext.description?.length ?? 0)) / 3));
						const knownTools =
							kind === "mcp" ? await mcpManager?.getKnownServerTools?.(name).catch(() => undefined) : undefined;
						const mcpToolMetrics =
							knownTools !== undefined
								? knownTools.map(tool => ({
										name: tool.name,
										tokens: Math.max(
											1,
											estimateTextTokens(
												JSON.stringify({
													name: tool.name,
													description: tool.description ?? "",
													inputSchema: tool.inputSchema,
												}),
											),
										),
									}))
								: undefined;
						const realMcpTokens = mcpToolMetrics?.reduce((sum, item) => sum + item.tokens, 0);
						const ownerPlugin = kind !== "plugin" ? (ext.pluginId ?? ext.packageName) : undefined;
						out.push({
							id,
							kind,
							name,
							displayName: ext.displayName || name,
							...(ext.description ? { description: ext.description } : {}),
							sourceScope,
							globalEnabled: ext.state === "active",
							...(ext.disabledReason ? { defaultDisabledReason: ext.disabledReason } : {}),
							...(ext.readonly === true || ext.host?.readonly === true ? { readonly: true } : {}),
							...(ownerPlugin ? { parentPluginId: `plugin:${ownerPlugin}` } : {}),
							...(sourceScope === "project" && ext.path ? { workspaceRoot: path.dirname(ext.path) } : {}),
							indexTokens: approxIndex,
							fullTokens:
								kind === "mcp"
									? realMcpTokens !== undefined
										? Math.max(approxIndex, realMcpTokens)
										: Math.max(approxIndex, 320)
									: kind === "rule"
										? Math.max(approxIndex, 240)
										: approxIndex,
							...(mcpToolMetrics !== undefined
								? { toolCount: mcpToolMetrics.length, tools: mcpToolMetrics }
								: {}),
							...(kind === "skill"
								? { sourceUri: `skill://${name}` }
								: kind === "rule"
									? { sourceUri: `rule://${name}` }
									: {}),
						});
					}
					return out;
				},
			}),
		);
		const normWorkspacePath = (p: string): string => {
			const slashed = path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
			return /^[A-Za-z]:\//.test(slashed) ? slashed.toLowerCase() : slashed;
		};
		const resolveProjectForCwd = async (cwd: string): Promise<{ id: string; root: string } | null> => {
			if (!cwd) return null;
			const target = normWorkspacePath(cwd);
			const { workspaces } = await this.#services.get<WorkspaceService>("workspaces").listWorkspaces();
			let best: { id: string; root: string; len: number } | null = null;
			for (const w of workspaces) {
				const candidates = [w.root, ...w.additionalDirs];
				for (const dir of candidates) {
					if (!dir) continue;
					const normDir = normWorkspacePath(dir);
					if (target === normDir || target.startsWith(`${normDir}/`)) {
						if (!best || normDir.length > best.len) {
							best = { id: w.id, root: w.root, len: normDir.length };
						}
					}
				}
			}
			return best ? { id: best.id, root: best.root } : null;
		};
		this.#host.setProjectIdResolver?.(async cwd => (await resolveProjectForCwd(cwd))?.id ?? null);
		this.#host.setClientIntrospectPort?.(cwd => ({
			listExtensions: async options => {
				const projectId = options?.projectId ?? (await resolveProjectForCwd(cwd))?.id ?? null;
				const { extensions } = await this.#services.get<ProjectConfigService>("projectConfig").summary({
					projectId,
					...(options?.kind ? { kind: options.kind } : {}),
					...(options?.scope ? { scope: options.scope } : {}),
					...(options?.enabled !== undefined ? { enabled: options.enabled } : {}),
					...(options?.query ? { query: options.query } : {}),
				});
				return extensions;
			},
			getBudget: async options => {
				const projectId = options?.projectId ?? (await resolveProjectForCwd(cwd))?.id ?? null;
				return await this.#services.get<ProjectConfigService>("projectConfig").tokenBudget({
					projectId,
					...(options?.workspaceFilter ? { workspaceFilter: options.workspaceFilter } : {}),
				});
			},
			listProjects: async () => {
				const { workspaces } = await this.#services.get<WorkspaceService>("workspaces").listWorkspaces();
				return workspaces.map(w => ({
					id: w.id,
					name: w.name,
					root: w.root,
					additionalDirCount: w.additionalDirs.length,
					deepLink: `app://project/${w.id}`,
				}));
			},
		}));
		this.#host.setProjectPromptOverlayPort?.(async cwd => {
			const resolved = await resolveProjectForCwd(cwd);
			if (!resolved) return null;
			const state = await this.#services
				.get<ProjectConfigService>("projectConfig")
				.resolveProjectState(resolved.id, { primaryRoot: resolved.root });
			return buildProjectPromptOverlay(state.extensions, state.budget);
		});
		this.#services.register(
			new CredentialService({
				storePath: path.join(getAgentDir(), "credentials.json"),
			}),
		);
		// 服务检视面：已挂载服务、它们的
		// 生命周期权威、各自认领的路由。数据直接从 cordis Context 与注册表
		// 取，所以不会和真实挂载面漂移——静态生成的清单会。
		this.#services.register(
			new DiagnosticsService({
				inspect: () => this.#hostContext.inspect(),
				services: () => [...this.#services.values()],
			}),
		);
		// P2 启动编排（ADR 0001 / spike 报告「启动失败传播」）：L2 服务挂载改为
		// 有序 await，挂载失败即中止 daemon 启动——缺席服务的症状若推迟到某个
		// RPC 命中它才出现，归因就落在派发层而非服务本身。构造器是同步的，
		// 落定 promise 挂在实例上，由 startDaemon 在开任何传输前 settle。
		// 直接 new DaemonServer 的测试不经传输，不 settle 也不受影响。
		this.#hostServicesMounted = mountRegistryServices(this.#hostContext, this.#services.values(), {
			// 生命周期默认 cordis：apply 代调 start，disposing 宿主代调 stop。
			// 当前真正实现启停钩子的是 schedule / pluginInstall / marketplace /
			// attachments / gitWatch / mcpOAuth / views，其余服务没有钩子，翻牌
			// 对它们是零行为差异——只是将来长出 stop 时自动获得对称回收。
		});
		// 无人 settle 时（测试直构）不得变成 unhandledRejection；真 await 见 settleHostServices。
		void this.#hostServicesMounted.catch(() => {});
		this.#startExtensionWatcher();
		// Bot/notification channels (CollabDialog "use bot channel" + task
		// completion pushes). Persisted config lives in the daemon dir.
		this.#channelAccess = new ChannelAccess({
			pairingPath: path.join(SOCKET_DIR, "channel-pairing.json"),
			configOf: kind => {
				try {
					const parsed: unknown = JSON.parse(fs.readFileSync(path.join(SOCKET_DIR, "channels.json"), "utf8"));
					if (!Array.isArray(parsed)) return undefined;
					const row = parsed.find(
						(item): item is { kind: string; config?: Record<string, unknown> } =>
							!!item && typeof item === "object" && (item as { kind?: unknown }).kind === kind,
					);
					return row?.config;
				} catch {
					return undefined;
				}
			},
			persistPaired: (kind, pairedFrom) => {
				this.#channels.configure(kind as ChannelKind, { pairedFrom });
			},
			onPairingRequested: req => {
				const sender = req.senderId.length > 18 ? `${req.senderId.slice(0, 16)}…` : req.senderId;
				const events = this.#services.get<EventService>("events");
				events.broadcastExtensionNotification("im-pairing", {
					kind: "info",
					title: `IM 配对请求 (${req.kind})`,
					text: `发送者 ${sender} 请求配对，配对码：${req.code}。请在 Bot 渠道页批准或拒绝。`,
				});
				events.broadcastChannelsChanged();
			},
		});
		const handler = new ChannelCommandHandler(
			{
				listSessions: async () => {
					const rows: { id: string; title: string }[] = [];
					for (const id of this.#host.sessions()) {
						const live = this.#host.get(id);
						const snap = live?.view.snapshot();
						rows.push({
							id,
							title: snap?.header?.title ?? snap?.state.sessionName ?? "",
						});
					}
					return rows;
				},
				resolveBotSession: async kind => {
					const botId = this.#channels.botIdOf(kind as ChannelKind);
					if (!botId) return null;
					return this.#host.findBotSession(botId) ?? (await this.#host.createSession({ botId })).sessionId;
				},
				startSession: async (prompt, kind, origin) => {
					const botId = kind ? this.#channels.botIdOf(kind as ChannelKind) : undefined;
					const { sessionId } = await this.#host.createSession(botId ? { botId } : {});
					if (prompt) await this.#sendToSession(sessionId, prompt, undefined, origin);
					return sessionId;
				},
				stopSession: id => Promise.resolve(this.#host.close(id)),
				currentSessionId: () => {
					const it = this.#host.sessions();
					const first = it.next();
					return first.done ? null : first.value;
				},
				sendPrompt: (sessionId, text, images, origin) => this.#sendToSession(sessionId, text, images, origin),
				// Native typing indicator toward the originating peer; #pushChannelReplies stops it on reply.
				startTyping: (sessionId, target) => this.#startChannelTyping(sessionId, target),
				resolveApproval: (sessionId, requestId, approved) =>
					this.#host.resolveToolApproval(sessionId, requestId, approved),
				sendActionPrompt: (kind, prompt) => this.#channels.sendActionPrompt(kind as ChannelKind, prompt),
				updateActionPrompt: (kind, to, messageId, statusText) =>
					this.#channels.updateActionPrompt(kind as ChannelKind, to, messageId, statusText),
				materializeFiles: (sessionId, files) =>
					materializeIncomingFiles(path.join(SOCKET_DIR, "im-inbox"), sessionId, files),
			},
			(kind, from, text) => this.#channels.send(kind as ChannelKind, { to: from, text }),
			{
				// Bindings persist across daemon restarts — a plain text message
				// must still route to the session it was bound to before.
				load: () => loadChannelBindings(path.join(SOCKET_DIR, "channel-bindings.json")),
				save: snapshot => saveChannelBindings(path.join(SOCKET_DIR, "channel-bindings.json"), snapshot),
			},
			this.#channelAccess,
		);
		this.#channelHandler = handler;
		this.#channels = new ChannelRegistry({
			configPath: path.join(SOCKET_DIR, "channels.json"),
			// Every inbound channel message is first offered to routine channel
			// triggers, then routed through the command handler as before.
			host: {
				handleIncoming: async (kind, from, text, images, meta) => {
					if (this.#channelAccess.decide(kind, from, meta).action === "allow") {
						schedule.noteChannelMessage({
							channel: kind,
							chatId: from,
							text,
							...(meta?.senderId ? { sender: meta.senderId } : {}),
							...(meta?.senderName ? { senderName: meta.senderName } : {}),
							...(meta?.messageId ? { messageId: meta.messageId } : {}),
							...(meta?.fromSelf ? { fromSelf: true } : {}),
							...(meta?.at !== undefined ? { at: meta.at } : {}),
						});
					}
					await handler.handleIncoming(kind, from, text, images, meta);
				},
				handleActionCallback: callback => handler.handleActionCallback(callback),
				handlePlatformEvent: async event => {
					logger.info("channel platform event", { kind: event.kind, type: event.type });
					await handler.handlePlatformEvent(event);
				},
			},
			factories: {
				"huawei-today": () => new HuaweiTodayChannel(),
				discord: () => new DiscordChannel(),
				wechat: ctx => {
					const instanceId = (ctx.instanceId ?? "wechat") as ChannelKind;
					return new WechatChannel({
						// QR-login bot_token flows into channels.json (registry
						// persistRuntimeConfig) — 停止 then only disconnects; the next
						// start() reconnects with the saved token instead of a re-scan.
						persistCredentials: (token, meta) => {
							this.#channels.persistRuntimeConfig(instanceId, { token });
							if (meta?.ownerUserId) this.#channelAccess.pairDirect(instanceId, meta.ownerUserId);
							this.#services.get<EventService>("events").broadcastChannelsChanged();
						},
					});
				},
				telegram: () => new TelegramChannel(),
				feishu: () => new FeishuChannel("feishu"),
				lark: () => new FeishuChannel("lark"),
				slack: () => new SlackChannel(),
				wecom: () => new WecomChannel(),
				dingtalk: () => new DingtalkChannel(),
				qq: () => new QqChannel(),
			},
		});
		this.#channelStreamBridge = new ChannelStreamBridge(
			{ peersFor: sessionId => this.#channelTurnRouter.activeTargets(sessionId) },
			this.#channels,
		);
		this.#feishuRegistration = new FeishuRegistrationManager({
			onComplete: async ({ kind, appId, appSecret, openId, botId, channelId, label, createNew }) => {
				const targetId = (channelId ?? (createNew ? this.#channels.nextInstanceId(kind) : kind)) as ChannelKind;
				const opts: { botId?: string | null; label?: string | null } = {};
				if (botId !== undefined) opts.botId = botId;
				if (label !== undefined) opts.label = label;
				this.#channels.configure(targetId, { appId, appSecret }, Object.keys(opts).length > 0 ? opts : undefined);
				if (openId) this.#channelAccess.pairDirect(targetId, openId);
				await this.#channels.start(targetId, Object.keys(opts).length > 0 ? opts : undefined);
				if (openId) {
					void this.#channelHandler
						.sendPairingWelcome(targetId, openId, this.#botNameForChannel(targetId), false)
						.catch(() => {});
				}
				this.#services.get<EventService>("events").broadcastChannelsChanged();
				return { channelId: targetId };
			},
		});
		// agent_end → channel reply pushes (wechat "正在输入" stop + final
		// answer) + task-completion pushes (huawei today-screen).
		host.onAgentEnd = (live, event) => {
			void this.#pushChannelReplies(live, event).catch(() => {});
			void this.#pushTaskCompletion(live).catch(() => {});
			// A finished run is a completed turn for the host-owned read state.
			// It counts as failed when the last assistant message stopped on an
			// error — an abort is the user's decision, not a failure notice. A
			// live subscriber means a client is showing the transcript, so the
			// turn is read on arrival; a manual-unread pin is never cleared here.
			const lastAssistant = [...event.messages].reverse().find(message => message.role === "assistant");
			void this.#services.get<SessionReadStateService>("sessionReadState").recordCompletion({
				sessionId: live.sessionId,
				failed: (lastAssistant as { stopReason?: unknown } | undefined)?.stopReason === "error",
				watched: live.subscribers.size > 0,
			});
			// Intent summary refresh: fire-and-forget behind the turn's
			// critical path. The pass re-checks its own gates (disabled, too
			// few turns, cadence, already running), so this call is cheap when
			// there is nothing to do and never blocks the turn that produced
			// it — a summary is a derived convenience, not part of the reply.
			void this.#refreshSummaryAfterTurn(live);
			// Memory review: the turn may have taught the agent something, and
			// nothing folds it in until the next startup otherwise. Coalesced per
			// memory root and delayed until the conversation goes quiet — see
			// `memories/review-scheduler.ts` for why both of those matter.
			this.#scheduleMemoryReview(live);
		};
		// A new turn makes a pending 2s review premature: cancel it so the
		// review waits for the conversation to go quiet again.
		host.onAgentStart = live => {
			this.#memoryReview.cancel(this.#memoryReviewKey(live));
			this.#channelTurnRouter.onAgentStart(live.sessionId);
			this.#channelStreamBridge.onTurnStart(live.sessionId);
		};
		host.onMessageStart = (live, event) => {
			if (event.message.role === "assistant") {
				this.#channelStreamBridge.onMessageStart(live.sessionId);
			}
		};
		host.onMessageUpdate = (live, event) => {
			const ame = event.assistantMessageEvent;
			if (ame?.type === "text_delta") {
				const partialText = ame.partial?.content
					?.filter((part): part is { type: "text"; text: string } => part.type === "text")
					.map(part => part.text)
					.join("");
				this.#channelStreamBridge.onTextDelta(live.sessionId, ame.delta, partialText);
			}
		};
		host.onApprovalRequest = (live, record) => {
			void this.#channelHandler
				.notifyApprovalRequest(
					live.sessionId,
					{
						requestId: record.requestId,
						tool: record.tool,
						prompt: record.prompt,
					},
					this.#channelTurnRouter.activeTargets(live.sessionId),
				)
				.catch(error => {
					logger.warn("channel approval notify failed", {
						sessionId: live.sessionId,
						error: error instanceof Error ? error.message : String(error),
					});
				});
		};
		host.onApprovalResolved = (live, requestId) => {
			this.#channelHandler.notifyApprovalResolved(live.sessionId, requestId);
		};
		host.onSecretRequest = (live, record) => {
			void this.#channelHandler
				.notifySensitiveApproval(
					live.sessionId,
					"secret",
					record.name,
					this.#channelTurnRouter.activeTargets(live.sessionId),
				)
				.catch(error => {
					logger.warn("channel secret approval notify failed", {
						sessionId: live.sessionId,
						error: error instanceof Error ? error.message : String(error),
					});
				});
		};
		void this.#channels.startAll().catch(error => {
			logger.error("channel startAll failed", {
				error: error instanceof Error ? error.message : String(error),
			});
		});
		// Hot-pluggable channel plugins: scan ~/.musepi/agent/channels/*.ts
		// and register any discovered channel modules (game-mod style).
		this.#channelPluginDir = path.join(getAgentDir(), "channels");
		void this.#loadChannelPlugins().catch(() => {});
	}

	/** Active GUI collab share (remote-control dialog). The record is the
	 *  single authority for `remote-access.status`: it disappears when the
	 *  host ends, the exposure dies, or the TTL expires. */
	#collab: CollabShare | null = null;

	/** Fallback device directory, used when the `musepi-collab-devices` host
	 *  plugin is not mounted. The live directory is the plugin's instance
	 *  (resolved per share in `#resolveDeviceDirectory`); records and
	 *  revocations survive individual shares either way (in-memory only —
	 *  a daemon restart forgets both, like a directory reload upstream). */
	#ownDeviceDirectory = new CollabDeviceDirectory();

	/** The live device directory: the collab-devices host plugin's instance
	 *  when mounted, else the daemon's own fallback. Mounts host plugins
	 *  first (one-shot, cached by the runtime). */
	async #resolveDeviceDirectory(): Promise<CollabDeviceDirectory> {
		await this.#services
			.get<ExtensionService>("extensions")
			.getExtensionRuntimeLoad()
			.catch(() => {});
		const directory =
			getHostService<{ directory: CollabDeviceDirectory }>("collabDevices")?.directory ?? this.#ownDeviceDirectory;
		const agentDir = this.#host.agentDir?.();
		if (typeof agentDir === "string" && agentDir.trim()) {
			directory.attachPersistence(path.join(agentDir, "collab-devices.json"));
		}
		return directory;
	}

	/** Why the last share ended. Clearing the live record is what makes
	 *  `hosting:false` honest; this keeps the reason (tunnel detail, hint,
	 *  TTL, session switch) readable right after, so the UI can say what
	 *  happened instead of only noticing the share vanished. Cleared when the
	 *  next share starts. */
	#lastShareEnd: ShareEnd | null = null;

	/** Configuration warning from the last share; kept after it ends so the
	 *  setup view can explain why a browser UI origin was rejected. Recomputed
	 *  by every `collab.start`. */
	#lastShareWarning: string | undefined;

	/** Stop the active share and forget it. The host's own teardown calls this
	 *  through `onEnded`, so a session switch cannot leave a dead link behind. */
	async #stopShare(reason: string): Promise<void> {
		const current = this.#collab;
		this.#collab = null;
		if (!current) return;
		const health = current.health;
		this.#lastShareEnd = {
			exposure: current.exposure,
			health: health?.health ?? "stopped",
			at: new Date().toISOString(),
			reason,
			...(health?.detail ? { detail: health.detail } : {}),
			...(health?.hint ? { hint: health.hint } : {}),
		};
		await current.host.stop(reason).catch(() => {});
		await current.transport.stop().catch(() => {});
		this.#pairCodes.clear();
		this.#pairRequests.clear();
		this.#pairRequestByConn.clear();
		if (!this.#pairAlwaysOn) {
			await this.#closePairEndpoint();
		}
	}

	/** Mobile pair codes: 6-digit code → the shared webLink. The GUI displays
	 *  the code; the mobile app resolves it against the LAN pair endpoint
	 *  (pair.resolve) to obtain the full collab link without typing it. */
	#pairCodes = new PairCodes();
	#pairResolveLimiter = new PairResolveLimiter();
	#pairRequests = new PairRequests({
		onExpired: req => {
			this.#services.get<EventService>("events").broadcastPairRequestChanged({
				action: "resolved",
				requestId: req.requestId,
				status: "expired",
			});
		},
	});
	#pairRequestLimiter = new PairRequestLimiter();
	#pairRequestByConn = new Map<string, string>();
	#pairAlwaysOn = process.env.MUSEPI_DISABLE_LAN_BEACON !== "1" && process.env.NODE_ENV !== "test";
	/** LAN pair endpoint (ws://0.0.0.0:8301) — resolves pair codes only. */
	#pairWs: DaemonWsHandle | null = null;
	/** LAN discovery beacon, armed alongside the pair endpoint (see lan-beacon.ts). */
	#lanBeacon: LanBeaconHandle | null = null;

	/** Bot/notification channels (wechat/discord/huawei-today…). */
	#channels: ChannelRegistry;
	/** Owner allowlist / DM pairing for inbound IM. */
	#channelAccess: ChannelAccess;
	/** Official Feishu / Lark one-click QR app registration manager. */
	#feishuRegistration: FeishuRegistrationManager;
	/** Command router reference — reply routing + typing target lookup. */
	#channelHandler: ChannelCommandHandler;
	/** Coordinates live `message_update` streaming toward active turn IM peers. */
	#channelStreamBridge: ChannelStreamBridge;
	/** Per-turn IM origin router: prevents local turns from leaking to bound IM peers. */
	#channelTurnRouter = new ChannelTurnRouter();

	#botNameForChannel(kind: ChannelKind): string | undefined {
		const botId = this.#channels.botIdOf(kind);
		if (!botId) return undefined;
		return this.#services
			.get<BotService>("bots")
			?.list()
			.find(row => row.id === botId)?.name;
	}
	/** Active channel typing indicators keyed by sessionId → started peers. */
	#channelTyping = new Map<string, ChannelReplyTarget[]>();
	/** Directory for hot-pluggable channel plugins (game-mod style). */
	#channelPluginDir = "";
	/**
	 * The after-idle memory review, one coalescing timer per workspace.
	 *
	 * Owned by the server rather than a session because it must outlive any one
	 * conversation: a session that closes two seconds after its last turn would
	 * otherwise cancel the review that turn had earned.
	 */
	readonly #memoryReview = new MemoryReviewScheduler({
		onError: (key, error) => {
			logger.warn("memory review failed", { workspace: key, error: String(error) });
		},
	});

	/** Native typing indicator toward the turn's originating IM peer(s). */
	#startChannelTyping(sessionId: string, target?: ChannelReplyTarget): void {
		const targets = target ? [target] : this.#channelTurnRouter.activeTargets(sessionId);
		if (targets.length === 0) return;
		const active = this.#channelTyping.get(sessionId) ?? [];
		const seen = new Set(active.map(peer => peerKeyOfTarget(peer)));
		for (const peer of targets) {
			const key = peerKeyOfTarget(peer);
			if (seen.has(key)) continue;
			seen.add(key);
			active.push(peer);
			void this.#channels.startTyping(peer.kind as ChannelKind, peer.from).catch(() => {});
		}
		this.#channelTyping.set(sessionId, active);
	}

	#stopChannelTyping(sessionId: string): void {
		const peers = this.#channelTyping.get(sessionId);
		if (!peers) return;
		this.#channelTyping.delete(sessionId);
		for (const peer of peers) {
			void this.#channels.stopTyping(peer.kind as ChannelKind, peer.from).catch(() => {});
		}
	}

	/** THE reply path for chat bots. On agent_end, push the last assistant
	 *  message ONLY to the IM peer(s) that originated this turn (local turns
	 *  on the same bound session never leak to IM) and stop typing indicators. */
	async #pushChannelReplies(live: LiveSession, event: Extract<AgentEvent, { type: "agent_end" }>): Promise<void> {
		this.#stopChannelTyping(live.sessionId);
		const peers = this.#channelTurnRouter.resolveAndClearTurnTargets(live.sessionId, event.messages);
		if (peers.length === 0) {
			await this.#channelStreamBridge.finishTurn(live.sessionId, "");
			return;
		}
		const lastAssistant = [...event.messages].reverse().find(msg => msg.role === "assistant");
		const stop = (lastAssistant as { stopReason?: string } | undefined)?.stopReason;
		// A failed/aborted turn still owes the peer an answer — otherwise the
		// typing indicator just stops and they wait forever.
		const text =
			stop === "aborted" || stop === "error"
				? channelFailureText(
						peers[0].kind,
						stop,
						(lastAssistant as { errorMessage?: string } | undefined)?.errorMessage,
					)
				: assistantReplyText(lastAssistant);
		const isFailure = stop === "aborted" || stop === "error";
		const streamedPeers = await this.#channelStreamBridge.finishTurn(
			live.sessionId,
			text,
			isFailure ? text : undefined,
		);
		if (!text.trim()) return;
		for (const peer of peers) {
			if (streamedPeers.has(`${peer.kind}:${peer.from}`)) continue;
			await this.#channels
				.send(peer.kind as ChannelKind, {
					to: peer.from,
					text,
					replyTo: peer.messageId,
					...(peer.threadId ? { threadId: peer.threadId } : {}),
				})
				.catch(err => {
					logger.warn(`channel reply push failed (${peer.kind})`, {
						error: err instanceof Error ? err.message : String(err),
					});
				});
		}
	}

	/** Load directory plugins and register them (hot-plug on reload). */
	async #loadChannelPlugins(): Promise<void> {
		if (!this.#channelPluginDir) return;
		const found = await loadChannelPlugins(this.#channelPluginDir, { force: true });
		const known = new Set(this.#channels.kinds());
		for (const { plugin, origin } of found) {
			if (known.has(plugin.kind)) continue; // builtin wins
			this.#channels.register(plugin.kind, () => plugin.create({ host: this.#channels.host }));
			logger.info(`channel plugin registered: ${plugin.kind} (${origin})`);
		}
	}

	/** Pending post-resume live attach, PER CONNECTION (P0-7): the
	 *  registration is written by session.resume on one connection and consumed
	 *  by catchupIfNeeded on the SAME connection after the response is written.
	 *  A single shared field cross-wired concurrent resumes — connection A
	 *  could attach to connection B's just-resumed session (frames then dropped
	 *  by the client's sessionId guard, or mixed). WeakMap so a dropped
	 *  connection never leaks its LiveSession reference. */
	#resumeLiveByConn = new WeakMap<object, LiveSession>();

	/** Lazily start the LAN pair endpoint (pair.resolve only). Bound to
	 *  0.0.0.0 so the mobile app can fetch the full collab link from a
	 *  6-digit code; it carries no other RPC surface. */
	/** Last bind failure, surfaced by `pair.generate`: handing out a code the
	 *  phone can never resolve puts the whole failure on the other device. */
	#pairWsError: string | null = null;

	async #ensurePairServer(): Promise<void> {
		if (this.#pairDisposed) return;
		if (this.#pairWs) {
			this.#pairWsError = null;
			return;
		}
		if (this.#pairServerPromise) return this.#pairServerPromise;
		const start = (async () => {
			try {
				const ws = await startDaemonWs({
					port: PAIR_PORT,
					host: "0.0.0.0",
					restrictToPrivateLan: true,
					onMessage: (conn, text) => {
						let req: {
							method?: unknown;
							params?: { code?: unknown; deviceName?: unknown; platform?: unknown; requestId?: unknown };
						};
						try {
							req = JSON.parse(text) as {
								method?: unknown;
								params?: { code?: unknown; deviceName?: unknown; platform?: unknown; requestId?: unknown };
							};
						} catch {
							conn.send({ error: { message: "invalid json" } });
							return;
						}
						const peer = conn.remoteAddress ?? "unknown";
						if (req.method === "pair.resolve") {
							const code = typeof req.params?.code === "string" ? req.params.code : "";
							if (!this.#pairResolveLimiter.allowed(peer)) {
								conn.send({ error: { message: "too many pair attempts" } });
								return;
							}
							// Spent, not merely read: a resolved code is gone (see PairCodes).
							const webLink = this.#pairCodes.spend(code);
							if (!webLink) {
								this.#pairResolveLimiter.fail(peer);
								conn.send({ error: { message: "invalid or expired pair code" } });
								return;
							}
							conn.send({ result: { webLink } });
							return;
						}
						if (req.method === "pair.request") {
							if (!this.#pairRequestLimiter.allowed(peer)) {
								conn.send({ error: { message: "too many pair requests" } });
								return;
							}
							const previousId = this.#pairRequestByConn.get(conn.id);
							if (previousId) {
								this.#pairRequestByConn.delete(conn.id);
								const cancelled = this.#pairRequests.cancel(previousId);
								if (cancelled) {
									this.#services.get<EventService>("events").broadcastPairRequestChanged({
										action: "resolved",
										requestId: previousId,
										status: "cancelled",
									});
								}
							}
							let created: ReturnType<PairRequests["create"]>;
							try {
								created = this.#pairRequests.create({
									deviceName: req.params?.deviceName,
									platform: req.params?.platform,
									peerAddress: peer,
								});
							} catch (err) {
								conn.send({
									error: { message: err instanceof Error ? err.message : "too many pending pair requests" },
								});
								return;
							}
							const { request, wait } = created;
							this.#pairRequestByConn.set(conn.id, request.requestId);
							conn.send({
								result: {
									status: "pending",
									requestId: request.requestId,
									verifyCode: request.verifyCode,
									expiresAt: request.expiresAt,
									hostName: os.hostname() || "MusePi",
								},
							});
							this.#services.get<EventService>("events").broadcastPairRequestChanged({
								action: "pending",
								request: request as unknown as Record<string, unknown>,
							});
							void wait.then(resolution => {
								if (this.#pairRequestByConn.get(conn.id) === request.requestId) {
									this.#pairRequestByConn.delete(conn.id);
								}
								try {
									conn.send({
										event: "pair.decision",
										requestId: request.requestId,
										status: resolution.status,
										...(resolution.status === "approved" ? { webLink: resolution.webLink } : {}),
										...(resolution.status === "rejected" && resolution.reason
											? { reason: resolution.reason }
											: {}),
									});
								} catch {
									// Phone socket may already be closed.
								}
							});
							return;
						}
						if (req.method === "pair.cancel") {
							const ownedId = this.#pairRequestByConn.get(conn.id);
							const requestedId = typeof req.params?.requestId === "string" ? req.params.requestId : ownedId;
							if (ownedId && (!requestedId || requestedId === ownedId)) {
								this.#pairRequestByConn.delete(conn.id);
								const cancelled = this.#pairRequests.cancel(ownedId);
								if (cancelled) {
									this.#services.get<EventService>("events").broadcastPairRequestChanged({
										action: "resolved",
										requestId: ownedId,
										status: "cancelled",
									});
								}
								conn.send({ result: { cancelled: true } });
								return;
							}
							conn.send({ result: { cancelled: false } });
							return;
						}
						conn.send({ error: { message: "unsupported method" } });
					},
					onClose: connId => {
						const requestId = this.#pairRequestByConn.get(connId);
						if (!requestId) return;
						this.#pairRequestByConn.delete(connId);
						const cancelled = this.#pairRequests.cancel(requestId);
						if (cancelled) {
							this.#services.get<EventService>("events").broadcastPairRequestChanged({
								action: "resolved",
								requestId,
								status: "cancelled",
							});
						}
					},
				});
				if (this.#pairDisposed) {
					await ws.close().catch(() => {});
					return;
				}
				this.#pairWs = ws;
				this.#pairWsError = null;
				// Announce on the LAN while the pair endpoint is up, so a phone can
				// find this computer by listening instead of by typing its address.
				if (!this.#lanBeacon && process.env.MUSEPI_DISABLE_LAN_BEACON !== "1") {
					const beacon = await startLanBeacon({
						name: os.hostname() || "MusePi",
						pairPort: PAIR_PORT,
						onError: error => logger.warn("lan beacon unavailable", { error: error.message }),
					}).catch(() => null);
					if (this.#pairDisposed) {
						await beacon?.close().catch(() => {});
					} else {
						this.#lanBeacon = beacon;
					}
				}
			} catch (err) {
				this.#pairWsError = err instanceof Error ? err.message : String(err);
				logger.warn("pair endpoint unavailable", { error: this.#pairWsError });
			} finally {
				this.#pairServerPromise = null;
			}
		})();
		this.#pairServerPromise = start;
		return start;
	}

	/** The LAN address a phone should dial. Reuses `findLanIpv4()` so virtual
	 *  adapters (Hyper-V/WSL/Docker/TUN) and benchmark ranges (198.18.0.0/15)
	 *  never shadow the real Wi-Fi/Ethernet address. */
	#pairLanHost(): string | null {
		return findLanIpv4();
	}

	/**
	 * Agent `collab` tool handle: a thin shell over the daemon RPC surface.
	 * The collab.* RPC cases never write to the connection, so a dummy conn
	 * is safe — this keeps the tool and the GUI share panel on the exact
	 * same code path.
	 */
	#collabToolHandle(): CollabToolHandle {
		const dummyConn: DaemonConnection = { id: "collab-tool", send: () => {} };
		return {
			start: async opts => {
				const mode = opts.mode === "tunnel" ? "tunnel" : opts.mode === "workspace" ? "workspace" : "session";
				const result = await this.handle(
					"collab.start",
					{ mode, ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) },
					dummyConn,
				);
				return result as { link?: string; webLink?: string };
			},
			stop: async () => (await this.handle("collab.stop", {}, dummyConn)) as { ok: boolean },
			status: async () =>
				(await this.handle("collab.status", {}, dummyConn)) as {
					hosting: boolean;
					link?: string;
					webLink?: string;
					viewLink?: string;
				},
			generatePair: async () =>
				(await this.handle("collab.pair.generate", {}, dummyConn)) as {
					code: string;
					expiresInSeconds: number;
					lanPort: number;
				},
		};
	}

	/** Send a user message to a session (reactivating history sessions),
	 *  mirroring the session.send RPC path. `images` are base64 attachments
	 *  forwarded from IM channels (wechat/discord). */
	async #sendToSession(
		sessionId: string,
		text: string,
		images?: { data: string; mimeType: string }[],
		origin?: ChannelMessageOrigin,
	): Promise<void> {
		const live = this.#host.get(sessionId) ?? (await this.#host.activate(sessionId));
		const content =
			images && images.length > 0
				? [
						...(text ? [{ type: "text" as const, text }] : []),
						...images.map(img => ({ type: "image" as const, data: img.data, mimeType: img.mimeType })),
					]
				: text;
		if (live.autoTitle) {
			const textPart = typeof content === "string" ? content : (content.find(c => c.type === "text")?.text ?? "");
			if (textPart) live.agentSession.maybeStartTitleGeneration(textPart);
		}
		const displayContext = origin
			? ({
					kind: "im-channel" as const,
					channel: origin.kind,
					peerId: origin.from,
					...(origin.chatType ? { chatType: origin.chatType } : {}),
					...(origin.senderName ? { senderName: origin.senderName } : {}),
					...(origin.senderId ? { senderId: origin.senderId } : {}),
					...(origin.messageId ? { messageId: origin.messageId } : {}),
					...(origin.threadId ? { threadId: origin.threadId } : {}),
				} satisfies MessageDisplayContext)
			: undefined;
		const priorOrigin = live.approvalOrigin;
		if (origin) {
			live.approvalOrigin = "channel";
			this.#channelTurnRouter.recordInboundTurn(
				sessionId,
				{
					kind: origin.kind,
					from: origin.from,
					...(origin.messageId ? { messageId: origin.messageId } : {}),
					...(origin.threadId ? { threadId: origin.threadId } : {}),
				},
				live.agentSession.isStreaming,
			);
		}
		try {
			await live.agentSession.sendUserMessage(content, displayContext ? { displayContext } : undefined);
		} finally {
			if (origin) live.approvalOrigin = priorOrigin;
		}
	}

	/** Refresh the session's intent summary after a turn ends. Fire-and-forget:
	 *  the gates inside decide whether anything is worth spending, and a failed
	 *  pass keeps the previous cache rather than clearing it. */
	/** Stop every pending memory review. Called on daemon shutdown. */
	disposeMemoryReviews(): void {
		this.#memoryReview.dispose();
		this.#feishuRegistration.dispose();
	}

	/** The memory root key shared by review scheduling and cancellation. */
	#memoryReviewKey(live: LiveSession): string {
		// A bot's memory is its identity's; a workbench session's is its project.
		// The review must key and enqueue against the SAME directory the
		// runtime derives the session's store from — the identity directory
		// for bot/group sessions, never the raw workspace cwd.
		return memoryDirectoryFor(live.cwd, live.agentSession.getMemoryScope?.());
	}

	/**
	 * Arm the after-idle memory review for this session's workspace.
	 *
	 * Gated by the session's `memory.idleEnqueueEnabled` switch (off by
	 * default), the same one the long-idle timer follows; bot/group lanes force
	 * it true.
	 *
	 * Keyed by the workspace rather than the session: two conversations in one
	 * project share a `learned.md`, so a per-session key would let two reviews
	 * fold the same change twice.
	 *
	 * The review itself is the active backend's `enqueue` (resolved from the
	 * session's own settings clone, so bot lanes land on their forced
	 * musemem) — the same call the `/memory enqueue` command uses, so a
	 * background review and a manual one cannot disagree about what
	 * "consolidated" includes (summary fold, learned hygiene, contradictions).
	 */
	#scheduleMemoryReview(live: LiveSession): void {
		const settings = this.#host.settings();
		if (!settings) return;
		// The after-turn review is part of background maintenance, so it follows
		// the same switch as the long-idle timer (off by default). Bot/group
		// lanes force this true in `lane-policy`, so they keep reviewing; an
		// explicit `/memory enqueue` does not go through this gate.
		if (live.agentSession.settings.get("memory.idleEnqueueEnabled") !== true) return;
		// The SESSION's settings (lane clone for bots), not the host's: a bot
		// session's forced musemem backend only exists on its clone, and
		// resolving the global backend here would enqueue the wrong store.
		const backend = String(live.agentSession.settings.get("memory.backend") ?? "off");
		if (backend === "off") return;
		const cwd = this.#memoryReviewKey(live);
		this.#memoryReview.schedule({
			key: cwd,
			run: async () => {
				// Through the backend's own enqueue (not the bare consolidation
				// mark) so musemem's contradiction pass runs on this idle path
				// too — every idle trigger must mean the same "fold + tidy".
				const { resolveMemoryBackend } = await import("../memory-backend/resolve");
				const { getAgentDir } = await import("@musepi/pi-utils");
				const resolved = await resolveMemoryBackend(live.agentSession.settings);
				await resolved.enqueue(getAgentDir(), cwd, live.agentSession);
				// Owner memory review (#W360 item 2): bot/group sessions only —
				// the person's own words in their identity's conversation are
				// reviewed into PENDING suggestions, never written directly.
				const scope = live.agentSession.getMemoryScope?.();
				const ownerKind = scope?.startsWith("bot:") ? "bot" : scope?.startsWith("group:") ? "group" : null;
				if (ownerKind) {
					const { runOwnerMemoryReview } = await import("../memories/review-runner");
					await runOwnerMemoryReview({
						session: live.agentSession,
						agentDir: getAgentDir(),
						cwd,
						ownerKind,
						ownerId: scope!.slice(ownerKind.length + 1),
					});
				}
			},
		});
	}

	async #refreshSummaryAfterTurn(live: LiveSession): Promise<void> {
		const agent = live.agentSession;
		const result = await generateAndStore(
			{
				dir: JOURNAL_DIR,
				enabled: () =>
					(this.#host.settings()?.get as (k: string) => unknown)?.("session.summary.enabled") !== false,
				signature: async sessionId => transcriptSignature(await transcriptPathForSession(sessionId)),
			},
			{
				sessionId: live.sessionId,
				snapshotEntries: () => agent.sessionManager.getEntries(),
				generateSummary: entries => agent.generateSessionSummary(collectTurns(entries)),
			},
			{ running: false },
		);
		// One broadcast lets every client showing this session's row pick the
		// new recap up. Nothing goes into the transcript: a summary is not
		// something either side said.
		if (result.wrote) {
			this.#services.get<EventService>("events").broadcast({
				kind: "session-summary-updated",
				sessionId: live.sessionId,
			});
		}
	}

	/** Push a task-completion summary to connected push channels (huawei
	 *  today-screen). Fire-and-forget; failures only log. */
	async #pushTaskCompletion(live: LiveSession): Promise<void> {
		const snap = live.view.snapshot();
		const title = snap.header?.title ?? snap.state.sessionName ?? "MusePi task";
		const text = snap.header?.model ? `Model: ${snap.header.model}` : "";
		for (const kind of ["huawei-today"] as const) {
			if (!this.#channels.isConnected(kind)) continue;
			await this.#channels
				.send(kind, {
					taskName: title,
					text,
					markdown: `**${title}** completed`,
					taskResult: "completed",
				})
				.catch(err => {
					logger.warn(`channel push failed (${kind})`, {
						error: err instanceof Error ? err.message : String(err),
					});
				});
		}
	}

	/** Event sequence for non-session (provider) envelopes. */
	#eventSeq = 0;

	/** Clients subscribed to global-pause broadcasts (daemon.pauseStatus
	 *  subscribes; dead sockets are dropped lazily inside broadcast). */
	#pauseConns = new Set<DaemonConnection>();

	#extensionWatcherStarted = false;
	/** Detaches this daemon from the process-wide HMR service on shutdown. */
	#hmrUnsubscribe: (() => void) | null = null;

	/** HMR: watch extension source/config directories; on change invalidate
	 *  the extension scan + component compile/load caches and broadcast
	 *  `extensions.changed` to events.subscribe clients so the GUI refreshes
	 *  slots/panels immediately instead of waiting for the next poll.
	 *  Session-scoped tools/handlers of already-loaded extensions pick up
	 *  the change on the next load (v1 scope).
	 *
	 *  Roots come from `resolveExtensionWatchRoots` rather than a list written
	 *  here: the hand-written one had drifted from what discovery loads, so the
	 *  installed-plugin roots were missing entirely — the only plugins a user
	 *  can install had no hot reload at all, while hand-written extensions
	 *  (which land in agentDir/extensions) reloaded fine. */
	#startExtensionWatcher(): void {
		if (this.#extensionWatcherStarted) return;
		this.#extensionWatcherStarted = true;
		// Watching is the `hmr` host plugin's job; the daemon only decides what a
		// batch means for its own surfaces. The plugin must be mounted before the
		// subscription can resolve, so this waits for the host plugins rather
		// than racing the constructor.
		void (async () => {
			const { ensureHostHalfPluginsLoaded } = await import("../plugins-runtime/loader");
			await ensureHostHalfPluginsLoaded(this.#host.cwd(), this.#host.settings() ?? undefined);
			const service = getHostService<HmrService>("hmr");
			if (!service) {
				// No HMR plugin (disabled or failed): discovery TTL still applies.
				return;
			}
			// Reload work joins the same queue installs/config writes use, so a
			// batch is never half-applied. `getLinked`/`getOuterStack` answer from
			// the loader's module graph.
			this.#hmrUnsubscribe = service.onChange(change => {
				void service.runExclusive(() => this.#applyExtensionReload(change));
			});
			const dynamic = await this.#getDynamicPlugins();
			service.attachGraph(dynamic.moduleGraph);
		})().catch(err => {
			logger.warn("daemon: hmr service unavailable; discovery TTL still applies", { err: String(err) });
		});
	}

	/** Apply one HMR batch. The service already coalesces file events, so this
	 *  runs once per batch and only inside its `runExclusive` queue. */
	async #applyExtensionReload(change: HmrChange): Promise<void> {
		this.#services.get<ExtensionService>("extensions").invalidateCaches();
		// 扩展声明的技能经 MarketplaceService.getSkills 合并:扩展源变更
		// 时一并失效,否则虚拟技能列表最多滞后 10s TTL。
		this.#services.get<MarketplaceService>("marketplace").invalidateSkillsCache();
		void import("./extension-artifact-compiler").then(m =>
			m.invalidateExtensionPaths(change.trigger === "manual" ? [] : change.paths),
		);
		// bundle/profile 组合读的也是插件面（bundle 的 patch 文件、profile
		// 的 bundles 清单），与插件清单同一批失效入口。
		this.#services.get<BundleService>("bundles").invalidate();
		this.#services.get<UiThemeService>("ui-themes").invalidate();
		this.#services.get<EventService>("events").broadcastExtensionsChanged();
		this.#services.get<EventService>("events").broadcastThemesChanged();
		// 扩展贡献的 provider(registerProvider → ModelRegistry)随重载重注册,
		// 模型目录跟着变 —— 会话内的模型选择器常驻挂载且只认 models.changed
		// (ModelSelector 订阅),只广播 extensions.changed 会让它停在旧列表,
		// 插件新增/修改的模型要重进会话才可见。
		this.#services.get<EventService>("events").broadcastModelsChanged();
		// P5 HMR v2: session-scoped hot reload of loaded extensions whose
		// entry changed on disk. The watcher callback filename is
		// unreliable (empty/short names on Windows recursive watch), so
		// the per-entry mtime comparison decides what changed.
		this.#reloadChangedSessionExtensions();
		// Host-level (cordis) plugins reconcile on the same tick. Clearing the
		// TTL caches above only means "recompute next time someone asks" — and
		// the RPC that ends up asking (design.systems.list) may not arrive for
		// minutes. Without this the watcher fires, the caches clear, and the
		// plugin keeps running its old code until an unrelated call happens to
		// reconcile it, which looks exactly like HMR being broken.
		void this.#services
			.get<ExtensionService>("extensions")
			.getExtensionRuntimeLoad()
			.catch(err => logger.warn("host-level plugin reconcile after a watched change failed", { err }));
		// Host-scope packages are process-level and replaceable in place:
		// dispose the old fiber — which unregisters providers and unpublishes
		// services — then apply the fresh entry. A manual reload re-applies
		// every host package.
		try {
			const { reloadHostPlugins } = await import("../extensibility/plugins/runtime/host-runtime");
			await reloadHostPlugins(change.trigger === "manual" ? undefined : change.paths);
		} catch (error) {
			logger.warn("host plugin reload after a watched change failed", { error: String(error) });
		}
	}

	/** 预设写入目录：env MUSEPI_MODES_DIR 优先（测试隔离），否则
	 *  `<home>/.musepi/presets`；读取面见 presets/locations。 */
	#modesDir(): string {
		return presetsDir();
	}

	/** Resolve a workspace-memory request to its per-cwd memory directory
	 *  (settings → memory workspace card). `slug` must be an existing
	 *  directory name under the memories root — the GUI only ever echoes
	 *  names this RPC itself handed out, but the check is enforced here:
	 *  no separators, no `..`, must exist. */
	/**
	 * Resolve the browsable memory directory for one workspace through the
	 * active backend. `null` means this backend keeps no file tree, so the
	 * workspace routes report unsupported instead of listing local files that
	 * belong to a different implementation.
	 */
	/** Bridge handed to the `schedule_task` tool on every session create
	 *  (P1 第十刀：实现归 ScheduleService，此处为薄委托）。 */
	scheduledTaskHandle(
		sessionCwd: string,
		botId?: string,
		currentSessionId?: () => string | undefined,
	): ScheduledTaskHandle {
		const base = this.#services.get<ScheduleService>("schedule").taskHandle(sessionCwd, botId, currentSessionId);
		const agenda = this.#services.get<AgendaService>("agenda");
		return {
			...base,
			agenda: {
				list: async () => agenda.list(),
				upsert: async input => agenda.upsert(input).item,
				toggle: async (id, done) => agenda.toggle({ id, ...(done !== undefined ? { done } : {}) }).item,
				delete: async id => {
					agenda.deleteItem({ id });
				},
				upsertEvent: async input => (await agenda.eventUpsert(input)).event,
			},
		};
	}

	/**
	 * Model-facing plugin management: the same manager and install machine the
	 * extension page drives, so a tool install invalidates caches, broadcasts
	 * the change, and applies it to running sessions exactly like a GUI install.
	 * Null before the service registry is settled (or outside a daemon).
	 */
	pluginManagementHandle(): PluginManagementHandle | null {
		let install: PluginInstallService;
		let bundles: BundleService;
		let extensions: ExtensionService;
		try {
			install = this.#services.get<PluginInstallService>("pluginInstall");
			bundles = this.#services.get<BundleService>("bundles");
			extensions = this.#services.get<ExtensionService>("extensions");
		} catch {
			return null;
		}
		/**
		 * Agent presets are ordinary bundle declarations, so the model writes them
		 * through the same patch the GUI's save path writes. The presets service
		 * owns validation (structure, inheritance cycles, extension existence), so
		 * a rejected definition leaves the profile untouched.
		 */
		const presetsService = (): PresetsService | null => {
			try {
				return this.#services.get<PresetsService>("presets");
			} catch {
				return null;
			}
		};
		/**
		 * Composition rows plus every installed extension package they do not
		 * already cover — one list for both tracks. See
		 * {@link mergePluginTrackRows} for why the merge is read-side only.
		 */
		const mergedRows = async (): Promise<PluginEntryRow[]> => {
			const [view, inventory] = await Promise.all([bundles.composition(), extensions.pluginPackages()]);
			return mergePluginTrackRows(view.rows, inventory.plugins);
		};
		return {
			listPlugins: mergedRows,
			setPlugin: async (id, enabled) => {
				const row = (await mergedRows()).find(entry => entry.id === id);
				if (row === undefined) {
					// Falling through to the cordis writer made an unknown id report
					// "a conditional row cannot be toggled" — a specific explanation
					// for a row that does not exist. Neither store owns this name.
					return {
						ok: false,
						id,
						message: `unknown plugin row "${id}"`,
						nextStep: "Read list_plugins and use one of the ids it returns.",
					};
				}
				if (row.track === "extension") {
					// The lockfile owns this row: `plugins.setEnabled` writes it, runs
					// the declared-component cascade, probes the real load, and applies
					// to open sessions — a bundle row override would write a store this
					// package never reads from.
					const result = await extensions.setPluginEnabled({ name: row.name, enabled });
					return {
						ok: result.ok,
						id,
						message: result.error,
						nextStep: result.ok
							? undefined
							: "The package is recorded as enabled but its entry did not load; read list_plugins for its state and check the daemon log for the load error.",
					};
				}
				const result = await bundles.setRowEnabled({ id, enabled });
				return {
					ok: result.ok,
					id: result.id,
					message: result.error,
					// The three ways a cordis toggle fails need three different
					// answers; naming only the conditional case turned "this profile
					// has no composition manifest" into a false diagnosis.
					nextStep: result.ok
						? undefined
						: row.state === "conditional"
							? "The row's enable expression cannot be evaluated on this host, so its state is unknown. Toggle it from the extension page or edit the profile patch directly."
							: "Read list_plugins again for the row's current state; the profile may have no composition manifest to write an override into.",
				};
			},
			listBundles: async () => {
				const view = await bundles.composition();
				return view.availableBundles.map(bundle => ({
					name: bundle.name,
					version: bundle.version,
					enabled: bundle.selected,
					readable: bundle.readable,
				}));
			},
			setBundle: async (name, enabled) => {
				const result = await bundles.setBundleEnabled({ name, enabled });
				return {
					ok: result.ok,
					name,
					message: result.error,
					nextStep: result.ok ? undefined : "Install the bundle first, then select it.",
				};
			},
			installBundle: async (spec, options) => {
				const view = await install.installAndWait({
					spec,
					...(options?.approvedBuilds !== undefined ? { approvedBuilds: options.approvedBuilds } : {}),
				});
				if (view === null) {
					return {
						ok: false,
						message: "the install is still running",
						nextStep: "Follow it on the extension page; the bundle is not live until the install finishes.",
					};
				}
				const done = view.state === "done";
				return {
					ok: done,
					installId: view.installId,
					name: view.name,
					version: view.version,
					application: done ? "applied" : undefined,
					capability: view.capability,
					pendingBuilds: view.pendingBuilds,
					message: view.message,
					nextStep: done
						? view.pendingBuilds !== undefined && view.pendingBuilds.length > 0
							? "Ask the user to approve the blocked build scripts before relying on features that need them."
							: undefined
						: "Report the failure; the previous package state was restored.",
				};
			},
			removeBundle: async name => {
				// Removal re-reads the row's origin so a marketplace install clears
				// its own registry too; see `uninstallIdentityOf`.
				const inventory = await extensions.pluginPackages();
				const row = inventory.plugins.find(entry => entry.name === name);
				return { ok: true, ...(await install.uninstall(uninstallIdentityOf(row, name))) };
			},
			listVersionExemptions: async () => {
				const read = readCompatibilityExemptions(resolveCompatibilityPath());
				return { runtimeVersion: VERSION, exemptions: read.exemptions, warnings: read.warnings };
			},
			setVersionExemption: async (target, runtimeVersion, enabled, acceptRisk) => {
				try {
					await setVersionExemption(resolveCompatibilityPath(), target, runtimeVersion, enabled, acceptRisk);
					return {
						ok: true,
						name: target,
						nextStep: enabled
							? "This grant covers only the exact plugin and runtime versions; a different version needs its own grant."
							: undefined,
					};
				} catch (error) {
					return {
						ok: false,
						name: target,
						message: error instanceof Error ? error.message : String(error),
						nextStep:
							"Use an exact package-name@version and the current runtime version reported by list_version_exemptions.",
					};
				}
			},
			presets: {
				list: async () => {
					const service = presetsService();
					if (!service) return [];
					const { BUILTIN_MODE_TEMPLATES } = await import("../presets/resolve");
					const answer = (await service.list({})) as { modes?: ReadonlyArray<Record<string, unknown>> };
					const builtins = new Set(Object.keys(BUILTIN_MODE_TEMPLATES));
					return (answer.modes ?? []).map(row => {
						const id = String(row.id ?? "");
						const plugins = Array.isArray(row.plugins) ? row.plugins.length : 0;
						return {
							id,
							label: String(row.label ?? id),
							...(typeof row.description === "string" ? { description: row.description } : {}),
							isBuiltin: builtins.has(id),
							pluginCount: plugins,
							source: builtins.has(id) ? ("builtin" as const) : ("profile" as const),
						};
					});
				},
				save: async definition => {
					const service = presetsService();
					if (!service) {
						return { ok: false, id: definition.id, message: "no preset service on this host" };
					}
					try {
						await service.save(definition);
						return {
							ok: true,
							id: definition.id,
							application: "applied",
							nextStep: "Read list_presets to confirm the declaration, and validate_preset to check it mounts.",
						};
					} catch (error) {
						return {
							ok: false,
							id: definition.id,
							message: error instanceof Error ? error.message : String(error),
							nextStep: "Fix the reported errors and save the complete definition again.",
						};
					}
				},
				remove: async id => {
					const service = presetsService();
					if (!service) return { ok: false, id, message: "no preset service on this host" };
					try {
						await service.remove({ id });
						return { ok: true, id };
					} catch (error) {
						return { ok: false, id, message: error instanceof Error ? error.message : String(error) };
					}
				},
				validate: async id => {
					const service = presetsService();
					if (!service) return { valid: false, errors: ["no preset service on this host"] };
					const answer = (await service.validate({ id })) as { valid?: boolean; errors?: string[] };
					return { valid: answer.valid === true, errors: answer.errors ?? [] };
				},
			},
			// Read-only market browsing for the model. Same data the capability
			// center renders; nothing here installs, so no approval gate applies.
			market: (() => {
				const service = (): MarketplaceService | null => {
					try {
						return this.#services.get<MarketplaceService>("marketplace");
					} catch {
						return null;
					}
				};
				return {
					listIndexes: async () => {
						const found = service();
						if (!found) return [];
						const { entries } = await found.list();
						const bySource = new Map<string, { url: string; title: string | null }>();
						for (const entry of entries) {
							if (!bySource.has(entry.marketplace)) {
								bySource.set(entry.marketplace, { url: entry.marketplace, title: entry.marketplace });
							}
						}
						return [...bySource.values()];
					},
					listPlugins: async input => {
						const found = service();
						if (!found) throw new Error("marketplace service is unavailable");
						const { entries } = await found.list();
						const query = (input.query ?? "").trim().toLowerCase();
						const matched = entries
							.filter(entry => entry.marketplace === input.target)
							.filter(entry => {
								if (query === "") return true;
								const haystack = [
									entry.name,
									entry.description ?? "",
									entry.author ?? "",
									entry.category ?? "",
									...(entry.tags ?? []),
								]
									.join(" ")
									.toLowerCase();
								return haystack.includes(query);
							});
						const slice = matched.slice(input.offset, input.offset + input.limit);
						return {
							index: input.target,
							entries: slice.map(entry => ({
								name: entry.name,
								title: entry.name,
								...(entry.description === undefined ? {} : { description: entry.description }),
								...(entry.author === undefined ? {} : { author: entry.author }),
								...(entry.homepage === undefined ? {} : { homepage: entry.homepage }),
								...(entry.repository === undefined ? {} : { repository: entry.repository }),
								...(entry.category === undefined ? {} : { category: entry.category }),
								tags: entry.tags ?? [],
								installed: entry.installed,
								defaultVersion:
									entry.version === undefined
										? null
										: { version: entry.version, install: { target: `${entry.name}@${entry.version}` } },
								// The catalog row carries one resolved version; the full set needs the
								// repository tag read that `list_versions` performs on demand.
								versionCount: entry.version === undefined ? 0 : 1,
								updateAvailable: entry.updateAvailable === true,
							})),
							total: matched.length,
							nextOffset: input.offset + slice.length < matched.length ? input.offset + slice.length : null,
						};
					},
					listVersions: async input => {
						const found = service();
						if (!found) throw new Error("marketplace service is unavailable");
						const { entries } = await found.list();
						const entry = entries.find(item => item.marketplace === input.target && item.name === input.name);
						if (!entry) throw new Error(`${input.name} is not listed in ${input.target}`);
						// Version discovery reads the repository's tags; a source without a
						// repository (a relative path, a bare npm package) has nothing to choose
						// between, so the catalog version stands alone.
						const choices = await found.versionChoices(input.name, input.target).catch(() => null);
						const versions =
							choices !== null && choices.versions.length > 0
								? choices.versions.map(candidate => ({
										version: candidate.version,
										install: { target: `${entry.name}@${candidate.version}` },
									}))
								: entry.version === undefined
									? []
									: [{ version: entry.version, install: { target: `${entry.name}@${entry.version}` } }];
						const slice = versions.slice(input.offset, input.offset + input.limit);
						return {
							name: entry.name,
							defaultVersion: versions[0] ?? null,
							versions: slice,
							total: versions.length,
							nextOffset: input.offset + slice.length < versions.length ? input.offset + slice.length : null,
						};
					},
				};
			})(),
		};
	}

	/**
	 * P5 HMR v2: for every live session, compare the entry mtimes recorded at
	 * load time against the filesystem and hot-reload entries that changed;
	 * notify the session's subscribers afterwards (`extensions.reloaded`).
	 * Busy sessions park the reload and perform it at their next idle
	 * `agent_end` (AgentSession busy gate); idle sessions reload immediately.
	 */
	#reloadChangedSessionExtensions(): void {
		// A host surface that cannot enumerate sessions (partial host in
		// tests, or a host mid-teardown) means there is nothing to reload —
		// the watcher's debounce must not throw on it.
		const allSessions = this.#host.allSessions;
		if (typeof allSessions !== "function") return;
		for (const live of allSessions.call(this.#host)) {
			const session = live.agentSession;
			const entryPaths = [...session.getExtensionEntryMtimes().keys()];
			if (entryPaths.length === 0) continue;
			// Whole source graph, not just the entry file: the loader re-reads
			// every module on reload, so a submodule edit only needs its owner
			// entry scheduled. Comparing entry mtimes alone scheduled nothing
			// for such an edit, which is why touching the entry by hand used to
			// be required.
			const changed = extensionEntriesNeedingReload(entryPaths);
			if (changed.length === 0) continue;
			void this.#reloadSessionExtensions(live, changed);
		}
	}

	/**
	 * Apply an entry-level plugin change (install, upgrade, enable, disable,
	 * uninstall) to every open session.
	 *
	 * The session owns the timing: an idle one swaps immediately, a streaming
	 * one parks the operation until its next idle boundary and reports
	 * `deferred`. Callers surface that distinction instead of claiming a
	 * change is live while a turn is still running.
	 */
	async applyPluginEntriesLive(target: LiveApplyTarget): Promise<LiveApplySummary> {
		const allSessions = this.#host.allSessions;
		if (typeof allSessions !== "function") return { sessions: 0, applied: 0, deferred: 0, errors: [] };
		return applyPluginChangeToSessions(
			[...allSessions.call(this.#host)].map(live => live.agentSession),
			target,
		);
	}

	/** The extension entry paths one installed package contributes. */
	async resolvePackageExtensionPaths(name: string): Promise<string[]> {
		const { getAllPlugins, resolvePluginExtensionPaths } = await import("../extensibility/plugins/runtime/loader");
		const installed = await getAllPlugins(this.#host.cwd());
		const plugin = installed.find(entry => entry.name === name);
		return plugin ? resolvePluginExtensionPaths(plugin) : [];
	}

	/**
	 * Refresh the catalog every live session sees after a skill install, update
	 * or delete. Bodies are already read from disk on each `skill://` access
	 * (the reference rereads the definition on every `skill` call); only the
	 * name/description catalog is snapshotted, so an idle session can pick up
	 * the change without being recreated. A streaming turn keeps the prompt it
	 * started with, exactly like the directory-change path below.
	 */
	#refreshLiveSkillCatalogs(): void {
		for (const live of this.#host.allSessions()) {
			if (isLiveSessionBusy(live)) continue;
			void live.agentSession.refreshSkills({ prompt: "defer" }).catch(error => {
				logger.warn("Failed to refresh the skill catalog after a skill change", {
					sessionId: live.sessionId,
					error: String(error),
				});
			});
		}
	}

	/** Rediscover skills and rebuild the prompt after a session-scoped directory
	 *  change; a streaming turn keeps the prompt it started with. */
	#refreshSessionSkillCatalog(sessionId: string): void {
		const live = this.#host.get(sessionId);
		if (!live || isLiveSessionBusy(live)) return;
		void live.agentSession.refreshSkills().catch(error => {
			logger.warn("Failed to refresh the skill catalog after a directory change", {
				sessionId,
				error: String(error),
			});
		});
	}

	/**
	 * Project-level directory edits made in another window apply to this
	 * window's open sessions of the same project, so a folder added in the
	 * project dialog is usable without a manual reload. Additive, like
	 * `session.reload`: the session header cannot distinguish its own added
	 * roots from project roots the registry no longer lists.
	 */
	async #applyProjectDirectories(project: { root: string; additionalDirs: readonly string[] }): Promise<void> {
		if (project.additionalDirs.length === 0) return;
		const root = path.resolve(project.root);
		const safeDirs = await filterSafeWorkspaceDirectories(root, project.additionalDirs);
		if (safeDirs.length === 0) return;
		for (const live of this.#host.allSessions()) {
			const manager = live.agentSession.sessionManager;
			if (path.resolve(manager.getCwd()) !== root) continue;
			// A streaming turn owns the prompt it started with; the next reload or
			// session activation picks the directory up.
			if (isLiveSessionBusy(live)) continue;
			const current = manager.getAdditionalDirectories();
			const merged = [...new Set([...current, ...safeDirs])];
			if (merged.length === current.length) continue;
			try {
				await manager.setAdditionalDirectories(merged);
				// Rediscovery picks up the new root's project skills and rebuilds the
				// prompt (the workspace-roots block reads the manager directly).
				await live.agentSession.refreshSkills();
			} catch (error) {
				logger.warn("Failed to apply project directories to a live session", {
					sessionId: live.sessionId,
					error: String(error),
				});
			}
		}
	}

	/** Live sessions also follow a primary swap: move their header/artifacts,
	 *  then reload config/dirs from the new root (Kimi's primary-follow fix). */
	async #migrateLiveSessions(previousRoot: string, nextRoot: string): Promise<void> {
		const previous = path.resolve(previousRoot);
		const next = path.resolve(nextRoot);
		for (const live of this.#host.allSessions()) {
			const manager = live.agentSession.sessionManager;
			if (path.resolve(manager.getCwd()) !== previous) continue;
			if (isLiveSessionBusy(live)) continue;
			try {
				await manager.moveTo(next);
				await live.agentSession.reloadFromDisk({ added: [], removed: [] });
			} catch (error) {
				logger.warn("workspace primary: failed to migrate live session", {
					sessionId: live.sessionId,
					error: String(error),
				});
			}
		}
	}

	async #reloadSessionExtensions(live: LiveSession, entryPaths: string[]): Promise<void> {
		for (const entryPath of entryPaths) {
			const result = await live.agentSession.reloadExtension(entryPath);
			const event = {
				type: "extensions.reloaded",
				extensionPath: entryPath,
				removedTools: result.removedTools,
				errors: result.errors,
				deferred: result.deferred,
				at: Date.now(),
			} as unknown as WireAgentEvent;
			// Same seq authority as every other kind:"event" envelope: journal
			// it + apply it so the broadcast seq, the journal record and the
			// view cursor stay in one numbering space (the projection no-ops
			// on the unknown type; replay is equally inert).
			const seq = live.journal ? live.journal.append(event) : 0;
			live.view.apply(event);
			for (const send of live.subscribers.values()) {
				try {
					send({ kind: "event", seq, payload: event });
				} catch {
					// subscriber socket died; removed on close
				}
			}
		}
	}

	/** Unified extension inventory (10 kinds, three states) with the same
	 *  normalization the TUI /extensions dashboard uses. */
	/** Settings with lazy bootstrap (settings.get/set RPC pattern). */
	async #settingsForRpc(): Promise<Settings> {
		let settings = this.#host.settings();
		if (!settings) {
			await this.#host.ensureRegistry();
			settings = this.#host.settings();
		}
		if (!settings) throw new Error("settings unavailable");
		return settings;
	}

	/**
	 * P0-② 挂载校验:mode 引用的每个扩展
	 * 独立加载(不注册到任何会话)验证加载错误 + 槽位组件可编译。
	 * schema/环/悬空/扩展存在性由 validateMode/resolveMode 负责,这里只做
	 * "真实挂载"层面的检查——standingKeyFor 同款语义:不建 agent 跑完整
	 * 挂载,失败四类精确报错。
	 */
	/** Broadcast the process-global freeze state to subscribed clients
	 *  (daemon.pauseStatus registers; the gate's onChange drives it). */
	broadcastGlobalPause(paused: boolean, pausedAt: number | null): void {
		const seq = ++this.#eventSeq;
		for (const conn of this.#pauseConns) {
			try {
				this.#host.emitEvent(conn, { kind: "global-pause-state", seq, payload: { paused, pausedAt } });
			} catch {
				this.#pauseConns.delete(conn);
			}
		}
	}

	/** Replay resume catch-up deltas after the response was written, then
	 *  attach the live stream so replayed deltas never duplicate live events. */
	async catchupIfNeeded(method: string, params: unknown, conn: DaemonConnection): Promise<void> {
		if (method !== "session.resume") return;
		const p = (params ?? {}) as { sessionId: string; cursor?: number };
		// P0-7: consume THIS connection's registration only — the single shared
		// field used to cross-wire concurrent resumes from different
		// connections (A could attach to B's just-resumed session).
		const live = this.#resumeLiveByConn.get(conn);
		this.#resumeLiveByConn.delete(conn);
		try {
			if (typeof p.cursor === "number") {
				await this.#host.catchup(p.sessionId, p.cursor, conn);
			}
		} finally {
			// Only an already-live session attaches here. A history session
			// opened snapshot-only stays detached until first send/subscribe
			// activates it (send subscribes this connection itself).
			if (live) {
				this.#host.touch(live.sessionId);
				await this.#host.subscribe(live.sessionId, conn);
			}
		}
	}

	/** Resolved settings for debug report bundles (TUI #getResolvedSettings
	 *  parity — the daemon has no TUI context, so the AgentSession carries
	 *  the same fields). */
	#debugSessionSettings(live: LiveSession): Record<string, unknown> {
		const session = live.agentSession;
		return {
			model: session.model?.id,
			thinkingLevel: session.thinkingLevel,
			planModeEnabled: session.getPlanModeState?.()?.enabled === true,
		};
	}

	/** Raw provider SSE diagnostics for a live session (empty → omitted from
	 *  report bundles, matching the TUI's conditional rawSseText). */
	#debugRawSseText(live: LiveSession): string | undefined {
		const text = live.agentSession.rawSseDebugBuffer?.toRawText() ?? "";
		return text.trim().length > 0 ? text : undefined;
	}

	/** Resolve a transcript VIEW key ("role:timestamp", "type:timestamp", optional
	 *  "#n" collision suffix, or a raw entry id) to the SDK entry id. Shared by
	 *  every tree-mutation RPC (branchAt / regenerateAt): message entries match
	 *  by role + timestamp (toolResults by toolCallId), and non-message entries
	 *  (e.g. `custom_message:<ts>` from jsonl-snapshot or `custom:<ts>` /
	 *  `hookMessage:<ts>` from live MaterializedView) match by type + timestamp. */
	#resolveViewMessageId(live: LiveSession, messageId: string): string {
		const entries = (
			live.agentSession as unknown as { sessionManager: { getEntries(): SessionEntry[] } }
		).sessionManager.getEntries();
		const direct = entries.find(e => e.id === messageId)?.id;
		if (direct) return direct;
		const sep = messageId.indexOf(":");
		if (sep > 0) {
			const role = messageId.slice(0, sep);
			const rawKey = messageId.slice(sep + 1);
			const suffixMatch = rawKey.match(/^(.*)#(\d+)$/);
			const key = suffixMatch ? suffixMatch[1]! : rawKey;
			const targetOccurrence = suffixMatch ? Math.max(1, Number(suffixMatch[2])) : 1;
			let matched = 0;
			for (const e of entries) {
				let isMatch = false;
				if (e.type === "message") {
					// Entries of type "message" need not carry a payload: the SDK
					// file mixes in bookkeeping records, and an unguarded
					// `e.message.role` threw on the first one — surfacing to the
					// user as a dead tree-op button.
					const m = e.message as { role?: string; timestamp?: number | string; toolCallId?: string } | undefined;
					if (m && m.role === role) {
						isMatch = role === "toolResult" ? m.toolCallId === key : String(m.timestamp) === key;
					}
				} else if (
					e.type === role ||
					(e.type === "custom_message" && (role === "custom" || role === "hookMessage"))
				) {
					const tsMs = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : Number.NaN;
					isMatch = Number.isFinite(tsMs) && String(tsMs) === key;
				}
				if (isMatch) {
					matched += 1;
					if (matched === targetOccurrence && e.id) return e.id;
				}
			}
		}
		throw new Error(`Unknown message: ${messageId}`);
	}

	/** Post-leaf-move snapshot for the session_leaf_moved broadcast: the leaf
	 *  as a VIEW key (nearest MESSAGE ancestor — the transcript tree's keying)
	 *  plus the active path (root → leaf, message-only rows, parentId = nearest
	 *  message ancestor's view key) truncated from the leaf end to
	 *  TAIL_ENTRIES. Extracted from session.branchAt: navigateTree-family ops
	 *  only move the SDK tree's leaf pointer — no entry append, no agent event —
	 *  so every tree mutation RPC must publish this same synthetic event or
	 *  subscribers stay stuck on the stale active path. */
	#leafMoveSnapshot(live: LiveSession): { leafId: string | null; path: string[]; pathEntries: SessionEntry[] } {
		const session = live.agentSession as unknown as {
			sessionManager: { getEntries(): SessionEntry[]; getLeafEntry(): SessionEntry | undefined };
		};
		const entries = session.sessionManager.getEntries();
		const byId = new Map(entries.map(e => [e.id, e]));
		let leafId: string | null = null;
		let cursor: SessionEntry | undefined = session.sessionManager.getLeafEntry();
		const seen = new Set<string>();
		while (cursor && typeof cursor.id === "string" && !seen.has(cursor.id)) {
			seen.add(cursor.id);
			const raw = cursor as { message?: WireMessage; parentId?: string | null };
			if (raw.message) {
				leafId = messageKey(raw.message);
				break;
			}
			cursor = raw.parentId ? byId.get(raw.parentId) : undefined;
		}
		const sdkSeen = new Set<string>();
		let sdkCursor: SessionEntry | undefined = session.sessionManager.getLeafEntry();
		const sdkPath: SessionEntry[] = [];
		while (sdkCursor && typeof sdkCursor.id === "string" && !sdkSeen.has(sdkCursor.id)) {
			sdkSeen.add(sdkCursor.id);
			sdkPath.unshift(sdkCursor);
			sdkCursor = sdkCursor.parentId ? byId.get(sdkCursor.parentId) : undefined;
		}
		const pathEntries: SessionEntry[] = [];
		let parentViewKey: string | null = null;
		for (const e of sdkPath) {
			const m = (e as { message?: WireMessage }).message;
			if (!m) continue; // non-message record — not a path row
			const viewKey = messageKey(m);
			pathEntries.push({
				type: "message",
				id: viewKey,
				parentId: parentViewKey,
				timestamp: new Date(m.timestamp).toISOString(),
				message: m,
			} as SessionEntry);
			parentViewKey = viewKey;
		}
		const windowed = pathEntries.slice(-TAIL_ENTRIES);
		return { leafId, path: windowed.map(e => e.id), pathEntries: windowed };
	}

	async handle(method: string, params: unknown, conn: DaemonConnection): Promise<unknown> {
		const scope = conn.accessScope ?? "owner";
		if (!isMethodAllowedForScope(method, scope)) {
			throw new Error(`forbidden: ${method} requires owner access`);
		}
		switch (method) {
			case "ping": {
				// Transport-neutral alias of `system.ping`: the peer client's
				// liveness probe uses ONE method name on every transport (the
				// collab host answers `ping` the same way). Same purpose — a
				// browser/WebView cannot send WS ping frames, so this RPC is how
				// a socket the OS silently tore down gets noticed.
				return this.#services.get<LivenessService>("liveness").ping();
			}
			case "system.ping": {
				// Liveness probe for the GUI's app-level keepalive (browsers
				// cannot send WS ping frames; the renderer pings this RPC to
				// detect sockets Electron tears down on system sleep).
				return this.#services.get<LivenessService>("liveness").ping();
			}
			case "system.resources": {
				// Process and host resource readout for the GUI's session info
				// card. CPU percentages are relative to the previous call, so
				// the poller owns the cadence; the first call answers null.
				return this.#services.get<ResourcesService>("resources").sample();
			}
			case "system.quitInspection": {
				// Answer at quit time so a turn
				// that started after the shell's last poll still counts.
				const summary = this.#updateTaskSummary();
				return { activeTasks: summary.activeTasks, scheduledTasks: summary.scheduledTasks };
			}
			case "system.updateTasks": {
				// Update handoff: `inspect` counts live work,
				// `lock` additionally refuses new work for the window in which the
				// shell stops this daemon and hands the process to the installer.
				// The answer is the post-lock summary, so the caller can detect
				// work that appeared between its idle check and the lock.
				const p = (params ?? {}) as { mode?: unknown; generation?: unknown };
				const mode = p.mode === "lock" || p.mode === "unlock" ? p.mode : "inspect";
				if (mode === "lock") this.#updateAdmission.engage();
				else if (mode === "unlock") {
					this.#updateAdmission.release(typeof p.generation === "number" ? p.generation : undefined);
				}
				return {
					locked: this.#updateAdmission.engaged,
					admissionGeneration: this.#updateAdmission.generation,
					...this.#updateTaskSummary(),
				};
			}
			case "system.shutdown": {
				// Cooperative shutdown, requested by the desktop shell before it
				// escalates to a kill (Electron daemon.cjs `kill()`).
				//
				// The answer is sent BEFORE teardown starts: `close()` shuts the
				// socket server, so replying after it would race the connection
				// away and the caller would time out and fall back to SIGTERM —
				// exactly the hard kill this RPC exists to avoid. The
				// acknowledgement therefore says "accepted", not "finished";
				// completion is observed by the listener going away.
				//
				const shutdown = this.#onShutdown;
				if (!shutdown) {
					// No listener set (embedded/test construction): nothing to
					// stop, and reporting success would lie about the process.
					throw new Error("system.shutdown is unavailable: daemon has no shutdown hook");
				}
				// `busy` reports how many live sessions are mid-work. Genuine
				// work is never aborted here: the shell only escalates after
				// its grace window, and a turn that outlives it is the shell's
				// decision to force, not this handler's.
				let busy = 0;
				for (const live of this.#host.allSessions()) {
					if (isLiveSessionBusy(live)) busy += 1;
				}
				// Defer past this request's own write: the caller must receive
				// the ack on a live socket. `setTimeout(0)` runs after the
				// current frame, when the reply has been flushed.
				setTimeout(() => {
					void shutdown().catch(err => {
						logger.error("daemon shutdown hook failed", { error: String(err) });
					});
				}, 0);
				return { ok: true, busy };
			}
			case "system.services": {
				// Inspect catalog: which L2 services actually mounted,
				// who owns their start/stop, and the RPC each one answers. Read from
				// the cordis context and the registry, so it cannot drift from what is
				// really running — /debug and the model see one set of facts.
				return this.#services.get<DiagnosticsService>("diagnostics").list();
			}
			case "system.meta": {
				// Derived, never hardcoded: MUSEPI_VERSION is baked by the
				// bundle (bundle-dist.ts) or set by src/musepi.ts / the
				// Electron daemon.cjs spawn; VERSION resolves the MusePi engine
				// version from pi-utils. version/musepiVersion/engineVersion
				// are split so the GUI can show both numbers separately.
				const musepiVersion = process.env.MUSEPI_VERSION;
				const { readOrCreateEnvironmentId } = await import("./environment-id");
				const dataRoot = getConfigRootDir();
				return {
					version: musepiVersion ?? VERSION,
					musepiVersion: musepiVersion ?? null,
					engineVersion: VERSION,
					engine: musepiVersion ? `MusePi ${musepiVersion}` : `MusePi ${VERSION}`,
					environmentId: readOrCreateEnvironmentId(dataRoot),
					platform: process.platform,
					arch: process.arch,
					dataRoot,
					configDir: getAgentDir(),
					runtime: `Bun ${process.versions.bun} · ${process.platform}/${process.arch}`,
				};
			}
			case "changelog.startup": {
				// New-version release notes for the GUI announcement panel.
				// Shares the TUI marker file (agentDir), so whichever surface
				// runs first consumes the notes and the other skips them —
				// one source of truth, no double-push. `force` peeks the
				// three most recent entries WITHOUT advancing the marker
				// (manual "what's new" re-open).
				//
				// Optional campaign reward card: <agentDir>/reward.json
				// (id + amount required) rides along in both branches; the
				// GUI renders it as the celebratory ticket overlay. Absent
				// or malformed → no reward, never a startup error.
				const readReward = async (): Promise<Record<string, unknown> | null> => {
					try {
						const raw = JSON.parse(await Bun.file(path.join(getAgentDir(), "reward.json")).text()) as Record<
							string,
							unknown
						>;
						if (typeof raw.id === "string" && raw.id.length > 0 && typeof raw.amount === "number") return raw;
						return null;
					} catch {
						return null;
					}
				};
				const { parseChangelog, resolveStartupChangelogForDisplay, selectStartupChangelog } =
					await import("../utils/changelog");
				const p0 = (params as { force?: boolean; locale?: string; currentVersion?: string } | undefined) ?? {};
				const currentVersion =
					typeof p0.currentVersion === "string" && p0.currentVersion.trim()
						? p0.currentVersion.trim()
						: (process.env.MUSEPI_VERSION ?? VERSION);
				const force = p0.force === true;
				const locale = p0.locale === "en-US" ? "en-US" : "zh-CN";
				if (force) {
					const entries = await parseChangelog(undefined);
					const sel = selectStartupChangelog(entries, "0.0.0", currentVersion, locale);
					const reward = await readReward();
					return sel || reward ? { markdown: sel?.markdown, latestVersion: sel?.latestVersion, reward } : null;
				}
				const settings = await this.#settingsForRpc();
				const mode = String(settings.get("startup.changelogMode") ?? "summary") as
					"summary" | "expanded" | "hidden";
				const changelog = await resolveStartupChangelogForDisplay({
					mode,
					currentVersion,
					agentDir: getAgentDir(),
					locale,
				});
				const reward = await readReward();
				return changelog || reward
					? {
							markdown: changelog?.markdown,
							latestVersion: changelog?.latestVersion,
							locale,
							reward,
						}
					: null;
			}
			case "updates.check": {
				// Respects startup.checkUpdate; network failure or
				// up-to-date resolve to null so the GUI never nags.
				const settings = await this.#settingsForRpc();
				if (!settings.get("startup.checkUpdate")) {
					return { latest: null };
				}
				const currentVersion = process.env.MUSEPI_VERSION ?? VERSION;
				const channel = String(settings.get("update.channel") ?? "stable");
				try {
					const res = await fetch(updateManifestUrlForVersion(currentVersion, channel), {
						signal: AbortSignal.timeout(8_000),
					});
					if (!res.ok) return { latest: null, notes: null };
					const data = (await res.json()) as {
						version?: unknown;
						// The release workflow ships notes as a plain string (the newest
						// CHANGELOG.musepi section, bilingual-mixed); the {zh,en} shape
						// is reserved for a future split manifest. Pass either through.
						notes?: string | { zh?: string; en?: string };
						releases?: unknown;
					};
					const latest = typeof data.version === "string" ? data.version : undefined;
					let notes: string | { zh?: string; en?: string } | null =
						typeof data.notes === "string"
							? data.notes
							: data.notes && typeof data.notes === "object"
								? data.notes
								: null;
					if (latest && latest !== currentVersion && Array.isArray(data.releases)) {
						const selected = data.releases
							.filter(
								(entry): entry is { version: string; notes: string } =>
									entry !== null &&
									typeof entry === "object" &&
									typeof (entry as { version?: unknown }).version === "string" &&
									typeof (entry as { notes?: unknown }).notes === "string" &&
									compareVersions((entry as { version: string }).version, currentVersion) > 0 &&
									compareVersions((entry as { version: string }).version, latest) <= 0,
							)
							.map(entry => entry.notes.trim())
							.filter(Boolean);
						if (selected.length > 0) notes = selected.join("\n\n");
					}
					return {
						latest: latest && latest !== currentVersion ? latest : null,
						notes,
					};
				} catch {
					return { latest: null, notes: null };
				}
			}
			case "system.capabilities":
				return { protocol: 1, capabilities: { subscribe: true } };
			case "system.prewarmStart":
				startSdkPrewarm();
				this.#services.get<LocalAgentsService>("localAgents").warmUp();
				return { started: true };
			case "system.prewarmStatus":
				return { ready: sdkPrewarmed };
			case "system.features":
				return {};
			case "system.getAutostart": {
				// Desktop daemon launch-at-login (Windows Run key; macOS
				// LaunchAgents; Linux XDG autostart).
				// But the DAEMON self-registers (independent of Electron),
				// so the setting survives GUI-less operation.
				return getAutostartState();
			}
			case "system.setAutostart": {
				const p = (params ?? {}) as { enabled?: boolean };
				const enabled = p.enabled === true;
				await setAutostartState(enabled);
				return { enabled };
			}
			case "workspace.list": {
				// 持久化项目注册表 + 会话 cwd 回填的隐式项目（GUI 侧栏多项目）。
				return this.#services.get<WorkspaceService>("workspaces").listWorkspaces();
			}
			case "workspace.create": {
				const result = await this.#services
					.get<WorkspaceService>("workspaces")
					.createWorkspace((params ?? {}) as Record<string, unknown>);
				await this.#applyProjectDirectories(result.workspace);
				return result;
			}
			case "workspace.update": {
				const result = await this.#services
					.get<WorkspaceService>("workspaces")
					.updateWorkspace((params ?? {}) as Record<string, unknown>);
				await this.#applyProjectDirectories(result.workspace);
				return result;
			}
			case "workspace.delete": {
				return this.#services
					.get<WorkspaceService>("workspaces")
					.deleteWorkspace((params ?? {}) as Record<string, unknown>);
			}
			case "workspace.setPrimary": {
				const p = (params ?? {}) as { id?: unknown; path?: unknown };
				const id = typeof p.id === "string" ? p.id : "";
				const directory = typeof p.path === "string" ? p.path : "";
				if (!id || !directory) throw new Error("id/path required");
				const before = (await this.#services.get<WorkspaceService>("workspaces").listWorkspaces()).workspaces.find(
					workspace => workspace.id === id,
				);
				const previousRoot = before?.root;
				const result = await this.#services.get<WorkspaceService>("workspaces").setPrimary({ id, path: directory });
				if (previousRoot && previousRoot !== result.workspace.root) {
					void this.#migrateLiveSessions(previousRoot, result.workspace.root);
					this.#services.get<EventService>("events").broadcast({
						type: "workspace.primaryChanged",
						previousRoot,
						nextRoot: result.workspace.root,
						workspaceId: result.workspace.id,
					});
				}
				return result;
			}
			case "session.directories.list": {
				return this.#services
					.get<WorkspaceService>("workspaces")
					.listSessionDirectories((params ?? {}) as Record<string, unknown>);
			}
			case "session.directories.add": {
				// 重复目录不是错误：返回结构化 duplicate，GUI 就地提示。
				const p = (params ?? {}) as { sessionId?: unknown };
				const result = await this.#services
					.get<WorkspaceService>("workspaces")
					.addSessionDirectory((params ?? {}) as Record<string, unknown>);
				if (result.added && typeof p.sessionId === "string") {
					this.#refreshSessionSkillCatalog(p.sessionId);
				}
				return result;
			}
			case "session.directories.remove": {
				const p = (params ?? {}) as { sessionId?: unknown };
				const result = await this.#services
					.get<WorkspaceService>("workspaces")
					.removeSessionDirectory((params ?? {}) as Record<string, unknown>);
				if (result.removed && typeof p.sessionId === "string") {
					this.#refreshSessionSkillCatalog(p.sessionId);
				}
				return result;
			}
			case "session.create": {
				// Update handoff: a session created inside the lock window would
				// be stopped before its first prompt could land — refuse it the
				// same retryable way session.send does.
				this.#updateAdmission.assertAdmitted();
				// modeId(modelPattern/thinkingLevel/projectMetadata)透传
				// host.createSession —— GUI welcome 预设 chip 的选择与创作面
				// metadata(M3.2)在创建时一次应用;metadata 校验(形状/version/
				// 16KiB)归 host,失败即语义报错。
				//
				// additionalDirectories 先在 RPC 边界做绝对化/存在性/去重/
				// 64 条上限校验;创建成功后经 SessionManager 的既有合并点
				// 叠加到设置默认目录上（不替换 resume/设置带来的根）。
				const p = (params ?? {}) as {
					cwd?: string;
					title?: string;
					forkOf?: string;
					/** The session's agent preset. */
					agentPreset?: string;
					/** @deprecated Pre-rename spelling, still accepted from an older client. */
					modeId?: string;
					modelPattern?: string;
					thinkingLevel?: ConfiguredThinkingLevel;
					memoryMode?: "persistent" | "incognito" | "temporary";
					projectMetadata?: Record<string, unknown>;
					additionalDirectories?: unknown;
					/** Bot lane: the identity owns the session and its workspace,
					 *  so this is forwarded alone (a `cwd` alongside it is refused). */
					botId?: string;
					/** Optional workbench local-agent runtime (`"native"` or `"local:<engineId>[/<modelId>]"`). */
					engine?: string;
					/** Explicit orchestrator / prewalk handoff override for this new session. */
					prewalk?: boolean;
				};
				p.agentPreset ??= p.modeId;
				if (p.additionalDirectories !== undefined && !Array.isArray(p.additionalDirectories)) {
					throw new Error("additionalDirectories must be an array.");
				}
				// A bot's identity owns its workspace: project roots registered for
				// the daemon's own cwd must not be merged into its session.
				if (p.botId) return this.#host.createSession(p);
				const cwd = path.resolve(p.cwd ?? this.#host.cwd());
				const requestedDirs = p.additionalDirectories ?? [];
				// Caller roots fail loudly; inherited project roots are defaults and skip stale paths.
				const requested =
					requestedDirs.length === 0 ? undefined : await resolveWorkspaceDirectories(cwd, requestedDirs);
				const projectDirs = await this.#services.get<WorkspaceService>("workspaces").safeDirectoriesForRoot(cwd);
				if (requested === undefined && projectDirs.length === 0) return this.#host.createSession(p);
				const created = await this.#host.createSession(p);
				const live = this.#host.get(created.sessionId);
				if (!live) throw new Error(`Session not live after create: ${created.sessionId}`);
				const manager = live.agentSession.sessionManager;
				const merged = [
					...new Set([...manager.getAdditionalDirectories(), ...projectDirs, ...(requested?.directories ?? [])]),
				];
				await manager.setAdditionalDirectories(merged);
				// Skills are preloaded from the primary root; the added roots'
				// project skills only enter the catalog through rediscovery.
				await live.agentSession.refreshSkills();
				return {
					...created,
					additionalDirectories: manager.getAdditionalDirectories(),
					// The response's `duplicates` covers caller-supplied roots only:
					// inherited project roots are already normalized and deduped by the
					// registry on write.
					duplicates: [...(requested?.duplicates ?? [])],
				};
			}
			case "subagents.live": {
				// Live subagent progress for one session. A snapshot, not a
				// subscription, so a polling lens and a re-subscribing client
				// read the same map. Implementation in AgentsService.
				return this.#services.get<AgentsService>("agents").live((params ?? {}) as { sessionId?: unknown });
			}
			case "workflows.list": {
				// Orchestration runs for one session, newest first.
				//
				// Reads the live recorder rather than any store, so the answer is
				// exactly "what ran since this daemon attached" — a run that
				// finished while nothing was connected is not in it, and the
				// response says so rather than implying an empty history.
				//
				// A session that is not live has no recorder, which is reported as
				// an empty list with `live: false` instead of an error: the caller
				// asked about runs, not about whether the session exists.
				const p = (params ?? {}) as { sessionId?: unknown; limit?: unknown };
				const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
				if (!sessionId) return { error: "sessionId required" };
				const live = this.#host.get(sessionId);
				if (!live) return { runs: [], live: false };
				const limit = Math.min(RUN_HISTORY_LIMIT, Math.max(1, Number(p.limit) || RUN_HISTORY_LIMIT));
				return { runs: live.runRecorder.list(limit), live: true };
			}
			case "session.list": {
				const cronIds = this.#services.get<ScheduleService>("schedule").sessionIds();
				// Sessions of a removed workspace stay on disk and remain resumable
				// by id, but leave the list. Registering the same folder again does
				// not bring the old workspace's history back — only sessions created
				// after the removal show (sessionHiddenByWorkspace).
				const deletedWorkspaces = await this.#services.get<WorkspaceService>("workspaces").deletedWorkspaces();
				const listed =
					deletedWorkspaces.roots.size === 0 && Object.keys(deletedWorkspaces.deletedAt).length === 0
						? await this.#host.knownSessions()
						: (await this.#host.knownSessions()).filter(
								r => !sessionHiddenByWorkspace(r.cwd, r.createdAt, deletedWorkspaces),
							);
				// Optional single-session scope (the chat capsule reads its own
				// row instead of the whole list). Unknown ids return an empty list,
				// exactly like a list that does not contain them.
				const only =
					typeof (params as { sessionId?: unknown } | undefined)?.sessionId === "string"
						? (params as { sessionId: string }).sessionId
						: null;
				const rows = only === null ? listed : listed.filter(r => r.sessionId === only);
				const untitledIds = rows
					.filter(r => !r.title && this.#host.get(r.sessionId)?.autoTitle !== false)
					.map(r => r.sessionId);
				const firstPrompts = this.#services.get<ViewStoreService>("views").firstUserMessages(untitledIds);
				// 子代理数(侧栏会话行展开):来自磁盘名册的父子关系,而不是注册表
				// ——一次性子代理跑完即 unregister,注册表口径会让历史会话的
				// chevron 消失,子会话再也展不开。
				//
				// TWO hazards, both covered by the comment rather than a silent change:
				//  - it is computed over the WHOLE listing, not over `rows`: a
				//    `sessionId`-scoped read would otherwise report `agentCount: 0`
				//    for every row, silently changing an existing field's meaning
				//    on a reused route (the chat capsule reads exactly that way);
				//  - advisor transcripts are children too but are not task
				//    subagents, so they never inflate the chevron count.
				const subagentCounts = new Map<string, number>();
				for (const r of listed) {
					if (r.subagent !== true || r.advisor === true || !r.parentId) continue;
					subagentCounts.set(r.parentId, (subagentCounts.get(r.parentId) ?? 0) + 1);
				}
				return rows.map(r => {
					const live = this.#host.get(r.sessionId);
					const updatedAt = new Date(r.updatedAt).toISOString();
					const presence = this.#services.get<SessionPresenceService>("sessionPresence").derive(live, {
						sessionId: r.sessionId,
						updatedAt,
						status: r.status,
					});
					// One lane derivation per row: the role is the row's contract,
					// and a bot's own name doubles as its title fallback below.
					const agentRole = agentRoleOf({
						...r,
						...botAgentFacts(r, this.#host.agentDir?.()),
						...groupAgentFacts(r, this.#host.agentDir?.()),
					});
					return {
						id: r.sessionId,
						parentId: r.parentId,
						kind: sessionKindOf(r),
						owner: sessionOwnerOf(r, r.cwd),
						/** 子代理 transcript 行:GUI 渲染为父会话下的层级子行。 */
						subagent: r.subagent === true,
						/** 顾问 transcript 行:GUI 渲染顾问标记且保持只读。 */
						advisor: r.advisor === true,
						/** 这段会话的 agent 坐在哪个角色里(`coder` 工作台 / `subagent`
						 *  任务子代理 / `advisor` 顾问记录 / `bot` bot 会话):`id` 是契约,
						 *  可读名由客户端本地化。bot 的名字在这里读并随行下发,不让每个
						 *  客户端各取一次(改名后行才不会停在旧名)。无角色信息的历史会话
						 *  回退 `coder`。 */
						agentRole,
						/** 是哪个子代理(`session_init.agent`):侧栏子行据此标注,
						 *  行标题是实例 id,回答不了这个问题。 */
						agentName: r.advisor === true ? undefined : r.agentName,
						timestamp: new Date(r.createdAt).toISOString(),
						updatedAt,
						model: r.model ?? undefined,
						...(r.engine ? { engine: r.engine } : {}),
						messageCount: r.messageCount,
						cwd: r.cwd || undefined,
						// 会话预设 id（null = 未设预设）：侧栏悬浮卡的预设行。
						agentPreset: r.agentPreset ?? undefined,
						paused: presence.paused,
						// 子代理数(不含 advisor):>0 时侧栏会话行出现展开 chevron。
						agentCount: subagentCounts.get(r.sessionId) ?? 0,
						// Legacy projections kept for the sidebar/read-status lanes;
						// `presence` is the structured contract new consumers use.
						working: presence.working,
						live: presence.live,
						presence,
						// Host-owned read state (`sessionStatus.mark`): unread and
						// failed markers shared by every client of this host.
						read: this.#services.get<SessionReadStateService>("sessionReadState").stateOf(r.sessionId),
						source: cronIds.has(r.sessionId) ? "cron" : undefined,
						// Lifecycle status (TUI session-list parity): derived from
						// the session file tail (complete/interrupted/aborted/
						// error/pending) — lets the GUI color unfinished history.
						status: r.status ?? undefined,
						// Title = stored auto-title, else the first user message, else a
						// bot's own name (see `sessionRowTitle`). A bot chat that has
						// not spoken yet has neither of the first two, and its name is
						// the label every client already shows for it — reading
						// 未命名会话 there was the identity row being ignored.
						title: sessionRowTitle({
							title: r.title,
							firstUserMessage:
								r.title || this.#host.get(r.sessionId)?.autoTitle === false
									? undefined
									: firstPrompts[r.sessionId],
							role: agentRole,
						}),
					};
				});
			}
			case "session.presence":
				return this.#services
					.get<SessionPresenceService>("sessionPresence")
					.presence((params ?? {}) as { sessionId?: unknown });
			case "session.summary":
				// 意图摘要：读缓存，或按 `generate` 现场生成一趟再读。
				return this.#services.get<SummaryService>("summaries").summary(params ?? {});
			case "sessionStatus.list":
				return this.#services.get<SessionReadStateService>("sessionReadState").list();
			case "sessionStatus.mark":
				// Explicit read / manual unread from any client. A read clears a
				// manual pin; an unread pin survives automatic reads.
				return this.#services
					.get<SessionReadStateService>("sessionReadState")
					.mark((params ?? {}) as { sessionId?: unknown; read?: unknown; unread?: unknown });
			case "sessionStatus.markAll":
				return this.#services
					.get<SessionReadStateService>("sessionReadState")
					.markAll((params ?? {}) as { sessionIds?: unknown });
			case "session.agents": {
				// 单个会话的子代理名册（agents hub / 侧边栏展开）。口径与三个
				// id 的用途见 AgentsService.roster；实现归该服务。
				return this.#services.get<AgentsService>("agents").roster((params ?? {}) as { sessionId?: unknown });
			}
			case "history.messages": {
				// One session's message rows (session-management message
				// detail) — straight from the materialized view-store, no
				// session activation required.（实现归 ViewStoreService，行为不变）
				return this.#services.get<ViewStoreService>("views").messages(params ?? {});
			}
			case "session.lastPrompts": {
				// 一页会话的最后一条用户消息（会话表格 prompt 列）：一条 SQL
				// 批量取回，替代逐行 session.search 扫尾。
				return this.#services.get<ViewStoreService>("views").lastUserMessages(params ?? {});
			}
			case "connectors.list": {
				// M4 P1: composer 连接器选择浮层数据面（服务器清单 + 真实
				// 健康态 + 本会话选择态）。实现归 ConnectorService。
				return this.#services.get<ConnectorService>("connectors").list(params ?? {});
			}
			case "connectors.setSelected": {
				// M4 P1: 写会话级连接器白名单并即时生效（安全边界在
				// SessionTools，daemon 权威）。实现归 ConnectorService。
				return this.#services.get<ConnectorService>("connectors").setSelected(params ?? {});
			}
			case "connectors.setBotOff": {
				// Per-bot connector opt-out (DS Bot offFor parity): persists on
				// the connector state and re-derives the bot's live selection.
				return this.#services.get<ConnectorService>("connectors").setBotOff(params ?? {});
			}
			case "connectors.importAppDrafts": {
				// Grok-style imported apps → disabled pending-review drafts.
				return this.#services.get<ConnectorService>("connectors").importAppDrafts(params ?? {});
			}
			case "connectors.resources": {
				return this.#services.get<ConnectorService>("connectors").resources(params ?? {});
			}
			case "connectors.complete": {
				return this.#services.get<ConnectorService>("connectors").complete(params ?? {});
			}
			case "mcp.servers.list": {
				// 用户级 mcp.json 清单（集成页安装态）；摘要不含 token。
				return this.#services.get<McpServersService>("mcpServers").list();
			}
			case "mcp.servers.add": {
				// 集成页安装：写用户级 mcp.json，保留既有条目。
				const result = await this.#services.get<McpServersService>("mcpServers").add(params ?? {});
				this.#services.get<EventService>("events").broadcast({ type: "mcp.servers.changed" });
				return result;
			}
			case "mcp.servers.remove": {
				const result = await this.#services.get<McpServersService>("mcpServers").remove(params ?? {});
				this.#services.get<EventService>("events").broadcast({ type: "mcp.servers.changed" });
				return result;
			}
			case "mcp.servers.probe": {
				// 安装前/安装后试连：表单字段直接连，只给 name 则解析已安装配置
				// 并经 live manager 注入凭据；两种都只做一次真实握手后释放，
				// 不把服务器挂进任何会话。
				return this.#services.get<McpServersService>("mcpServers").probe(params ?? {});
			}
			case "mcp.apps.list": {
				return this.#services.get<McpAppsService>("mcpApps").list(params ?? {});
			}
			case "mcp.apps.readResource": {
				return this.#services.get<McpAppsService>("mcpApps").readResource(params ?? {});
			}
			case "mcp.apps.callTool": {
				return this.#services.get<McpAppsService>("mcpApps").callTool(params ?? {});
			}
			case "mcp.apps.updateModelContext": {
				return this.#services.get<McpAppsService>("mcpApps").updateModelContext(params ?? {});
			}
			case "mcp.apps.getModelContext": {
				return this.#services.get<McpAppsService>("mcpApps").getModelContext(params ?? {});
			}
			case "mcp.apps.clearModelContext": {
				return this.#services.get<McpAppsService>("mcpApps").clearModelContext(params ?? {});
			}
			case "mcp.oauth.start": {
				// 浏览器授权登录：返回 {flowId, authorizationUrl}，登录在后台完成。
				// 实现归 McpOAuthService；授权 URL 只回给本连接，不入日志/广播。
				return this.#services.get<McpOAuthService>("mcpOAuth").startFlow(params ?? {});
			}
			case "mcp.oauth.status": {
				return this.#services.get<McpOAuthService>("mcpOAuth").status(params ?? {});
			}
			case "mcp.oauth.cancel": {
				return this.#services.get<McpOAuthService>("mcpOAuth").cancel(params ?? {});
			}
			case "mcp.oauth.callback": {
				return this.#services.get<McpOAuthService>("mcpOAuth").callback(params ?? {});
			}
			case "mcp.oauth.device.start": {
				// 设备码授权(RFC 8628)：无 client secret、无回调地址，用于没有
				// 注册端点的厂商(GitHub)。routes 表与 switch 双登记缺一不可。
				return this.#services.get<McpOAuthService>("mcpOAuth").deviceStart(params ?? {});
			}
			case "mcp.oauth.device.poll": {
				return this.#services.get<McpOAuthService>("mcpOAuth").devicePoll(params ?? {});
			}
			case "mcp.oauth.device.cancel": {
				return this.#services.get<McpOAuthService>("mcpOAuth").deviceCancel(params ?? {});
			}
			case "connectors.catalog.list": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").list(params ?? {});
			}
			case "connectors.catalog.detail": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").detail(params ?? {});
			}
			case "connectors.catalog.refresh": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").refresh();
			}
			case "connectors.connect": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").connect(params ?? {});
			}
			case "connectors.disconnect": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").disconnect(params ?? {});
			}
			case "connectors.setEnabled": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").setEnabled(params ?? {});
			}
			case "connectors.setReadOnly": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").setReadOnly(params ?? {});
			}
			case "connectors.token.save": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").saveToken(params ?? {});
			}
			case "connectors.cli.status": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").cliStatus(params ?? {});
			}
			case "connectors.cli.cancel": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").cliCancel(params ?? {});
			}
			case "connectors.cliAccount.prepare": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").cliAccountPrepare(params ?? {});
			}
			case "connectors.cliAccount.link": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").cliAccountLink(params ?? {});
			}
			case "connectors.cliAccount.signIn": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").cliAccountSignIn(params ?? {});
			}
			case "connectors.cliAccount.signOut": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").cliAccountSignOut(params ?? {});
			}
			case "connectors.cliAccount.check": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").cliAccountCheck(params ?? {});
			}
			case "connectors.import.scan": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").importScan(params ?? {});
			}
			case "connectors.import.apply": {
				return this.#services.get<ConnectorCatalogService>("connectorCatalog").importApply(params ?? {});
			}
			case "credentials.list": {
				// M4 P1: 连接器配置的凭据引用清单（只有 meta，无密钥）。
				// 实现归 CredentialService；resolve 不在 wire 上。
				return this.#services.get<CredentialService>("credentials").list();
			}
			case "credentials.set": {
				// M4 P1: 写入一条凭据（密钥只进本地 store，不进 wire/日志）。
				return this.#services.get<CredentialService>("credentials").set(params ?? {});
			}
			case "credentials.delete": {
				return this.#services.get<CredentialService>("credentials").delete(params ?? {});
			}
			case "tray.state": {
				// Menu-bar tray snapshot: the
				// session list plus live activity, pending approvals (inline
				// Allow/Deny in the tray menu) and usage — one round-trip
				// per 5s poll, so the tray never fans out RPCs.
				const cronIds = this.#services.get<ScheduleService>("schedule").sessionIds();
				const known = await this.#host.knownSessions();
				// Auxiliary sessions remain inspectable through session.list, but
				// ambient surfaces show only user-facing main conversations.
				const mainSessionIds = new Set(known.filter(r => !r.subagent && !r.advisor).map(r => r.sessionId));
				const trayUntitledIds = known
					.filter(
						r => mainSessionIds.has(r.sessionId) && !r.title && this.#host.get(r.sessionId)?.autoTitle !== false,
					)
					.map(r => r.sessionId);
				const trayFirstPrompts = this.#services.get<ViewStoreService>("views").firstUserMessages(trayUntitledIds);
				const sessions = known
					.filter(r => mainSessionIds.has(r.sessionId))
					.map(r => ({
						id: r.sessionId,
						parentId: r.parentId,
						kind: sessionKindOf(r),
						owner: sessionOwnerOf(r, r.cwd),
						timestamp: new Date(r.createdAt).toISOString(),
						// Last activity, for the tray's recency meta — `timestamp`
						// stays the creation time the snapshot always carried.
						updatedAt: new Date(r.updatedAt).toISOString(),
						model: r.model ?? undefined,
						messageCount: r.messageCount,
						cwd: r.cwd || undefined,
						paused: this.#host.get(r.sessionId)?.pauseGate.paused ?? false,
						source: cronIds.has(r.sessionId) ? "cron" : undefined,
						title:
							r.title ??
							(this.#host.get(r.sessionId)?.autoTitle !== false ? trayFirstPrompts[r.sessionId] : undefined),
					}));
				const approvals: Array<{
					id: string;
					sessionId: string;
					tool: string;
					prompt: string;
					sessionTitle: string | null;
				}> = [];
				let activeCount = 0;
				// Live sets for the recent-Bots projection below: presence is
				// derived once per live session (the same derivation
				// session.list serves), so waiting/working mean the same
				// thing in the tray as everywhere else.
				const waitingSessionIds = new Set<string>();
				const workingSessionIds = new Set<string>();
				const knownById = new Map(known.map(r => [r.sessionId, r]));
				for (const id of this.#host.sessions()) {
					const live = this.#host.get(id);
					if (!live) continue;
					const presence = this.#services.get<SessionPresenceService>("sessionPresence").derive(live, {
						sessionId: id,
						updatedAt: new Date(knownById.get(id)?.updatedAt ?? Date.now()).toISOString(),
						status: knownById.get(id)?.status,
					});
					if (presence.pendingApprovals > 0 || presence.pendingQuestions > 0) waitingSessionIds.add(id);
					if (presence.working) workingSessionIds.add(id);
					if (mainSessionIds.has(id) && live.agentSession.isStreaming) activeCount += 1;
					const title = live.agentSession.sessionManager.getSessionName() ?? null;
					for (const [requestId, record] of live.approvals.pending) {
						approvals.push({
							id: requestId,
							sessionId: id,
							tool: record.tool,
							prompt: record.prompt,
							sessionTitle: title,
						});
					}
				}
				let usage: {
					totalTokens: number;
					totalCost: number;
					topModels: { name: string; cost: number }[];
					reports?: UsageReport[];
					plans?: { provider: string; label: string }[];
					accounts?: {
						provider: string;
						plan?: string;
						windows: {
							label: string;
							windowLabel?: string;
							accounts: { label: string; used: number; limit?: number; fraction: number; resetsIn?: number }[];
						}[];
					}[];
				} | null = null;
				try {
					const { getDashboardStats } = await import("@musepi/musepi-stats");
					const stats = await getDashboardStats(null);
					const o = stats.overall;
					usage = {
						totalTokens:
							(o.totalInputTokens ?? 0) +
							(o.totalOutputTokens ?? 0) +
							(o.totalCacheReadTokens ?? 0) +
							(o.totalCacheWriteTokens ?? 0),
						totalCost: o.totalCost ?? 0,
						topModels: (stats.byModel ?? []).slice(0, 3).map(m => ({ name: m.model, cost: m.totalCost })),
					};
				} catch {
					// stats unavailable (no session files yet) — still surface subscription quotas below
				}
				// Unified subscription quota pool (builtin OAuth + local CLI):
				// reuse UsageService.reports() with a TTL cache so the 5s tray
				// poll works without an active session and matches the client's
				// aggregated subscription panel.
				try {
					const reports = await this.#getTrayUsageReports();
					if (reports.length > 0) {
						usage ??= { totalTokens: 0, totalCost: 0, topModels: [] };
						usage.reports = reports;
						const plans = reports
							.filter(r => typeof r.metadata?.planType === "string" && r.metadata.planType.trim())
							.map(r => ({
								provider:
									typeof r.metadata?.engineName === "string" && r.metadata.engineName.trim()
										? r.metadata.engineName.trim()
										: r.provider,
								label: String(r.metadata!.planType),
							}));
						if (plans.length > 0) usage.plans = plans;
						const accounts = reports.map((r, ri) => {
							const windows = new Map<
								string,
								{
									label: string;
									windowLabel?: string;
									accounts: Map<
										string,
										{ label: string; used: number; limit?: number; fraction: number; resetsIn?: number }
									>;
								}
							>();
							const accountLabel =
								typeof r.metadata?.profileName === "string" && r.metadata.profileName.trim()
									? r.metadata.profileName.trim()
									: typeof r.metadata?.email === "string" && r.metadata.email.trim()
										? r.metadata.email.trim()
										: typeof r.metadata?.accountLabel === "string" && r.metadata.accountLabel.trim()
											? r.metadata.accountLabel.trim()
											: undefined;
							for (const limit of r.limits ?? []) {
								const windowId = limit.window?.id ?? limit.scope?.windowId ?? "default";
								const windowLabel = limit.window?.label ?? windowId;
								const key = `${limit.label}|${windowId}`;
								const win = windows.get(key) ?? { label: limit.label, windowLabel, accounts: new Map() };
								const acctId = limit.scope?.accountId ?? `acct-${ri}`;
								const acct = win.accounts.get(acctId) ?? {
									label:
										accountLabel ??
										(typeof acctId === "string" && acctId.startsWith("acct-") ? `account ${ri + 1}` : acctId),
									used: 0,
									fraction: 0,
								};
								const fraction = resolveUsedFraction(limit) ?? 0;
								if (fraction >= acct.fraction) {
									acct.fraction = fraction;
									acct.used = limit.amount?.used ?? acct.used;
									acct.limit = limit.amount?.limit ?? acct.limit;
									if (limit.window?.resetsAt !== undefined && limit.window.resetsAt > Date.now()) {
										acct.resetsIn = limit.window.resetsAt - Date.now();
									}
								}
								win.accounts.set(acctId, acct);
								windows.set(key, win);
							}
							return {
								provider:
									typeof r.metadata?.engineName === "string" && r.metadata.engineName.trim()
										? r.metadata.engineName.trim()
										: r.provider,
								...(typeof r.metadata?.planType === "string" ? { plan: String(r.metadata.planType) } : {}),
								windows: [...windows.values()].map(w => ({
									label: w.label,
									...(w.windowLabel ? { windowLabel: w.windowLabel } : {}),
									accounts: [...w.accounts.values()].slice(0, 4),
								})),
							};
						});
						if (accounts.some(a => a.windows.some(w => w.accounts.length > 0))) usage.accounts = accounts;
					}
				} catch {
					// subscription reports unavailable — leave stats-only or null usage
				}
				// Recent Bots (DS tray parity): waiting/working/unread first,
				// then most-recently-active — the projection owns ordering
				// and state words (see tray-bots.ts). Best-effort like usage:
				// a roster read failure must not blank the whole snapshot.
				let bots: ReturnType<typeof projectTrayBots> = [];
				try {
					const readState = this.#services.get<SessionReadStateService>("sessionReadState");
					const sessionFacts = known.map(r => {
						const owner = sessionOwnerOf(r, r.cwd);
						return {
							sessionId: r.sessionId,
							ownerId: sessionKindOf(r) === "bot" && owner.kind === "bot" ? owner.id : null,
							updatedAt: r.updatedAt,
						};
					});
					const unreadSessionIds = new Set(
						sessionFacts
							.filter(f => f.ownerId !== null && readState.stateOf(f.sessionId).unread)
							.map(f => f.sessionId),
					);
					const botService = this.#services.get<BotService>("bots");
					bots = projectTrayBots({
						identities: botService.list(),
						sessions: sessionFacts,
						waitingSessionIds,
						workingSessionIds,
						unreadSessionIds,
					});
					for (const row of bots) {
						if (row.avatar === "photo" || row.avatar?.startsWith("photo:")) {
							const dataUrl = botService.avatarRead({ id: row.id }).dataUrl;
							if (dataUrl) row.photoSrc = dataUrl;
						}
					}
				} catch {
					// roster unavailable (identity-only host, agent dir unreadable)
				}
				return { sessions, activeCount, approvals, usage, bots };
			}
			case "browser.endpoint": {
				// 实现归 BrowserService（共享 Chromium 面板 RPC 语义不变）。
				return this.#services.get<BrowserService>("browser").endpoint();
			}
			case "browser.tabs": {
				return this.#services.get<BrowserService>("browser").tabs();
			}
			case "browser.screenshot": {
				return this.#services.get<BrowserService>("browser").screenshot((params ?? {}) as { targetId: string });
			}
			case "browser.extensions": {
				return this.#services.get<BrowserService>("browser").extensions();
			}
			case "browser.relayInstall": {
				return this.#services.get<BrowserService>("browser").relayInstall();
			}
			case "browser.relayStatus": {
				return this.#services.get<BrowserService>("browser").relayStatus();
			}
			case "browser.relayUninstall": {
				return this.#services.get<BrowserService>("browser").relayUninstall();
			}
			case "browser.managedBridge": {
				// Desktop GUI reports the managed browser's live CDP bridge
				// (actual bound port); the agent's browser tool takes it over
				// unless the user configured browser.gui explicitly.
				return this.#services
					.get<BrowserService>("browser")
					.managedBridge((params ?? {}) as { url?: string | null }, conn.id);
			}
			case "browser.importChrome": {
				return this.#services.get<BrowserService>("browser").importChrome();
			}
			case "browser.clearCache": {
				return this.#services.get<BrowserService>("browser").clearCache();
			}
			case "browser.clearAll": {
				return this.#services.get<BrowserService>("browser").clearAll();
			}
			case "session.tree": {
				// Cross-session tree（实现归 SessionService，P2 首个 cordis 化
				//  L2 服务，ADR 0001；deps 注入宿主/schedule/views）。
				return this.#services.get<SessionService>("session-tree").tree();
			}
			case "session.search": {
				// Cross-session message search（实现归 ViewStoreService，
				// 分组语义不变：matches 全量 + 按会话计数）。
				//
				// 存储只覆盖本守护进程建过或恢复过的会话；CLI / 其他 profile 写
				// 的 transcript 在盘上、session.list 看得见（合并了 SDK 扫描）、
				// session.search 搜不到。回答不足就补几个再搜一次（上限 3 个，
				// 按键路径不能变成目录扫描）。候选来自列表面本身，服务不扫盘。
				return this.#services
					.get<ViewStoreService>("views")
					.searchRepairing(params ?? {}, async () => (await this.#host.knownSessions()).map(row => row.sessionId));
			}
			case "session.searchSeed": {
				// Seed ONE session the search could not cover because this daemon
				// never adopted it (CLI-created or another profile's transcript).
				// The store only holds sessions that were created or resumed here,
				// so those transcripts were on disk, listed by session.list, and
				// unreachable by session.search. The caller passes the ids it
				// expected matches in; answered true means "re-run your search".
				// Bounded to one session per call on purpose — this runs on a
				// keystroke path, so it must not become a directory scan.
				const p = (params ?? {}) as { sessionId?: unknown };
				if (typeof p.sessionId !== "string" || !p.sessionId) throw new Error("sessionId required");
				return this.#services.get<ViewStoreService>("views").materializeSession(p);
			}
			case "session.subscribe": {
				const p = (params ?? {}) as { sessionId: string };
				await this.#host.subscribe(p.sessionId, conn);
				// Hydrate stream-only visuals and active interaction cards on
				// (re)subscribe so a client switching or reconnecting immediately
				// sees running tools, subagent progress, pending approvals/asks/
				// handoffs, compaction state, and round durations.
				const live = this.#host.get(p.sessionId);
				const baseSnapshot = (await this.#host.snapshot(p.sessionId, { tailEntries: TAIL_ENTRIES })) as Record<
					string,
					unknown
				>;
				const approvals = live?.approvals;
				return {
					stream: conn.id,
					initial: {
						...baseSnapshot,
						...(live
							? {
									activeTools: [...(live.activeToolCalls?.values() ?? [])],
									agentsProgress: [...(live.subagentProgress?.values() ?? [])],
									pendingApprovals: [...(approvals?.pending?.values() ?? [])].map(approvalRequestPayload),
									pendingAsks: [...(approvals?.pendingAsks?.values() ?? [])].map(askRequestPayload),
									pendingHandoffs: [
										...[...(approvals?.pendingComputerHandoffs?.values() ?? [])].map(record => ({
											kind: "computer" as const,
											...computerHandoffRequestPayload(record),
										})),
										...[...(approvals?.pendingBrowserHandoffs?.values() ?? [])].map(record => ({
											kind: "browser" as const,
											...browserHandoffRequestPayload(record),
										})),
									],
									compacting: live.agentSession?.isCompacting === true,
									roundDurations: Array.isArray(baseSnapshot.roundDurations)
										? baseSnapshot.roundDurations
										: [],
								}
							: {}),
					},
				};
			}
			case "session.getSystemPrompt": {
				// Modes v1 E2E/诊断:读会话当前 systemPrompt(composer 注入后)。只读,不激活。
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				return { systemPrompt: live.agentSession.systemPrompt };
			}
			case "session.snapshot": {
				// Read-only snapshot of any session WITHOUT subscribing or
				// activating it — used by secondary surfaces (pet panel content
				// preview) that need one shot of entries but must not attach the
				// connection's live stream to an extra session (that would bleed
				// its events into the GUI's single-store routing).
				const p = (params ?? {}) as { sessionId: string };
				if (!p.sessionId) throw new Error("sessionId required");
				return this.#host.snapshot(p.sessionId, { tailEntries: TAIL_ENTRIES });
			}
			case "index.status": {
				// Workspace file-index state (settings → 索引库 → 代码库).
				return this.#host.ensureFileIndex().status();
			}
			case "index.setEnabled": {
				const p = (params ?? {}) as { enabled?: boolean };
				this.#host.ensureFileIndex().setEnabled(p.enabled ?? false);
				return this.#host.ensureFileIndex().status();
			}
			case "index.scan": {
				// Fire-and-forget background scan of the workspace dir
				// (cwd fallback: this daemon's launch directory). The
				// An unloaded file-tools/index component stops the scan. The
				// separate index setting governs queries against existing FTS data.
				const p = (params ?? {}) as { cwd?: string };
				const index = this.#host.ensureFileIndex();
				const dir = p.cwd ? path.resolve(p.cwd) : this.#host.cwd();
				if (isFileIndexBackendEnabled()) {
					// Don't await — the GUI polls index.status for progress.
					void index.scan(dir).catch(err => console.error("[file-index] scan failed:", err));
				}
				return index.status();
			}
			case "index.search": {
				// 工作区文件内容索引查询归 FileService（索引导线宿主懒创建）。
				return this.#services
					.get<FileService>("files")
					.searchIndex((params ?? {}) as { query?: string; limit?: number });
			}
			case "stats.sync": {
				// Usage-stats sync (CLI `musepi stats` parity): incrementally
				// scan every session file (mtime/offset skip) into the shared
				// SQLite stats db. GUI settings → 数据与统计 → 使用统计.
				const { syncAllSessions } = await import("@musepi/musepi-stats");
				return await syncAllSessions();
			}
			case "stats.dashboard": {
				// Aggregated usage dashboard (model/folder/time-series/cost).
				const { getDashboardStats } = await import("@musepi/musepi-stats");
				const { range } = (params ?? {}) as { range?: string };
				return await getDashboardStats(typeof range === "string" && range ? range : null);
			}
			case "stats.tools": {
				// Tool-usage dashboard (calls per tool, by model).
				const { getToolDashboardStats } = await import("@musepi/musepi-stats");
				return await getToolDashboardStats();
			}
			case "session.pauseStatus": {
				// Return the selected session's freeze state (TUI `/pause`
				// parity, but per-session: each daemon session owns an
				// AgentPauseGate, so pausing one session never freezes the
				// others). Live transitions ride the session stream as
				// `pause-state` envelopes once subscribed.
				const p = (params ?? {}) as { sessionId?: string };
				if (!p.sessionId) throw new Error("sessionId required");
				// Pure read: answer from the persisted sidecar when the session
				// is not live — reading pause state must not activate it (the
				// GUI fires this on every open).
				const live = this.#host.get(p.sessionId);
				if (live) return { paused: live.pauseGate.paused, pausedAt: live.pauseGate.pausedAt ?? null };
				return readPauseSidecar(p.sessionId, JOURNAL_DIR);
			}
			case "session.pause": {
				const p = (params ?? {}) as { sessionId?: string };
				if (!p.sessionId) throw new Error("sessionId required");
				const live = this.#host.get(p.sessionId) ?? (await this.#host.activate(p.sessionId));
				const engaged = live.pauseGate.pause();
				return { engaged, paused: live.pauseGate.paused, pausedAt: live.pauseGate.pausedAt ?? null };
			}
			case "session.pauseRelease": {
				const p = (params ?? {}) as { sessionId?: string };
				if (!p.sessionId) throw new Error("sessionId required");
				const live = this.#host.get(p.sessionId) ?? (await this.#host.activate(p.sessionId));
				const duration = live.pauseGate.resume();
				return { duration: duration ?? null, paused: live.pauseGate.paused };
			}
			case "session.pendingToolCalls": {
				// TUI resume parity for the GUI: name the tool calls a branch ended
				// with unanswered (process killed, daemon crash). Read-only — a
				// snapshot read never activates or subscribes to the session. The
				// client suppresses this while its own view is working: a call
				// without a result is then in flight, not abandoned.
				const p = (params ?? {}) as { sessionId?: string };
				if (!p.sessionId) throw new Error("sessionId required");
				const snap = await this.#host.snapshot(p.sessionId);
				// The snapshot is the persisted JSON of the same entries (its rendered
				// subset types the compaction method as a plain string), so the
				// scanner reads the real shape behind the boundary cast.
				const calls = collectPendingToolCalls(snap.entries as unknown as AgentSessionEntries).map(call => {
					const args = call.args;
					const summary =
						args && typeof args === "object"
							? typeof (args as { command?: unknown }).command === "string"
								? { kind: "command" as const, value: (args as { command: string }).command }
								: typeof (args as { path?: unknown }).path === "string"
									? { kind: "path" as const, value: (args as { path: string }).path }
									: null
							: null;
					return {
						toolName: call.toolName,
						toolCallId: call.toolCallId ?? null,
						summary,
					};
				});
				// The daemon's live truth, so a client that lost its connection can
				// settle a run flag the crash never ended.
				const state = snap.state as { isStreaming?: boolean } | undefined;
				return { calls, working: state?.isStreaming === true };
			}
			case "daemon.pauseStatus": {
				// Process-global freeze (TUI /pause parity) across every session
				// in the daemon: engages agentPauseGate, which every agent loop
				// consults BEFORE its own per-session gate, so a global pause
				// freezes main/subagent/advisor loops of ALL sessions while
				// leaving each session's own pause state untouched. Subscribes
				// the connection to global-pause-state broadcasts.
				this.#pauseConns.add(conn);
				return { paused: agentPauseGate.paused, pausedAt: agentPauseGate.pausedAt ?? null };
			}
			case "daemon.pause": {
				const engaged = agentPauseGate.pause();
				return { engaged, paused: agentPauseGate.paused, pausedAt: agentPauseGate.pausedAt ?? null };
			}
			case "daemon.pauseRelease": {
				const duration = agentPauseGate.resume();
				return { duration: duration ?? null, paused: agentPauseGate.paused };
			}
			case "plugins.list": {
				// 实现归 ExtensionService（扩展/插件控制面语义不变）。
				return this.#services.get<ExtensionService>("extensions").listPlugins();
			}
			case "plugins.packages": {
				return this.#services.get<ExtensionService>("extensions").pluginPackages();
			}
			case "plugins.setEnabled": {
				return this.#services.get<ExtensionService>("extensions").setPluginEnabled(params ?? {});
			}
			case "bundles.composition": {
				// profile 组合读面：这个 profile 叠了哪些 bundle、组合出哪些行、
				// 每行的插件在这台机器上能不能用；已安装/缺失的 bundle 一并下发。
				// bundle 选择走 bundles.setEnabled，行覆盖走 bundles.rows.setEnabled。
				return this.#services.get<BundleService>("bundles").composition();
			}
			case "bundles.profile": {
				return this.#services.get<BundleService>("bundles").profile();
			}
			case "bundles.setEnabled": {
				return this.#services.get<BundleService>("bundles").setBundleEnabled(params ?? {});
			}
			case "bundles.entries": {
				// 组合能挂载的扩展入口文件路径：组合面回答「这个 profile 叠了什么」，
				// 这一路回答「因此哪些模块文件会被装载」。
				return this.#services.get<BundleService>("bundles").entries();
			}
			case "bundles.rows.setEnabled": {
				// 行的启停写入 profile 自己的 patch（一条 id 定向 override），
				// 然后重新组合并回报组合的真实状态——报组合而非报请求。
				return this.#services.get<BundleService>("bundles").setRowEnabled(params ?? {});
			}
			case "plugins.install": {
				// 插件安装走 PluginInstallService 的状态机：install 立即返回 installId，
				// 进度/输出经 plugins.install.state / plugins.install.output 事件推送。
				return this.#services
					.get<PluginInstallService>("pluginInstall")
					.install((params ?? {}) as { spec: string });
			}
			case "plugins.install.status": {
				return this.#services.get<PluginInstallService>("pluginInstall").installStatus();
			}
			case "plugins.install.cancel": {
				return this.#services
					.get<PluginInstallService>("pluginInstall")
					.cancelInstall((params ?? {}) as { installId: string });
			}
			case "plugins.install.output": {
				return this.#services
					.get<PluginInstallService>("pluginInstall")
					.installOutput((params ?? {}) as { installId: string });
			}
			case "plugins.uninstall": {
				return this.#services.get<PluginInstallService>("pluginInstall").uninstall(
					(params ?? {}) as {
						name: string;
						marketplace?: string;
						scope?: "user" | "project";
						management?: "package" | "bundle";
					},
				);
			}
			case "plugins.checkUpdates": {
				return this.#services.get<PluginInstallService>("pluginInstall").checkUpdates();
			}
			case "plugins.upgrade": {
				return this.#services
					.get<PluginInstallService>("pluginInstall")
					.upgrade((params ?? {}) as { name: string; targetVersion?: string });
			}
			case "marketplace.list": {
				// 实现归 MarketplaceService（marketplace/skills 面语义不变）。
				return this.#services.get<MarketplaceService>("marketplace").list();
			}
			case "marketplace.detail": {
				return this.#services.get<MarketplaceService>("marketplace").detail(params ?? {});
			}
			case "marketplace.install": {
				return this.#services.get<MarketplaceService>("marketplace").install(params ?? {});
			}
			case "marketplace.remove": {
				return this.#services.get<MarketplaceService>("marketplace").remove(params ?? {});
			}
			case "marketplace.updates": {
				return this.#services.get<MarketplaceService>("marketplace").updates();
			}
			case "marketplace.upgrade": {
				return this.#services.get<MarketplaceService>("marketplace").upgrade(params ?? {});
			}
			case "marketplace.sources.list": {
				return this.#services.get<MarketplaceService>("marketplace").listSources();
			}
			case "marketplace.sources.add": {
				return this.#services.get<MarketplaceService>("marketplace").addSource(params ?? {});
			}
			case "marketplace.sources.remove": {
				return this.#services.get<MarketplaceService>("marketplace").removeSource(params ?? {});
			}
			case "marketplace.sources.refresh": {
				return this.#services.get<MarketplaceService>("marketplace").refreshSources(params ?? {});
			}
			case "marketplace.topic": {
				// 按 `musepi-plugin` topic 发现仓库（未审阅，单独于精选目录）。
				return this.#services.get<MarketplaceService>("marketplace").topicPlugins(params ?? {});
			}
			case "skills.list": {
				return this.#services.get<MarketplaceService>("marketplace").listSkills();
			}
			case "skills.delete": {
				const result = await this.#services.get<MarketplaceService>("marketplace").deleteSkill(params ?? {});
				this.#refreshLiveSkillCatalogs();
				return result;
			}
			case "skills.install": {
				const result = await this.#services.get<MarketplaceService>("marketplace").installSkill(params ?? {});
				this.#refreshLiveSkillCatalogs();
				return result;
			}
			case "skills.read": {
				return this.#services.get<MarketplaceService>("marketplace").readSkill(params ?? {});
			}
			case "skills.setIgnored": {
				return this.#services.get<MarketplaceService>("marketplace").setSkillsIgnored(params ?? {});
			}
			case "skills.marketplace.query": {
				return this.#services.get<MarketplaceService>("marketplace").querySkillMarket(params ?? {});
			}
			case "skills.marketplace.categories": {
				return this.#services.get<MarketplaceService>("marketplace").skillCategories();
			}
			case "skills.marketplace.featured": {
				return this.#services.get<MarketplaceService>("marketplace").featuredSkills(params ?? {});
			}
			case "skills.marketplace.detail": {
				return this.#services.get<MarketplaceService>("marketplace").skillDetail(params ?? {});
			}
			case "skills.marketplace.install": {
				return this.#services.get<MarketplaceService>("marketplace").installMarketSkill(params ?? {});
			}
			case "skills.marketplace.preview": {
				return this.#services.get<MarketplaceService>("marketplace").previewMarketSkill(params ?? {});
			}
			case "skills.marketplace.updates": {
				return this.#services.get<MarketplaceService>("marketplace").checkSkillUpdates();
			}
			case "skills.marketplace.status": {
				return this.#services.get<MarketplaceService>("marketplace").installStatus();
			}
			case "skills.marketplace.cancel": {
				return this.#services.get<MarketplaceService>("marketplace").cancelMarketInstall(params ?? {});
			}
			case "skills.marketplace.approve": {
				return this.#services.get<MarketplaceService>("marketplace").approveMarketInstall(params ?? {});
			}
			case "context.list": {
				// Context files (AGENTS.md / CLAUDE.md …) for the extensions
				// center (skills + context unified view). Paths + level only —
				// content is served lazily via fs.read when a detail opens.
				const { discoverContextFiles } = await import("../sdk");
				const files = await discoverContextFiles(this.#host.cwd());
				const cwd = this.#host.cwd();
				return {
					contexts: files.map(f => ({
						path: f.path,
						name: path.basename(f.path),
						rel: f.path.startsWith(cwd) ? path.relative(cwd, f.path) : f.path,
						level: (f as { level?: string }).level ?? "project",
						depth: f.depth,
					})),
				};
			}
			case "extensions.list": {
				// 实现归 ExtensionService（扩展/插件控制面语义不变）。
				// 轻量轮询参数必须透传：`components:false` 省掉编译产物，
				// 否则每 10s 一次的轮询会推几十 MB。
				return this.#services.get<ExtensionService>("extensions").list(params);
			}
			case "extensions.summary": {
				return this.#services.get<ProjectConfigService>("projectConfig").summary(params);
			}
			case "projectConfig.get": {
				return this.#services.get<ProjectConfigService>("projectConfig").get(params);
			}
			case "projectConfig.extensions": {
				return this.#services.get<ProjectConfigService>("projectConfig").extensions(params);
			}
			case "projectConfig.tokenBudget": {
				return this.#services.get<ProjectConfigService>("projectConfig").tokenBudget(params);
			}
			case "projectConfig.setExtensionOverride": {
				return this.#services.get<ProjectConfigService>("projectConfig").setExtensionOverride(params);
			}
			case "projectConfig.clearExtensionOverride": {
				return this.#services.get<ProjectConfigService>("projectConfig").clearExtensionOverride(params);
			}
			case "projectConfig.setTokenBudgets": {
				return this.#services.get<ProjectConfigService>("projectConfig").setTokenBudgets(params);
			}
			case "extensions.nav": {
				// 轻量导航元数据（左栏目的地 + keyed 槽位座位键）：只读模块清单与
				// 构建清单，不等全量扫描/编译；全量 extensions.list 仍负责对账。
				return this.#services.get<ExtensionService>("extensions").nav();
			}
			case "extensions.slots": {
				// A read-only snapshot of which slot seats exist, safe to hand a
				// remote peer: labels and placement only, never the compiled
				// module (`extensions.list` carries that and stays host-side).
				return this.#services.get<ExtensionService>("extensions").slotSnapshots();
			}
			case "extensions.raw": {
				return this.#services.get<ExtensionService>("extensions").raw(params ?? {});
			}
			case "extensions.setEnabled": {
				return this.#services.get<ExtensionService>("extensions").setEnabled(params ?? {});
			}
			case "extensions.remove": {
				// 删除用户自建扩展模块（受管 extensions/ 根内）：Host 重新校验
				// 可删事实后删目录并清启停残留，UI 的垃圾桶只在 removable 时出现。
				return this.#services.get<ExtensionService>("extensions").removeExtension(params ?? {});
			}
			case "extensions.setForceEnabled": {
				return this.#services.get<ExtensionService>("extensions").setForceEnabled(params ?? {});
			}
			case "events.subscribe": {
				// 委托 EventService（P1 服务抽取；原实现搬至
				// services/event-service.ts，行为不变）。全局（非会话）事件：
				// extensions.changed（HMR——扩展源/配置变更立即使缓存失效，
				// 渲染层即时刷新槽位/面板，不等下一轮询）。
				return this.#services.get<EventService>("events").subscribe(conn);
			}
			case "extensions.setProviderEnabled": {
				// 实现归 ExtensionService（扩展/插件控制面语义不变）。
				return this.#services.get<ExtensionService>("extensions").setProviderEnabled(params ?? {});
			}
			case "extensions.setConfig": {
				// 插件清单声明式配置写入（routes 表与 switch 双登记缺一不可，
				// 漏挂时 GUI 报「Unknown method」——反向门禁见 route-coverage）。
				return this.#services.get<ExtensionService>("extensions").setConfig(params ?? {});
			}
			case "extensions.setComponentEnabled": {
				// 插件「包含的组件」独立开关（组件黑名单真实禁用）。
				return this.#services.get<ExtensionService>("extensions").setComponentEnabled(params ?? {});
			}
			case "extensions.setVersionExemption": {
				// 兼容性精确版本豁免的知情授予/撤销（回退保护②）。
				return this.#services.get<ExtensionService>("extensions").setVersionExemption(params ?? {});
			}
			case "pluginConfig.form": {
				// 插件设置表单快照：revision 栅栏 + base/user 分层，回答
				// settingsScope 答不了的两个问题（写入是否输了竞争、值是否为用户所设）。
				return this.#services.get<ExtensionService>("extensions").configForm(params ?? {});
			}
			case "pluginConfig.mutate": {
				return this.#services.get<ExtensionService>("extensions").configFormMutate(params ?? {});
			}
			case "hooks.info": {
				return this.#services.get<ExtensionService>("extensions").hooksInfo(params ?? {});
			}
			case "hooks.ensureDir": {
				return this.#services.get<ExtensionService>("extensions").hooksEnsureDir(params ?? {});
			}
			case "hooks.read": {
				return this.#services.get<ExtensionService>("extensions").hooksRead(params ?? {});
			}
			case "hooks.create": {
				return this.#services.get<ExtensionService>("extensions").hooksCreate(params ?? {});
			}
			case "hooks.delete": {
				return this.#services.get<ExtensionService>("extensions").hooksDelete(params ?? {});
			}
			case "ext.call": {
				return this.#services.get<ExtensionService>("extensions").call(params ?? {});
			}
			case "setup.status": {
				// 上手就绪态聚合（欢迎页状态感知空态的数据源）：供应商/模式/扩展
				// 配置状态的只读汇总。纯读、零新增写路径；扩展数复用
				// #getExtensions 的 10s 缓存不触发扫描，模式数复用
				// ensureModeTemplates 既有幂等初始化。GUI 侧刷新走既有
				// providers/extensions/modes 广播事件重拉，无需新事件。
				const registry = await this.#host.ensureRegistry();
				const storage = registry?.authStorage;
				// Readiness answers "is anything usable", so an extension's own
				// pool counts: its providers work while AuthStorage stays empty.
				const oauthLoggedIn = registry
					? (await import("@musepi/pi-ai/oauth"))
							.getOAuthProviders()
							.some(
								info =>
									storage?.has(info.storeCredentialsAs ?? info.id) === true ||
									registry.hasRuntimeCredentials(info.id) ||
									registry.hasRuntimeCredentials(info.storeCredentialsAs ?? info.id),
							)
					: false;
				const apiConfigured = registry
					? (await import("@musepi/pi-catalog/models"))
							.getBundledProviders()
							.some(id => storage?.has(id) === true || registry.hasRuntimeCredentials(id))
					: false;
				// 自定义供应商（models.yml providers 块）与 models.listCustom 同源
				// 读取；文件缺失/损坏按 0 处理——就绪态不做诊断，只回答"有没有"。
				let customCount = 0;
				try {
					const raw = await Bun.file(ModelsConfigFile.path()).text();
					const parsed = YAML.parse(raw) as { providers?: Record<string, unknown> } | null;
					customCount = Object.keys(parsed?.providers ?? {}).length;
				} catch {
					// no models.yml yet
				}
				// Readiness itself answers from the same availability predicate
				// the model picker trusts, via the registry's existence check
				// (per provider, no catalog compose): it covers every
				// credential shape that makes a model usable (stored keys,
				// env-only keys, keyless local providers, extension pools
				// resolved through runtime discovery), while the hand-rolled
				// oauth/api/custom union above missed the last three and told
				// users with a working model that none was connected. The
				// detail fields stay as the diagnostic breakdown.
				const model: "ready" | "none" = registry?.hasAnyAvailableModel() ? "ready" : "none";
				const { listModeIds, ensureModeTemplates } = await import("../presets/resolve");
				const modesDir = this.#modesDir();
				ensureModeTemplates(modesDir);
				const modeCount = listModeIds(modesDir).length;
				const extensions = await this.#services.get<ExtensionService>("extensions").getExtensions();
				const active = extensions.filter(e => e.state === "active").length;
				const disabled = extensions.filter(e => e.state !== "active").length;
				return {
					model,
					providers: { oauthLoggedIn, apiConfigured, customCount },
					modes: { count: modeCount },
					extensions: { active, disabled },
				};
			}
			case "presets.list": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").list(params ?? {});
			}
			case "presets.getDefault": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").getDefault(params ?? {});
			}
			case "presets.setDefault": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").setDefault(params ?? {});
			}
			case "presets.get": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").get(params ?? {});
			}
			case "agentPresets.list": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").agentPresets(params ?? {});
			}
			case "agentPresets.read": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").agentPreset(params ?? {});
			}
			case "agentPresets.select": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").selectAgentPreset(params ?? {});
			}
			case "presets.save": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").save(params ?? {});
			}
			case "presets.delete": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").remove(params ?? {});
			}
			case "presets.validate": {
				// 实现归 PresetsService（presets.* / agentPresets.* 两面语义不变）。
				return this.#services.get<PresetsService>("presets").validate(params ?? {});
			}
			case "modes.list": {
				// Retired spelling of presets.list: kept so a client built before the rename
				// keeps working; nothing in-tree calls it.
				return this.#services.get<PresetsService>("presets").list(params ?? {});
			}
			case "modes.getDefault": {
				// Retired spelling of presets.getDefault: kept so a client built before the rename
				// keeps working; nothing in-tree calls it.
				return this.#services.get<PresetsService>("presets").getDefault(params ?? {});
			}
			case "modes.setDefault": {
				// Retired spelling of presets.setDefault: kept so a client built before the rename
				// keeps working; nothing in-tree calls it.
				return this.#services.get<PresetsService>("presets").setDefault(params ?? {});
			}
			case "modes.get": {
				// Retired spelling of presets.get: kept so a client built before the rename
				// keeps working; nothing in-tree calls it.
				return this.#services.get<PresetsService>("presets").get(params ?? {});
			}
			case "modes.save": {
				// Retired spelling of presets.save: kept so a client built before the rename
				// keeps working; nothing in-tree calls it.
				return this.#services.get<PresetsService>("presets").save(params ?? {});
			}
			case "modes.delete": {
				// Retired spelling of presets.delete: kept so a client built before the rename
				// keeps working; nothing in-tree calls it.
				return this.#services.get<PresetsService>("presets").remove(params ?? {});
			}
			case "modes.validate": {
				// Retired spelling of presets.validate: kept so a client built before the rename
				// keeps working; nothing in-tree calls it.
				return this.#services.get<PresetsService>("presets").validate(params ?? {});
			}
			case "library.list": {
				return this.#services.get<LibraryService>("library").list((params ?? {}) as LibraryListParams);
			}
			case "library.read": {
				return this.#services.get<LibraryService>("library").read((params ?? {}) as LibraryReadParams);
			}
			case "library.app.save": {
				return this.#services.get<LibraryService>("library").appSave((params ?? {}) as LibraryAppSaveParams);
			}
			case "library.app.update": {
				return this.#services.get<LibraryService>("library").appUpdate((params ?? {}) as LibraryAppUpdateParams);
			}
			case "library.app.setPinnedRev": {
				return this.#services.get<LibraryService>("library").appSetPinnedRev((params ?? {}) as LibraryAppPinParams);
			}
			case "library.app.rename": {
				return this.#services.get<LibraryService>("library").appRename((params ?? {}) as LibraryAppRenameParams);
			}
			case "library.app.remove": {
				return this.#services.get<LibraryService>("library").appRemove((params ?? {}) as { id?: unknown });
			}
			case "board.list": {
				// 实现归 BoardService（boards 存储语义不变）。
				return this.#services.get<BoardService>("boards").list();
			}
			case "board.save": {
				return this.#services.get<BoardService>("boards").save((params ?? {}) as { boards?: unknown });
			}
			case "board.resource.list": {
				// 一张卡工作区里的文件（卡目录内，一层）。
				return this.#services
					.get<BoardService>("boards")
					.resourceList((params ?? {}) as { boardId?: unknown; widgetId?: unknown });
			}
			case "board.resource.read": {
				return this.#services
					.get<BoardService>("boards")
					.resourceRead((params ?? {}) as { boardId?: unknown; widgetId?: unknown; path?: unknown });
			}
			case "cron.list": {
				// 实现归 ScheduleService（cron 状态机语义不变）。
				return this.#services.get<ScheduleService>("schedule").list();
			}
			case "cron.upsert": {
				return this.#services.get<ScheduleService>("schedule").upsert(params ?? {});
			}
			case "cron.runs": {
				return this.#services.get<ScheduleService>("schedule").runs(params ?? {});
			}
			case "cron.nextRuns": {
				return this.#services.get<ScheduleService>("schedule").nextRuns(params ?? {});
			}
			case "cron.delete": {
				return this.#services.get<ScheduleService>("schedule").deleteTask(params ?? {});
			}
			case "cron.toggle": {
				return this.#services.get<ScheduleService>("schedule").toggle(params ?? {});
			}
			case "cron.runNow": {
				return this.#services.get<ScheduleService>("schedule").runNow(params ?? {});
			}
			case "agenda.list": {
				return this.#services.get<AgendaService>("agenda").list();
			}
			case "agenda.upsert": {
				return this.#services.get<AgendaService>("agenda").upsert((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.toggle": {
				return this.#services.get<AgendaService>("agenda").toggle((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.delete": {
				return this.#services.get<AgendaService>("agenda").deleteItem((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.caldavDiscover": {
				return this.#services
					.get<AgendaService>("agenda")
					.caldavDiscover((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.feedAdd": {
				return this.#services.get<AgendaService>("agenda").feedAdd((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.feedSync": {
				return this.#services.get<AgendaService>("agenda").feedSync((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.feedDelete": {
				return this.#services.get<AgendaService>("agenda").feedDelete((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.eventUpsert": {
				return this.#services.get<AgendaService>("agenda").eventUpsert((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.eventDelete": {
				return this.#services.get<AgendaService>("agenda").eventDelete((params ?? {}) as Record<string, unknown>);
			}
			case "agenda.exportIcs": {
				return this.#services.get<AgendaService>("agenda").exportIcs();
			}
			case "widget.schema": {
				// 实现归 BoardService（agent 侧 widget schema parity 不变）。
				return this.#services.get<BoardService>("boards").schema();
			}
			case "widget.data": {
				// Daemon 侧数据源代理归 BoardService（fx-rates 软错误约定不变）。
				return this.#services.get<BoardService>("boards").data(params ?? {});
			}
			case "creation.templates.list": {
				// 实现归 CreationService（M3.2 创作面数据面,seam 声明见服务头）。
				return this.#services.get<CreationService>("creation").listTemplates();
			}
			case "design.systems.list": {
				// 设计体系注册表（M3 §3）：builtin + extension 合并视图，
				// session-less（预览 rail 数据源,seam 声明见服务头）。
				return this.#services.get<DesignSystemsService>("design-systems").listDesignSystems();
			}
			case "creation.templates.save": {
				return this.#services
					.get<CreationService>("creation")
					.saveTemplate((params ?? {}) as { id?: string; name?: string; tab?: string; metadata?: unknown });
			}
			case "creation.templates.delete": {
				return this.#services.get<CreationService>("creation").deleteTemplate((params ?? {}) as { id?: string });
			}
			case "creation.templates.bundled": {
				// 随 CLI 发布的内置设计模板清单（视觉形状参考，与 saved templates
				// 的参数快照不是同一种条目）——创建面的起点选择器数据源。
				return this.#services.get<CreationService>("creation").listBundledTemplates();
			}
			case "creation.templates.bundledExample": {
				return this.#services
					.get<CreationService>("creation")
					.readBundledTemplateExample((params ?? {}) as { id?: string });
			}
			case "creation.metadata.get": {
				return this.#services
					.get<CreationService>("creation")
					.getMetadata((params ?? {}) as { sessionId?: string; cwd?: string });
			}
			case "git.log": {
				return this.#services.get<GitService>("git").log(params ?? {});
			}

			case "git.diff": {
				return this.#services.get<GitService>("git").diff(params ?? {});
			}

			case "git.show": {
				return this.#services.get<GitService>("git").show(params ?? {});
			}

			case "git.changedFiles": {
				return this.#services.get<GitService>("git").changedFiles(params ?? {});
			}

			case "git.watch": {
				return this.#services
					.get<GitWatchService>("gitWatch")
					.watch((params ?? {}) as Record<string, unknown>, conn);
			}

			case "git.unwatch": {
				return this.#services
					.get<GitWatchService>("gitWatch")
					.unwatch((params ?? {}) as Record<string, unknown>, conn);
			}

			case "git.numstat": {
				return this.#services.get<GitService>("git").numstat(params ?? {});
			}

			case "git.discard": {
				return this.#services.get<GitService>("git").discard(params ?? {});
			}

			case "git.revert": {
				return this.#services.get<GitService>("git").revert(params ?? {});
			}

			case "changes.ops": {
				// Session events after a watermark, for a client that polls rather
				// than holding a subscription.
				//
				// The same contract `session.catchup` implements, including what
				// happens when the watermark predates a compaction. Reusing it is
				// the point: a checkpoint folded away records the client had not
				// seen, and replaying from a buffer that no longer holds them
				// would skip them silently.
				const p = (params ?? {}) as { sessionId?: unknown; afterSeq?: unknown };
				const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
				if (!sessionId) return { error: "sessionId required" };
				const afterSeq =
					typeof p.afterSeq === "number" && Number.isInteger(p.afterSeq) && p.afterSeq >= 0 ? p.afterSeq : 0;
				const live = this.#host.get(sessionId);
				if (!live) return { error: "session not found" };
				// The live journal, not a fresh one: a new instance would miss appends
				// whose writes are still queued in the live instance's chain.
				const journal = live.journal;
				const checkpoint = await this.#host.checkpointSeq(sessionId);
				const tailSeq = journal ? journal.tailSeq : afterSeq;
				const plan = catchupPlan(afterSeq, checkpoint, tailSeq);
				if (plan.resyncRequired) {
					// Said explicitly rather than served as a short list: a client
					// reading this as "nothing happened" would keep a stale view
					// forever without ever knowing it missed something.
					return { events: [], lastSeq: tailSeq, resyncRequired: true, compactedThrough: plan.compactedThrough };
				}
				const records = journal ? await journal.recordsAfter(afterSeq) : [];
				const continuity = catchupRecordsPlan(afterSeq, checkpoint, tailSeq, records);
				if (continuity.resyncRequired) {
					return {
						events: [],
						lastSeq: tailSeq,
						resyncRequired: true,
						compactedThrough: continuity.compactedThrough,
					};
				}
				const last = records[records.length - 1];
				return {
					events: records.map(record => record.event),
					lastSeq: last ? last.seq : afterSeq,
					resyncRequired: false,
				};
			}
			case "git.status": {
				return this.#services.get<GitService>("git").status(params ?? {});
			}

			case "git.context": {
				// Normalized session git scene for review surfaces: repository and
				// worktree identity, base branch + fork point, upstream divergence,
				// and changed files with line counts and kinds. Delegation only —
				// the computation lives in src/git/context.ts.
				return this.#services
					.get<GitContextService>("gitContext")
					.context((params ?? {}) as Record<string, unknown>);
			}
			case "git.stage": {
				return this.#services.get<GitService>("git").stage(params ?? {});
			}

			case "git.unstage": {
				return this.#services.get<GitService>("git").unstage(params ?? {});
			}

			case "git.commit": {
				return this.#services.get<GitService>("git").commit(params ?? {});
			}

			case "git.branches": {
				return this.#services.get<GitService>("git").branches(params ?? {});
			}

			case "git.identity": {
				return this.#services.get<GitService>("git").identity(params ?? {});
			}

			case "git.push": {
				return this.#services.get<GitService>("git").push(params ?? {});
			}

			case "git.fetch": {
				return this.#services.get<GitService>("git").fetch(params ?? {});
			}

			case "git.pull": {
				return this.#services.get<GitService>("git").pull(params ?? {});
			}

			case "git.stashList": {
				return this.#services.get<GitService>("git").stashList(params ?? {});
			}

			case "git.stashPush": {
				return this.#services.get<GitService>("git").stashPush(params ?? {});
			}

			case "git.stashPop": {
				return this.#services.get<GitService>("git").stashPop(params ?? {});
			}

			case "git.stashDrop": {
				return this.#services.get<GitService>("git").stashDrop(params ?? {});
			}

			case "git.checkout": {
				return this.#services.get<GitService>("git").checkout(params ?? {});
			}

			case "git.worktrees": {
				return this.#services.get<GitService>("git").worktrees(params ?? {});
			}

			case "worktree.create": {
				// Create (or reuse) an isolated git worktree for the caller's repo
				// and return its path. The client then re-roots the session there
				// with the existing `/move` slash command — that pairing is the
				// GUI's "move to new worktree" action. Layout follows the other
				// agent-managed worktrees (~/.musepi/wt, `worktree.base` aware).
				const p = (params ?? {}) as {
					cwd?: unknown;
					branch?: unknown;
					startPoint?: unknown;
					createBranch?: unknown;
				};
				const cwd = path.resolve(typeof p.cwd === "string" && p.cwd.length > 0 ? p.cwd : this.#host.cwd());
				try {
					return await createSessionWorktree({
						cwd,
						...(typeof p.branch === "string" && p.branch.trim() ? { branch: p.branch } : {}),
						...(typeof p.startPoint === "string" && p.startPoint.trim() ? { startPoint: p.startPoint } : {}),
						...(typeof p.createBranch === "boolean" ? { createBranch: p.createBranch } : {}),
					});
				} catch (err) {
					// Surfaced verbatim (not a git repo / branch exists / path
					// collision) — the dialog shows it as-is.
					return { error: err instanceof Error ? err.message : String(err) };
				}
			}
			case "remote.hosts": {
				// 实现归 RemoteService（SSH 远程主机面语义不变）。
				return this.#services.get<RemoteService>("remote").hosts();
			}
			case "remote.hostAdd": {
				// 实现归 RemoteService（SSH 远程主机面语义不变）。
				return this.#services.get<RemoteService>("remote").hostAdd(
					(params ?? {}) as {
						name?: unknown;
						host?: unknown;
						username?: unknown;
						port?: unknown;
						keyPath?: unknown;
					},
				);
			}
			case "remote.connect": {
				// 实现归 RemoteService（SSH 远程主机面语义不变）。
				return this.#services.get<RemoteService>("remote").connect((params ?? {}) as { name?: unknown });
			}
			case "remote.browse": {
				// 实现归 RemoteService（SSH 远程主机面语义不变）。
				return this.#services
					.get<RemoteService>("remote")
					.browse((params ?? {}) as { name?: unknown; path?: unknown });
			}
			case "remote.disconnect": {
				// 实现归 RemoteService（SSH 远程主机面语义不变）。
				return this.#services.get<RemoteService>("remote").disconnect((params ?? {}) as { name?: unknown });
			}
			case "github.prs": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prs(params ?? {});
			}
			case "github.repoInfo": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").repoInfo(params ?? {});
			}
			case "github.repoList": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").repoList(params ?? {});
			}
			case "github.runnerStatus": {
				return this.#services.get<GitHubService>("github").runnerStatus(params ?? {});
			}
			case "github.runnerSetup": {
				return this.#services.get<GitHubService>("github").runnerSetup(params ?? {});
			}
			case "github.prCheckoutWorktree": {
				return this.#services.get<GitHubService>("github").prCheckoutWorktree(params ?? {});
			}
			case "github.prChecks": {
				return this.#services.get<GitHubService>("github").prChecks(params ?? {});
			}
			case "github.prStatus": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prStatus(params ?? {});
			}
			case "github.issues": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").issues(params ?? {});
			}
			case "github.prCreate": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prCreate(params ?? {});
			}
			case "github.prView": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prView(params ?? {});
			}
			case "github.prReview": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prReview(params ?? {});
			}
			case "github.prMerge": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prMerge(params ?? {});
			}
			case "github.prState": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prState(params ?? {});
			}
			case "github.prEdit": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prEdit(params ?? {});
			}
			case "github.issueView": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").issueView(params ?? {});
			}
			case "github.issueState": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").issueState(params ?? {});
			}
			case "github.issueComment": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").issueComment(params ?? {});
			}
			case "github.prComment": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").prComment(params ?? {});
			}
			case "github.summary": {
				// 手动触发的 AI 摘要（编译归 GitHubService；模型未配置时直接报错，不拉 gh）。
				return this.#services.get<GitHubService>("github").summary(params ?? {});
			}
			case "github.authStatus": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").authStatus(params ?? {});
			}
			case "github.authStart": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").authStart(params ?? {});
			}
			case "github.authPoll": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").authPoll(params ?? {});
			}
			case "github.accountList": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").accountList(params ?? {});
			}
			case "github.accountSetActive": {
				return this.#services.get<GitHubService>("github").accountSetActive(params ?? {});
			}
			case "github.repoBindingList": {
				return this.#services.get<GitHubService>("github").repoBindingList(params ?? {});
			}
			case "github.repoBindingSet": {
				return this.#services.get<GitHubService>("github").repoBindingSet(params ?? {});
			}
			case "github.repoBindingClear": {
				return this.#services.get<GitHubService>("github").repoBindingClear(params ?? {});
			}
			case "github.patConnect": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").patConnect(params ?? {});
			}
			case "github.accountRemove": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").accountRemove(params ?? {});
			}
			case "github.authLogout": {
				// 实现归 GitHubService（github.* 面语义不变）。
				return this.#services.get<GitHubService>("github").authLogout(params ?? {});
			}
			case "companion.designList": {
				return this.#services.get<CompanionDesignService>("companion-designs").designList(params ?? {});
			}
			case "companion.designRead": {
				return this.#services.get<CompanionDesignService>("companion-designs").designRead(params ?? {});
			}
			case "themes.list": {
				return await this.#services.get<UiThemeService>("ui-themes").list(params ?? {});
			}
			case "themes.import": {
				return this.#services.get<UiThemeService>("ui-themes").importTheme(params ?? {});
			}
			case "themes.importBundle": {
				return this.#services.get<UiThemeService>("ui-themes").importBundle(params ?? {});
			}
			case "themes.remove": {
				return this.#services.get<UiThemeService>("ui-themes").removeTheme(params ?? {});
			}
			case "themes.getPreference": {
				return this.#services.get<UiThemeService>("ui-themes").getPreference();
			}
			case "themes.setPreference": {
				return this.#services.get<UiThemeService>("ui-themes").setPreference(params ?? {});
			}
			case "session.history": {
				// Bounded paging over the materialized entries
				// (session.history parity): the GUI folds a long session's
				// oldest region into a marker and pages it back in with this
				// cursor. beforeId = the oldest entry the client still holds;
				// returns up to maxMessages entries BEFORE it (oldest→newest)
				// plus how many older entries remain — nothing is ever
				// dropped, the fold is purely a client-side window.
				const p = (params ?? {}) as { sessionId: string; beforeId?: string; maxMessages?: number };
				const max = Math.min(Math.max(Number.isFinite(p.maxMessages) ? (p.maxMessages ?? 500) : 500, 1), 1000);
				if (typeof this.#host.historyPage === "function") {
					return this.#host.historyPage(p.sessionId, { beforeId: p.beforeId, maxMessages: max });
				}
				const snap = (await this.#host.snapshot(p.sessionId)) as { entries?: unknown[] } | null;
				const entries = Array.isArray(snap?.entries) ? snap.entries : [];
				return pageHistoryEntries(entries, p.beforeId, max);
			}
			case "session.compaction": {
				const p = (params ?? {}) as { sessionId?: unknown; entryId?: unknown };
				if (typeof p.sessionId !== "string") throw new Error("sessionId required");
				if (typeof p.entryId !== "string") throw new Error("entryId required");
				const found =
					typeof this.#host.entryById === "function"
						? await this.#host.entryById(p.sessionId, p.entryId)
						: ((await this.#host.snapshot(p.sessionId)) as { entries?: unknown[] } | null)?.entries?.findLast(
								candidate => (candidate as { id?: unknown } | null)?.id === p.entryId,
							);
				return { entry: found && (found as { type?: unknown }).type === "compaction" ? found : null };
			}
			case "session.entryPayload": {
				// Lazy restore for payload-omitted snapshot entries (see
				// omitHeavyEntryPayloads): the GUI fetches the full entry when
				// an omitted row first displays. Same single-entry shape as
				// session.compaction above.
				const p = (params ?? {}) as { sessionId?: unknown; entryId?: unknown };
				if (typeof p.sessionId !== "string") throw new Error("sessionId required");
				if (typeof p.entryId !== "string") throw new Error("entryId required");
				const entry = await this.#host.entryById(p.sessionId, p.entryId);
				return { entry: entry ?? null };
			}
			case "session.turns": {
				const p = (params ?? {}) as { sessionId?: unknown; beforeTurn?: unknown; limit?: unknown };
				if (typeof p.sessionId !== "string") throw new Error("sessionId required");
				const entries =
					typeof this.#host.turnEntries === "function"
						? await this.#host.turnEntries(p.sessionId)
						: (((await this.#host.snapshot(p.sessionId)) as { entries?: unknown[] } | null)?.entries ?? []);
				const turns = buildDaemonTurnIndex(entries);
				if (p.beforeTurn === undefined && p.limit === undefined) {
					return { turns, totalEntries: entries.length };
				}
				const max = Math.min(Math.max(Number.isFinite(p.limit) ? (p.limit as number) : 200, 1), 1000);
				let end = turns.length;
				if (typeof p.beforeTurn === "string") {
					end = turns.findLastIndex(turn => turn.entryId === p.beforeTurn);
					if (end < 0) {
						return {
							turns: [],
							totalEntries: entries.length,
							hasMore: false,
							remaining: 0,
							nextBeforeTurn: null,
							stale: true,
						};
					}
				}
				const from = Math.max(0, end - max);
				const page = turns.slice(from, end);
				return {
					turns: page,
					totalEntries: entries.length,
					hasMore: from > 0,
					remaining: from,
					nextBeforeTurn: page[0]?.entryId ?? null,
					stale: false,
				};
			}
			case "session.resume": {
				// 实现归 SessionService（resumeLive 登记 + 压缩检查点判定）；
				// 尾窗由宿主 snapshot 的 tailEntries 在物化层完成（LIMIT 式），
				// 不再在委托边界外切尾。
				const p = (params ?? {}) as { sessionId: string; cursor?: number };
				const r = await this.#services.get<SessionService>("session-tree").resume(p, conn);
				// The snapshot excludes already-settled cards, but this client
				// may still hold one from an earlier render. Replay the recent
				// settlements so the snapshot→attach window cannot strand it.
				this.#host.replayRecentResolutions?.(p.sessionId, conn);
				return r;
			}
			case "session.catchup": {
				// 委托 EventService（P1 服务抽取；入参校验在服务内，补推实现
				// 仍归 DaemonSessionHost.catchupFrom——journal 序/session tree
				// 事件序的载体，P1 不动）。M1.4 gap fill：客户端事件流掉帧
				//（重连竞态/batcher 丢失）后按水位请求补推，delta 帧走常规
				// 推送通道（batcher），响应体保持轻量。
				return this.#services.get<EventService>("events").catchup(params ?? {}, conn);
			}
			case "session.thinking": {
				// Mobile parity of the TUI thinking selector: sanitize through
				// the same parser as --thinking, apply to the live session.
				// The resulting thinking_level_change event re-reaches clients
				// through the normal session event stream.
				const p = (params ?? {}) as { sessionId?: unknown; level?: unknown };
				if (typeof p.sessionId !== "string") throw new Error("sessionId required");
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error("unknown session");
				live.agentSession.setThinkingLevel(
					parseConfiguredThinkingLevel(typeof p.level === "string" ? p.level : undefined),
				);
				return { ok: true };
			}
			case "session.setDraft": {
				// GUI composer un-sent draft state — the daemon-side analogue
				// of the TUI's editor-draft idle-recap guard (a draft present
				// at schedule/fire time suppresses the recap).
				const p = (params ?? {}) as { sessionId?: unknown; draft?: unknown };
				if (typeof p.sessionId !== "string") throw new Error("sessionId required");
				this.#host.setEditorDraft(p.sessionId, p.draft === true);
				return { ok: true };
			}
			case "widget.answer": {
				// A page that holds the turn (widget + awaitAnswer) resolves its
				// pending tool call here; nothing else can answer it.
				return this.#services.get<WidgetService>("widget").answer(params);
			}
			case "session.send": {
				const p = (params ?? {}) as {
					sessionId: string;
					text: string;
					deliverAs?: "prompt" | "steer" | "followUp" | "continue";
					displayContext?: MessageDisplayContext;
					images?: { type: "image"; data: string; mimeType: string }[];
					/** Video attachments by reference (`url`) or inline (`data`). */
					videos?: { type: "video"; mimeType: string; url?: string; data?: string }[];
					/** Stable per-device id + per-send id. Together they are the
					 *  idempotency identity; the same identity with the same
					 *  content is acknowledged without appending a second user
					 *  message. Optional for older clients. */
					clientId?: string;
					clientRequestId?: string;
				};
				// Update handoff: refuse new work for the window in which the
				// shell stops this daemon. The client keeps the message and
				// retries after the relaunch.
				this.#updateAdmission.assertAdmitted();
				// Reactivate history sessions on send so continuing an old
				// conversation works (the GUI opens them snapshot-only via
				// session.resume; activation makes them live again).
				const live = this.#host.get(p.sessionId) ?? (await this.#host.activate(p.sessionId));
				const sendHeader = live.agentSession?.sessionManager?.getHeader?.() as
					{ kind?: unknown; owner?: { kind?: unknown } } | null | undefined;
				if (sendHeader?.kind === "group" || sendHeader?.owner?.kind === "group") {
					throw new Error("Group timelines do not accept direct session.send; use group.send.");
				}
				// Idle-closed sessions lose their subscribers when the daemon
				// drops the live entry. Re-subscribe this connection before the
				// agent turn starts so the resulting events reach the GUI; a
				// reactivated session has no in-flight events, so there is no
				// catch-up gap to fill here.
				await this.#host.subscribe(p.sessionId, conn);
				// Send idempotency: cancellation/retry on the same device must
				// not append a second user message. The identity and fingerprint
				// are persisted on the user message itself, so the map can be
				// rebuilt after a daemon restart instead of trusting memory.
				// Same identity with different content is a conflict rather than
				// a silent overwrite.
				const clientRequestId =
					typeof p.clientRequestId === "string" && p.clientRequestId.trim() ? p.clientRequestId.trim() : null;
				let requestIdentity: string | undefined;
				let requestFingerprint: string | undefined;
				if (clientRequestId) {
					const clientId = typeof p.clientId === "string" && p.clientId.trim() ? p.clientId.trim() : conn.id;
					requestIdentity = `msg:${clientId}:${clientRequestId}`;
					requestFingerprint = createHash("sha256")
						.update(
							JSON.stringify({
								text: p.text,
								deliverAs: p.deliverAs ?? "prompt",
								displayContext: p.displayContext ?? null,
								images: (p.images ?? []).map(image => [image.mimeType, image.data]),
							}),
						)
						.digest("hex");
					if (!live.clientRequestIndexBuilt) {
						for (const entry of live.agentSession.sessionManager.getEntries()) {
							if (entry.type !== "message") continue;
							const message = entry.message as {
								role?: string;
								requestIdentity?: unknown;
								requestFingerprint?: unknown;
							};
							if (message.role !== "user" || typeof message.requestIdentity !== "string") continue;
							if (typeof message.requestFingerprint === "string") {
								live.clientRequests.set(message.requestIdentity, message.requestFingerprint);
							}
						}
						live.clientRequestIndexBuilt = true;
					}
					const previous = live.clientRequests.get(requestIdentity);
					if (previous !== undefined) {
						if (previous !== requestFingerprint) {
							throw new Error(
								"Request conflict: client_request_id was already used for different content in this session",
							);
						}
						return { accepted: true, duplicate: true };
					}
					live.clientRequests.set(requestIdentity, requestFingerprint);
				}
				// "prompt" (default) = plain sendUserMessage; steer/followUp
				// map to the AgentSession delivery semantics.
				const options =
					(p.deliverAs && p.deliverAs !== "prompt") || p.displayContext || requestIdentity
						? {
								...(p.deliverAs && p.deliverAs !== "prompt" ? { deliverAs: p.deliverAs } : {}),
								...(p.displayContext ? { displayContext: p.displayContext } : {}),
								...(requestIdentity && requestFingerprint ? { requestIdentity, requestFingerprint } : {}),
							}
						: undefined;
				const images = await resolveImageRefs(
					Array.isArray(p.images) && p.images.length > 0 ? p.images : undefined,
				);
				// Video attachments arrive as content parts too, but by reference:
				// a clip is never base64 in the request (provider APIs accept a
				// URL/file part or degrade it to a text marker).
				const videos = Array.isArray(p.videos) && p.videos.length > 0 ? p.videos : undefined;
				// Image attachments ride along as content parts, whether
				// pasted or dragged; sendUserMessage accepts text+images+video.
				const content =
					(images && images.length > 0) || (videos && videos.length > 0)
						? [
								...(p.text ? [{ type: "text" as const, text: p.text }] : []),
								...(images ?? []).map(img => ({
									type: "image" as const,
									data: img.data,
									mimeType: img.mimeType,
								})),
								...(videos ?? []).map(video => ({
									type: "video" as const,
									mimeType: String(video.mimeType),
									...(video.url ? { url: String(video.url) } : { data: String(video.data) }),
								})),
							]
						: p.text;
				// TUI "." / "c" continue parity: the shortcut's payload is the
				// hidden developer directive (manualContinuePrompt), not the
				// user's literal "." — same text the TUI input-controller
				// sends. The GUI passes the raw shortcut and the daemon is the
				// single authority for the directive text.
				const baseSendContent = p.deliverAs === "continue" ? manualContinuePrompt : content;
				// Inject silent MCP App UI context (if any) into the next turn without
				// perturbing the user-facing idempotency fingerprint above.
				const consumedAppContext = this.#services
					.get<McpAppsService>("mcpApps")
					.getModelContext({ sessionId: p.sessionId, consume: true }).entries;
				const appContextBlock = formatMcpAppModelContextBlock(consumedAppContext);
				const sendContent = !appContextBlock
					? baseSendContent
					: typeof baseSendContent === "string"
						? `${baseSendContent}\n\n${appContextBlock}`
						: [...baseSendContent, { type: "text" as const, text: appContextBlock }];
				// A bot chat runs the identity's CURRENT model: re-apply only for
				// a send that will actually dispatch — duplicate acks, conflicts
				// and expired-attachment failures above have already returned or
				// thrown, so the refresh can neither perturb the idempotency
				// short-circuit nor mask a pre-dispatch failure. Optional-chained:
				// partial session-host doubles without the bot-model surface skip
				// it; the real host implements it and never throws (compare-and-
				// apply, no-op for non-bot sessions and when already matching).
				await this.#host.refreshBotModelForSession?.(p.sessionId);
				this.#host.touch(p.sessionId);
				// TUI parity: auto-generate the session title from the first
				// user message (input-controller calls maybeStartTitleGeneration
				// on first submit). The gate inside is idempotent — a session
				// that already has a name (or a low-signal first message, or
				// PI_NO_TITLE) is a no-op — so calling it every send is safe.
				// The GUI's Settings → 会话 → 自动生成会话标题 toggle gates it.
				// Continue shortcuts are synthetic directives — never a title
				// source.
				if (live.autoTitle && p.deliverAs !== "continue") {
					const textPart =
						typeof sendContent === "string"
							? sendContent
							: (sendContent.find(c => c.type === "text")?.text ?? "");
					if (textPart) live.agentSession.maybeStartTitleGeneration(textPart);
				}
				// A typed message can answer a waiting question card (the reference
				// clients do the same): the person may just type the answer instead
				// of tapping it. Only a plain prompt counts — a steer/follow-up is
				// aimed at a running turn, not at a parked card — and only when the
				// text is non-empty. The card is settled BEFORE the prompt is
				// delivered so the tool call is no longer parked when the turn runs.
				const typed =
					(p.deliverAs === undefined || p.deliverAs === "prompt") && typeof p.text === "string"
						? p.text.trim()
						: "";
				if (typed !== "" && live.approvals) {
					const waiting = [...live.approvals.pendingAsks.values()].find(
						record => record.mode === "input" || record.mode === "select",
					);
					if (waiting) live.approvals.resolveAsk(waiting.requestId, typed);
				}
				// Fire-and-forget: prompt()'s promise only settles at end-of-turn
				// (minutes for a long run), while the GUI client enforces a hard
				// 15s RPC timeout — awaiting the turn here always surfaced a false
				// "request timeout: session.send" banner while the agent kept
				// working. Turn progress and errors already flow to clients via
				// the session event stream; log background failures instead.
				// Local client turn (Desktop/Web/Mobile/Harmony/Mini-chat/Voice):
				// clear stale IM reply targets unless steering/queuing behind a busy IM turn.
				if (live.engine && live.agentSession.isStreaming && p.deliverAs === "steer") {
					const steerText =
						typeof sendContent === "string"
							? sendContent
							: sendContent
									.filter(
										(c): c is { type: "text"; text: string } =>
											c.type === "text" && typeof c.text === "string",
									)
									.map(c => c.text)
									.join("\n");
					const steered = await steerLocalSession(p.sessionId, steerText, {
						...(p.images && p.images.length > 0
							? {
									images: p.images.map(img => ({ data: img.data, mimeType: img.mimeType })),
								}
							: {}),
					}).catch(() => ({ outcome: "unavailable" as const }));
					if (steered.outcome === "injected") {
						return { accepted: true, steered: true };
					}
				}
				this.#channelTurnRouter.beginLocalTurn(p.sessionId, live.agentSession.isStreaming);
				void live.agentSession.sendUserMessage(sendContent, options).catch(err => {
					logger.warn("session.send background delivery failed", {
						sessionId: p.sessionId,
						error: err instanceof Error ? err.message : String(err),
					});
					// A send that never persisted is not a duplicate. Drop the
					// reservation only when the session truly has no user entry
					// carrying this identity; a turn that failed after the append
					// must keep it so a retry cannot create a second bubble.
					const persisted =
						requestIdentity !== undefined &&
						live.agentSession.sessionManager
							.getEntries()
							.some(
								entry =>
									entry.type === "message" &&
									entry.message.role === "user" &&
									entry.message.requestIdentity === requestIdentity,
							);
					if (requestIdentity && !persisted) live.clientRequests.delete(requestIdentity);
					// Never-persisted send (pre-dispatch throw: no model/API key,
					// compaction failure during setup): hand the typed text back
					// as prompt_dropped so clients restore it into the composer
					// — the RPC already answered `accepted` and the GUI cleared
					// its box, so without this the send vanishes silently. The
					// session-layer drop hook covers the non-throwing paths
					// (preflight denial / abort race); this covers throws. The
					// `continue` shortcut is synthetic — nothing to restore.
					if (!persisted && p.deliverAs !== "continue" && (p.text || (p.images?.length ?? 0) > 0)) {
						const reason = err instanceof Error ? err.message : String(err);
						live.publishWireEvent({
							type: "prompt_dropped",
							text: typeof p.text === "string" ? p.text : "",
							...(reason ? { reason } : {}),
							...(p.images && p.images.length > 0 ? { images: p.images } : {}),
						});
					}
				});
				return { accepted: true };
			}
			case "session.uiRepair": {
				const p = (params ?? {}) as {
					sessionId: string;
					text: string;
					auto?: boolean;
					signature?: string;
					targetKind?: "ui-block" | "widget";
					artifactKey?: string;
					toolCallId?: string;
					blockHash?: string;
					chainId?: string;
					attempt?: number;
				};
				const trimmed = typeof p.text === "string" ? p.text.trim() : "";
				if (!trimmed) return { accepted: false };
				this.#updateAdmission.assertAdmitted();
				const live = this.#host.get(p.sessionId) ?? (await this.#host.activate(p.sessionId));
				await this.#host.subscribe(p.sessionId, conn);
				const details = normalizeUiBlockRepairDetails(p);
				if (details.auto) {
					if (live.agentSession.isStreaming) return { accepted: false, busy: true };
					const entries = live.agentSession.sessionManager.getEntries();
					if (details.signature && hasUiBlockRepairSignature(entries, details.signature)) {
						return { accepted: true, duplicate: true };
					}
					if (
						details.chainId &&
						countUiRepairChainAttempts(entries, details.chainId) >= MAX_AUTO_UI_REPAIRS_PER_CHAIN
					) {
						return { accepted: true, limitReached: true };
					}
				}
				void live.agentSession
					.promptCustomMessage(
						{
							customType: UI_BLOCK_REPAIR_MESSAGE_TYPE,
							content: trimmed,
							display: false,
							attribution: "agent",
							details,
						},
						details.auto ? undefined : { streamingBehavior: "followUp" },
					)
					.catch(err => {
						logger.warn("session.uiRepair background delivery failed", {
							sessionId: p.sessionId,
							error: err instanceof Error ? err.message : String(err),
						});
					});
				return { accepted: true };
			}
			case "session.branchAt": {
				// Non-destructive branch (TUI navigateTree /tree parity): move
				// the session's leaf IN PLACE — the target node stays on the
				// current branch, so the old leaf and its subtree remain
				// reachable as a sibling branch. User messages re-answer (leaf
				// = parent, text backfilled for the composer); assistant/tool
				// nodes land the leaf on the node to continue from there.
				// Never truncates, and unlike forkAt never creates a new
				// session file — it's the same session tree with a new leaf
				// position.
				const bp = (params ?? {}) as { sessionId: string; messageId: string };
				if (!bp.messageId) throw new Error("messageId required");
				// History sessions (idle-closed / pre-restart) reactivate on
				// demand, exactly like session.abort / collab.start. Requiring
				// an already-live session made every branch gesture fail on a
				// session the user had merely opened from the list — the
				// transcript's 撤回/编辑/重试 buttons, the message tree, the
				// branch bar and the canvas all go through here.
				const blive = this.#host.get(bp.sessionId) ?? (await this.#host.activate(bp.sessionId).catch(() => null));
				if (!blive) throw new Error(`Unknown session: ${bp.sessionId}`);
				// A leaf move under a live run re-anchors the branch beneath the
				// in-flight turn: the run's remaining tool results and its reply
				// land on the OLD leaf while the tree already points at the target,
				// so the transcript shows the withdrawn turn's tail hanging off a
				// sibling (user report: 撤回 succeeded, the turn stayed). The GUI
				// stops the run before asking, but its wait is bounded — a slow
				// unwind (tool teardown, provider flush) can still be running when
				// the RPC arrives, and then navigateTree mutates the tree the run
				// is about to append to. Wait for the daemon's own settle point
				// instead of trusting the client's timing; a run that never
				// settles is reported as retryable rather than corrupting the tree.
				if (blive.agentSession.isStreaming) {
					await withTimeout(
						blive.agentSession.waitForIdle(),
						BRANCH_SETTLE_TIMEOUT_MS,
						`SESSION_BUSY: the run did not settle within ${BRANCH_SETTLE_TIMEOUT_MS / 1000}s; retry the branch once it stops`,
					);
				}
				// Resolve the view key ("role:timestamp") to the SDK entry id
				// (shared matcher — regenerateAt resolves the same way).
				const bentries = (
					blive.agentSession as unknown as {
						sessionManager: { getEntries(): SessionEntry[] };
					}
				).sessionManager.getEntries();
				const bsdkId = this.#resolveViewMessageId(blive, bp.messageId);
				const bresult = await (
					blive.agentSession as unknown as {
						navigateTree(
							id: string,
							opts?: Record<string, unknown>,
						): Promise<{ cancelled?: boolean; editorText?: string; editorImages?: unknown[] }>;
					}
				).navigateTree(bsdkId, {});
				if (bresult.cancelled) return { ok: false };
				if (blive.engine) {
					await disposeLocalDriversForSession(bp.sessionId).catch(() => {});
				}
				// editorText is what the composer gets backfilled with. navigateTree
				// returns it when it actually moves the leaf, but it takes an early
				// no-op exit when the leaf is ALREADY at the target — which is
				// exactly the state 撤回 leaves behind, so clicking 编辑 right
				// after 撤回 backfilled nothing. Fall back to the target message's
				// own text (the 编辑契约), rather than reporting success with an
				// empty editor.
				const btarget = bentries.find(e => e.id === bsdkId) as { message?: WireMessage } | undefined;
				const btargetText =
					btarget?.message?.role === "user" ? extractEntryText({ content: btarget.message.content }) : "";
				// Leaf position + active path after the move (shared snapshot
				// builder — see #leafMoveSnapshot for the broadcast contract).
				const bsnap = this.#leafMoveSnapshot(blive);
				// 撤回/切分支广播: navigateTree 只移动 SDK 树的 leaf 指针 —
				// 不 append 条目、不走 agent 事件流,而 GUI store 只从事件流
				// 学习(leaf_moved 之前撤回/切分支后订阅端永远停在旧 active
				// path)。publishWireEvent 保证三件事: journal append(seq 连续,
				// M1.4 catchup 可原样重放)、view.apply(对无投影的类型是安全
				// no-op)、订阅端 fan-out。leafId 与下方返回值同源(null =
				// 撤到根,首条用户消息的 parentId 在 wire 快照里恒为 null)。
				blive.publishWireEvent({
					type: "session_leaf_moved",
					leafId: bsnap.leafId,
					path: bsnap.path,
					pathEntries: bsnap.pathEntries,
				});
				return {
					ok: true,
					leafId: bsnap.leafId,
					path: bsnap.path,
					pathEntries: bsnap.pathEntries,
					editorText: bresult.editorText ?? (btargetText || null),
					editorImages: bresult.editorImages ?? [],
				};
			}
			case "session.regenerateAt": {
				// Regenerate (重试) an assistant reply IN PLACE: move the leaf to
				// just before the reply and re-run the agent from there — the old
				// reply and its tail stay on the tree as a sibling branch
				// (navigateTree parity, nothing truncated), and NO user text is
				// re-sent. The transcript retry used to branchAt the producing
				// USER message and re-send it, duplicating the turn in the model
				// context and bumping the turn count (user report 2026-10-01).
				// Same session_leaf_moved broadcast contract as session.branchAt
				// so subscribers re-anchor onto the truncated active path while
				// the fresh reply streams in as a new sibling.
				const rp = (params ?? {}) as { sessionId: string; messageId: string };
				if (!rp.messageId) throw new Error("messageId required");
				const rlive = this.#host.get(rp.sessionId) ?? (await this.#host.activate(rp.sessionId).catch(() => null));
				if (!rlive) throw new Error(`Unknown session: ${rp.sessionId}`);
				const rsdkId = this.#resolveViewMessageId(rlive, rp.messageId);
				const started = await (
					rlive.agentSession as unknown as { regenerateAt(targetId: string): Promise<boolean> }
				).regenerateAt(rsdkId);
				if (!started) return { ok: false };
				if (rlive.engine) {
					await disposeLocalDriversForSession(rp.sessionId).catch(() => {});
				}
				const rsnap = this.#leafMoveSnapshot(rlive);
				rlive.publishWireEvent({
					type: "session_leaf_moved",
					leafId: rsnap.leafId,
					path: rsnap.path,
					pathEntries: rsnap.pathEntries,
				});
				return { ok: true, leafId: rsnap.leafId, path: rsnap.path, pathEntries: rsnap.pathEntries };
			}
			case "session.btwBranch": {
				// GUI /btw promote: an ephemeral side-question answer
				// becomes its own BRANCHED session. With `worktree: true`, snapshots
				// the parent session non-destructively into a new linked Git
				// worktree (leaving the live source untouched) and appends the
				// fork_boundary + Q/A pair there. Default (`current`) delegates to
				// `branchFromBtw`, which rekeys the live session in place (TUI parity).
				const bp = (params ?? {}) as {
					sessionId: string;
					question: string;
					replyText: string;
					worktree?: unknown;
				};
				if (!bp.question) throw new Error("question required");
				if (bp.worktree === true) {
					const live = this.#host.get(bp.sessionId);
					if (live) {
						const mgr = (
							live.agentSession as unknown as {
								sessionManager?: { flush?(): Promise<unknown> };
							}
						)?.sessionManager;
						await mgr?.flush?.();
					}
					const { resolveResumableSession } = await import("../session/session-listing");
					const match = await resolveResumableSession(bp.sessionId, this.#host.cwd());
					if (!match) throw new Error(`Unknown session: ${bp.sessionId}`);
					const file = match.session.path;
					const lines = (await fs.promises.readFile(file, "utf8")).split("\n");
					let headerIdx = -1;
					let header: Record<string, unknown> = {};
					for (let i = 0; i < Math.min(lines.length, 8); i++) {
						const line = lines[i];
						if (!line?.trim()) continue;
						try {
							const rec = JSON.parse(line) as { type?: unknown; id?: unknown };
							if (rec.type === "session" && typeof rec.id === "string") {
								headerIdx = i;
								header = rec as Record<string, unknown>;
								break;
							}
						} catch {
							// malformed early line — skip
						}
					}
					if (headerIdx < 0) throw new Error(`Unreadable session file: ${file}`);
					if (isBotHeader(header)) {
						return {
							ok: false,
							errorCode: "bot-session",
							error: "A bot has one continuous conversation; it cannot be forked.",
						};
					}
					const sourceCwd =
						typeof header.cwd === "string" && header.cwd.trim()
							? path.resolve(header.cwd)
							: match.session.cwd
								? path.resolve(match.session.cwd)
								: path.resolve(this.#host.cwd());
					const distinctRoots = new Set<string>();
					const addRoot = (dir: string | undefined): void => {
						if (!dir?.trim()) return;
						const resolved = path.resolve(dir);
						distinctRoots.add(process.platform === "win32" ? resolved.toLowerCase() : resolved);
					};
					addRoot(sourceCwd);
					if (Array.isArray(header.additionalDirs)) {
						for (const dir of header.additionalDirs) {
							if (typeof dir === "string") addRoot(dir);
						}
					}
					try {
						const wsSvc = this.#services.get<WorkspaceService>("workspaces");
						const liveDirs = await wsSvc.listSessionDirectories({ sessionId: bp.sessionId }).catch(() => null);
						if (Array.isArray(liveDirs?.directories)) {
							for (const entry of liveDirs.directories) {
								if (typeof entry?.path === "string") addRoot(entry.path);
							}
						}
						const listed = await wsSvc.listWorkspaces().catch(() => null);
						if (Array.isArray(listed?.workspaces)) {
							const sourceKey = process.platform === "win32" ? sourceCwd.toLowerCase() : sourceCwd;
							const matchedWorkspace = listed.workspaces.find(w => {
								const rootKey =
									process.platform === "win32" ? path.resolve(w.root).toLowerCase() : path.resolve(w.root);
								return rootKey === sourceKey;
							});
							if (matchedWorkspace && matchedWorkspace.additionalDirs.length > 0) {
								for (const dir of matchedWorkspace.additionalDirs) addRoot(dir);
							}
						}
					} catch {
						// workspace registry unavailable — keep header/source check
					}
					if (distinctRoots.size > 1) {
						return {
							ok: false,
							errorCode: "multi-folder",
							error: "Forking into a new Git worktree is only supported for single-folder Git workspaces.",
						};
					}
					let worktreeResult: { path: string; branch: string; repoRoot: string; reused: boolean };
					try {
						worktreeResult = await createSessionWorktree({ cwd: sourceCwd });
					} catch (err) {
						const message = err instanceof Error ? err.message : String(err);
						const notGit = /not a git repositor/i.test(message);
						return {
							ok: false,
							errorCode: notGit ? "not-git" : "worktree-failed",
							error: message,
						};
					}
					const titleSlot = lines.slice(0, headerIdx).join("\n");
					const kept = lines.slice(headerIdx + 1).filter(l => l?.trim());
					const turnInFlight =
						live !== undefined && (live.agentSession.isStreaming || live.activeToolCalls.size > 0);
					if (turnInFlight) {
						let turnStart = -1;
						for (let i = 0; i < kept.length; i++) {
							try {
								const rec = JSON.parse(kept[i]!) as { type?: string; message?: { role?: string } };
								if (rec.type === "message" && rec.message?.role === "user") turnStart = i;
							} catch {
								// ignore
							}
						}
						if (turnStart >= 0) kept.splice(turnStart);
					}
					const lastEntryId = lastEntryIdOf(kept);
					const parentSessionId = typeof header.id === "string" ? header.id : bp.sessionId;
					const parentTitle = resolveForkParentTitle(header, lines.slice(0, headerIdx));
					const newId = randomUUID();
					const timestamp = new Date().toISOString();
					const boundaryId = randomUUID().slice(0, 8);
					const userId = randomUUID().slice(0, 8);
					const assistantId = randomUUID().slice(0, 8);
					const newHeader: Record<string, unknown> = {
						...header,
						id: newId,
						timestamp,
						cwd: worktreeResult.path,
						parentSession: parentSessionId,
					};
					delete newHeader.additionalDirs;
					const boundaryLine = buildForkBoundaryLine({
						id: boundaryId,
						parentId: lastEntryId,
						timestamp,
						source: "btw",
						parentSessionId,
						parentTitle,
						workspaceMode: "worktree",
						worktreePath: worktreeResult.path,
						worktreeBranch: worktreeResult.branch,
					});
					const nowMs = Date.now();
					const userEntry = {
						type: "message",
						id: userId,
						parentId: boundaryId,
						timestamp,
						message: {
							role: "user",
							content: [{ type: "text", text: bp.question }],
							timestamp: nowMs,
						},
					};
					const assistantEntry = {
						type: "message",
						id: assistantId,
						parentId: userId,
						timestamp,
						message: {
							role: "assistant",
							content: [{ type: "text", text: bp.replyText }],
							timestamp: nowMs,
						},
					};
					const { peekDefaultSessionDir } = await import("../session/session-paths");
					const sessionsRoot = path.dirname(path.dirname(file));
					const targetDir = peekDefaultSessionDir(worktreeResult.path, sessionsRoot);
					await fs.promises.mkdir(targetDir, { recursive: true });
					const newFile = path.join(targetDir, `${timestamp.replace(/[:.]/g, "-")}_${newId}.jsonl`);
					const head = titleSlot ? `${titleSlot}\n` : "";
					const bodyLines = [...kept, boundaryLine, JSON.stringify(userEntry), JSON.stringify(assistantEntry)];
					await fs.promises.writeFile(newFile, `${head}${JSON.stringify(newHeader)}\n${bodyLines.join("\n")}\n`);
					this.#host.invalidateHistoryCache();
					return {
						ok: true,
						sessionId: newId,
						sessionFile: newFile,
						cwd: worktreeResult.path,
						worktree: worktreeResult,
					};
				}
				const blive = this.#host.get(bp.sessionId);
				if (!blive) throw new Error("btwBranch requires a live session");
				const bsm = (
					blive.agentSession as unknown as {
						sessionManager: { getLeafId(): string | null };
					}
				).sessionManager;
				const leafId = bsm.getLeafId();
				if (!leafId) throw new Error("btwBranch requires a branchable leaf");
				// Reconstruct the minimum AssistantMessage the boundary op
				// re-parents into the new session (same shape the TUI passes:
				// a text-only assistant reply).
				const assistantMessage = {
					id: `btw-${Date.now()}`,
					role: "assistant",
					content: [{ type: "text", text: bp.replyText }],
				} as unknown as import("@musepi/pi-ai").AssistantMessage;
				const bresult = await (
					blive.agentSession as unknown as {
						branchFromBtw(
							question: string,
							assistantMessage: import("@musepi/pi-ai").AssistantMessage,
							leafId: string,
							sessionId: string,
						): Promise<{ cancelled: boolean; sessionFile: string | undefined }>;
					}
				).branchFromBtw(bp.question, assistantMessage, leafId, bp.sessionId);
				if (bresult.cancelled) return { ok: false };
				if (blive.engine) {
					await disposeLocalDriversForSession(bp.sessionId).catch(() => {});
				}
				// createBranchedSession REPLACES the live session's id (new
				// sessionFile + new id — TUI parity: the current view IS the new
				// session). Rekey the host entry so later RPCs under the new id
				// resolve; the GUI navigates to it (same as forkAt).
				const bnewId = (
					blive.agentSession as unknown as {
						sessionManager: { getSessionId(): string };
					}
				).sessionManager.getSessionId();
				if (bnewId && bnewId !== bp.sessionId) {
					this.#host.rekeySession(bp.sessionId, bnewId);
				}
				return { ok: true, sessionId: bnewId ?? null, sessionFile: bresult.sessionFile ?? null };
			}
			case "session.ephemeralAsk": {
				// GUI /btw + ask-popover side question (TUI /btw parity): run an
				// ephemeral side-channel turn WITHOUT touching the session
				// transcript (the same runEphemeralTurn path the idle recap and
				// IRC steers use). The side channel needs an active model and is
				// safe while the main turn is mid-tool-call. There is no
				// cross-request cancel — the GUI's stop button only discards the
				// reply locally, the daemon turn still completes.
				const p = (params ?? {}) as { sessionId: string; promptText: string; model?: string };
				if (typeof p.sessionId !== "string" || typeof p.promptText !== "string" || !p.promptText.trim()) {
					throw new Error("sessionId and promptText required");
				}
				const live = this.#host.get(p.sessionId) ?? (await this.#host.activate(p.sessionId).catch(() => null));
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const modelOverride = typeof p.model === "string" && p.model.trim() ? p.model.trim() : undefined;
				const { replyText } = await live.agentSession.runEphemeralTurn({
					promptText: p.promptText,
					...(modelOverride ? { model: modelOverride } : {}),
				});
				return { replyText };
			}
			case "session.fork": {
				// Whole-session fork (sidebar Fork > submenu): copies the parent
				// session's settled transcript into a new session file, either in
				// the current working directory or inside a freshly created linked
				// Git worktree (`worktree: true`). Refuses multi-folder workspaces
				// and non-Git folders cleanly before touching the filesystem.
				const p = (params ?? {}) as {
					sessionId?: unknown;
					cwd?: unknown;
					worktree?: unknown;
					branch?: unknown;
				};
				const sessionId = typeof p.sessionId === "string" ? p.sessionId.trim() : "";
				if (!sessionId) throw new Error("sessionId required");
				if (this.#forkInFlight.has(sessionId)) {
					throw new Error("SESSION_FORK_IN_PROGRESS: another fork of this session is still being written; retry");
				}
				this.#forkInFlight.add(sessionId);
				try {
					const live = this.#host.get(sessionId);
					const turnInFlight =
						live !== undefined && (live.agentSession.isStreaming || live.activeToolCalls.size > 0);
					if (live) {
						const mgr = (
							live.agentSession as unknown as {
								sessionManager?: { flush?(): Promise<unknown> };
							}
						)?.sessionManager;
						await mgr?.flush?.();
					}
					const { resolveResumableSession } = await import("../session/session-listing");
					const match = await resolveResumableSession(sessionId, this.#host.cwd());
					if (!match) throw new Error(`Unknown session: ${sessionId}`);
					const file = match.session.path;
					const lines = (await fs.promises.readFile(file, "utf8")).split("\n");
					let headerIdx = -1;
					let header: Record<string, unknown> = {};
					for (let i = 0; i < Math.min(lines.length, 8); i++) {
						const line = lines[i];
						if (!line?.trim()) continue;
						try {
							const rec = JSON.parse(line) as { type?: unknown; id?: unknown };
							if (rec.type === "session" && typeof rec.id === "string") {
								headerIdx = i;
								header = rec as Record<string, unknown>;
								break;
							}
						} catch {
							// malformed early line — skip
						}
					}
					if (headerIdx < 0) throw new Error(`Unreadable session file: ${file}`);
					if (isBotHeader(header)) {
						return {
							errorCode: "bot-session",
							error: "A bot has one continuous conversation; it cannot be forked.",
						};
					}
					if (header.kind === "group" || (header.owner as { kind?: unknown } | undefined)?.kind === "group") {
						return {
							errorCode: "group-session",
							error: "A group timeline cannot be forked.",
						};
					}
					const sourceCwd =
						typeof header.cwd === "string" && header.cwd.trim()
							? path.resolve(header.cwd)
							: match.session.cwd
								? path.resolve(match.session.cwd)
								: path.resolve(this.#host.cwd());
					let targetCwd = typeof p.cwd === "string" && p.cwd.trim() ? path.resolve(p.cwd) : sourceCwd;
					let worktreeResult: { path: string; branch: string; repoRoot: string; reused: boolean } | undefined;

					if (p.worktree === true) {
						// Multi-folder guard: check live session directories, session
						// header additionalDirs, and managed workspace additionalDirs.
						const distinctRoots = new Set<string>();
						const addRoot = (dir: string | undefined): void => {
							if (!dir?.trim()) return;
							const resolved = path.resolve(dir);
							distinctRoots.add(process.platform === "win32" ? resolved.toLowerCase() : resolved);
						};
						addRoot(sourceCwd);
						if (Array.isArray(header.additionalDirs)) {
							for (const dir of header.additionalDirs) {
								if (typeof dir === "string") addRoot(dir);
							}
						}
						try {
							const wsSvc = this.#services.get<WorkspaceService>("workspaces");
							const liveDirs = await wsSvc.listSessionDirectories({ sessionId }).catch(() => null);
							if (Array.isArray(liveDirs?.directories)) {
								for (const entry of liveDirs.directories) {
									if (typeof entry?.path === "string") addRoot(entry.path);
								}
							}
							const listed = await wsSvc.listWorkspaces().catch(() => null);
							if (Array.isArray(listed?.workspaces)) {
								const sourceKey = process.platform === "win32" ? sourceCwd.toLowerCase() : sourceCwd;
								const matchedWorkspace = listed.workspaces.find(w => {
									const rootKey =
										process.platform === "win32" ? path.resolve(w.root).toLowerCase() : path.resolve(w.root);
									return rootKey === sourceKey;
								});
								if (matchedWorkspace && matchedWorkspace.additionalDirs.length > 0) {
									for (const dir of matchedWorkspace.additionalDirs) addRoot(dir);
								}
							}
						} catch {
							// workspace registry unavailable — keep header/source check
						}
						if (distinctRoots.size > 1) {
							return {
								errorCode: "multi-folder",
								error: "Forking into a new Git worktree is only supported for single-folder Git workspaces.",
							};
						}
						try {
							worktreeResult = await createSessionWorktree({
								cwd: sourceCwd,
								...(typeof p.branch === "string" && p.branch.trim() ? { branch: p.branch } : {}),
							});
							targetCwd = worktreeResult.path;
						} catch (err) {
							const message = err instanceof Error ? err.message : String(err);
							const notGit = /not a git repositor/i.test(message);
							return {
								errorCode: notGit ? "not-git" : "worktree-failed",
								error: message,
							};
						}
					}

					const titleSlot = lines.slice(0, headerIdx).join("\n");
					let keep = lines.length - 1;
					if (turnInFlight) {
						let turnStart = headerIdx;
						for (let i = headerIdx + 1; i < lines.length; i++) {
							const line = lines[i];
							if (!line?.trim()) continue;
							try {
								const rec = JSON.parse(line) as { type?: string; message?: { role?: string } };
								if (rec.type === "message" && rec.message?.role === "user") turnStart = i;
							} catch {
								// malformed line — keep scanning
							}
						}
						keep = turnStart;
					}

					const newId = randomUUID();
					const timestamp = new Date().toISOString();
					const newHeader: Record<string, unknown> = {
						...header,
						id: newId,
						timestamp,
						cwd: targetCwd,
						parentSession: typeof header.id === "string" ? header.id : sessionId,
					};
					if (targetCwd !== sourceCwd) {
						delete newHeader.additionalDirs;
					}
					let targetDir = path.dirname(file);
					if (targetCwd !== sourceCwd) {
						const { peekDefaultSessionDir } = await import("../session/session-paths");
						const sessionsRoot = path.dirname(path.dirname(file));
						targetDir = peekDefaultSessionDir(targetCwd, sessionsRoot);
						await fs.promises.mkdir(targetDir, { recursive: true });
					}
					const newFile = path.join(targetDir, `${timestamp.replace(/[:.]/g, "-")}_${newId}.jsonl`);
					const keptBody = lines.slice(headerIdx + 1, keep + 1).filter(l => l?.trim());
					const parentSessionId = typeof header.id === "string" ? header.id : sessionId;
					const boundaryLine = buildForkBoundaryLine({
						id: randomUUID().slice(0, 8),
						parentId: lastEntryIdOf(keptBody),
						timestamp,
						source: "session",
						parentSessionId,
						parentTitle: resolveForkParentTitle(header, lines.slice(0, headerIdx)),
						workspaceMode: worktreeResult ? "worktree" : "current",
						worktreePath: worktreeResult?.path,
						worktreeBranch: worktreeResult?.branch,
					});
					const body = [...keptBody, boundaryLine].join("\n");
					const head = titleSlot ? `${titleSlot}\n` : "";
					await fs.promises.writeFile(newFile, `${head}${JSON.stringify(newHeader)}\n${body}\n`);
					this.#host.invalidateHistoryCache();
					return {
						sessionId: newId,
						parentId: parentSessionId,
						cwd: targetCwd,
						...(worktreeResult ? { worktree: worktreeResult } : {}),
					};
				} finally {
					this.#forkInFlight.delete(sessionId);
				}
			}
			case "session.forkAt": {
				// Non-destructive fork (GUI 分叉): copy the parent session's
				// transcript truncated at the target message into a new
				// session file (new id, parentSession header). The parent is
				// untouched. Works for live and history sessions.
				// `includeTarget: true` keeps the target record as the new
				// session's LAST record (TUI navigateTree parity for non-user
				// nodes — the leaf lands ON the node, e.g. an assistant reply
				// or toolResult stays and the user continues from there).
				// Default (false) truncates BEFORE the target — the user-message
				// case, whose text is backfilled into the composer to re-answer.
				//
				// `snapshot: true` forks WITHOUT stopping a running source
				// session: when a turn is in flight the copy is cut at that
				// turn's start, so the fork never carries half a turn (an
				// assistant/toolResult cycle with no terminal reply). A target
				// that is still streaming — or any id the settled file does not
				// carry yet — falls back to the same turn-start cut. The
				// transition is explicit so callers that fork from completed
				// history keep the exact includeTarget semantics.
				const p = (params ?? {}) as {
					sessionId: string;
					messageId: string;
					includeTarget?: boolean;
					snapshot?: boolean;
				};
				if (!p.messageId) throw new Error("messageId required");
				const snapshot = p.snapshot === true;
				if (snapshot && this.#forkInFlight.has(p.sessionId)) {
					// Both forks would read the same source; reject the second
					// instead of queueing a potentially long file read behind an
					// unbounded flush. Retryable: the GUI shows a toast.
					throw new Error("SESSION_FORK_IN_PROGRESS: another fork of this session is still being written; retry");
				}
				if (snapshot) this.#forkInFlight.add(p.sessionId);
				try {
					const live = this.#host.get(p.sessionId);
					// A turn is in flight only while the agent is streaming or a
					// tool is executing. Compaction/pause alone leave the turn
					// settled, so a fork still copies its completed transcript.
					const turnInFlight =
						live !== undefined && (live.agentSession.isStreaming || live.activeToolCalls.size > 0);
					// Flush a live session's pending writes so the file on disk
					// reflects everything the agent has produced.
					if (live) {
						const mgr = (
							live.agentSession as unknown as {
								sessionManager?: { flush?(): Promise<unknown> };
							}
						)?.sessionManager;
						await mgr?.flush?.();
					}
					const { resolveResumableSession } = await import("../session/session-listing");
					const match = await resolveResumableSession(p.sessionId, this.#host.cwd());
					if (!match) throw new Error(`Unknown session: ${p.sessionId}`);
					const file = match.session.path;
					const lines = (await fs.promises.readFile(file, "utf8")).split("\n");
					// The SDK file is `[title slot]` + `[session header]` + entries.
					// The title slot (type "title") holds the display title; it is
					// NOT the session header. DO NOT assume lines[0] is the header —
					// a stale parse produced forks whose header was type "title" and
					// whose body still contained the parent's header, so
					// loadSessionFile picked the parent's id and activation threw
					// `Unknown session` (fork send was unusable). Scan for the
					// actual session record (type "session", string id).
					let headerIdx = -1;
					let header: Record<string, unknown> = {};
					for (let i = 0; i < Math.min(lines.length, 8); i++) {
						const line = lines[i];
						if (!line?.trim()) continue;
						try {
							const rec = JSON.parse(line) as { type?: unknown; id?: unknown };
							if (rec.type === "session" && typeof rec.id === "string") {
								headerIdx = i;
								header = rec as Record<string, unknown>;
								break;
							}
						} catch {
							// malformed early line — skip
						}
					}
					if (headerIdx < 0) throw new Error(`Unreadable session file: ${file}`);
					// Title slot lines (before the header) are preserved so the
					// fork keeps the parent's display title in the session list.
					const titleSlot = lines.slice(0, headerIdx).join("\n");
					let keep = 0;
					let found = false;
					// Last user prompt in the settled file: the start of the turn
					// that may still be running. Stays at the header when the
					// file has no user message yet (fork body is empty).
					let turnStart = headerIdx;
					for (let i = headerIdx + 1; i < lines.length; i++) {
						const line = lines[i];
						if (!line?.trim()) continue;
						try {
							const rec = JSON.parse(line) as {
								type?: string;
								id?: string;
								message?: { role?: string; timestamp?: number | string; toolCallId?: string };
							};
							if (rec.type === "message") {
								if (rec.message?.role === "user") turnStart = i;
								// Match the jsonl id (SDK hex) OR the view key
								// ("role:timestamp") — the GUI sends the latter.
								const key =
									rec.message &&
									(rec.message.role === "toolResult"
										? `toolResult:${rec.message.toolCallId}`
										: `${rec.message.role}:${rec.message.timestamp}`);
								if (rec.id === p.messageId || key === p.messageId) {
									found = true;
									if (p.includeTarget === true) keep = i;
									break;
								}
							}
						} catch {
							// malformed line — treat as content to keep
						}
						keep = i;
					}
					if (!found) {
						// The in-flight assistant reply is not durable until its
						// message_end, so a snapshot fork cannot match it. Fork at
						// the current turn's start instead of failing the gesture.
						if (!snapshot || !turnInFlight) throw new Error(`Unknown message: ${p.messageId}`);
						keep = turnStart;
					}
					// Never carry part of a running turn: an assistant toolCall or
					// toolResult already on disk is dropped so the fork ends on the
					// turn's user prompt — a legal, resumable transcript.
					if (snapshot && turnInFlight && keep > turnStart) keep = turnStart;
					const newId = randomUUID();
					const timestamp = new Date().toISOString();
					// A bot has ONE continuous conversation (the lane's whole point),
					// and `findBotSession` keys on the owner marking alone — so a fork
					// that copied it would hand the identity a second session, and the
					// next lookup could repoint the bot at the copy. Refused here
					// rather than in the GUI: any client can call this RPC.
					if (isBotHeader(header)) {
						throw new Error("A bot has one continuous conversation; it cannot be forked.");
					}
					if (header.kind === "group" || (header.owner as { kind?: unknown } | undefined)?.kind === "group") {
						throw new Error("A group timeline cannot be forked.");
					}
					const newHeader = {
						...header,
						id: newId,
						timestamp,
						// The SDK's fork() records the parent under parentSession.
						parentSession: typeof header.id === "string" ? header.id : p.sessionId,
					};
					const dir = path.dirname(file);
					const newFile = path.join(dir, `${timestamp.replace(/[:.]/g, "-")}_${newId}.jsonl`);
					// Body = entries after the header, up to and including the
					// target message (or before it, per includeTarget).
					// Exclude the header line itself — it was already copied into
					// the new file's header, and including it would make
					// loadSessionFile find the parent's id as the fork's header.
					const keptBody = lines.slice(headerIdx + 1, keep + 1).filter(l => l?.trim());
					const parentSessionId = typeof header.id === "string" ? header.id : p.sessionId;
					const boundaryLine = buildForkBoundaryLine({
						id: randomUUID().slice(0, 8),
						parentId: lastEntryIdOf(keptBody),
						timestamp,
						source: "message",
						parentSessionId,
						parentTitle: resolveForkParentTitle(header, lines.slice(0, headerIdx)),
						workspaceMode: "current",
						forkedAtMessageId: p.messageId,
					});
					const body = [...keptBody, boundaryLine].join("\n");
					const head = titleSlot ? `${titleSlot}\n` : "";
					await fs.promises.writeFile(newFile, `${head}${JSON.stringify(newHeader)}\n${body}\n`);
					// Bust the SDK-session scan cache so the tree lists the fork
					// on the next refresh (listAllSessions is TTL-cached).
					this.#host.invalidateHistoryCache();
					return { sessionId: newId, parentId: parentSessionId };
				} finally {
					if (snapshot) this.#forkInFlight.delete(p.sessionId);
				}
			}
			case "session.close": {
				const p = (params ?? {}) as { sessionId: string };
				this.#channelTurnRouter.clearSession(p.sessionId);
				this.#host.close(p.sessionId);
				return { ok: true };
			}
			case "collab.start":
			case "remote-access.start": {
				const p = (params ?? {}) as {
					sessionId?: string;
					mode?: "session" | "workspace" | "tunnel";
					exposure?: string;
				};
				const mode = p.mode === "workspace" ? "workspace" : p.mode === "tunnel" ? "tunnel" : "session";
				if (mode === "session" && !p.sessionId) {
					throw new Error("open or create a session first to share it");
				}
				// A new request supersedes the previous end record; its reason has
				// been visible since the previous status query.
				this.#lastShareEnd = null;
				this.#lastShareWarning = undefined;
				// Scope is decided before anything is activated: a workspace
				// share must not silently pre-focus the session the GUI happens
				// to have open. Tunnel is a transport choice, not a scope.
				const collabMode: "session" | "workspace" =
					mode === "workspace" || (mode === "tunnel" && !p.sessionId) ? "workspace" : "session";
				const requestedExposure =
					typeof p.exposure === "string" && p.exposure.trim()
						? p.exposure.trim()
						: mode === "tunnel"
							? configuredExposure()
							: "lan";
				// An existing share is only reused when the request matches it.
				// Otherwise it is torn down first: returning the old links made a
				// scope switch a silent no-op.
				const hosted = this.#collab;
				if (hosted?.host.stopped) {
					await this.#stopShare("previous share ended");
				} else if (hosted) {
					const sameScope =
						hosted.mode === collabMode &&
						hosted.exposure === requestedExposure &&
						(collabMode !== "session" || hosted.sessionId === p.sessionId);
					if (sameScope) {
						// Reuse keeps the diagnostic the running share was created
						// with; the warning survives until a fresh share computes one.
						this.#lastShareWarning = hosted.warning;
						return {
							link: hosted.host.link,
							webLink: hosted.host.webLink,

							mode: hosted.mode,
							sessionId: hosted.sessionId ?? null,
							exposure: hosted.exposure,
							health: hosted.health,
							...(hosted.transport.shareExpiresAt ? { expiresAt: hosted.transport.shareExpiresAt } : {}),
							...(hosted.warning ? { warning: hosted.warning } : {}),
						};
					}
					await this.#stopShare("restarting share with a different scope");
				}
				// History sessions (idle-closed / pre-restart) reactivate on
				// demand so sharing works from any session the GUI has open. A
				// workspace share needs no initial session: the directory is
				// served from the journal and focus binds lazily on the first
				// peer select.
				let live: LiveSession | null = null;
				if (collabMode === "session") {
					live =
						this.#host.get(p.sessionId!) ??
						(await this.#host.activate(p.sessionId!).catch((err: unknown) => {
							// Empty sessions (never sent) have no SDK transcript to
							// reactivate — surface that instead of a raw Unknown session.
							if (this.#host.hasJournal(p.sessionId!)) {
								throw new Error("This session has no messages to share yet — send something first");
							}
							throw err;
						}));
				}
				// The CollabHost expects the TUI interactive context; daemon-side
				// we hand it a minimal stub covering exactly the members it reads.
				// `focus` is a live-session pointer the workspace provider re-points
				// on session switches, so the host's taps follow the new session.
				let focus = live;
				type CollabSessionLike = {
					sessionId: string;
					isStreaming: boolean;
					isAborting: boolean;
					queuedMessageCount: number;
					sessionName: string | undefined;
					model: unknown;
					thinkingLevel: unknown;
					subscribe(cb: (e: unknown) => void): () => void;
					emitNotice(level: "info" | "warning" | "error", message: string, source?: string): void;
					abort(options: { reason: string }): Promise<unknown>;
					promptCustomMessage(message: unknown, options: unknown): Promise<unknown>;
				};
				// Before any peer focuses a session (workspace mode with no
				// initial sessionId) the host still emits join notices on
				// ctx.session — hand it a no-op session until focus binds.
				const noopCollabSession: CollabSessionLike = {
					sessionId: "workspace",
					isStreaming: false,
					isAborting: false,
					queuedMessageCount: 0,
					sessionName: undefined,
					model: undefined,
					thinkingLevel: undefined,
					subscribe: () => () => {},
					emitNotice: () => {},
					abort: async () => {},
					promptCustomMessage: async () => {},
				};
				const focusSession = (): CollabSessionLike =>
					(focus?.agentSession as unknown as CollabSessionLike | undefined) ?? noopCollabSession;
				const remoteApprovals = createRemoteApprovalProvider(() => focus);
				const peerConns = new Map<number, DaemonConnection>();
				const peerTerminals = new Map<number, Set<string>>();
				let collabHostRef: CollabHost | null = null;
				const forwardTerminalEnvelope = (peerId: number, message: unknown): void => {
					if (!message || typeof message !== "object") return;
					const msg = message as { kind?: unknown; seq?: unknown; payload?: unknown; events?: unknown };
					if (msg.kind === "batch" && Array.isArray(msg.events)) {
						for (const item of msg.events) forwardTerminalEnvelope(peerId, item);
						return;
					}
					if (msg.kind === "terminal-output" || msg.kind === "terminal-exit" || msg.kind === "terminal-state") {
						collabHostRef?.sendFrameToPeer(peerId, {
							t: "terminal-event",
							kind: msg.kind,
							seq: typeof msg.seq === "number" ? msg.seq : 0,
							payload: msg.payload ?? {},
						} as unknown as Parameters<CollabHost["sendFrameToPeer"]>[1]);
					}
				};
				const collabConnFor = (fromPeer?: number): DaemonConnection => {
					if (fromPeer === undefined) return { id: "collab-peer", send: () => {} };
					let existing = peerConns.get(fromPeer);
					if (!existing) {
						existing = {
							id: `collab-peer:${fromPeer}`,
							send: message => forwardTerminalEnvelope(fromPeer, message),
						};
						peerConns.set(fromPeer, existing);
					}
					return existing;
				};
				const stubCtx = {
					collabHost: undefined,
					get session() {
						return focusSession();
					},
					get sessionManager() {
						// The real SessionManager: snapshotForReplication,
						// onEntryAppended, getCwd all live on it.
						const sm = focus?.agentSession?.sessionManager;
						if (!sm) {
							// Unfocused workspace mode: only emitNotice/status
							// taps run until a session is selected.
							return {
								getSessionId: () => "workspace",
								getCwd: () => "",
								snapshotForReplication: () => ({ entries: [], header: {} }),
								onEntryAppended: undefined,
							};
						}
						return sm as unknown as {
							getSessionId(): string;
							getCwd(): string;
							snapshotForReplication(): unknown;
							onEntryAppended: unknown;
						};
					},
					statusLine: {
						getCachedContextBreakdown: () => ({ usedTokens: 0, contextWindow: 0 }),
						setCollabStatus: () => {},
						invalidate: () => {},
					},
					settings: { get: () => undefined },
					ui: { requestRender: () => {} },
					showStatus: () => {},
					updatePendingMessagesDisplay: () => {},
					eventBus: undefined,
					workspace: {
						listWorkspaceSessions: () => this.#host.listWorkspaceSessions(),
						subscribeWorkspace: (cb: () => void) => this.#host.subscribeWorkspaceChanges(cb),
						switchWorkspaceSession: async (sessionId: string) => {
							const next = this.#host.get(sessionId) ?? (await this.#host.activate(sessionId).catch(() => null));
							if (!next) {
								throw new Error(
									this.#host.hasJournal(sessionId)
										? "This session has no messages to stream yet — send something first"
										: `Cannot stream session ${sessionId}`,
								);
							}
							focus = next;
							remoteApprovals.refresh();
							return true;
						},
						// Remote peers manage the
						// workspace (new/delete/rename sessions) over the
						// collab RPC — write-token gated in the host.
						createWorkspaceSession: async () => {
							// New sessions land in the focused session's cwd,
							// else the first workspace session's, else the
							// daemon's own default.
							const cwd =
								focus?.agentSession?.sessionManager?.getCwd() ??
								(await this.#host.listWorkspaceSessions()).find(s => s.cwd)?.cwd ??
								undefined;
							const created = await this.#host.createSession({ cwd });
							return created.sessionId;
						},
						deleteWorkspaceSession: async (sessionId: string) => {
							await this.#host.deleteSession(sessionId);
						},
						renameWorkspaceSession: async (sessionId: string, title: string) => {
							const live = this.#host.get(sessionId) ?? (await this.#host.activate(sessionId).catch(() => null));
							if (!live) {
								throw new Error(`Cannot rename session ${sessionId} (not resumable)`);
							}
							await live.agentSession.sessionManager.setSessionName(title, "user");
						},
						abortWorkspaceSession: async (sessionId: string) => {
							const live = this.#host.get(sessionId) ?? (await this.#host.activate(sessionId).catch(() => null));
							if (!live) {
								throw new Error(`Cannot abort session ${sessionId} (not resumable)`);
							}
							// Canonical label: AgentSession.abort matches it exactly to
							// flag the turn as a user interrupt (advisor auto-resume
							// suppression + the transcript's interrupt card). A
							// near-miss string silently degrades to a generic abort.
							await live.agentSession.abort({ reason: USER_INTERRUPT_LABEL });
						},
						// Message search for peers, same ViewStoreService the daemon
						// RPC uses (including its bounded repair), so the phone's
						// find surface and the desktop's answer from one store.
						searchWorkspaceSessions: async (params: Record<string, unknown>) =>
							this.#services
								.get<ViewStoreService>("views")
								.searchRepairing(params, async () =>
									(await this.#host.knownSessions()).map(row => row.sessionId),
								),
						// The lane, for peers. Same service the RPC surface uses, so a
						// phone and the desktop never answer "which bots are there"
						// differently; opening one goes through the same create path as
						// the lane's own panel, which is idempotent per bot/room.
						listBots: async () => (this.#services.get<BotService>("bots")?.list() ?? []).map(bot => ({ ...bot })),
						listGroups: async () =>
							(this.#services.get<GroupService>("groups")?.list() ?? []).map(group => ({ ...group })),
						openBotChat: async (botId: string) => {
							const { sessionId } = await this.#host.createSession({ botId });
							return sessionId;
						},
						openGroupChat: async (groupId: string) => {
							const { sessionId } = await this.#host.createSession({ groupId });
							return sessionId;
						},
						// Creating an identity from a phone. The service does the
						// validating, so a peer cannot write a bot the desktop would
						// have refused — there is one shape check, not two.
						upsertBot: async (identity: Record<string, unknown>) => {
							const service = this.#services.get<BotService>("bots");
							if (!service) throw new Error("bot.upsert: bot service unavailable");
							service.upsert(identity);
							return String(identity.id ?? "");
						},
						upsertGroup: async (identity: Record<string, unknown>) => {
							const service = this.#services.get<GroupService>("groups");
							if (!service) throw new Error("group.upsert: group service unavailable");
							service.upsert(identity);
							return String(identity.id ?? "");
						},
						// Removal goes through the services too, so the rules that
						// protect a running turn are the same ones the desktop meets.
						deleteBot: async (botId: string) => {
							const service = this.#services.get<BotService>("bots");
							if (!service) throw new Error("bot.delete: bot service unavailable");
							return (await service.delete({ id: botId })).ok;
						},
						deleteGroup: async (groupId: string) => {
							const service = this.#services.get<GroupService>("groups");
							if (!service) throw new Error("group.delete: group service unavailable");
							return (await service.delete({ id: groupId })).ok;
						},
						listMemory: async (params: Record<string, unknown>) => {
							const service = this.#services.get<MemoryService>("memory");
							if (!service) throw new Error("memory.workspace: memory service unavailable");
							return service.workspace(params);
						},
						readMemory: async (params: Record<string, unknown>) => {
							const service = this.#services.get<MemoryService>("memory");
							if (!service) throw new Error("memory.workspaceRead: memory service unavailable");
							return service.workspaceRead(params);
						},
						listNotes: async (params: Record<string, unknown>) => {
							const service = this.#services.get<KnowledgeService>("knowledge");
							if (!service) throw new Error("notes.list: knowledge service unavailable");
							return service.notes(params);
						},
						readPersona: async (botId: string) => {
							const service = this.#services.get<BotService>("bots");
							if (!service) throw new Error("bot.persona: bot service unavailable");
							return service.persona({ id: botId });
						},
						writePersona: async (botId: string, part: string, text: string) => {
							const service = this.#services.get<BotService>("bots");
							if (!service) throw new Error("bot.personaWrite: bot service unavailable");
							return service.personaWrite({ id: botId, part, text });
						},
						setBotFlags: async (params: Record<string, unknown>) => {
							const service = this.#services.get<BotService>("bots");
							if (!service) throw new Error("bot.flags: bot service unavailable");
							return service.flags(params);
						},
						runCronNow: async (taskId: string) => {
							const service = this.#services.get<ScheduleService>("schedule");
							if (!service) throw new Error("cron.runNow: schedule service unavailable");
							return service.runNow({ id: taskId });
						},
						// The manage sheet's catalog pickers (presets + models): the
						// same service rows the desktop pane reads, so a remote phone
						// gets the localized preset labels and the model catalog too.
						listPresets: async () => {
							const service = this.#services.get<PresetsService>("presets");
							if (!service) throw new Error("presets.list: preset service unavailable");
							return service.list({});
						},
						listModels: async () => {
							const service = this.#services.get<ModelsService>("models");
							if (!service) throw new Error("models.listAvailable: models service unavailable");
							return service.listAvailable({});
						},
						// Host extension distribution for hybrid-mode peers: the same
						// ExtensionService.List/Slots the daemon RPC serves, so a peer
						// mounts exactly what the desktop renders. Read-only — the
						// mutating extensions.* routes are deliberately not forwarded
						// onto the peer lane (see CollabHost.#rpcDispatch).
						listExtensions: async (params: Record<string, unknown>) => {
							const service = this.#services.get<ExtensionService>("extensions");
							if (!service) throw new Error("extensions.list: extension service unavailable");
							return service.list(params);
						},
						extensionSlots: async () => {
							const service = this.#services.get<ExtensionService>("extensions");
							if (!service) throw new Error("extensions.slots: extension service unavailable");
							return service.slotSnapshots();
						},
						tree: async (params: Record<string, unknown>) => {
							const service = this.#services.get<FileService>("files");
							if (!service) throw new Error("workspace.tree: file service unavailable");
							const result = await service.tree(params);
							return {
								rootPath: result.rootPath,
								truncated: result.truncated,
								entries: result.entries.map(entry => ({
									name: entry.name,
									path: entry.path,
									isDir: entry.isDir,
									size: entry.size,
									mtime: Math.round(entry.mtime),
									depth: entry.depth,
								})),
							};
						},
						sendGroup: async (params: Record<string, unknown>) => {
							const service = this.#services.get<GroupService>("groups");
							if (!service) throw new Error("group.send: group service unavailable");
							return await service.send(params);
						},
						getFocusedSessionOwner: () => {
							const header = focus?.agentSession?.sessionManager?.getHeader?.() as
								{ owner?: { kind?: string; id?: string } } | undefined;
							if (header?.owner?.kind && header.owner.id) return header.owner;
							return null;
						},
						resolveApproval: async (
							requestId: string,
							approved: boolean,
							options?: { scope?: "once" | "session" | "always"; note?: string },
						) => {
							if (!focus) return false;
							const approvalsService = this.#services.get<ApprovalService>("approvals");
							if (options?.scope === "session" && approved && approvalsService) {
								const pending = focus.approvals.pending.get(requestId);
								await approvalsService.allowForSession({
									sessionId: focus.sessionId,
									requestId,
									tool: pending?.tool,
									note: options.note,
								});
								return true;
							}
							if (options?.scope === "always" && approved && approvalsService) {
								await approvalsService.alwaysAllow({
									sessionId: focus.sessionId,
									requestId,
								});
								return true;
							}
							return focus.approvals.resolve(requestId, approved, options?.note);
						},
						resolveAsk: (requestId: string, answer: unknown) =>
							focus?.approvals?.resolveAsk?.(requestId, answer as never) ?? false,
						resolveHandoff: (requestId: string, decision: "done" | "decline") =>
							(focus?.approvals?.resolveComputerHandoff?.(requestId, decision) ||
								focus?.approvals?.resolveBrowserHandoff?.(requestId, decision)) ??
							false,
						invokeRpc: async (method: string, params: Record<string, unknown>, fromPeer?: number) => {
							const allowed = new Set([
								"session.branchAt",
								"session.regenerateAt",
								"session.forkAt",
								"session.fork",
								"session.entryPayload",
								"session.history",
								"session.jobs",
								"sessionStatus.list",
								"sessionStatus.mark",
								"sessionStatus.markAll",
								"bot.activity.list",
								"bot.grants",
								"bot.grantRevoke",
								"bot.avatarRead",
								"bot.templates",
								"bot.opening",
								"bot.pinOrder",
								"bot.newPart",
								"group.get",
								"group.todo",
								"group.newPart",
								"session.reactions",
								"session.reactions.toggle",
								"session.reactionToggle",
								"approval.audit",
								"approval.rules.list",
								"tool.allowForSession",
								"tool.alwaysAllow",
								"channels.list",
								"connectors.list",
								"connectors.setBotOff",
								"git.status",
								"git.diff",
								"git.stage",
								"git.unstage",
								"git.commit",
								"git.branches",
								"terminal.list",
								"terminal.open",
								"terminal.attach",
								"terminal.detach",
								"terminal.read",
								"terminal.input",
								"terminal.resize",
								"terminal.close",
								"terminal.handBack",
								"notes.create",
								"notes.delete",
								"mcp.servers.list",
								"widget.answer",
								"attachment.put",
								"attachment.begin",
								"attachment.chunk",
								"attachment.commit",
								"workspace.list",
								"index.search",
							]);
							if (!allowed.has(method)) {
								throw new Error(`unknown rpc method "${method}"`);
							}
							const target = method === "session.reactions.toggle" ? "session.reactionToggle" : method;
							const collabConn = collabConnFor(fromPeer);
							const result = await this.handle(target, params, collabConn);
							if (fromPeer !== undefined) {
								if (method === "terminal.open" || method === "terminal.attach") {
									const termId =
										method === "terminal.open" ? (result as { id?: unknown } | undefined)?.id : params.id;
									if (typeof termId === "string" && termId) {
										let set = peerTerminals.get(fromPeer);
										if (!set) {
											set = new Set();
											peerTerminals.set(fromPeer, set);
										}
										set.add(termId);
									}
								} else if (method === "terminal.detach" || method === "terminal.close") {
									const termId = params.id;
									if (typeof termId === "string" && termId) {
										peerTerminals.get(fromPeer)?.delete(termId);
									}
								}
							}
							return result;
						},
						onPeerDisconnected: (peerId: number) => {
							const conn = peerConns.get(peerId);
							peerConns.delete(peerId);
							const termIds = peerTerminals.get(peerId);
							peerTerminals.delete(peerId);
							if (conn && termIds) {
								const terminals = this.#services.get<TerminalService>("terminal");
								for (const id of termIds) {
									void terminals?.detach({ id }, conn).catch(() => {});
								}
							}
							if (conn) this.#host.disconnect?.(conn.id);
						},
					},
				};
				// The transport reports health so a dead tunnel cannot keep a
				// working-looking share alive; TTL expiry stops the host too.
				let shareRef: CollabShare | null = null;
				const transport = new LocalShareManager({
					port: undefined,
					onExposureHealth: status => {
						if (!shareRef || this.#collab !== shareRef) return;
						shareRef.health = status;
						if (status?.health === "degraded") void this.#stopShare("exposure degraded");
					},
					onTtlExpired: () => {
						if (shareRef && this.#collab === shareRef) void this.#stopShare("share time limit reached");
					},
				});
				const collabHost = new CollabHost(stubCtx as never, collabMode, remoteApprovals);
				collabHostRef = collabHost;
				collabHost.deviceDirectory = await this.#resolveDeviceDirectory();
				collabHost.onEnded = reason => {
					if (this.#collab?.host === collabHost) void this.#stopShare(reason);
				};
				// Tunnel shares the same loopback relay as the client-core dist;
				// the public URL is https/wss-same-origin, so webUrl for the
				// browser deep link is the tunnel URL itself.
				let urls: Awaited<ReturnType<LocalShareManager["startLan"]>>;
				try {
					urls =
						requestedExposure === "lan"
							? await transport.startLan()
							: await transport.startExposure(requestedExposure);
					await collabHost.start(urls.joinUrl, "", urls.webJoinUrl, shareCandidateUrls(urls));
				} catch (err) {
					await transport.stop().catch(() => {});
					throw err;
				}
				shareRef = {
					host: collabHost,
					transport,
					mode: collabMode,
					...(live ? { sessionId: live.sessionId } : {}),
					exposure: requestedExposure,
					health: transport.exposureStatus,
				};
				this.#collab = shareRef;
				return {
					link: collabHost.link,
					webLink: collabHost.webLink,

					mode: collabMode,
					sessionId: shareRef.sessionId ?? null,
					exposure: requestedExposure,
					health: shareRef.health,
					// A time-limited share tells the caller when it will end, so the
					// panel can count down instead of surprising peers with a cut.
					...(transport.shareExpiresAt ? { expiresAt: transport.shareExpiresAt } : {}),
				};
			}
			case "collab.exposures": {
				// Availability probe for the share dialog: every registered
				// exposure plus the always-present LAN mode. Probing never
				// starts a tunnel, so this is safe to call on dialog open.
				ensureBuiltinExposures();
				const lanIp = findLanIpv4();
				const lanStatus = lanExposureStatus(
					lanIp !== null,
					lanIp !== null ? `same network only (${lanIp})` : undefined,
				);
				const exposures = await Promise.all(
					exposureRegistry.ids().map(async id => {
						const exposure = exposureRegistry.create(id);
						if (!exposure) return null;
						const status = await exposure.probe().catch((error: unknown) => ({
							id,
							health: "unavailable" as const,
							detail: error instanceof Error ? error.message : String(error),
						}));
						// Capabilities are read after probe: named Cloudflare mode
						// only becomes visible once the token is resolved.
						return {
							...status,
							label: exposure.label,
							capabilities: exposure.capabilities,
						};
					}),
				);
				return {
					default: configuredExposure(),
					exposures: [
						{ ...lanStatus, label: LAN_EXPOSURE.label, capabilities: LAN_EXPOSURE.capabilities },
						...exposures.filter(entry => entry !== null),
					],
				};
			}
			case "collab.cloudflared.configure": {
				const p = (params ?? {}) as { hostname?: string; token?: string; clear?: boolean };
				if (!this.#host.settings()) await this.#host.ensureRegistry();
				const hostSettings = this.#host.settings();
				if (!hostSettings) throw new Error("settings unavailable");
				if (p.clear) {
					const ids = await listCloudflaredTunnelIds();
					for (const id of ids) await deleteCloudflaredTunnelToken(id);
					hostSettings.set("collab.cloudflaredHostname", "");
					return { ok: true, configured: false, hostname: "" };
				}
				const hostname = normalizeTunnelHostname(p.hostname ?? "");
				const token = (p.token ?? "").trim();
				if (!hostname) {
					throw new Error("Please enter the tunnel hostname");
				}
				if (token) {
					const tunnelId = tunnelIdFromToken(token);
					if (!tunnelId) {
						throw new Error("Invalid Cloudflare tunnel token (expected the base64 JSON token from Zero Trust)");
					}
					await storeCloudflaredTunnelToken(token);
				}
				hostSettings.set("collab.cloudflaredHostname", hostname);
				const tunnelIds = await listCloudflaredTunnelIds();
				return { ok: true, configured: tunnelIds.length > 0 && Boolean(hostname), hostname, tunnelIds };
			}
			case "collab.cloudflared.login": {
				const res = await startCloudflaredLogin();
				return { ok: true, authUrl: res.authUrl };
			}
			case "collab.tailscale.login": {
				const res = await startTailscaleLogin();
				return { ok: true, ...res };
			}
			case "collab.cpolar.configure": {
				const p = (params ?? {}) as { authtoken?: string; token?: string; clear?: boolean };
				if (p.clear) {
					await deleteCpolarAuthtoken();
					return { ok: true, configured: false };
				}
				const token = (p.authtoken ?? p.token ?? "").trim();
				if (!token) throw new Error("Please enter your cpolar Authtoken");
				await storeCpolarAuthtoken(token);
				return { ok: true, configured: true };
			}
			case "collab.ngrok.configure": {
				const p = (params ?? {}) as { authtoken?: string; token?: string };
				const token = (p.authtoken ?? p.token ?? "").trim();
				if (!token) throw new Error("Please enter your ngrok Authtoken");
				await configureNgrokAuthtoken(token);
				return { ok: true, configured: true };
			}
			case "collab.exposure.install": {
				const p = (params ?? {}) as { exposure?: string };
				const id = p.exposure;
				if (id !== "cpolar" && id !== "cloudflared" && id !== "ngrok") {
					throw new Error(`Automatic download is not supported for ${id ?? "unknown"}`);
				}
				const installedPath = await installTool(id);
				return { ok: true, installed: true, path: installedPath };
			}
			case "collab.exposure.remove": {
				const p = (params ?? {}) as { exposure?: string };
				const id = p.exposure;
				if (id !== "cpolar" && id !== "cloudflared" && id !== "ngrok") {
					throw new Error(`Managed removal is not supported for ${id ?? "unknown"}`);
				}
				const removed = await removeManagedTool(id);
				return { ok: true, removed };
			}
			case "collab.stop":
			case "remote-access.stop": {
				await this.#stopShare("stopped from gui");
				return { ok: true };
			}
			case "collab.status":
			case "remote-access.status": {
				const current = this.#collab;
				if (!current) {
					return {
						hosting: false,
						...(this.#lastShareEnd ? { lastEnd: this.#lastShareEnd } : {}),
						...(this.#lastShareWarning ? { warning: this.#lastShareWarning } : {}),
					};
				}
				// The host tears itself down when the session switches; a status
				// query must never resurrect that share as a live one.
				if (current.host.stopped) {
					await this.#stopShare("share already ended");
					return {
						hosting: false,
						...(this.#lastShareEnd ? { lastEnd: this.#lastShareEnd } : {}),
						...(this.#lastShareWarning ? { warning: this.#lastShareWarning } : {}),
					};
				}
				return {
					hosting: true,
					// Scope and transport are part of the answer: a reopened
					// dialog must be able to render which share is live.
					mode: current.mode,
					sessionId: current.sessionId ?? null,
					exposure: current.exposure,
					health: current.health ?? current.transport.exposureStatus,
					// Who is actually watching: the share panel renders this list,
					// which is the only way to tell an idle share from one with a
					// peer connected (and whether that peer may prompt).
					participants: current.host.participants.map(p => ({
						name: p.name,
						role: p.role,
						readOnly: p.readOnly === true,
					})),
					devices: current.host.deviceList(),
					link: current.host.link,
					webLink: current.host.webLink,
					...(current.transport.shareExpiresAt ? { expiresAt: current.transport.shareExpiresAt } : {}),
					...(current.warning ? { warning: current.warning } : {}),
				};
			}
			case "remote-access.gateway.status": {
				this.#ensureGatewayGrantsPersistence();
				return {
					enabled: this.#webUrl !== null && this.#webSurface === "desktop",
					url: this.#webUrl,
					surface: this.#webSurface,
					devices: this.#gatewayGrants.list(),
				};
			}
			case "remote-access.grant.create": {
				this.#ensureGatewayGrantsPersistence();
				const p = (params ?? {}) as { name?: string; scope?: "owner" | "viewer"; ttlMinutes?: number };
				if (typeof p.name !== "string" || !p.name.trim()) throw new Error("device name required");
				return this.#gatewayGrants.createGrant({
					name: p.name,
					scope: p.scope === "viewer" ? "viewer" : "owner",
					ttlMinutes: p.ttlMinutes,
				});
			}
			case "remote-access.grant.list": {
				this.#ensureGatewayGrantsPersistence();
				return { grants: this.#gatewayGrants.list() };
			}
			case "remote-access.grant.revoke": {
				this.#ensureGatewayGrantsPersistence();
				const p = (params ?? {}) as { grantId?: string };
				if (!p.grantId) throw new Error("grantId required");
				const disconnected = this.#gatewayGrants.revoke(p.grantId);
				return { ok: true, disconnected, grants: this.#gatewayGrants.list() };
			}
			case "remote-access.devices": {
				this.#ensureGatewayGrantsPersistence();
				const legacy = (await this.#resolveDeviceDirectory()).list();
				return { devices: [...this.#gatewayGrants.list(), ...legacy] };
			}
			case "remote-access.revokeDevice": {
				this.#ensureGatewayGrantsPersistence();
				const p = (params ?? {}) as { deviceId?: string };
				if (!p.deviceId) throw new Error("deviceId required");
				if (p.deviceId.startsWith("gw_") || this.#gatewayGrants.has(p.deviceId)) {
					const disconnected = this.#gatewayGrants.revoke(p.deviceId);
					const legacy = await this.#resolveDeviceDirectory();
					return { ok: true, disconnected, devices: [...this.#gatewayGrants.list(), ...legacy.list()] };
				}
				const directory = await this.#resolveDeviceDirectory();
				const disconnected = this.#collab?.host.revokeDevice(p.deviceId) ?? directory.revoke(p.deviceId).length;
				return { ok: true, disconnected, devices: [...this.#gatewayGrants.list(), ...directory.list()] };
			}
			case "collab.pair.generate":
			case "remote-access.pair.generate": {
				// 6-digit pair code for the mobile app. The GUI shows it next
				// to the QR; the app resolves it against the LAN pair endpoint
				// (pair.resolve) to fetch the full collab link.
				if (!this.#collab) throw new Error("start sharing first (collab.start)");
				const webLink = this.#collab.host.webLink;
				if (!webLink) throw new Error("no collab link yet — refresh the share");
				const { code, expiresAt } = this.#pairCodes.mint(webLink);
				await this.#ensurePairServer();
				if (this.#pairWsError) throw new Error(`pair endpoint unavailable: ${this.#pairWsError}`);
				return {
					code,
					expiresInSeconds: Math.round((expiresAt - Date.now()) / 1000),
					lanPort: PAIR_PORT,
					lanHost: this.#pairLanHost(),
				};
			}
			case "remote-access.pair.pending": {
				const p = (params ?? {}) as { ensureEndpoint?: boolean };
				if (p.ensureEndpoint) {
					await this.#ensurePairServer();
				}
				return { requests: this.#pairRequests.listPending() };
			}
			case "remote-access.pair.decide": {
				const p = (params ?? {}) as { requestId?: unknown; approve?: unknown };
				const requestId = typeof p.requestId === "string" ? p.requestId.trim() : "";
				if (!requestId) throw new Error("requestId required");
				const pending = this.#pairRequests.get(requestId);
				if (!pending) {
					this.#services.get<EventService>("events").broadcastPairRequestChanged({
						action: "resolved",
						requestId,
						status: "expired",
					});
					return { ok: false, status: "expired" };
				}
				if (!p.approve) {
					this.#pairRequests.resolve(requestId, { status: "rejected" });
					this.#services.get<EventService>("events").broadcastPairRequestChanged({
						action: "resolved",
						requestId,
						status: "rejected",
					});
					return { ok: true, status: "rejected" };
				}
				let webLink =
					this.#collab && !this.#collab.host.stopped && this.#collab.host.webLink
						? this.#collab.host.webLink
						: undefined;
				if (!webLink) {
					const started = (await this.handle(
						"remote-access.start",
						{ mode: "workspace", exposure: "lan" },
						conn,
					)) as { webLink?: string };
					webLink = started?.webLink;
				}
				if (!webLink) throw new Error("failed to start LAN share for pairing");
				const resolved = this.#pairRequests.resolve(requestId, { status: "approved", webLink });
				if (!resolved) {
					this.#services.get<EventService>("events").broadcastPairRequestChanged({
						action: "resolved",
						requestId,
						status: "expired",
					});
					return { ok: false, status: "expired" };
				}
				this.#services.get<EventService>("events").broadcastPairRequestChanged({
					action: "resolved",
					requestId,
					status: "approved",
				});
				return { ok: true, status: "approved", webLink };
			}
			case "channels.list": {
				return this.#channels.list();
			}
			case "channels.create": {
				const p = (params ?? {}) as {
					platform?: string;
					label?: string | null;
					botId?: string | null;
					config?: Record<string, unknown>;
					start?: boolean;
				};
				if (!p.platform?.trim()) throw new Error("channels.create needs platform");
				const id = this.#channels.nextInstanceId(p.platform.trim()) as ChannelKind;
				const opts: { botId?: string | null; label?: string | null } = {};
				if ("botId" in p) opts.botId = p.botId;
				if ("label" in p) opts.label = p.label;
				this.#channels.configure(id, p.config ?? {}, Object.keys(opts).length > 0 ? opts : undefined);
				try {
					const status = p.start
						? await this.#channels.start(id, Object.keys(opts).length > 0 ? opts : undefined)
						: undefined;
					return { id, ...(status ? { status } : {}) };
				} finally {
					this.#services.get<EventService>("events").broadcastChannelsChanged();
				}
			}
			case "channels.configure": {
				const p = (params ?? {}) as {
					kind: string;
					config?: Record<string, unknown>;
					botId?: string | null;
					label?: string | null;
				};
				const opts: { botId?: string | null; label?: string | null } = {};
				if ("botId" in p) opts.botId = p.botId;
				if ("label" in p) opts.label = p.label;
				this.#channels.configure(
					p.kind as ChannelKind,
					p.config ?? {},
					Object.keys(opts).length > 0 ? opts : undefined,
				);
				this.#services.get<EventService>("events").broadcastChannelsChanged();
				return { ok: true };
			}
			case "channels.start": {
				const p = (params ?? {}) as { kind: string; botId?: string | null; label?: string | null };
				const opts: { botId?: string | null; label?: string | null } = {};
				if ("botId" in p) opts.botId = p.botId;
				if ("label" in p) opts.label = p.label;
				try {
					return await this.#channels.start(
						p.kind as ChannelKind,
						Object.keys(opts).length > 0 ? opts : undefined,
					);
				} finally {
					this.#services.get<EventService>("events").broadcastChannelsChanged();
				}
			}
			case "channels.stop": {
				const p = (params ?? {}) as { kind: string };
				try {
					return await this.#channels.stop(p.kind as ChannelKind);
				} finally {
					this.#services.get<EventService>("events").broadcastChannelsChanged();
				}
			}
			case "channels.pairing.list": {
				return this.#channelAccess.listPending();
			}
			case "channels.pairing.approve": {
				const p = (params ?? {}) as { kind?: string; code?: string };
				if (!p.kind || !p.code) throw new Error("channels.pairing.approve needs kind and code");
				const result = this.#channelAccess.approve(p.kind, p.code);
				if (result.ok) {
					void this.#channelHandler
						.replayPendingMessage(p.kind, result.senderId, this.#botNameForChannel(p.kind as ChannelKind))
						.catch(() => {});
				}
				this.#services.get<EventService>("events").broadcastChannelsChanged();
				return result;
			}
			case "channels.pairing.reject": {
				const p = (params ?? {}) as { kind?: string; code?: string };
				if (!p.kind || !p.code) throw new Error("channels.pairing.reject needs kind and code");
				const result = this.#channelAccess.reject(p.kind, p.code);
				if (result.ok) {
					this.#channelHandler.discardPendingMessage(p.kind, result.senderId);
				}
				this.#services.get<EventService>("events").broadcastChannelsChanged();
				return result;
			}
			case "channels.access.list": {
				const p = (params ?? {}) as { kind?: string };
				return {
					paired: this.#channelAccess.listPaired(p.kind),
					names: this.#channelAccess.listPairedNames(p.kind),
				};
			}
			case "channels.testMessage": {
				const p = (params ?? {}) as { kind?: string; to?: string };
				if (!p.kind) throw new Error("channels.testMessage needs kind");
				const kind = p.kind as ChannelKind;
				const target = p.to?.trim() || this.#channelAccess.listPaired(kind)[kind]?.[0];
				if (!target) return { ok: false, reason: "no_recipient" };
				try {
					await this.#channelHandler.sendTestPing(kind, target, this.#botNameForChannel(kind));
					return { ok: true };
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					if (msg.includes("needs an inbound message")) {
						return { ok: false, reason: "needs_inbound" };
					}
					return { ok: false, reason: "error", error: msg };
				}
			}
			case "channels.access.revoke": {
				const p = (params ?? {}) as { kind?: string; senderId?: string };
				if (!p.kind || !p.senderId) throw new Error("channels.access.revoke needs kind and senderId");
				const result = { ok: this.#channelAccess.revokePaired(p.kind, p.senderId) };
				this.#services.get<EventService>("events").broadcastChannelsChanged();
				return result;
			}
			case "channels.feishu.registerStart": {
				const p = (params ?? {}) as {
					edition?: string;
					botId?: string;
					botName?: string;
					channelId?: string;
					label?: string;
					createNew?: boolean;
				};
				const edition: FeishuEdition = p.edition === "lark" ? "lark" : "feishu";
				return this.#feishuRegistration.start({
					edition,
					...(p.botId ? { botId: p.botId } : {}),
					...(p.botName ? { botName: p.botName } : {}),
					...(p.channelId ? { channelId: p.channelId } : {}),
					...(p.label ? { label: p.label } : {}),
					...(p.createNew ? { createNew: p.createNew } : {}),
				});
			}
			case "channels.feishu.registerStatus": {
				const p = (params ?? {}) as { id?: string };
				if (!p.id) throw new Error("channels.feishu.registerStatus needs id");
				return this.#feishuRegistration.status(p.id);
			}
			case "channels.feishu.registerCancel": {
				const p = (params ?? {}) as { id?: string };
				this.#feishuRegistration.cancel(p.id);
				return { ok: true };
			}
			case "channels.unlink": {
				// 解绑: stop + drop persisted config/credentials (GUI confirm
				// dialog sits in front of this — the next start needs a fresh
				// login/QR scan).
				const p = (params ?? {}) as { kind: string };
				try {
					return await this.#channels.unlink(p.kind as ChannelKind);
				} finally {
					this.#services.get<EventService>("events").broadcastChannelsChanged();
				}
			}
			case "channels.plugins": {
				return BUILTIN_PLUGINS.map(p => ({ ...p, registered: true })).concat(
					(await loadChannelPlugins(this.#channelPluginDir)).map(({ plugin, origin }) => ({
						kind: plugin.kind,
						label: plugin.label,
						description: plugin.description,
						origin,
						registered: this.#channels.kinds().includes(plugin.kind),
					})),
				);
			}
			case "channels.reloadPlugins": {
				// Hot-plug: rescan the plugin directory; new files register,
				// removed files unregister (running adapters stop first).
				await this.#loadChannelPlugins();
				return { ok: true };
			}
			case "import.agents": {
				// List importable agent sources without touching their session
				// stores (import.agents → pick agent → import.sources scan →
				// import.session). The picker must be able to render the agent
				// list without scanning anything on entry.
				return foreignSessionSources().map(source => ({
					source,
					name: foreignSessionSourceName(source),
				}));
			}
			case "import.sources": {
				// Enumerate foreign agent sessions with a bounded listing
				// (import.agents → pick agent → import.sources scan →
				// import.session). Only the requested sources are scanned —
				// the UI scans on explicit button click, not on entry.
				const p = (params ?? {}) as { sources?: string[] };
				const all = foreignSessionSources();
				const want: ForeignSessionSource[] =
					Array.isArray(p.sources) && p.sources.length > 0 ? (p.sources as ForeignSessionSource[]) : all;
				for (const source of want) {
					if (!all.includes(source)) throw new Error(`unknown import source: ${source}`);
				}
				const sources = await Promise.all(
					want.map(async source => {
						let sessions: ForeignSessionInfo[] = [];
						const store = createForeignSessionStore(source);
						try {
							sessions = await store.list();
						} catch {
							sessions = [];
						} finally {
							store.close?.();
						}
						// One ledger read per source; a recorded copy whose file was
						// deleted is treated as not imported, so it can be restored.
						const ledger = await loadImportLedger();
						return {
							source,
							name: foreignSessionSourceName(source),
							// The picker shows every session: a cap here silently hid the
							// rest of a large store, so a 455-session agent looked like
							// 100 unrelated rows.
							count: sessions.length,
							sessions: sessions.map(s =>
								foreignSessionRow(s, importedRecord(ledger, source, s.id, s.path)?.sessionId ?? null),
							),
						};
					}),
				);
				return sources.filter(s => s.count > 0);
			}
			case "import.session": {
				const p = (params ?? {}) as { source: string; id: string; cwd?: string };
				const source = p.source as ForeignSessionSource;
				if (!foreignSessionSources().includes(source)) throw new Error(`unknown import source: ${source}`);
				const store = createForeignSessionStore(source);
				const sessions = await store.list();
				// Path first: two sources can reuse an id (Kimi names every agent's
				// file the same), so an id alone may resolve to another session.
				const match =
					sessions.find(s => s.path === p.id) ??
					sessions.find(s => s.id === p.id) ??
					sessions.find(s => s.path.endsWith(p.id));
				if (!match) throw new Error(`session not found in ${source}: ${p.id}`);
				// Idempotent: a second import of the same foreign session returns
				// the existing copy instead of duplicating it. A copy whose file
				// was deleted is not treated as imported.
				const ledger = await loadImportLedger();
				const already = importedRecord(ledger, source, match.id, match.path);
				if (already) {
					store.close?.();
					return {
						ok: true,
						skipped: true,
						sessionId: already.sessionId,
						sessionFile: already.sessionFile,
						source,
						sourceId: match.id,
					};
				}
				const imported = await persistForeignSession(store, match, {
					fallbackCwd: p.cwd ?? this.#host.cwd() ?? undefined,
					suppressBreadcrumb: true,
				});
				store.close?.();
				const sessionFile = imported.getSessionFile();
				const sessionId = imported.getSessionId();
				await imported.close();
				if (!sessionFile) throw new Error("failed to persist imported session");
				await recordImportedSession({
					source,
					sourceId: match.id,
					sourcePath: match.path,
					sessionId,
					sessionFile,
					importedAt: Date.now(),
				});
				// sessionId: the GUI's import dialog groups imported sessions by
				// workspace into editable custom groups — it needs the NEW id.
				return { ok: true, skipped: false, sessionId, sessionFile, source, sourceId: match.id };
			}
			case "migrate.dirs": {
				// Data-migration tab: surface the directories a backup must cover.
				return { agentDir: getAgentDir(), daemonDir: SOCKET_DIR };
			}
			case "session.delete": {
				// Permanently remove a session (journal + materialized tables).
				// Refuses live sessions — close them first. Mirrors the TUI
				// delete; workspace files are never touched.
				const p = (params ?? {}) as { sessionId: string };
				if (typeof p.sessionId !== "string" || !p.sessionId) {
					throw new Error("sessionId required");
				}
				this.#channelTurnRouter.clearSession(p.sessionId);
				await this.#host.deleteSession(p.sessionId);
				return { ok: true };
			}
			case "session.abort": {
				// TUI Esc parity: stop the running agent turn in a live
				// session. Desktop GUI Composer stop calls this.
				// `clearQueue` (GUI user-stop callers pass it): dequeue user
				// messages BEFORE the abort — the same order as the TUI Esc
				// path (`restoreQueuedMessagesToEditor` clears, then aborts).
				// Without it, abort()'s post-abort stranded-message drain
				// auto-resumes a queued STEER into a fresh turn under the old
				// leaf: the stop reads as ignored, and a following tree op
				// (撤回/编辑 branchAt) waits on a run the user already stopped
				// and fails SESSION_BUSY. The dequeued user messages ride the
				// response (`restored`) so the caller can put the text back
				// into its composer instead of losing it. Callers that stop
				// a session they do not own the composer for (peer/workspace
				// stop) omit the flag and keep the legacy drain behaviour.
				const p = (params ?? {}) as { sessionId: string; clearQueue?: boolean };
				const live = this.#host.get(p.sessionId) ?? (await this.#host.activate(p.sessionId).catch(() => null));
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const restored = p.clearQueue === true ? live.agentSession.clearQueue({ forInterrupt: true }) : undefined;
				// Stop goal continuation before aborting: the aborted run's own
				// agent_end must not schedule another goal turn.
				live.goalController.stopForHostAbort();
				// Canonical label (not a "user interrupt" literal): abort() matches
				// it exactly, so only this form sets the UserInterrupt flag — which
				// is what suppresses advisor auto-resume and renders the transcript's
				// interrupt card. A near-miss string reads as a generic abort.
				await live.agentSession.abort({ reason: USER_INTERRUPT_LABEL });
				return restored ? { ok: true, restored } : { ok: true };
			}
			case "session.cancel": {
				const p = (params ?? {}) as { stream: string };
				this.#host.unsubscribeAll(p.stream);
				return { ok: true };
			}
			case "helper.stop": {
				const p = (params ?? {}) as { helperId?: string; sessionId?: string };
				return this.#host.stopHelper(p);
			}
			case "models.list": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").list(params ?? {});
			}
			case "session.setModel": {
				const p = (params ?? {}) as { sessionId: string; model: { id: string; name?: string; provider?: string } };
				if (!p.model?.id) throw new Error("model.id required");
				const live = this.#host.get(p.sessionId);
				if (live) {
					// ACP / local-agent bound session: forward model selection
					// directly to the live driver instead of failing on the
					// built-in catalog lookup.
					if (live.engine && (p.model.provider === "local" || !p.model.provider)) {
						const applied = (await this.#host.syncLocalSessionModel?.(p.sessionId, p.model.id)) ?? false;
						return { ok: true, applied };
					}
					// setModelTemporary resolves the model by id from the registry.
					// Same bare id can be served by several providers (opencode-go
					// vs opencode-zen both offering deepseek-v4-flash) — the
					// provider qualifier picks the exact one. The resolver is
					// case-insensitive and handles alias/variant forms; it returns
					// undefined on no match, so a stale provider throws below
					// instead of silently landing on another provider's model.
					const models = live.agentSession.getAvailableModels();
					const model = p.model.provider
						? resolveProviderModelReference(p.model.provider, p.model.id, models)
						: models.find(m => m.id === p.model.id);
					if (!model) throw new Error(`Unknown model: ${p.model.id}`);
					// Pure generation endpoints (agnes-image-*, gpt-image-*, dall-e,
					// flux, / agnes-video-*, veo, sora, …) respond to
					// /v1/images/generations or /v1/videos, not the chat/messages
					// loop — selecting one as the session model just yields a 400
					// ("… is an image model. Use /v1/images/generations."). Reject
					// here so a non-GUI caller can't bypass the selector filter.
					// Multimodal *understanding* models (vision/video input) must
					// still pass: those set image/video flags, not imageGen/videoGen.
					const caps = resolveModelCapabilities(model.id, model.input);
					if (caps.imageGen || caps.videoGen) {
						throw new Error(
							`Model ${model.id} is a ${caps.imageGen ? "image" : "video"} generation endpoint, not a chat model`,
						);
					}
					await live.agentSession.setModelTemporary(model);
					return { ok: true };
				}
				// History session: persist the choice on the snapshot header — it
				// applies when the session is next continued (resume picks it up).
				// Provider qualifier must win: opencode-go and b-ai both serve
				// "deepseek-v4-flash-vision-exp", so a bare-id find would persist
				// whichever provider lists first and the resumed session would
				// silently switch providers. Only fall back to bare id when the
				// caller sent no provider.
				const registry = await this.#host.ensureRegistry();
				const available = registry?.getAvailable() ?? [];
				const model = p.model.provider
					? resolveProviderModelReference(p.model.provider, p.model.id, available)
					: available.find(m => m.id === p.model.id);
				if (!model) throw new Error(`Unknown model: ${p.model.id}`);
				// Same generation-endpoint gate as the live-session branch above
				// (history header persistence must not pin an image/video generator).
				const caps = resolveModelCapabilities(model.id, model.input);
				if (caps.imageGen || caps.videoGen) {
					throw new Error(
						`Model ${model.id} is a ${caps.imageGen ? "image" : "video"} generation endpoint, not a chat model`,
					);
				}
				if (
					!(await this.#host.ensurePersistedHeaderPatch(p.sessionId, {
						model: `${model.provider}/${model.id}`,
						modelMeta: {
							id: model.id,
							name: model.name,
							provider: model.provider,
							contextWindow: model.contextWindow ?? undefined,
						},
					}))
				) {
					throw new Error(`Unknown session: ${p.sessionId}`);
				}
				return { ok: true, persisted: true };
			}
			case "session.setThinkingLevel": {
				// Switch the session's thinking effort (minimal…max; undefined/off =
				// off). Mirrors the TUI /model thinking binding.
				const p = (params ?? {}) as { sessionId: string; thinkingLevel?: string | null };
				const rawLevel = typeof p.thinkingLevel === "string" ? p.thinkingLevel.trim() : "";
				const level = !rawLevel || rawLevel === "off" ? undefined : rawLevel;
				if (level !== undefined && !["minimal", "low", "medium", "high", "xhigh", "max", "auto"].includes(level)) {
					throw new Error(`Unknown thinking level: ${level}`);
				}
				const live = this.#host.get(p.sessionId);
				if (live) {
					// "auto" rides through to ModelControls, which maps it to the
					// AUTO_THINKING sentinel (per-model default effort).
					(live.agentSession.setThinkingLevel as (l: string | undefined) => void)(level);
					if (live.engine) {
						await this.#host.syncLocalSessionEffort?.(p.sessionId, level === "auto" ? undefined : level);
					}
					return { ok: true };
				}
				// History session: persist `"off"` explicitly when cleared so reads do
				// not fall back to model/global defaults.
				if (!(await this.#host.ensurePersistedHeaderPatch(p.sessionId, { thinkingLevel: level ?? "off" }))) {
					throw new Error(`Unknown session: ${p.sessionId}`);
				}
				return { ok: true, persisted: true };
			}
			case "session.setMode": {
				// Retired spelling of `agentPresets.select`, kept because an older
				// client may still call it. Delegating rather than reimplementing is
				// the point: this case used to carry a second copy of the switch, and
				// the two drifted (one persisted `modeId`, the other `agentPreset`).
				const p = (params ?? {}) as { sessionId?: string; modeId?: string | null };
				if (typeof p.sessionId === "string" && typeof p.modeId === "string" && p.modeId.trim()) {
					const live = this.#host.get(p.sessionId);
					if (live?.engine) {
						const applied = (await this.#host.syncLocalSessionMode?.(p.sessionId, p.modeId.trim())) ?? false;
						if (applied) return { ok: true, modeId: p.modeId.trim(), appliedToLocalAgent: true };
					}
				}
				return this.#services.get<PresetsService>("presets").selectAgentPreset({
					sessionId: p.sessionId,
					agentPreset: p.modeId ?? null,
				});
			}
			case "session.getEngine": {
				return this.#services.get<SessionService>("session-tree").getEngine(params);
			}
			case "session.setEngine": {
				return this.#services.get<SessionService>("session-tree").setEngine(params);
			}
			case "session.setDesignSystem": {
				// M3 §3:会话内选中/清除设计体系(GUI 设计体系选择器的写通道)。
				// designSystemId 必须先命中注册表(builtin + 扩展),未知 id
				// fail-fast——persisting 一个悬空的 id 会让后续 rebuild 静默不注入,
				// GUI 还以为选中成功。live 会话写共享 metadata 状态并立即重建
				// base prompt(design-system 区块随下一次模型调用生效);
				// 历史会话走读-合并-写:persistHeaderPatch 整体替换
				// projectMetadata,直接写会丢掉创建面其它键。两侧都尽力镜像
				// `<cwd>/.musepi/project.json`(失败不阻断,权威侧已落盘)。
				// designSystemId: null/缺省 = 清除选中。
				const p = (params ?? {}) as { sessionId: string; designSystemId?: string | null };
				if (typeof p.sessionId !== "string" || !p.sessionId) throw new Error("sessionId required");
				const designSystemId = p.designSystemId ?? null;
				if (designSystemId !== null && !getDesignSystem(designSystemId)) {
					throw new Error(`Unknown design system: ${designSystemId}`);
				}
				const applyDesignSystemKey = (previous: Record<string, unknown> | null): Record<string, unknown> | null => {
					const merged: Record<string, unknown> = { ...(previous ?? {}) };
					if (designSystemId === null) {
						delete merged.designSystemId;
					} else {
						merged.designSystemId = designSystemId;
					}
					return Object.keys(merged).length > 0 ? merged : null;
				};
				const live = this.#host.get(p.sessionId);
				if (live) {
					await live.agentSession.setDesignSystemId(designSystemId);
					const projectMetadata = applyDesignSystemKey(live.agentSession.getProjectMetadata());
					if (!this.#host.persistHeaderPatch(p.sessionId, { projectMetadata })) {
						logger.warn("session.setDesignSystem: failed to persist projectMetadata to session header", {
							sessionId: p.sessionId,
						});
					}
					writeProjectMirror(live.cwd, projectMetadata ?? {}).catch(error => {
						logger.warn("session.setDesignSystem: project metadata mirror write failed", {
							cwd: live.cwd,
							error: String(error),
						});
					});
					return { ok: true };
				}
				// History session: read-merge-write against the persisted snapshot
				// header (readProjectMetadata returns null for unknown sessions).
				const existing = this.#host.readProjectMetadata(p.sessionId);
				if (!existing) throw new Error(`Unknown session: ${p.sessionId}`);
				const projectMetadata = applyDesignSystemKey(existing.metadata);
				if (!this.#host.persistHeaderPatch(p.sessionId, { projectMetadata })) {
					throw new Error(`Unknown session: ${p.sessionId}`);
				}
				if (existing.cwd) {
					writeProjectMirror(existing.cwd, projectMetadata ?? {}).catch(error => {
						logger.warn("session.setDesignSystem: project metadata mirror write failed", {
							cwd: existing.cwd,
							error: String(error),
						});
					});
				}
				return { ok: true, persisted: true };
			}
			case "voice.speakerStatus": {
				return this.#services.get<VoiceService>("voice").speakerStatus();
			}
			case "voice.speakerEnrollmentStart": {
				return this.#services.get<VoiceService>("voice").speakerEnrollmentStart();
			}
			case "voice.speakerEnrollmentAdd": {
				return this.#services.get<VoiceService>("voice").speakerEnrollmentAdd(params);
			}
			case "voice.speakerEnrollmentFinish": {
				return this.#services.get<VoiceService>("voice").speakerEnrollmentFinish(params);
			}
			case "voice.speakerEnrollmentCancel": {
				return this.#services.get<VoiceService>("voice").speakerEnrollmentCancel();
			}
			case "voice.speakerDelete": {
				return this.#services.get<VoiceService>("voice").speakerDelete();
			}
			case "voice.frontendProcess": {
				return this.#services.get<VoiceService>("voice").frontendProcess(params);
			}
			case "voice.frontendStreamStart": {
				return this.#services.get<VoiceService>("voice").frontendStreamStart(params);
			}
			case "voice.frontendStreamAudio": {
				return this.#services.get<VoiceService>("voice").frontendStreamAudio(params);
			}
			case "voice.frontendStreamStop": {
				return this.#services.get<VoiceService>("voice").frontendStreamStop(params);
			}
			case "voice.frontendStreamCancel": {
				return this.#services.get<VoiceService>("voice").frontendStreamCancel(params);
			}
			case "voiceCall.start": {
				return this.#services.get<VoiceCallService>("voiceCall").startCall(params);
			}
			case "voiceCall.status": {
				return this.#services.get<VoiceCallService>("voiceCall").status(params);
			}
			case "voiceCall.setMute": {
				return this.#services.get<VoiceCallService>("voiceCall").setMute(params);
			}
			case "voiceCall.setSpeakerMute": {
				return this.#services.get<VoiceCallService>("voiceCall").setSpeakerMute(params);
			}
			case "voiceCall.appendTranscript": {
				return this.#services.get<VoiceCallService>("voiceCall").appendTranscript(params);
			}
			case "voiceCall.summarizeSpoken": {
				return this.#services.get<VoiceCallService>("voiceCall").summarizeSpoken(params);
			}
			case "voiceCall.end": {
				return this.#services.get<VoiceCallService>("voiceCall").endCall(params);
			}
			case "voiceCall.rate": {
				return this.#services.get<VoiceCallService>("voiceCall").rate(params);
			}
			case "stt.modelStatus": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").sttModelStatus(params ?? {});
			}
			case "stt.modelDelete": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").sttModelDelete(params ?? {});
			}
			case "stt.modelDownload": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").sttModelDownload(params ?? {});
			}
			case "stt.transcribe": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").sttTranscribe(params ?? {});
			}
			case "stt.historyAdd": {
				return this.#services.get<SpeechService>("speech").sttHistoryAdd(params ?? {});
			}
			case "stt.historyList": {
				return this.#services.get<SpeechService>("speech").sttHistoryList(params ?? {});
			}
			case "stt.historyDelete": {
				return this.#services.get<SpeechService>("speech").sttHistoryDelete(params ?? {});
			}
			case "stt.historyClear": {
				return this.#services.get<SpeechService>("speech").sttHistoryClear();
			}
			case "stt.cloudStatus": {
				return this.#services.get<SpeechService>("speech").sttCloudStatus(params ?? {});
			}
			case "stt.cloudTest": {
				return this.#services.get<SpeechService>("speech").sttCloudTest(params ?? {});
			}
			case "tts.rewrite": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").ttsRewrite(params ?? {});
			}
			case "tts.synthesize": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").ttsSynthesize(params ?? {});
			}
			case "tts.modelStatus": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").ttsModelStatus(params ?? {});
			}
			case "tts.modelDelete": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").ttsModelDelete(params ?? {});
			}
			case "tts.modelDownload": {
				// 实现归 SpeechService（语音模型下载/识别/合成语义不变）。
				return this.#services.get<SpeechService>("speech").ttsModelDownload(params ?? {});
			}
			case "voice.runtimeStatus": {
				return this.#services.get<SpeechService>("speech").voiceRuntimeStatus(params ?? {});
			}
			case "voice.runtimeRestart": {
				return this.#services.get<SpeechService>("speech").voiceRuntimeRestart();
			}
			case "terminal.open": {
				// 实现归 TerminalService（pty 生命周期语义不变）。
				return this.#services
					.get<TerminalService>("terminal")
					.open(
						(params ?? {}) as { cwd?: string; cols?: number; rows?: number; sessionId?: string; title?: string },
						conn,
					);
			}
			case "terminal.attach": {
				return this.#services.get<TerminalService>("terminal").attach((params ?? {}) as { id: string }, conn);
			}
			case "terminal.detach": {
				return this.#services.get<TerminalService>("terminal").detach((params ?? {}) as { id: string }, conn);
			}
			case "terminal.input": {
				return this.#services
					.get<TerminalService>("terminal")
					.input((params ?? {}) as { id: string; data?: string; typed?: boolean });
			}
			case "terminal.resize": {
				return this.#services
					.get<TerminalService>("terminal")
					.resize((params ?? {}) as { id: string; cols?: number; rows?: number });
			}
			case "terminal.close": {
				return this.#services.get<TerminalService>("terminal").close((params ?? {}) as { id: string });
			}
			case "terminal.list": {
				return this.#services.get<TerminalService>("terminal").list((params ?? {}) as { sessionId?: string });
			}
			case "terminal.read": {
				return this.#services
					.get<TerminalService>("terminal")
					.read((params ?? {}) as { id?: string; maxChars?: number });
			}
			case "terminal.handBack": {
				return this.#services
					.get<TerminalService>("terminal")
					.handBack((params ?? {}) as { id: string; confirmed?: boolean });
			}
			case "agents.list": {
				return this.#services.get<AgentsService>("agents").list();
			}
			case "agents.kill": {
				return this.#services.get<AgentsService>("agents").kill((params ?? {}) as { agentId?: unknown });
			}
			case "agents.detach": {
				return this.#services.get<AgentsService>("agents").detach((params ?? {}) as { agentId?: unknown });
			}
			case "agents.revive": {
				return this.#services.get<AgentsService>("agents").revive((params ?? {}) as { agentId?: unknown });
			}
			case "agents.chat": {
				return this.#services.get<AgentsService>("agents").chat(
					(params ?? {}) as {
						agentId?: unknown;
						text?: unknown;
					},
				);
			}
			case "agents.transcript": {
				return this.#services.get<AgentsService>("agents").transcript(
					(params ?? {}) as {
						agentId?: unknown;
						parentSessionId?: unknown;
						fromByte?: unknown;
					},
				);
			}
			case "commands.list": {
				// Slash-command catalog for one surface: the TUI dispatches its own
				// registry, ACP advertises its text-mode slice, and the GUI asks for
				// `surface: "gui"` here. `surfaces` is declared on each command (or
				// derived from its handlers), so a GUI panel command and a terminal
				// dashboard are decided at the command definition — not by the
				// client guessing from handler presence. `tuiOnly` stays on the wire
				// for older clients that still read it.
				const paramsSurface =
					typeof params === "object" && params !== null ? (params as { surface?: unknown }).surface : undefined;
				const surface = paramsSurface === "acp" ? "acp" : "gui";
				const { BUILTIN_SLASH_COMMANDS_INTERNAL } = await import("../slash-commands/builtin-registry");
				const { commandSurfaces, servesSurface } = await import("../slash-commands/surfaces");
				const { getSkillSlashCommandName } = await import("../extensibility/skills");
				const list: {
					name: string;
					description?: string;
					subcommands?: { name: string; description?: string }[];
					kind: "command" | "skill";
					category: string;
					tuiOnly: boolean;
					surfaces: readonly string[];
				}[] = BUILTIN_SLASH_COMMANDS_INTERNAL.filter(c => servesSurface(c, surface)).map(c => ({
					name: c.name,
					description: c.description,
					subcommands: c.subcommands?.map((sc: { name: string; description?: string }) => ({
						name: sc.name,
						description: sc.description,
					})),
					kind: "command",
					category: slashCommandCategory(c.name),
					tuiOnly: !commandSurfaces(c).includes("gui"),
					surfaces: commandSurfaces(c),
				}));
				// Inline extensions (pi.registerCommand at session bootstrap —
				// autoresearch, task-card style) register into the SESSION's
				// runtime, which a session-less RPC cannot see; their command
				// surface is statically known, so the GUI-relevant ones are
				// declared here. autoresearch runs through session.prompt, which
				// the session routes to its own extension commands.
				const inlineExtensionCommands: ReadonlyArray<{ name: string; description?: string }> = [
					{
						name: "autoresearch",
						description: "Toggle builtin autoresearch mode, or pass off / clear, or a goal message.",
					},
				];
				const seen = new Set(list.map(c => c.name));
				for (const cmd of inlineExtensionCommands) {
					if (seen.has(cmd.name)) continue;
					seen.add(cmd.name);
					list.push({
						name: cmd.name,
						description: cmd.description,
						kind: "command",
						category: slashCommandCategory(cmd.name),
						tuiOnly: false,
						surfaces: ["tui", "gui"],
					});
				}
				for (const cmd of await loadSlashCommands({ cwd: this.#host.cwd() })) {
					if (seen.has(cmd.name)) continue;
					seen.add(cmd.name);
					list.push({
						name: cmd.name,
						description: cmd.description,
						kind: "command",
						category:
							cmd._source?.level === "project"
								? "project"
								: cmd._source?.level === "native"
									? "builtin"
									: "user",
						tuiOnly: false,
						surfaces: ["tui", "acp", "gui"],
					});
				}
				for (const skill of await this.#services.get<MarketplaceService>("marketplace").getSkills()) {
					list.push({
						name: getSkillSlashCommandName({ name: skill.name }),
						description: skill.description,
						kind: "skill",
						// Second badge = discovery scope (project vs user).
						category: skill.source.split(":")[1] === "project" ? "project" : "user",
						// Skills are agent-side invocations — every surface can send them.
						tuiOnly: false,
						surfaces: ["tui", "acp", "gui"],
					});
				}
				return list;
			}
			case "session.reload": {
				// Kimi /reload parity: reload config/plugins/skills, re-read the
				// session file, and re-emit switch hooks. An active turn or a
				// running compaction owns the file, so reload only when idle.
				const p = (params ?? {}) as { sessionId?: unknown };
				const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
				if (!sessionId) throw new Error("sessionId required");
				// Two concurrent reloads would interleave abort/replaceMessages on
				// the same AgentSession and append two reminders.
				if (this.#reloadingSessions.has(sessionId)) throw new Error("Session is already reloading.");
				this.#reloadingSessions.add(sessionId);
				try {
					let live = this.#host.get(sessionId);
					if (!live) {
						// Kimi's reload resumes a closed session first. MusePi keeps
						// history sessions cold, so activate on demand instead of
						// failing a reload the user explicitly asked for.
						await this.#host.subscribe(sessionId, conn);
						live = this.#host.get(sessionId);
					}
					if (!live) throw new Error(`Session not live: ${sessionId}`);
					if (isLiveSessionBusy(live)) {
						throw new Error("Session is busy; finish the current turn before reloading.");
					}
					// Kimi's reload re-reads the project's directory set. MusePi's
					// registry is daemon-side, so reconcile here before the prompt
					// rebuild picks the set up. The merge is additive: directories a
					// session added on its own are never dropped by a reload, because
					// the session header cannot tell them apart from removed project
					// entries.
					const manager = live.agentSession.sessionManager;
					const cwd = manager.getCwd();
					const previousDirectories = manager.getAdditionalDirectories();
					const addedDirectories: string[] = [];
					try {
						const projectDirs = await this.#services
							.get<WorkspaceService>("workspaces")
							.safeDirectoriesForRoot(cwd);
						if (projectDirs.length > 0) {
							const merged = [...new Set([...previousDirectories, ...projectDirs])];
							if (merged.length !== previousDirectories.length) {
								await manager.setAdditionalDirectories(merged);
								addedDirectories.push(...merged.filter(directory => !previousDirectories.includes(directory)));
							}
						}
					} catch (error) {
						logger.warn("Failed to reconcile workspace directories on reload", {
							sessionId,
							error: String(error),
						});
					}
					const result = await live.agentSession.reloadFromDisk({
						added: addedDirectories,
						removed: [],
					});
					// Kimi refreshes plugin session-start state in every other live
					// session after a global plugin reload. Extensions are session-scoped
					// here, so re-running their session_start is the honest analogue;
					// busy sessions are skipped rather than interrupted.
					for (const other of this.#host.allSessions()) {
						if (other.sessionId === sessionId || isLiveSessionBusy(other)) continue;
						void other.agentSession.refreshSessionStart().catch(() => {});
					}
					return { ok: true, ...result };
				} finally {
					this.#reloadingSessions.delete(sessionId);
				}
			}
			case "session.rename": {
				// TUI /rename parity: user-set session title (journal label).
				const p = (params ?? {}) as { sessionId: string; title: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				if (!p.title?.trim()) throw new Error("title required");
				await live.agentSession.sessionManager.setSessionName(p.title.trim(), "user");
				return { ok: true };
			}
			case "session.retitle": {
				// Model-generated session title from the first user message
				// (reasons documented on host.retitle).
				const p = (params ?? {}) as { sessionId: string };
				if (!p.sessionId) throw new Error("sessionId required");
				return this.#host.retitle(p.sessionId);
			}
			case "session.slashCommand": {
				// TUI slash-command parity: execute a "/..." invocation
				// headlessly via the ACP dispatcher (same builtin registry
				// and handlers the TUI uses; only `handle`-backed commands
				// run — TUI-only entries like /login are reported).
				const p = (params ?? {}) as { sessionId: string; text: string };
				if (typeof p.text !== "string" || !p.text.startsWith("/")) throw new Error("slash command required");
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const session = live.agentSession;
				const outputs: string[] = [];
				// Skill command first (ACP parity): /skill:<name> is an
				// agent-side invocation, not a builtin.
				if (session.skillsSettings?.enableSkillCommands) {
					const parsed = parseSkillInvocation(p.text);
					if (parsed) {
						const skill = session.skills.find(candidate => candidate.name === parsed.name);
						if (!skill) {
							return { consumed: false, reason: "skill-not-found" };
						}
						const built = await buildSkillPromptMessage(skill, parsed.args, "user");
						await session.promptCustomMessage(
							{
								customType: SKILL_PROMPT_MESSAGE_TYPE,
								content: built.message,
								display: true,
								details: built.details,
								attribution: "user",
							},
							{ streamingBehavior: "steer" },
						);
						return { consumed: true, outputs };
					}
				}
				const builtinResult = await executeAcpBuiltinSlashCommand(p.text, {
					session,
					sessionManager: session.sessionManager,
					settings: session.settings,
					cwd: session.sessionManager.getCwd(),
					output: (output: string) => {
						outputs.push(output);
					},
					refreshCommands: () => {},
					reloadPlugins: async () => {
						// Mirrors the interactive /reload-plugins and /move
						// flows (ACP parity): invalidate plugin roots,
						// refresh discovery/capabilities/skills and the
						// session's file slash commands.
						const cwd = session.sessionManager.getCwd();
						const projectPath = await resolveActiveProjectRegistryPath(cwd);
						clearPluginRootsAndCaches(projectPath ? [projectPath] : undefined);
						await refreshAgentDiscovery(cwd);
						resetCapabilities();
						await session.refreshSkills();
						const fileCommands = await loadSlashCommands({ cwd });
						session.setSlashCommands(fileCommands);
					},
					notifyTitleChanged: async () => {},
					notifyConfigChanged: async () => {},
				});
				if (builtinResult === false) {
					// File-based slash commands (including Cordis plugin `commands/*.md`
					// discovered by `musepi-plugins`). Return the expanded prompt so the
					// client sends it through the normal user-turn pipeline.
					const fileCommands = await loadSlashCommands({ cwd: session.sessionManager.getCwd() });
					const expanded = expandSlashCommand(p.text, fileCommands);
					if (expanded !== p.text) {
						return { consumed: true, prompt: expanded, outputs };
					}
					// Not a builtin: try extension commands (pi.registerCommand —
					// autoresearch, task-card style). session.prompt routes
					// /-commands to them first; a command that fully handles
					// locally returns false. This is how a GUI session reaches
					// the same toggle the TUI offers.
					try {
						const handled = await session.prompt(p.text, { expandPromptTemplates: false });
						if (!handled) return { consumed: true, outputs };
					} catch {
						// Fall through to the unknown-command report below.
					}
					// Distinguish "known but terminal-only" (e.g. /login,
					// /quit) from "no such command" so the GUI can word the
					// message correctly.
					const parsed = parseSlashCommand(p.text);
					const cmd = parsed ? lookupBuiltinSlashCommand(parsed.name) : undefined;
					return { consumed: false, reason: cmd && !cmd.handle ? "tui-only" : "unknown" };
				}
				return {
					consumed: true,
					...(typeof builtinResult === "object" && "prompt" in builtinResult
						? { prompt: builtinResult.prompt }
						: {}),
					outputs,
				};
			}
			case "session.bashCommand": {
				// TUI !/!! parity: run a shell command headlessly. The result
				// is appended to the session transcript as a bashExecution
				// message (visible in the TUI; the GUI surfaces the summary
				// via the RPC response) and injected into the model context
				// unless the "!!" prefix excludes it — same semantics as the
				// TUI input controller and the shell mode.
				const p = (params ?? {}) as {
					sessionId: string;
					command: string;
					excludeFromContext?: boolean;
				};
				if (typeof p.command !== "string" || !p.command.startsWith("!")) {
					throw new Error("bash command required");
				}
				const excludeFromContext = p.excludeFromContext === true || p.command.startsWith("!!");
				const command = (excludeFromContext ? p.command.slice(2) : p.command.slice(1)).trim();
				if (!command) throw new Error("command required");
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const session = live.agentSession;
				if (session.isBashRunning) {
					throw new Error("A bash command is already running");
				}
				const result = await session.executeBash(command, undefined, {
					excludeFromContext,
					useUserShell: true,
				});
				// The BashRunner appended the bashExecution message to the
				// agent state (model context + SDK transcript) but emits no
				// wire events — the TUI renders it locally, while the GUI
				// transcript folds message_start/end events into its view.
				// Broadcast them so the shell card shows up live.
				const bashMsg = {
					role: "bashExecution" as const,
					command,
					output: result.output,
					exitCode: result.exitCode,
					cancelled: result.cancelled,
					truncated: result.truncated,
					timestamp: Date.now(),
					excludeFromContext,
				};
				live.publishWireEvent({ type: "message_start", message: bashMsg });
				live.publishWireEvent({ type: "message_end", message: bashMsg });
				// The GUI shows a one-line notice; cap the payload at a
				// tail slice so huge outputs don't bloat the RPC frame.
				const MAX_OUTPUT = 4000;
				const long = result.output.length > MAX_OUTPUT;
				return {
					command,
					excludeFromContext,
					exitCode: result.exitCode ?? null,
					cancelled: result.cancelled,
					truncated: result.truncated,
					totalLines: result.totalLines,
					outputTruncated: long,
					output: long ? `…${result.output.slice(-MAX_OUTPUT)}` : result.output,
				};
			}
			case "session.compact": {
				// TUI /compact parity: manual context compaction. The engine
				// gates preconditions itself (no summarizer model, nothing to
				// compact, already compacting) and throws on failure; the GUI
				// button surfaces the error via the standard RPC error path.
				const p = (params ?? {}) as { sessionId: string; instructions?: string; mode?: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const result = await live.agentSession.compact(
					p.instructions?.trim() ? p.instructions.trim() : undefined,
					p.mode ? { mode: p.mode as CompactMode } : undefined,
				);
				return {
					summary: result.summary,
					shortSummary: result.shortSummary ?? null,
					tokensBefore: result.tokensBefore,
				};
			}
			case "session.retry": {
				// TUI /retry parity: retry the last failed agent turn.
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const didRetry = await live.agentSession.retry();
				return { ok: didRetry };
			}
			case "session.todo": {
				// TUI /todo parity: mutate the session todo list. Tasks are
				// matched by exact content (the GUI panel clicks rows, no
				// fuzzy text matching needed). Persists exactly like the TUI
				// command — setTodoPhases + a user_todo_edit custom entry so
				// the transcript round-trips and survives compaction.
				const p = (params ?? {}) as {
					sessionId: string;
					op: "append" | "start" | "done" | "drop" | "rm";
					content?: string;
					phase?: string;
				};
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const { getLatestTodoPhasesFromEntries, USER_TODO_EDIT_CUSTOM_TYPE } = await import("../tools/todo");
				const manager = live.agentSession.sessionManager;
				const fromEntries = getLatestTodoPhasesFromEntries(manager.getBranch());
				const phases: TodoPhase[] = fromEntries.length > 0 ? fromEntries : live.agentSession.getTodoPhases();
				const content = p.content?.trim();
				switch (p.op) {
					case "append": {
						if (!content) throw new Error("content required");
						const target = p.phase?.trim();
						let phase = target !== undefined && target !== "" ? phases.find(x => x.name === target) : phases[0];
						if (!phase) {
							phase = { name: target || "Tasks", tasks: [] };
							phases.push(phase);
						}
						phase.tasks.push({ content, status: "pending" });
						break;
					}
					case "start":
					case "done":
					case "drop":
					case "rm": {
						if (!content) throw new Error("content required");
						const status: "in_progress" | "completed" | "abandoned" =
							p.op === "start" ? "in_progress" : p.op === "done" ? "completed" : "abandoned";
						let found = false;
						for (const phase of phases) {
							const task = phase.tasks.find(t => t.content === content);
							if (!task) continue;
							if (p.op === "rm") phase.tasks = phase.tasks.filter(t => t.content !== content);
							else task.status = status;
							found = true;
							break;
						}
						if (!found) throw new Error(`No such task: ${content}`);
						break;
					}
					default:
						throw new Error(`Unknown todo op: ${p.op}`);
				}
				const cleaned = phases.filter(phase => phase.tasks.length > 0);
				live.agentSession.setTodoPhases(cleaned);
				manager.appendCustomEntry(USER_TODO_EDIT_CUSTOM_TYPE, { phases: cleaned });
				return {
					todo: cleaned.map(phase => ({
						name: phase.name,
						done: phase.tasks.filter(t => t.status === "completed").length,
						total: phase.tasks.length,
						tasks: phase.tasks.map(t => ({
							content: t.content,
							status: t.status,
							...(t.blocker ? { blocker: t.blocker } : {}),
						})),
					})),
				};
			}
			case "session.thinkingInfo": {
				// 实现归 SessionInspectionService（只读会话状态语义不变）。
				return this.#services.get<SessionInspectionService>("session-inspection").thinkingInfo(params ?? {});
			}
			case "autoresearch.status": {
				// Desktop adaptation of the TUI autoresearch extension: the
				// experiment dashboard is a TUI widget + overlay — the GUI
				// gets the same data (active session + run history) as an
				// RPC so it can render its own panel. Reads the same SQLite
				// storage the extension writes (per-cwd,
				// ~/.musepi/autoresearch — the storage module is authoritative;
				// MUSEPI_AUTORESEARCH_DB_DIR overrides the base).
				const p = (params ?? {}) as { cwd?: string };
				const arCwd = p.cwd ?? this.#host.cwd();
				try {
					const { readAutoresearchStatus } = await import("../autoresearch/status");
					return await readAutoresearchStatus(arCwd);
				} catch {
					return { active: null, runs: [] };
				}
			}
			// ── debug.* — TUI /debug selector parity (desktop adaptation) ──
			// The TUI's /debug opens an interactive diagnostics menu (report
			// bundles, logs, system info, profilers, remote inspector, …).
			// The GUI gets the same actions as RPCs and renders its own
			// DebugToolsPanel. Terminal-bound entries (terminal state, protocol
			// probe) have no daemon equivalent and stay GUI-side disabled.
			case "debug.systemInfo": {
				const info = await collectSystemInfo();
				return { text: formatSystemInfo(info) };
			}
			case "debug.logs": {
				return { text: await getLogText() };
			}
			case "debug.workProfile": {
				// Work-scheduling flamegraph (getWorkProfile) — the SVG is
				// returned for inline rendering (TUI writes it to /tmp + opens
				// the browser; the GUI renders the same SVG in the panel).
				const { getWorkProfile } = await import("@musepi/pi-natives");
				const profile = getWorkProfile(30);
				return { svg: profile.svg ?? null, sampleCount: profile.sampleCount };
			}
			case "debug.remoteDebugger": {
				// JavaScriptCore remote inspector — one-way, no stop (TUI parity).
				const existing = getRemoteDebugger();
				const info = existing ?? (await startRemoteDebuggerServer());
				return { host: info.host, port: info.port, alreadyRunning: existing !== null };
			}
			case "debug.cacheStats": {
				const stats = await getArtifactCacheStats(getSessionsDir());
				return {
					count: stats.count,
					totalSize: stats.totalSize,
					oldestDate: stats.oldestDate ? stats.oldestDate.getTime() : null,
				};
			}
			case "debug.clearCache": {
				// Destructive (removes artifacts older than 30 days) — the GUI
				// confirms before calling, mirroring the TUI's hook confirm.
				const result = await clearArtifactCache(getSessionsDir(), 30);
				return { removed: result.removed };
			}
			case "debug.openArtifacts": {
				const p = (params ?? {}) as { sessionId: string; open?: boolean };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const sessionFile = live.agentSession.sessionFile;
				if (!sessionFile) return { path: null, reason: "no-session-file" };
				// Session file ends in ".jsonl"; the artifacts dir is its stem.
				const artifactsDir = sessionFile.slice(0, -".jsonl".length);
				try {
					const st = await fs.promises.stat(artifactsDir);
					if (!st.isDirectory()) return { path: null, reason: "no-artifacts" };
				} catch {
					return { path: null, reason: "no-artifacts" };
				}
				if (p.open !== false) openPath(artifactsDir);
				return { path: artifactsDir };
			}
			case "debug.dumpReport": {
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const sessionFile = live.agentSession.sessionFile;
				if (!sessionFile) throw new Error("Session is not persisted");
				const result = await createReportBundle({
					sessionFile,
					settings: this.#debugSessionSettings(live),
					rawSseText: this.#debugRawSseText(live),
				});
				return { path: result.path, files: result.files };
			}
			case "debug.memoryReport": {
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const sessionFile = live.agentSession.sessionFile;
				if (!sessionFile) throw new Error("Session is not persisted");
				const result = await createReportBundle({
					sessionFile,
					settings: this.#debugSessionSettings(live),
					rawSseText: this.#debugRawSseText(live),
					heapSnapshot: generateHeapSnapshotData(),
				});
				return { path: result.path, files: result.files };
			}
			case "debug.profileStart": {
				const session = await startCpuProfile();
				const id = this.#nextDebugProfilerId++;
				this.#debugProfilers.set(id, session);
				return { profilerId: id };
			}
			case "debug.profileStop": {
				const p = (params ?? {}) as { profilerId: number; sessionId: string };
				const profiler = this.#debugProfilers.get(p.profilerId);
				if (!profiler) throw new Error(`Unknown profiler: ${p.profilerId}`);
				this.#debugProfilers.delete(p.profilerId);
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const sessionFile = live.agentSession.sessionFile;
				if (!sessionFile) throw new Error("Session is not persisted");
				const cpuProfile: CpuProfile = await profiler.stop();
				const result = await createReportBundle({
					sessionFile,
					settings: this.#debugSessionSettings(live),
					rawSseText: this.#debugRawSseText(live),
					cpuProfile,
					workProfile: (await import("@musepi/pi-natives")).getWorkProfile(30),
				});
				return { path: result.path, files: result.files, summary: cpuProfile.markdown };
			}
			case "debug.rawSse": {
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const buffer = live.agentSession.rawSseDebugBuffer;
				const snapshot = buffer?.snapshot();
				return {
					text: buffer?.toRawText() ?? "",
					totalEvents: snapshot?.totalEvents ?? 0,
					droppedChars: snapshot?.droppedChars ?? 0,
				};
			}
			case "debug.transcript": {
				const p = (params ?? {}) as { sessionId: string; open?: boolean };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const snap = (await this.#host.snapshot(p.sessionId)) as { entries?: unknown[] } | null;
				const rendered = renderDebugTranscript(snap?.entries ?? []);
				if (!rendered) throw new Error("No messages to dump yet");
				const tmpPath = path.join(
					os.tmpdir(),
					`musepi-debug-transcript-${Date.now()}-${randomUUID().slice(0, 8)}.txt`,
				);
				await fs.promises.writeFile(tmpPath, `${rendered}\n`);
				if (p.open !== false) openPath(tmpPath);
				return { path: tmpPath, chars: rendered.length };
			}
			case "session.contextUsage": {
				// 实现归 SessionInspectionService（只读会话状态语义不变）。
				return this.#services.get<SessionInspectionService>("session-inspection").contextUsage(params ?? {});
			}
			case "session.modes": {
				// Goal / plan mode + todo progress (TUI /goal /plan parity):
				// live AgentSession state exposed for the GUI badges and the
				// todo progress bar.
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const base = modesOf(live.agentSession);
				// 会话预设 id（design 等模式驱动的 composer UI 依赖它判型）。
				const mc = live.agentSession as unknown as {
					isFastModeEnabled?(): boolean;
					isFastModeActive?(): boolean;
					inspectImageState?(): { mode: string; active: boolean; model?: string };
					getEnabledToolNames?(): string[];
				};
				const prewalk = live.agentSession.getPrewalkSnapshot?.() ?? EMPTY_PREWALK_SNAPSHOT;
				const computerEnabled =
					(mc.getEnabledToolNames?.() ?? []).includes("computer") ||
					this.#host.settings()?.getRaw("computer.enabled") === true;
				return {
					...base,
					agentPreset: live.agentPreset ?? null,
					fastModeEnabled: mc.isFastModeEnabled?.() ?? false,
					fastModeActive: mc.isFastModeActive?.() ?? false,
					computerEnabled,
					vision: mc.inspectImageState?.() ?? { mode: "auto", active: false },
					prewalk,
				};
			}
			case "session.jobs": {
				// 后台任务 HUD(TUI /jobs parity):AsyncJobSnapshot 结构化输出
				// (running/recent/delivery),GUI 面板轮询渲染。
				const p = (params ?? {}) as { sessionId: string; recentLimit?: number };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const snapshot = live.agentSession.getAsyncJobSnapshot({ recentLimit: p.recentLimit ?? 8 });
				const lost = AsyncJobManager.lostJobsForSession(p.sessionId).map(job => ({
					id: job.id,
					type: job.type,
					status: "lost" as const,
					label: job.label,
					startTime: job.startTime,
					...(job.toolCallId ? { toolCallId: job.toolCallId } : {}),
				}));
				if (!snapshot) {
					return {
						running: [],
						recent: lost,
						// Must match AsyncJobDeliveryState — the GUI reads
						// delivery.pendingJobIds.length, and a missing field here
						// crashes (ErrorBoundary) the jobs pane for sessions
						// without an async job manager.
						delivery: { queued: 0, delivering: false, pendingJobIds: [] },
					};
				}
				// GUI 用 `type === "question"` 区分后台提问;任务在内部仍是 `task`
				// (后台提问记录在 `kind`),daemon 边界统一投影成 wire 类型,避免
				// 扩大 AsyncJob["type"] 而影响 hub/TUI 的现有消费者。
				const manager = live.agentSession.asyncJobManager;
				const project = (items: typeof snapshot.running) =>
					items.map(item =>
						manager?.getJob(item.id)?.kind === "question" ? { ...item, type: "question" as const } : item,
					);
				const recent = project(snapshot.recent);
				const seen = new Set(recent.map(job => job.id));
				return {
					...snapshot,
					running: project(snapshot.running),
					recent: [...recent, ...lost.filter(job => !seen.has(job.id))],
				};
			}
			case "session.jobsCancel": {
				// 取消一个后台任务(TUI /jobs parity)。
				const p = (params ?? {}) as { sessionId: string; jobId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const manager = live.agentSession.asyncJobManager;
				if (!manager) throw new Error("async jobs unavailable in this session");
				return { cancelled: manager.cancel(p.jobId) };
			}
			case "session.jobOutput": {
				// 后台任务实时输出尾部(会话信息卡/ jobs 面板按需读取)。
				// tail 为从尾部起算的字节数;任务不存在或不属于该会话时显式报错。
				const p = (params ?? {}) as { sessionId: string; jobId: string; tail?: number };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const result = live.agentSession.getAsyncJobOutput(
					p.jobId,
					p.tail === undefined ? undefined : { tail: p.tail },
				);
				if (!result) throw new Error(`Unknown job: ${p.jobId}`);
				return result;
			}
			case "session.setFastMode": {
				// TUI /fast parity:优先服务层级开关(持久化 tier.* 设置)。
				const p = (params ?? {}) as { sessionId: string; enabled: boolean };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const enabled = live.agentSession.setFastMode(p.enabled);
				return {
					enabled,
					active:
						(live.agentSession as unknown as { isFastModeActive?(): boolean }).isFastModeActive?.() ?? enabled,
				};
			}
			case "session.setComputerEnabled": {
				// TUI /computer parity:会话内启用/禁用 computer 工具。
				const p = (params ?? {}) as { sessionId: string; enabled: boolean };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				await live.agentSession.setComputerToolEnabled(p.enabled);
				return { enabled: p.enabled };
			}
			case "computer.capabilities": {
				// macOS 权限检测(屏幕录制/辅助功能/输入):返回 DesktopCapabilities。
				// 不依赖特定会话;native 会话单例懒加载(worker 线程常驻,避免
				// 每次 RPC 新建泄漏线程)。未启动时 listDisplays 触发初始化。
				return await getDesktopCapabilities();
			}
			case "computer.accessList": {
				// Per-owner computer-use app decisions for the settings/consent UI.
				// Session-only grants live in memory in the worker controller and
				// are intentionally absent from this durable view.
				const p = (params ?? {}) as { owner?: unknown };
				const owner = typeof p.owner === "string" && p.owner.trim() !== "" ? p.owner : undefined;
				return { owners: listComputerAccessGrants(this.#host.agentDir(), owner) };
			}
			case "computer.accessRevoke": {
				// Remove saved always-allow/always-deny decisions for one app (or
				// the whole owner when `app` is omitted). Active sessions keep their
				// in-memory grant until the session ends.
				const p = (params ?? {}) as { owner?: unknown; app?: unknown };
				if (typeof p.owner !== "string" || p.owner.trim() === "") {
					throw new Error("computer.accessRevoke: owner is required");
				}
				const app = typeof p.app === "string" && p.app.trim() !== "" ? p.app : undefined;
				const grants = revokeComputerAccessGrant(this.#host.agentDir(), p.owner, app)[p.owner] ?? [];
				return { ok: true, owner: p.owner, grants };
			}
			case "cua.holders": {
				// Cross-session computer holder (#W326/#W337): at most one row —
				// the bot/session currently driving the desktop. Identity + face
				// fields and a SUMMARY of the bot's presence are enriched here
				// (registry stores ids only); the identifier feed is sanitized
				// again by the Electron main process before the indicator page.
				const holder = computerHolders.current();
				if (!holder) return { holders: [] };
				let bot: ReturnType<BotService["list"]>[number] | null = null;
				try {
					bot =
						this.#services
							.get<BotService>("bots")
							.list()
							.find(row => row.id === holder.botId) ?? null;
				} catch {
					// Enrichment is best-effort; the registry row stands alone.
				}
				return {
					holders: [
						{
							botId: holder.botId,
							name: bot?.name ?? holder.botName,
							appKey: holder.appKey,
							appName: holder.appName || "Desktop",
							// One-line task for the single-holder capsule form
							// (#W384); already sanitized at registration.
							...(holder.task ? { task: holder.task } : {}),
							sinceTs: holder.sinceTs,
							level: holder.level,
							color: bot?.color ?? "#2563eb",
							...(bot
								? {
										botKnown: true,
										...(bot.avatar ? { avatar: bot.avatar } : {}),
										...(bot.mascotFaceColor ? { mascotFaceColor: bot.mascotFaceColor } : {}),
										...(bot.material ? { material: bot.material } : {}),
										...(bot.defaultMood ? { defaultMood: bot.defaultMood } : {}),
										activity: bot.activity
											? {
													working: bot.activity.working === true,
													...(typeof bot.activity.phase === "string" ? { phase: bot.activity.phase } : {}),
													tool: bot.activity.tool ?? null,
													...(typeof bot.activity.updatedAt === "number"
														? { updatedAt: bot.activity.updatedAt }
														: {}),
												}
											: null,
									}
								: { botKnown: false }),
						},
					],
				};
			}
			case "session.setVisionMode": {
				// TUI /vision parity:会话内覆盖 inspect_image 委托模式。
				const p = (params ?? {}) as { sessionId: string; mode: "auto" | "on" | "off" };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				if (!["auto", "on", "off"].includes(p.mode)) throw new Error(`invalid vision mode: ${p.mode}`);
				await live.agentSession.setInspectImageMode(p.mode);
				return live.agentSession.inspectImageState();
			}
			case "session.armPrewalk": {
				// TUI /prewalk parity: arm/disarm Orchestrator/Prewalk mode.
				const p = (params ?? {}) as {
					sessionId: string;
					model?: string;
					thinkingLevel?: string;
					enabled?: boolean;
				};
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				if (p.enabled === false) {
					await live.agentSession.disarmPrewalk?.();
					return {
						armed: false,
						prewalk: live.agentSession.getPrewalkSnapshot?.() ?? EMPTY_PREWALK_SNAPSHOT,
					};
				}
				const settings = this.#host.settings();
				if (!settings) throw new Error("settings unavailable");
				const resolved = resolvePrewalkTarget({
					settings,
					modelRegistry: live.agentSession.modelRegistry,
					explicitTarget: p.model,
				});
				if (!resolved.model) {
					throw new Error(resolved.error ?? `Model "${p.model ?? "@executor"}" not found`);
				}
				const effectiveThinkingLevel = p.thinkingLevel ?? resolved.thinkingLevel;
				const mode = settings.get("prewalk.mode");
				const armed = live.agentSession.armPrewalk(resolved.model, effectiveThinkingLevel as never, mode);
				const snapshot = live.agentSession.getPrewalkSnapshot?.();
				return {
					armed,
					model: `${resolved.model.provider}/${resolved.model.id}`,
					prewalk: snapshot ?? { ...EMPTY_PREWALK_SNAPSHOT, enabled: armed },
				};
			}
			case "session.advisor": {
				// TUI /advisor status parity:Advisor 运行时统计快照。
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const a = live.agentSession as unknown as {
					isAdvisorEnabled?(): boolean;
					getAdvisorStats?(): unknown;
					getAdvisorStatusOverview?(): { configured: boolean; advisors: { name: string; status: string }[] };
				};
				return {
					enabled: a.isAdvisorEnabled?.() ?? false,
					stats: a.getAdvisorStats?.() ?? null,
					overview: a.getAdvisorStatusOverview?.() ?? { configured: false, advisors: [] },
				};
			}
			case "session.setAdvisorEnabled": {
				// TUI /advisor on|off parity。
				const p = (params ?? {}) as { sessionId: string; enabled: boolean };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const a = live.agentSession as unknown as { setAdvisorEnabled?(enabled: boolean): boolean };
				if (!a.setAdvisorEnabled) throw new Error("advisor unavailable in this session");
				return { enabled: a.setAdvisorEnabled(p.enabled) };
			}
			case "memory.status": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").status(params ?? {});
			}
			case "memory.view": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").view(params ?? {});
			}
			case "memory.stats": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").stats(params ?? {});
			}
			case "memory.diagnose": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").diagnose(params ?? {});
			}
			case "memory.clear": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").clear(params ?? {});
			}
			case "memory.enqueue": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").enqueue(params ?? {});
			}
			case "memory.workspace": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").workspace(params ?? {});
			}
			case "memory.workspaceRead": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").workspaceRead(params ?? {});
			}
			case "memory.workspaceReveal": {
				// 实现归 MemoryService（记忆后端状态/统计/工作区语义不变）。
				return this.#services.get<MemoryService>("memory").workspaceReveal(params ?? {});
			}
			case "memory.entries": {
				// 实现归 MemoryService（记忆条目对话框面；此前 switch 缺失该 case，
				// 路由覆盖反向门禁已记录，GUI 已实际请求不到）。
				return this.#services.get<MemoryService>("memory").entries(params ?? {});
			}
			case "memory.entryEdit": {
				return this.#services.get<MemoryService>("memory").entryEdit(params ?? {});
			}
			case "memory.ask": {
				return this.#services.get<MemoryService>("memory").ask(params ?? {});
			}
			case "memory.reviews": {
				return this.#services.get<MemoryService>("memory").reviews(params ?? {});
			}
			case "memory.reviewDecide": {
				return this.#services.get<MemoryService>("memory").reviewDecide(params ?? {});
			}
			case "memory.journal": {
				return this.#services.get<MemoryService>("memory").journal(params ?? {});
			}
			case "memory.undoBatch": {
				return this.#services.get<MemoryService>("memory").undoBatch(params ?? {});
			}
			case "memory.importMemories": {
				return this.#services.get<MemoryService>("memory").importMemories(params ?? {});
			}
			case "session.shake": {
				// TUI /shake parity:剥离工具结果/大块/图片释放上下文。
				const p = (params ?? {}) as { sessionId: string; mode?: "elide" | "images" };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const mode = p.mode === "images" ? "images" : "elide";
				return await live.agentSession.shake(mode);
			}
			case "session.fresh": {
				// TUI /fresh parity:重置 provider 流状态。
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				return live.agentSession.freshSession() ?? { closedProviderSessions: 0 };
			}
			case "session.resetContext": {
				// TUI /clear parity:原地清空会话上下文(保留会话)。
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				return (await live.agentSession.resetSessionContext()) ?? { droppedCount: 0 };
			}
			case "session.setGoal": {
				// 实现归 GoalService（key `goals`）：goal 状态只存在于 live
				// AgentSession，无 journal 记录，写入后由该服务通知投影采样。
				return this.#services.get<GoalService>("goals").setGoal(params, conn);
			}
			case "session.goal": {
				return this.#services.get<GoalService>("goals").goal(params, conn);
			}
			case "session.setPlan": {
				// 实现归 PlanModeService（key `planMode`）：开关在 live
				// AgentSession 上，写入后由该服务通知投影采样。
				return this.#services.get<PlanModeService>("planMode").setPlan(params, conn);
			}
			case "session.plan": {
				return this.#services.get<PlanModeService>("planMode").plan(params, conn);
			}
			case "session.roles": {
				// Per-role model presets (TUI /model parity): the modelRoles
				// settings record + the cycle order that decides which roles cycle.
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const settings = live.agentSession.settings as unknown as {
					get(path: string): Record<string, string> | string[] | undefined;
				};
				const roles = (settings.get("modelRoles") as Record<string, string> | undefined) ?? {};
				const cycleOrder = (settings.get("cycleOrder") as string[] | undefined) ?? [];
				return { roles, cycleOrder };
			}
			case "session.setRoleModel": {
				// Assign a model selector to a role (persisted modelRoles record).
				// Empty modelId is allowed: adding a role without a model yet.
				const p = (params ?? {}) as { sessionId: string; role: string; modelId?: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				if (!p.role?.trim()) throw new Error("role required");
				const settings = live.agentSession.settings as unknown as {
					get(path: string): Record<string, string> | undefined;
					set(path: string, value: unknown): void;
				};
				const roles = { ...((settings.get("modelRoles") as Record<string, string> | undefined) ?? {}) };
				if (p.modelId?.trim()) roles[p.role.trim()] = p.modelId.trim();
				else if (!(p.role.trim() in roles)) roles[p.role.trim()] = "";
				// Empty modelId on an existing role leaves it untouched (removal is
				// explicit via session.removeRole).
				settings.set("modelRoles", roles);
				return { ok: true, roles };
			}
			case "session.removeRole": {
				const p = (params ?? {}) as { sessionId: string; role: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const settings = live.agentSession.settings as unknown as {
					get(path: string): Record<string, string> | undefined;
					set(path: string, value: unknown): void;
				};
				const roles = { ...((settings.get("modelRoles") as Record<string, string> | undefined) ?? {}) };
				delete roles[p.role];
				settings.set("modelRoles", roles);
				return { ok: true, roles };
			}
			case "providers.list": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").list(params ?? {});
			}
			case "providers.credentials": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").credentials(params ?? {});
			}
			case "providers.setCredentialNote": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").setCredentialNote(params ?? {});
			}
			case "providers.login": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").login(params ?? {}, conn);
			}
			case "providers.loginInput": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").loginInput(params ?? {});
			}
			case "providers.loginCancel": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").loginCancel(params ?? {});
			}
			case "providers.importApiKey": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").importApiKey(params ?? {});
			}
			case "providers.listSyncableApiKeys": {
				return this.#services.get<ProvidersService>("providers").listSyncableApiKeys(params ?? {}, conn);
			}
			case "providers.syncApiKeys": {
				return this.#services.get<ProvidersService>("providers").syncApiKeys(params ?? {}, conn);
			}
			case "providers.testConnection": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").testConnection(params ?? {});
			}
			case "providers.logout": {
				// 实现归 ProvidersService（providers.* 面语义不变）。
				return this.#services.get<ProvidersService>("providers").logout(params ?? {});
			}
			case "media.providers": {
				// Media generation provider status (image/video tools
				// generate_image + agnes_video_gen): merges the built-in image
				// provider list with extension-registered media providers and
				// reports per-provider credential state from the shared auth
				// storage. Session-less — the storage is host-shared.
				const registry = await this.#host.ensureRegistry();
				if (!registry) throw new Error("No model registry yet — create a session first");
				const storage = registry.authStorage;
				// How each built-in stores its credential. The settings page uses
				// this to offer the right control: an API-key field, a login
				// button, or both. Built-ins used to omit it, so the client
				// guessed OAuth and showed a login button for key-only providers.
				const AUTH_TYPE: Record<string, "apiKey" | "oauth" | "both"> = {
					agnes: "apiKey",
					"agnes-global": "apiKey",
					openai: "apiKey",
					gemini: "apiKey",
					openrouter: "apiKey",
					minimax: "apiKey",
					meta: "apiKey",
					xai: "both",
					"openai-codex": "oauth",
					antigravity: "oauth",
				};
				const hasBuiltinMediaAuth = (provider: string): boolean =>
					provider === "gemini"
						? storage.hasAuth("gemini") ||
							storage.hasAuth("google") ||
							Boolean(Bun.env.GEMINI_API_KEY) ||
							Boolean(Bun.env.GOOGLE_API_KEY)
						: storage.hasAuth(provider);
				const builtin = [
					...IMAGE_PROVIDER_CHOICES.map(choice => {
						const provider = choice.value;
						const configured = hasBuiltinMediaAuth(provider);
						const defaultModel = DEFAULT_IMAGE_MODELS[provider];
						return {
							id: provider,
							label: choice.label,
							description: choice.description,
							kind: "image" as const,
							source: "builtin" as const,
							authType: AUTH_TYPE[provider] ?? "apiKey",
							configured,
							models: IMAGE_PROVIDER_MODELS[provider]
								? [...IMAGE_PROVIDER_MODELS[provider]!]
								: defaultModel
									? [defaultModel]
									: [],
						};
					}),
					...VIDEO_PROVIDER_CHOICES.map(choice => ({
						id: choice.value,
						label: choice.label,
						description: choice.description,
						kind: "video" as const,
						source: "builtin" as const,
						authType: AUTH_TYPE[choice.value] ?? "apiKey",
						configured: hasBuiltinMediaAuth(choice.value),
						models: [...choice.models],
					})),
				];
				const extensionEntries = getExtensionMediaProviders().map(config => ({
					id: config.id,
					label: config.label,
					description: config.auth.type === "apiKey" && config.auth.envVar ? `Requires ${config.auth.envVar}` : "",
					kind: config.kind,
					source: "extension" as const,
					baseUrl: config.baseUrl ?? null,
					models: config.models.map(model => model.id),
					authType: config.auth.type,
					configured: storage.hasAuth(config.id),
				}));
				// Surface video-only extension adapters registered via registerVideoProvider().
				const seenIds = new Set<string>([
					...builtin.map(entry => entry.id),
					...extensionEntries.map(entry => entry.id),
				]);
				for (const adapter of listVideoProviders()) {
					if (seenIds.has(adapter.id)) continue;
					seenIds.add(adapter.id);
					extensionEntries.push({
						id: adapter.id,
						label: adapter.label,
						description: "",
						kind: "video" as const,
						source: "extension" as const,
						baseUrl: null,
						models: [],
						authType: "apiKey" as const,
						configured: storage.hasAuth(adapter.id),
					});
				}
				const rpcSettings = await this.#settingsForRpc();
				const legacyMedia = parseCustomMediaProviders(rpcSettings.get("providers.customMedia"));
				const modelsConfigMedia = extractCustomMediaProvidersFromModelsConfig(ModelsConfigFile.tryLoad().value);
				const customEntries = mergeCustomMediaProviders(legacyMedia, modelsConfigMedia)
					.filter(entry => !seenIds.has(entry.id))
					.flatMap(entry =>
						entry.kinds.map(kind => {
							const apiStyle = kind === "video" ? ("openai-videos" as const) : ("openai-images" as const);
							return {
								id: entry.id,
								label: entry.label,
								description: `${apiStyle} · ${entry.baseUrl}`,
								kind,
								source: "custom" as const,
								apiStyle,
								baseUrl: entry.baseUrl,
								models: entry.models,
								authType: "apiKey" as const,
								configured: storage.hasAuth(entry.id),
							};
						}),
					);
				return { builtin, extension: [...extensionEntries, ...customEntries] };
			}
			case "models.listCustom": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").listCustom(params ?? {});
			}
			case "models.discover": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").discover(params ?? {});
			}
			case "settings.shellMinimizerStats": {
				return this.#services.get<SettingsService>("settings").shellMinimizerStats(params ?? {});
			}

			case "settings.get": {
				return this.#services.get<SettingsService>("settings").get(params ?? {});
			}

			case "session.toolGates": {
				// Settings → Tools toggles must take effect without a restart.
				// Drop a mounted registered tool whose switch was just turned off
				// (or whose name entered the denylist). Re-enabling still needs a
				// new session: the tool was never created in this one.
				return this.#services.get<SessionService>("session-tree").toolGates(params);
			}
			case "settings.set": {
				const p = (params ?? {}) as { key?: string; value?: unknown };
				const result = await this.#services.get<SettingsService>("settings").set(p);
				if (p.key === "bots.codeMode") {
					this.#host.refreshAllBotSessionCodeModes?.(p.value);
				}
				return result;
			}

			case "settings.projectOverrides": {
				return this.#services.get<SettingsService>("settings").projectOverrides(params ?? {});
			}

			case "settings.schema": {
				return this.#services.get<SettingsService>("settings").schema(params ?? {});
			}

			case "session.queued": {
				// Stable row ids keep duplicate text unambiguous. `count` is the
				// ROW total: the chip's actions only address these rows, so a
				// count that also included parked advisor cards / hidden next-turn
				// notices described a queue the panel could neither show nor clear.
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const snapshot = live.agentSession.getQueuedMessageSnapshot();
				return {
					count: snapshot.steering.length + snapshot.followUp.length,
					...snapshot,
				};
			}
			case "session.queuedPop": {
				// New clients address a row by id. Text remains a wire fallback for
				// older clients during a rolling desktop/daemon upgrade.
				const p = (params ?? {}) as {
					sessionId: string;
					group?: "steering" | "followUp";
					id?: string;
					text?: string;
				};
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const target = p.id ?? p.text;
				const popped =
					p.group && typeof target === "string"
						? live.agentSession.popQueuedMessage(p.group, target)
						: live.agentSession.popLastQueuedMessage();
				return popped
					? {
							text: popped.text,
							images: popped.images ?? null,
							...(popped.displayContext ? { displayContext: popped.displayContext } : {}),
						}
					: null;
			}
			case "session.queuedPause": {
				const p = (params ?? {}) as { sessionId: string; paused?: boolean };
				if (typeof p.paused !== "boolean") throw new Error("sessionId and paused required");
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				live.agentSession.setQueuedMessagesPaused(p.paused);
				return { paused: live.agentSession.queuedMessagesPaused };
			}
			case "session.queuedClear": {
				const p = (params ?? {}) as { sessionId: string };
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				live.agentSession.clearQueue();
				return { ok: true };
			}
			case "session.queuedSend": {
				const p = (params ?? {}) as {
					sessionId: string;
					group?: "steering" | "followUp";
					id?: string;
					text?: string;
				};
				const target = p.id ?? p.text;
				if (typeof p.sessionId !== "string" || typeof target !== "string" || !target) {
					throw new Error("sessionId and id or text required");
				}
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const sent = await live.agentSession.sendQueuedMessage(
					p.group === "followUp" ? "followUp" : "steering",
					target,
				);
				if (!sent) throw new Error("Queued message not found");
				return { sent: true };
			}
			case "session.queuedReorder": {
				// Same-group only: steering↔follow-up changes delivery timing,
				// not order. Both id-based and legacy text-based requests work.
				const p = (params ?? {}) as {
					sessionId: string;
					group?: "steering" | "followUp";
					fromId?: string;
					toId?: string;
					from?: string;
					to?: string;
				};
				const from = p.fromId ?? p.from;
				const to = p.toId ?? p.to;
				if (typeof p.sessionId !== "string" || !from || !to) {
					throw new Error("sessionId, from and to required");
				}
				const live = this.#host.get(p.sessionId);
				if (!live) throw new Error(`Unknown session: ${p.sessionId}`);
				const moved = live.agentSession.reorderQueuedMessage(
					p.group === "followUp" ? "followUp" : "steering",
					from,
					to,
				);
				return { moved };
			}
			case "session.turnChanges": {
				// 实现归 KnowledgeService（回合快照由会话宿主在 agent_start/end 录制）。
				return this.#services.get<KnowledgeService>("knowledge").turnChanges(params ?? {});
			}
			case "session.turnChangeDiff": {
				return this.#services.get<KnowledgeService>("knowledge").turnChangeDiff(params ?? {});
			}
			case "notes.list": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").notes(params ?? {});
			}
			case "notes.create": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").noteCreate(params ?? {});
			}
			case "notes.update": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").noteUpdate(params ?? {});
			}
			case "notes.delete": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").noteDelete(params ?? {});
			}
			case "todos.list": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").todos(params ?? {});
			}
			case "todos.create": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").todoCreate(params ?? {});
			}
			case "todos.update": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").todoUpdate(params ?? {});
			}
			case "todos.delete": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").todoDelete(params ?? {});
			}
			case "todos.replace": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").todoReplace(params ?? {});
			}
			case "todos.importLegacy": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").todoImportLegacy(params ?? {});
			}
			case "plans.list": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").plans(params ?? {});
			}
			case "plans.get": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").plan(params ?? {});
			}
			case "plans.save": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").planSave(params ?? {});
			}
			case "plans.delete": {
				// 实现归 KnowledgeService（项目笔记/计划/待办语义不变）。
				return this.#services.get<KnowledgeService>("knowledge").planDelete(params ?? {});
			}
			case "models.listAvailable": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").listAvailable(params ?? {});
			}
			case "models.refreshRuntime": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").refreshRuntime(params ?? {});
			}
			case "models.catalog": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").catalog(params ?? {});
			}
			case "models.detail": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").detail(params ?? {});
			}
			case "models.add": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").add(params ?? {});
			}
			case "models.remove": {
				// 实现归 ModelsService（models.* 面语义不变）。
				return this.#services.get<ModelsService>("models").remove(params ?? {});
			}
			case "tool.approve": {
				// 实现归 ApprovalService（note trim 与未知请求抛错语义不变）。
				return this.#services
					.get<ApprovalService>("approvals")
					.approve((params ?? {}) as { sessionId: string; requestId: string; note?: string });
			}
			case "tool.deny": {
				return this.#services
					.get<ApprovalService>("approvals")
					.deny((params ?? {}) as { sessionId: string; requestId: string; note?: string });
			}
			case "tool.allowForSession": {
				return this.#services
					.get<ApprovalService>("approvals")
					.allowForSession(
						(params ?? {}) as { sessionId: string; requestId: string; tool?: string; note?: string },
					);
			}
			case "tool.alwaysAllow": {
				return this.#services
					.get<ApprovalService>("approvals")
					.alwaysAllow((params ?? {}) as { sessionId: string; requestId: string });
			}
			case "session.askAnswer": {
				return this.#services
					.get<ApprovalService>("approvals")
					.answer((params ?? {}) as { sessionId: string; requestId: string; answer: string | null });
			}
			case "approval.audit": {
				return this.#services
					.get<ApprovalService>("approvals")
					.audit((params ?? {}) as { sessionId?: string; limit?: number });
			}
			case "approval.summary": {
				return this.#services.get<ApprovalService>("approvals").summary((params ?? {}) as { sessionId: string });
			}
			case "approval.rules.list": {
				return await this.#services.get<ApprovalService>("approvals").listRules();
			}
			case "approval.rules.set": {
				return await this.#services
					.get<ApprovalService>("approvals")
					.setRule((params ?? {}) as { tool: string; policy: "allow" | "deny" | "prompt" });
			}
			case "approval.rules.remove": {
				return await this.#services
					.get<ApprovalService>("approvals")
					.removeRule((params ?? {}) as { tool: string });
			}
			case "approval.rules.preview": {
				return await this.#services.get<ApprovalService>("approvals").previewRule(
					(params ?? {}) as {
						tool: string;
						tier?: "read" | "write" | "exec";
						mode?: "always-ask" | "write" | "review" | "yolo";
						disabledTools?: string[];
						onceOnly?: boolean;
					},
				);
			}
			case "secret.status": {
				return this.#services.get<SecretService>("secrets").status();
			}
			case "secret.list": {
				return this.#services.get<SecretService>("secrets").list();
			}
			case "secret.set": {
				return this.#services.get<SecretService>("secrets").set((params ?? {}) as SecretSetParams);
			}
			case "secret.update": {
				return this.#services.get<SecretService>("secrets").update((params ?? {}) as SecretUpdateParams);
			}
			case "secret.delete": {
				return this.#services.get<SecretService>("secrets").delete((params ?? {}) as SecretDeleteParams);
			}
			case "secret.answer": {
				return this.#services.get<SecretService>("secrets").answer((params ?? {}) as SecretAnswerParams);
			}
			case "secret.proxyApprovalAnswer": {
				return this.#services
					.get<SecretService>("secrets")
					.proxyApprovalAnswer((params ?? {}) as SecretProxyApprovalAnswerParams);
			}
			case "secret.proxyUses": {
				return this.#services.get<SecretService>("secrets").proxyUses((params ?? {}) as SecretProxyUsesParams);
			}
			case "credential.useAnswer": {
				return this.#services
					.get<ApprovalService>("approvals")
					.credentialUseAnswer(
						(params ?? {}) as { requestId: string; decision?: "allow" | "deny"; sessionId?: string },
					);
			}
			case "code.answer": {
				return this.#services.get<ApprovalService>("approvals").codeAnswer(
					(params ?? {}) as {
						requestId: string;
						action: "save" | "cancel";
						value?: string;
						sessionId?: string;
					},
				);
			}
			case "connector.request.answer": {
				return this.#services
					.get<ConnectorRequestService>("connectorRequests")
					.answer((params ?? {}) as ConnectorRequestAnswerParams);
			}
			case "secret.unlock": {
				return this.#services.get<SecretService>("secrets").unlock((params ?? {}) as SecretPassphraseParams);
			}
			case "secret.encrypt": {
				return this.#services.get<SecretService>("secrets").encrypt((params ?? {}) as SecretPassphraseParams);
			}
			case "secret.decrypt": {
				return this.#services.get<SecretService>("secrets").decrypt((params ?? {}) as SecretPassphraseParams);
			}
			case "secret.rephrase": {
				return this.#services.get<SecretService>("secrets").rephrase((params ?? {}) as SecretRephraseParams);
			}
			case "secret.mcpGrants": {
				return this.#services.get<SecretService>("secrets").mcpGrants();
			}
			case "secret.setMcpGrant": {
				return this.#services.get<SecretService>("secrets").setMcpGrant((params ?? {}) as SecretSetMcpGrantParams);
			}
			case "secret.providers": {
				return this.#services.get<SecretService>("secrets").providers();
			}
			case "secret.provider.connect": {
				return this.#services
					.get<SecretService>("secrets")
					.connectProvider((params ?? {}) as SecretProviderConnectParams);
			}
			case "secret.provider.refresh": {
				return this.#services
					.get<SecretService>("secrets")
					.refreshProvider((params ?? {}) as SecretProviderRefreshParams);
			}
			case "secret.provider.disconnect": {
				return this.#services
					.get<SecretService>("secrets")
					.disconnectProvider((params ?? {}) as SecretProviderDisconnectParams);
			}
			case "secret.provider.setBots": {
				return this.#services
					.get<SecretService>("secrets")
					.setProviderBots((params ?? {}) as SecretProviderSetBotsParams);
			}
			case "usage.reports": {
				// 委托 UsageService（P1 服务抽取；原实现整体搬移至
				// services/usage-service.ts，行为不变，TUI /usage parity 语义
				// 与注释全部保留在服务内）。
				const p = (params ?? {}) as { sessionId?: string; refresh?: boolean };
				return this.#services.get<UsageService>("usage").reports(p);
			}
			case "usage.overview": {
				return this.#services.get<UsageService>("usage").overview((params ?? {}) as UsageLedgerParams);
			}
			case "usage.byOwner": {
				return this.#services.get<UsageService>("usage").byOwner((params ?? {}) as UsageLedgerParams);
			}
			case "usage.byModel": {
				return this.#services.get<UsageService>("usage").byModel((params ?? {}) as UsageLedgerParams);
			}
			case "usage.byProvider": {
				return this.#services.get<UsageService>("usage").byProvider((params ?? {}) as UsageLedgerParams);
			}
			case "usage.modelDetail": {
				return this.#services.get<UsageService>("usage").modelDetail((params ?? {}) as UsageLedgerParams);
			}
			case "usage.heatmap": {
				return this.#services.get<UsageService>("usage").heatmap((params ?? {}) as UsageLedgerParams);
			}
			case "fs.read": {
				// 实现归 FileService（512 KiB 文本软帽语义不变）。
				return this.#services.get<FileService>("files").read((params ?? {}) as { path?: string });
			}
			case "fs.readBytes": {
				// GUI 文件预览二进制读取归 FileService（8/32 MiB 帽不变）。
				return this.#services
					.get<FileService>("files")
					.readBytes((params ?? {}) as { path?: string; maxBytes?: number });
			}
			case "fs.write": {
				return this.#services
					.get<FileService>("files")
					.write((params ?? {}) as { cwd?: string; path?: string; content?: string; encoding?: string });
			}
			case "fs.mkdir": {
				return this.#services.get<FileService>("files").mkdir((params ?? {}) as { cwd?: string; path?: string });
			}
			case "fs.list": {
				// 任一绝对目录的直接子项——"这台 daemon 上的工作区路径"选择器用。
				// 实现归 FileService；越界与不可读都以 error 字段回传，不抛进 RPC。
				return this.#services
					.get<FileService>("files")
					.list((params ?? {}) as { path?: string; showHidden?: boolean });
			}
			case "fs.stat": {
				// 只读存在性探测（项目列表幽灵目录清理）——实现归 FileService。
				return this.#services.get<FileService>("files").stat((params ?? {}) as { path?: string });
			}
			case "fs.rename": {
				return this.#services
					.get<FileService>("files")
					.rename((params ?? {}) as { cwd?: string; from?: string; to?: string });
			}
			case "fs.delete": {
				// GUI 仅在显式确认后发送（语义注释归服务头）。实现归 FileService。
				return this.#services
					.get<FileService>("files")
					.deleteEntry((params ?? {}) as { cwd?: string; path?: string });
			}
			case "attachment.put": {
				return this.#services.get<AttachmentService>("attachments").put((params ?? {}) as AttachmentPutParams);
			}
			case "attachment.putFile": {
				return this.#services
					.get<AttachmentService>("attachments")
					.putFile((params ?? {}) as AttachmentPutFileParams);
			}
			case "attachment.begin": {
				return this.#services.get<AttachmentService>("attachments").begin((params ?? {}) as AttachmentBeginParams);
			}
			case "attachment.chunk": {
				return this.#services.get<AttachmentService>("attachments").chunk((params ?? {}) as AttachmentChunkParams);
			}
			case "attachment.commit": {
				return this.#services
					.get<AttachmentService>("attachments")
					.commit((params ?? {}) as AttachmentCommitParams);
			}
			case "attachment.abort": {
				return this.#services.get<AttachmentService>("attachments").abort((params ?? {}) as AttachmentAbortParams);
			}
			case "attachment.get": {
				return this.#services.get<AttachmentService>("attachments").get((params ?? {}) as AttachmentGetParams);
			}
			case "attachment.stat": {
				return this.#services.get<AttachmentService>("attachments").stat((params ?? {}) as { hash?: string });
			}
			case "workspace.tree": {
				return this.#services.get<FileService>("files").tree(params ?? {});
			}
			case "editor.sync": {
				return this.#services.get<EditorService>("editor").sync(params ?? {});
			}
			case "editor.saved": {
				return this.#services.get<EditorService>("editor").saved(params ?? {});
			}
			case "editor.hover": {
				return this.#services.get<EditorService>("editor").hover(params ?? {});
			}
			case "editor.completion": {
				return this.#services.get<EditorService>("editor").completion(params ?? {});
			}
			case "editor.definition": {
				return this.#services.get<EditorService>("editor").definition(params ?? {});
			}
			case "editor.implementation": {
				return this.#services.get<EditorService>("editor").implementation(params ?? {});
			}
			case "editor.typeDefinition": {
				return this.#services.get<EditorService>("editor").typeDefinition(params ?? {});
			}
			case "editor.references": {
				return this.#services.get<EditorService>("editor").references(params ?? {});
			}
			case "editor.rename": {
				return this.#services.get<EditorService>("editor").rename(params ?? {});
			}
			case "archive.build": {
				// 委托 ArchiveService（选中文件打 zip；build-then-poll 语义、
				// 输出路径围栏与接缝声明都在服务头）。
				return this.#services
					.get<ArchiveService>("archive")
					.build((params ?? {}) as { sessionId?: string; paths?: readonly string[]; name?: string });
			}
			case "archive.status": {
				return this.#services.get<ArchiveService>("archive").status((params ?? {}) as { id?: string });
			}
			case "storage.usage": {
				return this.#services
					.get<StorageMaintenanceService>("storageMaintenance")
					.usage((params ?? {}) as { refresh?: boolean });
			}
			case "storage.gc": {
				return this.#services
					.get<StorageMaintenanceService>("storageMaintenance")
					.gc((params ?? {}) as StorageGcParams);
			}
			case "session.compress": {
				return this.#services
					.get<StorageMaintenanceService>("storageMaintenance")
					.compressSessions((params ?? {}) as { sessionIds?: string[] });
			}
			case "backup.fullExport": {
				// 委托 FullBackupService（整安装加密备份导出；密码不落日志）。
				return this.#services.get<FullBackupService>("backup").fullExport((params ?? {}) as { password?: unknown });
			}
			case "backup.fullPreview": {
				return this.#services
					.get<FullBackupService>("backup")
					.fullPreview((params ?? {}) as { base64?: unknown; password?: unknown });
			}
			case "backup.fullCommit": {
				return this.#services.get<FullBackupService>("backup").fullCommit((params ?? {}) as { id?: unknown });
			}
			case "sync.status": {
				return this.#services.get<SyncService>("sync").status();
			}
			case "sync.configure": {
				return this.#services.get<SyncService>("sync").configure(params);
			}
			case "sync.testRemote": {
				return this.#services.get<SyncService>("sync").testRemote(params);
			}
			case "sync.preview": {
				return this.#services.get<SyncService>("sync").preview(params);
			}
			case "sync.apply": {
				return this.#services.get<SyncService>("sync").apply(params);
			}
			case "sync.undo": {
				return this.#services.get<SyncService>("sync").undo(params);
			}
			case "sync.disconnect": {
				return this.#services.get<SyncService>("sync").disconnect();
			}
			case "sync.clearSecrets": {
				return this.#services.get<SyncService>("sync").clearSecrets();
			}
			case "deepseekChat.limits": {
				return this.#services.get<DeepseekChatImportService>("deepseekChatImport").limits();
			}
			case "deepseekChat.importFile": {
				return this.#services
					.get<DeepseekChatImportService>("deepseekChatImport")
					.importFile((params ?? {}) as { path?: string; cwd?: string });
			}
			case "deepseekChat.importAccount": {
				return this.#services
					.get<DeepseekChatImportService>("deepseekChatImport")
					.importAccount((params ?? {}) as { cwd?: string });
			}
			case "deepseekChat.status": {
				return this.#services
					.get<DeepseekChatImportService>("deepseekChatImport")
					.status((params ?? {}) as { jobId?: string });
			}
			case "deepseekChat.cancel": {
				return this.#services
					.get<DeepseekChatImportService>("deepseekChatImport")
					.cancel((params ?? {}) as { jobId?: string });
			}
			case "session.artifactRead": {
				const p = (params ?? {}) as { sessionId?: string; id?: string };
				if (!p.id || !/^\d+$/.test(p.id)) throw new Error("Artifact id must be numeric");
				const live = this.#host.get(p.sessionId ?? "");
				if (!live) throw new Error(`Unknown session: ${p.sessionId ?? ""}`);
				const artifactPath = await live.agentSession.sessionManager.getArtifactPath(p.id);
				if (!artifactPath) throw new Error(`Artifact ${p.id} not found`);
				const { readSessionArtifactPreview } = await import("../session/artifact-preview");
				return readSessionArtifactPreview(artifactPath);
			}
			case "artifact.list": {
				// Artifacts-panel discovery: scan the workspace for
				// artifact.manifest.json sidecars (design-preset contract) and
				// validate each through the shared manifest module.
				const p = (params ?? {}) as { cwd?: string };
				if (!p.cwd) return { error: "missing cwd" };
				return scanWorkspaceArtifacts(p.cwd);
			}
			case "artifact.read": {
				// Artifacts-panel viewer: entry file text for the validated
				// manifest's renderer (html/markdown/react-component are all
				// text). Path escape guards live in artifact-scan.ts.
				const p = (params ?? {}) as { cwd?: string; dir?: string; entry?: string };
				if (!p.cwd || !p.dir || !p.entry) return { error: "missing cwd/dir/entry" };
				return readArtifactEntryText(p.cwd, p.dir, p.entry);
			}
			case "localAgents.list": {
				return this.#services.get<LocalAgentsService>("localAgents").list();
			}
			case "localAgents.refresh": {
				return this.#services.get<LocalAgentsService>("localAgents").refresh();
			}
			case "localAgents.probe": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.probe((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.quotas": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.quotas((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.quota": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.quota((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.updatesList": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.updatesList((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.updateStart": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.updateStart((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.updateAll": {
				return this.#services.get<LocalAgentsService>("localAgents").updateAll();
			}
			case "localAgents.install": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.install((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.installStatus": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.installStatus((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.uninstallManaged": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.uninstallManaged((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.customList": {
				return this.#services.get<LocalAgentsService>("localAgents").customList();
			}
			case "localAgents.customUpsert": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.customUpsert((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.customRemove": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.customRemove((params ?? {}) as { id?: unknown });
			}
			case "localAgents.profileList": {
				return this.#services.get<LocalAgentsService>("localAgents").profileList();
			}
			case "localAgents.profileUpsert": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.profileUpsert((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.profileRemove": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.profileRemove((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.loginBegin": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.loginBegin((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.loginStatus": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.loginStatus((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.loginSubmit": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.loginSubmit((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.loginCancel": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.loginCancel((params ?? {}) as Record<string, unknown>);
			}
			case "localAgents.loginLogout": {
				return this.#services
					.get<LocalAgentsService>("localAgents")
					.loginLogout((params ?? {}) as Record<string, unknown>);
			}
			case "bot.list": {
				return this.#services.get<BotService>("bots").list();
			}
			case "bot.get": {
				return this.#services.get<BotService>("bots").get((params ?? {}) as { id?: unknown });
			}
			case "bot.open": {
				return await this.#services
					.get<BotService>("bots")
					.open((params ?? {}) as { botId?: unknown; id?: unknown });
			}
			case "bot.newPart": {
				return this.#services.get<BotService>("bots").newPart((params ?? {}) as { id?: unknown });
			}
			case "bot.upsert": {
				const p = (params ?? {}) as Record<string, unknown>;
				const service = this.#services.get<BotService>("bots");
				await service.checkUpsertPreset(p);
				return service.upsert(p);
			}
			case "bot.flags": {
				return this.#services.get<BotService>("bots").flags(
					(params ?? {}) as {
						id?: unknown;
						pinned?: unknown;
						pinOrder?: unknown;
						main?: unknown;
						hidden?: unknown;
						private?: unknown;
					},
				);
			}
			case "bot.pinOrder": {
				return this.#services.get<BotService>("bots").pinOrder((params ?? {}) as { orderedIds?: unknown });
			}
			case "bot.grants": {
				return this.#services.get<BotService>("bots").grants((params ?? {}) as { id?: unknown; kind?: unknown });
			}
			case "bot.grantRevoke": {
				return this.#services
					.get<BotService>("bots")
					.grantRevoke((params ?? {}) as { id?: unknown; kind?: unknown; dir?: unknown });
			}
			case "bot.duplicate": {
				return this.#services.get<BotService>("bots").duplicate(
					(params ?? {}) as {
						id?: unknown;
						name?: unknown;
						copyMemory?: unknown;
						copyKnowledge?: unknown;
						copyRoutines?: unknown;
						copyChannels?: unknown;
					},
				);
			}
			case "bot.persona": {
				return this.#services.get<BotService>("bots").persona((params ?? {}) as { id?: unknown });
			}
			case "bot.personaWrite": {
				return this.#services
					.get<BotService>("bots")
					.personaWrite((params ?? {}) as { id?: unknown; part?: unknown; text?: unknown });
			}
			case "bot.avatarWrite": {
				return this.#services
					.get<BotService>("bots")
					.avatarWrite((params ?? {}) as { id?: unknown; dataUrl?: unknown });
			}
			case "bot.avatarRead": {
				return this.#services.get<BotService>("bots").avatarRead((params ?? {}) as { id?: unknown });
			}
			case "bot.avatarRemove": {
				return this.#services.get<BotService>("bots").avatarRemove((params ?? {}) as { id?: unknown });
			}
			case "bot.avatarLibraryList": {
				return this.#services
					.get<BotService>("bots")
					.avatarLibraryList((params ?? {}) as { id?: unknown; offset?: unknown; limit?: unknown });
			}
			case "bot.avatarLibraryAdd": {
				return this.#services
					.get<BotService>("bots")
					.avatarLibraryAdd((params ?? {}) as { id?: unknown; dataUrls?: unknown });
			}
			case "bot.avatarLibraryRead": {
				return this.#services
					.get<BotService>("bots")
					.avatarLibraryRead((params ?? {}) as { id?: unknown; name?: unknown });
			}
			case "bot.avatarLibraryRemove": {
				return this.#services
					.get<BotService>("bots")
					.avatarLibraryRemove((params ?? {}) as { id?: unknown; name?: unknown });
			}
			case "bot.avatarLibrarySetCurrent": {
				return this.#services
					.get<BotService>("bots")
					.avatarLibrarySetCurrent((params ?? {}) as { id?: unknown; name?: unknown });
			}
			case "bot.avatarGenerate": {
				return this.#services
					.get<BotService>("bots")
					.avatarGenerate((params ?? {}) as { id?: unknown; prompt?: unknown; count?: unknown });
			}
			case "session.reactions": {
				const p = (params ?? {}) as { sessionId?: unknown };
				if (typeof p.sessionId !== "string" || !p.sessionId)
					throw new Error("session.reactions: sessionId is required");
				return { reactions: this.#host.reactionsForSession(p.sessionId) };
			}
			case "session.reactionToggle": {
				const p = (params ?? {}) as { sessionId?: unknown; entryId?: unknown; emoji?: unknown };
				if (typeof p.sessionId !== "string" || !p.sessionId || typeof p.entryId !== "string" || !p.entryId) {
					throw new Error("session.reactionToggle: sessionId and entryId are required");
				}
				return await this.#host.toggleUserReaction({
					sessionId: p.sessionId,
					entryId: p.entryId,
					emoji: p.emoji,
				});
			}
			case "bot.templates": {
				return this.#services.get<BotService>("bots").templates();
			}
			case "bot.sections": {
				return this.#services.get<BotService>("bots").sections();
			}
			case "bot.learnings": {
				return this.#services.get<BotService>("bots").learnings((params ?? {}) as { id?: unknown });
			}
			case "bot.skills": {
				return this.#services.get<BotService>("bots").skills((params ?? {}) as { id?: unknown });
			}
			case "bot.exportPackage": {
				return this.#services.get<BotService>("bots").exportPackage((params ?? {}) as { id?: unknown });
			}
			case "bot.importSkills": {
				return this.#services
					.get<BotService>("bots")
					.importSkills((params ?? {}) as { id?: unknown; skills?: unknown });
			}
			case "bot.mcpToken": {
				return this.#services.get<BotService>("bots").mcpToken((params ?? {}) as { id?: unknown });
			}
			case "bot.mcpTokenRotate": {
				return this.#services.get<BotService>("bots").mcpTokenRotate((params ?? {}) as { id?: unknown });
			}
			case "bot.mcpTokenRevoke": {
				return this.#services.get<BotService>("bots").mcpTokenRevoke((params ?? {}) as { id?: unknown });
			}
			case "bot.mcpEndpoint": {
				return this.#services.get<BotService>("bots").mcpEndpoint();
			}
			case "externalApi.status": {
				return this.#services.get<ExternalApiService>("externalApi").status();
			}
			case "externalApi.updateConfig": {
				return this.#services.get<ExternalApiService>("externalApi").updateConfig((params ?? {}) as never);
			}
			case "externalApi.createToken": {
				return this.#services.get<ExternalApiService>("externalApi").createToken((params ?? {}) as never);
			}
			case "externalApi.updateToken": {
				return this.#services.get<ExternalApiService>("externalApi").updateToken((params ?? {}) as never);
			}
			case "externalApi.revokeToken": {
				return this.#services.get<ExternalApiService>("externalApi").revokeToken((params ?? {}) as never);
			}
			case "externalApi.audit": {
				return this.#services.get<ExternalApiService>("externalApi").audit((params ?? {}) as never);
			}
			case "externalApi.auditClear": {
				return this.#services.get<ExternalApiService>("externalApi").auditClear();
			}
			case "externalApi.runs": {
				return this.#services.get<ExternalApiService>("externalApi").runs((params ?? {}) as never);
			}
			case "bot.webhookSecret": {
				return this.#services.get<BotService>("bots").webhookSecret((params ?? {}) as { id?: unknown });
			}
			case "bot.webhookSecretRotate": {
				return this.#services.get<BotService>("bots").webhookSecretRotate((params ?? {}) as { id?: unknown });
			}
			case "bot.webhookSecretRevoke": {
				return this.#services.get<BotService>("bots").webhookSecretRevoke((params ?? {}) as { id?: unknown });
			}
			case "bot.webhookEndpoint": {
				return this.#services.get<BotService>("bots").webhookEndpoint();
			}
			case "cron.webhookSecret": {
				return {
					secret: readWorkbenchWebhookSecret(this.#host.agentDir()),
					url: this.#botWebhookUrl,
					path: "/api/v1/workbench/webhook",
					githubPath: "/api/v1/workbench/github",
				};
			}
			case "cron.webhookSecretRotate": {
				return {
					secret: rotateWorkbenchWebhookSecret(this.#host.agentDir()),
					url: this.#botWebhookUrl,
					path: "/api/v1/workbench/webhook",
					githubPath: "/api/v1/workbench/github",
				};
			}
			case "cron.webhookSecretRevoke": {
				revokeWorkbenchWebhookSecret(this.#host.agentDir());
				return { ok: true };
			}
			case "bot.localDiscovery": {
				return this.#services.get<BotService>("bots").localDiscovery();
			}
			case "bot.localDiscoveryPackage": {
				return this.#services.get<BotService>("bots").localDiscoveryPackage((params ?? {}) as { source?: unknown });
			}
			case "mail.accounts": {
				return this.#services.get<MailDaemonService>("mail").accounts();
			}
			case "mail.connect": {
				return this.#services.get<MailDaemonService>("mail").connect((params ?? {}) as Record<string, unknown>);
			}
			case "mail.disconnect": {
				return this.#services.get<MailDaemonService>("mail").disconnect((params ?? {}) as { id?: unknown });
			}
			case "mail.test": {
				return this.#services.get<MailDaemonService>("mail").test((params ?? {}) as { id?: unknown });
			}
			case "mail.oauthBegin": {
				return this.#services.get<MailDaemonService>("mail").oauthBegin((params ?? {}) as Record<string, unknown>);
			}
			case "mail.oauthResult": {
				return this.#services.get<MailDaemonService>("mail").oauthResult((params ?? {}) as { flowId?: unknown });
			}
			case "mail.connectOAuth": {
				return this.#services
					.get<MailDaemonService>("mail")
					.connectOAuth((params ?? {}) as Record<string, unknown>);
			}
			case "mail.connectPassword": {
				return this.#services
					.get<MailDaemonService>("mail")
					.connectPassword((params ?? {}) as Record<string, unknown>);
			}
			case "mail.connectResolve": {
				return this.#services
					.get<MailDaemonService>("mail")
					.connectResolve((params ?? {}) as Record<string, unknown>);
			}
			case "mail.sendAnswer": {
				return this.#services
					.get<MailDaemonService>("mail")
					.sendAnswer((params ?? {}) as { requestId?: unknown; decision?: unknown; sessionId?: unknown });
			}
			case "computer.handoffAnswer": {
				return this.#services
					.get<ApprovalService>("approvals")
					.handoffAnswer((params ?? {}) as { requestId: string; decision?: string; sessionId?: string });
			}
			case "browser.handoffAnswer": {
				return this.#services
					.get<ApprovalService>("approvals")
					.browserHandoffAnswer(
						(params ?? {}) as { requestId: string; decision?: "done" | "decline"; sessionId?: string },
					);
			}
			case "bot.learningDecide": {
				return this.#services
					.get<BotService>("bots")
					.learningDecide((params ?? {}) as { id?: unknown; learningId?: unknown; approve?: unknown });
			}
			case "bot.sectionsSave": {
				return this.#services.get<BotService>("bots").sectionsSave((params ?? {}) as { sections?: unknown });
			}
			case "bot.works": {
				return this.#services.get<BotService>("bots").works((params ?? {}) as { id?: unknown });
			}
			case "bot.activity.list": {
				return this.#services.get<BotService>("bots").activityList(
					(params ?? {}) as {
						botId?: unknown;
						limit?: unknown;
						kinds?: unknown;
						beforeTimestamp?: unknown;
					},
				);
			}
			case "bot.workCancel": {
				return this.#services.get<BotService>("bots").workCancel((params ?? {}) as { workId?: unknown });
			}
			case "bot.workResume": {
				return this.#services.get<BotService>("bots").workResume((params ?? {}) as { workId?: unknown });
			}
			case "bot.workAbandon": {
				return this.#services.get<BotService>("bots").workAbandon((params ?? {}) as { workId?: unknown });
			}
			case "bot.workNudge": {
				return this.#services
					.get<BotService>("bots")
					.workNudge((params ?? {}) as { workId?: unknown; text?: unknown });
			}
			case "group.list": {
				return this.#services.get<GroupService>("groups").list();
			}
			case "group.get": {
				return this.#services.get<GroupService>("groups").get((params ?? {}) as { id?: unknown });
			}
			case "group.open": {
				return await this.#services
					.get<GroupService>("groups")
					.open((params ?? {}) as { groupId?: unknown; id?: unknown });
			}
			case "group.upsert": {
				return this.#services.get<GroupService>("groups").upsert((params ?? {}) as Record<string, unknown>);
			}
			case "group.delete": {
				return this.#services.get<GroupService>("groups").delete((params ?? {}) as { id?: unknown });
			}
			case "group.send": {
				return this.#services
					.get<GroupService>("groups")
					.send((params ?? {}) as { id?: unknown; text?: unknown; picked?: unknown; images?: unknown });
			}
			case "group.todo": {
				return this.#services.get<GroupService>("groups").todo(
					(params ?? {}) as {
						id?: unknown;
						action?: unknown;
						text?: unknown;
						todoId?: unknown;
						done?: unknown;
					},
				);
			}
			case "group.newPart": {
				return this.#services.get<GroupService>("groups").newPart((params ?? {}) as { id?: unknown });
			}
			case "group.route": {
				return this.#services
					.get<GroupService>("groups")
					.route((params ?? {}) as { id?: unknown; text?: unknown; picked?: unknown });
			}
			case "bot.opening": {
				return this.#services
					.get<BotService>("bots")
					.opening((params ?? {}) as { id?: unknown; sessionId?: unknown });
			}
			case "bot.delete": {
				// Tears down the bot's own session as well; refuses one mid-turn.
				// The workspace outlives the identity (see BotService's header).
				return this.#services.get<BotService>("bots").delete((params ?? {}) as { id?: unknown });
			}
			default:
				throw new Error(`Unknown method: ${method}`);
		}
	}
}

/**
 * Shared JSON-RPC line dispatcher: parse → dispatch → respond, then replay
 * resume catch-up deltas. Used by the unix-socket and WebSocket transports.
 */
async function handleRpcLine(server: DaemonServer, line: string, conn: DaemonConnection): Promise<void> {
	let req: RpcRequest;
	try {
		req = JSON.parse(line) as RpcRequest;
	} catch {
		conn.send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
		return;
	}
	// TEMP diagnostic (MUSEPI_RPC_TRACE=1): trace the request stream so a
	// silent daemon death can be attributed to its last in-flight RPC.
	if (process.env.MUSEPI_RPC_TRACE) logger.info("rpc.request", { method: req.method });
	try {
		const result = await server.handle(req.method, req.params, conn);
		conn.send({ jsonrpc: "2.0", id: req.id, result });
		// Resume catch-up deltas must follow the snapshot-bearing response.
		await server.catchupIfNeeded(req.method, req.params, conn);
	} catch (err) {
		conn.send({
			jsonrpc: "2.0",
			id: req.id,
			error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
		});
	}
}

// ── Server bootstrap ────────────────────────────────────────────────────────

let sdkPrewarmed = false;
let sdkPrewarmStarted = false;

/** Start the optional session-SDK warmup after the client's first paint.
 * Session operations may also start the same module import on demand. */
function startSdkPrewarm(): void {
	if (sdkPrewarmStarted) return;
	sdkPrewarmStarted = true;
	void import("../sdk")
		.then(() => {
			sdkPrewarmed = true;
			logger.debug("sdk prewarmed for daemon session ops");
		})
		.catch(err => {
			logger.warn("sdk prewarm failed (first session op will pay the import cost)", {
				error: err instanceof Error ? err.message : String(err),
			});
		});
}

/** Resolve the renderer dist dir the HTTP server serves.
 *  - `desktop`: `MUSEPI_DESKTOP_DIST` → `MUSEPI_RENDERER_DIST` → sibling `apps/desktop/dist`.
 *  - `compat`: `MUSEPI_RENDERER_DIST` → sibling `client-core/dist`.
 *  A missing dist is non-fatal — startDaemonWeb throws and the shell falls back. */
function resolveRendererDistDir(surface: "desktop" | "compat"): string {
	if (surface === "desktop" && process.env.MUSEPI_DESKTOP_DIST) return process.env.MUSEPI_DESKTOP_DIST;
	if (process.env.MUSEPI_RENDERER_DIST) return process.env.MUSEPI_RENDERER_DIST;
	if (surface === "desktop") {
		return path.resolve(import.meta.dir, "../../../../apps/desktop", "dist");
	}
	return path.resolve(import.meta.dir, "../../../client-core", "dist");
}

export async function startDaemon(
	options: DaemonOptions & { parentPid?: number } = {},
): Promise<{ socketPath: string; wsPort?: number; wsToken?: string; webUrl?: string; close: () => Promise<void> }> {
	// Windows: every Bun.spawn child (git/gh/shell/powershell) opens a new
	// console window unless windowsHide is set. Patch the globals once so no
	// spawn site (current or future) can leak a terminal popup from the
	// GUI-hosted daemon.
	installWindowsSpawnGuard();
	// A daemon must outlive stray async rejections (e.g. a provider stream
	// tearing down while a session is disposed mid-turn): Bun's default
	// handler prints and exits with code 1. Log with the stack instead so a
	// single teardown race cannot take the whole GUI backend down.
	// The daemon's own handler alone is not enough — postmortem.ts registers
	// a global `unhandledRejection` listener at module load time that exits
	// the process for any rejection not matching its known-safe patterns
	// (IPC EPIPE, EBADF, expected cleanup, or intercepted). Register an
	// interceptor to prevent postmortem's fatal path, keeping the daemon
	// alive through expected teardown races.
	interceptUnhandledRejections(reason => {
		logger.error("Unhandled rejection in daemon (intercepted)", { reason: String(reason) });
		return true;
	});
	process.on("unhandledRejection", (reason: unknown) => {
		logger.error("Unhandled rejection in daemon", { reason: String(reason) });
	});
	// Full-backup restore (#W350): a committed restore swaps the data tree
	// HERE, before the host loads any session/settings (the OMB ordering);
	// a swap interrupted by a crash rolls back to the safety copy instead
	// of booting a half-replaced tree.
	applyPendingFullRestore(getAgentDir(), getConfigRootDir());
	const socketPath = options.socketPath ?? DEFAULT_SOCKET;
	await fs.promises.mkdir(path.dirname(socketPath), { recursive: true });
	try {
		await fs.promises.unlink(socketPath);
	} catch {
		// no stale socket
	}

	const host = new DaemonSessionHost(options);
	// Durable job facts: live state stays in AsyncJobManager, but startup must
	// be able to say "this job's outcome is unknown" instead of forgetting it.
	const jobLedger = new JobLedger(path.join(JOURNAL_DIR, "async-jobs.db"));
	AsyncJobManager.setLedger(jobLedger);
	const lostJobs = jobLedger.recoverRunning();
	if (lostJobs.length > 0) {
		logger.warn("Async jobs lost across daemon restart", {
			count: lostJobs.length,
			jobIds: lostJobs.slice(0, 10).map(job => job.id),
		});
	}
	// 审批裁决账本：一次审批一行终态。它存在是为了回答事后的问题——"这次
	// 为什么没问我"。写在审批桥的 settle 路径上，所以账本与事实同源。
	//
	// 路径刻意不在 `JOURNAL_DIR` 下：那是 socket + journal 的运行期目录，
	// 落在 os.tmpdir() 里，一个临时目录清理就能把"为什么没问我"的答案抹掉。
	// 审计是数据，不是运行期状态。
	const approvalLedger = new ApprovalLedger(getApprovalAuditPath(host.settings()?.getAgentDir() ?? getAgentDir()));
	host.setApprovalLedger(approvalLedger);
	const server = new DaemonServer(host);

	// P2：服务挂载全部落定后才开监听——半装配的 daemon 不接受任何连接。
	// 挂载失败在这里抛出，经 commands/serve.ts 冒泡成启动失败。
	await server.settleHostServices();

	// Host-half bundled plugins mount once per daemon process, before the first
	// connection: what they register (memory backend providers, services) must
	// exist for session-less RPC such as `memory.status`, not only for sessions.
	const { ensureHostHalfPluginsLoaded } = await import("../plugins-runtime/loader");
	await ensureHostHalfPluginsLoaded(host.cwd(), host.settings() ?? undefined);

	// The shell's own seats are not plugin components, so nobody declares them
	// unless this does. Declared before any session: a plugin's `slots.inject`
	// on a core seat must run immediately rather than queue forever.
	const [{ declareCoreSeats }, { CORE_SEATS }] = await Promise.all([
		import("../extensibility/extensions/seat-lifecycle"),
		import("@musepi/collab-proto/slot-contracts"),
	]);
	declareCoreSeats(CORE_SEATS);

	// Presets declared by extensions are host-level: warm the mode registry
	// and the session-plugin cache before the first session. Every known
	// workspace is preloaded, not only the daemon cwd, so a project's extension
	// presets are listable before its first session. Sequential on purpose: each
	// discovery loads settings and scans a tree, and startup must not fan out
	// over dozens of workspaces at once. Fire-and-forget: listening never waits.
	void (async () => {
		const { presetPreloadCwds } = await import("./preset-preload");
		let workspaces: Awaited<ReturnType<import("./services/workspace-registry").WorkspaceRegistry["list"]>> = [];
		try {
			const { WorkspaceRegistry } = await import("./services/workspace-registry");
			workspaces = await new WorkspaceRegistry().list();
		} catch (error) {
			logger.warn("Workspace list for preset preload failed", { error: String(error) });
		}
		for (const cwd of presetPreloadCwds(host.cwd(), workspaces)) {
			try {
				await host.preloadExtensionModes(cwd);
			} catch (error) {
				logger.warn("Extension mode preload failed", { cwd, error: String(error) });
			}
			// Same loop, second warm-up: fill the per-cwd discovery cache so a
			// first send into a known workspace doesn't pay full discovery
			// inline (opencode loads its global config once at boot; ours is
			// per-cwd by design, so prewarm is the equivalent).
			await host.prewarmDiscovery(cwd);
		}
		// Sessions whose cwd is not a registered workspace (CLI-created,
		// parent-dir sessions): warm those too, most-recent first.
		await host.prewarmRecentSessionDiscovery();
	})();

	// Process-global freeze state rides to every subscribed GUI (daemon-wide
	// pause overlay stays in sync across clients regardless of which one
	// toggled it); per-session pause rides the session stream separately.
	const unsubscribePause = agentPauseGate.onChange(paused => {
		server.broadcastGlobalPause(paused, agentPauseGate.pausedAt ?? null);
	});
	const sockets = new Set<net.Socket>();
	let connCounter = 0;

	// CLI `musepi serve --web-port` is the browser desktop client. The Electron
	// shell always passes `--parent-pid` and still needs the compat bundle
	// unless `--web-surface` is set explicitly.
	const webSurface: "desktop" | "compat" =
		options.webSurface ??
		(options.webPort !== undefined && (Boolean(options.remoteToken) || options.parentPid === undefined)
			? "desktop"
			: "compat");
	// Optional browser-reachable transport: ws://127.0.0.1:wsPort (JSON-RPC
	// over WebSocket text frames). Browsers cannot speak unix sockets, so the
	// GUI connects here; the unix socket stays the local CLI path.
	let wsHandle: DaemonWsHandle | null = null;
	// Loopback GUI connections present a per-boot token. `--remote-token`
	// reuses that secret and also binds all interfaces; without it the WS
	// stays on loopback. Desktop gateway mode shares the same token.
	const needsWsToken = options.wsPort !== undefined || (options.webPort !== undefined && webSurface === "desktop");
	const wsToken = needsWsToken ? (options.remoteToken ?? randomBytes(32).toString("hex")) : undefined;
	if (options.wsPort !== undefined && wsToken) {
		const resolvedWsHost = options.wsHost ?? (options.remoteToken ? "0.0.0.0" : undefined);
		if (
			resolvedWsHost &&
			resolvedWsHost !== "127.0.0.1" &&
			resolvedWsHost !== "localhost" &&
			resolvedWsHost !== "::1" &&
			!options.remoteToken
		) {
			host.dispose();
			throw new Error(
				`Refusing to bind WebSocket listener on non-loopback host ${resolvedWsHost} without --remote-token`,
			);
		}
		try {
			wsHandle = await startDaemonWs({
				port: options.wsPort,
				authToken: wsToken,
				...(resolvedWsHost ? { host: resolvedWsHost } : {}),
				httpHealth: {
					service: "musepi-daemon",
					version: process.env.MUSEPI_VERSION ?? VERSION,
					wsPath: "/ws",
					authRequired: true,
				},
				onMessage: (conn, text) => void handleRpcLine(server, text, conn),
				onClose: connId => {
					host.disconnect(connId);
					server.dropGlobalEventTarget(connId);
				},
			});
		} catch (err) {
			host.dispose();
			throw err;
		}
	}

	// HTTP static renderer + optional single-origin desktop web gateway.
	// Missing renderer dist is non-fatal (compat shell falls back to its local bundle).
	let webHandle: DaemonWebHandle | null = null;
	if (options.webPort !== undefined) {
		try {
			// Loopback desktop UI without --remote-token is the local-browser
			// equivalent of the Electron window: same SPA, same-origin /ws, no
			// login gate. LAN bind and any remote token still require auth.
			const desktopRequiresAuth = options.webLan === true || Boolean(options.remoteToken);
			webHandle =
				webSurface === "desktop"
					? await startDaemonWeb({
							port: options.webPort,
							distDir: resolveRendererDistDir("desktop"),
							surface: "desktop",
							confirmLan: options.webLan === true,
							wsPort: wsHandle?.port,
							token: wsToken,
							requireAuth: desktopRequiresAuth,
							grantStore: server.gatewayGrants(),
							cookieKey: server.gatewayGrants().getOrCreateCookieKey(),
							ws: {
								onMessage: (conn, text) => void handleRpcLine(server, text, conn),
								onClose: connId => {
									host.disconnect(connId);
									server.dropGlobalEventTarget(connId);
								},
								maxRequestBytes: MAX_REQUEST_BYTES,
							},
						})
					: await startDaemonWeb({
							port: options.webPort,
							distDir: resolveRendererDistDir("compat"),
							wsPort: wsHandle?.port,
							token: wsToken,
						});
		} catch (err) {
			logger.warn(`${webSurface} renderer unavailable (fall back to local bundle): ${String(err)}`);
		}
	}
	// The desktop-shell extension reports the served origin so the GUI shell
	// (and any extension center) sees where the runtime-served content lives.
	server.setWebUrl(webHandle?.url ?? null);
	server.setWebSurface(webHandle ? webSurface : null);
	server.setWebRoutes(webHandle?.routes ?? null);
	// Compiled extension artifacts get an origin of their own: the renderer
	// holds a URL per module and revalidates it over HTTP instead of receiving
	// every module inside `extensions.list`. When the daemon also serves the
	// renderer, artifacts ride that same origin — the page can then import a
	// module URL directly instead of evaluating a blob. Otherwise they get a
	// loopback port of their own (stable across daemons, see artifacts.port).
	const artifacts = webHandle ? startArtifactServer({ bind: false }) : await tryStartArtifactServer();
	// Bot MCP surface: loopback-only streamable HTTP, per-bot bearer tokens
	// (bot.mcpToken* routes). Non-fatal when unbindable — the daemon's own
	// transports do not depend on it.
	const botMcp = await startBotMcpServer({
		agentDir: () => host.agentDir(),
		handlesFor: botId => host.botMcpToolHandles(botId),
	}).catch(error => {
		logger.warn("bot MCP server unavailable", { error: String(error) });
		return null;
	});
	server.setBotMcpUrl(botMcp?.url ?? null);
	// Unified external API gateway (REST + SSE + OpenAI compat + OpenAPI + MCP),
	// default OFF until enabled in Settings -> External API.
	const externalApi = await startExternalApiServer({
		agentDir: () => host.agentDir(),
		handlesFor: botId => host.botMcpToolHandles(botId),
		cancelWork: async workId => {
			await host.cancelWorkById(workId);
			return { ok: true };
		},
	}).catch(error => {
		logger.warn("external API gateway unavailable", { error: String(error) });
		return null;
	});
	server.setExternalApi(externalApi);
	// Bot webhook surface: loopback-only trigger endpoints (per-bot secrets,
	// bot.webhookSecret* routes). Public reachability is the person's own
	// tunnel; the listener itself never binds wide. Non-fatal when unbindable.
	const botWebhook = await startBotWebhookServer({
		agentDir: () => host.agentDir(),
		deliver: input => server.deliverRoutineInbound(input),
	}).catch(error => {
		logger.warn("bot webhook server unavailable", { error: String(error) });
		return null;
	});
	server.setBotWebhookUrl(botWebhook?.url ?? null);
	let unregisterArtifacts: (() => void) | undefined;
	if (webHandle && artifacts) {
		artifacts.setOrigin(webHandle.url);
		unregisterArtifacts = webHandle.routes?.register({
			kind: "prefix",
			path: "/extensions/artifacts/",
			handler: request => artifacts.handle(request, { trustGatewayOrigin: webSurface === "desktop" }),
		});
	}
	server.setArtifactServer(artifacts);
	server.setSocketPath(socketPath);

	const netServer = net.createServer(socket => {
		const conn: DaemonConnection = {
			id: `c${++connCounter}`,
			send: message => {
				if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
			},
			writableLength: () => socket.writableLength,
		};
		sockets.add(socket);
		let buffer = "";
		const decoder = new StringDecoder("utf8");

		socket.on("data", chunk => {
			buffer += decoder.write(chunk);
			if (buffer.length > MAX_REQUEST_BYTES) {
				conn.send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } });
				buffer = "";
				return;
			}
			for (;;) {
				const idx = buffer.indexOf("\n");
				if (idx === -1) break;
				const line = buffer.slice(0, idx);
				buffer = buffer.slice(idx + 1);
				if (!line.trim()) continue;
				void handleRpcLine(server, line, conn);
			}
		});

		socket.on("error", () => {
			/* socket-level errors: connection dies, nothing to report */
		});
		socket.on("close", () => {
			sockets.delete(socket);
			host.disconnect(conn.id);
			server.dropGlobalEventTarget(conn.id);
		});
	});

	// Persist the bound WS port so desktop shells can discover a running
	// daemon without probing ports (opencode model: GUI auto-connects,
	// manual URL entry is only the fallback).
	const portFile = path.join(path.dirname(socketPath), "ws.port");
	const tokenFile = path.join(path.dirname(socketPath), "ws.token");
	if (wsHandle) {
		try {
			await fs.promises.writeFile(portFile, String(wsHandle.port), "utf8");
		} catch {
			// non-fatal: discovery just falls back to probing
		}
	}
	if (wsToken) {
		try {
			await fs.promises.writeFile(tokenFile, wsToken, { encoding: "utf8", mode: 0o600 });
			try {
				await fs.promises.chmod(tokenFile, 0o600);
			} catch {
				// Windows ignores POSIX modes; the file still lives in the daemon dir.
			}
		} catch {
			// non-fatal: local clients that cannot read the token fail closed
		}
	}
	// Persist the served compat-renderer origin (web.port) so the desktop
	// shell discovers the runtime-served content without an RPC round-trip —
	// same model as ws.port. Absent = the shell loads its local bundle.
	const webPortFile = path.join(path.dirname(socketPath), "web.port");
	if (webHandle) {
		try {
			await fs.promises.writeFile(webPortFile, String(webHandle.port), "utf8");
		} catch {
			// non-fatal: the shell falls back to the local bundle
		}
	}

	await new Promise<void>((resolve, reject) => {
		// net.createServer's returned type lacks .once in the current Bun
		// type set — narrow to the EventEmitter surface it actually is.
		const srv = netServer as unknown as NodeJS.EventEmitter;
		srv.once("error", reject);
		netServer.listen(socketPath, resolve);
	});

	// Orderly teardown, shared by the interactive shutdown signals (serve.ts)
	// and the `system.shutdown` RPC. Idempotent: a second call is a no-op, so a
	// shell that sends the RPC and then escalates to a signal cannot double-free
	// handles mid-teardown.
	let closing: Promise<void> | null = null;
	let crashing = false;
	const onUncaughtException = (error: unknown): void => {
		if (crashing) return;
		crashing = true;
		logger.error("Uncaught exception in daemon", {
			error: error instanceof Error ? (error.stack ?? error.message) : String(error),
		});
		process.exitCode = 1;
		const forceExit = setTimeout(() => process.exit(1), 5_000);
		forceExit.unref?.();
		void close().finally(() => {
			clearTimeout(forceExit);
			(options.onShutdownComplete ?? (() => process.exit(1)))();
		});
	};
	process.on("uncaughtException", onUncaughtException);
	const close = (): Promise<void> => {
		closing ??= (async () => {
			process.off("uncaughtException", onUncaughtException);
			try {
				await fs.promises.unlink(portFile);
			} catch {
				// already gone
			}
			try {
				await fs.promises.unlink(tokenFile);
			} catch {
				// already gone
			}
			try {
				await fs.promises.unlink(webPortFile);
			} catch {
				// already gone
			}
			unregisterArtifacts?.();
			if (botMcp) await botMcp.close();
			if (externalApi) await externalApi.close();
			if (botWebhook) await botWebhook.close();
			if (wsHandle) await wsHandle.close();
			if (webHandle) await webHandle.close();
			if (artifacts) await artifacts.close();
			unsubscribePause();
			for (const socket of sockets) socket.destroy();
			// Drop pending memory reviews before the host goes away: a timer that
			// fires against a disposed host would run a consolidation on a torn-down
			// agent for no reason.
			server.disposeMemoryReviews();
			await server.disposeHostContext();
			host.dispose();
			await disposeLocalDrivers();
			await disposeSharedAcpServers();
			AsyncJobManager.setLedger(null);
			jobLedger.close();
			host.setApprovalLedger(null);
			approvalLedger.close();
			await new Promise<void>(resolve => netServer.close(() => resolve()));
			try {
				await fs.promises.unlink(socketPath);
			} catch {
				// already gone
			}
		})();
		return closing;
	};

	// `system.shutdown`: tear down, then hand the process-exit decision to the
	// owner. A shell-initiated shutdown means "stop the daemon", so the default
	// ends the process — without it, serve.ts's never-resolving keepalive would
	// leave a half-dead process holding a stale pid. Embedders (tests, hosts)
	// inject their own completion so teardown is observable without exiting.
	server.setShutdownHook(async () => {
		await close();
		(options.onShutdownComplete ?? (() => process.exit(0)))();
	});

	// Parent lease. A GUI that spawns the daemon owns its lifetime; a normal
	// quit already tears it down through `system.shutdown`. This covers the
	// exits that never run the GUI's JS at all — a forced process kill, a
	// crashed renderer taking the shell with it — which used to leave a
	// detached daemon listening on the port until the next launch reaped it.
	//
	// Idle-only on purpose: running turns, queued messages, async jobs and
	// armed schedules mean the daemon is still doing work the user asked for,
	// so it keeps going (the orphan reaper still collects it at next start).
	// A terminal `musepi serve` passes no parent pid and is never affected.
	if (options.parentPid !== undefined) {
		const parentPid = options.parentPid;
		const lease = setInterval(() => {
			try {
				process.kill(parentPid, 0);
				return;
			} catch {
				// parent is gone — fall through to the idle check
			}
			const live = [...host.allSessions()];
			const busy = live.some(
				session =>
					isLiveSessionBusy(session) ||
					session.agentSession.queuedMessageCount > 0 ||
					session.agentSession.extensionRunner?.hasArmedSchedules() === true,
			);
			if (busy || (AsyncJobManager.instance()?.runningCount() ?? 0) > 0) return;
			clearInterval(lease);
			logger.info("daemon: parent GUI exited and nothing is running — shutting down");
			void close().finally(() => process.exit(0));
		}, 5_000);
		lease.unref?.();
	}

	return {
		socketPath,
		wsPort: wsHandle?.port,
		wsToken,
		webUrl: webHandle?.url,
		close,
	};
}

// ── Launch-at-login (daemon self-registration) ────────
// The daemon is independent of the Electron GUI, so Electron's
// setLoginItemSettings cannot cover it. We register the DAEMON command
// itself in the OS autostart slot:
//   win32   — HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run
//   darwin  — ~/Library/LaunchAgents/dev.musepi.daemon.plist
//   linux   — ~/.config/autostart/musepi-daemon.desktop
// GUI-less operation: the daemon stays up after login and the GUI connects
// on demand (sidecar model). The check reads the actual slot so
// external edits are reflected.

const AUTOSTART_RUN_KEY = "Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\Run";

/** Resolve the daemon binary path for autostart registration. Returns empty
 *  when the binary cannot be found (dev mode — autostart only makes sense
 *  for packaged installs). */
function resolveDaemonBinary(): string {
	// Packaged: look for the daemon binary relative to this script's
	// location. The server is at <root>/packages/coding-agent/src/daemon/.
	// The packaged binary is at <root>/apps/desktop/vendor/daemon/musepi.exe
	// (or the asar-unpacked equivalent).
	const candidates = [
		path.join(__dirname, "..", "..", "..", "..", "..", "vendor", "daemon", "musepi.exe"),
		path.join(__dirname, "..", "..", "..", "..", "..", "vendor", "daemon", "musepi"),
		// Electron asar-unpacked path (packaged app)
		path.join(
			(process as { resourcesPath?: string }).resourcesPath ?? "",
			"app.asar.unpacked",
			"vendor",
			"daemon",
			"musepi.exe",
		),
		path.join(
			(process as { resourcesPath?: string }).resourcesPath ?? "",
			"app.asar.unpacked",
			"vendor",
			"daemon",
			"musepi",
		),
		// PATH fallback
		Bun.which("musepi") ?? "",
	];
	for (const c of candidates) {
		if (c && fs.existsSync(c)) return c;
	}
	return "";
}

export function getAutostartState(): { enabled: boolean; supported: boolean; binary?: string } {
	if (process.platform === "win32") {
		try {
			const out = Bun.spawnSync(["reg.exe", "query", AUTOSTART_RUN_KEY, "/v", "musepi-daemon"], {
				stdout: "pipe",
				stderr: "pipe",
			});
			return { enabled: out.exitCode === 0, supported: true };
		} catch {
			return { enabled: false, supported: true };
		}
	}
	if (process.platform === "darwin") {
		const plist = path.join(os.homedir(), "Library", "LaunchAgents", "dev.musepi.daemon.plist");
		return { enabled: fs.existsSync(plist), supported: true };
	}
	if (process.platform === "linux") {
		const dir = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config");
		const desktop = path.join(dir, "autostart", "musepi-daemon.desktop");
		return { enabled: fs.existsSync(desktop), supported: true };
	}
	return { enabled: false, supported: false };
}

export async function setAutostartState(enabled: boolean): Promise<void> {
	if (process.platform === "win32") {
		if (enabled) {
			const bin = resolveDaemonBinary();
			if (!bin) throw new Error("cannot register autostart: daemon binary not found");
			Bun.spawnSync(
				[
					"reg.exe",
					"add",
					AUTOSTART_RUN_KEY,
					"/v",
					"musepi-daemon",
					"/t",
					"REG_SZ",
					"/d",
					`"${bin}" serve --port 8300`,
					"/f",
				],
				{
					stdout: "pipe",
					stderr: "pipe",
				},
			);
		} else {
			Bun.spawnSync(["reg.exe", "delete", AUTOSTART_RUN_KEY, "/v", "musepi-daemon", "/f"], {
				stdout: "pipe",
				stderr: "pipe",
			});
		}
		return;
	}
	if (process.platform === "darwin") {
		const plist = path.join(os.homedir(), "Library", "LaunchAgents", "dev.musepi.daemon.plist");
		if (enabled) {
			const bin = resolveDaemonBinary();
			if (!bin) throw new Error("cannot register autostart: daemon binary not found");
			await fs.promises.mkdir(path.dirname(plist), { recursive: true });
			await fs.promises.writeFile(
				plist,
				`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.musepi.daemon</string>
  <key>ProgramArguments</key><array>
    <string>${bin}</string>
    <string>serve</string>
    <string>--port</string>
    <string>8300</string>
  </array>
  <key>RunAtLoad</key><true/>
</dict></plist>`,
				"utf8",
			);
		} else {
			try {
				await fs.promises.unlink(plist);
			} catch {
				/* no-op */
			}
		}
		return;
	}
	if (process.platform === "linux") {
		const dir = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config");
		const desktop = path.join(dir, "autostart", "musepi-daemon.desktop");
		if (enabled) {
			const bin = resolveDaemonBinary();
			if (!bin) throw new Error("cannot register autostart: daemon binary not found");
			await fs.promises.mkdir(path.dirname(desktop), { recursive: true });
			await fs.promises.writeFile(
				desktop,
				`[Desktop Entry]
Type=Application
Name=Musepi Daemon
Exec=${bin} serve --port 8300
X-GNOME-Autostart-enabled=true
`,
				"utf8",
			);
		} else {
			try {
				await fs.promises.unlink(desktop);
			} catch {
				/* no-op */
			}
		}
		return;
	}
	throw new Error("autostart not supported on this platform");
}
