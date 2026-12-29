/**
 * InstanceManagerDialog — where the daemon runs, in one place.
 *
 * One axis only. An **instance** chooses where the daemon runs — this
 * machine, or a daemon reached over an ssh tunnel / WSL / a container / a
 * typed endpoint. Where a project's **files** live is the other axis, and
 * it belongs to 添加项目, which already asks for a main directory; this
 * dialog used to carry a second workspace section with its own mount
 * wizard, so one question had two answers and the instance list was pushed
 * into half a pane. The split is by owner now (see
 * `docs/gui/settings.md`): this dialog lists and manages instances — one
 * section, one primary action — and a session's run location picks which
 * instance executes it.
 *
 * The host catalog is read ONCE here and handed to the embedded add form.
 * The manager used to render the form without a catalog, so the form
 * silently performed its own second read while the instance list beside
 * it knew nothing about the catalog at all — one dialog, two answers about
 * which hosts exist.
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { resolveSwitchActiveHost } from "@musepi/client-core/src/lib/connection/environment-switch";
import { ensureDeferredDesktopCss } from "@musepi/client-core/src/lib/lazy-css";
import { type PairRouteTag, parsePairLink, targetFromPairLink } from "@musepi/client-core/src/lib/connection/pair-link";
import { connectionPresentation } from "@musepi/client-core/src/lib/connection/presentation";
import type { CatalogHost } from "@musepi/client-core/src/lib/connection/remote-lifecycle";
import { type ConnectionTarget, stripToken } from "@musepi/client-core/src/lib/connection/targets";
import { useHostCatalog } from "@musepi/client-core/src/lib/connection/use-host-catalog";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import type { RemoteHost } from "@musepi/client-core/src/lib/remote-hosts";
import { Button, DialogFrame, Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { ConnectionLocationRow } from "./ConnectionLocationRow";
import { ConnectionManager } from "./ConnectionManager";

/** Loopback endpoints are forwards, not locations: the daemon answers there,
 *  but it does not run there. */
function isLoopbackUrl(url: string): boolean {
	try {
		const host = new URL(url).hostname;
		return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
	} catch {
		return false;
	}
}

/** `host:port` for an endpoint that is itself the location. */
function endpointLocation(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
}

/**
 * Where an instance's daemon runs, in one phrase.
 *
 * Never guessed: a catalog entry names the real machine, an endpoint that is
 * not loopback is its own location, and a loopback endpoint with no catalog
 * entry is honestly described as a forward rather than labelled with the
 * tunnel's local address (which is not where the daemon runs).
 */
function whereItRuns(host: RemoteHost | null, catalog: readonly CatalogHost[], daemonUrl: string): string {
	// The local row's name already says 本机, so repeating it as the location
	// would be a restatement. For the local daemon the loopback endpoint IS the
	// location, so it is the honest second fact on that row.
	if (!host) return endpointLocation(stripToken(daemonUrl));
	const entry = catalog.find(row => row.name === host.label);
	if (entry) {
		const destination = entry.username ? `${entry.username}@${entry.host}` : entry.host;
		return t("settings.connectionWhereSsh", { host: destination });
	}
	if (isLoopbackUrl(host.url)) return t("settings.connectionWhereForwarded");
	return endpointLocation(stripToken(host.url));
}

export function InstanceManagerDialog({
	open,
	onClose,
	rpc,
	connected,
	daemonUrl,
	hosts,
	activeTargetId,
	onSwitchHost,
	onAddTarget,
	onRemoveHost,
	onDisconnect,
	onOpenDisclaimer,
}: {
	open: boolean;
	onClose(): void;
	rpc: RpcClient | null;
	connected: boolean;
	daemonUrl: string;
	hosts: RemoteHost[];
	activeTargetId?: string | null;
	onSwitchHost(host: RemoteHost | null): void;
	/** Adds the target the shared form built; `hosts` is derived from it, so
	 *  the row appears in this list without a second write. */
	onAddTarget(target: ConnectionTarget): void;
	onRemoveHost(id: string): void;
	onDisconnect(): void;
	onOpenDisclaimer(): void;
}): ReactNode {
	if (open) ensureDeferredDesktopCss();
	const { catalog, refresh } = useHostCatalog();
	const { confirm } = useConfirm();
	const [formOpen, setFormOpen] = useState(false);
	const [pairInput, setPairInput] = useState("");
	const [inboundDevices, setInboundDevices] = useState<
		Array<{
			id: string;
			name?: string;
			kind?: string;
			scope?: string;
			platform?: string;
			browser?: string;
			online?: boolean;
			active?: boolean;
			revoked?: boolean;
		}>
	>([]);
	const [revokingId, setRevokingId] = useState<string | null>(null);
	/** Wizard step, reported by the embedded wizard: advancing it changes the
	 *  dialog's height, so the frame springs instead of snapping. */
	useEffect(() => {
		if (!open) return;
		setFormOpen(false);
		setPairInput("");
		refresh();
		if (!rpc || !connected) {
			setInboundDevices([]);
			return;
		}
		let alive = true;
		void rpc
			.request<{
				devices?: Array<{
					id: string;
					name?: string;
					kind?: string;
					scope?: string;
					platform?: string;
					browser?: string;
					online?: boolean;
					active?: boolean;
					revoked?: boolean;
				}>;
			}>("remote-access.devices", {})
			.then(res => {
				if (alive) setInboundDevices(Array.isArray(res?.devices) ? res.devices : []);
			})
			.catch(() => {
				if (alive) setInboundDevices([]);
			});
		return () => {
			alive = false;
		};
	}, [open, refresh, rpc, connected]);

	const parsedPair = useMemo(() => {
		if (!pairInput.trim()) return { ok: false as const, error: null as string | null };
		try {
			return { ok: true as const, value: parsePairLink(pairInput) };
		} catch (err) {
			return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
		}
	}, [pairInput]);

	const routeLabel = (tag: PairRouteTag): string => {
		switch (tag) {
			case "lan":
				return t("settings.routeLan");
			case "tailscale":
				return t("settings.routeTailscale");
			case "tunnel":
				return t("settings.routeTunnel");
			default:
				return t("settings.routeDirect");
		}
	};

	const acceptQuickPair = (): void => {
		if (!parsedPair.ok) return;
		const target = targetFromPairLink(parsedPair.value);
		onAddTarget(target);
		onSwitchHost(target);
		setPairInput("");
		onClose();
	};

	const revokeInboundDevice = async (dev: { id: string; name?: string; revoked?: boolean }): Promise<void> => {
		if (!rpc || revokingId || dev.revoked) return;
		const accepted = await confirm(t("settings.revokeDeviceAction"), t("settings.revokeDeviceAction"), {
			body: dev.name || dev.id,
			destructive: true,
		});
		if (!accepted) return;
		setRevokingId(dev.id);
		try {
			const res = await rpc.request<{
				devices?: Array<{
					id: string;
					name?: string;
					kind?: string;
					scope?: string;
					platform?: string;
					browser?: string;
					online?: boolean;
					active?: boolean;
					revoked?: boolean;
				}>;
			}>("remote-access.revokeDevice", { deviceId: dev.id });
			setInboundDevices(prev => (Array.isArray(res?.devices) ? res.devices : prev.filter(d => d.id !== dev.id)));
		} finally {
			setRevokingId(null);
		}
	};

	const activeHostId = useMemo(
		() => resolveSwitchActiveHost(hosts, activeTargetId, daemonUrl)?.id ?? null,
		[hosts, activeTargetId, daemonUrl],
	);

	/**
	 * One row per instance, through the shared primitive.
	 *
	 * The status word is what makes the trailing slot meaningful on every row:
	 * the current row says 当前 / 已断开, and a stored row says whether a probe
	 * has reached it. The old shape put a chip on the current row only, so half
	 * the list had no trailing slot and the two axes did not line up.
	 */
	const renderHost = (host: RemoteHost | null): ReactNode => {
		const active = host ? host.id === activeHostId : activeHostId === null;
		const label = host?.label ?? t("general.local");
		// One mapping for every surface (see `lib/connection/presentation`): the
		// row does not decide what "disconnected" means, it renders the phase.
		const presentation = connectionPresentation({ connected: active && connected });
		const status = t(presentation.labelKey);
		return (
			<ConnectionLocationRow
				key={host?.id ?? "local"}
				leading="dot"
				name={label}
				where={whereItRuns(host, catalog, daemonUrl)}
				whereTitle={host ? stripToken(host.url) : daemonUrl}
				status={status}
				statusKind={
					presentation.phase === "connected"
						? "connected"
						: presentation.phase === "idle"
							? "idle"
							: "disconnected"
				}
				current={active}
				disabled={active}
				onActivate={() => {
					if (active) return;
					onSwitchHost(host);
					onClose();
				}}
				action={
					host ? (
						<button
							type="button"
							className="gui-tool-btn gui-loc-remove"
							title={t("general.remove")}
							aria-label={t("general.remove")}
							onClick={() => onRemoveHost(host.id)}
						>
							<Icon name="delete-bin" className="h-3.5 w-3.5" />
						</button>
					) : undefined
				}
			/>
		);
	};

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={t("settings.connectionLocations")}
			className="gui-dialog--instance-manager"
			morphKey={`${formOpen}`}
		>
			<div className="gui-dialog-head">
				<span className="text-[15px] font-semibold">{t("settings.connectionLocations")}</span>
				<button type="button" className="gui-tool-btn" onClick={onClose} aria-label={t("settings.close")}>
					<Icon name="close" className="h-4 w-4" />
				</button>
			</div>

			{/* One sentence about the one axis this dialog owns. Where a project's
			 * files live is chosen when the project is added (添加项目), so
			 * repeating a workspace picker here made two answers for one
			 * question. */}
			<p className="gui-loc-purpose">{t("settings.instanceAxisHint")}</p>

			<div className="gui-instance-manager-body">
				<section className="gui-loc-section" aria-labelledby="gui-loc-instances">
					{/* The dialog head already names the surface, so the section title
					 * is read by assistive tech and painted for nobody: a landmark
					 * that points at nothing is the a11y regression this replaces.
					 * The add form below carries its own visible group title — that,
					 * not a restated list heading, is what separates the segments. */}
					<h2 className="sr-only" id="gui-loc-instances">
						{t("settings.instanceAxisTitle")}
					</h2>
					<ul className="gui-loc-list">
						{renderHost(null)}
						{hosts.map(renderHost)}
					</ul>

					{hosts.length === 0 && <p className="gui-loc-empty">{t("settings.instanceListEmpty")}</p>}

					{/* Quick-paste pairing bar: paste a musepi://pair link or host URL
					 * to add and connect in one step without filling network fields. */}
					{!formOpen && (
						<div className="mt-2.5 flex flex-col gap-1.5" data-quick-pair-bar="">
							<div className="flex items-center gap-1.5">
								<input
									type="text"
									className="gui-collab-channel-input min-w-0 flex-1"
									value={pairInput}
									placeholder={t("settings.quickPairPlaceholder")}
									onChange={e => setPairInput(e.target.value)}
									onKeyDown={e => {
										if (e.key === "Enter" && parsedPair.ok) acceptQuickPair();
									}}
									autoComplete="off"
								/>
								{parsedPair.ok && (
									<button
										type="button"
										className="gui-btn gui-btn-primary gui-btn-sm flex-shrink-0"
										onClick={acceptQuickPair}
									>
										{t("settings.quickPairConnect")}
									</button>
								)}
							</div>
							{parsedPair.ok ? (
								<p className="text-[11.5px] text-[var(--color-success)]" role="status">
									{t("settings.quickPairRecognized", {
										name: parsedPair.value.name,
										routes: parsedPair.value.routes.map(routeLabel).join(" / "),
									})}
								</p>
							) : parsedPair.error ? (
								<p className="text-[11.5px] text-[var(--color-danger)]" role="alert">
									{parsedPair.error}
								</p>
							) : null}
						</div>
					)}

					{/* One primary action per section: progressive disclosure for Direct URL / SSH / Docker / WSL. */}
					{!formOpen ? (
						<Button
							variant="primary"
							size="sm"
							leadingIcon="add"
							className="gui-btn-primary gui-loc-add"
							onClick={() => setFormOpen(true)}
						>
							{t("settings.addInstance")}
						</Button>
					) : (
						<>
							<h3 className="gui-loc-form-title">{t("settings.addInstance")}</h3>
							<ConnectionManager
								formOnly
								embedded
								state={connected ? "connected" : "disconnected-by-user"}
								catalog={catalog}
								onConnect={() => {}}
								onAdd={target => {
									onAddTarget(target);
									setFormOpen(false);
								}}
								onFormClosed={() => setFormOpen(false)}
								onRemove={() => {}}
								onCopy={() => {}}
							/>
						</>
					)}

					{/* Calm by default: only render inbound devices when peers are actually connected. */}
					{inboundDevices.length > 0 && (
						<div className="mt-4 border-t border-[var(--border)] pt-3" data-inbound-devices="">
							<div className="mb-1.5 text-[12px] font-medium text-[var(--color-text-muted)]">
								{t("settings.inboundConnectedDevices")}
							</div>
							<ul className="flex flex-col gap-1">
								{inboundDevices.map(dev => {
									const isOnline = dev.online ?? dev.active ?? false;
									const statusText = dev.revoked
										? t("tools.gatewayStatusRevoked")
										: isOnline
											? t("tools.gatewayStatusOnline")
											: t("tools.gatewayStatusOffline");
									const scopeText =
										dev.scope === "owner"
											? t("tools.gatewayScopeOwner")
											: dev.scope === "viewer"
												? t("tools.gatewayScopeViewer")
												: dev.scope;
									const meta = [statusText, dev.platform, dev.browser, scopeText].filter(Boolean).join(" · ");
									return (
										<li
											key={dev.id}
											className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12.5px]"
										>
											<span className="flex min-w-0 flex-1 flex-col">
												<span className="truncate">{dev.name || dev.id}</span>
												<span className="truncate text-[11px] text-[var(--color-text-muted)]">{meta}</span>
											</span>
											{!dev.revoked ? (
												<button
													type="button"
													className="gui-btn gui-btn-sm"
													disabled={revokingId === dev.id}
													onClick={() => void revokeInboundDevice(dev)}
												>
													{t("settings.revokeDeviceAction")}
												</button>
											) : (
												<span className="text-[11px] text-[var(--color-text-muted)]">
													{t("tools.gatewayStatusRevoked")}
												</span>
											)}
										</li>
									);
								})}
							</ul>
						</div>
					)}
				</section>
			</div>

			{/* Dialog-level actions: calm disclaimer on the left, disconnect on the right.
			 * On the local loopback instance, disconnect stays visually quiet so opening
			 * the dialog does not shout a destructive red button. */}
			<footer className="gui-loc-foot">
				<button type="button" className="gui-remote-disclaimer-link" onClick={onOpenDisclaimer}>
					{t("settings.viewRemoteDisclaimer")}
				</button>
				<button
					type="button"
					className={`gui-btn gui-btn-stop${activeHostId === null ? " gui-loc-disconnect--quiet" : ""}`}
					disabled={!connected}
					onClick={() => {
						onDisconnect();
						onClose();
					}}
				>
					{t("settings.disconnectCurrent")}
				</button>
			</footer>
		</DialogFrame>
	);
}
