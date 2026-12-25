import { Check, Cloud, Monitor, MonitorSmartphone, Plus, Search, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/index.js";
import { useBackLayer } from "../../lib/back-stack";
import type { ConnectionPhase } from "../../lib/client";
import {
	addressParts,
	hostIdForLink,
	loadHosts,
	loadResolvedHosts,
	type ResolvedHost,
	routesSuffix,
} from "../../lib/hosts";
import { isTopModal, useModalFocus } from "../../lib/modal-focus";
import { phaseLabel } from "./phase-label";
import "../../styles/mobile-split.css";

export interface DevicesSheetProps {
	open: boolean;
	onClose(): void;
	/** Active connection link used to identify the currently connected computer. */
	currentLink: string;
	phase: ConnectionPhase;
	/** Selected host filter id in split view (`null` means "All devices"). */
	selectedHostId?: string | null;
	onSelectHostFilter?(hostId: string | null): void;
	/** Switch active session to a saved host. */
	onSwitchTo(link: string, name: string): void;
	/** Open the pairing / connect flow for adding another computer. */
	onConnectNew(): void;
}

/**
 * Floating Devices / Hosts sheet: bottom sheet on portrait phone, centred modal
 * on tablet/foldable. Lists "All devices", currently connected/saved computers
 * with live status, inline search, and a "+ Connect a Computer…" entry wired
 * to the existing pairing flow.
 */
export function DevicesSheet({
	open,
	onClose,
	currentLink,
	phase,
	selectedHostId = null,
	onSelectHostFilter,
	onSwitchTo,
	onConnectNew,
}: DevicesSheetProps): ReactNode {
	const [stage, setStage] = useState<"hidden" | "open" | "closing">(open ? "open" : "hidden");
	const [query, setQuery] = useState("");
	const [resolvedHosts, setResolvedHosts] = useState<ResolvedHost[] | null>(null);
	const dialogRef = useModalFocus<HTMLDivElement>(stage !== "hidden");
	const currentId = currentLink ? hostIdForLink(currentLink) : null;

	useEffect(() => {
		setStage(prev => (open ? "open" : prev === "open" ? "closing" : "hidden"));
	}, [open]);

	useEffect(() => {
		if (stage !== "closing") return;
		const timer = setTimeout(() => setStage("hidden"), 200);
		return () => clearTimeout(timer);
	}, [stage]);

	useEffect(() => {
		if (!open) return;
		let alive = true;
		setQuery("");
		void loadResolvedHosts().then(list => {
			if (alive) setResolvedHosts(list);
		});
		return () => {
			alive = false;
		};
	}, [open]);

	const close = useCallback((): void => onClose(), [onClose]);

	useBackLayer(
		85,
		open,
		useCallback(() => {
			close();
			return true;
		}, [close]),
	);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			const dialog = dialogRef.current;
			if (event.key !== "Escape" || !dialog || !isTopModal(dialog)) return;
			event.preventDefault();
			event.stopPropagation();
			close();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, close, dialogRef]);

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

	if (stage === "hidden") return null;

	const closing = stage === "closing";

	return createPortal(
		<div
			className={closing ? "ds-backdrop ds-backdrop--closing" : "ds-backdrop"}
			data-devices-sheet-backdrop=""
			onClick={close}
		>
			<div
				ref={dialogRef}
				className={closing ? "ds-sheet ds-sheet--closing" : "ds-sheet"}
				role="dialog"
				aria-modal="true"
				aria-label={t("shell.devices")}
				data-devices-sheet=""
				onClick={event => event.stopPropagation()}
				onAnimationEnd={() => {
					if (closing) setStage("hidden");
				}}
			>
				<div className="ds-grabber" aria-hidden="true" />
				<div className="ds-header">
					<h2 className="ds-title">{t("shell.devices")}</h2>
					<button
						type="button"
						className="ds-close"
						onClick={close}
						aria-label={t("shell.close")}
						title={t("shell.close")}
					>
						<X size={16} aria-hidden="true" />
					</button>
				</div>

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

				<div className="ds-body">
					{(showAllDevicesRow || showRemoteRow) && (
						<div className="ds-group">
							{showAllDevicesRow && (
								<button
									type="button"
									className="ds-row"
									data-device-row="all"
									onClick={() => {
										onSelectHostFilter?.(null);
										close();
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
									onClick={() => {
										onSelectHostFilter?.(currentId);
										close();
									}}
								>
									<span className="ds-row-icon" aria-hidden="true">
										<Cloud size={17} />
									</span>
									<span className="ds-row-main">
										<span className="ds-row-label">{t("shell.devicesRemote")}</span>
										<span className="ds-row-status">
											<span
												className={phase === "live" ? "ds-status-dot ds-status-dot--live" : "ds-status-dot"}
												aria-hidden="true"
											/>
											<span>{phase === "live" ? t("shell.devicesConnected") : phaseLabel(phase)}</span>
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
							<div className="ds-section-label">{t("shell.devicesOnline")}</div>
							<div className="ds-group">
								{filteredHosts.map(host => {
									const isCurrent = host.id === currentId;
									const isSelected = selectedHostId === host.id;
									const address = host.candidates[0]?.address ?? "";
									const subtitle = `${addressParts(address).host}${routesSuffix(host)}`;
									return (
										<button
											key={host.id}
											type="button"
											className="ds-row"
											data-device-row={host.id}
											data-device-current={isCurrent ? "true" : "false"}
											onClick={() => {
												onSelectHostFilter?.(host.id);
												if (!isCurrent && host.link) {
													onSwitchTo(host.link, host.deviceName);
												}
												close();
											}}
										>
											<span className="ds-row-icon" aria-hidden="true">
												<Monitor size={17} />
											</span>
											<span className="ds-row-main">
												<span className="ds-row-label">{host.label}</span>
												<span className="ds-row-status">
													{isCurrent ? (
														<>
															<span
																className={
																	phase === "live"
																		? "ds-status-dot ds-status-dot--live"
																		: "ds-status-dot"
																}
																aria-hidden="true"
															/>
															<span>
																{phase === "live" ? t("shell.devicesConnected") : phaseLabel(phase)}
															</span>
														</>
													) : (
														<span>{subtitle || t("shell.devicesSaved")}</span>
													)}
												</span>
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
								close();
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
			</div>
		</div>,
		document.body,
	);
}
