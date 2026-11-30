/**
 * A room's settings — the fields the lane's menu can reach.
 *
 * The lane lists rooms by name and preview, so everything a room also holds has
 * no place in a 260px column: the shared notice every member reads before
 * speaking, and the rule that decides who answers. Without this dialog those
 * were creatable only at creation time and unchangeable afterwards.
 *
 * Writes follow the same whole-identity rule as a bot's: read `group.get`,
 * spread it, change one field. `group.upsert` REPLACES the record, so a partial
 * write would drop the member list.
 */
import { t } from "@musepi/client-core";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { DialogFrame } from "../../components/DialogFrame";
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

/** Which rule is selected, keyed by its kind — `member` and `auto` carry a bot. */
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
			// `member` needs an address; the first member is the default answer.
			return { kind: "member", botId: fallback ?? "" };
	}
}

export function RoomSettingsDialog({
	rpc,
	room,
	open,
	onClose,
	onSaved,
}: {
	rpc: Rpc | null;
	room: RoomSettingsValue | null;
	open: boolean;
	onClose(): void;
	onSaved?(next: RoomSettingsValue): void;
}): ReactNode {
	const [name, setName] = useState(room?.name ?? "");
	const [bulletin, setBulletin] = useState(room?.bulletin ?? "");
	const [responder, setResponder] = useState<Responder>(room?.responder ?? { kind: "member", botId: "" });
	const [busy, setBusy] = useState(false);

	// Re-seed on the room, not on `open`: a dialog that keeps the previous room's
	// values while animating in writes them to the wrong room on save.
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
			// Read first, then write the whole identity: the room's members are
			// not on this form, and an upsert would otherwise clear them.
			const current = await rpc.request<RoomSettingsValue | null>("group.get", { id: room.id });
			if (current === null) throw new Error(`group.get returned no room for "${room.id}"`);
			const next: RoomSettingsValue = {
				...current,
				name: trimmed,
				bulletin,
				responder,
			};
			await rpc.request("group.upsert", next);
			onSaved?.(next);
			onClose();
		} catch (error) {
			pushActionToast({ kind: "error", message: t("agents.botsSaveFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	}, [rpc, room, busy, name, bulletin, responder, onSaved, onClose]);

	const kinds: Array<{ kind: ResponderKind; label: string; hint: string }> = [
		{ kind: "member", label: t("agents.groupsRuleMember"), hint: t("agents.groupsRuleMemberHint") },
		{ kind: "everyone", label: t("agents.groupsRuleEveryone"), hint: t("agents.groupsRuleEveryoneHint") },
		{ kind: "mentions", label: t("agents.groupsRuleMentions"), hint: t("agents.groupsRuleMentionsHint") },
		{ kind: "auto", label: t("agents.groupsRuleAuto"), hint: t("agents.groupsRuleAutoHint") },
	];

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={t("agents.groupsSettings")}
			className="gui-dialog--bot-settings"
		>
			<div className="gui-bot-settings">
				<div className="gui-bot-settings-hero">
					<span className="gui-bot-settings-who">
						<span className="gui-bot-settings-name">{name || room?.name || t("agents.groupsSettings")}</span>
						<span className="gui-bot-settings-sub">
							{t("agents.groupsMemberCount", { count: String(members.length) })}
						</span>
					</span>
				</div>

				<label className="gui-bot-settings-row">
					<span className="gui-bot-settings-label">{t("agents.groupsFieldName")}</span>
					<input
						className="gui-bot-settings-input"
						value={name}
						onChange={event => setName(event.target.value)}
						maxLength={60}
					/>
				</label>

				<label className="gui-bot-settings-row">
					<span className="gui-bot-settings-label">{t("agents.groupsFieldBulletin")}</span>
					<textarea
						className="gui-bot-settings-textarea"
						value={bulletin}
						onChange={event => setBulletin(event.target.value)}
						rows={4}
						maxLength={4000}
						placeholder={t("agents.groupsFieldBulletinHint")}
					/>
					{/* Every member reads it before speaking: the room's one shared
					 *  instruction, not a per-member persona. */}
					<span className="gui-bot-settings-hint">{t("agents.groupsFieldBulletinNote")}</span>
				</label>

				<div className="gui-bot-settings-row">
					<span className="gui-bot-settings-label">{t("agents.groupsFieldWho")}</span>
					<div className="gui-bot-settings-tabs" role="radiogroup" aria-label={t("agents.groupsFieldWho")}>
						{kinds.map(entry => (
							<button
								key={entry.kind}
								type="button"
								role="radio"
								aria-checked={responder.kind === entry.kind}
								className={`gui-bot-settings-tab${responder.kind === entry.kind ? " gui-bot-settings-tab--active" : ""}`}
								data-rule={entry.kind}
								title={entry.hint}
								onClick={() => setResponder(responderFor(entry.kind, members, responder))}
							>
								{entry.label}
							</button>
						))}
					</div>
					{/* Which bot, for the two rules that name one. A picker rather than
					 *  free text: the daemon refuses an id outside the room, and typing
					 *  one is a way to get that refusal. */}
					{responder.kind === "member" || responder.kind === "auto" ? (
						<select
							className="gui-bot-settings-input"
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
					) : null}
					<span className="gui-bot-settings-hint">
						{kinds.find(entry => entry.kind === responder.kind)?.hint ?? ""}
					</span>
				</div>

				<div className="gui-bot-settings-actions">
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
			</div>
		</DialogFrame>
	);
}
