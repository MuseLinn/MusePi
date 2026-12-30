/**
 * Host side of a collab live session.
 *
 * Taps the host session's event stream and SessionManager append chokepoint,
 * broadcasting entries/events/state to peers through the relay. Peers prompt
 * and abort through us; the host machine runs the agent and tools. The host's
 * subagent ecosystem is mirrored too: task EventBus traffic (observer HUD),
 * agent-registry snapshots (Agent Hub table), hub chat/kill/revive commands,
 * and incremental subagent-transcript reads.
 */

import { timingSafeEqual } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ImageContent, TextContent } from "@musepi/pi-ai";
import { logger } from "@musepi/pi-utils";
import type {
	BusChannel,
	CollabAskRequest,
	CollabUiRequest,
	CollabUiRequestDraft,
	CollabUiResponseValue,
	SessionEntry as WireSessionEntry,
	ToolApprovalRequest,
} from "@musepi/pi-wire";
import { WIDGET_TYPES } from "../board/catalog.js";
import { type BoardRecord, readBoards, validateBoards, writeBoards } from "../board/store.js";
import {
	computeNextRun,
	loadCronRuns,
	loadCronTasks,
	mergeCronTask,
	saveCronTasks,
	validateCronTask,
} from "../daemon/crons.js";
import {
	createWorkspaceDir,
	deleteWorkspaceEntry,
	renameWorkspaceEntry,
	resolveInCwd,
	writeWorkspaceFile,
} from "../daemon/fs-ops.js";
import { AttachmentService } from "../daemon/services/attachment-service.js";
import { FileService } from "../daemon/services/file-service.js";
import { t } from "../i18n/index.js";
import type { InteractiveModeContext } from "../modes/types";
import { AgentLifecycleManager } from "../registry/agent-lifecycle";
import { type AgentRef, AgentRegistry } from "../registry/agent-registry";
import type { AgentSessionEvent } from "../session/agent-session";
import {
	countUiRepairChainAttempts,
	hasUiBlockRepairSignature,
	MAX_AUTO_UI_REPAIRS_PER_CHAIN,
	normalizeUiBlockRepairDetails,
	stripImagesFromMessage,
	UI_BLOCK_REPAIR_MESSAGE_TYPE,
	USER_INTERRUPT_LABEL,
} from "../session/messages";
import { readTranscriptChunk } from "../session/session-compression";
import type { SessionEntry as StoredSessionEntry } from "../session/session-entries";
import { TASK_SUBAGENT_LIFECYCLE_CHANNEL, TASK_SUBAGENT_PROGRESS_CHANNEL } from "../task/types";
import { parseConfiguredThinkingLevel } from "../thinking.js";
import { generateRoomKey, generateWriteToken, importRoomKey } from "./crypto";
import {
	type ClaimedDevice,
	CollabDeviceDirectory,
	type CollabDeviceInfo,
	CollabDeviceRevokedError,
} from "./device-directory";
import { collabDisplayName } from "./display-name";
import {
	type AgentSnapshot,
	COLLAB_PROMPT_MESSAGE_TYPE,
	COLLAB_PROTO,
	type CollabFrame,
	type CollabParticipant,
	type CollabPromptDetails,
	type CollabSessionState,
	type CronTask,
	formatCollabLink,
	formatCollabWebLink,
	generateRoomId,
	parseCollabLink,
	type WorkspaceEntry,
	type WorkspaceSessionInfo,
} from "./protocol";
import { CollabSocket } from "./relay-client";
import { shrinkForReplication } from "./replication-shrink";
import { isWireAgentEvent, isWireSessionEntry } from "./wire-guard";

/** Events that change the footer state peers render. */
const STATE_TRIGGER_EVENTS: Record<string, true> = {
	agent_start: true,
	agent_end: true,
	message_end: true,
	tool_execution_end: true,
	thinking_level_changed: true,
	model_changed: true,
	auto_compaction_end: true,
};

const STATE_DEBOUNCE_MS = 100;
const AGENTS_DEBOUNCE_MS = 100;
const STREAMING_STATE_INTERVAL_MS = 2000;
const WELCOME_IMAGE_STRIP_THRESHOLD = 24 * 1024 * 1024;
const COLLAB_BUS_CHANNELS = [
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
] as const satisfies readonly BusChannel[];

const CONNECT_TIMEOUT_MS = 15_000;
/** Max bytes served per fetch-transcript reply (peer re-requests from `newSize`). */
export const TRANSCRIPT_READ_CAP = 4 * 1024 * 1024;
const TRANSCRIPT_ENTRY_TOO_LARGE_ERROR = `transcript entry exceeds transcript fetch cap (${TRANSCRIPT_READ_CAP} bytes)`;
/**
 * Soft byte cap per `snapshot-chunk` frame. The first MB of a snapshot takes
 * ~3s through the default relay, so a 512 KB chunk lands well under the
 * peer's 30 s per-chunk progress timeout; oversized single entries still
 * ship in a chunk of their own.
 */
const SNAPSHOT_CHUNK_BYTES = 512 * 1024;
/**
 * Relay closes the sender above 16 MiB. An `extensions.list` that inlines every
 * compiled module is larger than that, and the close drops the host socket, so
 * every peer sees `host disconnected`. Stay well under the relay cap: seal and
 * the envelope add bytes the JSON length does not count.
 */
export const COLLAB_RPC_RESULT_BYTES = 8 * 1024 * 1024;
/** One `extensions.artifact` page. Matches the attachment page so a phone on a strict proxy still receives the module. */
const ARTIFACT_PAGE_BYTES = 512 * 1024;
const ARTIFACT_KEY = /^[A-Za-z0-9_.-]+$/;

function collabJsonBytes(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value), "utf8");
}
/**
 * Outcome of {@link CollabHost.requestPeerUi}. `answered` carries the peer's
 * response (an `undefined` value is a genuine peer cancel); `unavailable`
 * means the collab channel went away (teardown, relay drop) or the request was
 * aborted before any peer answered — callers MUST NOT treat it as a cancel.
 */
export type CollabPeerUiResult = { kind: "answered"; value: CollabUiResponseValue } | { kind: "unavailable" };

/** Extension → MIME for fs.read (fallback application/octet-stream). */
const FILE_MIME: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	avif: "image/avif",
	pdf: "application/pdf",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	mp4: "video/mp4",
	webm: "video/webm",
};

function mimeForPath(filePath: string): string {
	const dot = filePath.lastIndexOf(".");
	if (dot === -1) return "application/octet-stream";
	const ext = filePath.slice(dot + 1).toLowerCase();
	return FILE_MIME[ext] ?? "application/octet-stream";
}

/**
 * Multi-session workspace support the host may opt into (`/collab
 * workspace`, desktop share mode). The provider owns the session directory
 * and can re-point the host's live session taps at another session.
 */
export interface CollabWorkspaceContext {
	/** Compact cards for every known session (live + history). */
	listWorkspaceSessions(): Promise<WorkspaceSessionInfo[]>;
	/** Directory-change notifications (working flips, counts, sessions added). */
	subscribeWorkspace(cb: () => void): () => void;
	/**
	 * Point the host's session taps at another live session. Returns false
	 * when the session can't go live (no transcript, unsupported host).
	 */
	switchWorkspaceSession(sessionId: string): Promise<boolean>;
	/** Create a fresh session in the workspace. Resolves the new session id. */
	createWorkspaceSession?(): Promise<string>;
	/** Delete a session by id (journal + index). */
	deleteWorkspaceSession?(sessionId: string): Promise<void>;
	/** Rename a session (journal label, user-set). */
	renameWorkspaceSession?(sessionId: string, title: string): Promise<void>;
	/** Stop the running agent turn in a session. */
	abortWorkspaceSession?(sessionId: string): Promise<void>;
	/**
	 * Cross-session message search for a peer (the phone's find surface calls
	 * `session.search`, same params/result as the daemon RPC). Read-only;
	 * absent on hosts without a view store.
	 */
	searchWorkspaceSessions?(params: Record<string, unknown>): Promise<unknown>;
	/**
	 * The lane's identities, for a client that has no `bot.list`.
	 *
	 * A phone never speaks the daemon RPC; it speaks this one, so without these
	 * a peer could see bot sessions in the directory and still be unable to
	 * create a bot, open a private chat, or start a room — the three things the
	 * reference's phone app does. Read-only shapes are the same rows the daemon
	 * serves, so nothing new has to be invented here.
	 */
	listBots?(): Promise<Array<Record<string, unknown>>>;
	listGroups?(): Promise<Array<Record<string, unknown>>>;
	/** Create (or resume) a bot's one conversation, or a room's timeline. */
	openBotChat?(botId: string): Promise<string>;
	openGroupChat?(groupId: string): Promise<string>;
	/** Create or update an identity — the phone's only way to make a bot. */
	upsertBot?(identity: Record<string, unknown>): Promise<string>;
	upsertGroup?(identity: Record<string, unknown>): Promise<string>;
	/** Remove an identity. The daemon's own rule decides what may go. */
	deleteBot?(botId: string): Promise<boolean>;
	deleteGroup?(groupId: string): Promise<boolean>;
	/**
	 * The manage surface's reads and writes, forwarded from the same services
	 * the desktop pane already calls. A phone has no daemon RPC, so without
	 * these the sheet could only show a name.
	 */
	listMemory?(params: Record<string, unknown>): Promise<unknown>;
	readMemory?(params: Record<string, unknown>): Promise<unknown>;
	listNotes?(params: Record<string, unknown>): Promise<unknown>;
	readPersona?(botId: string): Promise<{ identity: string; soul: string; user: string }>;
	writePersona?(botId: string, part: string, text: string): Promise<{ ok: true }>;
	setBotFlags?(params: Record<string, unknown>): Promise<unknown>;
	/**
	 * The bot manage sheet's catalog pages (`presets.list` / `models.listAvailable`):
	 * the phone's pickers read the same service rows the desktop pane does, so
	 * the i18n preset labels and the available-model list reach a peer too.
	 */
	listPresets?(): Promise<unknown>;
	listModels?(): Promise<unknown>;
	/** Run one cron task now (the manage sheet's routines page). */
	runCronNow?(taskId: string): Promise<unknown>;
	/**
	 * The host's extension registry (`extensions.list`), forwarded from the
	 * same service the daemon RPC serves — through the peer-safe projection
	 * at dispatch (peerSafeExtensionsList), never the raw control-plane
	 * payload. Read-only; absent on hosts with no extension service.
	 */
	listExtensions?(params: Record<string, unknown>): Promise<unknown>;
	/**
	 * One published extension artifact body (`extensions.artifact`). The
	 * loopback artifact origin is unreachable from a phone, so a peer that
	 * received URL delivery reads the module through this call.
	 */
	readExtensionArtifact?(key: string): Promise<string>;
	/** Read-only slot seat snapshot (`extensions.slots`): placement only, no code. */
	extensionSlots?(): Promise<unknown>;
	/** Sandboxed workspace tree via FileService.tree (.gitignore-aware, capped). */
	tree?(params: Record<string, unknown>): Promise<{ rootPath: string; truncated: boolean; entries: WorkspaceEntry[] }>;
	/** Route a group room message through GroupService.send (runRoomTurn). */
	sendGroup?(params: Record<string, unknown>): Promise<unknown>;
	/** Owner of the currently focused session (e.g. `{ kind: "group", id }` for room turns). */
	getFocusedSessionOwner?(): { kind?: string; id?: string } | null;
	/** Extended approval resolver honoring `scope` ("once" | "session" | "always") and `note`. */
	resolveApproval?(
		requestId: string,
		approved: boolean,
		options?: { scope?: "once" | "session" | "always"; note?: string },
	): Promise<boolean> | boolean;
	/** Resolve a pending ask prompt on the focused session. */
	resolveAsk?(requestId: string, answer: unknown): boolean;
	/** Resolve a pending computer or browser handoff on the focused session. */
	resolveHandoff?(requestId: string, decision: "done" | "decline"): boolean;
	/** Forward an explicitly whitelisted RPC to the daemon host. */
	invokeRpc?(method: string, params: Record<string, unknown>, fromPeer?: number): Promise<unknown>;
	/** Clean up per-peer daemon subscriptions (e.g. attached terminals) on disconnect. */
	onPeerDisconnected?(peerId: number): void;
}

export type CollabHostMode = "session" | "workspace";

/** Host-owned approval state exposed to writable remote devices. */
export interface CollabApprovalProvider {
	list(): ToolApprovalRequest[];
	resolve(requestId: string, approved: boolean): boolean;
	subscribe(listener: () => void): () => void;
}

/** Host-owned ask state exposed to writable remote devices. */
export interface CollabAskProvider {
	list(): CollabAskRequest[];
	subscribe(listener: () => void): () => void;
}

/**
 * Peer-safe projection of `extensions.list` — the ONE shape a collab peer
 * (any hello-admitted share-link holder, read-only included) may receive.
 *
 * The daemon RPC serves the full control-plane payload; this lane must not.
 * Kept, field-allowlisted per entry (a field added daemon-side later cannot
 * reach a peer by accident — the same discipline as `extensions.slots`):
 * - compiled artifact surfaces a peer actually mounts/renders: slot
 *   `components` (code/css inline or artifact-origin url/cssUrl, entryKinds),
 *   `toolViews`, `widgets`, `markdownBlocks`, `statusBarSegments`,
 *   `scrollbarSkins`, `destinations`;
 * - display metadata: projected extension rows (id/kind/name/display text/
 *   icon/state/preset flags — never paths), `tabs`, `providers`, `presets`,
 *   the slots contract, and `version`.
 *
 * Stripped, with reasons:
 * - `shell` (enabled/mode/webUrl): daemon control-plane config plus the
 *   served origin — no peer surface consumes it (PR #58 review HIGH).
 * - per-extension `configValues` / `config` / `configErrors`: stored plugin
 *   configuration values a read-only peer must never read.
 * - absolute filesystem paths everywhere they hide: extension `path` /
 *   `packagePath`, segment/skin `extensionPath`, compile `error` texts
 *   (they embed host paths), `source`, `loadError`, `runtime`, `host`,
 *   `components` (toggle descriptors), `resources`, banner/artwork `file:`
 *   icon URIs (non-file icons — glyph/emoji/https — pass).
 *
 * Artifact `url`/`cssUrl` stay as served: they are the existing
 * artifact-origin distribution URLs the peer fetches modules from, not
 * filesystem paths. The dynamic-import mount itself is the established
 * hybrid-mode design (peer holds the room key) — this projection removes
 * the control plane around it, not the mount.
 */
const PEER_SAFE_EXTENSION_ROW_FIELDS = [
	"id",
	"kind",
	"name",
	"displayName",
	"displayNameI18n",
	"description",
	"descriptionI18n",
	"experimental",
	"icon",
	"presetOnly",
	"packageName",
	"listedByDefault",
	"state",
	"builtin",
	"readonly",
	"version",
	"enabledInPresets",
] as const;

const PEER_SAFE_COMPONENT_FIELDS = [
	"extensionId",
	"slot",
	"label",
	"order",
	"code",
	"url",
	"css",
	"cssUrl",
	"entryKinds",
	"id",
	"key",
	"availability",
	"icon",
	"keywords",
] as const;

function peerSafePick(source: unknown, fields: readonly string[]): Record<string, unknown> | null {
	if (!source || typeof source !== "object") return null;
	const record = source as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	for (const field of fields) {
		if (record[field] !== undefined) out[field] = record[field];
	}
	// A file: artwork URI is an absolute host path in URL clothing.
	if (typeof out.icon === "string" && out.icon.startsWith("file:")) delete out.icon;
	return out;
}

function peerSafeProjectList<T>(items: unknown, fields: readonly string[]): T[] | undefined {
	if (!Array.isArray(items)) return undefined;
	return items
		.map(item => peerSafePick(item, fields))
		.filter((item): item is Record<string, unknown> => item !== null) as T[];
}

export function peerSafeExtensionsList(answer: unknown): unknown {
	if (!answer || typeof answer !== "object") return answer;
	const a = answer as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	if (Array.isArray(a.extensions)) {
		out.extensions = peerSafeProjectList(a.extensions, PEER_SAFE_EXTENSION_ROW_FIELDS);
	}
	if (Array.isArray(a.tabs)) out.tabs = peerSafeProjectList(a.tabs, ["id", "label", "enabled", "count"]);
	if (Array.isArray(a.providers)) out.providers = peerSafeProjectList(a.providers, ["id", "displayName", "enabled"]);
	if (a.version !== undefined) out.version = a.version;
	if (Array.isArray(a.components)) out.components = peerSafeProjectList(a.components, PEER_SAFE_COMPONENT_FIELDS);
	if (Array.isArray(a.toolViews)) {
		out.toolViews = peerSafeProjectList(a.toolViews, [
			"tool",
			"extensionId",
			"label",
			"code",
			"url",
			"cssUrl",
			"css",
		]);
	}
	if (Array.isArray(a.widgets)) {
		out.widgets = peerSafeProjectList(a.widgets, [
			"type",
			"label",
			"description",
			"fields",
			"defaults",
			"tone",
			"code",
		]);
	}
	if (Array.isArray(a.markdownBlocks)) {
		out.markdownBlocks = peerSafeProjectList(a.markdownBlocks, ["kind", "label", "description", "code"]);
	}
	if (Array.isArray(a.statusBarSegments)) {
		out.statusBarSegments = peerSafeProjectList(a.statusBarSegments, ["id", "label", "order", "renderKey"]);
	}
	if (Array.isArray(a.scrollbarSkins)) {
		out.scrollbarSkins = peerSafeProjectList(a.scrollbarSkins, [
			"id",
			"displayName",
			"base",
			"colors",
			"size",
			"pacGlyph",
		]);
	}
	if (Array.isArray(a.sendFlightCurves)) {
		out.sendFlightCurves = peerSafeProjectList(a.sendFlightCurves, [
			"id",
			"displayName",
			"position",
			"scale",
			"height",
			"surfacePulse",
			"arcLiftPx",
		]);
	}
	if (Array.isArray(a.motionEffects)) {
		out.motionEffects = peerSafeProjectList(a.motionEffects, [
			"id",
			"displayName",
			"base",
			"colors",
			"scale",
			"durationMs",
		]);
	}
	if (Array.isArray(a.destinations)) {
		out.destinations = peerSafeProjectList(a.destinations, [
			"id",
			"label",
			"icon",
			"morphIcon",
			"panelId",
			"keepsLane",
			"order",
		]);
	}
	if (a.presets !== undefined) out.presets = a.presets;
	if (a.slots !== undefined) out.slots = a.slots;
	// `shell` is deliberately absent: see the contract note above.
	return out;
}

export class CollabHost {
	#ctx: InteractiveModeContext;
	#mode: CollabHostMode;
	#approvals?: CollabApprovalProvider;
	#approvalUnsubscribe?: () => void;
	#pendingApprovals = new Map<string, ToolApprovalRequest>();
	#asks?: CollabAskProvider;
	#askUnsubscribe?: () => void;
	#pendingAsks = new Map<string, CollabAskRequest>();
	#focusActive: boolean;
	#socket: CollabSocket | null = null;
	#link = "";
	#webLink = "";
	// No `#viewLink`: the read-only share link is retired. One link form remains,
	// and it always carries the write token.
	#webViewLink = "";
	#writeToken: Uint8Array | null = null;
	#sessionId = "";
	#unsubscribe?: () => void;
	#workspaceUnsubscribe?: () => void;
	#peers = new Map<
		number,
		{ name: string; canWrite: boolean; deviceId?: string; deviceKind?: string; devicePlatform?: string }
	>();
	/** Relay peer IDs that have been revoked; blocks re-hello with spoofed device IDs on the same connection. */
	#revokedPeers = new Set<number>();
	#uiReqSeq = 0;
	#pendingUi = new Map<number, { request: CollabUiRequest; settle(result: CollabPeerUiResult): void }>();
	#lastStateJson = "";
	#stateDebounce: Timer | null = null;
	#streamingInterval: Timer | null = null;
	#agentsDebounce: Timer | null = null;
	#busUnsubscribers: (() => void)[] = [];
	#registryUnsubscribe?: () => void;
	#stopped = false;
	/**
	 * Called once when the host tears itself down for any reason — explicit
	 * stop, relay close, or a session switch. Owners use it to clear the share
	 * state they keep beside the host, so a status query never reports a live
	 * share with a dead link.
	 */
	onEnded?: (reason: string) => void;

	/**
	 * Device directory peers bind into at hello. The daemon replaces this
	 * with its process-wide directory before `start()` so device records and
	 * revocations survive across shares; a host without an injected
	 * directory keeps its own for its lifetime.
	 */
	deviceDirectory: CollabDeviceDirectory = new CollabDeviceDirectory();

	constructor(
		ctx: InteractiveModeContext,
		mode: CollabHostMode = "session",
		approvals?: CollabApprovalProvider,
		asks?: CollabAskProvider,
	) {
		this.#ctx = ctx;
		this.#mode = mode;
		this.#approvals = approvals;
		this.#asks = asks;
		this.#focusActive = mode === "session";
	}

	/** True once the host has torn itself down; links are no longer usable. */
	get stopped(): boolean {
		return this.#stopped;
	}

	/** Snapshot of the device directory (online first, then last seen). */
	deviceList(): CollabDeviceInfo[] {
		return this.deviceDirectory.list();
	}

	/**
	 * Revoke a device: refuse its future hellos (by device id digest, server-issued
	 * peer token digest, and live relay peer id), emit a terminal `device_revoked`
	 * error frame to each live peer, and forget their active bindings.
	 * Returns how many live peers were disconnected.
	 */
	revokeDevice(deviceId: string): number {
		const peerIds = this.deviceDirectory.revoke(deviceId);
		for (const peerId of peerIds) {
			this.#revokedPeers.add(peerId);
			this.#socket?.send({ t: "error", code: "device_revoked", message: "device revoked" } as CollabFrame, peerId);
			this.#peers.delete(peerId);
			this.deviceDirectory.unbind(peerId);
		}
		if (peerIds.length > 0) this.#updateStatusSegment();
		return peerIds.length;
	}

	get link(): string {
		return this.#link;
	}

	/** Browser deep link for the configured collab web UI. */
	get webLink(): string {
		return this.#webLink;
	}

	/** Read-only variant of {@link link}: bare share key, no write token. */

	/** Read-only variant of {@link webLink}. */
	get webViewLink(): string {
		return this.#webViewLink;
	}

	get participants(): CollabParticipant[] {
		const list: CollabParticipant[] = [{ name: collabDisplayName(this.#ctx), role: "host" }];
		for (const peer of this.#peers.values()) {
			list.push({ name: peer.name, role: "peer", readOnly: peer.canWrite ? undefined : true });
		}
		return list;
	}

	requestPeerUi(request: CollabUiRequestDraft, signal?: AbortSignal): Promise<CollabPeerUiResult> | null {
		if (!this.#socket || !this.#hasWritablePeers()) return null;
		const reqId = ++this.#uiReqSeq;
		const fullRequest: CollabUiRequest = { ...request, reqId };
		const { promise, resolve } = Promise.withResolvers<CollabPeerUiResult>();
		let settled = false;
		const settle = (result: CollabPeerUiResult): void => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener("abort", onAbort);
			this.#pendingUi.delete(reqId);
			this.#sendWritablePeers({ t: "ui-request-end", reqId });
			resolve(result);
		};
		const onAbort = (): void => settle({ kind: "unavailable" });
		if (signal?.aborted) return Promise.resolve({ kind: "unavailable" });
		signal?.addEventListener("abort", onAbort, { once: true });
		this.#pendingUi.set(reqId, { request: fullRequest, settle });
		this.#sendWritablePeers({ t: "ui-request", request: fullRequest });
		return promise;
	}

	#hasWritablePeers(): boolean {
		for (const peer of this.#peers.values()) {
			if (peer.canWrite) return true;
		}
		return false;
	}

	/** Send one directed frame to an active admitted peer (used for forwarded terminal events). */
	sendFrameToPeer(peerId: number, frame: CollabFrame): void {
		if (this.#stopped || !this.#peers.has(peerId) || this.#revokedPeers.has(peerId)) return;
		this.#socket?.send(frame, peerId);
	}

	#sendWritablePeers(frame: CollabFrame): void {
		const socket = this.#socket;
		if (!socket) return;
		for (const [peerId, peer] of this.#peers) {
			if (peer.canWrite) socket.send(frame, peerId);
		}
	}

	async start(
		relayUrl: string,
		webUrl = "",
		webJoinUrl = "",
		alternates?: { link?: readonly string[]; webLink?: readonly string[] },
	): Promise<void> {
		const rawKey = generateRoomKey();
		const writeToken = generateWriteToken();
		const roomId = generateRoomId();
		this.#writeToken = writeToken;
		// The browser deep link needs a wss join URL that is same-origin with
		// the https web base (plaintext ws on an https page is mixed content).
		const joinForWeb = webJoinUrl || relayUrl;
		this.#link = formatCollabLink(relayUrl, roomId, rawKey, writeToken, { candidates: alternates?.link });
		this.#webLink = formatCollabWebLink(joinForWeb, roomId, rawKey, writeToken, webUrl, {
			candidates: alternates?.webLink,
		});

		const parsed = parseCollabLink(this.#link);
		if ("error" in parsed) throw new Error(parsed.error);
		const key = await importRoomKey(rawKey);

		const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "host", key });
		this.#socket = socket;
		this.#sessionId = this.#ctx.sessionManager.getSessionId();

		const firstOpen = Promise.withResolvers<void>();
		let opened = false;
		socket.onOpen = () => {
			if (!opened) {
				opened = true;
				firstOpen.resolve();
			}
		};
		socket.onFrame = (frame, fromPeer) => this.#handleFrame(frame, fromPeer);
		socket.onControl = msg => {
			if (msg.t === "peer-left") this.#handlePeerLeft(msg.peer);
			else if (msg.t === "peer-joined") this.#handlePeerJoined(msg.peer, !!msg.plaintext);
		};
		socket.onClose = (reason, willReconnect) => {
			if (this.#stopped) return;
			if (!opened) {
				firstOpen.reject(new Error(reason));
				return;
			}
			if (willReconnect) {
				this.#ctx.showStatus(t("commands.collabRelayConnectionLostWith0", reason), { dim: true });
			} else {
				void this.#teardown();
				this.#ctx.session.emitNotice("warning", `Collab ended: ${reason}`, "collab");
			}
		};
		socket.connect();

		const timeout = setTimeout(
			() => firstOpen.reject(new Error("timed out connecting to relay")),
			CONNECT_TIMEOUT_MS,
		);
		try {
			await firstOpen.promise;
		} catch (err) {
			this.#stopped = true;
			socket.close();
			this.#socket = null;
			throw err;
		} finally {
			clearTimeout(timeout);
		}

		this.#unsubscribe = this.#ctx.session.subscribe(event => {
			if (isWireAgentEvent(event)) this.#broadcast({ t: "event", event: shrinkForReplication(event) });
			this.#onEventForState(event);
		});
		const bus = this.#ctx.eventBus;
		if (bus) {
			for (const channel of COLLAB_BUS_CHANNELS) {
				this.#busUnsubscribers.push(bus.on(channel, data => this.#broadcast({ t: "bus", channel, data })));
			}
		}
		this.#registryUnsubscribe = AgentRegistry.global().onChange(() => this.#scheduleAgentsBroadcast());
		this.#ctx.sessionManager.onEntryAppended = entry => {
			if (isWireSessionEntry(entry)) this.#broadcast({ t: "entry", entry: shrinkForReplication(entry) });
			// Model/thinking/title changes land as entries while idle; refresh
			// peer state promptly (debounce + JSON diff dedupe).
			this.#scheduleStateBroadcast();
		};
		if (this.#mode === "workspace") {
			const provider = this.#ctx.workspace;
			if (provider) {
				this.#workspaceUnsubscribe = provider.subscribeWorkspace(() => void this.#broadcastWorkspace());
			}
		}
		this.#approvalUnsubscribe = this.#approvals?.subscribe(() => this.#syncApprovals());
		this.#syncApprovals();
		this.#askUnsubscribe = this.#asks?.subscribe(() => this.#syncAsks());
		this.#syncAsks();
		this.#updateStatusSegment();
	}

	/** Broadcast a goodbye, detach all taps, and close the socket. */
	async stop(reason: string): Promise<void> {
		if (this.#stopped) return;
		this.#socket?.send({ t: "bye", reason });
		await this.#teardown(reason);
	}

	async #teardown(reason = "stopped"): Promise<void> {
		if (this.#stopped) return;
		this.#stopped = true;
		this.#ctx.sessionManager.onEntryAppended = undefined;
		this.#unsubscribe?.();
		this.#unsubscribe = undefined;
		this.#workspaceUnsubscribe?.();
		this.#workspaceUnsubscribe = undefined;
		for (const unsubscribe of this.#busUnsubscribers) unsubscribe();
		this.#busUnsubscribers = [];
		this.#registryUnsubscribe?.();
		this.#registryUnsubscribe = undefined;
		this.#approvalUnsubscribe?.();
		this.#approvalUnsubscribe = undefined;
		this.#pendingApprovals.clear();
		this.#askUnsubscribe?.();
		this.#askUnsubscribe = undefined;
		this.#pendingAsks.clear();
		clearTimeout(this.#stateDebounce ?? undefined);
		this.#stateDebounce = null;
		clearTimeout(this.#agentsDebounce ?? undefined);
		this.#agentsDebounce = null;
		clearInterval(this.#streamingInterval ?? undefined);
		this.#streamingInterval = null;
		for (const pending of this.#pendingUi.values()) pending.settle({ kind: "unavailable" });
		this.#pendingUi.clear();
		this.deviceDirectory.unbindAll();
		for (const peerId of this.#peers.keys()) {
			this.#ctx.workspace?.onPeerDisconnected?.(peerId);
		}
		this.#revokedPeers.clear();
		this.#peers.clear();
		this.#socket?.close();
		this.#socket = null;
		this.#ctx.collabHost = undefined;
		this.#ctx.statusLine.setCollabStatus(null);
		this.#ctx.ui.requestRender();
		this.onEnded?.(reason);
	}

	#broadcast(frame: CollabFrame): void {
		if (this.#stopped || !this.#socket) return;
		if (this.#ctx.sessionManager.getSessionId() !== this.#sessionId) {
			void this.stop("session switched");
			this.#ctx.session.emitNotice("warning", "Collab ended: session switched", "collab");
			return;
		}
		// Directed per-peer fan-out: sealed and plaintext peers need different
		// encodings, and the relay can only broadcast one byte stream.
		for (const peerId of this.#peers.keys()) this.#socket.send(frame, peerId);
	}

	#handleFrame(frame: CollabFrame, fromPeer: number): void {
		// A revoked connection/device is refused outright — including re-hello
		// attempts that try to switch to a different claimed device id.
		if (this.#revokedPeers.has(fromPeer)) {
			if (frame.t === "hello") {
				this.#socket?.send(
					{ t: "error", code: "device_revoked", message: "device revoked" } as CollabFrame,
					fromPeer,
				);
			}
			return;
		}
		if (frame.t !== "hello" && this.#isRevokedPeer(fromPeer)) return;
		const frameType = frame.t as string;
		if (frameType === "ask-response") {
			const askFrame = frame as unknown as { reqId?: number; requestId?: string; answer?: unknown; value?: unknown };
			this.#handleAskResponse(askFrame, fromPeer);
			return;
		}
		if (frameType === "handoff-response") {
			const handoffFrame = frame as unknown as { requestId?: string; decision?: unknown };
			this.#handleHandoffResponse(handoffFrame, fromPeer);
			return;
		}
		switch (frame.t) {
			case "hello":
				this.#handleHello(frame.name, frame.proto, frame.writeToken, fromPeer, frame.device);
				break;
			case "prompt":
				this.#handlePrompt(frame.text, frame.images, fromPeer);
				break;
			case "ui-repair":
				this.#handleUiRepair(frame, fromPeer);
				break;
			case "config":
				this.#handleConfig(frame.thinkingLevel, frame.model, fromPeer);
				break;
			case "abort":
				this.#handleAbort(fromPeer);
				break;
			case "agent-cmd":
				this.#handleAgentCmd(frame.cmd, frame.agentId, frame.text, fromPeer);
				break;
			case "ui-response":
				this.#handleUiResponse(frame.reqId, frame.value, fromPeer);
				break;
			case "approval-response": {
				const extended = frame as {
					requestId: string;
					approved: boolean;
					scope?: "once" | "session" | "always";
					note?: string;
				};
				this.#handleApprovalResponse(extended.requestId, extended.approved, fromPeer, {
					scope: extended.scope,
					note: extended.note,
				});
				break;
			}
			case "fetch-transcript":
				void this.#handleFetchTranscript(frame.reqId, frame.agentId, frame.fromByte, fromPeer);
				break;
			case "rpc-request":
				void this.#handleRpcRequest(frame, fromPeer);
				break;
			case "workspace-select":
				void this.#handleWorkspaceSelect(frame.sessionId, fromPeer);
				break;
			default:
				logger.debug("collab host ignoring unexpected frame", { type: frame.t, fromPeer });
		}
	}

	/** Record a peer's plaintext mode before its first frame arrives (the relay
	 *  sends peer-joined ahead of any peer traffic). Peers are only admitted
	 *  to {@link #peers} once they say hello. */
	#handlePeerJoined(peerId: number, plaintext: boolean): void {
		this.#socket?.setPeerMode(peerId, plaintext);
	}

	/** Timing-safe write-token check; peers without a valid token are read-only. */
	#verifyWriteToken(token: string | undefined): boolean {
		const expected = this.#writeToken;
		if (!expected || !token) return false;
		const bytes = Buffer.from(token, "base64url");
		return bytes.byteLength === expected.byteLength && timingSafeEqual(bytes, expected);
	}

	/** Reject a mutating frame from a read-only peer with a targeted error. */
	#rejectReadOnly(action: string, fromPeer: number): void {
		this.#socket?.send({ t: "error", message: `${action} is disabled on a read-only link` }, fromPeer);
	}

	/** Whether the peer's bound device has been revoked since admission. */
	#isRevokedPeer(peerId: number): boolean {
		const deviceId = this.#peers.get(peerId)?.deviceId ?? this.deviceDirectory.deviceOfPeer(peerId);
		return deviceId !== undefined && this.deviceDirectory.isRevoked(deviceId);
	}

	#handleHello(
		name: string,
		proto: number,
		writeToken: string | undefined,
		fromPeer: number,
		device?: ClaimedDevice,
	): void {
		if (this.#revokedPeers.has(fromPeer)) {
			this.#socket?.send({ t: "error", code: "device_revoked", message: "device revoked" } as CollabFrame, fromPeer);
			return;
		}
		if (proto !== COLLAB_PROTO) {
			this.#socket?.send(
				{ t: "error", message: `protocol mismatch: host speaks v${COLLAB_PROTO}, peer sent v${proto}` },
				fromPeer,
			);
			return;
		}
		const cleanName = name.trim().slice(0, 64) || `peer-${fromPeer}`;
		const canWrite = this.#verifyWriteToken(writeToken);
		let deviceId: string;
		try {
			deviceId = this.deviceDirectory.bind(fromPeer, device, cleanName, canWrite);
		} catch (error) {
			if (error instanceof CollabDeviceRevokedError) {
				this.#revokedPeers.add(fromPeer);
				this.#socket?.send(
					{ t: "error", code: "device_revoked", message: "device revoked" } as CollabFrame,
					fromPeer,
				);
				return;
			}
			throw error;
		}
		const deviceToken = this.deviceDirectory.issueDeviceToken(fromPeer);
		const deviceKind =
			typeof device?.kind === "string" && device.kind.trim() ? device.kind.trim().slice(0, 32) : undefined;
		const devicePlatform =
			typeof device?.platform === "string" && device.platform.trim()
				? device.platform.trim().slice(0, 64)
				: undefined;
		this.#peers.set(fromPeer, { name: cleanName, canWrite, deviceId, deviceKind, devicePlatform });

		// Workspace mode: the peer lands on the session directory instead of
		// a live transcript; it picks a session with `workspace-select`.
		if (this.#mode === "workspace") {
			void this.#broadcastWorkspace();
			this.#ctx.session.emitNotice(
				"info",
				`${cleanName} joined the workspace${canWrite ? "" : " (read-only)"}`,
				"collab",
			);
			this.#updateStatusSegment();
			return;
		}

		this.#sendWelcome(fromPeer, canWrite, deviceToken);
		this.#ctx.session.emitNotice(
			"info",
			`${cleanName} joined the collab session${canWrite ? "" : " (read-only)"}`,
			"collab",
		);
		this.#updateStatusSegment();
		this.#scheduleStateBroadcast();
	}

	/**
	 * Send a peer the current focus session's welcome + snapshot chunks.
	 * Snapshot and send synchronously: no awaits between snapshot, welcome,
	 * and chunk sends, so subsequent broadcast frames (entry/event/state/bus)
	 * queue behind the snapshot on the same socket and the peer can't
	 * observe a gap between the snapshot fragment and live traffic.
	 */
	#sendWelcome(fromPeer: number, canWrite: boolean, deviceToken?: string): void {
		const snapshot = this.#ctx.sessionManager.snapshotForReplication();
		if (JSON.stringify(snapshot).length > WELCOME_IMAGE_STRIP_THRESHOLD) {
			let stripped = 0;
			for (const entry of snapshot.entries) {
				if (entry.type === "message") stripped += stripImagesFromMessage(entry.message);
			}
			logger.info("collab welcome exceeded size threshold; stripped images", { stripped });
		}
		const entries = snapshot.entries.filter(isWireSessionEntry);
		const socket = this.#socket;
		if (!socket) return;
		socket.send(
			{
				t: "welcome",
				proto: COLLAB_PROTO,
				header: snapshot.header,
				state: this.#buildState(),
				agents: this.#snapshotAgents(),
				entryCount: entries.length,
				readOnly: canWrite ? undefined : true,
				// The models this host can actually run, so a peer's picker offers
				// real choices instead of a free-text field it cannot validate.
				// Sent here rather than in every `state` broadcast: the catalog
				// changes when the profile changes, not when a turn runs.
				models: this.#sessionModelCatalog(),
				...(deviceToken ? { deviceToken } : {}),
			} as CollabFrame,
			fromPeer,
		);
		this.#sendSnapshotChunks(entries, fromPeer);
		if (canWrite) {
			for (const pending of this.#pendingUi.values()) {
				socket.send({ t: "ui-request", request: pending.request }, fromPeer);
			}
			for (const request of this.#pendingApprovals.values()) {
				socket.send({ t: "approval-request", request }, fromPeer);
			}
			for (const request of this.#pendingAsks.values()) {
				socket.send({ t: "ask-request", request }, fromPeer);
			}
		}
	}

	/**
	 * Workspace directory: refresh from the provider and broadcast. Called on
	 * hello and on provider change notifications.
	 */
	async #broadcastWorkspace(): Promise<void> {
		if (this.#stopped || !this.#socket) return;
		const provider = this.#ctx.workspace;
		if (!provider) return;
		try {
			const sessions = await provider.listWorkspaceSessions();
			if (!this.#stopped) this.#broadcast({ t: "workspace", sessions });
		} catch (err) {
			logger.warn("collab workspace list failed", { error: String(err) });
		}
	}

	/**
	 * Peer picks a session to stream live (or null to return to the
	 * directory). The focus is global — every peer watches the same session.
	 */
	async #handleWorkspaceSelect(sessionId: string | null, fromPeer: number): Promise<void> {
		const provider = this.#ctx.workspace;
		if (!provider) return;
		if (sessionId === null) {
			// Return to the directory: detach live taps and clear focused session id
			// without touching peer memberships or other peers' directory views.
			if (this.#unsubscribe) {
				this.#unsubscribe();
				this.#unsubscribe = undefined;
			}
			this.#ctx.sessionManager.onEntryAppended = undefined;
			this.#sessionId = "";
			this.#focusActive = false;
			this.#syncApprovals();
			this.#syncAsks();
			this.#ctx.session.emitNotice("info", "Collab focus returned to the workspace directory", "collab");
			this.#updateStatusSegment();
			return;
		}
		let ok = false;
		let failReason: string | undefined;
		try {
			ok = await this.#switchFocus(sessionId);
		} catch (err) {
			// Providers may throw a user-facing reason (e.g. an empty session
			// has no transcript to stream) — surface it to the peer.
			failReason = err instanceof Error ? err.message : String(err);
		}
		if (!ok) {
			this.#socket?.send({ t: "error", message: failReason ?? `Cannot stream session ${sessionId} live` }, fromPeer);
			return;
		}
		// The host's own notice names the session the way its owner does. A raw id
		// told the desktop user nothing, and the peer saw it as a toast: a UUID in
		// the middle of the screen is noise, not status.
		const switchedName = this.#ctx.sessionManager.getSessionName()?.trim();
		this.#ctx.session.emitNotice(
			"info",
			switchedName ? `Collab focus switched to "${switchedName}"` : "Collab focus switched to another session",
			"collab",
		);
		// Re-welcome every peer onto the focused session's transcript.
		for (const [peerId, peer] of this.#peers) {
			this.#sendWelcome(peerId, peer.canWrite);
		}
		this.#updateStatusSegment();
	}

	/** Re-point the session taps at another live session (provider-owned). */
	async #switchFocus(sessionId: string): Promise<boolean> {
		const provider = this.#ctx.workspace;
		if (!provider) return false;
		const ok = await provider.switchWorkspaceSession(sessionId);
		if (!ok) return false;
		if (this.#unsubscribe) {
			this.#unsubscribe();
			this.#unsubscribe = undefined;
		}
		this.#ctx.sessionManager.onEntryAppended = undefined;
		this.#sessionId = this.#ctx.sessionManager.getSessionId();
		this.#unsubscribe = this.#ctx.session.subscribe(event => {
			if (isWireAgentEvent(event)) this.#broadcast({ t: "event", event: shrinkForReplication(event) });
			this.#onEventForState(event);
		});
		this.#ctx.sessionManager.onEntryAppended = entry => {
			if (isWireSessionEntry(entry)) this.#broadcast({ t: "entry", entry: shrinkForReplication(entry) });
			this.#scheduleStateBroadcast();
		};
		this.#focusActive = true;
		this.#syncApprovals();
		this.#syncAsks();
		this.#scheduleStateBroadcast();
		this.#scheduleAgentsBroadcast();
		return true;
	}

	/**
	 * Slice {@link entries} into byte-bounded `snapshot-chunk` frames targeted
	 * at {@link fromPeer}. Each entry is first run through
	 * {@link shrinkForReplication} so a single oversized tool-result entry
	 * cannot ship as an oversized chunk that trips the relay's per-frame
	 * `maxPayloadLength` (issue #3739). Every batch carries at least one
	 * entry, and the last batch is tagged `final: true` so the peer can
	 * finalize the replica. An empty snapshot still emits one `final` chunk
	 * so the peer never blocks on a missing terminator.
	 */
	#sendSnapshotChunks(entries: (StoredSessionEntry & WireSessionEntry)[], fromPeer: number): void {
		const socket = this.#socket;
		if (!socket) return;
		if (entries.length === 0) {
			socket.send({ t: "snapshot-chunk", entries: [], final: true }, fromPeer);
			return;
		}
		let i = 0;
		while (i < entries.length) {
			const batch: (StoredSessionEntry & WireSessionEntry)[] = [];
			let batchBytes = 0;
			while (i < entries.length) {
				const entry = entries[i];
				if (!entry) break;
				const shrunk = shrinkForReplication(entry);
				const entryBytes = JSON.stringify(shrunk).length;
				if (batch.length > 0 && batchBytes + entryBytes > SNAPSHOT_CHUNK_BYTES) break;
				batch.push(shrunk);
				batchBytes += entryBytes;
				i++;
			}
			socket.send({ t: "snapshot-chunk", entries: batch, final: i >= entries.length }, fromPeer);
		}
	}

	#handleUiResponse(reqId: number, value: CollabUiResponseValue, fromPeer: number): void {
		const peer = this.#peers.get(fromPeer);
		if (!peer?.canWrite) {
			this.#rejectReadOnly("responding to ask", fromPeer);
			return;
		}
		this.#pendingUi.get(reqId)?.settle({ kind: "answered", value });
	}

	#handleAskResponse(
		frame: { reqId?: number; requestId?: string; answer?: unknown; value?: unknown },
		fromPeer: number,
	): void {
		const peer = this.#peers.get(fromPeer);
		if (!peer?.canWrite) {
			this.#rejectReadOnly("responding to ask", fromPeer);
			return;
		}
		if (typeof frame.requestId === "string" && frame.requestId) {
			this.#ctx.workspace?.resolveAsk?.(frame.requestId, frame.answer ?? frame.value ?? null);
			this.#syncAsks();
			return;
		}
		if (typeof frame.reqId === "number") {
			this.#pendingUi.get(frame.reqId)?.settle({
				kind: "answered",
				value: (frame.value ?? frame.answer) as CollabUiResponseValue,
			});
		}
	}

	#handleHandoffResponse(frame: { requestId?: string; decision?: unknown }, fromPeer: number): void {
		const peer = this.#peers.get(fromPeer);
		if (!peer?.canWrite) {
			this.#rejectReadOnly("responding to handoff", fromPeer);
			return;
		}
		if (typeof frame.requestId !== "string" || !frame.requestId) return;
		const decision = frame.decision === "done" ? "done" : "decline";
		this.#ctx.workspace?.resolveHandoff?.(frame.requestId, decision);
	}

	#handleApprovalResponse(
		requestId: string,
		approved: boolean,
		fromPeer: number,
		options?: { scope?: "once" | "session" | "always"; note?: string },
	): void {
		const peer = this.#peers.get(fromPeer);
		if (!peer?.canWrite) {
			this.#rejectReadOnly("responding to tool approval", fromPeer);
			return;
		}
		if (!this.#pendingApprovals.has(requestId)) return;
		const needsExtended = options?.scope === "session" || options?.scope === "always" || options?.note !== undefined;
		if (needsExtended && this.#ctx.workspace?.resolveApproval) {
			void Promise.resolve(this.#ctx.workspace.resolveApproval(requestId, approved, options))
				.catch(err => {
					logger.warn("collab approval response failed", { requestId, error: String(err) });
					this.#socket?.send({ t: "error", message: `approval failed: ${String(err)}` }, fromPeer);
				})
				.finally(() => this.#syncApprovals());
			return;
		}
		this.#approvals?.resolve(requestId, approved);
		// Providers notify through subscribe(); the extra sync also supports a
		// provider whose resolve() does not emit its own change notification.
		this.#syncApprovals();
	}

	#syncApprovals(): void {
		const next = new Map<string, ToolApprovalRequest>();
		if (this.#focusActive) {
			for (const request of this.#approvals?.list() ?? []) next.set(request.requestId, request);
		}
		for (const requestId of this.#pendingApprovals.keys()) {
			if (!next.has(requestId)) this.#sendWritablePeers({ t: "approval-request-end", requestId });
		}
		for (const request of next.values()) {
			if (!this.#pendingApprovals.has(request.requestId)) {
				this.#sendWritablePeers({ t: "approval-request", request });
			}
		}
		this.#pendingApprovals = next;
	}

	#syncAsks(): void {
		const next = new Map<string, CollabAskRequest>();
		if (this.#focusActive) {
			for (const request of this.#asks?.list() ?? []) next.set(request.requestId, request);
		}
		for (const requestId of this.#pendingAsks.keys()) {
			if (!next.has(requestId)) this.#sendWritablePeers({ t: "ask-request-end", requestId });
		}
		for (const request of next.values()) {
			if (!this.#pendingAsks.has(request.requestId)) {
				this.#sendWritablePeers({ t: "ask-request", request });
			}
		}
		this.#pendingAsks = next;
	}

	/**
	 * Peer session-config: the thinking ladder and the model.
	 *
	 * Both ride one frame because they are the same gesture from a client's
	 * point of view — "change how the next turn runs" — and because a client
	 * never has a reason to send them separately. The level goes through the
	 * same parser the CLI flag uses; the model is resolved against the session's
	 * OWN available list rather than trusted from the frame, so a peer cannot
	 * select a model this host does not have.
	 *
	 * The change reaches every peer through the debounced `state` broadcast:
	 * `thinkingLevel` and `model` are both part of the session state a peer
	 * renders, so no second channel is needed.
	 */
	#handleConfig(thinkingLevel: string | undefined, model: string | undefined, fromPeer: number): void {
		const peer = this.#peers.get(fromPeer);
		if (!peer?.canWrite) {
			this.#rejectReadOnly("configuring the session", fromPeer);
			return;
		}
		if (thinkingLevel !== undefined) {
			const level = parseConfiguredThinkingLevel(thinkingLevel);
			this.#ctx.session.setThinkingLevel(level);
		}
		if (typeof model === "string" && model.trim() !== "") {
			// `provider/id` is the identity the client shows; resolve it through
			// the session's own list so the qualifier picks the exact provider
			// when two serve the same bare id (and so a model this host does not
			// list is refused rather than half-applied).
			const wanted = model.trim();
			const slash = wanted.indexOf("/");
			const provider = slash > 0 ? wanted.slice(0, slash) : undefined;
			const bare = slash > 0 ? wanted.slice(slash + 1) : wanted;
			const available = this.#ctx.session.getAvailableModels();
			const target = available.find(
				candidate => candidate.id === bare && (provider === undefined || candidate.provider === provider),
			);
			if (target !== undefined) {
				void this.#ctx.session.setModelTemporary(target, undefined, { ephemeral: true }).then(
					() => this.#scheduleStateBroadcast(),
					() =>
						this.#ctx.session.emitNotice("warning", `Collab: the host could not switch to ${wanted}`, "collab"),
				);
			} else {
				this.#ctx.session.emitNotice("warning", `Collab: ${wanted} is not available on the host`, "collab");
			}
		}
		this.#scheduleStateBroadcast();
	}

	#handlePrompt(text: string, images: ImageContent[] | undefined, fromPeer: number): void {
		const peer = this.#peers.get(fromPeer);
		if (!peer?.canWrite) {
			this.#rejectReadOnly("prompting", fromPeer);
			return;
		}
		const owner = this.#ctx.workspace?.getFocusedSessionOwner?.();
		if (owner?.kind === "group" && owner.id && this.#ctx.workspace?.sendGroup) {
			void this.#ctx.workspace.sendGroup({ id: owner.id, text }).catch(err => {
				logger.warn("collab group prompt failed", { groupId: owner.id, error: String(err) });
				this.#socket?.send({ t: "error", message: `group prompt failed: ${String(err)}` }, fromPeer);
			});
			return;
		}
		const name = peer.name;
		const content: string | (TextContent | ImageContent)[] =
			images && images.length > 0 ? [{ type: "text", text }, ...images] : text;
		const details: CollabPromptDetails = {
			from: name,
			...(peer.deviceKind ? { deviceKind: peer.deviceKind } : {}),
			...(peer.devicePlatform ? { devicePlatform: peer.devicePlatform } : {}),
		};
		if (this.#ctx.session.isStreaming) {
			this.#ctx.updatePendingMessagesDisplay();
			this.#ctx.ui.requestRender();
			this.#scheduleStateBroadcast();
		}
		this.#ctx.session
			.promptCustomMessage(
				{
					customType: COLLAB_PROMPT_MESSAGE_TYPE,
					content,
					display: true,
					details,
					attribution: "user",
				},
				{ streamingBehavior: "steer", queueChipText: text },
			)
			.catch(err => {
				logger.warn("collab peer prompt failed", { error: String(err) });
				this.#socket?.send({ t: "error", message: `prompt failed: ${String(err)}` }, fromPeer);
			});
	}

	#handleUiRepair(
		frame: {
			text: string;
			auto?: boolean;
			signature?: string;
			targetKind?: "ui-block" | "widget";
			artifactKey?: string;
			toolCallId?: string;
			blockHash?: string;
			chainId?: string;
			attempt?: number;
		},
		fromPeer: number,
	): void {
		const peer = this.#peers.get(fromPeer);
		if (!peer?.canWrite) {
			this.#rejectReadOnly("repairing UI blocks", fromPeer);
			return;
		}
		const trimmed = frame.text.trim();
		if (!trimmed) return;
		const details = normalizeUiBlockRepairDetails(frame);
		if (details.auto) {
			if (this.#ctx.session.isStreaming) return;
			const entries = this.#ctx.session.sessionManager.getEntries();
			if (details.signature && hasUiBlockRepairSignature(entries, details.signature)) return;
			if (details.chainId && countUiRepairChainAttempts(entries, details.chainId) >= MAX_AUTO_UI_REPAIRS_PER_CHAIN) {
				return;
			}
		}
		this.#ctx.session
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
				logger.warn("collab peer ui-repair failed", { error: String(err) });
			});
	}

	#handleAbort(fromPeer: number): void {
		const peer = this.#peers.get(fromPeer);
		if (!peer?.canWrite) {
			this.#rejectReadOnly("interrupting", fromPeer);
			return;
		}
		const name = peer.name;
		void this.#ctx.session
			.abort({ reason: USER_INTERRUPT_LABEL })
			.then(() => this.#ctx.session.emitNotice("info", `${name} interrupted`, "collab"))
			.catch(err => logger.warn("collab peer abort failed", { error: String(err) }));
	}

	#handlePeerLeft(peer: number): void {
		const name = this.#peers.get(peer)?.name;
		this.#peers.delete(peer);
		this.#revokedPeers.delete(peer);
		this.deviceDirectory.unbind(peer);
		this.#ctx.workspace?.onPeerDisconnected?.(peer);
		if (name) this.#ctx.session.emitNotice("info", `${name} left the collab session`, "collab");
		this.#updateStatusSegment();
		this.#scheduleStateBroadcast();
	}

	#buildState(): CollabSessionState {
		const session = this.#ctx.session;
		// Context numbers come from the status line's memoized breakdown so peers
		// render exactly the same anchored, provider-real count the host's own
		// status line shows.
		const breakdown = this.#ctx.statusLine.getCachedContextBreakdown();
		const tokens = breakdown.usedTokens ?? 0;
		return {
			isStreaming: session.isStreaming,
			isAborting: session.isAborting,
			queuedMessageCount: session.queuedMessageCount,
			sessionName: session.sessionName,
			cwd: this.#ctx.sessionManager.getCwd(),
			model: session.model,
			thinkingLevel: session.thinkingLevel,
			contextUsage: {
				tokens,
				contextWindow: breakdown.contextWindow,
				percent: breakdown.contextWindow > 0 ? (tokens / breakdown.contextWindow) * 100 : 0,
			},
			participants: this.participants,
		};
	}

	/**
	 * The models this host can run, in the shape a peer's picker needs.
	 *
	 * `provider/id` is the identity the config frame takes back, so the two
	 * halves cannot drift: what the picker shows is exactly what
	 * `#handleConfig` will resolve. Generation-only endpoints are filtered the
	 * same way the daemon's `session.setModel` filters them — offering an image
	 * model in a chat picker only produces a 400 the moment it is chosen.
	 */
	#sessionModelCatalog(): Array<{ id: string; name: string; provider: string }> {
		try {
			return this.#ctx.session.getAvailableModels().map(model => ({
				id: `${model.provider}/${model.id}`,
				name: model.name ?? model.id,
				provider: model.provider,
			}));
		} catch {
			// A host whose session cannot enumerate models still serves the
			// conversation; the peer simply gets no picker.
			return [];
		}
	}

	#onEventForState(event: AgentSessionEvent): void {
		if (!STATE_TRIGGER_EVENTS[event.type]) return;
		this.#scheduleStateBroadcast();
		if (event.type === "agent_start" && !this.#streamingInterval) {
			this.#streamingInterval = setInterval(() => this.#scheduleStateBroadcast(), STREAMING_STATE_INTERVAL_MS);
		} else if (event.type === "agent_end" && this.#streamingInterval) {
			clearInterval(this.#streamingInterval);
			this.#streamingInterval = null;
		}
	}

	#snapshotAgents(): AgentSnapshot[] {
		return (
			AgentRegistry.global()
				.list()
				// Advisor transcripts are local observability only; never mirror them to
				// peers (the wire AgentSnapshot kind has no `advisor`, and peers must not
				// be able to chat/kill/revive them).
				.filter((ref): ref is AgentRef & { kind: "main" | "sub" } => ref.kind !== "advisor")
				.map(ref => ({
					id: ref.id,
					displayName: ref.displayName,
					...(ref.history?.agent ? { agentName: ref.history.agent } : undefined),
					kind: ref.kind,
					parentId: ref.parentId,
					status: ref.status,
					hasSessionFile: !!ref.sessionFile,
					createdAt: ref.createdAt,
					lastActivity: ref.lastActivity,
				}))
		);
	}

	#scheduleAgentsBroadcast(): void {
		if (this.#stopped || this.#agentsDebounce) return;
		this.#agentsDebounce = setTimeout(() => {
			this.#agentsDebounce = null;
			this.#broadcast({ t: "agents", agents: this.#snapshotAgents() });
		}, AGENTS_DEBOUNCE_MS);
	}

	#handleAgentCmd(cmd: "chat" | "kill" | "revive", agentId: string, text: string | undefined, fromPeer: number): void {
		if (!this.#peers.get(fromPeer)?.canWrite) {
			this.#rejectReadOnly("agent control", fromPeer);
			return;
		}
		// Advisor refs are excluded from snapshots, but reject control by id defensively:
		// a stale/malicious client must never chat/kill/revive a read-only advisor transcript.
		if (AgentRegistry.global().get(agentId)?.kind === "advisor") {
			this.#socket?.send({ t: "error", message: `agent ${agentId}: advisor transcripts are read-only` }, fromPeer);
			return;
		}
		const fail = (err: unknown) => {
			logger.warn("collab agent-cmd failed", { cmd, agentId, error: String(err) });
			this.#socket?.send({ t: "error", message: `agent ${agentId}: ${String(err)}` }, fromPeer);
		};
		switch (cmd) {
			case "chat": {
				const trimmed = text?.trim();
				if (!trimmed) {
					this.#socket?.send({ t: "error", message: `agent ${agentId}: empty chat message` }, fromPeer);
					return;
				}
				// Mirrors the hub's #submitChatMessage: revive if parked, steer if mid-turn.
				AgentLifecycleManager.global()
					.ensureLive(agentId)
					.then(session => session.prompt(trimmed, { streamingBehavior: "steer" }))
					.catch(fail);
				break;
			}
			case "kill": {
				const kill = async () => {
					const ref = AgentRegistry.global().get(agentId);
					if (!ref) return;
					if (ref.status === "running" && ref.session) {
						await ref.session.abort({ reason: USER_INTERRUPT_LABEL });
					}
					await AgentLifecycleManager.global().release(agentId, ref, { tombstone: true });
				};
				kill().catch(fail);
				break;
			}
			case "revive":
				AgentLifecycleManager.global().ensureLive(agentId).catch(fail);
				break;
		}
	}

	/** Incremental transcript read mirroring the hub's readFileIncremental contract. */
	async #handleFetchTranscript(reqId: number, agentId: string, fromByte: number, fromPeer: number): Promise<void> {
		const reply = (text: string, newSize: number, error?: string) =>
			this.#socket?.send({ t: "transcript", reqId, text, newSize, error }, fromPeer);
		const file = AgentRegistry.global().get(agentId)?.sessionFile;
		if (!file) {
			reply("", fromByte, "no transcript available");
			return;
		}
		const chunk = await readTranscriptChunk(file, fromByte, TRANSCRIPT_READ_CAP);
		if (!chunk.ok) {
			if (chunk.reason === "entry_too_large") {
				reply("", chunk.newSize, TRANSCRIPT_ENTRY_TOO_LARGE_ERROR);
				return;
			}
			logger.debug("collab transcript read failed", { agentId, error: chunk.error });
			reply("", chunk.newSize, chunk.error);
			return;
		}
		reply(chunk.text, chunk.newSize);
	}

	/** Read-only daemon RPCs forwarded through `workspace.invokeRpc`. */
	static readonly #RPC_FORWARDED_READ: Record<string, true> = {
		"session.entryPayload": true,
		"session.history": true,
		"session.jobs": true,
		"sessionStatus.list": true,
		"bot.activity.list": true,
		"bot.grants": true,
		"bot.avatarRead": true,
		"bot.templates": true,
		"group.get": true,
		"session.reactions": true,
		"approval.audit": true,
		"approval.rules.list": true,
		"channels.list": true,
		"connectors.list": true,
		"git.status": true,
		"git.diff": true,
		"git.branches": true,
		"terminal.list": true,
		"terminal.read": true,
		"mcp.servers.list": true,
		"mcp.apps.list": true,
		"mcp.apps.readResource": true,
		"mcp.apps.getModelContext": true,
		"workspace.list": true,
		"index.search": true,
	};

	/** Mutating daemon RPCs forwarded through `workspace.invokeRpc`. */
	static readonly #RPC_FORWARDED_WRITE: Record<string, true> = {
		"session.branchAt": true,
		"session.regenerateAt": true,
		"session.forkAt": true,
		"session.fork": true,
		"sessionStatus.mark": true,
		"sessionStatus.markAll": true,
		"bot.grantRevoke": true,
		"bot.opening": true,
		"bot.pinOrder": true,
		"bot.newPart": true,
		"group.todo": true,
		"group.newPart": true,
		"session.reactions.toggle": true,
		"session.reactionToggle": true,
		"tool.allowForSession": true,
		"tool.alwaysAllow": true,
		"connectors.setBotOff": true,
		"git.stage": true,
		"git.unstage": true,
		"git.commit": true,
		"terminal.open": true,
		"terminal.attach": true,
		"terminal.detach": true,
		"terminal.input": true,
		"terminal.resize": true,
		"terminal.close": true,
		"terminal.handBack": true,
		"notes.create": true,
		"notes.delete": true,
		"widget.answer": true,
		"attachment.put": true,
		"attachment.begin": true,
		"attachment.chunk": true,
		"attachment.commit": true,
		"mcp.apps.callTool": true,
		"mcp.apps.updateModelContext": true,
		"mcp.apps.clearModelContext": true,
	};

	/** RPC methods that mutate host state; read-only peers get them rejected. */
	static readonly #RPC_MUTATING: Record<string, true> = {
		"board.save": true,
		"cron.upsert": true,
		"cron.delete": true,
		"cron.toggle": true,
		"cron.runNow": true,
		"fs.write": true,
		"fs.mkdir": true,
		"fs.rename": true,
		"fs.delete": true,
		"session.create": true,
		"session.delete": true,
		"session.rename": true,
		"session.abort": true,
		"session.queuedClear": true,
		"session.queuedPause": true,
		"session.queuedPop": true,
		"session.queuedReorder": true,
		"session.queuedSend": true,
		// Opening a bot's or a room's conversation starts (or resumes) a
		// session, which is a write on the host — a read-only link must not
		// create one merely by opening it.
		"bot.open": true,
		"group.open": true,
		"bot.upsert": true,
		"group.upsert": true,
		"bot.delete": true,
		"group.delete": true,
		"bot.personaWrite": true,
		"bot.flags": true,
		"group.send": true,
		...CollabHost.#RPC_FORWARDED_WRITE,
	};

	/**
	 * Peer RPC dispatch: board / cron / workspace / fs capabilities served
	 * from the host session's own stores and cwd. Mutating methods are gated
	 * on the peer's write token; every request gets a directed `rpc-result`
	 * carrying the same `reqId` (mirrors the fetch-transcript reply path).
	 */
	async #handleRpcRequest(frame: Extract<CollabFrame, { t: "rpc-request" }>, fromPeer: number): Promise<void> {
		const reply = (ok: boolean, data?: unknown, error?: string) => {
			const result = { t: "rpc-result" as const, reqId: frame.reqId, ok, data, error };
			if (ok && collabJsonBytes(result) > COLLAB_RPC_RESULT_BYTES) {
				this.#socket?.send(
					{
						t: "rpc-result",
						reqId: frame.reqId,
						ok: false,
						error: "rpc result exceeds collab frame cap",
					},
					fromPeer,
				);
				return;
			}
			this.#socket?.send(result, fromPeer);
		};
		const peer = this.#peers.get(fromPeer);
		if (!peer) return; // never said hello
		if (!peer.canWrite && CollabHost.#RPC_MUTATING[frame.method]) {
			reply(false, undefined, `${frame.method} is disabled on a read-only link`);
			return;
		}
		try {
			const data = await this.#rpcDispatch(frame.method, frame.params, fromPeer);
			reply(true, data);
		} catch (err) {
			logger.warn("collab rpc failed", { method: frame.method, error: String(err) });
			reply(false, undefined, err instanceof Error ? err.message : String(err));
		}
	}

	async #rpcDispatch(method: string, params: unknown, fromPeer?: number): Promise<unknown> {
		const p = (params ?? {}) as Record<string, unknown>;
		switch (method) {
			// Liveness probe. The collab wire has no heartbeat frame, and a phone
			// whose TCP went silent (Wi-Fi handoff, Doze, NAT expiry) never sees
			// a close event — the peer pings and treats any reply as proof that
			// both directions still work. Mirrors the daemon's `system.ping`
			// (same `pong` answer, same reason), and is deliberately the cheapest
			// method here: no disk, no session state, no peer bookkeeping.
			case "ping": {
				const ts = Date.now();
				return { ok: true, ts, pong: ts };
			}
			case "attachment.stat": {
				const attachments = new AttachmentService();
				return await attachments.stat(p as { hash?: string });
			}
			case "attachment.get": {
				const attachments = new AttachmentService();
				const rawLimit = typeof p.limit === "number" && Number.isFinite(p.limit) ? p.limit : 512 * 1024;
				// Cap each page to 512 KiB decoded (~683 KiB base64) so the JSON +
				// AES-GCM frame fits cleanly through strict proxies (e.g. cpolar).
				const limit = Math.max(1, Math.min(Math.floor(rawLimit), 512 * 1024));
				return await attachments.get({
					hash: typeof p.hash === "string" ? p.hash : undefined,
					offset: typeof p.offset === "number" ? p.offset : undefined,
					limit,
				});
			}
			case "board.list":
				return { boards: readBoards() };
			case "board.save": {
				const { boards } = p as { boards?: unknown };
				const check = validateBoards(boards, WIDGET_TYPES);
				if (!check.ok) throw new Error(`board.save: ${check.error}`);
				const list = (boards as BoardRecord[] | undefined) ?? [];
				// Builtin examples are protected: a full-list overwrite from any
				// peer must not drop them (mirrors the daemon's board.save).
				const currentBuiltin = readBoards().filter(b => b.builtin === true && !list.some(x => x.id === b.id));
				writeBoards(currentBuiltin.length > 0 ? [...list, ...currentBuiltin] : list);
				return { ok: true };
			}
			case "cron.list":
				return { tasks: loadCronTasks(), runs: loadCronRuns().slice(-20) };
			case "cron.runs": {
				// Read-only run history (mirrors the daemon's cron.runs):
				// newest-first, bounded by the on-disk 100-run window.
				const { id, limit } = p as { id?: string; limit?: number };
				const cap = Math.min(Math.max(limit ?? 50, 1), 100);
				const runs = (id ? loadCronRuns().filter(r => r.taskId === id) : loadCronRuns()).slice(-cap).reverse();
				return { runs };
			}
			case "cron.upsert": {
				const { task } = p as { task?: unknown };
				const check = validateCronTask(task);
				if (!check.ok) throw new Error(`cron.upsert: ${check.error}`);
				const t = task as CronTask;
				const now = Date.now();
				const tasks = loadCronTasks();
				const existing = t.id ? tasks.find(x => x.id === t.id) : undefined;
				const merged = mergeCronTask(existing, t, now, this.#ctx.sessionManager.getCwd());
				const next = existing ? tasks.map(x => (x.id === existing.id ? merged : x)) : [...tasks, merged];
				saveCronTasks(next);
				return { tasks: next, task: merged };
			}
			case "cron.delete": {
				const { id } = p as { id?: string };
				if (!id) throw new Error("cron.delete: id required");
				const tasks = loadCronTasks().filter(t => t.id !== id);
				saveCronTasks(tasks);
				return { tasks };
			}
			case "cron.toggle": {
				const { id, enabled } = p as { id?: string; enabled?: boolean };
				const tasks = loadCronTasks();
				const task = tasks.find(t => t.id === id);
				if (!task) throw new Error(`cron.toggle: unknown task "${id}"`);
				task.enabled = enabled !== false;
				task.state.nextRunAt = task.enabled ? (computeNextRun(task, Date.now()) ?? undefined) : undefined;
				saveCronTasks(tasks);
				return { tasks };
			}
			case "cron.runNow": {
				// Running a task spawns a host session through the daemon's
				// schedule service, which only the workspace provider can
				// reach — the manage sheet's routines page needs exactly this.
				const { id } = p as { id?: string };
				if (!id) throw new Error("cron.runNow: id required");
				if (!this.#ctx.workspace?.runCronNow) throw new Error("cron.runNow: workspace mode required");
				return await this.#ctx.workspace.runCronNow(id);
			}
			case "workspace.tree": {
				const { cwd, maxDepth, perDirLimit } = p as { cwd?: string; maxDepth?: number; perDirLimit?: number };
				return await this.#workspaceTree(cwd, { maxDepth, perDirLimit });
			}
			// `fs.readBytes` is the binary preview read — the same name and shape
			// the daemon serves. `fs.read` keeps answering bytes here for peers
			// shipped before that name existed; the daemon's `fs.read` is UTF-8
			// text, so no client may treat the two transports as one contract.
			case "fs.read":
			case "fs.readBytes": {
				const { path: rel, maxBytes } = p as { path?: string; maxBytes?: number };
				if (typeof rel !== "string") throw new Error(`${method}: path required`);
				const abs = resolveInCwd(this.#ctx.sessionManager.getCwd(), rel);
				if (!abs) throw new Error(`${method}: path escapes workspace`);
				const stat = await fs.stat(abs);
				if (!stat.isFile()) throw new Error(`${method}: not a file`);
				const cap = Math.max(0, Math.min(maxBytes ?? 8 * 1024 * 1024, 32 * 1024 * 1024));
				if (stat.size > cap) throw new Error(`${method}: file too large (${stat.size} bytes)`);
				const buf = await fs.readFile(abs);
				return { base64: buf.toString("base64"), size: buf.byteLength, mime: mimeForPath(abs) };
			}
			case "fs.write": {
				const { path: rel, content } = p as { path?: string; content?: string };
				if (typeof rel !== "string" || typeof content !== "string") {
					throw new Error("fs.write: path + content required");
				}
				const res = writeWorkspaceFile(this.#ctx.sessionManager.getCwd(), rel, content);
				if (!res.ok) throw new Error(res.error);
				return { ok: true };
			}
			case "fs.mkdir": {
				const { path: rel } = p as { path?: string };
				if (typeof rel !== "string") throw new Error("fs.mkdir: path required");
				const res = createWorkspaceDir(this.#ctx.sessionManager.getCwd(), rel);
				if (!res.ok) throw new Error(res.error);
				return { ok: true };
			}
			case "fs.rename": {
				const { from, to } = p as { from?: string; to?: string };
				if (typeof from !== "string" || typeof to !== "string") {
					throw new Error("fs.rename: from + to required");
				}
				const res = renameWorkspaceEntry(this.#ctx.sessionManager.getCwd(), from, to);
				if (!res.ok) throw new Error(res.error);
				return { ok: true };
			}
			case "fs.delete": {
				const { path: rel } = p as { path?: string };
				if (typeof rel !== "string") throw new Error("fs.delete: path required");
				const res = deleteWorkspaceEntry(this.#ctx.sessionManager.getCwd(), rel);
				if (!res.ok) throw new Error(res.error);
				return { ok: true };
			}
			case "session.create": {
				if (!this.#ctx.workspace?.createWorkspaceSession) {
					throw new Error("session.create: workspace mode required");
				}
				const sessionId = await this.#ctx.workspace.createWorkspaceSession();
				return { sessionId };
			}
			// The lane's identities. A phone has no daemon RPC, so these are its
			// only way to list, open and start bots and rooms; without them the
			// directory showed bot sessions that the peer could not act on.
			case "bot.list": {
				if (!this.#ctx.workspace?.listBots) throw new Error("bot.list: workspace mode required");
				return this.#ctx.workspace.listBots();
			}
			case "group.list": {
				if (!this.#ctx.workspace?.listGroups) throw new Error("group.list: workspace mode required");
				return this.#ctx.workspace.listGroups();
			}
			case "bot.open": {
				if (!this.#ctx.workspace?.openBotChat) throw new Error("bot.open: workspace mode required");
				const botId = (p.botId ?? p.id) as string | undefined;
				if (!botId) throw new Error("bot.open: botId required");
				return { sessionId: await this.#ctx.workspace.openBotChat(botId) };
			}
			case "group.open": {
				if (!this.#ctx.workspace?.openGroupChat) throw new Error("group.open: workspace mode required");
				const groupId = (p.groupId ?? p.id) as string | undefined;
				if (!groupId) throw new Error("group.open: groupId required");
				return { sessionId: await this.#ctx.workspace.openGroupChat(groupId) };
			}
			// Creating an identity, from a phone. The reference's app can make a
			// bot; without this route a peer could only work with bots that were
			// made on the desktop first.
			case "bot.upsert": {
				if (!this.#ctx.workspace?.upsertBot) throw new Error("bot.upsert: workspace mode required");
				return { id: await this.#ctx.workspace.upsertBot(p) };
			}
			case "group.upsert": {
				if (!this.#ctx.workspace?.upsertGroup) throw new Error("group.upsert: workspace mode required");
				return { id: await this.#ctx.workspace.upsertGroup(p) };
			}
			// Removing an identity. The daemon refuses what it must (a running
			// turn, a missing id); this only forwards, so a peer and the desktop
			// cannot disagree about what is allowed to go.
			case "bot.delete": {
				if (!this.#ctx.workspace?.deleteBot) throw new Error("bot.delete: workspace mode required");
				const botId = (p.botId ?? p.id) as string | undefined;
				if (!botId) throw new Error("bot.delete: botId required");
				return { ok: await this.#ctx.workspace.deleteBot(botId) };
			}
			case "group.delete": {
				if (!this.#ctx.workspace?.deleteGroup) throw new Error("group.delete: workspace mode required");
				const groupId = (p.groupId ?? p.id) as string | undefined;
				if (!groupId) throw new Error("group.delete: groupId required");
				return { ok: await this.#ctx.workspace.deleteGroup(groupId) };
			}
			case "group.send": {
				if (!this.#ctx.workspace?.sendGroup) throw new Error("group.send: workspace mode required");
				const groupId = (p.groupId ?? p.id) as string | undefined;
				if (!groupId) throw new Error("group.send: groupId required");
				return await this.#ctx.workspace.sendGroup({ ...p, id: groupId });
			}
			// The manage sheet's library and settings: same methods the desktop
			// pane already uses, so a phone and the desktop cannot disagree.
			case "presets.list": {
				if (!this.#ctx.workspace?.listPresets) throw new Error("presets.list: workspace mode required");
				return this.#ctx.workspace.listPresets();
			}
			case "models.listAvailable": {
				if (!this.#ctx.workspace?.listModels) throw new Error("models.listAvailable: workspace mode required");
				return this.#ctx.workspace.listModels();
			}
			case "memory.workspace": {
				if (!this.#ctx.workspace?.listMemory) throw new Error("memory.workspace: workspace mode required");
				return this.#ctx.workspace.listMemory(p);
			}
			case "memory.workspaceRead": {
				if (!this.#ctx.workspace?.readMemory) throw new Error("memory.workspaceRead: workspace mode required");
				return this.#ctx.workspace.readMemory(p);
			}
			case "notes.list": {
				if (!this.#ctx.workspace?.listNotes) throw new Error("notes.list: workspace mode required");
				return this.#ctx.workspace.listNotes(p);
			}
			case "bot.persona": {
				if (!this.#ctx.workspace?.readPersona) throw new Error("bot.persona: workspace mode required");
				const { id } = p as { id?: string };
				if (!id) throw new Error("bot.persona: id required");
				return this.#ctx.workspace.readPersona(id);
			}
			case "bot.personaWrite": {
				if (!this.#ctx.workspace?.writePersona) throw new Error("bot.personaWrite: workspace mode required");
				const { id, part, text } = p as { id?: string; part?: string; text?: string };
				if (!id) throw new Error("bot.personaWrite: id required");
				if (!part) throw new Error("bot.personaWrite: part required");
				if (typeof text !== "string") throw new Error("bot.personaWrite: text must be a string");
				return this.#ctx.workspace.writePersona(id, part, text);
			}
			case "bot.flags": {
				if (!this.#ctx.workspace?.setBotFlags) throw new Error("bot.flags: workspace mode required");
				return this.#ctx.workspace.setBotFlags(p);
			}
			case "session.delete": {
				if (!this.#ctx.workspace?.deleteWorkspaceSession) {
					throw new Error("session.delete: workspace mode required");
				}
				const { sessionId } = p as { sessionId?: string };
				if (!sessionId) throw new Error("session.delete: sessionId required");
				await this.#ctx.workspace.deleteWorkspaceSession(sessionId);
				return { ok: true };
			}
			case "session.rename": {
				if (!this.#ctx.workspace?.renameWorkspaceSession) {
					throw new Error("session.rename: workspace mode required");
				}
				const { sessionId, title } = p as { sessionId?: string; title?: string };
				if (!sessionId) throw new Error("session.rename: sessionId required");
				if (!title?.trim()) throw new Error("session.rename: title required");
				await this.#ctx.workspace.renameWorkspaceSession(sessionId, title.trim());
				return { ok: true };
			}
			case "session.abort": {
				if (!this.#ctx.workspace?.abortWorkspaceSession) {
					throw new Error("session.abort: workspace mode required");
				}
				const { sessionId } = p as { sessionId?: string };
				if (!sessionId) throw new Error("session.abort: sessionId required");
				await this.#ctx.workspace.abortWorkspaceSession(sessionId);
				return { ok: true };
			}
			case "session.search": {
				if (!this.#ctx.workspace?.searchWorkspaceSessions) {
					throw new Error("session.search: workspace mode required");
				}
				return this.#ctx.workspace.searchWorkspaceSessions(p);
			}
			// Queue RPCs always target the host's currently focused session. A
			// peer-provided sessionId is deliberately ignored.
			case "session.queued":
				return {
					count: this.#ctx.session.queuedMessageCount,
					...this.#ctx.session.getQueuedMessageSnapshot(),
				};
			case "session.queuedPause": {
				if (typeof p.paused !== "boolean") throw new Error("session.queuedPause: paused required");
				this.#ctx.session.setQueuedMessagesPaused(p.paused);
				return { paused: this.#ctx.session.queuedMessagesPaused };
			}
			case "session.queuedClear":
				this.#ctx.session.clearQueue();
				return { ok: true };
			case "session.queuedPop": {
				const target = typeof p.id === "string" ? p.id : p.text;
				const popped =
					(p.group === "steering" || p.group === "followUp") && typeof target === "string"
						? this.#ctx.session.popQueuedMessage(p.group, target)
						: this.#ctx.session.popLastQueuedMessage();
				return popped
					? {
							text: popped.text,
							images: popped.images ?? null,
							...(popped.displayContext ? { displayContext: popped.displayContext } : {}),
						}
					: null;
			}
			case "session.queuedSend": {
				const target = typeof p.id === "string" ? p.id : p.text;
				if (typeof target !== "string" || !target) throw new Error("session.queuedSend: id or text required");
				const sent = await this.#ctx.session.sendQueuedMessage(
					p.group === "followUp" ? "followUp" : "steering",
					target,
				);
				if (!sent) throw new Error("Queued message not found");
				return { sent: true };
			}
			case "session.queuedReorder": {
				const from = typeof p.fromId === "string" ? p.fromId : p.from;
				const to = typeof p.toId === "string" ? p.toId : p.to;
				if (typeof from !== "string" || typeof to !== "string" || !from || !to) {
					throw new Error("session.queuedReorder: from and to required");
				}
				return {
					moved: this.#ctx.session.reorderQueuedMessage(
						p.group === "followUp" ? "followUp" : "steering",
						from,
						to,
					),
				};
			}
			// Host extension distribution, read-only. A hybrid-mode peer mounts the
			// host's slot components from its own registry, which needs the same
			// answers the daemon RPC serves (`extensions.list` carries the compiled
			// components the peer imports; `extensions.slots` is the declaration-only
			// snapshot). Both forward to the host's extension service — the peer
			// never gets a second implementation to disagree with.
			//
			// Security boundary: dispatch is only reached from #handleRpcRequest
			// for a peer admitted by hello (present in #peers, i.e. holding the
			// room key the relay sealed the session with); a frame from anyone
			// else is dropped before it gets here. These two methods are reads,
			// so a read-only (no write token) peer may call them like board.list,
			// but no mutating extensions.* method (setEnabled, remove, …) is
			// forwarded — those stay daemon-RPC-only and fall through to the
			// unknown-method error below.
			//
			// `extensions.list` answers through the peer-safe projection
			// (peerSafeExtensionsList): the peer receives the compiled artifact
			// surfaces it mounts plus display metadata, never the daemon control
			// plane (shell config, stored configValues, absolute paths) that the
			// full payload carries. The daemon's own RPC keeps the full shape.
			case "extensions.list": {
				if (!this.#ctx.workspace?.listExtensions) {
					throw new Error("extensions.list: workspace mode required");
				}
				const listExtensions = this.#ctx.workspace.listExtensions;
				let projected = peerSafeExtensionsList(await listExtensions(p));
				// Inline module bodies for the full composition exceed the relay
				// frame cap. URL delivery publishes each module and answers with
				// locations; the peer then reads bodies through extensions.artifact.
				if (p.delivery !== "url" && collabJsonBytes(projected) > COLLAB_RPC_RESULT_BYTES) {
					projected = peerSafeExtensionsList(await listExtensions({ ...p, delivery: "url" }));
				}
				return projected;
			}
			case "extensions.artifact": {
				if (!this.#ctx.workspace?.readExtensionArtifact) {
					throw new Error("extensions.artifact: workspace mode required");
				}
				const key = typeof p.key === "string" ? p.key : "";
				if (!ARTIFACT_KEY.test(key)) throw new Error("extensions.artifact: key required");
				const body = await this.#ctx.workspace.readExtensionArtifact(key);
				const bytes = Buffer.from(body, "utf8");
				const rawLimit = typeof p.limit === "number" && Number.isFinite(p.limit) ? p.limit : ARTIFACT_PAGE_BYTES;
				const limit = Math.max(1, Math.min(Math.floor(rawLimit), ARTIFACT_PAGE_BYTES));
				const rawOffset = typeof p.offset === "number" && Number.isFinite(p.offset) ? Math.floor(p.offset) : 0;
				const offset = Math.max(0, Math.min(rawOffset, bytes.length));
				const slice = bytes.subarray(offset, Math.min(bytes.length, offset + limit));
				return {
					key,
					offset,
					nextOffset: offset + slice.length,
					size: bytes.length,
					done: offset + slice.length >= bytes.length,
					body: Buffer.from(slice).toString("base64"),
				};
			}
			case "extensions.slots": {
				if (!this.#ctx.workspace?.extensionSlots) {
					throw new Error("extensions.slots: workspace mode required");
				}
				return this.#ctx.workspace.extensionSlots();
			}
			default: {
				if (CollabHost.#RPC_FORWARDED_READ[method] || CollabHost.#RPC_FORWARDED_WRITE[method]) {
					if (!this.#ctx.workspace?.invokeRpc) {
						throw new Error(`${method}: workspace mode required`);
					}
					return await this.#ctx.workspace.invokeRpc(method, p, fromPeer);
				}
				throw new Error(`unknown rpc method "${method}"`);
			}
		}
	}

	/**
	 * Structured workspace tree for the peer file pane, backed by `FileService.tree`
	 * (sandboxed, `.gitignore`-aware, `@musepi/pi-natives`, capped).
	 */
	async #workspaceTree(
		cwd: string | undefined,
		options: { maxDepth?: number; perDirLimit?: number } = {},
	): Promise<{ rootPath: string; truncated: boolean; entries: WorkspaceEntry[] }> {
		const sessionCwd = path.resolve(this.#ctx.sessionManager.getCwd());
		let safeCwd = sessionCwd;
		if (cwd && cwd.length > 0) {
			const resolved = path.isAbsolute(cwd) ? path.resolve(cwd) : resolveInCwd(sessionCwd, cwd);
			if (!resolved || (resolved !== sessionCwd && !resolved.startsWith(sessionCwd + path.sep))) {
				throw new Error("workspace.tree: path escapes workspace");
			}
			safeCwd = resolved;
		}
		const treeParams = {
			cwd: safeCwd,
			maxDepth: Math.max(1, options.maxDepth ?? 2),
			perDirLimit: options.perDirLimit ?? 50,
		};
		if (this.#ctx.workspace?.tree) {
			return await this.#ctx.workspace.tree(treeParams);
		}
		const files = new FileService({
			fallbackCwd: () => sessionCwd,
			ensureFileIndex: () => {
				throw new Error("index unavailable");
			},
		});
		const result = await files.tree(treeParams);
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
	}

	#scheduleStateBroadcast(): void {
		if (this.#stopped || this.#stateDebounce) return;
		this.#stateDebounce = setTimeout(() => {
			this.#stateDebounce = null;
			const state = this.#buildState();
			const json = JSON.stringify(state);
			if (json === this.#lastStateJson) return;
			this.#lastStateJson = json;
			this.#broadcast({ t: "state", state });
		}, STATE_DEBOUNCE_MS);
	}

	#updateStatusSegment(): void {
		this.#ctx.statusLine.setCollabStatus({ role: "host", participantCount: this.#peers.size + 1 });
		this.#ctx.statusLine.invalidate();
		this.#ctx.ui.requestRender();
	}
}
