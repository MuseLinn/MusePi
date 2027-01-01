/**
 * 会话宿主面（P1 第十三刀从 server.ts 纯搬移，docs/review/0.5.0-m2-daemon-host-layering.md §10）。
 *
 * DaemonSessionHost 及其会话基底（LiveSession/DaemonConnection/SessionScopedEventBus、
 * journal/idle 快照/复活/事件序机制、turn-index 与 substrate 工具函数）。
 * 纯搬移不改行为：server.ts 以 import + re-export 保持既有公共契约。
 */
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

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentEvent } from "@musepi/pi-agent-core";
import { AgentPauseGate } from "@musepi/pi-agent-core";
import { getSupportedEfforts } from "@musepi/pi-catalog/model-thinking";
import type { DesktopSession } from "@musepi/pi-natives";
import {
	getAgentDir,
	getFileIndexDbPath,
	getLegacyFileIndexDbPath,
	getSessionsDir,
	logger,
	removeWithRetries,
	resolveDerivedCacheDatabase,
} from "@musepi/pi-utils";
import { freeBotId } from "@musepi/pi-utils/bot-id";
import { verifySqliteDatabase } from "@musepi/pi-utils/sqlite-verify";
import {
	advisorNoteText,
	type HelperCardPayload,
	type HelperStopResult,
	type ImageContent,
	isTurnStartEntry,
	type SessionEntry,
	type SessionKind,
	type SessionOwner,
	type SessionPresencePhase,
	type SessionProjectionSnapshot,
	type VideoContent,
	type WireMessage,
} from "@musepi/pi-wire";
import type { SessionStreamEvent } from "@musepi/sdk";
import { MaterializedView, messageKey, type sessionSnapshot, type Static } from "@musepi/sdk";
import { buildPartHandoff, PART_HANDOFF_CUSTOM_TYPE, type PartSwitchReason } from "../bots/handoff";
import {
	extractAttachmentRefLines,
	helperStartedNote,
	renderBotHelperPromptSection,
	renderHelperBrief,
	renderHelperResultPrompt,
} from "../bots/helpers/prompt";
import {
	type HelperStartInput,
	type HelperStartToolResult,
	registerBotHelperParentHost,
} from "../bots/helpers/runtime";
import {
	attachHelperSession,
	BOT_HELPER_MAX_RESTART_RETRIES,
	type BotHelperRecord,
	claimHelperResult,
	finishHelper,
	helperCardPayload,
	helperSessionsDir,
	helpersForBot,
	helpersForParent,
	listBotHelpers,
	prepareHelperRetry,
	readBotHelper,
	releaseHelperClaim,
	removeBotHelper,
	reserveHelper,
	stopBotHelper,
	updateHelperProgress,
} from "../bots/helpers/store";
import { emitBotHelperSubagentTelemetry } from "../bots/helpers/subagent-bridge";
import {
	botComputerLevelSettings,
	botHelperLaneSettings,
	botLaneSettings,
	botPermissionSettings,
	botWorkSurfaceSettings,
	canBotReachBot,
	laneMemorySettings,
	resolveBotCodeMode,
} from "../bots/lane-policy";
import { BOT_PROFILE_NAME_MAX, isLegalBotTint, matchingTint, validateBotAvatar } from "../bots/look";
import { renderBotPersona } from "../bots/persona";
import {
	appendPendingReactionNotesToManager,
	normalizeReaction,
	type ReactionEntry,
	reactionKey,
	type ReactionNote,
	reactionNoteContent,
	reactionNoteDetails,
	ReactionNotesStore,
	ReactionsStore,
} from "../bots/reactions";
import { placeBotInSection, readBotSections, writeBotSections } from "../bots/sections";
import { pickBotSessions, pickGroupSessions } from "../bots/session-lookup";
import { judgeBotPartAction } from "../bots/steward";
import {
	type BotAvatarPhotoMime,
	type BotCodeMode,
	botHasAvatarPhoto,
	type BotIdentity,
	botNameForListing,
	botWorkspaceDir,
	deleteBot,
	ensureMainBot,
	isAvatarInlinePhotoInput,
	isAvatarPhotoFilePath,
	listBots,
	normalizeBotAvatarPhotoFromFile,
	normalizeBotAvatarPhotoFromInput,
	parseBotCodeMode,
	readBot,
	readBotPersona,
	resolveBotExtraWorkspaces,
	resolveBotWorkspace,
	setBotCurrentPart,
	writeBot,
	writeBotAvatarPhoto,
	writeBotPersonaPart,
} from "../bots/store";
import { renderBotTeamSection } from "../bots/team-prompt";
import { applyBotTemplate, listBotTemplates, readBotTemplate } from "../bots/templates";
import {
	type BotWork,
	claimBotWorkResultDelivery,
	createBotWork,
	deleteBotWorks,
	listBotWorks,
	readBotWork,
	resumeBotWork as resumeBotWorkRecord,
	updateBotWork,
	waitingWorksOf,
} from "../bots/work";
import { mirrorBotWorkToSharedBoard } from "../bots/work-board-bridge";
import { formatWorkResultMessage, workResultDeliveryLane } from "../bots/work-return";
import type { WorkspaceSessionInfo } from "../collab/protocol";
import { isWireAgentEvent, toWireAgentEvent } from "../collab/wire-guard";
import { findConfigFile } from "../config";
import type { ModelRegistry } from "../config/model-registry";
import { parseModelPattern, resolvePrewalkTarget, resolveProviderModelReference } from "../config/model-resolver";
import type { PromptTemplate } from "../config/prompt-templates";
import type { Settings } from "../config/settings";
import type { CustomTool } from "../extensibility/custom-tools/types";
import type { Skill } from "../extensibility/skills";
import type { FileSlashCommand } from "../extensibility/slash-commands";
import type { ProjectPromptOverlay } from "../extensibility/token-budget";
import { FileIndexService } from "../file-index";
import { GoalContinuationController } from "../goals/continuation-controller";
import { goalFromModeData } from "../goals/state";
import { groupDecider } from "../groups/decider";
import { runRoomTurn } from "../groups/room-turn";
import { resolveAutoChoice, routeMessage } from "../groups/routing";
import {
	adminsOf,
	deleteGroup,
	goalRunAfterWrite,
	type GroupIdentity,
	groupWorkspaceDir,
	isDirectRoom,
	listGroups,
	mutateGroupTasks,
	mutateGroupTodos,
	readGroup,
	responderOf,
	setGroupCurrentPart,
	writeGroup,
} from "../groups/store";
import {
	bindableEngines,
	buildSessionLocalAgentInfo,
	DRIVABLE_KINDS,
	normalizeSessionEngineInput,
	resolveDefaultSessionEngine,
	type SessionLocalAgentInfo,
	validateEngineBinding,
} from "../local-agents/binding";
import { sanitizeCustomLocalAgents } from "../local-agents/custom";
import { findExecutable } from "../local-agents/detect";
import { createDaemonPermissionBridge, normalizeApprovalMode } from "../local-agents/permission-bridge";
import {
	parseProfileEngineRef,
	profileEnvFor,
	profileSpawnArgs,
	sanitizeLocalAgentProfiles,
} from "../local-agents/profiles";
import {
	disposeLocalDriversForSession,
	ensureLocalAcpApiRegistered,
	getLocalSessionPermissionGuardMode,
	LOCAL_PROVIDER_ID,
	localAgentModel,
	localEngineIdOf,
	localEngineModelOf,
	registerLocalAcpDriver,
	updateLocalSessionEffort,
	updateLocalSessionMode,
	updateLocalSessionModel,
	updateLocalSessionPermissionMode,
} from "../local-agents/provider";
import { builtinLocalAgent } from "../local-agents/registry";
import type { MCPManager, MCPServerConfig } from "../mcp";
import type { MCPResourceEntry } from "../mcp/manager";
import { MCP_CONNECTION_STATUS_EVENT_CHANNEL, type McpConnectionStatusEvent } from "../mcp/startup-events";
import type { MCPCompletionParams, MCPCompletionResult } from "../mcp/types";
import { onMemoryActivity } from "../memory-backend/activity";
import { initializeExtensions } from "../modes/runtime-init";
import { computeContextBreakdown } from "../modes/utils/context-usage";
import { presetsDir } from "../presets/locations";
import { PresetRegistry } from "../presets/registry";
import { previewLine, TRUNCATE_LENGTHS } from "../render/render-utils";
import type { AuthStorage } from "../session/auth-storage";
import { isBlobRef } from "../session/blob-store";
import type { SessionMemoryMode } from "../session/memory-mode";
import { PREWALK_STATE_CUSTOM_TYPE } from "../session/messages";
import { restorePrewalkFromJournal, toPersistedPrewalkState } from "../session/prewalk";
import { compressedPathOf, plainPathOf, resolveExistingPhysicalPathSync } from "../session/session-compression";
import { sessionHeaderPreset } from "../session/session-entries";
import type { SessionInfo, SessionStatus } from "../session/session-listing";
import { subagentParentIdOf } from "../session/session-listing";
import { peekDefaultSessionDir } from "../session/session-paths";
import {
	type ProjectionEvent,
	type ProjectionSampleSource,
	SessionProjectionRegistry,
} from "../session/session-projections";
import type { SnapcompactSavingsEstimate } from "../session/snapcompact-inline";
import { resolvePromptInput } from "../system-prompt";
import { checkHardBudgetExhausted, formatHardBudgetError } from "../task/budget-guard";
import { type ConfiguredThinkingLevel, parseConfiguredThinkingLevel } from "../thinking";
import { createBotHistoryTool } from "../tools/bot-history";
import {
	type BotTeamHandle,
	createAbandonWorkTool,
	createAnswerWorkTool,
	createAskDelegatorTool,
	createCancelWorkTool,
	createCheckWorkTool,
	createCreateBotTool,
	createCreateGroupTool,
	createDelegateBotTool,
	createDeleteBotTool,
	createDeleteGroupTool,
	createGroupTaskTool,
	createGroupTodoTool,
	createLeaveGroupTool,
	createListBotModelsTool,
	createListBotsTool,
	createListBotTemplatesTool,
	createPostToGroupTool,
	createReadGroupChatTool,
	createResumeWorkTool,
	createStopBotTool,
	createUpdateBotTool,
	createUpdateGroupTool,
} from "../tools/bot-team";
import type { ClientIntrospectHandle } from "../tools/client-introspect";
import type { CollabToolHandle } from "../tools/collab";
import { computerHolders } from "../tools/computer/holder";
import { createManageBotProfileTool } from "../tools/manage-bot-profile";
import { createMessageBotTool, type MessageBotHandle } from "../tools/message-bot";
import { createMessageUserTool } from "../tools/message-user";
import { createPluginManagerTools, type PluginManagementHandle } from "../tools/plugin-manager";
import { createReactTool } from "../tools/react";
import { sessionHasRunningRunCodeJobs } from "../tools/run-code-jobs";
import type { ScheduledTaskHandle } from "../tools/schedule-task";
import type { TodoPhase } from "../tools/todo";
import {
	TURN_SNAPSHOT_MAX_FILE_BYTES,
	TurnChangeRecorder,
	turnChangesSidecarPath,
	type TurnSummary,
} from "./changes-snapshot";
import { validateProjectMetadata, writeProjectMirror } from "./creation";
import { createExtensionManagerTools } from "./extension-lifecycle-tools";
import { pauseSidecarPath, readPauseSidecar, writePauseSidecar } from "./pause-sidecar";
import { createExtensionRuntimeTools } from "./plugin-runtime-tools";
import { usageLedgerFor, type UsageLedgerRecord, usageRowForEntry } from "./services/usage-ledger";
import { inferSessionOwnership } from "./session-list-kind";
import { deriveSessionPresence } from "./session-presence";
import { summarySidecarPath } from "./summary-sidecar";
import { ownerDisplayName, workspaceKindOf } from "./workspace-session-kind";

/**
 * Absolute paths a mutating tool call is about to write, for turn-snapshot
 * pre-image capture. Mirrors the GUI's artifact extraction (write: path
 * fields; edit/apply_patch: hashline `[path]` / `*** Update File:` headers
 * in the content argument; ast_edit: `paths[]`).
 */
function mutationAbsPaths(toolName: string, args: unknown, cwd: string): string[] {
	if (args === null || typeof args !== "object") return [];
	const a = args as Record<string, unknown>;
	const str = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v : null);
	const resolve = (p: string): string => (path.isAbsolute(p) ? p : path.resolve(cwd, p));
	const name = toolName.toLowerCase();
	if (/^(?:write|fs_write|fs-write|create)$/i.test(name)) {
		const p = str(a.file_path ?? a.path ?? a.filePath);
		return p ? [resolve(p)] : [];
	}
	if (/^(?:edit|apply_patch|patch|file_diff|diff|ast_edit)$/i.test(name)) {
		const content = str(a.content ?? a.patch ?? a.diff ?? a.replacement) ?? "";
		const paths: string[] = [];
		for (const rawLine of content.split("\n")) {
			const line = rawLine.replace(/\r$/, "");
			const header = /^\*{3} (?:Update|Add|Delete) File:\s*(.+)$/.exec(line.trim());
			if (header) {
				paths.push(header[1]!.trim());
				continue;
			}
			const trimmed = line.trimEnd();
			if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
				let body = trimmed.slice(1, -1).trim();
				const hash = /#[0-9a-fA-F]{4}$/.exec(body);
				if (hash) body = body.slice(0, hash.index);
				if (body.length >= 2 && (body[0] === '"' || body[0] === "'") && body[0] === body[body.length - 1]) {
					body = body.slice(1, -1);
				}
				if (body.length > 0) paths.push(body);
			}
		}
		if (name === "ast_edit" && Array.isArray(a.paths)) {
			for (const p of a.paths) if (typeof p === "string" && p.trim().length > 0) paths.push(p);
		}
		return [...new Set(paths)].map(resolve);
	}
	return [];
}

/** Stable per-project notes filename (cwd hash). */
async function hashProjectPath(cwd: string): Promise<string> {
	return createHash("sha1").update(cwd).digest("hex").slice(0, 16);
}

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

/**
 * `desktopSessionPromptInputs` plus the bot's persona, when a bot is creating
 * the session.
 *
 * The persona is the lane's whole identity: `IDENTITY`/`SOUL`/`USER` are read
 * from the bot's directory and appended AFTER the interface note — the note
 * describes the surface, the persona the speaker, and the later text is the
 * more specific instruction.
 *
 * A bot without persona files contributes nothing: an empty section would
 * render a heading over no body and read as a broken identity.
 */
async function botSessionPromptInputs(
	cwd: string,
	botId: string | undefined,
	agentDir: string,
	codeMode: BotCodeMode = "off",
): Promise<{ customSystemPrompt?: string; appendSystemPrompt?: string }> {
	const base = await desktopSessionPromptInputs(cwd);
	if (!botId) return base;
	const persona = renderBotPersona(botId, agentDir);
	// The team section is not part of the persona: a bot with blank persona
	// files still needs to know its team tools exist (that was the reported
	// failure — persona-only prompting left a bot describing its fleet from
	// the workbench peer roster). A roster that cannot be read contributes
	// nothing rather than failing the session, the same degradation the
	// persona itself gets.
	let team: string | null = null;
	try {
		const bot = readBot(botId, agentDir);
		if (bot) {
			const visibleBots = listBots(agentDir).filter(entry => entry.id === bot.id || canBotReachBot(entry, bot));
			const visibleGroups = listGroups(agentDir).filter(
				group => group.memberIds.includes(bot.id) || (bot.main === true && group.dm !== true),
			);
			team = renderBotTeamSection({
				bot: { id: bot.id, name: bot.name, main: bot.main },
				codeMode,
				bots: visibleBots,
				groups: visibleGroups,
			});
		}
	} catch (error) {
		logger.warn("bot team section unreadable", { id: botId, error: String(error) });
	}
	const sections = [persona, team].filter((entry): entry is string => entry !== null && entry.length > 0);
	if (sections.length === 0) return base;
	const appended = sections.join(String.fromCharCode(10, 10));
	const separator = String.fromCharCode(10, 10);
	return {
		...base,
		appendSystemPrompt: base.appendSystemPrompt ? base.appendSystemPrompt + separator + appended : appended,
	};
}

/** Lazy native desktop session singleton: `computer.capabilities` RPC reads
 *  macOS Screen Recording / Accessibility / Input permissions without
 *  spinning a new worker thread per call. The first call initializes the
 *  backend (worker thread stays resident for the daemon lifetime). */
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
 * gh CLI path: PATH first, then common install locations. Daemons launched
 * from the GUI (Electron) or launchd often lack /opt/homebrew/bin in PATH,
 * so `Bun.which("gh")` alone reports "not installed" for brew users.
 */
let ghBin: string | null | undefined;
function ghPath(): string | null {
	if (ghBin !== undefined) return ghBin;
	if (Bun.which("gh") !== null) {
		ghBin = "gh";
		return ghBin;
	}
	if (process.platform === "darwin") {
		for (const candidate of ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]) {
			if (fs.existsSync(candidate)) {
				ghBin = candidate;
				return ghBin;
			}
		}
	} else if (process.platform === "win32") {
		const programFiles = process.env.ProgramFiles;
		const candidate = programFiles ? path.join(programFiles, "GitHub CLI", "gh.exe") : "";
		if (candidate !== "" && fs.existsSync(candidate)) {
			ghBin = candidate;
			return ghBin;
		}
	}
	ghBin = null;
	return null;
}

/** M4 P1 连接器清单的一项（`connectors.list` wire 形状，session-host 权威）。 */
export interface ConnectorServerInfo {
	/** MCP 服务器原始配置名（白名单同款标识）。 */
	name: string;
	transport: "stdio" | "http" | "sse";
	/** manager 权威健康态——不凭配置显示「已连接」。 */
	status: "connected" | "connecting" | "disconnected";
	/** Auth kind declared by config, when any. */
	authType?: "oauth" | "apikey";
	/** Whether an OAuth credential is currently stored and not rejected. */
	authenticated?: boolean;
	/** True when disconnected due to missing OAuth grant or auth challenge. */
	authRequired?: boolean;
	/** OAuth scopes reported by config or auth challenge (non-secret). */
	scopes?: string[];
	/** Hostname of the target server endpoint (query strings stripped). */
	authDomain?: string;
	/** Catalog connector id when this server belongs to one (`connector:<id>`). */
	connectorId?: string;
	/** Bot ids this connector is switched off for (per-bot opt-out). */
	offForBots?: string[];
}

/**
 * Slash-command grouping for the GUI completion tags (category
 * badges). Keys are stable English ids; the GUI translates them.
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
import { readPersistedMessageQueueCount } from "../session/queued-message-store";
import {
	deriveHistoryModelAndThinking,
	readSdkNewestTimestamp,
	rekeyEntriesToViewSpace,
	snapshotFromJsonl,
} from "./jsonl-snapshot";

export { snapshotFromJsonl };

import { collectReviewContext } from "../approval/context";
import type { ApprovalLedger } from "../approval/ledger";
import { copyFor } from "../approval/matrix";
import { reviewApproval, type ReviewDeps } from "../approval/review";
import type { ApprovalRunOrigin } from "../approval/types";
import { botConnectorOffSet } from "../connectors/bot-filter";
import type { ConnectorConnectOutcome } from "../connectors/connect-outcome";
import { connectorIdFromServerName, connectorServerName } from "../connectors/types";
import type {
	ExtensionNotificationMessage,
	ExtensionSetting,
	ExtensionUIContext,
} from "../extensibility/extensions/types";
import type { AgentSession, Prewalk } from "../session/agent-session";
import { RunRecorder } from "../task/run-record";
import {
	type SubagentEventPayload,
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
	TASK_SUBAGENT_EVENT_CHANNEL,
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
} from "../task/types";
import { EventBus } from "../utils/event-bus";
import {
	type ApprovalBridge,
	approvalRequestPayload,
	askRequestPayload,
	browserHandoffRequestPayload,
	computerHandoffRequestPayload,
	connectorRequestPayload,
	createApprovalBridge,
	credentialUseRequestPayload,
	mailConnectRequestPayload,
	mailSendRequestPayload,
	oneTimeCodeRequestPayload,
	type PendingApproval,
	type PendingSecret,
	secretProxyApprovalPayload,
	secretRequestPayload,
} from "./approval-bridge";
import { addApprovalGrant, readApprovalGrants } from "./approval-grants-store";
import { type BatchedEvent, EventBatcher } from "./event-batcher";
import { AppendJournal, catchupPlan, catchupRecordsPlan } from "./journal";
import {
	LIVE_BUDGET_BASE,
	LIVE_BUDGET_POLICY,
	type LiveBudgetAction,
	type LiveBudgetDiagnostics,
	type LiveBudgetEvictionRecord,
	liveBudgetMemoryMetrics,
	type LiveBudgetMemorySample,
	type LiveBudgetPolicy,
	type LiveBudgetPressureReading,
	type LiveBudgetState,
	type LiveDisposalReason,
	nextLiveBudgetState,
	normalizeLiveBudgetPolicy,
	sampleLiveBudgetMemory,
} from "./live-budget";
import { type McpAuthFlowPort, type McpAuthRequest, runMcpAuthorization } from "./mcp-auth-bridge";
import { acquireSessionOwnerLock, sessionLocksDir, type SessionOwnerLock } from "./session-owner-lock";
import { type MaterializedRow, ViewStore, viewStorePath } from "./view-store";

export interface DaemonOptions {
	socketPath?: string;
	/** Optional WebSocket port (browser-reachable JSON-RPC transport). */
	wsPort?: number;
	/** Explicit bind address for the WebSocket transport (defaults to loopback,
	 *  or `0.0.0.0` when `remoteToken` is set). Non-loopback requires `remoteToken`. */
	wsHost?: string;
	/** Optional HTTP port serving a renderer bundle (desktop web UI or compat
	 *  client-core bundle). */
	webPort?: number;
	/** Which renderer bundle `--web-port` serves. Defaults to `"compat"`, or
	 *  `"desktop"` when `--remote-token` is set with `--web-port`. */
	webSurface?: "desktop" | "compat";
	/** Allow `--web-port` to bind LAN interfaces (private networks only;
	 *  requires token auth in desktop mode). */
	webLan?: boolean;
	cwd?: string;
	/**
	 * Remote-access token. When set, the WS transport binds all interfaces
	 * and requires this token on every connection (Authorization: Bearer
	 * header, or `?token=` on the WebSocket URL for browsers that cannot
	 * set headers). Absent => loopback-only, with a per-boot token written
	 * to `ws.token` beside `ws.port`.
	 */
	remoteToken?: string;
	/**
	 * What `system.shutdown` does after teardown completes. Defaults to
	 * terminating the process, which is what a real `musepi serve` needs: the
	 * shell asked the DAEMON to stop, so a process that released its socket and
	 * kept running would be a half-dead orphan holding a stale pid.
	 *
	 * Injectable because the process-exit decision belongs to the owner, not to
	 * the server object: an embedded daemon (tests, embedding hosts) must be
	 * able to exercise the teardown without taking its host down.
	 */
	onShutdownComplete?: () => void;
	/** Queue-lane ask reply wait budget (W340); tests shrink it. */
	botQueuedReplyTimeoutMs?: number;
	/**
	 * Internal tuning hook for the memory-aware live-session budget — not a
	 * user setting. Tests inject a deterministic sampler/policy; deployments
	 * may override thresholds without a settings surface.
	 */
	liveBudget?: {
		sample?: () => LiveBudgetMemorySample | null;
		policy?: Partial<LiveBudgetPolicy>;
	};
}

/**
 * Daemon runtime dir: socket + journal + materialized view store. Defaults
 * to a shared temp dir, but MUST be isolatable (MUSEPI_DAEMON_DIR) so test
 * daemons never collide with the user's: two daemons sharing the journal
 * dir race the materialized.db write lock and the journal compaction .tmp
 * rename — both crash the process.
 */
export const SOCKET_DIR = process.env.MUSEPI_DAEMON_DIR || path.join(os.tmpdir(), "musepi-daemon");

/**
 * One-shot daemon-startup sweep: remove EMPTY top-level slug dirs under the
 * sessions root. Deleting every session of a workspace leaves the slug dir
 * behind, and it would otherwise linger in the project list's disk scan
 * forever. rmdirSync only succeeds on truly empty dirs — anything with
 * content (session files, subagent artifacts) throws and stays. Best-effort:
 * a busy/locked dir is skipped, never fatal at startup.
 */
function sweepEmptySessionDirs(): void {
	const root = getSessionsDir();
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(root, { withFileTypes: true });
	} catch {
		return;
	}
	let swept = 0;
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		try {
			fs.rmdirSync(path.join(root, entry.name));
			swept++;
		} catch {
			/* non-empty or locked — keep */
		}
	}
	if (swept > 0) {
		logger.info("Swept empty session workspace dirs at startup", { swept });
	}
}

/** Minimal typed view over the live AgentSession's mode state. */
export interface ModeSessionLike {
	getGoalModeState?(): { enabled?: boolean; goal?: { objective?: string; status?: string } } | undefined;
	getPlanModeState?(): { enabled?: boolean } | undefined;
	getTodoPhases?(): TodoPhase[];
	isCompacting?: boolean;
}

/** Goal/plan mode + aggregated todo progress for the GUI badges. */
export function modesOf(session: unknown): {
	goalMode: { enabled: boolean; objective?: string; status?: string } | null;
	planMode: boolean;
	isCompacting: boolean;
	todo: {
		name: string;
		done: number;
		total: number;
		tasks: { content: string; status: string; blocker?: string }[];
	}[];
} {
	const s = session as ModeSessionLike;
	const goal = s.getGoalModeState?.();
	const phases = s.getTodoPhases?.() ?? [];
	return {
		goalMode: goal?.goal?.objective
			? { enabled: goal.enabled === true, objective: goal.goal.objective, status: goal.goal.status }
			: null,
		planMode: s.getPlanModeState?.()?.enabled === true,
		isCompacting: s.isCompacting === true,
		todo: phases
			.filter(p => p.tasks.length > 0)
			.map(p => ({
				name: p.name,
				done: p.tasks.filter(t => t.status === "completed").length,
				total: p.tasks.length,
				tasks: p.tasks.map(t => ({
					content: t.content,
					status: t.status,
					...(t.blocker ? { blocker: t.blocker } : {}),
				})),
			})),
	};
}
export const DEFAULT_SOCKET = path.join(SOCKET_DIR, "daemon.sock");
export const JOURNAL_DIR = path.join(SOCKET_DIR, "journal");
/** Process-level ownership files (daemon vs CLI/TUI direct writes). */
export const SESSION_LOCKS_DIR = sessionLocksDir();

/** Journal file for a session id (the daemon's only journal layout). */
export function journalFilePath(sessionId: string): string {
	return path.join(JOURNAL_DIR, `${sessionId}.journal.jsonl`);
}

/**
 * Snapcompact wire-savings estimates are memoized per live session — the
 * estimate scans the full message history (TUI /context parity), and the
 * GUI usage ring polls `session.contextUsage` every 3s, so recomputing on
 * every tick would burn CPU on large sessions. Keyed by the stats
 * revision (bumps on message/turn changes) + the messages/systemPrompt
 * array identity + the snapcompact settings; the estimate is gated on the
 * experimental settings, so the default configuration skips it entirely.
 */
const snapcompactEstimateCache = new WeakMap<
	AgentSession,
	{
		messagesRef: readonly unknown[];
		systemPromptRef: readonly string[];
		key: string;
		estimate: SnapcompactSavingsEstimate | null;
	}
>();

export function estimateSnapcompactSavings(session: AgentSession): SnapcompactSavingsEstimate | null {
	const renderSystemPrompt = String(session.settings.get("snapcompact.systemPrompt"));
	const renderToolResults = String(session.settings.get("snapcompact.toolResults"));
	if (renderSystemPrompt === "none" && renderToolResults === "false") return null;
	const shape = String(session.settings.get("snapcompact.shape"));
	const messages = session.messages;
	const systemPrompt = session.systemPrompt;
	const key = `${session.contextUsageRevision}|${renderSystemPrompt}|${renderToolResults}|${shape}`;
	const cached = snapcompactEstimateCache.get(session);
	if (cached && cached.messagesRef === messages && cached.systemPromptRef === systemPrompt && cached.key === key) {
		return cached.estimate;
	}
	try {
		const breakdown = computeContextBreakdown(session, { snapcompactSavings: true });
		const estimate = breakdown.snapcompact ?? null;
		snapcompactEstimateCache.set(session, { messagesRef: messages, systemPromptRef: systemPrompt, key, estimate });
		return estimate;
	} catch (err) {
		logger.debug("snapcompact savings estimate failed", { err: String(err) });
		return null;
	}
}

/** Live sessions with no activity (send or event) for this long are auto-closed. */
export const IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/** Bound on the durable-intent journal flush that runs before every tool call.
 *  The session file already holds the intent, so a wedged journal write must
 *  degrade to a warning instead of freezing the run before `execute()`. */
const DURABLE_INTENT_FLUSH_TIMEOUT_MS = 5_000;
const DEFAULT_PAIR_PORT = 8301;

function resolvePairPort(raw: string | undefined = process.env.MUSEPI_PAIR_PORT): number {
	const trimmed = raw?.trim();
	if (!trimmed || !/^\d+$/.test(trimmed)) return DEFAULT_PAIR_PORT;
	const parsed = Number(trimmed);
	return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : DEFAULT_PAIR_PORT;
}

/** Mobile pair endpoint port — resolves pair codes only (LAN). */
export const PAIR_PORT = resolvePairPort();
/**
 * Live-session budget: the GUI keeps every visited session live (idle-close
 * only after IDLE_TIMEOUT_MS), so a long session-switching pass accumulates
 * full agent runtimes (journal + materialized view + agent loop). The budget
 * starts at the historical 8 and follows process memory — expanding when
 * roomy, contracting under sustained pressure (see `live-budget.ts`). When the
 * live map exceeds the current budget the scanner closes the oldest IDLE
 * sessions — never a working/compacting one — and they stay listed + resumable
 * as snapshot-only history (activate() re-attaches on open).
 */

/**
 * Whether a live session is doing work the user never asked to stop.
 * Idle disposal must never reap one of these (issue #16): the LRU cap already
 * skipped streaming/compacting sessions, but the 30-minute idle timeout and the
 * per-session idleTimer did not — so a Goal-mode session left running in the
 * background was disposed mid-tool (`session_exit reason=dispose`,
 * pendingToolCalls=1) and came back as "previous process exited … will not
 * continue automatically". Switching GUI sessions must not cancel background
 * work; only genuinely idle runtimes are reclaimable.
 */
export function isLiveSessionBusy(live: {
	agentSession?: { isStreaming?: boolean; isCompacting?: boolean } | null;
	activeToolCalls?: { size: number };
	goalController?: { continuationPending: boolean };
}): boolean {
	if (live.agentSession?.isStreaming === true) return true;
	if (live.agentSession?.isCompacting === true) return true;
	if ((live.activeToolCalls?.size ?? 0) > 0) return true;
	if (live.agentSession && sessionHasRunningRunCodeJobs(live.agentSession)) return true;
	// A decided-but-not-yet-admitted goal continuation is work: disposing now
	// would drop the turn the controller is about to submit.
	if (live.goalController?.continuationPending === true) return true;
	return false;
}

/** Minimum gap between 👍 reaction wakes per session (W581, rakazo caliber). */
export const REACTION_THUMB_WAKE_COOLDOWN_MS = 30_000;

/** Minimal live-session shape the idle-dispose policy reads. */
export interface IdleCandidate {
	agentSession?: { isStreaming?: boolean; isCompacting?: boolean } | null;
	activeToolCalls?: { size: number };
	goalController?: { continuationPending: boolean };
	lastActivity: number;
}

/** One session the idle scanner will close, with why (diagnostics/tests). */
export interface IdleDisposeDecision {
	sessionId: string;
	reason: LiveDisposalReason;
	idleMs: number;
}

/**
 * Which live sessions the idle scanner should close, in close order, with
 * the reason. Pure (clock passed in) so the policy is testable without
 * waiting 30 minutes: a busy session is never a candidate for either the
 * idle timeout or the live budget — only genuinely idle runtimes are
 * reclaimable.
 */
export function planIdleDisposal(
	sessions: Iterable<readonly [string, IdleCandidate]>,
	now: number,
	idleTimeoutMs: number = IDLE_TIMEOUT_MS,
	maxLive: number = LIVE_BUDGET_BASE,
): IdleDisposeDecision[] {
	const entries = [...sessions];
	// 1. Idle timeout — skipped entirely for working sessions (issue #16).
	const decisions: IdleDisposeDecision[] = [];
	const survivors: (readonly [string, IdleCandidate])[] = [];
	for (const entry of entries) {
		const idleMs = Math.max(0, now - entry[1].lastActivity);
		if (!isLiveSessionBusy(entry[1]) && now - entry[1].lastActivity > idleTimeoutMs) {
			decisions.push({ sessionId: entry[0], reason: "idle-timeout", idleMs });
		} else {
			survivors.push(entry);
		}
	}
	// 2. Budget cap over what is left: oldest idle first, never a working one.
	if (survivors.length > maxLive) {
		const excess = survivors.length - maxLive;
		const oldest = survivors
			.filter(([, live]) => !isLiveSessionBusy(live))
			.sort((a, b) => a[1].lastActivity - b[1].lastActivity)
			.slice(0, excess);
		for (const [id, live] of oldest) {
			decisions.push({ sessionId: id, reason: "live-budget", idleMs: Math.max(0, now - live.lastActivity) });
		}
	}
	return decisions;
}

/** Backward-compatible id-only projection of {@link planIdleDisposal}. */
export function idleDisposePlan(
	sessions: Iterable<readonly [string, IdleCandidate]>,
	now: number,
	idleTimeoutMs: number = IDLE_TIMEOUT_MS,
	maxLive: number = LIVE_BUDGET_BASE,
): string[] {
	return planIdleDisposal(sessions, now, idleTimeoutMs, maxLive).map(decision => decision.sessionId);
}

/**
 * Tail-window the initial snapshot: the GUI opens a
 * session showing the LATEST messages and pages older history up as the
 * user scrolls (session.history) — the full transcript is never shipped
 * (or held) up front. `tail` rides on the returned snapshot: hasMore =
 * older history exists, beforeId = cursor for session.history (the
 * oldest entry in the tail).
 */
export const TAIL_ENTRIES = 200;
export interface TailInfo {
	hasMore: boolean;
	beforeId: string | null;
}
/**
 * Payload omission for shipped snapshots (opencode `omitToolFileData`
 * parity): a long session's tail can still carry megabytes of bash output
 * or base64 screenshots, and the GUI only displays the mounted window.
 * Heavy blocks ship as empty shells carrying an `omitted` marker
 * ({entryId, bytes}); the GUI restores an entry on first display via
 * `session.entryPayload`. Live view objects are never mutated — changed
 * entries are shallow copies, untouched entries keep their reference.
 */
export const OMIT_TEXT_CHARS = 16_384;

interface OmittedBlock {
	omitted: { entryId: string; bytes: number };
	[key: string]: unknown;
}

function omitBlock(block: unknown, entryId: string): unknown {
	if (!block || typeof block !== "object") return block;
	const record = block as Record<string, unknown>;
	if (
		record.type === "image" &&
		typeof record.data === "string" &&
		record.data.length > 0 &&
		!isBlobRef(record.data)
	) {
		return { ...record, data: "", omitted: { entryId, bytes: record.data.length } } satisfies OmittedBlock;
	}
	const textKey =
		record.type === "text" && typeof record.text === "string"
			? "text"
			: record.type === "thinking" && typeof record.thinking === "string"
				? "thinking"
				: undefined;
	if (textKey) {
		const text = record[textKey] as string;
		if (text.length > OMIT_TEXT_CHARS) {
			return { ...record, [textKey]: "", omitted: { entryId, bytes: text.length } } satisfies OmittedBlock;
		}
	}
	return block;
}

export interface HistoryPage {
	entries: unknown[];
	hasMore: boolean;
	remaining: number;
	nextBeforeId: string | null;
	stale: boolean;
}

/** Page `entries` before `beforeId` (LAST occurrence) and omit heavy payloads on the page only. */
export function pageHistoryEntries(
	entries: readonly unknown[],
	beforeId: string | undefined,
	max: number,
): HistoryPage {
	let start = entries.length;
	if (beforeId) {
		let idx = -1;
		for (let i = entries.length - 1; i >= 0; i--) {
			if ((entries[i] as { id?: unknown } | null)?.id === beforeId) {
				idx = i;
				break;
			}
		}
		if (idx === -1) {
			return { entries: [], hasMore: false, remaining: 0, nextBeforeId: null, stale: true };
		}
		start = idx;
	}
	const from = Math.max(0, start - max);
	const page = omitHeavyEntryPayloads(entries.slice(from, start));
	return {
		entries: page,
		hasMore: from > 0,
		remaining: from,
		nextBeforeId: (page[0] as { id?: unknown } | undefined)?.id ? String((page[0] as { id: unknown }).id) : null,
		stale: false,
	};
}

/** Copy-on-write omission pass; entries without heavy blocks return as-is. */
export function omitHeavyEntryPayloads<T>(entries: readonly T[]): T[] {
	return entries.map(entry => {
		const raw = entry as unknown as Record<string, unknown>;
		const entryId = typeof raw.id === "string" ? raw.id : "";
		const message = raw.message as { content?: unknown } | undefined;
		if (message && Array.isArray(message.content)) {
			let changed = false;
			const content = message.content.map(block => {
				const omitted = omitBlock(block, entryId);
				if (omitted !== block) changed = true;
				return omitted;
			});
			if (changed) return { ...(entry as object), message: { ...message, content } } as unknown as T;
			return entry;
		}
		// String-carried content (bashExecution/custom_message rows).
		if (typeof raw.content === "string" && raw.content.length > OMIT_TEXT_CHARS) {
			return {
				...(entry as object),
				content: "",
				omittedPayload: { entryId, bytes: raw.content.length },
			} as unknown as T;
		}
		return entry;
	});
}

export function applyTailWindow<T extends { entries?: readonly unknown[] }>(
	snap: T,
	limit: number,
): T & { tail: TailInfo } {
	const entries = snap.entries ?? [];
	if (entries.length <= limit) {
		return { ...snap, entries: omitHeavyEntryPayloads(entries), tail: { hasMore: false, beforeId: null } };
	}
	const firstKept = entries[entries.length - limit] as { id?: unknown } | undefined;
	if (typeof firstKept?.id !== "string") {
		// SessionEntry.id is typed required, so this is "impossible" — but when
		// it happens (corrupted/compacted row) the old contract shipped
		// hasMore:true with beforeId:null, which the client folds into "no
		// paging entry" and the user silently loses the whole older history
		// (P0-8). Warn loudly; the client now derives the cursor from its own
		// oldest loaded entry when beforeId is missing, so history stays
		// reachable.
		logger.warn(
			"[daemon] tailSnapshot: oldest kept entry has no string id — client will derive the history cursor from its loaded window",
			{
				sessionEntries: entries.length,
			},
		);
	}
	return {
		...snap,
		entries: omitHeavyEntryPayloads(entries.slice(-limit)),
		tail: { hasMore: true, beforeId: typeof firstKept?.id === "string" ? firstKept.id : null },
	};
}

export function tailSnapshot<T extends { entries?: readonly unknown[] }>(snap: T): T & { tail: TailInfo } {
	return applyTailWindow(snap, TAIL_ENTRIES);
}
/** Full-turn index item — the wire shape of client-core's TurnIndexItem
 *  (M1.11 turn-index.ts). session.turns ships these so the GUI's TurnRail
 *  covers turns the tail window never loaded: the client builds its index
 *  from the LOADED entries only, so on long sessions the rail silently
 *  dropped everything older than the paged-in window. One ~120B record per
 *  turn regardless of how much history is materialized. */
export interface DaemonTurnItem {
	/** Absolute entry index of the turn's start entry. */
	startIdx: number;
	entryId: string;
	timestamp: string;
	summary: string;
	kind: "user" | "advisor";
}
export const TURN_SUMMARY_MAX = 90;
/** Turn-start test. Delegates to the ONE canonical predicate
 *  (`isTurnStartEntry`, @musepi/pi-wire) instead of restating the rule: this
 *  was a hand-copied twin whose only guard was a comment, and turn boundaries
 *  feed the turn rail, the trajectory map and entry-id jumps — so drift here
 *  is an app-wide miscount, not a local bug. (The old comment named
 *  client-core as the source of truth; the canonical home is pi-wire.)
 *
 *  The narrowing stays local because journal records arrive as `unknown`:
 *  `isTurnStartEntry` dereferences `message.role` unguarded once
 *  `type === "message"`, so a malformed line would throw instead of being
 *  skipped. */
function daemonIsTurnStart(e: unknown): boolean {
	return typeof e === "object" && e !== null && isTurnStartEntry(e as SessionEntry);
}
/** Summary text of a turn-start entry: user messages carry the text under
 *  `message.content` (string or text-content blocks); an advisor note carries
 *  it under `details.notes[].note` — see advisorNoteText for why `content`
 *  must not be used there. */
function daemonEntryText(e: unknown): string {
	const rec = e as { type?: unknown; message?: { content?: unknown }; details?: unknown } | null;
	if (rec?.type === "custom_message") return advisorNoteText(rec.details);
	const c = rec?.message?.content;
	if (typeof c === "string") return c;
	if (Array.isArray(c)) {
		return c
			.filter(b => typeof b === "object" && b !== null && (b as { type?: unknown }).type === "text")
			.map(b => (b as { text?: unknown }).text ?? "")
			.filter(s => typeof s === "string")
			.join(" ");
	}
	return "";
}
export function buildDaemonTurnIndex(entries: readonly unknown[]): DaemonTurnItem[] {
	const out: DaemonTurnItem[] = [];
	for (let i = 0; i < entries.length; i++) {
		const e = entries[i];
		if (!daemonIsTurnStart(e)) continue;
		const rec = e as { id?: unknown; timestamp?: unknown; type?: unknown };
		const entryId = typeof rec.id === "string" ? rec.id : String(rec.id ?? "");
		const timestamp = typeof rec.timestamp === "string" ? rec.timestamp : String(rec.timestamp ?? "");
		out.push({
			startIdx: i,
			entryId,
			timestamp,
			summary: daemonEntryText(e).replace(/\s+/g, " ").trim().slice(0, TURN_SUMMARY_MAX),
			kind: rec.type === "message" ? "user" : "advisor",
		});
	}
	return out;
}
export const IDLE_SCAN_INTERVAL_MS = 60 * 1000;
/** Bounded ring of recent scanner/timer evictions exposed by diagnostics. */
export const LIVE_BUDGET_EVICTION_LOG_LIMIT = 20;

// Live 消息树 seam(/tree 语义,2026-08-21):wire 事件在消息发射时尚未入树
// (agent.appendMessage 先发事件、sessionManager.appendMessage 后插入),此刻
// sessionManager 的叶子即该消息的父节点。把叶子(或其最近的 MESSAGE 祖先)
// 的 messageKey 打上,wire 事件即携带 parentId 直达 GUI(MaterializedView
// 保留 message.parentId),GUI 侧 lib/message-tree.ts 即可重建会话内条目树。
// 白名单覆盖 custom/hookMessage(顾问卡、hook 通知):漏掉它们会让卡片
// parentId=null,GUI 把尾卡片当"真根"走链,旧消息整批被隐藏 + 地图深度
// 全塌成 1(实机回归 2026-09-27)。messageKey 对 custom role 是
// "custom:<ts>",与 view 的 custom 条目键一致,父链可跨 role 链接。
const LIVE_PARENT_ID_ROLES = new Set(["user", "assistant", "toolResult", "custom", "hookMessage"]);

/** Session-manager seam the stamper reads (structural subset — the SDK
 *  manager carries more; the daemon must not import SDK internals here). */
export interface LiveParentIdManager {
	getLeafEntry(): { type?: string; message?: WireMessage; parentId?: string | null } | undefined;
	getEntries?(): Array<{ id: string; type?: string; message?: WireMessage; parentId?: string | null }>;
}

/** Stamp `message.parentId` (messageKey space) from the session-manager leaf
 *  unless the message already carries one or its role is outside the live
 *  tree seam. Non-message leaves (model_change / custom / thinking_level_change)
 *  resolve to the nearest MESSAGE ancestor so the /tree projection stays
 *  connected. The leaf id is the SDK entry id (generateId hex), but the
 *  materialized view keys its entries by messageKey ("role:timestamp") —
 *  the conversion is what lets the GUI tree link parent ↔ child across the
 *  two id spaces. */
export function stampLiveMessageParentId(
	message: { role?: string; parentId?: string | null },
	mgr: LiveParentIdManager | null,
): void {
	if (!LIVE_PARENT_ID_ROLES.has(message.role ?? "") || message.parentId !== undefined) return;
	const parentEntry = mgr?.getLeafEntry();
	let parentMsg: WireMessage | null = null;
	if (parentEntry) {
		if (parentEntry.type === "message" && parentEntry.message) {
			parentMsg = parentEntry.message;
		} else {
			// The leaf is a non-message entry (model_change / custom /
			// thinking_level_change): the new message's parentId must point at
			// the nearest MESSAGE ancestor so the /tree projection stays
			// connected (scattered single-node trees otherwise). Rare path —
			// build the hex map only here.
			const entries = mgr?.getEntries?.() ?? [];
			const byHex = new Map(entries.map(e => [e.id, e]));
			let cur = parentEntry.parentId ? byHex.get(parentEntry.parentId) : undefined;
			const seen = new Set<string>();
			while (cur && !seen.has(cur.id)) {
				seen.add(cur.id);
				if (cur.type === "message" && cur.message) {
					parentMsg = cur.message;
					break;
				}
				cur = cur.parentId ? byHex.get(cur.parentId) : undefined;
			}
		}
	}
	message.parentId = parentMsg ? messageKey(parentMsg) : null;
}
/** Single JSON-RPC request cap. Raised 4→16 MiB (2026-09-18, #23 follow-up):
 *  `stt.transcribe` ships 16 kHz mono float JSON (~127 KB/s after the client
 *  quantises to 5 decimals), so 4 MiB capped dictation at ~30 s and mobile
 *  recording had no headroom. 16 MiB gives ~2 min at the same rate and matches
 *  collab/relay-server.ts's DEFAULT_MAX_FRAME_BYTES, so the two transports no
 *  longer disagree about what "too large" means. */
export const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

/** Cross-bot relay ceiling (W340 D3, rakazo `BOT_MESSAGE_MAX_HOPS`):
 *  hop = sender session's last incoming hop + 1 per ask/tell/note. */
export const BOT_MESSAGE_MAX_HOPS = 100;
/** How long a completed bot delivery stays dedupe-replayable (W340 D2). */
export const BOT_DELIVERY_DEDUPE_TTL_MS = 10 * 60 * 1000;
export const BOT_DELIVERY_CACHE_MAX = 256;
/** Upper bound for a queue-lane ask waiting on the receiver's new turn. */
export const BOT_QUEUED_REPLY_TIMEOUT_MS = 15 * 60 * 1000;

/** Store-entry content to searchable text (string or text-part array). */
function flattenStoreContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map(part =>
				part && typeof part === "object" && (part as { type?: unknown }).type === "text"
					? String((part as { text?: unknown }).text ?? "")
					: "",
			)
			.join("");
	}
	return "";
}
/** Journal catch-up pages: flush + yield every N records so a huge replay
 *  (long idle gap) interleaves with other traffic instead of flooding. */
const CATCHUP_PAGE_SIZE = 500;
/** Idle-recap delay bounds (TUI event-controller parity). */

// ── JSON-RPC 2.0 ────────────────────────────────────────────────────────────

export interface RpcRequest {
	jsonrpc: "2.0";
	id: number | string;
	method: string;
	params?: unknown;
}

/** A tool call currently executing in a live session, retained so a GUI
 *  (re)subscribe can hydrate the composer's running-tool visuals — the
 *  live `tool_execution_*` envelopes are stream-only and never replay. */
interface ActiveToolCall {
	toolCallId: string;
	toolName: string;
	args: unknown;
	intent?: string;
	partialResult?: unknown;
	/** Wall-clock ms — mirrors the GUI ActiveTool.startedAt contract. */
	startedAt: number;
}

/** Runtime-narrowed read of a task-subagent payload's ownership tag.
 *  `undefined` = untagged (legacy/unknown emitter). */
function taggedSessionIdOf(data: unknown): string | undefined {
	if (data !== null && typeof data === "object" && "sessionId" in data) {
		return typeof data.sessionId === "string" ? data.sessionId : undefined;
	}
	return undefined;
}

/** Per-session view of the shared daemon EventBus: task-subagent channel
 *  payloads emitted by THIS session get stamped with its id, so the
 *  per-session stream fan-out can route frames to the owning session's
 *  subscribers only (the bus itself is process-global — without the tag,
 *  session A's swarm visuals leak into session B's stream). */
export class SessionScopedEventBus extends EventBus {
	#parent: EventBus;
	#sessionId: string;
	constructor(parent: EventBus, sessionId: string) {
		super();
		this.#parent = parent;
		this.#sessionId = sessionId;
	}
	/** Bind the owning session id. For `session.create` the id is minted
	 *  inside createAgentSession (so it's unknown at construction time) —
	 *  the daemon calls this right after adopting the live session. */
	setSessionId(sessionId: string): void {
		this.#sessionId = sessionId;
	}
	override emit(channel: string, data: unknown): void {
		if (
			(channel === TASK_SUBAGENT_PROGRESS_CHANNEL ||
				channel === TASK_SUBAGENT_LIFECYCLE_CHANNEL ||
				channel === TASK_SUBAGENT_EVENT_CHANNEL) &&
			taggedSessionIdOf(data) === undefined
		) {
			this.#parent.emit(channel, { ...(data as Record<string, unknown>), sessionId: this.#sessionId });
			return;
		}
		this.#parent.emit(channel, data);
	}
	override on(channel: string, handler: (data: unknown) => void): () => void {
		// Listeners live on the parent so this view also receives traffic
		// from other emitters; nothing registers locally.
		return this.#parent.on(channel, handler);
	}
	override clear(): void {
		// Clearing must never nuke the shared bus's listeners.
	}
}

// ── Session host ────────────────────────────────────────────────────────────

/** Flatten an assistant message's content parts to plain text (channel reply
 *  pushes send text only — toolResult/thinking parts are skipped). */
export function assistantReplyText(message: unknown): string {
	const content = (message as { content?: unknown } | null | undefined)?.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter(part => (part as { type?: string })?.type === "text")
		.map(part => String((part as { text?: string }).text ?? ""))
		.join("")
		.trim();
}

export interface LiveSession {
	sessionId: string;
	agentSession: AgentSession;
	/** Goal auto-continuation for this session (daemon-owned, UI-independent). */
	goalController: GoalContinuationController;
	/** Session workspace root — also the key for this session's cwd-scoped
	 *  MCP manager (project MCP config discovery). */
	cwd: string;
	/** Settings contributed by loaded extensions (registerSetting), keyed by
	 *  setting key — merged into settings.schema for the GUI/TUI panels.
	 *  Value carries the owning extension path so the GUI can group
	 *  declarative schema cards per extension without a React component. */
	extensionSettings: Map<string, { setting: ExtensionSetting; extensionPath: string }>;
	/** When false, the session-tree title never falls back to the first
	 *  user message (Settings → 会话 → 自动生成会话标题 off). */
	autoTitle: boolean;
	/** 会话预设 id:adopt 时取 SDK 会话 header,缺失回落守护进程快照头;
	 *  创建路径由 createSession 显式补写(SDK 的 create 不写 header)。
	 *  消费方:session.modes → GUI 的 design 风格 chip 与上下文面板预设名。 */
	agentPreset?: string;
	/** Bound local-agent engine route (`local:<bindingId>[/<modelId>]`) when
	 *  this session runs on a local ACP / Codex / Claude runtime; absent = native. */
	engine?: string;
	/** Workbench local-agent thinking effort override when bound to an ACP engine. */
	localEffort?: string;
	/** Last native `provider/id` model before switching to a local engine, so
	 *  switching back to `"native"` restores the user's previous native model. */
	previousNativeModel?: string;
	/** Journal tail is the only sequence space. Non-journaled stream kinds
	 *  (approval/ask, agent progress, title, recap, pause) carry seq 0 and
	 *  apply in arrival order; clients gate catchup only on kind:"event". */
	journal: AppendJournal | null;
	/** Journal seq assigned before an asynchronously fanned-out start reaches this host. */
	durableToolIntentSeqs: WeakMap<object, number>;
	view: MaterializedView;
	subscribers: Map<string, (event: SessionStreamEvent) => void>;
	/** Currently-executing tool calls (subscribe-time hydration of the GUI
	 *  composer's running-tool visuals — see ActiveToolCall). */
	activeToolCalls: Map<string, ActiveToolCall>;
	/** Latest progress payload per running subagent owned by THIS session
	 *  (subscribe-time hydration of the swarm visuals — the agent frames
	 *  are stream-only, so a re-subscribing client would otherwise start
	 *  blank until the next frame arrives). */
	subagentProgress: Map<string, SubagentProgressPayload>;
	/** Orchestration records, folded from the same lifecycle events this session
	 *  already forwards. In-memory and bounded — see `task/run-record`. */
	runRecorder: RunRecorder;
	/** Last activity (send or event) — drives the idle auto-dispose. */
	lastActivity: number;
	/** Idle timer; cleared on close/dispose. */
	idleTimer: ReturnType<typeof setTimeout> | null;
	/** Un-sent composer draft (GUI reports via session.setDraft) — the
	 *  daemon-side analogue of the TUI's editor-draft recap guard. */
	editorDraft: boolean;
	/** Active approval run origin for this session (defaults to interactive). */
	approvalOrigin?: ApprovalRunOrigin;
	/** GUI tool-approval gate (approval-select UI context + pending table). */
	approvals: ApprovalBridge;
	/** Parked MCP authorization cards, keyed by requestId. The live push is the
	 *  fast path; this map is the snapshot hydration path for a reconnect. */
	pendingMcpAuth: Map<string, McpAuthRequest>;
	/** Send idempotency for this live session: request identity → content
	 *  fingerprint. The index is rebuilt from persisted user-message fields on
	 *  the first send after a daemon restart. */
	clientRequests: Map<string, string>;
	/** True after the first send rebuilt `clientRequests` from the persisted
	 *  user messages (daemon restart / resumed history). */
	clientRequestIndexBuilt: boolean;
	/** Process-level ownership of this session file (daemon vs CLI/TUI). */
	ownerLock: SessionOwnerLock | null;
	/** Per-session freeze gate (TUI `/pause` parity): engaging it parks every
	 *  agent loop of THIS session (main, subagents, advisor) at its next safe
	 *  boundary — other sessions keep running. */
	pauseGate: AgentPauseGate;
	/** Publish an approval request to all subscribers as an envelope. */
	publishApproval(record: PendingApproval): void;
	/** Broadcast a wire event (journal + materialized view + subscribers)
	 *  without touching agent state — for RPC paths whose side effects are
	 *  already recorded in the session (see session.bashCommand). */
	publishWireEvent(
		event: Parameters<typeof AgentSession.prototype.subscribe>[0] extends (e: infer E) => void ? E : never,
	): void;
	dispose: () => void;
}

/** A connected RPC client; `send` writes a newline-framed JSON message. */
export interface DaemonConnection {
	readonly id: string;
	send(message: unknown): void;
	/** Bytes buffered on the transport's write side (backpressure probe). */
	writableLength?: () => number;
	/** Peer address when the transport knows it (WebSocket); unix sockets omit it. */
	remoteAddress?: string;
	/** Remote-access authorization scope for this connection (defaults to `"owner"`). */
	accessScope?: "owner" | "viewer";
	/** Device grant ID when authenticated via `RemoteAccessGrantStore`. */
	grantId?: string;
}

/**
 * Read-only session-create discoveries shared across daemon sessions so
 * every session.create after the first skips the re-scan. Only file scans
 * and singleton constructions live here — per-session state (SessionManager,
 * extension LOADING, MCP discovery, watchdog/advisor/repo-context reads) is
 * deliberately NOT cached (extensionRunner and MCP servers are per-session /
 * per-host by design with effects).
 */
export interface CachedSessionDiscovery {
	/** Resolved cwd the discovery ran against. */
	cwd: string;
	/** Resolved agentDir. */
	agentDir: string;
	settings: Settings;
	modelRegistry: ModelRegistry;
	contextFiles: Array<{ path: string; content: string; depth?: number }>;
	promptTemplates: PromptTemplate[];
	slashCommands: FileSlashCommand[];
	skills: Skill[];
	/** Extension SOURCE PATHS only — loading happens per `(cwd, entry set)`
	 *  through the shared session-plugin cache; per-session work (listeners,
	 *  prompt contributions, effects) is scoped to the session. */
	extensionPaths: string[];
}

/**
 * Directory-mtime fingerprint of the roots the cached discoveries scan
 * (agentDir + cwd + their well-known capability/config subdirs and flat
 * files). Directory mtimes bump when entries are added/removed, so new
 * skills/prompts/commands/extensions/AGENTS.md appear without a daemon
 * restart; file mtimes catch content edits of the flat config files.
 * Existence-tolerant: a missing root hashes as "0".
 */
async function discoveryMtimeKey(
	cwd: string,
	agentDir: string,
	extraSkillRoots: readonly string[] = [],
): Promise<string> {
	const roots = [
		agentDir,
		path.join(agentDir, "config.yml"),
		path.join(agentDir, "config.yaml"),
		path.join(agentDir, "models.yml"),
		path.join(agentDir, "skills"),
		path.join(agentDir, "prompts"),
		path.join(agentDir, "commands"),
		path.join(agentDir, "extensions"),
		path.join(agentDir, "context"),
		path.join(agentDir, "AGENTS.md"),
		path.join(agentDir, "WATCHDOG.md"),
		path.join(agentDir, "WATCHDOG.yml"),
		path.join(agentDir, "WATCHDOG.yaml"),
		path.join(agentDir, "SYSTEM.md"),
		path.join(agentDir, "APPEND_SYSTEM.md"),
		cwd,
		path.join(cwd, ".omp"),
		path.join(cwd, ".claude"),
		path.join(cwd, ".musepi"),
		path.join(cwd, "AGENTS.md"),
		path.join(cwd, ".omp", "AGENTS.md"),
		path.join(cwd, ".claude", "AGENTS.md"),
		path.join(cwd, ".musepi", "AGENTS.md"),
		path.join(cwd, ".omp", "prompts"),
		path.join(cwd, ".claude", "prompts"),
		path.join(cwd, ".musepi", "prompts"),
		path.join(cwd, ".omp", "commands"),
		path.join(cwd, ".claude", "commands"),
		path.join(cwd, ".musepi", "commands"),
		path.join(cwd, ".omp", "extensions"),
		path.join(cwd, ".claude", "extensions"),
		path.join(cwd, ".musepi", "extensions"),
		path.join(cwd, ".omp", "skills"),
		path.join(cwd, ".claude", "skills"),
		path.join(cwd, ".musepi", "skills"),
		path.join(cwd, ".omp", "context"),
		path.join(cwd, ".claude", "context"),
		path.join(cwd, ".musepi", "context"),
		path.join(cwd, "WATCHDOG.md"),
		path.join(cwd, "WATCHDOG.yml"),
		path.join(cwd, "WATCHDOG.yaml"),
		path.join(cwd, ".musepi", "WATCHDOG.md"),
		path.join(cwd, ".musepi", "WATCHDOG.yml"),
		path.join(cwd, ".musepi", "WATCHDOG.yaml"),
		// Extra skill roots (a room's member bots' workspaces): the root
		// itself plus its project-skills dir, so an approved learning
		// landing in a member's `.musepi/skills` invalidates the cached
		// room discovery instead of waiting for an unrelated mtime bump.
		...extraSkillRoots.flatMap(root => [root, path.join(root, ".musepi", "skills")]),
	];
	const stats = await Promise.all(
		roots.map(async root => {
			try {
				const st = await fs.promises.stat(root);
				return `${root}:${st.mtimeMs}`;
			} catch {
				// absent root — part of the key so creating it invalidates
				return `${root}:0`;
			}
		}),
	);
	return stats.join("|");
}

/**
 * A room's member bots' workspace roots, as extra skill roots for the room
 * session's discovery: a skill a bot learned and the person approved into
 * its own workspace (`.musepi/skills`) must follow the bot into rooms it
 * speaks in, not only surface in its direct chat (whose cwd is that
 * workspace). Resolution failures (deleted bot, unresolvable workspace)
 * contribute nothing; the room's own project skills still win collisions
 * via the primary-root rule in loadSkillsWithRoots.
 */
export function groupSkillRoots(
	group: Pick<GroupIdentity, "memberIds">,
	agentDir: string,
	primaryCwd: string,
): string[] {
	const roots: string[] = [];
	for (const botId of group.memberIds) {
		const identity = readBot(botId, agentDir);
		if (!identity) continue;
		const resolved = resolveBotWorkspace(identity, agentDir);
		if ("error" in resolved || resolved.path === primaryCwd || roots.includes(resolved.path)) continue;
		roots.push(resolved.path);
	}
	return roots;
}

/**
 * Settings-driven inputs the cached discoveries depend on (skills toggles,
 * extension enable/disable). Part of the cache validity check so settings.*
 * RPC changes (Settings → 技能/extensions) invalidate without a filesystem
 * bump.
 */
export function discoverySettingsFingerprint(settings: Settings): string {
	return JSON.stringify([
		settings.get("extensions") ?? [],
		settings.get("disabledExtensions") ?? [],
		settings.getGroup("skills"),
	]);
}

/**
 * Minimal daemon session host. Phase 3: createAgentSession is called lazily on
 * session.create; history sessions (idle-closed or pre-restart) are
 * reactivated on demand by session.subscribe / session.send so the GUI can
 * continue old conversations; events fan out to subscribers as
 * SessionStreamEvent envelopes (kind+seq, payload by reference — see
 * @musepi/sdk events).
 */
/**
 * Restore goal/plan mode from the session journal.
 *
 * The switches live only on the live `AgentSession`, so a resumed session
 * starts with both off even when the journal records otherwise. Folding the
 * last `mode_change` entry back onto the session keeps a reload honest — and
 * matches what the TUI does on its own reconcile.
 *
 * Every value is treated as untrusted: session files are user-editable and
 * survive across versions, so a malformed record degrades to "mode off" rather
 * than restoring something half-built.
 */
export function restoreModeFromJournal(session: AgentSession): void {
	let context: { mode?: unknown; modeData?: Record<string, unknown> };
	try {
		context = session.sessionManager.buildSessionContext();
	} catch {
		return;
	}
	const mode = typeof context.mode === "string" ? context.mode : "none";
	if (mode === "plan" || mode === "plan_paused") {
		const planFilePath = context.modeData?.planFilePath;
		// A path is required for the proposal/approve flow; without one the mode
		// could be entered but never completed, so leave it off.
		if (typeof planFilePath === "string" && planFilePath !== "") {
			session.setPlanModeState({ enabled: mode === "plan", planFilePath });
		}
		return;
	}
	if (mode === "goal" || mode === "goal_paused") {
		const goal = goalFromModeData(context.modeData);
		if (!goal) return;
		session.setGoalModeState({ enabled: mode === "goal", mode: "active", goal });
	}
}

/** Context-water mark (percent of window) at which a bot's conversation
 *  rolls to its next part at the next quiet moment. Mirrors the reference
 *  steward's default check ratio. Between this and the hard line the
 *  steward judge decides switch-vs-compact; at the hard line the switch
 *  is unconditional. */
const BOT_PART_SWITCH_PERCENT = 80;
const BOT_PART_HARD_PERCENT = 95;

export class DaemonSessionHost {
	readonly #sessions = new Map<string, LiveSession>();
	/** Hidden background-helper runs keyed by helper id (W514). They are not
	 *  daemon sessions: no view-store row, no session list entry, no sidebar. */
	readonly #helperRuns = new Map<
		string,
		{
			parentSessionId: string;
			botId: string;
			agentSession: AgentSession;
			unsubscribe: () => void;
			helperSessionId: string;
			helperSessionDir: string;
		}
	>();
	/** Unregister the parent-chat bridge for each live bot session. */
	readonly #helperParentDisposers = new Map<string, () => void>();
	/** Last helper progress line published, to suppress duplicate updates. */
	readonly #helperLastProgress = new Map<string, string>();
	/** Message reactions sidecar (W372): canonical-key map persisted in
	 *  the agent dir; the transcript rows read it through bot.reactions. */
	readonly #reactions = new ReactionsStore(() => path.join(this.agentDir(), "reactions.json"));
	/** Pending reaction notes for sessions that were not live when toggled:
	 *  durable outbox replayed on activation / before the next live request. */
	readonly #reactionNotes = new ReactionNotesStore(() => path.join(this.agentDir(), "reaction-notes.json"));
	/** Last 👍 reaction wake per session (W581, rakazo 30s cooldown, in-memory only). */
	readonly #lastReactionWakeAt = new Map<string, number>();
	/** Last incoming cross-bot hop count per receiver session (W340 D3):
	 *  the next outbound message from that session continues at +1. */
	readonly #hopBySession = new Map<string, number>();
	/** In-flight/completed bot deliveries by idempotency key (W340 D2):
	 *  a repeat of the same tool-call delivery returns the first result
	 *  instead of enqueueing twice. Bounded by age + size on access. */
	readonly #botDeliveries = new Map<
		string,
		{ at: number; promise: Promise<{ delivered: true; reply?: string; woke: boolean; steered?: boolean }> }
	>();
	/** Workspace-directory subscribers (collab peers). Notified on live-session
	 *  open/close in addition to agent activity — an idle new session emits no
	 *  agent_start, so without this a peer's directory stays stale until it
	 *  reconnects (measured on Android: created session invisible in the list). */
	readonly #workspaceChangeListeners = new Set<() => void>();
	/** Per-session turn-change recorders (review snapshots). Bounded:
	 *  creating a 33rd recorder evicts the oldest session's, matching the
	 *  per-recorder turn cap. */
	readonly #turnRecorders = new Map<string, TurnChangeRecorder>();
	/** Callback invoked when an extension pushes a notification channel message.
	 *  Wired by DaemonServer constructor to broadcast to GUI clients. */
	#onExtensionNotification: ((channel: string, message: ExtensionNotificationMessage) => void) | undefined;
	/** In-flight history-session reactivations (dedupe concurrent subscribe/send). */
	readonly #activating = new Map<string, Promise<LiveSession>>();
	/** In-flight bot session creates, keyed by bot id. The discoverable row only
	 *  lands after adopt + upsert + header patch, so concurrent creates for one
	 *  bot must share the first promise or they mint two sessions. */
	readonly #botCreates = new Map<string, Promise<{ sessionId: string }>>();
	/** 并发创建去重：同一次双击只该建一条房间时间线。 */
	readonly #groupCreates = new Map<string, Promise<{ sessionId: string }>>();
	/** Legacy DM rooms (created before W443 wrote their own timeline) read
	 *  their history once from the members' stored message_bot deliveries. */
	readonly #dmHistoryChecked = new Set<string>();
	readonly #dmHistoryInFlight = new Map<string, Promise<void>>();
	/** Serializes top-level session bootstraps. Two concurrent createAgentSession
	 *  calls share the process-global AgentRegistry and its single-writer model
	 *  registry / MCP caches, and the second one's pre-registration would race
	 *  the first one's `attachSession`. The GUI fires sessions.create /
	 *  sessions.reopen and provider/model RPCs concurrently on fresh roots, so
	 *  this must hold. Id collisions no longer fail here — the registry re-keys
	 *  a second live main to a scoped id (`Main-2`, see AgentRegistry.register). */
	#bootstrapChain: Promise<unknown> = Promise.resolve();
	/** In-flight ensureRegistry bootstrap (dedupes concurrent provider/model
	 *  RPCs); cleared on settle so a failed bootstrap can be retried. */
	#registryBootstrap: Promise<ModelRegistry | null> | null = null;
	async #withSessionBootstrapLock<T>(fn: () => Promise<T>): Promise<T> {
		const prev = this.#bootstrapChain;
		let release!: () => void;
		const current = new Promise<void>(resolve => (release = resolve));
		this.#bootstrapChain = prev.then(
			() => current,
			() => current,
		);
		await prev.catch(() => {});
		try {
			return await fn();
		} finally {
			release();
		}
	}
	/** First live session's model registry — shared for provider/model RPCs
	 *  (login/logout/custom-model) that must work without a live session
	 *  (history sessions are resumed, not live). */
	#registry: ModelRegistry | null = null;
	/** Global settings instance (first live session's, reused for the
	 *  session-less settings.* RPCs — one config, one writer). */
	#settings: Settings | null = null;
	/** Read-only session-create discoveries (settings, model registry, context
	 *  files, prompt templates, slash commands, skills, extension paths),
	 *  cached per (cwd, agentDir) so every session.create after the first
	 *  skips the re-scan. Invalidated by mtime changes of the scanned roots
	 *  plus a settings-input fingerprint (skills/extensions toggles). */
	readonly #discoveryCache = new Map<
		string,
		{ mtimeKey: string; fingerprint: string; value: CachedSessionDiscovery }
	>();
	/** Process-level MCP managers, one per session cwd — project MCP config
	 *  (.mcp.json / mcp.json discovery) is cwd-scoped, so sessions rooted at
	 *  different directories must not share a manager (a manager discovered
	 *  against the first cwd would silently drop the others' servers). Each
	 *  manager runs exactly one discovery + one set of server subprocesses.
	 *  Owned by the host: created lazily on the first session.create /
	 *  session.resume for a cwd, disconnected on host.dispose — never
	 *  per-session (sessions pass it via options.mcpManager, so the sdk's
	 *  owned-manager disconnect is skipped). */
	readonly #mcpManagers = new Map<string, MCPManager>();
	/** Extension-contributed settings (registerSetting), cached at the host
	 *  level so the settings panel shows them even without a live session
	 *  (the owning extension registers at session creation; the cache
	 *  survives session close). */
	readonly #extensionSettings = new Map<string, { setting: ExtensionSetting; extensionPath: string }>();
	readonly #options: DaemonOptions;
	readonly #store: ViewStore;
	/** Host-computed per-session projections (the client reads whole values).
	 *  Owned here because the commit path and the snapshot builders read it
	 *  directly; `SessionProjectionService` wraps this same instance, so the
	 *  service is the registration/read surface while this stays the storage
	 *  the hot path touches. */
	readonly #projections = new SessionProjectionRegistry();
	/** The registry `SessionProjectionService` drives. Domain services register
	 *  their units through the service, never through the host. */
	get projectionRegistry(): SessionProjectionRegistry {
		return this.#projections;
	}
	/**
	 * The daemon-level preset registry (one per host): every preset read —
	 * PresetsService routes, session-create resolution, hot mode switches —
	 * resolves through this instance's layered lookup. Constructed here and
	 * injected into PresetsService (server wiring) and into sdk session
	 * creates (host create/resume paths), so caches and profile preloads are
	 * shared instead of re-derived per call site.
	 */
	readonly presetRegistry = new PresetRegistry({
		modesDir: () => presetsDir(),
		cwd: () => this.cwd(),
		homeDir: () => os.homedir(),
	});
	/** Daemon collab share provider (set by DaemonServer on construction) —
	 *  lets session.create/activate inject the `collab` tool handle into
	 *  agent sessions. Absent in host-only tests. */
	#collabToolProvider: (() => CollabToolHandle) | null = null;
	setCollabToolProvider(provider: () => CollabToolHandle): void {
		this.#collabToolProvider = provider;
	}
	/** Scheduled-task bridge for the `schedule_task` tool (issue #11). The
	 *  cron store lives on DaemonServer, so the host gets a provider rather
	 *  than reaching into another instance's state.
	 *
	 *  The provider receives the requesting session's workspace (issue #30):
	 *  a long-lived daemon's `process.cwd()` is its launch directory (the
	 *  install path / home), so defaulting tasks to it silently detached
	 *  them from the project the user was actually working in.
	 *
	 *  It also receives the bot the session belongs to, when it has one: a task
	 *  scheduled from a bot's own conversation is that bot's routine, and one
	 *  created without that attribution would fire as an anonymous session. */
	/** The provider is told WHICH conversation is asking, because a task's
	 *  destination may be that conversation itself (`schedule_task` in a chat
	 *  should report back to the chat that created it). */
	#scheduledTaskProvider:
		| ((sessionCwd: string, botId?: string, currentSessionId?: () => string | undefined) => ScheduledTaskHandle)
		| null = null;
	setScheduledTaskProvider(
		provider: (
			sessionCwd: string,
			botId?: string,
			currentSessionId?: () => string | undefined,
		) => ScheduledTaskHandle,
	): void {
		this.#scheduledTaskProvider = provider;
	}
	/** Chat-trigger sink (#W249): every appended room line is offered to the
	 *  schedule service, whose chat triggers decide whether it fires a
	 *  routine. Same injection shape as the scheduled-task provider. */
	#chatEventSink:
		| ((event: {
				roomId: string;
				roomName?: string;
				speakerBotId: string;
				speakerName?: string;
				text: string;
				at: number;
		  }) => void)
		| null = null;
	setChatEventSink(
		sink: (event: {
			roomId: string;
			roomName?: string;
			speakerBotId: string;
			speakerName?: string;
			text: string;
			at: number;
		}) => void,
	): void {
		this.#chatEventSink = sink;
	}
	/** Same injection chain as scheduled tasks: the daemon owns the plugin
	 *  manager and install service, the session tool only drives them. */
	#pluginManagementProvider: ((sessionCwd: string) => PluginManagementHandle | null) | null = null;
	setPluginManagementProvider(provider: (sessionCwd: string) => PluginManagementHandle | null): void {
		this.#pluginManagementProvider = provider;
	}
	#onBotsChanged: (() => void) | null = null;
	setOnBotsChanged(handler: () => void): void {
		this.#onBotsChanged = handler;
	}
	/** Lightweight activity broadcast (`bots.activity`): a bot began or ended
	 *  a turn, or a delegation it hands out / waits on changed state. Clients
	 *  re-read `bot.list` instead of waiting up to 15 s for the poll. */
	#onBotsActivity: (() => void) | null = null;
	setOnBotsActivity(handler: () => void): void {
		this.#onBotsActivity = handler;
	}
	#notifyBotsActivity(): void {
		this.#onBotsActivity?.();
	}
	#onReactionsChanged: ((sessionId: string, entryId: string, reactions: ReactionEntry[]) => void) | null = null;
	setOnReactionsChanged(handler: (sessionId: string, entryId: string, reactions: ReactionEntry[]) => void): void {
		this.#onReactionsChanged = handler;
	}
	/** Receivers blocked in `ask_delegator`, keyed by work id: the resolver the
	 *  delegator's `answer_work` call fires. The chat-reply path races the same
	 *  waiter (first answer wins); see askDelegatorOnWork. */
	#workQuestionWaiters = new Map<string, (answer: string) => void>();
	/** Rooms whose autonomous goal loop is currently driving turns. */
	#goalRunsInFlight = new Set<string>();
	/** Per-bot FIFO tail for room member turns: one member answers at most one
	 *  room message at a time, and a busy member is allowed to finish normal
	 *  work before the next internal room prompt runs. */
	readonly #roomMemberTurnTails = new Map<string, Promise<void>>();
	/** In-flight room-member deliveries keyed by bot + room + prompt text, so
	 *  the same pending room message routed twice is delivered once. */
	readonly #roomMemberTurnDeliveries = new Map<string, Promise<string | null>>();
	setOnExtensionNotification(handler: (channel: string, message: ExtensionNotificationMessage) => void): void {
		this.#onExtensionNotification = handler;
	}
	/** Workspace file-content index (settings → 索引库 → 代码库); lazily
	 *  created on first index.* RPC so a daemon that never opens the tab
	 *  pays nothing. */
	#fileIndex: FileIndexService | null = null;
	#idleScanner: ReturnType<typeof setInterval> | null = null;
	/** Memory-aware live-session budget state (see live-budget.ts). */
	#liveBudgetPolicy: LiveBudgetPolicy = LIVE_BUDGET_POLICY;
	#liveBudgetSampler: () => LiveBudgetMemorySample | null = sampleLiveBudgetMemory;
	#liveBudgetState: LiveBudgetState | undefined;
	#liveBudgetSample: LiveBudgetMemorySample | null = null;
	#liveBudgetReading: LiveBudgetPressureReading | null = null;
	#liveBudgetAction: LiveBudgetAction | null = null;
	#liveBudgetSampledAt: number | null = null;
	#recentEvictions: LiveBudgetEvictionRecord[] = [];
	/** Shared per-daemon event bus — every AgentSession is created with it so
	 *  subagent progress/lifecycle channels (task tool) are observable here
	 *  and can ride the GUI stream. */
	readonly #eventBus = new EventBus();
	/** Browser-grant runner for parked MCP 401 challenges. `DaemonServer` wires
	 *  it to `McpOAuthService`; absent in SDK/TUI-style hosts, where the auth
	 *  handler stays unset and the challenge fails as before. */
	#mcpAuthFlow: McpAuthFlowPort | null = null;

	setMcpAuthFlow(port: McpAuthFlowPort | null): void {
		this.#mcpAuthFlow = port;
	}
	/**
	 * Enables one connector for a `connector_catalog` request, through the same
	 * catalog service the settings page calls. Absent means the host has no
	 * connector surface, and the tool reports that instead of pretending.
	 */
	#connectorConnectPort: ((id: string) => Promise<ConnectorConnectOutcome>) | null = null;

	setConnectorConnectPort(port: ((id: string) => Promise<ConnectorConnectOutcome>) | null): void {
		this.#connectorConnectPort = port;
	}

	async #connectorConnect(id: string): Promise<ConnectorConnectOutcome> {
		const port = this.#connectorConnectPort;
		if (!port) throw new Error("This host cannot enable a connector.");
		return await port(id);
	}

	/** Read-only client introspection port injected by DaemonServer (scoped per session cwd). */
	#clientIntrospectPort: ((cwd: string) => ClientIntrospectHandle) | null = null;

	setClientIntrospectPort(port: ((cwd: string) => ClientIntrospectHandle) | null): void {
		this.#clientIntrospectPort = port;
	}

	/** Project-level prompt overlay resolver injected by DaemonServer (scoped per session cwd). */
	#projectPromptOverlayPort: ((cwd: string) => Promise<ProjectPromptOverlay | null>) | null = null;

	setProjectPromptOverlayPort(port: ((cwd: string) => Promise<ProjectPromptOverlay | null>) | null): void {
		this.#projectPromptOverlayPort = port;
	}

	/** Resolves a session cwd to its owning workspace projectId (if any). */
	#projectIdResolver: ((cwd: string) => Promise<string | null>) | null = null;

	setProjectIdResolver(resolver: ((cwd: string) => Promise<string | null>) | null): void {
		this.#projectIdResolver = resolver;
	}

	/** Hot-refresh base system prompts only for live sessions belonging to `projectId`. */
	async refreshProjectConfigForProject(projectId: string): Promise<number> {
		const resolver = this.#projectIdResolver;
		if (!resolver || !projectId) return 0;
		let refreshed = 0;
		for (const live of this.#sessions.values()) {
			try {
				const sessionProjectId = await resolver(live.cwd);
				if (sessionProjectId !== projectId) continue;
				await live.agentSession.refreshBaseSystemPrompt();
				refreshed++;
			} catch (err) {
				logger.warn("projectConfig: live session prompt refresh failed", {
					sessionId: live.sessionId,
					projectId,
					err: String(err),
				});
			}
		}
		return refreshed;
	}

	/**
	 * 自动审批裁决的落盘账本。
	 *
	 * 宿主持有它而不是服务持有，因为写入点在审批桥的 settle 路径上——那里
	 * 是唯一知道"这次审批真正怎么结束"的地方。缺席（单测、CLI 直跑）时
	 * 审计静默跳过，裁决本身照常工作。
	 */
	#approvalLedger: ApprovalLedger | null = null;

	setApprovalLedger(ledger: ApprovalLedger | null): void {
		this.#approvalLedger = ledger;
	}

	approvalLedger(): ApprovalLedger | null {
		return this.#approvalLedger;
	}

	/**
	 * 自动裁决需要的依赖（模型注册表 + 设置）。缺席表示这个宿主还没有
	 * registry——此时裁决返回"没有可用模型"，卡片照常打开。
	 */
	async #approvalReviewDeps(): Promise<ReviewDeps | null> {
		const registry = this.#registry ?? (await this.ensureRegistry());
		const settings = this.#settings;
		if (!registry || !settings) return null;
		return { registry, settings };
	}
	/** TTL cache of the SDK session-dir scan (history rows the view-store
	 *  never journaled) + the two-level sub-agent transcript scan. Refreshed
	 *  on demand; 10s covers GUI list refreshes without re-scanning the whole
	 *  session dir per request. */
	#historyCache: { at: number; rows: SessionInfo[]; subagents: SessionInfo[] } | null = null;
	/** Per-connection event coalescers (transport backpressure + batch
	 *  frames). Created lazily on first envelope, drained and dropped on
	 *  disconnect. */
	readonly #batchers = new Map<string, EventBatcher>();
	/** Agent turn finished (agent_end) — DaemonServer wires channel reply
	 *  pushes + task-completion channel pushes here. The event carries the
	 *  final transcript (last assistant message = the reply a channel peer
	 *  is waiting for). */
	onAgentEnd: ((live: LiveSession, event: Extract<AgentEvent, { type: "agent_end" }>) => void) | null = null;
	/** Agent turn started (agent_start) — DaemonServer cancels a pending
	 *  after-idle memory review for this session's workspace. */
	onAgentStart: ((live: LiveSession) => void) | null = null;
	/** Assistant streaming hooks — DaemonServer forwards live `text_delta`
	 *  chunks to bound IM channels via `ChannelStreamBridge`. */
	onMessageStart: ((live: LiveSession, event: Extract<AgentEvent, { type: "message_start" }>) => void) | null = null;
	onMessageUpdate: ((live: LiveSession, event: Extract<AgentEvent, { type: "message_update" }>) => void) | null = null;
	/** Tool approval lifecycle hooks — DaemonServer forwards pending prompts to
	 *  any IM peers bound to the session so phone users can reply 1/2. */
	onApprovalRequest: ((live: LiveSession, record: PendingApproval) => void) | null = null;
	onApprovalResolved: ((live: LiveSession, requestId: string, approved: boolean) => void) | null = null;
	onSecretRequest: ((live: LiveSession, record: PendingSecret) => void) | null = null;
	constructor(options: DaemonOptions = {}) {
		this.#options = options;
		this.#liveBudgetPolicy = normalizeLiveBudgetPolicy(options.liveBudget?.policy);
		this.#liveBudgetSampler = options.liveBudget?.sample ?? sampleLiveBudgetMemory;
		this.#store = new ViewStore(viewStorePath(JOURNAL_DIR));
		// Projection units are contributed by the session-projection plugin
		// (`session-projection-plugin.ts`) through {@link projectionRegistry}:
		// the registry stays host-owned (it holds per-session fold state), the
		// registration list belongs to the plugin so adding a domain never
		// touches this constructor.
		this.#idleScanner = setInterval(() => this.scanIdleSessions(), IDLE_SCAN_INTERVAL_MS);
		this.#idleScanner.unref?.();
		sweepEmptySessionDirs();
		// Goal runs survive a daemon restart on disk; resume the working ones
		// once construction settles (the loop reads the store fresh anyway).
		queueMicrotask(() => this.resumeGoalRunsOnBoot());
		// Background-helper reconciler: settle terminal-but-unreturned helpers
		// and retire orphaned running ones so a restart never leaves a ghost
		// running card. Public reconcileBotHelpers() stays awaitable for tests.
		void this.reconcileBotHelpers().catch(error => {
			logger.warn("bot helper reconcile failed", { error: String(error) });
		});
	}

	/**
	 * Read-only session-create discoveries for (cwd, agentDir), recomputed
	 * when the scanned roots' mtimes or the settings-driven inputs change.
	 * The FIRST session per key computes everything; subsequent creates reuse
	 * the cached values and pass them via createAgentSession options (the
	 * sdk short-circuits each discovery when the option is present).
	 */
	/**
	 * The session preset template's resolved settings fragment, for the
	 * code-mode assembly bridge. Resolved through the host's preset
	 * registry — the same layered lookup createAgentSession uses (file >
	 * profile partition for this cwd > static host modes; the live session
	 * layer is not reachable from here, so extension-code-layer templates
	 * only steer code mode when they are also host-registered). A mode that
	 * does not resolve here returns undefined and the SDK's own resolve
	 * reports it as before.
	 */
	async #presetSettingsFor(modeId: string, cwd: string): Promise<Record<string, unknown> | undefined> {
		try {
			await this.presetRegistry.ensureProfile(cwd, os.homedir());
			const resolved = this.presetRegistry.resolve(modeId, { cwd, homeDir: os.homedir() });
			return resolved.settings;
		} catch {
			return undefined;
		}
	}

	async #discoveryFor(
		cwd: string,
		agentDir: string,
		extraSkillDirs: readonly string[] = [],
	): Promise<CachedSessionDiscovery> {
		const sortedExtra = [...extraSkillDirs].sort();
		const key = `${cwd}\u0000${agentDir}\u0000${sortedExtra.join("\u0000")}`;
		const [mtimeKey, cached] = [await discoveryMtimeKey(cwd, agentDir, sortedExtra), this.#discoveryCache.get(key)];
		if (cached && cached.mtimeKey === mtimeKey) {
			if (discoverySettingsFingerprint(cached.value.settings) === cached.fingerprint) {
				return cached.value;
			}
		}
		const value = await this.#runDiscovery(cwd, agentDir, sortedExtra);
		this.#discoveryCache.set(key, {
			mtimeKey,
			fingerprint: discoverySettingsFingerprint(value.settings),
			value,
		});
		return value;
	}

	/**
	 * Warm the per-(cwd, agentDir) discovery cache without opening any
	 * session (pure reads, fire-and-forget at daemon start for known
	 * workspaces): the first send into a prewarmed cwd then hits the cache
	 * instead of paying full discovery inline. Errors are logged and
	 * swallowed — a cold cache entry just means the usual first-activation
	 * cost, never a startup failure.
	 */
	async prewarmDiscovery(cwd: string): Promise<void> {
		try {
			await this.#discoveryFor(cwd, getAgentDir());
		} catch (error) {
			logger.warn("Discovery prewarm failed", { cwd, error: String(error) });
		}
	}

	/**
	 * Warm discovery for the cwds of the most recently active sessions
	 * (bounded, sequential, fire-and-forget from daemon start). Registered
	 * workspaces are already covered by the preset preload loop; this adds
	 * session cwds outside the registry (CLI-created sessions, parent-dir
	 * sessions like D:\Projects) whose first send would otherwise pay full
	 * discovery inline. knownSessions ordering is most-recent-first for
	 * store rows, so first-seen cwds are the freshest.
	 */
	async prewarmRecentSessionDiscovery(limit = 8): Promise<void> {
		try {
			const rows = await this.knownSessions();
			const seen = new Set<string>();
			for (const row of rows) {
				const cwd = row.cwd;
				if (!cwd || seen.has(cwd)) continue;
				seen.add(cwd);
				await this.prewarmDiscovery(cwd);
				if (seen.size >= limit) break;
			}
		} catch (error) {
			logger.warn("Recent-session discovery prewarm failed", { error: String(error) });
		}
	}

	/**
	 * Compute every read-only session-create discovery from scratch (first
	 * session per (cwd, agentDir), or a cache miss). Mirrors
	 * createAgentSessionScoped's construction so the cached values are
	 * identical to what a fresh session would have discovered — same
	 * parallelization and the authStorage pinned to the model registry.
	 * Lazy imports keep the daemon startup cheap (startDaemon prewarms the
	 * sdk module graph in the background, so this resolves instantly).
	 */
	async #runDiscovery(
		cwd: string,
		agentDir: string,
		extraSkillDirs: readonly string[] = [],
	): Promise<CachedSessionDiscovery> {
		const { Settings } = await import("../config/settings");
		const settings = await logger.time("settings", Settings.init, { cwd, agentDir });
		const {
			discoverAuthStorage,
			discoverContextFiles,
			discoverPromptTemplates,
			discoverSessionExtensionPaths,
			discoverSkills,
			discoverSlashCommands,
		} = await import("../sdk");
		const { ModelRegistry } = await import("../config/model-registry");
		// Pin authStorage to modelRegistry.authStorage exactly like the sdk.
		const authStorage = await logger.time("discoverModels", discoverAuthStorage, agentDir);
		const modelRegistry = new ModelRegistry(authStorage);
		// The sdk kicks a background refresh when IT owns the registry; with a
		// shared registry the host owns that duty (idempotent per instance).
		modelRegistry.refreshInBackground();
		const skillsSettings = settings.getGroup("skills");
		const disabledExtensionIds = settings.get("disabledExtensions") ?? [];
		const [contextFiles, promptTemplates, slashCommands, discoveredSkills, extensionPaths] = await Promise.all([
			logger.time("discoverContextFiles", discoverContextFiles, cwd, agentDir),
			logger.time("discoverPromptTemplates", discoverPromptTemplates, cwd, agentDir),
			logger.time("discoverSlashCommands", discoverSlashCommands, cwd),
			logger.time("discoverSkills", () =>
				discoverSkills(
					cwd,
					agentDir,
					{
						...skillsSettings,
						disabledExtensions: disabledExtensionIds,
					},
					extraSkillDirs,
				),
			),
			logger.time("discoverSessionExtensionPaths", () =>
				discoverSessionExtensionPaths(
					{ disableExtensionDiscovery: false, additionalExtensionPaths: [] },
					cwd,
					settings,
				),
			),
		]);
		return {
			cwd,
			agentDir,
			settings,
			modelRegistry,
			contextFiles,
			promptTemplates,
			slashCommands,
			skills: discoveredSkills.skills,
			extensionPaths,
		};
	}

	/**
	 * Build a process-level MCP manager for one session cwd (one discovery +
	 * one set of server subprocesses instead of one per session). Mirrors the
	 * sdk's deferred-UI construction (createAgentSessionScoped): MCPToolCache
	 * over the shared settings storage, auth storage pinning, notifications,
	 * and the single-slot tools-changed callback — the sdk skips its own
	 * setOnToolsChanged wiring when options.mcpManager is provided, so the
	 * host owns that slot and refreshes every live session.
	 */
	async #createSharedMCPManager(cwd: string, discovery: CachedSessionDiscovery): Promise<MCPManager> {
		// Lazy value import: the daemon keeps heavy module graphs out of
		// startup (MCP transports/subprocess plumbing pulled on first need).
		const { MCPManager, MCPToolCache } = await import("../mcp");
		const settings = discovery.settings;
		const cacheStorage = settings.getStorage();
		const manager = new MCPManager(cwd, cacheStorage ? new MCPToolCache(cacheStorage) : null);
		manager.setAuthStorage(discovery.modelRegistry.authStorage);
		// A tool call that hits an OAuth server's 401 parks here: the GUI shows one
		// card for the requesting session, the browser grant settles the flow, and
		// the config returned by the handler lets the reconnect retry the call.
		manager.setAuthHandler((serverName, _challenge, sessionId, signal) =>
			this.#authorizeMcpServer(manager, serverName, sessionId, signal),
		);
		if (settings.get("mcp.notifications")) {
			manager.setNotificationsEnabled(true);
		}
		manager.setOnToolsChanged(tools => this.#refreshMcpToolsOnSessions(tools));
		return manager;
	}

	/**
	 * A tool call hit an MCP server's `401` challenge. Park that session on one
	 * authorization card, wait for the browser grant, and hand the manager back
	 * its raw config: `#doReconnect` re-resolves credentials from auth storage,
	 * so the parked call retries with the fresh Bearer token.
	 *
	 * `undefined` means the call stays failed with the server's own 401 — the
	 * existing behaviour for hosts with no authorization surface.
	 */
	async #authorizeMcpServer(
		manager: MCPManager,
		serverName: string,
		sessionId?: string,
		signal?: AbortSignal,
	): Promise<MCPServerConfig | undefined> {
		const port = this.#mcpAuthFlow;
		const live = sessionId === undefined ? undefined : this.#sessions.get(sessionId);
		if (!port || !live) {
			logger.warn("MCP authorization cannot be shown; no authorization surface", {
				path: `mcp:${serverName}`,
				...(sessionId ? { sessionId } : {}),
			});
			return undefined;
		}
		try {
			const outcome = await runMcpAuthorization({
				serverName,
				port,
				...(signal ? { signal } : {}),
				emitRequest: record => {
					live.pendingMcpAuth.set(record.requestId, record);
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "mcp-auth-request", seq: 0, payload: record });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				emitEnd: (requestId, settled) => {
					live.pendingMcpAuth.delete(requestId);
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "mcp-auth-request-end", seq: 0, payload: { requestId, ...settled } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
			});
			if (outcome.status !== "success") {
				logger.info("MCP authorization did not complete", {
					path: `mcp:${serverName}`,
					error: outcome.error,
				});
				return undefined;
			}
			return manager.getServerConfig(serverName);
		} catch (error) {
			logger.warn("MCP authorization could not start", {
				path: `mcp:${serverName}`,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	/**
	 * Resolve (and lazily build) the MCP manager for a session cwd. The
	 * manager is created exactly once per cwd and its discovery+connect is
	 * started immediately so session.create never waits on MCP servers; tools
	 * arrive on live sessions through the tools-changed callback as servers
	 * connect. (Sessions are created serially by the GUI, so a concurrent
	 * duplicate build is not a real path.)
	 */
	async #ensureMcpManager(cwd: string, discovery: CachedSessionDiscovery): Promise<MCPManager> {
		const existing = this.#mcpManagers.get(cwd);
		if (existing) return existing;
		const manager = await this.#createSharedMCPManager(cwd, discovery);
		this.#mcpManagers.set(cwd, manager);
		this.#startSharedMCPDiscovery(manager, discovery);
		return manager;
	}

	/**
	 * Kick off MCP discovery + connect exactly once per manager, fire-and-
	 * forget, so session.create never waits on MCP servers. Tools arrive on
	 * live sessions through the manager's tools-changed callback as servers
	 * connect (mirrors the sdk's startDeferredMCPDiscovery async body,
	 * including the EXA_API_KEY env application and error logging).
	 */
	#startSharedMCPDiscovery(manager: MCPManager, discovery: CachedSessionDiscovery): void {
		const settings = discovery.settings;
		const startupQuiet = settings.get("startup.quiet");
		const onStatus = (event: McpConnectionStatusEvent): void => {
			if (startupQuiet) return;
			if (event.type === "connecting" && event.serverNames.length === 0) return;
			this.#eventBus.emit(MCP_CONNECTION_STATUS_EVENT_CHANNEL, event);
		};
		void (async () => {
			try {
				const mcpResult = await logger.time("discoverAndLoadMCPTools", () =>
					manager.discoverAndConnect({
						onStatus,
						enableProjectConfig: settings.get("mcp.enableProjectConfig") ?? true,
						// Always filter Exa - we have native integration
						filterExa: true,
						// Filter browser MCP servers when builtin browser tool is active
						filterBrowser: settings.get("browser.enabled") ?? false,
					}),
				);
				// Exa keys ride the process env (applyMCPEnvironment parity).
				if (mcpResult.exaApiKeys.length > 0 && !Bun.env.EXA_API_KEY) {
					Bun.env.EXA_API_KEY = mcpResult.exaApiKeys[0];
				}
				for (const [serverName, error] of mcpResult.errors) {
					logger.error("MCP tool load failed", { path: `mcp:${serverName}`, error });
				}
				// Final push (sdk parity): servers that connected while no
				// live session existed would otherwise sit unrefreshed until
				// the next tools-changed event.
				await this.#refreshMcpToolsOnSessions(manager.getTools());
			} catch (error) {
				logger.error("MCP tool load failed", {
					path: ".mcp.json",
					error: error instanceof Error ? error.message : String(error),
				});
			}
		})();
	}

	/** Refresh the given MCP tool set on every live session (shared by the
	 *  manager's tools-changed callback and the post-discovery final push). */
	async #refreshMcpToolsOnSessions(tools: CustomTool[]): Promise<void> {
		for (const live of this.#sessions.values()) {
			if (live.agentSession.isDisposed) continue;
			try {
				await live.agentSession.refreshMCPTools(tools);
			} catch (error) {
				logger.warn("MCP tool refresh failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	/** Push the cwd-scoped MCP manager's already-connected tools into a
	 *  freshly adopted session (create during discovery, or resume after it). */
	#pushMcpToolsToSession(live: LiveSession): void {
		const manager = this.#mcpManagers.get(live.cwd);
		if (!manager || live.agentSession.isDisposed) return;
		const tools = manager.getTools();
		if (tools.length === 0) return;
		void live.agentSession.refreshMCPTools(tools).catch(error => {
			logger.warn("MCP tool refresh failed on session adopt", {
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	/** Disconnect every cwd-scoped MCP manager (daemon shutdown). Idempotent:
	 *  the maps are cleared before the async disconnects so a second dispose
	 *  is a no-op. */
	async #disposeSharedMCPManagers(): Promise<void> {
		const managers = [...this.#mcpManagers.values()];
		this.#mcpManagers.clear();
		await Promise.all(
			managers.map(async manager => {
				try {
					await manager.disconnectAll();
				} catch (error) {
					logger.error("MCP manager disconnect failed on daemon shutdown", {
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}),
		);
	}

	/** P0 自举:agent 扩展管理工具(extension_* 工具集)——实现见
	 *  extension-lifecycle-tools.ts(server.ts 不再承载)。
	 *  注入 createSession/activate 的 customTools,使 agent 能在会话内
	 *  自举扩展:写文件 → extension_load → 出错 → extension_status 自查 →
	 *  extension_reload 自修。 */
	#extensionManagerTools(): CustomTool[] {
		return createExtensionManagerTools(ctx => {
			const id = ctx.sessionManager.getSessionId();
			if (!id) return null;
			return this.get(id)?.agentSession ?? null;
		});
	}

	/** 只读 Cordis 运行时检查(cordis_inspect 一族)——实现见
	 *  plugin-runtime-tools.ts。会话内的 define/run/stop/undefine 已移除：
	 *  插件交付走「写成包 → plugin_manager 安装」。 */
	#pluginManagerTools(sessionCwd: string): CustomTool[] {
		const handle = this.#pluginManagementProvider?.(sessionCwd) ?? null;
		return createPluginManagerTools(() => handle);
	}

	/** Resolve a bot by exact id, or by a display name only when ONE bot has it.
	 *
	 *  Opening or messaging the wrong teammate on a guess is worse than saying
	 *  the name is ambiguous, which is why the name path refuses a tie instead
	 *  of picking the first. Shared by `message_bot` and the team tools so both
	 *  address the same roster the same way. */
	#resolveBotTarget(target: string): { botId: string; name: string } | { error: string } {
		const bots = listBots(this.agentDir());
		const byId = bots.find(bot => bot.id === target);
		if (byId) return { botId: byId.id, name: byId.name };
		const byName = bots.filter(bot => bot.name === target);
		if (byName.length === 1) return { botId: byName[0]!.id, name: byName[0]!.name };
		if (byName.length > 1) {
			return { error: `${byName.length} bots are named "${target}"; use an id instead` };
		}
		// Unambiguous ID-prefix fallback (min 6 chars) so models can safely use
		// a short UUID prefix without failing on a full 40-char id.
		if (target.length >= 6) {
			const byPrefix = bots.filter(bot => bot.id.startsWith(target));
			if (byPrefix.length === 1) return { botId: byPrefix[0]!.id, name: byPrefix[0]!.name };
			if (byPrefix.length > 1) {
				return { error: `${byPrefix.length} bots match id prefix "${target}"; pass a longer id` };
			}
		}
		return { error: `no bot matches "${target}" (neither an id nor a display name)` };
	}

	/** Sender-aware resolution: a private bot is not merely unlisted for other
	 *  bots, it is unaddressable — resolving it by guess or by leaked id says
	 *  so, naming privacy rather than pretending it does not exist. */
	#resolveBotTargetFor(target: string, selfId: string): { botId: string; name: string } | { error: string } {
		const resolved = this.#resolveBotTarget(target);
		if ("error" in resolved) return resolved;
		const dir = this.agentDir();
		const bot = readBot(resolved.botId, dir);
		const viewer = readBot(selfId, dir) ?? { id: selfId };
		if (bot && !canBotReachBot(bot, viewer)) {
			return { error: `"${bot.name}" is private; only the main bot and the person can reach it` };
		}
		return resolved;
	}

	/** Resolve a group the same way: exact id wins, a tied name refuses. */
	#resolveGroupTarget(target: string): { groupId: string; name: string; memberIds: string[] } | { error: string } {
		const groups = listGroups(this.agentDir());
		const byId = groups.find(group => group.id === target);
		if (byId) return { groupId: byId.id, name: byId.name, memberIds: [...byId.memberIds] };
		const byName = groups.filter(group => group.name === target);
		if (byName.length === 1)
			return { groupId: byName[0]!.id, name: byName[0]!.name, memberIds: [...byName[0]!.memberIds] };
		if (byName.length > 1) {
			return { error: `${byName.length} groups are named "${target}"; use an id instead` };
		}
		if (target.length >= 6) {
			const byPrefix = groups.filter(group => group.id.startsWith(target));
			if (byPrefix.length === 1) {
				return { groupId: byPrefix[0]!.id, name: byPrefix[0]!.name, memberIds: [...byPrefix[0]!.memberIds] };
			}
			if (byPrefix.length > 1) {
				return { error: `${byPrefix.length} groups match id prefix "${target}"; pass a longer id` };
			}
		}
		return { error: `no group matches "${target}" (neither an id nor a display name)` };
	}

	/** The team handle behind `list_bots` / `create_bot` / `create_group` /
	 *  `post_to_group`: store reads and writes for this session's bot. */
	#botTeamHandle(self: string): BotTeamHandle {
		const agentDir = () => this.agentDir();
		return {
			sender: () => self,
			isMain: () => readBot(self, agentDir())?.main === true,
			mainBot: () => {
				const main = listBots(agentDir()).find(bot => bot.main === true);
				return main ? { id: main.id, name: main.name } : null;
			},
			roster: () => {
				const dir = agentDir();
				const viewer = readBot(self, dir) ?? { id: self };
				const bots = listBots(dir);
				const byId = new Map(bots.map(bot => [bot.id, bot]));
				// Privacy starts at discovery: a private bot does not appear in
				// another bot's roster at all — not as a row, not as a group
				// member. The main bot and the bot itself see everything.
				const visible = (id: string): boolean => {
					const bot = byId.get(id);
					return bot ? canBotReachBot(bot, viewer) : false;
				};
				return {
					bots: bots
						.filter(bot => canBotReachBot(bot, viewer))
						.map(bot => ({
							id: bot.id,
							name: bot.name,
							...(bot.title ? { title: bot.title } : {}),
							...(bot.description ? { description: bot.description } : {}),
							...(bot.model ? { model: bot.model } : {}),
							...(bot.main === true ? { main: true } : {}),
							...(bot.pinned === true ? { pinned: true } : {}),
							...(bot.hidden === true ? { hidden: true } : {}),
							...(bot.private === true ? { private: true } : {}),
						})),
					groups: listGroups(dir).map(group => {
						const memberIds = group.memberIds.filter(visible);
						return {
							id: group.id,
							name: group.name,
							memberIds,
							memberNames: memberIds.map(id => byId.get(id)?.name ?? id),
							adminIds: adminsOf(group).filter(visible),
							responderKind: responderOf(group).kind,
							...(group.dm === true ? { dm: true } : {}),
						};
					}),
					// Sections are a view over the same roster: a private bot the
					// viewer cannot see is omitted from its section too, while an
					// empty section still names a real group (the person may be
					// about to move someone into it).
					sections: readBotSections(dir).map(section => ({
						id: section.id,
						name: section.name,
						botIds: section.botIds.filter(visible),
					})),
				};
			},
			resolveBot: target => this.#resolveBotTargetFor(target, self),
			resolveGroup: target => this.#resolveGroupTarget(target),
			createBot: async input => {
				const dir = agentDir();
				// A template is laid under the explicit fields; an unknown id is
				// refused with the usable ids rather than minting a blank bot.
				let fields = input;
				if (input.template) {
					const template = readBotTemplate(input.template, dir);
					if (!template) {
						return {
							error: `unknown bot template "${input.template}"; available templates: ${listBotTemplates(dir)
								.map(entry => entry.id)
								.join(", ")}`,
						};
					}
					fields = applyBotTemplate(input, template);
				}
				let resolvedColor: string | undefined;
				if (fields.color) {
					const trimmedColor = fields.color.trim();
					if (trimmedColor) {
						if (!isLegalBotTint(trimmedColor)) {
							return { error: `color "${fields.color}" is not one of the twelve bot tints` };
						}
						resolvedColor = matchingTint(trimmedColor);
					}
				}
				const id = freeBotId(
					fields.name,
					listBots(dir).map(bot => bot.id),
				);
				let resolvedAvatar: string | undefined;
				let pendingPhoto: { bytes: Buffer; mime: BotAvatarPhotoMime } | null = null;
				if (fields.avatar) {
					const trimmedAvatar = fields.avatar.trim();
					if (isAvatarInlinePhotoInput(trimmedAvatar)) {
						const normalized = await normalizeBotAvatarPhotoFromInput(trimmedAvatar);
						if (!normalized.ok) return { error: normalized.error };
						pendingPhoto = { bytes: normalized.bytes, mime: normalized.mime };
						resolvedAvatar = "photo";
					} else if (isAvatarPhotoFilePath(trimmedAvatar)) {
						const caller = readBot(self, dir);
						const callerWs = caller ? resolveBotWorkspace(caller, dir) : null;
						const baseDir = callerWs && "path" in callerWs ? callerWs.path : botWorkspaceDir(self, dir);
						const normalized = await normalizeBotAvatarPhotoFromFile(trimmedAvatar, {
							baseDir,
							agentDir: dir,
							callerBotId: self,
							targetBotId: id,
						});
						if (!normalized.ok) return { error: normalized.error };
						pendingPhoto = { bytes: normalized.bytes, mime: normalized.mime };
						resolvedAvatar = "photo";
					} else if (trimmedAvatar) {
						const valid = validateBotAvatar(trimmedAvatar, input.name);
						if (!valid.ok) return { error: valid.error };
						if (
							(trimmedAvatar === "photo" || trimmedAvatar.startsWith("photo:")) &&
							!botHasAvatarPhoto(id, dir)
						) {
							return {
								error: "no photo has been uploaded for this bot yet; pass a data URL, raw <svg>, or local image/SVG path instead",
							};
						}
						resolvedAvatar = trimmedAvatar;
					}
				}
				// Optional local third-party agent runtime (`local:<engineId>[/<model>]`).
				// Validated at write time against detected, drivable engines so a bot
				// never silently falls back to a built-in model.
				let resolvedEngine: string | undefined;
				if (input.engine?.trim()) {
					let normalized: string;
					try {
						normalized = normalizeSessionEngineInput({ engine: input.engine });
					} catch (err) {
						return { error: err instanceof Error ? err.message : String(err) };
					}
					if (normalized !== "native") {
						if (input.model?.trim()) {
							return {
								error: "pass either engine (for a local CLI runtime) or model (for a built-in model), not both; to pin a model inside a local engine, use local:<engine>/<model>",
							};
						}
						const customEntries = this.#settings
							? sanitizeCustomLocalAgents(this.#settings.get("localAgents.custom"))
							: [];
						const profileEntries = this.#settings
							? sanitizeLocalAgentProfiles(this.#settings.get("localAgents.profiles"))
							: [];
						try {
							validateEngineBinding(normalized, bindableEngines({ customEntries, profileEntries }));
						} catch (err) {
							return { error: err instanceof Error ? err.message : String(err) };
						}
						resolvedEngine = normalized;
					}
				}
				const templatePreset = (fields as { preset?: string }).preset?.trim();
				const identity: BotIdentity = {
					id,
					name: fields.name,
					...(fields.title ? { title: fields.title } : {}),
					...(fields.description ? { description: fields.description } : {}),
					...(!resolvedEngine && fields.model ? { model: fields.model } : {}),
					...(resolvedEngine ? { engine: resolvedEngine } : {}),
					...(templatePreset ? { preset: templatePreset } : {}),
					...(fields.workspace ? { workspace: fields.workspace } : {}),
					...(fields.extraWorkspaces && fields.extraWorkspaces.length > 0
						? { extraWorkspaces: fields.extraWorkspaces }
						: {}),
					...(resolvedAvatar ? { avatar: resolvedAvatar } : {}),
					...(resolvedColor ? { color: resolvedColor } : {}),
				};
				// The same workspace law the session-create path enforces, checked
				// at write time (like `bot.upsert`): a bot that could never start
				// its session is never minted.
				const workspace = resolveBotWorkspace(identity, dir);
				if ("error" in workspace) return { error: workspace.error };
				// Validate any template-supplied preset at write time so a bot whose
				// session would fail preset resolution is never minted.
				if (templatePreset) {
					const homeDir = process.env.MUSEPI_HOME ?? os.homedir();
					await this.presetRegistry.ensureProfile(workspace.path, homeDir);
					try {
						this.presetRegistry.resolve(templatePreset, { cwd: workspace.path, homeDir });
					} catch (err) {
						return { error: err instanceof Error ? err.message : String(err) };
					}
				}
				const extraWorkspaces = resolveBotExtraWorkspaces(identity.extraWorkspaces, dir);
				if ("error" in extraWorkspaces) return { error: extraWorkspaces.error };
				if (extraWorkspaces.paths.length > 0) identity.extraWorkspaces = extraWorkspaces.paths;
				else delete identity.extraWorkspaces;
				// The section is a sidebar fact, stored beside bot.json (never in the
				// identity): resolve it before writing anything so a bad/ambiguous
				// target refuses the whole call, then write it atomically after the
				// bot exists. Same permission as DS Bot: Main Bot only.
				let sectionPlan: ReturnType<typeof placeBotInSection> | null = null;
				if (input.section !== undefined) {
					if (readBot(self, dir)?.main !== true) {
						return { error: "only the main bot can put a bot in a sidebar section" };
					}
					sectionPlan = placeBotInSection(readBotSections(dir), id, input.section);
					if (!sectionPlan.ok) return { error: sectionPlan.error };
				}
				writeBot(identity, dir);
				if (pendingPhoto) writeBotAvatarPhoto(id, pendingPhoto.bytes, pendingPhoto.mime, dir);
				if (sectionPlan?.ok && sectionPlan.changed) writeBotSections(sectionPlan.sections, dir);
				// Same first-main rule as bot.upsert: a tool-created first bot
				// becomes the lane's default entry instead of leaving it main-less.
				ensureMainBot(dir);
				// Persona writes are per part; a failure mid-loop must not report
				// the whole creation failed (the bot exists, and a retry would
				// collide on its name) — collect them into a warning instead.
				const failedParts: string[] = [];
				for (const part of ["identity", "soul", "user"] as const) {
					const text = fields[part];
					if (!text) continue;
					try {
						writeBotPersonaPart(id, part, text, dir);
					} catch {
						failedParts.push(part);
					}
				}
				return {
					botId: id,
					name: fields.name,
					...(resolvedEngine ? { engine: resolvedEngine } : {}),
					...(failedParts.length > 0
						? {
								warning: `bot created, but persona note(s) ${failedParts.join(", ")} could not be written; fix them from its settings or with manage_bot_profile in its own session`,
							}
						: {}),
				};
			},
			createGroup: input => {
				const dir = agentDir();
				const group: GroupIdentity = {
					id: freeBotId(
						input.name,
						listGroups(dir).map(entry => entry.id),
					),
					name: input.name,
					memberIds: [...input.memberIds],
					// The creator (first member, by the tool's construction) is the
					// founding admin; adminsOf falls back to the same member for
					// rooms written before admins existed.
					adminIds: input.memberIds[0] ? [input.memberIds[0]] : undefined,
					...(input.bulletin ? { bulletin: input.bulletin } : {}),
					...(input.responderKind === "everyone" || input.responderKind === "mentions"
						? { responder: { kind: input.responderKind } }
						: input.responderKind === "auto"
							? {
									responder: input.responderBotId
										? { kind: "auto", fallbackBotId: input.responderBotId }
										: { kind: "auto" },
								}
							: {
									responder: {
										kind: "member",
										botId: input.responderBotId ?? input.memberIds[0] ?? "",
									},
								}),
				};
				writeGroup(group, dir);
				return { groupId: group.id, name: group.name, memberIds: [...group.memberIds] };
			},
			updateGroup: input => {
				const dir = agentDir();
				const current = readGroup(input.groupId, dir);
				if (!current) return { error: `no group "${input.groupId}" exists` };
				// The tool layer already refused outsiders; the write boundary
				// re-checks against the stored record, not the caller's copy.
				const isMain = readBot(self, dir)?.main === true;
				if (!isMain && !adminsOf(current).includes(self)) {
					return { error: `only this group's admins or the main bot can change its setup` };
				}
				const memberIds = current.memberIds.filter(id => !(input.removeMemberIds ?? []).includes(id));
				for (const id of input.addMemberIds ?? []) {
					if (!readBot(id, dir)) return { error: `no bot "${id}" exists` };
					if (!memberIds.includes(id)) memberIds.push(id);
				}
				if (memberIds.length === 0) return { error: "a group keeps at least one member" };
				if (input.adminIds) {
					const outsider = input.adminIds.find(id => !memberIds.includes(id));
					if (outsider) return { error: `admin "${outsider}" is not a member of this group` };
				}
				const next: GroupIdentity = { ...current, memberIds };
				if (input.name !== undefined) next.name = input.name;
				if (input.bulletin !== undefined) next.bulletin = input.bulletin || undefined;
				if (input.goal) {
					const objective = input.goal.objective?.trim();
					if (objective) {
						next.goal = {
							objective: objective.slice(0, 500),
							status: input.goal.status ?? "active",
							byBotId: self,
							updatedAt: Date.now(),
						};
					} else if (input.goal.status && next.goal) {
						next.goal = { ...next.goal, status: input.goal.status, updatedAt: Date.now() };
					} else if (input.goal.status) {
						return { error: "this group has no goal to change the status of; set its objective first" };
					}
				}
				if (input.hold !== undefined) next.hold = input.hold || undefined;
				if (input.adminIds !== undefined)
					next.adminIds = input.adminIds.length > 0 ? [...input.adminIds] : undefined;
				if (input.responderKind !== undefined || input.responderBotId !== undefined) {
					const existing = responderOf(current);
					const kind = input.responderKind ?? existing.kind;
					const pointer =
						input.responderBotId ??
						(existing.kind === "member"
							? existing.botId
							: existing.kind === "auto"
								? existing.fallbackBotId
								: undefined);
					const pointed = pointer && memberIds.includes(pointer) ? pointer : memberIds[0];
					next.responder =
						kind === "everyone" || kind === "mentions"
							? { kind }
							: kind === "auto"
								? pointed
									? { kind: "auto", fallbackBotId: pointed }
									: { kind: "auto" }
								: { kind: "member", botId: pointed ?? "" };
				}
				// Reconcile the autonomous goal run with the goal this write
				// set (start / pause / resume / close), then kick it live.
				const adjusted = goalRunAfterWrite(next);
				writeGroup(adjusted, dir);
				if (adjusted.goal?.status === "active" && adjusted.goalRun?.status === "working") {
					this.startGoalRun(adjusted.id);
				}
				return {
					groupId: next.id,
					name: next.name,
					memberIds: [...next.memberIds],
					adminIds: adminsOf(next),
				};
			},
			groupTodo: input => {
				const dir = agentDir();
				const group = readGroup(input.groupId, dir);
				if (!group) return { error: `no group "${input.groupId}" exists` };
				try {
					const todos = mutateGroupTodos(group.todos ?? [], input.action, input);
					if (input.action !== "list") writeGroup({ ...group, todos }, dir);
					return { groupId: group.id, todos };
				} catch (error) {
					return { error: error instanceof Error ? error.message : String(error) };
				}
			},
			groupTask: input => {
				const dir = agentDir();
				const group = readGroup(input.groupId, dir);
				if (!group) return { error: `no group "${input.groupId}" exists` };
				try {
					const tasks = mutateGroupTasks(group.tasks ?? [], input.action, input);
					if (input.action !== "list") writeGroup({ ...group, tasks }, dir);
					return { groupId: group.id, tasks };
				} catch (error) {
					return { error: error instanceof Error ? error.message : String(error) };
				}
			},
			readGroupChat: input => {
				const group = readGroup(input.groupId, agentDir());
				if (!group) return { error: `no group "${input.groupId}" exists` };
				const sessionId = this.findGroupSession(input.groupId);
				if (!sessionId) return { error: `group "${group.name}" has no timeline yet` };
				const limit = Math.min(100, Math.max(1, Math.floor(input.limit) || 30));
				const roomText = (content: unknown): string => {
					if (typeof content === "string") return content;
					if (Array.isArray(content)) {
						return content
							.map(part =>
								part !== null && typeof part === "object" && (part as { type?: unknown }).type === "text"
									? String((part as { text?: unknown }).text ?? "")
									: "",
							)
							.join("");
					}
					return "";
				};
				// A member's own turn context carries only the line it answers;
				// the timeline is the room session's record (person lines plus
				// room-message custom lines). Fetch a bounded window and page
				// older by seq.
				const fetched = this.#store.messagesFor(sessionId, 500, true);
				const lines: Array<{ seq: number; speaker: string; text: string }> = [];
				for (const entry of fetched) {
					const row = entry as unknown as {
						seq?: number;
						role?: string;
						customType?: string;
						content?: unknown;
						details?: { speakerKind?: unknown; name?: unknown };
					};
					if (typeof row.seq !== "number") continue;
					if (input.before !== undefined && row.seq >= input.before) continue;
					const isRoomLine = row.customType === "room-message";
					if (!isRoomLine && row.role !== "user") continue;
					const text = roomText(row.content).trim();
					if (!text) continue;
					const speaker =
						row.details?.speakerKind === "bot"
							? typeof row.details.name === "string" && row.details.name
								? row.details.name
								: "bot"
							: "person";
					lines.push({ seq: row.seq, speaker, text });
				}
				const truncated = lines.length > limit;
				return {
					groupId: group.id,
					lines: truncated ? lines.slice(-limit) : lines,
					truncated,
				};
			},
			deleteBot: async input => {
				const dir = agentDir();
				const bot = readBot(input.botId, dir);
				if (!bot) return { error: `no bot "${input.botId}" exists` };
				if (bot.main === true) return { error: "the main bot cannot be deleted" };
				try {
					const deleted = await this.deleteBotEverywhere(input.botId);
					return { botId: bot.id, name: deleted.name };
				} catch (error) {
					return { error: error instanceof Error ? error.message : String(error) };
				}
			},
			deleteGroup: async input => {
				const dir = agentDir();
				const group = readGroup(input.groupId, dir);
				if (!group) return { error: `no group "${input.groupId}" exists` };
				const isMain = readBot(self, dir)?.main === true;
				if (!isMain && !adminsOf(group).includes(self)) {
					return { error: "only this group's admins or the main bot can delete it" };
				}
				try {
					const deleted = await this.deleteGroupEverywhere(input.groupId);
					return { groupId: group.id, name: deleted.name };
				} catch (error) {
					return { error: error instanceof Error ? error.message : String(error) };
				}
			},
			leaveGroup: input => {
				const dir = agentDir();
				const group = readGroup(input.groupId, dir);
				if (!group) return { error: `no group "${input.groupId}" exists` };
				if (!group.memberIds.includes(input.fromBotId)) {
					return { error: `"${group.name}" does not list you as a member` };
				}
				if (group.dm === true) {
					return {
						error: "a direct room is the pair itself and cannot be left; an admin or the main bot deletes it instead",
					};
				}
				const memberIds = group.memberIds.filter(id => id !== input.fromBotId);
				if (memberIds.length === 0) {
					return { error: "you are the last member; delete the group instead of leaving it" };
				}
				// Adminship follows membership: writeGroup's pick drops any
				// admin no longer in the room, and an emptied list resolves to
				// the first remaining member.
				const next: GroupIdentity = { ...group, memberIds };
				writeGroup(next, dir);
				return { groupId: next.id, name: next.name, memberIds: [...next.memberIds], adminIds: adminsOf(next) };
			},
			listBotTemplates: () =>
				listBotTemplates(agentDir()).map(template => ({
					id: template.id,
					name: template.name,
					...(template.description ? { description: template.description } : {}),
					...(template.builtin === true ? { builtin: true } : {}),
				})),
			listBotModels: async () => {
				const registry = await this.ensureRegistry();
				if (!registry) return [];
				await registry.refreshIfStale();
				return registry.getAvailable().map(model => ({
					ref: `${model.provider}/${model.id}`,
					name: model.name ?? model.id,
					provider: model.provider,
					providerLabel: registry.getProviderLabel(model.provider) ?? model.provider,
					efforts: [...getSupportedEfforts(model)],
				}));
			},
			listLocalEngines: async () => {
				const customEntries = this.#settings
					? sanitizeCustomLocalAgents(this.#settings.get("localAgents.custom"))
					: [];
				const profileEntries = this.#settings
					? sanitizeLocalAgentProfiles(this.#settings.get("localAgents.profiles"))
					: [];
				return bindableEngines({ customEntries, profileEntries })
					.filter(e => e.detected && DRIVABLE_KINDS.includes(e.kind) && e.driver !== "none")
					.map(e => ({
						route: `local:${e.id}`,
						id: e.id,
						name: e.name,
						kind: e.kind,
					}));
			},
			getBot: botId => {
				const dir = agentDir();
				const bot = readBot(botId, dir);
				if (!bot) return { error: `no bot "${botId}" exists` };
				return { bot: { ...bot }, persona: readBotPersona(botId, dir) };
			},
			updateBot: async input => {
				const dir = agentDir();
				const current = readBot(input.botId, dir);
				if (!current) return { error: `no bot "${input.botId}" exists` };
				let name = current.name;
				if (input.name !== undefined) {
					const trimmed = input.name.trim();
					if (!trimmed) return { error: "name must not be empty" };
					if (trimmed.length > BOT_PROFILE_NAME_MAX) {
						return { error: `name must be at most ${BOT_PROFILE_NAME_MAX} characters` };
					}
					name = trimmed;
				}
				let avatar = current.avatar;
				let pendingPhoto: { bytes: Buffer; mime: BotAvatarPhotoMime } | null = null;
				if (input.avatar !== undefined) {
					const trimmed = input.avatar.trim();
					// Relative image/SVG paths resolve from the calling bot's workspace
					// so the Main Bot can apply a batch of user-supplied or generated
					// images across teammates, while still blocking internal data dirs
					// and other private bots' workspaces.
					if (isAvatarInlinePhotoInput(trimmed)) {
						const normalized = await normalizeBotAvatarPhotoFromInput(trimmed);
						if (!normalized.ok) return { error: normalized.error };
						pendingPhoto = { bytes: normalized.bytes, mime: normalized.mime };
						avatar = "photo";
					} else if (isAvatarPhotoFilePath(trimmed)) {
						const caller = readBot(self, dir);
						const callerWs = caller ? resolveBotWorkspace(caller, dir) : null;
						const targetWs = resolveBotWorkspace(current, dir);
						const baseDir =
							callerWs && "path" in callerWs
								? callerWs.path
								: "path" in targetWs
									? targetWs.path
									: botWorkspaceDir(self, dir);
						const normalized = await normalizeBotAvatarPhotoFromFile(trimmed, {
							baseDir,
							agentDir: dir,
							callerBotId: self,
							targetBotId: input.botId,
						});
						if (!normalized.ok) return { error: normalized.error };
						pendingPhoto = { bytes: normalized.bytes, mime: normalized.mime };
						avatar = "photo";
					} else {
						const valid = validateBotAvatar(trimmed, input.botId);
						if (!valid.ok) return { error: valid.error };
						if ((trimmed === "photo" || trimmed.startsWith("photo:")) && !botHasAvatarPhoto(input.botId, dir)) {
							return {
								error: "no photo has been uploaded for this bot yet; pass a data URL, raw <svg>, or local image/SVG path instead",
							};
						}
						avatar = trimmed || undefined;
					}
				}
				let color = current.color;
				if (input.color !== undefined) {
					const trimmed = input.color.trim();
					if (!trimmed) color = undefined;
					else if (!isLegalBotTint(trimmed)) {
						return { error: `unknown colour "${input.color}": use one of the twelve catalogue hex values` };
					} else color = matchingTint(trimmed);
				}
				const cleared = (value: string | undefined, fallback: string | undefined): string | undefined =>
					value === undefined ? fallback : value.trim() || undefined;
				const extraWorkspaces = resolveBotExtraWorkspaces(
					input.extraWorkspaces === undefined ? current.extraWorkspaces : input.extraWorkspaces,
					dir,
				);
				if ("error" in extraWorkspaces) return { error: extraWorkspaces.error };
				const next: BotIdentity = {
					...current,
					name,
					title: cleared(input.title, current.title),
					description: cleared(input.description, current.description),
					avatar,
					color,
					model: cleared(input.model, current.model),
					// No `preset` here: update_bot carries no preset key (the
					// person's settings face owns it), so the stored one rides
					// through the spread above untouched.
					workspace: cleared(input.workspace, current.workspace),
					extraWorkspaces: extraWorkspaces.paths.length > 0 ? extraWorkspaces.paths : undefined,
				};
				const workspace = resolveBotWorkspace(next, dir);
				if ("error" in workspace) return { error: workspace.error };
				let sectionPlan: ReturnType<typeof placeBotInSection> | null = null;
				if (input.section !== undefined) {
					// Re-check at the write boundary: update_bot's tool layer is
					// main-only, and a section move must not become a side door for
					// another caller. Only Main Bot moves bots between sections.
					if (readBot(self, dir)?.main !== true) {
						return { error: "only the main bot can move a bot between sidebar sections" };
					}
					sectionPlan = placeBotInSection(readBotSections(dir), input.botId, input.section);
					if (!sectionPlan.ok) return { error: sectionPlan.error };
				}
				writeBot(next, dir);
				if (pendingPhoto) writeBotAvatarPhoto(input.botId, pendingPhoto.bytes, pendingPhoto.mime, dir);
				if (sectionPlan?.ok && sectionPlan.changed) writeBotSections(sectionPlan.sections, dir);
				const failedParts: string[] = [];
				for (const part of ["identity", "soul", "user"] as const) {
					const text = input[part];
					if (text === undefined) continue;
					try {
						writeBotPersonaPart(input.botId, part, text, dir);
					} catch {
						failedParts.push(part);
					}
				}
				return {
					botId: next.id,
					name: next.name,
					...(failedParts.length > 0
						? {
								warning: `bot updated, but persona note(s) ${failedParts.join(", ")} could not be written; fix them from its settings or with manage_bot_profile in its own session`,
							}
						: {}),
				};
			},
			delegateBot: input => {
				const dir = agentDir();
				const receiver = readBot(input.toBotId, dir);
				const viewer = readBot(self, dir) ?? { id: self };
				if (receiver && !canBotReachBot(receiver, viewer)) {
					return { error: `"${receiver.name}" is private; only the main bot and the person can reach it` };
				}
				const fromSessionId = this.findBotSession(input.fromBotId) ?? undefined;
				const work: BotWork = createBotWork(
					{
						fromBotId: input.fromBotId,
						...(fromSessionId ? { fromSessionId } : {}),
						toBotId: input.toBotId,
						task: input.task,
						...(input.context ? { context: input.context } : {}),
					},
					dir,
				);
				void mirrorBotWorkToSharedBoard(dir, work);
				// The delegator now waits on the receiver: push the new status
				// instead of letting the panel poll catch up 15 s later.
				this.#notifyBotsActivity();
				void this.runBotWork(work.id, input.when === "queue" ? { when: "queue" } : undefined).catch(() => {
					// runBotWork records its own failure; this only guards the kick.
				});
				return { workId: work.id, status: work.status };
			},
			listWorks: fromBotId => {
				const dir = agentDir();
				return listBotWorks({ fromBotId }, dir).map(work => ({
					...work,
					toName: botNameForListing(work.toBotId, dir) ?? undefined,
				}));
			},
			readWork: workId => {
				const dir = agentDir();
				const work = readBotWork(workId, dir);
				return work ? { ...work, toName: botNameForListing(work.toBotId, dir) ?? undefined } : null;
			},
			cancelWork: input => this.cancelBotWork(input),
			askDelegator: input => this.askDelegatorOnWork(input),
			answerWork: input => this.answerDelegatorQuestion(input),
			abandonWork: input => this.abandonBotWork(input),
			resumeWork: input => this.resumeBotWork(input),
			stopBot: input => this.stopBotNow(input),
			postToGroup: input => this.postBotToGroup(input),
			onChanged: () => this.#onBotsChanged?.(),
		};
	}

	/** Post into a room as a member bot: the bot's line lands under its own name,
	 *  then the routed members answer in their own sessions — the same turn the
	 *  person's `group.send` runs, with the poster as speaker. Routing reuses
	 *  the group's own rules (including the decider for `auto`) and passes the
	 *  poster as `speakingAs`, so a direct room answers with the peer. */
	async postBotToGroup(input: { groupId: string; fromBotId: string; text: string }): Promise<{
		spoke: Array<{ botId: string; text: string }>;
		failed: Array<{ botId: string; reason: string }>;
		skipped?: string;
	}> {
		const agentDir = this.agentDir();
		const heldGroup = readGroup(input.groupId, agentDir);
		if (heldGroup?.hold === true) {
			return {
				spoke: [],
				failed: [],
				skipped: `room "${heldGroup.name}" is held; resume it in the room settings (or with update_group hold=false) before posting`,
			};
		}
		const route = async (groupId: string, text: string) => {
			const group = readGroup(groupId, agentDir);
			if (!group) return { kind: "none" as const, reason: "no-member" as const };
			const bots = listBots(agentDir);
			const poster = readBot(input.fromBotId, agentDir) ?? { id: input.fromBotId };
			const members = group.memberIds.flatMap(id => {
				const bot = bots.find(candidate => candidate.id === id);
				if (!bot) return [];
				// A private member does not answer another bot's post; the main
				// bot's post (and the person's own group.send, which never
				// reaches this method) still routes to it.
				return canBotReachBot(bot, poster) ? [{ id: bot.id, name: bot.name }] : [];
			});
			const routed = routeMessage({ group, members, text, speakingAs: input.fromBotId });
			if (routed.kind !== "auto") return routed;
			let choice: string | null = null;
			try {
				choice = await this.decideGroupResponder({ group, members, text });
			} catch {
				choice = null;
			}
			return resolveAutoChoice(choice, members, routed.fallbackBotId);
		};
		const result = await runRoomTurn(
			{
				roomSession: async groupId => (await this.createSession({ groupId })).sessionId,
				runMemberTurn: memberInput => this.runRoomMemberTurn(memberInput),
				appendRoomMessage: (roomSessionId, message) => this.appendRoomMessage(roomSessionId, message),
				route,
				memberIds: async groupId => readGroup(groupId, agentDir)?.memberIds ?? [],
				memberName: (_groupId, botId) => readBot(botId, agentDir)?.name ?? null,
			},
			{
				groupId: input.groupId,
				text: input.text,
				postedBy: { kind: "bot", botId: input.fromBotId },
			},
		);
		this.startGoalRun(input.groupId);
		return result;
	}

	/** Resume every working goal run found on disk (daemon restart). */
	resumeGoalRunsOnBoot(): void {
		try {
			for (const group of listGroups(this.agentDir())) {
				if (group.goal?.status === "active" && group.goalRun?.status === "working" && group.hold !== true) {
					this.startGoalRun(group.id);
				}
			}
		} catch {
			// Boot resume is best-effort: the loop also kicks on the next
			// room write or message.
		}
	}

	/** Start (or note) a room's autonomous goal loop. Idempotent while in
	 *  flight; the loop itself re-reads the record every turn, so a kick
	 *  after every relevant write is the whole synchronisation needed. */
	startGoalRun(groupId: string): void {
		if (this.#goalRunsInFlight.has(groupId)) return;
		void this.runGoalLoop(groupId).catch(error => {
			logger.warn("goal run loop failed", {
				groupId,
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	/**
	 * The autonomous goal loop: the coordinator member advances the room
	 * goal one turn at a time until the goal is done (by its own
	 * `update_group`, or by saying so), the turn budget ends, the goal is
	 * paused/replaced, or the room is held. Every turn re-reads the record,
	 * so person writes and bot writes interleave safely; a turn that fails
	 * stops the run as `failed` rather than spinning.
	 */
	async runGoalLoop(groupId: string): Promise<void> {
		if (this.#goalRunsInFlight.has(groupId)) return;
		this.#goalRunsInFlight.add(groupId);
		try {
			for (;;) {
				const dir = this.agentDir();
				const group = readGroup(groupId, dir);
				if (!group || group.hold === true) return;
				const run = group.goalRun;
				const goal = group.goal;
				if (run?.status !== "working" || !goal || goal.status !== "active") return;
				if (run.objective !== goal.objective) return;
				if (run.turnCount >= run.maxTurns) {
					writeGroup({ ...group, goalRun: { ...run, status: "limit", updatedAt: Date.now() } }, dir);
					return;
				}
				const coordinator = group.memberIds.includes(run.coordinatorBotId)
					? run.coordinatorBotId
					: (adminsOf(group)[0] ?? group.memberIds[0]);
				if (!coordinator) return;
				const roomSessionId = this.findGroupSession(groupId) ?? (await this.createSession({ groupId })).sessionId;
				const promptText = [
					`[目标推进 ${run.turnCount + 1}/${run.maxTurns}] 房间目标：「${goal.objective}」`,
					`你是这个目标的协调者：只做这一步真正需要的事并简短汇报进展；需要别人做的部分用 delegate_bot 分派并在汇报里点名。`,
					`目标达成后调用 update_group 把 goalStatus 设为 done 并说明依据；还没达成不要提前收尾。用 group_todo 维护待办。`,
				].join(String.fromCharCode(10));
				let reply: string | null;
				try {
					reply = await this.runRoomMemberTurn({
						botId: coordinator,
						groupId,
						roomSessionId,
						text: promptText,
						addressed: "picked",
					});
				} catch (error) {
					const current = readGroup(groupId, dir);
					if (current?.goalRun?.status === "working") {
						writeGroup(
							{ ...current, goalRun: { ...current.goalRun, status: "failed", updatedAt: Date.now() } },
							dir,
						);
					}
					logger.warn("goal run turn failed", {
						groupId,
						error: error instanceof Error ? error.message : String(error),
					});
					return;
				}
				const trimmed = reply?.trim() ?? "";
				if (trimmed) {
					await this.appendRoomMessage(roomSessionId, {
						speaker: { kind: "bot", botId: coordinator },
						text: trimmed,
					});
				}
				const after = readGroup(groupId, dir);
				if (!after?.goalRun) return;
				const saidDone = /目标(已)?(完成|达成)|goal (complete|completed|done|achieved)/i.test(trimmed);
				const goalDone = after.goal?.status === "done";
				const nextRun = {
					...after.goalRun,
					turnCount: after.goalRun.turnCount + 1,
					updatedAt: Date.now(),
				};
				if (goalDone || saidDone) {
					const closedGoal =
						saidDone && after.goal && after.goal.status !== "done"
							? { ...after.goal, status: "done" as const, updatedAt: Date.now() }
							: after.goal;
					writeGroup({ ...after, goal: closedGoal, goalRun: { ...nextRun, status: "done" as const } }, dir);
					return;
				}
				writeGroup({ ...after, goalRun: nextRun }, dir);
			}
		} finally {
			this.#goalRunsInFlight.delete(groupId);
		}
	}

	/** Offered only in a bot's own session: the model can change this bot's
	 *  name, face and colour, message its peers, discover the team, create
	 *  teammates and groups (main bot only), and post into its groups. A
	 *  project or room session does not get any of these — it has no bot
	 *  identity and no roster. */
	#botProfileTools(botId: string | undefined): CustomTool[] {
		if (!botId) return [];
		const self = botId;
		const team = this.#botTeamHandle(self);
		return [
			createManageBotProfileTool({
				botId,
				agentDir: () => this.agentDir(),
				onChanged: () => this.#onBotsChanged?.(),
			}),
			// Read-back across this bot's parts (FTS5 over the materialized
			// message index — parts were all adopted here, so the store holds
			// them; no disk scan, no new index to keep warm).
			createBotHistoryTool({
				parts: () => {
					const archived = readBot(self, this.agentDir())?.parts ?? [];
					const current = this.findBotSession(self);
					const ids = [...archived];
					if (current && !ids.includes(current)) ids.push(current);
					return ids.map((sessionId, i) => ({ index: i + 1, sessionId, current: sessionId === current }));
				},
				search: (sessionId, query, limit) => this.#store.search(query, limit, sessionId),
				browse: (sessionId, limit, tail) => this.#store.messagesFor(sessionId, limit, tail),
			}),
			createMessageBotTool({
				sender: () => self,
				resolve: target => this.#resolveBotTargetFor(target, self),
				send: input => this.sendBotMessage({ ...input, fromBotId: self }),
			}),
			createMessageUserTool(),
			// Quiet emoji feedback on this session's messages (W372).
			createReactTool({
				react: input => this.reactAsBot(self, input),
			}),
			createListBotsTool(team),
			createCreateBotTool(team),
			createCreateGroupTool(team),
			createUpdateGroupTool(team),
			createGroupTodoTool(team),
			createGroupTaskTool(team),
			createReadGroupChatTool(team),
			createDeleteBotTool(team),
			createDeleteGroupTool(team),
			createLeaveGroupTool(team),
			createListBotTemplatesTool(team),
			createPostToGroupTool(team),
			createListBotModelsTool(team),
			createUpdateBotTool(team),
			createDelegateBotTool(team),
			createCheckWorkTool(team),
			createCancelWorkTool(team),
			createAskDelegatorTool(team),
			createAnswerWorkTool(team),
			createAbandonWorkTool(team),
			createResumeWorkTool(team),
			createStopBotTool(team),
		];
	}

	/**
	 * Send a message to another bot.
	 *
	 * Two primitives, three modes. `ask` and `tell` start a turn on the receiver
	 * (`sendUserMessage`); `ask` additionally waits and returns the answer.
	 * `note` records without starting a turn (`sendCustomMessage` with
	 * `triggerTurn: false`) — the same primitive `appendRoomMessage` uses — so a
	 * silent note reaches the receiver's context and is read next time it works.
	 *
	 * Delivery lanes (W340 D1, dsbot `steer` caliber): when the receiver is
	 * busy, `when:"now"` steers into its current turn at the next step
	 * boundary; `when:"queue"` (the busy default for both ask and tell)
	 * enqueues a follow-up that becomes its own turn. An ask on the queue
	 * lane waits for that new turn and reads back ITS reply; an ask on the
	 * steer lane reads back only what follows the injection and is marked
	 * `steered`. Idle receivers start a turn immediately on either lane.
	 * Deliveries dedupe by `requestIdentity` (D2) and carry a hop count
	 * capped at {@link BOT_MESSAGE_MAX_HOPS} (D3).
	 */
	async sendBotMessage(input: {
		fromBotId: string;
		botId: string;
		mode: "ask" | "tell" | "note";
		message: string;
		context?: string;
		when?: "now" | "queue";
		requestIdentity?: string;
	}): Promise<{ delivered: true; reply?: string; woke: boolean; steered?: boolean }> {
		const identity = input.requestIdentity;
		if (!identity) return this.#sendBotMessageOnce(input);
		const key = `${input.fromBotId}->${input.botId}:${identity}`;
		const now = Date.now();
		for (const [k, entry] of this.#botDeliveries) {
			if (now - entry.at > BOT_DELIVERY_DEDUPE_TTL_MS) this.#botDeliveries.delete(k);
		}
		const existing = this.#botDeliveries.get(key);
		if (existing) return existing.promise;
		const promise = this.#sendBotMessageOnce(input).catch(error => {
			this.#botDeliveries.delete(key);
			throw error;
		});
		this.#botDeliveries.set(key, { at: now, promise });
		while (this.#botDeliveries.size > BOT_DELIVERY_CACHE_MAX) {
			const oldest = this.#botDeliveries.keys().next().value;
			if (oldest === undefined) break;
			this.#botDeliveries.delete(oldest);
		}
		return promise;
	}

	/**
	 * Record one side of a bot-to-bot private message in the pair's direct
	 * room timeline (the DM room the message capsule opens).
	 *
	 * `message_bot` is delivered into the receiver's own session so its model
	 * can read and answer it, but the visible shared conversation belongs to
	 * the two bots' direct room (`dm-<sorted pair>`, `dm: true`), exactly like
	 * a person's or member's line in any other room. Creating the room here
	 * keeps a message sent before any UI opened the pair consistent with one
	 * opened later from the capsule/picker (same deterministic id).
	 */
	async #recordBotDmLine(fromBotId: string, toBotId: string, text: string): Promise<void> {
		if (!text.trim()) return;
		const dir = this.agentDir();
		const [first, second] = [fromBotId, toBotId].sort();
		const roomId = `dm-${first}-${second}`;
		const existing = readGroup(roomId, dir);
		// A real group that happens to use the dm- id is not ours to hijack.
		if (existing && !isDirectRoom(existing)) return;
		if (!existing) {
			const nameOf = (botId: string): string => botNameForListing(botId, dir) ?? readBot(botId, dir)?.name ?? botId;
			writeGroup(
				{
					id: roomId,
					name: `${nameOf(first)} ↔ ${nameOf(second)}`,
					memberIds: [first, second],
					dm: true,
				},
				dir,
			);
		}
		const roomSessionId = this.findGroupSession(roomId) ?? (await this.createSession({ groupId: roomId })).sessionId;
		await this.appendRoomMessage(roomSessionId, { speaker: { kind: "bot", botId: fromBotId }, text });
	}

	/** Best-effort room write: delivery to the receiver already succeeded. */
	async #tryRecordBotDmLine(fromBotId: string, toBotId: string, text: string): Promise<void> {
		try {
			await this.#recordBotDmLine(fromBotId, toBotId, text);
		} catch (error) {
			logger.warn("bot DM room line failed", {
				fromBotId,
				toBotId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** The direct room (group identity) a session belongs to, if any. */
	#directRoomForSession(sessionId: string): GroupIdentity | null {
		const dir = this.agentDir();
		for (const group of listGroups(dir)) {
			if (!isDirectRoom(group)) continue;
			if (group.currentSessionId === sessionId || (group.parts ?? []).includes(sessionId)) return group;
			if (this.findGroupSession(group.id) === sessionId) return group;
		}
		return null;
	}

	/** Entries of one session: live view when active, persisted snapshot else. */
	#entriesOfSession(sessionId: string): Array<Record<string, unknown>> {
		const live = this.get(sessionId);
		if (live) return (live.view.snapshot().entries ?? []) as unknown as Array<Record<string, unknown>>;
		return (this.#store.load(sessionId)?.entries ?? []) as unknown as Array<Record<string, unknown>>;
	}

	/**
	 * Derive the historical bot-to-bot messages for a direct room from the
	 * members' stored 1v1 conversations.
	 *
	 * Before W443 a `message_bot` delivery only ever landed in the receiver's
	 * own session as a user message flagged `displayContext.kind="bot-message"`
	 * (sender id/name + optional context); the pair's DM room timeline was
	 * never written, so opening that room showed an empty transcript. Read both
	 * members' current and archived parts (each delivery appears exactly once,
	 * in the receiver's session), strip the `[Sender]` header from the stored
	 * body, and return them oldest-first. `create.botId` messages in a bot's
	 * own session are not `bot-message` deliveries, so they stay out.
	 */
	#derivedDmHistory(group: GroupIdentity): Array<{ at: number; fromBotId: string; text: string }> {
		const dir = this.agentDir();
		const derived: Array<{ at: number; fromBotId: string; text: string }> = [];
		for (const memberId of group.memberIds) {
			const bot = readBot(memberId, dir);
			if (!bot) continue;
			const sessionIds = new Set<string>();
			const current = this.findBotSession(memberId);
			if (current) sessionIds.add(current);
			for (const part of bot.parts ?? []) sessionIds.add(part);
			for (const sessionId of sessionIds) {
				for (const entry of this.#entriesOfSession(sessionId)) {
					if (entry.type !== "message") continue;
					const message = entry.message as
						| {
								role?: unknown;
								content?: unknown;
								timestamp?: unknown;
								displayContext?: unknown;
						  }
						| undefined;
					if (message?.role !== "user") continue;
					const contexts = Array.isArray(message.displayContext)
						? message.displayContext
						: message.displayContext
							? [message.displayContext]
							: [];
					const context = contexts.find(
						value =>
							value !== null &&
							typeof value === "object" &&
							(value as { kind?: unknown }).kind === "bot-message" &&
							typeof (value as { fromBotId?: unknown }).fromBotId === "string",
					) as { fromBotId?: string; fromName?: string; context?: string } | undefined;
					if (!context?.fromBotId || context.fromBotId === memberId) continue;
					if (!group.memberIds.includes(context.fromBotId)) continue;
					const content =
						typeof message.content === "string"
							? message.content
							: Array.isArray(message.content)
								? message.content
										.filter(
											(block): block is { type?: unknown; text?: unknown } =>
												block !== null &&
												typeof block === "object" &&
												(block as { type?: unknown }).type === "text",
										)
										.map(block => String(block.text ?? ""))
										.join("")
								: "";
					if (!content) continue;
					// The stored body is "[Sender]" or "[Sender · context]" on its
					// own line followed by the message. The room line already carries
					// the speaker from `details`, so keep only the body.
					let text = content;
					const newline = content.indexOf("\n");
					if (newline >= 0 && content.startsWith("[") && content.lastIndexOf("]", newline) >= 0) {
						text = content.slice(newline + 1);
					}
					text = text.replace(/\n*<bot_message_guidance>[\s\S]*?<\/bot_message_guidance>\s*$/g, "").trimEnd();
					if (!text.trim()) continue;
					const at =
						Date.parse(typeof entry.timestamp === "string" ? entry.timestamp : "") ||
						(typeof message.timestamp === "number" ? message.timestamp : 0);
					derived.push({ at, fromBotId: context.fromBotId, text });
				}
			}
		}
		derived.sort((a, b) => a.at - b.at);
		return derived;
	}

	async #backfillDirectRoomHistory(group: GroupIdentity, roomSessionId: string): Promise<void> {
		const derived = this.#derivedDmHistory(group);
		if (derived.length === 0) return;
		const existing = this.#entriesOfSession(roomSessionId);
		const counts = new Map<string, number>();
		const keyOf = (botId: string, text: string): string => `${botId}\u0000${text}`;
		const roomLineCount = (entries: Array<Record<string, unknown>>): number => {
			let count = 0;
			for (const entry of entries) {
				if (entry.type !== "custom_message" || entry.customType !== "room-message") continue;
				const details = (entry.details ?? {}) as { speakerKind?: unknown; botId?: unknown };
				if (details.speakerKind !== "bot" || typeof details.botId !== "string") continue;
				const content = typeof entry.content === "string" ? entry.content : "";
				count += 1;
				const key = keyOf(details.botId, content);
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
			return count;
		};
		const beforeCount = roomLineCount(existing);
		let appended = 0;
		for (const line of derived) {
			const key = keyOf(line.fromBotId, line.text);
			const remaining = counts.get(key) ?? 0;
			if (remaining > 0) {
				counts.set(key, remaining - 1);
				continue;
			}
			await this.appendRoomMessage(
				roomSessionId,
				{ speaker: { kind: "bot", botId: line.fromBotId }, text: line.text },
				{ history: true },
			);
			appended += 1;
		}
		if (appended > 0) {
			// appendRoomMessage relies on the async external custom-message event
			// to reach the live view; give that microtask/task a bounded moment so
			// the snapshot that triggered this backfill already carries the lines.
			for (let attempt = 0; attempt < 50; attempt += 1) {
				const now = this.#entriesOfSession(roomSessionId);
				let count = 0;
				for (const entry of now) {
					if (entry.type === "custom_message" && entry.customType === "room-message") count += 1;
				}
				if (count >= beforeCount + appended) break;
				await new Promise<void>(resolve => setTimeout(resolve, 4));
			}
			const live = this.get(roomSessionId);
			if (live) {
				try {
					this.#store.upsert(roomSessionId, live.view.snapshot(), null, { force: true });
				} catch (error) {
					logger.warn("DM history backfill persist failed", {
						roomId: group.id,
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
		}
	}

	/**
	 * Legacy DM-room history hook, idempotent per room session.
	 *
	 * Called before serving a snapshot: the desktop opens a room without
	 * activating it (`session.resume` is a pure read), so this is the one point
	 * every open path (create, restore, mobile) passes through.
	 */
	async #ensureDirectRoomHistory(sessionId: string): Promise<void> {
		if (this.#dmHistoryChecked.has(sessionId)) return;
		const inFlight = this.#dmHistoryInFlight.get(sessionId);
		if (inFlight) return inFlight;
		const task = (async () => {
			const group = this.#directRoomForSession(sessionId);
			if (group) await this.#backfillDirectRoomHistory(group, sessionId);
		})()
			.catch(error => {
				logger.warn("DM history backfill failed", {
					sessionId,
					error: error instanceof Error ? error.message : String(error),
				});
			})
			.finally(() => {
				this.#dmHistoryChecked.add(sessionId);
				this.#dmHistoryInFlight.delete(sessionId);
			});
		this.#dmHistoryInFlight.set(sessionId, task);
		return task;
	}

	async #sendBotMessageOnce(input: {
		fromBotId: string;
		botId: string;
		mode: "ask" | "tell" | "note";
		message: string;
		context?: string;
		when?: "now" | "queue";
		requestIdentity?: string;
	}): Promise<{ delivered: true; reply?: string; woke: boolean; steered?: boolean }> {
		// The write boundary re-checks privacy itself: the tool layer resolves
		// through the same rule, but a caller that skipped resolution must not
		// reach a private bot either.
		const dir = this.agentDir();
		const target = readBot(input.botId, dir);
		const sender = readBot(input.fromBotId, dir) ?? { id: input.fromBotId };
		if (target && !canBotReachBot(target, sender)) {
			throw new Error(`"${target.name}" is private; only the main bot and the person can reach it`);
		}
		// Hop ceiling (W340 D3, rakazo BOT_MESSAGE_MAX_HOPS caliber): the
		// sender session's last incoming hop, +1 for this delivery.
		const senderSessionId = this.findBotSession(input.fromBotId);
		const hop = (senderSessionId ? (this.#hopBySession.get(senderSessionId) ?? 0) : 0) + 1;
		if (hop > BOT_MESSAGE_MAX_HOPS) {
			throw new Error(
				`bot message hop limit (${BOT_MESSAGE_MAX_HOPS}) reached — report to the user instead of relaying further`,
			);
		}
		const { sessionId } = await this.createSession({ botId: input.botId });
		const live = this.get(sessionId) ?? (await this.activate(sessionId));
		if (!live) throw new Error(`bot ${input.botId} has no session to receive this`);
		this.#hopBySession.set(sessionId, hop);

		const senderName = botNameForListing(input.fromBotId, this.agentDir()) ?? input.fromBotId;
		const header = input.context ? `[${senderName} · ${input.context}]` : `[${senderName}]`;
		const guidance =
			input.mode === "ask"
				? `This message is from teammate bot ${senderName} (id: ${input.fromBotId}), not from the user. Your normal written reply is automatically returned to ${senderName} and hidden from your 1v1 chat with the user. If the user should directly see a message or greeting in your 1v1 chat, call message_user (or ask_user if you need the user's input); do not use send_notification for 1v1 chat messages.`
				: input.mode === "tell"
					? `This message is from teammate bot ${senderName} (id: ${input.fromBotId}), not from the user. Your normal written reply stays hidden from your 1v1 chat with the user and is not returned to ${senderName} (use message_bot if ${senderName} needs a reply). If the user should directly see an update or greeting in your 1v1 chat, call message_user (or ask_user if you need the user's input); do not use send_notification for 1v1 chat messages.`
					: "";
		const body = guidance
			? `${header}\n${input.message}\n\n<bot_message_guidance>\n${guidance}\n</bot_message_guidance>`
			: `${header}\n${input.message}`;

		if (input.mode === "note") {
			// Silent: no turn. The receiver reads it the next time it works.
			await live.agentSession.sendCustomMessage(
				{
					customType: "bot-note",
					content: body,
					display: true,
					details: {
						fromBotId: input.fromBotId,
						name: senderName,
						hop,
						...(input.context ? { context: input.context } : {}),
					},
				},
				{ triggerTurn: false },
			);
			await this.#tryRecordBotDmLine(input.fromBotId, input.botId, input.message);
			return { delivered: true, woke: false };
		}

		const before = this.#store.messagesFor(sessionId, 1, true).at(-1) as { seq?: number } | undefined;
		const baseline = typeof before?.seq === "number" ? before.seq : -1;
		// Presentation-only provenance (#W213): the body text above is exactly
		// what the receiver model reads; this record lets the transcript hang
		// the received marker capsule (sender face/name, click into the DM)
		// over the full message instead of parsing the [Sender] header back.
		const displayContext = {
			kind: "bot-message" as const,
			fromBotId: input.fromBotId,
			fromName: senderName,
			hop,
			...(input.context ? { context: input.context } : {}),
		};
		const busy = live.agentSession.isStreaming === true;
		const lane = input.when ?? (busy ? "queue" : "now");

		const runDelegated = async <T>(fn: () => Promise<T>): Promise<T> => {
			const priorOrigin = live.approvalOrigin;
			live.approvalOrigin = "delegation";
			try {
				return await fn();
			} finally {
				live.approvalOrigin = priorOrigin;
			}
		};

		if (lane === "queue") {
			await runDelegated(() =>
				live.agentSession.sendUserMessage(body, {
					deliverAs: "followUp",
					displayContext,
					...(input.requestIdentity ? { requestIdentity: input.requestIdentity } : {}),
				}),
			);
			await this.#tryRecordBotDmLine(input.fromBotId, input.botId, input.message);
			if (input.mode === "tell") return { delivered: true, woke: true };
			const reply = await this.#waitForQueuedReply(sessionId, baseline, input);
			if (reply) await this.#tryRecordBotDmLine(input.botId, input.fromBotId, reply);
			return { delivered: true, woke: true, ...(reply ? { reply } : {}) };
		}

		if (busy && input.mode === "tell") {
			// Explicit now on a busy receiver: steer without waiting.
			await runDelegated(() =>
				live.agentSession.sendUserMessage(body, {
					deliverAs: "steer",
					displayContext,
					...(input.requestIdentity ? { requestIdentity: input.requestIdentity } : {}),
				}),
			);
			await this.#tryRecordBotDmLine(input.fromBotId, input.botId, input.message);
			return { delivered: true, woke: true };
		}

		await runDelegated(() =>
			live.agentSession.sendUserMessage(body, {
				displayContext,
				...(input.requestIdentity ? { requestIdentity: input.requestIdentity } : {}),
			}),
		);
		await this.#tryRecordBotDmLine(input.fromBotId, input.botId, input.message);
		// `tell` has handed on finished work and does not need an answer; only
		// `ask` waits for it.
		if (input.mode === "tell") return { delivered: true, woke: true };

		if (busy) {
			// Steered ask (W340 D4): the reply is only what followed the
			// injection — never the pre-steer current-turn text.
			const injectedSeq = this.#firstUserSeqAfter(sessionId, baseline, input);
			const reply = injectedSeq !== undefined ? this.#assistantReplyAfterUserSeq(sessionId, injectedSeq) : "";
			if (reply) await this.#tryRecordBotDmLine(input.botId, input.fromBotId, reply);
			return { delivered: true, woke: true, steered: true, ...(reply ? { reply } : {}) };
		}
		// Scope the reply strictly to the turn started by this bot-message
		// injection (stopping at the next user entry) so a concurrent human
		// turn's reply can never leak into the DM room timeline.
		const injectedSeq = this.#firstUserSeqAfter(sessionId, baseline, input);
		const reply =
			injectedSeq !== undefined
				? this.#assistantReplyAfterUserSeq(sessionId, injectedSeq)
				: this.#lastAssistantReplyAfter(sessionId, baseline);
		if (reply) await this.#tryRecordBotDmLine(input.botId, input.fromBotId, reply);
		return { delivered: true, woke: true, ...(reply ? { reply } : {}) };
	}

	/** First user entry after `baseline` that is this delivery (matched by
	 *  request identity when the store carries it, else by body text). */
	#firstUserSeqAfter(
		sessionId: string,
		baseline: number,
		input: { message: string; requestIdentity?: string },
	): number | undefined {
		for (const entry of this.#store.messagesFor(sessionId, 50, true)) {
			const message = entry as unknown as {
				seq?: number;
				role?: string;
				content?: unknown;
				requestIdentity?: string;
			};
			if (typeof message.seq !== "number" || message.seq <= baseline || message.role !== "user") continue;
			if (input.requestIdentity && message.requestIdentity === input.requestIdentity) return message.seq;
			const flat = flattenStoreContent(message.content);
			if (flat.includes(input.message.slice(0, 80))) return message.seq;
		}
		return undefined;
	}

	/** Assistant prose of the turn that starts at `userSeq`, stopping at the
	 *  next user entry (W340 D4 readback truncation). */
	#assistantReplyAfterUserSeq(sessionId: string, userSeq: number): string {
		let reply = "";
		for (const entry of this.#store.messagesFor(sessionId, 50, true)) {
			const message = entry as unknown as { seq?: number; role?: string; content?: unknown };
			if (typeof message.seq !== "number" || message.seq <= userSeq) continue;
			if (message.role === "user") break;
			if (message.role !== "assistant") continue;
			const flat = flattenStoreContent(message.content).trim();
			if (flat) reply = flat;
		}
		return reply;
	}

	/** Queue-lane ask wait (W340 D1): poll until our follow-up turn has been
	 *  consumed and settled, then read back that turn's reply. Bounded so a
	 *  wedged receiver cannot park the sender forever. */
	async #waitForQueuedReply(
		sessionId: string,
		baseline: number,
		input: { message: string; requestIdentity?: string },
	): Promise<string | undefined> {
		const deadline = Date.now() + (this.#options.botQueuedReplyTimeoutMs ?? BOT_QUEUED_REPLY_TIMEOUT_MS);
		while (Date.now() < deadline) {
			const userSeq = this.#firstUserSeqAfter(sessionId, baseline, input);
			if (userSeq !== undefined) {
				const live = this.get(sessionId);
				if (live && live.agentSession.isStreaming !== true) {
					const reply = this.#assistantReplyAfterUserSeq(sessionId, userSeq);
					return reply || undefined;
				}
			}
			await Bun.sleep(200);
		}
		return undefined;
	}

	/** All reactions for one session, keyed by entry id (bot.reactions RPC). */
	reactionsForSession(sessionId: string): Record<string, ReactionEntry[]> {
		return this.#reactions.forSession(sessionId);
	}

	/** Entry text from any entry list. Live SDK entries and view-space
	 *  snapshot entries use different id spaces (SDK hex id vs the
	 *  transcript's `messageKey(role:timestamp)` key the UI sends back), so a
	 *  message entry matches either its own id or its view key. */
	#entryTextFromEntries(entries: readonly unknown[], entryId: string): string {
		for (const candidate of entries) {
			if (!candidate || typeof candidate !== "object") continue;
			const entry = candidate as {
				type?: unknown;
				id?: unknown;
				message?: { content?: unknown };
			};
			if (entry.type !== "message" || !entry.message) continue;
			const matchesId = entry.id === entryId;
			let matchesKey = false;
			try {
				matchesKey = messageKey(entry.message as Parameters<typeof messageKey>[0]) === entryId;
			} catch {
				matchesKey = false;
			}
			if (!matchesId && !matchesKey) continue;
			return flattenStoreContent(entry.message.content);
		}
		return "";
	}

	/** Excerpt lookup for a session that may be idle-closed: live entries
	 *  first, then the stored view snapshot, then the persisted SDK
	 *  transcript. A miss leaves the excerpt empty and never throws. */
	async #resolveEntryText(sessionId: string, entryId: string): Promise<string> {
		const live = this.get(sessionId);
		if (live) {
			const text = this.#entryTextFromEntries(live.agentSession.sessionManager.getEntries(), entryId);
			if (text) return text;
		}
		const snapshotEntries = this.#store.load(sessionId)?.entries;
		if (Array.isArray(snapshotEntries)) {
			const text = this.#entryTextFromEntries(snapshotEntries, entryId);
			if (text) return text;
		}
		try {
			const { resolveResumableSession } = await import("../session/session-listing");
			const match = await resolveResumableSession(sessionId, this.#options.cwd ?? process.cwd());
			if (!match) return "";
			const { SessionManager } = await import("../session/session-manager");
			const manager = await SessionManager.open(match.session.path, undefined, undefined, {
				suppressBreadcrumb: true,
			});
			return this.#entryTextFromEntries(manager.getEntries(), entryId);
		} catch (error) {
			logger.debug("reaction note: excerpt lookup failed", {
				sessionId,
				entryId,
				error: error instanceof Error ? error.message : String(error),
			});
			return "";
		}
	}

	#deliverReactionNoteToLive(live: LiveSession, note: ReactionNote): boolean {
		const appended = live.agentSession.appendContextMessage({
			customType: "bot-reaction",
			content: note.content,
			display: false,
			details: reactionNoteDetails(note),
			noteId: note.id,
		});
		// false = a persisted entry with this noteId already exists (retry).
		return appended !== false;
	}

	#flushPendingReactionNotesToLive(sessionId: string, live: LiveSession): void {
		const pending = this.#reactionNotes.forSession(sessionId);
		if (pending.length === 0) return;
		const delivered: string[] = [];
		for (const note of pending) {
			try {
				this.#deliverReactionNoteToLive(live, note);
				delivered.push(note.id);
			} catch (error) {
				logger.warn("reaction note: live delivery failed; kept for retry", {
					sessionId,
					entryId: note.entryId,
					noteId: note.id,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		if (delivered.length > 0) this.#reactionNotes.removeMany(sessionId, delivered);
	}

	#flushPendingReactionNotesToManager(
		sessionId: string,
		manager: Parameters<typeof appendPendingReactionNotesToManager>[2],
	): void {
		try {
			appendPendingReactionNotesToManager(this.#reactionNotes, sessionId, manager);
		} catch (error) {
			logger.warn("reaction note: activation flush failed; kept for retry", {
				sessionId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** Build, persist and (when live) deliver one quiet reaction note. */
	async #recordReactionNote(
		sessionId: string,
		entryId: string,
		own: string | undefined,
		toggledEmoji: string,
	): Promise<ReactionNote> {
		let excerpt = "";
		try {
			excerpt = (await this.#resolveEntryText(sessionId, entryId)).replace(/\s+/g, " ").trim().slice(0, 160);
		} catch (error) {
			logger.debug("reaction note: excerpt resolution failed", {
				sessionId,
				entryId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		const note: ReactionNote = {
			id: `reaction-note-${crypto.randomUUID()}`,
			sessionId,
			entryId,
			emoji: own ?? toggledEmoji,
			removed: own === undefined,
			excerpt,
			content: reactionNoteContent(own, excerpt),
			at: Date.now(),
		};
		try {
			this.#reactionNotes.append(note);
		} catch (error) {
			logger.error("reaction note: failed to persist pending note", {
				sessionId,
				entryId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		const live = this.get(sessionId);
		if (!live) return note;
		try {
			if (this.#deliverReactionNoteToLive(live, note)) {
				this.#reactionNotes.remove(sessionId, note.id);
			}
		} catch (error) {
			logger.warn("reaction note: live delivery failed; queued for retry", {
				sessionId,
				entryId,
				noteId: note.id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		return note;
	}

	/**
	 * 👍 wake (W581, rakazo/OMB caliber): after the quiet note lands, a newly
	 * added 👍 on the newest assistant message of a live, idle, card-free
	 * session with no reaction wake in the last 30s starts one hidden
	 * affirmative follow-up turn. Every other case (busy, cooling, old
	 * target, withdrawal, closed session) stays quiet-note-only; a closed
	 * session is never activated for a 👍. Wake failures are swallowed —
	 * the note is already recorded and the toggle RPC must not fail.
	 */
	#maybeWakeTurnForThumbUp(sessionId: string, entryId: string, note: ReactionNote): void {
		const live = this.get(sessionId);
		if (!live) return;
		if (isLiveSessionBusy(live)) return;
		if (live.approvals && this.#hasPendingUserCard(live)) return;
		const entries = live.agentSession.sessionManager.getEntries();
		const latestAssistant = [...entries]
			.reverse()
			.find(entry => entry.type === "message" && entry.message.role === "assistant");
		if (latestAssistant?.type !== "message") return;
		let matchesTarget = latestAssistant.id === entryId;
		if (!matchesTarget) {
			try {
				matchesTarget = messageKey(latestAssistant.message as Parameters<typeof messageKey>[0]) === entryId;
			} catch {
				matchesTarget = false;
			}
		}
		if (!matchesTarget) return;
		const now = Date.now();
		const lastWakeAt = this.#lastReactionWakeAt.get(sessionId);
		if (lastWakeAt !== undefined && now - lastWakeAt < REACTION_THUMB_WAKE_COOLDOWN_MS) return;
		// Claim the cooldown before starting so rapid re-toggles cannot
		// double-wake while the turn is still being admitted.
		this.#lastReactionWakeAt.set(sessionId, now);
		const quote = note.excerpt ? ` “${note.excerpt}”` : "";
		const content =
			`(The user tapped 👍 on your message${quote}. If that message asked a question or ` +
			`proposed doing something, treat 👍 as yes — go ahead and continue. If it only told ` +
			`the user something, briefly confirm it and do not start new work.)`;
		void live.agentSession
			.sendCustomMessage(
				{
					customType: "bot-reaction-wake",
					content,
					display: false,
					details: { entryId, emoji: "👍", excerpt: note.excerpt, noteId: note.id },
				},
				{ triggerTurn: true },
			)
			.catch((error: unknown) => {
				logger.warn("reaction wake: failed to start follow-up turn; quiet note kept", {
					sessionId,
					entryId,
					noteId: note.id,
					error: error instanceof Error ? error.message : String(error),
				});
			});
	}

	/**
	 * The person's own reaction toggle (session.reactionToggle RPC): writes
	 * the sidecar store and, when the pick changed, either settles a pending
	 * ask/handoff (👍/👎 answer semantics, W374) or records a quiet
	 * `(The user reacted …)` note in a durable outbox. A live session gets
	 * the note immediately as context; an idle-closed session replays the
	 * outbox on activation / before its next live request. Aggregation is
	 * inherent: many toggles, zero turns — with one exception (W581): a
	 * newly added 👍 on the newest assistant message of an idle, card-free
	 * live session with no reaction wake in the last 30s also wakes one
	 * hidden affirmative follow-up turn after the quiet note lands.
	 * Busy/cooling/old-target/withdrawal/closed cases stay quiet-only.
	 */
	async toggleUserReaction(input: {
		sessionId: string;
		entryId: string;
		emoji: unknown;
	}): Promise<{ reactions: ReactionEntry[] }> {
		const emoji = normalizeReaction(input.emoji);
		if (!emoji) throw new Error(`unsupported reaction emoji: ${String(input.emoji)}`);
		const key = reactionKey(input.sessionId, input.entryId);
		const { entries, changed } = this.#reactions.toggleUser(key, emoji);
		if (changed) {
			this.#onReactionsChanged?.(input.sessionId, input.entryId, entries);
			const own = entries.find(entry => entry.by === "user")?.emoji;
			// Answer settlement (W374): a 👍/👎 newly left on the newest
			// assistant message settles a pending ask (or, for 👍, a parked
			// computer handoff) like a card answer — the ask result itself
			// is the bot's feedback, so no quiet note follows a settle.
			const settled =
				(emoji === "👍" || emoji === "👎") && own === emoji
					? this.#settlePendingByReaction(input.sessionId, input.entryId, emoji)
					: false;
			if (!settled) {
				const note = await this.#recordReactionNote(input.sessionId, input.entryId, own, emoji);
				if (emoji === "👍" && own === "👍") {
					this.#maybeWakeTurnForThumbUp(input.sessionId, input.entryId, note);
				}
			}
		}
		return { reactions: entries };
	}

	/**
	 * Settle a pending ask (or computer handoff) from a 👍/👎 reaction
	 * (W374, rakazo/OMB caliber). Eligibility mirrors rakazo: the reacted
	 * message must be the newest assistant entry, exactly one ask may be
	 * pending (a bare reaction cannot disambiguate two), and a settled
	 * ask is final — resolveAsk returning false (already answered) falls
	 * through to the quiet note, never a second settlement.
	 *
	 * Mapping (OMB cardReply shape on MusePi's ask card):
	 * - select: the option whose label reads yes/no (exactly one match).
	 * - input: "Yes"/"No" text (rakazo's plain-text answer).
	 * - dialog: single non-multi question only — matched option, else
	 *   custom input "Yes"/"No"; multi-question/multi-select never settle.
	 * - computer handoff (PendingComputerHandoff, rakazo waiting_takeover
	 *   analog): 👍 alone resolves "done"; 👎 never settles a handoff.
	 */
	#settlePendingByReaction(sessionId: string, entryId: string, emoji: "👍" | "👎"): boolean {
		const live = this.get(sessionId);
		const approvals = live?.approvals;
		if (!live || !approvals) return false;
		const entries = live.agentSession.sessionManager.getEntries();
		const latestAssistant = [...entries]
			.reverse()
			.find(entry => entry.type === "message" && entry.message.role === "assistant");
		if (latestAssistant?.type !== "message") return false;
		// The transcript (and therefore session.reactionToggle) addresses a
		// message by its view key (`messageKey`: "assistant:<timestamp>"),
		// while an SDK entry carries its own hex id. Accept either so a real
		// GUI 👍/👎 settles just like the SDK-id fixtures do.
		const matchesTarget =
			latestAssistant.id === entryId ||
			messageKey(latestAssistant.message as Parameters<typeof messageKey>[0]) === entryId;
		if (!matchesTarget) return false;
		const yes = emoji === "👍";
		const YES_RE =
			/(^|\W)(yes|y|ok|okay|confirm|confirmed|approve|approved|allow|proceed|go ahead|同意|确认|是的|是|好|可以)(\W|$)/i;
		const NO_RE =
			/(^|\W)(no|n|cancel|cancelled|canceled|deny|denied|reject|rejected|stop|abort|拒绝|取消|否|不要|不)(\W|$)/i;
		const matchLabel = (labels: readonly string[]): string | undefined => {
			const hits = labels.filter(label => (yes ? YES_RE : NO_RE).test(label.trim()));
			return hits.length === 1 ? hits[0] : undefined;
		};

		const asks = [...approvals.pendingAsks.values()];
		if (asks.length === 1) {
			const ask = asks[0];
			if (ask.mode === "select" && ask.options) {
				const label = matchLabel(ask.options);
				if (label !== undefined) return approvals.resolveAsk(ask.requestId, label);
			} else if (ask.mode === "input") {
				return approvals.resolveAsk(ask.requestId, yes ? "Yes" : "No");
			} else if (ask.mode === "dialog") {
				const questions = ask.questions ?? [];
				if (questions.length === 1 && questions[0].multi !== true) {
					const q = questions[0];
					const label = matchLabel(q.options.map(option => option.label));
					return approvals.resolveAsk(ask.requestId, {
						kind: "submit",
						results: [
							{
								id: q.id,
								question: q.question,
								options: q.options.map(option => option.label),
								multi: false,
								selectedOptions: label !== undefined ? [label] : [],
								...(label === undefined ? { customInput: yes ? "Yes" : "No" } : {}),
							},
						],
					});
				}
			}
			return false;
		}
		if (asks.length > 1) return false;

		if (yes) {
			const handoffs = [...approvals.pendingComputerHandoffs.values()];
			if (handoffs.length === 1) {
				return approvals.resolveComputerHandoff(handoffs[0].requestId, "done");
			}
		}
		return false;
	}

	/**
	 * The bot's own quiet reaction (model `react` tool, W372 — OMB
	 * internal-reactions caliber): never starts a turn, never answers a
	 * card. Target resolution is explicit: a given messageId must exist in
	 * this session, absent means the newest user message.
	 */
	async reactAsBot(
		botId: string,
		input: { messageId?: string; emoji: unknown; on: boolean },
	): Promise<{ ok: true; entryId: string; changed: boolean; ownEmoji?: string } | { ok: false; error: string }> {
		const emoji = normalizeReaction(input.emoji);
		if (!emoji) return { ok: false, error: `unsupported reaction emoji: ${String(input.emoji)}` };
		const sessionId = this.findBotSession(botId);
		if (!sessionId) return { ok: false, error: "this bot has no live session to react in" };
		const live = this.get(sessionId) ?? (await this.activate(sessionId).catch(() => null));
		if (!live) return { ok: false, error: "this bot has no live session to react in" };
		const entries = live.agentSession.sessionManager.getEntries().filter(entry => entry.type === "message");
		const entryViewKey = (entry: (typeof entries)[number]): string => {
			const msg = entry.message as { role?: unknown; timestamp?: unknown };
			if (typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp)) {
				try {
					return messageKey(entry.message as Parameters<typeof messageKey>[0]);
				} catch {
					// fall back to SDK entry id
				}
			}
			return entry.id;
		};
		const target = input.messageId
			? entries.find(entry => entry.id === input.messageId || entryViewKey(entry) === input.messageId)
			: [...entries].reverse().find(entry => entry.type === "message" && entry.message.role === "user");
		if (!target) {
			return {
				ok: false,
				error: input.messageId
					? `no message "${input.messageId}" in this session`
					: "no user message to react to yet",
			};
		}
		const botName = botNameForListing(botId, this.agentDir()) ?? botId;
		const resolvedEntryId = entryViewKey(target);
		const key = reactionKey(sessionId, resolvedEntryId);
		const { entries: after, changed } = this.#reactions.set(
			key,
			{ by: botId, name: botName },
			input.on ? emoji : null,
		);
		if (changed) {
			this.#onReactionsChanged?.(sessionId, resolvedEntryId, after);
		}
		const ownEmoji = after.find(entry => entry.by === botId)?.emoji;
		return { ok: true, entryId: resolvedEntryId, changed, ...(ownEmoji ? { ownEmoji } : {}) };
	}

	/** The newest assistant prose a settled turn left after `baseline` (the
	 *  store seq before the turn was sent). Shared by message_bot ask, room
	 *  member turns and delegated work: `sendUserMessage` resolves when the
	 *  turn settles, so the session transcript itself is the answer record. */
	#lastAssistantReplyAfter(sessionId: string, baseline: number): string {
		const messages = this.#store.messagesFor(sessionId, 50, true);
		let reply = "";
		for (const entry of messages) {
			const message = entry as unknown as { seq?: number; role?: string; content?: unknown };
			if (typeof message.seq !== "number" || message.seq <= baseline) continue;
			if (message.role !== "assistant") continue;
			const flat = typeof message.content === "string" ? message.content : "";
			if (flat.trim()) reply = flat.trim();
		}
		return reply;
	}

	/** A user-facing card is open in this live session: an approval, ask,
	 *  secret/login request, connector/mail/computer/browser/one-time-code card,
	 *  or MCP auth card. A returned work result queues behind it instead of
	 *  starting a turn that would compete with the person's answer. */
	#hasPendingUserCard(live: LiveSession): boolean {
		const approvals = live.approvals;
		return (
			(approvals.pending?.size ?? 0) > 0 ||
			(approvals.pendingAsks?.size ?? 0) > 0 ||
			(approvals.pendingSecrets?.size ?? 0) > 0 ||
			(approvals.pendingProxyApprovals?.size ?? 0) > 0 ||
			(approvals.pendingConnectors?.size ?? 0) > 0 ||
			(approvals.pendingMailSends?.size ?? 0) > 0 ||
			(approvals.pendingComputerHandoffs?.size ?? 0) > 0 ||
			(approvals.pendingMailConnects?.size ?? 0) > 0 ||
			(approvals.pendingOneTimeCodes?.size ?? 0) > 0 ||
			(approvals.pendingBrowserHandoffs?.size ?? 0) > 0 ||
			(live.pendingMcpAuth?.size ?? 0) > 0
		);
	}

	#recordWorkResultDeliveryError(workId: string, message: string, dir: string): void {
		try {
			updateBotWork(workId, { resultDeliveryError: message }, dir);
		} catch (error) {
			logger.warn("bot work result: could not record delivery error", {
				workId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		this.#notifyBotsActivity();
	}

	/**
	 * Return one settled delegation's result to the delegator's own session as
	 * a fresh turn input, exactly once. Cancelled/deleted/archived delegators
	 * are skipped and recorded; the claim in the work record is atomic so a
	 * duplicate settle never enqueues a second turn. A busy or card-waiting
	 * delegator receives a follow-up queue entry, never a steer.
	 */
	async #deliverBotWorkResult(workId: string): Promise<void> {
		const dir = this.agentDir();
		const initial = readBotWork(workId, dir);
		if (!initial || (initial.status !== "done" && initial.status !== "failed" && initial.status !== "abandoned")) {
			return;
		}
		if (initial.resultDeliveredAt !== undefined) return;
		const senderBot = readBot(initial.fromBotId, dir);
		if (!senderBot) {
			this.#recordWorkResultDeliveryError(workId, "delegator bot was deleted", dir);
			return;
		}
		const senderSessionId = this.findBotSession(initial.fromBotId);
		if (!senderSessionId) {
			this.#recordWorkResultDeliveryError(workId, "delegator session no longer exists", dir);
			return;
		}
		if (
			senderBot.parts?.includes(senderSessionId) ||
			(senderBot.currentSessionId !== undefined && senderBot.currentSessionId !== senderSessionId) ||
			(initial.fromSessionId !== undefined && initial.fromSessionId !== senderSessionId)
		) {
			this.#recordWorkResultDeliveryError(workId, "delegator session was archived or replaced", dir);
			return;
		}
		const claim = claimBotWorkResultDelivery(workId, dir);
		if (!claim.claimed || !claim.work) return;
		const work = claim.work;
		const receiverName = botNameForListing(work.toBotId, dir) ?? work.toBotId;
		let live: LiveSession | null;
		try {
			live = this.get(senderSessionId) ?? (await this.activate(senderSessionId));
		} catch (error) {
			this.#recordWorkResultDeliveryError(
				workId,
				`delegator session could not be activated: ${error instanceof Error ? error.message : String(error)}`,
				dir,
			);
			return;
		}
		if (!live) {
			this.#recordWorkResultDeliveryError(workId, "delegator session could not be activated", dir);
			return;
		}
		const text = formatWorkResultMessage(work, { toName: receiverName });
		const lane = workResultDeliveryLane({
			streaming: live.agentSession.isStreaming === true,
			awaitingUserCard: this.#hasPendingUserCard(live),
		});
		const displayContext = {
			kind: "bot-message" as const,
			fromBotId: work.toBotId,
			fromName: receiverName,
			context: `work ${work.id}`,
		};
		try {
			if (lane === "followUp") {
				await live.agentSession.sendUserMessage(text, { deliverAs: "followUp", displayContext });
			} else {
				await live.agentSession.sendUserMessage(text, { displayContext });
			}
		} catch (error) {
			this.#recordWorkResultDeliveryError(
				workId,
				`could not deliver result to the delegator: ${error instanceof Error ? error.message : String(error)}`,
				dir,
			);
			logger.warn("bot work result: delivery failed", {
				workId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** Run one delegated work in the receiver's own session and record the
	 *  outcome. The turn settles before this resolves (`sendUserMessage`
	 *  awaits it), so the reply is read back from the receiver's transcript
	 *  like `message_bot` ask. A work cancelled mid-turn stays cancelled:
	 *  `updateBotWork` refuses to move it out of `cancelled`. Every terminal
	 *  outcome (done, failed, empty reply, abandoned) is auto-returned once to
	 *  the delegator's own session. */
	async runBotWork(workId: string, opts?: { resumed?: boolean; when?: "queue" }): Promise<void> {
		const dir = this.agentDir();
		const work = readBotWork(workId, dir);
		if (work?.status !== "running") return;
		let settled: BotWork | null = null;
		try {
			const { sessionId } = await this.createSession({ botId: work.toBotId });
			const live = this.get(sessionId) ?? (await this.activate(sessionId));
			if (!live) throw new Error(`bot ${work.toBotId} has no session to work in`);
			const senderName = botNameForListing(work.fromBotId, dir) ?? work.fromBotId;
			const before = this.#store.messagesFor(sessionId, 1, true).at(-1) as { seq?: number } | undefined;
			const baseline = typeof before?.seq === "number" ? before.seq : -1;
			const body = [
				opts?.resumed ? `[Resume ${work.id} from ${senderName}]` : `[Delegate ${work.id} from ${senderName}]`,
				...(work.context ? [work.context] : []),
				...(opts?.resumed && work.question
					? [`此前你问过：${work.question}`, `对方答：${work.questionAnswer ?? "（无）"}`]
					: []),
				work.task,
				`（被卡住时可用 ask_delegator 工具向 ${senderName} 提一个阻塞问题，workId="${work.id}"；确实做不了时用 abandon_work 放弃并说明，不要硬交一份假成果。）`,
			].join(String.fromCharCode(10));
			let reply = "";
			const priorOrigin = live.approvalOrigin;
			live.approvalOrigin = "delegation";
			try {
				if (opts?.when === "queue") {
					// Queue lane (W340): the work becomes the receiver's own next
					// turn; completion readback waits for that turn like ask.
					await live.agentSession.sendUserMessage(body, { deliverAs: "followUp" });
					reply = ((await this.#waitForQueuedReply(sessionId, baseline, { message: work.task })) ?? "").trim();
				} else {
					await live.agentSession.sendUserMessage(body);
					reply = this.#lastAssistantReplyAfter(sessionId, baseline).trim();
				}
			} finally {
				live.approvalOrigin = priorOrigin;
			}
			settled = reply
				? updateBotWork(work.id, { status: "done", reply }, dir)
				: updateBotWork(
						work.id,
						{ status: "failed", error: "The receiver finished without a reply or timed out." },
						dir,
					);
		} catch (error) {
			settled = updateBotWork(
				work.id,
				{ status: "failed", error: error instanceof Error ? error.message : String(error) },
				dir,
			);
		}
		void mirrorBotWorkToSharedBoard(dir, settled);
		this.#notifyBotsActivity();
		if (settled && settled.status !== "running") {
			await this.#deliverBotWorkResult(settled.id);
		}
	}

	/** Cancel one running delegation: mark it first (so a finishing turn
	 *  cannot overwrite the outcome), then abort the receiver's live turn. */
	async cancelBotWork(input: {
		workId: string;
		fromBotId: string;
	}): Promise<{ workId: string; status: string } | { error: string }> {
		const dir = this.agentDir();
		const work = readBotWork(input.workId, dir);
		if (!work) return { error: `no delegation "${input.workId}" exists` };
		if (work.fromBotId !== input.fromBotId) {
			return { error: `delegation "${input.workId}" was not handed out by this bot` };
		}
		if (work.status !== "running") return { workId: work.id, status: work.status };
		const cancelled = updateBotWork(work.id, { status: "cancelled" }, dir);
		void mirrorBotWorkToSharedBoard(dir, cancelled);
		this.#notifyBotsActivity();
		this.#releaseWorkWaiter(work.id);
		try {
			const sessionId = this.findBotSession(work.toBotId);
			const live = sessionId ? (this.get(sessionId) ?? (await this.activate(sessionId).catch(() => null))) : null;
			await live?.agentSession.abort();
		} catch {
			// The record already says cancelled; an abort that misses a
			// just-finished turn changes nothing observable.
		}
		return { workId: work.id, status: "cancelled" };
	}

	/** Release a receiver blocked in `ask_delegator` (answer channel closed
	 *  with an empty answer: cancel/abandon/stop end the wait as "no answer"). */
	#releaseWorkWaiter(workId: string): void {
		const resolve = this.#workQuestionWaiters.get(workId);
		if (!resolve) return;
		this.#workQuestionWaiters.delete(workId);
		resolve("");
	}

	/** A receiver's blocking question back to the delegator, recorded on the
	 *  work. Two answer channels race to the same waiter, first wins: the
	 *  delegator's `answer_work` call (clean, recorded verbatim) and its
	 *  plain chat reply on the ask turn (the original path). The question is
	 *  recorded BEFORE the wake, so `answer_work` can validate against it and
	 *  a delegator that dies mid-thought still leaves the question on record. */
	async askDelegatorOnWork(input: {
		workId: string;
		fromBotId: string;
		question: string;
	}): Promise<{ reply: string } | { error: string }> {
		const dir = this.agentDir();
		const work = readBotWork(input.workId, dir);
		if (!work) return { error: `no delegation "${input.workId}" exists` };
		if (work.toBotId !== input.fromBotId) {
			return { error: `delegation "${input.workId}" was not handed to this bot` };
		}
		if (work.status !== "running") {
			return { error: `delegation "${input.workId}" is ${work.status} and can no longer be asked about` };
		}
		const asked = updateBotWork(work.id, { question: input.question }, dir);
		void mirrorBotWorkToSharedBoard(dir, asked, { author: input.fromBotId, kind: "blocker", body: input.question });
		const toolAnswer = new Promise<string>(resolve => {
			this.#workQuestionWaiters.set(work.id, resolve);
		});
		const chatAnswer = this.sendBotMessage({
			fromBotId: input.fromBotId,
			botId: work.fromBotId,
			mode: "ask",
			message: `${input.question}\n（回答请优先用 answer_work 工具：workId="${work.id}"，answer 填你的答复，答案会干净地记在委派记录上；只在对话里回复我也能收到。）`,
			context: `re ${work.id}`,
		})
			.then(sent => sent.reply ?? "")
			.catch(() => "");
		const reply = await Promise.race([toolAnswer, chatAnswer]);
		// Whichever channel lost keeps running (a delegator turn settling);
		// drop our waiter so a late answer_work cannot resolve into the void.
		if (this.#workQuestionWaiters.get(work.id)) this.#workQuestionWaiters.delete(work.id);
		const answered = updateBotWork(work.id, { questionAnswer: reply }, dir);
		void mirrorBotWorkToSharedBoard(
			dir,
			answered,
			reply ? { author: work.fromBotId, kind: "decision", body: reply } : undefined,
		);
		if (!reply) return { error: "the delegator did not answer" };
		return { reply };
	}

	/** The delegator answers a pending receiver question (`answer_work`). */
	answerDelegatorQuestion(input: {
		workId: string;
		fromBotId: string;
		answer: string;
	}): { workId: string; status: string } | { error: string } {
		const dir = this.agentDir();
		const work = readBotWork(input.workId, dir);
		if (!work) return { error: `no delegation "${input.workId}" exists` };
		if (work.fromBotId !== input.fromBotId) {
			return { error: `delegation "${input.workId}" was not handed out by this bot` };
		}
		if (work.status !== "running") {
			return { error: `delegation "${input.workId}" is ${work.status} and can no longer be answered` };
		}
		if (!work.question) {
			return { error: `delegation "${input.workId}" has no pending question to answer` };
		}
		if (work.questionAnswer) {
			return { error: `the question on delegation "${input.workId}" was already answered` };
		}
		const answered = updateBotWork(work.id, { questionAnswer: input.answer }, dir);
		void mirrorBotWorkToSharedBoard(dir, answered, { author: input.fromBotId, kind: "decision", body: input.answer });
		const resolve = this.#workQuestionWaiters.get(work.id);
		if (resolve) {
			this.#workQuestionWaiters.delete(work.id);
			resolve(input.answer);
		}
		return { workId: work.id, status: work.status };
	}

	/** The receiver gives up a delegation: mark first (a settling turn must
	 *  not overwrite), then abort its live turn — same shape as cancel, other
	 *  side. The main bot may abandon on a receiver's behalf. */
	async abandonBotWork(input: {
		workId: string;
		fromBotId: string;
	}): Promise<{ workId: string; status: string } | { error: string }> {
		const dir = this.agentDir();
		const work = readBotWork(input.workId, dir);
		if (!work) return { error: `no delegation "${input.workId}" exists` };
		const isReceiver = work.toBotId === input.fromBotId;
		const isMain = readBot(input.fromBotId, dir)?.main === true;
		if (!isReceiver && !isMain) {
			return { error: `delegation "${input.workId}" was not handed to this bot` };
		}
		if (work.status !== "running") return { workId: work.id, status: work.status };
		const abandoned = updateBotWork(work.id, { status: "abandoned" }, dir);
		void mirrorBotWorkToSharedBoard(dir, abandoned);
		this.#notifyBotsActivity();
		this.#releaseWorkWaiter(work.id);
		try {
			const sessionId = this.findBotSession(work.toBotId);
			const live = sessionId ? (this.get(sessionId) ?? (await this.activate(sessionId).catch(() => null))) : null;
			await live?.agentSession.abort();
		} catch {
			// The record already says abandoned; a missed abort changes nothing.
		}
		await this.#deliverBotWorkResult(work.id);
		return { workId: work.id, status: "abandoned" };
	}

	/** Resume an abandoned/failed delegation: transition first, then re-wake
	 *  the receiver with the original task (runBotWork's resumed body). */
	resumeBotWork(input: { workId: string; fromBotId: string }): { workId: string; status: string } | { error: string } {
		const dir = this.agentDir();
		const work = readBotWork(input.workId, dir);
		if (!work) return { error: `no delegation "${input.workId}" exists` };
		const isDelegator = work.fromBotId === input.fromBotId;
		const isMain = readBot(input.fromBotId, dir)?.main === true;
		if (!isDelegator && !isMain) {
			return { error: `delegation "${input.workId}" was not handed out by this bot` };
		}
		if (work.status !== "abandoned" && work.status !== "failed") {
			return { error: `delegation "${input.workId}" is ${work.status}; only abandoned or failed work can resume` };
		}
		const resumed = resumeBotWorkRecord(work.id, dir);
		if (!resumed) return { error: `no delegation "${input.workId}" exists` };
		void mirrorBotWorkToSharedBoard(dir, resumed);
		this.#notifyBotsActivity();
		void this.runBotWork(work.id, { resumed: true }).catch(() => {
			// runBotWork records its own failure; this only guards the kick.
		});
		return { workId: work.id, status: resumed.status };
	}

	/** Stop a bot now (main bot): cancel the works it is RECEIVING (each
	 *  aborts its own turn), abort any remaining running turn, and leave a
	 *  silent note with the reason so its next run knows why it stopped.
	 *  Refuses when nothing is running — stopping an idle bot is a no-op
	 *  dressed as an action. */
	async stopBotNow(input: {
		botId: string;
		fromBotId: string;
		reason?: string;
	}): Promise<{ botId: string; name: string; stoppedWorks: number } | { error: string }> {
		const dir = this.agentDir();
		const target = readBot(input.botId, dir);
		if (!target) return { error: `no bot "${input.botId}" exists` };
		const senderName = botNameForListing(input.fromBotId, dir) ?? input.fromBotId;
		const sessionId = this.findBotSession(input.botId);
		const live = sessionId ? (this.get(sessionId) ?? (await this.activate(sessionId).catch(() => null))) : null;
		const streaming = live?.agentSession?.isStreaming === true;
		const runningWorks = listBotWorks({ toBotId: input.botId }, dir).filter(work => work.status === "running");
		if (!streaming && runningWorks.length === 0) {
			return {
				error: `${target.name} is not running right now, so there is nothing to stop; delegate work with delegate_bot instead`,
			};
		}
		for (const work of runningWorks) {
			await this.cancelBotWork({ workId: work.id, fromBotId: work.fromBotId }).catch(() => undefined);
		}
		if (live?.agentSession?.isStreaming === true) {
			await live.agentSession.abort().catch(() => undefined);
		}
		const why = input.reason?.trim() || `Stopped by ${senderName}; previous turn was ended on purpose.`;
		if (live) {
			await live.agentSession
				.sendCustomMessage(
					{
						customType: "bot-note",
						content: `[${senderName} · stopped]\n${why}`,
						display: true,
						details: { fromBotId: input.fromBotId, name: senderName, role: "stopped" },
					},
					{ triggerTurn: false },
				)
				.catch(() => undefined);
		}
		return { botId: target.id, name: target.name, stoppedWorks: runningWorks.length };
	}

	/** Person-initiated delegation actions for the GUI works surface: each
	 *  forwards to the bot-facing method with the work's own party as actor,
	 *  so the same gates and records apply whoever pressed the button. */
	async cancelWorkById(workId: string): Promise<{ workId: string; status: string } | { error: string }> {
		const work = readBotWork(workId, this.agentDir());
		if (!work) return { error: `no delegation "${workId}" exists` };
		return this.cancelBotWork({ workId, fromBotId: work.fromBotId });
	}

	async resumeWorkById(workId: string): Promise<{ workId: string; status: string } | { error: string }> {
		const work = readBotWork(workId, this.agentDir());
		if (!work) return { error: `no delegation "${workId}" exists` };
		return this.resumeBotWork({ workId, fromBotId: work.fromBotId });
	}

	async abandonWorkById(workId: string): Promise<{ workId: string; status: string } | { error: string }> {
		const work = readBotWork(workId, this.agentDir());
		if (!work) return { error: `no delegation "${workId}" exists` };
		return this.abandonBotWork({ workId, fromBotId: work.toBotId });
	}

	/** Send the person a nudge into a working receiver's turn (tell: wakes/
	 *  steers without waiting for a reply the person does not need here). */
	async nudgeWorkById(workId: string, text: string): Promise<{ ok: true } | { error: string }> {
		const work = readBotWork(workId, this.agentDir());
		if (!work) return { error: `no delegation "${workId}" exists` };
		try {
			await this.sendBotMessage({
				fromBotId: work.fromBotId,
				botId: work.toBotId,
				mode: "tell",
				message: text,
				context: `re ${work.id}`,
			});
			return { ok: true };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}

	#dynamicPluginTools(): CustomTool[] {
		return createExtensionRuntimeTools(ctx => {
			const id = ctx.sessionManager.getSessionId();
			if (!id) return null;
			return this.get(id)?.agentSession ?? null;
		});
	}

	async createSession(params: {
		cwd?: string;
		title?: string;
		forkOf?: string;
		autoTitle?: boolean;
		modelPattern?: string;
		thinkingLevel?: ConfiguredThinkingLevel;
		memoryMode?: SessionMemoryMode;
		/** 会话预设 id:创建时应用(白名单/提示词/settings)。 */
		agentPreset?: string;
		/** M3.2 创作面 project metadata(§4 契约):daemon 会话头为权威
		 *  (persistHeaderPatch 落 view-store 快照头),并镜像写
		 *  `<cwd>/.musepi/project.json`。超 16KiB / 缺 version 在此拒绝。 */
		projectMetadata?: Record<string, unknown>;
		/** bot 车道：带 id 时一个 bot 只有一条连续对话，重复创建返回既有会话。 */
		botId?: string;
		/** 群聊：带 id 时一个房间只有一条共享时间线，重复创建返回既有会话。 */
		groupId?: string;
		/** The RPC's extra roots, applied by the daemon after creation. Declared
		 *  here so the bot lane can refuse them instead of discarding them. */
		additionalDirectories?: unknown;
		/** Optional workbench runtime binding (`"native"` or `"local:<engineId>[/<modelId>]"`). */
		engine?: string;
		/** Explicit orchestrator / prewalk handoff override for this new session. */
		prewalk?: boolean;
	}): Promise<{ sessionId: string }> {
		if (params.botId !== undefined && params.groupId !== undefined) {
			throw new Error("A session belongs to one lane: pass botId or groupId, not both");
		}
		if (params.groupId !== undefined) return this.#createGroupSession(params, params.groupId);
		// A plain session has no identity to dedupe against.
		if (!params.botId) return this.#createSessionNow(params, null);
		if (params.engine !== undefined) {
			throw new Error(`Bot ${params.botId} owns its runtime binding; set engine via bot.upsert`);
		}
		// The bot identity owns its session: resolve it before anything is
		// created so an unknown id fails without minting one, and so a second
		// create returns the first.
		const bot = readBot(params.botId, this.agentDir());
		if (!bot) throw new Error(`Unknown bot: ${params.botId}`);
		// The workspace and preset belong to the identity: a caller-supplied cwd
		// could put the bot in its own identity directory, a caller-supplied root
		// would add a directory to that workspace, and a differing preset would
		// otherwise be discarded without a word.
		if (params.cwd !== undefined) {
			throw new Error(`Bot ${bot.id} works in its own workspace; do not pass cwd`);
		}
		if (params.additionalDirectories !== undefined) {
			throw new Error(`Bot ${bot.id} owns its workspace; do not pass additionalDirectories`);
		}
		const botPreset = bot.preset?.trim();
		if (botPreset && params.agentPreset && botPreset !== params.agentPreset) {
			throw new Error(`Bot ${bot.id} uses preset "${botPreset}", not "${params.agentPreset}"`);
		}
		const existing = this.findBotSession(bot.id);
		if (existing) {
			this.#adoptCurrentPart("bot", bot.id, existing);
			// Reuse must not resurrect the create-time model pin: the identity
			// may have been re-pointed since (panel switch, tool write, daemon
			// restart), and reopening the chat is where that becomes visible.
			await this.refreshBotSessionModel(bot.id);
			return { sessionId: existing };
		}
		// The discoverable row lands only after adopt, the store upsert, and the
		// header patch, so two concurrent creates would both miss the lookup
		// above and mint two sessions. Share the in-flight promise — the same
		// shape as #activating dedupes reactivations.
		const inFlight = this.#botCreates.get(bot.id);
		if (inFlight) return inFlight;
		const pending = this.#createSessionNow(params, bot).finally(() => this.#botCreates.delete(bot.id));
		this.#botCreates.set(bot.id, pending);
		void pending.then(({ sessionId }) => this.#adoptCurrentPart("bot", bot.id, sessionId)).catch(() => {});
		return pending;
	}

	/**
	 * 一个房间只有一条共享时间线。
	 *
	 * 与 bot 会话同一条纪律：先解析身份再建任何东西（未知房间不留下半成品），
	 * 拿到既有会话就返回它，并发创建共享同一个 in-flight promise。区别在于房间
	 * 没有预设、模型或人格可继承——那些属于成员，而成员各自在自己的会话里跑。
	 */
	async #createGroupSession(
		params: Parameters<DaemonSessionHost["createSession"]>[0],
		groupId: string,
	): Promise<{ sessionId: string }> {
		const group = readGroup(groupId, this.agentDir());
		if (!group) throw new Error(`Unknown group: ${groupId}`);
		// The room owns its folder and its timeline; a caller-supplied cwd would
		// put the shared transcript somewhere the room does not control.
		if (params.cwd !== undefined) {
			throw new Error(`Room ${group.id} works in its own folder; do not pass cwd`);
		}
		if (params.additionalDirectories !== undefined) {
			throw new Error(`Room ${group.id} owns its folder; do not pass additionalDirectories`);
		}
		const existing = this.findGroupSession(group.id);
		if (existing) {
			this.#adoptCurrentPart("group", group.id, existing);
			return { sessionId: existing };
		}
		const inFlight = this.#groupCreates.get(group.id);
		if (inFlight) return inFlight;
		const pending = this.#createSessionNow(params, null, group).finally(() => this.#groupCreates.delete(group.id));
		this.#groupCreates.set(group.id, pending);
		void pending.then(({ sessionId }) => this.#adoptCurrentPart("group", group.id, sessionId)).catch(() => {});
		return pending;
	}

	async #createSessionNow(
		params: Parameters<DaemonSessionHost["createSession"]>[0],
		bot: BotIdentity | null,
		group: GroupIdentity | null = null,
	): Promise<{ sessionId: string }> {
		// Reject invalid creation metadata BEFORE the (seconds-long) session
		// bootstrap: the RPC must fail fast with the semantic message, not
		// burn a full agent spin-up and then unwind.
		const projectMetadata =
			params.projectMetadata === undefined ? null : validateProjectMetadata(params.projectMetadata);
		let cwd: string;
		if (bot) {
			const workspace = resolveBotWorkspace(bot, this.agentDir());
			if ("error" in workspace) throw new Error(workspace.error);
			// resolveBotWorkspace only resolves the default path; creating it is
			// the create path's job (an explicit workspace must already exist).
			if (!bot.workspace?.trim()) fs.mkdirSync(workspace.path, { recursive: true });
			cwd = workspace.path;
		} else if (group) {
			// A room works where its own workspace says, or in a folder derived
			// from its id — never in the member bots' folders, which would put the
			// shared transcript inside one member's identity.
			const workspace = group.workspace?.trim();
			cwd = workspace ? path.resolve(workspace) : groupWorkspaceDir(group.id, this.agentDir());
			if (!workspace) fs.mkdirSync(cwd, { recursive: true });
		} else {
			cwd = path.resolve(params.cwd ?? this.#options.cwd ?? process.cwd());
		}
		// An empty bot preset is "no preset", so it must not shadow the caller's.
		const agentPreset = bot ? bot.preset?.trim() || params.agentPreset : params.agentPreset;
		// The bot's own model overrides the caller's. A bot is an identity with a
		// fixed model — that is what makes two bots comparable — so the identity
		// wins over a pattern the caller happened to pass. It rides the header too
		// (see the persist below), so a re-activated session keeps that model
		// instead of falling back to the app default.
		const modelPattern = bot ? bot.model?.trim() || params.modelPattern : params.modelPattern;
		// Validate explicit engine input fail-fast before session discovery.
		const explicitCreateEngine =
			!bot && !group && params.engine !== undefined
				? normalizeSessionEngineInput({ engine: params.engine })
				: undefined;
		let boundRoute = bot ? bot.engine?.trim() || undefined : undefined;
		let boundEngineId = boundRoute ? localEngineIdOf(boundRoute) : undefined;
		let boundLocalModel = undefined as ReturnType<typeof localAgentModel> | undefined;
		// Resolved after discovery below: both `runtime.defaultEngine` and
		// custom/profile entries live in the settings object discovery loads
		// from the agent dir (before `this.#settings` is populated).
		/**
		 * What this session's memory belongs to.
		 *
		 * A bot's memory is the bot's and a room's is the room's — derived from
		 * `cwd` instead, a bot whose workspace is one of the person's projects
		 * answered from that project's store, and two bots sharing a folder
		 * answered from each other's. The prefixed ids keep the identity banks in
		 * their own namespace, so an identity can never collide with a directory.
		 */
		const memoryScope = bot ? `bot:${bot.id}` : group ? `group:${group.id}` : undefined;
		const parentId = params.forkOf && this.#sessions.has(params.forkOf) ? params.forkOf : null;
		// Lazy import keeps daemon startup cheap; createAgentSession owns the
		// full agent runtime bootstrap (settings, extensions, storage).
		const { createAgentSession } = await import("../sdk");
		const pauseGate = new AgentPauseGate();
		// Reuse the per-(cwd, agentDir) discovery cache so every session after
		// the first skips the read-only scans (settings, model registry,
		// context files, prompt templates, slash commands, skills, extension
		// paths). The cwd-scoped MCP manager is built lazily here too so each
		// daemon session gets one discovery + one set of server subprocesses
		// for its project's MCP config.
		const discovery = await this.#discoveryFor(
			cwd,
			getAgentDir(),
			group ? groupSkillRoots(group, getAgentDir(), cwd) : [],
		);
		const mcpManager = await this.#ensureMcpManager(cwd, discovery);
		// Local-agent binding: explicit `params.engine` and bot bindings fail
		// fast on missing executables; an implicit `runtime.defaultEngine`
		// falls back to native MusePi with a warning if its CLI is absent so
		// users are never locked out of creating new sessions.
		let engineSource: "explicit" | "workspace" | "default" = "explicit";
		if (!bot && !group) {
			const resolvedEngine = resolveDefaultSessionEngine({
				explicitEngine: explicitCreateEngine !== undefined ? explicitCreateEngine : undefined,
				configuredDefaultEngine: !modelPattern?.trim()
					? discovery.settings.get("runtime.defaultEngine")
					: undefined,
			});
			engineSource = resolvedEngine.source;
			if (resolvedEngine.route !== "native") {
				boundRoute = resolvedEngine.route;
				boundEngineId = localEngineIdOf(boundRoute);
			}
		}
		if (boundRoute && boundEngineId) {
			try {
				const resolved = this.#resolveLocalEngineModel(
					boundRoute,
					discovery.settings,
					bot ? `bot "${bot.id}"` : "session",
				);
				boundLocalModel = resolved.model;
			} catch (err) {
				if (!bot && engineSource === "default") {
					logger.warn("Configured runtime.defaultEngine is unavailable; falling back to native MusePi engine", {
						engine: boundRoute,
						reason: err instanceof Error ? err.message : String(err),
					});
					boundRoute = undefined;
					boundEngineId = undefined;
					boundLocalModel = undefined;
				} else {
					throw err;
				}
			}
		}
		// Code-mode assembly bridge: identity pin > session preset template's
		// `bots.codeMode` setting > global default. The template fragment is
		// the already-resolved ModeDefinition's settings (the same resolve
		// createAgentSession performs) — read once here because run_code
		// assembly is decided by the codeMode option at construction.
		// Workbench/group sessions take ONLY the template tier (the global
		// bot default never reaches them, as before this bridge); no preset
		// means behaviour is exactly as before.
		const presetSettings = agentPreset ? await this.#presetSettingsFor(agentPreset, cwd) : undefined;
		const sessionCodeMode: BotCodeMode = bot
			? resolveBotCodeMode(bot, discovery.settings, presetSettings)
			: (parseBotCodeMode(presetSettings?.["bots.codeMode"]) ?? "off");
		// Owned subagent frames must be tagged with this session's id so the
		// per-session stream fan-out routes them here only. session.create
		// mints the id inside createAgentSession, so bind it after adoption.
		const sessionBus = new SessionScopedEventBus(this.#eventBus, "");
		// The live session does not exist yet when the tool handle is built, so the
		// handle reads it lazily: a schedule created in this chat reports back here.
		const liveRef: { current?: { sessionId: string } } = {};
		// Register the process-global `local-acp` custom API BEFORE session
		// bootstrap so model resolution/metadata refresh already sees it; the
		// per-session deps are registered right after adoption.
		if (boundLocalModel) ensureLocalAcpApiRegistered();
		// Orchestrator / Prewalk: workbench sessions inherit `prewalk.enabled` by
		// default (and respect an explicit per-session override from welcome);
		// bot and group sessions keep their own model/effort identity unless
		// explicitly opted in.
		const shouldArmPrewalk =
			!boundLocalModel &&
			!group &&
			(bot ? params.prewalk === true : (params.prewalk ?? Boolean(discovery.settings.get("prewalk.enabled"))));
		let initialPrewalk: Prewalk | undefined;
		if (shouldArmPrewalk) {
			const resolvedPrewalk = resolvePrewalkTarget({
				settings: discovery.settings,
				modelRegistry: discovery.modelRegistry,
			});
			if (resolvedPrewalk.model) {
				initialPrewalk = {
					target: resolvedPrewalk.model,
					thinkingLevel: resolvedPrewalk.thinkingLevel,
					mode: discovery.settings.get("prewalk.mode"),
				};
			}
		}

		const botExtraDirs = bot?.extraWorkspaces ?? [];
		const baseAdditionalDirs =
			botExtraDirs.length > 0
				? Array.from(
						new Set([
							...((discovery.settings.get("workspace.additionalDirectories") as string[] | undefined) ?? []),
							...botExtraDirs,
						]),
					)
				: undefined;
		const result = await this.#withSessionBootstrapLock(async () =>
			createAgentSession({
				cwd,
				...(baseAdditionalDirs ? { additionalDirectories: baseAdditionalDirs } : {}),
				hasUI: true,
				// The desktop window renders the computer picture-in-picture.
				viewerSurface: true,
				interfaceLabel: "desktop (GUI)",
				eventBus: sessionBus,
				pauseGate,
				settings: discovery.settings,
				modelRegistry: discovery.modelRegistry,
				contextFiles: discovery.contextFiles,
				promptTemplates: discovery.promptTemplates,
				slashCommands: discovery.slashCommands,
				skills: discovery.skills,
				preloadedExtensionPaths: discovery.extensionPaths,
				mcpManager,
				// P0 自举:agent 扩展管理工具(extension_* 工具集)。
				customTools: [
					...this.#extensionManagerTools(),
					...this.#dynamicPluginTools(),
					...this.#pluginManagerTools(cwd),
					...this.#botProfileTools(params.botId),
				],
				collabTool: this.#collabToolProvider?.(),
				// The live session does not exist yet at this point, so it is handed over
				// as a reader: a schedule created in this chat reports back to it, and
				// the id is only needed when the tool actually runs.
				scheduledTasks:
					this.#scheduledTaskProvider?.(cwd, params.botId, () => liveRef.current?.sessionId) ?? undefined,
				pluginManagement: this.#pluginManagementProvider?.(cwd) ?? undefined,
				flushDurableToolIntent: async event => {
					const wireEvent = toWireAgentEvent(event);
					if (wireEvent && live.journal) {
						live.durableToolIntentSeqs.set(event, live.journal.append(wireEvent));
					}
					const journal = live.journal;
					if (journal && !(await journal.flushWithin(DURABLE_INTENT_FLUSH_TIMEOUT_MS))) {
						logger.warn("Journal flush timed out before tool execution", {
							sessionId: live.sessionId,
							toolCallId: event.toolCallId,
							toolName: event.toolName,
						});
					}
				},
				...(await botSessionPromptInputs(cwd, params.botId, this.agentDir(), sessionCodeMode)),
				// M3 §3: designSystemId 随创建进 SDK——rebuildSystemPrompt 每次
				// 重解析注册表注入设计体系简报（composer source=design-system）。
				...(projectMetadata ? { projectMetadata } : {}),
				...(boundLocalModel ? { model: boundLocalModel } : modelPattern ? { modelPattern } : {}),
				...(memoryScope ? { memoryScope } : {}),
				...(params.thinkingLevel
					? { thinkingLevel: params.thinkingLevel }
					: !boundLocalModel && bot && !bot.model?.trim() && bot.effort?.trim()
						? { thinkingLevel: bot.effort.trim() as NonNullable<typeof params.thinkingLevel> }
						: {}),
				...(initialPrewalk ? { prewalk: initialPrewalk } : {}),
				...(agentPreset ? { modeId: agentPreset } : {}),
				presetRegistry: this.presetRegistry,
				...(params.memoryMode ? { memoryMode: params.memoryMode } : {}),
				// The bot lane's own rules: no advisor, the denied tools, and the
				// identity-scoped memory follow-up. Applied to this session's
				// settings clone only, so the shared discovery cache and every
				// workbench session keep their own values. A bot that carries its
				// own permission preset contributes one more override — the
				// wrapper then reads `tools.approvalMode` as usual and never needs
				// to know a bot exists.
				...(bot
					? {
							sessionSettingsOverrides: [
								...botLaneSettings(discovery.settings),
								...botPermissionSettings(bot.permission),
								...botComputerLevelSettings(bot),
								...botWorkSurfaceSettings(bot),
							],
						}
					: group
						? { sessionSettingsOverrides: laneMemorySettings() }
						: {}),
				...(bot
					? {
							advisorLockedOff: true,
							botLane: true,
							botId: bot.id,
							...(bot.name ? { agentDisplayName: bot.name } : {}),
							codeMode: sessionCodeMode,
						}
					: sessionCodeMode !== "off"
						? { codeMode: sessionCodeMode }
						: {}),
			}),
		);
		if (initialPrewalk) {
			result.session.sessionManager.appendCustomEntry(
				PREWALK_STATE_CUSTOM_TYPE,
				toPersistedPrewalkState(initialPrewalk),
			);
		}
		const live = await this.#adoptAgentSession(
			result.session,
			cwd,
			result.setToolUIContext,
			parentId,
			pauseGate,
			result.setConnectorRequests,
			result.setClientIntrospect,
			result.setProjectPromptOverlay,
		);
		liveRef.current = live;
		sessionBus.setSessionId(live.sessionId);
		if (bot) this.#registerHelperParent(live, bot.id);
		// Bound local agent: arm the pseudo-provider driver for this session
		// (bot OR workbench). The custom API dispatcher is process-global; deps
		// are keyed by the session id carried in the stream options, so
		// concurrent bound sessions never share a driver or approval bridge.
		if (boundRoute && boundEngineId && boundLocalModel) {
			live.engine = boundRoute;
			if (!bot && params.thinkingLevel) live.localEffort = String(params.thinkingLevel);
			this.#armLocalAgentDriver({
				session: live.agentSession,
				approvals: live.approvals,
				cwd,
				route: boundRoute,
				settings: discovery.settings,
				getEffort: () => {
					if (bot) {
						try {
							return readBot(bot.id, this.agentDir())?.effort?.trim() || undefined;
						} catch {
							return bot.effort?.trim() || undefined;
						}
					}
					return live.localEffort?.trim() || undefined;
				},
			});
		}
		if (bot) void this.#applyBotConnectorDefaults(live, bot.id);
		// Extension-contributed settings (registerSetting): merge every loaded
		// extension's settings into the host-level cache AND the live session
		// so settings.schema surfaces them (the swarm style extension's
		// display.taskCardStyle) even after the session closes.
		for (const ext of result.extensionsResult?.extensions ?? []) {
			for (const [key, setting] of ext.settings) {
				live.extensionSettings.set(key, { setting, extensionPath: ext.path });
				this.#extensionSettings.set(key, { setting, extensionPath: ext.path });
			}
		}
		live.autoTitle = params.autoTitle !== false;
		// 落创建时的预设:SDK 的 create 只把 modeId 用于 resolve(提示词/
		// settings/扩展白名单),不写会话头,而 live.modeId 是 adopt 时从 SDK
		// 头读的 —— 于是从空态 chip 选"设计模式"进的会话 modeId 恒为
		// undefined,session.modes 返回 null,Composer 的 design 风格 chip
		// 永远不显示。这里补 live + 快照头两级,兼顾当次会话与重激活。
		// schedulePersist 只在首个事件后才落盘:无 modeId 的会话若不在创建时
		// upsert,knownSessions(→ ViewStore.list)在首个事件前看不到它——出现
		// session.create 成功而 session.list 缺行的不一致(冒烟 e2e 实测复现)。
		// 统一先 upsert 一次;modeId 另需补写会话头(persistHeaderPatch 的
		// load() 依赖该行已存在)。
		this.#store.upsert(live.sessionId, live.view.snapshot(), parentId);
		if (params.memoryMode) this.persistHeaderPatch(live.sessionId, { memoryMode: params.memoryMode });
		// A bot's model is part of its identity; a workbench session bound to
		// a local engine carries its engine route + synthetic model too so
		// re-activation restores the same local runtime.
		if (boundRoute && boundLocalModel) {
			this.persistHeaderPatch(live.sessionId, {
				engine: boundRoute,
				model: `${LOCAL_PROVIDER_ID}/${boundLocalModel.id}`,
			});
		} else if (bot?.model?.trim()) {
			this.persistHeaderPatch(live.sessionId, { model: bot.model.trim() });
		}
		if (agentPreset) {
			live.agentPreset = agentPreset;
			this.persistHeaderPatch(live.sessionId, { agentPreset });
		}
		// M3.2 双写:daemon 会话头(权威,经 view-store 列+快照头保留语义) +
		// `<cwd>/.musepi/project.json` 镜像(恢复/分享/artifact-scan 关联源)。
		// 镜像写失败不阻断创建——权威侧已落盘,镜像属于尽力而为。
		if (projectMetadata) {
			this.persistHeaderPatch(live.sessionId, { projectMetadata });
			writeProjectMirror(cwd, projectMetadata).catch(error => {
				logger.warn("project metadata mirror write failed", { cwd, error: String(error) });
			});
		}
		// The lane and its owner ride both the persisted JSONL session header
		// (durable across DB rebuilds and upgrades) and the view-store column
		// (via persistHeaderPatch).
		if (bot) {
			const owner: SessionOwner = { kind: "bot", id: bot.id };
			live.agentSession.sessionManager.setSessionOwnership("bot", owner);
			this.persistHeaderPatch(live.sessionId, { kind: "bot", owner });
		} else if (group) {
			const owner: SessionOwner = { kind: "group", id: group.id };
			live.agentSession.sessionManager.setSessionOwnership("group", owner);
			this.persistHeaderPatch(live.sessionId, { kind: "group", owner });
		}
		// A bot's one conversation must survive a daemon restart before it has
		// spoken: `createSession { botId }` is the only way to reach this lane,
		// and resume resolves the session by its transcript file. Persistence is
		// otherwise lazy (the file appears with the first assistant message), so
		// a bot created and then restarted had a row, a live session id — and a
		// transcript that did not exist, making `activate` answer "Unknown
		// session" forever. Force the file now, exactly as ACP `session/new`
		// does for the same reason.
		if (bot || group) await live.agentSession.sessionManager.ensureOnDisk();
		this.#notifyWorkspaceChanged();
		return { sessionId: live.sessionId };
	}

	/** 一个 bot 只有一条连续对话：返回这条会话的 id，`null` 表示还没有。
	 *
	 *  顺序：live 会话优先，其次已持久化的行；两者都没有就是 `null`。判据是
	 *  owner 标记，不是目录——项目会话可能恰好落在 bot 的工作目录里。
	 *
	 *  公开给 bot 身份面复用：`bot.delete` 必须删掉这条会话，而"哪条会话属于
	 *  这个 bot"只有这一个判据。 */
	/**
	 * What a bot last did, for its row in the panel.
	 *
	 * Read from the same store `session.list` reads, so the preview and the
	 * conversation cannot disagree. The LAST assistant message is the answer to
	 * "what did it say"; a live turn has none yet, so it reports the working
	 * state instead of an older reply that would read as stale.
	 *
	 * The phase comes from {@link deriveSessionPresence}, the same derivation
	 * `session.list` and `session.presence` serve. The row's face draws the
	 * session's real state — a bot parked on an approval must not animate like
	 * one that is simply thinking — and having a second rule here is how the
	 * two would drift apart.
	 */
	botActivity(botId: string): {
		text: string;
		working: boolean;
		phase: SessionPresencePhase;
		tool: string | null;
		updatedAt: number;
		/** Bots this one delegated work to that have not handed back yet
		 *  (`running` outgoing delegations). A bot with no turn of its own
		 *  running is waiting on these; the row shows their names + duration. */
		waitingFor: Array<{ botId: string; name: string; since: number }>;
	} | null {
		const sessionId = this.findBotSession(botId);
		if (!sessionId) return null;
		const dir = this.agentDir();
		const waitingFor = waitingWorksOf(listBotWorks({ fromBotId: botId }, dir), botId).map(work => ({
			botId: work.toBotId,
			name: readBot(work.toBotId, dir)?.name?.trim() || work.toBotId,
			since: work.since,
		}));
		const live = this.#sessions.get(sessionId);
		const presence = deriveSessionPresence(live, { sessionId, updatedAt: new Date().toISOString() });
		// Queued behind another bot's computer hold (W337): the waiting
		// line replaces the stale reply so the row says whose turn it is
		// and which app it is waiting on.
		const waiter = computerHolders.waiterFor(botId);
		if (waiter) {
			return {
				text: `Waiting for ${waiter.forName} to finish with ${waiter.appName || "the desktop"}`,
				working: true,
				phase: presence.phase,
				tool: "computer",
				updatedAt: waiter.sinceTs,
				waitingFor,
			};
		}
		const working = presence.working;
		let text = "";
		let updatedAt = 0;
		// Skip assistant replies from bot-to-bot exchange turns (ds-bot
		// exchangeTurns / rakazo includePeerRuns: false parity): a reply spoken
		// to another bot belongs to their DM overlay, never as this bot's 1v1
		// sidebar preview for the human.
		const entries = this.#entriesOfSession(sessionId);
		if (entries.length > 0) {
			let inBotExchange = false;
			for (const entry of entries) {
				if (entry.type !== "message") continue;
				const msg = entry.message as
					{ role?: unknown; content?: unknown; timestamp?: unknown; displayContext?: unknown } | undefined;
				if (!msg) continue;
				if (msg.role === "user") {
					const contexts = Array.isArray(msg.displayContext)
						? msg.displayContext
						: msg.displayContext
							? [msg.displayContext]
							: [];
					inBotExchange = contexts.some(
						c => c !== null && typeof c === "object" && (c as { kind?: unknown }).kind === "bot-message",
					);
					continue;
				}
				if (msg.role !== "assistant") continue;
				if (inBotExchange) {
					// Normal replies during bot-to-bot turns stay hidden from the 1v1 preview,
					// but an explicit `message_user` call IS a direct 1v1 message to the user.
					const blocks = Array.isArray(msg.content) ? msg.content : [];
					for (const block of blocks) {
						if (typeof block !== "object" || block === null) continue;
						const b = block as { type?: unknown; name?: unknown; arguments?: unknown };
						if (b.type !== "toolCall" || b.name !== "message_user") continue;
						const rawMsg =
							typeof b.arguments === "object" && b.arguments !== null
								? (b.arguments as { message?: unknown }).message
								: undefined;
						const direct = typeof rawMsg === "string" ? rawMsg.replace(/\s+/g, " ").trim() : "";
						if (direct.length === 0) continue;
						text = direct;
						updatedAt =
							typeof msg.timestamp === "number"
								? msg.timestamp
								: Date.parse(typeof entry.timestamp === "string" ? entry.timestamp : "") || 0;
					}
					continue;
				}
				const flat = flattenStoreContent(msg.content).replace(/\s+/g, " ").trim();
				if (flat.length === 0) continue;
				text = flat;
				updatedAt =
					typeof msg.timestamp === "number"
						? msg.timestamp
						: Date.parse(typeof entry.timestamp === "string" ? entry.timestamp : "") || 0;
			}
		} else {
			const messages = this.#store.messagesFor(sessionId, 20, true);
			for (let index = messages.length - 1; index >= 0; index -= 1) {
				const message = messages[index];
				if (message?.role !== "assistant") continue;
				const flat = message.content.replace(/\s+/g, " ").trim();
				if (flat.length === 0) continue;
				text = flat;
				updatedAt = typeof message.timestamp === "number" ? message.timestamp : 0;
				break;
			}
		}
		if (!text && !working && waitingFor.length === 0) return null;
		return {
			text: text.slice(0, 120),
			working,
			phase: presence.phase,
			tool: presence.activeTool,
			updatedAt,
			waitingFor,
		};
	}

	/** Every live/persisted session's owner, live header first with the
	 *  persisted row as authority where the live view has none. One collection
	 *  behind every owner lookup, so they cannot drift apart. */
	#sessionOwners(): Array<{ sessionId: string; owner: SessionOwner | null }> {
		const owners = new Map<string, SessionOwner | null>();
		for (const [id, live] of this.#sessions) {
			const header = live.view.snapshot().header as { owner?: SessionOwner };
			owners.set(id, header?.owner ?? null);
		}
		for (const row of this.#store.list()) {
			if (owners.get(row.sessionId) == null) owners.set(row.sessionId, row.owner);
		}
		return [...owners].map(([sessionId, owner]) => ({ sessionId, owner }));
	}

	#ownershipContext(): {
		bots: Array<{
			id: string;
			currentSessionId?: string;
			parts?: readonly string[];
			workspace?: string;
			defaultWorkspace: string;
		}>;
		groups: Array<{
			id: string;
			currentSessionId?: string;
			parts?: readonly string[];
			workspace?: string;
			defaultWorkspace: string;
		}>;
	} {
		const agentDir = this.agentDir();
		let bots: ReturnType<typeof listBots> = [];
		let groups: ReturnType<typeof listGroups> = [];
		try {
			bots = listBots(agentDir);
		} catch {
			// Best-effort lookup; unreadable bot dir falls back to header/path.
		}
		try {
			groups = listGroups(agentDir);
		} catch {
			// Best-effort lookup; unreadable group dir falls back to header/path.
		}
		return {
			bots: bots.map(b => ({
				id: b.id,
				currentSessionId: b.currentSessionId,
				parts: b.parts,
				workspace: b.workspace,
				defaultWorkspace: botWorkspaceDir(b.id, agentDir),
			})),
			groups: groups.map(g => ({
				id: g.id,
				currentSessionId: g.currentSessionId,
				parts: g.parts,
				workspace: g.workspace,
				defaultWorkspace: groupWorkspaceDir(g.id, agentDir),
			})),
		};
	}

	/**
	 * Recover an existing bot/group session straight from disk when the SQLite
	 * ViewStore is empty (e.g., right after an upgrade or cache rebuild) so
	 * reopening a bot never mints a duplicate empty session or re-greets.
	 */
	#recoverDiskLaneSession(kind: "bot" | "group", id: string): string | null {
		const agentDir = this.agentDir();
		let currentSessionId: string | undefined;
		let parts: readonly string[] | undefined;
		let workspace: string | undefined;
		try {
			if (kind === "bot") {
				const bot = readBot(id, agentDir);
				if (!bot) return null;
				currentSessionId = bot.currentSessionId;
				parts = bot.parts;
				const resolved = resolveBotWorkspace(bot, agentDir);
				if (!("error" in resolved)) workspace = resolved.path;
			} else {
				const group = readGroup(id, agentDir);
				if (!group) return null;
				currentSessionId = group.currentSessionId;
				parts = group.parts;
				workspace = group.workspace?.trim() || groupWorkspaceDir(group.id, agentDir);
			}
		} catch {
			return null;
		}
		if (this.#historyCache) {
			const ctx = this.#ownershipContext();
			const owned = this.#historyCache.rows
				.filter(row => {
					const inferred = inferSessionOwnership(row, ctx);
					return inferred.owner?.kind === kind && inferred.owner.id === id;
				})
				.map(row => row.id);
			if (currentSessionId && owned.includes(currentSessionId)) return currentSessionId;
			if (owned.length > 0) return owned[0]!;
		}
		if (!workspace) return null;
		const sessionDir = peekDefaultSessionDir(workspace, path.join(agentDir, "sessions"));
		let entries: string[];
		try {
			const seen = new Set<string>();
			for (const name of fs.readdirSync(sessionDir)) {
				if (name.endsWith(".jsonl") || name.endsWith(".jsonl.zst")) {
					seen.add(plainPathOf(name));
				}
			}
			entries = [...seen];
		} catch {
			return null;
		}
		if (entries.length === 0) return null;
		const idOf = (name: string): string => path.basename(name, ".jsonl").split("_").slice(1).join("_");
		const candidates = entries
			.map(name => {
				const full =
					resolveExistingPhysicalPathSync(path.join(sessionDir, name))?.path ?? path.join(sessionDir, name);
				let mtimeMs = 0;
				try {
					mtimeMs = fs.statSync(full).mtimeMs;
				} catch {
					// Ignore transient stat failure.
				}
				return { id: idOf(name), mtimeMs };
			})
			.filter(entry => entry.id.length > 0);
		if (candidates.length === 0) return null;
		if (currentSessionId && candidates.some(c => c.id === currentSessionId)) return currentSessionId;
		if (parts?.length) {
			for (let i = parts.length - 1; i >= 0; i--) {
				if (candidates.some(c => c.id === parts[i])) return parts[i]!;
			}
		}
		candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
		return candidates[0]?.id ?? null;
	}

	findBotSession(botId: string): string | null {
		const owned = pickBotSessions(this.#sessionOwners(), botId);
		if (owned.length === 0) return this.#recoverDiskLaneSession("bot", botId);
		// The identity's current part pointer wins over row order: parts are
		// a sequence, and only the pointer knows which session that sequence
		// currently lives in. Bots written before parts existed (or whose
		// pointer session was deleted) fall back to the legacy first pick.
		try {
			const current = readBot(botId, this.agentDir())?.currentSessionId;
			if (current && owned.includes(current)) return current;
		} catch {
			// Identity unreadable — the owner scan below is the fallback.
		}
		return owned[0] ?? null;
	}

	/** EVERY session the bot owns — its one continuous conversation plus any
	 *  branch promoted out of it. Deletion needs the whole set; the singular
	 *  lookup above deliberately answers "the conversation to open". */
	findBotSessions(botId: string): string[] {
		return pickBotSessions(this.#sessionOwners(), botId);
	}

	/**
	 * Re-apply the bot identity's model to its already-open conversation.
	 * The identity model is otherwise resolved only at session creation and
	 * pinned on the header, so changing it in the panel had no effect on the
	 * open chat (it kept calling the create-time model). Compare-and-apply:
	 * a no-op when the live session already runs the identity's model+level.
	 * Never throws — an unresolvable pattern keeps the current model.
	 */
	async refreshBotSessionModel(botId: string): Promise<void> {
		try {
			const bot = readBot(botId, this.agentDir());
			if (bot) await this.#applyBotIdentityModel(bot);
		} catch (error) {
			logger.warn("bot model refresh failed", { botId, error: String(error) });
		}
	}

	/**
	 * Hot-refresh all live sessions belonging to a bot when its `codeMode`
	 * changes: idle built-in sessions switch in place via `setCodeMode` (no
	 * close/reload, zero daemon restart), while busy/streaming sessions defer
	 * the switch until `agent_end` so an in-flight turn is never disrupted.
	 * External runtimes delegate `codeMode` and are left untouched.
	 */
	refreshBotSessionCodeMode(botId: string): void {
		try {
			const bot = readBot(botId, this.agentDir());
			if (!bot) return;
			const targets = new Set<string>();
			const primary = this.findBotSession(botId);
			if (primary) targets.add(primary);
			for (const [sessionId, live] of this.#sessions) {
				const owner = this.#cachePartOwner(live, sessionId);
				if (owner?.kind === "bot" && owner.id === botId) targets.add(sessionId);
			}
			for (const sessionId of targets) {
				const live = this.get(sessionId);
				if (!live || live.engine) continue;
				const settings = live.agentSession.settings as unknown as {
					get(path: string): unknown;
					override(path: string, value: unknown): void;
				};
				if (this.#globalCodeMode !== undefined) {
					settings.override("bots.codeMode", this.#globalCodeMode);
				}
				const applyMode = (presetSettings?: Record<string, unknown>): void => {
					const nextMode = resolveBotCodeMode(bot, live.agentSession.settings, presetSettings);
					if (isLiveSessionBusy(live)) {
						this.#pendingCodeModes.set(sessionId, nextMode);
						return;
					}
					this.#pendingCodeModes.delete(sessionId);
					void live.agentSession.setCodeMode(nextMode).catch(error => {
						logger.warn("bot codeMode hot-switch failed; closing idle session for next-turn rebuild", {
							botId,
							sessionId,
							error: String(error),
						});
						if (!isLiveSessionBusy(live)) this.close(sessionId);
					});
				};
				const botPreset = bot.preset?.trim();
				if (botPreset) {
					void this.#presetSettingsFor(botPreset, live.agentSession.sessionManager.getCwd())
						.then(applyMode)
						.catch(() => applyMode());
				} else {
					applyMode();
				}
			}
		} catch (error) {
			logger.warn("bot codeMode refresh failed", { botId, error: String(error) });
		}
	}

	/** Re-resolve `codeMode` for every live bot session after global `bots.codeMode` changes. */
	refreshAllBotSessionCodeModes(rawValue?: unknown): void {
		const parsed = parseBotCodeMode(rawValue);
		if (parsed !== undefined) this.#globalCodeMode = parsed;
		else if (rawValue !== undefined) this.#globalCodeMode = "off";
		const botIds = new Set<string>();
		for (const [sessionId, live] of this.#sessions) {
			const owner = this.#cachePartOwner(live, sessionId);
			if (owner?.kind === "bot") botIds.add(owner.id);
		}
		for (const botId of botIds) {
			this.refreshBotSessionCodeMode(botId);
		}
	}

	/**
	 * Push a bot's updated `permission` straight into its live session(s) so
	 * switching modes takes effect mid-run instead of only on the next resume.
	 * When tightened/loosened to `yolo`, currently pending *tool* approvals
	 * resolve immediately; secret/proxy/mail/connector/ask prompts stay manual.
	 */
	refreshBotSessionPermission(botId: string): void {
		try {
			const bot = readBot(botId, this.agentDir());
			if (!bot) return;
			const targets = new Set<string>();
			const primary = this.findBotSession(botId);
			if (primary) targets.add(primary);
			for (const [sessionId, live] of this.#sessions) {
				const owner = this.#cachePartOwner(live, sessionId);
				if (owner?.kind === "bot" && owner.id === botId) targets.add(sessionId);
			}
			for (const sessionId of targets) {
				const live = this.get(sessionId);
				if (!live) continue;
				const settings = live.agentSession.settings as unknown as {
					override(path: string, value: unknown): void;
				};
				for (const [key, value] of botPermissionSettings(bot.permission)) {
					settings.override(key, value);
				}
				const syncPromise = live.engine
					? this.syncLocalSessionPermissionMode(sessionId, bot.permission ?? "review")
					: undefined;
				void syncPromise;
				if (bot.permission === "yolo") {
					const guard = live.engine ? getLocalSessionPermissionGuardMode(live.agentSession.sessionId) : undefined;
					if (guard === undefined || guard === "yolo") {
						for (const record of [...live.approvals.pending.values()]) {
							record.resolve(true);
						}
					}
				}
			}
			for (const run of this.#helperRuns.values()) {
				if (run.botId !== botId) continue;
				const settings = run.agentSession.settings as unknown as {
					override(path: string, value: unknown): void;
				};
				for (const [key, value] of botPermissionSettings(bot.permission)) {
					settings.override(key, value);
				}
			}
		} catch (error) {
			logger.warn("bot permission refresh failed", { botId, error: String(error) });
		}
	}

	/** Push a bot's updated `workSurface` ("Works on") straight into its live session(s). */
	refreshBotSessionWorkSurface(botId: string): void {
		try {
			const bot = readBot(botId, this.agentDir());
			if (!bot) return;
			const targets = new Set<string>();
			const primary = this.findBotSession(botId);
			if (primary) targets.add(primary);
			for (const [sessionId, live] of this.#sessions) {
				const owner = this.#cachePartOwner(live, sessionId);
				if (owner?.kind === "bot" && owner.id === botId) targets.add(sessionId);
			}
			for (const sessionId of targets) {
				const live = this.get(sessionId);
				if (!live) continue;
				const settings = live.agentSession.settings as unknown as {
					override(path: string, value: unknown): void;
				};
				for (const [key, value] of botWorkSurfaceSettings(bot)) {
					settings.override(key, value);
				}
			}
			for (const run of this.#helperRuns.values()) {
				if (run.botId !== botId) continue;
				const settings = run.agentSession.settings as unknown as {
					override(path: string, value: unknown): void;
				};
				for (const [key, value] of botWorkSurfaceSettings(bot)) {
					settings.override(key, value);
				}
			}
		} catch (error) {
			logger.warn("bot workSurface refresh failed", { botId, error: String(error) });
		}
	}

	/** Push a bot's updated `computer.level` straight into live sessions and active helpers. */
	refreshBotSessionComputerLevel(botId: string): void {
		try {
			const bot = readBot(botId, this.agentDir());
			if (!bot) return;
			const overrides = botComputerLevelSettings(bot);
			const targets = new Set<string>();
			const primary = this.findBotSession(botId);
			if (primary) targets.add(primary);
			for (const [sessionId, live] of this.#sessions) {
				const owner = this.#cachePartOwner(live, sessionId);
				if (owner?.kind === "bot" && owner.id === botId) targets.add(sessionId);
			}
			for (const sessionId of targets) {
				const live = this.get(sessionId);
				if (!live) continue;
				const settings = live.agentSession.settings as unknown as {
					override(path: string, value: unknown): void;
				};
				for (const [key, value] of overrides) {
					settings.override(key, value);
				}
			}
			for (const run of this.#helperRuns.values()) {
				if (run.botId !== botId) continue;
				const settings = run.agentSession.settings as unknown as {
					override(path: string, value: unknown): void;
				};
				for (const [key, value] of overrides) {
					settings.override(key, value);
				}
			}
		} catch (error) {
			logger.warn("bot computer.level refresh failed", { botId, error: String(error) });
		}
	}

	/** Close idle live sessions for a bot after persona writes so the next turn reloads fresh persona files. */
	refreshBotSessionPersona(botId: string): void {
		try {
			const targets = new Set<string>();
			const primary = this.findBotSession(botId);
			if (primary) targets.add(primary);
			for (const [sessionId, live] of this.#sessions) {
				const owner = this.#cachePartOwner(live, sessionId);
				if (owner?.kind === "bot" && owner.id === botId) targets.add(sessionId);
			}
			for (const sessionId of targets) {
				const live = this.get(sessionId);
				if (!live || isLiveSessionBusy(live)) continue;
				this.close(sessionId);
			}
		} catch (error) {
			logger.warn("bot persona refresh failed", { botId, error: String(error) });
		}
	}

	/** Send-time variant: resolve the bot from the session header's owner. */
	async refreshBotModelForSession(sessionId: string): Promise<void> {
		try {
			const header = this.#store.loadHeader(sessionId) as { owner?: { kind?: unknown; id?: unknown } } | undefined;
			const botId =
				header?.owner?.kind === "bot" && typeof header.owner.id === "string" ? header.owner.id : undefined;
			if (botId) await this.refreshBotSessionModel(botId);
		} catch (error) {
			logger.warn("bot model refresh failed", { sessionId, error: String(error) });
		}
	}

	async #applyBotIdentityModel(bot: BotIdentity): Promise<void> {
		// A bound local agent drives through its synthetic engine model; the
		// identity's built-in model pattern must not displace it. Sync model
		// and effort live to the running ACP session, and if the engine binding
		// itself changed on an idle session, rewire it cleanly.
		const boundEngineId = localEngineIdOf(bot.engine);
		if (boundEngineId && bot.engine) {
			const sessionId = this.findBotSession(bot.id);
			if (!sessionId) return;
			const live = this.get(sessionId);
			const wantedModel = localEngineModelOf(bot.engine);
			const wantedEffort = bot.effort?.trim() || undefined;
			if (!live) {
				this.persistHeaderPatch(sessionId, {
					engine: bot.engine,
					model: `${LOCAL_PROVIDER_ID}/${boundEngineId}`,
				});
				return;
			}
			const currentBindingId = localEngineIdOf(live.engine);
			if (currentBindingId && currentBindingId === boundEngineId) {
				if (wantedModel !== localEngineModelOf(live.engine)) {
					await updateLocalSessionModel(sessionId, wantedModel);
				}
				await updateLocalSessionEffort(sessionId, wantedEffort);
				live.engine = bot.engine;
				this.persistHeaderPatch(sessionId, {
					engine: bot.engine,
					model: `${LOCAL_PROVIDER_ID}/${boundEngineId}`,
				});
				return;
			}
			// Engine itself changed (e.g. native -> local, or engine A -> engine B):
			// rewire immediately when idle so the next turn uses the new runtime.
			if (!isLiveSessionBusy(live)) {
				const discovery = await this.#discoveryFor(live.cwd, getAgentDir(), []);
				const resolved = this.#resolveLocalEngineModel(bot.engine, discovery.settings, `bot "${bot.id}"`);
				await disposeLocalDriversForSession(live.agentSession.sessionId);
				ensureLocalAcpApiRegistered();
				this.#armLocalAgentDriver({
					session: live.agentSession,
					approvals: live.approvals,
					cwd: live.cwd,
					route: bot.engine,
					settings: discovery.settings,
					getEffort: () => readBot(bot.id, this.agentDir())?.effort?.trim() || undefined,
				});
				live.engine = bot.engine;
				await live.agentSession.setModelTemporary(resolved.model);
				this.persistHeaderPatch(sessionId, {
					engine: bot.engine,
					model: `${LOCAL_PROVIDER_ID}/${resolved.model.id}`,
				});
			}
			return;
		}
		const sessionId = this.findBotSession(bot.id);
		if (!sessionId) return;
		const pattern = bot.model?.trim();
		const live = this.get(sessionId);
		if (live && localEngineIdOf(live.engine) && !isLiveSessionBusy(live)) {
			// Unbound from a local engine back to native MusePi model.
			await disposeLocalDriversForSession(live.agentSession.sessionId);
			live.engine = undefined;
			this.persistHeaderPatch(sessionId, { engine: null });
		}
		if (!live) {
			// Not live: keep the persisted header in step so reactivation
			// resolves the current identity model, not the create-time pin.
			if (pattern) this.persistHeaderPatch(sessionId, { engine: null, model: pattern });
			else this.persistHeaderPatch(sessionId, { engine: null });
			return;
		}
		const defaultPattern = (this.settings()?.get("modelRoles") as { default?: unknown } | undefined)?.default;
		const effective = pattern || (typeof defaultPattern === "string" ? defaultPattern.trim() : "");
		if (!effective) return;
		const parsed = parseModelPattern(effective, live.agentSession.getAvailableModels());
		if (!parsed.model) {
			logger.warn("bot model not resolvable, keeping session model", { bot: bot.id, pattern: effective });
			return;
		}
		const targetThinkingLevel =
			!pattern && bot.effort?.trim() ? (bot.effort.trim() as typeof parsed.thinkingLevel) : parsed.thinkingLevel;
		const current = live.agentSession.model;
		const sameModel = current?.provider === parsed.model.provider && current?.id === parsed.model.id;
		const sameLevel = targetThinkingLevel === undefined || live.agentSession.thinkingLevel === targetThinkingLevel;
		if (!sameModel || !sameLevel) {
			await live.agentSession.setModelTemporary(parsed.model, targetThinkingLevel);
		}
		if (pattern) this.persistHeaderPatch(sessionId, { model: pattern });
	}

	#resolveLocalEngineModel(
		route: string,
		settings: { get(key: "localAgents.custom" | "localAgents.profiles"): unknown },
		subjectLabel: string,
	): {
		route: string;
		bindingId: string;
		modelId?: string;
		model: ReturnType<typeof localAgentModel>;
	} {
		const bindingId = localEngineIdOf(route);
		if (!bindingId) {
			throw new Error(`${subjectLabel} has invalid local agent binding "${route}"`);
		}
		const modelId = localEngineModelOf(route);
		const custom = sanitizeCustomLocalAgents(settings.get("localAgents.custom"));
		const profiles = sanitizeLocalAgentProfiles(settings.get("localAgents.profiles"));
		const boundRef = parseProfileEngineRef(bindingId);
		const builtin = builtinLocalAgent(boundRef.engineId);
		const entry = custom.find(candidate => candidate.id === bindingId);
		const profile = boundRef.profileId
			? profiles.find(candidate => candidate.engineId === boundRef.engineId && candidate.id === boundRef.profileId)
			: undefined;
		if (boundRef.profileId && !profile) {
			throw new Error(
				`${subjectLabel} is bound to unknown profile "${boundRef.profileId}" of local agent "${boundRef.engineId}"; register it in Settings → Local agents or unbind`,
			);
		}
		const specCommand = entry?.command ?? builtin?.command;
		if (!specCommand) {
			throw new Error(
				`${subjectLabel} is bound to unknown local agent "${bindingId}"; register it in Settings → Local agents or unbind`,
			);
		}
		if (!findExecutable(specCommand)) {
			throw new Error(
				`${subjectLabel} is bound to local agent "${bindingId}" ("${specCommand}"), which is not detected on this machine; install it or sign in, then retry`,
			);
		}
		const baseName = entry?.name ?? (builtin && profile ? `${builtin.name} (${profile.name})` : builtin?.name);
		const model = localAgentModel(bindingId, modelId && baseName ? `${baseName} · ${modelId}` : baseName);
		return { route, bindingId, ...(modelId ? { modelId } : {}), model };
	}

	#armLocalAgentDriver(opts: {
		session: AgentSession;
		approvals?: ApprovalBridge;
		cwd: string;
		route: string;
		settings: { get(key: "localAgents.custom" | "localAgents.profiles"): unknown };
		getEffort: () => string | undefined;
	}): void {
		const custom = sanitizeCustomLocalAgents(opts.settings.get("localAgents.custom"));
		const profiles = sanitizeLocalAgentProfiles(opts.settings.get("localAgents.profiles"));
		const selectedModel = localEngineModelOf(opts.route);
		const profileFor = (id: string) => {
			const ref = parseProfileEngineRef(id);
			return ref.profileId
				? profiles.find(candidate => candidate.engineId === ref.engineId && candidate.id === ref.profileId)
				: undefined;
		};
		const permissionBridge = createDaemonPermissionBridge({
			getApprovalMode: () => opts.session.settings.get("tools.approvalMode"),
			getPermissionGuardMode: () => getLocalSessionPermissionGuardMode(opts.session.sessionId),
			approvals: opts.approvals,
			externalBridge: opts.session.clientBridge,
		});
		const additionalDirectories = opts.session.sessionManager?.getAdditionalDirectories?.() ?? [];
		registerLocalAcpDriver({
			resolveKind: id => {
				const customEntry = custom.find(candidate => candidate.id === id);
				if (customEntry) return customEntry.kind;
				return builtinLocalAgent(parseProfileEngineRef(id).engineId)?.kind;
			},
			resolveSpec: id => {
				const effort = opts.getEffort();
				const approvalMode = normalizeApprovalMode(opts.session.settings.get("tools.approvalMode"));
				const customEntry = custom.find(candidate => candidate.id === id);
				if (customEntry) {
					return {
						id: customEntry.id,
						command: customEntry.command,
						args: customEntry.args,
						env: customEntry.env,
						cwd: opts.cwd,
						...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
						...(selectedModel ? { model: selectedModel } : {}),
						...(effort ? { effort } : {}),
						approvalMode,
					};
				}
				const ref = parseProfileEngineRef(id);
				const engine = builtinLocalAgent(ref.engineId);
				if (!engine) return undefined;
				const profile = profileFor(id);
				const mergedEnv =
					engine.env || profile
						? { ...(engine.env ?? {}), ...(profile ? profileEnvFor(engine.id, profile.configDir) : {}) }
						: undefined;
				return {
					id: engine.id,
					command: engine.command,
					args: profile ? profileSpawnArgs(engine.id, profile.configDir, engine.args) : engine.args,
					...(mergedEnv ? { env: mergedEnv } : {}),
					cwd: opts.cwd,
					...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
					...(selectedModel ? { model: selectedModel } : {}),
					...(effort ? { effort } : {}),
					approvalMode,
					...(engine.sharedServer ? { sharedServer: true, accountKey: profile?.id ?? "default" } : {}),
				};
			},
			session: opts.session as never,
			sessionId: opts.session.sessionId,
			eventBus: this.#eventBus,
			sessionFile: opts.session.sessionManager?.getSessionFile?.(),
			cwd: opts.cwd,
			permissionBridge,
			onRemoteEvent: event => {
				this.#sessions.get(opts.session.sessionId)?.publishWireEvent(event as never);
			},
			readPersistedSession: engineId => {
				const entries = opts.session.sessionManager?.getEntries?.() ?? [];
				for (let i = entries.length - 1; i >= 0; i--) {
					const entry = entries[i] as {
						type?: string;
						customType?: string;
						data?: { engineId?: unknown; sessionId?: unknown; cwd?: unknown };
					};
					if (entry?.type !== "custom" || entry.customType !== "local_acp_session") continue;
					if (
						entry.data?.engineId === engineId &&
						typeof entry.data.sessionId === "string" &&
						entry.data.sessionId.trim() &&
						typeof entry.data.cwd === "string"
					) {
						return { sessionId: entry.data.sessionId.trim(), cwd: entry.data.cwd };
					}
				}
				return undefined;
			},
			savePersistedSession: info => {
				const manager = opts.session.sessionManager;
				if (!manager?.appendCustomEntry) return;
				const entries = manager.getEntries?.() ?? [];
				for (let i = entries.length - 1; i >= 0; i--) {
					const entry = entries[i] as {
						type?: string;
						customType?: string;
						data?: { engineId?: unknown; sessionId?: unknown; cwd?: unknown };
					};
					if (entry?.type !== "custom" || entry.customType !== "local_acp_session") continue;
					if (
						entry.data?.engineId === info.engineId &&
						entry.data.sessionId === info.sessionId &&
						entry.data.cwd === info.cwd
					) {
						return;
					}
					break;
				}
				manager.appendCustomEntry("local_acp_session", {
					engineId: info.engineId,
					sessionId: info.sessionId,
					cwd: info.cwd,
				});
			},
		});
	}

	#effectiveEngineRoute(
		sessionId: string,
		live: LiveSession | undefined,
		persistedHeader: Record<string, unknown> | undefined,
	): { route: string | undefined; effort?: string } {
		const owner = (persistedHeader?.owner ?? live?.agentSession.sessionManager.getHeader()?.owner) as
			SessionOwner | null | undefined;
		if (owner?.kind === "bot" && owner.id) {
			const bot = readBot(owner.id, this.agentDir());
			if (bot?.engine && localEngineIdOf(bot.engine)) {
				return { route: bot.engine, ...(bot.effort?.trim() ? { effort: bot.effort.trim() } : {}) };
			}
		}
		const rawEngine =
			live?.engine ?? (typeof persistedHeader?.engine === "string" ? persistedHeader.engine : undefined);
		if (rawEngine && localEngineIdOf(rawEngine)) {
			const effort =
				live?.localEffort ??
				(typeof persistedHeader?.thinkingLevel === "string" ? persistedHeader.thinkingLevel : undefined);
			return { route: rawEngine, ...(effort ? { effort } : {}) };
		}
		return { route: undefined };
	}

	#sessionLocalAgentInfo(
		sessionId: string,
		live: LiveSession | undefined,
		persistedHeader: Record<string, unknown> | undefined,
	): { engine: "native" | string; localAgent: SessionLocalAgentInfo | null } {
		const { route, effort } = this.#effectiveEngineRoute(sessionId, live, persistedHeader);
		if (!route) return { engine: "native", localAgent: null };
		const settings = live?.agentSession.settings ?? this.#settings;
		const customEntries = settings ? sanitizeCustomLocalAgents(settings.get("localAgents.custom")) : [];
		const profileEntries = settings ? sanitizeLocalAgentProfiles(settings.get("localAgents.profiles")) : [];
		const localAgent = buildSessionLocalAgentInfo({
			route,
			customEntries,
			profileEntries,
			...(effort ? { effort } : {}),
			sessionId,
		});
		return { engine: route, localAgent };
	}

	/** Read a session's active runtime binding (`native` or `local:<engine>`). */
	async getSessionEngine(sessionId: string): Promise<{
		ok: true;
		sessionId: string;
		engine: "native" | string;
		localAgent: SessionLocalAgentInfo | null;
	}> {
		const live = this.#sessions.get(sessionId);
		const persisted = this.#store.load(sessionId);
		if (!live && !persisted) {
			throw new Error(`Unknown session: ${sessionId}`);
		}
		if (!live && !this.#settings) {
			await this.ensureRegistry().catch(() => {});
		}
		const header = persisted?.header as Record<string, unknown> | undefined;
		const info = this.#sessionLocalAgentInfo(sessionId, live, header);
		return {
			ok: true,
			sessionId,
			engine: info.engine,
			localAgent: info.localAgent,
		};
	}

	/** Switch a Workbench session's active runtime between `"native"` and any
	 *  detected/custom local agent runtime, persisting on the session header. */
	async setSessionEngine(params: {
		sessionId: string;
		engine?: string | null;
		engineId?: string | null;
		profileId?: string | null;
		modelId?: string | null;
		effort?: string | null;
	}): Promise<{
		ok: true;
		sessionId: string;
		engine: "native" | string;
		localAgent: SessionLocalAgentInfo | null;
		persisted?: boolean;
	}> {
		const { sessionId } = params;
		const live = this.#sessions.get(sessionId);
		const persisted = this.#store.load(sessionId);
		if (!live && !persisted) {
			throw new Error(`Unknown session: ${sessionId}`);
		}
		const header = (persisted?.header ?? live?.agentSession.sessionManager.getHeader()) as
			(Record<string, unknown> & { owner?: SessionOwner | null }) | undefined;
		const owner = header?.owner;
		if (owner?.kind === "bot") {
			throw new Error("Bot sessions inherit their runtime from bot settings; update the bot via bot.upsert");
		}
		if (owner?.kind === "group") {
			throw new Error("Group sessions do not support direct engine switching");
		}
		if (live && isLiveSessionBusy(live)) {
			throw new Error("Cannot switch session runtime while a turn is in progress — stop the current turn first");
		}

		const targetRoute = normalizeSessionEngineInput(params);
		const settings =
			live?.agentSession.settings ??
			this.#settings ??
			(
				await this.#discoveryFor(
					live?.cwd ?? (typeof header?.cwd === "string" && header.cwd ? header.cwd : this.cwd()),
					getAgentDir(),
					[],
				)
			).settings;

		if (targetRoute !== "native") {
			const customEntries = sanitizeCustomLocalAgents(settings.get("localAgents.custom"));
			const profileEntries = sanitizeLocalAgentProfiles(settings.get("localAgents.profiles"));
			validateEngineBinding(targetRoute, bindableEngines({ customEntries, profileEntries }));
		}

		const requestedEffort =
			params.effort === null
				? undefined
				: typeof params.effort === "string" && params.effort.trim()
					? params.effort.trim()
					: undefined;

		if (!live) {
			// History session: validate and persist on the header.
			if (targetRoute === "native") {
				const prevNative = typeof header?.previousNativeModel === "string" ? header.previousNativeModel : undefined;
				this.persistHeaderPatch(sessionId, {
					engine: null,
					...(prevNative ? { model: prevNative } : {}),
				});
				return { ok: true, sessionId, engine: "native", localAgent: null, persisted: true };
			}
			const resolved = this.#resolveLocalEngineModel(targetRoute, settings, `session "${sessionId}"`);
			const existingModel = typeof header?.model === "string" ? header.model : undefined;
			const savePrevNative =
				existingModel && !existingModel.startsWith(`${LOCAL_PROVIDER_ID}/`) ? existingModel : undefined;
			this.persistHeaderPatch(sessionId, {
				engine: targetRoute,
				model: `${LOCAL_PROVIDER_ID}/${resolved.model.id}`,
				...(requestedEffort ? { thinkingLevel: requestedEffort } : {}),
				...(savePrevNative ? { previousNativeModel: savePrevNative } : {}),
			});
			const info = this.#sessionLocalAgentInfo(sessionId, undefined, {
				...(header ?? {}),
				engine: targetRoute,
				...(requestedEffort ? { thinkingLevel: requestedEffort } : {}),
			});
			return { ok: true, sessionId, engine: info.engine, localAgent: info.localAgent, persisted: true };
		}

		// Live workbench session switch.
		await disposeLocalDriversForSession(live.agentSession.sessionId);
		if (targetRoute === "native") {
			const prevPattern =
				live.previousNativeModel ??
				(typeof header?.previousNativeModel === "string" ? header.previousNativeModel : undefined);
			const available = live.agentSession.getAvailableModels().filter(model => model.provider !== LOCAL_PROVIDER_ID);
			let restored = prevPattern ? parseModelPattern(prevPattern, available).model : undefined;
			if (!restored) {
				const defaultPattern = (settings.get("modelRoles") as { default?: unknown } | undefined)?.default;
				if (typeof defaultPattern === "string" && defaultPattern.trim()) {
					restored = parseModelPattern(defaultPattern.trim(), available).model;
				}
			}
			restored ??= available[0];
			live.engine = undefined;
			live.localEffort = undefined;
			if (restored) {
				await live.agentSession.setModelTemporary(restored);
				this.persistHeaderPatch(sessionId, {
					engine: null,
					model: `${restored.provider}/${restored.id}`,
				});
			} else {
				this.persistHeaderPatch(sessionId, { engine: null });
			}
			for (const send of live.subscribers.values()) {
				try {
					send({
						kind: "session-engine",
						seq: 0,
						payload: { sessionId, engine: "native", localAgent: null },
					} as never);
				} catch {
					// subscriber closed
				}
			}
			return { ok: true, sessionId, engine: "native", localAgent: null };
		}

		const resolved = this.#resolveLocalEngineModel(targetRoute, settings, `session "${sessionId}"`);
		const currentModel = live.agentSession.model;
		if (currentModel && currentModel.provider !== LOCAL_PROVIDER_ID) {
			live.previousNativeModel = `${currentModel.provider}/${currentModel.id}`;
		}
		live.engine = targetRoute;
		if (params.effort !== undefined) live.localEffort = requestedEffort;
		ensureLocalAcpApiRegistered();
		this.#armLocalAgentDriver({
			session: live.agentSession,
			approvals: live.approvals,
			cwd: live.cwd,
			route: targetRoute,
			settings,
			getEffort: () => live.localEffort?.trim() || undefined,
		});
		await live.agentSession.setModelTemporary(resolved.model);
		this.persistHeaderPatch(sessionId, {
			engine: targetRoute,
			model: `${LOCAL_PROVIDER_ID}/${resolved.model.id}`,
			...(live.previousNativeModel ? { previousNativeModel: live.previousNativeModel } : {}),
			...(requestedEffort ? { thinkingLevel: requestedEffort } : {}),
		});
		const info = this.#sessionLocalAgentInfo(sessionId, live, {
			...(header ?? {}),
			engine: targetRoute,
		});
		for (const send of live.subscribers.values()) {
			try {
				send({
					kind: "session-engine",
					seq: 0,
					payload: { sessionId, engine: info.engine, localAgent: info.localAgent },
				} as never);
			} catch {
				// subscriber closed
			}
		}
		return { ok: true, sessionId, engine: info.engine, localAgent: info.localAgent };
	}

	/** Sync model/effort/mode changes on an active local-agent session so
	 *  `session.setModel`, `session.setThinkingLevel`, and `session.setMode`
	 *  forward cleanly to the ACP driver instead of silently no-oping. */
	async syncLocalSessionModel(sessionId: string, modelId: string): Promise<boolean> {
		const live = this.#sessions.get(sessionId);
		if (!live?.engine) return false;
		const bindingId = localEngineIdOf(live.engine);
		if (!bindingId) return false;
		const trimmed = modelId.trim();
		const applied = trimmed ? await updateLocalSessionModel(live.agentSession.sessionId, trimmed) : false;
		const nextRoute = trimmed ? `local:${bindingId}/${trimmed}` : `local:${bindingId}`;
		live.engine = nextRoute;
		this.persistHeaderPatch(sessionId, { engine: nextRoute });
		const info = this.#sessionLocalAgentInfo(sessionId, live, undefined);
		for (const send of live.subscribers.values()) {
			try {
				send({
					kind: "session-engine",
					seq: 0,
					payload: { sessionId, engine: info.engine, localAgent: info.localAgent },
				} as never);
			} catch {
				// subscriber closed
			}
		}
		return applied;
	}

	async syncLocalSessionEffort(sessionId: string, level: string | undefined): Promise<boolean> {
		const live = this.#sessions.get(sessionId);
		if (!live?.engine) return false;
		live.localEffort = level;
		return updateLocalSessionEffort(live.agentSession.sessionId, level);
	}

	async syncLocalSessionMode(sessionId: string, modeId: string): Promise<boolean> {
		const live = this.#sessions.get(sessionId);
		if (!live?.engine) return false;
		return updateLocalSessionMode(live.agentSession.sessionId, modeId);
	}

	/** Forward a live permission-mode update to one local-agent session's driver. */
	async syncLocalSessionPermissionMode(sessionId: string, mode: unknown): Promise<boolean> {
		const live = this.#sessions.get(sessionId);
		if (!live?.engine) return false;
		return updateLocalSessionPermissionMode(live.agentSession.sessionId, mode);
	}

	/** After a global `tools.approvalMode` write, push each live local-agent
	 *  session's own effective mode (so bot lanes with overrides stay pinned). */
	async syncLocalSessionsPermissionMode(): Promise<void> {
		const tasks: Promise<boolean>[] = [];
		for (const live of this.#sessions.values()) {
			if (!live.engine) continue;
			tasks.push(
				updateLocalSessionPermissionMode(
					live.agentSession.sessionId,
					live.agentSession.settings.get("tools.approvalMode"),
				),
			);
		}
		if (tasks.length > 0) await Promise.allSettled(tasks);
	}

	/** 一个房间只有一条共享时间线：返回这条会话的 id，`null` 表示还没有。
	 *
	 *  判据与 bot 同一条——owner 标记，不是目录。房间会话与 bot 会话的区别只在
	 *  owner 的 kind，两者共用 session-lookup 的实现。 */
	findGroupSession(groupId: string): string | null {
		const owned = pickGroupSessions(this.#sessionOwners(), groupId);
		if (owned.length === 0) return this.#recoverDiskLaneSession("group", groupId);
		// Same pointer discipline as bots: the room's current part wins over
		// row order; pre-parts rooms fall back to the legacy first pick.
		try {
			const current = readGroup(groupId, this.agentDir())?.currentSessionId;
			if (current && owned.includes(current)) return current;
		} catch {
			// Identity unreadable — the owner scan below is the fallback.
		}
		return owned[0] ?? null;
	}

	/** Adopt an identity's first (or legacy pre-parts) session as its current
	 *  part pointer, when none is recorded yet OR when the recorded pointer
	 *  dangles (names a session the owner scan no longer finds — pruned,
	 *  deleted, or never landed). A dangling pointer that is never repaired
	 *  makes every cold entry mint a fresh conversation (#W419). A healthy
	 *  pointer to another owned part is left alone. Best-effort
	 *  bookkeeping: the owner scan remains the fallback either way. */
	#adoptCurrentPart(kind: "bot" | "group", id: string, sessionId: string): void {
		try {
			if (kind === "bot") {
				const ident = readBot(id, this.agentDir());
				if (!ident || ident.currentSessionId === sessionId) return;
				if (ident.currentSessionId && pickBotSessions(this.#sessionOwners(), id).includes(ident.currentSessionId)) {
					return;
				}
				setBotCurrentPart(id, null, sessionId, this.agentDir());
			} else {
				const ident = readGroup(id, this.agentDir());
				if (!ident || ident.currentSessionId === sessionId) return;
				if (
					ident.currentSessionId &&
					pickGroupSessions(this.#sessionOwners(), id).includes(ident.currentSessionId)
				) {
					return;
				}
				setGroupCurrentPart(id, null, sessionId, this.agentDir());
			}
		} catch {
			// pointer write failed — the owner scan remains the fallback
		}
	}

	/** Begin a bot's next conversation part (see {@link #startNewPart}). */
	async startNewBotPart(
		botId: string,
		reason: PartSwitchReason = "manual",
	): Promise<{ ok: true; sessionId: string; archivedSessionId: string | null } | { ok: false; reason: string }> {
		return this.#startNewPart("bot", botId, reason);
	}

	/** Begin a room's next timeline part (see {@link #startNewPart}). */
	async startNewGroupPart(
		groupId: string,
		reason: PartSwitchReason = "manual",
	): Promise<{ ok: true; sessionId: string; archivedSessionId: string | null } | { ok: false; reason: string }> {
		return this.#startNewPart("group", groupId, reason);
	}

	/**
	 * Begin an identity's next conversation part: archive the current
	 * session (it stays whole and searchable), mint a fresh one under the
	 * same identity, flip the current pointer, and seed it with a handoff
	 * pack. Refused while the current part is streaming or has pending
	 * approvals — a part switch happens between turns, never through one.
	 * When the identity has no session yet this is just its first creation.
	 */
	async #startNewPart(
		kind: "bot" | "group",
		id: string,
		reason: PartSwitchReason,
	): Promise<{ ok: true; sessionId: string; archivedSessionId: string | null } | { ok: false; reason: string }> {
		const bot = kind === "bot" ? readBot(id, this.agentDir()) : null;
		const group = kind === "group" ? readGroup(id, this.agentDir()) : null;
		const ident = bot ?? group;
		if (!ident) return { ok: false, reason: kind === "bot" ? "unknown-bot" : "unknown-group" };
		const currentId = kind === "bot" ? this.findBotSession(id) : this.findGroupSession(id);
		if (!currentId) {
			const { sessionId } = await this.createSession(kind === "bot" ? { botId: id } : { groupId: id });
			return { ok: true, sessionId, archivedSessionId: null };
		}
		const live = this.#sessions.get(currentId);
		if (live?.agentSession.isStreaming) return { ok: false, reason: "busy" };
		if (
			live &&
			(live.approvals.pending.size > 0 ||
				live.approvals.pendingAsks.size > 0 ||
				live.approvals.pendingSecrets.size > 0)
		) {
			return { ok: false, reason: "pending-approval" };
		}
		// Clearing/archiving a bot chat drops its background helpers: stop the
		// runs, discard their hidden transcripts and cards. The new part starts
		// with no inherited helper cards.
		if (kind === "bot") await this.#cleanupHelpersForParent(currentId);

		let entries: readonly unknown[] = [];
		try {
			entries = live
				? live.agentSession.sessionManager.getBranch()
				: (((await this.snapshot(currentId)) as { entries?: unknown[] } | null)?.entries ?? []);
		} catch {
			// Handoff is best-effort: memory continuity does not depend on it.
		}

		const { sessionId: newId } =
			kind === "bot"
				? await this.#createSessionNow({ botId: id }, bot)
				: await this.#createSessionNow({}, null, group);
		if (kind === "bot") setBotCurrentPart(id, currentId, newId, this.agentDir());
		else setGroupCurrentPart(id, currentId, newId, this.agentDir());
		const newLive = this.#sessions.get(newId);
		if (newLive) {
			const parts =
				kind === "bot"
					? (readBot(id, this.agentDir())?.parts ?? [])
					: (readGroup(id, this.agentDir())?.parts ?? []);
			const pack = buildPartHandoff(entries as never, {
				botName: ident.name,
				partIndex: parts.length + 1,
				reason,
			});
			try {
				const handoffDetails = { fromSessionId: currentId, reason };
				newLive.agentSession.sessionManager.appendCustomMessageEntry(
					PART_HANDOFF_CUSTOM_TYPE,
					pack,
					false,
					handoffDetails,
				);
				newLive.agentSession.agent.appendMessage({
					role: "custom",
					customType: PART_HANDOFF_CUSTOM_TYPE,
					content: pack,
					display: false,
					details: handoffDetails,
					timestamp: Date.now(),
				});
			} catch {
				// The pack is advisory; the part is already the identity's current.
			}
		}
		if (kind === "bot") this.#onBotsChanged?.();
		return { ok: true, sessionId: newId, archivedSessionId: currentId };
	}

	/** Pending auto part-switch timers, one per identity. */
	readonly #partTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; force: boolean }>();
	/** Owner (bot/group) per live session, cached at agent_start so per-tool
	 *  checks never rebuild a view snapshot. */
	readonly #partOwners = new Map<string, { kind: "bot" | "group"; id: string }>();
	/** Sessions that touched the hard context line mid-run: their agent_end
	 *  steward check switches without asking the judge. */
	readonly #partForceSwitch = new Set<string>();
	/** Deferred code-mode hot-switches queued while a bot session was busy. */
	readonly #pendingCodeModes = new Map<string, BotCodeMode>();
	/** Latest global `bots.codeMode` written via `settings.set`, so detached
	 *  per-session clones created for bot lanes stay in sync on refresh. */
	#globalCodeMode: BotCodeMode | undefined = undefined;

	readonly #ownerUsageBackfillPromises = new Map<string, Promise<void>>();

	/** Resolve (and cache) a live session's part-switching owner, if any.
	 *  `persistHeaderPatch` writes `owner` into `#store` without mutating
	 *  `live.view.snapshot().header`, so fall back to the persisted header
	 *  when the live view carries no owner. */
	#cachePartOwner(live: LiveSession, sessionId: string): { kind: "bot" | "group"; id: string } | null {
		const cached = this.#partOwners.get(sessionId);
		if (cached) return cached;
		try {
			const liveOwner = (live.view.snapshot().header as { owner?: SessionOwner })?.owner;
			const owner =
				liveOwner?.kind === "bot" || liveOwner?.kind === "group"
					? liveOwner
					: (this.#store.loadHeader(sessionId) as { owner?: SessionOwner } | undefined)?.owner;
			if (owner?.kind === "bot" || owner?.kind === "group") {
				const entry = { kind: owner.kind, id: owner.id };
				this.#partOwners.set(sessionId, entry);
				return entry;
			}
		} catch {
			// Owner resolution is advisory housekeeping.
		}
		return null;
	}

	/** One-time idempotent backfill for bot/group sessions whose turns were
	 *  recorded as `workbench` before `#cachePartOwner` read `#store`. */
	async ensureOwnerUsageBackfilled(ledgerPath?: string): Promise<void> {
		const BACKFILL_KEY = "bot_owner_backfill_v1";
		const ledger = usageLedgerFor(ledgerPath);
		if (ledger.hasMeta(BACKFILL_KEY)) return;
		const cacheKey = ledgerPath ?? "__default__";
		const existing = this.#ownerUsageBackfillPromises.get(cacheKey);
		if (existing) return existing;
		const task = (async () => {
			try {
				const ownedBySession = new Map<string, { kind: "bot" | "group"; id: string }>();
				for (const { sessionId, owner } of this.#sessionOwners()) {
					if (owner?.kind === "bot" || owner?.kind === "group") {
						ownedBySession.set(sessionId, { kind: owner.kind, id: owner.id });
					}
				}
				for (const bot of listBots(this.agentDir())) {
					if (bot.currentSessionId && !ownedBySession.has(bot.currentSessionId)) {
						ownedBySession.set(bot.currentSessionId, { kind: "bot", id: bot.id });
					}
				}
				if (ownedBySession.size === 0) {
					ledger.backfillOwnedUsage(BACKFILL_KEY, []);
					return;
				}
				const { listAllSessions } = await import("../session/session-listing");
				const allSessions = await listAllSessions();
				const records: UsageLedgerRecord[] = [];
				for (const session of allSessions) {
					const owner = ownedBySession.get(session.id);
					if (!owner || !session.path) continue;
					try {
						const raw = fs.readFileSync(session.path, "utf8");
						for (const line of raw.split("\n")) {
							if (!line.trim()) continue;
							try {
								const row = usageRowForEntry(JSON.parse(line), owner);
								if (row) records.push(row);
							} catch {
								// Skip malformed journal lines.
							}
						}
					} catch {
						// Skip unreadable transcript files.
					}
				}
				ledger.backfillOwnedUsage(BACKFILL_KEY, records);
			} finally {
				this.#ownerUsageBackfillPromises.delete(cacheKey);
			}
		})();
		this.#ownerUsageBackfillPromises.set(cacheKey, task);
		return task;
	}

	/** Schedule a context-threshold part steward check after a quiet beat: a
	 *  new run starting in the meantime (goal continuation, a fresh user
	 *  message) cancels by changing what is current or streaming again —
	 *  both are re-checked when the timer fires. */
	#schedulePartSwitch(kind: "bot" | "group", id: string, fromSessionId: string, force: boolean): void {
		const key = `${kind}:${id}`;
		const existing = this.#partTimers.get(key);
		if (existing) clearTimeout(existing.timer);
		const timer = setTimeout(() => {
			this.#partTimers.delete(key);
			void this.#runPartSteward(kind, id, fromSessionId, force).catch(() => {
				// Auto-switch is housekeeping; a failure leaves the part as-is.
			});
		}, 1500);
		timer.unref?.();
		this.#partTimers.set(key, { timer, force });
	}

	/** The steward itself: at the hard line switch unconditionally; between
	 *  the water mark and the hard line let the judge decide — settle →
	 *  switch, still-in-flight → compact in place (and switch only if that
	 *  still leaves the part pinned at the hard line). Judge failure at
	 *  idle defaults to switch, the reference steward's failure default. */
	async #runPartSteward(kind: "bot" | "group", id: string, fromSessionId: string, force: boolean): Promise<void> {
		const currentId = kind === "bot" ? this.findBotSession(id) : this.findGroupSession(id);
		if (currentId !== fromSessionId) return;
		const live = this.#sessions.get(fromSessionId);
		if (!live || live.agentSession.isStreaming) return;
		const usage = live.agentSession.getContextUsage();
		if (!usage || usage.percent < BOT_PART_SWITCH_PERCENT) return;
		if (usage.percent >= BOT_PART_HARD_PERCENT || force) {
			await this.#startNewPart(kind, id, "context");
			return;
		}
		let verdict: "switch" | "compact" | null = null;
		try {
			verdict = await judgeBotPartAction(live.agentSession.sessionManager.getBranch(), {
				settings: live.agentSession.settings,
				registry: live.agentSession.modelRegistry,
				sessionId: fromSessionId,
			});
		} catch {
			verdict = null;
		}
		if (verdict === "compact") {
			try {
				// The configured compaction method order governs (soft/remote, or
				// snapcompact when the user opted into image archiving) — the
				// steward only decides THAT compaction happens, not how.
				await live.agentSession.compact();
			} catch {
				// Compaction failed: fall through to the switch below only when
				// still pinned high; otherwise the next agent_end re-checks.
			}
			const after = live.agentSession.getContextUsage();
			if (after && after.percent >= BOT_PART_HARD_PERCENT) {
				await this.#startNewPart(kind, id, "context");
			}
			return;
		}
		await this.#startNewPart(kind, id, "context");
	}

	/** Erase one identity scope's memory store (`bot:<id>` / `group:<id>`),
	 *  through the active backend's own clear — the same derivation the
	 *  runtime wrote with, so panel and agent never disagree about which
	 *  store that was. Best-effort by contract of the callers: a backend that
	 *  refuses must not resurrect a deleted identity. */
	async #clearScopeMemory(scope: string, cwd: string): Promise<void> {
		const { memoryDirectoryFor } = await import("../memory-backend/memory-directory");
		const scopedDir = memoryDirectoryFor(cwd, scope);
		if (scope.startsWith("bot:") || scope.startsWith("group:")) {
			const { musememBackend } = await import("../memory-backend/musemem-backend");
			await musememBackend.clear(this.agentDir(), scopedDir);
			return;
		}
		const settings = this.settings();
		if (!settings) return;
		const { resolveMemoryBackend } = await import("../memory-backend/resolve");
		const backend = await resolveMemoryBackend(settings);
		await backend.clear(this.agentDir(), scopedDir);
	}

	/** Clear a deleted room's scoped memory. Public for the group service's
	 *  delete path, which reaches the host through a dep like everything else. */
	async clearGroupMemory(groupId: string): Promise<void> {
		await this.#clearScopeMemory(`group:${groupId}`, groupWorkspaceDir(groupId, this.agentDir()));
	}

	/** The routine disabler the daemon wires to its schedule service: the
	 *  cron store lives there, so the host gets a provider rather than
	 *  reaching into another instance's state (the scheduled-task chain). */
	#botRoutineDisabler: ((botId: string) => number) | null = null;
	setBotRoutineDisabler(fn: (botId: string) => number): void {
		this.#botRoutineDisabler = fn;
	}
	/** Routines delivering into a deleted group's sessions (#W270): same
	 *  provider shape as the bot disabler above — the schedule service
	 *  owns the cron store and stops those tasks (visible, reversible). */
	#groupRoutineDisabler: ((sessionIds: readonly string[]) => number) | null = null;
	setGroupRoutineDisabler(fn: (sessionIds: readonly string[]) => number): void {
		this.#groupRoutineDisabler = fn;
	}

	/** Every timeline session a group names: the owner-scan set plus the
	 *  recorded current/archived parts. Deleting a group must take ALL of
	 *  them (#W270, dsbot deleteRoom collects current + parts + segments);
	 *  the singular finder only ever sees the current part. */
	#allGroupSessionIds(group: GroupIdentity): string[] {
		const ids = new Set<string>();
		for (const sessionId of pickGroupSessions(this.#sessionOwners(), group.id)) ids.add(sessionId);
		if (group.currentSessionId) ids.add(group.currentSessionId);
		for (const sessionId of group.parts ?? []) ids.add(sessionId);
		return [...ids];
	}

	/**
	 * Delete a group with its whole footprint (#W270, dsbot deleteRoom
	 * parity): streaming sessions refuse BEFORE anything mutates, routines
	 * delivering into its sessions are disabled, every part session is
	 * torn down, scoped memory cleared, the group record removed, and
	 * other windows refresh via the bots-changed ride. Both delete faces
	 * (the bot tool's permission-checked path and the human RPC) land
	 * here; callers keep their own permission rules. A manual delete of a
	 * DM room deletes it whole by design (the survivor-keep rule applies
	 * only when a BOT is deleted, #W260).
	 */
	async deleteGroupEverywhere(groupId: string): Promise<{ name: string }> {
		const dir = this.agentDir();
		const group = readGroup(groupId, dir);
		if (!group) throw new Error(`unknown group "${groupId}"`);
		const sessionIds = this.#allGroupSessionIds(group);
		for (const sessionId of sessionIds) {
			const live = this.get(sessionId);
			if (live && (live.view.snapshot().state.isStreaming || live.agentSession.isStreaming)) {
				throw new Error("Cannot delete the session while streaming.");
			}
		}
		try {
			this.#groupRoutineDisabler?.(sessionIds);
		} catch (error) {
			logger.warn("group delete: disabling routines failed", { groupId, error: String(error) });
		}
		for (const sessionId of sessionIds) await this.deleteSession(sessionId);
		await this.clearGroupMemory(groupId).catch(error => {
			logger.warn("group delete: clearing memory failed", { groupId, error: String(error) });
		});
		deleteGroup(groupId, dir);
		this.#onBotsChanged?.();
		return { name: group.name };
	}

	/**
	 * Delete a bot with its whole footprint — the alignment the references
	 * promise when they say "delete": every session it owns (branches
	 * included), its routines disabled (visible, reversible, never firing
	 * into nothing), its scoped memory cleared, delegation records naming
	 * it removed, group memberships scrubbed (a room it alone populated
	 * goes with it, session included), its daemon-assigned workspace
	 * removed, then the identity itself. An explicit workspace — possibly
	 * the person's own project — is never touched.
	 *
	 * A streaming session anywhere in scope refuses BEFORE anything is
	 * mutated: the precheck is the whole set's, so a delete either happens
	 * completely or not at all. Memory/routine/file scrubs after the
	 * sessions are best-effort (logged): refusing mid-scrub would strand a
	 * half-deleted bot the person can neither open nor re-delete cleanly.
	 */
	async deleteBotEverywhere(botId: string): Promise<{ name: string }> {
		const dir = this.agentDir();
		const identity = readBot(botId, dir);
		if (!identity) throw new Error(`unknown bot "${botId}"`);
		if (identity.main === true) throw new Error("the main bot cannot be deleted");
		const groups = listGroups(dir);
		const doomedGroups = groups.filter(group => group.memberIds.includes(botId) && group.memberIds.length === 1);
		const doomedGroupIds = new Set(doomedGroups.map(group => group.id));
		const sessionIds = this.findBotSessions(botId);
		// Doomed groups lose EVERY part session, not just the current one
		// (#W270): archived parts would otherwise orphan in the journal.
		const groupSessionIds = doomedGroups.flatMap(group => this.#allGroupSessionIds(group));
		for (const sessionId of [...sessionIds, ...groupSessionIds]) {
			const live = this.get(sessionId);
			if (live && (live.view.snapshot().state.isStreaming || live.agentSession.isStreaming)) {
				throw new Error("Cannot delete the session while streaming.");
			}
		}
		// Background helpers of a deleted bot go with it, including any helper
		// whose parent session is not in the current/archived part set.
		await this.#cleanupHelpersForBot(botId);
		try {
			this.#botRoutineDisabler?.(botId);
		} catch (error) {
			logger.warn("bot delete: disabling routines failed", { botId, error: String(error) });
		}
		for (const sessionId of sessionIds) await this.deleteSession(sessionId);
		for (const sessionId of groupSessionIds) await this.deleteSession(sessionId);
		const botCwd = identity.workspace?.trim() || botWorkspaceDir(botId, dir);
		await this.#clearScopeMemory(`bot:${botId}`, botCwd).catch(error => {
			logger.warn("bot delete: clearing memory failed", { botId, error: String(error) });
		});
		try {
			deleteBotWorks(botId, dir);
		} catch (error) {
			logger.warn("bot delete: scrubbing works failed", { botId, error: String(error) });
		}
		for (const group of groups) {
			if (!group.memberIds.includes(botId)) continue;
			if (doomedGroupIds.has(group.id)) {
				deleteGroup(group.id, dir);
				await this.clearGroupMemory(group.id).catch(error => {
					logger.warn("bot delete: clearing doomed group memory failed", {
						groupId: group.id,
						error: String(error),
					});
				});
				continue;
			}
			const memberIds = group.memberIds.filter(id => id !== botId);
			const next: GroupIdentity = { ...group, memberIds, adminIds: adminsOf({ ...group, memberIds }) };
			// Scrub dangling references to the deleted bot (#W258 G1). The
			// goal's creator ref clears; a run the deleted bot coordinated
			// passes to the first admin (else first remaining member — a
			// non-doomed group always has one). Task board: the deleted
			// bot's in-flight/pending rows stay as unassigned work
			// (doing reverts to open, awaiting re-dispatch), its completed
			// rows leave the board, and creator refs clear on kept rows.
			// Todos carry no bot reference (GroupTodo has no owner field),
			// so there is nothing to scrub there.
			if (next.goal?.byBotId === botId) next.goal = { ...next.goal, byBotId: undefined };
			if (next.goalRun?.coordinatorBotId === botId) {
				const successor = next.adminIds?.[0] ?? memberIds[0];
				next.goalRun = successor ? { ...next.goalRun, coordinatorBotId: successor } : undefined;
			}
			if (next.tasks) {
				next.tasks = next.tasks.flatMap(task => {
					const owned = task.botId === botId;
					const created = task.byBotId === botId;
					if (!owned && !created) return [task];
					if (owned && task.status === "done") return [];
					return [
						{
							...task,
							...(owned
								? { botId: undefined, ...(task.status === "doing" ? { status: "open" as const } : {}) }
								: {}),
							...(created ? { byBotId: undefined } : {}),
						},
					];
				});
			}
			next.responder = responderOf(next);
			writeGroup(next, dir);
		}
		if (!identity.workspace?.trim()) {
			await removeWithRetries(botWorkspaceDir(botId, dir)).catch(error => {
				logger.warn("bot delete: removing default workspace failed", { botId, error: String(error) });
			});
		}
		deleteBot(botId, dir);
		return { name: identity.name };
	}

	/** 房间最后说了什么，用于列表预览。与 botActivity 同源同形。 */
	groupActivity(groupId: string): { text: string; working: boolean; updatedAt: number } | null {
		const sessionId = this.findGroupSession(groupId);
		if (!sessionId) return null;
		const live = this.#sessions.get(sessionId);
		const agentSession = live?.agentSession as { isStreaming?: boolean } | undefined;
		const working = live?.pauseGate.paused === true ? false : (agentSession?.isStreaming ?? false);
		const messages = this.#store.messagesFor(sessionId, 20, true);
		let text = "";
		let updatedAt = 0;
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index] as { role?: string; content?: unknown; timestamp?: number } | undefined;
			if (message?.role !== "assistant") continue;
			const flat = typeof message.content === "string" ? message.content : "";
			if (!flat.trim()) continue;
			text = flat.replace(/\s+/g, " ").trim().slice(0, 160);
			updatedAt = message.timestamp ?? 0;
			break;
		}
		return text || working ? { text, working, updatedAt } : null;
	}

	/**
	 * 房间轮次：让一个成员在自己的会话里跑一轮，返回它说的话。
	 *
	 * 「自己的会话」是 A 方案的实质：成员的人格、模型、工作目录、工具权限全都
	 * 还是它自己的，房间只接收它说的话。若改成在房间会话里直接跑，切换成员就要
	 * 中途换模型与人格，而人格是会话级注入的——一条 transcript 里会混进两个人的
	 * 说明。
	 *
	 * 等待这一轮结束，因为房间要按顺序写回发言；并发会让两条回复互相穿插。
	 * 成员的回复从它自己的会话 transcript 里取最后一条 assistant 文本，而不是
	 * 靠事件流旁听：旁听要管理订阅生命周期，而会话本身就是权威。
	 */
	async runRoomMemberTurn(input: {
		botId: string;
		groupId: string;
		roomSessionId: string;
		text: string;
		images?: ImageContent[];
		/** Why this member is answering: it was named, picked, or the room's
		 *  default rule reached it. */
		addressed?: "mentioned" | "picked" | "default" | "all";
	}): Promise<string | null> {
		const imageSig =
			input.images && input.images.length > 0
				? `\u0000${createHash("sha256")
						.update(JSON.stringify(input.images.map(image => [image.mimeType, image.data])))
						.digest("hex")}`
				: "";
		const key = `${input.botId}\u0000${input.groupId}\u0000${input.text}${imageSig}`;
		const pending = this.#roomMemberTurnDeliveries.get(key);
		if (pending) return pending;
		const previous = this.#roomMemberTurnTails.get(input.botId) ?? Promise.resolve();
		const run = previous.catch(() => {}).then(() => this.#runRoomMemberTurnOnce(input));
		let tracked: Promise<string | null>;
		tracked = run.finally(() => {
			if (this.#roomMemberTurnDeliveries.get(key) === tracked) this.#roomMemberTurnDeliveries.delete(key);
		});
		const tail = tracked.then(
			() => undefined,
			() => undefined,
		);
		this.#roomMemberTurnTails.set(input.botId, tail);
		void tail.finally(() => {
			if (this.#roomMemberTurnTails.get(input.botId) === tail) this.#roomMemberTurnTails.delete(input.botId);
		});
		this.#roomMemberTurnDeliveries.set(key, tracked);
		return tracked;
	}

	/** Wait until the member is not streaming before delivering an internal
	 *  room prompt. Room turns are not user input: they must never enter the
	 *  user steering/follow-up queue or interrupt an in-progress tool call. */
	async #waitForRoomMemberIdle(live: LiveSession, botId: string): Promise<void> {
		const session = live.agentSession;
		if (session.isStreaming !== true) return;
		const deadline = Date.now() + (this.#options.botQueuedReplyTimeoutMs ?? BOT_QUEUED_REPLY_TIMEOUT_MS);
		let nextWaitForIdleAt = 0;
		while (session.isStreaming === true) {
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				throw new Error(`bot ${botId} is busy and did not become idle before the room turn could run`);
			}
			const now = Date.now();
			if (typeof session.waitForIdle === "function" && now >= nextWaitForIdleAt) {
				nextWaitForIdleAt = now + 250;
				await Promise.race([
					Promise.resolve(session.waitForIdle()).catch(() => undefined),
					Bun.sleep(Math.min(remaining, 50)),
				]);
			} else {
				await Bun.sleep(Math.min(remaining, 25));
			}
			// waitForIdle() can resolve before a freshly started prompt has
			// actually entered the agent loop; yield a macrotask so timers and
			// that setup can run instead of spinning in a microtask loop.
			if (session.isStreaming === true) await Bun.sleep(Math.min(remaining, 10));
		}
	}

	async #runRoomMemberTurnOnce(input: {
		botId: string;
		groupId: string;
		roomSessionId: string;
		text: string;
		images?: ImageContent[];
		addressed?: "mentioned" | "picked" | "default" | "all";
	}): Promise<string | null> {
		// The member's own session, created on first use — same idempotent
		// contract the bot lane relies on.
		const { sessionId } = await this.createSession({ botId: input.botId });
		const live = this.get(sessionId) ?? (await this.activate(sessionId));
		if (!live) throw new Error(`bot ${input.botId} has no session to speak in`);
		// The room's context travels with the prompt: a member answers in its own
		// voice but must know what the room is and who else is in it.
		const room = readGroup(input.groupId, this.agentDir());
		const context = room
			? [
					isDirectRoom(room)
						? `[房间「${room.name}」] 你正在一个两人私聊房间里，对方成员也会看到这条消息。`
						: `[房间「${room.name}」] 你正在一个群聊里，其他成员也会看到这条消息。`,
					...(room.bulletin ? [`房间说明：${room.bulletin}`] : []),
					...(room.goal && room.goal.status !== "done"
						? [`房间目标（${room.goal.status === "paused" ? "已暂停" : "进行中"}）：${room.goal.objective}`]
						: []),
					...((): string[] => {
						// The shared list rides along (open items only, capped):
						// members maintain it through group_todo, and a member
						// answering blind to the room's own checklist would
						// quietly fork the plan. Completed rows stay out — the
						// person sees them in the pane; the turn needs the work.
						const open = (room.todos ?? []).filter(todo => todo.done !== true);
						if (open.length === 0) return [];
						const shown = open.slice(0, 20);
						const lines = shown.map(todo => `- ${todo.text.slice(0, 200)}`).join("\n");
						return [
							`房间共享待办（未完成 ${open.length} 项${open.length > shown.length ? `，仅列前 ${shown.length} 项` : ""}，用 group_todo 维护）：\n${lines}`,
						];
					})(),
					...((): string[] => {
						// The task board rides along beside the to-dos (open and
						// in-progress only, capped): who carries what is room
						// state every member should see before answering —
						// maintained through group_task, progress included.
						const open = (room.tasks ?? []).filter(task => task.status !== "done");
						if (open.length === 0) return [];
						const nameOf = (botId: string): string =>
							listBots(this.agentDir()).find(bot => bot.id === botId)?.name ?? botId;
						const shown = open.slice(0, 20);
						const lines = shown
							.map(task => {
								const mark = task.status === "doing" ? "[进行中]" : "[未开始]";
								const who = task.botId ? `（@${nameOf(task.botId)}）` : "（未派）";
								const progress = task.progress ? ` — 进度：${task.progress.slice(0, 200)}` : "";
								return `- ${mark} ${task.title.slice(0, 200)}${who}${progress}`;
							})
							.join("\n");
						return [
							`房间任务板（未完成 ${open.length} 项${open.length > shown.length ? `，仅列前 ${shown.length} 项` : ""}，用 group_task 维护）：\n${lines}`,
						];
					})(),
					// Why this member, said in one line the model can act on. An @
					// names ONE member and expects that member to answer; the
					// room's default rule reaches whoever it reaches. Collapsing
					// the two leaves a named member unable to tell it was addressed.
					...(input.addressed === "mentioned" || input.addressed === "picked"
						? ["这一条直接点名了你，请由你回答。"]
						: input.addressed === "all"
							? ["这一条 @ 了全体成员，请由你回答。"]
							: []),
					"",
				].join(String.fromCharCode(10))
			: "";
		const promptText = `${context}${input.text}`;
		const deadline = Date.now() + (this.#options.botQueuedReplyTimeoutMs ?? BOT_QUEUED_REPLY_TIMEOUT_MS);
		let reply = "";
		for (;;) {
			await this.#waitForRoomMemberIdle(live, input.botId);
			const before = this.#store.messagesFor(sessionId, 1, true).at(-1) as { seq?: number } | undefined;
			const baseline = typeof before?.seq === "number" ? before.seq : -1;
			try {
				// Hidden developer turn, not a user prompt: developer messages are
				// skipped by the transcript, never enter the user queue, and never
				// steer/interrupt the member's current work. Idle prompts await the
				// full turn here, so the newest assistant text after baseline is
				// this turn's answer.
				await live.agentSession.prompt(promptText, {
					expandPromptTemplates: false,
					synthetic: true,
					...(input.images && input.images.length > 0 ? { images: input.images } : {}),
				});
				reply = this.#lastAssistantReplyAfter(sessionId, baseline);
				break;
			} catch (error) {
				// A turn can start between the idle check and the prompt call; retry
				// on AgentBusyError until the bounded deadline instead of queueing
				// user input.
				const busy = error instanceof Error && error.name === "AgentBusyError";
				if (!busy || Date.now() >= deadline) throw error;
			}
		}
		return reply || null;
	}

	/**
	 * 往房间时间线写一条消息。
	 *
	 * `sendCustomMessage` 而不是 `sendUserMessage`：后者会触发一轮模型调用，
	 * 而这里只是「把已经发生的事记下来」。房间本身不该为一句话跑一次模型。
	 */
	async appendRoomMessage(
		roomSessionId: string,
		message: {
			speaker: { kind: "person" } | { kind: "bot"; botId: string };
			text: string;
			images?: ImageContent[];
		},
		options?: { history?: boolean },
	): Promise<void> {
		const live = this.get(roomSessionId) ?? (await this.activate(roomSessionId));
		if (!live) throw new Error("the room has no session to write to");
		const name =
			message.speaker.kind === "bot"
				? (botNameForListing(message.speaker.botId, this.agentDir()) ?? message.speaker.botId)
				: "";
		const content =
			message.images && message.images.length > 0
				? [...(message.text ? [{ type: "text" as const, text: message.text }] : []), ...message.images]
				: message.text;
		// `sendCustomMessage` persists the entry and emits message_start/_end as
		// external events; the host's session event handler applies those to the
		// live view and the journal exactly once. Projecting a second custom
		// message_start here duplicated every room line in the live transcript
		// (the persisted snapshot kept one copy, the live view two).
		await live.agentSession.sendCustomMessage(
			{
				customType: "room-message",
				content,
				display: true,
				details: {
					speakerKind: message.speaker.kind,
					...(message.speaker.kind === "bot" ? { botId: message.speaker.botId } : {}),
					name,
				},
			},
			// No turn: this is a record, not a prompt.
			{ triggerTurn: false },
		);
		// Chat triggers (#W249): a bot line that just landed in the room is
		// offered to the schedule service (its chat triggers decide). The
		// hook is fire-and-forget — a broken sink must never break appends.
		// A line recovered from history was already lived; replaying it must not
		// re-fire schedule chat triggers as if it just happened.
		if (!options?.history && message.speaker.kind === "bot" && this.#chatEventSink) {
			try {
				const group = listGroups(this.agentDir()).find(entry => this.findGroupSession(entry.id) === roomSessionId);
				this.#chatEventSink({
					roomId: group?.id ?? roomSessionId,
					...(group?.name ? { roomName: group.name } : {}),
					speakerBotId: message.speaker.botId,
					speakerName: name,
					text: message.text,
					at: Date.now(),
				});
			} catch {
				// Scheduling must never fail the message it observed.
			}
		}
	}

	/**
	 * 决策服务：`auto` 规则问它「这条消息该谁答」。
	 *
	 * 这里只有「有没有配决策服务」这一个判断；具体问谁、怎么问属于
	 * `groups/decider.ts`。没配就返回 null，GroupService 自己回落到房间的
	 * fallback —— 群聊不因为决策服务缺席而停摆。
	 */
	async decideGroupResponder(input: {
		group: GroupIdentity;
		members: { id: string; name: string }[];
		text: string;
	}): Promise<string | null> {
		// The room's own session is the model host: its registry and credentials
		// are already resolved, and a decision is one prompt — no session of its
		// own is worth minting for it.
		// The endpoint comes from the room's own settings so a configured gateway
		// is what this machine uses; the key stays on the environment, because it
		// is a credential and the settings file is plain text.
		const settings = this.#settingsForGroupRoom(input.group.id);
		const decider = groupDecider(process.env, {
			model: prompt => this.#decideWithRoomModel(prompt, input.group.id),
			...(settings ? { endpoint: settings } : {}),
		});
		if (!decider) return null;
		return decider.chooseResponder(input);
	}

	/**
	 * One decision prompt through the room's model stack.
	 *
	 * A room has a session the moment it has been opened; before that there is
	 * nothing to route yet, so a missing session is "no answer" rather than a
	 * reason to create one (creating a session to decide who answers the first
	 * message would open the room before the message does).
	 */
	/** The configured decision endpoint, read from the room's own session. */
	#settingsForGroupRoom(groupId: string): string | undefined {
		const sessionId = this.findGroupSession(groupId);
		if (!sessionId) return undefined;
		const live = this.get(sessionId);
		const settings = live?.agentSession?.settings as { get?: (key: string) => unknown } | undefined;
		const value = settings?.get?.("groups.deciderEndpoint");
		return typeof value === "string" && value.trim() ? value.trim() : undefined;
	}

	async #decideWithRoomModel(prompt: string, groupId: string): Promise<string | null> {
		const sessionId = this.findGroupSession(groupId);
		if (!sessionId) return null;
		const live = this.get(sessionId) ?? (await this.activate(sessionId).catch(() => undefined));
		const session = live?.agentSession as
			| {
					modelRegistry?: unknown;
					settings?: unknown;
					model?: unknown;
			  }
			| undefined;
		if (!session?.modelRegistry || !session.settings) return null;
		const { decideGroupRoute } = await import("../groups/model-decide");
		return decideGroupRoute({
			prompt,
			registry: session.modelRegistry as never,
			settings: session.settings as never,
			sessionId,
			// The room's own model, so an unconfigured `auto` room still decides:
			// `pickDeciderModel` falls back to it, and without it every room with
			// no `groups.deciderModel` set would silently abstain on every message.
			...(session.model ? { currentModel: session.model as never } : {}),
		});
	}

	/**
	 * Reactivate a history session (idle-closed or pre-restart): bind a fresh
	 * AgentSession to the persisted SDK transcript, then re-attach the daemon
	 * journal/materialized view so the session streams and accepts sends
	 * again. Throws `Unknown session` when no transcript exists.
	 */
	async activate(sessionId: string): Promise<LiveSession> {
		const inFlight = this.#activating.get(sessionId);
		if (inFlight) return inFlight;
		const pending = this.#doActivate(sessionId).finally(() => this.#activating.delete(sessionId));
		this.#activating.set(sessionId, pending);
		return pending;
	}

	async #doActivate(sessionId: string): Promise<LiveSession> {
		const cwd = this.#options.cwd ?? process.cwd();
		// Same resolution the CLI `--continue <id>` uses: the local session
		// dir first, then a global scan — covers daemons restarted from a
		// different cwd. Lazy import: session-listing pulls the full session
		// scan machinery, which the daemon doesn't need at boot.
		const { resolveResumableSession } = await import("../session/session-listing");
		const match = await resolveResumableSession(sessionId, cwd);
		if (!match) throw new Error(`Unknown session: ${sessionId}`);
		// Lazy import: SessionManager is the interactive runtime's manager —
		// only resume paths need it (same rationale as createSession's SDK).
		const { SessionManager } = await import("../session/session-manager");
		const { createAgentSession } = await import("../sdk");
		const resumeCwd = match.session.cwd || cwd;
		const persistedBeforeOpen = this.#store.load(sessionId);
		const persistedHeaderOwnerBeforeOpen = (
			persistedBeforeOpen?.header as { owner?: SessionOwner | null } | undefined
		)?.owner;
		const inferredActivation = inferSessionOwnership(
			{ id: sessionId, cwd: resumeCwd, kind: match.session.kind, owner: match.session.owner },
			this.#ownershipContext(),
		);
		const discoveryOwner: SessionOwner | null = persistedHeaderOwnerBeforeOpen ?? inferredActivation.owner;
		// Open, discovery, and pause rehydration are independent reads — run
		// them concurrently so first-send latency is max(open, discovery)
		// instead of their sum. Discovery is the per-(cwd, agentDir) cache
		// shared with createSession (prewarmed at daemon start for known
		// workspaces); the cwd-scoped MCP manager may already exist (or is
		// built here on first need) so resumed sessions reuse the same
		// server subprocesses.
		const [manager, discoveryBundle, pauseGate] = await Promise.all([
			SessionManager.open(match.session.path, undefined, undefined, { suppressBreadcrumb: true }),
			(async () => {
				// A resumed room re-discovers with its CURRENT members' skill
				// roots (the owner stamp names the room; membership may have
				// changed since the session was archived).
				const room =
					discoveryOwner?.kind === "group" && discoveryOwner.id
						? readGroup(discoveryOwner.id, getAgentDir())
						: null;
				const discovery = await this.#discoveryFor(
					resumeCwd,
					getAgentDir(),
					room ? groupSkillRoots(room, getAgentDir(), resumeCwd) : [],
				);
				const mcpManager = await this.#ensureMcpManager(resumeCwd, discovery);
				return { discovery, mcpManager };
			})(),
			// Rehydrate a persisted pause: a session archived (idle-close/restart)
			// while paused comes back frozen, so a long sleep never silently
			// releases the user's pause.
			readPauseSidecar(sessionId, JOURNAL_DIR).then(sidecar => new AgentPauseGate(sidecar)),
		]);
		// Reaction notes left while this session was idle-closed/evicted ride
		// into the reopened transcript BEFORE the agent session is built, so
		// the very first resumed turn (and any context rebuild) sees them once.
		this.#flushPendingReactionNotesToManager(sessionId, manager);
		const { discovery, mcpManager } = discoveryBundle;
		// M3 §3: rehydrate the creation-surface project metadata from the
		// persisted snapshot header. The SDK prompt builder only sees metadata
		// passed at create time, so a design-system choice (or any creation
		// config) made on a later-closed session would silently drop on
		// reactivate — the resumed agent designs without the selected brief.
		// Header absent/invalid → no key, same as a session created without
		// metadata (validated once at creation; no re-validation on rehydrate).
		const persisted = this.#store.load(sessionId);
		const persistedMetadata = (persisted?.header as unknown as Record<string, unknown> | undefined)?.projectMetadata;
		const projectMetadata =
			typeof persistedMetadata === "object" && persistedMetadata !== null && !Array.isArray(persistedMetadata)
				? (persistedMetadata as Record<string, unknown>)
				: undefined;
		// Resume the preset too: the SDK prompt builder and the tool slate only
		// see `modeId` at create time. `live.modeId` is display state — without
		// passing it here a reopened chat/design session ran the default work
		// prompt and full slate while the GUI chip still showed the preset.
		const persistedHeader = persisted?.header as { agentPreset?: unknown; modeId?: unknown } | undefined;
		const persistedModeId = persistedHeader?.agentPreset ?? persistedHeader?.modeId;
		const resumeModeId =
			sessionHeaderPreset(manager.getHeader()) ??
			(typeof persistedModeId === "string" ? persistedModeId : undefined);
		/**
		 * A resumed bot or room must land on the same memory bank it created.
		 *
		 * Read from the persisted owner rather than recomputed from the current
		 * identity table: the owner is what the session was filed under, and a
		 * bot deleted since then must not have its surviving transcript silently
		 * start reading the folder's memory instead.
		 */
		const persistedOwner: SessionOwner | null =
			(persisted?.header as { owner?: SessionOwner | null } | undefined)?.owner ??
			manager.getHeader()?.owner ??
			inferredActivation.owner;
		const resumeMemoryScope =
			persistedOwner?.kind === "bot" || persistedOwner?.kind === "group"
				? `${persistedOwner.kind}:${persistedOwner.id ?? ""}`
				: undefined;
		// A resumed bot session keeps the lane's rules — the denylist, the
		// advisor lock and the memory follow-up — because reactivation builds a
		// fresh AgentSession from the persisted owner, not from the create call.
		const resumedBot = persistedOwner?.kind === "bot";
		const resumedBotId = persistedOwner?.kind === "bot" ? persistedOwner.id : undefined;
		const resumedBotIdentity = resumedBotId ? readBot(resumedBotId, this.agentDir()) : undefined;
		// Local-agent rehydration on resume (both Bot AND Workbench sessions):
		// without re-binding here, an idle-closed or daemon-restarted ACP
		// session would lose its local driver and fail or fall back silently.
		const persistedEngineRaw = (persisted?.header as { engine?: unknown } | undefined)?.engine;
		const resumedEngineRoute =
			resumedBotIdentity?.engine && localEngineIdOf(resumedBotIdentity.engine)
				? resumedBotIdentity.engine
				: typeof persistedEngineRaw === "string" && localEngineIdOf(persistedEngineRaw)
					? persistedEngineRaw
					: undefined;
		let resumedLocalModel: ReturnType<typeof localAgentModel> | undefined;
		if (resumedEngineRoute) {
			const resolved = this.#resolveLocalEngineModel(
				resumedEngineRoute,
				discovery.settings,
				resumedBotId ? `bot "${resumedBotId}"` : `session "${sessionId}"`,
			);
			resumedLocalModel = resolved.model;
			ensureLocalAcpApiRegistered();
		}
		// Apply persisted history-session model/thinking overrides (written by
		// session.setModel / session.setThinkingLevel while inactive) on resume.
		const persistedModelRaw = (persisted?.header as { model?: unknown } | undefined)?.model;
		let resumedNativeModel: ReturnType<typeof discovery.modelRegistry.getAvailable>[number] | undefined;
		if (!resumedLocalModel && typeof persistedModelRaw === "string" && persistedModelRaw.trim()) {
			const available = discovery.modelRegistry.getAvailable();
			const trimmed = persistedModelRaw.trim();
			const slashIdx = trimmed.indexOf("/");
			resumedNativeModel =
				slashIdx > 0 && slashIdx < trimmed.length - 1
					? resolveProviderModelReference(trimmed.slice(0, slashIdx), trimmed.slice(slashIdx + 1), available)
					: available.find(m => m.id === trimmed);
		}
		const persistedThinkingRaw = (persisted?.header as { thinkingLevel?: unknown } | undefined)?.thinkingLevel;
		const resumedThinkingLevel =
			typeof persistedThinkingRaw === "string" && persistedThinkingRaw.trim()
				? parseConfiguredThinkingLevel(persistedThinkingRaw.trim())
				: undefined;
		// The template bridge applies on resume too: a resumed ptc session
		// keeps code-only assembly instead of falling back to identity/global.
		const resumePresetSettings = resumeModeId ? await this.#presetSettingsFor(resumeModeId, resumeCwd) : undefined;
		const resumedCodeModeOn: BotCodeMode = resumedBotIdentity
			? resolveBotCodeMode(resumedBotIdentity, discovery.settings, resumePresetSettings)
			: (parseBotCodeMode(resumePresetSettings?.["bots.codeMode"]) ?? "off");
		const resumedBotExtraDirs = resumedBotIdentity?.extraWorkspaces ?? [];
		const resumeAdditionalDirs =
			resumedBotExtraDirs.length > 0
				? Array.from(new Set([...manager.getAdditionalDirectories(), ...resumedBotExtraDirs]))
				: undefined;
		const result = await this.#withSessionBootstrapLock(async () =>
			createAgentSession({
				cwd: resumeCwd,
				...(resumeAdditionalDirs ? { additionalDirectories: resumeAdditionalDirs } : {}),
				sessionManager: manager,
				hasUI: true,
				// The desktop window renders the computer picture-in-picture.
				viewerSurface: true,
				interfaceLabel: "desktop (GUI)",
				eventBus: new SessionScopedEventBus(this.#eventBus, sessionId),
				pauseGate,
				settings: discovery.settings,
				modelRegistry: discovery.modelRegistry,
				contextFiles: discovery.contextFiles,
				promptTemplates: discovery.promptTemplates,
				slashCommands: discovery.slashCommands,
				skills: discovery.skills,
				preloadedExtensionPaths: discovery.extensionPaths,
				mcpManager,
				// P0 自举:agent 扩展管理工具(extension_* 工具集)。
				customTools: [
					...this.#extensionManagerTools(),
					...this.#dynamicPluginTools(),
					...this.#pluginManagerTools(resumeCwd),
					...this.#botProfileTools(persistedOwner?.kind === "bot" ? persistedOwner.id : undefined),
				],
				collabTool: this.#collabToolProvider?.(),
				scheduledTasks:
					this.#scheduledTaskProvider?.(
						resumeCwd,
						persistedOwner?.kind === "bot" ? persistedOwner.id : undefined,
						() => sessionId,
					) ?? undefined,
				pluginManagement: this.#pluginManagementProvider?.(resumeCwd) ?? undefined,
				flushDurableToolIntent: async event => {
					const wireEvent = toWireAgentEvent(event);
					if (wireEvent && live.journal) {
						live.durableToolIntentSeqs.set(event, live.journal.append(wireEvent));
					}
					const journal = live.journal;
					if (journal && !(await journal.flushWithin(DURABLE_INTENT_FLUSH_TIMEOUT_MS))) {
						logger.warn("Journal flush timed out before tool execution", {
							sessionId: live.sessionId,
							toolCallId: event.toolCallId,
							toolName: event.toolName,
						});
					}
				},
				// A bot's persona is appended at create time; rebuild it the same
				// way on reactivate or the identity would silently drop after idle
				// close or a daemon restart.
				...(await (persistedOwner?.kind === "bot"
					? botSessionPromptInputs(resumeCwd, persistedOwner.id, this.agentDir(), resumedCodeModeOn)
					: desktopSessionPromptInputs(resumeCwd))),
				...(resumedLocalModel
					? { model: resumedLocalModel }
					: resumedNativeModel
						? { model: resumedNativeModel }
						: {}),
				...(resumedThinkingLevel !== undefined ? { thinkingLevel: resumedThinkingLevel } : {}),
				...(projectMetadata ? { projectMetadata } : {}),
				...(resumeModeId ? { modeId: resumeModeId } : {}),
				presetRegistry: this.presetRegistry,
				...(resumeMemoryScope ? { memoryScope: resumeMemoryScope } : {}),
				...(persistedOwner?.kind === "group"
					? { sessionSettingsOverrides: laneMemorySettings() }
					: resumedBot
						? {
								sessionSettingsOverrides: [
									...botLaneSettings(discovery.settings),
									// The bot's own permission preset, re-read on every
									// resume: a person who tightened a bot's permissions
									// expects the next conversation to honour it, not only
									// the one that happened to be created after the change.
									...botPermissionSettings(
										resumedBotId ? readBot(resumedBotId, this.agentDir())?.permission : undefined,
									),
									// Computer tier re-read on resume like permission:
									// a tightened level applies to the next
									// conversation, not only to new creations.
									...botComputerLevelSettings(
										resumedBotId
											? (readBot(resumedBotId, this.agentDir()) ?? { computer: undefined })
											: { computer: undefined },
									),
									...botWorkSurfaceSettings(
										resumedBotId
											? (readBot(resumedBotId, this.agentDir()) ?? { workSurface: undefined })
											: { workSurface: undefined },
									),
								],
							}
						: {}),
				...(resumedBot
					? {
							advisorLockedOff: true,
							botLane: true,
							botId: resumedBotId,
							...(resumedBotIdentity?.name ? { agentDisplayName: resumedBotIdentity.name } : {}),
							codeMode: resumedCodeModeOn,
						}
					: resumedCodeModeOn !== "off"
						? { codeMode: resumedCodeModeOn }
						: {}),
			}),
		);
		// The resumed manager adopts the transcript's header id; a mismatch
		// means the file wasn't the requested session after all.
		if (result.session.sessionId !== sessionId) {
			await result.session.dispose?.();
			throw new Error(`Unknown session: ${sessionId}`);
		}
		// Skill discovery is preloaded for the primary root. A resumed session
		// restores its additional roots from the header, so rediscover once those
		// roots are in the manager or their project skills would be missing.
		if (manager.getAdditionalDirectories().length > 0) {
			await result.session.refreshSkills();
		}
		// Restore goal/plan mode from the journal before the session goes live:
		// the switches live on the AgentSession and a fresh resume starts with
		// them off, so without this a reload silently dropped a mode that was
		// recorded (the TUI restores them the same way in its own reconcile).
		restoreModeFromJournal(result.session);
		if (!resumedLocalModel && persistedOwner?.kind !== "group") {
			restorePrewalkFromJournal(result.session, discovery.settings, discovery.modelRegistry);
		}
		const live = await this.#adoptAgentSession(
			result.session,
			resumeCwd,
			result.setToolUIContext,
			null,
			pauseGate,
			result.setConnectorRequests,
			result.setClientIntrospect,
			result.setProjectPromptOverlay,
		);
		if (persistedOwner?.kind === "bot" || persistedOwner?.kind === "group") {
			const effectiveKind: SessionKind = persistedOwner.kind;
			if (!manager.getHeader()?.owner) {
				manager.setSessionOwnership(effectiveKind, persistedOwner);
			}
			if (!(persisted?.header as { owner?: SessionOwner | null } | undefined)?.owner) {
				this.#store.upsert(live.sessionId, live.view.snapshot(), null);
				this.persistHeaderPatch(live.sessionId, { kind: effectiveKind, owner: persistedOwner });
			}
		}
		if (resumedEngineRoute && resumedLocalModel) {
			live.engine = resumedEngineRoute;
			const persistedPrev = (persisted?.header as { previousNativeModel?: unknown } | undefined)
				?.previousNativeModel;
			if (typeof persistedPrev === "string" && persistedPrev) {
				live.previousNativeModel = persistedPrev;
			}
			const persistedEffort = (persisted?.header as { thinkingLevel?: unknown } | undefined)?.thinkingLevel;
			if (!resumedBot && typeof persistedEffort === "string" && persistedEffort) {
				live.localEffort = persistedEffort;
			}
			this.#armLocalAgentDriver({
				session: live.agentSession,
				approvals: live.approvals,
				cwd: resumeCwd,
				route: resumedEngineRoute,
				settings: discovery.settings,
				getEffort: () => {
					if (resumedBotId) {
						try {
							return readBot(resumedBotId, this.agentDir())?.effort?.trim() || undefined;
						} catch {
							return resumedBotIdentity?.effort?.trim() || undefined;
						}
					}
					return live.localEffort?.trim() || undefined;
				},
			});
		}
		if (resumedBot && resumedBotId) {
			void this.#applyBotConnectorDefaults(live, resumedBotId);
			this.#registerHelperParent(live, resumedBotId);
		}
		return live;
	}

	/**
	 * Wire a booted AgentSession into the live map: GUI approval gate, shared
	 * registry/settings, daemon journal + materialized view, event fan-out to
	 * subscribers and the idle auto-close timer. Shared by createSession
	 * (fresh) and activate (resumed history).
	 */
	async #adoptAgentSession(
		agentSession: AgentSession,
		cwd: string,
		setToolUIContext: (uiContext: ExtensionUIContext, hasUI: boolean) => void,
		parentId: string | null = null,
		pauseGate: AgentPauseGate,
		setConnectorRequests?: (port: { connect(id: string): Promise<ConnectorConnectOutcome> }) => void,
		setClientIntrospect?: (port: ClientIntrospectHandle | undefined) => void,
		setProjectPromptOverlay?: (resolver: (() => Promise<ProjectPromptOverlay | null>) | undefined) => void,
	): Promise<LiveSession> {
		// GUI approval gate: enable UI so the wrapper's approval select is
		// reachable, then inject the bridge context that pauses tool calls
		// until a GUI client answers via tool.approve / tool.deny.
		const approvals = createApprovalBridge(
			record => {
				for (const send of live.subscribers.values()) {
					try {
						send({
							kind: "approval-request",
							seq: 0,
							// `prompt` = the full formatApprovalPrompt body
							// (Allow tool / Reason / command+args details) so
							// GUI cards show what is actually being approved —
							// tool name alone is not enough to decide.
							payload: approvalRequestPayload(record),
						});
					} catch {
						// subscriber socket died; removed on close
					}
				}
				this.onApprovalRequest?.(live, record);
			},
			record => {
				// ask tool questions / custom input (TUI ask parity): push the
				// question card to every GUI subscriber; they answer via
				// session.askAnswer.
				for (const send of live.subscribers.values()) {
					try {
						send({ kind: "ask-request", seq: 0, payload: askRequestPayload(record) });
					} catch {
						// subscriber socket died; removed on close
					}
				}
			},
			(requestId, approved, note) => {
				// Settlement is a broadcast, not a local delete: every device
				// showing the card must clear it, including the one that did not
				// answer. The first resolve wins; later resolves never reach here.
				for (const send of live.subscribers.values()) {
					try {
						send({
							kind: "approval-request-end",
							seq: 0,
							payload: { requestId, approved, ...(note ? { note } : {}) },
						});
					} catch {
						// subscriber socket died; removed on close
					}
				}
				this.onApprovalResolved?.(live, requestId, approved);
			},
			requestId => {
				for (const send of live.subscribers.values()) {
					try {
						send({ kind: "ask-request-end", seq: 0, payload: { requestId } });
					} catch {
						// subscriber socket died; removed on close
					}
				}
			},
			{
				origin: () => live.approvalOrigin ?? "interactive",
				onSecretRequest: record => {
					// The card carries name/purpose only; the value is typed in the
					// GUI and sent straight to `secret.answer`, never through the tool.
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "secret-request", seq: 0, payload: secretRequestPayload(record) });
						} catch {
							// subscriber socket died; removed on close
						}
					}
					this.onSecretRequest?.(live, record);
				},
				onSecretResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "secret-request-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onProxyApprovalRequest: record => {
					for (const send of live.subscribers.values()) {
						try {
							send({
								kind: "secret-proxy-approval",
								seq: 0,
								payload: secretProxyApprovalPayload(record),
							});
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onProxyApprovalResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "secret-proxy-approval-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onConnectorRequest: record => {
					// The card carries the id, name and the agent's reason; the
					// decision goes back through `connector.request.answer`.
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "connector-request", seq: 0, payload: connectorRequestPayload(record) });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onConnectorResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "connector-request-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onMailSendRequest: record => {
					// The card carries the draft (to/subject/body); sending
					// itself happens in the mail service after this settles.
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "mail-send-request", seq: 0, payload: mailSendRequestPayload(record) });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onMailSendResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "mail-send-request-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onComputerHandoffRequest: record => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "computer-handoff-request", seq: 0, payload: computerHandoffRequestPayload(record) });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onComputerHandoffResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "computer-handoff-request-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onOneTimeCodeRequest: record => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "code-request", seq: 0, payload: oneTimeCodeRequestPayload(record) });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onOneTimeCodeResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "code-request-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onBrowserHandoffRequest: record => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "browser-handoff", seq: 0, payload: browserHandoffRequestPayload(record) });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onBrowserHandoffResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "browser-handoff-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onCredentialUseRequest: record => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "credential-use-request", seq: 0, payload: credentialUseRequestPayload(record) });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onCredentialUseResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "credential-use-request-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onMailConnectRequest: record => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "mail-connect-request", seq: 0, payload: mailConnectRequestPayload(record) });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				onMailConnectResolved: requestId => {
					for (const send of live.subscribers.values()) {
						try {
							send({ kind: "mail-connect-request-end", seq: 0, payload: { requestId } });
						} catch {
							// subscriber socket died; removed on close
						}
					}
				},
				// 自动裁决：只有 `tools.approvalMode: review` 的会话会走到这里，
				// 而且裁决失败一律回到人工卡片。会话对象是懒读的——桥在
				// `live` 还不存在时就构造了（下面几行的闭包引用它），所以这里
				// 不能在构造时捕获 `live`，否则是一次 TDZ。
				review: async input => {
					const host = this;
					const owner = live;
					const deps = await host.#approvalReviewDeps();
					if (!deps) {
						return {
							decision: "manual" as const,
							reasonCode: "model-unavailable" as const,
							reason: copyFor("model-unavailable"),
						};
					}
					const context = collectReviewContext(owner.agentSession.messages);
					const currentModel = owner.agentSession.model;
					let modelLabel: string | undefined;
					const decided = await reviewApproval(deps, {
						action: {
							tool: input.tool,
							arguments: input.args,
							cwd: owner.cwd,
							sessionId: owner.sessionId,
						},
						context,
						...(currentModel ? { currentModel } : {}),
						...(input.signal ? { signal: input.signal } : {}),
						onModel: label => {
							modelLabel = label;
						},
					});
					return {
						decision: decided.decision,
						reasonCode: decided.reasonCode,
						reason: copyFor(decided.reasonCode),
						riskLevel: decided.riskLevel ?? null,
						authorization: decided.authorization ?? null,
						...(modelLabel ? { model: modelLabel } : {}),
						...(decided.hardFloor ? { hardFloor: true } : {}),
						context: decided.context,
					};
				},
				// Folder grants (#W360 item 1): injected only for bot/group
				// direct sessions. Owner and roots are read lazily (the bridge
				// is built before `live` exists); a subagent transcript path
				// (depth-3) reads as no owner, so child sessions never match a
				// grant and never see the always-allow offer.
				grants: {
					owner: () => {
						const host = this;
						const current = live;
						const file = current.agentSession.sessionFile;
						if (file && subagentParentIdOf(file) !== null) return null;
						const resolved = host.#cachePartOwner(current, current.sessionId);
						return resolved ? { kind: resolved.kind, id: resolved.id } : null;
					},
					roots: owner => {
						const roots = [live.cwd, getAgentDir()];
						if (owner.kind === "bot") roots.push(path.join(getAgentDir(), "bots", owner.id));
						return roots;
					},
					list: owner => readApprovalGrants(getAgentDir(), owner.kind, owner.id),
					prepare: async (owner, dirs) => {
						const agentDir = getAgentDir();
						const pending: Array<{ dir: string; existed: boolean }> = [];
						for (const dir of dirs) {
							let existed = false;
							try {
								existed = fs.statSync(dir).isDirectory();
							} catch {
								existed = false;
							}
							pending.push({ dir, existed });
						}
						return {
							verifySync: () => pending.every(p => p.existed),
							commit: async () => {
								const at = Date.now();
								for (const p of pending) {
									addApprovalGrant(agentDir, {
										dir: p.dir,
										scope: owner.kind,
										...(owner.kind === "group" ? { roomId: owner.id } : {}),
										createdAt: at,
										ownerId: owner.id,
									});
								}
							},
						};
					},
				},
				// 审计：一次审批请求一行，写在 settle 之后。桥是唯一知道终态的
				// 地方，宿主只负责落盘。
				onAudited: record => {
					try {
						this.#approvalLedger?.record({ ...record, sessionId: live.sessionId });
					} catch (error) {
						logger.debug("approval audit write failed", { error: String(error) });
					}
				},
			},
		);
		setToolUIContext(approvals.uiContext, true);
		// Connector requests run the same `connect` the settings page does. The
		// service is reached lazily so a host built before services exist still
		// constructs; a missing service only disables `connector_catalog` request.
		setConnectorRequests?.({
			connect: id => this.#connectorConnect(id),
		});
		if (setClientIntrospect) {
			const port = this.#clientIntrospectPort;
			setClientIntrospect(port ? port(cwd) : undefined);
		}
		if (setProjectPromptOverlay) {
			const overlayPort = this.#projectPromptOverlayPort;
			setProjectPromptOverlay(overlayPort ? () => overlayPort(cwd) : undefined);
		}
		// Keep the first session's registry for provider/model management RPCs
		// that legitimately run outside any live session.
		this.#registry ??= agentSession.modelRegistry;
		this.#settings ??= agentSession.settings as unknown as Settings;
		const sessionId = agentSession.sessionId ?? `session-${Date.now()}`;
		const journal = new AppendJournal(JOURNAL_DIR, sessionId);
		await journal.open();
		// Materialized view: prefer the persisted snapshot (restart path),
		// degrade to a journal replay when the cache is absent or stale
		// (journal is authoritative).
		const persisted = this.#store.load(sessionId);
		let view = persisted ? MaterializedView.fromSnapshot(sessionId, cwd, persisted) : null;
		// The SDK transcript is authoritative for resumed sessions: the
		// AgentSession replayed it into memory, and the daemon journal/view-
		// store can hold a stale fork (session continued elsewhere, daemon
		// restarted between runs). Prefer the in-memory entries so the GUI
		// shows exactly what the agent sees.
		const sdkEntries = (agentSession.sessionManager as { getEntries?: () => SessionEntry[] } | null)?.getEntries?.();
		if (sdkEntries && sdkEntries.length > 0) {
			// SDK 条目 id/parentId 是 hex 树空间;MaterializedView 的条目身份
			// 是 messageKey("role:timestamp",live wire seam 同款)。不转换就
			// 混入两种 id 空间:branchChildren/面包屑/leafPath 全按 hex 找
			// messageKey,三层树 UI 在历史会话上全部失效。这里统一 rekey
			// 全部条目:message → messageKey,非 message → "type:tsMs";
			// parentId 直接映射 hex 父节点的 view id(链保真,顾问卡不再分叉)。
			// View-key rekeying shares the canonical implementation with the
			// transcript-recovery path (jsonl-snapshot rekeyEntriesToViewSpace):
			// every entry keeps its DIRECT hex parent's view id, so advisor /
			// custom / thinking_level_change nodes stay on the parent chain
			// instead of forking phantom sibling branches in the map
			// (real session 01a13e95 "3-1/3-2").
			const viewEntries = rekeyEntriesToViewSpace(sdkEntries);
			view =
				MaterializedView.fromSnapshot(sessionId, cwd, {
					entries: viewEntries,
					state: {
						isStreaming: false,
						queuedMessageCount: agentSession.queuedMessageCount,
						cwd,
						participants: [],
					},
					// Single seq authority: the view cursor must live in the
					// journal numbering (it becomes the client's watermark and
					// the compaction checkpoint seq), not in the SDK entry
					// count — the transcript can hold entries the journal
					// never recorded and vice versa.
					cursor: journal.tailSeq,
					agents: [],
				}) ?? view;
		}
		if (!view) {
			// Journal replay path — honors a compaction checkpoint, then applies
			// increments above it (applies at/below the checkpoint seq are no-ops
			// for message/agent state, so a written-checkpoint-but-untrimmed
			// journal replays safely too).
			const { checkpoint, events } = await journal.replaySource();
			if (checkpoint || events.length > 0) {
				view = checkpoint
					? (MaterializedView.fromSnapshot(sessionId, cwd, checkpoint.snapshot) ??
						MaterializedView.replay(sessionId, cwd, events))
					: MaterializedView.replay(sessionId, cwd, events);
			} else {
				// SDK transcript fallback: a resumed CLI-created session was never
				// journaled by this daemon, so the materialized view would be
				// empty. Project the jsonl into the snapshot shape instead.
				const { resolveResumableSession } = await import("../session/session-listing");
				const match = await resolveResumableSession(sessionId, this.#options.cwd ?? "");
				if (match) {
					// cursor = journal tail seq (the GUI seeds its M1.4 watermark
					// from it) — never the entry count; an entry-count cursor
					// would drop every live record as a "replay".
					const projected = await snapshotFromJsonl(match.session.path, sessionId, journal.tailSeq);
					view = MaterializedView.fromSnapshot(sessionId, match.session.cwd || cwd, projected);
				}
			}
		}
		// Fresh sessions (create path) have no journal/snapshot/transcript yet —
		// an empty view is legitimate. activate() already resolved the session
		// file before adopting, so reaching here without content means a brand
		// new session, not a missing one.
		view ??= MaterializedView.replay(sessionId, cwd, []);
		const viewFinal = view;
		// Seed the projection units from the full snapshot, then keep them warm
		// from committed events. The live source makes usage/context exact
		// without replaying the transcript.
		let cachedStats: { key: string; stats: ReturnType<AgentSession["getSessionStats"]> } | null = null;
		this.#projections.seed(sessionId, {
			entries: viewFinal.snapshot().entries,
			source: {
				model: () => {
					const model = agentSession.model;
					return model ? { provider: model.provider, id: model.id, contextWindow: model.contextWindow } : null;
				},
				// turn_end and agent_end usually arrive back to back; the second
				// boundary reuses the first scan. The cache key cannot be the
				// context-usage revision alone: that only moves when the pending
				// prompt snapshot is set/cleared at prompt boundaries, so every
				// sample inside one long run returned the first step's stats and
				// snapped the projection's folded totals back to them at each
				// turn_end (the Agent tab's spend froze near its first step while
				// /context kept counting). Messages length, leaf and model move
				// on every settlement/append/switch, and stay put between the
				// back-to-back boundaries the cache exists for.
				sessionStats: () => {
					const model = agentSession.model;
					const key = [
						agentSession.contextUsageRevision,
						agentSession.messages.length,
						agentSession.sessionManager.getLeafId() ?? "",
						model ? `${model.provider}/${model.id}@${model.contextWindow}` : "",
					].join("|");
					if (cachedStats?.key === key) return cachedStats.stats;
					const stats = agentSession.getSessionStats();
					// Token/cost totals come from the journal index — the same
					// source the session.contextUsage RPC's usage block reads —
					// so projection-fed surfaces (Agent tab) agree with /context
					// and the ring popover, including off-transcript spend
					// (compaction accounting) that a state-messages fold misses.
					// The anchored context occupancy stays stats.contextUsage,
					// exactly as the RPC serves it.
					const journal = agentSession.sessionManager.getUsageStatistics();
					const overlaid: ReturnType<AgentSession["getSessionStats"]> = {
						...stats,
						cost: journal.cost,
						tokens: {
							...stats.tokens,
							input: journal.input,
							output: journal.output,
							cacheRead: journal.cacheRead,
							cacheWrite: journal.cacheWrite,
							total: journal.totalTokens,
						},
					};
					cachedStats = { key, stats: overlaid };
					return overlaid;
				},
			} satisfies ProjectionSampleSource,
		});
		let persistTimer: ReturnType<typeof setTimeout> | undefined;
		let eventsSinceCompactionCheck = 0;
		const snapshotForPersist = () => {
			const snap = viewFinal.snapshot();
			if (live.engine) {
				(snap.header as unknown as Record<string, unknown>).engine = live.engine;
			}
			if (live.previousNativeModel) {
				(snap.header as unknown as Record<string, unknown>).previousNativeModel = live.previousNativeModel;
			}
			return snap;
		};
		const schedulePersist = (): void => {
			if (persistTimer) return;
			// Throttle: high-frequency streaming events coalesce into one write.
			persistTimer = setTimeout(() => {
				persistTimer = undefined;
				try {
					// P1-13: persist only the rows the view dirtied since the
					// last flush (plus a throttled snapshot JSON) instead of
					// rewriting the whole message projection every 100ms.
					this.#store.upsert(sessionId, snapshotForPersist(), parentId, {
						changed: viewFinal.drainDirtyEntries(),
					});
				} catch (error) {
					// Persistence is best-effort fire-and-forget: the journal +
					// SDK file remain authoritative. A transient write failure
					// (lock contention, disk pressure) must NOT crash the daemon.
					logger.error(`view-store persist failed: ${String(error)}`);
				}
			}, 100);
		};
		const goalController = new GoalContinuationController(agentSession, () => this.#noteActivity(sessionId));
		let unsubscribeMemoryActivity: (() => void) | undefined;
		const live: LiveSession = {
			sessionId,
			cwd,
			agentSession,
			goalController,
			extensionSettings: new Map(),
			autoTitle: true,
			// 预设 id:SDK 头优先(热切换 setMode 的落盘值),缺失时回落到
			// 守护进程快照头 —— SDK 的 create 只 resolve 提示词/settings,
			// 从不把 modeId 写进 JSONL 头,所以仅读 SDK 头会让空态 chip 选的
			// design 会话在重启/重激活后丢掉预设(GUI 的 design 风格 chip 不显示)。
			agentPreset:
				sessionHeaderPreset(agentSession.sessionManager?.getHeader()) ??
				sessionHeaderPreset(persisted?.header as never),
			// Non-journaled envelope kinds carry seq 0; the journal owns the
			// kind:"event" seq space outright.
			journal,
			durableToolIntentSeqs: new WeakMap(),
			view: viewFinal,
			subscribers: new Map(),
			activeToolCalls: new Map(),
			subagentProgress: new Map(),
			// Bounded, in-memory, and rebuilt from live lifecycle events only: a run
			// that ended before this daemon attached is not reconstructable, which is
			// why the list is a "what ran since you connected" view rather than a log.
			runRecorder: new RunRecorder(sessionId),
			lastActivity: Date.now(),
			idleTimer: null,
			editorDraft: false,
			approvals,
			pendingMcpAuth: new Map(),
			clientRequests: new Map(),
			clientRequestIndexBuilt: false,
			ownerLock: null,
			pauseGate,
			publishApproval: record => {
				for (const send of live.subscribers.values()) {
					try {
						send({
							kind: "approval-request",
							seq: 0,
							// `prompt` = the full formatApprovalPrompt body
							// (Allow tool / Reason / command+args details) so
							// GUI cards show what is actually being approved —
							// tool name alone is not enough to decide.
							payload: approvalRequestPayload(record),
						});
					} catch {
						// subscriber socket died; removed on close
					}
				}
				this.onApprovalRequest?.(live, record);
			},
			// Broadcast a wire event (journal + materialized view + subscribers)
			// without touching agent state. Used by RPC paths whose side effects
			// are already recorded in the session (e.g. session.bashCommand: the
			// BashRunner appended the bashExecution message itself; the GUI
			// transcript still needs the message_start/end events to fold it in).
			publishWireEvent: (
				event: Parameters<typeof AgentSession.prototype.subscribe>[0] extends (e: infer E) => void ? E : never,
			) => {
				trackActiveToolCall(event);
				const wireEvent = toWireAgentEvent(event);
				if (!wireEvent) return;
				// Journal = single seq authority: the broadcast seq IS the
				// journal record seq, so a client watermark always compares in
				// one numbering space (catchup replays the same records).
				const seq = live.journal ? live.journal.append(wireEvent) : 0;
				live.view.apply(wireEvent);
				schedulePersist();
				for (const send of live.subscribers.values()) {
					try {
						send({ kind: "event", seq, payload: wireEvent });
					} catch {
						// subscriber socket died; removed on close
					}
				}
				this.#publishProjectionChanges(live, wireEvent, seq);
			},
			dispose: () => {
				void live.ownerLock?.release();
				live.ownerLock = null;
				// Detach the parent bridge only: helpers keep running across an
				// idle close and settle into a reactivated parent when they finish.
				this.#helperParentDisposers.get(sessionId)?.();
				this.#helperParentDisposers.delete(sessionId);
				live.goalController.stopForHostAbort();
				unsubscribeName();
				unsubscribeProgress();
				unsubscribeLifecycle();
				unsubscribeEvent();
				unsubscribePauseGate();
				unsubscribeMemoryActivity?.();
				if (persistTimer) {
					clearTimeout(persistTimer);
					persistTimer = undefined;
				}
				try {
					// Final lifecycle write — never throttled (P1-13).
					this.#store.upsert(sessionId, snapshotForPersist(), parentId, { force: true });
				} catch (error) {
					// See schedulePersist: best-effort persistence must not
					// crash the daemon during session teardown either.
					console.error(`[daemon] view-store persist failed on dispose: ${String(error)}`);
				}
				void journal.close();
				// Fire-and-forget, but never into a void: a mid-turn dispose
				// must not kill the daemon via an unhandled rejection from
				// the agent teardown.
				void agentSession.dispose().catch(error => {
					console.error(`[daemon] agent session dispose failed: ${String(error)}`);
				});
			},
		};
		// Dropped-prompt recovery (TUI setDraft parity): a prompt cancelled
		// before dispatch (usage preflight denial, abort raced turn setup)
		// never reached the session file — without this hook the typed text
		// vanishes model-side while the GUI already cleared the composer and
		// showed (then dropped) an optimistic echo. Republish it as a
		// journaled wire event so clients restore it into the composer.
		agentSession.setPromptDropped(({ text, images }) => {
			live.publishWireEvent({
				type: "prompt_dropped",
				text,
				...(images && images.length > 0 ? { images } : {}),
			});
		});
		// Forward memory writes reported through the process-wide activity seam
		// to this session's subscribers only when scoped here (or unscoped).
		unsubscribeMemoryActivity = onMemoryActivity(activity => {
			if (activity.sessionId !== undefined && activity.sessionId !== sessionId) return;
			const event: SessionStreamEvent = {
				kind: "memory-activity",
				seq: 0,
				payload: {
					kind: activity.kind,
					backend: activity.backend,
					scope: activity.scope,
					...(activity.count !== undefined ? { count: activity.count } : {}),
					at: activity.at,
				},
			};
			for (const send of live.subscribers.values()) {
				try {
					send(event);
				} catch {
					// subscriber socket died; removed on close
				}
			}
		});
		await initializeExtensions(agentSession, {
			reportSendError: (action, error) => {
				logger.warn("extension send failed", { action, error: String(error) });
			},
			reportRuntimeError: error => {
				logger.warn("extension runtime error", {
					extension: error.extensionPath,
					error: String(error.error),
				});
			},
			mode: "rpc",
			uiContext: approvals.uiContext,
			// `createAgentSession` already emitted `session_start` for this session.
			emitSessionStart: false,
			showRecap: reply => {
				const text = previewLine(reply, TRUNCATE_LENGTHS.RECAP);
				if (!text) return;
				const payload = { text, at: Date.now() };
				for (const send of live.subscribers.values()) {
					try {
						send({ kind: "recap", seq: 0, payload });
					} catch {
						// subscriber socket died; removed on close
					}
				}
			},
			// Next-input candidate for an empty GUI composer. The bundled
			// prompt-suggestion plugin owns when to predict; the host only
			// delivers the result to this session's subscribers.
			showSuggestion: suggestion => {
				for (const send of live.subscribers.values()) {
					try {
						send({ kind: "suggestion", seq: 0, payload: { suggestion } });
					} catch {
						// subscriber socket died; removed on close
					}
				}
			},
		});
		// Subscribe-time hydration ledger: retain currently-executing tool
		// visuals (the tool_execution_* envelopes are stream-only — a fresh
		// client store would otherwise start blank until the next tool fires).
		const trackActiveToolCall = (event: {
			type?: string;
			toolCallId?: unknown;
			toolName?: unknown;
			args?: unknown;
			intent?: unknown;
			partialResult?: unknown;
		}): void => {
			switch (event.type) {
				case "tool_execution_start":
					if (typeof event.toolCallId === "string") {
						live.activeToolCalls.set(event.toolCallId, {
							toolCallId: event.toolCallId,
							toolName: typeof event.toolName === "string" ? event.toolName : "unknown",
							args: event.args,
							intent: typeof event.intent === "string" ? event.intent : undefined,
							startedAt: Date.now(),
						});
					}
					break;
				case "tool_execution_update": {
					if (typeof event.toolCallId !== "string") break;
					const tracked = live.activeToolCalls.get(event.toolCallId);
					if (tracked) tracked.partialResult = event.partialResult;
					break;
				}
				case "tool_execution_end":
					if (typeof event.toolCallId === "string") live.activeToolCalls.delete(event.toolCallId);
					break;
			}
		};
		live.idleTimer = setTimeout(() => this.#onIdleTimeout(sessionId), IDLE_TIMEOUT_MS);
		live.idleTimer.unref?.();
		// Subagent progress/lifecycle (task tool) rides the GUI stream. The
		// EventBus channels are per-daemon shared: session-scoped emitters
		// tag payloads with the owning session id (SessionScopedEventBus), so
		// each LiveSession forwards ONLY its own frames — without the filter,
		// session A's swarm visuals leak into session B's stream (the
		// subscriber wrapper stamps every envelope with the SUBSCRIBED
		// session id, so the client-side guard cannot catch these). Untagged
		// payloads keep the legacy broadcast behavior. Latest progress frames
		// are retained per agent for subscribe-time hydration.
		const ownsSubagentPayload = (payload: unknown): boolean => {
			const tagged = taggedSessionIdOf(payload);
			return tagged === undefined || tagged === sessionId;
		};
		const onSubagentProgress = (raw: unknown): void => {
			if (!ownsSubagentPayload(raw)) return;
			const payload = raw as SubagentProgressPayload;
			const progressId = payload.progress?.id;
			if (typeof progressId === "string") live.subagentProgress.set(progressId, payload);
			const seq = 0;
			for (const send of live.subscribers.values()) {
				try {
					send({ kind: "agent-progress", seq, payload });
				} catch {
					// subscriber socket died; removed on close
				}
			}
		};
		const onSubagentLifecycle = (raw: unknown): void => {
			if (!ownsSubagentPayload(raw)) return;
			const payload = raw as SubagentLifecyclePayload;
			// Fold into the run record before anything else reads the payload: a
			// run whose last member completed before the subscribers are told will
			// otherwise show up already finished with no member list.
			live.runRecorder.apply(payload);
			// Terminal lifecycle: drop the retained progress so a later
			// re-subscribe hydrates only still-running agents.
			if (payload.status !== "started") live.subagentProgress.delete(payload.id);
			const seq = 0;
			for (const send of live.subscribers.values()) {
				try {
					send({ kind: "agent-lifecycle", seq, payload });
				} catch {
					// subscriber socket died; removed on close
				}
			}
		};
		const unsubscribeProgress = this.#eventBus.on(TASK_SUBAGENT_PROGRESS_CHANNEL, onSubagentProgress);
		const unsubscribeLifecycle = this.#eventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, onSubagentLifecycle);
		// Subagent CONVERSATION frames (assistant text, thinking, tool cards)
		// used to stop at the daemon: only progress/lifecycle rode the GUI
		// stream, so the subagent panel had to poll the child's JSONL file.
		// The executor already emits every frame on this channel; forwarding
		// the wire shape lets the GUI project them with the same
		// MaterializedView the main transcript uses, instead of re-parsing
		// bytes on a timer.
		const onSubagentEvent = (raw: unknown): void => {
			if (!ownsSubagentPayload(raw)) return;
			const payload = raw as SubagentEventPayload;
			if (typeof payload.id !== "string") return;
			const wireEvent = toWireAgentEvent(payload.event);
			if (!wireEvent) return;
			const seq = 0;
			for (const send of live.subscribers.values()) {
				try {
					send({ kind: "agent-event", seq, payload: { agentId: payload.id, event: wireEvent } });
				} catch {
					// subscriber socket died; removed on close
				}
			}
		};
		const unsubscribeEvent = this.#eventBus.on(TASK_SUBAGENT_EVENT_CHANNEL, onSubagentEvent);
		// Auto-generated titles land async after the first user message (TUI
		// parity, see maybeStartTitleGeneration in session.send). The GUI has
		// no other way to learn the tree label changed, so broadcast a
		// lightweight `title` envelope to this session's subscribers.
		const onSessionNameChanged = (): void => {
			const title = agentSession.sessionManager.getSessionName() ?? null;
			const seq = 0;
			for (const send of live.subscribers.values()) {
				try {
					send({ kind: "title", seq, payload: { title } });
				} catch {
					// subscriber socket died; removed on close
				}
			}
		};
		const unsubscribeName = agentSession.sessionManager.onSessionNameChanged(onSessionNameChanged);
		// Entries that are not wire events (mode_change among them) still belong
		// to the read model: feeding them through the projection is what makes
		// the journal its single source, so a unit derives from persisted
		// history instead of sampling whatever the live session holds.
		const sessionManager = agentSession.sessionManager;
		const previousOnEntryAppended = sessionManager.onEntryAppended;
		sessionManager.onEntryAppended = entry => {
			previousOnEntryAppended?.(entry);
			// Hourly usage ledger (#W204): every settled entry (assistant
			// turn, off-transcript model_usage) accumulates live into the
			// ledger the usage.* endpoints aggregate. Advisory like the
			// other housekeeping here — a ledger failure never breaks the
			// append the projection below depends on.
			try {
				const row = usageRowForEntry(entry, this.#cachePartOwner(live, sessionId));
				if (row) usageLedgerFor().record(row);
			} catch {
				// ledger write is advisory housekeeping
			}
			// The two SessionEntry types differ only in their extra fields; the
			// projection reads `type`/`mode`/`data`, which both carry.
			this.#publishProjectionChanges(live, { type: "entry", entry: entry as never }, 0);
		};
		agentSession.subscribe(event => {
			// Reaction notes queued while the session was busy (or before its
			// activation finished) join the context at the next run/turn
			// boundary without starting work of their own.
			if (event.type === "agent_start" || event.type === "turn_start" || event.type === "agent_end") {
				this.#flushPendingReactionNotesToLive(sessionId, live);
			}
			// Goal continuation sees every session event, including the ones the
			// wire guard drops. It must run before journal/stream handling so the
			// continuation is admitted before settlement is evaluated.
			goalController.observe(event);
			// A route switch changes the context window without a wire event of its
			// own; sample the live model before the wire guard drops it.
			if (event.type === "model_changed") this.#publishProjectionChanges(live, { type: "model_changed" }, 0);
			if (event.type === "orchestrator_phase_changed") {
				for (const send of live.subscribers.values()) {
					try {
						send({
							kind: "orchestrator_phase_changed",
							seq: 0,
							payload: {
								sessionId,
								prewalk: event.prewalk,
							},
						});
					} catch {
						// subscriber socket died; removed on close
					}
				}
				return;
			}
			// Only wire-compatible events cross the daemon boundary — the
			// journal, the live stream and the SDK contract share one format.
			if (!isWireAgentEvent(event)) return;
			// Bot/group activity transition (turn started/settled): the roster
			// row's working / waiting-for state is derived from presence and
			// live delegations, so push a lightweight refresh instead of
			// waiting for the lane's 15 s poll.
			if ((event.type === "agent_start" || event.type === "agent_end") && this.#cachePartOwner(live, sessionId)) {
				this.#notifyBotsActivity();
			}
			trackActiveToolCall(event);
			// Turn-change snapshots for the review surface: begin at
			// agent_start, capture each mutating tool's pre-images
			// synchronously at tool_execution_start (before the tool runs —
			// this subscriber runs during the emit), finalize at agent_end.
			// Every failure path degrades to "no snapshot" (entry-derived
			// review), never a broken turn.
			if (event.type === "agent_start") {
				this.#recorderFor(sessionId).begin(live.cwd);
				this.#cachePartOwner(live, sessionId);
				this.onAgentStart?.(live);
			} else if (event.type === "tool_execution_start") {
				try {
					const recorder = this.#turnRecorders.get(sessionId);
					if (recorder) {
						const t = event as { toolName?: unknown; args?: unknown };
						for (const absPath of mutationAbsPaths(
							typeof t.toolName === "string" ? t.toolName : "",
							t.args,
							live.cwd,
						)) {
							if (recorder.hasPreImage(absPath)) continue;
							try {
								const stat = fs.statSync(absPath);
								if (!stat.isFile()) {
									recorder.notePreImage(absPath, null);
								} else if (stat.size > TURN_SNAPSHOT_MAX_FILE_BYTES) {
									recorder.notePreImage(absPath, null, true);
								} else {
									recorder.notePreImage(absPath, fs.readFileSync(absPath, "utf8"));
								}
							} catch {
								recorder.notePreImage(absPath, null);
							}
						}
					}
				} catch {
					// snapshot capture is advisory
				}
				// Mid-turn hard line: remember bot/group sessions that touched
				// ≥95% context during this run; their agent_end steward check
				// switches without asking the judge (see #partForceSwitch).
				try {
					const owner = this.#cachePartOwner(live, sessionId);
					if (owner && (live.agentSession.getContextUsage()?.percent ?? 0) >= BOT_PART_HARD_PERCENT) {
						this.#partForceSwitch.add(sessionId);
					}
				} catch {
					// advisory housekeeping
				}
			}
			// Real agent work refreshes the idle-dispose clock (issue #16): a
			// 20-minute bash run or an autonomous Goal round is activity even
			// though the user never sent another message.
			if (
				event.type === "agent_start" ||
				event.type === "turn_start" ||
				event.type === "agent_end" ||
				event.type === "tool_execution_start" ||
				event.type === "tool_execution_end"
			) {
				this.#noteActivity(sessionId);
			}
			if (event.type === "agent_end") {
				const pendingCodeMode = this.#pendingCodeModes.get(sessionId);
				if (pendingCodeMode !== undefined) {
					this.#pendingCodeModes.delete(sessionId);
					void live.agentSession.setCodeMode(pendingCodeMode).catch(error => {
						logger.warn("deferred bot codeMode hot-switch failed; closing session for next-turn rebuild", {
							sessionId,
							mode: pendingCodeMode,
							error: String(error),
						});
						this.#pendingCodeModes.set(sessionId, pendingCodeMode);
						if (!isLiveSessionBusy(live)) this.close(sessionId);
					});
				}
				const recorder = this.#turnRecorders.get(sessionId);
				if (recorder) {
					// Attribution freeze (synchronous, inside the emit): queue the
					// turn-end tree capture and pre-read tool post-images NOW, so a
					// fast follow-up turn's mutations cannot leak into this turn's
					// end state while finalize waits on the recorder chain. Giant
					// grown files stay on the lazy async read (bounded sync read,
					// same event-loop discipline as pre-image capture).
					recorder.queueEndCapture();
					const postImages = new Map<string, string | null>();
					for (const absPath of recorder.pendingPaths()) {
						try {
							const stat = fs.statSync(absPath);
							if (!stat.isFile()) {
								postImages.set(absPath, null);
								continue;
							}
							if (stat.size > TURN_SNAPSHOT_MAX_FILE_BYTES * 4) continue;
							postImages.set(absPath, fs.readFileSync(absPath, "utf8"));
						} catch {
							postImages.set(absPath, null);
						}
					}
					void recorder
						.finalize(async absPath => {
							try {
								return await fs.promises.readFile(absPath, "utf8");
							} catch {
								return null;
							}
						}, postImages)
						.then(snapshot => {
							// Journaled announcement (turn_changes_recorded): the snap-
							// shot's durable coordinate. Published after finalize, so it
							// lands in the journal/stream strictly after this agent_end.
							if (!snapshot) return;
							try {
								live.publishWireEvent({ type: "turn_changes_recorded", turnSeq: snapshot.seq });
							} catch {
								// announcement is advisory; the snapshot RPC stays authoritative
							}
						})
						.catch(() => {});
				}
				// Bot part auto-switch (deterministic steward-lite): kept outside
				// the turnRecorder guard so LRU eviction never disables rollover.
				try {
					const owner = this.#cachePartOwner(live, sessionId);
					if (owner) {
						const usage = live.agentSession.getContextUsage();
						const force = this.#partForceSwitch.delete(sessionId);
						if (usage && usage.percent >= BOT_PART_SWITCH_PERCENT) {
							this.#schedulePartSwitch(owner.kind, owner.id, live.sessionId, force);
						}
					}
				} catch {
					// threshold check is advisory housekeeping
				}
				this.#partOwners.delete(sessionId);
				this.onAgentEnd?.(live, event);
			}
			// Live 消息树 seam(/tree 语义,2026-08-21):见 stampLiveMessageParentId。
			// 旧/持久化消息自带 parentId 时原样保留(helper 只补缺省)。
			if (event.type === "message_start" || event.type === "message_update" || event.type === "message_end") {
				const m = event.message as { role?: string; parentId?: string | null } | null;
				if (m !== null && typeof m === "object") {
					stampLiveMessageParentId(m, agentSession.sessionManager as unknown as LiveParentIdManager | null);
				}
			}
			if (event.type === "message_start") {
				this.onMessageStart?.(live, event);
			} else if (event.type === "message_update") {
				this.onMessageUpdate?.(live, event);
			}
			const wireEvent = toWireAgentEvent(event);
			if (!wireEvent) return;
			// Journal = single seq authority: broadcast seq == journal record
			// seq (see publishWireEvent). A durable start was already appended;
			// its delayed fan-out reuses that seq instead of duplicating the record.
			const durableSeq = live.durableToolIntentSeqs.get(event);
			live.durableToolIntentSeqs.delete(event);
			const seq = durableSeq ?? (live.journal ? live.journal.append(wireEvent) : 0);
			live.view.apply(wireEvent);
			// Persist immediately on custom-role lines and turn-lifecycle endings
			// (`message_end`, `turn_end`, `agent_end`) so a crash, abrupt quit,
			// or reload right after a reply finishes can never reopen a stale
			// `isStreaming: true` mid-stream snapshot (which `#finalizeInterruptedTail`
			// would falsely label INTERRUPTED / "Request was aborted").
			const persistNow =
				(wireEvent.type === "message_start" && "customType" in wireEvent.message) ||
				wireEvent.type === "message_end" ||
				wireEvent.type === "turn_end" ||
				wireEvent.type === "agent_end";
			if (persistNow) {
				if (persistTimer) {
					clearTimeout(persistTimer);
					persistTimer = undefined;
				}
				try {
					this.#store.upsert(sessionId, snapshotForPersist(), parentId, { force: true });
				} catch (error) {
					logger.warn("lifecycle snapshot persist failed", {
						sessionId,
						event: wireEvent.type,
						error: error instanceof Error ? error.message : String(error),
					});
				}
			} else {
				schedulePersist();
			}
			// Compact when the journal crosses a bound: fold the materialized
			// snapshot into a checkpoint and trim. Checked amortized (every
			// 200th event) so the read is cheap.
			eventsSinceCompactionCheck += 1;
			if (eventsSinceCompactionCheck >= 200 && live.journal) {
				eventsSinceCompactionCheck = 0;
				void live.journal
					.shouldCompact()
					.then(needed => {
						if (needed && live.journal) return live.journal.compact(live.journal.tailSeq, snapshotForPersist());
					})
					.catch(err => {
						// A failed compaction (e.g. transient Windows EPERM on
						// journal replace) must never bubble into the process
						// unhandledRejection postmortem — that kills the daemon
						// and drops every live session. Log and move on; the
						// next 200-event check retries.
						logger.error("journal compaction failed", {
							sessionId: live.sessionId,
							error: err instanceof Error ? err.message : String(err),
						});
					});
			}
			for (const send of live.subscribers.values()) {
				try {
					send({ kind: "event", seq, payload: wireEvent });
				} catch {
					// subscriber socket died; removed on close
				}
			}
			this.#publishProjectionChanges(live, wireEvent, seq);
		});
		const unsubscribePauseGate = pauseGate.onChange(paused => {
			const seq = 0;
			const payload = { paused, pausedAt: pauseGate.pausedAt ?? null };
			// Persist the transition so reactivation (idle-archive or daemon
			// restart) can rehydrate the gate; absence = not paused.
			writePauseSidecar(live.sessionId, paused, pauseGate.pausedAt ?? null, JOURNAL_DIR);
			for (const send of live.subscribers.values()) {
				try {
					send({ kind: "pause-state", seq, payload });
				} catch {
					// subscriber socket died; removed on close
				}
			}
		});
		this.#sessions.set(sessionId, live);
		// Notes that arrived while activation was in flight (after the manager
		// flush above) land on the live session now, still without a turn.
		this.#flushPendingReactionNotesToLive(sessionId, live);
		// Reattach a goal journaled in the resumed transcript. Without this a
		// daemon/GUI session loses the active goal on reactivation and the
		// continuation controller has nothing to drive.
		try {
			await live.goalController.reconcile();
		} catch (error) {
			logger.warn("goal reattach failed on adopt", {
				sessionId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		// M4 P1: rehydrate the per-session connector allowlist BEFORE any MCP
		// tools land — the filter must own the first refresh. null/absent =
		// unconfigured (legacy all-on semantics, nothing to do); an array
		// (including empty = zero MCP tools) applies immediately. Both this
		// and the push below serialize through the session's tool-registry
		// mutation queue, so enqueue order = execution order.
		const persistedMcpServers = (persisted?.header as unknown as Record<string, unknown> | undefined)?.mcpServers;
		if (Array.isArray(persistedMcpServers)) {
			const servers = persistedMcpServers.filter((s): s is string => typeof s === "string" && s.length > 0);
			void live.agentSession.setMCPServerAllowlist(servers).catch(error => {
				logger.warn("MCP server allowlist rehydrate failed on adopt", {
					sessionId,
					error: error instanceof Error ? error.message : String(error),
				});
			});
		}
		// This session's cwd-scoped MCP manager: tools connected before the
		// session existed (or while discovery was in flight) must land on it
		// now — the tools-changed callback only fires on FUTURE changes.
		this.#pushMcpToolsToSession(live);
		// Extension notification channels (P3): forward pushed messages to
		// the daemon server's broadcast. The subscriber is dropped when the
		// session closes (live is GC'd with the set); reload detaches the
		// channel atomically on the extension side.
		agentSession.extensionRunner?.onNotification((channel, message) => {
			this.#onExtensionNotification?.(channel, message);
		});
		// Claim process-level ownership only for a LIVE session. Snapshot-only
		// history reads (session.resume on an idle session) never reach here.
		try {
			live.ownerLock = await acquireSessionOwnerLock(sessionId, SESSION_LOCKS_DIR, {
				// Losing the file to another process means this LiveSession is no
				// longer the single writer. Dispose it here instead of letting it
				// keep appending to a journal someone else now owns.
				onLost: () => {
					logger.warn("session ownership lost; disposing the live session", { sessionId });
					live.dispose();
				},
			});
		} catch (error) {
			live.dispose();
			throw error;
		}
		// Settled background jobs are NOT replayed into the transcript. They are
		// tool-process noise: the model already received each result through the
		// tool result or the async-result follow-up, so a settlement card adds
		// nothing for it and reads as a duplicate row for the user — a burst of
		// them after a session reload made the tail look like it grew a second
		// list of tool calls (user report). The durable ledger row keeps the
		// outcome inspectable in the jobs pane, which is where an operator looks
		// for it.
		return live;
	}

	sessions(): IterableIterator<string> {
		return this.#sessions.keys();
	}

	/** All live sessions (extension-settings collection, …). */
	allSessions(): IterableIterator<LiveSession> {
		return this.#sessions.values();
	}

	/** Extension-contributed settings (registerSetting), host-level cache —
	 *  populated on session creation, survives session close. */
	extensionSettings(): ReadonlyMap<string, { setting: ExtensionSetting; extensionPath: string }> {
		return this.#extensionSettings;
	}

	get(sessionId: string): LiveSession | undefined {
		return this.#sessions.get(sessionId);
	}

	/** Re-key a live host entry after an in-place session identity change
	 *  (btwBranch's createBranchedSession swaps the session id) so RPCs
	 *  under the NEW id resolve to the same live session. */
	rekeySession(oldId: string, newId: string): void {
		if (oldId === newId || !this.#sessions.has(oldId)) return;
		const live = this.#sessions.get(oldId);
		if (!live) return;
		this.#sessions.delete(oldId);
		this.#sessions.set(newId, live);
	}

	/** True when the daemon journal holds this session (journal-only or live). */
	hasJournal(sessionId: string): boolean {
		return this.#store.hasSession(sessionId);
	}

	/** Compact workspace cards: live sessions first, then journal + SDK history. */
	async listWorkspaceSessions(): Promise<WorkspaceSessionInfo[]> {
		const rows = await this.knownSessions();
		const untitledIds = rows
			.filter(row => !row.title && this.get(row.sessionId)?.autoTitle !== false)
			.map(row => row.sessionId);
		const firstPrompts = this.#store.firstUserMessages(untitledIds);
		const out: WorkspaceSessionInfo[] = [];
		for (const row of rows) {
			const live = this.#sessions.get(row.sessionId);
			const agentSession = live?.agentSession as
				{ isStreaming?: boolean; sessionName?: string; cwd?: string } | undefined;
			// A card's lane is its owner, and a phone cannot look the owner's name up:
			// it has no `bot.list`. Reading it here (the same cached reader
			// `session.list` uses) puts the name on the one artifact every client gets.
			const ownerName = ownerDisplayName(row.owner, {
				botName: botId => botNameForListing(botId, this.agentDir()),
				groupName: groupId => readGroup(groupId, this.agentDir())?.name ?? null,
			});
			out.push({
				id: row.sessionId,
				title:
					(
						row.title ??
						(this.get(row.sessionId)?.autoTitle !== false ? firstPrompts[row.sessionId] : undefined) ??
						undefined
					)?.slice(0, 80) ?? null,
				cwd: row.cwd || agentSession?.cwd || null,
				messageCount: row.messageCount,
				working: live?.pauseGate.paused === true ? false : (agentSession?.isStreaming ?? false),
				paused: live?.pauseGate.paused === true,
				live: live !== undefined,
				...workspaceKindOf(
					row,
					row.owner?.kind === "group" &&
						(() => {
							try {
								const room = readGroup(row.owner.id, this.agentDir());
								return room !== null && isDirectRoom(room);
							} catch {
								return false;
							}
						})(),
				),
				...(ownerName ? { ownerName } : {}),
				updatedAt: row.updatedAt,
			});
		}
		return out;
	}

	/**
	 * Directory-change notifications. Fires on the global event bus when any
	 * agent starts/ends (working flips) and on live-session open/close.
	 */
	subscribeWorkspaceChanges(cb: () => void): () => void {
		this.#workspaceChangeListeners.add(cb);
		const onEvent = (event: unknown): void => {
			if (
				(event as { type?: string })?.type === "agent_start" ||
				(event as { type?: string })?.type === "agent_end"
			) {
				cb();
			}
		};
		const offBus = this.#eventBus.on("event", onEvent);
		return () => {
			this.#workspaceChangeListeners.delete(cb);
			offBus();
		};
	}

	/** Wake workspace-directory subscribers after a live-session open/close.
	 *  Listener failures must never break session lifecycle paths. */
	#notifyWorkspaceChanged(): void {
		for (const cb of [...this.#workspaceChangeListeners]) {
			try {
				cb();
			} catch {
				// advisory directory refresh; a broken subscriber must not fail create/close
			}
		}
	}

	/** Shared model registry (from the first live session). */
	registry(): ModelRegistry | undefined {
		return this.#registry ?? undefined;
	}

	/**
	 * Persist a header patch for a HISTORY (non-live) session — live ones
	 * carry their choices in the AgentSession, so these writes only land on
	 * the materialized snapshot. Used by setModel / setThinkingLevel so a
	 * resumed session picks up the user's choice next time it runs, and by the
	 * bot-lane create path for `kind` / `owner`.
	 */
	persistHeaderPatch(
		sessionId: string,
		patch: {
			model?: string;
			/** Optional wire metadata paired with `model` so history `state.model` stays accurate. */
			modelMeta?: { id: string; name?: string; provider?: string; contextWindow?: number };
			/** Explicit effort selector, or `"off"` / `null` to turn thinking off without falling back. */
			thinkingLevel?: string | null;
			memoryMode?: SessionMemoryMode;
			/** Local-agent engine route (`local:<bindingId>[/<modelId>]`), or null to clear back to native. */
			engine?: string | null;
			/** Previous native `provider/id` model before switching to a local agent. */
			previousNativeModel?: string | null;
			/** The session's agent preset; `modeId` is the pre-rename spelling. */
			agentPreset?: string | null;
			/** @deprecated Read-only fallback; new writes use `agentPreset`. */
			modeId?: string | null;
			projectMetadata?: Record<string, unknown> | null;
			/** M4 P1 连接器白名单。null = 清除回未配置;数组(可空)= 已配置。 */
			mcpServers?: string[] | null;
			/** 会话通道（bot lane 创建路径）。缺省 = 保持已持久化的值。 */
			kind?: SessionKind;
			/** 会话归属；与 `kind` 同属普通头键，随 `rest` 落盘。 */
			owner?: SessionOwner;
		},
	): boolean {
		const persisted = this.#store.load(sessionId);
		if (!persisted) return false;
		const { projectMetadata, mcpServers, engine, previousNativeModel, thinkingLevel, model, modelMeta, ...rest } =
			patch;
		persisted.header = { ...persisted.header, ...rest };
		const stateRec = (persisted.state ?? {}) as unknown as Record<string, unknown>;
		persisted.state = stateRec as unknown as typeof persisted.state;
		if ("model" in patch && typeof model === "string" && model.trim()) {
			const trimmed = model.trim();
			persisted.header.model = trimmed;
			if (modelMeta) {
				stateRec.model = {
					id: modelMeta.id,
					name: modelMeta.name ?? modelMeta.id,
					...(modelMeta.provider ? { provider: modelMeta.provider } : {}),
					...(modelMeta.contextWindow ? { contextWindow: modelMeta.contextWindow } : {}),
				};
			} else {
				const slashIdx = trimmed.indexOf("/");
				stateRec.model =
					slashIdx > 0 && slashIdx < trimmed.length - 1
						? {
								id: trimmed.slice(slashIdx + 1),
								name: trimmed.slice(slashIdx + 1),
								provider: trimmed.slice(0, slashIdx),
							}
						: { id: trimmed, name: trimmed };
			}
		}
		if ("thinkingLevel" in patch) {
			const normalized = typeof thinkingLevel === "string" && thinkingLevel.trim() ? thinkingLevel.trim() : "off";
			persisted.header.thinkingLevel = normalized;
			if (normalized !== "off") stateRec.thinkingLevel = normalized;
			else delete stateRec.thinkingLevel;
		}
		if (engine !== undefined) {
			const headerRec = persisted.header as unknown as Record<string, unknown>;
			if (engine === null) delete headerRec.engine;
			else headerRec.engine = engine;
		}
		if (previousNativeModel !== undefined) {
			const headerRec = persisted.header as unknown as Record<string, unknown>;
			if (previousNativeModel === null) delete headerRec.previousNativeModel;
			else headerRec.previousNativeModel = previousNativeModel;
		}
		// wire SessionHeader has no null member for projectMetadata, but the
		// store's "explicit key wins" contract needs the key PRESENT to clear —
		// write null through a Record escape.
		if (projectMetadata !== undefined) {
			if (projectMetadata === null) {
				(persisted.header as unknown as Record<string, unknown>).projectMetadata = null;
			} else {
				persisted.header.projectMetadata = projectMetadata;
			}
		}
		// M4 P1: same explicit-key contract — null clears (legacy semantics), an
		// array (including empty) is a meaningful configured state.
		if (mcpServers !== undefined) {
			(persisted.header as unknown as Record<string, unknown>).mcpServers = mcpServers;
		}
		// Header-only change on a snapshot whose entries may be byte-identical
		// to the last persist — force the JSON row (never throttled, P1-13).
		this.#store.upsert(sessionId, persisted, null, { force: true });
		if (patch.owner?.kind === "bot" || patch.owner?.kind === "group") {
			this.#partOwners.set(sessionId, { kind: patch.owner.kind, id: patch.owner.id });
		}
		return true;
	}

	/**
	 * Patch a history session's header even when the session has not yet been
	 * materialized into `#store` (e.g. CLI JSONL-only or journal-only sessions).
	 */
	async ensurePersistedHeaderPatch(
		sessionId: string,
		patch: Parameters<DaemonSessionHost["persistHeaderPatch"]>[1],
	): Promise<boolean> {
		if (this.persistHeaderPatch(sessionId, patch)) return true;
		let hydrated: Static<typeof sessionSnapshot>;
		try {
			hydrated = await this.snapshot(sessionId);
		} catch {
			return false;
		}
		this.#store.upsert(sessionId, hydrated as unknown as Parameters<ViewStore["upsert"]>[1], null, {
			force: true,
		});
		return this.persistHeaderPatch(sessionId, patch);
	}

	/**
	 * Read a HISTORY (non-live) session's persisted project metadata + cwd —
	 * the read half of the read-merge-write contract behind
	 * `session.setDesignSystem`: that RPC must merge the `designSystemId` key
	 * into the existing creation metadata (persistHeaderPatch replaces the
	 * whole `projectMetadata` key) and then mirror the merged result to
	 * `<cwd>/.musepi/project.json`. Returns null when the session is unknown.
	 */
	/** Recorder for one session, created on first use; the map is capped so
	 *  long-lived daemons with many sessions cannot grow it without bound.
	 *  Snapshots persist to the session's turnchanges sidecar, so an evicted
	 *  recorder reloads its retained turns on next use. */
	#recorderFor(sessionId: string): TurnChangeRecorder {
		let recorder = this.#turnRecorders.get(sessionId);
		if (!recorder) {
			if (this.#turnRecorders.size >= 32) {
				const oldest = this.#turnRecorders.keys().next().value;
				if (oldest !== undefined) this.#turnRecorders.delete(oldest);
			}
			recorder = new TurnChangeRecorder({ persistPath: turnChangesSidecarPath(sessionId, JOURNAL_DIR) });
			this.#turnRecorders.set(sessionId, recorder);
		}
		return recorder;
	}

	/** Turn-change summaries for the review surface (`session.turnChanges` RPC). */
	turnChangeSummaries(sessionId: string): TurnSummary[] {
		return this.#turnRecorders.get(sessionId)?.summaries() ?? [];
	}

	/** One file's turn-start/turn-end texts (`session.turnChangeDiff` RPC).
	 *  Object-stored sides are read back from the repository on demand. */
	async turnChangeDiff(
		sessionId: string,
		seq: number,
		filePath: string,
	): Promise<{ original: string | null; modified: string | null; binary: boolean; oversized: boolean } | null> {
		const recorder = this.#turnRecorders.get(sessionId);
		if (!recorder) return null;
		return recorder.resolveFileTexts(seq, filePath);
	}

	readProjectMetadata(sessionId: string): { metadata: Record<string, unknown> | null; cwd: string } | null {
		const persisted = this.#store.load(sessionId);
		if (!persisted) return null;
		const raw = (persisted.header as unknown as Record<string, unknown>).projectMetadata;
		const metadata =
			typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
		return { metadata, cwd: persisted.state?.cwd ?? "" };
	}

	/**
	 * M4 P1 `connectors.setSelected` 的宿主实现:写会话级连接器白名单并即时
	 * 生效。live 会话:允许名单先进 SessionTools(激活集当场重算),再落快照头;
	 * 历史会话:只落快照头(重激活时 adopt 回读)。servers = null 清除回未配置
	 * (存量「连接即启用」语义)。持久化失败(未知会话)抛错——与 setMode 同契约。
	 */
	/**
	 * Seed a bot session's connector selection from the bot's per-connector
	 * opt-outs (`offFor`): only when the session has no explicit selection
	 * yet (a composer choice always wins over the identity default).
	 * Best-effort — the SDK-side mount filter enforces the same opt-outs
	 * independently, so a failure here only costs the composer parity.
	 */
	async #applyBotConnectorDefaults(live: LiveSession, botId: string): Promise<void> {
		try {
			if (this.readSessionConnectors(live.sessionId) !== null) return;
			const offSet = await botConnectorOffSet(botId, this.agentDir());
			if (offSet.size === 0) return;
			const snapshot = await this.connectorsSnapshotForCwd(live.cwd);
			const selected = snapshot.servers
				.filter(server => {
					const connectorId = connectorIdFromServerName(server.name);
					return connectorId === undefined || !offSet.has(connectorId);
				})
				.map(server => server.name);
			await this.setSessionConnectors(live.sessionId, selected);
		} catch {
			// Defaults are advisory; mount filtering still applies the opt-outs.
		}
	}

	/**
	 * Re-derive a bot session's live selection after a per-bot connector
	 * toggle: off removes the connector server, on re-adds it (only when a
	 * selection exists or the toggle turns a connector off — turning one
	 * back on for an unconfigured session needs no write).
	 */
	async applyBotConnectorOff(botId: string, connectorId: string, off: boolean): Promise<boolean> {
		const sessionId = this.findBotSession(botId);
		if (!sessionId) return false;
		const serverName = connectorServerName(connectorId);
		const current = this.readSessionConnectors(sessionId);
		if (current === null && !off) return false;
		try {
			if (current === null) {
				const snapshot = await this.connectorsSnapshotForCwd(this.#sessions.get(sessionId)?.cwd ?? this.cwd());
				const selected = snapshot.servers.map(s => s.name).filter(name => name !== serverName);
				await this.setSessionConnectors(sessionId, selected);
				return true;
			}
			const next = off
				? current.filter(n => n !== serverName)
				: current.includes(serverName)
					? current
					: [...current, serverName];
			if (next.length === current.length && next.every((n, i) => n === current[i])) return false;
			await this.setSessionConnectors(sessionId, next);
			return true;
		} catch {
			return false;
		}
	}

	async setSessionConnectors(
		sessionId: string,
		servers: string[] | null,
	): Promise<{ ok: true; appliedToLive: boolean }> {
		const live = this.#sessions.get(sessionId);
		if (live) {
			await live.agentSession.setMCPServerAllowlist(servers);
		}
		if (!this.persistHeaderPatch(sessionId, { mcpServers: servers })) {
			throw new Error(`Unknown session: ${sessionId}`);
		}
		return { ok: true, appliedToLive: live !== undefined };
	}

	/**
	 * M4 P1 `connectors.list` 的选择态读半:某会话当前持久化的连接器白名单。
	 * null = 未配置(存量全量语义);数组(可空)= 已配置。未知会话返回 null。
	 */
	readSessionConnectors(sessionId: string): string[] | null {
		const persisted = this.#store.load(sessionId);
		if (!persisted) return null;
		const raw = (persisted.header as unknown as Record<string, unknown>).mcpServers;
		if (!Array.isArray(raw)) return null;
		return raw.filter((s): s is string => typeof s === "string" && s.length > 0);
	}

	/**
	 * M4 P1 `connectors.list` 的服务器面:某 live 会话 cwd 的 MCP 服务器清单
	 * + 真实健康态。只认 live 会话(composer chip 的场景);manager 尚未建立
	 * (该项目无任何 MCP 配置)返回空清单。返回 null = 会话不 live。
	 */
	connectorsSnapshot(sessionId: string): { servers: ConnectorServerInfo[] } | null {
		const live = this.#sessions.get(sessionId);
		if (!live) return null;
		const manager = this.#mcpManagers.get(live.cwd);
		if (!manager) return { servers: [] };
		return { servers: this.#connectorServersFromManager(manager) };
	}

	/**
	 * The live cwd-scoped MCP manager, if a session ever created one. A by-name
	 * probe uses it to resolve stored credentials; absent means the probe must
	 * report that credentials are unavailable rather than connect bare.
	 */
	mcpManagerForCwd(cwd: string): MCPManager | undefined {
		return this.#mcpManagers.get(cwd);
	}

	/**
	 * Resolve (lazily building) the shared MCP manager for a cwd — the
	 * tool-watch seam's entry: a watch check in a cwd no session has
	 * visited yet still reaches that cwd's connected integrations (the
	 * manager is built once per cwd, its discovery connects in the
	 * background exactly as connectorsSnapshotForCwd relies on).
	 */
	async ensureMcpManagerForCwd(cwd: string): Promise<MCPManager> {
		const discovery = await this.#discoveryFor(cwd, getAgentDir());
		return this.#ensureMcpManager(cwd, discovery);
	}

	/**
	 * M4 P1 `connectors.list` 的空态半:某 cwd 的 MCP 服务器清单 + 真实健康态,
	 * 不依赖 live 会话(空态输入框/欢迎页也要能看能选)。按需拉起该 cwd 的共享
	 * manager(与 createSession 同一 #ensureMcpManager 路径,manager 每 cwd 只建
	 * 一次,不会为重复查询起多套服务器子进程)。选择态不在此读——空态没有会话
	 * 头,选择由客户端暂存、会话创建后写回(见 GUI useConnectors)。
	 */
	async connectorsSnapshotForCwd(cwd: string): Promise<{ servers: ConnectorServerInfo[] }> {
		const manager = await this.ensureMcpManagerForCwd(cwd);
		return { servers: this.#connectorServersFromManager(manager) };
	}

	/** Resolve cached MCP resources and URI templates for a session or cwd without spawning new managers unnecessarily. */
	async mcpResourcesSnapshot(sessionId: string | undefined, cwd: string | undefined): Promise<MCPResourceEntry[]> {
		const resolvedCwd = (sessionId ? this.#sessions.get(sessionId)?.cwd : undefined) ?? cwd;
		const manager = resolvedCwd ? this.#mcpManagers.get(resolvedCwd) : undefined;
		return manager ? manager.getAllResources() : [];
	}

	/** Forward MCP `completion/complete` to a live workspace manager's connected server. */
	async mcpComplete(
		sessionId: string | undefined,
		cwd: string | undefined,
		serverName: string,
		params: MCPCompletionParams,
	): Promise<MCPCompletionResult> {
		const resolvedCwd = (sessionId ? this.#sessions.get(sessionId)?.cwd : undefined) ?? cwd;
		const manager = resolvedCwd ? this.#mcpManagers.get(resolvedCwd) : undefined;
		return manager ? manager.completeServer(serverName, params) : { completion: { values: [] } };
	}

	/**
	 * Reconcile every cached MCP manager with the current config and push the
	 * resulting tools into live sessions. Called after the user-level
	 * `mcp.json` changes (integrations install/remove): connections are
	 * added, removed, or replaced in place instead of waiting for a daemon
	 * restart, matching the workspace-scoped managers other clients use.
	 */
	async reloadMcpConnectors(): Promise<{ managers: number; sessions: number }> {
		let managers = 0;
		let sessions = 0;
		for (const [cwd, manager] of [...this.#mcpManagers]) {
			try {
				const discovery = await this.#discoveryFor(cwd, getAgentDir());
				const settings = discovery.settings;
				// A login (desktop `mcp.oauth.*`, TUI `/mcp`) writes through the
				// registry instance that owns it. A manager in another workspace
				// holds its own AuthStorage cache over the same store, so refresh it
				// here — otherwise the reconnect below cannot see the new grant until
				// the daemon restarts.
				try {
					await discovery.modelRegistry.authStorage.reload();
				} catch (error) {
					logger.warn("MCP auth storage reload failed", {
						path: cwd,
						error: error instanceof Error ? error.message : String(error),
					});
				}
				await manager.reloadServers({
					onStatus: event => this.#eventBus.emit(MCP_CONNECTION_STATUS_EVENT_CHANNEL, event),
					enableProjectConfig: settings.get("mcp.enableProjectConfig") ?? true,
					filterExa: true,
					filterBrowser: settings.get("browser.enabled") ?? false,
				});
				managers += 1;
			} catch (error) {
				logger.warn("MCP reload failed", {
					path: cwd,
					error: error instanceof Error ? error.message : String(error),
				});
				continue;
			}
			const tools = manager.getTools();
			for (const live of this.#sessions.values()) {
				if (live.cwd !== cwd || live.agentSession.isDisposed) continue;
				try {
					await live.agentSession.refreshMCPTools(tools);
					sessions += 1;
				} catch (error) {
					logger.warn("MCP tool refresh failed after reload", {
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
		}
		return { managers, sessions };
	}

	/** manager → wire 清单的映射(connectorsSnapshot 两路共用)。 */
	#connectorServersFromManager(manager: MCPManager): ConnectorServerInfo[] {
		return manager.getServerNames().map(name => {
			const config = manager.getServerConfig(name);
			const transport =
				config?.type ?? (config && "command" in config && config.command ? ("stdio" as const) : ("http" as const));
			const auth = manager.getServerAuthInfo(name);
			return {
				name,
				transport,
				status: manager.getConnectionStatus(name),
				...(auth.authType ? { authType: auth.authType } : {}),
				...(auth.authenticated !== undefined ? { authenticated: auth.authenticated } : {}),
				...(auth.authRequired ? { authRequired: true } : {}),
				...(auth.scopes ? { scopes: auth.scopes } : {}),
				...(auth.authDomain ? { authDomain: auth.authDomain } : {}),
			};
		});
	}

	/** Ensure the shared registry exists without requiring a live session. */
	async ensureRegistry(): Promise<ModelRegistry | null> {
		if (this.#registry) return this.#registry;
		// Deduplicate concurrent bootstraps (the GUI fires several
		// provider/model RPCs at once on fresh roots): every caller awaits the
		// same in-flight promise, and the shared session-bootstrap lock
		// serializes this against a racing sessions.create.
		this.#registryBootstrap ??= this.#withSessionBootstrapLock(async () => {
			const discovery = await this.#discoveryFor(this.#options.cwd ?? process.cwd(), getAgentDir());
			this.#registry = discovery.modelRegistry;
			this.#settings ??= discovery.settings;
			return this.#registry;
		}).finally(() => {
			this.#registryBootstrap = null;
		});
		return this.#registryBootstrap;
	}

	/**
	 * Shared auth storage for services that persist credentials without a live
	 * session (MCP OAuth login is the desktop equivalent of the TUI's
	 * `/mcp` reauth). Bootstraps the registry on first use; null only when the
	 * registry could not be built.
	 */
	async authStorage(): Promise<AuthStorage | null> {
		const registry = await this.ensureRegistry();
		return registry?.authStorage ?? null;
	}

	/** Global settings for the settings.* RPCs (null before any session). */
	settings(): Settings | null {
		return this.#settings;
	}

	/**
	 * The agent directory bot identity and workspace resolution must use.
	 *
	 * `bot.upsert` writes through `Settings.getAgentDir()`, so a read that used
	 * the process default instead would resolve a DIFFERENT root whenever the
	 * two diverge (a named state home, or a test that isolates the dir after
	 * settings were built) — the panel would list a bot that `session.create`
	 * cannot find. One accessor, used by every bot path.
	 */
	agentDir(): string {
		return this.#settings?.getAgentDir() ?? getAgentDir();
	}

	/** Daemon working directory (notes/other project-scoped RPCs). */
	cwd(): string {
		return this.#options.cwd ?? process.cwd();
	}

	/**
	 * Preload the workspace's extension modes at daemon startup so agent presets
	 * declared by extensions are listable before any session exists (dsh's host
	 * presets). The load goes through the shared session-plugin cache, so the
	 * first real session reuses these instances instead of running the factories
	 * again; `mountPlugin` records the modes in the host registry.
	 */
	/**
	 * The tool handles behind the loopback MCP surface, acting as `botId`:
	 * the same team/message/schedule handles a live bot session gets, so
	 * MCP calls run through the identical permission and privacy gates —
	 * no MCP-only write path exists. `schedule` is null when no scheduled
	 * -task provider is wired (host-only tests).
	 */
	botMcpToolHandles(botId: string): {
		team: BotTeamHandle;
		message: MessageBotHandle;
		schedule: ScheduledTaskHandle | null;
	} {
		const identity = readBot(botId, this.agentDir());
		const workspace = identity ? resolveBotWorkspace(identity, this.agentDir()) : null;
		const cwd = workspace && !("error" in workspace) ? workspace.path : this.cwd();
		return {
			team: this.#botTeamHandle(botId),
			message: {
				sender: () => botId,
				resolve: target => this.#resolveBotTargetFor(target, botId),
				send: input => this.sendBotMessage({ ...input, fromBotId: botId }),
			},
			schedule: this.#scheduledTaskProvider?.(cwd, botId, () => undefined) ?? null,
		};
	}

	async preloadExtensionModes(cwd: string = this.cwd()): Promise<void> {
		const discovery = await this.#discoveryFor(cwd, getAgentDir());
		const { loadSessionPluginsCached } = await import("../extensibility/plugins/runtime/session-loader");
		const loaded = await loadSessionPluginsCached(discovery.extensionPaths, cwd, this.#eventBus);
		loaded.release();
		// Profile preload point (adjacent by requirement): the preset
		// registry's synchronous lookup reads ONLY its preloaded profile
		// partition, so every startup-preloaded cwd also preloads that
		// partition here — after the extension load above has recorded the
		// static host modes the registry layers over it.
		await this.presetRegistry.ensureProfile(cwd, os.homedir());
	}

	/**
			return view.cursor;
		// ever served through the live-session snapshot override, never
		// from the store.
		const snap = snapshot;
		if (snap && typeof snap === "object" && "state" in snap && snap.state && typeof snap.state === "object") {
			const state = snap.state as { isStreaming?: unknown; queuedMessageCount?: unknown };
			state.isStreaming = false;
			state.queuedMessageCount = 0;
		}
		this.#store.upsert(sessionId, snapshot as never, null, { force: true });
	}

	/** Refresh a live session's idle clock (called on session.send). */
	touch(sessionId: string): void {
		const live = this.#sessions.get(sessionId);
		if (!live) return;
		live.lastActivity = Date.now();
		this.#rearmIdleTimer(sessionId, live);
	}

	/**
	 * Activity ping from the agent loop (issue #16). Keeps the idle-dispose
	 * clock honest — a long tool call or an autonomous Goal round is real
	 * activity — WITHOUT cancelling a pending idle recap, which `touch` does.
	 */
	#noteActivity(sessionId: string): void {
		const live = this.#sessions.get(sessionId);
		if (!live) return;
		live.lastActivity = Date.now();
		this.#rearmIdleTimer(sessionId, live);
	}

	#rearmIdleTimer(sessionId: string, live: LiveSession): void {
		if (!live.idleTimer) return;
		clearTimeout(live.idleTimer);
		live.idleTimer = setTimeout(() => this.#onIdleTimeout(sessionId), IDLE_TIMEOUT_MS);
		live.idleTimer.unref?.();
	}

	/**
	 * Idle-timer expiry (issue #16): a session still running tools / streaming
	 * is NOT idle — re-arm instead of disposing. Without this the per-session
	 * timer killed background work on a fixed 30-minute schedule regardless of
	 * what the session was doing.
	 */
	#onIdleTimeout(sessionId: string): void {
		const live = this.#sessions.get(sessionId);
		if (!live) return;
		if (isLiveSessionBusy(live)) {
			live.lastActivity = Date.now();
			live.idleTimer = setTimeout(() => this.#onIdleTimeout(sessionId), IDLE_TIMEOUT_MS);
			live.idleTimer.unref?.();
			return;
		}
		const now = Date.now();
		this.#recordEviction(
			{
				sessionId,
				reason: "idle-timeout",
				idleMs: Math.max(0, now - live.lastActivity),
			},
			now,
			this.#liveBudgetState?.budget ?? this.#liveBudgetPolicy.base,
		);
		this.close(sessionId);
	}

	/** Report the GUI composer's un-sent draft (recap editor-draft guard).
	 *  A present draft cancels any scheduled/in-flight recap; clearing it
	 *  does NOT re-arm — the next agent_end schedules again (TUI parity). */
	setEditorDraft(sessionId: string, draft: boolean): void {
		const live = this.#sessions.get(sessionId);
		if (!live) return;
		live.editorDraft = draft;
	}

	/**
	 * Close a live session: dispose the AgentSession, drop subscribers, remove
	 * from the live map. Journal + materialized view are retained — the session
	 * stays listed and resumable as snapshot-only history. Idempotent.
	 */
	close(sessionId: string): void {
		const live = this.#sessions.get(sessionId);
		if (!live) return;
		if (live.idleTimer) {
			clearTimeout(live.idleTimer);
			live.idleTimer = null;
		}
		this.#sessions.delete(sessionId);
		this.#notifyWorkspaceChanged();
		this.#projections.clear(sessionId);
		// A tool call parked on a browser grant must not outlive its session: the
		// flow's callback listener would keep a dead conversation waiting.
		for (const record of live.pendingMcpAuth.values()) {
			void this.#mcpAuthFlow?.cancel(record.flowId);
		}
		live.pendingMcpAuth.clear();
		void disposeLocalDriversForSession(live.agentSession.sessionId);
		live.dispose();
	}

	/** Record a scanner/timer eviction for diagnostics and log it once. */
	#recordEviction(
		decision: { sessionId: string; reason: LiveDisposalReason; idleMs: number },
		now: number,
		budget: number,
	): void {
		const record: LiveBudgetEvictionRecord = {
			sessionId: decision.sessionId,
			reason: decision.reason,
			at: now,
			idleMs: decision.idleMs,
			liveCount: this.#sessions.size,
			budget,
			pressure: this.#liveBudgetReading?.pressure ?? null,
		};
		this.#recentEvictions.push(record);
		if (this.#recentEvictions.length > LIVE_BUDGET_EVICTION_LOG_LIMIT) {
			this.#recentEvictions.splice(0, this.#recentEvictions.length - LIVE_BUDGET_EVICTION_LOG_LIMIT);
		}
		logger.info("live session evicted", { ...record });
	}

	/**
	 * One idle-scanner tick: sample memory, advance the live-session budget,
	 * then close idle sessions past the timeout or the current budget. Public
	 * so diagnostics/tests can trigger a deterministic tick without waiting
	 * for the 60s interval; the interval calls this same method.
	 */
	scanIdleSessions(now: number = Date.now()): LiveBudgetDiagnostics {
		let sample: LiveBudgetMemorySample | null = null;
		try {
			sample = this.#liveBudgetSampler();
		} catch (error) {
			logger.warn("live-session budget: memory sampler failed; holding budget", {
				error: error instanceof Error ? error.message : String(error),
			});
		}
		const previous = this.#liveBudgetState;
		const previousBudget = previous?.budget ?? this.#liveBudgetPolicy.base;
		const transition = nextLiveBudgetState(previous, sample, this.#liveBudgetPolicy);
		this.#liveBudgetState = transition.state;
		this.#liveBudgetSample = sample;
		this.#liveBudgetReading = transition.reading;
		this.#liveBudgetAction = transition.action;
		this.#liveBudgetSampledAt = now;
		if (transition.state.budget !== previousBudget) {
			logger.info("live-session budget updated", {
				from: previousBudget,
				to: transition.state.budget,
				action: transition.action,
				pressure: transition.reading.pressure,
				liveCount: this.#sessions.size,
			});
		}
		// Policy lives in `planIdleDisposal` (pure, clock injected) — a working
		// session is never reaped here (issue #16); the cap is the current
		// memory-aware budget rather than a fixed constant.
		for (const decision of planIdleDisposal(this.#sessions, now, IDLE_TIMEOUT_MS, transition.state.budget)) {
			this.#recordEviction(decision, now, transition.state.budget);
			this.close(decision.sessionId);
		}
		return this.liveBudgetDiagnostics();
	}

	/** Read-only diagnostics for the daemon's live-session budget. */
	liveBudgetDiagnostics(): LiveBudgetDiagnostics {
		const state = this.#liveBudgetState;
		return {
			liveCount: this.#sessions.size,
			budget: state?.budget ?? this.#liveBudgetPolicy.base,
			action: this.#liveBudgetAction,
			pressure: this.#liveBudgetReading?.pressure ?? null,
			pressureDetail: this.#liveBudgetReading,
			memory: liveBudgetMemoryMetrics(this.#liveBudgetSample, this.#liveBudgetReading),
			highPressureStreak: state?.highPressureStreak ?? 0,
			policy: { ...this.#liveBudgetPolicy },
			limits: { idleTimeoutMs: IDLE_TIMEOUT_MS, scanIntervalMs: IDLE_SCAN_INTERVAL_MS },
			lastSampleAt: this.#liveBudgetSampledAt,
			recentEvictions: [...this.#recentEvictions].reverse(),
		};
	}

	/** Baseline projection values for a snapshot/subscribe consumer. */
	projectionsSnapshot(sessionId: string): SessionProjectionSnapshot | undefined {
		return this.#projections.snapshot(sessionId);
	}

	/** Push every current projection value to one connection. Used after a
	 *  gap-recovery replay: replayed journal events carry no projection frames,
	 *  so the baseline reconciles anything missed while disconnected. */
	#emitProjectionBaseline(sessionId: string, conn: DaemonConnection): void {
		const baseline = this.#projections.snapshot(sessionId);
		if (!baseline) return;
		this.emitEvent(conn, {
			kind: "projection",
			seq: 0,
			sessionId,
			payload: {
				changes: Object.entries(baseline.values).map(([key, value]) => ({ key, value })),
			},
		});
	}

	/** Publish the session's goal/plan projection after an RPC wrote it.
	 *  Called by `session.setGoal` / `session.setPlan` (and the `/goal`
	 *  lifecycle ops): those switch state on the live AgentSession without a
	 *  journal record, so without this call the projection never learns and
	 *  clients would have to poll. Cheap and idempotent — an unchanged sample
	 *  produces no frame. */
	publishSessionModeProjection(sessionId: string): void {
		const live = this.#sessions.get(sessionId);
		if (!live) return;
		this.#publishProjectionChanges(live, { type: "session_mode_changed" }, 0);
	}

	/** Drive every projection unit for one committed event and push only the
	 *  views that moved. Non-streaming display state; carries the journal seq
	 *  for diagnostics but clients apply it ungated (projection rows have
	 *  their own last-write semantics). */
	#publishProjectionChanges(live: LiveSession, event: ProjectionEvent, seq: number): void {
		const changes = this.#projections.applyEvent(live.sessionId, event);
		if (changes.length === 0) return;
		for (const send of live.subscribers.values()) {
			try {
				send({ kind: "projection", seq, payload: { changes } });
			} catch {
				// subscriber socket died; removed on close
			}
		}
	}

	// ═══════════════════════════════════════════════════════════════════
	// Background bot helpers (W514 · experimental, default off)
	// ═══════════════════════════════════════════════════════════════════

	#registerHelperParent(live: LiveSession, botId: string): void {
		this.#helperParentDisposers.get(live.sessionId)?.();
		const dispose = registerBotHelperParentHost(live.sessionId, {
			start: (input: HelperStartInput) => this.#startBotHelper(live, botId, input),
		});
		this.#helperParentDisposers.set(live.sessionId, dispose);
	}

	#emitHelperEvent(
		parentSessionId: string,
		kind: "helper-started" | "helper-updated" | "helper-completed",
		payload: HelperCardPayload,
	): void {
		const live = this.#sessions.get(parentSessionId);
		if (live) {
			for (const send of live.subscribers.values()) {
				try {
					send({ kind, seq: 0, payload });
				} catch {
					// subscriber socket died; removed on close
				}
			}
		}
		emitBotHelperSubagentTelemetry(this.#eventBus, parentSessionId, kind, payload);
		this.#notifyBotsActivity();
	}

	#helperAttachmentsFromParent(parentLive: LiveSession): {
		images: ImageContent[];
		videos: VideoContent[];
		refs: string[];
	} {
		const manager = parentLive.agentSession.sessionManager as {
			getEntries?: () => unknown[];
			getBranch?: () => unknown[];
		};
		const entries = manager.getEntries?.() ?? manager.getBranch?.() ?? [];
		let lastUser: { role?: unknown; content?: unknown } | undefined;
		for (let i = entries.length - 1; i >= 0; i--) {
			const raw = entries[i] as { type?: unknown; message?: { role?: unknown; content?: unknown } };
			const message = (raw?.type === "message" && raw.message ? raw.message : raw) as {
				role?: unknown;
				content?: unknown;
			};
			if (message?.role === "user") {
				lastUser = message;
				break;
			}
		}
		if (!lastUser) return { images: [], videos: [], refs: [] };
		const content = lastUser.content;
		const images: ImageContent[] = [];
		const videos: VideoContent[] = [];
		let text = "";
		if (typeof content === "string") text = content;
		else if (Array.isArray(content)) {
			for (const block of content) {
				const b = block as { type?: unknown; text?: unknown };
				if (b?.type === "image") images.push(block as ImageContent);
				else if (b?.type === "video") videos.push(block as VideoContent);
				else if (b?.type === "text" && typeof b.text === "string") text += `${b.text}\n`;
			}
		}
		return { images, videos, refs: extractAttachmentRefLines(text) };
	}

	async #startBotHelper(
		parentLive: LiveSession,
		botId: string,
		input: HelperStartInput,
	): Promise<HelperStartToolResult> {
		const settings = parentLive.agentSession.settings as unknown as Settings;
		if (settings.get("bots.experimentalHelper") !== true) {
			return {
				ok: false,
				code: "disabled",
				error: "Background helpers are disabled. Enable 'Background helpers for bots (experimental)' in Settings → Model → Bots first.",
			};
		}
		const bot = readBot(botId, this.agentDir());
		if (!bot) return { ok: false, code: "unavailable", error: `Unknown bot: ${botId}` };
		// The bridge is registered per live bot session, so this also proves
		// the calling session is that bot's current private chat (never a room,
		// a workbench session, or another bot).
		if (this.findBotSession(botId) !== parentLive.sessionId) {
			return { ok: false, code: "unavailable", error: "run_subagent is only available in a bot's private chat." };
		}
		const exhaustedBudget = checkHardBudgetExhausted(
			parentLive.agentSession as unknown as Parameters<typeof checkHardBudgetExhausted>[0],
		);
		if (exhaustedBudget) {
			return { ok: false, code: "unavailable", error: formatHardBudgetError("Bot helper", exhaustedBudget) };
		}
		const reserved = reserveHelper(
			{
				callId: input.callId,
				name: input.name,
				task: input.task,
				...(input.instructions ? { instructions: input.instructions } : {}),
				botId,
				parentSessionId: parentLive.sessionId,
			},
			this.agentDir(),
		);
		if (!reserved.ok) {
			return {
				ok: false,
				code: "cap",
				error: `4 background helpers are already running for this bot. Wait for a result or stop one before starting another.`,
			};
		}
		const record = reserved.record;
		const note = helperStartedNote(record.name);
		if (!reserved.created) return { ok: true, helperId: record.id, name: record.name, note };
		this.#emitHelperEvent(parentLive.sessionId, "helper-started", helperCardPayload(record));
		const attachments = this.#helperAttachmentsFromParent(parentLive);
		void this.#runBotHelper(record, parentLive.sessionId, botId, attachments).catch(error => {
			logger.warn("background helper run failed", { helperId: record.id, error: String(error) });
			void this.#failRunningHelper(record.id, error instanceof Error ? error.message : String(error));
		});
		return { ok: true, helperId: record.id, name: record.name, note };
	}

	/** Forward helper asks/approvals to the parent chat when it is live; if the
	 *  parent chat cannot answer (closed/deleted), throw so the helper fails
	 *  cleanly instead of hanging forever on a card nobody can see. */
	#helperUiContext(parentSessionId: string, fallback: ExtensionUIContext): ExtensionUIContext {
		const host = this;
		const forward = (method: string) =>
			function (this: unknown, ...args: unknown[]): unknown {
				const live = host.#sessions.get(parentSessionId);
				if (!live) {
					throw new Error("The bot's chat is not open to answer; this helper cannot ask the user right now.");
				}
				const target = live.approvals.uiContext as unknown as Record<string, (...a: unknown[]) => unknown>;
				const fn = target[method];
				if (typeof fn !== "function") return Promise.resolve(undefined);
				return fn.apply(live.approvals.uiContext, args);
			};
		return new Proxy(fallback, {
			get(target, prop, receiver) {
				if (
					prop === "select" ||
					prop === "confirm" ||
					prop === "input" ||
					prop === "custom" ||
					prop === "askDialog"
				) {
					return forward(String(prop));
				}
				return Reflect.get(target, prop, receiver);
			},
		});
	}

	#lastHelperAssistantText(agentSession: AgentSession): string {
		const entries = agentSession.sessionManager.getBranch() as unknown as Array<{
			type?: unknown;
			message?: { role?: unknown; content?: unknown };
		}>;
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i];
			if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
			const content = entry.message.content;
			if (typeof content === "string") {
				if (content.trim()) return content.trim();
				continue;
			}
			if (!Array.isArray(content)) continue;
			const text = content
				.map(block => block as { type?: unknown; text?: unknown })
				.filter(block => block?.type === "text" && typeof block.text === "string")
				.map(block => block.text as string)
				.join("")
				.trim();
			if (text) return text;
		}
		return "";
	}

	#updateHelperProgressFromEvent(helperId: string, progress: string): void {
		const record = readBotHelper(helperId, this.agentDir());
		if (record?.status !== "running") return;
		if (this.#helperLastProgress.get(helperId) === progress) return;
		const updated = updateHelperProgress(helperId, progress, this.agentDir());
		if (updated?.status !== "running") return;
		this.#helperLastProgress.set(helperId, progress);
		this.#emitHelperEvent(updated.parentSessionId, "helper-updated", helperCardPayload(updated));
	}

	#disposeHelperRun(helperId: string, options: { abort?: boolean } = {}): void {
		const run = this.#helperRuns.get(helperId);
		if (!run) return;
		this.#helperRuns.delete(helperId);
		this.#helperLastProgress.delete(helperId);
		try {
			run.unsubscribe();
		} catch {
			// listener already detached
		}
		// Cancel first, wait for the aborted run to settle, then tear the
		// session and local driver down. Killing the child before the cancel
		// notification lands would lose an in-flight ACP cancel (and any tool
		// cancellation cleanup); keep the order async after the card settles.
		void (async () => {
			if (options.abort) {
				try {
					await run.agentSession.abort({ reason: "Background helper stopped" });
				} catch {
					// session may already be settling
				}
			}
			try {
				await run.agentSession.dispose();
			} catch (error) {
				logger.debug("background helper dispose failed", { helperId, error: String(error) });
			}
			// Release the hidden session's local-agent driver/process too; helper
			// sessions never go through the daemon live-session close path.
			void disposeLocalDriversForSession(run.helperSessionId).catch(() => {});
		})();
		try {
			fs.rmSync(run.helperSessionDir, { recursive: true, force: true });
		} catch {
			// best-effort hidden transcript cleanup
		}
	}

	#removeHelperSessionArtifacts(record: BotHelperRecord): void {
		try {
			fs.rmSync(path.join(helperSessionsDir(this.agentDir()), record.id), { recursive: true, force: true });
		} catch {
			// best-effort
		}
		if (record.helperSessionFile) {
			try {
				fs.rmSync(record.helperSessionFile, { force: true });
			} catch {
				// best-effort
			}
		}
	}

	async #failRunningHelper(helperId: string, message: string, agentDir: string = this.agentDir()): Promise<void> {
		const finished = finishHelper(helperId, "failed", message || "The helper failed.", agentDir);
		if (!finished) return;
		this.#disposeHelperRun(helperId, { abort: true });
		this.#removeHelperSessionArtifacts(finished);
		this.#emitHelperEvent(finished.parentSessionId, "helper-completed", helperCardPayload(finished));
		await this.#settleHelperResult(finished);
	}

	async #runBotHelper(
		record: BotHelperRecord,
		parentSessionId: string,
		botId: string,
		attachments: { images: ImageContent[]; videos: VideoContent[]; refs: string[] },
	): Promise<void> {
		const agentDir = this.agentDir();
		const bot = readBot(botId, agentDir);
		if (!bot) {
			await this.#failRunningHelper(record.id, "The bot was deleted before the helper started.", agentDir);
			return;
		}
		const workspace = resolveBotWorkspace(bot, agentDir);
		if ("error" in workspace) {
			await this.#failRunningHelper(record.id, workspace.error, agentDir);
			return;
		}
		if (!bot.workspace?.trim()) fs.mkdirSync(workspace.path, { recursive: true });
		const cwd = workspace.path;
		const { createAgentSession } = await import("../sdk");
		const discovery = await this.#discoveryFor(cwd, getAgentDir(), []);
		const mcpManager = await this.#ensureMcpManager(cwd, discovery);
		const boundEngineId = localEngineIdOf(bot.engine);
		const boundSelectedModel = localEngineModelOf(bot.engine);
		let boundLocalModel: ReturnType<typeof localAgentModel> | undefined;
		if (boundEngineId) {
			const custom = sanitizeCustomLocalAgents(discovery.settings.get("localAgents.custom"));
			const boundRef = parseProfileEngineRef(boundEngineId);
			const builtin = builtinLocalAgent(boundRef.engineId);
			const entry = custom.find(candidate => candidate.id === boundEngineId);
			const profile = boundRef.profileId
				? sanitizeLocalAgentProfiles(discovery.settings.get("localAgents.profiles")).find(
						candidate => candidate.engineId === boundRef.engineId && candidate.id === boundRef.profileId,
					)
				: undefined;
			const specCommand = entry?.command ?? builtin?.command;
			if ((boundRef.profileId && !profile) || !specCommand) {
				await this.#failRunningHelper(
					record.id,
					`bot "${bot.id}" is bound to an unavailable local agent "${boundEngineId}"; register it in Settings → Local agents or unbind the bot`,
					agentDir,
				);
				return;
			}
			if (!findExecutable(specCommand)) {
				await this.#failRunningHelper(
					record.id,
					`bot "${bot.id}" is bound to local agent "${boundEngineId}" ("${specCommand}"), which is not detected on this machine; install it or sign in, then retry`,
					agentDir,
				);
				return;
			}
			const baseName = entry?.name ?? (builtin && profile ? `${builtin.name} (${profile.name})` : builtin?.name);
			boundLocalModel = localAgentModel(
				boundEngineId,
				boundSelectedModel && baseName ? `${baseName} · ${boundSelectedModel}` : baseName,
			);
		}
		const agentPreset = bot.preset?.trim() || undefined;
		const presetSettings = agentPreset ? await this.#presetSettingsFor(agentPreset, cwd) : undefined;
		const codeMode = resolveBotCodeMode(bot, discovery.settings, presetSettings);
		if (boundLocalModel) ensureLocalAcpApiRegistered();
		const { SessionManager } = await import("../session/session-manager");
		const helperSessionDir = path.join(helperSessionsDir(agentDir), record.id);
		fs.mkdirSync(helperSessionDir, { recursive: true });
		const helperSessionManager = SessionManager.create(cwd, helperSessionDir);
		const basePrompt = await desktopSessionPromptInputs(cwd);
		const persona = renderBotPersona(botId, agentDir);
		const helperPrompt = renderBotHelperPromptSection({ name: record.name, botName: bot.name, task: record.task });
		const appendSystemPrompt = [basePrompt.appendSystemPrompt, persona, helperPrompt]
			.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
			.join("\n\n");
		const parentLive = this.#sessions.get(parentSessionId);
		if (!parentLive) {
			await this.#failRunningHelper(record.id, "The bot's chat closed before the helper started.", agentDir);
			return;
		}
		const uiContext = this.#helperUiContext(parentSessionId, parentLive.approvals.uiContext);
		const helperExtraDirs = bot.extraWorkspaces ?? [];
		const helperAdditionalDirs =
			helperExtraDirs.length > 0
				? Array.from(
						new Set([
							...((discovery.settings.get("workspace.additionalDirectories") as string[] | undefined) ?? []),
							...helperExtraDirs,
						]),
					)
				: undefined;
		const result = await this.#withSessionBootstrapLock(async () =>
			createAgentSession({
				cwd,
				...(helperAdditionalDirs ? { additionalDirectories: helperAdditionalDirs } : {}),
				sessionManager: helperSessionManager,
				hasUI: true,
				viewerSurface: true,
				interfaceLabel: "desktop (GUI)",
				eventBus: new SessionScopedEventBus(this.#eventBus, ""),
				settings: discovery.settings,
				modelRegistry: discovery.modelRegistry,
				contextFiles: discovery.contextFiles,
				promptTemplates: discovery.promptTemplates,
				slashCommands: discovery.slashCommands,
				skills: discovery.skills,
				preloadedExtensionPaths: discovery.extensionPaths,
				mcpManager,
				customTools: [
					...this.#extensionManagerTools(),
					...this.#dynamicPluginTools(),
					...this.#pluginManagerTools(cwd),
				],
				...(basePrompt.customSystemPrompt ? { customSystemPrompt: basePrompt.customSystemPrompt } : {}),
				appendSystemPrompt,
				...(boundLocalModel
					? { model: boundLocalModel }
					: bot.model?.trim()
						? { modelPattern: bot.model.trim() }
						: {}),
				...(!boundLocalModel && !bot.model?.trim() && bot.effort?.trim()
					? {
							thinkingLevel: bot.effort.trim() as NonNullable<
								Parameters<typeof createAgentSession>[0]
							>["thinkingLevel"],
						}
					: {}),
				memoryScope: `bot:${botId}`,
				...(agentPreset ? { modeId: agentPreset } : {}),
				presetRegistry: this.presetRegistry,
				sessionSettingsOverrides: [
					...botLaneSettings(discovery.settings),
					...botHelperLaneSettings(discovery.settings),
					...botPermissionSettings(bot.permission),
					...botComputerLevelSettings(bot),
					...botWorkSurfaceSettings(bot),
				],
				advisorLockedOff: true,
				botLane: true,
				botId,
				helperSession: true,
				...(codeMode !== "off" ? { codeMode } : {}),
				agentId: `helper-${record.id}`,
				agentDisplayName: record.name,
				cacheWarming: false,
			}),
		);
		const helperSession = result.session;
		result.setToolUIContext(uiContext, true);
		this.#applyHelperConnectorRequests(result);
		const attached = attachHelperSession(
			record.id,
			{ sessionId: helperSession.sessionId, sessionFile: helperSession.sessionFile ?? null },
			agentDir,
		);
		if (!attached) {
			void helperSession.dispose().catch(() => {});
			void disposeLocalDriversForSession(helperSession.sessionId).catch(() => {});
			fs.rmSync(helperSessionDir, { recursive: true, force: true });
			return;
		}
		if (boundEngineId && boundLocalModel && bot.engine) {
			this.#armLocalAgentDriver({
				session: helperSession,
				approvals: parentLive.approvals,
				cwd,
				route: bot.engine,
				settings: discovery.settings,
				getEffort: () => bot.effort?.trim() || undefined,
			});
		}
		const current = readBotHelper(record.id, agentDir);
		if (current?.status !== "running") {
			void helperSession.dispose().catch(() => {});
			void disposeLocalDriversForSession(helperSession.sessionId).catch(() => {});
			fs.rmSync(helperSessionDir, { recursive: true, force: true });
			return;
		}
		const unsubscribe = helperSession.subscribe(event => {
			const ev = event as { type?: unknown; toolName?: unknown };
			if (ev?.type === "tool_execution_start") {
				const toolName = typeof ev.toolName === "string" && ev.toolName ? ev.toolName : "tool";
				this.#updateHelperProgressFromEvent(record.id, `Running ${toolName}`);
			}
		});
		this.#helperRuns.set(record.id, {
			parentSessionId,
			botId,
			agentSession: helperSession,
			unsubscribe,
			helperSessionId: helperSession.sessionId,
			helperSessionDir,
		});
		const brief = renderHelperBrief({
			name: record.name,
			task: record.task,
			...(record.instructions ? { instructions: record.instructions } : {}),
			...(attachments.refs.length > 0 ? { attachmentRefs: attachments.refs } : {}),
		});
		try {
			await helperSession.prompt(brief, {
				expandPromptTemplates: false,
				...(attachments.images.length > 0 ? { images: attachments.images } : {}),
				...(attachments.videos.length > 0 ? { videos: attachments.videos } : {}),
			});
			const stillCurrent = readBotHelper(record.id, agentDir);
			if (stillCurrent?.status !== "running") {
				this.#disposeHelperRun(record.id);
				this.#removeHelperSessionArtifacts(stillCurrent ?? record);
				return;
			}
			const reply =
				this.#lastHelperAssistantText(helperSession) || "(The helper finished without a final text reply.)";
			const finished = finishHelper(record.id, "completed", reply, agentDir);
			this.#disposeHelperRun(record.id);
			this.#removeHelperSessionArtifacts(finished ?? record);
			if (!finished) return;
			this.#emitHelperEvent(finished.parentSessionId, "helper-completed", helperCardPayload(finished));
			await this.#settleHelperResult(finished);
		} catch (error) {
			const stillCurrent = readBotHelper(record.id, agentDir);
			if (stillCurrent?.status !== "running") {
				this.#disposeHelperRun(record.id, { abort: true });
				this.#removeHelperSessionArtifacts(stillCurrent ?? record);
				return;
			}
			await this.#failRunningHelper(record.id, error instanceof Error ? error.message : String(error), agentDir);
		}
	}

	#applyHelperConnectorRequests(result: {
		setConnectorRequests?: (port: {
			connect(id: string): Promise<import("../connectors/connect-outcome").ConnectorConnectOutcome>;
		}) => void;
	}): void {
		result.setConnectorRequests?.({
			connect: id => this.#connectorConnect(id),
		});
	}

	/** Atomically claim and inject one completed/failed helper into its parent
	 *  chat as a fresh parent turn. Stopped helpers are never injected. */
	async #settleHelperResult(record: BotHelperRecord): Promise<void> {
		if (record.status !== "completed" && record.status !== "failed") return;
		const agentDir = this.agentDir();
		const bot = readBot(record.botId, agentDir);
		const persisted = this.#store.load(record.parentSessionId);
		if (!bot || !persisted || (bot.currentSessionId && bot.currentSessionId !== record.parentSessionId)) {
			// Parent was deleted/archived before delivery: discard the orphan.
			removeBotHelper(record.id, agentDir);
			this.#removeHelperSessionArtifacts(record);
			return;
		}
		let live = this.#sessions.get(record.parentSessionId);
		if (!live) {
			live = await this.activate(record.parentSessionId).catch(error => {
				logger.warn("helper result parent activation failed", {
					helperId: record.id,
					parentSessionId: record.parentSessionId,
					error: String(error),
				});
				return undefined;
			});
		}
		if (!live) return;
		const claimed = claimHelperResult(record.id, agentDir);
		if (!claimed) return;
		const status = claimed.status === "completed" ? "completed" : "failed";
		const wrapped = renderHelperResultPrompt({
			name: claimed.name,
			status,
			result: claimed.result ?? "",
			helperId: claimed.id,
		});
		try {
			const agent = live.agentSession;
			if (agent.isStreaming) {
				// Busy parent: queue on the followUp lane so the user's current turn
				// keeps the floor (never steer); the custom message is hidden from
				// the transcript and becomes the next parent turn's context.
				await agent.sendCustomMessage(
					{
						customType: "helper_result",
						content: wrapped,
						display: false,
						details: { helperId: claimed.id, name: claimed.name, status, untrusted: true },
					},
					{ deliverAs: "followUp" },
				);
			} else {
				// Idle parent: wake a fresh turn with the result as a hidden
				// developer prompt (never a visible user bubble).
				await agent.prompt(wrapped, { expandPromptTemplates: false, synthetic: true });
			}
		} catch (error) {
			let deliveryError: unknown = error;
			if (error instanceof Error && error.name === "AgentBusyError") {
				try {
					await live.agentSession.sendCustomMessage(
						{
							customType: "helper_result",
							content: wrapped,
							display: false,
							details: { helperId: claimed.id, name: claimed.name, status, untrusted: true },
						},
						{ deliverAs: "followUp" },
					);
					return;
				} catch (fallbackError) {
					deliveryError = fallbackError;
				}
			}
			releaseHelperClaim(claimed.id, agentDir);
			logger.warn("helper result delivery failed", { helperId: claimed.id, error: String(deliveryError) });
		}
	}

	/** Stop one helper from the card. A stopped helper is settled with status
	 *  stopped and never injects a result or wakes the parent. */
	async stopHelper(params: { helperId?: unknown; sessionId?: unknown }): Promise<HelperStopResult> {
		const helperId = typeof params.helperId === "string" ? params.helperId.trim() : "";
		if (!helperId) return { ok: false, error: "helperId is required" };
		const record = readBotHelper(helperId, this.agentDir());
		if (!record) return { ok: false, error: `unknown helper "${helperId}"` };
		if (
			typeof params.sessionId === "string" &&
			params.sessionId.length > 0 &&
			params.sessionId !== record.parentSessionId
		) {
			return { ok: false, error: "helper does not belong to this session" };
		}
		if (record.status === "running") {
			const stopped = stopBotHelper(helperId, this.agentDir());
			if (stopped) {
				this.#emitHelperEvent(record.parentSessionId, "helper-completed", helperCardPayload(stopped));
				this.#disposeHelperRun(helperId, { abort: true });
				this.#removeHelperSessionArtifacts(stopped);
				return { ok: true, status: "stopped" };
			}
		}
		return { ok: true, status: record.status };
	}

	async #discardHelper(record: BotHelperRecord): Promise<void> {
		const run = this.#helperRuns.get(record.id);
		if (run) {
			this.#helperRuns.delete(record.id);
			this.#helperLastProgress.delete(record.id);
			try {
				run.unsubscribe();
			} catch {
				// already detached
			}
			try {
				void run.agentSession.abort({ reason: "Parent chat cleared" });
			} catch {
				// already settled
			}
			try {
				await run.agentSession.dispose();
			} catch {
				// best-effort teardown
			}
			void disposeLocalDriversForSession(run.helperSessionId).catch(() => {});
		}
		this.#removeHelperSessionArtifacts(record);
		removeBotHelper(record.id, this.agentDir());
	}

	async #cleanupHelpersForParent(parentSessionId: string): Promise<void> {
		for (const record of helpersForParent(parentSessionId, this.agentDir())) await this.#discardHelper(record);
	}

	async #cleanupHelpersForBot(botId: string): Promise<void> {
		for (const record of helpersForBot(botId, this.agentDir())) await this.#discardHelper(record);
	}

	/** Restart reconciler: auto-retry orphaned running helpers up to
	 *  BOT_HELPER_MAX_RESTART_RETRIES, retire exhausted ones as failed, and
	 *  re-inject terminal-but-unreturned results once. */
	async reconcileBotHelpers(): Promise<void> {
		const agentDir = this.agentDir();
		for (const record of listBotHelpers(agentDir)) {
			if (record.status === "running") {
				if (this.#helperRuns.has(record.id)) continue;
				this.#removeHelperSessionArtifacts(record);
				const retried = prepareHelperRetry(record.id, agentDir);
				if (retried) {
					this.#emitHelperEvent(retried.parentSessionId, "helper-started", helperCardPayload(retried));
					void this.#runBotHelper(retried, retried.parentSessionId, retried.botId, {
						images: [],
						videos: [],
						refs: [],
					}).catch(error => {
						logger.warn("background helper restart retry failed", {
							helperId: retried.id,
							error: String(error),
						});
						void this.#failRunningHelper(retried.id, error instanceof Error ? error.message : String(error));
					});
					continue;
				}
				const failed = finishHelper(
					record.id,
					"failed",
					`The helper was interrupted by a daemon restart and exceeded the maximum automatic retry attempts (${BOT_HELPER_MAX_RESTART_RETRIES}).`,
					agentDir,
				);
				if (!failed) continue;
				this.#emitHelperEvent(failed.parentSessionId, "helper-completed", helperCardPayload(failed));
				await this.#settleHelperResult(failed);
				continue;
			}
			if ((record.status === "completed" || record.status === "failed") && record.returnedAt === undefined) {
				await this.#settleHelperResult(record);
			}
			this.#removeHelperSessionArtifacts(record);
		}
	}

	#resolveHistorySessionCwd(sessionId: string, candidates: { header?: unknown; state?: unknown }): string {
		const headerObj =
			candidates.header && typeof candidates.header === "object"
				? (candidates.header as { cwd?: unknown; owner?: unknown })
				: undefined;
		const stateObj =
			candidates.state && typeof candidates.state === "object" ? (candidates.state as { cwd?: unknown }) : undefined;
		if (typeof headerObj?.cwd === "string" && headerObj.cwd.trim()) return headerObj.cwd;
		if (typeof stateObj?.cwd === "string" && stateObj.cwd.trim()) return stateObj.cwd;
		const row = this.#store.loadSessionCwdAndOwner(sessionId);
		if (row?.cwd.trim()) return row.cwd;
		const headerOwner =
			headerObj?.owner && typeof headerObj.owner === "object"
				? (headerObj.owner as Partial<SessionOwner>)
				: undefined;
		let ownerKind =
			headerOwner?.kind === "bot" || headerOwner?.kind === "group" || headerOwner?.kind === "project"
				? headerOwner.kind
				: row?.owner?.kind;
		let ownerId = typeof headerOwner?.id === "string" && headerOwner.id ? headerOwner.id : row?.owner?.id;
		const agentDir = this.agentDir();
		if (ownerKind !== "bot" && ownerKind !== "group") {
			const ctx = this.#ownershipContext();
			const matchedBot = ctx.bots.find(b => b.currentSessionId === sessionId || b.parts?.includes(sessionId));
			if (matchedBot) {
				return matchedBot.workspace?.trim() || matchedBot.defaultWorkspace;
			}
			const matchedGroup = ctx.groups.find(g => g.currentSessionId === sessionId || g.parts?.includes(sessionId));
			if (matchedGroup) {
				return matchedGroup.workspace?.trim() || matchedGroup.defaultWorkspace;
			}
			return "";
		}
		if (!ownerId) return "";
		try {
			if (ownerKind === "bot") {
				const bot = readBot(ownerId, agentDir);
				if (bot) {
					const resolved = resolveBotWorkspace(bot, agentDir);
					if ("path" in resolved) return resolved.path;
					return bot.workspace?.trim() || botWorkspaceDir(bot.id, agentDir);
				}
				return botWorkspaceDir(ownerId, agentDir);
			}
			const group = readGroup(ownerId, agentDir);
			return group?.workspace?.trim() || groupWorkspaceDir(ownerId, agentDir);
		} catch {
			return ownerKind === "bot" ? botWorkspaceDir(ownerId, agentDir) : groupWorkspaceDir(ownerId, agentDir);
		}
	}

	async snapshot(
		sessionId: string,
		options?: { tailEntries?: number },
	): Promise<Static<typeof sessionSnapshot> & { tail?: TailInfo }> {
		// Legacy direct rooms had no visible timeline until W443; fold their
		// members' stored message_bot deliveries in once, before the snapshot
		// is served (session.resume is a pure read and never activates).
		await this.#ensureDirectRoomHistory(sessionId);
		const tailLimit =
			typeof options?.tailEntries === "number" && options.tailEntries > 0 ? options.tailEntries : undefined;
		const live = this.#sessions.get(sessionId);
		if (live) {
			const snap = live.view.snapshot() as Static<typeof sessionSnapshot> & {
				pendingApprovals?: ReturnType<typeof approvalRequestPayload>[];
				pendingAsks?: ReturnType<typeof askRequestPayload>[];
				pendingSecrets?: ReturnType<typeof secretRequestPayload>[];
				pendingProxyApprovals?: ReturnType<typeof secretProxyApprovalPayload>[];
				pendingConnectors?: ReturnType<typeof connectorRequestPayload>[];
				pendingMailSends?: ReturnType<typeof mailSendRequestPayload>[];
				pendingComputerHandoffs?: ReturnType<typeof computerHandoffRequestPayload>[];
				pendingOneTimeCodes?: ReturnType<typeof oneTimeCodeRequestPayload>[];
				pendingBrowserHandoffs?: ReturnType<typeof browserHandoffRequestPayload>[];
				pendingCredentialUses?: ReturnType<typeof credentialUseRequestPayload>[];
				pendingMailConnects?: ReturnType<typeof mailConnectRequestPayload>[];
				helpers?: HelperCardPayload[];
				pendingMcpAuth?: McpAuthRequest[];
				state: {
					goalMode?: unknown;
					planMode?: unknown;
					todo?: unknown;
					isStreaming?: boolean;
					isCompacting?: boolean;
					agentPreset?: string;
					paused?: boolean;
					pausedAt?: number | null;
					queuedMessageCount?: number;
					engine?: "native" | string;
					localAgent?: SessionLocalAgentInfo | null;
				};
			};
			// Live mode state rides along on the snapshot so the GUI badges
			// reflect goal/plan/todo without extra round-trips.
			const modes = modesOf(live.agentSession);
			snap.state.goalMode = modes.goalMode;
			snap.state.planMode = modes.planMode;
			snap.state.todo = modes.todo;
			snap.state.agentPreset = live.agentPreset;
			const engineInfo = this.#sessionLocalAgentInfo(sessionId, live, this.#store.loadHeader(sessionId));
			snap.state.engine = engineInfo.engine;
			snap.state.localAgent = engineInfo.localAgent;
			if (engineInfo.engine !== "native") {
				(snap.header as unknown as Record<string, unknown>).engine = engineInfo.engine;
			}
			// Compaction state rides along too: the GUI's compaction status
			// line keys off the live getter (the view has no compaction event).
			snap.state.isCompacting = modes.isCompacting;
			// Pause gate state: the GUI badge and status lines key off it
			// without a separate round-trip.
			snap.state.paused = live.pauseGate.paused;
			snap.state.pausedAt = live.pauseGate.pausedAt ?? null;
			snap.state.queuedMessageCount = live.agentSession.queuedMessageCount;
			// The view's isStreaming flag is event-driven and can go stale
			// (abort paths never emit turn_end) — the agent's live getter is
			// authoritative for what the GUI should show as working.
			const agentLike = live.agentSession as unknown as { isStreaming?: boolean };
			if (typeof agentLike.isStreaming === "boolean") {
				snap.state.isStreaming = agentLike.isStreaming;
			}
			// Watermark stamp: clients gate catchup/gap recovery on the
			// journal tail, never on the view's applied-event count (the
			// SDK-transcript seed path can diverge from it). The branch is
			// fully synchronous, so the in-memory tail cannot race the
			// snapshot: every record ≤ tail is either in the snapshot or
			// arrives as a live envelope with seq > tail.
			snap.cursor = live.journal?.tailSeq ?? snap.cursor;
			// Pending cards ride the snapshot so a client that opens or
			// reconnects after the request was raised still sees it. The live
			// broadcast remains the fast path; this is the hydration path.
			snap.pendingApprovals = [...live.approvals.pending.values()].map(approvalRequestPayload);
			snap.pendingAsks = [...live.approvals.pendingAsks.values()].map(askRequestPayload);
			snap.pendingSecrets = [...live.approvals.pendingSecrets.values()].map(secretRequestPayload);
			snap.pendingProxyApprovals = [...live.approvals.pendingProxyApprovals.values()].map(
				secretProxyApprovalPayload,
			);
			snap.pendingConnectors = [...live.approvals.pendingConnectors.values()].map(connectorRequestPayload);
			snap.pendingMailSends = [...live.approvals.pendingMailSends.values()].map(mailSendRequestPayload);
			snap.pendingComputerHandoffs = [...live.approvals.pendingComputerHandoffs.values()].map(
				computerHandoffRequestPayload,
			);
			snap.pendingOneTimeCodes = [...(live.approvals.pendingOneTimeCodes?.values() ?? [])].map(
				oneTimeCodeRequestPayload,
			);
			snap.pendingBrowserHandoffs = [...(live.approvals.pendingBrowserHandoffs?.values() ?? [])].map(
				browserHandoffRequestPayload,
			);
			snap.pendingCredentialUses = [...(live.approvals.pendingCredentialUses?.values() ?? [])].map(
				credentialUseRequestPayload,
			);
			snap.pendingMailConnects = [...live.approvals.pendingMailConnects.values()].map(mailConnectRequestPayload);
			snap.pendingMcpAuth = [...live.pendingMcpAuth.values()];
			// Background-helper cards owned by this parent chat (snapshot
			// hydration path; live pushes stay the fast path).
			snap.helpers = helpersForParent(sessionId, this.agentDir()).map(helperCardPayload);
			snap.projections = this.#projections.snapshot(sessionId);
			return tailLimit
				? applyTailWindow(snap, tailLimit)
				: { ...snap, entries: omitHeavyEntryPayloads(snap.entries ?? []) };
		}
		// History path: no running session — serve the persisted materialized
		// snapshot, degrading to a journal replay when the cache is absent.
		// Archived sessions are by definition idle: a stored isStreaming=true
		// (daemon shut down mid-stream) must never make the GUI show a phantom
		// working turn with an un-stoppable stop button.
		// Watermark stamp: read the journal tail BEFORE building the view, so
		// a concurrent append can only push records ABOVE the stamped cursor —
		// the client then sees a (self-healing) gap and catchup replays the
		// overlap idempotently, instead of the stamp punching a silent hole
		// over records the snapshot never contained.
		const [archivedPause, tail] = await Promise.all([
			readPauseSidecar(sessionId, JOURNAL_DIR),
			AppendJournal.readTailSeq(path.join(JOURNAL_DIR, `${sessionId}.journal.jsonl`)),
		]);
		const idleHistory = (
			view: MaterializedView,
			opts?: {
				seedProjections?: boolean;
				persistedState?: {
					model?: { id?: string; name?: string; provider?: string; contextWindow?: number };
					thinkingLevel?: string;
				};
			},
		): Static<typeof sessionSnapshot> => {
			const snap = view.snapshot();
			snap.cursor = tail;
			snap.state.isStreaming = false;
			snap.state.queuedMessageCount = readPersistedMessageQueueCount(snap.entries);
			const derived = deriveHistoryModelAndThinking(
				snap.entries as unknown as Record<string, unknown>[],
				snap.header,
			);
			const persistedState = opts?.persistedState;
			const stateRec = snap.state as unknown as Record<string, unknown>;
			if (derived.model) {
				const prev = persistedState?.model;
				const sameModel =
					prev?.id === derived.model.id && (prev.provider ?? undefined) === (derived.model.provider ?? undefined);
				stateRec.model = sameModel
					? {
							...derived.model,
							...(typeof prev?.name === "string" && prev.name ? { name: prev.name } : {}),
							...(typeof prev?.contextWindow === "number" && prev.contextWindow > 0
								? { contextWindow: prev.contextWindow }
								: {}),
						}
					: derived.model;
			} else if (persistedState?.model?.id) {
				stateRec.model = persistedState.model;
			}
			if (derived.hasExplicitThinking) {
				if (derived.thinkingLevel) stateRec.thinkingLevel = derived.thinkingLevel;
				else delete stateRec.thinkingLevel;
			} else if (persistedState?.thinkingLevel && persistedState.thinkingLevel !== "off") {
				stateRec.thinkingLevel = persistedState.thinkingLevel;
			}
			// Paused state survives the archive via the sidecar: the GUI/TUI
			// keep showing the paused badge on archived sessions.
			snap.state.paused = archivedPause.paused;
			snap.state.pausedAt = archivedPause.pausedAt;
			const archivedEngine = this.#sessionLocalAgentInfo(
				sessionId,
				undefined,
				snap.header as unknown as Record<string, unknown>,
			);
			stateRec.engine = archivedEngine.engine;
			stateRec.localAgent = archivedEngine.localAgent;
			// Archived open: fold the persisted transcript once so the client
			// still gets a baseline before the session activates. Capacity is
			// unknown without a live model, so the first live sample corrects it.
			// Skipped for partial (tail-windowed) folds: a tail-only context
			// occupancy would seed a wrong baseline; the persisted/live one
			// (or the first live sample after activation) stays authoritative.
			if (opts?.seedProjections !== false) {
				this.#projections.seedIfAbsent(sessionId, { entries: snap.entries });
			}
			snap.projections = this.#projections.snapshot(sessionId);
			(snap as unknown as { helpers?: HelperCardPayload[] }).helpers = helpersForParent(
				sessionId,
				this.agentDir(),
			).map(helperCardPayload);
			return { ...snap, entries: omitHeavyEntryPayloads(snap.entries ?? []) };
		};
		// Tail fast path (LIMIT-style paging): parse only the last
		// `tailLimit` persisted entries instead of the whole snapshot blob +
		// full fold. Any miss falls through to the full paths below; the
		// SDK-supersede check still runs on the tail's newest timestamp.
		if (tailLimit) {
			const tailed = this.#store.loadTail(sessionId, tailLimit);
			if (tailed && tailed.totalEntries > 0) {
				const tailCwd = this.#resolveHistorySessionCwd(sessionId, {
					header: tailed.snapshot.header,
					state: tailed.snapshot.state,
				});
				const view = MaterializedView.fromSnapshot(sessionId, tailCwd, tailed.snapshot);
				if (view) {
					const newestPersistedTs =
						tailed.snapshot.entries.findLast(entry => typeof entry.timestamp === "string")?.timestamp ?? null;
					const cachedStreaming = Boolean(
						(tailed.snapshot.state as { isStreaming?: boolean } | undefined)?.isStreaming,
					);
					if (!(await this.#sdkSupersedesCachedHistory(sessionId, newestPersistedTs, cachedStreaming))) {
						const complete = tailed.totalEntries <= tailLimit;
						const snap = idleHistory(view, {
							seedProjections: complete,
							persistedState: tailed.snapshot.state as {
								model?: { id?: string; name?: string; provider?: string; contextWindow?: number };
								thinkingLevel?: string;
							},
						});
						const firstKept = snap.entries[0] as { id?: unknown } | undefined;
						return {
							...snap,
							tail: {
								hasMore: tailed.totalEntries > snap.entries.length,
								beforeId:
									tailed.totalEntries > snap.entries.length && typeof firstKept?.id === "string"
										? firstKept.id
										: null,
							},
						};
					}
				}
			}
		}
		const persisted = this.#store.load(sessionId);
		let preferSdkTranscript = false;
		if (persisted) {
			const persistedCwd = this.#resolveHistorySessionCwd(sessionId, {
				header: persisted.header,
				state: persisted.state,
			});
			const view = MaterializedView.fromSnapshot(sessionId, persistedCwd, persisted);
			if (view) {
				const newestPersistedTs =
					persisted.entries.findLast(entry => typeof entry.timestamp === "string")?.timestamp ?? null;
				const cachedStreaming = Boolean((persisted.state as { isStreaming?: boolean } | undefined)?.isStreaming);
				preferSdkTranscript = await this.#sdkSupersedesCachedHistory(sessionId, newestPersistedTs, cachedStreaming);
				if (!preferSdkTranscript) {
					return idleHistory(view, {
						persistedState: persisted.state as {
							model?: { id?: string; name?: string; provider?: string; contextWindow?: number };
							thinkingLevel?: string;
						},
					});
				}
			}
		}
		const journal = new AppendJournal(JOURNAL_DIR, sessionId);
		await journal.open();
		try {
			const { checkpoint, events, newestTs } = await journal.replaySource();
			let useReplay = !preferSdkTranscript && (checkpoint !== null || events.length > 0);
			if (useReplay && checkpoint === null && (await this.#sdkSupersedesCachedHistory(sessionId, newestTs))) {
				// The journal missed records the SDK transcript holds (async
				// write lag/loss, cross-instance rewrite, crash between
				// seq-assign and flush): a replay would serve a fragment
				// while the file has the full transcript. Fall through to
				// the SDK fallback below instead.
				useReplay = false;
			}
			if (useReplay) {
				const replayCwd =
					this.#resolveHistorySessionCwd(sessionId, {
						header: (checkpoint?.snapshot as { header?: unknown } | undefined)?.header ?? persisted?.header,
						state: (checkpoint?.snapshot as { state?: unknown } | undefined)?.state ?? persisted?.state,
					}) ||
					(await (async () => {
						const { resolveResumableSession } = await import("../session/session-listing");
						const match = await resolveResumableSession(sessionId, this.#options.cwd ?? "");
						return match?.session.cwd ?? "";
					})());
				const view = checkpoint
					? (MaterializedView.fromSnapshot(sessionId, replayCwd, checkpoint.snapshot) ??
						MaterializedView.replay(sessionId, replayCwd, events))
					: MaterializedView.replay(sessionId, replayCwd, events);
				const snap = idleHistory(view);
				return tailLimit ? applyTailWindow(snap, tailLimit) : snap;
			}
		} finally {
			void journal.close();
		}
		// SDK transcript fallback: sessions created by the CLI (or any session
		// the daemon never journaled) live as jsonl under the agent dir.
		// Project their events into the snapshot shape (the wire format differs
		// from the journal's stream events — `message` rows are final).
		const { resolveResumableSession } = await import("../session/session-listing");
		const match = await resolveResumableSession(sessionId, this.#options.cwd ?? "");
		if (!match) throw new Error(`Unknown session: ${sessionId}`);
		const fallback = await snapshotFromJsonl(match.session.path, sessionId, tail);
		// Preserve explicit user-patched header overrides (e.g. session.setModel /
		// session.setThinkingLevel) when the SDK transcript supersedes the cached
		// view-store snapshot.
		if (persisted?.header && typeof persisted.header === "object") {
			const overrideKeys = [
				"model",
				"thinkingLevel",
				"agentPreset",
				"modeId",
				"engine",
				"previousNativeModel",
				"projectMetadata",
				"mcpServers",
				"kind",
				"owner",
			] as const;
			const srcHeader = persisted.header as unknown as Record<string, unknown>;
			const dstHeader = fallback.header as unknown as Record<string, unknown>;
			let mergedModelOrThinking = false;
			for (const key of overrideKeys) {
				if (key in srcHeader && srcHeader[key] !== undefined) {
					dstHeader[key] = srcHeader[key];
					if (key === "model" || key === "thinkingLevel") mergedModelOrThinking = true;
				}
			}
			if (mergedModelOrThinking) {
				const derived = deriveHistoryModelAndThinking(
					fallback.entries as unknown as Record<string, unknown>[],
					dstHeader,
				);
				const stateRec = fallback.state as unknown as Record<string, unknown>;
				const persistedModel = (
					persisted.state as
						{ model?: { id?: string; name?: string; provider?: string; contextWindow?: number } } | undefined
				)?.model;
				if (derived.model) {
					const sameModel =
						persistedModel?.id === derived.model.id &&
						(persistedModel.provider ?? undefined) === (derived.model.provider ?? undefined);
					stateRec.model = sameModel
						? {
								...derived.model,
								...(typeof persistedModel?.name === "string" && persistedModel.name
									? { name: persistedModel.name }
									: {}),
								...(typeof persistedModel?.contextWindow === "number" && persistedModel.contextWindow > 0
									? { contextWindow: persistedModel.contextWindow }
									: {}),
							}
						: derived.model;
				}
				if (derived.hasExplicitThinking) {
					if (derived.thinkingLevel) stateRec.thinkingLevel = derived.thinkingLevel;
					else delete stateRec.thinkingLevel;
				}
			}
		}
		const resolvedFallbackCwd =
			this.#resolveHistorySessionCwd(sessionId, {
				header: fallback.header,
				state: fallback.state,
			}) ||
			match.session.cwd ||
			"";
		if (resolvedFallbackCwd) {
			const headerObj =
				fallback.header && typeof fallback.header === "object" ? (fallback.header as { cwd?: string }) : null;
			const stateObj =
				fallback.state && typeof fallback.state === "object" ? (fallback.state as { cwd?: string }) : null;
			if (headerObj && !headerObj.cwd) headerObj.cwd = resolvedFallbackCwd;
			if (stateObj && !stateObj.cwd) stateObj.cwd = resolvedFallbackCwd;
		}
		const withHelpers = fallback as unknown as { helpers?: HelperCardPayload[] };
		withHelpers.helpers = helpersForParent(sessionId, this.agentDir()).map(helperCardPayload);
		const fallbackSnap = withHelpers as unknown as typeof fallback;
		return tailLimit ? applyTailWindow(fallbackSnap, tailLimit) : fallbackSnap;
	}

	/**
	 * One full entry by id, un-trimmed — the restore half of payload omission
	 * (`session.entryPayload`): the GUI ships heavy blocks as empty shells
	 * and fetches the real content when the row first displays. Lookup order
	 * is cheapest-first: live view, then the persisted tail window (restores
	 * almost always target near-tail rows), then the full snapshot paths.
	 * Last occurrence wins (duplicate-id regime, same as history paging).
	 */
	async historyPage(sessionId: string, options: { beforeId?: string; maxMessages: number }): Promise<HistoryPage> {
		await this.#ensureDirectRoomHistory(sessionId);
		const live = this.#sessions.get(sessionId);
		if (live) {
			return pageHistoryEntries(live.view.snapshot().entries, options.beforeId, options.maxMessages);
		}
		const stored = this.#store.loadHistoryPage(sessionId, options.beforeId, options.maxMessages);
		if (stored) {
			return { ...stored, entries: omitHeavyEntryPayloads(stored.entries) };
		}
		const snap = await this.snapshot(sessionId);
		return pageHistoryEntries(snap.entries ?? [], options.beforeId, options.maxMessages);
	}

	async turnEntries(sessionId: string): Promise<unknown[]> {
		await this.#ensureDirectRoomHistory(sessionId);
		const live = this.#sessions.get(sessionId);
		if (live) return live.view.snapshot().entries;
		const stored = this.#store.loadEntries(sessionId);
		if (stored) return stored;
		const snap = await this.snapshot(sessionId);
		return snap.entries ?? [];
	}

	async entryById(sessionId: string, entryId: string): Promise<unknown> {
		const byId = (entries: readonly unknown[]): unknown => {
			for (let i = entries.length - 1; i >= 0; i--) {
				const candidate = entries[i] as { id?: unknown } | null;
				if (candidate?.id === entryId) return candidate;
			}
			return undefined;
		};
		const live = this.#sessions.get(sessionId);
		if (live) {
			const found = byId(live.view.snapshot().entries);
			if (found !== undefined) return found;
		} else {
			const tailed = this.#store.loadTail(sessionId, 1000);
			if (tailed) {
				const found = byId(tailed.snapshot.entries);
				if (found !== undefined) return found;
				if (tailed.totalEntries <= 1000) return undefined;
			}
		}
		const snap = await this.snapshot(sessionId);
		return byId(snap.entries ?? []);
	}

	/** Checkpoint seq for a session (0 when never compacted) — resume uses it
	 *  to signal compactedThrough. */
	async checkpointSeq(sessionId: string): Promise<number> {
		const ckpt = await AppendJournal.readCheckpoint(path.join(JOURNAL_DIR, `${sessionId}.journal.jsonl`));
		return ckpt?.seq ?? 0;
	}

	/**
	 * AI rename: (re)generate the
	 * session title from its first user message through the same title
	 * pipeline as auto-title, then persist it as a USER title so
	 * replan-refresh never overwrites an explicit choice. History sessions
	 * are activated first (the same resume path as opening them). Sessions
	 * with no user message report { ok: false, reason: "empty" } and an
	 * unavailable title model reports "generation-failed" -- the row menu
	 * toasts the reason instead of guessing enablement client-side.
	 */
	async retitle(sessionId: string): Promise<{ ok: boolean; title?: string; reason?: string }> {
		const live = this.#sessions.get(sessionId) ?? (await this.activate(sessionId).catch(() => null));
		if (!live) throw new Error(`Unknown session: ${sessionId}`);
		const entries = live.view.snapshot().entries as Array<{
			type?: string;
			message?: { role?: string; content?: unknown };
		}>;
		const firstUser = entries.find(e => e?.type === "message" && e.message?.role === "user");
		const content = firstUser?.message?.content;
		const text =
			typeof content === "string"
				? content
				: Array.isArray(content)
					? (content as Array<{ type?: string; text?: string }>)
							.filter(b => b?.type === "text")
							.map(b => b.text ?? "")
							.join(" ")
					: "";
		if (!text.trim()) return { ok: false, reason: "empty" };
		// No-model and provider failures surface as a reason, never a 500:
		// the row menu toasts it (empty test sessions hit this path).
		let title: string | null;
		try {
			title = await live.agentSession.generateTitle(text);
		} catch {
			title = null;
		}
		if (!title) return { ok: false, reason: "generation-failed" };
		await live.agentSession.sessionManager.setSessionName(title, "user");
		return { ok: true, title };
	}

	/**
	 * True when the SDK transcript provably holds records the cached history
	 * missed. Same-process ordering makes this sound: the session manager
	 * persists entries synchronously per record while snapshot and journal
	 * writes go through an async chain. Ties keep the cached projection.
	 */
	async #sdkSupersedesCachedHistory(
		sessionId: string,
		cachedNewestTs: string | null,
		cachedStreaming = false,
	): Promise<boolean> {
		if (cachedNewestTs === null && !cachedStreaming) return false;
		const cachedMs = cachedNewestTs !== null ? Date.parse(cachedNewestTs) : Number.NaN;
		if (!cachedStreaming && !Number.isFinite(cachedMs)) return false;
		const { resolveSessionPathById } = await import("../session/session-listing");
		const sessionPath = await resolveSessionPathById(sessionId, this.#options.cwd ?? "");
		if (!sessionPath) return false;
		if (cachedStreaming) return true;
		const sdkMs = await readSdkNewestTimestamp(sessionPath);
		if (sdkMs === null) return false;
		return sdkMs > cachedMs;
	}

	/**
	 * Catch-up deltas for a resume cursor: journal records with seq > cursor.
	 * Sends each as an event envelope on the connection (caller orders this
	 * after the resume response so the snapshot lands first).
	 *
	 * Pages the replay through the connection's event batcher (one frame per
	 * page) and yields between pages so a huge catch-up (long idle gap) never
	 * starves other connections' events or interactive RPC responses.
	 */
	async catchup(sessionId: string, cursor: number, conn: DaemonConnection): Promise<void> {
		const journal = new AppendJournal(JOURNAL_DIR, sessionId);
		await journal.open();
		try {
			const batcher = this.batcherFor(conn);
			let page = 0;
			// `recordsAfter` parses only what the cursor asks for. Reading the
			// whole journal and filtering here cost every client a full parse of
			// the session on every reconnect, growing with the session's age
			// rather than with the gap it had missed.
			const records = await journal.recordsAfter(cursor);
			const plan = catchupRecordsPlan(cursor, await this.checkpointSeq(sessionId), journal.tailSeq, records);
			if (plan.resyncRequired) return;
			for (const record of records) {
				batcher.push({ kind: "event", seq: record.seq, payload: record.event, sessionId });
				page += 1;
				if (page % CATCHUP_PAGE_SIZE === 0) {
					batcher.flushNow();
					// Yield to the event loop: pending RPC responses and other
					// connections' envelopes interleave between pages.
					const { promise, resolve } = Promise.withResolvers<void>();
					setImmediate(resolve);
					await promise;
				}
			}
			batcher.flushNow();
			// Replayed events carry no projection frames; reconcile the values.
			this.#emitProjectionBaseline(sessionId, conn);
		} finally {
			void journal.close();
		}
	}

	/**
	 * session.catchup RPC core (roadmap M1.4 gap fill): replay every journal
	 * record with seq > afterSeq through the connection's event batcher, in
	 * journal order. The resync guards are the pure {@link catchupPlan}:
	 * afterSeq predating the compaction checkpoint, or ahead of the journal
	 * tail (divergent watermark), both answer `{resyncRequired}` WITHOUT
	 * pushing anything. Session identity IS the epoch: with restart-
	 * persistent seqs (journal open recovers the tail from the file), a
	 * cursor for this session id is always expressed in this journal's
	 * numbering.
	 */
	async catchupFrom(
		sessionId: string,
		afterSeq: number,
		conn: DaemonConnection,
	): Promise<{ ok: true } | { resyncRequired: true; compactedThrough: number }> {
		const live = this.#sessions.get(sessionId);
		const checkpointSeq = await this.checkpointSeq(sessionId);
		// Plan against what is durable, not against the last seq the live
		// instance *assigned*. A queued write is flushed first so it counts; a
		// write that was dropped (EBADF during a rewrite) lowers the tail, and
		// the cursor above it then degrades to resync instead of replaying a
		// silent hole.
		const journal = live?.journal ?? null;
		const plan = journal
			? catchupPlan(afterSeq, checkpointSeq, await journal.durableTailSeq())
			: catchupPlan(afterSeq, checkpointSeq, await AppendJournal.readTailSeq(journalFilePath(sessionId)));
		if (plan.resyncRequired) return plan;
		if (!journal) {
			const detached = new AppendJournal(JOURNAL_DIR, sessionId);
			await detached.open();
			try {
				return await this.replayCatchup(sessionId, afterSeq, detached, conn);
			} finally {
				void detached.close();
			}
		}
		return this.replayCatchup(sessionId, afterSeq, journal, conn);
	}

	/** Replay loop for `catchupFrom`: journal records with seq > afterSeq,
	 *  in order, paged through the connection's batcher (see `catchup`).
	 *  Public so the M1.4 ordered-replay contract is testable with a
	 *  temp-dir journal without standing up a full daemon. */
	async replayCatchup(
		sessionId: string,
		afterSeq: number,
		journal: AppendJournal,
		conn: DaemonConnection,
	): Promise<{ ok: true } | { resyncRequired: true; compactedThrough: number }> {
		const batcher = this.batcherFor(conn);
		const records = await journal.recordsAfter(afterSeq);
		const plan = catchupRecordsPlan(afterSeq, await this.checkpointSeq(sessionId), journal.tailSeq, records);
		if (plan.resyncRequired) return plan;
		for (let i = 0; i < records.length; i++) {
			const record = records[i];
			batcher.push({ kind: "event", seq: record.seq, payload: record.event, sessionId });
			if ((i + 1) % CATCHUP_PAGE_SIZE === 0) {
				batcher.flushNow();
				// Yield to the event loop: pending RPC responses and other
				// connections' envelopes interleave between pages.
				const { promise, resolve } = Promise.withResolvers<void>();
				setImmediate(resolve);
				await promise;
			}
		}
		batcher.flushNow();
		this.#emitProjectionBaseline(sessionId, conn);
		return { ok: true };
	}

	/** All known sessions (live + persisted history) with queryable metadata. */
	/** Bust the SDK-session scan cache (session.forkAt writes a new file). */
	invalidateHistoryCache(): void {
		this.#historyCache = null;
	}

	async knownSessions(): Promise<
		(ReturnType<ViewStore["list"]>[number] & {
			liveCursor?: number;
			title?: string;
			status?: SessionStatus;
			/** 磁盘 transcript 路径(SDK 扫描行带来;store 行由 live 覆盖)——
			 *  session.list 的子代理计数按产物目录前缀过滤需要它。 */
			sessionFile?: string;
			/** 子代理 transcript 行(task/vibe 子会话):parentId 指向父会话,
			 *  GUI 树按层级呈现,行可直达子会话消息。 */
			subagent?: boolean;
			/** 顾问 transcript 行(`__advisor[.<slug>].jsonl`):挂在父会话产物
			 *  目录下的顾问内部记录,GUI 标记为顾问且只读。 */
			advisor?: boolean;
			/** 子代理 transcript 的 agent 定义名(`session_init.agent`,如
			 *  `sonic`)。文件名是实例 id,这个名字才回答“是哪个子代理”。 */
			agentName?: string;
			/** Bound local-agent engine route when running on a local runtime. */
			engine?: string;
		})[]
	> {
		const live = new Map<string, number>();
		for (const [id, s] of this.#sessions) live.set(id, s.view.cursor);
		const rows = this.#store.list();
		// SDK session-dir history (CLI-created transcripts the daemon never
		// journaled) — read-only scan, TTL-cached. Rows without a journal are
		// listed too so the GUI can resume them; `title` carries the jsonl
		// first-user-message fallback for the tree label.
		const { listAllSessions, listSubagentSessions } = await import("../session/session-listing");
		let history = this.#historyCache;
		if (!history || Date.now() - history.at > 10_000) {
			const [scan, subagents] = await Promise.all([listAllSessions(), listSubagentSessions()]);
			history = { at: Date.now(), rows: scan, subagents };
			this.#historyCache = history;
		}
		const merged = new Map<
			string,
			MaterializedRow & {
				title?: string;
				status?: SessionStatus;
				sessionFile?: string;
				subagent?: boolean;
				advisor?: boolean;
				agentName?: string;
			}
		>(rows.map(r => [r.sessionId, r]));
		const ownershipContext = this.#ownershipContext();
		for (const h of history.rows) {
			const existing = merged.get(h.id);
			const first = h.firstMessage && h.firstMessage !== "(no messages)" ? h.firstMessage : undefined;
			const inferred = inferSessionOwnership(h, ownershipContext);
			if (existing) {
				// Store rows carry the snapshot header title only (persisted
				// before the async auto-title landed, or a create-time title).
				// Backfill the jsonl title slot when the stored title is empty
				// so daemon-restarted sessions keep their generated titles.
				if (!existing.title && h.title) existing.title = h.title;
				// Lifecycle status (complete/interrupted/aborted/error/pending)
				// comes from the jsonl tail — the store snapshot has no such
				// field, so the SDK scan is authoritative for it.
				if (!existing.status && h.status) existing.status = h.status;
				// 磁盘路径同理只在扫描行上:子代理计数/名册按产物目录前缀
				// 过滤需要它(store 行由 live 会话在 server 侧覆盖)。
				if (!existing.sessionFile) existing.sessionFile = h.path;
				if (!existing.agentName && h.agentName) existing.agentName = h.agentName;
				if (existing.owner == null && inferred.owner) {
					existing.owner = inferred.owner;
					existing.kind = inferred.kind;
				}
				continue;
			}
			merged.set(h.id, {
				sessionId: h.id,
				cursor: 0,
				createdAt: h.created.getTime(),
				updatedAt: h.modified.getTime(),
				cwd: h.cwd,
				model: null,
				messageCount: h.messageCount,
				// SDK transcripts never carried a preset header until the
				// GUI chips landed — no mode to report for these.
				agentPreset: null,
				// Nor a connector allowlist (M4 P1): view-store-only state.
				mcpServers: null,
				// SDK transcripts record forks under header.parentSession
				// (a session-file path) — derive the parent's id so the tree
				// renders branch structure (MusePi /tree). Session files are
				// named "<timestamp>_<sessionId>.jsonl".
				parentId: h.parentSessionPath
					? path.basename(h.parentSessionPath, ".jsonl").split("_").slice(1).join("_") || null
					: null,
				// CLI-authored transcripts carry no M3.2 creation metadata.
				projectMetadata: null,
				// Preserve bot/group lane ownership from the JSONL header or
				// infer it for legacy transcripts before defaulting to coding.
				kind: inferred.kind,
				owner: inferred.owner,
				// Title = the persisted title slot (auto-generated or /rename)
				// when present; SDK-transcript fallback is the first user
				// message. listAllSessions reads the slot now.
				title: h.title ?? first,
				status: h.status,
				// 磁盘 transcript 路径——子代理产物目录 = 去 .jsonl + sep。
				sessionFile: h.path,
				...(h.agentName ? { agentName: h.agentName } : undefined),
			});
		}
		// 子代理 transcript(`<slug>/<parentFileBase>/<subId>.jsonl`)收编为层
		// 级子会话行:parentId 由父文件路径推导(父文件名 `<timestamp>_<id>`
		// 约定,与上方 header.parentSession 推导同源),session.tree / list
		// 据此把子会话渲染为父行下的嵌套子列表,行可
		// 直达子会话消息(resume 径已扩到两层扫描)。父会话缺席(已删除)时
		// parentId 落空,树把该行提为根——不丢消息。
		for (const h of history.subagents) {
			const existing = merged.get(h.id);
			// 父 id 推导对「已有行」同样必要:激活过的子/顾问会话在 view store
			// 留有物化行(activation 写入,无层级字段),existing 分支此前只回填
			// subagent/advisor 标,parentId 被丢弃——session.tree 按 parentId
			// 挂父节点,缺它激活过的顾问行被提为顶层孤立行(磁盘结构完好)。
			const derivedParent = subagentParentIdOf(h.path);
			if (existing) {
				// The view store may already carry this id (adoption-era rows
				// for transcripts the view once materialized) without the
				// hierarchical flags — the disk scan is authoritative: tag it
				// subagent, and advisor when the file is an advisor transcript,
				// so session.list/tree badge it instead of listing it flat.
				existing.subagent = true;
				if (h.advisor === true) existing.advisor = true;
				if (!existing.sessionFile) existing.sessionFile = h.path;
				if (!existing.parentId) existing.parentId = derivedParent;
				if (!existing.agentName && h.agentName && h.advisor !== true) existing.agentName = h.agentName;
				continue;
			}
			merged.set(h.id, {
				sessionId: h.id,
				cursor: 0,
				createdAt: h.created.getTime(),
				updatedAt: h.modified.getTime(),
				cwd: h.cwd,
				model: null,
				messageCount: h.messageCount,
				agentPreset: null,
				mcpServers: null,
				kind: "coding",
				owner: null,
				parentId: derivedParent,
				projectMetadata: null,
				title: h.title,
				status: h.status,
				sessionFile: h.path,
				subagent: true,
				// Advisor transcripts stay tagged through the merge so the
				// list route can distinguish them from task subagents.
				advisor: h.advisor === true,
				...(h.agentName && h.advisor !== true ? { agentName: h.agentName } : undefined),
			});
		}
		// Ghost-row reconciliation: view-store rows outlive their transcripts.
		// A store row whose session file vanished from disk (or whose whole
		// workspace slug dir is gone when no path is recorded) and which has no
		// live session behind it is a ghost — deleted/test workspaces otherwise
		// pollute session.list and the sidebar project tab forever. Live rows
		// are skipped: a pre-first-persist session has no file yet by design.
		const ghostIds: string[] = [];
		const sessionsRoot = getSessionsDir();
		for (const [id, row] of merged) {
			if (live.has(id)) continue;
			// No recorded transcript path and no live session: activation
			// resolves a session FILE, so this row can never be opened. A
			// workspace directory that still exists is not evidence of a
			// usable session — it is shared with the workspace's real ones.
			if (!row.sessionFile) {
				ghostIds.push(id);
				continue;
			}
			if (!resolveExistingPhysicalPathSync(row.sessionFile)) ghostIds.push(id);
		}
		for (const id of ghostIds) {
			merged.delete(id);
			this.#store.remove(id);
		}
		if (ghostIds.length > 0) {
			logger.info("Pruned ghost view-store rows (transcript or workspace gone)", { count: ghostIds.length });
		}
		const all = [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
		// Live sessions: the realtime session name wins over the store
		// snapshot — auto-generated titles land async after the first user
		// message (jsonl title slot + in-memory sessionName), long before any
		// snapshot persist would carry them. User /rename titles are the same
		// field, so they stay authoritative here too.
		for (const row of all) {
			const s = this.#sessions.get(row.sessionId);
			if (!s) continue;
			const name = s.agentSession.sessionManager.getSessionName();
			if (name) row.title = name;
			// Live preset wins: the in-memory value is what session.modes reports,
			// so the sidebar's hover card can never disagree with the composer
			// chips. The store column covers idle sessions.
			if (s.agentPreset) row.agentPreset = s.agentPreset;
		}
		// Persisted rows win on cursor (authoritative for history); live-only
		// sessions (pre-first-persist) fall back to the in-memory view.
		return all.map(r => {
			const s = this.#sessions.get(r.sessionId);
			const storedHeader =
				!s && r.model?.startsWith(`${LOCAL_PROVIDER_ID}/`)
					? (this.#store.loadHeader(r.sessionId) as { engine?: unknown } | undefined)
					: undefined;
			const engine = s?.engine ?? (typeof storedHeader?.engine === "string" ? storedHeader.engine : undefined);
			return {
				...r,
				...(engine ? { engine } : {}),
				cursor: Math.max(r.cursor, live.get(r.sessionId) ?? 0),
			};
		});
	}

	/**
	 * Permanently delete a session: closes it if live, then removes the
	 * journal file (the single source of truth), the materialized query
	 * tables AND the SDK transcript files. Mirrors the TUI delete —
	 * workspace files are never touched.
	 */
	async deleteSession(sessionId: string): Promise<void> {
		await this.#cleanupHelpersForParent(sessionId);
		// Cascade target collection BEFORE any mutation. Subagent transcripts
		// live at depth 3 (`<slug>/<parent-file-base>/<subId>.jsonl`) — the
		// depth-2 cleanup glob below never sees them, so deleting a parent
		// used to leave its advisor/task children resolvable (their journals
		// and store rows survived even when the dir went), and deleting a
		// child directly never removed its transcript, so the next
		// session.list re-scan resurrected it (删不掉顾问会话). Collect the
		// exact transcript path per target from the same scan the list
		// route uses, plus every child of this session, and delete them all.
		const { listAllSessions, listSubagentSessions } = await import("../session/session-listing");
		const [scan, subs] = await Promise.all([listAllSessions(), listSubagentSessions()]);
		const ownPath = scan.find(h => h.id === sessionId)?.path ?? subs.find(h => h.id === sessionId)?.path ?? null;
		const childTargets = subs
			.filter(h => h.id !== sessionId && subagentParentIdOf(h.path) === sessionId)
			.map(h => ({ id: h.id, path: h.path }));
		const targets = [{ id: sessionId, path: ownPath }, ...childTargets];
		// TUI parity (`/session delete` refuses while streaming): tearing a
		// session down mid-turn leaves the agent's in-flight runLoop
		// rejecting into a void — the daemon must not delete under it. The
		// check covers EVERY cascade target: a partial cascade (parent gone,
		// streaming child left) would orphan the child's rows anyway.
		for (const t of targets) {
			const live = this.#sessions.get(t.id);
			if (live && (live.view.snapshot().state.isStreaming || live.agentSession.isStreaming)) {
				throw new Error("Cannot delete the session while streaming.");
			}
		}
		for (const t of targets) {
			await this.#deleteSessionArtifacts(t.id, t.path);
		}
	}

	/** Delete one session's rows and files: view-store row, journal, pause
	 *  sidecar, the exact transcript path from the listing scan (depth-3
	 *  subagent transcripts are invisible to the glob), and any depth-2
	 *  transcript/artifacts dir matching the id (parent cleanup parity). */
	async #deleteSessionArtifacts(sessionId: string, transcriptPath: string | null): Promise<void> {
		// Capture the live journal BEFORE teardown: `dispose()` releases its
		// append fd unawaited, and on Windows an unlink of a file another
		// handle still has open fails with EPERM/EBUSY. A journal left on
		// disk makes the next `session.list` re-scan resurrect the session
		// the user just deleted (任务中心「删除并删除会话」删不掉).
		const journal = this.#sessions.get(sessionId)?.journal ?? null;
		this.close(sessionId);
		this.#store.remove(sessionId);
		// close() is idempotent — safe when there was no live session, and
		// when teardown already started the release.
		await journal?.close();
		// removeWithRetries is the central Windows deletion helper: `force`
		// makes absence success and it retries the transient lock codes, so a
		// delete never silently leaves a file behind for the next scan to
		// resurrect.
		await removeWithRetries(path.join(JOURNAL_DIR, `${sessionId}.journal.jsonl`));
		// Pause sidecar: a deleted session must not resurrect as paused
		// (a stale file would freeze a re-created session with the same id).
		await removeWithRetries(pauseSidecarPath(sessionId, JOURNAL_DIR));
		// Intent summary: a derived artifact of a transcript that no longer
		// exists. Left behind, it would answer for a re-created session id.
		await removeWithRetries(summarySidecarPath(sessionId, JOURNAL_DIR));
		// Turn-change snapshots: derived review history of a deleted session.
		await removeWithRetries(turnChangesSidecarPath(sessionId, JOURNAL_DIR));
		if (transcriptPath) {
			// Exact path from the scan (including depth-3 subagent transcripts
			// and any .jsonl.zst physical sibling) plus its artifacts dir — the
			// glob below only reaches depth 2. Absence is fine (adopted rows,
			// already-cascaded children).
			const plain = plainPathOf(transcriptPath);
			await removeWithRetries(plain);
			await removeWithRetries(compressedPathOf(plain));
			if (plain.endsWith(".jsonl")) {
				await removeWithRetries(plain.slice(0, -".jsonl".length));
			}
		}
		// SDK transcript files (`<sessionsDir>/<project>/<id>.jsonl[.zst]`) and
		// their artifacts dir (`<project>/<id>/` — subagent transcripts,
		// tool logs) — the file-scan history (session.list / recent
		// sessions) reads them via listAllSessions, not the journal.
		// Deleting only the journal would let a deleted session come back
		// in the history list (jsonl 复活). scanSync returns paths
		// RELATIVE to the root, so join before unlinking — a bare
		// relative unlink resolves against the daemon's cwd and fails.
		// Pass `onlyFiles: false` because Bun.Glob defaults to files only
		// and would otherwise skip every sibling artifacts directory.
		const sessionsRoot = getSessionsDir();
		try {
			for (const f of new Bun.Glob(`*/*${sessionId}*`).scanSync({ cwd: sessionsRoot, onlyFiles: false })) {
				await removeWithRetries(path.join(sessionsRoot, f));
			}
		} catch {
			// transcript already gone — fine
		}
	}

	/** Lazy workspace file-content index (settings → 索引库 → 代码库). */
	ensureFileIndex(): FileIndexService {
		if (!this.#fileIndex) {
			const resolution = resolveDerivedCacheDatabase({
				currentPath: getFileIndexDbPath(),
				legacyPath: getLegacyFileIndexDbPath(),
				verify: verifySqliteDatabase,
			});
			this.#fileIndex = new FileIndexService(resolution.path);
		}
		return this.#fileIndex;
	}

	/** P1 过渡：物化视图库句柄交予 ViewStoreService 认领查询面与路由
	 *  （history.messages / session.search）。实例归属仍在宿主——
	 *  idle 快照 upsert / 复活 load / 处置 close 都纠缠会话生命周期，
	 *  P2 cordis 化时再切实例归属。 */
	get viewStore(): ViewStore {
		return this.#store;
	}

	/** workspace.tree 根目录兜底（原 workspaceTree 内联语义：
	 *  #options.cwd 未设置时由 FileService 落到 homedir）。 */
	get workspaceFallbackCwd(): string | undefined {
		return this.#options.cwd;
	}

	/** Resolve a pending tool approval from an IM reply. Returns false if the
	 *  session or request is already gone/settled. */
	resolveToolApproval(sessionId: string, requestId: string, approved: boolean): boolean {
		const live = this.#sessions.get(sessionId);
		const record = live?.approvals.pending.get(requestId);
		if (!record) return false;
		record.resolve(approved);
		return true;
	}

	/** Replay recently settled cards to a connection that may have fetched the
	 *  snapshot before attaching its stream. Bounded TTL in the bridge; a
	 *  client that never saw the card simply applies an idempotent clear. */
	replayRecentResolutions(sessionId: string, conn: DaemonConnection): void {
		const live = this.#sessions.get(sessionId);
		if (!live) return;
		const { approvals, asks, secrets, proxyApprovals, oneTimeCodes, browserHandoffs, credentialUses } =
			live.approvals.recentResolutions();
		for (const resolution of approvals) {
			this.emitEvent(conn, {
				kind: "approval-request-end",
				seq: 0,
				sessionId,
				payload: {
					requestId: resolution.requestId,
					approved: resolution.approved,
					...(resolution.note ? { note: resolution.note } : {}),
				},
			});
		}
		for (const requestId of asks) {
			this.emitEvent(conn, { kind: "ask-request-end", seq: 0, sessionId, payload: { requestId } });
		}
		for (const requestId of secrets) {
			this.emitEvent(conn, { kind: "secret-request-end", seq: 0, sessionId, payload: { requestId } });
		}
		for (const requestId of proxyApprovals ?? []) {
			this.emitEvent(conn, { kind: "secret-proxy-approval-end", seq: 0, sessionId, payload: { requestId } });
		}
		for (const requestId of oneTimeCodes ?? []) {
			this.emitEvent(conn, { kind: "code-request-end", seq: 0, sessionId, payload: { requestId } });
		}
		for (const requestId of browserHandoffs ?? []) {
			this.emitEvent(conn, { kind: "browser-handoff-end", seq: 0, sessionId, payload: { requestId } });
		}
		for (const requestId of credentialUses ?? []) {
			this.emitEvent(conn, { kind: "credential-use-request-end", seq: 0, sessionId, payload: { requestId } });
		}
	}

	async subscribe(sessionId: string, conn: DaemonConnection): Promise<{ seq: number }> {
		// Explicit stream attach: history sessions (idle-closed / pre-restart)
		// reactivate on demand so a client that wants the LIVE stream (send
		// path, resync fallback) gets one, not a dead snapshot. The desktop
		// open path deliberately does NOT come through here — it opens
		// snapshot-first via session.resume (P0-6), which is a pure read:
		// merely viewing a history session never spins up an AgentSession /
		// MCP / discovery (the live-session budget stays meaningful). Activation
		// happens here, on send, or on explicit pause actions.
		let live = this.#sessions.get(sessionId);
		if (!live) live = await this.activate(sessionId);
		// Multi-subscription per connection: envelopes carry `sessionId`, so
		// the GUI routes each to its own store — the old single-active
		// subscription contract (one current store, daemon pushes only the
		// selected session) is replaced by per-session routing on the client.
		live.subscribers.set(conn.id, event => this.emitEvent(conn, { ...event, sessionId }));
		// Projection baseline for a subscribe that did not come through a
		// session.resume snapshot (send/reactivation paths): every key at once.
		this.#emitProjectionBaseline(sessionId, conn);
		// Replay still-unanswered approvals and ask questions to THIS
		// connection: both live in app-level state (not the per-session
		// journal), so a request raised while another session was displayed
		// would otherwise never surface when the user switches here — and a
		// second device attaching after the request would see nothing.
		for (const record of live.approvals.pending.values()) {
			this.emitEvent(conn, {
				kind: "approval-request",
				seq: 0,
				sessionId,
				payload: approvalRequestPayload(record),
			});
		}
		for (const record of live.approvals.pendingAsks.values()) {
			this.emitEvent(conn, { kind: "ask-request", seq: 0, sessionId, payload: askRequestPayload(record) });
		}
		for (const record of live.approvals.pendingSecrets.values()) {
			this.emitEvent(conn, { kind: "secret-request", seq: 0, sessionId, payload: secretRequestPayload(record) });
		}
		for (const record of live.approvals.pendingProxyApprovals.values()) {
			this.emitEvent(conn, {
				kind: "secret-proxy-approval",
				seq: 0,
				sessionId,
				payload: secretProxyApprovalPayload(record),
			});
		}
		for (const record of live.approvals.pendingConnectors.values()) {
			this.emitEvent(conn, {
				kind: "connector-request",
				seq: 0,
				sessionId,
				payload: connectorRequestPayload(record),
			});
		}
		for (const record of live.approvals.pendingMailSends.values()) {
			this.emitEvent(conn, {
				kind: "mail-send-request",
				seq: 0,
				sessionId,
				payload: mailSendRequestPayload(record),
			});
		}
		for (const record of live.approvals.pendingComputerHandoffs.values()) {
			this.emitEvent(conn, {
				kind: "computer-handoff-request",
				seq: 0,
				sessionId,
				payload: computerHandoffRequestPayload(record),
			});
		}
		for (const record of live.approvals.pendingOneTimeCodes?.values() ?? []) {
			this.emitEvent(conn, {
				kind: "code-request",
				seq: 0,
				sessionId,
				payload: oneTimeCodeRequestPayload(record),
			});
		}
		for (const record of live.approvals.pendingBrowserHandoffs?.values() ?? []) {
			this.emitEvent(conn, {
				kind: "browser-handoff",
				seq: 0,
				sessionId,
				payload: browserHandoffRequestPayload(record),
			});
		}
		for (const record of live.approvals.pendingCredentialUses?.values() ?? []) {
			this.emitEvent(conn, {
				kind: "credential-use-request",
				seq: 0,
				sessionId,
				payload: credentialUseRequestPayload(record),
			});
		}
		for (const record of live.approvals.pendingMailConnects.values()) {
			this.emitEvent(conn, {
				kind: "mail-connect-request",
				seq: 0,
				sessionId,
				payload: mailConnectRequestPayload(record),
			});
		}
		// Helper cards: redirect a late subscriber to the same state the snapshot
		// carries (started, optional progress, completed for terminal records).
		for (const record of helpersForParent(sessionId, this.agentDir())) {
			const payload = helperCardPayload(record);
			this.emitEvent(conn, { kind: "helper-started", seq: 0, sessionId, payload });
			if (record.status === "running") {
				if (payload.progress) this.emitEvent(conn, { kind: "helper-updated", seq: 0, sessionId, payload });
			} else {
				this.emitEvent(conn, { kind: "helper-completed", seq: 0, sessionId, payload });
			}
		}
		this.replayRecentResolutions(sessionId, conn);
		// The subscribe watermark is the journal tail, never the non-journal
		// display counter: clients gate catchup on this number.
		return { seq: live.journal?.tailSeq ?? 0 };
	}

	unsubscribeAll(connectionId: string): void {
		for (const live of this.#sessions.values()) live.subscribers.delete(connectionId);
	}

	/**
	 * Per-connection event coalescer. Pushes ride an 8ms window; a burst
	 * lands as ONE `{ kind: "batch", events }` frame instead of one frame
	 * per envelope, and flushes defer while the socket write buffer is
	 * backed up (bounded by maxDeferMs). RPC responses bypass this entirely
	 * (callers use conn.send directly), so interactive requests stay ahead
	 * of the event flood.
	 */
	batcherFor(conn: DaemonConnection): EventBatcher {
		let batcher = this.#batchers.get(conn.id);
		if (!batcher) {
			batcher = new EventBatcher(message => conn.send(message), {
				buffered: conn.writableLength ?? (() => 0),
			});
			this.#batchers.set(conn.id, batcher);
		}
		return batcher;
	}

	/** Push one subscription envelope through the connection's coalescer. */
	emitEvent(conn: DaemonConnection, event: BatchedEvent): void {
		this.batcherFor(conn).push(event);
	}

	disconnect(connectionId: string): void {
		this.unsubscribeAll(connectionId);
		const batcher = this.#batchers.get(connectionId);
		if (batcher) {
			batcher.flushNow();
			this.#batchers.delete(connectionId);
		}
	}

	dispose(): void {
		if (this.#idleScanner) {
			clearInterval(this.#idleScanner);
			this.#idleScanner = null;
		}
		for (const [sessionId, live] of this.#sessions) {
			live.dispose();
			void disposeLocalDriversForSession(sessionId).catch(() => {});
		}
		this.#sessions.clear();
		this.#store.close();
		// Host-owned MCP managers: one disconnect per cwd for the whole daemon
		// (sessions never disconnect them — they pass them via
		// options.mcpManager). Guarded against double-dispose by clearing the
		// maps first; the daemon process exits soon after, so fire-and-forget
		// is safe even if a server resists the disconnect.
		void this.#disposeSharedMCPManagers();
	}
}

/** Render materialized session entries to plain text (debug.transcript —
 *  TUI /debug "export transcript" parity: the TUI dumps its visible chat;
 *  the daemon dumps the persisted conversation). Text blocks only; tool and
 *  image blocks are skipped with a marker so the dump stays readable. */
export function renderDebugTranscript(entries: unknown[]): string {
	const lines: string[] = [];
	for (const raw of entries) {
		if (typeof raw !== "object" || raw === null) continue;
		const entry = raw as { type?: unknown; role?: unknown; content?: unknown; text?: unknown };
		const type = typeof entry.type === "string" ? entry.type : "";
		if (type !== "user" && type !== "assistant") continue;
		const role = typeof entry.role === "string" ? entry.role : type;
		lines.push(`[${role}]`);
		const text = extractEntryText(entry);
		if (text) lines.push(text);
	}
	return lines.join("\n").trimEnd();
}

/** Best-effort text extraction from a wire entry's content (blocks array,
 *  string, or plain text field). */
export function extractEntryText(entry: { content?: unknown; text?: unknown }): string {
	const content = entry.content;
	if (typeof content === "string") return content.trimEnd();
	if (!Array.isArray(content)) return typeof entry.text === "string" ? entry.text.trimEnd() : "";
	const parts: string[] = [];
	for (const block of content) {
		if (typeof block === "string") {
			parts.push(block);
			continue;
		}
		if (typeof block !== "object" || block === null) continue;
		const b = block as { type?: unknown; text?: unknown };
		if (b.type === "text" && typeof b.text === "string") {
			parts.push(b.text);
		} else if (typeof b.type === "string") {
			parts.push(`[${b.type}]`);
		}
	}
	return parts.join("\n").trimEnd();
}
