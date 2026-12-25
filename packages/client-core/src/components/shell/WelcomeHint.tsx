import { ChevronDown, FolderGit2, Monitor } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import "../../styles/mobile-split.css";

/** Time-of-day greeting for the mobile welcome hero. */
function greeting(hour: number): string {
	if (hour < 5) return t("settings.lateTakeCare");
	if (hour < 8) return t("settings.earlyMorning");
	if (hour < 12) return t("settings.goodMorning");
	if (hour < 14) return t("settings.goodNoon");
	if (hour < 18) return t("settings.goodAfternoon");
	if (hour < 22) return t("settings.goodEvening");
	return t("settings.lateTakeCare");
}

export interface WelcomeHintProps {
	/** Active computer/host display name shown in the host context pill. */
	hostLabel?: string | null;
	/** Opens the DevicesSheet when the host pill is tapped. */
	onOpenDevices?: () => void;
	/** Active project/workspace name shown in the secondary context pill. */
	projectLabel?: string | null;
	/** Optional action when tapping the project pill (e.g. open workspace files). */
	onOpenWorkspace?: () => void;
}

/**
 * Immersive centered welcome canvas for portrait phone drafts and wide-mobile
 * split-pane new-run drafts. Combines a subtle radial ambient glow behind the
 * crisp SVG MusePi π brand emblem (zero background rAF), a time-of-day greeting,
 * a concise subtitle, and optional host/project quick-context pills above the composer.
 */
export function WelcomeHint({
	hostLabel,
	onOpenDevices,
	projectLabel,
	onOpenWorkspace,
}: WelcomeHintProps = {}): ReactNode {
	const showHostPill = Boolean(onOpenDevices || hostLabel);
	const showProjectPill = Boolean(projectLabel);

	return (
		<div className="sh-welcome-hint sh-welcome-hint--hero">
			<div className="sh-welcome-glow" aria-hidden="true" />
			<div className="sh-welcome-center">
				<div className="sh-welcome-brand" aria-hidden="true">
					<svg
						className="sh-welcome-mark"
						viewBox="0 0 32 32"
						fill="none"
						xmlns="http://www.w3.org/2000/svg"
						aria-hidden="true"
					>
						<circle className="sh-welcome-mark-dot" cx="16" cy="5.2" r="1.35" />
						<circle className="sh-welcome-mark-dot" cx="9.2" cy="6.8" r="0.95" />
						<circle className="sh-welcome-mark-dot" cx="22.8" cy="6.2" r="0.95" />
						<path
							d="M6.4 11.6C9.5 9.3 13.8 9.2 18.8 9.6C21.8 9.85 24.1 9.5 25.8 8.5"
							stroke="currentColor"
							strokeWidth="2.35"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
						<path
							d="M12.5 10.3C12.2 15.6 11.3 19.9 9.5 23.4"
							stroke="currentColor"
							strokeWidth="2.35"
							strokeLinecap="round"
						/>
						<path
							d="M20.2 10.2C19.6 14.9 19.5 18.9 20.5 21.8C21 23.1 22.3 23.6 23.7 22.8"
							stroke="currentColor"
							strokeWidth="2.35"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
					</svg>
				</div>
				<h1 className="sh-welcome-greeting">{greeting(new Date().getHours())}</h1>
				<p className="sh-welcome-tip">{t("shell.welcomeSubtitle")}</p>
			</div>

			{(showHostPill || showProjectPill) && (
				<div className="sh-welcome-pills">
					{showHostPill && (
						<button
							type="button"
							className="sh-welcome-pill"
							data-welcome-host-pill=""
							onClick={onOpenDevices}
							aria-haspopup={onOpenDevices ? "dialog" : undefined}
						>
							<Monitor size={14} aria-hidden="true" />
							<span className="sh-welcome-pill-label">{hostLabel || t("shell.allDevices")}</span>
							{onOpenDevices && <ChevronDown size={13} className="sh-welcome-pill-chev" aria-hidden="true" />}
						</button>
					)}
					{showProjectPill &&
						(onOpenWorkspace ? (
							<button
								type="button"
								className="sh-welcome-pill"
								data-welcome-project-pill=""
								onClick={onOpenWorkspace}
							>
								<FolderGit2 size={14} aria-hidden="true" />
								<span className="sh-welcome-pill-label">{projectLabel}</span>
							</button>
						) : (
							<span className="sh-welcome-pill sh-welcome-pill--static" data-welcome-project-pill="">
								<FolderGit2 size={14} aria-hidden="true" />
								<span className="sh-welcome-pill-label">{projectLabel}</span>
							</span>
						))}
				</div>
			)}
		</div>
	);
}
