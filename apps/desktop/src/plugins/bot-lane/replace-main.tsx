/**
 * Replacing the main bot is one decision, so it lives in a dialog rather than
 * as a fan of same-shaped menu items (DS Bot parity: one entry opens the
 * picker, the candidate list carries faces + names). The lane's menu keeps a
 * single "替换主 bot" item; this lists every other bot and hands the role over
 * on pick. The current main steps down; pins are untouched — the same single
 * `setMainBot` write the old flat items made.
 */
import { t } from "@musepi/client-core";
import { faceForRoomMember } from "@musepi/client-ui-agents/src/client/RoomFaceStack";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { DialogFrame } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";

export interface ReplaceMainCandidate {
	id: string;
	name: string;
	title?: string;
	avatar?: string;
	color?: string;
	photoSrc?: string;
}

export function ReplaceMainDialog({
	open,
	candidates,
	busy,
	onClose,
	onPick,
}: {
	open: boolean;
	/** Every other bot, in the lane's own order. */
	candidates: readonly ReplaceMainCandidate[];
	busy: boolean;
	onClose(): void;
	onPick(candidate: ReplaceMainCandidate): void;
}): ReactNode {
	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={t("agents.botsReplaceMain")}
			className="gui-dialog--replace-main"
		>
			<div className="gui-replace-main">
				<div className="gui-replace-main-head">
					<span className="gui-replace-main-title">{t("agents.botsReplaceMain")}</span>
					<span className="gui-replace-main-hint">{t("agents.botsReplaceMainHint")}</span>
				</div>
				<div className="gui-replace-main-list" role="listbox" aria-label={t("agents.botsReplaceMain")}>
					{candidates.map(candidate => {
						const face = faceForRoomMember({
							id: candidate.id,
							name: candidate.name,
							avatar: candidate.avatar,
							color: candidate.color,
						});
						return (
							<button
								key={candidate.id}
								type="button"
								role="option"
								aria-selected={false}
								className="gui-replace-main-option"
								data-replace-candidate={candidate.id}
								disabled={busy}
								onClick={() => onPick(candidate)}
							>
								<span className="gui-replace-main-face" aria-hidden="true">
									<AgentAvatar
										state="listening"
										size={28}
										preset={face.preset}
										seed={face.seed}
										style={face.style}
										tint={face.tint}
										ink={face.faceColor}
										material={face.material}
										photoSrc={candidate.photoSrc}
									/>
								</span>
								<span className="gui-replace-main-copy">
									<span className="gui-replace-main-name">{candidate.name}</span>
									{candidate.title?.trim() ? (
										<span className="gui-replace-main-sub">{candidate.title.trim()}</span>
									) : null}
								</span>
								<span className="gui-replace-main-go" aria-hidden="true">
									<svg viewBox="0 0 24 24" className="h-3.5 w-3.5">
										<path
											d="M9 6l6 6-6 6"
											fill="none"
											stroke="currentColor"
											strokeWidth="1.8"
											strokeLinecap="round"
											strokeLinejoin="round"
										/>
									</svg>
								</span>
							</button>
						);
					})}
				</div>
				<div className="gui-replace-main-actions">
					<button type="button" className="gui-btn" onClick={onClose} disabled={busy}>
						{t("settings.cancel")}
					</button>
				</div>
			</div>
		</DialogFrame>
	);
}
