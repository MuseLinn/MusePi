/**
 * Settings → 关于: the functional About page (dsbot parity).
 *
 * Product name and versions, the updater's status row, release notes, the
 * source repository, issue reporting and the config directory — every row
 * reuses an existing surface instead of a second source: versions come from
 * `system.meta` + the shell version (the same projection the general page
 * renders), update state from the same electron-updater helpers, and the
 * config path from the daemon meta the general page already reads. The
 * general page keeps its engine/runtime rows; this page is the product
 * home, so the two version rows agree by construction (one projection).
 */
import type { RpcClient } from "@musepi/client-core";
import { Markdown, t, useLocale } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { projectRuntimeVersions } from "@musepi/client-core/src/lib/daemon-version";
import {
	checkAppUpdates,
	downloadInstaller,
	downloadUpdate,
	getShellVersion,
	openExternalUrl,
	openPathInFileManager,
	type UpdateCheckResult,
} from "@musepi/client-core/src/lib/electron";
import { localizeUpdateNotes } from "@musepi/client-core/src/lib/update-notes";
import { UPDATE_ERROR_BODY_KEYS } from "@musepi/client-core/src/lib/update-ux";
import { Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useState } from "react";

const REPO_URL = "https://github.com/MuseLinn/MusePi";
const RELEASES_URL = `${REPO_URL}/releases/latest`;
const ISSUES_URL = `${REPO_URL}/issues`;

interface SlotProps {
	rpc?: RpcClient | null;
}

interface DaemonMeta {
	version?: string;
	musepiVersion?: string | null;
	engineVersion?: string;
	engine?: string;
	configDir?: string;
}

export default function AboutSettingsPage({ rpc }: SlotProps): ReactNode {
	const locale = useLocale();
	const [info, setInfo] = useState<DaemonMeta | null>(null);
	const [metaErr, setMetaErr] = useState<string | null>(null);
	const [shellVersion, setShellVersion] = useState<string | null>(null);
	const [updateStatus, setUpdateStatus] = useState<string>(t("settings.aboutNotChecked"));
	const [updateErrorDetail, setUpdateErrorDetail] = useState<string | null>(null);
	const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
	const [updateChecking, setUpdateChecking] = useState(false);
	const [lastCheckedAt, setLastCheckedAt] = useState<Date | null>(null);

	useEffect(() => {
		let alive = true;
		void getShellVersion().then(version => {
			if (alive) setShellVersion(version);
		});
		return () => {
			alive = false;
		};
	}, []);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<DaemonMeta>("system.meta", {})
			.then(res => {
				if (alive) {
					setInfo(res ?? null);
					setMetaErr(null);
				}
			})
			.catch(err => alive && setMetaErr(err instanceof Error ? err.message : String(err)));
		return () => {
			alive = false;
		};
	}, [rpc]);

	const runUpdateCheck = async (): Promise<void> => {
		setUpdateChecking(true);
		try {
			const r = await checkAppUpdates();
			setLastCheckedAt(new Date());
			if (!r) {
				setUpdateStatus(t("settings.updatesOnlyDesktopApp"));
				setUpdateErrorDetail(null);
				return;
			}
			if (!r.enabled) {
				setUpdateStatus(t("settings.noUpdateSourceConfigured"));
				setUpdateErrorDetail(null);
			} else if (r.missingFeed) {
				setUpdateStatus(t("settings.updateFeedMissing"));
				setUpdateErrorDetail(null);
			} else if (r.error) {
				setUpdateStatus(
					r.errorKind && UPDATE_ERROR_BODY_KEYS[r.errorKind]
						? t(UPDATE_ERROR_BODY_KEYS[r.errorKind])
						: t("update.updateErrorCheck"),
				);
				setUpdateErrorDetail(r.error);
			} else if (r.newer) {
				setUpdateStatus(`${t("settings.newVersion")}: v${r.latest}`);
				setUpdateErrorDetail(null);
			} else {
				setUpdateStatus(`${t("settings.upDate")} (v${r.current ?? "?"})`);
				setUpdateErrorDetail(null);
			}
			setUpdateResult(r);
		} finally {
			setUpdateChecking(false);
		}
	};

	const versions = projectRuntimeVersions({ appVersion: shellVersion, meta: info, update: updateResult });
	const configDir = info?.configDir ?? "";

	return (
		<>
			<h2 className="gui-settings-page-title">{t("settings.about")}</h2>
			<p className="gui-settings-page-desc">{t("settings.aboutDesc")}</p>

			<div className="gui-settings-group-card">
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.aboutProduct")}</div>
						<div className="text-[13px] text-[var(--color-text-muted)]">
							{t("settings.aboutProductName")} {versions.displayVersion ?? "—"}
							{info?.engineVersion
								? ` · ${info.engine ?? `${t("settings.aboutProductName")} ${info.engineVersion}`}`
								: ""}
						</div>
						{versions.daemonRefreshNeeded ? (
							<div className="gui-settings-row-desc text-[var(--color-warning)]">
								{t("settings.daemonRefreshNeeded")}
							</div>
						) : null}
					</div>
				</div>

				<div className="gui-settings-row">
					<div className="w-full">
						<div className="gui-settings-row-label">{t("settings.checkUpdates")}</div>
						<div className="gui-settings-row-desc">{updateStatus}</div>
						{lastCheckedAt ? (
							<div className="gui-settings-row-desc">
								{t("settings.aboutLastChecked", {
									time: lastCheckedAt.toLocaleTimeString(locale === "en-US" ? "en-US" : "zh-CN"),
								})}
							</div>
						) : null}
						{updateErrorDetail && (
							<div className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-all text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
								{updateErrorDetail}
							</div>
						)}
						{updateResult?.newer ? (
							<div className="gui-update-result">
								{updateResult.notes ? (
									<div className="gui-update-result-notes">
										<Markdown text={localizeUpdateNotes(updateResult.notes, locale)} />
									</div>
								) : null}
								<div className="gui-update-result-actions">
									<button
										type="button"
										className="gui-btn gui-btn-primary"
										onClick={() =>
											void (updateResult.otaCapable === false && updateResult.url
												? downloadInstaller(updateResult.url)
												: downloadUpdate())
										}
									>
										{t(
											updateResult.otaCapable === false && updateResult.url
												? "settings.downloadInstaller"
												: "settings.downloadUpdate",
										)}
									</button>
									<button
										type="button"
										className="gui-btn"
										onClick={() => void openExternalUrl(updateResult.url || RELEASES_URL)}
									>
										<Icon name="download" className="h-3.5 w-3.5" />
										<span>{t("settings.goDownload")}</span>
									</button>
								</div>
							</div>
						) : null}
					</div>
					<button
						type="button"
						className="gui-btn"
						disabled={updateChecking}
						onClick={() => void runUpdateCheck()}
					>
						<Icon name="download" className="h-3.5 w-3.5" />
						<span>{updateChecking ? t("settings.checking") : t("settings.check")}</span>
					</button>
				</div>

				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.aboutReleaseNotes")}</div>
						<div className="gui-settings-row-desc">{t("settings.aboutReleaseNotesDesc")}</div>
					</div>
					<button type="button" className="gui-btn" onClick={() => void openExternalUrl(RELEASES_URL)}>
						{t("settings.aboutOpenReleaseNotes")}
					</button>
				</div>

				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.aboutRepo")}</div>
						<div className="truncate text-[13px] text-[var(--color-text-muted)]">{REPO_URL}</div>
					</div>
					<button type="button" className="gui-btn" onClick={() => void openExternalUrl(REPO_URL)}>
						{t("settings.aboutOpen")}
					</button>
				</div>

				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.aboutReportIssue")}</div>
						<div className="gui-settings-row-desc">{t("settings.aboutReportIssueDesc")}</div>
					</div>
					<button type="button" className="gui-btn" onClick={() => void openExternalUrl(ISSUES_URL)}>
						{t("settings.aboutOpen")}
					</button>
				</div>

				<div className="gui-settings-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">{t("settings.aboutConfigDir")}</div>
						<div className="truncate text-[13px] text-[var(--color-text-muted)]">
							{configDir || t("settings.aboutConfigDirUnavailable")}
						</div>
						{metaErr ? <div className="gui-settings-row-desc text-[var(--color-warning)]">{metaErr}</div> : null}
					</div>
					<button
						type="button"
						className="gui-btn"
						disabled={!configDir}
						onClick={() => {
							if (!configDir) return;
							void openPathInFileManager(configDir).then(ok => {
								if (!ok) pushActionToast({ kind: "error", message: t("settings.openFolderFailed") });
							});
						}}
					>
						{t("settings.aboutOpenFolder")}
					</button>
				</div>
			</div>
		</>
	);
}
