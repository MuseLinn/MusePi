import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { t } from "../../i18n/index.js";
import type { ConnectionPhase } from "../../lib/client";

export interface BannersProps {
	phase: ConnectionPhase;
	endedReason: string | null;
	onRejoin(): void;
	onNewLink(): void;
	/** Optional explicit pair-again handler when the device was revoked (falls back to `onNewLink`). */
	onPairAgain?(): void;
	/**
	 * Whether the ended state may take over the screen.
	 *
	 * The card is an `alertdialog` with no dismiss: correct over a transcript
	 * that just died, wrong over the settings tab, where it covered controls
	 * the user was using and offered two answers to a question they had not
	 * asked. Mobile passes `false` off the chat destination and gets a status
	 * line instead.
	 */
	blocking?: boolean;
}

/**
 * How long a reconnect stays quiet before the banner speaks up. A radio
 * handoff or a lid-close blip recovers inside this window and the user never
 * sees a flicker — the same grace OpenCode Mobile gives its event stream
 * (`showsRecovery`). The dialled endpoint is deliberately NOT shown: no
 * reference client names it in-line (OpenCode, OpenMausBot, ds-bot and
 * dsh-mobile all keep the reconnect copy generic); which route carried the
 * connection is a saved-hosts fact, shown in the host list.
 */
export const RECOVERY_GRACE_MS = 2000;

export function isRevokedReason(reason: string | null): boolean {
	if (!reason) return false;
	const lower = reason.toLowerCase();
	return lower === "revoked" || lower.includes("device revoked") || lower.includes("device_revoked");
}

export function Banners({
	phase,
	endedReason,
	onRejoin,
	onNewLink,
	onPairAgain,
	blocking = true,
}: BannersProps): ReactNode {
	const [recoveryVisible, setRecoveryVisible] = useState(false);
	useEffect(() => {
		if (phase !== "reconnecting") {
			setRecoveryVisible(false);
			return;
		}
		const timer = setTimeout(() => setRecoveryVisible(true), RECOVERY_GRACE_MS);
		return () => clearTimeout(timer);
	}, [phase]);

	if (phase === "connecting" || phase === "waiting") {
		return (
			<div className="sh-banner" data-banner-state={phase} role="status">
				<span className="sh-banner-dot" />
				{t(phase === "connecting" ? "shell.connectingRelay" : "shell.joiningSession")}
			</div>
		);
	}
	if (phase === "reconnecting") {
		if (!recoveryVisible) return null;
		return (
			<div className="sh-banner" data-banner-state="reconnecting" role="status">
				<span className="sh-banner-dot" />
				{t("shell.reconnecting")}
			</div>
		);
	}
	if (phase === "ended") {
		const revoked = isRevokedReason(endedReason);
		const failed = !revoked && endedReason !== null && endedReason !== "closed";
		const heading = revoked
			? t("tools.bannerDeviceRevoked")
			: failed
				? t("tools.bannerConnectionFailed")
				: t("shell.sessionEnded");
		const detail = revoked ? t("tools.connectDiagRevoked") : endedReason;
		const primaryLabel = revoked
			? t("tools.bannerPairAgain")
			: failed
				? t("tools.bannerTryAgain")
				: t("settings.rejoin");
		const primaryAction = revoked ? (onPairAgain ?? onNewLink) : onRejoin;
		const bannerState = revoked ? "revoked" : failed ? "failed" : "ended";

		if (!blocking) {
			return (
				<div
					className={`sh-banner sh-banner--ended sh-banner--${bannerState}`}
					data-banner-state={bannerState}
					role="status"
				>
					<span className="sh-banner-dot" />
					<span className="sh-banner-text">
						{heading}
						{detail ? ` — ${detail}` : ""}
					</span>
					<button type="button" className="sh-banner-action" onClick={primaryAction}>
						{primaryLabel}
					</button>
				</div>
			);
		}
		return (
			<div className="sh-ended" data-banner-state={bannerState} role="alertdialog" aria-label={heading}>
				<div className="sh-ended-card">
					<div className="sh-ended-title">{heading}</div>
					{detail && <div className="sh-ended-reason">{detail}</div>}
					<div className="sh-ended-actions">
						<button type="button" className="sh-btn sh-btn-primary" onClick={primaryAction}>
							{primaryLabel}
						</button>
						{!revoked && (
							<button type="button" className="sh-btn" onClick={onNewLink}>
								{t("shell.newLink")}
							</button>
						)}
					</div>
				</div>
			</div>
		);
	}
	return null;
}
