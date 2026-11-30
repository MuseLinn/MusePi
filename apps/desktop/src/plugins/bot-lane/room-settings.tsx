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
import { PunkAvatar } from "../../components/avatar-presets";
import { pushActionToast } from "../../lib/action-toast";
import type { SlotComponentProps } from "../../lib/slot-host";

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
 * The room's settings pane.
 *
 * Rendered INSIDE the chat surface's right-panel row, so it must be a column
 * that fills its slot — no fixed width of its own, no backdrop, and a close
 * affordance in its own header because there is no modal to dismiss.
 */
export function RoomSettingsPane({
	rpc,
	room,
	onClose,
	onSaved,
}: {
	rpc: Rpc | null;
	room: RoomSettingsValue | null;
	onClose(): void;
	onSaved?(next: RoomSettingsValue): void;
}): ReactNode {
	const [name, setName] = useState(room?.name ?? "");
	const [bulletin, setBulletin] = useState(room?.bulletin ?? "");
	const [responder, setResponder] = useState<Responder>(room?.responder ?? { kind: "member", botId: "" });
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		setName(room?.name ?? "");
		setBulletin(room?.bulletin ?? "");
		setResponder(room?.responder ?? { kind: "member", botId: room?.memberIds[0] ?? "" });
	}, [room]);

	const members = useMemo(() => room?.members ?? [], [room]);
	const dirty = useMemo(() => {
		if (!room) return false;
		return (
			name.trim() !== room.name ||
			bulletin !== (room.bulletin ?? "") ||
			JSON.stringify(responder) !== JSON.stringify(room.responder ?? null)
		);
	}, [room, name, bulletin, responder]);

	const save = useCallback(async (): Promise<void> => {
		if (!rpc || !room || busy) return;
		const trimmed = name.trim();
		if (!trimmed) {
			pushActionToast({ kind: "error", message: t("agents.groupsNameRequired") });
			return;
		}
		setBusy(true);
		try {
			// Read first, then write the whole identity: the room's members are not
			// on this form, and an upsert would otherwise clear them.
			const current = await rpc.request<RoomSettingsValue | null>("group.get", { id: room.id });
			if (current === null) throw new Error(`group.get returned no room for "${room.id}"`);
			const next: RoomSettingsValue = { ...current, name: trimmed, bulletin, responder };
			await rpc.request("group.upsert", next);
			onSaved?.(next);
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, room, busy, name, bulletin, responder, onSaved]);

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
								<PunkAvatar size={34} seed={member.id} />
							</span>
						))}
					</span>
					<span className="gui-room-settings-name">{name || room?.name || t("agents.groupsSettings")}</span>
					<span className="gui-room-settings-sub">
						{t("agents.groupsMemberCount", { count: String(members.length) })}
					</span>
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
					<span className="gui-room-settings-hint">{t("agents.groupsFieldBulletinNote")}</span>
				</label>

				{/* Rules as a vertical list: four choices in a 288px pane wrap badly
				 *  as chips, and the list reads as the room's one setting. */}
				<div className="gui-room-settings-row">
					<span className="gui-room-settings-label">{t("agents.groupsFieldWho")}</span>
					<div className="gui-room-settings-rules" role="radiogroup" aria-label={t("agents.groupsFieldWho")}>
						{kinds.map(entry => (
							<button
								key={entry.kind}
								type="button"
								role="radio"
								aria-checked={responder.kind === entry.kind}
								className={`gui-room-settings-rule${responder.kind === entry.kind ? " gui-room-settings-rule--on" : ""}`}
								data-rule={entry.kind}
								onClick={() => setResponder(responderFor(entry.kind, members, responder))}
							>
								<span className="gui-room-settings-rule-mark" aria-hidden="true" />
								<span className="gui-room-settings-rule-copy">
									<span className="gui-room-settings-rule-label">{entry.label}</span>
									<span className="gui-room-settings-rule-hint">{entry.hint}</span>
								</span>
							</button>
						))}
					</div>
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
