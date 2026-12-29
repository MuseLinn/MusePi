import { Check, Cloud, Monitor, MonitorSmartphone, Plus, Search, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { t } from "../../i18n/index.js";
import type { ConnectionPhase } from "../../lib/client";
import {
	addressParts,
	HOSTS_CHANGED_EVENT,
	hostIdForLink,
	loadHosts,
	loadResolvedHosts,
	type ResolvedHost,
	resolveHost,
	routesSuffix,
} from "../../lib/hosts";
import { AdaptiveModalSheet } from "./AdaptiveModalSheet";
import { isRevokedReason } from "./Banners";
import { phaseLabel } from "./phase-label";
import "../../styles/mobile-split.css";

export type HostProbeStatus = "reachable" | "unreachable" | "revoked";

const PINNED_FINGERPRINTS_KEY = "musepi.host.fingerprints.v1";

/** Compare a host's fingerprint against known/pinned fingerprints and return true on mismatch. */
export function hasHostFingerprintChanged(
	hostId: string,
	fingerprint: string | undefined,
	knownFingerprints?: Readonly<Record<string, string>>,
): boolean {
	if (!fingerprint) return false;
	const expected = knownFingerprints?.[hostId] ?? readPinnedFingerprints()[hostId];
	return Boolean(expected && expected !== fingerprint);
}

function readPinnedFingerprints(): Record<string, string> {
	try {
		const raw = localStorage.getItem(PINNED_FINGERPRINTS_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, string>)
			: {};
	} catch {
		return {};
	}
}

export function truthfulHostStatus(
	isCurrent: boolean,
	phase: ConnectionPhase,
	endedReason?: string | null,
	probeStatus?: HostProbeStatus,
): { code: "connected" | "saved" | "reachable" | "unreachable" | "revoked" | "phase"; label: string; live: boolean } {
	if (isCurrent) {
		if (phase === "live" || phase === "workspace") {
			return { code: "connected", label: t("shell.devicesConnected"), live: true };
		}
		if (phase === "ended" && isRevokedReason(endedReason ?? null)) {
			return { code: "revoked", label: t("tools.deviceStatusRevoked"), live: false };
		}
		if (phase === "ended") {
			return { code: "unreachable", label: t("tools.deviceStatusUnreachable"), live: false };
		}
		return { code: "phase", label: phaseLabel(phase), live: false };
	}
	if (probeStatus === "reachable") {
		return { code: "reachable", label: t("tools.deviceStatusReachable"), live: false };
	}
	if (probeStatus === "unreachable") {
		return { code: "unreachable", label: t("tools.deviceStatusUnreachable"), live: false };
	}
	if (probeStatus === "revoked") {
		return { code: "revoked", label: t("tools.deviceStatusRevoked"), live: false };
	}
	return { code: "saved", label: t("shell.devicesSaved"), live: false };
}

export interface DevicesSheetProps {
	open: boolean;
	onClose(): void;
	/** Active connection link used to identify the currently connected computer. */
	currentLink: string;
	phase: ConnectionPhase;
	/** Optional disconnect/end reason for accurate revoked/unreachable status on current host. */
	endedReason?: string | null;
	/** Optional probe statuses keyed by host id; unprobed hosts stay `Saved`. */
	hostStatuses?: Readonly<Record<string, HostProbeStatus>>;
	/** Optional pinned fingerprints keyed by host id to flag unexpected changes. */
	knownFingerprints?: Readonly<Record<string, string>>;
	/** Selected host filter id in split view (`null` means "All devices"). */
	selectedHostId?: string | null;
	onSelectHostFilter?(hostId: string | null): void;
	/** Switch active session to a saved host. */
	onSwitchTo(link: string, name: string): void;
	/** Open the pairing / connect flow for adding another computer. */
	onConnectNew(): void;
}

/**
 * Floating Devices / Hosts sheet built on `AdaptiveModalSheet`: bottom sheet on
 * portrait phone, centred modal on tablet/foldable. Lists "All devices",
 * currently connected/saved computers with live status, inline search, and a
 * "+ Connect a Computer…" entry wired to the existing pairing flow.
 */
export function DevicesSheet({
	open,
	onClose,
	currentLink,
	phase,
	endedReason = null,
	hostStatuses,
	knownFingerprints,
	selectedHostId = null,
	onSelectHostFilter,
	onSwitchTo,
	onConnectNew,
}: DevicesSheetProps): ReactNode {
	const [query, setQuery] = useState("");
	const [resolvedHosts, setResolvedHosts] = useState<ResolvedHost[] | null>(null);
	const [switchError, setSwitchError] = useState<string | null>(null);
	const currentId = currentLink ? hostIdForLink(currentLink) : null;

	useEffect(() => {
		if (!open) return;
		let alive = true;
		setQuery("");
		setSwitchError(null);
		const reload = (): void => {
			void loadResolvedHosts().then(list => {
				if (!alive) return;
				const byId = new Map(list.map(item => [item.id, item]));
				const merged = loadHosts().map(record => byId.get(record.id) ?? { ...record, link: "" });
				setResolvedHosts(merged);
			});
		};
		reload();
		window.addEventListener(HOSTS_CHANGED_EVENT, reload);
		return () => {
			alive = false;
			window.removeEventListener(HOSTS_CHANGED_EVENT, reload);
		};
	}, [open]);

	// Synchronous metadata fallback while async credential resolution is in flight.
	const displayHosts = useMemo(() => {
		if (resolvedHosts !== null) return resolvedHosts;
		return loadHosts().map(record => ({ ...record, link: "" }));
	}, [resolvedHosts]);

	const normalizedQuery = query.trim().toLowerCase();

	const filteredHosts = useMemo(() => {
		if (!normalizedQuery) return displayHosts;
		return displayHosts.filter(host => {
			const address = host.candidates[0]?.address ?? "";
			return (
				host.label.toLowerCase().includes(normalizedQuery) ||
				host.deviceName.toLowerCase().includes(normalizedQuery) ||
				address.toLowerCase().includes(normalizedQuery)
			);
		});
	}, [displayHosts, normalizedQuery]);

	const showAllDevicesRow =
		!normalizedQuery ||
		t("shell.allDevices").toLowerCase().includes(normalizedQuery) ||
		"all".includes(normalizedQuery);

	const hasSavedCurrent = currentId !== null && displayHosts.some(host => host.id === currentId);
	const showRemoteRow =
		!hasSavedCurrent &&
		currentLink.length > 0 &&
		(!normalizedQuery || t("shell.devicesRemote").toLowerCase().includes(normalizedQuery));
	const remoteStatus = truthfulHostStatus(true, phase, endedReason);

	const handleSelectHost = async (host: ResolvedHost, isCurrent: boolean): Promise<void> => {
		setSwitchError(null);
		if (isCurrent) {
			onSelectHostFilter?.(host.id);
			onClose();
			return;
		}
		const resolved = host.link ? host : await resolveHost(host);
		if (!resolved?.link) {
			setSwitchError(t("tools.deviceCredentialMissing"));
			return;
		}
		onSelectHostFilter?.(host.id);
		onSwitchTo(resolved.link, resolved.deviceName);
		onClose();
	};

	const searchBar = (
		<div className="ds-search-wrap">
			<div className="ds-search">
				<Search size={15} aria-hidden="true" />
				<input
					type="search"
					className="ds-search-input"
					value={query}
					onChange={event => setQuery(event.target.value)}
					placeholder={t("shell.devicesSearchPlaceholder")}
					aria-label={t("shell.devicesSearchPlaceholder")}
				/>
				{query.length > 0 && (
					<button
						type="button"
						className="ms-search-clear"
						onClick={() => setQuery("")}
						aria-label={t("shell.close")}
					>
						<X size={14} aria-hidden="true" />
					</button>
				)}
			</div>
		</div>
	);

	return (
		<AdaptiveModalSheet
			open={open}
			onClose={onClose}
			title={t("shell.devices")}
			titleAlign="center"
			size="sm"
			backPriority={85}
			sheetKind="devices"
			backdropDataAttr="data-devices-sheet-backdrop"
			sheetDataAttr="data-devices-sheet"
			subHeader={searchBar}
		>
			<div className="ds-body">
				{switchError && (
					<div className="ds-error" role="alert">
						{switchError}
					</div>
				)}
				{(showAllDevicesRow || showRemoteRow) && (
					<div className="ds-group">
						{showAllDevicesRow && (
							<button
								type="button"
								className="ds-row"
								data-device-row="all"
								onClick={() => {
									onSelectHostFilter?.(null);
									onClose();
								}}
							>
								<span className="ds-row-icon" aria-hidden="true">
									<MonitorSmartphone size={17} />
								</span>
								<span className="ds-row-main">
									<span className="ds-row-label">{t("shell.allDevices")}</span>
								</span>
								{selectedHostId === null && <Check size={16} className="ds-check" aria-hidden="true" />}
							</button>
						)}
						{showRemoteRow && (
							<button
								type="button"
								className="ds-row"
								data-device-row="remote"
								data-device-status={remoteStatus.code}
								onClick={() => {
									onSelectHostFilter?.(currentId);
									onClose();
								}}
							>
								<span className="ds-row-icon" aria-hidden="true">
									<Cloud size={17} />
								</span>
								<span className="ds-row-main">
									<span className="ds-row-label">{t("shell.devicesRemote")}</span>
									<span className="ds-row-status">
										<span
											className={remoteStatus.live ? "ds-status-dot ds-status-dot--live" : "ds-status-dot"}
											aria-hidden="true"
										/>
										<span>{remoteStatus.label}</span>
									</span>
								</span>
								{selectedHostId !== null && selectedHostId === currentId && (
									<Check size={16} className="ds-check" aria-hidden="true" />
								)}
							</button>
						)}
					</div>
				)}

				{filteredHosts.length > 0 ? (
					<>
						<div className="ds-section-label">{t("settings.savedHosts")}</div>
						<div className="ds-group">
							{filteredHosts.map(host => {
								const isCurrent = host.id === currentId;
								const isSelected = selectedHostId === host.id;
								const address = host.candidates[0]?.address ?? "";
								const subtitle = `${addressParts(address).host}${routesSuffix(host)}`;
								const status = truthfulHostStatus(isCurrent, phase, endedReason, hostStatuses?.[host.id]);
								const fpChanged = hasHostFingerprintChanged(host.id, host.fingerprint, knownFingerprints);
								return (
									<button
										key={host.id}
										type="button"
										className="ds-row"
										data-device-row={host.id}
										data-device-current={isCurrent ? "true" : "false"}
										data-device-status={status.code}
										onClick={() => void handleSelectHost(host, isCurrent)}
									>
										<span className="ds-row-icon" aria-hidden="true">
											<Monitor size={17} />
										</span>
										<span className="ds-row-main">
											<span className="ds-row-label">{host.label}</span>
											<span className="ds-row-status">
												<span
													className={
														status.live
															? "ds-status-dot ds-status-dot--live"
															: status.code === "revoked" || status.code === "unreachable"
																? "ds-status-dot ds-status-dot--warn"
																: "ds-status-dot"
													}
													aria-hidden="true"
												/>
												<span>
													{status.label}
													{!isCurrent && subtitle ? ` · ${subtitle}` : ""}
												</span>
											</span>
											{fpChanged && (
												<span className="ds-row-warning" role="alert">
													{t("tools.deviceFingerprintChanged")}
												</span>
											)}
										</span>
										{(isSelected || (isCurrent && !onSelectHostFilter)) && (
											<Check size={16} className="ds-check" aria-hidden="true" />
										)}
									</button>
								);
							})}
						</div>
					</>
				) : normalizedQuery.length > 0 && !showAllDevicesRow && !showRemoteRow ? (
					<div className="ds-empty">{t("shell.devicesEmpty")}</div>
				) : null}

				<div className="ds-group">
					<button
						type="button"
						className="ds-row ds-row--connect"
						data-device-connect=""
						onClick={() => {
							onClose();
							onConnectNew();
						}}
					>
						<span className="ds-connect-icon" aria-hidden="true">
							<Plus size={16} />
						</span>
						<span className="ds-row-main">
							<span className="ds-row-label">{t("shell.connectComputerAction")}</span>
						</span>
					</button>
				</div>
			</div>
		</AdaptiveModalSheet>
	);
}
