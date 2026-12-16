/**
 * A room's DETAIL pane — the read-first surface an island click opens.
 *
 * Two pages, like the references: the island opens these room facts
 * (faces, notice, members, goal, the shared lists), and the gear leaves
 * for the settings form. Rendering the settings form itself as the island's
 * destination put a card-carrying form inside the panel chrome (card in
 * card, clipped at the panel edge) and offered edits where the person came
 * only to look.
 *
 * Everything here is read-only except navigation: members open their own
 * conversations, empty notice/goal rows route to settings, and the shared
 * todo list is a read view — bots update it through their tools
 * (`group_todo`), and a second editor here would be two writers for one
 * list. Section order (notice → members → goal → todos → tasks) is this
 * pane's own arrangement; a direct room trims to notice + members, because
 * a private chat has no group goal or board to misplace.
 */
import { t } from "@musepi/client-core";
import { type RoomSettingsValue, roomAdmins, roomDisplayName } from "@musepi/client-core/src/lib/room-settings";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { faceForRoomMember } from "./RoomFaceStack";

export function GroupDetailPanel({
	room,
	bots = [],
	viewerBotId,
	onClose,
	onOpenSettings,
	onOpenBot,
}: {
	room: RoomSettingsValue | null;
	/** The bot whose chat this room was opened from, when the entry carries
	 *  one: a DM room's stored name was written from its initiator's side,
	 *  so the title flips to the viewer's side (see roomDisplayName).
	 *  Absent = no context (cold restore), neutral member-name join. */
	viewerBotId?: string;
	/** Every bot that could be a member — a member still listed opens their
	 *  conversation; one missing here renders as a plain row. */
	bots?: ReadonlyArray<{ id: string; name: string; avatar?: string; color?: string }>;
	onClose(): void;
	/** The gear, and the empty notice/goal rows: settings is its own page. */
	onOpenSettings(): void;
	/** Open a member's own conversation. Absent rows stay inert. */
	onOpenBot?(botId: string): void;
}): ReactNode {
	if (!room) {
		return (
			<aside className="gui-room-settings gui-group-detail" aria-label={t("agents.groupDetailTitle")}>
				<div className="gui-pane-tab-empty">
					<span className="gui-pane-tab-empty-icon">
						<Icon name="notification-3" />
					</span>
					<span>{t("agents.groupsSettingsUnavailable")}</span>
				</div>
			</aside>
		);
	}

	const byId = new Map<string, { id: string; name: string; avatar?: string; color?: string }>();
	for (const member of room.members ?? []) byId.set(member.id, member);
	for (const bot of bots) if (!byId.has(bot.id)) byId.set(bot.id, bot);
	const members = room.memberIds
		.map(id => byId.get(id) ?? { id, name: id })
		.filter(member => room.memberIds.includes(member.id));
	const admins = roomAdmins(room);
	const adminNames = members.filter(member => admins.includes(member.id)).map(member => member.name);
	const dm = room.dm === true;
	const displayName = roomDisplayName(room, members, viewerBotId);
	const todos = [...(room.todos ?? [])].sort(
		(a, b) => Number(a.done === true) - Number(b.done === true) || a.createdAt - b.createdAt,
	);
	const openTodos = todos.filter(todo => todo.done !== true).length;
	const tasks = room.tasks ?? [];

	return (
		// Lives inside ContextPanel's right-pane card (the panel itself is the
		// `gui-pane-right--inner`). Repeating that class here nested a second
		// rounded card, shadow and 288px width inside the first — the detail
		// pane looked duplicated/nested instead of filling the Agent pane.
		<aside className="gui-room-settings gui-group-detail" aria-label={t("agents.groupDetailTitle")}>
			<div className="gui-room-settings-head">
				<span className="gui-room-settings-title">{t("agents.groupDetailTitle")}</span>
				<span className="gui-group-detail-head-actions">
					<button
						type="button"
						className="gui-room-settings-close"
						data-group-detail-settings
						aria-label={t("agents.groupsSettings")}
						title={t("agents.groupsSettings")}
						onClick={onOpenSettings}
					>
						<Icon name="settings-3" className="h-3.5 w-3.5" />
					</button>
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
				</span>
			</div>

			<div className="gui-room-settings-body">
				<div className="gui-room-settings-hero">
					<span className="gui-room-settings-faces" aria-hidden="true">
						{members.slice(0, 3).map(member => {
							const face = faceForRoomMember(member);
							return (
								<span key={member.id} className="gui-room-settings-face">
									<AgentAvatar
										state={room.busyBotId === member.id ? "working" : "listening"}
										size={32}
										seed={face.seed}
										preset={face.preset}
										style={face.style}
										tint={face.tint}
										ink={face.faceColor}
										material={face.material}
									/>
								</span>
							);
						})}
					</span>
					<span className="gui-room-settings-name">{displayName}</span>
					<span className="gui-room-settings-sub">
						{t("agents.groupsMemberCount", { count: String(members.length) })}
					</span>
					{adminNames.length > 0 ? (
						<span className="gui-room-settings-sub">
							{t("agents.groupDetailAdmins", { names: adminNames.join("、") })}
						</span>
					) : null}
				</div>

				<div className="gui-room-settings-row">
					<span className="gui-room-settings-label">{t("agents.groupsFieldBulletin")}</span>
					{room.bulletin?.trim() ? (
						<p className="gui-group-detail-notice">{room.bulletin}</p>
					) : (
						<button
							type="button"
							className="gui-group-detail-entry"
							data-group-detail-notice-entry
							onClick={onOpenSettings}
						>
							<span>{t("agents.groupDetailNoticeEmpty")}</span>
							<Icon name="arrow-right-s" className="h-3.5 w-3.5" />
						</button>
					)}
				</div>

				<div className="gui-room-settings-row">
					<span className="gui-room-settings-label">{t("agents.groupMembers")}</span>
					<div className="gui-room-settings-members" role="list" aria-label={t("agents.groupMembers")}>
						{members.map(member => {
							const known =
								bots.some(bot => bot.id === member.id) || (room.members ?? []).some(m => m.id === member.id);
							const isAdmin = admins.includes(member.id);
							const busy = room.busyBotId === member.id;
							const inner = (
								<>
									<span className="gui-room-settings-member-face" aria-hidden="true">
										{(() => {
											const face = faceForRoomMember(member);
											return (
												<AgentAvatar
													state={busy ? "working" : "listening"}
													size={20}
													seed={face.seed}
													preset={face.preset}
													style={face.style}
													tint={face.tint}
													ink={face.faceColor}
													material={face.material}
												/>
											);
										})()}
									</span>
									<span className="gui-room-settings-member-name">{member.name}</span>
									{busy ? (
										<span className="gui-room-settings-member-busy">{t("agents.botsWorking")}</span>
									) : null}
									{isAdmin ? (
										<span className="gui-group-detail-badge">{t("agents.groupsAdmin")}</span>
									) : (
										<span className="gui-group-detail-role">{t("agents.groupDetailMember")}</span>
									)}
								</>
							);
							return onOpenBot && known ? (
								<button
									key={member.id}
									type="button"
									role="listitem"
									className="gui-group-detail-member gui-room-settings-member gui-room-settings-member-row"
									data-group-detail-member={member.id}
									onClick={() => onOpenBot(member.id)}
								>
									{inner}
								</button>
							) : (
								<div
									key={member.id}
									role="listitem"
									className="gui-group-detail-member"
									data-group-detail-member={member.id}
								>
									{inner}
								</div>
							);
						})}
					</div>
				</div>

				{dm ? null : (
					<>
						<div className="gui-room-settings-row">
							<span className="gui-room-settings-label">{t("agents.groupsGoal")}</span>
							{room.goal?.objective.trim() ? (
								<>
									<p className="gui-group-detail-notice">{room.goal.objective}</p>
									<span className="gui-group-detail-goal-line">
										<span className="gui-group-detail-badge gui-group-detail-badge--goal">
											{t(
												room.goal.status === "active"
													? "general.goalStatusActive"
													: room.goal.status === "paused"
														? "general.goalStatusPaused"
														: "general.goalStatusComplete",
											)}
										</span>
										{room.goal.byBotId ? (
											<span className="gui-room-settings-hint">
												{t("agents.groupDetailGoalBy", {
													name: byId.get(room.goal.byBotId)?.name ?? room.goal.byBotId,
												})}
											</span>
										) : null}
									</span>
								</>
							) : (
								<button
									type="button"
									className="gui-group-detail-entry"
									data-group-detail-goal-entry
									onClick={onOpenSettings}
								>
									<span>{t("agents.groupDetailGoalEmpty")}</span>
									<Icon name="arrow-right-s" className="h-3.5 w-3.5" />
								</button>
							)}
						</div>

						<div className="gui-room-settings-row">
							<div className="gui-room-settings-todos-head">
								<span className="gui-room-settings-label">{t("agents.groupTodos")}</span>
								{openTodos > 0 ? (
									<span className="gui-room-settings-todos-count">
										{t("agents.groupTodosOpen", { count: String(openTodos) })}
									</span>
								) : null}
							</div>
							{todos.length === 0 ? (
								<span className="gui-room-settings-hint">{t("agents.groupTodosEmpty")}</span>
							) : (
								<div className="gui-room-settings-todos" role="list">
									{todos.map(todo => (
										<div
											key={todo.id}
											role="listitem"
											className={`gui-room-settings-todo${todo.done === true ? " gui-room-settings-todo--done" : ""}`}
											data-group-todo="item"
											data-todo-id={todo.id}
										>
											<span
												className="gui-room-settings-todo-check gui-group-detail-todo-mark"
												aria-hidden="true"
											>
												{todo.done === true ? (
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
											<span className="gui-room-settings-todo-text">{todo.text}</span>
										</div>
									))}
								</div>
							)}
							<span className="gui-room-settings-hint">{t("agents.groupDetailTodosHint")}</span>
						</div>

						{tasks.length > 0 ? (
							<div className="gui-room-settings-row">
								<div className="gui-room-settings-todos-head">
									<span className="gui-room-settings-label">{t("agents.groupTasks")}</span>
									<span className="gui-room-settings-todos-count">
										{tasks.filter(task => task.status !== "done").length}
									</span>
								</div>
								<div className="gui-room-settings-todos" role="list">
									{tasks.map(task => (
										<div
											key={task.id}
											role="listitem"
											className="gui-room-settings-todo"
											data-group-task={task.status}
										>
											<span className="gui-room-settings-todo-text">
												{task.title}
												{task.botId ? ` · @${byId.get(task.botId)?.name ?? task.botId}` : ""}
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
					</>
				)}
			</div>
		</aside>
	);
}
