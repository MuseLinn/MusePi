/**
 * Creating a room: a name and the members who are in it.
 *
 * The panel used to put EVERY bot in a new room and let the person remove the
 * ones they did not want afterwards. That reads fine with two bots and breaks
 * down at six: making a two-person room meant creating an eight-person one and
 * unticking six, and until then the room was a room nobody asked for.
 *
 * The picker is a dialog rather than a second pane because creating is a single
 * decision that ends when it is made — the room's own settings pane is where a
 * room is adjusted afterwards, and it already carries the same tick list.
 */
import { t } from "@musepi/client-core";
import { faceForRoomMember } from "@musepi/client-ui-agents/src/client/RoomFaceStack";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { DialogFrame } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useMemo, useState } from "react";

/** One bot that could join. Avatar/color ride along so the tick list draws
 *  the same preset faces the room stack and detail pane draw. */
interface RoomCandidate {
	id: string;
	name: string;
	avatar?: string;
	color?: string;
}

export interface CreateRoomDialogProps {
	open: boolean;
	/** Every bot that could join, in the lane's own order. */
	candidates: readonly RoomCandidate[];
	busy: boolean;
	onClose(): void;
	onCreate(input: { name: string; memberIds: string[] }): void;
}

export function CreateRoomDialog({ open, candidates, busy, onClose, onCreate }: CreateRoomDialogProps): ReactNode {
	/** Empty means "name it after whoever joins": the field must never suggest a
	 *  cast the person has not chosen yet. */
	const [name, setName] = useState("");
	/** Ticked members. Starts EMPTY rather than "everyone": the point of the
	 *  dialog is to choose, and a pre-filled list is the old behaviour wearing
	 *  a form. Two is the minimum the daemon accepts for a room. */
	const [picked, setPicked] = useState<Set<string>>(new Set());

	// Re-seed per open, not per keystroke: a dialog that kept the previous
	// attempt's ticks would create a room nobody described.
	useEffect(() => {
		if (!open) return;
		setName("");
		setPicked(new Set());
	}, [open]);

	const chosen = useMemo(() => candidates.filter(candidate => picked.has(candidate.id)), [candidates, picked]);
	const trimmed = name.trim();
	/** The name is optional: two members is the only real requirement, and a
	 *  room named after them is what the person would have typed anyway. */
	const finalName = trimmed || chosen.map(member => member.name).join("、");
	const ready = chosen.length >= 2;

	return (
		<DialogFrame open={open} onClose={onClose} label={t("agents.groupsCreate")} className="gui-dialog--room-create">
			<div className="gui-room-create">
				<div className="gui-room-create-head">
					<span className="gui-room-create-title">{t("agents.groupsCreate")}</span>
					{/* The count is the decision's own feedback: a room needs two,
					 *  and saying how many are ticked beats a disabled button with
					 *  no explanation. */}
					<span className="gui-room-create-count" data-room-create-count={chosen.length}>
						{t("agents.groupsMemberCount", { count: String(chosen.length) })}
					</span>
				</div>

				<label className="gui-room-create-row">
					<span className="gui-room-create-label">{t("agents.groupsFieldName")}</span>
					<input
						className="gui-room-create-input"
						value={name}
						onChange={event => setName(event.target.value)}
						placeholder={t("agents.groupNameFromMembers")}
						maxLength={60}
					/>
				</label>

				<div className="gui-room-create-row">
					<span className="gui-room-create-label">{t("agents.groupMembers")}</span>
					<div className="gui-room-create-members" role="group" aria-label={t("agents.groupMembers")}>
						{candidates.map(candidate => {
							const on = picked.has(candidate.id);
							const face = faceForRoomMember(candidate);
							return (
								<button
									key={candidate.id}
									type="button"
									role="checkbox"
									aria-checked={on}
									data-room-candidate={candidate.id}
									className={`gui-room-create-member${on ? " gui-room-create-member--on" : ""}`}
									onClick={() =>
										setPicked(previous => {
											const next = new Set(previous);
											if (next.has(candidate.id)) next.delete(candidate.id);
											else next.add(candidate.id);
											return next;
										})
									}
								>
									<span className="gui-room-create-member-face" aria-hidden="true">
										<AgentAvatar
											state="listening"
											size={20}
											seed={face.seed}
											preset={face.preset}
											style={face.style}
											tint={face.tint}
										/>
									</span>
									<span className="gui-room-create-member-name">{candidate.name}</span>
									<span className="gui-room-create-member-mark" aria-hidden="true">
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
							);
						})}
					</div>
					{chosen.length < 2 ? (
						<span className="gui-room-create-hint">{t("agents.groupsCreateNeedsTwo")}</span>
					) : null}
				</div>

				<div className="gui-room-create-actions">
					<button type="button" className="gui-btn" onClick={onClose} disabled={busy}>
						{t("settings.cancel")}
					</button>
					<button
						type="button"
						className={`gui-btn${ready ? " gui-btn-primary" : ""}`}
						data-room-create-submit={ready ? "true" : "false"}
						disabled={busy || !ready}
						onClick={() => onCreate({ name: finalName, memberIds: chosen.map(member => member.id) })}
					>
						{t("agents.groupsCreate")}
					</button>
				</div>
			</div>
		</DialogFrame>
	);
}
