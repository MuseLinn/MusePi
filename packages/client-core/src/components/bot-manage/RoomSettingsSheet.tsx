/**
 * Mobile / companion sheet for group room settings.
 *
 * Strictly stays inside `@musepi/client-core` (no reverse-layer imports from
 * `packages/client/ui-agents`). Uses the shared `room-settings` helpers and
 * daemon RPCs (`group.get`, `group.upsert`, `group.todo`, `group.newPart`,
 * `group.delete`, `bot.list`).
 */

import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { GuiSelect } from "@musepi/client-ui-primitives";
import { useScrollShadow } from "@musepi/client-ui-primitives/client";
import { Switch } from "@musepi/client-ui-primitives/src/client/Switch";
import { Check, Plus, Shield, Trash2, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/index.js";
import { pushActionToast } from "../../lib/action-toast";
import { useBackLayer } from "../../lib/back-stack";
import { botFace } from "../../lib/bot-face";
import { tintFromText } from "../../lib/bot-tints";
import type { SessionClient } from "../../lib/client";
import { haptic } from "../../lib/haptics";
import { isTopModal, useModalFocus } from "../../lib/modal-focus";
import {
	type Responder,
	type RoomSettingsValue,
	type RoomTodo,
	roomAdmins,
	withRoomChange,
} from "../../lib/room-settings";
import { ConfirmDialog } from "../shell/ConfirmDialog";
import { Segmented } from "../shell/Segmented";
import "../../styles/bot-manage-hub.css";

const KNOWN_PRESET_IDS = AVATAR_PRESETS.map(preset => preset.id);

type ResponderKind = Responder["kind"];

interface BotCandidate {
	id: string;
	name: string;
	avatar?: string;
	color?: string;
}

export interface RoomSettingsSheetProps {
	client: SessionClient;
	/** Room id to load via `group.get`, or matched with `room`. */
	roomId: string | null;
	/** Optional preloaded room identity. */
	room?: RoomSettingsValue | null;
	/** Candidate bots that can join/administer the room. If omitted, loaded via `bot.list`. */
	bots?: ReadonlyArray<BotCandidate>;
	open: boolean;
	readOnly?: boolean;
	onClose(): void;
	onSaved?(next: RoomSettingsValue): void;
	onDeleted?(roomId: string): void;
	/** Optional callback to open a member bot's own conversation. */
	onOpenBot?(botId: string): void;
	/** Optional callback after `group.newPart` succeeds. */
	onNewPart?(sessionId: string): void;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function responderFor(kind: ResponderKind, members: readonly { id: string }[], current?: Responder): Responder {
	const fallback = current && "botId" in current ? current.botId : members[0]?.id;
	const fallbackBotId = current && "fallbackBotId" in current ? current.fallbackBotId : fallback;
	switch (kind) {
		case "everyone":
			return { kind: "everyone" };
		case "mentions":
			return { kind: "mentions" };
		case "auto":
			return fallbackBotId ? { kind: "auto", fallbackBotId } : { kind: "auto" };
		default:
			return { kind: "member", botId: fallback ?? "" };
	}
}

function memberRefusal(dm: boolean, picked: number): "empty" | "directNeedsTwo" | null {
	if (picked === 0) return "empty";
	if (dm && picked !== 2) return "directNeedsTwo";
	return null;
}

export function RoomSettingsSheet({
	client,
	roomId,
	room: initialRoom = null,
	bots: externalBots,
	open,
	readOnly = false,
	onClose,
	onSaved,
	onDeleted,
	onOpenBot,
	onNewPart,
}: RoomSettingsSheetProps): ReactNode {
	const [room, setRoom] = useState<RoomSettingsValue | null>(initialRoom);
	const [loadedBots, setLoadedBots] = useState<BotCandidate[]>([]);
	const [loading, setLoading] = useState(false);
	const [loadFailed, setLoadFailed] = useState(false);

	const [name, setName] = useState("");
	const [bulletin, setBulletin] = useState("");
	const [goalText, setGoalText] = useState("");
	const [goalStatus, setGoalStatus] = useState<"active" | "paused" | "done">("active");
	const [responder, setResponder] = useState<Responder>({ kind: "member", botId: "" });
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const [admins, setAdmins] = useState<string[]>([]);
	const [hold, setHold] = useState(false);
	const [todos, setTodos] = useState<RoomTodo[]>([]);
	const [todoDraft, setTodoDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
	const [deleteBusy, setDeleteBusy] = useState(false);

	const sheetRef = useModalFocus<HTMLDivElement>(open);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(bodyRef);

	const hydrate = useCallback((next: RoomSettingsValue | null): void => {
		setRoom(next);
		setName(next?.name ?? "");
		setBulletin(next?.bulletin ?? "");
		setGoalText(next?.goal?.objective ?? "");
		setGoalStatus(next?.goal?.status ?? "active");
		setResponder(next?.responder ?? { kind: "member", botId: next?.memberIds[0] ?? "" });
		setPicked(new Set(next?.memberIds ?? []));
		setAdmins(next ? roomAdmins(next) : []);
		setHold(next?.hold === true);
		setTodos(next?.todos ?? []);
	}, []);

	useEffect(() => {
		if (!open) {
			setConfirmDeleteOpen(false);
			return;
		}
		if (initialRoom) {
			hydrate(initialRoom);
		}
		const targetId = roomId ?? initialRoom?.id ?? null;
		if (!targetId) return;
		let alive = true;
		setLoading(!initialRoom);
		setLoadFailed(false);
		void client
			.rpc<RoomSettingsValue | null>("group.get", { id: targetId })
			.then(res => {
				if (!alive) return;
				if (res) hydrate(res);
				else if (!initialRoom) setLoadFailed(true);
			})
			.catch(() => {
				if (alive && !initialRoom) setLoadFailed(true);
			})
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [client, open, roomId, initialRoom, hydrate]);

	useEffect(() => {
		if (!open || externalBots) return;
		let alive = true;
		void client
			.rpc<BotCandidate[]>("bot.list")
			.then(res => {
				if (alive && Array.isArray(res)) setLoadedBots(res);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [client, open, externalBots]);

	useBackLayer(
		89,
		open && !confirmDeleteOpen,
		useCallback(() => {
			if (!busy && !deleteBusy) onClose();
			return true;
		}, [onClose, busy, deleteBusy]),
	);

	useEffect(() => {
		if (!open || confirmDeleteOpen) return;
		const onKey = (event: KeyboardEvent): void => {
			const sheet = sheetRef.current;
			if (event.key !== "Escape" || !sheet || !isTopModal(sheet)) return;
			event.preventDefault();
			event.stopPropagation();
			if (!busy && !deleteBusy) onClose();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, confirmDeleteOpen, busy, deleteBusy, onClose, sheetRef]);

	const bots = externalBots ?? loadedBots;
	const candidates = useMemo(() => {
		const byId = new Map<string, BotCandidate>();
		for (const bot of bots) byId.set(bot.id, bot);
		for (const member of room?.members ?? []) {
			const known = byId.get(member.id);
			byId.set(member.id, known ? { ...known, name: member.name } : member);
		}
		for (const memberId of room?.memberIds ?? []) {
			if (!byId.has(memberId)) byId.set(memberId, { id: memberId, name: memberId });
		}
		return [...byId.values()];
	}, [bots, room]);

	const members = useMemo(() => candidates.filter(candidate => picked.has(candidate.id)), [candidates, picked]);

	const writeRoom = useCallback(
		async (patch: Partial<RoomSettingsValue>): Promise<boolean> => {
			if (!room || readOnly) return false;
			if (busy) {
				pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
				return false;
			}
			setBusy(true);
			try {
				const current = await client.rpc<RoomSettingsValue | null>("group.get", { id: room.id });
				if (!current) throw new Error(`group.get returned no room for "${room.id}"`);
				const memberIds = patch.memberIds ?? current.memberIds;
				let nextResponder = patch.responder ?? current.responder;
				if (nextResponder?.kind === "member" && !memberIds.includes(nextResponder.botId)) {
					nextResponder = { kind: "member", botId: memberIds[0] ?? "" };
				}
				const nextAdmins = roomAdmins({ memberIds, adminIds: patch.adminIds ?? current.adminIds });
				const next = withRoomChange(current, {
					...patch,
					memberIds,
					adminIds: nextAdmins,
					...(nextResponder ? { responder: nextResponder } : {}),
				});
				await client.rpc("group.upsert", next);
				hydrate(next);
				onSaved?.(next);
				return true;
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.groupsSaveFailed"), details: errorText(error) });
				return false;
			} finally {
				setBusy(false);
			}
		},
		[busy, client, hydrate, onSaved, readOnly, room],
	);

	const mutateTodo = useCallback(
		async (params: Record<string, unknown>): Promise<void> => {
			if (!room || readOnly || busy) return;
			setBusy(true);
			try {
				const result = await client.rpc<{ todos?: RoomTodo[] }>("group.todo", { id: room.id, ...params });
				if (Array.isArray(result?.todos)) {
					setTodos(result.todos);
					setRoom(prev => (prev ? { ...prev, todos: result.todos } : prev));
				}
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.groupsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[busy, client, readOnly, room],
	);

	const commitName = (): void => {
		if (!room || readOnly) return;
		const trimmed = name.trim();
		if (!trimmed) {
			pushActionToast({ kind: "error", message: t("agents.groupsNameRequired") });
			setName(room.name);
			return;
		}
		if (trimmed !== room.name) {
			void writeRoom({ name: trimmed }).then(ok => {
				if (!ok) setName(room.name);
			});
		}
	};

	const commitBulletin = (): void => {
		if (!room || readOnly || bulletin === (room.bulletin ?? "")) return;
		void writeRoom({ bulletin }).then(ok => {
			if (!ok) setBulletin(room.bulletin ?? "");
		});
	};

	const commitGoal = (): void => {
		if (!room || readOnly) return;
		const trimmed = goalText.trim();
		if (trimmed === (room.goal?.objective ?? "")) return;
		void writeRoom({
			goal: trimmed ? { objective: trimmed, status: goalStatus, updatedAt: Date.now() } : undefined,
		}).then(ok => {
			if (!ok) setGoalText(room.goal?.objective ?? "");
		});
	};

	const toggleMember = (candidateId: string): void => {
		if (!room || readOnly) return;
		const next = new Set(picked);
		if (next.has(candidateId)) next.delete(candidateId);
		else next.add(candidateId);
		const refusal = memberRefusal(room.dm === true, next.size);
		if (refusal !== null) {
			pushActionToast({
				kind: "error",
				message: t(refusal === "empty" ? "agents.groupsNeedMember" : "agents.groupsDirectNeedsTwo"),
			});
			return;
		}
		setPicked(next);
		void writeRoom({ memberIds: [...next] }).then(ok => {
			if (!ok) setPicked(new Set(room.memberIds));
		});
	};

	const toggleAdmin = (candidateId: string): void => {
		if (!room || readOnly) return;
		const on = admins.includes(candidateId);
		const next = on ? admins.filter(id => id !== candidateId) : [...admins, candidateId];
		if (next.length === 0) {
			pushActionToast({ kind: "error", message: t("agents.groupsAdminLast") });
			return;
		}
		setAdmins(next);
		void writeRoom({ adminIds: next }).then(ok => {
			if (!ok) setAdmins(roomAdmins(room));
		});
	};

	const startNewPart = async (): Promise<void> => {
		if (!room || readOnly || busy) return;
		setBusy(true);
		try {
			const res = await client.rpc<{ ok?: boolean; sessionId?: string; reason?: string }>("group.newPart", {
				id: room.id,
			});
			if (res?.ok && res.sessionId) {
				haptic(10);
				onNewPart?.(res.sessionId);
				onClose();
			} else if (res?.reason) {
				pushActionToast({ kind: "error", message: res.reason });
			}
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.groupsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	};

	const confirmDelete = async (): Promise<void> => {
		if (!room || readOnly || deleteBusy) return;
		setDeleteBusy(true);
		try {
			await client.rpc("group.delete", { id: room.id });
			haptic(12);
			setConfirmDeleteOpen(false);
			onDeleted?.(room.id);
			onClose();
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsDeleteFailed"), details: errorText(error) });
		} finally {
			setDeleteBusy(false);
		}
	};

	if (!open) return null;

	const headerTitle = room?.name || t("tools.roomSettingsTitle");
	const openTodoCount = todos.filter(item => !item.done).length;
	const hasDoneTodos = todos.some(item => item.done);

	return createPortal(
		<div
			className="ss-backdrop bm-hub-backdrop"
			role="presentation"
			data-room-settings-sheet=""
			onClick={deleteBusy ? undefined : onClose}
		>
			<div
				ref={sheetRef}
				className="ss-card bm-sheet bm-hub-sheet"
				role="dialog"
				aria-modal="true"
				aria-label={headerTitle}
				data-room-settings-card=""
				onClick={event => event.stopPropagation()}
			>
				<div className="bm-hub-drag">
					<div className="ss-grabber" aria-hidden />
					<div className="bm-hub-topbar">
						<button
							type="button"
							className="bm-hub-icon-btn"
							onClick={onClose}
							title={t("settings.close")}
							aria-label={t("settings.close")}
						>
							<X size={18} aria-hidden />
						</button>
						<h2 className="bm-hub-topbar-title">{headerTitle}</h2>
						<span aria-hidden />
					</div>
				</div>

				<div ref={bodyRef} className="bm-hub-body">
					{loading && !room ? (
						<p className="bm-hub-empty">{t("settings.loading2")}</p>
					) : loadFailed || !room ? (
						<p className="bm-hub-empty">{t("agents.groupsSettingsUnavailable")}</p>
					) : (
						<div className="bm-hub-panel">
							<section className="bm-section">
								<div className="bm-section-label">{t("agents.groupsFieldName")}</div>
								<div className="bm-card bm-card--padded">
									<input
										className="gui-input"
										data-room-settings-name=""
										value={name}
										disabled={readOnly || busy}
										maxLength={60}
										placeholder={t("tools.groupNamePlaceholder")}
										onChange={event => setName(event.target.value)}
										onBlur={commitName}
										onKeyDown={event => {
											if (event.key === "Enter") {
												event.currentTarget.blur();
											}
										}}
									/>
								</div>
							</section>

							<section className="bm-section">
								<div className="bm-section-label">
									{t("agents.groupMembers")} · {t("agents.groupsMemberCount", { count: members.length })}
								</div>
								<div className="bm-card bm-room-members">
									{candidates.map(candidate => {
										const inRoom = picked.has(candidate.id);
										const isAdmin = admins.includes(candidate.id);
										const face = botFace(candidate, KNOWN_PRESET_IDS);
										const tint = candidate.color ?? tintFromText(candidate.name);
										return (
											<div key={candidate.id} className="bm-room-member-row" data-room-member={candidate.id}>
												<button
													type="button"
													className="bm-room-member-toggle"
													disabled={readOnly || busy}
													aria-pressed={inRoom}
													onClick={() => toggleMember(candidate.id)}
												>
													<span className="bm-hub-option-radio" aria-hidden="true">
														{inRoom ? <Check size={12} /> : null}
													</span>
													<AgentAvatar
														preset={face.preset}
														style={face.style}
														seed={face.seed}
														size={28}
														tint={tint}
													/>
													<span className="bm-room-member-name">{candidate.name}</span>
												</button>
												{inRoom ? (
													<button
														type="button"
														className={`bm-hub-action-btn${isAdmin ? " bm-hub-action-btn--primary" : ""}`}
														style={{ minHeight: 36, padding: "0 8px" }}
														disabled={readOnly || busy}
														aria-pressed={isAdmin}
														aria-label={t("agents.groupsAdmin")}
														title={t("agents.groupsAdminHint")}
														data-room-admin-toggle={candidate.id}
														onClick={() => toggleAdmin(candidate.id)}
													>
														<Shield size={13} aria-hidden />
													</button>
												) : null}
												{inRoom && onOpenBot ? (
													<button
														type="button"
														className="bm-hub-link-btn"
														onClick={() => {
															onClose();
															onOpenBot(candidate.id);
														}}
													>
														{t("voiceCall.open")}
													</button>
												) : null}
											</div>
										);
									})}
								</div>
							</section>

							<section className="bm-section">
								<div className="bm-section-label">{t("agents.groupsFieldWho")}</div>
								<div className="bm-card bm-card--padded">
									{room.dm ? (
										<p className="bm-hint">{t("agents.groupsDmWhoHint")}</p>
									) : (
										<>
											<Segmented
												value={responder.kind}
												options={[
													{ value: "member", label: t("agents.groupsRuleMember") },
													{ value: "everyone", label: t("agents.groupsRuleEveryone") },
													{ value: "mentions", label: t("agents.groupsRuleMentions") },
													{ value: "auto", label: t("agents.groupsRuleAuto") },
												]}
												onChange={kind => {
													if (readOnly || busy) return;
													const next = responderFor(kind, members, responder);
													setResponder(next);
													void writeRoom({ responder: next });
												}}
												ariaLabel={t("agents.groupsFieldWho")}
												className="gui-seg--wide"
											/>
											{(responder.kind === "member" || responder.kind === "auto") && members.length > 0 ? (
												<GuiSelect
													value={
														(responder.kind === "member" ? responder.botId : responder.fallbackBotId) ??
														members[0]?.id ??
														""
													}
													options={members.map(m => ({ value: m.id, label: m.name }))}
													onChange={botId => {
														if (readOnly || busy) return;
														const next: Responder =
															responder.kind === "member"
																? { kind: "member", botId }
																: { kind: "auto", fallbackBotId: botId };
														setResponder(next);
														void writeRoom({ responder: next });
													}}
													disabled={readOnly || busy}
													ariaLabel={t("agents.groupsFieldWhoBot")}
													className="bm-settings-select"
												/>
											) : null}
											<p className="bm-hint">
												{t(
													responder.kind === "everyone"
														? "agents.groupsRuleEveryoneHint"
														: responder.kind === "mentions"
															? "agents.groupsRuleMentionsHint"
															: responder.kind === "auto"
																? "agents.groupsRuleAutoHint"
																: "agents.groupsRuleMemberHint",
												)}
											</p>
										</>
									)}
								</div>
							</section>

							<section className="bm-section">
								<div className="bm-section-label">{t("agents.groupsFieldBulletin")}</div>
								<div className="bm-card bm-card--padded">
									<textarea
										className="gui-input gui-textarea"
										data-room-settings-bulletin=""
										value={bulletin}
										disabled={readOnly || busy}
										placeholder={t("agents.groupsFieldBulletinHint")}
										onChange={event => setBulletin(event.target.value)}
										onBlur={commitBulletin}
									/>
								</div>
							</section>

							<section className="bm-section">
								<div className="bm-section-label">{t("agents.groupsGoal")}</div>
								<div className="bm-card bm-card--padded">
									<textarea
										className="gui-input gui-textarea"
										data-room-settings-goal=""
										value={goalText}
										disabled={readOnly || busy}
										placeholder={t("agents.groupDetailGoalEmpty")}
										onChange={event => setGoalText(event.target.value)}
										onBlur={commitGoal}
									/>
									{room.goal ? (
										<Segmented
											value={goalStatus}
											options={[
												{ value: "active", label: t("agents.workStatusRunning") },
												{ value: "paused", label: t("agents.groupRoutinesPaused") },
												{ value: "done", label: t("agents.workStatusDone") },
											]}
											onChange={status => {
												if (readOnly || busy || !room.goal) return;
												setGoalStatus(status);
												void writeRoom({ goal: { ...room.goal, status, updatedAt: Date.now() } });
											}}
											ariaLabel={t("agents.groupsGoalStatus")}
											className="gui-seg--wide"
										/>
									) : null}
									{room.goalRun ? (
										<p className="bm-hint">
											{t("agents.goalRunProgress", {
												status: room.goalRun.status,
												turn: room.goalRun.turnCount,
												max: room.goalRun.maxTurns,
											})}
										</p>
									) : null}
								</div>
							</section>

							<section className="bm-section">
								<div className="bm-section-label">{t("agents.groupsHold")}</div>
								<div className="bm-card bm-card--padded">
									<div className="bm-switch">
										<Switch
											checked={hold}
											disabled={readOnly || busy}
											ariaLabel={t("agents.groupsHold")}
											dataAttrs={{ "data-room-hold-switch": "" }}
											onChange={next => {
												setHold(next);
												void writeRoom({ hold: next }).then(ok => {
													if (!ok) setHold(!next);
												});
											}}
										/>
										<span>{hold ? t("agents.groupsHeld") : t("agents.groupsHold")}</span>
									</div>
									<p className="bm-hint">{t("agents.groupsHoldHint")}</p>
								</div>
							</section>

							<section className="bm-section">
								<div
									className="bm-section-label"
									style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
								>
									<span>
										{t("agents.groupTodos")} · {t("agents.groupTodosOpen", { count: openTodoCount })}
									</span>
									{hasDoneTodos && !readOnly ? (
										<button
											type="button"
											className="bm-hub-link-btn"
											onClick={() => void mutateTodo({ action: "clear" })}
										>
											{t("agents.groupTodosClear")}
										</button>
									) : null}
								</div>
								<div className="bm-card bm-card--padded">
									{!readOnly ? (
										<div style={{ display: "flex", gap: 6 }}>
											<input
												className="gui-input"
												data-room-todo-input=""
												value={todoDraft}
												placeholder={t("agents.groupTodosPlaceholder")}
												onChange={event => setTodoDraft(event.target.value)}
												onKeyDown={event => {
													if (event.key === "Enter" && todoDraft.trim()) {
														const text = todoDraft.trim();
														setTodoDraft("");
														void mutateTodo({ action: "add", text });
													}
												}}
												style={{ flex: 1, minWidth: 0 }}
											/>
											<button
												type="button"
												className="bm-hub-action-btn"
												aria-label={t("agents.groupTodosPlaceholder")}
												disabled={busy || !todoDraft.trim()}
												onClick={() => {
													const text = todoDraft.trim();
													if (!text) return;
													setTodoDraft("");
													void mutateTodo({ action: "add", text });
												}}
											>
												<Plus size={15} aria-hidden />
											</button>
										</div>
									) : null}
									{todos.length === 0 ? (
										<p className="bm-hub-empty">{t("agents.groupTodosEmpty")}</p>
									) : (
										<div className="bm-room-members">
											{todos.map(todo => (
												<div key={todo.id} className="bm-room-member-row" data-room-todo-id={todo.id}>
													<button
														type="button"
														className="bm-room-member-toggle"
														disabled={readOnly || busy}
														aria-pressed={todo.done === true}
														onClick={() =>
															void mutateTodo({ action: "check", todoId: todo.id, done: !todo.done })
														}
													>
														<span className="bm-hub-option-radio" aria-hidden="true">
															{todo.done ? <Check size={12} /> : null}
														</span>
														<span
															className="bm-room-member-name"
															style={
																todo.done ? { textDecoration: "line-through", opacity: 0.6 } : undefined
															}
														>
															{todo.text}
														</span>
													</button>
													{!readOnly ? (
														<button
															type="button"
															className="bm-hub-icon-btn"
															style={{ width: 36, height: 36, minWidth: 36, minHeight: 36 }}
															aria-label={t("agents.groupTodosRemove")}
															onClick={() => void mutateTodo({ action: "remove", todoId: todo.id })}
														>
															<Trash2 size={14} aria-hidden />
														</button>
													) : null}
												</div>
											))}
										</div>
									)}
								</div>
							</section>

							{!readOnly ? (
								<section className="bm-section">
									<div className="bm-hub-ws-actions">
										<button
											type="button"
											className="bm-hub-action-btn"
											data-room-new-part=""
											disabled={busy}
											onClick={() => void startNewPart()}
										>
											{t("tools.roomNewPart")}
										</button>
										<button
											type="button"
											className="bm-hub-action-btn bm-hub-action-btn--danger"
											data-room-delete=""
											disabled={busy || deleteBusy}
											onClick={() => setConfirmDeleteOpen(true)}
										>
											{t("agents.groupsDelete")}
										</button>
									</div>
								</section>
							) : null}
						</div>
					)}
				</div>
			</div>

			<ConfirmDialog
				open={confirmDeleteOpen}
				title={room ? t("agents.groupsDeleteConfirm", { name: room.name }) : t("agents.groupsDelete")}
				confirmLabel={t("settings.delete")}
				busy={deleteBusy}
				destructive
				onConfirm={() => void confirmDelete()}
				onClose={() => setConfirmDeleteOpen(false)}
			/>
		</div>,
		document.body,
	);
}
