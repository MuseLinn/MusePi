/**
 * Muse-inspired 5-icon Bot Management Hub (bottom sheet on portrait phone,
 * centered elevated modal card on foldable/tablet >= 600px).
 *
 * Structure on `page.id === "home"`:
 *   - Top bar: circular close button on left, copy/share bot ID action on right.
 *   - Centered hero: circular avatar with edit badge, bot name, live green Online status.
 *   - 5-icon pill segmented tab bar:
 *       1. Tasks & Routines  (`ListTodo`)    — collapsible scheduled tasks + day-grouped activity
 *       2. Permissions       (`ShieldCheck`) — approval tier, folder grants, approval history
 *       3. Workspace         (`Monitor`)     — workspace preview card + desktop control tier
 *       4. Identity          (`Fingerprint`) — model, preset, about, memory, knowledge, persona
 *       5. Connectors        (`Mail`)        — external channels, per-bot connectors, DM rooms
 *
 * Sub-pages (`memory`, `knowledge`, `routines`, `settings`, `model`, `preset`,
 * `memory-file`, `note`) push over the hub with a `<` back button in the top bar.
 */

import { useScrollShadow } from "@musepi/client-ui-primitives/client";
import { Switch } from "@musepi/client-ui-primitives/src/client/Switch";
import type { BotActivityItem, BotActivityKind, BotActivityListResult } from "@musepi/pi-wire";
import {
	Bot,
	CalendarClock,
	Check,
	ChevronLeft,
	Fingerprint,
	FolderOpen,
	ListTodo,
	Mail,
	MessageSquare,
	Monitor,
	Pencil,
	Share,
	ShieldCheck,
	Sparkles,
	X,
} from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getLocaleSnapshot, t } from "../../i18n/index.js";
import { pushActionToast } from "../../lib/action-toast";
import { useBackLayer } from "../../lib/back-stack";
import { isPhotoAvatar, useBotPhoto } from "../../lib/bot-photo";
import type { SessionClient } from "../../lib/client";
import { type DragSample, isFlick, settleMs, velocityFrom } from "../../lib/drag-settle";
import { shortenPath } from "../../lib/format";
import { haptic } from "../../lib/haptics";
import { isTopModal, useModalFocus } from "../../lib/modal-focus";
import type { RpcClient } from "../../lib/rpc";
import {
	type BotManageIdentity,
	type BotManagePage,
	BotManagePages,
	botManageTitle,
	parentManagePage,
} from "./BotManagePages";
import { CollapsibleRoutinesSummary, routinesFor, type RoutineView } from "./Routines";
import "../../styles/bot-manage-hub.css";

const DRAG_DISMISS_PX = 120;

export type BotHubTab = "tasks" | "permissions" | "workspace" | "identity" | "connectors";

export const BOT_HUB_TABS: ReadonlyArray<BotHubTab> = ["tasks", "permissions", "workspace", "identity", "connectors"];

type PermissionLevel = "inherit" | "always-ask" | "write" | "review" | "yolo";
type ComputerLevel = "default" | "off" | "view" | "background" | "foreground" | "full";

interface ApprovalAuditEntry {
	id?: string;
	tool?: string;
	outcome?: string;
	timestamp?: number;
}

interface ChannelSummary {
	id: string;
	kind: string;
	name: string;
	botId?: string;
	connected?: boolean;
}

interface ConnectorRow {
	name: string;
	connectorId?: string;
	status?: string;
	offForBots?: string[];
	authRequired?: boolean;
}

function usePrefersReducedMotion(): boolean {
	const [reduced, setReduced] = useState(false);
	useEffect(() => {
		const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
		if (!media) return;
		const update = (): void => setReduced(media.matches);
		update();
		media.addEventListener("change", update);
		return () => media.removeEventListener("change", update);
	}, []);
	return reduced;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function localDayKey(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatDayHeading(ms: number, nowMs: number, locale: string): string {
	const todayKey = localDayKey(nowMs);
	const itemKey = localDayKey(ms);
	if (itemKey === todayKey) return t("agents.botActivityToday");
	const yesterday = new Date(nowMs);
	yesterday.setDate(yesterday.getDate() - 1);
	if (itemKey === localDayKey(yesterday.getTime())) return t("agents.botActivityYesterday");
	try {
		return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(ms));
	} catch {
		return itemKey;
	}
}

function formatActivityTime(ms: number, locale: string): string {
	if (!Number.isFinite(ms) || ms <= 0) return "";
	try {
		return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(new Date(ms));
	} catch {
		const d = new Date(ms);
		return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	}
}

function activityIcon(kind: BotActivityKind): ReactNode {
	switch (kind) {
		case "routine":
			return <CalendarClock size={16} aria-hidden />;
		case "channel":
			return <Mail size={16} aria-hidden />;
		case "helper":
			return <Sparkles size={16} aria-hidden />;
		case "work":
			return <Bot size={16} aria-hidden />;
		case "turn":
			return <MessageSquare size={16} aria-hidden />;
	}
}

function activityStatusLabel(status: BotActivityItem["status"]): string | null {
	if (status === "running") return t("agents.workStatusRunning");
	if (status === "failed") return t("agents.botActivityStatusFailed");
	if (status === "stopped") return t("agents.botActivityStatusStopped");
	return null;
}

function outcomeLabel(outcome: string | undefined): string {
	switch (outcome) {
		case "allowed":
			return t("agents.botManagePermissionOutcomeAllowed");
		case "rejected":
			return t("agents.botManagePermissionOutcomeRejected");
		case "manual":
			return t("agents.botManagePermissionOutcomeManual");
		case "cancelled":
			return t("agents.botManagePermissionOutcomeCancelled");
		case "superseded":
			return t("agents.botManagePermissionOutcomeSuperseded");
		case "expired":
			return t("agents.botManagePermissionOutcomeExpired");
		default:
			return outcome ?? "";
	}
}

export function groupActivityByDay(
	items: readonly BotActivityItem[],
	nowMs = Date.now(),
	locale = getLocaleSnapshot(),
): Array<{ key: string; label: string; items: BotActivityItem[] }> {
	const groups: Array<{ key: string; label: string; items: BotActivityItem[] }> = [];
	const byKey = new Map<string, { key: string; label: string; items: BotActivityItem[] }>();
	for (const item of items) {
		const ts = item.timestamp || nowMs;
		const key = localDayKey(ts);
		let bucket = byKey.get(key);
		if (!bucket) {
			bucket = { key, label: formatDayHeading(ts, nowMs, locale), items: [] };
			byKey.set(key, bucket);
			groups.push(bucket);
		}
		bucket.items.push(item);
	}
	return groups;
}

export function BotManageSheet({
	client,
	bot,
	open,
	onClose,
	readOnly,
	onSaved,
	onOpenDm,
	initialTab = "tasks",
	online = true,
	onOpenWorkspace,
	onNewRoutine,
	sessionId,
}: {
	client: SessionClient;
	bot: BotManageIdentity;
	open: boolean;
	onClose(): void;
	readOnly?: boolean;
	onSaved?(next: BotManageIdentity): void;
	/** Open one direct room's timeline (host owns the session switch). */
	onOpenDm?(roomId: string): void;
	/** Starting hub tab when the sheet opens (defaults to Tasks & Routines). */
	initialTab?: BotHubTab;
	/** Live connection state shown under the bot name in the hero. */
	online?: boolean;
	/** Optional callback to jump into the bot's workspace preview. */
	onOpenWorkspace?(workspacePath: string): void;
	/** Optional callback to create a new routine bound to this bot. */
	onNewRoutine?(): void;
	/** Optional session ID to scope approval.audit; falls back to client.focusedSessionId. */
	sessionId?: string | null;
}): ReactNode {
	const [page, setPage] = useState<BotManagePage>({ id: "home" });
	const [activeTab, setActiveTab] = useState<BotHubTab>(initialTab);
	const [copiedId, setCopiedId] = useState(false);

	// ── Tab 1: Routines + Activity ────────────────────────────────────────────
	const [routines, setRoutines] = useState<RoutineView[] | null>(null);
	const [routinesFailed, setRoutinesFailed] = useState(false);
	const [routineBusy, setRoutineBusy] = useState(false);

	const [activityRunning, setActivityRunning] = useState<BotActivityItem[]>([]);
	const [activityItems, setActivityItems] = useState<BotActivityItem[]>([]);
	const [activityCursor, setActivityCursor] = useState<number | undefined>(undefined);
	const [activityLoading, setActivityLoading] = useState(false);
	const [activityFailed, setActivityFailed] = useState(false);
	const [activityReloadNonce, setActivityReloadNonce] = useState(0);

	// ── Tab 2: Permissions, Grants & Approval History ─────────────────────────
	const [grants, setGrants] = useState<string[] | null>(null);
	const [audit, setAudit] = useState<ApprovalAuditEntry[] | null>(null);
	const [auditFailed, setAuditFailed] = useState(false);
	const [policyBusy, setPolicyBusy] = useState(false);

	// ── Tab 5: Channels, Connectors & DM Rooms ────────────────────────────────
	const [channels, setChannels] = useState<ChannelSummary[] | null>(null);
	const [connectors, setConnectors] = useState<ConnectorRow[] | null>(null);
	const [connectorBusy, setConnectorBusy] = useState<string | null>(null);
	const [dmRooms, setDmRooms] = useState<Array<{ id: string; name: string }>>([]);

	const rpc = useMemo(
		() => ({ call: <T,>(method: string, params?: Record<string, unknown>) => client.rpc<T>(method, params) }),
		[client],
	);
	const rpcClient = useMemo(
		() =>
			({
				request: (method: string, params?: unknown) =>
					client.rpc(method, params as Record<string, unknown> | undefined),
			}) as unknown as RpcClient,
		[client],
	);
	const botPhoto = useBotPhoto(rpcClient, bot.id, open && isPhotoAvatar(bot.avatar));

	// Reset page and tab when opened.
	useEffect(() => {
		if (open) {
			setPage({ id: "home" });
			setActiveTab(initialTab);
		}
	}, [open, initialTab]);

	// Fetch routines for the collapsible scheduled-tasks summary.
	useEffect(() => {
		if (!open) return;
		let alive = true;
		setRoutinesFailed(false);
		void client
			.rpc<{ tasks?: Record<string, unknown>[] }>("cron.list")
			.then(res => {
				if (alive) setRoutines(routinesFor(res?.tasks ?? [], [bot.id]));
			})
			.catch(() => {
				if (alive) {
					setRoutinesFailed(true);
					setRoutines([]);
				}
			});
		return () => {
			alive = false;
		};
	}, [client, bot.id, open]);

	// Fetch unified bot activity when Tasks tab is active.
	useEffect(() => {
		if (!open || activeTab !== "tasks") return;
		let alive = true;
		setActivityLoading(true);
		setActivityFailed(false);
		void client
			.rpc<BotActivityListResult>("bot.activity.list", { botId: bot.id, limit: 40 })
			.then(res => {
				if (!alive) return;
				setActivityRunning(Array.isArray(res?.running) ? [...res.running] : []);
				setActivityItems(Array.isArray(res?.items) ? [...res.items] : []);
				setActivityCursor(typeof res?.nextBeforeTimestamp === "number" ? res.nextBeforeTimestamp : undefined);
			})
			.catch(() => {
				if (alive) {
					setActivityFailed(true);
					setActivityRunning([]);
					setActivityItems([]);
					setActivityCursor(undefined);
				}
			})
			.finally(() => {
				if (alive) setActivityLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [client, bot.id, open, activeTab, activityReloadNonce]);

	// Lazily load folder grants & approval audit when Permissions tab is selected.
	useEffect(() => {
		if (!open || activeTab !== "permissions") return;
		let alive = true;
		setAuditFailed(false);
		void client
			.rpc<{ dirs?: unknown } | string[]>("bot.grants", { id: bot.id })
			.then(res => {
				if (!alive) return;
				const list = Array.isArray(res) ? res : Array.isArray(res?.dirs) ? (res.dirs as unknown[]) : [];
				setGrants(list.filter((d): d is string => typeof d === "string" && d.trim() !== ""));
			})
			.catch(() => {
				if (alive) setGrants([]);
			});
		const auditSessionId = sessionId ?? client.focusedSessionId ?? undefined;
		void client
			.rpc<{ records?: ApprovalAuditEntry[]; entries?: ApprovalAuditEntry[] } | ApprovalAuditEntry[]>(
				"approval.audit",
				{ ...(auditSessionId ? { sessionId: auditSessionId } : {}), limit: 15 },
			)
			.then(res => {
				if (!alive) return;
				const rows = Array.isArray(res)
					? res
					: Array.isArray(res?.records)
						? res.records
						: Array.isArray(res?.entries)
							? res.entries
							: [];
				setAudit(rows);
			})
			.catch(() => {
				if (alive) {
					setAuditFailed(true);
					setAudit([]);
				}
			});
		return () => {
			alive = false;
		};
	}, [client, bot.id, open, activeTab, sessionId]);

	// Lazily load channels, connectors, and DM rooms when Connectors tab is open (or DM rooms when open).
	useEffect(() => {
		if (!open || !onOpenDm) {
			setDmRooms([]);
			return;
		}
		let alive = true;
		void client
			.rpc<Array<{ id?: unknown; name?: unknown; dm?: unknown; memberIds?: unknown }>>("group.list")
			.then(rooms => {
				if (!alive || !Array.isArray(rooms)) return;
				setDmRooms(
					rooms
						.filter(
							room =>
								room.dm === true &&
								Array.isArray(room.memberIds) &&
								(room.memberIds as unknown[]).includes(bot.id),
						)
						.map(room => ({ id: String(room.id ?? ""), name: String(room.name ?? room.id ?? "") }))
						.filter(room => room.id !== ""),
				);
			})
			.catch(() => {
				if (alive) setDmRooms([]);
			});
		return () => {
			alive = false;
		};
	}, [client, bot.id, open, onOpenDm]);

	useEffect(() => {
		if (!open || activeTab !== "connectors") return;
		let alive = true;
		void client
			.rpc<Array<Record<string, unknown>> | { channels?: Array<Record<string, unknown>> }>("channels.list")
			.then(res => {
				if (!alive) return;
				const raw = Array.isArray(res) ? res : Array.isArray(res?.channels) ? res.channels : [];
				const parsed: ChannelSummary[] = raw
					.filter(row => row && typeof row === "object")
					.map((row, idx) => ({
						id: String(row.id ?? row.kind ?? idx),
						kind: String(row.kind ?? row.type ?? "channel"),
						name: String(row.name ?? row.label ?? row.kind ?? row.id ?? ""),
						botId: typeof row.botId === "string" ? row.botId : undefined,
						connected: row.connected === true || row.status === "connected" || row.enabled === true,
					}))
					.filter(row => row.name !== "");
				setChannels(parsed);
			})
			.catch(() => {
				if (alive) setChannels([]);
			});

		const cwd = bot.workspace?.trim();
		if (cwd) {
			void client
				.rpc<{ servers?: ConnectorRow[] }>("connectors.list", { cwd })
				.then(res => {
					if (!alive) return;
					setConnectors(Array.isArray(res?.servers) ? res.servers : []);
				})
				.catch(() => {
					if (alive) setConnectors([]);
				});
		} else {
			setConnectors([]);
		}
		return () => {
			alive = false;
		};
	}, [client, bot.workspace, open, activeTab]);

	// ── Sheet drag / exit animation & focus management ────────────────────────
	const [stage, setStage] = useState<"hidden" | "open" | "closing">(open ? "open" : "hidden");
	const [dragY, setDragY] = useState(0);
	const [draggingState, setDraggingState] = useState(false);
	const [settle, setSettle] = useState(280);
	const dragging = useRef(false);
	const startY = useRef(0);
	const dragYRef = useRef(0);
	const velocity = useRef(0);
	const lastSample = useRef<DragSample>({ pos: 0, t: 0 });
	const sheetRef = useModalFocus<HTMLDivElement>(stage !== "hidden");
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(bodyRef);
	const prefersReduced = usePrefersReducedMotion();

	useEffect(() => {
		if (bodyRef.current) bodyRef.current.scrollTop = 0;
	}, [activeTab, page.id]);

	useEffect(() => {
		setStage(prev => (open ? "open" : prev === "open" ? "closing" : "hidden"));
	}, [open]);

	useEffect(() => {
		if (open) return;
		setDragY(0);
		dragYRef.current = 0;
	}, [open]);

	useBackLayer(
		88,
		open,
		useCallback(() => {
			if (page.id !== "home") {
				setPage(parentManagePage(page));
				return true;
			}
			onClose();
			return true;
		}, [onClose, page]),
	);

	useEffect(() => {
		const onKey = (event: KeyboardEvent | globalThis.KeyboardEvent): void => {
			const sheet = sheetRef.current;
			if (event.key !== "Escape" || !sheet || !isTopModal(sheet)) return;
			event.preventDefault();
			event.stopPropagation();
			if (page.id !== "home") setPage(parentManagePage(page));
			else onClose();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [onClose, page, sheetRef]);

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
		(event: React.PointerEvent) => {
			if (prefersReduced) return;
			dragging.current = true;
			setDraggingState(true);
			startY.current = event.clientY;
			dragYRef.current = 0;
			velocity.current = 0;
			lastSample.current = { pos: event.clientY, t: event.timeStamp };
		},
		[prefersReduced],
	);
	const onDragMove = useCallback((event: React.PointerEvent) => {
		if (!dragging.current) return;
		const dy = Math.max(0, event.clientY - startY.current);
		dragYRef.current = dy;
		setDragY(dy);
		velocity.current = velocityFrom(lastSample.current, { pos: event.clientY, t: event.timeStamp });
		lastSample.current = { pos: event.clientY, t: event.timeStamp };
	}, []);
	const onDragEnd = useCallback(() => {
		if (!dragging.current) return;
		dragging.current = false;
		setDraggingState(false);
		const dy = dragYRef.current;
		if (dy >= DRAG_DISMISS_PX || isFlick(velocity.current, 1)) {
			setSettle(settleMs(DRAG_DISMISS_PX, velocity.current));
			onClose();
			return;
		}
		setSettle(settleMs(dy, velocity.current));
		dragYRef.current = 0;
		setDragY(0);
	}, [onClose]);

	// ── Mutators ──────────────────────────────────────────────────────────────
	const upsertBotPatch = useCallback(
		async (patch: Partial<BotManageIdentity>): Promise<void> => {
			if (readOnly || policyBusy) return;
			setPolicyBusy(true);
			try {
				const list = await client.rpc<BotManageIdentity[]>("bot.list");
				const current = Array.isArray(list) ? list.find(row => row.id === bot.id) : undefined;
				if (!current) throw new Error(`bot "${bot.id}" no longer exists`);
				const next: BotManageIdentity = { ...current, ...patch };
				await client.rpc("bot.upsert", next);
				onSaved?.(next);
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setPolicyBusy(false);
			}
		},
		[bot.id, client, onSaved, policyBusy, readOnly],
	);

	const runRoutineNow = useCallback(
		(id: string): void => {
			if (readOnly || routineBusy) return;
			setRoutineBusy(true);
			void client
				.rpc("cron.runNow", { id })
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("agents.groupRoutinesRunFailed"),
						details: errorText(error),
					});
				})
				.finally(() => setRoutineBusy(false));
		},
		[client, readOnly, routineBusy],
	);

	const toggleRoutine = useCallback(
		(routine: RoutineView, enabled: boolean): void => {
			if (readOnly || routineBusy) return;
			setRoutineBusy(true);
			void client
				.rpc<{ tasks?: Record<string, unknown>[] }>("cron.toggle", { id: routine.id, enabled })
				.then(res => setRoutines(routinesFor(res?.tasks ?? [], [bot.id])))
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("agents.groupRoutinesToggleFailed"),
						details: errorText(error),
					});
				})
				.finally(() => setRoutineBusy(false));
		},
		[bot.id, client, readOnly, routineBusy],
	);

	const loadMoreActivity = useCallback((): void => {
		if (!activityCursor || activityLoading) return;
		setActivityLoading(true);
		void client
			.rpc<BotActivityListResult>("bot.activity.list", {
				botId: bot.id,
				limit: 40,
				beforeTimestamp: activityCursor,
			})
			.then(res => {
				const more = Array.isArray(res?.items) ? res.items : [];
				setActivityItems(prev => {
					const seen = new Set(prev.map(item => item.id));
					const merged = [...prev];
					for (const item of more) {
						if (!seen.has(item.id)) merged.push(item);
					}
					return merged;
				});
				setActivityCursor(typeof res?.nextBeforeTimestamp === "number" ? res.nextBeforeTimestamp : undefined);
			})
			.catch(() => {})
			.finally(() => setActivityLoading(false));
	}, [activityCursor, activityLoading, bot.id, client]);

	const revokeGrant = useCallback(
		(dir: string): void => {
			if (readOnly) return;
			void client
				.rpc("bot.grantRevoke", { id: bot.id, dir })
				.then(() => {
					setGrants(prev => (prev ? prev.filter(item => item !== dir) : prev));
				})
				.catch(error => {
					pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
				});
		},
		[bot.id, client, readOnly],
	);

	const toggleBotConnector = useCallback(
		(connectorId: string, enabled: boolean): void => {
			if (readOnly || connectorBusy) return;
			setConnectorBusy(connectorId);
			void client
				.rpc("connectors.setBotOff", { botId: bot.id, connectorId, off: !enabled })
				.then(() => {
					setConnectors(prev =>
						prev
							? prev.map(row => {
									if (row.connectorId !== connectorId) return row;
									const off = new Set(row.offForBots ?? []);
									if (enabled) off.delete(bot.id);
									else off.add(bot.id);
									return { ...row, offForBots: [...off] };
								})
							: prev,
					);
				})
				.catch(error => {
					pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
				})
				.finally(() => setConnectorBusy(null));
		},
		[bot.id, client, connectorBusy, readOnly],
	);

	const copyBotId = useCallback((): void => {
		const copy = navigator.clipboard?.writeText?.(bot.id);
		void Promise.resolve(copy)
			.then(() => {
				setCopiedId(true);
				pushActionToast({ kind: "success", message: t("agents.botHubCopiedId") });
				setTimeout(() => setCopiedId(false), 1600);
			})
			.catch(() => {
				pushActionToast({ kind: "error", message: t("agents.botsCopyConversationIdFailed") });
			});
	}, [bot.id]);

	const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") {
			return;
		}
		event.preventDefault();
		const nextIndex =
			event.key === "Home"
				? 0
				: event.key === "End"
					? BOT_HUB_TABS.length - 1
					: event.key === "ArrowRight"
						? (index + 1) % BOT_HUB_TABS.length
						: (index - 1 + BOT_HUB_TABS.length) % BOT_HUB_TABS.length;
		const nextTab = BOT_HUB_TABS[nextIndex]!;
		setActiveTab(nextTab);
		haptic(6);
		const parent = event.currentTarget.parentElement;
		parent?.querySelector<HTMLButtonElement>(`[data-bot-hub-tab="${nextTab}"]`)?.focus();
	};

	const locale = getLocaleSnapshot();
	const dayGroups = useMemo(() => groupActivityByDay(activityItems, Date.now(), locale), [activityItems, locale]);

	if (stage === "hidden") return null;

	const closing = stage === "closing";
	const title = botManageTitle(page, bot.name);
	const canBack = page.id !== "home";
	const tint = bot.color?.trim() || undefined;
	const botInitial = [...bot.name][0] ?? "?";
	const activePermission: PermissionLevel = bot.permission ?? "inherit";
	const activeComputer: ComputerLevel = bot.computer?.level ?? "default";

	const tabMeta: ReadonlyArray<{ id: BotHubTab; label: string; icon: ReactNode }> = [
		{ id: "tasks", label: t("agents.botHubTabTasks"), icon: <ListTodo size={18} aria-hidden /> },
		{ id: "permissions", label: t("agents.botHubTabPermissions"), icon: <ShieldCheck size={18} aria-hidden /> },
		{ id: "workspace", label: t("agents.botHubTabWorkspace"), icon: <Monitor size={18} aria-hidden /> },
		{ id: "identity", label: t("agents.botHubTabIdentity"), icon: <Fingerprint size={18} aria-hidden /> },
		{ id: "connectors", label: t("agents.botHubTabConnectors"), icon: <Mail size={18} aria-hidden /> },
	];

	const permissionOptions: ReadonlyArray<{
		value: PermissionLevel;
		label: string;
		detail: string;
		tone?: "danger";
	}> = [
		{
			value: "inherit",
			label: t("agents.botManagePermissionInherit"),
			detail: t("agents.botManagePermissionInheritDetail"),
		},
		{
			value: "always-ask",
			label: t("agents.botManagePermissionAlwaysAsk"),
			detail: t("agents.botManagePermissionAlwaysAskDetail"),
		},
		{
			value: "write",
			label: t("agents.botManagePermissionWrite"),
			detail: t("agents.botManagePermissionWriteDetail"),
		},
		{
			value: "review",
			label: t("agents.botManagePermissionReview"),
			detail: t("agents.botManagePermissionReviewDetail"),
		},
		{
			value: "yolo",
			label: t("agents.botManagePermissionYolo"),
			detail: t("agents.botManagePermissionYoloDetail"),
			tone: "danger",
		},
	];

	const computerOptions: ReadonlyArray<{ value: ComputerLevel; label: string; detail: string }> = [
		{ value: "default", label: t("agents.botControlDefault"), detail: t("agents.botControlDefaultDesc") },
		{ value: "off", label: t("agents.botControlOff"), detail: t("agents.botControlOffDesc") },
		{ value: "view", label: t("agents.botControlView"), detail: t("agents.botControlViewDesc") },
		{ value: "background", label: t("agents.botControlBackground"), detail: t("agents.botControlBackgroundDesc") },
		{ value: "foreground", label: t("agents.botControlForeground"), detail: t("agents.botControlForegroundDesc") },
		{ value: "full", label: t("agents.botControlFull"), detail: t("agents.botControlFullDesc") },
	];

	return createPortal(
		<div
			className={`ss-backdrop bm-hub-backdrop${closing ? " ss-closing" : ""}`}
			role="presentation"
			data-bot-manage-sheet=""
			onClick={onClose}
		>
			<div
				ref={sheetRef}
				className={`ss-card bm-sheet bm-hub-sheet${closing ? " ss-closing" : ""}`}
				role="dialog"
				aria-modal="true"
				aria-label={title}
				data-bot-manage-sheet-card=""
				style={{
					transform: `translateY(${dragY}px)`,
					transition: draggingState || prefersReduced ? "none" : `transform ${settle}ms var(--spring-bouncy)`,
				}}
				onClick={event => event.stopPropagation()}
				onAnimationEnd={onExitAnimEnd}
			>
				<div
					className="ss-drag bm-hub-drag"
					onPointerDown={onDragStart}
					onPointerMove={onDragMove}
					onPointerUp={onDragEnd}
					onPointerCancel={onDragEnd}
				>
					<div className="ss-grabber" aria-hidden />
					<div className="bm-hub-topbar">
						{canBack ? (
							<button
								type="button"
								className="bm-hub-icon-btn"
								data-bot-manage-back=""
								onClick={() => setPage(parentManagePage(page))}
								title={t("agents.botManageBack")}
								aria-label={t("agents.botManageBack")}
							>
								<ChevronLeft size={18} aria-hidden />
							</button>
						) : (
							<button
								type="button"
								className="bm-hub-icon-btn"
								data-bot-hub-close=""
								onClick={onClose}
								title={t("settings.close")}
								aria-label={t("settings.close")}
							>
								<X size={18} aria-hidden />
							</button>
						)}
						{canBack ? <h2 className="bm-hub-topbar-title">{title}</h2> : <span aria-hidden />}
						{canBack ? (
							<button
								type="button"
								className="bm-hub-icon-btn"
								data-bot-hub-close=""
								onClick={onClose}
								title={t("settings.close")}
								aria-label={t("settings.close")}
							>
								<X size={18} aria-hidden />
							</button>
						) : (
							<button
								type="button"
								className={`bm-hub-icon-btn${copiedId ? " bm-hub-icon-btn--ok" : ""}`}
								data-bot-hub-share=""
								onClick={copyBotId}
								title={t("agents.botHubShareAction")}
								aria-label={t("agents.botHubShareAction")}
							>
								{copiedId ? <Check size={16} aria-hidden /> : <Share size={16} aria-hidden />}
							</button>
						)}
					</div>
				</div>

				{!canBack ? (
					<>
						<header className="bm-hub-hero" data-bot-hub-hero="">
							<button
								type="button"
								className="bm-hub-avatar-btn"
								data-bot-hub-avatar=""
								disabled={readOnly}
								aria-label={t("agents.botHubEditProfile")}
								title={t("agents.botHubEditProfile")}
								onClick={() => {
									if (!readOnly) {
										setPage({ id: "settings" });
										haptic(8);
									}
								}}
							>
								{botPhoto ? (
									<img src={botPhoto} alt="" className="bm-hub-avatar-img" />
								) : (
									<span className="bm-hub-avatar-disc" style={tint ? { background: tint } : undefined}>
										{botInitial}
									</span>
								)}
								{!readOnly ? (
									<span className="bm-hub-avatar-edit" aria-hidden="true">
										<Pencil size={12} />
									</span>
								) : null}
							</button>
							<h2 className="bm-hub-name">{bot.name}</h2>
							<div
								className={`bm-hub-status${online ? "" : " bm-hub-status--offline"}`}
								data-bot-hub-status={online ? "online" : "offline"}
							>
								<span className="bm-hub-status-dot" aria-hidden="true" />
								<span>{online ? t("agents.botHubOnline") : t("agents.botHubOffline")}</span>
							</div>
						</header>

						<div className="bm-hub-tabs-wrap">
							<div
								className="bm-hub-tabs"
								role="tablist"
								aria-label={t("agents.botManageTabs")}
								data-bot-hub-tabs=""
							>
								{tabMeta.map((tab, index) => (
									<button
										key={tab.id}
										type="button"
										role="tab"
										id={`bm-hub-tab-${tab.id}`}
										aria-selected={activeTab === tab.id}
										aria-controls={`bm-hub-panel-${tab.id}`}
										aria-label={tab.label}
										title={tab.label}
										tabIndex={activeTab === tab.id ? 0 : -1}
										className="bm-hub-tab"
										data-bot-hub-tab={tab.id}
										onClick={() => {
											setActiveTab(tab.id);
											haptic(6);
										}}
										onKeyDown={event => onTabKeyDown(event, index)}
									>
										{tab.icon}
										<span className="bm-hub-tab-label">{tab.label}</span>
									</button>
								))}
							</div>
						</div>
					</>
				) : null}

				<div ref={bodyRef} className="bm-hub-body bm-sheet-body">
					{canBack ? (
						<BotManagePages
							bot={bot}
							rpc={rpc}
							page={page}
							hideHero
							showIdentityEditor
							onNavigate={next => {
								setPage(next);
								haptic(8);
							}}
							readOnly={readOnly}
							onSaved={onSaved}
							onNewRoutine={onNewRoutine}
						/>
					) : (
						<>
							{/* ── Tab 1: Tasks & Routines ─────────────────────────────── */}
							<section
								id="bm-hub-panel-tasks"
								role="tabpanel"
								aria-labelledby="bm-hub-tab-tasks"
								hidden={activeTab !== "tasks"}
								className="bm-hub-panel"
								data-bot-hub-panel="tasks"
							>
								<CollapsibleRoutinesSummary
									routines={routines ?? []}
									loading={routines === null && !routinesFailed}
									failed={routinesFailed}
									busy={routineBusy}
									onToggle={!readOnly ? toggleRoutine : undefined}
									onRunNow={!readOnly ? routine => runRoutineNow(routine.id) : undefined}
									onNew={!readOnly ? onNewRoutine : undefined}
									onOpenAll={() => {
										setPage({ id: "routines" });
										haptic(8);
									}}
								/>

								{activityRunning.length > 0 ? (
									<div className="bm-hub-day-group" data-bot-hub-activity-running="">
										<div className="bm-hub-day-header">
											<span>{t("agents.botActivityInProgress", { count: activityRunning.length })}</span>
										</div>
										<ul className="bm-hub-activity-list">
											{activityRunning.map(item => (
												<li key={item.id} className="bm-hub-activity-item" data-activity-id={item.id}>
													<span
														className="bm-hub-activity-icon"
														data-kind={item.kind}
														data-status={item.status}
													>
														{activityIcon(item.kind)}
													</span>
													<div className="bm-hub-activity-copy">
														<div className="bm-hub-activity-head">
															<span className="bm-hub-activity-title">{item.title}</span>
															<span className="bm-hub-activity-badge" data-status="running">
																{t("agents.workStatusRunning")}
															</span>
														</div>
														{item.summary ? (
															<span className="bm-hub-activity-summary">{item.summary}</span>
														) : null}
														<span className="bm-hub-activity-time">
															{formatActivityTime(item.timestamp, locale)}
														</span>
													</div>
												</li>
											))}
										</ul>
									</div>
								) : null}

								{activityLoading && activityItems.length === 0 ? (
									<p className="bm-hub-empty">{t("agents.botActivityLoading")}</p>
								) : activityFailed ? (
									<div className="bm-hub-card bm-hub-card--padded">
										<p className="bm-hub-empty">{t("agents.botActivityError")}</p>
										<button
											type="button"
											className="bm-hub-load-more"
											onClick={() => setActivityReloadNonce(n => n + 1)}
										>
											{t("agents.botActivityRetry")}
										</button>
									</div>
								) : dayGroups.length === 0 && activityRunning.length === 0 ? (
									<p className="bm-hub-empty" data-bot-hub-activity-empty="">
										{t("agents.botActivityEmpty")}
									</p>
								) : (
									dayGroups.map(group => (
										<div key={group.key} className="bm-hub-day-group" data-bot-hub-day={group.key}>
											<div className="bm-hub-day-header">
												<span>{group.label}</span>
											</div>
											<ul className="bm-hub-activity-list">
												{group.items.map(item => {
													const badge = activityStatusLabel(item.status);
													return (
														<li key={item.id} className="bm-hub-activity-item" data-activity-id={item.id}>
															<span
																className="bm-hub-activity-icon"
																data-kind={item.kind}
																data-status={item.status}
															>
																{activityIcon(item.kind)}
															</span>
															<div className="bm-hub-activity-copy">
																<div className="bm-hub-activity-head">
																	<span className="bm-hub-activity-title">{item.title}</span>
																	{badge ? (
																		<span className="bm-hub-activity-badge" data-status={item.status}>
																			{badge}
																		</span>
																	) : null}
																</div>
																{item.summary ? (
																	<span className="bm-hub-activity-summary">{item.summary}</span>
																) : null}
																<span className="bm-hub-activity-time">
																	{formatActivityTime(item.timestamp, locale)}
																</span>
															</div>
														</li>
													);
												})}
											</ul>
										</div>
									))
								)}

								{activityCursor !== undefined ? (
									<button
										type="button"
										className="bm-hub-load-more"
										disabled={activityLoading}
										onClick={loadMoreActivity}
									>
										{t("agents.botActivityLoadMore")}
									</button>
								) : null}
							</section>

							{/* ── Tab 2: Permissions & Approvals ──────────────────────── */}
							<section
								id="bm-hub-panel-permissions"
								role="tabpanel"
								aria-labelledby="bm-hub-tab-permissions"
								hidden={activeTab !== "permissions"}
								className="bm-hub-panel"
								data-bot-hub-panel="permissions"
							>
								<div>
									<div className="bm-hub-section-title">{t("agents.botManagePermission")}</div>
									<div className="bm-hub-card" role="radiogroup" aria-label={t("agents.botManagePermission")}>
										{permissionOptions.map(opt => {
											const selected = activePermission === opt.value;
											return (
												<button
													key={opt.value}
													type="button"
													role="radio"
													aria-checked={selected}
													disabled={readOnly || policyBusy}
													className="bm-hub-option"
													data-bot-permission-option={opt.value}
													data-selected={selected ? "true" : "false"}
													data-tone={opt.tone}
													onClick={() =>
														void upsertBotPatch({
															permission: opt.value === "inherit" ? undefined : opt.value,
														})
													}
												>
													<span className="bm-hub-option-radio" aria-hidden="true">
														{selected ? <Check size={12} /> : null}
													</span>
													<span className="bm-hub-option-copy">
														<span className="bm-hub-option-label">{opt.label}</span>
														<span className="bm-hub-option-detail">{opt.detail}</span>
													</span>
												</button>
											);
										})}
									</div>
								</div>

								<div>
									<div className="bm-hub-section-title">{t("agents.botManageApprovalGrants")}</div>
									<div className="bm-hub-card">
										{grants === null ? (
											<p className="bm-hub-empty">{t("agents.botsMemoryLoading")}</p>
										) : grants.length === 0 ? (
											<p className="bm-hub-empty">{t("agents.botManageApprovalGrantsEmpty")}</p>
										) : (
											grants.map(dir => (
												<div key={dir} className="bm-hub-row-item">
													<div className="bm-hub-row-copy">
														<span className="bm-hub-row-name" title={dir}>
															{shortenPath(dir)}
														</span>
													</div>
													{!readOnly ? (
														<button
															type="button"
															className="bm-hub-action-btn"
															onClick={() => revokeGrant(dir)}
														>
															{t("agents.botManageApprovalGrantRevoke")}
														</button>
													) : null}
												</div>
											))
										)}
									</div>
								</div>

								<div>
									<div className="bm-hub-section-title">{t("agents.botManagePermissionAudit")}</div>
									<div className="bm-hub-card">
										{auditFailed ? (
											<p className="bm-hub-empty">{t("agents.botManagePermissionAuditError")}</p>
										) : audit === null ? (
											<p className="bm-hub-empty">{t("agents.botManagePermissionAuditLoading")}</p>
										) : audit.length === 0 ? (
											<p className="bm-hub-empty">{t("agents.botManagePermissionAuditEmpty")}</p>
										) : (
											audit.map((entry, idx) => (
												<div key={entry.id ?? idx} className="bm-hub-row-item">
													<div className="bm-hub-row-copy">
														<span className="bm-hub-row-name">{entry.tool ?? "tool"}</span>
														{entry.timestamp ? (
															<span className="bm-hub-row-sub">
																{formatActivityTime(entry.timestamp, locale)}
															</span>
														) : null}
													</div>
													<span className="bm-hub-activity-badge">{outcomeLabel(entry.outcome)}</span>
												</div>
											))
										)}
									</div>
								</div>
							</section>

							{/* ── Tab 3: Workspace & Preview ──────────────────────────── */}
							<section
								id="bm-hub-panel-workspace"
								role="tabpanel"
								aria-labelledby="bm-hub-tab-workspace"
								hidden={activeTab !== "workspace"}
								className="bm-hub-panel"
								data-bot-hub-panel="workspace"
							>
								<div>
									<div className="bm-hub-section-title">{t("agents.botHubWorkspacePreview")}</div>
									<div className="bm-hub-card bm-hub-card--padded">
										<div className="bm-hub-ws-preview">
											<span className="bm-hub-ws-icon" aria-hidden="true">
												<FolderOpen size={20} />
											</span>
											<div className="bm-hub-ws-meta">
												<span
													className="bm-hub-ws-path"
													title={bot.workspace || t("agents.botManageOwnFolder")}
												>
													{bot.workspace?.trim()
														? shortenPath(bot.workspace)
														: t("agents.botManageOwnFolder")}
												</span>
												<span className="bm-hub-ws-sub">
													{(bot.extraWorkspaces?.length ?? 0) > 0
														? t("agents.botHubWorkspaceExtraCount", {
																count: bot.extraWorkspaces?.length ?? 0,
															})
														: t("agents.botsWorkspaceHint")}
												</span>
											</div>
										</div>
										<div className="bm-hub-ws-actions">
											{!readOnly ? (
												<button
													type="button"
													className="bm-hub-action-btn"
													data-bot-hub-workspace-manage=""
													onClick={() => {
														setPage({ id: "settings" });
														haptic(8);
													}}
												>
													{t("agents.botHubWorkspaceManage")}
												</button>
											) : null}
											{onOpenWorkspace && bot.workspace?.trim() ? (
												<button
													type="button"
													className="bm-hub-action-btn"
													data-bot-hub-workspace-open=""
													onClick={() => {
														onClose();
														onOpenWorkspace(bot.workspace!.trim());
													}}
												>
													{t("agents.botHubWorkspaceOpen")}
												</button>
											) : null}
										</div>
									</div>
								</div>

								<div>
									<div className="bm-hub-section-title">{t("agents.botControlSection")}</div>
									<div className="bm-hub-card" role="radiogroup" aria-label={t("agents.botControlSection")}>
										{computerOptions.map(opt => {
											const selected = activeComputer === opt.value;
											return (
												<button
													key={opt.value}
													type="button"
													role="radio"
													aria-checked={selected}
													disabled={readOnly || policyBusy}
													className="bm-hub-option"
													data-bot-computer-option={opt.value}
													data-selected={selected ? "true" : "false"}
													onClick={() =>
														void upsertBotPatch({
															computer: opt.value === "default" ? undefined : { level: opt.value },
														})
													}
												>
													<span className="bm-hub-option-radio" aria-hidden="true">
														{selected ? <Check size={12} /> : null}
													</span>
													<span className="bm-hub-option-copy">
														<span className="bm-hub-option-label">{opt.label}</span>
														<span className="bm-hub-option-detail">{opt.detail}</span>
													</span>
												</button>
											);
										})}
									</div>
								</div>
							</section>

							{/* ── Tab 4: Identity & Persona ───────────────────────────── */}
							<section
								id="bm-hub-panel-identity"
								role="tabpanel"
								aria-labelledby="bm-hub-tab-identity"
								hidden={activeTab !== "identity"}
								className="bm-hub-panel"
								data-bot-hub-panel="identity"
							>
								{activeTab === "identity" ? (
									<BotManagePages
										bot={bot}
										rpc={rpc}
										page={page}
										hideHero
										showIdentityEditor
										onNavigate={next => {
											setPage(next);
											haptic(8);
										}}
										readOnly={readOnly}
										onSaved={onSaved}
										onNewRoutine={onNewRoutine}
									/>
								) : null}
							</section>

							{/* ── Tab 5: Connectors & Channels ────────────────────────── */}
							<section
								id="bm-hub-panel-connectors"
								role="tabpanel"
								aria-labelledby="bm-hub-tab-connectors"
								hidden={activeTab !== "connectors"}
								className="bm-hub-panel"
								data-bot-hub-panel="connectors"
							>
								<div>
									<div className="bm-hub-section-title">{t("agents.botHubChannelsSection")}</div>
									<div className="bm-hub-card">
										{channels === null ? (
											<p className="bm-hub-empty">{t("agents.botsMemoryLoading")}</p>
										) : channels.length === 0 ? (
											<p className="bm-hub-empty">{t("agents.botHubChannelsEmpty")}</p>
										) : (
											channels.map(ch => (
												<div key={ch.id} className="bm-hub-row-item">
													<div className="bm-hub-row-copy">
														<span className="bm-hub-row-name">{ch.name}</span>
														<span className="bm-hub-row-sub">
															{ch.botId === bot.id
																? t("agents.botChannelBoundHere")
																: ch.botId
																	? t("agents.botChannelBoundOther", { botId: ch.botId })
																	: ch.kind}
														</span>
													</div>
													<span className="bm-hub-activity-badge">
														{ch.connected
															? t("agents.botConnectorEnabled")
															: t("agents.botConnectorDisabled")}
													</span>
												</div>
											))
										)}
									</div>
								</div>

								<div>
									<div className="bm-hub-section-title">{t("agents.botConnectorsTitle")}</div>
									<div className="bm-hub-card">
										{connectors === null ? (
											<p className="bm-hub-empty">{t("agents.botsMemoryLoading")}</p>
										) : connectors.length === 0 ? (
											<p className="bm-hub-empty">{t("agents.botHubConnectorsEmpty")}</p>
										) : (
											connectors.map(conn => {
												const enabledForBot = !(conn.offForBots ?? []).includes(bot.id);
												const canToggle = !readOnly && Boolean(conn.connectorId);
												return (
													<div key={conn.name} className="bm-hub-row-item">
														<div className="bm-hub-row-copy">
															<span className="bm-hub-row-name">{conn.name}</span>
															{conn.authRequired ? (
																<span
																	className="bm-hub-row-sub bm-hub-row-sub--warn"
																	data-bot-connector-auth=""
																>
																	{t("marketplace.pluginAuthUnauthenticated")}
																</span>
															) : conn.status ? (
																<span className="bm-hub-row-sub">{conn.status}</span>
															) : null}
														</div>
														{canToggle && conn.connectorId ? (
															<Switch
																checked={enabledForBot}
																disabled={connectorBusy === conn.connectorId}
																ariaLabel={conn.name}
																onChange={next => toggleBotConnector(conn.connectorId!, next)}
															/>
														) : (
															<span className="bm-hub-activity-badge">
																{enabledForBot
																	? t("agents.botConnectorEnabled")
																	: t("agents.botConnectorDisabled")}
															</span>
														)}
													</div>
												);
											})
										)}
									</div>
								</div>

								{onOpenDm && dmRooms.length > 0 ? (
									<div data-bot-manage-dm-section="">
										<div className="bm-hub-section-title">{t("agents.botHubDmSection")}</div>
										<div className="bm-hub-card">
											{dmRooms.map(room => (
												<button
													key={room.id}
													type="button"
													className="bm-row"
													data-bot-manage-dm=""
													onClick={() => {
														onClose();
														onOpenDm(room.id);
													}}
												>
													<span className="bm-row-label">{t("agents.directMessageOpen")}</span>
													<span className="bm-row-value">{room.name}</span>
												</button>
											))}
										</div>
									</div>
								) : null}
							</section>
						</>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
