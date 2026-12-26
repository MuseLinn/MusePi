import { Check, Copy, Laptop, Link2, Network, Plug, RefreshCw, Smartphone, Terminal } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { useLocale } from "../../i18n/use-locale.js";
import { copyToClipboard } from "../../lib/electron";
import {
	DEFAULT_LOCAL_RUNTIME_PORTS,
	detectHostPlatformHints,
	type HostRuntimePlatform,
	isLocalRuntimeLink,
	type LocalRuntimeFetch,
	type LocalRuntimeProbeResult,
	parseLocalRuntimePort,
	probeLocalLinuxDaemon,
	publishLocalRuntimeStatus,
	readSavedLocalRuntimePort,
	writeSavedLocalRuntimePort,
} from "../../lib/local-runtime";
import { Segmented } from "./Segmented";

export interface LocalRuntimePanelProps {
	/** Active session link, used to show an already-connected badge for this loopback port. */
	currentLink?: string;
	/** Connects directly to the detected `http://127.0.0.1:<port>` loopback URL. */
	onConnect?(link: string, name: string): void;
	/** Suppress redundant panel title when hosted inside a sub-page or split detail header. */
	bare?: boolean;
	/** Compact inline mode for embedding inside ConnectScreen's Local Linux expandable guide. */
	compact?: boolean;
	/** Optional pre-fetched probe result so inline embeds render immediately without double-probing. */
	initialResult?: LocalRuntimeProbeResult | null;
	/** Auto-probe loopback ports on mount (default `true`). */
	autoProbe?: boolean;
	/** Optional explicit port list override (primarily for tests). */
	ports?: readonly number[];
	/** Optional per-request timeout override in ms. */
	timeoutMs?: number;
	/** Optional fetch implementation override (primarily for tests). */
	fetchImpl?: LocalRuntimeFetch;
	/** Optional host platform override (primarily for tests). */
	platformOverride?: HostRuntimePlatform;
}

/**
 * Code Workbench / Local Linux Runtime detail surface.
 *
 * Probes on-device loopback ports (`127.0.0.1`) for a running MusePi daemon
 * inside HarmonyOS (`uml-ohos` / Termony / HiShell) or Android 15/16+
 * (AVF Linux Terminal / Termux), offers zero-config one-click connect,
 * custom loopback port persistence, copyable Alpine/Debian bootstrap commands,
 * and concise platform port-forwarding guidance.
 */
export function LocalRuntimePanel({
	currentLink = "",
	onConnect,
	bare,
	compact = false,
	initialResult,
	autoProbe = true,
	ports,
	timeoutMs,
	fetchImpl,
	platformOverride,
}: LocalRuntimePanelProps): ReactNode {
	useLocale();

	const [savedPort, setSavedPort] = useState<number | null>(() => readSavedLocalRuntimePort());
	const [portDraft, setPortDraft] = useState<string>(() => {
		const stored = readSavedLocalRuntimePort();
		return stored !== null ? String(stored) : "";
	});
	const [portError, setPortError] = useState<string | null>(null);
	const shouldAutoProbe =
		autoProbe &&
		initialResult === undefined &&
		(fetchImpl !== undefined || (typeof window !== "undefined" && window.location?.href !== "about:blank"));
	const [probing, setProbing] = useState<boolean>(shouldAutoProbe);
	const [result, setResult] = useState<LocalRuntimeProbeResult | null>(initialResult ?? null);
	const [connecting, setConnecting] = useState(false);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (initialResult !== undefined) {
			setResult(initialResult);
		}
	}, [initialResult]);

	const hints = useMemo(
		() =>
			detectHostPlatformHints({
				port: result?.port ?? savedPort ?? DEFAULT_LOCAL_RUNTIME_PORTS[0],
				platform: platformOverride,
			}),
		[result?.port, savedPort, platformOverride],
	);

	const [distro, setDistro] = useState<"alpine" | "debian">(() => hints.commands[0]?.id ?? "alpine");

	const probeAbortRef = useRef<AbortController | null>(null);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const connectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			probeAbortRef.current?.abort();
			if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
			if (connectTimerRef.current !== null) clearTimeout(connectTimerRef.current);
		};
	}, []);

	const runProbe = useCallback(
		async (overridePorts?: readonly number[]): Promise<void> => {
			probeAbortRef.current?.abort();
			const controller = new AbortController();
			probeAbortRef.current = controller;
			setProbing(true);
			try {
				const next = await probeLocalLinuxDaemon({
					ports: overridePorts ?? ports,
					timeoutMs,
					fetchImpl,
					signal: controller.signal,
				});
				if (!mountedRef.current || controller.signal.aborted) return;
				setResult(next);
				publishLocalRuntimeStatus(next);
			} finally {
				if (mountedRef.current && !controller.signal.aborted) {
					setProbing(false);
				}
			}
		},
		[ports, timeoutMs, fetchImpl],
	);

	useEffect(() => {
		if (!shouldAutoProbe) return;
		void runProbe();
	}, [shouldAutoProbe, runProbe]);

	const handleSavePort = (event: FormEvent): void => {
		event.preventDefault();
		const trimmed = portDraft.trim();
		if (trimmed === "") {
			writeSavedLocalRuntimePort(null);
			setSavedPort(null);
			setPortError(null);
			void runProbe();
			return;
		}
		const parsed = parseLocalRuntimePort(trimmed);
		if (parsed === null) {
			setPortError(t("settings.localLinux.customPortInvalid"));
			return;
		}
		writeSavedLocalRuntimePort(parsed);
		setSavedPort(parsed);
		setPortDraft(String(parsed));
		setPortError(null);
		void runProbe(ports ?? [parsed, ...DEFAULT_LOCAL_RUNTIME_PORTS]);
	};

	const handleResetPort = (): void => {
		writeSavedLocalRuntimePort(null);
		setSavedPort(null);
		setPortDraft("");
		setPortError(null);
		void runProbe();
	};

	const isRunning = result?.status === "running" && result.port !== null && result.url !== null;
	const alreadyConnected = isRunning && isLocalRuntimeLink(currentLink, result.port);

	const handleConnect = (): void => {
		if (!isRunning || !result.url || !onConnect) return;
		setConnecting(true);
		onConnect(result.url, t("settings.localLinux.title"));
		if (connectTimerRef.current !== null) clearTimeout(connectTimerRef.current);
		connectTimerRef.current = setTimeout(() => {
			if (mountedRef.current) setConnecting(false);
		}, 1200);
	};

	const activeCommand = hints.commands.find(entry => entry.id === distro)?.command ?? hints.commands[0]?.command ?? "";

	const handleCopyCommand = async (): Promise<void> => {
		if (!activeCommand) return;
		const ok = await copyToClipboard(activeCommand);
		if (!ok || !mountedRef.current) return;
		setCopied(true);
		if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
		copyTimerRef.current = setTimeout(() => {
			if (mountedRef.current) setCopied(false);
		}, 1800);
	};

	const statusText = probing
		? t("settings.localLinux.statusProbing")
		: isRunning
			? t("settings.localLinux.statusRunningMeta", {
					port: String(result.port),
					latency: String(result.latencyMs ?? 0),
				})
			: t("settings.localLinux.statusOfflineDetail");

	return (
		<div
			className={`lr-panel${compact ? " lr-panel--compact" : ""}`}
			data-runtime-status={probing ? "probing" : (result?.status ?? "idle")}
		>
			{!compact && (
				<section className="lr-hero" aria-label={t("settings.localLinux.title")}>
					<div className="lr-hero-top">
						<div className="lr-hero-identity">
							<span className="lr-hero-badge" aria-hidden="true">
								<Terminal size={24} strokeWidth={2} />
							</span>
							<div className="lr-hero-copy">
								{bare !== true ? (
									<h2 className="lr-hero-title">{t("settings.localLinux.title")}</h2>
								) : (
									<div className="lr-hero-title">{t("settings.localLinux.title")}</div>
								)}
								<div className="lr-status-line" role="status" aria-live="polite">
									<span
										className={`lr-status-dot${
											probing ? " lr-status-dot--probing" : isRunning ? " lr-status-dot--running" : ""
										}`}
										aria-hidden="true"
									/>
									<span className={isRunning && !probing ? "lr-status-text--running" : undefined}>
										{statusText}
									</span>
								</div>
							</div>
						</div>
						<button
							type="button"
							className="lr-refresh-btn"
							disabled={probing}
							onClick={() => void runProbe()}
							aria-label={t("settings.localLinux.refresh")}
						>
							<RefreshCw size={14} className={probing ? "lr-spin" : undefined} aria-hidden="true" />
							<span>{probing ? t("settings.localLinux.refreshing") : t("settings.localLinux.refresh")}</span>
						</button>
					</div>
					<p className="lr-hero-desc">{t("settings.localLinux.heroDesc")}</p>
				</section>
			)}

			<section className="lr-section" aria-labelledby="lr-runtime-heading">
				<h3 id="lr-runtime-heading" className="lr-section-title">
					{t("settings.localLinux.sectionRuntime")}
				</h3>
				<div className="lr-card">
					<div className="lr-row">
						<div className="lr-row-lead">
							<span className="lr-icon-badge" data-tone="connect" aria-hidden="true">
								<Plug size={17} />
							</span>
							<div className="lr-row-copy">
								<span className="lr-row-title">{t("settings.localLinux.oneClickConnect")}</span>
								<span className="lr-row-desc">
									{isRunning
										? t("settings.localLinux.oneClickConnectReady", { port: String(result.port) })
										: t("settings.localLinux.oneClickConnectOffline")}
								</span>
							</div>
						</div>
						<button
							type="button"
							className={`lr-connect-btn${alreadyConnected ? " lr-connect-btn--connected" : ""}`}
							disabled={!isRunning || !onConnect || alreadyConnected}
							onClick={handleConnect}
						>
							{alreadyConnected ? (
								<>
									<Check size={15} aria-hidden="true" />
									<span>{t("settings.localLinux.connectedBadge")}</span>
								</>
							) : connecting ? (
								<span>{t("settings.localLinux.connectingAction")}</span>
							) : (
								<span>{t("settings.localLinux.connectAction")}</span>
							)}
						</button>
					</div>

					<div className="lr-row lr-row--stack">
						<div className="lr-row-lead">
							<span className="lr-icon-badge" data-tone="port" aria-hidden="true">
								<Network size={17} />
							</span>
							<div className="lr-row-copy">
								<span className="lr-row-title">{t("settings.localLinux.customPort")}</span>
								<span className="lr-row-desc">{t("settings.localLinux.customPortHint")}</span>
							</div>
						</div>
						<form className="lr-port-form" onSubmit={handleSavePort}>
							<input
								type="text"
								inputMode="numeric"
								className="lr-port-input"
								value={portDraft}
								onChange={event => {
									setPortDraft(event.target.value);
									if (portError) setPortError(null);
								}}
								placeholder={t("settings.localLinux.customPortPlaceholder")}
								aria-label={t("settings.localLinux.customPort")}
								maxLength={5}
							/>
							<button type="submit" className="lr-action-btn">
								{t("settings.localLinux.customPortApply")}
							</button>
							{savedPort !== null && (
								<button type="button" className="lr-action-btn lr-action-btn--ghost" onClick={handleResetPort}>
									{t("settings.localLinux.customPortReset")}
								</button>
							)}
						</form>
						{portError !== null && (
							<p className="lr-port-error" role="alert">
								{portError}
							</p>
						)}
					</div>

					<div className="lr-row lr-row--stack">
						<div className="lr-cmd-head">
							<div className="lr-row-lead">
								<span className="lr-icon-badge" data-tone="command" aria-hidden="true">
									<Terminal size={17} />
								</span>
								<div className="lr-row-copy">
									<span className="lr-row-title">{t("settings.localLinux.bootstrapTitle")}</span>
									<span className="lr-row-desc">{t("settings.localLinux.bootstrapHint")}</span>
								</div>
							</div>
							<Segmented
								ariaLabel={t("settings.localLinux.bootstrapTitle")}
								value={distro}
								options={[
									{ value: "alpine", label: t("settings.localLinux.distroAlpine") },
									{ value: "debian", label: t("settings.localLinux.distroDebian") },
								]}
								onChange={next => setDistro(next === "debian" ? "debian" : "alpine")}
							/>
						</div>
						<div className="lr-cmd-box">
							<code className="lr-cmd-code">{activeCommand}</code>
							<button
								type="button"
								className={`lr-copy-btn${copied ? " lr-copy-btn--copied" : ""}`}
								onClick={() => void handleCopyCommand()}
							>
								{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
								<span>
									{copied ? t("settings.localLinux.copiedCommand") : t("settings.localLinux.copyCommand")}
								</span>
							</button>
						</div>
					</div>
				</div>
			</section>

			<section className="lr-section" aria-labelledby="lr-platform-heading">
				<h3 id="lr-platform-heading" className="lr-section-title">
					{t("settings.localLinux.sectionPlatform")}
				</h3>
				<div className="lr-card">
					<div className="lr-row">
						<div className="lr-row-lead">
							<span className="lr-icon-badge" data-tone="forward" aria-hidden="true">
								<Link2 size={17} />
							</span>
							<div className="lr-row-copy">
								<span className="lr-row-title">
									{t("settings.localLinux.hostDetected")} · {t(hints.environmentSummaryKey)}
								</span>
								<span className="lr-row-desc">{t(hints.portForwardNoteKey)}</span>
							</div>
						</div>
					</div>
					<div className="lr-row">
						<div className="lr-row-lead">
							<span className="lr-icon-badge" data-tone="harmony" aria-hidden="true">
								<Laptop size={17} />
							</span>
							<div className="lr-row-copy">
								<span className="lr-row-title">{t("settings.localLinux.harmonyGuideTitle")}</span>
								<span className="lr-row-desc">{t("settings.localLinux.harmonyGuideDesc")}</span>
							</div>
						</div>
					</div>
					<div className="lr-row">
						<div className="lr-row-lead">
							<span className="lr-icon-badge" data-tone="android" aria-hidden="true">
								<Smartphone size={17} />
							</span>
							<div className="lr-row-copy">
								<span className="lr-row-title">{t("settings.localLinux.androidGuideTitle")}</span>
								<span className="lr-row-desc">{t("settings.localLinux.androidGuideDesc")}</span>
							</div>
						</div>
					</div>
				</div>
			</section>

			{result !== null && (
				<p className="lr-meta-foot">
					{t("settings.localLinux.probeSummary", { count: String(result.attempts.length) })}
				</p>
			)}
		</div>
	);
}
