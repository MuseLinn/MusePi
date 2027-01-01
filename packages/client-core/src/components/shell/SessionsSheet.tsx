import { playSpark } from "@musepi/client-motion";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { Button, ScrollEdgeBlur, SearchField, useScrollShadow } from "@musepi/client-ui-primitives/client";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import {
	Archive,
	Check,
	CheckCheck,
	ChevronDown,
	ChevronRight,
	CircleUser,
	FolderPlus,
	GitBranch,
	Loader2,
	Mail,
	MailOpen,
	Pencil,
	Pin,
	PinOff,
	Server,
	Settings,
	SquarePen,
	Trash2,
	X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getLocaleSnapshot, t } from "../../i18n/index.js";
import { pushActionToast } from "../../lib/action-toast";
import { useBackLayer } from "../../lib/back-stack";
import { botFace, type BotFaceColor, type BotMaterial } from "../../lib/bot-face";
import { isPhotoAvatar, useBotPhotos } from "../../lib/bot-photo";
import { tintFromText } from "../../lib/bot-tints";
import type { SessionClient } from "../../lib/client";
import { type DragSample, isFlick, settleMs, velocityFrom } from "../../lib/drag-settle";
import { formatWhen, shortenPath } from "../../lib/format";
import { createThresholdHaptic } from "../../lib/haptic-moments";
import { haptic, hapticSemantic } from "../../lib/haptics";
import { isTopModal, useModalFocus } from "../../lib/modal-focus";
import type { RpcClient } from "../../lib/rpc";
import { useArchivedSessions } from "../../lib/session-archive";
import { useMobileSurface } from "../../lib/use-mobile-surface";
import { usePredictiveBack } from "../../lib/use-predictive-back";
import { ConfirmDialog } from "./ConfirmDialog";
import { PullToRefresh } from "./PullToRefresh";
import { Segmented } from "./Segmented";
import { laneOf, partitionByLane } from "./session-lane";
import "../../styles/mobile-split.css";

const KNOWN_AVATAR_PRESETS = AVATAR_PRESETS.map(preset => preset.id);

export type MobileLaneFilter = "all" | "workbench" | "bot";
export type MobileStatusFilter = "all" | "running" | "unread" | "failed" | "archived";

/** Format group member names with locale-appropriate conjunction punctuation. */
export function formatMemberList(names: readonly string[]): string {
	if (names.length === 0) return "";
	if (names.length === 1) return names[0]!;
	try {
		const fmt = new Intl.ListFormat(getLocaleSnapshot(), { style: "short", type: "conjunction" });
		return fmt.format(names);
	} catch {
		return names.join(", ");
	}
}

export interface NeedsMeItem {
	sessionId: string;
	title: string;
	kind: "approval" | "question";
}

function detectSessionAttention(session: WorkspaceSessionInfo): "approval" | "question" | null {
	const rec = session as WorkspaceSessionInfo & Record<string, unknown>;
	if (rec.needsApproval === true || rec.waitingApproval === true || rec.attention === "approval") return "approval";
	if (Array.isArray(rec.pendingApprovals) && rec.pendingApprovals.length > 0) return "approval";
	if (rec.needsAsk === true || rec.waitingAsk === true || rec.attention === "question") return "question";
	if (Array.isArray(rec.pendingAsks) && rec.pendingAsks.length > 0) return "question";
	return null;
}

/** Collect sessions awaiting user approval or question across directory metadata + live snapshot. */
export function collectNeedsMeItems(
	sessions: readonly WorkspaceSessionInfo[],
	external?: ReadonlyMap<string, "approval" | "question">,
	liveFocused?: { sessionId: string | null; hasApproval: boolean; hasQuestion: boolean },
): NeedsMeItem[] {
	const out: NeedsMeItem[] = [];
	const seen = new Set<string>();
	const titleOf = (session: WorkspaceSessionInfo): string =>
		session.owner && session.ownerName ? session.ownerName : session.title?.trim() || t("transcript.untitledSession");
	for (const session of sessions) {
		let kind = external?.get(session.id) ?? detectSessionAttention(session);
		if (!kind && liveFocused && liveFocused.sessionId === session.id) {
			if (liveFocused.hasApproval) kind = "approval";
			else if (liveFocused.hasQuestion) kind = "question";
		}
		if (!kind || seen.has(session.id)) continue;
		seen.add(session.id);
		out.push({ sessionId: session.id, title: titleOf(session), kind });
	}
	return out;
}

/** Shared Needs-Me attention triage strip shown atop SessionsSheet and MobileSplitSidebar. */
export function NeedsMeStrip({
	items,
	onJump,
}: {
	items: readonly NeedsMeItem[];
	onJump(sessionId: string): void;
}): ReactNode {
	if (items.length === 0) return null;
	return (
		<div className="ms-needsme" data-needsme-strip="" role="region" aria-label={t("general.needsMeTitle")}>
			<div className="ms-needsme-head">
				<span className="ms-needsme-title">{t("general.needsMeTitle")}</span>
				<span className="ms-needsme-count">{items.length}</span>
			</div>
			<div className="ms-needsme-list">
				{items.map(item => (
					<button
						key={item.sessionId}
						type="button"
						className={`ms-needsme-card ms-needsme-card--${item.kind}`}
						data-needsme-session={item.sessionId}
						onClick={() => {
							hapticSemantic("select");
							onJump(item.sessionId);
						}}
					>
						<span className="ms-needsme-kind">
							{item.kind === "approval" ? t("general.needsMeKindApproval") : t("general.needsMeKindQuestion")}
						</span>
						<span className="ms-needsme-name">{item.title}</span>
					</button>
				))}
			</div>
		</div>
	);
}

/** Partition visible sessions into top-level roots and collapsible children keyed by parentId. */
export function buildSessionTree(list: readonly WorkspaceSessionInfo[]): {
	roots: WorkspaceSessionInfo[];
	childrenByParent: Map<string, WorkspaceSessionInfo[]>;
} {
	const present = new Set(list.map(item => item.id));
	const roots: WorkspaceSessionInfo[] = [];
	const childrenByParent = new Map<string, WorkspaceSessionInfo[]>();
	for (const session of list) {
		const parentId = (session as WorkspaceSessionInfo & { parentId?: string | null }).parentId;
		if (parentId && parentId !== session.id && present.has(parentId)) {
			const bucket = childrenByParent.get(parentId) ?? [];
			bucket.push(session);
			childrenByParent.set(parentId, bucket);
		} else {
			roots.push(session);
		}
	}
	return { roots, childrenByParent };
}

export const PINNED_SESSIONS_KEY = "musepi.mobile.pinnedSessions.v1";
const PINNED_SESSIONS_EVENT = "musepi:pinned-sessions-changed";
export const SESSION_LONG_PRESS_MS = 450;
export const SWIPE_PIN_PX = 84;
export const SWIPE_THRESHOLD_PX = 52;

/** Apply smooth rubber-band damping beyond the swipe action bounds. */
export function rubberBandSwipe(raw: number, min: number, max: number): number {
	if (raw < min) return min + (raw - min) * 0.25;
	if (raw > max) return max + (raw - max) * 0.25;
	return raw;
}

function readPinnedSessionIds(): string[] {
	try {
		const raw = localStorage.getItem(PINNED_SESSIONS_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}

function writePinnedSessionIds(ids: readonly string[]): void {
	try {
		localStorage.setItem(PINNED_SESSIONS_KEY, JSON.stringify(ids));
	} catch {
		// storage unavailable
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(PINNED_SESSIONS_EVENT));
	}
}

/** Explicitly set pinned state locally and sync bot rows to daemon `bot.flags`. */
export function setSessionPinned(
	id: string,
	pinned: boolean,
	options?: { client?: SessionClient; session?: WorkspaceSessionInfo },
): boolean {
	const current = readPinnedSessionIds();
	const exists = current.includes(id);
	const next = pinned ? (exists ? current : [id, ...current]) : current.filter(item => item !== id);
	writePinnedSessionIds(next);
	const session = options?.session;
	if (options?.client && session?.owner?.kind === "bot") {
		void options.client.rpc("bot.flags", { id: session.owner.id, pinned }).catch(() => {
			// Best-effort daemon sync; local optimistic state remains.
		});
	}
	return pinned;
}

/** Shared pinned-session store synced across SessionsSheet, MobileSplitSidebar, and daemon `bot.flags`. */
export function usePinnedSessions(
	client?: SessionClient,
	sessions?: readonly WorkspaceSessionInfo[],
	laneIdentities?: readonly LaneIdentity[],
): {
	pinnedIds: ReadonlySet<string>;
	isPinned(id: string): boolean;
	togglePin(id: string, sessionOverride?: WorkspaceSessionInfo): boolean;
} {
	const [ids, setIds] = useState<string[]>(readPinnedSessionIds);
	useEffect(() => {
		const sync = (): void => setIds(readPinnedSessionIds());
		window.addEventListener(PINNED_SESSIONS_EVENT, sync);
		window.addEventListener("storage", sync);
		return () => {
			window.removeEventListener(PINNED_SESSIONS_EVENT, sync);
			window.removeEventListener("storage", sync);
		};
	}, []);
	const pinnedIds = useMemo(() => {
		const set = new Set(ids);
		if (sessions && laneIdentities) {
			const pinnedBots = new Set(
				laneIdentities.filter(item => item.kind === "bot" && item.pinned === true).map(item => item.id),
			);
			for (const session of sessions) {
				if (session.owner?.kind === "bot" && pinnedBots.has(session.owner.id)) {
					set.add(session.id);
				}
			}
		}
		return set;
	}, [ids, sessions, laneIdentities]);
	const isPinned = useCallback((id: string): boolean => pinnedIds.has(id), [pinnedIds]);
	const togglePin = useCallback(
		(id: string, sessionOverride?: WorkspaceSessionInfo): boolean => {
			const targetSession = sessionOverride ?? sessions?.find(item => item.id === id);
			const nextPinned = !pinnedIds.has(id);
			setSessionPinned(id, nextPinned, { client, session: targetSession });
			setIds(readPinnedSessionIds());
			return nextPinned;
		},
		[client, pinnedIds, sessions],
	);
	return { pinnedIds, isPinned, togglePin };
}

/** Crisp floating long-press / right-click context action menu for a session row (identity-aware). */
export function SessionContextMenu({
	session,
	pinned,
	unread = false,
	archived = false,
	onClose,
	onTogglePin,
	onToggleRead,
	onToggleArchive,
	onRename,
	onFork,
	onOpenBotManage,
	onOpenRoomSettings,
	onNewPart,
	onDelete,
	onDeleteIdentity,
}: {
	session: WorkspaceSessionInfo | null;
	pinned: boolean;
	unread?: boolean;
	archived?: boolean;
	onClose(): void;
	onTogglePin(): void;
	onToggleRead?(): void;
	onToggleArchive?(): void;
	onRename(): void;
	onFork(): void;
	onOpenBotManage?(): void;
	onOpenRoomSettings?(): void;
	onNewPart?(): void;
	onDelete(): void;
	onDeleteIdentity?(): void;
}): ReactNode {
	useEffect(() => {
		if (!session) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				onClose();
			}
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [session, onClose]);

	if (!session) return null;
	const rowLane = laneOf(session);
	const isBot = rowLane === "bot";
	const isGroup = rowLane === "group";
	const title = session.ownerName || session.title?.trim() || t("transcript.untitledSession");
	const menu = (
		<div className="ms-ctx-backdrop" data-session-context-backdrop="true" role="presentation" onClick={onClose}>
			<div
				className="ms-ctx-menu"
				role="menu"
				aria-label={t("shell.sessionActionsTitle")}
				data-session-context-menu={session.id}
				data-context-lane={rowLane}
				onClick={event => event.stopPropagation()}
			>
				<div className="ms-ctx-head">
					<span className="ms-ctx-title">{title}</span>
					<button type="button" className="ms-ctx-close" aria-label={t("shell.close")} onClick={onClose}>
						<X size={15} aria-hidden="true" />
					</button>
				</div>
				<div className="ms-ctx-list">
					<button
						type="button"
						role="menuitem"
						className="ms-ctx-item"
						data-context-action="pin"
						onClick={event => {
							hapticSemantic("confirm");
							if (!pinned) playSpark(event.currentTarget, { durationMs: 380 });
							onTogglePin();
							onClose();
						}}
					>
						{pinned ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}
						<span>{pinned ? t("shell.sessionUnpin") : t("shell.sessionPin")}</span>
					</button>
					{onToggleRead ? (
						<button
							type="button"
							role="menuitem"
							className="ms-ctx-item"
							data-context-action="read"
							onClick={() => {
								hapticSemantic("select");
								onToggleRead();
								onClose();
							}}
						>
							{unread ? <MailOpen size={16} aria-hidden="true" /> : <Mail size={16} aria-hidden="true" />}
							<span>{unread ? t("shell.sessionMarkRead") : t("shell.sessionMarkUnread")}</span>
						</button>
					) : null}
					{isBot && onOpenBotManage ? (
						<button
							type="button"
							role="menuitem"
							className="ms-ctx-item"
							data-context-action="bot-settings"
							onClick={() => {
								hapticSemantic("select");
								onOpenBotManage();
								onClose();
							}}
						>
							<CircleUser size={16} aria-hidden="true" />
							<span>{t("agents.botManageOpen")}</span>
						</button>
					) : null}
					{isGroup && onOpenRoomSettings ? (
						<button
							type="button"
							role="menuitem"
							className="ms-ctx-item"
							data-context-action="room-settings"
							onClick={() => {
								hapticSemantic("select");
								onOpenRoomSettings();
								onClose();
							}}
						>
							<Settings size={16} aria-hidden="true" />
							<span>{t("agents.groupsSettings")}</span>
						</button>
					) : null}
					{isGroup && onNewPart ? (
						<button
							type="button"
							role="menuitem"
							className="ms-ctx-item"
							data-context-action="new-part"
							onClick={() => {
								hapticSemantic("select");
								onNewPart();
								onClose();
							}}
						>
							<SquarePen size={16} aria-hidden="true" />
							<span>{t("tools.sessionNewPart")}</span>
						</button>
					) : null}
					{!isBot && !isGroup && (
						<>
							<button
								type="button"
								role="menuitem"
								className="ms-ctx-item"
								data-context-action="rename"
								onClick={() => {
									hapticSemantic("select");
									onRename();
									onClose();
								}}
							>
								<Pencil size={16} aria-hidden="true" />
								<span>{t("settings.rename")}</span>
							</button>
							<button
								type="button"
								role="menuitem"
								className="ms-ctx-item"
								data-context-action="fork"
								onClick={() => {
									hapticSemantic("select");
									onFork();
									onClose();
								}}
							>
								<GitBranch size={16} aria-hidden="true" />
								<span>{t("shell.sessionFork")}</span>
							</button>
							{onToggleArchive ? (
								<button
									type="button"
									role="menuitem"
									className="ms-ctx-item"
									data-context-action="archive"
									onClick={() => {
										hapticSemantic("select");
										onToggleArchive();
										onClose();
									}}
								>
									<Archive size={16} aria-hidden="true" />
									<span>{archived ? t("settings.unarchive") : t("settings.archive")}</span>
								</button>
							) : null}
						</>
					)}
					<button
						type="button"
						role="menuitem"
						className="ms-ctx-item ms-ctx-item--danger"
						data-context-action="delete"
						onClick={() => {
							hapticSemantic("warning");
							if ((isBot || isGroup) && onDeleteIdentity) onDeleteIdentity();
							else onDelete();
							onClose();
						}}
					>
						<Trash2 size={16} aria-hidden="true" />
						<span>
							{isBot ? t("agents.botsDelete") : isGroup ? t("agents.groupsDelete") : t("settings.delete")}
						</span>
					</button>
				</div>
			</div>
		</div>
	);
	return typeof document === "undefined" ? menu : createPortal(menu, document.body);
}

/**
 * Floating bottom sheet for switching live sessions (openchamber
 * "sessions sheet" parity, iOS 26 / HarmonyOS 6.1 floating frosted-glass card).
 *
 * Unlike the desktop popover / workspace grid, this is a mobile-first modal
 * that floats above the transcript: a rounded frosted-glass card sitting clear
 * of the screen edges, with a grabber handle, elastic rise-in, and drag-to-dismiss.
 *
 * It is only meaningful on multi-session hosts (workspace !== null); the header
 * title becomes the trigger. The current session is marked with the accent.
 */

const DRAG_DISMISS_PX = 120; // downward drag past this dismisses the sheet

/** Host read state for one row (`sessionStatus.list`): the daemon owns the
 *  record, so the phone shows exactly what the desktop shows. */
type SessionReadMark = { unread?: boolean; failed?: boolean };

/** Filter sessions by title, ownerName, or cwd (case-insensitive, trimmed query). */
export function filterSessions(
	sessions: readonly WorkspaceSessionInfo[],
	query: string,
): readonly WorkspaceSessionInfo[] {
	const q = query.trim().toLowerCase();
	if (q.length === 0) return sessions;
	return sessions.filter(
		session =>
			(session.title ?? "").toLowerCase().includes(q) ||
			(session.ownerName ?? "").toLowerCase().includes(q) ||
			(session.cwd ?? "").toLowerCase().includes(q),
	);
}

/** One identity the peer can reach, whether or not it has a session yet. */
export interface LaneIdentity {
	id: string;
	name: string;
	kind: "bot" | "group";
	/** The identity's own colour, when it has one. */
	color?: string;
	/** Avatar token (`preset`, `preset:seed`, `family/style`, or `photo`). */
	avatar?: string;
	/** Optional mascot face ink override (`white` | `black`). */
	mascotFaceColor?: BotFaceColor;
	/** Optional companion material override. */
	material?: BotMaterial;
	/** Optional model selector (`provider/id`) for compact model badges. */
	model?: string;
	/** Daemon-persisted pin state (`bot.flags`). */
	pinned?: boolean;
}

/** Shared parser for `bot.list` / `group.list` RPC rows into `LaneIdentity[]`. */
export function parseLaneIdentities(rows: unknown, kind: "bot" | "group"): LaneIdentity[] {
	if (!Array.isArray(rows)) return [];
	return (
		rows as Array<{
			id?: unknown;
			name?: unknown;
			hidden?: unknown;
			dm?: unknown;
			color?: unknown;
			avatar?: unknown;
			mascotFaceColor?: unknown;
			material?: unknown;
			model?: unknown;
			pinned?: unknown;
		}>
	)
		.filter(row => typeof row.id === "string" && row.hidden !== true && row.dm !== true)
		.map(row => ({
			id: String(row.id),
			name: String(row.name ?? row.id),
			kind,
			...(typeof row.color === "string" && row.color ? { color: row.color } : {}),
			...(typeof row.avatar === "string" && row.avatar ? { avatar: row.avatar } : {}),
			...(row.mascotFaceColor === "white" || row.mascotFaceColor === "black"
				? { mascotFaceColor: row.mascotFaceColor }
				: {}),
			...(row.material === "fluffy" || row.material === "matte" || row.material === "metallic"
				? { material: row.material }
				: {}),
			...(typeof row.model === "string" && row.model ? { model: row.model } : {}),
			...(row.pinned === true ? { pinned: true } : {}),
		}));
}

/** Names already taken on this host, for picking a free default. */
export function bodyNames(identities: readonly LaneIdentity[] | undefined): string[] {
	return (identities ?? []).map(identity => identity.name);
}

/**
 * A free default name, so making a bot is one press.
 *
 * The reference pre-fills "Bot", "Bot 2", … and lets the person rename later;
 * a dialog that starts empty turns a one-tap action into a typing task. The
 * base comes from the locale because it is shown in an editable field.
 */
export function suggestedBotName(taken: readonly string[]): string {
	const base = t("agents.botsDefaultName");
	const lower = new Set(taken.map(name => name.trim().toLowerCase()));
	if (!lower.has(base.toLowerCase())) return base;
	for (let index = 2; index < 100; index += 1) {
		const candidate = `${base} ${index}`;
		if (!lower.has(candidate.toLowerCase())) return candidate;
	}
	return `${base} ${Date.now()}`;
}

/**
 * Identities that no session row already stands for.
 *
 * A bot appears as a session row once it has spoken; before that only its
 * identity exists. Showing both would double the row for every bot that has
 * ever run, so the session's own `owner` is what decides — never the name,
 * which a person can change.
 */
export function orphanIdentities(
	identities: readonly LaneIdentity[] | undefined,
	sessions: readonly WorkspaceSessionInfo[],
): LaneIdentity[] {
	if (!identities || identities.length === 0) return [];
	const seen = new Set<string>();
	for (const session of sessions) {
		const owner = session.owner;
		if (owner) seen.add(`${owner.kind}:${owner.id}`);
	}
	return identities.filter(identity => !seen.has(`${identity.kind}:${identity.id}`));
}

export function SessionsSheet({
	client,
	sessions,
	currentId,
	onSelect,
	open,
	onClose,
	onNewSession,
	onOpenSettings,
	onOpenHosts,
	laneIdentities,
	onOpenBot,
	onOpenGroup,
	onOpenBotManage,
	onOpenRoomSettings,
	onCreateSessionWithCwd,
	needsMeBySession,
	onCreateBot,
	onCreateGroup,
	onDeleteBot,
	onDeleteGroup,
	armGroupPicker = false,
	onGroupPickerArmed,
	onRefresh,
}: {
	client: SessionClient;
	sessions: readonly WorkspaceSessionInfo[];
	currentId: string | null;
	onSelect(id: string): void;
	open: boolean;
	onClose(): void;
	onNewSession?(): void;
	onOpenSettings?(): void;
	onOpenHosts?(): void;
	/**
	 * The lane's identities that have NO session yet.
	 *
	 * The directory frame only carries sessions, so a bot nobody has talked to
	 * is invisible on a phone — the one surface that cannot ask `bot.list`
	 * itself. These rows are appended under their own heading and open the
	 * conversation the same way a session row does.
	 */
	laneIdentities?: readonly LaneIdentity[];
	onOpenBot?(botId: string): void;
	onOpenGroup?(groupId: string): void;
	onOpenBotManage?(botId: string): void;
	onOpenRoomSettings?(groupId: string): void;
	/** Optional project/worktree-aware new workbench session hook. */
	onCreateSessionWithCwd?(cwd?: string): void;
	/** Optional attention map keyed by sessionId for NeedsMe triage banner. */
	needsMeBySession?: ReadonlyMap<string, "approval" | "question">;
	/** Create a bot from the phone. Absent when the host offers no lane. */
	onCreateBot?(name: string): void;
	/** Create a room from chosen members. A room needs at least two. */
	onCreateGroup?(name: string, memberIds: readonly string[]): void;
	/** Remove an identity. Absent when the host refuses peer deletion. */
	onDeleteBot?(botId: string): void;
	onDeleteGroup?(groupId: string): void;
	/**
	 * Start with the room-member picker expanded (the native sheet's
	 * create-group entry arms it, since the picker lives only here).
	 * Consumed on open; `onGroupPickerArmed` clears the caller's flag.
	 */
	armGroupPicker?: boolean;
	onGroupPickerArmed?(): void;
	/** Optional pull-to-refresh hook for callers that also re-sync the directory. */
	onRefresh?(): void | Promise<void>;
}): ReactNode {
	/** The identity awaiting a second press before it is removed. */
	const [pendingRemoval, setPendingRemoval] = useState<string | null>(null);
	/** The room being assembled: member ids picked so far, or null when closed. */
	const [picking, setPicking] = useState<readonly string[] | null>(null);
	const [groupNameDraft, setGroupNameDraft] = useState("");
	const [projectPickerOpen, setProjectPickerOpen] = useState(false);
	const [projectCwdDraft, setProjectCwdDraft] = useState("");
	const [expandedParents, setExpandedParents] = useState<ReadonlySet<string>>(() => new Set());
	const [pendingDeleteSession, setPendingDeleteSession] = useState<WorkspaceSessionInfo | null>(null);
	const [deleteBusy, setDeleteBusy] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const { ids: archivedIds, toggle: toggleArchive } = useArchivedSessions();
	// The native sheet's create-group entry arms the picker for this open:
	// expand it once, then hand the flag back so a later plain open of the
	// web sheet does not resurrect the picker.
	useEffect(() => {
		if (open && armGroupPicker) {
			setPicking([]);
			onGroupPickerArmed?.();
		}
	}, [open, armGroupPicker, onGroupPickerArmed]);
	const [dragY, setDragY] = useState(0);
	// True while a finger owns the card: the inline transition must stay off so
	// the card tracks the finger exactly, and come back for the settle.
	const [draggingState, setDraggingState] = useState(false);
	const [settle, setSettle] = useState(260);
	const dragging = useRef(false);
	const startY = useRef(0);
	const dragYRef = useRef(0);
	const lastSample = useRef<DragSample | null>(null);
	const velocity = useRef(0);
	const dismissHaptic = useRef(createThresholdHaptic({ threshold: DRAG_DISMISS_PX }));
	const [query, setQuery] = useState("");
	const [laneFilter, setLaneFilter] = useState<MobileLaneFilter>("all");
	const [statusFilter, setStatusFilter] = useState<MobileStatusFilter>("all");
	const filtered = useMemo(() => filterSessions(sessions, query), [sessions, query]);
	/** Bots are their own lane: a bot's workspace may be a real project folder,
	 *  so the owner decides and the list is split rather than path-sorted. */
	const lanes = useMemo(() => partitionByLane(filtered), [filtered]);
	const rpc = useMemo(
		() =>
			({
				request: (method: string, params?: unknown) =>
					client.rpc(method, params as Record<string, unknown> | undefined),
			}) as unknown as RpcClient,
		[client],
	);
	const identityMap = useMemo(() => {
		const map = new Map<string, LaneIdentity>();
		for (const identity of laneIdentities ?? []) {
			map.set(`${identity.kind}:${identity.id}`, identity);
		}
		return map;
	}, [laneIdentities]);
	const photoBotIds = useMemo(
		() =>
			(laneIdentities ?? [])
				.filter(identity => identity.kind === "bot" && isPhotoAvatar(identity.avatar))
				.map(identity => identity.id),
		[laneIdentities],
	);
	const botPhotos = useBotPhotos(open ? rpc : null, photoBotIds);
	// Unread / failed markers come from the same host-authoritative read state
	// the desktop polls; the sheet only needs them while it is visible, so the
	// fetch arms on open and stops on close.
	const [readMarks, setReadMarks] = useState<ReadonlyMap<string, SessionReadMark>>(() => new Map());
	const aliveRef = useRef(false);
	const refreshReadMarks = useCallback(async (): Promise<void> => {
		try {
			const result = await client.rpc<{
				states?: Array<{ sessionId?: unknown; unread?: unknown; failed?: unknown }>;
			}>("sessionStatus.list");
			if (!aliveRef.current) return;
			const next = new Map<string, SessionReadMark>();
			for (const state of result?.states ?? []) {
				if (typeof state?.sessionId !== "string") continue;
				next.set(state.sessionId, { unread: state.unread === true, failed: state.failed === true });
			}
			setReadMarks(prev => {
				if (prev.size === next.size) {
					let same = true;
					for (const [id, mark] of next) {
						const old = prev.get(id);
						if (old?.unread !== mark.unread || old?.failed !== mark.failed) {
							same = false;
							break;
						}
					}
					if (same) return prev;
				}
				return next;
			});
		} catch {
			// Older daemon without sessionStatus.list: no markers, no error
			// surface — the sheet still switches sessions.
		}
	}, [client]);

	const handleRefresh = useCallback(async (): Promise<void> => {
		await Promise.all([Promise.resolve(onRefresh?.()), refreshReadMarks()]);
	}, [onRefresh, refreshReadMarks]);

	useEffect(() => {
		if (!open) {
			aliveRef.current = false;
			return;
		}
		aliveRef.current = true;
		void refreshReadMarks();
		const timer = setInterval(() => {
			void refreshReadMarks();
		}, 5_000);
		return () => {
			aliveRef.current = false;
			clearInterval(timer);
		};
	}, [open, refreshReadMarks]);
	// Only one row may sit open at a time (iOS list convention) — the sheet
	// owns the swiped id so opening row B snaps row A shut.
	const [swipedId, setSwipedId] = useState<string | null>(null);
	const { pinnedIds, isPinned, togglePin } = usePinnedSessions(client, sessions, laneIdentities);
	const [contextSession, setContextSession] = useState<WorkspaceSessionInfo | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			const sheet = sheetRef.current;
			if (event.key !== "Escape" || !sheet || !isTopModal(sheet)) return;
			// Escape clears an active filter first; a second press closes.
			if (query.trim().length > 0) {
				event.preventDefault();
				event.stopPropagation();
				setQuery("");
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			onClose();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, onClose, query]);
	// Reset drag when the sheet (re)opens; a fresh search every time too.
	useEffect(() => {
		if (open) {
			setDragY(0);
			setQuery("");
		}
	}, [open]);
	// The active session may sit far down a long list; bring it into view once
	// the sheet has risen, without yanking the user's own scroll afterwards.
	useEffect(() => {
		if (!open) return;
		const timer = setTimeout(() => {
			sheetRef.current?.querySelector<HTMLElement>(".ss-item--active")?.scrollIntoView({ block: "nearest" });
		}, 80);
		return () => clearTimeout(timer);
	}, [open]);

	const prefersReduced = usePrefersReducedMotion();
	const mobileSurface = useMobileSurface();

	// Always mounted; the visible/closing stage drives the CSS animations.
	// `visible` keeps the DOM during the exit animation so a close never
	// pops the card off screen instantly (DialogFrame convention).
	const [stage, setStage] = useState<"hidden" | "open" | "closing">(open ? "open" : "hidden");
	const sheetRef = useModalFocus<HTMLDivElement>(stage !== "hidden");
	const onSheetBackProgress = usePredictiveBack(sheetRef);
	useEffect(() => {
		setStage(prev => {
			if (open) return "open";
			return prev === "open" ? "closing" : "hidden";
		});
	}, [open]);
	// Android back key closes the sheet first (topmost modal priority 90).
	useBackLayer(
		90,
		open,
		useCallback(() => {
			onClose();
			return true;
		}, [onClose]),
		onSheetBackProgress,
	);
	// Exit animation is ~280ms (card `ss-card-out`); fall back to a timer so
	// the card always hides even if animationend is swallowed (hidden tab).
	// Under reduced motion the CSS disables the animation (`animation: none`),
	// so animationend never fires — hide immediately instead of waiting out
	// the full 280ms on a frozen card.
	const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => {
		if (stage !== "closing") return;
		exitTimer.current = setTimeout(() => setStage("hidden"), prefersReduced ? 0 : 280);
		return () => {
			if (exitTimer.current !== null) clearTimeout(exitTimer.current);
		};
	}, [stage, prefersReduced]);
	const onExitAnimEnd = useCallback((): void => {
		if (stage === "closing") setStage("hidden");
	}, [stage]);

	const onDragStart = useCallback(
		(e: React.PointerEvent) => {
			if (prefersReduced) return;
			dragging.current = true;
			setDraggingState(true);
			startY.current = e.clientY;
			dragYRef.current = 0;
			velocity.current = 0;
			dismissHaptic.current.reset();
			lastSample.current = { pos: e.clientY, t: e.timeStamp };
		},
		[prefersReduced],
	);

	const onDragMove = useCallback((e: React.PointerEvent) => {
		if (!dragging.current) return;
		const dy = Math.max(0, e.clientY - startY.current);
		dragYRef.current = dy;
		setDragY(dy);
		dismissHaptic.current.update(dy);
		// Keep the raw (unclamped) value: an upward wiggle mid-drag is a
		// negative velocity, and the release decision needs its sign.
		velocity.current = velocityFrom(lastSample.current, { pos: e.clientY, t: e.timeStamp });
		lastSample.current = { pos: e.clientY, t: e.timeStamp };
	}, []);

	const onDragEnd = useCallback(() => {
		if (!dragging.current) return;
		dragging.current = false;
		setDraggingState(false);
		dismissHaptic.current.reset();
		const dy = dragYRef.current;
		// Velocity decides first, position second (comma §6.1 handoff): a
		// downward flick dismisses even when the finger stopped short.
		const dismiss = dy >= DRAG_DISMISS_PX || isFlick(velocity.current, 1);
		if (dismiss) {
			setSettle(settleMs(DRAG_DISMISS_PX, velocity.current));
			onClose();
			return;
		}
		setSettle(settleMs(dy, velocity.current));
		dragYRef.current = 0;
		setDragY(0);
	}, [onClose]);

	const sortPinnedFirst = useCallback(
		(list: readonly WorkspaceSessionInfo[]): WorkspaceSessionInfo[] =>
			[...list].sort((a, b) => {
				const ap = pinnedIds.has(a.id) ? 1 : 0;
				const bp = pinnedIds.has(b.id) ? 1 : 0;
				if (ap !== bp) return bp - ap;
				return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
			}),
		[pinnedIds],
	);

	const forkSession = useCallback(
		(session: WorkspaceSessionInfo): void => {
			void client
				.rpc<{ sessionId?: string; id?: string }>("session.fork", { sessionId: session.id })
				.then(res => {
					const nextId =
						typeof res?.sessionId === "string" ? res.sessionId : typeof res?.id === "string" ? res.id : "";
					if (!nextId) {
						pushActionToast({ kind: "error", message: t("tools.sessionForkFailed") });
						return;
					}
					hapticSemantic("confirm");
					onSelect(nextId);
					onClose();
				})
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("tools.sessionForkFailed"),
						details: error instanceof Error ? error.message : String(error),
					});
				});
		},
		[client, onSelect, onClose],
	);

	const confirmDeleteSession = useCallback(async (): Promise<void> => {
		if (!pendingDeleteSession || deleteBusy) return;
		setDeleteBusy(true);
		setDeleteError(null);
		try {
			await client.rpc("session.delete", { sessionId: pendingDeleteSession.id });
			hapticSemantic("confirm");
			setPendingDeleteSession(null);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			setDeleteError(msg);
			pushActionToast({ kind: "error", message: t("tools.sessionDeleteFailed"), details: msg });
		} finally {
			setDeleteBusy(false);
		}
	}, [client, pendingDeleteSession, deleteBusy]);

	const openGroupNewPart = useCallback(
		(session: WorkspaceSessionInfo): void => {
			const groupId = session.owner?.id;
			if (!groupId) return;
			void client
				.rpc<{ sessionId?: string }>("group.newPart", { id: groupId })
				.then(res => {
					if (res?.sessionId) {
						hapticSemantic("confirm");
						onSelect(res.sessionId);
						onClose();
					}
				})
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("agents.groupsSaveFailed"),
						details: error instanceof Error ? error.message : String(error),
					});
				});
		},
		[client, onSelect, onClose],
	);

	const createSessionInProject = useCallback(
		(cwd?: string): void => {
			const trimmed = cwd?.trim() || undefined;
			setProjectPickerOpen(false);
			setProjectCwdDraft("");
			if (onCreateSessionWithCwd) {
				onCreateSessionWithCwd(trimmed);
				onClose();
				return;
			}
			if (!trimmed) {
				onNewSession?.();
				return;
			}
			void client
				.rpc<{ sessionId?: string; id?: string }>("session.create", { cwd: trimmed })
				.then(res => {
					const nextId =
						typeof res?.sessionId === "string" ? res.sessionId : typeof res?.id === "string" ? res.id : "";
					if (nextId) {
						onSelect(nextId);
						onClose();
					} else {
						onNewSession?.();
					}
				})
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("agents.botsSaveFailed"),
						details: error instanceof Error ? error.message : String(error),
					});
				});
		},
		[client, onCreateSessionWithCwd, onNewSession, onSelect, onClose],
	);

	const knownProjects = useMemo(() => {
		const set = new Set<string>();
		for (const session of sessions) {
			if (laneOf(session) === "project" && session.cwd?.trim()) set.add(session.cwd.trim());
		}
		return [...set];
	}, [sessions]);
	const hasTabBar = typeof document !== "undefined" && document.documentElement.classList.contains("sh-has-tabbar");
	const showProjectPickerToggle = Boolean(onCreateSessionWithCwd) || knownProjects.length > 1;
	const listRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(listRef);

	const liveSnap = typeof client.getSnapshot === "function" ? client.getSnapshot() : null;
	const needsMeItems = useMemo(
		() =>
			collectNeedsMeItems(sessions, needsMeBySession, {
				sessionId: liveSnap?.focusedSessionId ?? currentId,
				hasApproval: Boolean(liveSnap?.approvalRequest || (liveSnap?.approvals?.length ?? 0) > 0),
				hasQuestion: Boolean(liveSnap?.uiRequest || (liveSnap?.pendingAsks?.length ?? 0) > 0),
			}),
		[
			sessions,
			needsMeBySession,
			liveSnap?.focusedSessionId,
			liveSnap?.approvalRequest,
			liveSnap?.approvals,
			liveSnap?.uiRequest,
			liveSnap?.pendingAsks,
			currentId,
		],
	);

	const statusCounts = useMemo(() => {
		let running = 0;
		let unread = 0;
		let failed = 0;
		let archived = 0;
		for (const session of sessions) {
			if (archivedIds.has(session.id)) {
				archived += 1;
				continue;
			}
			if (session.working === true) running += 1;
			const mark = readMarks.get(session.id);
			if (mark?.unread === true) {
				unread += 1;
				if (mark.failed === true) failed += 1;
			}
		}
		return { running, unread, failed, archived };
	}, [readMarks, sessions, archivedIds]);

	if (stage === "hidden") return null;

	// The footer carries the only reachable entries to new-session, host
	// management and settings on a phone-shaped surface, so it follows the
	// surface rather than the shell: a phone browser would otherwise open a
	// sheet whose entire bottom row is missing.
	const surface = mobileSurface;

	/** One row of either lane. Extracted so the bot section renders the SAME
	 *  swipe/select behaviour instead of a second copy of it. */
	const renderRow = (session: WorkspaceSessionInfo, depth = 0, childCount = 0): ReactNode => {
		const ownerKey = session.owner ? `${session.owner.kind}:${session.owner.id}` : null;
		const identity = ownerKey ? identityMap.get(ownerKey) : undefined;
		const photoSrc = session.owner?.kind === "bot" ? botPhotos[session.owner.id] : undefined;
		const expanded = expandedParents.has(session.id);
		return (
			<SwipeableRow
				key={session.id}
				client={client}
				session={session}
				identity={identity}
				photoSrc={photoSrc}
				active={session.id === currentId}
				pinned={isPinned(session.id)}
				depth={depth}
				childCount={childCount}
				childrenExpanded={expanded}
				onToggleChildren={
					childCount > 0
						? () =>
								setExpandedParents(prev => {
									const next = new Set(prev);
									if (next.has(session.id)) next.delete(session.id);
									else next.add(session.id);
									return next;
								})
						: undefined
				}
				forceRenaming={renamingId === session.id}
				onRenameDone={() => setRenamingId(prev => (prev === session.id ? null : prev))}
				onTogglePin={() => {
					togglePin(session.id, session);
					hapticSemantic("confirm");
				}}
				onOpenContextMenu={() => setContextSession(session)}
				read={readMarks.get(session.id)}
				anySwiped={swipedId !== null && swipedId !== session.id}
				onSwiped={setSwipedId}
				onSelect={() => {
					// Opening is the explicit read shared by every client: the daemon
					// clears the dot on the desktop too.
					void client.rpc("sessionStatus.mark", { sessionId: session.id, read: true }).catch(() => {});
					onSelect(session.id);
					onClose();
				}}
			/>
		);
	};

	const renderTreeRows = (list: readonly WorkspaceSessionInfo[]): ReactNode => {
		const { roots, childrenByParent } = buildSessionTree(list);
		return roots.map(root => {
			const children = childrenByParent.get(root.id) ?? [];
			const expanded = expandedParents.has(root.id);
			return (
				<div key={root.id} className="ss-tree-node">
					{renderRow(root, 0, children.length)}
					{children.length > 0 && expanded && (
						<div className="ss-tree-children" data-session-children={root.id}>
							{children.map(child => renderRow(child, 1, 0))}
						</div>
					)}
				</div>
			);
		});
	};

	/** The bots a room can be built from. */
	const bots = (laneIdentities ?? []).filter(identity => identity.kind === "bot");

	/** The identities of one kind that no session row stands for (respecting active search). */
	const orphansOf = (kind: "bot" | "group"): LaneIdentity[] => {
		const q = query.trim().toLowerCase();
		return orphanIdentities(laneIdentities, sessions).filter(
			identity => identity.kind === kind && (q.length === 0 || identity.name.toLowerCase().includes(q)),
		);
	};

	const matchesStatus = (session: WorkspaceSessionInfo): boolean => {
		const isArchived = archivedIds.has(session.id);
		if (statusFilter === "archived") return isArchived;
		if (isArchived) return false;
		if (statusFilter === "all") return true;
		if (statusFilter === "running") return session.working === true;
		const mark = readMarks.get(session.id);
		if (statusFilter === "unread") return mark?.unread === true;
		return mark?.unread === true && mark?.failed === true;
	};
	const markAllRead = (): void => {
		const sessionIds = sessions.map(item => item.id);
		if (sessionIds.length === 0) return;
		hapticSemantic("confirm");
		void client.rpc("sessionStatus.markAll", { sessionIds }).catch(() => {});
		setReadMarks(prev => {
			const next = new Map(prev);
			for (const id of sessionIds) next.set(id, { unread: false, failed: false });
			return next;
		});
		if (statusFilter === "unread" || statusFilter === "failed") setStatusFilter("all");
	};
	const botOrphans = statusFilter === "all" ? orphansOf("bot") : [];
	const groupOrphans = statusFilter === "all" ? orphansOf("group") : [];
	const showWorkbench = laneFilter === "all" || laneFilter === "workbench";
	const showBots = laneFilter === "all" || laneFilter === "bot";
	const visibleProject = showWorkbench ? sortPinnedFirst(lanes.project.filter(matchesStatus)) : [];
	const visibleBots = showBots ? sortPinnedFirst(lanes.bot.filter(matchesStatus)) : [];
	const visibleGroups = showBots ? sortPinnedFirst(lanes.group.filter(matchesStatus)) : [];
	const visibleBotOrphans = showBots ? botOrphans : [];
	const visibleGroupOrphans = showBots ? groupOrphans : [];
	const hasAnyVisible =
		visibleProject.length > 0 ||
		visibleBots.length > 0 ||
		visibleGroups.length > 0 ||
		visibleBotOrphans.length > 0 ||
		visibleGroupOrphans.length > 0;

	/** Those rows, shaped like a conversation row: same box, same press.
	 *
	 *  A long press asks before removing: a swipe row would promise rename and
	 *  delete, and an identity with no conversation has no title to rename. */
	const orphanRows = (identities: readonly LaneIdentity[]): ReactNode =>
		identities.map(identity => {
			const key = `${identity.kind}:${identity.id}`;
			const pending = pendingRemoval === key;
			const face = botFace(identity, KNOWN_AVATAR_PRESETS);
			const tint = identity.color || tintFromText(identity.name);
			const photoSrc = identity.kind === "bot" ? botPhotos[identity.id] : undefined;
			return (
				<div
					key={key}
					className={`ss-item ss-item--lane${pending ? " ss-item--confirming" : ""}`}
					data-lane-identity={key}
				>
					<button
						type="button"
						className="ss-item-main"
						aria-label={t("agents.botDirectOpen", { name: identity.name })}
						onClick={() => {
							setPendingRemoval(null);
							if (identity.kind === "bot") onOpenBot?.(identity.id);
							else onOpenGroup?.(identity.id);
						}}
					>
						<span className="ss-item-avatar-shell" aria-hidden="true">
							<span className="ss-item-avatar-wrap">
								<AgentAvatar
									state="listening"
									size={28}
									preset={face.preset}
									seed={face.seed}
									style={face.style}
									tint={tint}
									ink={face.faceColor}
									material={face.material}
									photoSrc={photoSrc}
								/>
							</span>
						</span>
						<span className="ss-item-body">
							<span className="ss-item-title">{identity.name}</span>
							<span className="ss-item-cwd">{t("shell.botTapToStart")}</span>
						</span>
					</button>
					{onDeleteBot && onDeleteGroup ? (
						<button
							type="button"
							className="ss-lane-delete"
							data-lane-delete={pending ? "confirm" : "ask"}
							aria-label={
								pending ? t("agents.botsDeleteConfirm", { name: identity.name }) : t("agents.botsDelete")
							}
							onClick={() => {
								if (!pending) {
									setPendingRemoval(key);
									haptic(30);
									return;
								}
								setPendingRemoval(null);
								if (identity.kind === "bot") onDeleteBot(identity.id);
								else onDeleteGroup(identity.id);
							}}
						>
							{pending ? t("settings.confirmDelete") : "✕"}
						</button>
					) : null}
				</div>
			);
		});

	const sheet = (
		<div className={`ss-backdrop${stage === "closing" ? " ss-closing" : ""}`} role="presentation" onClick={onClose}>
			<div
				ref={sheetRef}
				className={`ss-card${stage === "closing" ? " ss-closing" : ""}`}
				role="dialog"
				aria-modal="true"
				aria-label={t("general.sessions")}
				style={{
					transform: `translateY(${dragY}px)`,
					transition: draggingState || prefersReduced ? "none" : `transform ${settle}ms var(--spring-bouncy)`,
				}}
				onClick={e => e.stopPropagation()}
				onAnimationEnd={onExitAnimEnd}
			>
				<div
					className="ss-drag"
					onPointerDown={onDragStart}
					onPointerMove={onDragMove}
					onPointerUp={onDragEnd}
					onPointerCancel={onDragEnd}
				>
					<div className="ss-grabber" aria-hidden />
					<div className="ss-card-head">
						<h2 className="ss-card-title">{t("general.sessions")}</h2>
						<button type="button" className="ss-close" onClick={onClose} title={t("settings.close")}>
							<X size={15} />
						</button>
					</div>
				</div>
				<div className="ss-lane-bar" data-sessions-lane-switcher="">
					<Segmented<MobileLaneFilter>
						value={laneFilter}
						onChange={setLaneFilter}
						ariaLabel={t("shell.laneFilterLabel")}
						options={[
							{ value: "all", label: t("shell.laneAll") },
							{ value: "workbench", label: t("shell.laneWorkbench") },
							{ value: "bot", label: t("shell.laneBot") },
						]}
					/>
				</div>
				{sessions.length > 0 && (
					<div
						className="ss-status-bar"
						data-sessions-status-filter=""
						role="group"
						aria-label={t("shell.sessionStatusFilterLabel")}
					>
						<button
							type="button"
							className={`ss-status-chip${statusFilter === "all" ? " ss-status-chip--on" : ""}`}
							aria-pressed={statusFilter === "all"}
							onClick={() => setStatusFilter("all")}
						>
							{t("shell.sessionStatusAll")}
						</button>
						<button
							type="button"
							className={`ss-status-chip${statusFilter === "running" ? " ss-status-chip--on" : ""}`}
							aria-pressed={statusFilter === "running"}
							onClick={() => setStatusFilter(statusFilter === "running" ? "all" : "running")}
						>
							{t("shell.sessionStatusRunning")}
							{statusCounts.running > 0 ? ` ${statusCounts.running}` : ""}
						</button>
						<button
							type="button"
							className={`ss-status-chip${statusFilter === "unread" ? " ss-status-chip--on" : ""}`}
							aria-pressed={statusFilter === "unread"}
							onClick={() => setStatusFilter(statusFilter === "unread" ? "all" : "unread")}
						>
							{t("shell.sessionStatusUnread")}
							{statusCounts.unread > 0 ? ` ${statusCounts.unread}` : ""}
						</button>
						{statusCounts.failed > 0 && (
							<button
								type="button"
								className={`ss-status-chip ss-status-chip--danger${statusFilter === "failed" ? " ss-status-chip--on" : ""}`}
								aria-pressed={statusFilter === "failed"}
								onClick={() => setStatusFilter(statusFilter === "failed" ? "all" : "failed")}
							>
								{t("shell.sessionStatusFailed")} {statusCounts.failed}
							</button>
						)}
						{statusCounts.archived > 0 && (
							<button
								type="button"
								className={`ss-status-chip${statusFilter === "archived" ? " ss-status-chip--on" : ""}`}
								data-session-filter-archived=""
								aria-pressed={statusFilter === "archived"}
								onClick={() => setStatusFilter(statusFilter === "archived" ? "all" : "archived")}
							>
								{t("settings.archived")} {statusCounts.archived}
							</button>
						)}
						{statusCounts.unread > 0 && (
							<button
								type="button"
								className="ss-status-chip ss-status-chip--mark-all"
								data-session-mark-all-read=""
								onClick={markAllRead}
							>
								<CheckCheck size={13} aria-hidden="true" />
								<span>{t("shell.sessionMarkAllRead")}</span>
							</button>
						)}
					</div>
				)}
				{(sessions.length > 0 || (laneIdentities?.length ?? 0) > 0) && (
					<SearchField
						className="ss-search"
						size="touch"
						value={query}
						onChange={setQuery}
						placeholder={t("settings.searchSessions")}
						enterKeyHint="search"
						trailing={
							query.length > 0 && (
								<button
									type="button"
									className="ss-search-clear"
									aria-label={t("settings.clear")}
									onClick={() => setQuery("")}
								>
									<X size={13} />
								</button>
							)
						}
					/>
				)}
				<PullToRefresh variant="list" onRefresh={handleRefresh}>
					<div className="ss-list-frame gui-scroll-frame">
						<div ref={listRef} className="ss-list">
							<NeedsMeStrip
								items={needsMeItems}
								onJump={sessionId => {
									onSelect(sessionId);
									onClose();
								}}
							/>
							{!hasAnyVisible && (
								<p className="ss-empty">
									{query.trim().length > 0 ? t("general.noResults") : t("transcript.noSessionsYet")}
								</p>
							)}
							{renderTreeRows(visibleProject)}
							{showBots && (visibleBots.length > 0 || visibleBotOrphans.length > 0 || onCreateBot) && (
								<p className="ss-lane-title">
									<span>{t("agents.botsTitle")}</span>
									{onCreateBot ? (
										<button
											type="button"
											className="ss-lane-action"
											data-lane-action="create-bot"
											onClick={() => onCreateBot(suggestedBotName(bodyNames(laneIdentities)))}
											aria-label={t("agents.botsCreate")}
											title={t("agents.botsCreate")}
										>
											＋
										</button>
									) : null}
								</p>
							)}
							{visibleBots.map(session => renderRow(session))}
							{orphanRows(visibleBotOrphans)}
							{showBots &&
								(visibleGroups.length > 0 ||
									visibleGroupOrphans.length > 0 ||
									(onCreateGroup && bots.length >= 2)) && (
									<p className="ss-lane-title">
										<span>{t("agents.groupsTitle")}</span>
										{onCreateGroup && bots.length >= 2 ? (
											<button
												type="button"
												className="ss-lane-action"
												data-lane-action="create-group"
												onClick={() => {
													setGroupNameDraft("");
													setPicking(picking === null ? [] : null);
												}}
												aria-label={t("agents.groupsCreate")}
												aria-expanded={picking !== null}
												title={t("agents.groupsCreate")}
											>
												＋
											</button>
										) : null}
									</p>
								)}
							{showBots && picking !== null && onCreateGroup ? (
								<div className="ss-lane-picker" data-lane-picker="group">
									<input
										type="text"
										className="ss-lane-name-input"
										data-lane-group-name=""
										value={groupNameDraft}
										onChange={event => setGroupNameDraft(event.target.value)}
										placeholder={t("tools.groupNamePlaceholder")}
										aria-label={t("agents.groupsFieldName")}
									/>
									{bots.map(bot => {
										const picked = picking.includes(bot.id);
										return (
											<button
												key={bot.id}
												type="button"
												className={`ss-lane-chip${picked ? " ss-lane-chip--on" : ""}`}
												data-lane-chip={bot.id}
												aria-pressed={picked}
												onClick={() =>
													setPicking(picked ? picking.filter(id => id !== bot.id) : [...picking, bot.id])
												}
											>
												{bot.name}
											</button>
										);
									})}
									<button
										type="button"
										className="ss-lane-picker-create"
										data-lane-picker-create="group"
										disabled={picking.length < 2}
										onClick={() => {
											const chosen = bots.filter(bot => picking.includes(bot.id)).map(bot => bot.name);
											const roomName = groupNameDraft.trim() || formatMemberList(chosen);
											onCreateGroup(roomName, picking);
											setGroupNameDraft("");
											setPicking(null);
										}}
									>
										{picking.length < 2 ? t("agents.groupsCreateNeedsTwo") : t("agents.groupsCreate")}
									</button>
								</div>
							) : null}
							{visibleGroups.map(session => renderRow(session))}
							{orphanRows(visibleGroupOrphans)}
						</div>
						<ScrollEdgeBlur edge="top" />
						<ScrollEdgeBlur edge="end" />
					</div>
				</PullToRefresh>
				{projectPickerOpen && (
					<div className="ss-project-picker" data-session-project-picker="">
						<div className="ss-project-picker-row">
							<input
								type="text"
								className="ss-project-input"
								value={projectCwdDraft}
								onChange={event => setProjectCwdDraft(event.target.value)}
								placeholder={t("tools.sessionProjectPlaceholder")}
								aria-label={t("tools.sessionProjectPlaceholder")}
								onKeyDown={event => {
									if (event.key === "Enter") {
										event.preventDefault();
										createSessionInProject(projectCwdDraft);
									}
								}}
							/>
							<Button variant="primary" size="sm" onClick={() => createSessionInProject(projectCwdDraft)}>
								{t("projectDialog.create")}
							</Button>
						</div>
						{knownProjects.length > 0 && (
							<div className="ss-project-chips">
								{knownProjects.slice(0, 6).map(cwd => (
									<button
										key={cwd}
										type="button"
										className="ss-lane-chip"
										onClick={() => createSessionInProject(cwd)}
									>
										{shortenPath(cwd)}
									</button>
								))}
							</div>
						)}
					</div>
				)}
				{surface && (
					<div className="ss-footer">
						<Button
							variant="primary"
							className="ss-footer-action ss-footer-new"
							leadingIcon={<SquarePen />}
							onClick={onNewSession}
						>
							{t("settings.newSession")}
						</Button>
						{showProjectPickerToggle && (
							<Button
								variant="secondary"
								size="icon"
								active={projectPickerOpen}
								className="ss-footer-icon"
								data-session-project-toggle=""
								aria-label={t("tools.sessionProjectPlaceholder")}
								title={t("tools.sessionProjectPlaceholder")}
								aria-expanded={projectPickerOpen}
								leadingIcon={<FolderPlus />}
								onClick={() => setProjectPickerOpen(prev => !prev)}
							/>
						)}
						{!hasTabBar && (
							<>
								<Button
									variant="secondary"
									size="icon"
									className="ss-footer-action ss-footer-icon"
									aria-label={t("settings.manageHosts")}
									title={t("settings.manageHosts")}
									leadingIcon={<Server />}
									onClick={onOpenHosts}
								/>
								<Button
									variant="secondary"
									size="icon"
									className="ss-footer-action ss-footer-icon"
									aria-label={t("settings.settings")}
									title={t("settings.settings")}
									leadingIcon={<Settings />}
									onClick={onOpenSettings}
								/>
							</>
						)}
					</div>
				)}
			</div>
			<SessionContextMenu
				session={contextSession}
				pinned={contextSession ? isPinned(contextSession.id) : false}
				unread={contextSession ? readMarks.get(contextSession.id)?.unread === true : false}
				archived={contextSession ? archivedIds.has(contextSession.id) : false}
				onClose={() => setContextSession(null)}
				onTogglePin={() => {
					if (contextSession) togglePin(contextSession.id, contextSession);
				}}
				onToggleRead={() => {
					if (!contextSession) return;
					const nextRead = readMarks.get(contextSession.id)?.unread === true;
					void client
						.rpc(
							"sessionStatus.mark",
							nextRead
								? { sessionId: contextSession.id, read: true }
								: { sessionId: contextSession.id, unread: true },
						)
						.catch(() => {});
					setReadMarks(prev => {
						const next = new Map(prev);
						next.set(contextSession.id, { unread: !nextRead, failed: false });
						return next;
					});
				}}
				onToggleArchive={() => {
					if (!contextSession) return;
					toggleArchive(contextSession.id, contextSession.cwd ?? undefined);
				}}
				onRename={() => {
					if (contextSession) setRenamingId(contextSession.id);
				}}
				onFork={() => {
					if (contextSession) forkSession(contextSession);
				}}
				onOpenBotManage={
					onOpenBotManage && contextSession?.owner?.kind === "bot"
						? () => {
								const id = contextSession.owner?.id;
								if (id) {
									onClose();
									onOpenBotManage(id);
								}
							}
						: undefined
				}
				onOpenRoomSettings={
					onOpenRoomSettings && contextSession?.owner?.kind === "group"
						? () => {
								const id = contextSession.owner?.id;
								if (id) {
									onClose();
									onOpenRoomSettings(id);
								}
							}
						: undefined
				}
				onNewPart={contextSession?.owner?.kind === "group" ? () => openGroupNewPart(contextSession) : undefined}
				onDelete={() => {
					if (contextSession) {
						setDeleteError(null);
						setPendingDeleteSession(contextSession);
					}
				}}
				onDeleteIdentity={
					contextSession?.owner?.kind === "bot" && onDeleteBot
						? () => onDeleteBot(contextSession.owner!.id)
						: contextSession?.owner?.kind === "group" && onDeleteGroup
							? () => onDeleteGroup(contextSession.owner!.id)
							: undefined
				}
			/>
			<ConfirmDialog
				open={pendingDeleteSession !== null}
				title={t("general.confirmDeleteSession")}
				confirmLabel={t("settings.delete")}
				busy={deleteBusy}
				destructive
				error={deleteError}
				onConfirm={() => void confirmDeleteSession()}
				onClose={() => {
					if (deleteBusy) return;
					setPendingDeleteSession(null);
					setDeleteError(null);
				}}
			/>
		</div>
	);
	return typeof document === "undefined" ? sheet : createPortal(sheet, document.body);
}

function usePrefersReducedMotion(): boolean {
	const [reduced, setReduced] = useState(false);
	useEffect(() => {
		const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
		if (!mq) return;
		setReduced(mq.matches);
		const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);
	return reduced;
}

/** Reveal width of the trailing action pair (rename + delete, 68px each + 6 gap). */
const SWIPE_ACTIONS_PX = 142;

/**
 * One session row with iOS-style trailing swipe actions (design 二期 F4):
 * pointer-drag follows the finger, past half the reveal width (or a quick
 * flick) it snaps open; otherwise it springs shut. Delete uses an inline
 * two-step confirm (the button itself turns solid red) instead of a system
 * dialog. Rename swaps the title for an inline input; Enter commits.
 */
function SwipeableRow({
	client,
	session,
	identity,
	photoSrc,
	active,
	pinned,
	depth = 0,
	childCount = 0,
	childrenExpanded = false,
	onToggleChildren,
	forceRenaming,
	onRenameDone,
	onTogglePin,
	onOpenContextMenu,
	read,
	anySwiped,
	onSwiped,
	onSelect,
}: {
	client: SessionClient;
	session: WorkspaceSessionInfo;
	identity?: LaneIdentity;
	photoSrc?: string;
	active: boolean;
	pinned: boolean;
	depth?: number;
	childCount?: number;
	childrenExpanded?: boolean;
	onToggleChildren?(): void;
	forceRenaming: boolean;
	onRenameDone(): void;
	onTogglePin(): void;
	onOpenContextMenu(): void;
	/** Host read state for this row; absent = read (no record). */
	read?: SessionReadMark;
	anySwiped: boolean;
	onSwiped(id: string | null): void;
	onSelect(): void;
}): ReactNode {
	const [offset, setOffset] = useState(0); // >0 = right swipe (pin), <0 = left swipe (rename/delete)
	const [dragging, setDragging] = useState(false);
	const [settle, setSettle] = useState(260);
	const [confirming, setConfirming] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [title, setTitle] = useState(session.title ?? "");
	const startX = useRef(0);
	const startY = useRef(0);
	const baseAtStart = useRef(0);
	const axisRef = useRef<"none" | "horizontal" | "vertical">("none");
	const moved = useRef(false);
	const offsetRef = useRef(0);
	const lastSample = useRef<DragSample | null>(null);
	const velocity = useRef(0);
	const thresholdSide = useRef<"none" | "left" | "right">("none");
	const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const longPressTriggered = useRef(false);

	const clearLongPress = useCallback((): void => {
		if (longPressTimer.current !== null) {
			clearTimeout(longPressTimer.current);
			longPressTimer.current = null;
		}
	}, []);

	useEffect(() => clearLongPress, [clearLongPress]);

	useEffect(() => {
		if (forceRenaming) {
			setTitle(session.title ?? "");
			setRenaming(true);
		}
	}, [forceRenaming, session.title]);

	const openLeft = offset <= -SWIPE_ACTIONS_PX + 2;
	const openRight = offset >= SWIPE_PIN_PX - 2;
	const open = openLeft || openRight;
	// 标题之外，运行/未读/失败/暂停是列表里唯一无法从文本得知的状态；行尾
	// 菜单区整体 aria-hidden，读屏拿不到。空闲行保持静默——每行都念「空闲」
	// 会淹掉标题。失败只表示「未读且最近一轮失败」，与桌面同一语义。
	const failed = read?.unread === true && read.failed === true;
	const unread = read?.unread === true;
	const statusLabel = session.working
		? t("shell.sessionWorking")
		: failed
			? t("general.sessionUnreadFailed")
			: unread
				? t("general.sessionUnread")
				: session.paused
					? t("shell.sessionPaused")
					: null;
	const dotState = failed ? "failed" : unread ? "unread" : session.paused ? "paused" : "idle";
	// Row state resets when another row opens.
	useEffect(() => {
		if (anySwiped) {
			setOffset(0);
			offsetRef.current = 0;
			setConfirming(false);
		}
	}, [anySwiped]);

	const onPointerDown = useCallback(
		(e: React.PointerEvent) => {
			if (e.button === 2) return;
			startX.current = e.clientX;
			startY.current = e.clientY;
			baseAtStart.current = offset;
			offsetRef.current = offset;
			axisRef.current = "none";
			moved.current = false;
			longPressTriggered.current = false;
			thresholdSide.current = "none";
			velocity.current = 0;
			lastSample.current = { pos: e.clientX, t: e.timeStamp };
			setDragging(true);
			clearLongPress();
			longPressTimer.current = setTimeout(() => {
				longPressTimer.current = null;
				if (!moved.current && axisRef.current === "none") {
					longPressTriggered.current = true;
					setDragging(false);
					hapticSemantic("impact");
					onOpenContextMenu();
				}
			}, SESSION_LONG_PRESS_MS);
		},
		[offset, clearLongPress, onOpenContextMenu],
	);

	const onPointerMove = useCallback(
		(e: React.PointerEvent) => {
			if (!dragging) return;
			const dx = e.clientX - startX.current;
			const dy = e.clientY - startY.current;
			if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
				clearLongPress();
			}
			if (axisRef.current === "vertical") return;
			if (axisRef.current === "none") {
				if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 1.1) {
					axisRef.current = "vertical";
					clearLongPress();
					return;
				}
				if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
					axisRef.current = "horizontal";
					moved.current = true;
					clearLongPress();
					try {
						e.currentTarget.setPointerCapture(e.pointerId);
					} catch {
						// synthetic pointer events in tests may omit pointer capture
					}
				} else {
					return;
				}
			}
			const raw = baseAtStart.current + dx;
			const next = rubberBandSwipe(raw, -SWIPE_ACTIONS_PX, SWIPE_PIN_PX);
			if (next >= SWIPE_THRESHOLD_PX && thresholdSide.current !== "right") {
				thresholdSide.current = "right";
				hapticSemantic("tick");
			} else if (next <= -SWIPE_THRESHOLD_PX && thresholdSide.current !== "left") {
				thresholdSide.current = "left";
				hapticSemantic("tick");
			} else if (Math.abs(next) < SWIPE_THRESHOLD_PX * 0.7) {
				thresholdSide.current = "none";
			}
			offsetRef.current = next;
			setOffset(next);
			velocity.current = velocityFrom(lastSample.current, { pos: e.clientX, t: e.timeStamp });
			lastSample.current = { pos: e.clientX, t: e.timeStamp };
		},
		[dragging, clearLongPress],
	);

	const onPointerUp = useCallback((): void => {
		clearLongPress();
		if (!dragging) return;
		setDragging(false);
		if (!moved.current || axisRef.current !== "horizontal") return;
		const current = offsetRef.current;
		let target = 0;
		if (current > 0) {
			const willPinOpen = isFlick(velocity.current, 1) || current >= SWIPE_THRESHOLD_PX;
			const willClose = isFlick(velocity.current, -1);
			target = willPinOpen && !willClose ? SWIPE_PIN_PX : 0;
		} else if (current < 0) {
			const willDeleteOpen = isFlick(velocity.current, -1) || current <= -SWIPE_THRESHOLD_PX;
			const willClose = isFlick(velocity.current, 1);
			target = willDeleteOpen && !willClose ? -SWIPE_ACTIONS_PX : 0;
		}
		setSettle(settleMs(target - current, velocity.current));
		setOffset(target);
		offsetRef.current = target;
		if (target !== 0) {
			onSwiped(session.id);
			setConfirming(false);
		} else {
			onSwiped(null);
		}
	}, [dragging, clearLongPress, onSwiped, session.id]);

	const commitRename = useCallback(async () => {
		const next = title.trim();
		setRenaming(false);
		onRenameDone();
		if (!next || next === (session.title ?? "")) return;
		try {
			await client.rpc("session.rename", { sessionId: session.id, title: next });
			haptic(8);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("tools.sessionRenameFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		}
	}, [client, session.id, session.title, title, onRenameDone]);

	const doDelete = useCallback(async () => {
		if (!confirming) {
			setConfirming(true);
			haptic(30);
			return;
		}
		try {
			await client.rpc("session.delete", { sessionId: session.id });
			haptic(15);
			setConfirming(false);
		} catch (error) {
			setConfirming(false);
			pushActionToast({
				kind: "error",
				message: t("tools.sessionDeleteFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		}
	}, [client, confirming, session.id]);

	const rowLane = laneOf(session);
	const avatarState = session.working ? "working" : session.paused ? "waiting" : "listening";
	const botAvatar =
		rowLane === "bot" || rowLane === "group"
			? botFace(
					{
						id: identity?.id ?? session.owner?.id ?? session.id,
						avatar: identity?.avatar,
						mascotFaceColor: identity?.mascotFaceColor,
						material: identity?.material,
					},
					KNOWN_AVATAR_PRESETS,
				)
			: null;
	const botTint =
		rowLane === "bot" || rowLane === "group"
			? identity?.color || tintFromText(identity?.name ?? session.ownerName ?? session.id)
			: undefined;

	return (
		<div className="ss-swipe" data-swipe-session-id={session.id} data-swipe-offset={Math.round(offset)}>
			<div
				className="ss-swipe-lead"
				data-swipe-side="left"
				data-open={openRight || offset > 12 ? "true" : undefined}
				aria-hidden={!openRight}
				inert={!openRight}
			>
				<button
					type="button"
					tabIndex={openRight ? 0 : -1}
					className="ss-swipe-btn ss-swipe-btn--pin"
					data-swipe-action="pin"
					onClick={() => {
						onTogglePin();
						setOffset(0);
						offsetRef.current = 0;
						onSwiped(null);
					}}
				>
					{pinned ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />}
					<span>{pinned ? t("shell.sessionUnpin") : t("shell.sessionPin")}</span>
				</button>
			</div>
			<div
				className="ss-swipe-actions"
				data-swipe-side="right"
				data-open={openLeft || offset < -12 ? "true" : undefined}
				aria-hidden={!openLeft}
				inert={!openLeft}
			>
				<button
					type="button"
					tabIndex={openLeft ? 0 : -1}
					className="ss-swipe-btn ss-swipe-btn--rename"
					data-swipe-action="rename"
					onClick={() => {
						setTitle(session.title ?? "");
						setRenaming(true);
						haptic(8);
					}}
				>
					<Pencil size={13} aria-hidden />
					<span>{t("settings.rename")}</span>
				</button>
				<button
					type="button"
					tabIndex={openLeft ? 0 : -1}
					className={`ss-swipe-btn${confirming ? " ss-swipe-btn--confirm" : " ss-swipe-btn--delete"}`}
					data-swipe-action="delete"
					onClick={() => void doDelete()}
				>
					<Trash2 size={13} aria-hidden />
					<span>{confirming ? t("settings.confirmDelete") : t("settings.delete")}</span>
				</button>
			</div>
			{renaming ? (
				<div className="ss-item ss-item--active ss-rename">
					<input
						className="ss-rename-input"
						value={title}
						autoFocus
						onChange={e => setTitle(e.target.value)}
						onKeyDown={e => {
							if (e.key === "Enter") void commitRename();
							if (e.key === "Escape") {
								setRenaming(false);
								onRenameDone();
							}
						}}
						onBlur={() => void commitRename()}
						aria-label={t("settings.rename")}
					/>
				</div>
			) : (
				<div
					className={`ss-item-shell${active ? " ss-item-shell--active" : ""}${pinned ? " ss-item-shell--pinned" : ""}${depth > 0 ? " ss-item-shell--child" : ""}`}
					style={{
						transform: `translateX(${offset}px)`,
						transition: dragging ? "none" : `transform ${settle}ms var(--spring-liquid)`,
					}}
				>
					<button
						type="button"
						className={`ss-item${active ? " ss-item--active" : ""}${pinned ? " ss-item--pinned" : ""}${depth > 0 ? " ss-item--child" : ""}`}
						data-session-id={session.id}
						data-session-depth={depth > 0 ? String(depth) : undefined}
						data-pinned={pinned ? "true" : undefined}
						aria-current={active ? "true" : undefined}
						onContextMenu={event => {
							event.preventDefault();
							clearLongPress();
							longPressTriggered.current = true;
							hapticSemantic("impact");
							onOpenContextMenu();
						}}
						onClick={() => {
							if (longPressTriggered.current) {
								longPressTriggered.current = false;
								return;
							}
							if (moved.current) return;
							if (open) {
								setOffset(0);
								offsetRef.current = 0;
								onSwiped(null);
								return;
							}
							onSelect();
						}}
						onPointerDown={onPointerDown}
						onPointerMove={onPointerMove}
						onPointerUp={onPointerUp}
						onPointerCancel={onPointerUp}
					>
						<span className="ss-item-avatar-shell">
							<span className="ss-item-avatar-wrap" aria-hidden="true">
								{botAvatar ? (
									<AgentAvatar
										state={avatarState}
										size={28}
										preset={botAvatar.preset}
										seed={botAvatar.seed}
										style={botAvatar.style}
										tint={botTint}
										ink={botAvatar.faceColor}
										material={botAvatar.material}
										photoSrc={photoSrc}
									/>
								) : (
									<AgentAvatar state={avatarState} size={28} seed={session.id} />
								)}
							</span>
							{/* 必须 `role="img"`：裸 span 的 generic role 会丢弃 aria-label，
							 * 有它标签才能并入行按钮的名字而不是覆盖标题。图标本身留
							 * aria-hidden，同一个状态只念一次。 */}
							<span
								className="ss-item-status ss-item-status--corner"
								role={statusLabel ? "img" : undefined}
								aria-label={statusLabel ?? undefined}
								aria-hidden={statusLabel ? undefined : true}
							>
								{session.working ? (
									<Loader2 size={11} className="ss-spin" aria-hidden />
								) : (
									<span
										className={`ss-item-dot${dotState === "idle" ? "" : ` ss-item-dot--${dotState}`}`}
										aria-hidden
									/>
								)}
							</span>
						</span>
						<span className="ss-item-body">
							<span className="ss-item-title">
								{pinned && <Pin size={11} className="ss-item-pin-ico" aria-label={t("shell.sessionPinned")} />}
								{/* A lane row leads with the identity, not the transcript's
								 *  first line: several bots would otherwise all read 新会话,
								 *  and which one this is belongs at the top. The session's own
								 *  title stays as the second line, where a project row keeps
								 *  its path. */}
								{session.owner && session.ownerName
									? session.ownerName
									: (session.title ?? t("transcript.untitledSession"))}
							</span>
							{session.owner && session.ownerName ? (
								session.title ? (
									<span className="ss-item-cwd" title={session.title}>
										{session.title}
									</span>
								) : null
							) : session.cwd ? (
								<span className="ss-item-cwd" title={session.cwd}>
									{shortenPath(session.cwd)}
								</span>
							) : null}
						</span>
						<span className="ss-item-meta">
							<span className="ss-item-count">
								{t("transcript.messagesWithCount", { count: String(session.messageCount) })}
							</span>
							<span className="ss-item-when">{formatWhen(session.updatedAt)}</span>
						</span>
						{active && (
							<span className="ss-item-check" aria-hidden>
								<Check size={14} />
							</span>
						)}
					</button>
					{childCount > 0 && onToggleChildren && (
						<button
							type="button"
							className="ss-tree-toggle"
							data-session-tree-toggle={session.id}
							aria-expanded={childrenExpanded}
							aria-label={t("tools.sessionChildCount", { count: String(childCount) })}
							onClick={event => {
								event.stopPropagation();
								onToggleChildren();
							}}
						>
							{childrenExpanded ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
							<span>{t("tools.sessionChildCount", { count: String(childCount) })}</span>
						</button>
					)}
				</div>
			)}
		</div>
	);
}
