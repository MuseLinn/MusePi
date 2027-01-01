import type { RpcClient } from "@musepi/client-core";
import { DotMatrixMark, Markdown, Segmented, t, useLocale } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { projectRuntimeVersions } from "@musepi/client-core/src/lib/daemon-version";
import {
	listSplashMascotOptions,
	readSplashMascot,
	type SplashMascotMode,
	splashMascotModeOf,
	type SplashMascotValue,
	writeSplashMascot,
} from "@musepi/client-core/src/lib/splash-mascot";
import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import { BrandMark } from "@musepi/client-ui-brand/BrandMark";
import { InterfaceLayoutPicker } from "@musepi/client-ui-composer/src/composer/InterfaceLayoutPicker";
import { SplashMascotView } from "@musepi/client-ui-layout/src/client/StartupSplash";
import { Button, GuiSelect, Reveal } from "@musepi/client-ui-primitives";
import { dispatchSettingsChanged, SchemaTabSection, Switch } from "@musepi/client-ui-settings-form";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	checkAppUpdates,
	downloadInstaller,
	downloadUpdate,
	getCloseToTray,
	getShellVersion,
	isElectron,
	openExternalUrl,
	openPathInFileManager,
	setCloseToTray,
	shellPlatform,
	type UpdateCheckResult,
} from "../../lib/electron";
import { fetchRepoStars, formatStarCount, ISSUES_URL, RELEASES_URL, REPO_URL } from "../../lib/repo-stars";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

import { detectChangelogSurface } from "@musepi/client-core/src/lib/changelog-highlights";
import { useComposerMarkdown, writeComposerMarkdown } from "@musepi/client-core/src/lib/composer-markdown-pref";
import { localizeUpdateNotes } from "@musepi/client-core/src/lib/update-notes";
import { UPDATE_ERROR_BODY_KEYS } from "@musepi/client-core/src/lib/update-ux";
import { readWelcomeGreeting, writeWelcomeGreeting } from "@musepi/client-core/src/lib/welcome-greeting";
import { Icon } from "@musepi/client-ui-primitives";
import { SlotComponentHost } from "../../lib/slot-host";

function SplashMascotCard(): ReactNode {
	const locale = useLocale();
	const [mascot, setMascot] = useState<SplashMascotValue>(() => readSplashMascot());
	const mode = splashMascotModeOf(mascot);
	const options = listSplashMascotOptions({
		orb: t("settings.splashMascotOrbName"),
		aora: t("settings.splashMascotAoraName"),
		customSuffix: t("settings.splashMascotCustomSuffix"),
	});
	const fallbackCustom = options[0]?.value ?? "pixel:musepi";
	const commit = (next: SplashMascotValue): void => {
		setMascot(writeSplashMascot(next));
	};
	const handleMode = (nextMode: SplashMascotMode): void => {
		if (nextMode === "brand") commit("brand");
		else if (nextMode === "companion") commit("companion");
		else commit(mode === "custom" ? mascot : fallbackCustom);
	};
	return (
		<>
			<div className="gui-settings-group-label">{t("settings.generalGroupSplash")}</div>
			<div className="gui-settings-group-card" data-setting-row="splash.mascot">
				<div className="gui-settings-row">
					<div className="gui-splash-mascot-row w-full">
						<div className="gui-splash-preview-orb" aria-hidden="true">
							<div className="gui-splash-preview-inner">
								<SplashMascotView mascot={mascot} size={52} />
							</div>
						</div>
						<div className="min-w-0 flex-1">
							<div className="gui-settings-row-label">{t("settings.splashMascotLabel")}</div>
							<div className="gui-settings-row-desc">{t("settings.splashMascotDesc")}</div>
							<div className="gui-splash-mascot-controls">
								<Segmented<SplashMascotMode>
									key={locale}
									value={mode}
									onChange={handleMode}
									ariaLabel={t("settings.splashMascotLabel")}
									options={[
										{ value: "brand", label: t("settings.splashMascotBrand") },
										{ value: "companion", label: t("settings.splashMascotCompanion") },
										{ value: "custom", label: t("settings.splashMascotCustom") },
									]}
								/>
							</div>
							<Reveal open={mode === "custom"}>
								<div className="gui-splash-mascot-select">
									<GuiSelect
										value={mode === "custom" ? mascot : fallbackCustom}
										onChange={commit}
										ariaLabel={t("settings.splashMascotSelect")}
										options={options.map(opt => ({ value: opt.value, label: opt.label }))}
									/>
								</div>
							</Reveal>
						</div>
					</div>
				</div>
			</div>
		</>
	);
}

export default function GeneralSettingsPage({ rpc }: SlotProps): ReactNode {
	const locale = useLocale();
	const [info, setInfo] = useState<{
		version?: string;
		musepiVersion?: string | null;
		engineVersion?: string;
		engine?: string;
		dataRoot?: string;
		configDir?: string;
		runtime?: string;
	} | null>(null);
	const [shellVersion, setShellVersion] = useState<string | null>(null);
	const [metaErr, setMetaErr] = useState<string | null>(null);
	const [pickedRoot, setPickedRoot] = useState<string | null>(null);
	const [rootBusy, setRootBusy] = useState(false);
	const [rootMsg, setRootMsg] = useState<{ ok: boolean; text: string } | null>(null);
	const [updateStatus, setUpdateStatus] = useState<string>(t("settings.aboutNotChecked"));
	/** Raw updater error, folded under the localized status as muted detail. */
	const [updateErrorDetail, setUpdateErrorDetail] = useState<string | null>(null);
	// Full check result kept for the richer row: notes snippet + explicit
	// 前往下载 button instead of the old surprise window.open popup.
	const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
	const [updateChecking, setUpdateChecking] = useState(false);
	const [lastCheckedAt, setLastCheckedAt] = useState<Date | null>(null);
	const [updateChannel, setUpdateChannelState] = useState<"stable" | "beta">("stable");
	const [repoStars, setRepoStars] = useState<number | null>(null);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", { keys: ["update.channel"] })
			.then(values => {
				if (alive) setUpdateChannelState(values?.["update.channel"] === "beta" ? "beta" : "stable");
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);
	useEffect(() => {
		let alive = true;
		void fetchRepoStars().then(count => {
			if (alive && count !== null) setRepoStars(count);
		});
		return () => {
			alive = false;
		};
	}, []);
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
				// 404 on latest.yml: the release simply has no update metadata
				// for this platform yet — say so instead of crying network.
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
	const composerMarkdown = useComposerMarkdown();
	const [dotMatrixOn, setDotMatrixOn] = useState(() => localStorage.getItem("musepi-gui-dotmatrix") !== "0");
	const [welcomeGreeting, setWelcomeGreeting] = useState(readWelcomeGreeting);
	const [autostartEnabled, setAutostartEnabled] = useState(false);
	const [autostartSupported, setAutostartSupported] = useState(false);
	const [autostartBusy, setAutostartBusy] = useState(false);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<{ enabled: boolean; supported: boolean }>("system.getAutostart", {})
			.then(r => {
				if (!alive) return;
				setAutostartEnabled(r.enabled);
				setAutostartSupported(r.supported);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);
	const toggleAutostart = (): void => {
		if (autostartBusy || !rpc) return;
		setAutostartBusy(true);
		const next = !autostartEnabled;
		void rpc
			.request<{ enabled: boolean }>("system.setAutostart", { enabled: next })
			.then(r => {
				setAutostartEnabled(r.enabled);
			})
			.catch(() => {
				setAutostartEnabled(false);
			})
			.finally(() => setAutostartBusy(false));
	};
	// Busy-state plain-Enter behavior: steer (TUI default) or
	// queue; Cmd/Ctrl+Enter uses the opposite.
	const [busyEnter, setBusyEnterState] = useState<"steer" | "queue">("steer");
	useEffect(() => {
		if (!rpc) return;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", { keys: ["busyEnter"] })
			.then(v => {
				const b = v?.busyEnter;
				if (b === "queue" || b === "steer") setBusyEnterState(b);
			})
			.catch(() => {});
	}, [rpc]);
	const setBusyEnter = (next: "steer" | "queue"): void => {
		setBusyEnterState(next);
		void rpc
			?.request("settings.set", { key: "busyEnter", value: next })
			.then(() => dispatchSettingsChanged("busyEnter"))
			.catch(() => {});
	};
	const [dotMatrixText, setDotMatrixText] = useState(
		() => localStorage.getItem("musepi-gui-dotmatrix-text") ?? "MusePi",
	);
	// Close behavior (Windows/Linux): true = close hides to tray; false =
	// close quits and stops the owned daemon. Owned by the main process
	// (<userData>/window-behavior.json) — the close gate cannot wait on the
	// daemon — and mirrored here so the toggle reflects the real value.
	const [closeToTray, setCloseToTrayState] = useState(false);
	useEffect(() => {
		let alive = true;
		void getCloseToTray().then(v => {
			if (alive) setCloseToTrayState(v);
		});
		return () => {
			alive = false;
		};
	}, []);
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
		const load = (): void => {
			void rpc
				.request<{
					version?: string;
					musepiVersion?: string | null;
					engineVersion?: string;
					engine?: string;
					dataRoot?: string;
					configDir?: string;
					runtime?: string;
				}>("system.meta")
				.then(res => {
					if (alive) {
						setInfo(res ?? null);
						setMetaErr(null);
					}
				})
				.catch(err => alive && setMetaErr(err instanceof Error ? err.message : String(err)));
		};
		load();
		// After a data-root migration the daemon restarts and the WS drops;
		// poll until the reconnect serves the new root.
		const timer = setInterval(() => {
			if (!document.hidden) load();
		}, 4000);
		const onVisible = (): void => {
			if (!document.hidden) load();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			alive = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [rpc]);
	const daemonUrl = (() => {
		try {
			return localStorage.getItem("musepi-gui-url") ?? "ws://127.0.0.1:8300";
		} catch {
			return "ws://127.0.0.1:8300";
		}
	})();
	const versions = projectRuntimeVersions({ appVersion: shellVersion, meta: info, update: updateResult });
	const currentSurface = useMemo(() => detectChangelogSurface(), []);
	const configDir = info?.configDir ?? info?.dataRoot ?? "";
	const changeUpdateChannel = (next: string): void => {
		if (!rpc) return;
		const channel = next === "beta" ? "beta" : "stable";
		if (channel === updateChannel) return;
		const previous = updateChannel;
		setUpdateChannelState(channel);
		setUpdateResult(null);
		setUpdateErrorDetail(null);
		setUpdateStatus(t("settings.aboutNotChecked"));
		void rpc
			.request("settings.set", { key: "update.channel", value: channel })
			.then(() => {
				dispatchSettingsChanged("update.channel");
			})
			.catch(error => {
				setUpdateChannelState(previous);
				pushActionToast({
					kind: "error",
					message: t("settings.updateChannelSaveFailed"),
					details: error instanceof Error ? error.message : String(error ?? ""),
				});
			});
	};
	const heroRef = useRef<HTMLDivElement | null>(null);
	usePointerLight(heroRef, { glowSize: 280, nearDistance: 180, restingOpacity: 0 });
	return (
		<>
			{/* Product Hero Card (#W456): liquid-glass pointer-lit identity hero
			 *  with BrandMark aura, version badge, and live GitHub Star pill. */}
			<div ref={heroRef} className="gui-settings-banner gui-edge-glow" data-settings-banner>
				<span className="gui-settings-banner-mark" data-settings-banner-mark aria-hidden="true">
					<BrandMark />
				</span>
				<span className="gui-settings-banner-copy">
					<span className="gui-settings-banner-name">{t("settings.aboutProductName")}</span>
					{versions.displayVersion ? (
						<span className="gui-settings-banner-version">
							{t("settings.aboutVersion", { version: versions.displayVersion })}
						</span>
					) : null}
				</span>
				<button
					type="button"
					className="gui-settings-banner-star"
					data-settings-repo-star
					title={t("settings.aboutStar")}
					aria-label={
						repoStars === null
							? t("settings.aboutStar")
							: t("settings.aboutStarAria", { count: String(repoStars) })
					}
					onClick={() => void openExternalUrl(REPO_URL)}
				>
					<span className="gui-settings-banner-star-main">
						<Icon name="star" className="gui-settings-banner-star-icon" aria-hidden="true" />
						<span>{t("settings.aboutStarAction")}</span>
					</span>
					{repoStars !== null ? (
						<span className="gui-settings-banner-star-count" data-repo-star-count>
							{formatStarCount(repoStars, locale)}
						</span>
					) : null}
				</button>
			</div>
			<p className="gui-settings-banner-ask">{t("settings.aboutStarAsk")}</p>
			<div className="gui-settings-group-label">
				{locale.toLowerCase().startsWith("zh") ? "界面布局" : "Interface Layout"}
			</div>
			<div className="mb-4">
				<InterfaceLayoutPicker />
			</div>
			{/* Schema-driven settings on the general tab (settings.schema
			 * ui.tab = "general", group Power). The lid-open levels are the
			 * daemon's power.sleepPrevention; the lid-closed switch is
			 * power.preventLidSleep, applied by the shell (lib/lid-sleep-sync). */}
			<SchemaTabSection rpc={rpc ?? null} tabs={["general"]} />
			<div className="gui-settings-group-label">{t("settings.generalGroupBehavior")}</div>
			<div className="gui-settings-group-card">
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.busyEnterBehavior")}</div>
						<div className="gui-settings-row-desc">{t("settings.busyEnterBehaviorDescription")}</div>
					</div>
					{/* A binary setting renders as the shared sliding Segmented (GuiSelect
					 * does this itself for two options); the `gui-input` class was what
					 * kept it a dropdown, which made this row look unlike every other
					 * two-choice setting in the app. */}
					<GuiSelect
						value={busyEnter}
						onChange={v => setBusyEnter(v === "queue" ? "queue" : "steer")}
						ariaLabel={t("settings.busyEnterBehavior")}
						options={[
							{ value: "queue", label: t("settings.busyEnterQueue") },
							{ value: "steer", label: t("settings.busyEnterSteer") },
						]}
					/>
				</div>
				{autostartSupported && (
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.launchLogin")}</div>
							<div className="gui-settings-row-desc">{t("settings.launchLoginDescription")}</div>
						</div>
						<Switch
							checked={autostartEnabled}
							onChange={() => toggleAutostart()}
							ariaLabel={t("settings.launchLogin")}
							disabled={autostartBusy}
						/>
					</div>
				)}
				{isElectron() && shellPlatform() !== "darwin" && (
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.closeToTray")}</div>
							<div className="gui-settings-row-desc">{t("settings.closeToTrayDescription")}</div>
						</div>
						<Switch
							checked={closeToTray}
							ariaLabel={t("settings.closeToTray")}
							onChange={next => {
								setCloseToTrayState(next);
								void setCloseToTray(next);
							}}
						/>
					</div>
				)}
				<div className="gui-settings-row">
					<div className="w-full">
						<div className="gui-settings-row-label">{t("settings.welcomeGreeting")}</div>
						<div className="gui-settings-row-desc">{t("settings.welcomeGreetingDescription")}</div>
						<input
							className="gui-input mt-2 w-full max-w-[320px]"
							value={welcomeGreeting}
							maxLength={80}
							placeholder={t("settings.welcomeGreetingPlaceholder")}
							aria-label={t("settings.welcomeGreeting")}
							onChange={event => {
								setWelcomeGreeting(event.target.value);
								writeWelcomeGreeting(event.target.value);
							}}
						/>
					</div>
				</div>
			</div>
			<div className="gui-settings-group-label">{t("settings.generalGroupInput")}</div>
			<div className="gui-settings-group-card">
				<div className="gui-settings-row" data-setting-row="composer.markdown">
					<div>
						<div className="gui-settings-row-label">{t("settings.renderMarkdownInComposer")}</div>
						<div className="gui-settings-row-desc">{t("settings.renderMarkdownInComposerDescription")}</div>
					</div>
					<Switch
						checked={composerMarkdown}
						ariaLabel={t("settings.renderMarkdownInComposer")}
						onChange={writeComposerMarkdown}
					/>
				</div>
			</div>
			<div className="gui-settings-group-label">{t("settings.generalGroupDotMatrix")}</div>
			<div className="gui-settings-group-card">
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.dotMatrixBackground")}</div>
						<div className="gui-settings-row-desc">{t("settings.dotMatrixBackgroundDescription")}</div>
					</div>
					<Switch
						checked={dotMatrixOn}
						ariaLabel={t("settings.dotMatrixBackground")}
						onChange={next => {
							setDotMatrixOn(next);
							localStorage.setItem("musepi-gui-dotmatrix", next ? "1" : "0");
							window.dispatchEvent(new CustomEvent("musepi-dotmatrix-changed"));
						}}
					/>
				</div>
				{dotMatrixOn && (
					<div className="gui-settings-row">
						<div className="w-full">
							<div className="gui-settings-row-label">{t("settings.dotMatrixText")}</div>
							<div className="gui-settings-row-desc">{t("settings.dotMatrixTextDescription")}</div>
							<input
								className="gui-input mt-2 w-full max-w-[320px]"
								value={dotMatrixText}
								maxLength={24}
								placeholder="MusePi"
								onChange={e => {
									const v = e.target.value;
									setDotMatrixText(v);
									localStorage.setItem("musepi-gui-dotmatrix-text", v);
									window.dispatchEvent(new CustomEvent("musepi-dotmatrix-changed"));
								}}
								aria-label={t("settings.dotMatrixText")}
							/>
							<div className="gui-dotmatrix-preview" aria-hidden="true">
								<DotMatrixMark text={dotMatrixText || "MusePi"} fontSize={96} />
							</div>
						</div>
					</div>
				)}
			</div>
			<SplashMascotCard />
			<div className="gui-settings-group-label">{t("settings.generalGroupDaemon")}</div>
			<div className="gui-settings-group-card">
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.daemon")}</div>
						<div className="text-[13px] text-[var(--color-text-muted)]">{daemonUrl}</div>
					</div>
				</div>
				<div className="gui-settings-row" data-setting-row="update.channel">
					<div>
						<div className="gui-settings-row-label">{t("settings.updateChannel")}</div>
						<div className="gui-settings-row-desc">{t("settings.updateChannelDesc")}</div>
					</div>
					<GuiSelect
						value={updateChannel}
						onChange={changeUpdateChannel}
						disabled={!rpc}
						ariaLabel={t("settings.updateChannel")}
						options={[
							{ value: "stable", label: t("settings.updateChannelStable") },
							{ value: "beta", label: t("settings.updateChannelBeta") },
						]}
					/>
				</div>
				{info && (
					<>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("tools.version")}</div>
								<div className="text-[13px] text-[var(--color-text-muted)]">
									MusePi {versions.displayVersion ?? "—"}
								</div>
							</div>
						</div>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.daemonVersion")}</div>
								<div className="text-[13px] text-[var(--color-text-muted)]">
									{versions.daemonVersion ?? "—"}
								</div>
								{versions.daemonRefreshNeeded && (
									<div className="gui-settings-row-desc text-[var(--color-warning)]">
										{t("settings.daemonRefreshNeeded")}
									</div>
								)}
							</div>
						</div>
						{info.engineVersion && (
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.engine")}</div>
									<div className="text-[13px] text-[var(--color-text-muted)]">
										{info.engine ?? `MusePi ${info.engineVersion}`}
									</div>
								</div>
							</div>
						)}
						<div className="gui-settings-row">
							<div className="w-full">
								<div className="gui-settings-row-label">{t("general.dataStoragePath")}</div>
								<div className="gui-settings-row-desc">{t("general.dataStoragePathDescription")}</div>
								<div className="mt-2 flex items-center gap-2">
									<div className="min-w-0 flex-1 truncate rounded-md border border-[var(--border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-[12.5px] text-[var(--color-text-muted)]">
										{pickedRoot ?? info?.dataRoot ?? info?.configDir ?? "—"}
									</div>
									{typeof window.electronAPI?.dataRootApply === "function" && (
										<>
											<Button
												size="sm"
												disabled={rootBusy}
												onClick={() => {
													void window.electronAPI
														?.openDirectory()
														.then(dir => {
															if (typeof dir === "string" && dir !== "") setPickedRoot(dir);
															setRootMsg(null);
														})
														.catch(err =>
															setRootMsg({
																ok: false,
																text: t("general.dataRootMigrateFailedWithError", {
																	error: err instanceof Error ? err.message : String(err),
																}),
															}),
														);
												}}
											>
												{t("general.selectFolder")}
											</Button>
											<Button
												variant="primary"
												size="sm"
												disabled={rootBusy || !pickedRoot}
												onClick={() => {
													if (!pickedRoot) return;
													setRootBusy(true);
													setRootMsg(null);
													void window.electronAPI
														?.dataRootApply(pickedRoot)
														.then(res => {
															if (res?.ok) {
																setPickedRoot(null);
																setRootMsg({ ok: true, text: t("general.dataRootMigrated") });
															} else {
																setRootMsg({
																	ok: false,
																	text: t("general.dataRootMigrateFailedWithError", {
																		error: res?.error ?? "unknown error",
																	}),
																});
															}
														})
														.catch(err =>
															setRootMsg({
																ok: false,
																text: t("general.dataRootMigrateFailedWithError", {
																	error: err instanceof Error ? err.message : String(err),
																}),
															}),
														)
														.finally(() => setRootBusy(false));
												}}
											>
												{t("general.save")}
											</Button>
										</>
									)}
									{configDir ? (
										<Button
											size="sm"
											onClick={() => {
												void openPathInFileManager(configDir).then(ok => {
													if (!ok) {
														pushActionToast({ kind: "error", message: t("settings.openFolderFailed") });
													}
												});
											}}
										>
											{t("settings.aboutOpenFolder")}
										</Button>
									) : null}
								</div>
								{rootMsg && (
									<div
										className={`mt-1.5 text-[12.5px] ${
											rootMsg.ok ? "text-[var(--color-success)]" : "text-[var(--color-warning)]"
										}`}
									>
										{rootMsg.text}
									</div>
								)}
							</div>
						</div>
						{info.runtime && (
							<div className="gui-settings-row">
								<div>
									<div className="gui-settings-row-label">{t("tools.runtime")}</div>
									<div className="truncate text-[13px] text-[var(--color-text-muted)]">{info.runtime}</div>
								</div>
							</div>
						)}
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
								{updateResult?.newer && (
									<div className="gui-update-result">
										{updateResult.notes ? (
											<div className="gui-update-result-notes">
												<Markdown
													text={localizeUpdateNotes(updateResult.notes, locale, {
														surface: currentSurface,
													})}
												/>
											</div>
										) : null}
										<div className="gui-update-result-actions">
											{/* In-app download: the UpdateToast revives on the
											 * preparing push, so progress shows there.
											 * On builds that cannot OTA (ad-hoc signed macOS)
											 * the primary action grabs the installer instead. */}
											<Button
												variant="primary"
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
											</Button>
											<Button
												leadingIcon="download"
												onClick={() =>
													void openExternalUrl(
														updateResult.url || "https://github.com/MuseLinn/MusePi/releases/latest",
													)
												}
											>
												{t("settings.goDownload")}
											</Button>
										</div>
									</div>
								)}
							</div>
							<Button leadingIcon="download" disabled={updateChecking} onClick={() => void runUpdateCheck()}>
								{updateChecking ? t("settings.checking") : t("settings.check")}
							</Button>
						</div>
					</>
				)}
			</div>
			{/* The retired 关于 tab's unique rows now close 通用 (#W456): release
			 *  notes, source repository and issue reporting. Version, update
			 *  check and config/data directory already exist above — kept once,
			 *  never duplicated. */}
			<div className="gui-settings-group-label">{t("settings.about")}</div>
			<div className="gui-settings-group-card" data-settings-about-group>
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.aboutReleaseNotes")}</div>
						<div className="gui-settings-row-desc">{t("settings.aboutReleaseNotesDesc")}</div>
					</div>
					<Button onClick={() => void openExternalUrl(RELEASES_URL)}>{t("settings.aboutOpenReleaseNotes")}</Button>
				</div>
				<div className="gui-settings-row">
					<div className="min-w-0">
						<div className="gui-settings-row-label">{t("settings.aboutRepo")}</div>
						<div className="truncate text-[13px] text-[var(--color-text-muted)]">{REPO_URL}</div>
					</div>
					<Button onClick={() => void openExternalUrl(REPO_URL)}>{t("settings.aboutOpen")}</Button>
				</div>
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.aboutReportIssue")}</div>
						<div className="gui-settings-row-desc">{t("settings.aboutReportIssueDesc")}</div>
					</div>
					<Button onClick={() => void openExternalUrl(ISSUES_URL)}>{t("settings.aboutOpen")}</Button>
				</div>
			</div>
			{metaErr && (
				<div className="gui-settings-row">
					<div className="text-[13px] text-[var(--color-warning)]">
						{t("tools.daemonMetaUnavailableWithReason")} {metaErr}
					</div>
				</div>
			)}
			{/* Declared child seat (dsh `children`): row-level preferences
			 * contributed to `settings.general.item` render at this page's tail,
			 * by this page — the settings shell no longer mounts them itself. */}
			<SlotComponentHost rpc={rpc ?? null} slot="settings.general.item" />
		</>
	);
}
