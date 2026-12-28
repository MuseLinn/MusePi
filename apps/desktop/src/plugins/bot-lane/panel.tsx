import type { RpcClient } from "@musepi/client-core";
import { SearchField, t, useLocale } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { seedAgentRole } from "@musepi/client-core/src/lib/agent-role";
import { type BotFace, botFace } from "@musepi/client-core/src/lib/bot-face";
import { botFaceSignals, botFaceState } from "@musepi/client-core/src/lib/bot-face-state";
import { applyBotPackage, freeBotId, parseBotPackage } from "@musepi/client-core/src/lib/bot-identity";
import { isPhotoAvatar, useBotPhotos } from "@musepi/client-core/src/lib/bot-photo";
import { onDaemonEvents } from "@musepi/client-core/src/lib/daemon-events-hub";
import { useConfirm, usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import { setActiveSidebarSessionDrag, writeSidebarSessionDragData } from "@musepi/client-core/src/lib/session-tabs";
import { BotEngineBadge, engineBadgeId } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { BotIdentity } from "@musepi/pi-coding-agent/bots/store";
import {
	type CSSProperties,
	type DragEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { copyToClipboard, openMiniChat, pickFile, saveText } from "../../lib/electron";
import { type BotWaitingFor, botRowSubtitle, botStatusKind, botWaitingParts } from "./status";

function botAcpRuntimeIndicator(engine: string | undefined | null, working: boolean): ReactNode {
	const id = engineBadgeId(engine);
	if (!id) return null;
	const base = (id.split("/")[0] ?? id).split("@")[0] ?? id;
	const tag =
		base === "codex"
			? t("agents.workbenchEngineKindCodex")
			: base === "claude"
				? t("agents.workbenchEngineKindClaude")
				: t("agents.workbenchEngineKindAcp");
	return (
		<span
			className="gui-bot-acp-pill"
			data-bot-acp-indicator={id}
			data-working={working ? "true" : "false"}
			title={`${tag} · ${id}`}
		>
			<span className="gui-bot-acp-pill-dot" aria-hidden="true" />
			<span>{tag}</span>
		</span>
	);
}

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
	/** Open non-local hosts from NodeConnectionPool for multi-host bot aggregation. */
	multiHost?: {
		readonly localHostId?: string;
		readonly localHostLabel?: string;
		readonly hosts: ReadonlyArray<{
			readonly id: string;
			readonly label: string;
			readonly kind: string;
			readonly rpc: RpcClient;
		}>;
		readonly migrationTargets?: ReadonlyArray<{
			readonly id: string;
			readonly label: string;
			readonly kind: string;
		}>;
		readonly onOpenRemoteSession: (hostId: string, sessionId: string) => void;
		readonly onMigrateBot?: (params: {
			readonly botId: string;
			readonly botName: string;
			readonly sourceHostId: string;
			readonly targetHostId: string;
			readonly targetHostLabel: string;
		}) => Promise<{
			readonly migratedSkills: number;
			readonly pausedSourceChannels: readonly string[];
			readonly warnings: readonly string[];
		}>;
	};
	/** The host's open session id (sidebar.panel contributions receive it).
	 *  The tile/row current mark follows this, not a local landing guess. */
	sessionId?: string | null;
	onOpenSession?: (arg: string) => void;
	onCloseSession?: (arg: string) => void;
	/** Host fold state: true renders the capsule (faces column) form. */
	collapsed?: boolean;
	/** Expand the folded slot back to the full panel (the capsule card's
	 *  "show full list" action). Absent in previews/tests: the action hides. */
	onExpandPanel?: () => void;
}

import { withViewTransition } from "@musepi/client-core/src/lib/view-transition";
import { HeightMorph, type MenuPoint, useFloatingMenu } from "@musepi/client-ui-primitives";
import { CreateRoomDialog } from "./create-room";
import { type DuplicateBotConfirmInput, DuplicateBotDialog, duplicateCopy } from "./DuplicateBotDialog";
import { hideBot, pinBot, setBotPinOrder, setMainBot } from "./flags";
import { ReplaceMainDialog } from "./replace-main";
import { hideRoom, pinRoom } from "./room-flags";
import { RoomSettingsPane } from "./room-settings";
import { BotSettingsDialog } from "./settings";

/**
 * `sidebar.panel.bot` slot entry — the bot lane's second-tier panel.
 *
 * Layout follows `gui-side-panel.css` like the task center and capability
 * panels: one full-width primary action, one compact action row, flat rows
 * with a single accent for the current bot, and a one-line empty hint. No
 * destination heading (the content header owns it) and no icons: the panel
 * reads as a list of identities, not as a second toolbar.
 *
 * Data is the daemon's bot RPCs only. The identity type is the store's own
 * `BotIdentity`, imported as a TYPE — `bots/store` pulls in `node:fs`, so a
 * value import would be bundled into this artifact; `import type` is erased by
 * the compiler. Reusing it (rather than restating the fields) is what keeps a
 * whole-identity write honest when the store grows a field.
 *
 * `bot.list` is polled as a fallback, and refreshed immediately on the
 * `bots.changed` broadcast so a model-side or other-window write is visible
 * without waiting for the next tick.
 *
 * Both writes are separate exported functions because each carries a rule the
 * panel must not re-derive: `startBotChat` sends `botId` alone (the daemon
 * refuses `cwd` beside it), and `renameBot` reads `bot.get` first because
 * `bot.upsert` REPLACES the whole identity — sending only `{id, name}` would
 * silently clear the bot's preset, model and workspace.
 */

/** No push channel: the same cadence other list panels use for a fallback poll. */
const BOT_LIST_POLL_MS = 15_000;

/**
 * A bot's face keeps one transition name for its whole life, so a move between
 * the tile row and the list morphs instead of cross-fading.
 *
 * It cannot be attached only around the gesture: `withViewTransition` snapshots
 * the OLD state after the name is set, and a face looked up at that moment is
 * the one about to be unmounted — the new position has no element yet, so the
 * browser had nothing to pair and the gesture read as a fade. Naming every face
 * gives both snapshots a name to match. Tiles and rows are mutually exclusive,
 * so a bot has exactly one face on screen and the name never collides.
 */
function faceTransitionName(id: string): CSSProperties {
	return { viewTransitionName: `bot-face-${id}` } as CSSProperties;
}

/** The face box's style: the view-transition name when the tile is live,
 *  and the identity's tint as a CSS variable the ring reads. */
function faceBoxStyle(bot: Pick<BotRow, "id" | "color">, opts?: { transition?: boolean }): CSSProperties {
	return {
		...(opts?.transition === true ? faceTransitionName(bot.id) : {}),
		...(bot.color ? ({ "--bot-tint": bot.color } as CSSProperties) : {}),
	};
}

/** One custom section as `bot.sections` sends it: a named group of bots. */
export interface BotSectionRow {
	id: string;
	name: string;
	botIds: string[];
}

/** localStorage key for the folded state of custom sections in the bot list. */
export const BOT_SECTIONS_COLLAPSED_KEY = "musepi-gui-bot-sections-collapsed";

/**
 * Section ids folded shut in the bot list. This is view state, like which
 * rows the search keeps — it says nothing about who belongs where — so it
 * lives beside the panel instead of in the daemon's section document. The
 * card remembers it across reloads; a storage that refuses writes only costs
 * the folded state after a restart.
 */
export function readCollapsedSections(
	store: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): Set<string> {
	if (!store) return new Set();
	try {
		const raw = store.getItem(BOT_SECTIONS_COLLAPSED_KEY);
		if (!raw) return new Set();
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return new Set();
		return new Set(parsed.filter((id): id is string => typeof id === "string" && id.length > 0));
	} catch {
		return new Set();
	}
}

export function writeCollapsedSections(
	ids: Iterable<string>,
	store: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): void {
	if (!store) return;
	try {
		store.setItem(BOT_SECTIONS_COLLAPSED_KEY, JSON.stringify([...ids]));
	} catch {
		// Quota / private-mode refusal keeps the in-memory fold working.
	}
}

/** One row as the daemon sends it: the identity plus what it last did. */
export interface BotRow extends BotIdentity {
	/** The bot's last reply, or null when it has never spoken and is idle.
	 *
	 *  `phase` is the daemon's own presence phase (`session-presence.ts`) —
	 *  the same vocabulary `session.list` serves. The row's face draws it, so
	 *  "calling a tool" and "waiting for your approval" must not collapse into
	 *  one boolean here: that is the only place the distinction would be lost.
	 *  Absent on rows from a daemon that predates the field. */
	activity?: {
		text: string;
		working: boolean;
		phase?: string;
		tool?: string | null;
		updatedAt: number;
		/** Running outgoing delegations the bot waits on to hand back. */
		waitingFor?: BotWaitingFor[];
	} | null;
	/** One line of what it is for, from its identity note. The second line of
	 *  a row that has nothing to report: a bot that has never spoken should say
	 *  what it does, not that it has said nothing. */
	purpose?: string;
	/** Stage 3 multi-host aggregation metadata (absent for local bots). */
	livesOnHostId?: string;
	livesOnHostLabel?: string;
	livesOnRpc?: RpcClient;
}

/** Identity + host match so optimistic updates on a remote bot never collide
 *  with a local bot that shares the same id (e.g. `main`). */
function sameBotRow(a: BotRow, b: BotRow): boolean {
	return a.id === b.id && (a.livesOnHostId ?? null) === (b.livesOnHostId ?? null);
}

/**
 * Which face a bot draws.
 *
 * The identity's `avatar` names a face (`preset` or `preset:seed`); the id is
 * the seed when it names none, which keeps every bot written before faces were
 * selectable exactly as it looked. {@link botFace} owns the grammar so the lane,
 * the room island and the settings preview cannot read it three ways.
 */
export function faceOf(bot: { id: string; avatar?: string; mascotFaceColor?: unknown; material?: unknown }): BotFace {
	return botFace(bot, FACE_IDS);
}

/** The face ids this build can draw — the presets the avatar engine ships. */
const FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/**
 * A row's face, from the phase the daemon reported.
 *
 * The daemon's presence is projected once (`botFaceSignals`) and both
 * renderers read that one shape: the orb takes `orbStateFromSignals`, Aora
 * takes the signals themselves. Two hand-written vocabularies used to drift
 * here — the orb's copy called every tool "searching" while Aora saw the real
 * one — so the projection lives in client-core as the only place a phase is
 * interpreted. Re-exported here because pinned-identity surfaces and tests
 * still import from this panel module.
 */
export { botFaceSignals, botFaceState };

/** Where a client records the last time it looked at an owner's timeline. The
 *  two namespaces are separate because a bot and a room can share an id in
 *  principle, and one marking the other read would hide a real reply. */
const BOT_SEEN_PREFIX = "musepi-bot-seen:";
const ROOM_SEEN_PREFIX = "musepi-room-seen:";

/** A storage that can answer one key; `localStorage` in the app, a map in a
 *  test. Read-only here: marking is a separate call. */
export interface SeenStore {
	getItem(key: string): string | null;
}

/** When this client last opened that owner's timeline, or 0 when it never has. */
export function seenAt(
	ownerId: string,
	store: SeenStore | null = typeof localStorage === "undefined" ? null : localStorage,
	prefix: string = BOT_SEEN_PREFIX,
): number {
	const raw = store?.getItem(`${prefix}${ownerId}`);
	const value = Number(raw);
	return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Whether a bot has said something this client has not looked at.
 *
 * Unread is a fact about the READER, not about the bot, so it lives on the
 * client: the same bot can be read on the phone and still be new on the desktop,
 * and that is correct rather than a disagreement. The bot's identity stays what
 * the person wrote — a read marker has no business in `bot.json`.
 */
export function hasUnread(
	owner: Pick<BotRow, "id" | "activity">,
	store?: SeenStore | null,
	prefix: string = BOT_SEEN_PREFIX,
): boolean {
	// A turn in progress is not a reply to read: the row already says "working",
	// and a dot beside it would claim there is an answer that does not exist yet.
	if (owner.activity?.working === true) return false;
	const at = owner.activity?.updatedAt;
	if (typeof at !== "number" || at <= 0) return false;
	return at > seenAt(owner.id, store, prefix);
}

/**
 * The same rule for a room's shared timeline.
 *
 * A member answering is the room's "working": the row already says who is
 * speaking, so the room carries no dot until the last member settles.
 */
export function hasUnreadRoom(
	room: Pick<GroupRow, "id" | "activity"> & { busyBotId?: string | null },
	store?: SeenStore | null,
): boolean {
	if (room.busyBotId) return false;
	return hasUnread(room, store, ROOM_SEEN_PREFIX);
}

/** Forget the read mark: the bot reads unread again until opened. Local only —
 *  the seen store is this client's, so no RPC and no other client sees it. */
function markUnreadSeen(
	ownerId: string,
	store: Pick<Storage, "removeItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
	prefix: string = BOT_SEEN_PREFIX,
): void {
	try {
		store?.removeItem(`${prefix}${ownerId}`);
	} catch {
		// Same trade as markSeen: a blocked store just keeps the old mark.
	}
}

/** Record that this client has now read the bot. Not exported: the only callers
 *  are this panel's own open paths, and knip reads an unused `export` as a
 *  symbol promised to somebody who never imports it. */
function markSeen(
	ownerId: string,
	store: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
	prefix: string = BOT_SEEN_PREFIX,
): void {
	try {
		store?.setItem(`${prefix}${ownerId}`, String(Date.now()));
	} catch {
		// A full or blocked store is not worth failing an open over: the dot
		// simply stays until the next successful write.
	}
}

/**
 * The delete confirm's consequence lines, built from what deleting THIS bot
 * actually removes (the daemon's whole-footprint teardown): identity, every
 * owned conversation, memory and routines, the avatar asset when it has a
 * photo face, and its workspace — kept files named when the folder is the
 * person's own explicit path, removed when it is the daemon-assigned one.
 * A private bot's conversations are deleted too: privacy here is a
 * reachability flag, not a retention promise, so nothing is archived.
 * `sessionCount` is the exact owned-session count when the caller read it;
 * null (or 0) lists the surface by name rather than inventing a number.
 */
export function deleteConsequenceLines(
	bot: Pick<BotRow, "workspace" | "private">,
	sessionCount: number | null,
	hasPhoto: boolean,
): string[] {
	const lines = [
		t("agents.botsDeleteConsequenceIdentity"),
		sessionCount !== null && sessionCount > 0
			? t("agents.botsDeleteConsequenceSessionsCount", { count: String(sessionCount) })
			: t("agents.botsDeleteConsequenceSessions"),
	];
	if (bot.private === true) lines.push(t("agents.botsDeleteConsequencePrivate"));
	lines.push(t("agents.botsDeleteConsequenceMemoryRoutines"));
	if (hasPhoto) lines.push(t("agents.botsDeleteConsequenceAvatar"));
	const workspace = bot.workspace?.trim();
	lines.push(
		workspace
			? t("agents.botsDeleteConsequenceWorkspaceKept", { path: workspace })
			: t("agents.botsDeleteConsequenceWorkspace"),
	);
	return lines;
}

/** The row's second line: working, else waiting on a handback (+ whom and for
 *  how long), else the last reply, else what the bot is for. `now` is
 *  injectable so the elapsed label is deterministic in tests. */
export function rowSubtitle(bot: Pick<BotRow, "activity" | "purpose">, now: number = Date.now()): string {
	return botRowSubtitle(bot, now);
}

/** The RPC surface this panel needs; structural so a test mounts no client. */
type BotRpc = RpcClient;

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Start (or resume) a bot's one continuous conversation.
 *
 * `botId` alone: the daemon resolves the workspace and preset from the
 * identity and rejects any `cwd`/`additionalDirectories` passed beside it.
 */
export async function startBotChat(rpc: BotRpc, botId: string): Promise<string> {
	const result = await rpc.request<{ sessionId: string }>("session.create", { botId });
	// Seed before the shell switches: the row read lands a tick later, and
	// the first frame must already be the bot lane (see seedAgentRole).
	seedAgentRole(result.sessionId, { id: "bot", ownerId: botId });
	return result.sessionId;
}

/**
 * Rename a bot without dropping the rest of its identity.
 *
 * `bot.upsert` writes exactly the fields it is handed, so the current identity
 * is read first and the new name is applied over it. A partial upsert here
 * would clear `avatar`, `color`, `preset`, `model` and
 * `workspace` with no error — hence the spread of the whole `bot.get` result,
 * never a projection.
 */
export async function renameBot(rpc: BotRpc, botId: string, name: string): Promise<void> {
	const current = await rpc.request<BotIdentity | null>("bot.get", { id: botId });
	if (current === null) throw new Error(`bot.get returned no identity for "${botId}"`);
	await rpc.request("bot.upsert", { ...current, name });
}

/**
 * Create a bot and return the id it was given.
 *
 * The id is derived from the name rather than asked for: a user naming their bot
 * "Marvin" should not have to invent a second identifier. The store's grammar is
 * letters, digits, dot, dash and underscore and may not start with a dot, so the
 * slug is folded to that shape; a collision takes a numeric suffix. A name that
 * slugs to nothing (all emoji, say) falls back to the lane's own prefix.
 */
/** The extra sections an export can carry beside the identity: persona
 *  notes, approved skills (name + full text) and routine definitions.
 *  Gathered daemon-side (`bot.exportPackage`); login state, credentials and
 *  chat history never travel in any of them. */
export interface BotExportSections {
	memories?: { identity?: string; soul?: string; user?: string };
	skills?: Array<{ name: string; description?: string; instructions: string }>;
	routines?: Array<Record<string, unknown>>;
}

/**
 * A bot as one portable file (`musepi.package` v1).
 *
 * The identity round-trips through {@link identityFromImport} exactly as
 * before (`bot` wrapper kept for legacy readers); the sections beside it
 * are read back by `parseBotPackage` on import. `main` is deliberately
 * absent — it is not importable, so carrying it would promise something the
 * import drops. The id never travels: import mints a fresh one.
 */
export function exportPayload(bot: BotRow, sections: BotExportSections = {}): Record<string, unknown> {
	const memories = sections.memories ?? {};
	const personaPresent = memories.identity?.trim() || memories.soul?.trim() || memories.user?.trim();
	return {
		format: "musepi.package",
		version: 1,
		bot: {
			name: bot.name,
			...(bot.title ? { title: bot.title } : {}),
			...(bot.description ? { description: bot.description } : {}),
			...(bot.avatar ? { avatar: bot.avatar } : {}),
			...(bot.color ? { color: bot.color } : {}),
			...(bot.preset ? { preset: bot.preset } : {}),
			...(bot.model ? { model: bot.model } : {}),
			...(bot.workspace ? { workspace: bot.workspace } : {}),
			...(bot.pinned === true ? { pinned: true } : {}),
		},
		...(personaPresent
			? {
					memories: {
						...(memories.identity?.trim() ? { identity: memories.identity } : {}),
						...(memories.soul?.trim() ? { soul: memories.soul } : {}),
						...(memories.user?.trim() ? { user: memories.user } : {}),
					},
				}
			: {}),
		...(sections.skills?.length ? { skills: sections.skills } : {}),
		...(sections.routines?.length ? { routines: sections.routines } : {}),
	};
}

/** The name an export lands under: the bot's own name, slugged. */
export function exportFileName(bot: Pick<BotRow, "id" | "name">): string {
	const slug = bot.name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[.-]+|-+$/g, "")
		.slice(0, 40);
	return `${slug || bot.id}.json`;
}

export async function createBot(rpc: BotRpc, name: string, taken: readonly string[]): Promise<string> {
	const trimmed = name.trim();
	if (!trimmed) throw new Error("A bot needs a name.");
	const id = freeBotId(trimmed, taken);
	await rpc.request("bot.upsert", { id, name: trimmed });
	return id;
}

/**
 * A name a new bot can take without the person typing one.
 *
 * The reference's New bot pre-fills a free name and only asks when the person
 * wants a different one; a dialog that starts empty makes a one-click action
 * into a typing task. "Bot", then "Bot 2", … — derived from the names already
 * present, not the ids, because two bots may slug to the same id while keeping
 * distinct names.
 */
export function suggestBotName(existing: readonly Pick<BotRow, "name">[]): string {
	// The base comes from the locale rather than a literal: it is shown in an
	// editable field, so it is UI copy — and "bot" is a product term, so both
	// locales spell it the same.
	const base = t("agents.botsDefaultName");
	const taken = new Set(existing.map(bot => bot.name.trim().toLowerCase()));
	if (!taken.has(base.toLowerCase())) return base;
	for (let n = 2; ; n += 1) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

export interface DuplicateBotParams {
	name?: string;
	copyMemory?: boolean;
	copyKnowledge?: boolean;
	copyRoutines?: boolean;
	copyChannels?: boolean;
}

/**
 * Copy a bot: same identity and persona, a new id, and opt-in copy scope.
 *
 * The daemon derives the id and refuses to overwrite, so this sends only the
 * source id and optional name/scope flags — a client-side id would be a second
 * place that knows the store's grammar.
 */
export async function duplicateBot(rpc: BotRpc, botId: string, options?: DuplicateBotParams): Promise<BotIdentity> {
	return rpc.request<BotIdentity>("bot.duplicate", {
		id: botId,
		...(options?.name !== undefined ? { name: options.name } : {}),
		...(options?.copyMemory !== undefined ? { copyMemory: options.copyMemory } : {}),
		...(options?.copyKnowledge !== undefined ? { copyKnowledge: options.copyKnowledge } : {}),
		...(options?.copyRoutines !== undefined ? { copyRoutines: options.copyRoutines } : {}),
		...(options?.copyChannels !== undefined ? { copyChannels: options.copyChannels } : {}),
	});
}

/**
 * Delete a bot: its identity and its conversation.
 *
 * The daemon leaves the workspace alone — a bot may point it at a real project —
 * so this is not a "delete the folder" verb and the caller must not describe it
 * as one. It also refuses while the bot is mid-turn, which is the host's rule
 * and surfaces here as a rejection the panel reports.
 */
async function deleteBot(rpc: BotRpc, botId: string): Promise<void> {
	await rpc.request("bot.delete", { id: botId });
}

/** One `session.list` row, narrowed to the ownership facts a delete needs. */
export interface BotSessionRowSlim {
	id: string;
	owner?: { kind?: string; id?: string };
	agentRole?: { id?: string; ownerId?: string };
}

/** Whether a session-list row belongs to `botId`'s own conversations. */
export function botSessionRowBelongs(row: BotSessionRowSlim, botId: string): boolean {
	return (
		(row.agentRole?.id === "bot" && row.agentRole.ownerId === botId) ||
		(row.owner?.kind === "bot" && row.owner.id === botId)
	);
}

/**
 * Every session the host must close when THIS bot is deleted, in close order.
 *
 * The daemon tears down ALL of the bot's sessions (every part), so the host
 * closes every matching row — closing only the first listed row left the
 * shell still showing another part of the deleted bot (its detail pane
 * included) whenever the open chat was not the first row. The identity's
 * `currentSessionId` joins the set even when the pre-delete list read failed
 * or missed the row: the current part is the open chat, the one session that
 * must never be left selected. It closes LAST: the host answers a close of
 * the selected session by activating a neighbour tab, and a sibling part
 * closed earlier is already out of the tab strip, so that activation can
 * never resurrect a session the same delete is removing.
 */
export function sessionIdsClosedOnBotDelete(
	rows: readonly BotSessionRowSlim[],
	target: Pick<BotIdentity, "id" | "currentSessionId">,
): string[] {
	const ids = rows.filter(row => botSessionRowBelongs(row, target.id)).map(row => row.id);
	const current = target.currentSessionId;
	if (current && !ids.includes(current)) ids.push(current);
	return current && ids.includes(current) ? [...ids.filter(id => id !== current), current] : ids;
}

/** Go to Settings → Bot for one bot (the lane menu's 「设置」 verb).
 *
 *  The established settings-section event channel carries it: the shell
 *  opens the settings page on the `bots` section, and the section page
 *  selects the bot from its initialRow key. Existing bot settings never open
 *  the modal dialog anymore — that stays the CREATE form's surface (a draft
 *  has no stored identity to manage), so there is exactly one place an
 *  existing bot is edited: the shared manage pane. */
export function openBotSettingsSection(botId: string): void {
	window.dispatchEvent(new CustomEvent("musepi-gui-open-bot-settings", { detail: botId }));
}

/** The drag payload's own MIME type: a text drag from another app must not be
 *  mistaken for a bot, and `text/plain` carries no bot id anyway. */
const BOT_DRAG_TYPE = "application/x-musepi-bot";
/** Rooms carry their own MIME type for the same reason: a bot id and a room id
 *  share a namespace shape, and one drag must never be routed by a string that
 *  happens to match the other kind's id. */
const GROUP_DRAG_TYPE = "application/x-musepi-group";

/** What a lane drag is carrying. Both kinds use the same tile / list / hidden
 *  zones; the kind decides which identity the zone flips and which row dims. */
type LaneDrag = { kind: "bot" | "group"; id: string };

/** The three zones a bot or a room can be dropped into. `tiles` pins; `list`
 *  unpins; `hidden` puts the entry away from the plain list. */
export type BotDropZone = "tiles" | "list" | "hidden";

/**
 * What dropping a bot into `zone` changes, or `null` when it changes nothing.
 *
 * Pinning is a toggle the zone owns, not a reorder: this panel keeps no saved
 * order of its own (the daemon lists by id), so the only distinction a drag can
 * make is "reach for this one" versus "leave it in the list". The main mark is
 * independent of the pin: the main bot drags like any other bot, and a drop
 * only ever changes the pin — never who the lane opens on.
 */
export function dropPinChange(
	zone: Exclude<BotDropZone, "hidden">,
	bot: Pick<BotRow, "pinned" | "main">,
): boolean | null {
	const pinned = bot.pinned === true;
	if (zone === "tiles") return pinned ? null : true;
	return pinned ? false : null;
}

/**
 * Whether dropping a bot on the hidden zone changes anything. Same
 * eligibility as the menu's Hide verb: the main bot cannot be hidden (it is
 * how the lane opens), and an already-hidden bot is already there. Dragging
 * changes nothing about the active-session filtering — hiding stays a list
 * preference the search still finds, exactly as the menu verb leaves it.
 */
export function dropHiddenChange(bot: Pick<BotRow, "hidden" | "main">): boolean | null {
	if (bot.main === true || bot.hidden === true) return null;
	return true;
}

/**
 * What dropping a room into `zone` changes, or `null` when it changes nothing.
 *
 * Same toggle contract as a bot: the pinned zone owns `pinned = true`, the
 * list owns `pinned = false`, and a drop that would leave the flag unchanged is
 * refused (no highlight, no write). Pinned rooms lead the 群聊 section while
 * unpinned rooms keep the daemon's order — the pin has to be visible.
 */
export function dropRoomPinChange(
	zone: Exclude<BotDropZone, "hidden">,
	room: Pick<GroupRow, "pinned">,
): boolean | null {
	const pinned = room.pinned === true;
	if (zone === "tiles") return pinned ? null : true;
	return pinned ? false : null;
}

/**
 * Whether dropping a room on the hidden zone changes anything. A room has no
 * "main" exception (the lane always has its main bot to open); an already
 * hidden room — findable through search — refuses a second hide so the zone
 * never promises a no-op. Hiding is the same list preference as the menu verb:
 * the conversation, members and the search hit remain.
 */
export function dropRoomHiddenChange(room: { hidden?: boolean }): boolean | null {
	if (room.hidden === true) return null;
	return true;
}

/** 一个群聊房间，按 `group.list` 的形状。 */
interface GroupRow {
	id: string;
	name: string;
	memberIds: string[];
	adminIds?: string[];
	members: Array<{ id: string; name: string; avatar?: string; color?: string }>;
	responder:
		| { kind: "member"; botId: string }
		| { kind: "everyone" }
		| { kind: "mentions" }
		| { kind: "auto"; fallbackBotId?: string };
	bulletin?: string;
	pinned?: boolean;
	/** Put away from the list; still returned by `group.list` so the search
	 *  finds it. */
	hidden?: boolean;
	/** Two-bot direct chat: same entity, different heading in the lane. */
	dm?: boolean;
	sessionId: string | null;
	activity?: { text: string; working: boolean; updatedAt: number } | null;
	/** The member talking right now, so the row can say who it is. */
	busyBotId?: string | null;
}

/** Create a room over the given bots and open it. */
async function createGroupBot(
	rcp: BotRpc,
	name: string,
	memberIds: readonly string[],
	taken: readonly string[],
): Promise<string> {
	const trimmed = name.trim();
	if (!trimmed) throw new Error("A group needs a name.");
	if (memberIds.length === 0) throw new Error("A group needs at least one bot.");
	const base =
		trimmed
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, "-")
			.replace(/^[.-]+|-+$/g, "")
			.slice(0, 40) || "group";
	let id = base;
	for (let suffix = 2; taken.includes(id); suffix += 1) id = `${base}-${suffix}`;
	// The first member founds the room as its admin (creating from the lane
	// has no bot-side creator to name, so the pick order is the record).
	await rcp.request("group.upsert", {
		id,
		name: trimmed,
		memberIds: [...memberIds],
		adminIds: memberIds[0] ? [memberIds[0]] : [],
	});
	return id;
}

/** A room's one shared conversation. Idempotent, like a bot's. */
async function startGroupChat(rcp: BotRpc, groupId: string): Promise<string> {
	const result = await rcp.request<{ sessionId: string }>("session.create", { groupId });
	// Same seed as startBotChat: a room's timeline is its own lane.
	seedAgentRole(result.sessionId, { id: "group", ownerId: groupId });
	return result.sessionId;
}

/**
 * Working bots first, then the main bot, then pinned ones, each run keeping the
 * daemon's order.
 *
 * A stable partition chain, not a sort: the host already orders by recency and
 * re-sorting would move a bot the user just touched. "Working" outranks "main"
 * because it is a fact about NOW — a bot mid-turn is why the person opened this
 * panel — while being the main bot is a stable fact about which one they reach
 * for first. Pinned comes last of the three because a pin is a bookmark, not an
 * office.
 */
export function pinFirst(bots: readonly BotRow[]): BotRow[] {
	const working: BotRow[] = [];
	const main: BotRow[] = [];
	const pinned: BotRow[] = [];
	const rest: BotRow[] = [];
	for (const bot of bots) {
		if (bot.activity?.working === true) working.push(bot);
		else if (bot.main === true) main.push(bot);
		else if (bot.pinned === true) pinned.push(bot);
		else rest.push(bot);
	}
	// Manual order inside the pinned zone (#W360 item 4): explicit pinOrder
	// wins; rows pinned before the field existed (undefined) keep their
	// incoming relative order after the ordered ones (stable sort).
	pinned.sort((a, b) => (a.pinOrder ?? Number.MAX_SAFE_INTEGER) - (b.pinOrder ?? Number.MAX_SAFE_INTEGER));
	return [...working, ...main, ...pinned, ...rest];
}

/**
 * The bots that get a tile: every pinned one.
 *
 * The main mark is independent of the pin — an unpinned main bot sits in the
 * list like any other row (still the lane's default entry, badged there).
 * When the main bot IS pinned it leads the tile row via pinFirst's ordering
 * and appears once, as the main tile, not twice.
 */
export function tiledBots(ordered: readonly BotRow[]): BotRow[] {
	return ordered.filter(bot => bot.pinned === true);
}

interface FlipBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

/**
 * FLIP lane for the tile grid and the rows it feeds.
 *
 * A pin gesture changes the grid's column count (`--tile-cols` follows the
 * armed ghost) and drops/inserts rows, so every surviving tile/row would
 * teleport to its new cell. Instead: after each commit, compare every
 * `[data-bot-id]` element's layout box against the previous commit's,
 * invert the delta as a transform, then play it back to rest on the
 * shared spring beat (`.gui-bot-tile--flip`). The ghost itself has no
 * `data-bot-id` and simply appears; the source card keeps its evicted
 * styling. Uniform shifts (scroll/resize re-renders move every box by
 * the same delta) are not layout changes and are skipped.
 */
function useTileFlip(rootRef: RefObject<HTMLElement | null>): void {
	const prevRef = useRef(new Map<string, FlipBox>());
	const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
	useLayoutEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const els = [...root.querySelectorAll<HTMLElement>("[data-bot-id]")];
		// Clear any in-flight flip first so the measurements below are the
		// layout truth, not a mid-animation visual position.
		for (const timer of timersRef.current) clearTimeout(timer);
		timersRef.current.clear();
		for (const el of els) {
			el.style.transition = "none";
			el.style.transform = "";
			el.classList.remove("gui-bot-tile--flip");
		}
		if (els.length === 0) {
			prevRef.current = new Map();
			return;
		}
		const next = new Map<string, FlipBox>();
		for (const el of els) {
			const r = el.getBoundingClientRect();
			next.set(el.dataset.botId ?? "", { x: r.left, y: r.top, w: r.width, h: r.height });
		}
		const prev = prevRef.current;
		prevRef.current = next;
		if (document.documentElement.classList.contains("gui-motion-off")) return;
		if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
		const moved: HTMLElement[] = [];
		const allDeltas: Array<{ dx: number; dy: number }> = [];
		for (const el of els) {
			const before = prev.get(el.dataset.botId ?? "");
			const now = next.get(el.dataset.botId ?? "");
			if (!before || !now) continue;
			const dx = before.x - now.x;
			const dy = before.y - now.y;
			allDeltas.push({ dx, dy });
			const sx = now.w > 0 ? before.w / now.w : 1;
			const sy = now.h > 0 ? before.h / now.h : 1;
			if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) continue;
			moved.push(el);
			el.style.transformOrigin = "0 0";
			el.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
		}
		// A uniform shift of EVERY box is scroll/resize, not a reorder —
		// animating it would rubber-band the whole lane against the pointer.
		// A real reorder always leaves some boxes standing still.
		if (
			moved.length > 0 &&
			allDeltas.length > 0 &&
			allDeltas.every(d => Math.abs(d.dx - allDeltas[0]!.dx) < 1 && Math.abs(d.dy - allDeltas[0]!.dy) < 1)
		) {
			for (const el of moved) el.style.transform = "";
			return;
		}
		if (moved.length === 0) return;
		// Commit the inverted state, then play: transition on, transform to rest.
		void root.offsetWidth;
		for (const el of moved) {
			el.style.transition = "";
			el.classList.add("gui-bot-tile--flip");
		}
		requestAnimationFrame(() => {
			for (const el of moved) el.style.transform = "";
			const timer = setTimeout(() => {
				timersRef.current.delete(timer);
				for (const el of moved) {
					el.classList.remove("gui-bot-tile--flip");
					el.style.transformOrigin = "";
				}
			}, 300);
			timersRef.current.add(timer);
		});
	});
}

export default function BotLanePanel({
	rpc,
	multiHost,
	sessionId,
	onOpenSession,
	onCloseSession,
	collapsed,
	onExpandPanel,
}: SlotProps): ReactNode {
	const [bots, setBots] = useState<BotRow[] | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [reloadToken, setReloadToken] = useState(0);
	/** Monotonic request ticket for the list poll: a reply issued before a
	 *  local delete/refresh can never re-add the removed bot. */
	const listTicketRef = useRef(0);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	/** Capsule hover card: the folded pill morphs into the full bot list
	 *  while hovered (the reference bot capsule), with the same 140ms grace
	 *  the sidebar quick menus use so pill→card travel does not flicker. */
	const [capsuleCardOpen, setCapsuleCardOpen] = useState(false);
	const [capsuleQuery, setCapsuleQuery] = useState("");
	const [capsuleCardPos, setCapsuleCardPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
	const capsulePillRef = useRef<HTMLButtonElement | null>(null);
	const capsuleTimer = useRef<number | null>(null);
	const openCapsuleCard = (): void => {
		if (capsuleTimer.current !== null) window.clearTimeout(capsuleTimer.current);
		capsuleTimer.current = null;
		const rect = capsulePillRef.current?.getBoundingClientRect();
		if (rect) setCapsuleCardPos({ left: rect.right + 8, top: rect.top });
		setCapsuleCardOpen(true);
	};
	const closeCapsuleSoon = (): void => {
		if (capsuleTimer.current !== null) window.clearTimeout(capsuleTimer.current);
		capsuleTimer.current = window.setTimeout(() => setCapsuleCardOpen(false), 140);
	};
	/** Two-phase enter for the capsule card (see its CSS): flip data-enter on
	 *  the next frame after mount so the transition actually runs. */
	const [capsuleCardEntered, setCapsuleCardEntered] = useState(false);
	useEffect(() => {
		if (!capsuleCardOpen) {
			setCapsuleCardEntered(false);
			return;
		}
		const raf = requestAnimationFrame(() => setCapsuleCardEntered(true));
		return () => cancelAnimationFrame(raf);
	}, [capsuleCardOpen]);
	const [busy, setBusy] = useState(false);
	/** The identity whose conversation was just created, while no host navigation
	 *  exists to open it. A flag keyed by id, not a timestamp — and it names the
	 *  KIND, because a room's sentence is not a bot's: "the conversation is
	 *  ready" under a room the person just built out of three members says
	 *  nothing about what they made. */
	const [startedId, setStartedId] = useState<{ kind: "bot" | "group"; id: string } | null>(null);
	const [query, setQuery] = useState("");
	/** The bot or room currently being dragged, so the source row can dim and
	 *  the drop zones can highlight only while a drag is real. */
	const [dragging, setDragging] = useState<LaneDrag | null>(null);
	/**
	 * The bot pin the daemon has not answered yet, kept after `dragend` clears
	 * `dragging`. The ghost tile (or the armed unpin hint) reads from this, so
	 * the tile row keeps the column the drop will take until the pin actually
	 * commits: clearing it at drop collapsed `--tile-cols` and re-centred the
	 * existing tiles for the length of the RPC, then the committed tile jumped
	 * them back — the row visibly re-centred twice for one gesture. Cleared by
	 * `setPinned` when the write settles, success or failure. Rooms need no
	 * pending preview: their pin shows as the row moving to lead 群聊, and the
	 * ghost tile in the pinned zone is a drag-time preview, not a resident tile. */
	const [pendingPin, setPendingPin] = useState<{ id: string; pinned: boolean } | null>(null);
	/** Which zone the pointer is over, or null. A zone only lights up for a drop
	 *  that would change something — see {@link dropPinChange}. */
	const [dropZone, setDropZone] = useState<BotDropZone | null>(null);
	/** Section header currently armed (`null` = ungrouped) during a bot drag. */
	const [sectionDropKey, setSectionDropKey] = useState<string | null | undefined>(undefined);
	/**
	 * The same identity as a ref, because `dragover` reads it.
	 *
	 * A drop target is the element under the pointer, so the browser only asks
	 * THIS zone whether it accepts the payload if the drag reached it: a zone
	 * that answers "no" never calls `preventDefault()`, gets no `drop`, and the
	 * gesture ends where it started. Reading `dragging` from state made that
	 * answer depend on whether React had committed `dragstart` yet — and a
	 * `dragstart` and the next `dragover` can land in one task, where the state
	 * is still `null`. The ref is written at the source, so the answer is the
	 * same on the first move and on the tenth.
	 */
	const draggingRef = useRef<LaneDrag | null>(null);
	/** Lane root for the tile/row FLIP lane (see {@link useTileFlip}). */
	const flipRootRef = useRef<HTMLElement | null>(null);
	useTileFlip(flipRootRef);
	/** The last element entered inside the painted zone. `dragleave` fires on
	 *  every crossing, so a zone that cleared itself on each one flickered. */
	const zoneDepthRef = useRef(0);
	/** Pinned-tile hover preview: the tile a settled hover (350ms) has chosen
	 *  and the tile element it anchors to, or null. The timer lives in a ref
	 *  so leaving or starting a drag can cancel a pending card before it ever
	 *  paints. The card itself renders through the floating-menu portal (see
	 *  `previewApi` below): an in-tile absolute card was clipped by the tiles
	 *  grid's own scroll box (`overflow-y: auto` + max-height), showing only
	 *  a sliver under the tile row instead of floating over the list. */
	const [hoverPreview, setHoverPreview] = useState<{ botId: string; anchor: HTMLElement } | null>(null);
	const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const clearHoverPreview = useCallback((): void => {
		if (hoverTimerRef.current !== undefined) {
			clearTimeout(hoverTimerRef.current);
			hoverTimerRef.current = undefined;
		}
		setHoverPreview(null);
	}, []);
	useEffect(() => clearHoverPreview, [clearHoverPreview]);
	/** The open action menu, one at a time for the whole lane: a row's "…" anchors
	 *  it, a right-click supplies a point. */
	const [menu, setMenu] = useState<
		| { bot: BotRow; anchor?: HTMLElement; point?: MenuPoint }
		| { group: GroupRow; anchor?: HTMLElement; point?: MenuPoint }
		| { section: BotSectionRow; anchor?: HTMLElement; point?: MenuPoint }
		/** The head's "+": every way to get a bot, in one place. */
		| { create: true; anchor?: HTMLElement; point?: MenuPoint }
		| null
	>(null);
	/** Custom sections (named bot groups), read on the same poll as the bots. */
	const [sections, setSections] = useState<BotSectionRow[]>([]);
	/** Custom sections folded shut in the list, remembered in localStorage. */
	const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => readCollapsedSections());
	/** The bot whose settings dialog is open; null when closed. */
	const [settingsFor, setSettingsFor] = useState<BotRow | null>(null);
	/** The rooms this lane shows, read on the same poll as the bots. */
	const [groups, setGroups] = useState<GroupRow[]>([]);
	/** The new-room picker; open while the person is choosing members. */
	const [creatingGroup, setCreatingGroup] = useState(false);
	/** The replace-main-bot picker dialog (one entry in the main bot's menu). */
	const [replacingMain, setReplacingMain] = useState(false);
	/** The bot whose duplicate confirmation dialog is open; null when closed. */
	const [duplicatingBot, setDuplicatingBot] = useState<BotRow | null>(null);
	const locale = useLocale();
	/** The room whose settings dialog is open; null when closed. */
	const [roomSettingsFor, setRoomSettingsFor] = useState<GroupRow | null>(null);
	/** Bumped when a bot is marked read, so the dot recomputes without waiting
	 *  for the poll. */
	const [seenTick, setSeenTick] = useState(0);
	const { prompt } = usePrompt();
	const { confirm } = useConfirm();
	// Uploaded photo faces, fetched once per photo-wearing bot (tiles, rows
	// and room stacks share the one cache). Bots are the universe; room
	// members are the same identities under their room ids.
	const photoBotIds = useMemo(() => {
		const ids = new Set<string>();
		for (const bot of bots ?? []) if (isPhotoAvatar(bot.avatar)) ids.add(bot.id);
		for (const group of groups) {
			for (const member of group.members) if (isPhotoAvatar(member.avatar)) ids.add(member.id);
		}
		return [...ids];
	}, [bots, groups]);
	const botPhotos = useBotPhotos(rpc ?? null, photoBotIds);

	// One poll loop owns the list: the first read and every refresh share the
	// same code so a reload cannot answer differently from the interval.
	useEffect(() => {
		if (!rpc) {
			setBots([]);
			setLoadError(null);
			return;
		}
		let alive = true;
		const load = (): void => {
			const ticket = ++listTicketRef.current;
			// Rooms are read on the same cadence: they are part of this lane's
			// list, and a second interval would let the two halves disagree.
			void rpc
				.request<GroupRow[]>("group.list", {})
				.then(list => {
					if (alive && ticket === listTicketRef.current) setGroups(Array.isArray(list) ? list : []);
				})
				.catch(() => {
					// An older daemon without the route leaves the lane's bots
					// intact; the group half simply stays empty.
				});
			void rpc
				.request<BotSectionRow[]>("bot.sections", {})
				.then(list => {
					if (alive && ticket === listTicketRef.current) setSections(Array.isArray(list) ? list : []);
				})
				.catch(() => {
					// An older daemon without the route leaves the lane unsectioned.
				});
			const remoteHosts = multiHost?.hosts ?? [];
			const remoteLists = Promise.all(
				remoteHosts.map(host =>
					host.rpc
						.request<BotRow[]>("bot.list", {})
						.then(rows =>
							(Array.isArray(rows) ? rows : []).map(row => ({
								...row,
								livesOnHostId: host.id,
								livesOnHostLabel: host.label,
								livesOnRpc: host.rpc,
							})),
						)
						.catch(() => [] as BotRow[]),
				),
			);
			void Promise.all([rpc.request<BotRow[]>("bot.list", {}), remoteLists])
				.then(([localList, remoteBatches]) => {
					if (!alive || ticket !== listTicketRef.current) return;
					const merged: BotRow[] = [...(Array.isArray(localList) ? localList : [])];
					for (const batch of remoteBatches) merged.push(...batch);
					setBots(merged);
					setLoadError(null);
				})
				.catch(error => {
					if (!alive || ticket !== listTicketRef.current) return;
					// A failed refresh keeps the rows already shown; only a read
					// that never succeeded has nothing to fall back to.
					setBots(previous => previous ?? null);
					setLoadError(errorText(error));
				});
		};
		load();
		const timer = setInterval(load, BOT_LIST_POLL_MS);
		// `bots.activity` is the daemon's turn/delegation push (working ↔
		// waiting ↔ idle); `bots.changed` stays the identity/flag write.
		const offs: Array<() => void> = [];
		const offLocal = onDaemonEvents(rpc, ["bots.changed", "bots.activity"], load);
		if (offLocal) offs.push(offLocal);
		for (const host of multiHost?.hosts ?? []) {
			const offRemote = onDaemonEvents(host.rpc, ["bots.changed", "bots.activity"], load);
			if (offRemote) offs.push(offRemote);
		}
		return () => {
			alive = false;
			clearInterval(timer);
			for (const off of offs) off();
		};
	}, [rpc, multiHost, reloadToken]);

	// A selection never survives the row it pointed at: a bot deleted in
	// another window must not keep the primary action armed. This only has
	// meaning because the poll above can change the list underneath it.
	useEffect(() => {
		if (selectedId === null || bots === null) return;
		if (!bots.some(bot => bot.id === selectedId)) setSelectedId(null);
	}, [bots, selectedId]);

	// The highlighted bot is the one whose conversation is open, not a default
	// picked on the landing page. A landing has no chat to back a current mark,
	// so marking the main bot there made the tile look selected while the chat
	// column still asked the person to pick a bot. `openedHint` bridges the
	// frame between the click and the bot list's currentSessionId catching up.
	const [openedHint, setOpenedHint] = useState<{ botId: string; sessionId: string } | null>(null);
	const activeBotId = useMemo(() => {
		if (sessionId === undefined) return selectedId; // standalone preview/probe without a host
		if (!sessionId) return null;
		const rows = bots ?? [];
		const match = rows.find(bot => bot.currentSessionId === sessionId || bot.parts?.includes(sessionId));
		if (match) return match.id;
		return openedHint?.sessionId === sessionId ? openedHint.botId : null;
	}, [bots, sessionId, openedHint, selectedId]);
	/** The room whose shared conversation is open, by the same host-session
	 *  match as a bot row — a room row earns the current mark for the same
	 *  reason a bot does, and only when the conversation really is that room. */
	const activeGroupId = useMemo(() => {
		if (!sessionId) return null;
		return (groups ?? []).find(group => group.sessionId === sessionId)?.id ?? null;
	}, [groups, sessionId]);

	/** The rows the search keeps. Matching the activity too, not only the name:
	 *  "which bot was working on the parser" is a question the list should
	 *  answer, and the preview is the only field that carries it.
	 *
	 *  A hidden bot is out of the plain list and still in the search results —
	 *  hiding is a way to shorten the lane, not a way to make a bot unreachable,
	 *  and the reference says exactly that in its switch's hint. */
	const visible = useMemo<BotRow[]>(() => {
		const rows = bots ?? [];
		const needle = query.trim().toLowerCase();
		if (needle === "") return rows.filter(bot => bot.hidden !== true);
		return rows.filter(bot => {
			// The subtitle is searched, not the raw activity: "which bot keeps
			// the release notes" should find one that has never spoken but says
			// so in its identity note.
			const subtitle = rowSubtitle(bot).toLowerCase();
			return bot.name.toLowerCase().includes(needle) || subtitle.includes(needle);
		});
	}, [bots, query]);

	/**
	 * The rooms the lane shows. Same rule as the bots above: a hidden room drops
	 * out of the plain list and stays findable by search.
	 *
	 * Direct rooms were never listed here at all — a two-bot chat belongs to the
	 * pair's own conversation, where it appears as a chip inside the chat.
	 */
	const rooms = useMemo<GroupRow[]>(() => {
		const needle = query.trim().toLowerCase();
		// Pinned first, then the host's order: placing a room is the same act as
		// placing a bot, and a pin that does not move the row would be a lie.
		const kept = groups.filter(group => {
			if (group.dm === true) return false;
			if (needle === "") return group.hidden !== true;
			const activity = group.activity?.text.toLowerCase() ?? "";
			const members = group.members.map(member => member.name.toLowerCase()).join(" ");
			return group.name.toLowerCase().includes(needle) || activity.includes(needle) || members.includes(needle);
		});
		return [...kept.filter(group => group.pinned === true), ...kept.filter(group => group.pinned !== true)];
	}, [groups, query]);

	/** Bots this client has not looked at since their last reply. Computed once
	 *  per list or read-mark change, not per row on every render. */
	const unread = useMemo(() => {
		const ids = new Set<string>();
		for (const bot of bots ?? []) if (hasUnread(bot)) ids.add(bot.id);
		return ids;
		// `seenTick` is the dependency that makes a read dot disappear: the
		// stored timestamp is not React state.
	}, [bots, seenTick]);

	/** The same for rooms: a shared timeline can have lines this client has not
	 *  read, and the row says so the way a bot's does. */
	const unreadRooms = useMemo(() => {
		const ids = new Set<string>();
		for (const room of groups) if (hasUnreadRoom(room)) ids.add(room.id);
		return ids;
	}, [groups, seenTick]);

	/**
	 * Open a bot: selecting it IS the gesture.
	 *
	 * There is no separate "start chat" verb because there is only one
	 * conversation per bot — the reference clients open the bot and the chat is
	 * what you get. `session.create { botId }` is idempotent, so tapping the bot
	 * you are already in returns the same session instead of minting another.
	 */
	const openBot = useCallback(
		async (target: BotRow): Promise<void> => {
			const targetRpc = target.livesOnRpc ?? rpc;
			if (!targetRpc || busy) return;
			setBusy(true);
			setStartedId(null);
			try {
				const sessionId = await startBotChat(targetRpc, target.id);
				// Read only once the conversation is actually open. Marking before
				// the await would clear the dot on a failed open, losing the one
				// fact the dot carried: there is a reply you have not seen.
				markSeen(target.id);
				setSeenTick(tick => tick + 1);
				// Bridge the highlight until the bot roster publishes the new
				// currentSessionId (the host sessionId prop is already this id).
				setOpenedHint({ botId: target.id, sessionId });
				if (target.livesOnHostId && multiHost?.onOpenRemoteSession) {
					multiHost.onOpenRemoteSession(target.livesOnHostId, sessionId);
				} else if (onOpenSession) {
					onOpenSession(sessionId);
				} else {
					setStartedId({ kind: "bot", id: target.id });
				}
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsStartFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, multiHost, busy, onOpenSession],
	);

	/** Mark one bot read without opening it (the menu's self-read verb). The
	 *  seen store is localStorage, so this is a write plus a tick, nothing on
	 *  the wire — every other client keeps its own mark. */
	const markBotRead = useCallback((target: BotRow): void => {
		markSeen(target.id);
		setSeenTick(tick => tick + 1);
	}, []);

	/** Mark one bot unread again: forget this client's read mark. Opening the
	 *  bot clears it through the usual markSeen path, so the pair is symmetric. */
	const markBotUnread = useCallback((target: BotRow): void => {
		markUnreadSeen(target.id);
		setSeenTick(tick => tick + 1);
	}, []);

	const rename = useCallback(
		async (target: BotRow): Promise<void> => {
			const targetRpc = target.livesOnRpc ?? rpc;
			if (!targetRpc || busy) return;
			// Arm the guard BEFORE the dialog: a second click while the prompt is
			// open would otherwise stack a second dialog on the same identity.
			setBusy(true);
			try {
				const name = await prompt({ title: t("settings.rename"), defaultValue: target.name });
				const trimmed = name?.trim();
				if (!trimmed || trimmed === target.name) return;
				await renameBot(targetRpc, target.id, trimmed);
				setBots(
					previous => previous?.map(bot => (sameBotRow(bot, target) ? { ...bot, name: trimmed } : bot)) ?? null,
				);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, prompt],
	);

	/**
	 * Set the pin to an explicit value.
	 *
	 * Its own RPC, not a field on `bot.upsert`: an upsert writes exactly what it
	 * is handed, so routing this through the identity would make every pin a
	 * full replace and every rename a chance to drop the flag.
	 *
	 * Explicit rather than a toggle because a drop already knows which zone it
	 * landed in: flipping there would pin a bot the user dragged out of the
	 * tile row if the row's mark was stale.
	 */
	/** Drop the in-flight preview for one bot, once its write has settled. */
	const clearPendingPin = useCallback((id: string, pinned: boolean): void => {
		setPendingPin(current => (current?.id === id && current.pinned === pinned ? null : current));
	}, []);

	const setPinned = useCallback(
		async (target: BotRow, pinned: boolean): Promise<void> => {
			const targetRpc = target.livesOnRpc ?? rpc;
			// Every early return still settles the preview a drop opened: leaving
			// it set would pin the ghost (or the unpin hint) on screen forever.
			if (!targetRpc || busy) {
				clearPendingPin(target.id, pinned);
				return;
			}
			if ((target.pinned === true) === pinned) {
				clearPendingPin(target.id, pinned);
				return;
			}
			setBusy(true);
			try {
				await pinBot(targetRpc, target.id, pinned);
				// `surfaceOnly`: without it the transition cross-fades the ROOT
				// snapshots and the whole window flashes for one face's move
				// (the shared helper's named-surface contract). `gui-vt-bot-pin`
				// is this gesture's own class: the tile/list zone names in
				// gui-side-panel.css exist only under it, so an unrelated
				// transition elsewhere never captures the zones.
				withViewTransition(
					() => {
						setBots(
							previous => previous?.map(bot => (sameBotRow(bot, target) ? { ...bot, pinned } : bot)) ?? null,
						);
					},
					{ surfaceOnly: true, extraClass: "gui-vt-bot-pin" },
				);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
				clearPendingPin(target.id, pinned);
			}
		},
		[rpc, busy, clearPendingPin],
	);

	const setRoomPinned = useCallback(
		async (target: GroupRow, pinned: boolean): Promise<void> => {
			if (!rpc || busy) return;
			if ((target.pinned === true) === pinned) return;
			setBusy(true);
			try {
				await pinRoom(rpc, target.id, pinned);
				// Surface-only, as in `setPinned`: a room reorder must not cross-fade
				// the whole window around it.
				withViewTransition(
					() => {
						setGroups(previous => previous.map(group => (group.id === target.id ? { ...group, pinned } : group)));
					},
					{ surfaceOnly: true },
				);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.groupsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy],
	);

	/**
	 * Keep this room out of the lane's plain list, or bring it back.
	 *
	 * The room twin of the bot lane's `hide`: a list preference, not a delete —
	 * members, timeline and the room's place in search stay. Like a hidden bot,
	 * a hidden room is not drawn in the plain list, and searching by its name,
	 * activity or member names finds it again. The write is the shared
	 * `hideRoom` read-modify-write, so pinning, responder, bulletin, todos and
	 * the goal all survive the toggle. Returns the settled promise so a drop
	 * handler and the menu can share one write.
	 */
	const setRoomHidden = useCallback(
		async (target: GroupRow, hidden: boolean): Promise<void> => {
			if (!rpc || busy) return;
			if ((target.hidden === true) === hidden) return;
			setBusy(true);
			try {
				await hideRoom(rpc, target.id, hidden);
				setGroups(previous => previous.map(group => (group.id === target.id ? { ...group, hidden } : group)));
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.groupsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy],
	);

	/**
	 * Make this bot the main one, or drop the mark.
	 *
	 * The daemon keeps exactly one main bot, so setting one here also clears the
	 * previous mark — the reload below is what brings that other row back to the
	 * list instead of leaving two tiles claiming to be first.
	 */
	const setMain = useCallback(
		async (target: BotRow, main: boolean): Promise<void> => {
			const targetRpc = target.livesOnRpc ?? rpc;
			if (!targetRpc || busy) return;
			if ((target.main === true) === main) return;
			setBusy(true);
			try {
				await setMainBot(targetRpc, target.id, main);
				// The face moves between the tile row and the list, exactly as a pin
				// does, so it morphs the same way — the mark changing is not the only
				// thing that happens.
				withViewTransition(
					() => {
						setBots(
							previous =>
								previous?.map(bot =>
									sameBotRow(bot, target)
										? // Promoting unhides in the same write: the daemon refuses a
											// hidden main bot, so the two facts always move together.
											{ ...bot, main, hidden: main ? undefined : bot.hidden }
										: (bot.livesOnHostId ?? null) === (target.livesOnHostId ?? null)
											? { ...bot, main: undefined }
											: bot,
								) ?? null,
						);
					},
					// Same surface-only pin morph as `setPinned`: the zones it moves
					// between stretch with the face instead of the window flashing.
					{ surfaceOnly: true, extraClass: "gui-vt-bot-pin" },
				);
				// Another bot's mark was cleared on disk; only a re-read knows which.
				setReloadToken(token => token + 1);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy],
	);

	/**
	 * Keep this bot out of the lane's list, or bring it back.
	 *
	 * Hiding is a lane preference, not a delete: the identity, its conversation
	 * and its workspace stay, and the search still finds it. The row leaves the
	 * list immediately because a hidden bot that lingers until the next poll
	 * reads as a failed gesture.
	 */
	const hide = useCallback(
		async (target: BotRow, hidden: boolean): Promise<void> => {
			const targetRpc = target.livesOnRpc ?? rpc;
			if (!targetRpc || busy) return;
			if ((target.hidden === true) === hidden) return;
			setBusy(true);
			try {
				await hideBot(targetRpc, target.id, hidden);
				setBots(previous => previous?.map(bot => (sameBotRow(bot, target) ? { ...bot, hidden } : bot)) ?? null);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy],
	);

	/**
	 * Replace the whole section arrangement (whole-document save, like
	 * `bot.upsert`): optimistic locally, authoritative from the save answer,
	 * reloaded on failure so the panel never shows a grouping the daemon
	 * refused.
	 */
	const saveSections = useCallback(
		async (next: BotSectionRow[]): Promise<void> => {
			if (!rpc) return;
			setSections(next);
			try {
				const saved = await rpc.request<BotSectionRow[]>("bot.sectionsSave", { sections: next });
				setSections(Array.isArray(saved) ? saved : next);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
				void rpc
					.request<BotSectionRow[]>("bot.sections", {})
					.then(list => setSections(Array.isArray(list) ? list : []))
					.catch(() => {});
			}
		},
		[rpc],
	);

	const createSection = useCallback(async (): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		try {
			const name = await prompt({ title: t("agents.botsNewSection"), defaultValue: "" });
			const trimmed = name?.trim();
			if (!trimmed) return;
			await saveSections([...sections, { id: "", name: trimmed, botIds: [] }]);
		} finally {
			setBusy(false);
		}
	}, [rpc, busy, prompt, sections, saveSections]);

	const renameSection = useCallback(
		async (target: BotSectionRow): Promise<void> => {
			if (!rpc || busy) return;
			setBusy(true);
			try {
				const name = await prompt({ title: t("settings.rename"), defaultValue: target.name });
				const trimmed = name?.trim();
				if (!trimmed || trimmed === target.name) return;
				await saveSections(
					sections.map(section => (section.id === target.id ? { ...section, name: trimmed } : section)),
				);
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, prompt, sections, saveSections],
	);

	const deleteSection = useCallback(
		async (target: BotSectionRow): Promise<void> => {
			setCollapsedSections(previous => {
				if (!previous.has(target.id)) return previous;
				const next = new Set(previous);
				next.delete(target.id);
				writeCollapsedSections(next);
				return next;
			});
			await saveSections(sections.filter(section => section.id !== target.id));
		},
		[sections, saveSections],
	);

	const moveSection = useCallback(
		async (target: BotSectionRow, dir: -1 | 1): Promise<void> => {
			const index = sections.findIndex(section => section.id === target.id);
			const swap = index + dir;
			if (index < 0 || swap < 0 || swap >= sections.length) return;
			const next = [...sections];
			const [moved] = next.splice(index, 1);
			next.splice(swap, 0, moved!);
			await saveSections(next);
		},
		[sections, saveSections],
	);

	/** Move one bot into a section (or out of sections entirely with null). */
	const moveBotToSection = useCallback(
		async (botId: string, sectionId: string | null): Promise<void> => {
			const next = sections.map(section => ({
				...section,
				botIds: section.botIds.filter(id => id !== botId),
			}));
			if (sectionId !== null) {
				const target = next.find(section => section.id === sectionId);
				if (target) target.botIds = [...target.botIds, botId];
			}
			await saveSections(next);
		},
		[sections, saveSections],
	);

	/**
	 * Move one bot into a brand-new section: ask for its name, save the new
	 * section with the bot already inside (an empty id is minted daemon-side),
	 * and let the save answer bring the canonical id back. Cancelling the
	 * prompt writes nothing — a section the person backed out of creating must
	 * not be left behind as an orphan.
	 */
	const moveBotToNewSection = useCallback(
		async (botId: string): Promise<void> => {
			if (!rpc || busy) return;
			setBusy(true);
			try {
				const name = await prompt({ title: t("agents.botsNewSection"), defaultValue: "" });
				const trimmed = name?.trim();
				if (!trimmed) return;
				const next: BotSectionRow[] = [
					...sections.map(section => ({
						...section,
						botIds: section.botIds.filter(id => id !== botId),
					})),
					{ id: "", name: trimmed, botIds: [botId] },
				];
				await saveSections(next);
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, prompt, sections, saveSections],
	);

	/** Fold / unfold one custom section. Local UI state, persisted beside the
	 *  panel; the daemon's section document stays only id/name/botIds. */
	const toggleSectionCollapsed = useCallback((sectionId: string): void => {
		setCollapsedSections(previous => {
			const next = new Set(previous);
			if (next.has(sectionId)) next.delete(sectionId);
			else next.add(sectionId);
			writeCollapsedSections(next);
			return next;
		});
	}, []);

	/**
	 * Duplicate a bot with the confirmed name/scope and open the copy.
	 *
	 * Opening it is the reference's behaviour and the useful one: a copy nobody
	 * is taken to is a row the person has to go find, and they cannot tell it
	 * apart from the original until they read two names.
	 */
	const duplicate = useCallback(
		async (target: BotRow, input?: DuplicateBotConfirmInput): Promise<void> => {
			if (!rpc || busy) return;
			// Private bots refuse at every door: the menu greys the verb, and
			// this guard refuses a programmatic call the same way the store does.
			if (target.private === true) {
				pushActionToast({ kind: "error", message: t("agents.botsDuplicatePrivate") });
				return;
			}
			setBusy(true);
			try {
				const copy = await duplicateBot(
					rpc,
					target.id,
					input
						? {
								name: input.name,
								copyMemory: input.copyMemory,
								copyKnowledge: input.copyKnowledge,
								copyRoutines: input.copyRoutines,
							}
						: undefined,
				);
				setDuplicatingBot(null);
				if ((copy as BotIdentity & { photoDropped?: boolean }).photoDropped === true) {
					pushActionToast({ kind: "warning", message: t("agents.botsDuplicatePhotoDropped") });
				}
				pushActionToast({
					kind: "success",
					message: duplicateCopy(locale, "successToast", { name: copy.name }),
				});
				setReloadToken(token => token + 1);
				setSelectedId(copy.id);
				const sessionId = await startBotChat(rpc, copy.id);
				if (onOpenSession) onOpenSession(sessionId);
				else setStartedId({ kind: "bot", id: copy.id });
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, locale, onOpenSession],
	);

	/**
	 * Delete a bot, after asking.
	 *
	 * The confirm lists what this bot's delete actually removes (see
	 * {@link deleteConsequenceLines}): an explicit workspace folder — possibly
	 * the person's own project — is kept and named as kept, while the
	 * daemon-assigned one goes with the bot. The main bot is refused here
	 * rather than only in the menu that hides the action, so the rule holds
	 * for any caller.
	 *
	 * A refused delete (the host will not tear down a streaming session) leaves
	 * the row in place and reports why; the row is removed only once the daemon
	 * has answered, so a failed write never leaves a phantom row behind.
	 */
	const remove = useCallback(
		async (target: BotRow): Promise<void> => {
			const targetRpc = target.livesOnRpc ?? rpc;
			if (!targetRpc || busy) return;
			if (target.main === true) {
				pushActionToast({ kind: "error", message: t("agents.botsDeleteMain") });
				return;
			}
			// Read the bot's sessions before the confirm: the count makes the
			// consequence list exact, and the rows still name every chat tab
			// to close after teardown (bot.delete removes them daemon-side).
			// A list failure must not block delete; the list then names the
			// surface without a count.
			let sessionRows: Array<{
				id: string;
				owner?: { kind?: string; id?: string };
				agentRole?: { id?: string; ownerId?: string };
			}> = [];
			let sessionCount: number | null = null;
			try {
				const rows = await targetRpc.request<typeof sessionRows>("session.list");
				sessionRows = Array.isArray(rows) ? rows : [];
				sessionCount = sessionRows.filter(row => botSessionRowBelongs(row, target.id)).length;
			} catch {
				sessionRows = [];
			}
			const hasPhoto = target.avatar?.trim().split(":")[0] === "photo" || botPhotos[target.id] !== undefined;
			const body = `${t("agents.botsDeleteConsequenceIntro")}\n${deleteConsequenceLines(
				target,
				sessionCount,
				hasPhoto,
			)
				.map(line => `• ${line}`)
				.join("\n")}`;
			const ok = await confirm(t("agents.botsDeleteConfirm", { name: target.name }), t("agents.botsDelete"), {
				destructive: true,
				body,
			});
			if (!ok) return;
			setBusy(true);
			try {
				await deleteBot(targetRpc, target.id);
				// Invalidate any list/poll reply already in flight (it may
				// carry the deleted row), apply the removal immediately, and
				// kick a fresh read so bot.list is the authority again as soon
				// as the daemon answers.
				listTicketRef.current += 1;
				setBots(previous => previous?.filter(bot => !sameBotRow(bot, target)) ?? null);
				if (!target.livesOnHostId) {
					setSections(previous =>
						previous.map(section => ({
							...section,
							botIds: section.botIds.filter(id => id !== target.id),
						})),
					);
				}
				if (selectedId === target.id) setSelectedId(null);
				setReloadToken(token => token + 1);
				// Close EVERY session the daemon just tore down (see
				// sessionIdsClosedOnBotDelete for the order): leaving any of
				// them open — above all the current part — keeps the shell
				// showing the deleted bot's chat and detail pane.
				if (onCloseSession) {
					for (const sessionId of sessionIdsClosedOnBotDelete(sessionRows, target)) onCloseSession(sessionId);
				}
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsDeleteFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, confirm, selectedId, onCloseSession, botPhotos],
	);

	/**
	 * The lane's one action menu.
	 *
	 * The references keep a bot row free of buttons — OpenMausBot reveals a single
	 * "…" and DS Bot opens a context menu — so the four actions that used to sit
	 * inline live here instead. One menu for the whole lane, not one per row:
	 * the host's floating-menu mutex already guarantees a single popup, and a
	 * per-row instance would keep four closed menus mounted per visible bot.
	 */
	const menuAnchor = menu?.point ?? menu?.anchor ?? null;
	const menuBot = menu !== null && "bot" in menu ? menu.bot : null;
	const menuGroup = menu !== null && "group" in menu ? menu.group : null;
	const menuSection = menu !== null && "section" in menu ? menu.section : null;
	/** The custom section the menu's bot currently belongs to (if any), so the
	 *  move list can check it and offer the explicit remove beside it. */
	const menuBotSection =
		menuBot !== null ? (sections.find(section => section.botIds.includes(menuBot.id)) ?? null) : null;
	/** Position of the open section menu in the saved order; boundary moves are
	 *  omitted from the menu instead of offering a no-op row. */
	const menuSectionIndex = menuSection !== null ? sections.findIndex(section => section.id === menuSection.id) : -1;
	const menuCreate = menu !== null && "create" in menu;
	const menuApi = useFloatingMenu(
		menu !== null,
		open => {
			if (!open) setMenu(null);
		},
		{
			className: "gui-menu-popup gui-bot-menu",
			align: "right",
			anchor: menuAnchor,
		},
	);

	/** The settled-hover preview card's floating layer. Nested + non-blocking
	 *  by design: it is a tooltip-shaped read-only card (pointer-events none),
	 *  so it must neither close a real menu through the mutex nor swallow the
	 *  wheel that belongs to the tiles grid scroller behind it. The portal +
	 *  fixed positioning escape the tiles grid's clipping scroll box, and the
	 *  helper's flip/clamp keeps an edge tile's card inside the viewport. */
	const previewBot =
		hoverPreview?.anchor.isConnected === true
			? ((bots ?? []).find(bot => bot.id === hoverPreview.botId) ?? null)
			: null;
	const previewApi = useFloatingMenu(
		previewBot !== null,
		open => {
			if (!open) clearHoverPreview();
		},
		{
			className: "gui-bot-tile-preview-shell",
			align: "left",
			anchor: hoverPreview?.anchor ?? null,
			gap: 6,
			blockPage: false,
			nested: true,
			material: false,
		},
	);

	/**
	 * Drag plumbing shared by the tiles and the rows.
	 *
	 * Both zones accept the same payload, and the zone decides the value — the
	 * drop is `pin(id, true)` above and `pin(id, false)` below. Keyboard users
	 * reach the same two states through the row's pin verb, so a drag is a
	 * shortcut here, never the only route (the reference clients do the same).
	 */
	const dragProps = useCallback(
		(bot: BotRow): Record<string, unknown> => {
			const movable = rpc !== null && rpc !== undefined && !busy;
			if (!movable) return {};
			return {
				draggable: true,
				onDragStart: (event: DragEvent<HTMLElement>) => {
					// A drag never carries a hover card: starting one dismisses any
					// settled preview and cancels a pending timer.
					clearHoverPreview();
					event.dataTransfer.effectAllowed = "copyMove";
					event.dataTransfer.setData(BOT_DRAG_TYPE, bot.id);
					writeSidebarSessionDragData(event.dataTransfer, {
						sessionId: bot.currentSessionId ?? "",
						title: bot.name?.trim() || bot.id,
						isBot: true,
						botId: bot.id,
						hostId: bot.livesOnHostId,
					});
					// The cursor carries the FACE, not the whole row: the row's own
					// snapshot is as wide as the panel and lands on top of the ghost
					// tile previewing in the zone, so the two read as one smear.
					// Guarded because a synthetic DataTransfer (tests) has no image.
					const face = event.currentTarget.querySelector<HTMLElement>("[data-bot-face]");
					if (face && typeof event.dataTransfer.setDragImage === "function") {
						const box = face.getBoundingClientRect();
						event.dataTransfer.setDragImage(face, box.width / 2, box.height / 2);
					}
					// Both representations, because the two readers differ: the ref
					// answers `dragover` in the same task, the state paints the
					// source row and the zones.
					draggingRef.current = { kind: "bot", id: bot.id };
					setDragging({ kind: "bot", id: bot.id });
				},
				onDragEnd: () => {
					draggingRef.current = null;
					zoneDepthRef.current = 0;
					setDragging(null);
					setDropZone(null);
					setActiveSidebarSessionDrag(null);
				},
			};
		},
		[rpc, busy, clearHoverPreview],
	);

	/**
	 * The room twin of {@link dragProps}: a room row is draggable when a write
	 * can land, carries its own MIME type so a zone can tell the two kinds
	 * apart, and dims itself while in flight. The drag image is the room's
	 * faces slot rather than the whole row — the same reasoning as a bot's
	 * face: a full-width row snapshot would smear over the tile ghost preview.
	 */
	const groupDragProps = useCallback(
		(group: GroupRow): Record<string, unknown> => {
			const movable = rpc !== null && rpc !== undefined && !busy;
			if (!movable) return {};
			return {
				draggable: true,
				onDragStart: (event: DragEvent<HTMLElement>) => {
					clearHoverPreview();
					event.dataTransfer.effectAllowed = "copyMove";
					event.dataTransfer.setData(GROUP_DRAG_TYPE, group.id);
					if (group.sessionId) {
						writeSidebarSessionDragData(event.dataTransfer, {
							sessionId: group.sessionId,
							title: group.name?.trim() || group.id,
							isBot: true,
						});
					}
					const face = event.currentTarget.querySelector<HTMLElement>("[data-group-face]");
					if (face && typeof event.dataTransfer.setDragImage === "function") {
						const box = face.getBoundingClientRect();
						event.dataTransfer.setDragImage(face, box.width / 2, box.height / 2);
					}
					draggingRef.current = { kind: "group", id: group.id };
					setDragging({ kind: "group", id: group.id });
				},
				onDragEnd: () => {
					draggingRef.current = null;
					zoneDepthRef.current = 0;
					setDragging(null);
					setDropZone(null);
					setActiveSidebarSessionDrag(null);
				},
			};
		},
		[rpc, busy, clearHoverPreview],
	);

	const zoneProps = useCallback(
		(zone: BotDropZone): Record<string, unknown> => {
			/** What this zone would act on, or null when a drop changes nothing. */
			const accepts = (
				event: DragEvent<HTMLElement>,
			): { kind: "bot"; bot: BotRow } | { kind: "group"; group: GroupRow } | null => {
				// A drag that began in this document carries the payload type; the
				// ref carries the identity. Reading the ref rather than the committed
				// state is what makes the FIRST `dragover` answerable.
				const drag = draggingRef.current;
				if (drag === null) return null;
				const types = [...event.dataTransfer.types];
				if (drag.kind === "bot") {
					if (!types.includes(BOT_DRAG_TYPE)) return null;
					const bot = (bots ?? []).find(candidate => candidate.id === drag.id);
					if (!bot) return null;
					if (zone === "hidden" ? dropHiddenChange(bot) === null : dropPinChange(zone, bot) === null) return null;
					return { kind: "bot", bot };
				}
				if (!types.includes(GROUP_DRAG_TYPE)) return null;
				const group = (groups ?? []).find(candidate => candidate.id === drag.id && candidate.dm !== true);
				if (!group) return null;
				if (zone === "hidden" ? dropRoomHiddenChange(group) === null : dropRoomPinChange(zone, group) === null) {
					return null;
				}
				return { kind: "group", group };
			};
			return {
				onDragEnter: () => {
					if (draggingRef.current === null) return;
					// The pointer is over the zone from now on: one, whichever child
					// the enter came from. The matching leaves are counted below, so
					// the crossing that leaves the zone is the one that reaches zero.
					zoneDepthRef.current += 1;
				},
				onDragOver: (event: DragEvent<HTMLElement>) => {
					if (!accepts(event)) {
						// This zone does not take the payload (already pinned, or the
						// main bot): drop a highlight a previous move put here, so the
						// zone never promises a drop it will refuse.
						if (dropZone === zone) setDropZone(null);
						return;
					}
					// Preventing the default is what makes this element a drop
					// target at all; a zone that did not accept the payload leaves
					// the browser's own "not allowed" cursor in place.
					event.preventDefault();
					event.dataTransfer.dropEffect = "move";
					if (dropZone !== zone) setDropZone(zone);
				},
				onDragLeave: (event: DragEvent<HTMLElement>) => {
					// `dragleave` fires for every crossing, usually with a null
					// `relatedTarget`, so neither "target is inside" nor "target is
					// null" distinguishes a crossing from a departure. Enters and
					// leaves are counted instead: the pointer is over the zone while
					// the count is positive, whichever child it happens to be on.
					// A related target still inside is the short form of the same
					// rule, and it costs nothing to honour it.
					const next = event.relatedTarget as Node | null;
					if (next !== null && event.currentTarget.contains(next)) return;
					zoneDepthRef.current = Math.max(0, zoneDepthRef.current - 1);
					if (zoneDepthRef.current > 0) return;
					setDropZone(current => (current === zone ? null : current));
				},
				onDrop: (event: DragEvent<HTMLElement>) => {
					const accepted = accepts(event);
					draggingRef.current = null;
					zoneDepthRef.current = 0;
					setDropZone(null);
					setDragging(null);
					if (!accepted) return;
					event.preventDefault();
					if (accepted.kind === "group") {
						// A room has no pending ghost: its pin shows as the row moving to
						// lead 群聊, and hiding removes the row at once (search still finds it).
						if (zone === "hidden") {
							void setRoomHidden(accepted.group, true);
							return;
						}
						const pinned = dropRoomPinChange(zone, accepted.group);
						if (pinned !== null) void setRoomPinned(accepted.group, pinned);
						return;
					}
					const bot = accepted.bot;
					if (zone === "hidden") {
						// The menu's Hide verb, same write: the bot leaves the plain
						// list at once and stays findable through search.
						void hide(bot, true);
						return;
					}
					const pinned = dropPinChange(zone, bot);
					if (pinned === null) return;
					// Keep the preview alive past `dragend` until the write commits
					// (see `pendingPin`): the ghost holds its column through the RPC
					// instead of vanishing and letting the row re-centre twice.
					setPendingPin({ id: bot.id, pinned });
					void setPinned(bot, pinned);
				},
			};
		},
		[bots, groups, dropZone, setPinned, hide, setRoomPinned, setRoomHidden],
	);

	/**
	 * New bot: open the identity form on a fresh draft.
	 *
	 * It used to ask for a name and nothing else, which made "new bot" and
	 * "rename" the same one-line prompt and left model, preset, folder and face
	 * to a second trip through settings. The reference announces a bot by
	 * opening it, and a bot's face is part of what it is — so the form IS the
	 * create step: the name is pre-filled (one Enter creates), everything else
	 * is optional, and the dialog's own save writes the identity.
	 */
	const create = useCallback((): void => {
		if (rpc === null || rpc === undefined || busy) return;
		const name = suggestBotName(bots ?? []);
		setSettingsFor({
			id: freeBotId(
				name,
				(bots ?? []).map(bot => bot.id),
			),
			name,
		} satisfies BotIdentity);
	}, [rpc, bots, busy]);

	/**
	 * Bring a bot in from a file.
	 *
	 * The reference's second route on the first-run screen. The file is the
	 * person's own export or a hand-written identity; its id is not trusted (a
	 * file from another profile would collide), so one is minted from the name.
	 * Reading goes through `fs.read`, which is the daemon's own bounded text
	 * read — the picker only chooses the path.
	 */
	const importBot = useCallback(async (): Promise<void> => {
		if (rpc === null || rpc === undefined || busy) return;
		const picked = await pickFile({ accept: ["json"], multiple: false });
		const file = picked[0];
		if (!file) return;
		setBusy(true);
		try {
			const res = await rpc.request<{ content: string | null }>("fs.read", { path: file });
			if (res?.content === null || res?.content === undefined) throw new Error(t("agents.botsImportUnreadable"));
			let parsed: unknown;
			try {
				parsed = JSON.parse(res.content);
			} catch {
				throw new Error(t("agents.botsImportNotJson"));
			}
			// Whole-package parse first (secret-shaped keys refuse the file
			// before anything is written), then the conservative apply:
			// identity, persona, skills parked for review, routines paused.
			const pack = parseBotPackage(
				parsed,
				(bots ?? []).map(bot => bot.id),
			);
			const id = pack.id;
			const applied = await applyBotPackage(rpc, pack);
			const recordedOnly = pack.pendingApps.filter(app => !app.url).length;
			if (applied.appDraftsCreated > 0)
				applied.warnings.push(t("agents.botsImportAppsDrafted", { count: String(applied.appDraftsCreated) }));
			if (recordedOnly > 0)
				applied.warnings.push(t("agents.botsImportAppsPending", { count: String(recordedOnly) }));
			if (applied.skillsParked > 0 || applied.routinesCreated > 0 || applied.appDraftsCreated > 0) {
				pushActionToast({
					kind: "success",
					message: t("agents.botsImportExtras", {
						skills: String(applied.skillsParked),
						routines: String(applied.routinesCreated),
					}),
					...(applied.warnings.length > 0 ? { details: applied.warnings.join("\n") } : {}),
					...(applied.appDraftsCreated > 0
						? {
								actionLabel: t("agents.botsImportViewDrafts"),
								onAction: () =>
									window.dispatchEvent(
										new CustomEvent("musepi-gui-open-settings-section", { detail: "connectors" }),
									),
							}
						: {}),
				});
			} else if (applied.warnings.length > 0) {
				pushActionToast({
					kind: "error",
					message: t("agents.botsImportFailed"),
					details: applied.warnings.join("\n"),
				});
			}
			setReloadToken(token => token + 1);
			setSelectedId(id);
			// Import lands the same way every other creation door does: the
			// new bot's conversation opens (the first-run import already did;
			// this door left the person on whatever was open before).
			try {
				const sessionId = await startBotChat(rpc, id);
				if (onOpenSession) onOpenSession(sessionId);
				else setStartedId({ kind: "bot", id });
			} catch (error) {
				pushActionToast({
					kind: "error",
					message: t("agents.botsStartFailed"),
					details: errorText(error),
				});
			}
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsImportFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, bots, busy, onOpenSession]);

	/** Take this bot back out as a file — the mirror of {@link importBot}.
	 *
	 *  The identity is read first rather than taken from the row: the row is a
	 *  list projection (it also carries activity and purpose), and an export has
	 *  to be exactly what an import will accept. */
	const exportBot = useCallback(
		async (bot: BotRow): Promise<void> => {
			const targetRpc = bot.livesOnRpc ?? rpc;
			if (targetRpc === null || targetRpc === undefined) return;
			try {
				const packed = await targetRpc.request<{
					identity: BotIdentity;
					persona: { identity: string; soul: string; user: string };
					skills: BotExportSections["skills"];
					routines: BotExportSections["routines"];
				} | null>("bot.exportPackage", { id: bot.id });
				if (packed === null || packed === undefined) throw new Error(t("agents.botsExportMissing"));
				const current = packed.identity;
				const result = await saveText({
					text: JSON.stringify(
						exportPayload(
							{ ...bot, ...current },
							{
								memories: packed.persona,
								skills: packed.skills,
								routines: packed.routines,
							},
						),
						null,
						"\t",
					).concat("\n"),
					defaultName: exportFileName(current),
					accept: ["json"],
				});
				// A dismissed dialog is not a failure: nothing was wrong, the person
				// chose not to save.
				if (result.ok) pushActionToast({ kind: "success", message: t("agents.botsExported") });
				else if (result.error) throw new Error(result.error);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsExportFailed"), details: errorText(error) });
			}
		},
		[rpc],
	);

	const migrateBot = useCallback(
		async (target: BotRow, dest: { readonly id: string; readonly label: string }): Promise<void> => {
			if (!multiHost?.onMigrateBot || busy) return;
			const sourceHostId = target.livesOnHostId ?? multiHost.localHostId;
			if (!sourceHostId || sourceHostId === dest.id) return;
			const ok = await confirm(
				t("agents.botsMoveConfirmTitle", { name: target.name, host: dest.label }),
				t("agents.botsMoveAction"),
				{ body: t("agents.botsMoveConfirmBody") },
			);
			if (!ok) return;
			const dedupeKey = `bot-migrate:${sourceHostId}:${target.id}`;
			setBusy(true);
			pushActionToast({
				kind: "info",
				message: t("agents.botsMoveInProgress", { name: target.name, host: dest.label }),
				dedupeKey,
			});
			try {
				const result = await multiHost.onMigrateBot({
					botId: target.id,
					botName: target.name,
					sourceHostId,
					targetHostId: dest.id,
					targetHostLabel: dest.label,
				});
				const details = result.warnings.length > 0 ? result.warnings.join(" · ") : undefined;
				pushActionToast({
					kind: "success",
					message: t("agents.botsMoveSucceeded", { name: target.name, host: dest.label }),
					details,
					dedupeKey,
				});
				setReloadToken(token => token + 1);
			} catch (error) {
				pushActionToast({
					kind: "error",
					message: t("agents.botsMoveFailed"),
					details: errorText(error),
					dedupeKey,
				});
			} finally {
				setBusy(false);
			}
		},
		[multiHost, busy, confirm],
	);

	/**
	 * Create a room over every bot the lane currently shows, named after them.
	 *
	 * The reference opens a picker first; a lane with two bots does not need one,
	 * and the picker is a dialog this panel would have to own. Naming from the
	 * members is what the reference's `newRoomName` does — a person who wants a
	 * different name can rename it from the room's own settings later.
	 */
	/** Open the picker; the actual write happens when the person confirms. */
	const openCreateGroup = useCallback((): void => {
		if (!rpc || busy) return;
		if ((bots ?? []).length < 2) {
			pushActionToast({ kind: "error", message: t("agents.groupsCreateNeedsTwo") });
			return;
		}
		setCreatingGroup(true);
	}, [rpc, bots, busy]);

	/**
	 * Create the room the picker describes.
	 *
	 * Members come from the dialog, not from "every bot": a room is a chosen
	 * set, and a six-bot lane should be able to make a two-person room without
	 * creating a six-person one first.
	 */
	const createGroup = useCallback(
		async (input: { name: string; memberIds: string[] }): Promise<void> => {
			if (!rpc || busy) return;
			const trimmed = input.name.trim();
			if (!trimmed || input.memberIds.length < 2) return;
			setBusy(true);
			try {
				const id = await createGroupBot(
					rpc,
					trimmed,
					input.memberIds,
					groups.map(group => group.id),
				);
				setCreatingGroup(false);
				// Same guard as the poll: a daemon that answers something else must
				// not leave a non-array in state, where `groups.filter` would throw
				// on the next render.
				const rooms = await rpc.request<GroupRow[]>("group.list", {});
				setGroups(Array.isArray(rooms) ? rooms : []);
				const sessionId = await startGroupChat(rpc, id);
				if (onOpenSession) onOpenSession(sessionId);
				else setStartedId({ kind: "group", id });
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, groups, onOpenSession],
	);

	/**
	 * Delete a room after asking.
	 *
	 * The confirm names what goes (the shared timeline) and what stays (every
	 * member bot and its own conversation) — deleting a room must not look like
	 * deleting the bots in it.
	 */
	const removeGroup = useCallback(
		async (target: GroupRow): Promise<void> => {
			if (!rpc || busy) return;
			const ok = await confirm(t("agents.groupsDeleteConfirm", { name: target.name }), t("agents.groupsDelete"), {
				destructive: true,
				body: t("agents.groupsDeleteBody"),
			});
			if (!ok) return;
			setBusy(true);
			try {
				await rpc.request("group.delete", { id: target.id });
				setGroups(previous => previous.filter(group => group.id !== target.id));
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsDeleteFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, confirm],
	);

	/** A room's rule in words, for a row with nothing said in it yet. */
	const groupRouteLabel = useCallback((group: GroupRow): string => {
		const responder = group.responder;
		if (responder.kind === "everyone") return t("agents.groupsRoutedAll");
		if (responder.kind === "mentions") return t("agents.groupsRoutedMentions");
		if (responder.kind === "auto") return t("agents.groupsRoutedAuto");
		const name = group.members.find(member => member.id === responder.botId)?.name;
		return name ? t("agents.groupsRoutedTo", { name }) : t("agents.botsNoActivity");
	}, []);

	/** Open a room's one shared conversation. */
	const openGroup = useCallback(
		async (group: GroupRow): Promise<void> => {
			if (!rpc || busy) return;
			setBusy(true);
			try {
				const sessionId = await startGroupChat(rpc, group.id);
				// Same rule as a bot: the mark follows a conversation that opened,
				// not a gesture that was attempted.
				markSeen(group.id, undefined, ROOM_SEEN_PREFIX);
				setSeenTick(tick => tick + 1);
				if (onOpenSession) onOpenSession(sessionId);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.groupsStartFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, busy, onOpenSession],
	);

	const renderBody = (): ReactNode => {
		// A failed read with no rows at all is the only error state worth
		// replacing the list with; a failed refresh leaves the rows in place.
		if (bots === null && loadError !== null) {
			return (
				<div className="gui-side-panel-empty" role="alert">
					<div className="gui-side-panel-empty-title">{t("agents.botsLoadFailed")}</div>
					<div className="gui-side-panel-empty-desc">{loadError}</div>
					<button
						type="button"
						className="gui-btn gui-btn--small mt-2 self-start"
						onClick={() => setReloadToken(token => token + 1)}
					>
						{t("settings.sessionManager.retry")}
					</button>
				</div>
			);
		}
		if (bots === null) {
			return (
				<div className="gui-side-panel-empty" role="status">
					<div className="gui-side-panel-empty-desc">{t("agents.botsLoading")}</div>
				</div>
			);
		}
		if (bots.length === 0) {
			// A column this narrow only says WHERE it is short — the reference's
			// first-run screen is a full column with a face, a sentence and the
			// primary action, and pointing at it from here is honest about which
			// surface owns the door.
			return (
				<div className="gui-bot-first-compact" role="status" data-bot-empty-hint>
					<span className="gui-bot-first-compact-title">{t("agents.botsFirstTitle")}</span>
					<span className="gui-bot-first-compact-body">{t("agents.botsEmptySeeMain")}</span>
					<button
						type="button"
						className="gui-btn gui-btn--small"
						data-bot-action="create-first"
						disabled={rpc === null || rpc === undefined || busy}
						onClick={() => void create()}
					>
						{t("agents.botsCreate")}
					</button>
				</div>
			);
		}
		const ordered = pinFirst(visible);
		const tiles = tiledBots(ordered);
		const rows = ordered.filter(bot => !tiles.includes(bot));
		// Custom sections group the LIST rows (tiles stay the pinned zone,
		// above, for the same mutually-exclusive reason as pinning): sections
		// in saved order first, unsectioned bots last under the Bots title.
		// A bot a section no longer lists (deleted elsewhere) simply does not
		// appear — the save path prunes ghosts, the read path ignores them.
		const sectionByBot = new Map<string, string>();
		for (const section of sections) {
			for (const botId of section.botIds) {
				if (!sectionByBot.has(botId)) sectionByBot.set(botId, section.id);
			}
		}
		type RowItem =
			| { kind: "section"; section: BotSectionRow; count: number; collapsed: boolean }
			| { kind: "default"; count: number }
			| { kind: "bot"; bot: BotRow };
		const searching = query.trim() !== "";
		const rowItems: RowItem[] = [];
		for (const section of sections) {
			const members = rows.filter(bot => sectionByBot.get(bot.id) === section.id);
			// An empty section is still a real group: the person just made it (or
			// emptied it by moving its last bot out), and a header that vanishes
			// until a member arrives makes "new section" look like a failed write.
			// A search narrows rows, so a non-matching empty group folds out then.
			if (members.length === 0 && searching) continue;
			const collapsed = collapsedSections.has(section.id);
			rowItems.push({ kind: "section", section, count: members.length, collapsed });
			if (collapsed) continue;
			for (const bot of members) rowItems.push({ kind: "bot", bot });
		}
		const unsectioned = rows.filter(bot => !sectionByBot.has(bot.id));
		const activeDragForSections = dragging ?? draggingRef.current;
		const sectionDragBotId =
			pendingPin?.id ?? (activeDragForSections?.kind === "bot" ? activeDragForSections.id : null);
		// Only list rows carry a section: a pinned bot lives in the tile grid, so
		// dragging its tile must not light up section headers that would store a
		// membership the grid never shows.
		const sectionDragBot =
			sectionDragBotId === null
				? null
				: ((bots ?? []).find(bot => bot.id === sectionDragBotId && !tiles.includes(bot)) ?? null);
		const currentSectionOfDrag = sectionDragBot ? (sectionByBot.get(sectionDragBot.id) ?? null) : undefined;
		const sectionKeyFor = (sectionId: string | null): string => sectionId ?? "__unsectioned__";
		const sectionDropProps = (sectionId: string | null): Record<string, unknown> => {
			if (!sectionDragBot || currentSectionOfDrag === sectionId || !rpc || busy) return {};
			const key = sectionKeyFor(sectionId);
			return {
				onDragOver: (event: React.DragEvent<HTMLElement>) => {
					const drag = draggingRef.current;
					if (drag?.kind !== "bot" || drag.id !== sectionDragBot.id) return;
					if (![...event.dataTransfer.types].includes(BOT_DRAG_TYPE)) return;
					event.preventDefault();
					event.stopPropagation();
					event.dataTransfer.dropEffect = "move";
					if (sectionDropKey !== key) setSectionDropKey(key);
				},
				onDragLeave: (event: React.DragEvent<HTMLElement>) => {
					const next = event.relatedTarget as Node | null;
					if (next !== null && event.currentTarget.contains(next)) return;
					setSectionDropKey(current => (current === key ? undefined : current));
				},
				onDrop: (event: React.DragEvent<HTMLElement>) => {
					const drag = draggingRef.current;
					if (drag?.kind !== "bot" || drag.id !== sectionDragBot.id) return;
					if (![...event.dataTransfer.types].includes(BOT_DRAG_TYPE)) return;
					event.preventDefault();
					event.stopPropagation();
					draggingRef.current = null;
					zoneDepthRef.current = 0;
					setDragging(null);
					setDropZone(null);
					setSectionDropKey(undefined);
					void moveBotToSection(sectionDragBot.id, sectionId);
				},
			};
		};
		const sectionArmed = (sectionId: string | null): boolean =>
			sectionDragBot !== null && currentSectionOfDrag !== sectionId && Boolean(rpc) && !busy;
		const sectionOver = (sectionId: string | null): boolean =>
			sectionDragBot !== null && sectionDropKey === sectionKeyFor(sectionId);
		// The unsectioned group is the LAST parenthesised group when sections
		// exist — its title used to render before the custom sections, so the
		// default Bot heading sat above them while its rows sat below, and the
		// unsectioned rows read as members of whichever section happened to be
		// last. Pushing the heading into the same flow as its rows fixes both
		// the grouping and the title order.
		// Keep the unsectioned header as a drop target while a bot is dragged
		// out of a custom section even when the group currently has no rows.
		if (unsectioned.length > 0 || (sections.length > 0 && sectionDragBot !== null)) {
			rowItems.push({ kind: "default", count: unsectioned.length });
		}
		for (const bot of unsectioned) rowItems.push({ kind: "bot", bot });
		const renderSectionHeader = (section: BotSectionRow, count: number, collapsed: boolean): ReactNode => (
			<div
				className={`gui-side-panel-section-title gui-bot-section-title${sectionArmed(section.id) ? " gui-bot-section-title--armed" : ""}${sectionOver(section.id) ? " gui-bot-section-title--over" : ""}`}
				data-bot-section={section.id}
				data-collapsed={collapsed ? "true" : undefined}
				role="presentation"
				{...sectionDropProps(section.id)}
			>
				<button
					type="button"
					className="gui-bot-section-toggle"
					aria-expanded={!collapsed}
					data-bot-section-toggle={section.id}
					title={collapsed ? t("agents.botsSectionExpand") : t("agents.botsSectionCollapse")}
					onClick={() => toggleSectionCollapsed(section.id)}
				>
					<span className="gui-bot-section-chevron" aria-hidden="true">
						<svg viewBox="0 0 24 24" width="12" height="12">
							<path
								d="M9 6l6 6-6 6"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeLinejoin="round"
							/>
						</svg>
					</span>
					<span className="gui-bot-section-name">{section.name}</span>
					<span className="gui-side-panel-count gui-bot-section-count">{count}</span>
				</button>
				<button
					type="button"
					className="gui-bot-row-verb gui-bot-section-more"
					data-bot-action="section-more"
					aria-haspopup="menu"
					aria-expanded={menuSection?.id === section.id}
					aria-label={t("agents.botsMoreActions")}
					title={t("agents.botsMoreActions")}
					disabled={rpc === null || rpc === undefined || busy}
					onClick={event => {
						event.stopPropagation();
						const trigger = event.currentTarget;
						setMenu(previous =>
							previous !== null && "section" in previous && previous.section.id === section.id
								? null
								: { section, anchor: trigger },
						);
					}}
				>
					<svg viewBox="0 0 24 24" className="gui-bot-row-verb-icon" aria-hidden="true">
						<circle cx="5" cy="12" r="1.7" fill="currentColor" />
						<circle cx="12" cy="12" r="1.7" fill="currentColor" />
						<circle cx="19" cy="12" r="1.7" fill="currentColor" />
					</svg>
				</button>
			</div>
		);
		// Only offer a zone while a bot or a room drag is in flight: an empty
		// dashed box on a still panel is chrome for a gesture nobody started. Read
		// from the ref, so the row that would move is known on the FIRST
		// `dragover`. A dropped-but-unanswered bot pin still counts as the drag
		// (`pendingPin`): its ghost/hint holds the layout until the commit
		// replaces it in place. Rooms carry their own payload; the pressed row is
		// the pending state, with no ghost left behind after dragend.
		const activeDrag = dragging ?? draggingRef.current;
		const dragBotId = pendingPin?.id ?? (activeDrag?.kind === "bot" ? activeDrag.id : null);
		const drag = dragBotId === null ? null : ((bots ?? []).find(bot => bot.id === dragBotId) ?? null);
		const dragGroup = activeDrag?.kind === "group" ? (rooms.find(group => group.id === activeDrag.id) ?? null) : null;
		const canPinBot = drag !== null && dropPinChange("tiles", drag) !== null;
		const canPinGroup = dragGroup !== null && dropRoomPinChange("tiles", dragGroup) !== null;
		const canPin = canPinBot || canPinGroup;
		const canUnpin =
			(drag !== null && dropPinChange("list", drag) !== null) ||
			(dragGroup !== null && dropRoomPinChange("list", dragGroup) !== null);
		const pinnedRooms = rooms.filter(group => group.pinned === true);
		const listRooms = rooms.filter(group => group.pinned !== true);
		const totalPinnedTiles = tiles.length + pinnedRooms.length;
		// Rows the tile grid occupies, the ghost included. This is the
		// HeightMorph key below: counted WITH the ghost, a drop does not change
		// it (the ghost becomes the tile in the same cell), so the morph runs
		// for the gesture's own grow/shrink — armed opening, a ghost wrapping
		// to a second row, a cancelled drag folding back — and stays out of the
		// view transition that commits the pin.
		const tileRows = Math.ceil((totalPinnedTiles + (canPin ? 1 : 0)) / 3);
		return (
			<>
				{/* Tiles: the main bot first, then the pinned ones, the reference's
				 *  shape — a 95×92 face says "these are the ones I reach for" far
				 *  faster than a star on a row. The main bot is in this row even
				 *  when it is not pinned, because being the default IS the reason
				 *  it is reachable without reading. */}
				{/* The tile row is ALWAYS in the DOM: it is the drop target that
				 *  pins, so a lane whose bots are all in the list would otherwise
				 *  have nowhere to drag one to. Empty it collapses to nothing —
				 *  except during a drag that could land in it, when it opens to
				 *  receive the drop. `--armed` holds that box at one tile's height
				 *  BEFORE the pointer arrives, so the row is not created under the
				 *  pointer mid-gesture: growing it on `dragover` pushed the list
				 *  down 110px and the target moved out from under the cursor. */}
				{/* The grid's height springs (HeightMorph, the height standard) when
				 * the gesture adds or removes a tile ROW: the list below follows
				 * the box instead of teleporting by a row. `fade` stays off — the
				 * tiles carry their own states, a container fade would blink them. */}
				<HeightMorph morphKey={tileRows} fade={false} className="gui-bot-tiles-morph">
					<div
						className={`gui-bot-tiles${totalPinnedTiles === 0 && !canPin ? " gui-bot-tiles--empty" : ""}${dropZone === "tiles" ? " gui-bot-tiles--over" : ""}${canPin ? " gui-bot-tiles--armed" : ""}`}
						role="group"
						aria-label={t("agents.botsPinned")}
						data-bot-zone="tiles"
						// Column count follows the tiles, capped at three: a short row
						// then centres as a block instead of hugging the left edge. The
						// ghost takes the next column while a pin is in flight.
						style={
							{
								"--tile-cols": Math.min(3, Math.max(1, totalPinnedTiles + (canPin ? 1 : 0) || 3)),
							} as CSSProperties
						}
						{...zoneProps("tiles")}
					>
						{tiles.map(bot => (
							<button
								key={bot.id}
								type="button"
								className={`gui-bot-tile${dragBotId === bot.id ? " gui-bot-tile--dragging" : ""}${bot.main === true ? " gui-bot-tile--main" : ""}`}
								data-bot-id={bot.id}
								data-bot-tile={bot.main === true ? "main" : "pinned"}
								aria-label={bot.main === true ? `${bot.name} · ${t("agents.botsMain")}` : bot.name}
								aria-current={bot.id === activeBotId ? "true" : undefined}
								{...dragProps(bot)}
								onMouseEnter={event => {
									// Settled-hover preview: 350ms of stillness earns the
									// card; moving off or starting a drag cancels it. The
									// tile element rides along as the floating card's anchor.
									if (draggingRef.current !== null) return;
									if (hoverTimerRef.current !== undefined) clearTimeout(hoverTimerRef.current);
									const anchor = event.currentTarget;
									hoverTimerRef.current = setTimeout(() => setHoverPreview({ botId: bot.id, anchor }), 350);
								}}
								onMouseLeave={() => clearHoverPreview()}
								onClick={() => {
									setSelectedId(bot.id);
									void openBot(bot);
								}}
								onContextMenu={event => {
									event.preventDefault();
									setSelectedId(bot.id);
									setMenu({ bot, point: { x: event.clientX, y: event.clientY } });
								}}
								onDragOver={event => {
									// Manual order inside the pinned zone (#W360 item 4):
									// a pinned tile dropped on another pinned tile rewrites
									// pinOrder for the whole zone; unpinned drags keep the
									// container's zone-pin gesture. Rooms never reorder tiles.
									const drag = draggingRef.current;
									if (drag === null || drag.kind !== "bot" || drag.id === bot.id) return;
									if (![...event.dataTransfer.types].includes(BOT_DRAG_TYPE)) return;
									const dragged = (bots ?? []).find(candidate => candidate.id === drag.id);
									if (dragged?.pinned !== true) return;
									event.preventDefault();
									event.dataTransfer.dropEffect = "move";
								}}
								onDrop={event => {
									const drag = draggingRef.current;
									if (drag === null || drag.kind !== "bot" || drag.id === bot.id) return;
									if (![...event.dataTransfer.types].includes(BOT_DRAG_TYPE)) return;
									const id = drag.id;
									const dragged = (bots ?? []).find(candidate => candidate.id === id);
									if (dragged?.pinned !== true || !rpc) return;
									event.preventDefault();
									event.stopPropagation();
									draggingRef.current = null;
									setDragging(null);
									setDropZone(null);
									const ordered = tiles.map(tile => tile.id).filter(tileId => tileId !== id);
									ordered.splice(ordered.indexOf(bot.id), 0, id);
									setBusy(true);
									void (async () => {
										try {
											await setBotPinOrder(rpc, ordered);
											setBots(
												previous =>
													previous?.map(row => {
														const at = ordered.indexOf(row.id);
														return at === -1 ? row : { ...row, pinOrder: at };
													}) ?? null,
											);
										} catch (error) {
											pushActionToast({
												kind: "error",
												message: t("agents.botsSaveFailed"),
												details: errorText(error),
											});
										} finally {
											setBusy(false);
										}
									})();
								}}
								onKeyDown={event => {
									if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
									event.preventDefault();
									setSelectedId(bot.id);
									setMenu({ bot, anchor: event.currentTarget });
								}}
							>
								{/* The face and its marks share ONE positioning context. The crown
								 *  used to be placed against the whole tile, which also holds the
								 *  name line — so it landed on the name whenever the face was
								 *  drawn smaller than the tile. Anchoring the mark to the face
								 *  itself is what makes it a corner OF the picture. */}
								<span className="gui-bot-tile-mark">
									<span
										className="gui-bot-tile-face"
										data-bot-face={bot.id}
										style={faceBoxStyle(bot, { transition: true })}
									>
										<AgentAvatar
											state={botFaceState(bot.activity, unread.has(bot.id))}
											signals={botFaceSignals(bot.activity)}
											pinnedMood={bot.defaultMood}
											badge={bot.main === true ? "crown" : undefined}
											modelBadge={bot.model}
											size={64}
											preset={faceOf(bot).preset}
											seed={faceOf(bot).seed}
											style={faceOf(bot).style}
											ink={faceOf(bot).faceColor}
											material={faceOf(bot).material}
											tint={bot.color}
											photoSrc={botPhotos[bot.id]}
										/>
									</span>
									{/* The main bot's crown rides the avatar itself (AgentAvatar
									 *  badge="crown" straddling the picture's top-left corner) —
									 *  one mark drawn by the face component everywhere it
									 *  appears, replacing the star this tile used to draw by
									 *  hand at bottom-right. */}
									{/* Unread: pinned to the FACE's bottom-right corner inside
									 *  this same mark context (the reference's activity-dot
									 *  corner), ringed like the crown so the two corner marks
									 *  read as one system and never share a corner. */}
									{unread.has(bot.id) ? (
										<span className="gui-bot-tile-unread" aria-label={t("agents.botsUnread")} />
									) : null}
								</span>
								<span className="gui-bot-tile-name">
									<span className="gui-bot-tile-name-text">{bot.name}</span>
									<BotEngineBadge engine={bot.engine} />
									{botAcpRuntimeIndicator(bot.engine, bot.activity?.working === true)}
								</span>
								{/* Role capsule under the name (#W457): same quiet tag as
								 *  the right-panel hero and list rows; omitted when the
								 *  bot carries no role label (no placeholder pill). */}
								{bot.title?.trim() ? (
									<span className="gui-agent-role-tag gui-bot-tile-role" data-bot-tile-role="">
										{bot.title.trim()}
									</span>
								) : null}
							</button>
						))}
						{pinnedRooms.map(group => {
							const active = group.id === activeGroupId;
							return (
								<button
									key={`group:${group.id}`}
									type="button"
									className={`gui-bot-tile gui-bot-tile--room${dragGroup?.id === group.id ? " gui-bot-tile--dragging" : ""}`}
									data-group-id={group.id}
									data-group-tile="pinned"
									aria-label={group.name}
									aria-current={active ? "true" : undefined}
									{...groupDragProps(group)}
									onClick={() => void openGroup(group)}
									onContextMenu={event => {
										event.preventDefault();
										setMenu({ group, point: { x: event.clientX, y: event.clientY } });
									}}
									onKeyDown={event => {
										if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
										event.preventDefault();
										setMenu({ group, anchor: event.currentTarget });
									}}
								>
									<span className="gui-bot-tile-mark">
										<span className="gui-bot-tile-face gui-bot-room-ghost-faces" data-group-face={group.id}>
											{group.members.slice(0, 3).map(member => (
												<span key={member.id} className="gui-bot-room-ghost-face">
													<AgentAvatar
														state={group.busyBotId === member.id ? "working" : "listening"}
														size={32}
														preset={faceOf(member).preset}
														seed={faceOf(member).seed}
														style={faceOf(member).style}
														ink={faceOf(member).faceColor}
														material={faceOf(member).material}
														tint={member.color}
														photoSrc={botPhotos[member.id]}
													/>
												</span>
											))}
										</span>
										{unreadRooms.has(group.id) ? (
											<span className="gui-bot-tile-unread" aria-label={t("agents.botsUnread")} />
										) : null}
									</span>
									<span className="gui-bot-tile-name">
										<span className="gui-bot-tile-name-text">{group.name}</span>
									</span>
									<span className="gui-agent-role-tag gui-bot-tile-role">{t("agents.groupsTitle")}</span>
								</button>
							);
						})}
						{/* The dragged bot PREVIEWS itself in this row while a pin would
						 *  land here: the tile row IS the pinned zone, so the drop has to
						 *  show what it will add rather than a box describing it. The
						 *  preview carries the real face, name, and role tag, dimmed, and takes no
						 *  pointer events so the drop still reaches the zone behind it. */}
						{canPinBot && drag !== null && (
							<div className="gui-bot-tile gui-bot-tile--ghost" data-bot-ghost={drag.id} aria-hidden="true">
								<span className="gui-bot-tile-mark">
									<span className="gui-bot-tile-face" style={faceBoxStyle(drag)}>
										<AgentAvatar
											state={botFaceState(drag.activity)}
											signals={botFaceSignals(drag.activity)}
											pinnedMood={drag.defaultMood}
											badge={drag.main === true ? "crown" : undefined}
											size={64}
											preset={faceOf(drag).preset}
											seed={faceOf(drag).seed}
											style={faceOf(drag).style}
											ink={faceOf(drag).faceColor}
											material={faceOf(drag).material}
											tint={drag.color}
											photoSrc={botPhotos[drag.id]}
										/>
									</span>
								</span>
								<span className="gui-bot-tile-name">
									<span className="gui-bot-tile-name-text">{drag.name}</span>
								</span>
								{drag.title?.trim() ? (
									<span className="gui-agent-role-tag gui-bot-tile-role">{drag.title.trim()}</span>
								) : null}
							</div>
						)}
						{/* A room drag previews the pinned room tile in the exact same box. */}
						{canPinGroup && dragGroup !== null && (
							<div
								className="gui-bot-tile gui-bot-tile--ghost gui-bot-tile--room-ghost"
								data-group-ghost={dragGroup.id}
								aria-hidden="true"
							>
								<span className="gui-bot-tile-mark">
									<span className="gui-bot-tile-face gui-bot-room-ghost-faces">
										{dragGroup.members.slice(0, 3).map(member => (
											<span key={member.id} className="gui-bot-room-ghost-face">
												<AgentAvatar
													state="listening"
													size={32}
													preset={faceOf(member).preset}
													seed={faceOf(member).seed}
													style={faceOf(member).style}
													ink={faceOf(member).faceColor}
													material={faceOf(member).material}
													tint={member.color}
													photoSrc={botPhotos[member.id]}
												/>
											</span>
										))}
									</span>
								</span>
								<span className="gui-bot-tile-name">
									<span className="gui-bot-tile-name-text">{dragGroup.name}</span>
								</span>
								<span className="gui-agent-role-tag gui-bot-tile-role">{t("agents.groupsTitle")}</span>
							</div>
						)}
					</div>
				</HeightMorph>
				{/* Rooms read as their own section, above the bots: a room is not a
				 *  bot with extra members, it is a different thing to open — one
				 *  shared timeline rather than one identity's conversation. */}
				{/* Rooms are listed; a DIRECT room is not. Pinned rooms live in the
				 *  pinned tile grid above rather than duplicating here. */}
				{listRooms.length > 0 && (
					<div className="gui-side-panel-section gui-bot-rooms" role="group" aria-label={t("agents.groupsTitle")}>
						<div className="gui-side-panel-section-title gui-bot-section-title">
							<span>{t("agents.groupsTitle")}</span>
							<span className="gui-side-panel-count">{listRooms.length}</span>
						</div>
						{listRooms.map(group => {
							const active = group.id === activeGroupId;
							return (
								<div
									key={group.id}
									role="button"
									tabIndex={0}
									data-group-id={group.id}
									aria-current={active ? "true" : undefined}
									className={`gui-side-panel-row gui-bot-row${active ? " gui-side-panel-row--active" : ""}${dragGroup?.id === group.id ? " gui-bot-row--dragging" : ""}`}
									{...groupDragProps(group)}
									onClick={() => void openGroup(group)}
									onKeyDown={event => {
										if (event.key !== "Enter" && event.key !== " ") return;
										event.preventDefault();
										void openGroup(group);
									}}
									onContextMenu={event => {
										event.preventDefault();
										setMenu({ group, point: { x: event.clientX, y: event.clientY } });
									}}
								>
									{/* Face stack: the room is its members, and the stack says
									 *  so at a glance without listing every name. */}
									<span className="gui-group-faces" data-group-face={group.id} aria-hidden="true">
										{group.members.slice(0, 3).map(member => (
											<span key={member.id} className="gui-group-face">
												<AgentAvatar
													state={group.busyBotId === member.id ? "working" : "listening"}
													size={28}
													preset={faceOf(member).preset}
													seed={faceOf(member).seed}
													style={faceOf(member).style}
													ink={faceOf(member).faceColor}
													material={faceOf(member).material}
													tint={member.color}
													photoSrc={botPhotos[member.id]}
												/>
											</span>
										))}
									</span>
									<span className="gui-bot-row-text">
										<span className="gui-bot-row-name">
											{/* Same ellipsis label as a bot row: the name is one
											 *  nowrap line that yields width instead of wrapping
											 *  character-by-character and inflating the row at
											 *  the minimum panel width. */}
											<span className="gui-bot-row-name-text">{group.name}</span>
											{/* A direct chat is marked, not separate: it is the
											 *  same room entity with two members, and the mark
											 *  is what tells a person which one is private. */}
											{group.dm === true ? (
												<span className="gui-group-dm">{t("agents.groupsDirect")}</span>
											) : null}
										</span>
										<span className="gui-bot-row-activity">
											{group.busyBotId
												? t("agents.groupsSpeaking", {
														name: group.members.find(member => member.id === group.busyBotId)?.name ?? "",
													})
												: group.activity === null || group.activity === undefined
													? groupRouteLabel(group)
													: group.activity.working
														? t("agents.botsWorking")
														: group.activity.text}
										</span>
									</span>
									{/* A room carries the same single trigger a bot does: the lane
									 *  keeps one shape for "this row has actions". It is a SIBLING
									 *  of the text column, not a child: the column stacks name over
									 *  preview, so a button inside it took a third line and pushed
									 *  the row to 70px — twice the bots around it. */}
									<span
										className="gui-bot-row-more"
										data-open={menuGroup?.id === group.id ? "true" : undefined}
									>
										<button
											type="button"
											className="gui-bot-row-verb"
											data-group-action="more"
											aria-haspopup="menu"
											aria-expanded={menuGroup?.id === group.id}
											aria-label={t("agents.botsMoreActions")}
											title={t("agents.botsMoreActions")}
											disabled={rpc === null || rpc === undefined || busy}
											onClick={event => {
												event.stopPropagation();
												const trigger = event.currentTarget;
												setMenu(previous =>
													previous !== null && "group" in previous && previous.group.id === group.id
														? null
														: { group, anchor: trigger },
												);
											}}
										>
											<svg viewBox="0 0 24 24" className="gui-bot-row-verb-icon" aria-hidden="true">
												<circle cx="5" cy="12" r="1.7" fill="currentColor" />
												<circle cx="12" cy="12" r="1.7" fill="currentColor" />
												<circle cx="19" cy="12" r="1.7" fill="currentColor" />
											</svg>
										</button>
									</span>
									{/* Same dot as a bot's row: a shared timeline can have lines
									 *  this client has not read, and the mark means the same
									 *  thing here. */}
									{unreadRooms.has(group.id) ? (
										<span className="gui-bot-row-unread" aria-label={t("agents.botsUnread")} />
									) : null}
								</div>
							);
						})}
					</div>
				)}
				<div
					className={`gui-side-panel-section gui-bot-list${rows.length === 0 ? " gui-bot-list--empty" : ""}${canUnpin ? " gui-bot-list--armed" : ""}${dropZone === "list" ? " gui-bot-list--over" : ""}`}
					role="tablist"
					aria-label={t("agents.botsTitle")}
					data-bot-zone="list"
					{...zoneProps("list")}
				>
					{/* With every bot pinned this section has no rows, and a section
					 *  with no rows has no height — so the unpin drop target was a
					 *  zero-pixel line under the tiles and a drag down from them fell
					 *  through to the scroll box. The hint gives the zone a row's
					 *  worth of height once an unpin is actually possible, and says
					 *  what releasing there does; without a drag it stays absent. */}
					{rows.length === 0 && canUnpin && (
						<div className="gui-bot-list-hint" data-bot-unpin-hint>
							{t("agents.botsUnpinHint")}
						</div>
					)}
					{rowItems.map(item => {
						if (item.kind === "section") {
							return renderSectionHeader(item.section, item.count, item.collapsed);
						}
						if (item.kind === "default") {
							return (
								<div
									key="bot-group-default"
									className={`gui-side-panel-section-title gui-bot-section-title${sectionArmed(null) ? " gui-bot-section-title--armed" : ""}${sectionOver(null) ? " gui-bot-section-title--over" : ""}`}
									data-bot-group="unsectioned"
									{...sectionDropProps(null)}
								>
									<span>{t("agents.botsTitle")}</span>
									<span className="gui-side-panel-count">{item.count}</span>
								</div>
							);
						}
						const bot = item.bot;
						const botStatus = botStatusKind(bot.activity);
						const subtitle = rowSubtitle(bot) || t("agents.botsNoActivity");
						const waitingParts = botWaitingParts(bot.activity, Date.now());
						return (
							<div
								key={bot.livesOnHostId ? `${bot.livesOnHostId}:${bot.id}` : bot.id}
								role="tab"
								tabIndex={0}
								data-bot-id={bot.id}
								data-bot-status={botStatus}
								aria-selected={bot.id === activeBotId}
								className={`gui-side-panel-row gui-bot-row${bot.id === activeBotId ? " gui-side-panel-row--active" : ""}${dragBotId === bot.id ? " gui-bot-row--dragging" : ""}`}
								{...dragProps(bot)}
								onClick={() => {
									setSelectedId(bot.id);
									void openBot(bot);
								}}
								// A div cannot lean on the browser's own activation, so the
								// two keys that activate a button are handled here — the row
								// behaves as the tab it claims to be.
								onKeyDown={event => {
									if (event.key !== "Enter" && event.key !== " ") return;
									event.preventDefault();
									setSelectedId(bot.id);
									void openBot(bot);
								}}
								// Right-click is the reference's second route to the same
								// actions (DS Bot's rows carry no buttons at all), and it
								// works without revealing anything on hover.
								onContextMenu={event => {
									event.preventDefault();
									setSelectedId(bot.id);
									setMenu({ bot, point: { x: event.clientX, y: event.clientY } });
								}}
							>
								{/* The same state-aware avatar the chat draws, seeded on the
								 *  id so it never moves. It is one object across the lane and
								 *  the conversation, and its expression follows the bot's
								 *  state. Under the default orb preset every bot renders the
								 *  same sphere, so two bots called "Assistant" are told apart
								 *  by their names — the seeded presets (Aora, punk) differ by
								 *  face as well. */}
								<span
									className="gui-bot-row-face"
									data-bot-face={bot.id}
									style={faceBoxStyle(bot, { transition: true })}
									aria-hidden="true"
								>
									<AgentAvatar
										state={botFaceState(bot.activity, unread.has(bot.id))}
										signals={botFaceSignals(bot.activity)}
										pinnedMood={bot.defaultMood}
										badge={bot.main === true ? "crown" : undefined}
										modelBadge={bot.model}
										size={46}
										preset={faceOf(bot).preset}
										seed={faceOf(bot).seed}
										style={faceOf(bot).style}
										ink={faceOf(bot).faceColor}
										material={faceOf(bot).material}
										tint={bot.color}
										photoSrc={botPhotos[bot.id]}
									/>
								</span>
								<span className="gui-bot-row-text">
									{/* Name, then the role label when the identity carries one. The
									 *  title is data now (bot.title), not the first line of the
									 *  identity note, so the row can show it without editorial
									 *  guessing. */}
									<span className="gui-bot-row-name">
										<span className="gui-bot-row-name-text">{bot.name}</span>
										<BotEngineBadge engine={bot.engine} />
										{botAcpRuntimeIndicator(bot.engine, bot.activity?.working === true)}
										{bot.livesOnHostLabel ? (
											<span className="gui-bot-row-host" data-bot-lives-on={bot.livesOnHostId}>
												{bot.livesOnHostLabel}
											</span>
										) : null}
										{bot.title ? <span className="gui-bot-row-title">{bot.title}</span> : null}
										{bot.private === true ? (
											<span className="gui-bot-row-private">{t("agents.botsPrivate")}</span>
										) : null}
										{bot.main === true ? (
											<span className="gui-bot-row-main">{t("agents.botsMain")}</span>
										) : null}
									</span>
									{/* What it last did, one line, truncated: the reference's
									 *  rows answer "which bot do I want" before opening one.
									 *  A bot that has never spoken falls back to what it is
									 *  FOR — "no messages yet" is a placeholder where the
									 *  person's own sentence belongs. */}
									<span
										className={`gui-bot-row-activity${botStatus === "waiting" ? " gui-bot-row-activity--waiting" : ""}`}
										data-bot-activity={botStatus}
									>
										{waitingParts ? (
											<>
												<span className="gui-bot-row-wait-label">{waitingParts.label}</span>
												{waitingParts.time ? (
													<>
														{" "}
														<span className="gui-bot-row-wait-time">{waitingParts.time}</span>
													</>
												) : null}
											</>
										) : (
											subtitle
										)}
									</span>
								</span>
								{/* ONE trigger, revealed on hover or keyboard focus. The actions
								 *  themselves live in a floating menu; a row carrying four
								 *  inline verbs read as a toolbar, which is the shape this lane
								 *  exists to avoid. */}
								<span className="gui-bot-row-more" data-open={menuBot?.id === bot.id ? "true" : undefined}>
									<button
										type="button"
										className="gui-bot-row-verb"
										data-bot-action="more"
										aria-haspopup="menu"
										aria-expanded={menuBot?.id === bot.id}
										aria-label={t("agents.botsMoreActions")}
										title={t("agents.botsMoreActions")}
										disabled={rpc === null || rpc === undefined || busy}
										onClick={event => {
											event.stopPropagation();
											setSelectedId(bot.id);
											// Capture the element BEFORE the update: `currentTarget` is
											// nulled once dispatch ends, so reading it inside the updater
											// left the menu without an anchor, and it never positioned.
											const trigger = event.currentTarget;
											setMenu(previous =>
												previous !== null && "bot" in previous && previous.bot.id === bot.id
													? null
													: { bot, anchor: trigger },
											);
										}}
									>
										<svg viewBox="0 0 24 24" className="gui-bot-row-verb-icon" aria-hidden="true">
											<circle cx="5" cy="12" r="1.7" fill="currentColor" />
											<circle cx="12" cy="12" r="1.7" fill="currentColor" />
											<circle cx="19" cy="12" r="1.7" fill="currentColor" />
										</svg>
									</button>
								</span>
								{/* Unread: something arrived that this client has not looked
								 *  at. A dot rather than a count — the row is one line, and
								 *  "how many" is not a question a conversation can answer. */}
								{unread.has(bot.id) ? (
									<span className="gui-bot-row-unread" aria-label={t("agents.botsUnread")} />
								) : null}
							</div>
						);
					})}
				</div>
			</>
		);
	};

	// Capsule form (the reference bot capsule): ONLY the pill rests at the
	// seat — the current bot's face + chevron. Hovering it morphs open the
	// full bot list as a floating card anchored under the pill (search, rows,
	// create/import/show-full); there is no faces column parked behind the
	// card, so capsule and list never read as two panels side by side. With
	// no bot yet the pill has nothing to carry, so the create "+" rests there
	// instead. Rooms live in the full panel/tests below via show-full.
	if (collapsed) {
		const allBots = bots ?? [];
		const pillBot =
			allBots.find(bot => bot.id === selectedId) ?? allBots.find(bot => bot.main === true) ?? allBots[0];
		const capsuleFiltered = capsuleQuery.trim()
			? allBots.filter(bot =>
					`${bot.name} ${bot.title ?? ""} ${bot.purpose ?? ""}`
						.toLowerCase()
						.includes(capsuleQuery.trim().toLowerCase()),
				)
			: allBots;
		return (
			<aside
				className="gui-pane-side gui-pane-side--immersive gui-pane-side--collapsed gui-contributed-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
				style={{ width: "var(--gui-side-capsule-w)" }}
				aria-label={t("agents.botsTitle")}
				onMouseLeave={() => closeCapsuleSoon()}
			>
				<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
				<div className="gui-side-capsule">
					<span className="gui-sidebar-toggle-seat" aria-hidden="true" />
					{pillBot ? (
						<button
							type="button"
							ref={capsulePillRef}
							className="gui-bot-capsule-pill"
							data-bot-capsule-pill=""
							title={pillBot.name}
							aria-label={pillBot.name}
							aria-expanded={capsuleCardOpen}
							onMouseEnter={openCapsuleCard}
							onClick={() => (capsuleCardOpen ? setCapsuleCardOpen(false) : openCapsuleCard())}
						>
							<AgentAvatar
								state={botFaceState(pillBot.activity, unread.has(pillBot.id))}
								signals={botFaceSignals(pillBot.activity)}
								pinnedMood={pillBot.defaultMood}
								badge={pillBot.main === true ? "crown" : undefined}
								size={28}
								preset={faceOf(pillBot).preset}
								seed={faceOf(pillBot).seed}
								style={faceOf(pillBot).style}
								ink={faceOf(pillBot).faceColor}
								material={faceOf(pillBot).material}
								tint={pillBot.color}
								photoSrc={botPhotos[pillBot.id]}
							/>
							<svg viewBox="0 0 24 24" aria-hidden="true" className="gui-bot-capsule-chevron">
								<path
									d="M6 9l6 6 6-6"
									fill="none"
									stroke="currentColor"
									strokeWidth="1.8"
									strokeLinecap="round"
									strokeLinejoin="round"
								/>
							</svg>
						</button>
					) : null}
					{pillBot ? null : (
						<button
							type="button"
							className="gui-bot-add"
							data-bot-action="create"
							aria-label={t("agents.botsCreate")}
							title={t("agents.botsCreate")}
							disabled={rpc === null || rpc === undefined || busy}
							onClick={() => create()}
						>
							+
						</button>
					)}
				</div>
				{capsuleCardOpen ? (
					<div
						className="gui-bot-capsule-card"
						data-enter={capsuleCardEntered ? "true" : undefined}
						style={{ left: capsuleCardPos.left, top: capsuleCardPos.top }}
						role="dialog"
						aria-label={t("agents.botsTitle")}
						data-bot-capsule-card=""
						onMouseEnter={openCapsuleCard}
						onMouseLeave={() => closeCapsuleSoon()}
					>
						<input
							className="gui-input gui-bot-capsule-search"
							value={capsuleQuery}
							placeholder={t("agents.botsSearch")}
							aria-label={t("agents.botsSearch")}
							data-bot-capsule-search=""
							onChange={event => setCapsuleQuery(event.target.value)}
						/>
						<div className="gui-bot-capsule-rows">
							{capsuleFiltered.map(bot => (
								<button
									key={bot.id}
									type="button"
									className="gui-bot-capsule-row"
									data-bot-capsule-row={bot.id}
									onClick={() => {
										setSelectedId(bot.id);
										setCapsuleCardOpen(false);
										void openBot(bot);
									}}
								>
									<span className="gui-bot-capsule-row-face" aria-hidden="true">
										<AgentAvatar
											state={botFaceState(bot.activity, unread.has(bot.id))}
											signals={botFaceSignals(bot.activity)}
											pinnedMood={bot.defaultMood}
											badge={bot.main === true ? "crown" : undefined}
											modelBadge={bot.model}
											size={32}
											preset={faceOf(bot).preset}
											seed={faceOf(bot).seed}
											style={faceOf(bot).style}
											ink={faceOf(bot).faceColor}
											material={faceOf(bot).material}
											tint={bot.color}
											photoSrc={botPhotos[bot.id]}
										/>
									</span>
									<span className="gui-bot-capsule-row-text">
										<span className="gui-bot-capsule-row-name">{bot.name}</span>
										<span className="gui-bot-capsule-row-preview">{rowSubtitle(bot)}</span>
									</span>
								</button>
							))}
						</div>
						<div className="gui-bot-capsule-actions">
							<button
								type="button"
								className="gui-bot-capsule-action"
								data-bot-capsule-create=""
								disabled={rpc === null || rpc === undefined || busy}
								onClick={() => {
									setCapsuleCardOpen(false);
									create();
								}}
							>
								<span aria-hidden="true">+</span> {t("agents.botsCreate")}
							</button>
							<button
								type="button"
								className="gui-bot-capsule-action"
								data-bot-capsule-import=""
								disabled={rpc === null || rpc === undefined || busy}
								onClick={() => {
									setCapsuleCardOpen(false);
									void importBot();
								}}
							>
								{t("agents.botsImport")}
							</button>
							{onExpandPanel ? (
								<button
									type="button"
									className="gui-bot-capsule-action"
									data-bot-capsule-expand=""
									onClick={() => {
										setCapsuleCardOpen(false);
										onExpandPanel();
									}}
								>
									{t("agents.botsShowFullList")}
								</button>
							) : null}
						</div>
					</div>
				) : null}
			</aside>
		);
	}

	const hiddenActiveDrag = dragging ?? draggingRef.current;
	const hiddenPendingBotId = hiddenActiveDrag?.kind === "bot" ? hiddenActiveDrag.id : (pendingPin?.id ?? null);
	const hiddenDragBot =
		hiddenPendingBotId === null ? null : ((bots ?? []).find(bot => bot.id === hiddenPendingBotId) ?? null);
	const hiddenDragGroup =
		hiddenActiveDrag?.kind === "group" ? (rooms.find(group => group.id === hiddenActiveDrag.id) ?? null) : null;
	const hiddenCanHide =
		(hiddenDragBot !== null && dropHiddenChange(hiddenDragBot) !== null) ||
		(hiddenDragGroup !== null && dropRoomHiddenChange(hiddenDragGroup) !== null);

	return (
		<aside
			ref={flipRootRef}
			className="gui-pane-side gui-pane-side--immersive gui-contributed-slot gui-side-panel flex h-full flex-shrink-0 flex-col overflow-hidden"
			aria-label={t("agents.botsTitle")}
		>
			<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
			{/* No primary button: selecting a bot IS opening its conversation, so
			 *  a "start chat" verb would ask the user to pick twice. The head
			 *  keeps one action — create — and the list carries the rest. */}
			<div className="gui-side-panel-head gui-bot-head">
				<span className="gui-bot-head-title">{t("agents.botsTitle")}</span>
				<div className="gui-bot-head-actions">
					<button
						type="button"
						className="gui-bot-add"
						data-bot-action="create"
						aria-label={t("agents.botsCreate")}
						title={t("agents.botsCreate")}
						aria-haspopup="menu"
						aria-expanded={menuCreate}
						disabled={rpc === null || rpc === undefined || busy}
						onClick={event => {
							// One "+" that opens the ways to get a bot, the reference's
							// shape. Putting 从文件导入 only on the first-run screen left it
							// unreachable the moment a bot existed, which is the opposite of
							// what an import is for.
							const trigger = event.currentTarget;
							setMenu(previous =>
								previous !== null && "create" in previous ? null : { create: true, anchor: trigger },
							);
						}}
					>
						+
					</button>
					{/* A room is a second kind of thing to create, and it had no entry
					 *  at all once the lane held a bot: the only way to make one was the
					 *  empty state's link, which disappears with the first bot. */}
					<button
						type="button"
						className="gui-bot-add"
						data-bot-action="create-room"
						aria-label={t("agents.groupsCreate")}
						// A disabled create with no reason reads as a dead button —
						// the two-bot floor is the daemon's rule, so say it where
						// the eye already is instead of only in the toast that a
						// click here can never reach.
						title={(bots ?? []).length < 2 ? t("agents.groupsCreateNeedsTwo") : t("agents.groupsCreate")}
						disabled={rpc === null || rpc === undefined || busy || (bots ?? []).length < 2}
						onClick={() => openCreateGroup()}
					>
						{/* A room glyph, not a second plus: two identical "+" buttons would
						 *  be a guess. Inlined because a compiled plugin cannot resolve the
						 *  host's icon components. */}
						<svg viewBox="0 0 24 24" aria-hidden="true">
							<path
								d="M4 6.5h16v10a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5z"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.6"
								strokeLinejoin="round"
							/>
							<path
								d="M4 6.5 12 3l8 3.5"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.6"
								strokeLinejoin="round"
							/>
						</svg>
					</button>
				</div>
			</div>
			{/* Search sits below the actions and above the list, like the task
			 *  center's filter row: it narrows what is already there rather than
			 *  being another action. Hidden when there is nothing to search. */}
			{/* Rooms are searchable too, so one bot beside several rooms still
			 *  needs the field: counting only bots hid it exactly when the list
			 *  was long. */}
			{(bots ?? []).length + rooms.length > 1 && (
				// The one shared search field, compact in this narrow lane. It used
				// to be a hand-rolled box with a text glyph for a magnifier — a
				// fourth search surface with its own height and fill, which is
				// exactly the drift the shared component exists to prevent.
				<div className="gui-side-panel-search gui-bot-lane-search">
					<SearchField
						size="compact"
						value={query}
						onChange={setQuery}
						placeholder={t("agents.botsSearch")}
						ariaLabel={t("agents.botsSearch")}
						className="gui-bot-lane-search-field"
					/>
				</div>
			)}
			{/* A failed refresh over rows already shown must say so: silent
			 * staleness reads as current truth. The error state replaces the
			 * list only when there are no rows at all (renderBody). */}
			{bots !== null && loadError !== null ? (
				<div className="gui-bot-stale-note" role="alert">
					<span>{t("agents.botsLoadFailed")}</span>
					<button
						type="button"
						className="gui-btn gui-btn--small"
						onClick={() => setReloadToken(token => token + 1)}
					>
						{t("settings.sessionManager.retry")}
					</button>
				</div>
			) : null}
			{roomSettingsFor !== null ? (
				<RoomSettingsPane
					rpc={rpc ?? null}
					room={roomSettingsFor}
					bots={(bots ?? []).map(bot => ({ id: bot.id, name: bot.name, avatar: bot.avatar, color: bot.color }))}
					onClose={() => setRoomSettingsFor(null)}
					onSaved={next => {
						// The list is polled; apply the room's own write here so the row
						// does not lag behind the dialog that just closed.
						setGroups(previous => previous.map(group => (group.id === next.id ? { ...group, ...next } : group)));
					}}
					// The roster is a way into a member's own conversation, the
					// reference's member-row action. The pane stays open behind it.
					onOpenBot={botId => {
						const member = (bots ?? []).find(bot => bot.id === botId);
						if (member) void openBot(member);
					}}
				/>
			) : null}
			<CreateRoomDialog
				open={creatingGroup}
				candidates={(bots ?? []).map(bot => ({ id: bot.id, name: bot.name, avatar: bot.avatar, color: bot.color }))}
				busy={busy}
				onClose={() => setCreatingGroup(false)}
				onCreate={input => void createGroup(input)}
			/>
			<ReplaceMainDialog
				open={replacingMain}
				candidates={(bots ?? [])
					.filter(bot => bot.main !== true)
					.map(bot => ({
						id: bot.id,
						name: bot.name,
						title: bot.title,
						avatar: bot.avatar,
						color: bot.color,
						photoSrc: botPhotos[bot.id],
					}))}
				busy={busy}
				onClose={() => setReplacingMain(false)}
				onPick={candidate => {
					const target = (bots ?? []).find(bot => bot.id === candidate.id);
					setReplacingMain(false);
					if (target) void setMain(target, true);
				}}
			/>
			<DuplicateBotDialog
				open={duplicatingBot !== null}
				source={
					duplicatingBot
						? {
								id: duplicatingBot.id,
								name: duplicatingBot.name,
								title: duplicatingBot.title,
								avatar: duplicatingBot.avatar,
								color: duplicatingBot.color,
								photoSrc: botPhotos[duplicatingBot.id],
							}
						: null
				}
				existingNames={(bots ?? []).map(bot => bot.name)}
				busy={busy}
				onClose={() => setDuplicatingBot(null)}
				onConfirm={input => {
					if (duplicatingBot) void duplicate(duplicatingBot, input);
				}}
			/>
			<BotSettingsDialog
				rpc={rpc ?? null}
				bot={settingsFor}
				// A bot that is not in the list has not been written yet: this dialog
				// is the create step, and its commit button must be live.
				draft={settingsFor !== null && !(bots ?? []).some(bot => bot.id === settingsFor.id)}
				mainCount={(bots ?? []).filter(bot => bot.main === true).length}
				open={settingsFor !== null}
				onClose={() => setSettingsFor(null)}
				onOpenSession={onOpenSession}
				onSaved={identity => {
					// The list is polled, so the dialog's own write is applied here
					// to avoid a visible lag before the row catches up. A row that
					// was not in the list yet is a bot the dialog just created.
					setBots(previous => {
						if (!previous) return previous;
						const known = previous.some(bot => bot.id === identity.id);
						return known
							? previous.map(bot => (bot.id === identity.id ? { ...bot, ...identity } : bot))
							: [...previous, { ...identity, activity: null }];
					});
					// A bot that did not exist before this save is a creation, and the
					// reference announces one by opening it; the first bot also
					// becomes the main one, since its owner has already chosen it.
					if (!(bots ?? []).some(bot => bot.id === identity.id) && rpc) {
						if ((bots ?? []).length === 0) void setMainBot(rpc, identity.id, true).catch(() => {});
						setReloadToken(token => token + 1);
						setSelectedId(identity.id);
						setStartedId(null);
						void startBotChat(rpc, identity.id)
							.then(sessionId => {
								if (onOpenSession) onOpenSession(sessionId);
								else setStartedId({ kind: "bot", id: identity.id });
							})
							.catch(error => {
								pushActionToast({
									kind: "error",
									message: t("agents.botsStartFailed"),
									details: errorText(error),
								});
							});
					}
				}}
			/>
			{/* One menu for the lane, portal-placed by the host's floating-menu
			 *  helper: the panel's own `overflow: hidden` would clip it, and the
			 *  helper already owns the "one popup open" rule and the viewport flip. */}
			{/* One menu for the lane, portal-placed by the host's floating-menu
			 *  helper: the panel's own `overflow: hidden` would clip it, and the
			 *  helper already owns the "one popup open" rule and the viewport flip.
			 *  A room and a bot share the popup; their items differ. */}
			{/* Settled-hover preview card: name plus the latest activity text
			 *  the row already carries (no extra read), falling back to a
			 *  status word when the bot has not spoken. Rendered through the
			 *  floating portal anchored to the tile — inside the tile button
			 *  it was clipped by the tiles grid's own scroll box. */}
			{previewBot !== null
				? previewApi.renderMenu(
						<span className="gui-bot-tile-preview" data-bot-tile-preview="" role="tooltip">
							<span className="gui-bot-tile-preview-name">{previewBot.name}</span>
							{previewBot.activity?.text?.trim() ? (
								<span className="gui-bot-tile-preview-text">{previewBot.activity.text}</span>
							) : (
								<span className="gui-bot-tile-preview-status">
									{previewBot.activity?.working === true
										? t("agents.botsWorking")
										: unread.has(previewBot.id)
											? t("agents.botsUnread")
											: previewBot.main === true
												? t("agents.botsMain")
												: (previewBot.title?.trim() ?? "")}
								</span>
							)}
						</span>,
					)
				: null}
			{menu !== null
				? menuApi.renderMenu(
						menuCreate ? (
							<>
								<button
									type="button"
									className="gui-menu-item"
									data-bot-action="menu-create"
									onClick={() => {
										setMenu(null);
										void create();
									}}
								>
									{t("agents.botsCreate")}
								</button>
								<button
									type="button"
									className="gui-menu-item"
									data-bot-action="menu-import"
									onClick={() => {
										setMenu(null);
										void importBot();
									}}
								>
									{t("agents.botsImport")}
								</button>
								<button
									type="button"
									className="gui-menu-item"
									data-bot-action="menu-create-section"
									onClick={() => {
										setMenu(null);
										void createSection();
									}}
								>
									{t("agents.botsNewSection")}
								</button>
							</>
						) : menuBot !== null ? (
							<>
								<button
									type="button"
									className="gui-menu-item"
									data-bot-action="menu-pin"
									onClick={() => {
										const target = menuBot;
										setMenu(null);
										void setPinned(target, target.pinned !== true);
									}}
								>
									{menuBot.pinned === true ? t("agents.botsUnpin") : t("agents.botsPin")}
								</button>
								{menuBot.main === true ? (
									/* Replace, not unset: the floor keeps one main bot, so the
									 *  current main hands the mark to another bot in one dialog
									 *  pick (local home only — remote homes manage main on their own host). */
									!menuBot.livesOnHostId &&
									(bots ?? []).filter(bot => !bot.livesOnHostId && bot.main !== true).length > 0 ? (
										<>
											<div className="gui-bot-menu-sep" />
											<button
												type="button"
												className="gui-menu-item"
												data-bot-action="menu-replace-main"
												onClick={() => {
													setMenu(null);
													setReplacingMain(true);
												}}
											>
												{t("agents.botsReplaceMain")}
											</button>
										</>
									) : null
								) : (
									<button
										type="button"
										className="gui-menu-item"
										data-bot-action="menu-main"
										onClick={() => {
											const target = menuBot;
											setMenu(null);
											void setMain(target, true);
										}}
									>
										{t("agents.botsSetMain")}
									</button>
								)}
								{unread.has(menuBot.id) ? (
									<button
										type="button"
										className="gui-menu-item"
										data-bot-action="menu-read"
										onClick={() => {
											const target = menuBot;
											setMenu(null);
											markBotRead(target);
										}}
									>
										{t("agents.botsMarkRead")}
									</button>
								) : (
									<button
										type="button"
										className="gui-menu-item"
										data-bot-action="menu-unread"
										onClick={() => {
											const target = menuBot;
											setMenu(null);
											markBotUnread(target);
										}}
									>
										{t("agents.botsMarkUnread")}
									</button>
								)}
								{menuBot.currentSessionId ? (
									<>
										<button
											type="button"
											className="gui-menu-item"
											data-bot-action="menu-mini"
											onClick={() => {
												const target = menuBot;
												setMenu(null);
												const sessionId = target.currentSessionId;
												if (!sessionId) return;
												void openMiniChat(sessionId).then(ok => {
													if (!ok) void openBot(target);
												});
											}}
										>
											{t("general.openMiniChat")}
										</button>
										<button
											type="button"
											className="gui-menu-item"
											data-bot-action="menu-copy-session"
											onClick={() => {
												const target = menuBot;
												setMenu(null);
												const sessionId = target.currentSessionId;
												if (!sessionId) return;
												void copyToClipboard(sessionId).then(ok => {
													pushActionToast({
														kind: ok ? "success" : "error",
														message: ok
															? t("agents.botsConversationIdCopied")
															: t("agents.botsCopyConversationIdFailed"),
													});
												});
											}}
										>
											{t("agents.botsCopyConversationId")}
										</button>
									</>
								) : null}
								{/* Placement actions stay together — the same pair the settings
								 *  dialog groups under "In the list". The main bot offers no
								 *  hide: it is how the lane opens. */}
								{menuBot.main === true ? null : (
									<button
										type="button"
										className="gui-menu-item"
										data-bot-action="menu-hide"
										title={t("agents.botsHideHint")}
										onClick={() => {
											const target = menuBot;
											const hidden = target.hidden !== true;
											setMenu(null);
											void hide(target, hidden);
										}}
									>
										{menuBot.hidden === true ? t("agents.botsUnhide") : t("agents.botsHide")}
									</button>
								)}
								{/* Section placement stays with the other placement verbs and
								 *  follows the reference's move surface: a "Move to section"
								 *  list whose sections are checkable (the current one carries
								 *  the check, clicking it takes the bot out), a direct "new
								 *  section…" entry — the only entry when no section exists —
								 *  and an explicit remove when the bot currently sits in one. */}
								<div className="gui-bot-menu-sep" />
								{!menuBot.livesOnHostId ? (
									<>
										{sections.length > 0 ? (
											<>
												<div className="gui-bot-menu-label" role="presentation">
													{t("agents.botsMoveToSectionLabel")}
												</div>
												{sections.map(section => {
													const mine = section.botIds.includes(menuBot.id);
													return (
														<button
															key={section.id}
															type="button"
															role="menuitemcheckbox"
															aria-checked={mine}
															className="gui-menu-item gui-bot-menu-section"
															data-bot-action="menu-move-section"
															data-bot-section-target={section.id}
															onClick={() => {
																const target = menuBot;
																setMenu(null);
																void moveBotToSection(target.id, mine ? null : section.id);
															}}
														>
															<span
																className="gui-menu-check"
																data-checked={mine ? "true" : undefined}
																aria-hidden="true"
															>
																{mine ? (
																	<svg viewBox="0 0 24 24" width="13" height="13">
																		<path
																			d="M5 12.5l4.2 4.2L19 7"
																			fill="none"
																			stroke="currentColor"
																			strokeWidth="2.2"
																			strokeLinecap="round"
																			strokeLinejoin="round"
																		/>
																	</svg>
																) : null}
															</span>
															<span className="gui-menu-label">{section.name}</span>
														</button>
													);
												})}
												<div className="gui-bot-menu-sep" />
												{menuBotSection !== null ? (
													<button
														type="button"
														className="gui-menu-item"
														data-bot-action="menu-unsection"
														onClick={() => {
															const target = menuBot;
															setMenu(null);
															void moveBotToSection(target.id, null);
														}}
													>
														<span className="gui-menu-label">{t("agents.botsUnsection")}</span>
													</button>
												) : null}
											</>
										) : null}
										<button
											type="button"
											className="gui-menu-item"
											data-bot-action="menu-move-new-section"
											onClick={() => {
												const target = menuBot;
												setMenu(null);
												void moveBotToNewSection(target.id);
											}}
										>
											<span className="gui-menu-plus" aria-hidden="true">
												＋
											</span>
											<span className="gui-menu-label">{t("agents.botsMoveToNewSection")}</span>
										</button>
									</>
								) : null}
								{/* The mirror of 从文件导入: a bot could come in and never go
								 *  out. It sits with the other identity facts, above settings. */}
								{(() => {
									if (!multiHost?.onMigrateBot || !multiHost.localHostId) return null;
									const localId = multiHost.localHostId;
									const localLabel = multiHost.localHostLabel ?? t("general.local");
									const candidateRemotes = multiHost.migrationTargets ?? multiHost.hosts;
									const dests: Array<{ id: string; label: string }> = menuBot.livesOnHostId
										? [
												{ id: localId, label: localLabel },
												...candidateRemotes
													.filter(h => h.id !== menuBot.livesOnHostId)
													.map(h => ({ id: h.id, label: h.label })),
											]
										: candidateRemotes.map(h => ({ id: h.id, label: h.label }));
									if (dests.length === 0) return null;
									return (
										<>
											<div className="gui-bot-menu-sep" />
											{dests.map(dest => (
												<button
													key={`migrate:${dest.id}`}
													type="button"
													className="gui-menu-item"
													data-bot-action="menu-migrate"
													data-bot-migrate-target={dest.id}
													onClick={() => {
														const target = menuBot;
														setMenu(null);
														void migrateBot(target, dest);
													}}
												>
													{t("agents.botsMoveToHost", { host: dest.label })}
												</button>
											))}
										</>
									);
								})()}
								<button
									type="button"
									className="gui-menu-item"
									data-bot-action="menu-export"
									onClick={() => {
										const target = menuBot;
										setMenu(null);
										void exportBot(target);
									}}
								>
									{t("agents.botsExport")}
								</button>
								{!menuBot.livesOnHostId ? (
									<>
										<button
											type="button"
											className="gui-menu-item"
											data-bot-action="menu-settings"
											onClick={() => {
												const target = menuBot;
												setMenu(null);
												// Existing bots are edited in Settings → Bot
												// (the shared manage pane), never this modal:
												// one management surface, three entries.
												openBotSettingsSection(target.id);
											}}
										>
											{t("agents.botsSettings")}
										</button>
										<button
											type="button"
											className="gui-menu-item"
											data-bot-action="menu-duplicate"
											disabled={menuBot.private === true}
											title={
												menuBot.private === true
													? t("agents.botsDuplicatePrivate")
													: t("agents.botsDuplicateHint")
											}
											onClick={() => {
												const target = menuBot;
												setMenu(null);
												if (target.private === true) {
													pushActionToast({ kind: "error", message: t("agents.botsDuplicatePrivate") });
													return;
												}
												setDuplicatingBot(target);
											}}
										>
											{t("agents.botsDuplicate")}
										</button>
									</>
								) : null}
								<button
									type="button"
									className="gui-menu-item"
									data-bot-action="menu-rename"
									onClick={() => {
										const target = menuBot;
										setMenu(null);
										void rename(target);
									}}
								>
									{t("settings.rename")}
								</button>
								{/* The main bot offers no delete, the reference's rule: the
								 *  bot the lane opens by default is not removed by reflex. */}
								{menuBot.main === true ? null : (
									<>
										<div className="gui-bot-menu-sep" />
										<button
											type="button"
											className="gui-menu-item gui-menu-item--danger"
											data-bot-action="menu-delete"
											onClick={() => {
												const target = menuBot;
												setMenu(null);
												void remove(target);
											}}
										>
											{t("agents.botsDelete")}
										</button>
									</>
								)}
							</>
						) : menuGroup !== null ? (
							<>
								<button
									type="button"
									className="gui-menu-item"
									data-group-action="menu-open"
									onClick={() => {
										const target = menuGroup;
										setMenu(null);
										void openGroup(target);
									}}
								>
									{t("agents.groupsOpen")}
								</button>
								<button
									type="button"
									className="gui-menu-item"
									data-group-action="menu-settings"
									onClick={() => {
										const target = menuGroup;
										setMenu(null);
										setRoomSettingsFor(target);
									}}
								>
									{t("agents.groupsSettings")}
								</button>
								{/* A room is placed the same way a bot is: the reference
								 *  pins one that is reached for, and `pinned` was already on
								 *  the identity with no way to set it. */}
								<button
									type="button"
									className="gui-menu-item"
									data-group-action="menu-pin"
									onClick={() => {
										const target = menuGroup;
										setMenu(null);
										void setRoomPinned(target, target.pinned !== true);
									}}
								>
									{menuGroup.pinned === true ? t("agents.botsUnpin") : t("agents.botsPin")}
								</button>
								{/* Hide is a lane preference, not a delete: the room leaves the
								 *  plain list at once and the search still finds it — the same
								 *  verb and rule as a bot row. A hidden room found through
								 *  search offers the way back ("在列表中显示"). */}
								<button
									type="button"
									className="gui-menu-item"
									data-group-action="menu-hide"
									title={t("agents.groupsHideHint")}
									onClick={() => {
										const target = menuGroup;
										const hidden = target.hidden !== true;
										setMenu(null);
										void setRoomHidden(target, hidden);
									}}
								>
									{menuGroup.hidden === true ? t("agents.botsUnhide") : t("agents.groupsHide")}
								</button>
								<div className="gui-bot-menu-sep" />
								<button
									type="button"
									className="gui-menu-item gui-menu-item--danger"
									data-group-action="menu-delete"
									onClick={() => {
										const target = menuGroup;
										setMenu(null);
										void removeGroup(target);
									}}
								>
									{t("agents.groupsDelete")}
								</button>
							</>
						) : menuSection !== null ? (
							<>
								<button
									type="button"
									className="gui-menu-item"
									data-section-action="menu-rename"
									onClick={() => {
										const target = menuSection;
										setMenu(null);
										void renameSection(target);
									}}
								>
									{t("settings.rename")}
								</button>
								{menuSectionIndex > 0 ? (
									<button
										type="button"
										className="gui-menu-item"
										data-section-action="menu-up"
										onClick={() => {
											const target = menuSection;
											setMenu(null);
											void moveSection(target, -1);
										}}
									>
										{t("agents.botsSectionMoveUp")}
									</button>
								) : null}
								{menuSectionIndex >= 0 && menuSectionIndex < sections.length - 1 ? (
									<button
										type="button"
										className="gui-menu-item"
										data-section-action="menu-down"
										onClick={() => {
											const target = menuSection;
											setMenu(null);
											void moveSection(target, 1);
										}}
									>
										{t("agents.botsSectionMoveDown")}
									</button>
								) : null}
								<div className="gui-bot-menu-sep" />
								<button
									type="button"
									className="gui-menu-item gui-menu-item--danger"
									data-section-action="menu-delete"
									onClick={() => {
										const target = menuSection;
										setMenu(null);
										void deleteSection(target);
									}}
								>
									{t("agents.botsSectionDelete")}
								</button>
							</>
						) : null,
					)
				: null}
			<div className="gui-side-panel-scroll">
				{renderBody()}
				{/* No host navigation (a slot mount receives only rpc): the session
				 * exists now, and 首页 owns the session list that opens it. */}
				{startedId !== null && (
					<div className="gui-side-panel-empty" role="status" data-bot-created-hint={startedId.kind}>
						<div className="gui-side-panel-empty-desc">
							{t(startedId.kind === "group" ? "agents.groupsCreatedHint" : "agents.botsCreatedHint")}
						</div>
					</div>
				)}
			</div>
			{/* Hide drop zone: only while a hideable bot or room is in flight
			 *  (hiddenCanHide). At rest the list runs to the panel foot; the
			 *  main bot and an already-hidden entry never surface this zone. It
			 *  stays outside the scrolling list and uses the same hide write as
			 *  the row menu; dragging end removes it again. */}
			{hiddenCanHide ? (
				<div
					className={`gui-bot-drop-hidden gui-bot-drop-hidden--armed${dropZone === "hidden" ? " gui-bot-drop-hidden--over" : ""}`}
					data-bot-zone="hidden"
					{...zoneProps("hidden")}
				>
					{hiddenDragGroup !== null ? t("agents.groupsDropToHide") : t("agents.botsDropToHide")}
				</div>
			) : null}
		</aside>
	);
}
