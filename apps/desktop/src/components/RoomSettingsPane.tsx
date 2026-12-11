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
 */
import { t } from "@musepi/client-core";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { pushActionToast } from "../lib/action-toast";
import type { SlotComponentProps } from "../lib/slot-host";
import { withViewTransition } from "../lib/view-transition";
import { AgentAvatar } from "./AgentAvatar";
import { RoutineList, type RoutineView, routinesFor } from "./Routines";

type Rpc = NonNullable<SlotComponentProps["rpc"]>;

/** The rule the daemon understands; mirrored here for the picker. */
type Responder =
	| { kind: "member"; botId: string }
	| { kind: "everyone" }
	| { kind: "mentions" }
	| { kind: "auto"; fallbackBotId?: string };

export interface RoomSettingsValue {
	id: string;
	name: string;
	memberIds: string[];
	members?: Array<{ id: string; name: string }>;
	bulletin?: string;
	responder?: Responder;
	pinned?: boolean;
	hidden?: boolean;
	/** A two-person room. Its responder rule is never consulted: a private chat
	 *  answers with the peer, so the pane explains that instead of offering a
	 *  segmented control whose value could never take effect. */
	dm?: boolean;
	/** The room's shared list. Owned by the room, edited through `group.todo`. */
	todos?: RoomTodo[];
	/** The member talking right now, so the roster says who is busy rather
	 *  than only who is a member. */
	busyBotId?: string | null;
}

/** One item of the room's shared list. */
interface RoomTodo {
	id: string;
	text: string;
	done?: boolean;
	createdAt: number;
}

type ResponderKind = Responder["kind"];

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The whole identity with one field changed.
 *
 * `group.upsert` replaces the record, so sending only the edited field would
 * clear `memberIds` and everything else it omitted — a room that loses its
 * members cannot route at all.
 */
export function withRoomChange(room: RoomSettingsValue, patch: Partial<RoomSettingsValue>): RoomSettingsValue {
	return { ...room, ...patch };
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
}: {
	rpc: Rpc | null;
	room: RoomSettingsValue | null;
	/** Every bot that could join, for the member list. A bot that is already a
	 *  member stays listed even if it is no longer in this roster — a room must
	 *  never hold a member the person cannot remove. */
	bots?: ReadonlyArray<{ id: string; name: string }>;
	onClose(): void;
	onSaved?(next: RoomSettingsValue): void;
	/** Open a member's own conversation, the reference's member-row action. */
	onOpenBot?(botId: string): void;
}): ReactNode {
	const [name, setName] = useState(room?.name ?? "");
	const [bulletin, setBulletin] = useState(room?.bulletin ?? "");
	const [responder, setResponder] = useState<Responder>(room?.responder ?? { kind: "member", botId: "" });
	const [busy, setBusy] = useState(false);
	/** A routine write is in flight. Separate from `busy`: toggling one routine
	 *  must not close the room's Save gate, which `busy` guards — the two are
	 *  unrelated facts and sharing the flag made pausing a task block the room's
	 *  own edits until the switch settled. */
	const [routineBusy, setRoutineBusy] = useState(false);
	/** The draft member set. Ticking one is not a write: a room that lost its
	 *  last member mid-edit could not route, so the change commits with Save. */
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

	useEffect(() => {
		setName(room?.name ?? "");
		setBulletin(room?.bulletin ?? "");
		setResponder(room?.responder ?? { kind: "member", botId: room?.memberIds[0] ?? "" });
		setPicked(new Set(room?.memberIds ?? []));
		setHidden(room?.hidden === true);
		setTodos(room?.todos ?? []);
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
		const byId = new Map<string, { id: string; name: string }>();
		for (const member of room?.members ?? []) byId.set(member.id, member);
		for (const bot of bots) if (!byId.has(bot.id)) byId.set(bot.id, bot);
		return [...byId.values()];
	}, [bots, room]);
	const members = useMemo(() => candidates.filter(candidate => picked.has(candidate.id)), [candidates, picked]);
	const dirty = useMemo(() => {
		if (!room) return false;
		const sameMembers = picked.size === room.memberIds.length && room.memberIds.every(id => picked.has(id));
		return (
			name.trim() !== room.name ||
			bulletin !== (room.bulletin ?? "") ||
			!sameMembers ||
			hidden !== (room.hidden === true) ||
			JSON.stringify(responder) !== JSON.stringify(room.responder ?? null)
		);
	}, [room, name, bulletin, responder, picked]);

	const save = useCallback(async (): Promise<void> => {
		if (!rpc || !room || busy) return;
		const trimmed = name.trim();
		if (!trimmed) {
			pushActionToast({ kind: "error", message: t("agents.groupsNameRequired") });
			return;
		}
		const refusal = memberRefusal(room.dm === true, picked.size);
		if (refusal !== null) {
			// The daemon refuses both too; saying so here explains the disabled
			// state instead of letting Save fail with a route error.
			pushActionToast({
				kind: "error",
				message: t(refusal === "empty" ? "agents.groupsNeedMember" : "agents.groupsDirectNeedsTwo"),
			});
			return;
		}
		setBusy(true);
		try {
			// Read first, then write the whole identity: the room's members are not
			// on this form, and an upsert would otherwise clear them.
			const current = await rpc.request<RoomSettingsValue | null>("group.get", { id: room.id });
			if (current === null) throw new Error(`group.get returned no room for "${room.id}"`);
			// A responder that pointed at a member who was just removed would be
			// re-resolved on read, but sending it would keep a stale pointer in the
			// file; re-derive it from the surviving members instead.
			const survivor = responder.kind === "member" ? responder.botId : undefined;
			const nextResponder =
				survivor && picked.has(survivor)
					? responder
					: survivor
						? { kind: "member" as const, botId: [...picked][0] ?? "" }
						: responder;
			const next: RoomSettingsValue = {
				...current,
				name: trimmed,
				bulletin,
				responder: nextResponder,
				memberIds: [...picked],
				// Both are edited in this pane and neither is in the form's dirty
				// set the way a text field is — but `group.upsert` replaces the
				// record, so a rename that omitted them would silently un-hide the
				// room and wipe its shared list.
				hidden,
				todos,
			};
			await rpc.request("group.upsert", next);
			onSaved?.(next);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, room, busy, name, bulletin, responder, hidden, todos, onSaved]);

	// Read once per room: the list is the daemon's, and this pane only shows
	// which of those routines are this room's. A bot's routine belongs to the
	// bot, so membership decides — not the folder the task stores.
	useEffect(() => {
		if (!rpc || !room) return;
		let alive = true;
		void rpc
			.request("cron.list", {})
			.then(raw => {
				if (!alive) return;
				const tasks = ((raw as { tasks?: unknown } | null)?.tasks ?? []) as Array<Record<string, unknown>>;
				setRoutines(routinesFor(tasks, room.memberIds));
			})
			// An older daemon without the route leaves the section empty rather
			// than claiming the room has no routines.
			.catch(() => {});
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
					withViewTransition(commit, { onFinished: () => el.style.removeProperty("view-transition-name") });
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
		<aside className="gui-pane-right gui-pane-right--inner gui-room-settings" aria-label={t("agents.groupsSettings")}>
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
						{members.slice(0, 3).map(member => (
							<span key={member.id} className="gui-room-settings-face">
								<AgentAvatar
									state={room?.busyBotId === member.id ? "working" : "listening"}
									size={32}
									seed={member.id}
								/>
							</span>
						))}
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
							return (
								<div key={candidate.id} className="gui-room-settings-member-row">
									<button
										type="button"
										role="checkbox"
										aria-checked={on}
										data-member={candidate.id}
										className={`gui-room-settings-member${on ? " gui-room-settings-member--on" : ""}`}
										onClick={() =>
											setPicked(previous => {
												const next = new Set(previous);
												if (next.has(candidate.id)) next.delete(candidate.id);
												else next.add(candidate.id);
												return next;
											})
										}
									>
										<span className="gui-room-settings-member-face" aria-hidden="true">
											<AgentAvatar
												state={room?.busyBotId === candidate.id ? "working" : "listening"}
												size={20}
												seed={candidate.id}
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
						onChange={event => setName(event.target.value)}
						maxLength={60}
					/>
				</label>

				<label className="gui-room-settings-row">
					<span className="gui-room-settings-label">{t("agents.groupsFieldBulletin")}</span>
					<textarea
						className="gui-room-settings-textarea"
						value={bulletin}
						onChange={event => setBulletin(event.target.value)}
						rows={4}
						maxLength={4000}
						placeholder={t("agents.groupsFieldBulletinHint")}
					/>
				</label>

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
									onClick={() => setResponder(responderFor(entry.kind, members, responder))}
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
								onChange={event => {
									const botId = event.target.value;
									setResponder(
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
						emptyHint={t("agents.groupRoutinesEmpty")}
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
					<button
						type="button"
						role="switch"
						aria-checked={hidden}
						aria-label={t("agents.groupsHide")}
						data-room-hidden={hidden ? "true" : "false"}
						className={`gui-toggle${hidden ? " gui-toggle--on" : ""}`}
						disabled={busy}
						onClick={() => setHidden(previous => !previous)}
					>
						<span className="gui-toggle-knob" />
					</button>
				</div>
			</div>

			{/* The actions stay at the pane's foot: a settings pane is read top to
			 *  bottom, and the commit belongs at the end of that walk. */}
			<div className="gui-room-settings-actions">
				<button type="button" className="gui-btn" onClick={onClose} disabled={busy}>
					{t("settings.cancel")}
				</button>
				<button
					type="button"
					className="gui-btn gui-btn-primary"
					onClick={() => void save()}
					disabled={busy || !dirty}
				>
					{t("settings.confirm")}
				</button>
			</div>
		</aside>
	);
}
