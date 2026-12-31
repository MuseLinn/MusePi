/**
 * InstanceButton — daemon 实例入口（本地/远程切换、版本、延迟、
 * 浏览器桥诊断）。独立组件：状态全自管（meta 轮询、hosts 可达性探测、
 * browserHost 外部 store），宿主只需喂连接事实与 host 回调。
 *
 * 座位：桌面壳挂在顶栏左侧（汉堡之后、会话标签之前——顶栏减法曾把它
 * 迁到侧栏底栏，后来又收进左栏账户菜单的内嵌区，最终落回顶栏，因为
 * 「我连在哪台机器上」是每根会话都先要回答的问题，不该埋进头像菜单）。
 * 侧栏 footer 只在没有顶栏的宿主里渲染同一颗胶囊（`SessionSidebar.showFooter`），
 * 一个壳里只出现一个座位。添加实例归 `InstanceManagerDialog`，本组件不
 * 持有加实例的回调。
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { resolveSwitchActiveHost } from "@musepi/client-core/src/lib/connection/environment-switch";
import { LOCAL_TARGET_ID, stripToken } from "@musepi/client-core/src/lib/connection/targets";
import { projectRuntimeVersions } from "@musepi/client-core/src/lib/daemon-version";
import { checkAppUpdates, getShellVersion, isElectron, restartDaemon } from "@musepi/client-core/src/lib/electron";
import { getHostState, subscribeHost } from "@musepi/client-core/src/lib/managed-browser-host";
import { buildWsUrl, type RemoteHost } from "@musepi/client-core/src/lib/remote-hosts";
import { Icon } from "@musepi/client-ui-primitives";
import { Disclosure, MenuPopup } from "@musepi/client-ui-primitives/client";
import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/** One bounded WebSocket handshake against a saved host; true only when the
 *  upgrade completes (daemon there + token accepted when the row has one). */
function probeHostReachable(url: string): Promise<boolean> {
	return new Promise(resolve => {
		let settled = false;
		const done = (ok: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				ws.close();
			} catch {
				// already closed
			}
			resolve(ok);
		};
		const ws = new WebSocket(url);
		const timer = setTimeout(() => done(false), 2500);
		ws.onopen = () => done(true);
		ws.onerror = () => done(false);
	});
}

export function InstanceButton({
	rpc,
	connected,
	connecting = false,
	daemonUrl,
	hosts,
	activeTargetId,
	switchingTargetId,
	summaryLabel,
	onSwitchHost,
	onRemoveHost,
	onReconnect,
	onRestartDaemon,
	onOpenManager,
	onOpenRemoteAccess,
	onOpenDisclaimer,
	onOpenSettings,
	/** Rail geometry (36px row, label hidden by the rail's narrow CSS): kept
	 *  for hosts that seat the control in the destination column. The desktop
	 *  shell uses the header pill. */
	compact = false,
}: {
	rpc: RpcClient | null;
	connected: boolean;
	/** True while the active instance (local or remote target) is handshaking/probing. */
	connecting?: boolean;
	daemonUrl: string;
	hosts: RemoteHost[];
	activeTargetId?: string | null;
	switchingTargetId?: string | null;
	/** Optional pill label override (e.g. multi-host overview "2/2 online" in empty state). */
	summaryLabel?: string | null;
	onSwitchHost(host: RemoteHost | null): void;
	onRemoveHost(id: string): void;
	onReconnect(): void;
	/** Optional override for restarting the currently active daemon. */
	onRestartDaemon?(): void;
	onOpenManager(): void;
	onOpenRemoteAccess?(): void;
	onOpenDisclaimer(): void;
	/** The 设置 row (KiroCrew's dropdown carries one): opens app settings.
	 *  Optional so hosts without a settings surface simply omit the row. */
	onOpenSettings?(): void;
	compact?: boolean;
}): ReactNode {
	const btnRef = useRef<HTMLButtonElement | null>(null);
	const [open, setOpen] = useState(false);
	const browserHost = useSyncExternalStore(subscribeHost, getHostState, getHostState);

	// Shell and daemon facts remain separate; only the shell drives app updates.
	const [displayVersion, setDisplayVersion] = useState<string | null>(null);
	const [latestVersion, setLatestVersion] = useState<string | null>(null);
	const [appUpdateAvailable, setAppUpdateAvailable] = useState(false);
	const [daemonLatency, setDaemonLatency] = useState<number | null>(null);
	const [metaLoading, setMetaLoading] = useState(false);
	const metaSeqRef = useRef(0);
	const refreshMeta = useCallback((): void => {
		const seq = ++metaSeqRef.current;
		if (!rpc) {
			setMetaLoading(false);
			setDaemonLatency(null);
			return;
		}
		setMetaLoading(true);
		const t0 = performance.now();
		const boundedMeta = Promise.race([
			rpc.request<{ version?: string; musepiVersion?: string | null }>("system.meta"),
			new Promise<never>((_, reject) => {
				setTimeout(() => reject(new Error("system.meta timed out")), 5000);
			}),
		]);
		void Promise.all([boundedMeta, getShellVersion(), checkAppUpdates().catch(() => null)])
			.then(([meta, appVersion, update]) => {
				if (metaSeqRef.current !== seq) return;
				const projected = projectRuntimeVersions({ appVersion, meta, update });
				setDisplayVersion(projected.displayVersion);
				setLatestVersion(projected.latestVersion);
				setAppUpdateAvailable(projected.appUpdateAvailable);
				setDaemonLatency(Math.max(0, Math.round(performance.now() - t0)));
			})
			.catch(() => {
				if (metaSeqRef.current !== seq) return;
				setDaemonLatency(null);
			})
			.finally(() => {
				if (metaSeqRef.current === seq) setMetaLoading(false);
			});
	}, [rpc]);
	useEffect(() => {
		if (open) refreshMeta();
	}, [open, refreshMeta]);

	// Match the active host by `activeTargetId` first so legacy WSL/SSH rows
	// sharing `ws://127.0.0.1:8300` with the local daemon never hijack the pill
	// or trap "This computer" clicks.
	const activeHost = resolveSwitchActiveHost(hosts, activeTargetId, daemonUrl);
	const currentLabel = summaryLabel?.trim() || activeHost?.label || t("general.local");

	// Reachability dots for saved remote hosts (probe on open). The probe is
	// a real WebSocket handshake against the stored endpoint (token included
	// when the row carries one) with a short timeout — an HTTP fetch cannot
	// tell a MusePi daemon from any other server that answers, and the old
	// no-cors probe lit green for a 426 from the daemon's own upgrade socket.
	const [hostReach, setHostReach] = useState<Record<string, boolean>>({});
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		for (const h of hosts) {
			if (h.id === activeHost?.id) continue;
			void probeHostReachable(buildWsUrl(h)).then(reachable => {
				if (!cancelled) setHostReach(prev => ({ ...prev, [h.id]: reachable }));
			});
		}
		return () => {
			cancelled = true;
		};
	}, [open, hosts, activeHost?.id]);

	const instanceMenuBody = (
		<>
			{/* First screen: where am I, am I connected, switch / add a machine.
			 * The local row keeps the identity and connection state; endpoint,
			 * latency, version and the browser bridge are diagnostics that stay
			 * behind the disclosure below instead of competing with the switch
			 * list. */}
			<div className="gui-instance-section-label">{t("settings.thisComputer")}</div>
			<div className="gui-instance-local" data-instance-local="">
				{activeHost ? (
					<button
						type="button"
						data-instance-switch-local=""
						disabled={switchingTargetId === LOCAL_TARGET_ID}
						className="gui-instance-host-main"
						onClick={() => {
							setOpen(false);
							onSwitchHost(null);
						}}
					>
						<span className="gui-instance-local-icon">
							<Icon
								name={switchingTargetId === LOCAL_TARGET_ID ? "loader-4" : "computer"}
								className={`h-3.5 w-3.5${switchingTargetId === LOCAL_TARGET_ID ? " animate-spin" : ""}`}
							/>
						</span>
						<span className="gui-instance-local-main">
							<span className="gui-instance-local-name">
								<span className="gui-instance-local-label">{t("settings.localDaemon")}</span>
							</span>
							<span className="gui-instance-local-status">{t("settings.runOnThisComputer")}</span>
						</span>
					</button>
				) : (
					<>
						<span className="gui-instance-local-icon">
							<Icon name="stack" className="h-3.5 w-3.5" />
						</span>
						<div className="gui-instance-local-main">
							<div className="gui-instance-local-name">
								<span className="gui-instance-local-label">{t("settings.localDaemon")}</span>
								{connected && (
									<span className="gui-instance-current-badge">{t("settings.currentInstanceBadge")}</span>
								)}
							</div>
							<div className="gui-instance-local-status">
								{connected ? t("transcript.connected") : t("settings.disconnected")}
							</div>
						</div>
					</>
				)}
				{/* Only bind the local-row refresh spinner when Local IS the active
				 *  instance; when inspecting a remote/WSL target, spinning on the
				 *  local row falsely makes the local daemon look stuck/disconnected. */}
				{!activeHost && (
					<button
						type="button"
						className="gui-instance-refresh"
						aria-label={t("settings.refresh")}
						title={t("settings.refresh")}
						onClick={refreshMeta}
					>
						<Icon
							name={metaLoading ? "loader-4" : "refresh"}
							className={`h-3.5 w-3.5${metaLoading ? " animate-spin" : ""}`}
						/>
					</button>
				)}
			</div>
			<Disclosure
				className="gui-instance-diag"
				summaryClassName="gui-instance-diag-summary"
				summary={
					<>
						<Icon name="arrow-right-s" className="gui-instance-diag-chevron h-3 w-3" />
						<span>{t("settings.instanceDetails")}</span>
					</>
				}
			>
				<div className="gui-instance-diag-body" data-instance-diagnostics="">
					<div className="gui-instance-diag-row">
						<span className="gui-instance-diag-label">{t("settings.instanceUrlLabel")}</span>
						<span className="gui-instance-diag-value font-mono" title={stripToken(daemonUrl)}>
							{stripToken(daemonUrl) || "—"}
						</span>
					</div>
					<div className="gui-instance-diag-row">
						<span className="gui-instance-diag-label">{t("settings.instanceLatency")}</span>
						<span className="gui-instance-diag-value">
							{connected && daemonLatency !== null ? `${daemonLatency} ms` : "—"}
						</span>
					</div>
					<div className="gui-instance-diag-row">
						<span className="gui-instance-diag-label">{t("settings.instanceVersion")}</span>
						<span className="gui-instance-diag-value">
							{displayVersion ?? "—"}
							{appUpdateAvailable && latestVersion && (
								<span
									className="gui-update-badge"
									title={t("general.updateAvailable", {
										version: `v${latestVersion}`,
									})}
								>
									{t("general.updateAvailable", { version: `v${latestVersion}` })}
								</span>
							)}
						</span>
					</div>
					{/* Managed-browser bridge diagnostics: port + tab count + last error. */}
					<div className="gui-instance-diag-bridge">
						<span className="gui-instance-diag-bridge-dot" data-online={browserHost.port ? "true" : "false"} />
						<div className="gui-instance-diag-bridge-main">
							<div className="gui-instance-diag-bridge-title">{t("tools.browserBridge")}</div>
							<div className="gui-instance-diag-bridge-value">
								{browserHost.port
									? t("tools.browserBridgeInfo", {
											port: String(browserHost.port),
											tabs: String(browserHost.tabs.length),
										})
									: t("tools.browserBridgeOffline")}
							</div>
						</div>
					</div>
					{browserHost.error && (
						<div className="gui-instance-diag-error" title={browserHost.error}>
							{browserHost.error}
						</div>
					)}
				</div>
			</Disclosure>
			<div className="gui-instance-divider" />
			<div className="gui-instance-section-label">{t("settings.remoteInstances")}</div>
			{hosts.length === 0 ? (
				<div className="px-2 pb-1 text-[11px] text-[var(--color-text-faint)]">
					{t("settings.instanceListEmpty")}
				</div>
			) : (
				<div className="gui-instance-hosts">
					{hosts.map(h => {
						const active = h.id === activeHost?.id;
						return (
							<div key={h.id} className="gui-instance-host group">
								{/* The row box itself is the target (M86): a real button —
								 * keyboard Space included — carrying the wash, with the
								 * destructive remove as its SIBLING, never nested inside
								 * the control it deletes. The active row is disabled: it
								 * names where you already are. */}
								<button
									type="button"
									data-instance-host={h.id}
									disabled={active || switchingTargetId === h.id}
									aria-current={active || undefined}
									className="gui-instance-host-main"
									onClick={() => {
										setOpen(false);
										onSwitchHost(h);
									}}
								>
									{switchingTargetId === h.id || (active && connecting && !connected) ? (
										<Icon name="loader-4" className="h-3 w-3 shrink-0 animate-spin" />
									) : (
										<span
											className={`h-2 w-2 shrink-0 rounded-full ${active ? (connected ? "bg-[var(--color-success)]" : "bg-[var(--color-danger)]") : hostReach[h.id] === true ? "bg-[var(--color-warning)]" : "bg-[var(--color-text-faint)]"}`}
										/>
									)}
									<span className="min-w-0 flex-1">
										<span className="flex items-center gap-1.5">
											<span className="truncate text-[12.5px]">{h.label}</span>
											{active && (
												<span className="gui-instance-current-badge">
													{t("settings.currentInstanceBadge")}
												</span>
											)}
										</span>
										<span className="block truncate font-mono text-[10.5px] text-[var(--color-text-faint)]">
											{stripToken(h.url)}
										</span>
									</span>
								</button>
								<button
									type="button"
									data-instance-remove={h.id}
									className="gui-view-opt gui-instance-host-remove !w-auto self-center px-1.5"
									aria-label={t("general.remove")}
									title={t("general.remove")}
									onClick={() => onRemoveHost(h.id)}
								>
									<Icon name="close" className="h-3 w-3" />
								</button>
							</div>
						);
					})}
				</div>
			)}
			<button
				type="button"
				className="gui-view-opt"
				data-instance-add=""
				onClick={() => {
					// Open from the header pill, not from this row. Naming a row
					// inside a popover as the old snapshot made the *popover* the
					// leaving surface: the transition re-snapshotted the whole
					// page (which is what dropped the backdrop's `backdrop-filter`
					// — a filter on a snapshot nested in another filtered layer
					// does not composite) and replayed on close, which is the
					// flash. A shell element outside every popover is the honest
					// pair, and it is the control the user actually pressed to
					// reach this dialog.
					setOpen(false);
					onOpenManager();
				}}
			>
				<Icon name="add" className="h-3.5 w-3.5" />
				<span>{t("settings.addRemoteInstance")}</span>
			</button>
			{onOpenRemoteAccess && (
				<button
					type="button"
					className="gui-view-opt"
					data-instance-remote-access=""
					onClick={() => {
						setOpen(false);
						onOpenRemoteAccess();
					}}
				>
					<Icon name="global" className="h-3.5 w-3.5" />
					<span>{t("settings.allowOtherDevicesAccess")}</span>
				</button>
			)}
			{onOpenSettings && (
				<button
					type="button"
					className="gui-view-opt"
					onClick={() => {
						setOpen(false);
						onOpenSettings();
					}}
				>
					<Icon name="settings-3" className="h-3.5 w-3.5" />
					<span>{t("settings.settings")}</span>
				</button>
			)}
			<div className="gui-instance-divider" />
			<button
				type="button"
				className="gui-view-opt"
				onClick={() => {
					setOpen(false);
					onOpenDisclaimer();
				}}
			>
				<Icon name="information" className="h-3.5 w-3.5" />
				<span>{t("settings.viewRemoteDisclaimer")}</span>
			</button>
			<button
				type="button"
				className="gui-view-opt"
				onClick={() => {
					setOpen(false);
					onReconnect();
				}}
			>
				<Icon name="restart" className="h-3.5 w-3.5" />
				<span>{t("general.reconnect")}</span>
			</button>
			{/* Process-level actions are isolated from the switch list by a
			 * hairline, extra space and their own label: restarting the daemon
			 * or quitting the app must never sit one slip away from a host row.
			 * A browser tab cannot restart the daemon or quit the app. */}
			{isElectron() && (
				<div className="gui-instance-danger" data-instance-danger="">
					<div className="gui-instance-section-label">{t("settings.instanceProcessActions")}</div>
					{(!activeHost || onRestartDaemon) && (
						<button
							type="button"
							className="gui-view-opt"
							data-instance-process-action="restart-daemon"
							title={t("general.restartDaemonDescription")}
							onClick={() => {
								setOpen(false);
								if (onRestartDaemon) {
									onRestartDaemon();
									return;
								}
								// Kill + respawn the local daemon on the same port: sessions persist
								// and reconnect. Never run local port-kill against a remote/WSL endpoint.
								const port = Number.parseInt(new URL(daemonUrl).port, 10);
								if (Number.isFinite(port) && port > 0) void restartDaemon(port).catch(() => {});
							}}
						>
							<Icon name="refresh" className="h-3.5 w-3.5" />
							<span>{t("general.restartDaemon")}</span>
						</button>
					)}
					<button
						type="button"
						className="gui-view-opt"
						data-instance-process-action="quit-app"
						onClick={() => {
							setOpen(false);
							// Electron: closing the only window quits the app.
							window.close();
						}}
					>
						<Icon name="close" className="h-3.5 w-3.5" />
						<span>{t("general.quitApp")}</span>
					</button>
				</div>
			)}
		</>
	);

	return (
		<div className={`gui-instance${compact ? " gui-instance--compact" : ""}`}>
			<button
				type="button"
				ref={btnRef}
				data-header-trigger={compact ? undefined : "instance"}
				className={`${compact ? "gui-instance-btn gui-rail-btn" : "gui-instance-btn"}${connected || connecting ? "" : " gui-instance-btn--offline"}`}
				title={`${t("general.instanceInfo")} · ${currentLabel}`}
				aria-label={`${t("general.instanceInfo")} · ${currentLabel}`}
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen(v => !v)}
			>
				<span
					className={`h-2 w-2 shrink-0 rounded-full ${connected ? "bg-[var(--color-success)]" : connecting ? "bg-[var(--color-warning)] animate-pulse" : "bg-[var(--color-danger)]"}`}
				/>
				{/* The instance the shell is talking to, by name — 「本地」only when
				 * no stored row matches the live endpoint. Compact (rail) keeps
				 * the `gui-rail-label` span the rail CSS hides when narrow. */}
				<span className={compact ? "gui-rail-label" : "gui-instance-btn-label"} title={currentLabel}>
					{currentLabel}
				</span>
				{!compact && <Icon name="arrow-down-s" className="h-3 w-3 shrink-0 opacity-60" />}
			</button>
			<MenuPopup
				open={open}
				className="gui-instance-menu"
				portal
				anchor={btnRef.current}
				align="left"
				onOpenChange={setOpen}
			>
				<div className="gui-instance-menu-scroll">{instanceMenuBody}</div>
			</MenuPopup>
		</div>
	);
}
