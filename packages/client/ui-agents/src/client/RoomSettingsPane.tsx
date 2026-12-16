/**
 * A room's settings, as a RIGHT PANE — not a dialog.
 *
 * Both references present room settings in a side panel that stays open beside
 * the conversation (OpenMausBot's `RoomPanel`, DS Bot's 320px details pane),
 * and the shape matters: a room's settings are something you glance at and
 * change while the conversation is still on screen. A modal covers the very
 * thing you are configuring, and every field becomes a round trip.
 *
 * Layout follows the reference: a hero (the members' faces, the room's name and
 * member count), then the room's own fields — notice, who answers — as flat
 * rows. No tabs: three fields in two tabs is chrome for the sake of symmetry.
 *
 * Every field commits as it changes (blur/Enter for text, click for picks):
 * one write model for the whole pane, todos included — no draft-and-Save
 * half where Cancel silently keeps the todo edits and drops the rest.
 */
import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import {
	type Responder,
	type RoomSettingsValue,
	type RoomTodo,
	roomAdmins,
} from "@musepi/client-core/src/lib/room-settings";

export type { RoomSettingsValue, RoomTodo } from "@musepi/client-core/src/lib/room-settings";
// The value types and pure helpers live in client-core (the panel-shell
// contract depends on them); re-exported here for existing importers.
export { roomAdmins, withRoomChange } from "@musepi/client-core/src/lib/room-settings";

import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import type { SlotComponentBaseProps } from "@musepi/client-core/src/lib/slot-host-engine";
import { withViewTransition } from "@musepi/client-core/src/lib/view-transition";
import { RoutineList, type RoutineView, routinesFor } from "@musepi/client-ui-agents/src/client/Routines";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { Switch } from "@musepi/client-ui-settings-form";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

type Rpc = NonNullable<SlotComponentBaseProps["rpc"]>;

type ResponderKind = Responder["kind"];

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

let botFaceIdsCache: readonly string[] | undefined;

/** Derived on first use, not at module init (the composer-barrel import
 *  cycle can reach this module before avatar-presets initializes). */
function botFaceIds(): readonly string[] {
	botFaceIdsCache ??= AVATAR_PRESETS.map(preset => preset.id);
	return botFaceIdsCache;
}

/** The BotDmCapsule face path: a bot's chosen preset (or its seeded orb when
 *  it never picked one), tinted by its colour or its name. */
function faceFor(bot: {
	id: string;
	name: string;
	avatar?: string;
	color?: string;
	mascotFaceColor?: unknown;
	material?: unknown;
}): {
	preset?: string;
	seed: string;
	style?: string;
	tint: string;
	faceColor?: "white" | "black";
	material?: "fluffy" | "matte" | "metallic";
} {
	const face = botFace(
		{ id: bot.id, avatar: bot.avatar, mascotFaceColor: bot.mascotFaceColor, material: bot.material },
		botFaceIds(),
	);
	return { ...face, tint: bot.color ?? tintFromText(bot.name) };
}

/**
 * The rendered row for one item, looked up by ATTRIBUTE rather than by a
 * selector string.
 *
 * `querySelector('[data-todo-id="…"]')` would throw on an id containing a quote
 * or bracket — and ids come from `group.json`, which a person can hand-edit.
 * A throw here would be caught by the caller's try and turn a tick into a toast,
 * so the lookup walks the list instead.
 */
export function todoElementFor(root: ParentNode, todoId: string): HTMLElement | null {
	for (const node of root.querySelectorAll<HTMLElement>("[data-todo-id]")) {
		if (node.dataset.todoId === todoId) return node;
	}
	return null;
}

/** The responder the daemon will store for a chosen kind. */
export function responderFor(kind: ResponderKind, members: readonly { id: string }[], current?: Responder): Responder {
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

/**
 * Which refusal a member change earns, if any.
 *
 * The daemon refuses both shapes too, but its wording is a route error
 * (`group.upsert: a direct room needs exactly two members`). Asking here lets
 * the pane say it in its own voice, and gives the rule one testable home instead
 * of a condition buried in the save handler.
 *
 * `null` means the change is fine.
 */
export function memberRefusal(dm: boolean, picked: number): "empty" | "directNeedsTwo" | null {
	if (picked === 0) return "empty";
	if (dm && picked !== 2) return "directNeedsTwo";
	return null;
}

/**
 * The room's settings pane.
 *
 * Rendered INSIDE the chat surface's right-panel row, so it must be a column
 * that fills its slot — no fixed width of its own, no backdrop, and a close
 * affordance in its own header because there is no modal to dismiss.
 */
export function RoomSettingsPane({
	rpc,
	room,
	bots = [],
	onClose,
	onSaved,
	onOpenBot,
	embedded = false,
}: {
	rpc: Rpc | null;
	room: RoomSettingsValue | null;
	/** Every bot that could join, for the member list. A bot that is already a
	 *  member stays listed even if it is no longer in this roster — a room must
	 *  never hold a member the person cannot remove. */
	bots?: ReadonlyArray<{ id: string; name: string; avatar?: string; color?: string }>;
	onClose(): void;
	onSaved?(next: RoomSettingsValue): void;
	/** Open a member's own conversation, the reference's member-row action. */
	onOpenBot?(botId: string): void;
	/** Hosted inside ContextPanel's right-pane card: use the pane's own card
	 *  instead of nesting a second `.gui-pane-right--inner` in it. */
	embedded?: boolean;
}): ReactNode {
	const [name, setName] = useState(room?.name ?? "");
	const [bulletin, setBulletin] = useState(room?.bulletin ?? "");
	const [goalText, setGoalText] = useState(room?.goal?.objective ?? "");
	const [responder, setResponder] = useState<Responder>(room?.responder ?? { kind: "member", botId: "" });
	const [busy, setBusy] = useState(false);
	/** A routine write is in flight. Separate from `busy`: toggling one routine
	 *  must not block the room's own field writes — unrelated facts. */
	const [routineBusy, setRoutineBusy] = useState(false);
	const [routinesFailed, setRoutinesFailed] = useState(false);
	/** The member set as shown; ticking writes it immediately (refused shapes
	 *  — an empty room, a direct chat that is not two — toast instead). */
	const [picked, setPicked] = useState<Set<string>>(new Set(room?.memberIds ?? []));
	/** The shared list, kept in step with the room's own answer. Every action
	 *  writes through `group.todo` and replaces this from its result, so two
	 *  fast clicks cannot build a list neither client can see. */
	const [todos, setTodos] = useState<RoomTodo[]>(room?.todos ?? []);
	const [draftTodo, setDraftTodo] = useState("");
	/** The routines that belong to this room's members. Read-only: the task
	 *  center owns editing, and a second editor here would be two places that
	 *  write one list. */
	const [routines, setRoutines] = useState<RoutineView[]>([]);
	/** Drawn from the lane's list, not edited in a dialog: a hidden room is one
	 *  that is out of the way, and the switch that puts it back has to be where
	 *  the room's other facts are. */
	const [hidden, setHidden] = useState(room?.hidden === true);
	/** Held rooms take no messages from anyone until resumed — a switch, like
	 *  hidden, because pausing a room is a glance-and-flip act, not a form. */
	const [hold, setHold] = useState(room?.hold === true);
	/** The room's admins as resolved (stored list, first member as fallback). */
	const [admins, setAdmins] = useState<string[]>(() => (room ? roomAdmins(room) : []));

	useEffect(() => {
		setName(room?.name ?? "");
		setBulletin(room?.bulletin ?? "");
		setGoalText(room?.goal?.objective ?? "");
		setResponder(room?.responder ?? { kind: "member", botId: room?.memberIds[0] ?? "" });
		setPicked(new Set(room?.memberIds ?? []));
		setHidden(room?.hidden === true);
		setHold(room?.hold === true);
		setTodos(room?.todos ?? []);
		setAdmins(room ? roomAdmins(room) : []);
	}, [room]);

	/**
	 * Who can be in the room.
	 *
	 * A current member that is no longer in `bots` (deleted, or from a stale
	 * poll) still appears — otherwise the row would be un-tickable and the
	 * member impossible to remove. The room's own resolved names win, so a bot
	 * renamed after the room was written reads correctly here.
	 */
	const candidates = useMemo(() => {
		// Full roster identity first (avatar/tint ride along for the faces),
		// then the room's own resolved names win over it — a bot renamed
		// after the room was written reads correctly, and a member missing
		// from the roster still appears (seeded face, removable row).
		const byId = new Map<string, { id: string; name: string; avatar?: string; color?: string }>();
		for (const bot of bots) byId.set(bot.id, bot);
		for (const member of room?.members ?? []) {
			const known = byId.get(member.id);
			byId.set(member.id, known ? { ...known, name: member.name } : member);
		}
		return [...byId.values()];
	}, [bots, room]);
	const members = useMemo(() => candidates.filter(candidate => picked.has(candidate.id)), [candidates, picked]);

	/** One immediate write for the whole pane: read fresh, merge the patch,
	 *  write the whole identity back. Todos are not in the patch — the fresh
	 *  read carries the daemon's list, so a field write can never resurrect
	 *  a todo another window removed. */
	const writeRoom = useCallback(
		async (patch: Partial<RoomSettingsValue>): Promise<boolean> => {
			if (!rpc || !room) return false;
			if (busy) {
				pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
				return false;
			}
			setBusy(true);
			try {
				const current = await rpc.request<RoomSettingsValue | null>("group.get", { id: room.id });
				if (current === null) throw new Error(`group.get returned no room for "${room.id}"`);
				const memberIds = patch.memberIds ?? current.memberIds;
				let nextResponder = patch.responder ?? current.responder;
				// A responder pointing at someone who just left would be
				// re-resolved on read; re-derive it here so the file never
				// carries the stale pointer.
				if (nextResponder?.kind === "member" && !memberIds.includes(nextResponder.botId)) {
					nextResponder = { kind: "member", botId: memberIds[0] ?? "" };
				}
				// Admins follow membership: someone who just left stops
				// administering in the same write, and a list emptied that way
				// falls back to the first member rather than no one.
				const nextAdmins = roomAdmins({ memberIds, adminIds: patch.adminIds ?? current.adminIds });
				const next: RoomSettingsValue = {
					...current,
					...patch,
					memberIds,
					adminIds: nextAdmins,
					...(nextResponder ? { responder: nextResponder } : {}),
				};
				await rpc.request("group.upsert", next);
				onSaved?.(next);
				return true;
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
				return false;
			} finally {
				setBusy(false);
			}
		},
		[rpc, room, busy, onSaved],
	);

	const commitName = (): void => {
		if (!room) return;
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

	const commitGoal = (): void => {
		if (!room) return;
		const text = goalText.trim();
		const current = room.goal?.objective ?? "";
		if (text === current) return;
		void writeRoom({
			goal: text ? { objective: text, status: room.goal?.status ?? "active", updatedAt: Date.now() } : undefined,
		}).then(ok => {
			if (!ok) setGoalText(current);
		});
	};

	const setGoalStatus = (status: "active" | "paused" | "done"): void => {
		if (!room?.goal) return;
		void writeRoom({ goal: { ...room.goal, status, updatedAt: Date.now() } });
	};

	const commitBulletin = (): void => {
		if (!room || bulletin === (room.bulletin ?? "")) return;
		void writeRoom({ bulletin }).then(ok => {
			if (!ok) setBulletin(room.bulletin ?? "");
		});
	};

	const commitResponder = (next: Responder): void => {
		setResponder(next);
		void writeRoom({ responder: next }).then(ok => {
			if (!ok && room) setResponder(room.responder ?? { kind: "member", botId: room.memberIds[0] ?? "" });
		});
	};

	const toggleMember = (candidateId: string): void => {
		if (!room) return;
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

	/** Star/unstar one member as an admin. The last admin cannot be unstarred:
	 *  a room with nobody accountable for its setup is a room nobody can fix. */
	const toggleAdmin = (candidateId: string): void => {
		if (!room) return;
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

	const toggleHidden = (): void => {
		const next = !hidden;
		setHidden(next);
		void writeRoom({ hidden: next }).then(ok => {
			if (!ok) setHidden(!next);
		});
	};

	const toggleHold = (): void => {
		const next = !hold;
		setHold(next);
		void writeRoom({ hold: next }).then(ok => {
			if (!ok) setHold(!next);
		});
	};

	// Read once per room: the list is the daemon's, and this pane only shows
	// which of those routines are this room's. A bot's routine belongs to the
	// bot, so membership decides — not the folder the task stores.
	useEffect(() => {
		if (!rpc || !room) return;
		let alive = true;
		setRoutinesFailed(false);
		void rpc
			.request("cron.list", {})
			.then(raw => {
				if (!alive) return;
				const tasks = ((raw as { tasks?: unknown } | null)?.tasks ?? []) as Array<Record<string, unknown>>;
				setRoutines(routinesFor(tasks, room.memberIds));
			})
			.catch(() => {
				if (alive) setRoutinesFailed(true);
			});
		return () => {
			alive = false;
		};
	}, [rpc, room]);

	/**
	 * One write to the shared list, then the answer replaces the local copy.
	 *
	 * Every action goes through the same route because they all rewrite the
	 * same record; building the next list locally would let two people (or two
	 * windows) disagree about what is in it.
	 */
	const writeTodo = useCallback(
		async (params: {
			action: "add" | "check" | "remove" | "clear";
			text?: string;
			todoId?: string;
			done?: boolean;
		}) => {
			if (!rpc || !room) return;
			if (busy) {
				pushActionToast({ kind: "error", message: t("agents.botsBusySave") });
				return;
			}
			setBusy(true);
			try {
				const result = await rpc.request<{ todos: RoomTodo[] }>("group.todo", { id: room.id, ...params });
				const next = Array.isArray(result.todos) ? result.todos : [];
				// Ticking an item moves it: the list sorts open items first, so the
				// row travels to the bottom. Naming the row for the old snapshot is
				// what lets the browser carry it there instead of teleporting — the
				// same shared-element machinery the pin gesture uses.
				const el = params.action === "check" && params.todoId ? todoElementFor(document, params.todoId) : null;
				const name = params.todoId ? `room-todo-${params.todoId}` : "";
				if (el && name) el.style.setProperty("view-transition-name", name);
				const commit = (): void => setTodos(next);
				if (el && name) {
					// Surface-only: only the named row travels; a root cross-fade here
					// would flash the whole window on every tick.
					withViewTransition(commit, {
						surfaceOnly: true,
						onFinished: () => el.style.removeProperty("view-transition-name"),
					});
				} else {
					commit();
				}
				if (params.action === "add") setDraftTodo("");
			} catch (error) {
				pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
			} finally {
				setBusy(false);
			}
		},
		[rpc, room, busy],
	);

	/** Open first, then done: the list reads as a checklist, not as an archive. */
	const openTodos = todos.filter(todo => todo.done !== true).length;
	const orderedTodos = [...todos].sort(
		(a, b) => Number(a.done === true) - Number(b.done === true) || a.createdAt - b.createdAt,
	);

	const kinds: Array<{ kind: ResponderKind; label: string; hint: string }> = [
		{ kind: "member", label: t("agents.groupsRuleMember"), hint: t("agents.groupsRuleMemberHint") },
		{ kind: "everyone", label: t("agents.groupsRuleEveryone"), hint: t("agents.groupsRuleEveryoneHint") },
		{ kind: "mentions", label: t("agents.groupsRuleMentions"), hint: t("agents.groupsRuleMentionsHint") },
		{ kind: "auto", label: t("agents.groupsRuleAuto"), hint: t("agents.groupsRuleAutoHint") },
	];

	return (
		<aside
			className={
				embedded
					? "gui-room-settings gui-room-settings--embedded"
					: "gui-pane-right gui-pane-right--inner gui-room-settings"
			}
			aria-label={t("agents.groupsSettings")}
		>
			{/* The pane's own header: there is no modal to dismiss, so the close
			 *  control lives here, beside the title the pane is about. */}
			<div className="gui-room-settings-head">
				<span className="gui-room-settings-title">{t("agents.groupsSettings")}</span>
				<button
					type="button"
					className="gui-room-settings-close"
					aria-label={t("settings.close")}
					onClick={onClose}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M6 6l12 12M18 6L6 18"
							stroke="currentColor"
							strokeWidth="1.8"
							strokeLinecap="round"
							fill="none"
						/>
					</svg>
				</button>
			</div>

			<div className="gui-room-settings-body">
				{/* Hero: the room IS its members, so it opens with their faces and
				 *  the name, the reference's shape. */}
				<div className="gui-room-settings-hero">
					<span className="gui-room-settings-faces" aria-hidden="true">
						{members.slice(0, 3).map(member => {
							const face = faceFor(member);
							return (
								<span key={member.id} className="gui-room-settings-face">
									<AgentAvatar
										state={room?.busyBotId === member.id ? "working" : "listening"}
										size={32}
										preset={face.preset}
										seed={face.seed}
										style={face.style}
										tint={face.tint}
										ink={face.faceColor}
										material={face.material}
									/>
								</span>
							);
						})}
					</span>
					<span className="gui-room-settings-name">{name || room?.name || t("agents.groupsSettings")}</span>
					<span className="gui-room-settings-sub">
						{t("agents.groupsMemberCount", { count: String(members.length) })}
					</span>
				</div>

				{/* Members come right after the hero, the reference's order: the room
				 *  IS who is in it, so that is the first thing to change. */}
				<div className="gui-room-settings-row">
					<span className="gui-room-settings-label">{t("agents.groupMembers")}</span>
					<div className="gui-room-settings-members" role="group" aria-label={t("agents.groupMembers")}>
						{candidates.map(candidate => {
							const on = picked.has(candidate.id);
							// A member that no longer exists in the roster can be removed
							// but not opened: there is no conversation to open.
							const known = bots.some(bot => bot.id === candidate.id);
							const face = faceFor(candidate);
							return (
								<div key={candidate.id} className="gui-room-settings-member-row">
									<button
										type="button"
										role="checkbox"
										aria-checked={on}
										data-member={candidate.id}
										disabled={busy}
										className={`gui-room-settings-member${on ? " gui-room-settings-member--on" : ""}`}
										onClick={() => toggleMember(candidate.id)}
									>
										<span className="gui-room-settings-member-face" aria-hidden="true">
											<AgentAvatar
												state={room?.busyBotId === candidate.id ? "working" : "listening"}
												size={20}
												preset={face.preset}
												seed={face.seed}
												style={face.style}
												tint={face.tint}
												ink={face.faceColor}
												material={face.material}
											/>
										</span>
										<span className="gui-room-settings-member-name">{candidate.name}</span>
										{/* Who is talking right now. The list row already says it; the
										 *  roster is where you look to see the whole room, so the
										 *  same fact has to be readable here too. */}
										{room?.busyBotId === candidate.id ? (
											<span className="gui-room-settings-member-busy">{t("agents.botsWorking")}</span>
										) : null}
										<span className="gui-room-settings-member-mark" aria-hidden="true">
											{on ? (
												<svg viewBox="0 0 12 12">
													<path
														d="M2.5 6.2l2.3 2.3 4.7-4.9"
														fill="none"
														stroke="currentColor"
														strokeWidth="1.8"
														strokeLinecap="round"
														strokeLinejoin="round"
													/>
												</svg>
											) : null}
										</span>
									</button>
									{/* Admin star: a member who can change this room's setup
									 *  (name, members, responder, admins) — or, for bots, use
									 *  update_group. Only a member can hold it, so the star
									 *  exists only on picked rows. */}
									{on ? (
										<button
											type="button"
											className={`gui-room-settings-member-admin${admins.includes(candidate.id) ? " gui-room-settings-member-admin--on" : ""}`}
											data-admin={candidate.id}
											aria-pressed={admins.includes(candidate.id)}
											aria-label={t("agents.groupsAdmin")}
											title={t("agents.groupsAdminHint")}
											disabled={busy}
											onClick={() => toggleAdmin(candidate.id)}
										>
											<svg viewBox="0 0 24 24" aria-hidden="true">
												<path
													d="M12 2.6l2.9 5.88 6.49.94-4.7 4.58 1.11 6.46L12 17.4l-5.8 3.06 1.11-6.46-4.7-4.58 6.49-.94z"
													strokeLinejoin="round"
												/>
											</svg>
										</button>
									) : null}
									{/* The reference's member row is also a way IN to that bot's
									 *  conversation. Revealed on hover or keyboard focus, like the
									 *  lane's row verbs: the roster is a form first, and a row of
									 *  buttons would read as a toolbar. */}
									{onOpenBot && known ? (
										<button
											type="button"
											className="gui-room-settings-member-open"
											data-member-open={candidate.id}
											aria-label={t("agents.memberOpenChat", { name: candidate.name })}
											title={t("agents.memberOpenChat", { name: candidate.name })}
											onClick={() => onOpenBot(candidate.id)}
										>
											<svg viewBox="0 0 24 24" aria-hidden="true">
												<path
													d="M4 5.5h16v10H9l-4 3.5v-3.5H4z"
													fill="none"
													stroke="currentColor"
													strokeWidth="1.6"
													strokeLinejoin="round"
												/>
											</svg>
										</button>
									) : null}
								</div>
							);
						})}
					</div>
					<span className="gui-room-settings-hint">{t("agents.groupsMembersHint")}</span>
				</div>

				<label className="gui-room-settings-row">
					<span className="gui-room-settings-label">{t("agents.groupsFieldName")}</span>
					<input
						className="gui-room-settings-input"
						value={name}
						disabled={busy}
						onChange={event => setName(event.target.value)}
						onBlur={commitName}
						onKeyDown={event => {
							if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
						}}
						maxLength={60}
					/>
				</label>

				<label className="gui-room-settings-row">
					<span className="gui-room-settings-label">{t("agents.groupsFieldBulletin")}</span>
					<textarea
						className="gui-room-settings-textarea"
						value={bulletin}
						disabled={busy}
						onChange={event => setBulletin(event.target.value)}
						onBlur={commitBulletin}
						rows={4}
						maxLength={4000}
						placeholder={t("agents.groupsFieldBulletinHint")}
					/>
				</label>

				{/* The room's goal: one shared objective every member works toward.
				 * It heads the island while active and rides into each member's
				 * turn context, like the bulletin beside it. */}
				<div className="gui-room-settings-row">
					<span className="gui-room-settings-label">{t("agents.groupsGoal")}</span>
					<textarea
						className="gui-room-settings-textarea"
						value={goalText}
						disabled={busy}
						onChange={event => setGoalText(event.target.value)}
						onBlur={commitGoal}
						rows={2}
						maxLength={500}
						placeholder={t("agents.groupsGoalHint")}
						aria-label={t("agents.groupsGoal")}
					/>
					{room?.goal ? (
						<div className="gui-room-settings-seg" role="radiogroup" aria-label={t("agents.groupsGoalStatus")}>
							{(["active", "paused", "done"] as const).map(status => (
								<button
									key={status}
									type="button"
									role="radio"
									aria-checked={room.goal?.status === status}
									className={`gui-room-settings-seg-btn${room.goal?.status === status ? " gui-room-settings-seg-btn--on" : ""}`}
									data-goal-status={status}
									disabled={busy}
									onClick={() => setGoalStatus(status)}
								>
									{t(
										status === "active"
											? "general.goalStatusActive"
											: status === "paused"
												? "general.goalStatusPaused"
												: "general.goalStatusComplete",
									)}
								</button>
							))}
						</div>
					) : null}
					{room?.goalRun ? (
						<span className="gui-room-settings-hint" data-goal-run>
							{t("agents.goalRunProgress", {
								status: t(
									room.goalRun.status === "working"
										? "agents.workStatusRunning"
										: room.goalRun.status === "done"
											? "agents.workStatusDone"
											: room.goalRun.status === "failed"
												? "agents.workStatusFailed"
												: room.goalRun.status === "limit"
													? "agents.goalRunLimit"
													: "general.goalStatusPaused",
								),
								turn: String(room.goalRun.turnCount),
								max: String(room.goalRun.maxTurns),
							})}
						</span>
					) : null}
					<span className="gui-room-settings-hint">{t("agents.groupsGoalHint")}</span>
				</div>

				{/* Hold: the room takes no messages from anyone until resumed,
				 *  and the goal run stops with it. A switch beside the goal it
				 *  pauses, because holding is how a person says "not now" to
				 *  the whole room at once. */}
				<div className="gui-room-settings-row gui-room-settings-switch">
					<span className="gui-room-settings-switch-copy">
						<span className="gui-room-settings-label">{t("agents.groupsHold")}</span>
						<span className="gui-room-settings-hint">{t("agents.groupsHoldHint")}</span>
					</span>
					<Switch
						checked={hold}
						ariaLabel={t("agents.groupsHold")}
						dataAttrs={{ "data-room-hold": hold ? "true" : "false" }}
						disabled={busy}
						onChange={() => toggleHold()}
					/>
				</div>

				{/* Four rules as ONE segmented row plus the chosen rule's own line,
				 *  the reference's shape. Four rows each carrying a sentence was
				 *  eight lines of explanation for a single choice: three quarters
				 *  of it described rules the person had not picked. */}
				{/* A private chat has no rule to pick: routing answers with the peer
				 *  before it ever reads a responder. Offering the segmented control
				 *  there would be a switch that cannot do anything — the value is
				 *  stored and then ignored, so the person would set it, see it
				 *  "saved", and never see it take effect. */}
				{room?.dm === true ? (
					<div className="gui-room-settings-row">
						<span className="gui-room-settings-label">{t("agents.groupsFieldWho")}</span>
						<span className="gui-room-settings-hint" data-rule-hint="dm">
							{t("agents.groupsDmWhoHint")}
						</span>
					</div>
				) : (
					<div className="gui-room-settings-row">
						<span className="gui-room-settings-label">{t("agents.groupsFieldWho")}</span>
						<div className="gui-room-settings-seg" role="radiogroup" aria-label={t("agents.groupsFieldWho")}>
							{kinds.map(entry => (
								<button
									key={entry.kind}
									type="button"
									role="radio"
									aria-checked={responder.kind === entry.kind}
									className={`gui-room-settings-seg-btn${responder.kind === entry.kind ? " gui-room-settings-seg-btn--on" : ""}`}
									data-rule={entry.kind}
									title={entry.hint}
									disabled={busy}
									onClick={() => commitResponder(responderFor(entry.kind, members, responder))}
								>
									{entry.label}
								</button>
							))}
						</div>
						<span className="gui-room-settings-hint" data-rule-hint={responder.kind}>
							{kinds.find(entry => entry.kind === responder.kind)?.hint ?? ""}
						</span>
						{(responder.kind === "member" || responder.kind === "auto") && (
							<select
								className="gui-room-settings-input"
								value={responder.kind === "member" ? responder.botId : (responder.fallbackBotId ?? "")}
								aria-label={t("agents.groupsFieldWhoBot")}
								disabled={busy}
								onChange={event => {
									const botId = event.target.value;
									commitResponder(
										responder.kind === "member"
											? { kind: "member", botId }
											: { kind: "auto", fallbackBotId: botId },
									);
								}}
							>
								{members.map(member => (
									<option key={member.id} value={member.id}>
										{member.name}
									</option>
								))}
							</select>
						)}
					</div>
				)}

				{/* The shared list sits with the room's other facts because it IS one:
				 *  the reference puts it in the room's details pane, not in a
				 *  dialog, and a list you consult while talking has to stay on
				 *  screen. Completed items go last and are counted, not hidden. */}
				<div className="gui-room-settings-row">
					<div className="gui-room-settings-todos-head">
						<span className="gui-room-settings-label">{t("agents.groupTodos")}</span>
						{openTodos > 0 ? (
							<span className="gui-room-settings-todos-count">
								{t("agents.groupTodosOpen", { count: String(openTodos) })}
							</span>
						) : null}
						{todos.some(todo => todo.done === true) ? (
							<button
								type="button"
								className="gui-room-settings-todos-clear"
								data-group-todo="clear"
								disabled={busy}
								onClick={() => void writeTodo({ action: "clear" })}
							>
								{t("agents.groupTodosClear")}
							</button>
						) : null}
					</div>
					{orderedTodos.length === 0 ? (
						<span className="gui-room-settings-hint">{t("agents.groupTodosEmpty")}</span>
					) : (
						<div className="gui-room-settings-todos" role="list">
							{orderedTodos.map(todo => (
								<div
									key={todo.id}
									role="listitem"
									className={`gui-room-settings-todo${todo.done === true ? " gui-room-settings-todo--done" : ""}`}
									data-group-todo="item"
									data-todo-id={todo.id}
								>
									<button
										type="button"
										role="checkbox"
										aria-checked={todo.done === true}
										aria-label={todo.text}
										className="gui-room-settings-todo-check"
										disabled={busy}
										onClick={() =>
											void writeTodo({ action: "check", todoId: todo.id, done: todo.done !== true })
										}
									>
										{todo.done === true ? (
											<svg viewBox="0 0 12 12" aria-hidden="true">
												<path
													d="M2.5 6.2l2.3 2.3 4.7-4.9"
													fill="none"
													stroke="currentColor"
													strokeWidth="1.8"
													strokeLinecap="round"
													strokeLinejoin="round"
												/>
											</svg>
										) : null}
									</button>
									<span className="gui-room-settings-todo-text">{todo.text}</span>
									<button
										type="button"
										className="gui-room-settings-todo-remove"
										data-group-todo="remove"
										aria-label={t("agents.groupTodosRemove")}
										title={t("agents.groupTodosRemove")}
										disabled={busy}
										onClick={() => void writeTodo({ action: "remove", todoId: todo.id })}
									>
										×
									</button>
								</div>
							))}
						</div>
					)}
					{/* One field, Enter adds: the same shape as the bot intro, and the
					 *  reason the list stays short enough to read at a glance. */}
					<input
						className="gui-room-settings-input"
						value={draftTodo}
						onChange={event => setDraftTodo(event.target.value)}
						onKeyDown={event => {
							if (event.key !== "Enter") return;
							event.preventDefault();
							const text = draftTodo.trim();
							if (text) void writeTodo({ action: "add", text });
						}}
						placeholder={t("agents.groupTodosPlaceholder")}
						aria-label={t("agents.groupTodosPlaceholder")}
						maxLength={500}
						disabled={busy}
					/>
				</div>

				{/* The task board: assigned work with progress, maintained by the
				 *  members through group_task — read-only here for the same
				 *  reason routines are: one editor per list, and the bots are
				 *  the ones doing the work being tracked. */}
				{(room?.tasks?.length ?? 0) > 0 ? (
					<div className="gui-room-settings-row">
						<div className="gui-room-settings-todos-head">
							<span className="gui-room-settings-label">{t("agents.groupTasks")}</span>
							<span className="gui-room-settings-todos-count">
								{(room?.tasks ?? []).filter(task => task.status !== "done").length}
							</span>
						</div>
						<div className="gui-room-settings-todos" role="list">
							{(room?.tasks ?? []).map(task => (
								<div
									key={task.id}
									role="listitem"
									className="gui-room-settings-todo"
									data-group-task={task.status}
								>
									<span className="gui-room-settings-todo-text">
										{task.title}
										{task.botId
											? ` · @${room?.members?.find(member => member.id === task.botId)?.name ?? task.botId}`
											: ""}
										{task.progress ? (
											<span className="gui-room-settings-hint"> — {task.progress}</span>
										) : null}
									</span>
									<span className="gui-room-settings-todos-count">
										{t(
											task.status === "done"
												? "agents.workStatusDone"
												: task.status === "doing"
													? "agents.workStatusRunning"
													: "agents.groupTaskOpen",
										)}
									</span>
								</div>
							))}
						</div>
						<span className="gui-room-settings-hint">{t("agents.groupTasksHint")}</span>
					</div>
				) : null}

				{/* The room's routines: its members' scheduled tasks, read from the
				 *  same store the task center edits. Read-only on purpose — a second
				 *  editor for one list is how two surfaces start disagreeing. */}
				<div className="gui-room-settings-row">
					<div className="gui-room-settings-todos-head">
						<span className="gui-room-settings-label">{t("agents.groupRoutines")}</span>
						{routines.length > 0 ? (
							<span className="gui-room-settings-todos-count">{String(routines.length)}</span>
						) : null}
					</div>
					<RoutineList
						routines={routines}
						emptyHint={routinesFailed ? t("agents.botsLoadFailed") : t("agents.groupRoutinesEmpty")}
						busy={routineBusy}
						// Pausing and running are one-click facts about a routine this
						// screen already lists. The reload below is what makes the
						// change visible: the daemon computes `nextRunAt` on toggle.
						onToggle={(routine, enabled) => {
							if (!rpc) return;
							setRoutineBusy(true);
							void rpc
								.request("cron.toggle", { id: routine.id, enabled })
								.then(raw => {
									const tasks = ((raw as { tasks?: unknown } | null)?.tasks ?? []) as Array<
										Record<string, unknown>
									>;
									setRoutines(routinesFor(tasks, room?.memberIds ?? []));
								})
								.catch(error => {
									pushActionToast({
										kind: "error",
										message: t("agents.groupRoutinesToggleFailed"),
										details: errorText(error),
									});
								})
								.finally(() => setRoutineBusy(false));
						}}
						onRunNow={routine => {
							if (!rpc) return;
							// Fire-and-forget on the daemon side: the run opens its own
							// session, so there is nothing to wait for beyond the ack.
							void rpc.request("cron.runNow", { id: routine.id }).catch(error => {
								pushActionToast({
									kind: "error",
									message: t("agents.groupRoutinesRunFailed"),
									details: errorText(error),
								});
							});
						}}
					/>
					<span className="gui-room-settings-hint">{t("agents.groupRoutinesHint")}</span>
				</div>

				{/* One switch, not a dialog: the reference keeps visibility beside
				 *  the room's other facts and spells out that it is not a delete. */}
				<div className="gui-room-settings-row gui-room-settings-switch">
					<span className="gui-room-settings-switch-copy">
						<span className="gui-room-settings-label">{t("agents.groupsHide")}</span>
						<span className="gui-room-settings-hint">{t("agents.groupsHideHint")}</span>
					</span>
					<Switch
						checked={hidden}
						ariaLabel={t("agents.groupsHide")}
						dataAttrs={{ "data-room-hidden": hidden ? "true" : "false" }}
						disabled={busy}
						onChange={() => toggleHidden()}
					/>
				</div>
			</div>
		</aside>
	);
}
