import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import {
	CheckCheck,
	ChevronDown,
	ListFilter,
	Monitor,
	Pin,
	PinOff,
	Plus,
	Search,
	Settings,
	Trash2,
	X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { botFace } from "../../lib/bot-face";
import { isPhotoAvatar, useBotPhotos } from "../../lib/bot-photo";
import { tintFromText } from "../../lib/bot-tints";
import type { SessionClient } from "../../lib/client";
import { type DragSample, isFlick, settleMs, velocityFrom } from "../../lib/drag-settle";
import { formatWhen } from "../../lib/format";
import { hapticSemantic } from "../../lib/haptics";
import type { RpcClient } from "../../lib/rpc";
import { MuseBrandMark } from "./MuseBrandMark";
import { PullToRefresh } from "./PullToRefresh";
import { Segmented } from "./Segmented";
import {
	type LaneIdentity,
	type MobileLaneFilter,
	orphanIdentities,
	rubberBandSwipe,
	SESSION_LONG_PRESS_MS,
	SessionContextMenu,
	SWIPE_PIN_PX,
	SWIPE_THRESHOLD_PX,
	usePinnedSessions,
} from "./SessionsSheet";
import { laneOf } from "./session-lane";
import "../../styles/mobile-split.css";

const KNOWN_AVATAR_PRESETS = AVATAR_PRESETS.map(preset => preset.id);
const SPLIT_SWIPE_DELETE_PX = 84;

/** Minimum viewport width (CSS px) for the wide-mobile / tablet / unfolded
 *  foldable master-detail split layout. */
export const MOBILE_SPLIT_MIN_WIDTH_PX = 720;

export type SplitSessionFilter = "all" | "working" | "idle" | "unread" | "failed";

type SessionReadMark = { unread: boolean; failed: boolean };

/**
 * True when the mobile shell should render the master-detail split layout:
 * mobile surface, not a desktop window, at least 720px wide, and not
 * overridden by HarmonyOS's native side rail.
 */
export function isMobileSplitActive(mobile: boolean, desktop: boolean): boolean {
	if (!mobile || desktop) return false;
	if (typeof window === "undefined" || typeof document === "undefined") return false;
	if (document.documentElement.dataset.harmonyChrome === "rail") return false;
	return window.innerWidth >= MOBILE_SPLIT_MIN_WIDTH_PX;
}

/** Reactive wrapper around `isMobileSplitActive` across resizes, rotations, and
 *  HarmonyOS chrome attribute updates. */
export function useMobileSplitMode(mobile: boolean, desktop: boolean): boolean {
	const [split, setSplit] = useState(() => isMobileSplitActive(mobile, desktop));
	useEffect(() => {
		const sync = (): void => setSplit(isMobileSplitActive(mobile, desktop));
		sync();
		if (typeof window === "undefined" || typeof document === "undefined") return;
		const mq = window.matchMedia?.(`(min-width: ${MOBILE_SPLIT_MIN_WIDTH_PX}px)`);
		mq?.addEventListener("change", sync);
		window.addEventListener("resize", sync);
		window.addEventListener("orientationchange", sync);
		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-harmony-chrome"],
		});
		return () => {
			mq?.removeEventListener("change", sync);
			window.removeEventListener("resize", sync);
			window.removeEventListener("orientationchange", sync);
			observer.disconnect();
		};
	}, [mobile, desktop]);
	return split;
}

/** Last non-empty path segment for compact `host · project` subtitles. */
export function projectBasename(cwd: string | null | undefined): string {
	if (!cwd) return "";
	const trimmed = cwd.replace(/[\\/]+$/, "");
	if (!trimmed) return "";
	const parts = trimmed.split(/[\\/]/);
	return parts[parts.length - 1] ?? "";
}

export interface MobileSplitSidebarProps {
	open: boolean;
	sessions: readonly WorkspaceSessionInfo[];
	focusedSessionId: string | null;
	/** Label displayed inside the top host selector pill (e.g. "All devices" or active host). */
	hostPillLabel: string;
	/** Host name shown in each session row's `host · project` subtitle. */
	hostRowName: string;
	/** Optional live client for fetching uploaded bot photos (`bot.avatarRead`). */
	client?: SessionClient;
	/** Bot & room identities (drives rich avatars on bot sessions and 1-tap unstarted bot rows). */
	laneIdentities?: readonly LaneIdentity[];
	onOpenDevices(): void;
	onOpenSettings(): void;
	onSelectSession(id: string): void;
	onNewSession(): void;
	onOpenBot?(botId: string): void;
	onOpenGroup?(groupId: string): void;
	onRefresh(): void | Promise<void>;
}

/** Swipeable + long-press session row inside MobileSplitSidebar. */
function SplitSwipeableRow({
	session,
	active,
	pinned,
	read,
	rowLane,
	isBotOrGroup,
	displayTitle,
	subtitle,
	avatarNode,
	anySwiped,
	forceRenaming,
	onRenameDone,
	onSwiped,
	onSelect,
	onTogglePin,
	onRenameCommit,
	onDelete,
	onOpenContextMenu,
}: {
	session: WorkspaceSessionInfo;
	active: boolean;
	pinned: boolean;
	read?: SessionReadMark;
	rowLane: string;
	isBotOrGroup: boolean;
	displayTitle: string;
	subtitle: string;
	avatarNode: ReactNode;
	anySwiped: boolean;
	forceRenaming: boolean;
	onRenameDone(): void;
	onSwiped(id: string | null): void;
	onSelect(): void;
	onTogglePin(): void;
	onRenameCommit(title: string): void;
	onDelete(): void;
	onOpenContextMenu(): void;
}): ReactNode {
	const [offset, setOffset] = useState(0);
	const [dragging, setDragging] = useState(false);
	const [settle, setSettle] = useState(240);
	const [renaming, setRenaming] = useState(false);
	const [draft, setDraft] = useState(session.title ?? "");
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
			setDraft(session.title ?? "");
			setRenaming(true);
		}
	}, [forceRenaming, session.title]);

	useEffect(() => {
		if (anySwiped) {
			setOffset(0);
			offsetRef.current = 0;
		}
	}, [anySwiped]);

	const openRight = offset >= SWIPE_PIN_PX - 2;
	const openLeft = offset <= -SPLIT_SWIPE_DELETE_PX + 2;
	const open = openRight || openLeft;

	const onPointerDown = useCallback(
		(event: React.PointerEvent) => {
			if (event.button === 2) return;
			startX.current = event.clientX;
			startY.current = event.clientY;
			baseAtStart.current = offset;
			offsetRef.current = offset;
			axisRef.current = "none";
			moved.current = false;
			longPressTriggered.current = false;
			thresholdSide.current = "none";
			velocity.current = 0;
			lastSample.current = { pos: event.clientX, t: event.timeStamp };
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
		(event: React.PointerEvent) => {
			if (!dragging) return;
			const dx = event.clientX - startX.current;
			const dy = event.clientY - startY.current;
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
						event.currentTarget.setPointerCapture(event.pointerId);
					} catch {
						// synthetic pointer events in tests may omit pointer capture
					}
				} else {
					return;
				}
			}
			const next = rubberBandSwipe(baseAtStart.current + dx, -SPLIT_SWIPE_DELETE_PX, SWIPE_PIN_PX);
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
			velocity.current = velocityFrom(lastSample.current, { pos: event.clientX, t: event.timeStamp });
			lastSample.current = { pos: event.clientX, t: event.timeStamp };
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
			const willPin = isFlick(velocity.current, 1) || current >= SWIPE_THRESHOLD_PX;
			const willClose = isFlick(velocity.current, -1);
			target = willPin && !willClose ? SWIPE_PIN_PX : 0;
		} else if (current < 0) {
			const willDelete = isFlick(velocity.current, -1) || current <= -SWIPE_THRESHOLD_PX;
			const willClose = isFlick(velocity.current, 1);
			target = willDelete && !willClose ? -SPLIT_SWIPE_DELETE_PX : 0;
		}
		setSettle(settleMs(target - current, velocity.current));
		setOffset(target);
		offsetRef.current = target;
		onSwiped(target !== 0 ? session.id : null);
	}, [dragging, clearLongPress, onSwiped, session.id]);

	const commitRename = (): void => {
		const trimmed = draft.trim();
		setRenaming(false);
		onRenameDone();
		if (trimmed && trimmed !== (session.title ?? "")) {
			onRenameCommit(trimmed);
		}
	};

	return (
		<div className="ms-swipe" data-split-swipe-id={session.id} data-swipe-offset={Math.round(offset)}>
			<div
				className="ms-swipe-tray ms-swipe-tray--left"
				data-swipe-side="left"
				data-open={openRight || offset > 12 ? "true" : undefined}
				aria-hidden={!openRight}
				inert={!openRight}
			>
				<button
					type="button"
					tabIndex={openRight ? 0 : -1}
					className="ms-swipe-action ms-swipe-action--pin"
					data-swipe-action="pin"
					onClick={() => {
						onTogglePin();
						setOffset(0);
						offsetRef.current = 0;
						onSwiped(null);
					}}
				>
					{pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
					<span>{pinned ? t("shell.sessionUnpin") : t("shell.sessionPin")}</span>
				</button>
			</div>
			<div
				className="ms-swipe-tray ms-swipe-tray--right"
				data-swipe-side="right"
				data-open={openLeft || offset < -12 ? "true" : undefined}
				aria-hidden={!openLeft}
				inert={!openLeft}
			>
				<button
					type="button"
					tabIndex={openLeft ? 0 : -1}
					className="ms-swipe-action ms-swipe-action--delete"
					data-swipe-action="delete"
					onClick={() => {
						onDelete();
						setOffset(0);
						offsetRef.current = 0;
						onSwiped(null);
					}}
				>
					<Trash2 size={14} aria-hidden="true" />
					<span>{t("settings.delete")}</span>
				</button>
			</div>

			{renaming ? (
				<div className="ms-session-row ms-session-row--active ms-session-row--rename">
					<input
						className="ms-rename-input"
						value={draft}
						autoFocus
						aria-label={t("settings.rename")}
						onChange={event => setDraft(event.target.value)}
						onKeyDown={event => {
							if (event.key === "Enter") commitRename();
							if (event.key === "Escape") {
								setRenaming(false);
								onRenameDone();
							}
						}}
						onBlur={commitRename}
					/>
				</div>
			) : (
				<button
					type="button"
					className={`ms-session-row${active ? " ms-session-row--active" : ""}${pinned ? " ms-session-row--pinned" : ""}`}
					data-split-session-id={session.id}
					data-split-lane={rowLane}
					data-pinned={pinned ? "true" : undefined}
					aria-current={active ? "true" : undefined}
					style={{
						transform: `translateX(${offset}px)`,
						transition: dragging
							? "none"
							: `transform ${settle}ms var(--spring-liquid, cubic-bezier(0.22, 1, 0.36, 1))`,
					}}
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
					<span className="ms-session-avatar" aria-hidden="true">
						{avatarNode}
						{session.working === true ? (
							<span className="ms-session-working-dot" />
						) : read?.unread === true ? (
							<span
								className={`ms-session-unread-dot${read.failed ? " ms-session-unread-dot--failed" : ""}`}
								data-split-unread-dot={read.failed ? "failed" : "unread"}
							/>
						) : null}
					</span>
					<span className="ms-session-copy">
						<span className="ms-session-row-head">
							<span className="ms-session-title">
								{pinned && (
									<Pin size={11} className="ms-session-pin-ico" aria-label={t("shell.sessionPinned")} />
								)}
								{displayTitle}
							</span>
							<span className="ms-session-time">{formatWhen(session.updatedAt)}</span>
						</span>
						<span className="ms-session-row-sub">
							{!isBotOrGroup && <Monitor size={12} className="ms-session-sub-icon" aria-hidden="true" />}
							<span className="ms-session-sub-text">{subtitle}</span>
						</span>
					</span>
				</button>
			)}
		</div>
	);
}

/**
 * Collapsible master sidebar for wide mobile / unfolded foldable / tablet
 * split-pane view. Composes the official MusePi mascot orb badge (zero background
 * rAF), host switcher pill, All | Workbench | Bot lane switcher, AgentAvatar rows
 * wrapped in PullToRefresh, and sticky bottom "+ Ask anything, or start a run" +
 * quick search controls.
 */
export function MobileSplitSidebar({
	open,
	sessions,
	focusedSessionId,
	hostPillLabel,
	hostRowName,
	client,
	laneIdentities,
	onOpenDevices,
	onOpenSettings,
	onSelectSession,
	onNewSession,
	onOpenBot,
	onOpenGroup,
	onRefresh,
}: MobileSplitSidebarProps): ReactNode {
	const [filterOpen, setFilterOpen] = useState(false);
	const [filter, setFilter] = useState<SplitSessionFilter>("all");
	const [laneFilter, setLaneFilter] = useState<MobileLaneFilter>("all");
	const [searchOpen, setSearchOpen] = useState(false);
	const [query, setQuery] = useState("");
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const { pinnedIds, isPinned, togglePin } = usePinnedSessions();
	const [swipedId, setSwipedId] = useState<string | null>(null);
	const [contextSession, setContextSession] = useState<WorkspaceSessionInfo | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [readMarks, setReadMarks] = useState<ReadonlyMap<string, SessionReadMark>>(() => new Map());
	const aliveRef = useRef(false);

	const refreshReadMarks = useCallback(async (): Promise<void> => {
		if (!client) return;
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
			// Older daemon without sessionStatus.list: degrade silently.
		}
	}, [client]);

	const handleRefresh = useCallback(async (): Promise<void> => {
		await Promise.all([Promise.resolve(onRefresh()), refreshReadMarks()]);
	}, [onRefresh, refreshReadMarks]);

	useEffect(() => {
		if (!open || !client) {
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
	}, [open, client, refreshReadMarks]);

	const statusCounts = useMemo(() => {
		let working = 0;
		let unread = 0;
		let failed = 0;
		for (const session of sessions) {
			if (session.working === true) working += 1;
			const mark = readMarks.get(session.id);
			if (mark?.unread === true) {
				unread += 1;
				if (mark.failed === true) failed += 1;
			}
		}
		return { working, unread, failed };
	}, [readMarks, sessions]);

	const markAllRead = useCallback((): void => {
		const sessionIds = sessions.map(item => item.id);
		if (sessionIds.length === 0) return;
		hapticSemantic("confirm");
		void client?.rpc("sessionStatus.markAll", { sessionIds }).catch(() => {});
		setReadMarks(prev => {
			const next = new Map(prev);
			for (const id of sessionIds) next.set(id, { unread: false, failed: false });
			return next;
		});
		if (filter === "unread" || filter === "failed") setFilter("all");
	}, [client, filter, sessions]);

	useEffect(() => {
		if (searchOpen) searchInputRef.current?.focus();
	}, [searchOpen]);

	const rpc = useMemo<RpcClient | null>(
		() =>
			client
				? ({
						request: (method: string, params?: unknown) =>
							client.rpc(method, params as Record<string, unknown> | undefined),
					} as unknown as RpcClient)
				: null,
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

	const { workingSessions, idleSessions, botSessions, groupSessions, botOrphans, groupOrphans, totalVisible } =
		useMemo(() => {
			const q = query.trim().toLowerCase();
			const matchesLane = (session: WorkspaceSessionInfo): boolean => {
				const lane = laneOf(session);
				if (laneFilter === "workbench") return lane === "project";
				if (laneFilter === "bot") return lane === "bot" || lane === "group";
				return true;
			};
			const sorted = [...sessions]
				.filter(session => {
					if (!matchesLane(session)) return false;
					if (filter === "working" && session.working !== true) return false;
					if (filter === "idle" && session.working === true) return false;
					if (filter === "unread" && readMarks.get(session.id)?.unread !== true) return false;
					if (filter === "failed") {
						const mark = readMarks.get(session.id);
						if (mark?.unread !== true || mark?.failed !== true) return false;
					}
					if (!q) return true;
					const title = (session.title ?? "").toLowerCase();
					const ownerName = (session.ownerName ?? "").toLowerCase();
					const cwd = (session.cwd ?? "").toLowerCase();
					const project = projectBasename(session.cwd).toLowerCase();
					return (
						title.includes(q) ||
						ownerName.includes(q) ||
						cwd.includes(q) ||
						project.includes(q) ||
						hostRowName.toLowerCase().includes(q)
					);
				})
				.sort((a, b) => {
					const ap = pinnedIds.has(a.id) ? 1 : 0;
					const bp = pinnedIds.has(b.id) ? 1 : 0;
					if (ap !== bp) return bp - ap;
					return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
				});

			const working: WorkspaceSessionInfo[] = [];
			const idle: WorkspaceSessionInfo[] = [];
			const bots: WorkspaceSessionInfo[] = [];
			const groups: WorkspaceSessionInfo[] = [];
			for (const session of sorted) {
				const lane = laneOf(session);
				if (session.working === true) {
					working.push(session);
				} else if (lane === "bot") {
					bots.push(session);
				} else if (lane === "group") {
					groups.push(session);
				} else {
					idle.push(session);
				}
			}

			const includeOrphans =
				laneFilter !== "workbench" && filter !== "working" && filter !== "unread" && filter !== "failed";
			const orphans = includeOrphans
				? orphanIdentities(laneIdentities, sessions).filter(
						identity => !q || identity.name.toLowerCase().includes(q),
					)
				: [];
			const unstartedBots = orphans.filter(identity => identity.kind === "bot");
			const unstartedGroups = orphans.filter(identity => identity.kind === "group");

			return {
				workingSessions: working,
				idleSessions: idle,
				botSessions: bots,
				groupSessions: groups,
				botOrphans: unstartedBots,
				groupOrphans: unstartedGroups,
				totalVisible:
					working.length +
					idle.length +
					bots.length +
					groups.length +
					unstartedBots.length +
					unstartedGroups.length,
			};
		}, [sessions, laneIdentities, laneFilter, filter, query, hostRowName, pinnedIds, readMarks]);

	const toggleSearch = (): void => {
		setSearchOpen(prev => {
			if (prev) setQuery("");
			return !prev;
		});
	};

	const renderRow = (session: WorkspaceSessionInfo): ReactNode => {
		const active = session.id === focusedSessionId;
		const rowLane = laneOf(session);
		const isBotOrGroup = rowLane === "bot" || rowLane === "group";
		const ownerKey = session.owner ? `${session.owner.kind}:${session.owner.id}` : null;
		const identity = ownerKey ? identityMap.get(ownerKey) : undefined;
		const photoSrc = session.owner?.kind === "bot" ? botPhotos[session.owner.id] : undefined;
		const avatarState = session.working ? "working" : session.paused ? "waiting" : "listening";
		const face = isBotOrGroup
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
		const tint = isBotOrGroup
			? identity?.color || tintFromText(identity?.name ?? session.ownerName ?? session.id)
			: undefined;
		const displayTitle =
			isBotOrGroup && (identity?.name || session.ownerName)
				? (identity?.name ?? session.ownerName ?? t("transcript.untitledSession"))
				: session.title?.trim() || t("transcript.untitledSession");
		const project = projectBasename(session.cwd);
		const subtitle = isBotOrGroup
			? session.title?.trim() || hostRowName
			: project
				? `${hostRowName} · ${project}`
				: hostRowName;
		const avatarNode = face ? (
			<AgentAvatar
				state={avatarState}
				size={28}
				preset={face.preset}
				seed={face.seed}
				style={face.style}
				tint={tint}
				ink={face.faceColor}
				material={face.material}
				photoSrc={photoSrc}
			/>
		) : (
			<AgentAvatar state={avatarState} size={28} seed={session.id} />
		);
		return (
			<SplitSwipeableRow
				key={session.id}
				session={session}
				active={active}
				pinned={isPinned(session.id)}
				read={readMarks.get(session.id)}
				rowLane={rowLane}
				isBotOrGroup={isBotOrGroup}
				displayTitle={displayTitle}
				subtitle={subtitle}
				avatarNode={avatarNode}
				anySwiped={swipedId !== null && swipedId !== session.id}
				forceRenaming={renamingId === session.id}
				onRenameDone={() => setRenamingId(prev => (prev === session.id ? null : prev))}
				onSwiped={setSwipedId}
				onSelect={() => {
					void client?.rpc("sessionStatus.mark", { sessionId: session.id, read: true }).catch(() => {});
					setReadMarks(prev => {
						if (!prev.get(session.id)?.unread) return prev;
						const next = new Map(prev);
						next.set(session.id, { unread: false, failed: false });
						return next;
					});
					onSelectSession(session.id);
				}}
				onTogglePin={() => {
					togglePin(session.id);
					hapticSemantic("confirm");
				}}
				onRenameCommit={nextTitle => {
					void client?.rpc("session.rename", { sessionId: session.id, title: nextTitle }).catch(() => {});
				}}
				onDelete={() => {
					hapticSemantic("warning");
					void client?.rpc("session.delete", { sessionId: session.id }).catch(() => {});
				}}
				onOpenContextMenu={() => setContextSession(session)}
			/>
		);
	};

	const renderOrphanRow = (identity: LaneIdentity): ReactNode => {
		const face = botFace(identity, KNOWN_AVATAR_PRESETS);
		const tint = identity.color || tintFromText(identity.name);
		const photoSrc = identity.kind === "bot" ? botPhotos[identity.id] : undefined;
		return (
			<button
				key={`${identity.kind}:${identity.id}`}
				type="button"
				className="ms-session-row ms-session-row--orphan"
				data-split-orphan-id={`${identity.kind}:${identity.id}`}
				onClick={() => {
					if (identity.kind === "bot") onOpenBot?.(identity.id);
					else onOpenGroup?.(identity.id);
				}}
			>
				<span className="ms-session-avatar" aria-hidden="true">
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
				<span className="ms-session-copy">
					<span className="ms-session-row-head">
						<span className="ms-session-title">{identity.name}</span>
					</span>
					<span className="ms-session-row-sub">
						<span className="ms-session-sub-text">{t("shell.botTapToStart")}</span>
					</span>
				</span>
			</button>
		);
	};

	return (
		<aside
			className={open ? "ms-sidebar ms-sidebar--open" : "ms-sidebar ms-sidebar--collapsed"}
			aria-hidden={!open}
			data-mobile-split-sidebar=""
			data-open={open ? "true" : "false"}
		>
			<div className="ms-sidebar-inner">
				<div className="ms-sidebar-top">
					<div className="ms-brand-mark" aria-hidden="true">
						<MuseBrandMark size={32} variant="badge" className="ms-brand-emblem" />
					</div>
					<button
						type="button"
						className="ms-host-pill"
						data-split-host-pill=""
						onClick={onOpenDevices}
						aria-haspopup="dialog"
						title={hostPillLabel}
					>
						<span className="ms-host-pill-label">{hostPillLabel}</span>
						<ChevronDown size={14} className="ms-host-pill-chev" aria-hidden="true" />
					</button>
					<div className="ms-top-actions">
						<button
							type="button"
							className={filterOpen || filter !== "all" ? "ms-top-btn ms-top-btn--active" : "ms-top-btn"}
							data-split-filter-toggle=""
							onClick={() => setFilterOpen(prev => !prev)}
							aria-label={t("shell.splitFilterSessions")}
							title={t("shell.splitFilterSessions")}
							aria-expanded={filterOpen}
						>
							<ListFilter size={15} aria-hidden="true" />
							{statusCounts.unread > 0 && <span className="ms-top-btn-badge" aria-hidden="true" />}
						</button>
						<button
							type="button"
							className="ms-top-btn"
							data-split-settings-btn=""
							onClick={onOpenSettings}
							aria-label={t("settings.settings")}
							title={t("settings.settings")}
						>
							<Settings size={15} aria-hidden="true" />
						</button>
					</div>
				</div>

				<div className="ms-lane-bar" data-split-lane-switcher="">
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

				{filterOpen && (
					<div className="ms-filter-strip" role="group" aria-label={t("shell.splitFilterSessions")}>
						{(
							[
								{ id: "all", label: t("shell.splitFilterAll") },
								{
									id: "working",
									label: `${t("shell.splitWorkingGroup")}${statusCounts.working > 0 ? ` ${statusCounts.working}` : ""}`,
								},
								{ id: "idle", label: t("shell.splitIdleGroup") },
								{
									id: "unread",
									label: `${t("shell.sessionStatusUnread")}${statusCounts.unread > 0 ? ` ${statusCounts.unread}` : ""}`,
								},
							] as const
						).map(item => (
							<button
								key={item.id}
								type="button"
								className={filter === item.id ? "ms-filter-chip ms-filter-chip--active" : "ms-filter-chip"}
								data-split-filter={item.id}
								aria-pressed={filter === item.id}
								onClick={() => setFilter(filter === item.id && item.id !== "all" ? "all" : item.id)}
							>
								{item.label}
							</button>
						))}
						{statusCounts.failed > 0 && (
							<button
								type="button"
								className={`ms-filter-chip ms-filter-chip--danger${filter === "failed" ? " ms-filter-chip--active" : ""}`}
								data-split-filter="failed"
								aria-pressed={filter === "failed"}
								onClick={() => setFilter(filter === "failed" ? "all" : "failed")}
							>
								{t("shell.sessionStatusFailed")} {statusCounts.failed}
							</button>
						)}
						{statusCounts.unread > 0 && (
							<button
								type="button"
								className="ms-filter-chip ms-filter-chip--mark-all"
								data-split-mark-all-read=""
								onClick={markAllRead}
							>
								<CheckCheck size={13} aria-hidden="true" />
								<span>{t("shell.sessionMarkAllRead")}</span>
							</button>
						)}
					</div>
				)}

				{searchOpen && (
					<div className="ms-search-bar" data-split-search-bar="">
						<Search size={14} aria-hidden="true" />
						<input
							ref={searchInputRef}
							type="search"
							className="ms-search-input"
							value={query}
							onChange={event => setQuery(event.target.value)}
							onKeyDown={event => {
								if (event.key === "Escape") {
									setQuery("");
									setSearchOpen(false);
								}
							}}
							placeholder={t("shell.splitSearchPlaceholder")}
							aria-label={t("shell.splitSearchPlaceholder")}
						/>
						{query.length > 0 && (
							<button
								type="button"
								className="ms-search-clear"
								onClick={() => setQuery("")}
								aria-label={t("shell.close")}
							>
								<X size={13} aria-hidden="true" />
							</button>
						)}
					</div>
				)}

				<div className="ms-session-scroll">
					<PullToRefresh variant="list" onRefresh={handleRefresh}>
						<div className="ms-session-list">
							{workingSessions.length > 0 && (
								<div className="ms-group" data-split-group="working">
									<div className="ms-group-heading">{t("shell.splitWorkingGroup")}</div>
									{workingSessions.map(renderRow)}
								</div>
							)}
							{idleSessions.length > 0 && (
								<div className="ms-group" data-split-group="idle">
									<div className="ms-group-heading">{t("shell.splitIdleGroup")}</div>
									{idleSessions.map(renderRow)}
								</div>
							)}
							{(botSessions.length > 0 || botOrphans.length > 0) && (
								<div className="ms-group" data-split-group="bots">
									<div className="ms-group-heading">{t("shell.splitBotsGroup")}</div>
									{botSessions.map(renderRow)}
									{botOrphans.map(renderOrphanRow)}
								</div>
							)}
							{(groupSessions.length > 0 || groupOrphans.length > 0) && (
								<div className="ms-group" data-split-group="groups">
									<div className="ms-group-heading">{t("shell.splitGroupsGroup")}</div>
									{groupSessions.map(renderRow)}
									{groupOrphans.map(renderOrphanRow)}
								</div>
							)}
							{totalVisible === 0 && (
								<div className="ms-session-empty">
									{sessions.length === 0 && (laneIdentities?.length ?? 0) === 0
										? t("shell.splitNoSessions")
										: t("shell.splitNoMatches")}
								</div>
							)}
						</div>
					</PullToRefresh>
				</div>

				<div className="ms-sidebar-footer">
					<button type="button" className="ms-new-run-btn" data-split-new-run="" onClick={onNewSession}>
						<Plus size={16} aria-hidden="true" />
						<span className="ms-new-run-label">{t("shell.splitNewRun")}</span>
					</button>
					<button
						type="button"
						className={searchOpen ? "ms-search-toggle ms-search-toggle--active" : "ms-search-toggle"}
						data-split-search-toggle=""
						onClick={toggleSearch}
						aria-label={t("shell.splitSearchConversations")}
						title={t("shell.splitSearchConversations")}
						aria-expanded={searchOpen}
					>
						<Search size={16} aria-hidden="true" />
					</button>
				</div>
			</div>
			<SessionContextMenu
				session={contextSession}
				pinned={contextSession ? isPinned(contextSession.id) : false}
				unread={contextSession ? readMarks.get(contextSession.id)?.unread === true : false}
				onClose={() => setContextSession(null)}
				onTogglePin={() => {
					if (contextSession) togglePin(contextSession.id);
				}}
				onToggleRead={() => {
					if (!contextSession) return;
					const nextRead = readMarks.get(contextSession.id)?.unread === true;
					void client
						?.rpc(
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
				onRename={() => {
					if (contextSession) setRenamingId(contextSession.id);
				}}
				onFork={() => {
					if (!contextSession) return;
					if (client) {
						void client.rpc("session.fork", { sessionId: contextSession.id }).catch(() => onNewSession());
					} else {
						onNewSession();
					}
				}}
				onDelete={() => {
					if (contextSession) {
						void client?.rpc("session.delete", { sessionId: contextSession.id }).catch(() => {});
					}
				}}
			/>
		</aside>
	);
}
