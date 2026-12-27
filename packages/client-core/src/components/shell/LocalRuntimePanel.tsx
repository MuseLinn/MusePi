import {
	Activity,
	Check,
	ChevronDown,
	Copy,
	Download,
	ExternalLink,
	Globe,
	HardDrive,
	Laptop,
	Link2,
	Network,
	Play,
	Plug,
	RefreshCw,
	ShieldCheck,
	Smartphone,
	Square,
	Terminal,
	Trash2,
	X,
} from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { useLocale } from "../../i18n/use-locale.js";
import { isNativeShell } from "../../lib/capacitor";
import { copyToClipboard } from "../../lib/electron";
import {
	buildLocalRuntimeWsUrl,
	cancelOnDemandLocalRuntimeDownload,
	DEFAULT_LOCAL_RUNTIME_PORTS,
	detectHostPlatformHints,
	execInLocalRuntime,
	formatRuntimeBytes,
	getLocalRuntimeEnvironment,
	getLocalRuntimeLogs,
	type HostRuntimePlatform,
	installOnDemandLocalRuntime,
	isLocalRuntimeLink,
	type LocalRuntimeEnvironment,
	type LocalRuntimeFetch,
	type LocalRuntimeProbeResult,
	parseLocalRuntimePort,
	probeLocalLinuxDaemon,
	probeLocalRuntimeMirrors,
	publishLocalRuntimeStatus,
	type RuntimeDownloadProgress,
	type RuntimeDownloadStage,
	readSavedLocalRuntimePort,
	removeOnDemandLocalRuntime,
	startOnDemandLocalRuntime,
	stopOnDemandLocalRuntime,
	subscribeLocalRuntimeEvents,
	writeSavedLocalRuntimePort,
} from "../../lib/local-runtime";
import {
	ALPINE_MINIROOTFS_VERSION,
	buildBuiltinRuntimeMirrors,
	DEFAULT_RUNTIME_MANIFEST,
	type MirrorFetch,
	normalizeMirrorUrl,
	type RuntimeMirror,
	type RuntimeMirrorRaceResult,
	type RuntimeMirrorRegion,
	type RuntimeMirrorSelectionMode,
	readCustomMirrorUrl,
	readMirrorSelectionMode,
	readSelectedMirrorId,
	resolveRuntimeMirrors,
	UBUNTU_BASE_VERSION,
	writeCustomMirrorUrl,
	writeMirrorSelectionMode,
	writeSelectedMirrorId,
} from "../../lib/runtime-mirrors";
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
	/** Optional fetch implementation override for loopback probes (primarily for tests). */
	fetchImpl?: LocalRuntimeFetch;
	/** Optional fetch implementation override for mirror race / downloads (primarily for tests). */
	mirrorFetchImpl?: MirrorFetch;
	/** Override automatic mirror probing on mount (primarily for tests). */
	autoProbeMirrors?: boolean;
	/** Optional host platform override (primarily for tests). */
	platformOverride?: HostRuntimePlatform;
}

const STAGE_ORDER: readonly RuntimeDownloadStage[] = ["probing", "downloading", "verifying", "ready"];
const PROOT_STAGE_ORDER: readonly RuntimeDownloadStage[] = [
	"probing",
	"downloading",
	"verifying",
	"extracting",
	"ready",
];
const SELF_CHECK_COMMAND =
	'uname -a && (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || cat /etc/alpine-release 2>/dev/null) && id';
const MAX_VISIBLE_LOG_LINES = 200;

function stageRank(stage: RuntimeDownloadStage, includeExtract: boolean): number {
	if (stage === "probing") return 0;
	if (stage === "downloading") return 1;
	if (stage === "verifying") return 2;
	if (stage === "extracting") return includeExtract ? 3 : 2;
	if (stage === "ready") return includeExtract ? 4 : 3;
	return -1;
}

function mirrorLabel(mirror: RuntimeMirror | null | undefined, fallbackId?: string | null): string {
	if (mirror) return t(mirror.labelKey);
	if (fallbackId) {
		const builtin =
			DEFAULT_RUNTIME_MANIFEST.mirrors.find(entry => entry.id === fallbackId) ??
			buildBuiltinRuntimeMirrors("aarch64").find(entry => entry.id === fallbackId);
		if (builtin) return t(builtin.labelKey);
		if (fallbackId === "custom") return t("shell.localRuntime.mirrorNameCustom");
		return fallbackId;
	}
	return t("shell.localRuntime.mirrorNameGithub");
}

function regionLabel(region: RuntimeMirrorRegion): string {
	if (region === "china") return t("shell.localRuntime.mirrorRegionChina");
	if (region === "custom") return t("shell.localRuntime.mirrorRegionCustom");
	return t("shell.localRuntime.mirrorRegionGlobal");
}

/**
 * Code Workbench / Local Linux Runtime detail surface.
 *
 * Combines:
 * 1. Opt-in On-Demand Local Runtime deployment (~85 MB Alpine aarch64 rootfs +
 *    MusePi daemon bundle) with smart multi-mirror latency racing, custom URL
 *    support, streaming progress + SHA-256 verification, and 1-tap uninstall.
 * 2. Live `127.0.0.1` loopback daemon probe, zero-config 1-click Local Connect,
 *    custom loopback port persistence, copyable Alpine/Debian bootstrap
 *    commands, and concise platform port-forwarding guidance.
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
	mirrorFetchImpl,
	autoProbeMirrors,
	platformOverride,
}: LocalRuntimePanelProps): ReactNode {
	useLocale();

	// ── Loopback probe state ────────────────────────────────────────────────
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

	// ── On-demand runtime & mirror state ────────────────────────────────────
	const [runtimeEnv, setRuntimeEnv] = useState<LocalRuntimeEnvironment | null>(null);
	const [mirrorMode, setMirrorMode] = useState<RuntimeMirrorSelectionMode>(() => readMirrorSelectionMode());
	const [selectedMirrorId, setSelectedMirrorId] = useState<string | null>(() => readSelectedMirrorId());
	const [customUrl, setCustomUrl] = useState<string | null>(() => readCustomMirrorUrl());
	const [customUrlDraft, setCustomUrlDraft] = useState<string>(() => readCustomMirrorUrl() ?? "");
	const [customUrlError, setCustomUrlError] = useState<string | null>(null);
	const [mirrorExpanded, setMirrorExpanded] = useState(false);
	const shouldAutoProbeMirrors =
		!compact &&
		(autoProbeMirrors ??
			(autoProbe &&
				(mirrorFetchImpl !== undefined ||
					isNativeShell() ||
					(typeof window !== "undefined" && window.location?.href !== "about:blank"))));
	const [probingMirrors, setProbingMirrors] = useState<boolean>(shouldAutoProbeMirrors);
	const [mirrorRace, setMirrorRace] = useState<RuntimeMirrorRaceResult | null>(null);
	const [downloadStage, setDownloadStage] = useState<RuntimeDownloadStage>("idle");
	const [downloadProgress, setDownloadProgress] = useState<RuntimeDownloadProgress | null>(null);
	const [downloadError, setDownloadError] = useState<string | null>(null);
	const [fallbackDownloadUrl, setFallbackDownloadUrl] = useState<string | null>(null);
	const [statusNotice, setStatusNotice] = useState<string | null>(null);
	const [removing, setRemoving] = useState(false);
	const [lifecycleBusy, setLifecycleBusy] = useState<"starting" | "stopping" | "checking" | null>(null);
	const [runtimeLogs, setRuntimeLogs] = useState<string[]>([]);

	const appendLogLines = useCallback((lines: readonly string[]): void => {
		if (lines.length === 0) return;
		setRuntimeLogs(prev => {
			const next = [...prev, ...lines];
			return next.length > MAX_VISIBLE_LOG_LINES ? next.slice(next.length - MAX_VISIBLE_LOG_LINES) : next;
		});
	}, []);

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
	const mirrorAbortRef = useRef<AbortController | null>(null);
	const downloadAbortRef = useRef<AbortController | null>(null);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const connectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			probeAbortRef.current?.abort();
			mirrorAbortRef.current?.abort();
			downloadAbortRef.current?.abort();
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

	// Load on-demand runtime environment metadata when rendered in full mode.
	useEffect(() => {
		if (compact) return;
		let alive = true;
		void getLocalRuntimeEnvironment().then(env => {
			if (!alive || !mountedRef.current) return;
			setRuntimeEnv(env);
			if (env.installed) setDownloadStage("ready");
		});
		return () => {
			alive = false;
		};
	}, [compact]);

	const prootBundled = runtimeEnv?.prootBundled === true;
	const rootfsExtracted = runtimeEnv?.rootfsExtracted === true;
	const runtimeArch = prootBundled ? runtimeEnv?.arch : undefined;
	const candidateMirrors = useMemo(
		() => resolveRuntimeMirrors({ mode: mirrorMode, customUrl, ...(runtimeArch ? { arch: runtimeArch } : {}) }),
		[mirrorMode, customUrl, runtimeArch],
	);

	// Load initial logs and subscribe to native PRoot runtime events.
	useEffect(() => {
		if (compact || !prootBundled) return;
		let alive = true;
		if (rootfsExtracted) {
			void getLocalRuntimeLogs(120).then(lines => {
				if (alive && mountedRef.current && lines.length > 0) {
					setRuntimeLogs(lines.slice(-MAX_VISIBLE_LOG_LINES));
				}
			});
		}
		const unsubscribe = subscribeLocalRuntimeEvents({
			onLog: event => {
				if (mountedRef.current && event.line) appendLogLines([event.line]);
			},
			onStateChanged: event => {
				if (!mountedRef.current) return;
				setRuntimeEnv(prev =>
					prev
						? {
								...prev,
								running: event.running,
								...(event.pid !== undefined ? { pid: event.pid } : {}),
								...(event.port !== undefined ? { port: event.port } : {}),
								...(event.alpineRelease !== undefined ? { alpineRelease: event.alpineRelease } : {}),
							}
						: prev,
				);
				if (event.running) {
					void getLocalRuntimeEnvironment().then(fresh => {
						if (mountedRef.current) setRuntimeEnv(prev => (prev ? { ...prev, ...fresh, running: true } : fresh));
					});
					void runProbe();
					setTimeout(() => {
						if (mountedRef.current) void runProbe();
					}, 3000);
				}
			},
		});
		return () => {
			alive = false;
			unsubscribe();
		};
	}, [compact, prootBundled, rootfsExtracted, appendLogLines, runProbe]);

	const runMirrorRace = useCallback(
		async (overrideMirrors?: readonly RuntimeMirror[]): Promise<RuntimeMirrorRaceResult | null> => {
			mirrorAbortRef.current?.abort();
			const controller = new AbortController();
			mirrorAbortRef.current = controller;
			setProbingMirrors(true);
			try {
				const next = await probeLocalRuntimeMirrors({
					mirrors: overrideMirrors ?? candidateMirrors,
					fetchImpl: mirrorFetchImpl,
					signal: controller.signal,
				});
				if (!mountedRef.current || controller.signal.aborted) return null;
				setMirrorRace(next);
				return next;
			} finally {
				if (mountedRef.current && !controller.signal.aborted) {
					setProbingMirrors(false);
				}
			}
		},
		[candidateMirrors, mirrorFetchImpl],
	);

	useEffect(() => {
		if (!shouldAutoProbeMirrors) return;
		void runMirrorRace();
	}, [shouldAutoProbeMirrors, runMirrorRace]);

	const activeMirrorProbe = useMemo(() => {
		if (!mirrorRace) return null;
		if (mirrorMode === "custom") {
			return mirrorRace.ranked.find(entry => entry.mirror.id === "custom") ?? mirrorRace.recommended;
		}
		if (selectedMirrorId) {
			const explicit = mirrorRace.ranked.find(entry => entry.mirror.id === selectedMirrorId);
			if (explicit) return explicit;
		}
		if (mirrorMode === "global" || mirrorMode === "china") {
			const regionFastest = mirrorRace.ranked.find(entry => entry.ok && entry.mirror.region === mirrorMode);
			if (regionFastest) return regionFastest;
			const regionAny = mirrorRace.ranked.find(entry => entry.mirror.region === mirrorMode);
			if (regionAny) return regionAny;
		}
		return mirrorRace.recommended ?? mirrorRace.ranked[0] ?? null;
	}, [mirrorRace, mirrorMode, selectedMirrorId]);

	const orderedDownloadChain = useMemo((): RuntimeMirror[] => {
		const base = mirrorRace?.fallbackChain ?? candidateMirrors;
		const preferredId = mirrorMode === "custom" ? "custom" : selectedMirrorId;
		if (!preferredId) {
			if (mirrorMode === "global" || mirrorMode === "china") {
				const preferredRegion = base.filter(m => m.region === mirrorMode);
				const rest = base.filter(m => m.region !== mirrorMode);
				return [...preferredRegion, ...rest];
			}
			return [...base];
		}
		const chosen = base.find(m => m.id === preferredId);
		if (!chosen) return [...base];
		return [chosen, ...base.filter(m => m.id !== preferredId)];
	}, [mirrorRace, candidateMirrors, mirrorMode, selectedMirrorId]);

	const activeMirror = activeMirrorProbe?.mirror ?? orderedDownloadChain[0] ?? DEFAULT_RUNTIME_MANIFEST.mirrors[0]!;

	const handleSelectMirrorMode = (nextMode: RuntimeMirrorSelectionMode): void => {
		setMirrorMode(nextMode);
		writeMirrorSelectionMode(nextMode);
		if (nextMode !== "custom") {
			setSelectedMirrorId(null);
			writeSelectedMirrorId(null);
		}
		const nextCandidates = resolveRuntimeMirrors({
			mode: nextMode,
			customUrl,
			...(runtimeArch ? { arch: runtimeArch } : {}),
		});
		if (mirrorRace || shouldAutoProbeMirrors) {
			void runMirrorRace(nextCandidates);
		}
	};

	const handlePickMirror = (mirrorId: string): void => {
		setSelectedMirrorId(mirrorId);
		writeSelectedMirrorId(mirrorId);
		if (mirrorId === "custom") {
			setMirrorMode("custom");
			writeMirrorSelectionMode("custom");
		}
	};

	const handleSaveCustomMirror = (event: FormEvent): void => {
		event.preventDefault();
		const trimmed = customUrlDraft.trim();
		if (trimmed === "") {
			writeCustomMirrorUrl(null);
			setCustomUrl(null);
			setCustomUrlError(null);
			if (mirrorMode === "custom") {
				setMirrorMode("auto");
				writeMirrorSelectionMode("auto");
			}
			return;
		}
		const normalized = normalizeMirrorUrl(trimmed);
		if (!normalized) {
			setCustomUrlError(t("shell.localRuntime.customMirrorInvalid"));
			return;
		}
		writeCustomMirrorUrl(normalized);
		setCustomUrl(normalized);
		setCustomUrlDraft(normalized);
		setCustomUrlError(null);
		setMirrorMode("custom");
		writeMirrorSelectionMode("custom");
		setSelectedMirrorId("custom");
		writeSelectedMirrorId("custom");
		void runMirrorRace(
			resolveRuntimeMirrors({
				mode: "custom",
				customUrl: normalized,
				...(runtimeArch ? { arch: runtimeArch } : {}),
			}),
		);
	};

	const handleClearCustomMirror = (): void => {
		writeCustomMirrorUrl(null);
		setCustomUrl(null);
		setCustomUrlDraft("");
		setCustomUrlError(null);
		setMirrorMode("auto");
		writeMirrorSelectionMode("auto");
		setSelectedMirrorId(null);
		writeSelectedMirrorId(null);
	};

	const isDeploying =
		downloadStage === "probing" ||
		downloadStage === "downloading" ||
		downloadStage === "verifying" ||
		downloadStage === "extracting";

	const handleStartInstall = async (): Promise<void> => {
		if (isDeploying) return;
		downloadAbortRef.current?.abort();
		const controller = new AbortController();
		downloadAbortRef.current = controller;
		setDownloadError(null);
		setFallbackDownloadUrl(null);
		setStatusNotice(null);
		setDownloadStage("probing");
		setDownloadProgress({
			stage: "probing",
			bytesReceived: 0,
			totalBytes: DEFAULT_RUNTIME_MANIFEST.expectedBytes,
			mirrorId: activeMirror.id,
			mirrorUrl: activeMirror.url,
		});

		let chain = orderedDownloadChain;
		if (!mirrorRace) {
			const raced = await runMirrorRace();
			if (!mountedRef.current || controller.signal.aborted) return;
			if (raced && raced.fallbackChain.length > 0) {
				chain = raced.fallbackChain;
			}
		}

		setDownloadStage("downloading");
		const outcome = await installOnDemandLocalRuntime({
			mirrors: chain,
			...(runtimeArch ? { arch: runtimeArch } : { manifest: DEFAULT_RUNTIME_MANIFEST }),
			signal: controller.signal,
			fetchImpl: mirrorFetchImpl,
			onProgress: progress => {
				if (!mountedRef.current || controller.signal.aborted) return;
				setDownloadStage(progress.stage);
				setDownloadProgress(progress);
			},
		});

		if (!mountedRef.current) return;
		if (outcome.ok) {
			setRuntimeEnv(outcome.environment);
			setDownloadStage("ready");
			setDownloadProgress({
				stage: "ready",
				bytesReceived: outcome.environment.installedBytes || DEFAULT_RUNTIME_MANIFEST.expectedBytes,
				totalBytes: outcome.environment.installedBytes || DEFAULT_RUNTIME_MANIFEST.expectedBytes,
				mirrorId: outcome.mirror.id,
				mirrorUrl: outcome.mirror.url,
			});
			return;
		}

		if (outcome.aborted) {
			setDownloadStage("cancelled");
			setStatusNotice(t("shell.localRuntime.downloadCancelled"));
			return;
		}

		setDownloadStage("error");
		setDownloadError(t("shell.localRuntime.downloadFailed", { reason: outcome.error }));
		setFallbackDownloadUrl(outcome.fallbackUrl ?? chain[0]?.url ?? null);
	};

	const handleCancelInstall = async (): Promise<void> => {
		downloadAbortRef.current?.abort();
		await cancelOnDemandLocalRuntimeDownload();
		if (!mountedRef.current) return;
		setDownloadStage("cancelled");
		setStatusNotice(t("shell.localRuntime.downloadCancelled"));
	};

	const handleUninstall = async (): Promise<void> => {
		if (removing) return;
		setRemoving(true);
		setDownloadError(null);
		try {
			const res = await removeOnDemandLocalRuntime();
			if (!mountedRef.current) return;
			const nextEnv = await getLocalRuntimeEnvironment();
			if (!mountedRef.current) return;
			setRuntimeEnv(nextEnv);
			setDownloadStage("idle");
			setDownloadProgress(null);
			setRuntimeLogs([]);
			setStatusNotice(t("shell.localRuntime.removedNotice", { size: formatRuntimeBytes(res.freedBytes) }));
		} finally {
			if (mountedRef.current) setRemoving(false);
		}
	};

	const handleToggleProotRuntime = async (): Promise<void> => {
		if (lifecycleBusy !== null) return;
		setDownloadError(null);
		setStatusNotice(null);
		const currentlyRunning = runtimeEnv?.running === true;
		setLifecycleBusy(currentlyRunning ? "stopping" : "starting");
		try {
			if (currentlyRunning) {
				const res = await stopOnDemandLocalRuntime();
				if (!mountedRef.current) return;
				if (!res.ok) {
					setDownloadError(t("settings.localLinux.runtimeStopFailed", { reason: res.error ?? "stop_failed" }));
					return;
				}
				setRuntimeEnv(prev => (prev ? { ...prev, running: false, pid: null } : prev));
				void runProbe();
				return;
			}
			const targetPort = savedPort ?? runtimeEnv?.port ?? DEFAULT_LOCAL_RUNTIME_PORTS[0];
			const res = await startOnDemandLocalRuntime({
				port: targetPort,
				mirrorId: runtimeEnv?.mirrorId ?? activeMirror.id,
			});
			if (!mountedRef.current) return;
			if (!res.ok) {
				setDownloadError(t("settings.localLinux.runtimeStartFailed", { reason: res.error ?? "start_failed" }));
				return;
			}
			setRuntimeEnv(prev => (prev ? { ...prev, running: true, pid: res.pid, port: res.port ?? targetPort } : prev));
			const refreshedLogs = await getLocalRuntimeLogs(120);
			if (mountedRef.current && refreshedLogs.length > 0) {
				setRuntimeLogs(refreshedLogs.slice(-MAX_VISIBLE_LOG_LINES));
			}
			void getLocalRuntimeEnvironment().then(fresh => {
				if (mountedRef.current) setRuntimeEnv(prev => (prev ? { ...prev, ...fresh, running: true } : fresh));
			});
			void runProbe();
			setTimeout(() => {
				if (mountedRef.current) void runProbe();
			}, 3000);
		} finally {
			if (mountedRef.current) setLifecycleBusy(null);
		}
	};

	const handleRunSelfCheck = async (): Promise<void> => {
		if (lifecycleBusy !== null) return;
		setDownloadError(null);
		setLifecycleBusy("checking");
		try {
			const res = await execInLocalRuntime(SELF_CHECK_COMMAND);
			if (!mountedRef.current) return;
			if (!res.ok) {
				const errLine = res.output || res.error || "exec_failed";
				appendLogLines([`$ ${SELF_CHECK_COMMAND}`, errLine]);
				setDownloadError(t("settings.localLinux.selfCheckFailed", { reason: res.error ?? "exec_failed" }));
				return;
			}
			appendLogLines([`$ ${SELF_CHECK_COMMAND}`, ...res.output.split(/\r?\n/).filter(Boolean)]);
		} finally {
			if (mountedRef.current) setLifecycleBusy(null);
		}
	};

	// ── Port & command handlers ─────────────────────────────────────────────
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
		const connectLink =
			result.service === "musepi-daemon" || result.wsUrl
				? buildLocalRuntimeWsUrl(result, runtimeEnv?.daemonToken)
				: result.url;
		onConnect(connectLink, t("settings.localLinux.title"));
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

	const mirrorBadgeText = probingMirrors
		? t("shell.localRuntime.probingMirrors")
		: activeMirrorProbe?.ok && activeMirrorProbe.latencyMs !== null
			? mirrorMode === "auto" && !selectedMirrorId
				? t("shell.localRuntime.autoSelected", {
						mirror: mirrorLabel(activeMirrorProbe.mirror),
						latency: String(activeMirrorProbe.latencyMs),
					})
				: t("shell.localRuntime.selectedMirror", {
						mirror: mirrorLabel(activeMirrorProbe.mirror),
						latency: String(activeMirrorProbe.latencyMs),
					})
			: mirrorRace && !mirrorRace.recommended
				? t("shell.localRuntime.mirrorsUnavailable")
				: t("shell.localRuntime.autoSelectedPending", { mirror: mirrorLabel(activeMirror) });

	const progressPct = useMemo(() => {
		if (downloadStage === "ready") return 100;
		if (downloadStage === "verifying" || downloadStage === "extracting") return 96;
		if (!downloadProgress || downloadProgress.totalBytes <= 0) return downloadStage === "probing" ? 6 : 12;
		return Math.max(4, Math.min(95, Math.round((downloadProgress.bytesReceived / downloadProgress.totalBytes) * 95)));
	}, [downloadStage, downloadProgress]);

	const includeExtractStage = prootBundled || downloadStage === "extracting";
	const activeStages = includeExtractStage ? PROOT_STAGE_ORDER : STAGE_ORDER;
	const currentStageIndex = stageRank(downloadStage, includeExtractStage);
	const isInstalled = Boolean(runtimeEnv?.installed) || (prootBundled && rootfsExtracted);
	const prootRunning = prootBundled && runtimeEnv?.running === true;
	const prootPort = runtimeEnv?.port ?? result?.port ?? savedPort ?? DEFAULT_LOCAL_RUNTIME_PORTS[0];
	const prootAbi = runtimeEnv?.arch === "x86_64" ? "x86_64" : "arm64-v8a";
	const distroLabel =
		runtimeEnv?.distroName?.trim() ||
		(runtimeEnv?.distroRelease?.trim() ? `Ubuntu ${runtimeEnv.distroRelease.trim()}` : null) ||
		(runtimeEnv?.alpineRelease?.trim() ? `Alpine ${runtimeEnv.alpineRelease.trim()}` : null) ||
		(prootBundled ? `Ubuntu ${UBUNTU_BASE_VERSION}` : `Alpine ${ALPINE_MINIROOTFS_VERSION}`);
	const displayPort = result?.port ?? savedPort ?? DEFAULT_LOCAL_RUNTIME_PORTS[0];
	const prootStatusKind = isRunning && result?.service ? "daemon-online" : prootRunning ? "running" : "stopped";
	const prootStatusText =
		prootStatusKind === "daemon-online"
			? t("settings.localLinux.statusDaemonOnline")
			: prootStatusKind === "running"
				? t("settings.localLinux.statusProotRunning", {
						release: distroLabel,
						port: String(prootPort),
					})
				: t("settings.localLinux.statusProotReadyStopped");
	const installPathText = runtimeEnv?.runtimeDir?.trim() || t("shell.localRuntime.factInstallPathDefault");
	const sizeFactText =
		isInstalled && runtimeEnv && runtimeEnv.installedBytes > 0
			? `${t("settings.localLinux.rootfsVerifiedNote")} · ${formatRuntimeBytes(runtimeEnv.installedBytes)}`
			: isDeploying && downloadProgress
				? t("shell.localRuntime.progressDetail", {
						received: formatRuntimeBytes(downloadProgress.bytesReceived),
						total: formatRuntimeBytes(downloadProgress.totalBytes || DEFAULT_RUNTIME_MANIFEST.expectedBytes),
						mirror: mirrorLabel(activeMirror, downloadProgress.mirrorId),
					})
				: t("shell.localRuntime.factSizePending", {
						size: formatRuntimeBytes(DEFAULT_RUNTIME_MANIFEST.expectedBytes),
					});
	const normalizedSha = runtimeEnv?.sha256?.trim() ?? "";
	const shaFactText =
		downloadStage === "verifying"
			? t("shell.localRuntime.factShaVerifying")
			: isInstalled && normalizedSha.length >= 12
				? t("shell.localRuntime.factShaVerified", {
						digest: `${normalizedSha.slice(0, 8)}…${normalizedSha.slice(-6)}`,
					})
				: isInstalled
					? t("shell.localRuntime.factShaUnpinned")
					: t("shell.localRuntime.factShaPending");
	const loopbackFactText = isRunning
		? t("settings.localLinux.daemonRunningHonest", { port: String(displayPort) })
		: t("shell.localRuntime.factLoopbackValue", { port: String(displayPort) });

	const editionLabeling = (
		<div
			className={`lr-edition-block${compact ? " lr-edition-block--compact" : ""}`}
			data-runtime-edition-block="true"
		>
			<div className="lr-edition-strip">
				<span className="lr-edition-badge" data-runtime-edition="android-mobile">
					<Smartphone size={12} aria-hidden="true" />
					<span>{t("shell.localRuntime.editionBadge")}</span>
				</span>
				<span className="lr-edition-pill" data-runtime-spec="alpine">
					{t("shell.localRuntime.editionSpec")}
				</span>
				<span className="lr-edition-pill lr-edition-pill--fallback" data-runtime-fallback="termux">
					{t("shell.localRuntime.termuxFallbackBadge")}
				</span>
			</div>
			<p className="lr-edition-note" data-runtime-distinction="true">
				{t("shell.localRuntime.editionDistinction")}
			</p>
		</div>
	);

	return (
		<div
			className={`lr-panel${compact ? " lr-panel--compact" : ""}`}
			data-runtime-status={probing ? "probing" : (result?.status ?? "idle")}
		>
			{compact && editionLabeling}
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
					{editionLabeling}
				</section>
			)}

			{!compact && (
				<section className="lr-section" aria-labelledby="lr-ondemand-heading" data-ondemand-runtime="true">
					<h3 id="lr-ondemand-heading" className="lr-section-title">
						{t("shell.localRuntime.onDemandTitle")}
					</h3>
					<div className="lr-card">
						<div className="lr-row lr-row--stack">
							<div className="lr-ondemand-head">
								<div className="lr-row-lead">
									<span className="lr-icon-badge" data-tone="deploy" aria-hidden="true">
										<HardDrive size={17} />
									</span>
									<div className="lr-row-copy">
										<span className="lr-row-title">{t("shell.localRuntime.onDemandTitle")}</span>
										<span className="lr-row-desc">{t("shell.localRuntime.onDemandDesc")}</span>
									</div>
								</div>
								<div className="lr-mirror-actions">
									{prootBundled && (
										<span className="lr-env-chip" data-proot-bundled="true">
											<ShieldCheck size={12} aria-hidden="true" />
											<span>{t("settings.localLinux.prootReadyBadge", { abi: prootAbi })}</span>
										</span>
									)}
									{runtimeEnv?.avfSupported && runtimeEnv.apiLevel !== null && (
										<span className="lr-env-chip">
											<ShieldCheck size={12} aria-hidden="true" />
											<span>
												{t("shell.localRuntime.avfReadyBadge", { api: String(runtimeEnv.apiLevel) })}
											</span>
										</span>
									)}
								</div>
							</div>

							<div className="lr-facts-grid" data-runtime-facts="true">
								<div className="lr-fact-cell" data-runtime-fact="install-path">
									<span className="lr-fact-label">{t("shell.localRuntime.factInstallPathLabel")}</span>
									<code className="lr-fact-value lr-fact-value--mono" data-selectable="true">
										{installPathText}
									</code>
								</div>
								<div className="lr-fact-cell" data-runtime-fact="bundle-size">
									<span className="lr-fact-label">{t("shell.localRuntime.factSizeLabel")}</span>
									<span className="lr-fact-value">{sizeFactText}</span>
								</div>
								<div className="lr-fact-cell" data-runtime-fact="sha256">
									<span className="lr-fact-label">{t("shell.localRuntime.factShaLabel")}</span>
									<span className="lr-fact-value">{shaFactText}</span>
								</div>
								<div className="lr-fact-cell" data-runtime-fact="loopback">
									<span className="lr-fact-label">{t("settings.localLinux.daemonStatusTitle")}</span>
									<code className="lr-fact-value lr-fact-value--mono" data-selectable="true">
										{loopbackFactText}
									</code>
								</div>
							</div>

							<div className="lr-mirror-bar">
								<div className="lr-mirror-pill" data-mirror-status={activeMirrorProbe?.ok ? "ok" : "pending"}>
									<Globe size={13} aria-hidden="true" />
									<span>{mirrorBadgeText}</span>
								</div>
								<div className="lr-mirror-actions">
									<button
										type="button"
										className="lr-action-btn lr-action-btn--ghost"
										disabled={probingMirrors || isDeploying}
										onClick={() => void runMirrorRace()}
									>
										<RefreshCw
											size={13}
											className={probingMirrors ? "lr-spin" : undefined}
											aria-hidden="true"
										/>
										<span>{t("shell.localRuntime.retestMirrors")}</span>
									</button>
									<button
										type="button"
										className="lr-action-btn lr-action-btn--ghost"
										aria-expanded={mirrorExpanded}
										onClick={() => setMirrorExpanded(prev => !prev)}
									>
										<span>{t("shell.localRuntime.mirrorSelectorToggle")}</span>
										<ChevronDown
											size={14}
											className={`lr-chevron${mirrorExpanded ? " lr-chevron--open" : ""}`}
											aria-hidden="true"
										/>
									</button>
								</div>
							</div>

							{mirrorExpanded && (
								<div className="lr-mirror-drawer" data-mirror-drawer="true">
									<Segmented
										ariaLabel={t("shell.localRuntime.mirrorSelectorToggle")}
										value={mirrorMode}
										options={[
											{ value: "auto", label: t("shell.localRuntime.mirrorModeAuto") },
											{ value: "global", label: t("shell.localRuntime.mirrorModeGlobal") },
											{ value: "china", label: t("shell.localRuntime.mirrorModeChina") },
											{ value: "custom", label: t("shell.localRuntime.mirrorModeCustom") },
										]}
										onChange={next => handleSelectMirrorMode(next as RuntimeMirrorSelectionMode)}
									/>

									<div
										className="lr-mirror-list"
										role="radiogroup"
										aria-label={t("shell.localRuntime.mirrorSelectorToggle")}
									>
										{(
											mirrorRace?.ranked ??
											candidateMirrors.map(mirror => ({ mirror, ok: false, latencyMs: null }))
										).map(entry => {
											const isChosen = activeMirror.id === entry.mirror.id;
											return (
												<button
													key={entry.mirror.id}
													type="button"
													role="radio"
													aria-checked={isChosen}
													className={`lr-mirror-option${isChosen ? " lr-mirror-option--active" : ""}`}
													onClick={() => handlePickMirror(entry.mirror.id)}
												>
													<span className="lr-mirror-option-main">
														<span className="lr-mirror-option-name">{mirrorLabel(entry.mirror)}</span>
														<span className="lr-mirror-region-tag">
															{regionLabel(entry.mirror.region)}
														</span>
													</span>
													<span
														className={`lr-mirror-latency${
															entry.ok ? " lr-mirror-latency--ok" : " lr-mirror-latency--down"
														}`}
													>
														{entry.ok && entry.latencyMs !== null
															? t("shell.localRuntime.mirrorLatencyMs", {
																	latency: String(entry.latencyMs),
																})
															: mirrorRace
																? t("shell.localRuntime.mirrorUnreachable")
																: "—"}
													</span>
												</button>
											);
										})}
									</div>

									<form className="lr-custom-mirror-form" onSubmit={handleSaveCustomMirror}>
										<input
											type="url"
											className="lr-custom-mirror-input"
											value={customUrlDraft}
											onChange={event => {
												setCustomUrlDraft(event.target.value);
												if (customUrlError) setCustomUrlError(null);
											}}
											placeholder={t("shell.localRuntime.customMirrorPlaceholder")}
											aria-label={t("shell.localRuntime.mirrorModeCustom")}
										/>
										<button type="submit" className="lr-action-btn">
											{t("shell.localRuntime.customMirrorSave")}
										</button>
										{customUrl !== null && (
											<button
												type="button"
												className="lr-action-btn lr-action-btn--ghost"
												onClick={handleClearCustomMirror}
											>
												{t("shell.localRuntime.customMirrorClear")}
											</button>
										)}
									</form>
									{customUrlError !== null && (
										<p className="lr-port-error" role="alert">
											{customUrlError}
										</p>
									)}
								</div>
							)}

							{isDeploying && (
								<div className="lr-progress-box" data-download-stage={downloadStage}>
									<div className="lr-stage-steps" aria-live="polite">
										{activeStages.map((stage, idx) => {
											const done = currentStageIndex > idx;
											const active = currentStageIndex === idx;
											const stageLabel =
												stage === "probing"
													? t("shell.localRuntime.stageProbe")
													: stage === "downloading"
														? t("shell.localRuntime.stageDownload")
														: stage === "verifying"
															? t("shell.localRuntime.stageVerify")
															: stage === "extracting"
																? t("settings.localLinux.stageExtract")
																: t("shell.localRuntime.stageReady");
											return (
												<span
													key={stage}
													className={`lr-stage-step${done ? " lr-stage-step--done" : active ? " lr-stage-step--active" : ""}`}
												>
													{stageLabel}
												</span>
											);
										})}
									</div>

									<div
										className="lr-progress-track"
										role="progressbar"
										aria-valuemin={0}
										aria-valuemax={100}
										aria-valuenow={progressPct}
									>
										<span className="lr-progress-fill" style={{ width: `${progressPct}%` }} />
									</div>

									<div className="lr-progress-foot">
										<span className="lr-progress-meta">
											{t("shell.localRuntime.progressDetail", {
												received: formatRuntimeBytes(downloadProgress?.bytesReceived ?? 0),
												total: formatRuntimeBytes(
													downloadProgress?.totalBytes || DEFAULT_RUNTIME_MANIFEST.expectedBytes,
												),
												mirror: mirrorLabel(activeMirror, downloadProgress?.mirrorId),
											})}
										</span>
										<button
											type="button"
											className="lr-action-btn lr-action-btn--ghost"
											onClick={() => void handleCancelInstall()}
										>
											<X size={13} aria-hidden="true" />
											<span>{t("shell.localRuntime.cancelDownload")}</span>
										</button>
									</div>
								</div>
							)}

							{isInstalled && !isDeploying && prootBundled && rootfsExtracted && (
								<div className="lr-installed-bar" data-runtime-installed="true" data-proot-runtime="true">
									<div className="lr-installed-meta">
										<span className="lr-installed-badge" data-proot-status={prootStatusKind}>
											<Check size={14} aria-hidden="true" />
											<span>{prootStatusText}</span>
										</span>
										{runtimeEnv?.mirrorId && (
											<span className="lr-installed-source">
												{t("shell.localRuntime.installedSource", {
													mirror: mirrorLabel(null, runtimeEnv.mirrorId),
												})}
											</span>
										)}
									</div>
									<div className="lr-proot-row">
										<button
											type="button"
											className="lr-deploy-btn"
											data-proot-toggle="true"
											disabled={lifecycleBusy !== null}
											onClick={() => void handleToggleProotRuntime()}
										>
											{prootRunning ? (
												<Square size={14} aria-hidden="true" />
											) : (
												<Play size={14} aria-hidden="true" />
											)}
											<span>
												{lifecycleBusy === "starting"
													? t("settings.localLinux.startingRuntime")
													: lifecycleBusy === "stopping"
														? t("settings.localLinux.stoppingRuntime")
														: prootRunning
															? t("settings.localLinux.stopRuntime")
															: t("settings.localLinux.startRuntime")}
											</span>
										</button>
										<button
											type="button"
											className="lr-action-btn"
											data-proot-self-check="true"
											disabled={lifecycleBusy !== null}
											onClick={() => void handleRunSelfCheck()}
										>
											<Activity size={14} aria-hidden="true" />
											<span>
												{lifecycleBusy === "checking"
													? t("settings.localLinux.selfCheckRunning")
													: t("settings.localLinux.selfCheckAction")}
											</span>
										</button>
										<button
											type="button"
											className="lr-action-btn lr-action-btn--danger"
											disabled={removing || lifecycleBusy !== null}
											onClick={() => void handleUninstall()}
										>
											<Trash2 size={14} aria-hidden="true" />
											<span>{t("shell.localRuntime.uninstallAction")}</span>
										</button>
									</div>
									<div className="lr-row-copy" style={{ width: "100%" }}>
										<span className="lr-fact-label">{t("settings.localLinux.logsTitle")}</span>
										<pre className="lr-log-box" data-proot-logs="true">
											{runtimeLogs.length > 0 ? runtimeLogs.join("\n") : t("settings.localLinux.logsEmpty")}
										</pre>
									</div>
								</div>
							)}

							{isInstalled && !isDeploying && !(prootBundled && rootfsExtracted) && (
								<div className="lr-installed-bar" data-runtime-installed="true">
									<div className="lr-installed-meta">
										<span className="lr-installed-badge" data-runtime-archive-verified="true">
											<Check size={14} aria-hidden="true" />
											<span>
												{t("settings.localLinux.rootfsVerifiedNote")} (
												{formatRuntimeBytes(runtimeEnv?.installedBytes ?? 0)})
											</span>
										</span>
										{!prootBundled && (
											<span className="lr-installed-source" data-runtime-daemon-note="true">
												{isRunning
													? t("settings.localLinux.daemonRunningHonest", { port: String(displayPort) })
													: t("settings.localLinux.daemonNoProotHint")}
											</span>
										)}
										{runtimeEnv?.mirrorId && (
											<span className="lr-installed-source">
												{t("shell.localRuntime.installedSource", {
													mirror: mirrorLabel(null, runtimeEnv.mirrorId),
												})}
											</span>
										)}
									</div>
									<button
										type="button"
										className="lr-action-btn lr-action-btn--danger"
										disabled={removing}
										onClick={() => void handleUninstall()}
									>
										<Trash2 size={14} aria-hidden="true" />
										<span>{t("shell.localRuntime.uninstallAction")}</span>
									</button>
								</div>
							)}

							{!isInstalled && !isDeploying && (
								<div className="lr-deploy-cta-row">
									<button type="button" className="lr-deploy-btn" onClick={() => void handleStartInstall()}>
										<Download size={15} aria-hidden="true" />
										<span>
											{downloadStage === "error"
												? t("shell.localRuntime.retryDownload")
												: prootBundled
													? t("settings.localLinux.deployLocalLinux")
													: t("shell.localRuntime.downloadAction")}
										</span>
									</button>
								</div>
							)}

							{downloadError !== null && (
								<div className="lr-deploy-alert" role="alert">
									<span>{downloadError}</span>
									{fallbackDownloadUrl && (
										<a
											className="lr-direct-link"
											href={fallbackDownloadUrl}
											target="_blank"
											rel="noopener noreferrer"
										>
											<ExternalLink size={12} aria-hidden="true" />
											<span>{t("shell.localRuntime.directDownloadLink")}</span>
										</a>
									)}
								</div>
							)}

							{statusNotice !== null && downloadError === null && (
								<p className="lr-deploy-notice" role="status">
									{statusNotice}
								</p>
							)}
						</div>
					</div>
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
