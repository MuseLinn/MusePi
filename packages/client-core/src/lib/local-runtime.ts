/**
 * On-device Local Linux Runtime loopback daemon probe and host guidance.
 *
 * Detects a running MusePi daemon inside an on-device Linux userspace or VM
 * (HarmonyOS `uml-ohos` / Termony / HiShell Alpine containers, Android 15/16+
 * AVF Linux Terminal / Termux, or desktop WSL/Linux loopback) by probing
 * configured `127.0.0.1` ports over HTTP and returning a zero-config local URL.
 */

import { isHarmonyShell, isMobileShell, isNativeShell } from "./capacitor";
import {
	DEFAULT_MIRROR_PROBE_TIMEOUT_MS,
	DEFAULT_RUNTIME_MANIFEST,
	downloadWithMirrorFallback,
	type MirrorFetch,
	type NativeMirrorProbeEntry,
	type RuntimeArtifactManifest,
	type RuntimeMirror,
	type RuntimeMirrorRaceResult,
	type RuntimeMirrorSelectionMode,
	raceRuntimeMirrors,
	resolveRuntimeMirrors,
} from "./runtime-mirrors";
import { readVersioned, type VersionedKey, writeVersioned } from "./storage-keys";

/** Default loopback ports probed in priority order. */
export const DEFAULT_LOCAL_RUNTIME_PORTS = [3113, 8301, 8399] as const;

/** localStorage key for an optional user-configured preferred loopback port. */
export const LOCAL_RUNTIME_PORT_STORAGE_KEY = "musepi.local-runtime.port.v1";

/** Default per-request probe timeout in milliseconds. */
export const DEFAULT_LOCAL_RUNTIME_TIMEOUT_MS = 1_200;

/** Health endpoints probed on a responding loopback listener. */
export const LOCAL_RUNTIME_HEALTH_PATHS = ["/health", "/api/v1/health", "/__daemon.json"] as const;

/** Custom window event dispatched whenever the local runtime status refreshes. */
export const LOCAL_RUNTIME_STATUS_EVENT = "musepi:local-runtime-status";

export type LocalRuntimeStatus = "running" | "unreachable";

export type HostRuntimePlatform = "harmony" | "android" | "web";

export interface LocalRuntimePortAttempt {
	port: number;
	endpoint: string;
	ok: boolean;
	statusCode?: number;
	latencyMs: number;
	error?: string;
}

export interface LocalRuntimeProbeResult {
	status: LocalRuntimeStatus;
	/** Detected listening loopback port, or null when unreachable. */
	port: number | null;
	/** Zero-config local connection URL (`http://127.0.0.1:<port>`), or null when unreachable. */
	url: string | null;
	/** Optional WebSocket URL advertised by the daemon health/config payload. */
	wsUrl: string | null;
	/** Health route path that succeeded, or null when unreachable. */
	healthPath: string | null;
	/** Measured round-trip latency in milliseconds, or null when unreachable. */
	latencyMs: number | null;
	/** Optional service identifier reported by the health JSON body. */
	service: string | null;
	/** Optional daemon version reported by the health JSON body. */
	version: string | null;
	/** Epoch milliseconds when the probe finished. */
	checkedAt: number;
	/** Ordered per-endpoint attempt trace for diagnostics and verification. */
	attempts: LocalRuntimePortAttempt[];
}

export type LocalRuntimeFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ProbeLocalLinuxDaemonOptions {
	/** Explicit port list to probe. Defaults to `[savedPort, ...DEFAULT_LOCAL_RUNTIME_PORTS]`. */
	ports?: readonly number[];
	/** Per-request timeout in milliseconds (clamped to `[50, 15000]`). */
	timeoutMs?: number;
	/** Injectable `fetch` implementation for tests and custom transports. */
	fetchImpl?: LocalRuntimeFetch;
	/** Optional caller abort signal. */
	signal?: AbortSignal;
	/** Optional health path order. Defaults to `LOCAL_RUNTIME_HEALTH_PATHS`. */
	healthPaths?: readonly string[];
}

export interface LocalRuntimeCommandPreset {
	id: "alpine" | "debian";
	command: string;
}

export interface HostPlatformHints {
	platform: HostRuntimePlatform;
	environmentSummaryKey:
		| "settings.localLinux.envHarmony"
		| "settings.localLinux.envAndroid"
		| "settings.localLinux.envWeb";
	portForwardNoteKey:
		| "settings.localLinux.forwardHarmony"
		| "settings.localLinux.forwardAndroid"
		| "settings.localLinux.forwardWeb";
	recommendedPort: number;
	commands: readonly LocalRuntimeCommandPreset[];
}

/** Parse and validate a TCP port (`1..65535`). Returns null for invalid input. */
export function parseLocalRuntimePort(raw: string | number | null | undefined): number | null {
	if (raw === null || raw === undefined) return null;
	const text = typeof raw === "number" ? String(raw) : raw.trim();
	if (!/^\d{1,5}$/.test(text)) return null;
	const value = Number.parseInt(text, 10);
	if (!Number.isInteger(value) || value < 1 || value > 65535) return null;
	return value;
}

/** Read the user's saved preferred loopback port from localStorage. */
export function readSavedLocalRuntimePort(): number | null {
	try {
		if (typeof localStorage === "undefined") return null;
		return parseLocalRuntimePort(localStorage.getItem(LOCAL_RUNTIME_PORT_STORAGE_KEY));
	} catch {
		return null;
	}
}

/** Persist or clear the user's preferred loopback port in localStorage. */
export function writeSavedLocalRuntimePort(port: number | null): void {
	try {
		if (typeof localStorage === "undefined") return;
		const valid = parseLocalRuntimePort(port);
		if (valid === null) {
			localStorage.removeItem(LOCAL_RUNTIME_PORT_STORAGE_KEY);
			return;
		}
		localStorage.setItem(LOCAL_RUNTIME_PORT_STORAGE_KEY, String(valid));
	} catch {
		// Storage unavailable (private mode or restricted WebView) — keep in-memory state only.
	}
}

/** Deduplicated ordered list of loopback ports to probe. */
export function resolveLocalRuntimePorts(explicitPorts?: readonly number[]): number[] {
	const source: Array<number | null> =
		explicitPorts !== undefined ? [...explicitPorts] : [readSavedLocalRuntimePort(), ...DEFAULT_LOCAL_RUNTIME_PORTS];
	const seen = new Set<number>();
	const ordered: number[] = [];
	for (const candidate of source) {
		const valid = parseLocalRuntimePort(candidate);
		if (valid !== null && !seen.has(valid)) {
			seen.add(valid);
			ordered.push(valid);
		}
	}
	return ordered.length > 0 ? ordered : [...DEFAULT_LOCAL_RUNTIME_PORTS];
}

/** Build the canonical zero-config loopback HTTP URL for a listening port. */
export function buildLocalRuntimeUrl(port: number): string {
	return `http://127.0.0.1:${port}`;
}

/** Whether a connection link already points at the given local loopback port. */
export function isLocalRuntimeLink(link: string, port: number | null): boolean {
	if (!link || port === null) return false;
	try {
		const parsed = new URL(link);
		const host = parsed.hostname.toLowerCase();
		const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
		if (!isLoopback) return false;
		const effectivePort = parsed.port || (parsed.protocol === "https:" || parsed.protocol === "wss:" ? "443" : "80");
		return Number.parseInt(effectivePort, 10) === port;
	} catch {
		return false;
	}
}

function nowMs(): number {
	return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

interface ParsedHealthMetadata {
	wsUrl: string | null;
	service: string | null;
	version: string | null;
}

async function parseHealthMetadata(response: Response, port: number): Promise<ParsedHealthMetadata> {
	try {
		const text = await response.text();
		if (!text.trim().startsWith("{")) {
			return { wsUrl: null, service: null, version: null };
		}
		const payload = JSON.parse(text) as Record<string, unknown>;
		const service = typeof payload.service === "string" && payload.service.trim() ? payload.service.trim() : null;
		const version = typeof payload.version === "string" && payload.version.trim() ? payload.version.trim() : null;
		let wsUrl: string | null = null;
		if (typeof payload.wsUrl === "string" && payload.wsUrl.trim()) {
			wsUrl = payload.wsUrl.trim();
		} else if (typeof payload.wsPath === "string" && payload.wsPath.trim()) {
			const wsPath = payload.wsPath.trim();
			wsUrl = `ws://127.0.0.1:${port}${wsPath.startsWith("/") ? wsPath : `/${wsPath}`}`;
		}
		return { wsUrl, service, version };
	} catch {
		return { wsUrl: null, service: null, version: null };
	}
}

async function fetchWithTimeout(
	fetchImpl: LocalRuntimeFetch,
	endpoint: string,
	timeoutMs: number,
	externalSignal?: AbortSignal,
): Promise<{ response?: Response; error?: string; latencyMs: number; abortedByCaller: boolean }> {
	const startedAt = nowMs();
	const controller = new AbortController();
	let timedOut = false;
	const onExternalAbort = (): void => controller.abort();
	if (externalSignal) {
		if (externalSignal.aborted) {
			return { error: "aborted", latencyMs: 0, abortedByCaller: true };
		}
		externalSignal.addEventListener("abort", onExternalAbort, { once: true });
	}
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, timeoutMs);

	try {
		const response = await fetchImpl(endpoint, {
			method: "GET",
			cache: "no-store",
			signal: controller.signal,
		});
		return {
			response,
			latencyMs: Math.max(0, Math.round(nowMs() - startedAt)),
			abortedByCaller: false,
		};
	} catch (error) {
		const abortedByCaller = externalSignal?.aborted === true;
		const message = abortedByCaller
			? "aborted"
			: timedOut
				? "timeout"
				: error instanceof Error && error.message
					? error.message
					: "unreachable";
		return {
			error: message,
			latencyMs: Math.max(0, Math.round(nowMs() - startedAt)),
			abortedByCaller,
		};
	} finally {
		clearTimeout(timer);
		externalSignal?.removeEventListener("abort", onExternalAbort);
	}
}

/**
 * Probe loopback ports on `127.0.0.1` for a live local MusePi daemon.
 *
 * Checks `/health` first on each candidate port. When a port responds with a
 * non-2xx HTTP status (a listener is active on that port, e.g. MusePi webhook
 * or static-web gateway), probes the remaining MusePi health endpoints
 * (`/api/v1/health`, `/__daemon.json`) on the same port before advancing.
 * Network errors and timeouts move straight to the next port.
 */
export async function probeLocalLinuxDaemon(
	options: ProbeLocalLinuxDaemonOptions = {},
): Promise<LocalRuntimeProbeResult> {
	const ports = resolveLocalRuntimePorts(options.ports);
	const rawTimeout = options.timeoutMs ?? DEFAULT_LOCAL_RUNTIME_TIMEOUT_MS;
	const timeoutMs = Math.max(50, Math.min(15_000, Math.round(rawTimeout)));
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const healthPaths =
		options.healthPaths && options.healthPaths.length > 0 ? options.healthPaths : LOCAL_RUNTIME_HEALTH_PATHS;
	const attempts: LocalRuntimePortAttempt[] = [];

	if (typeof fetchImpl !== "function") {
		return {
			status: "unreachable",
			port: null,
			url: null,
			wsUrl: null,
			healthPath: null,
			latencyMs: null,
			service: null,
			version: null,
			checkedAt: Date.now(),
			attempts,
		};
	}

	for (const port of ports) {
		if (options.signal?.aborted) break;
		const baseUrl = buildLocalRuntimeUrl(port);

		for (let pathIdx = 0; pathIdx < healthPaths.length; pathIdx++) {
			if (options.signal?.aborted) break;
			const rawPath = healthPaths[pathIdx] ?? "/health";
			const healthPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
			const endpoint = `${baseUrl}${healthPath}`;
			const outcome = await fetchWithTimeout(fetchImpl, endpoint, timeoutMs, options.signal);

			if (outcome.response) {
				const ok = outcome.response.ok;
				attempts.push({
					port,
					endpoint,
					ok,
					statusCode: outcome.response.status,
					latencyMs: outcome.latencyMs,
				});
				if (ok) {
					const meta = await parseHealthMetadata(outcome.response, port);
					return {
						status: "running",
						port,
						url: baseUrl,
						wsUrl: meta.wsUrl,
						healthPath,
						latencyMs: outcome.latencyMs,
						service: meta.service,
						version: meta.version,
						checkedAt: Date.now(),
						attempts,
					};
				}
				// A non-2xx HTTP status proves a listener answered on this port; try the
				// next MusePi health route on the same port.
				continue;
			}

			attempts.push({
				port,
				endpoint,
				ok: false,
				latencyMs: outcome.latencyMs,
				error: outcome.error,
			});
			// Connection refused / timeout: skip secondary paths on this dead port.
			break;
		}
	}

	return {
		status: "unreachable",
		port: null,
		url: null,
		wsUrl: null,
		healthPath: null,
		latencyMs: null,
		service: null,
		version: null,
		checkedAt: Date.now(),
		attempts,
	};
}

/** Broadcast the latest probe status so hub rows stay synchronized without re-probing. */
export function publishLocalRuntimeStatus(result: LocalRuntimeProbeResult): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent<LocalRuntimeProbeResult>(LOCAL_RUNTIME_STATUS_EVENT, { detail: result }));
}

/**
 * Identify the active host shell and build tailored 1-line copyable bootstrap
 * commands and port-forwarding guidance for on-device Linux environments.
 */
export function detectHostPlatformHints(options?: {
	port?: number | null;
	platform?: HostRuntimePlatform;
}): HostPlatformHints {
	const platform: HostRuntimePlatform =
		options?.platform ?? (isHarmonyShell() ? "harmony" : isMobileShell() ? "android" : "web");
	const recommendedPort =
		parseLocalRuntimePort(options?.port) ?? readSavedLocalRuntimePort() ?? DEFAULT_LOCAL_RUNTIME_PORTS[0];

	const alpineCommand: LocalRuntimeCommandPreset = {
		id: "alpine",
		command: `apk add --no-cache bash curl libstdc++ && curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port ${recommendedPort}`,
	};
	const debianCommand: LocalRuntimeCommandPreset = {
		id: "debian",
		command: `curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port ${recommendedPort}`,
	};

	if (platform === "harmony") {
		return {
			platform,
			environmentSummaryKey: "settings.localLinux.envHarmony",
			portForwardNoteKey: "settings.localLinux.forwardHarmony",
			recommendedPort,
			commands: [alpineCommand, debianCommand],
		};
	}

	if (platform === "android") {
		return {
			platform,
			environmentSummaryKey: "settings.localLinux.envAndroid",
			portForwardNoteKey: "settings.localLinux.forwardAndroid",
			recommendedPort,
			commands: [debianCommand, alpineCommand],
		};
	}

	return {
		platform,
		environmentSummaryKey: "settings.localLinux.envWeb",
		portForwardNoteKey: "settings.localLinux.forwardWeb",
		recommendedPort,
		commands: [alpineCommand, debianCommand],
	};
}

// ── On-demand Local Linux Runtime native bridge & web fallback ───────────────

export type RuntimeDownloadStage =
	| "idle"
	| "probing"
	| "downloading"
	| "verifying"
	| "extracting"
	| "ready"
	| "error"
	| "cancelled";

export interface RuntimeDownloadProgress {
	stage: RuntimeDownloadStage;
	bytesReceived: number;
	totalBytes: number;
	mirrorId: string;
	mirrorUrl?: string;
}

export interface LocalRuntimeEnvironment {
	/** True when backed by Android's native `LocalRuntimePlugin`. */
	nativeBridge: boolean;
	apiLevel: number | null;
	avfSupported: boolean;
	installed: boolean;
	installedBytes: number;
	runtimeDir: string | null;
	version: string | null;
	mirrorId: string | null;
	mirrorUrl: string | null;
	fileName: string | null;
	sha256: string | null;
	installedAt: number | null;
	downloading: boolean;
}

export interface LocalRuntimeRemoveResult {
	removed: boolean;
	freedBytes: number;
}

interface NativePluginListenerHandle {
	remove: () => Promise<void> | void;
}

export interface NativeLocalRuntimePlugin {
	getEnvironment: () => Promise<{
		apiLevel?: number;
		avfSupported?: boolean;
		installed?: boolean;
		installedBytes?: number;
		runtimeDir?: string | null;
		version?: string | null;
		mirrorId?: string | null;
		mirrorUrl?: string | null;
		fileName?: string | null;
		sha256?: string | null;
		installedAt?: number | null;
		downloading?: boolean;
	}>;
	probeMirrors: (options: {
		urls: ReadonlyArray<{ id: string; url: string }>;
		timeoutMs?: number;
	}) => Promise<{ results?: NativeMirrorProbeEntry[] }>;
	downloadAndInstall: (options: {
		urls: ReadonlyArray<{ id: string; url: string }>;
		sha256?: string;
		version?: string;
		fileName?: string;
		expectedBytes?: number;
	}) => Promise<{
		installed?: boolean;
		installedBytes?: number;
		version?: string | null;
		mirrorId?: string | null;
		mirrorUrl?: string | null;
		fileName?: string | null;
		sha256?: string | null;
		installedAt?: number | null;
	}>;
	removeRuntime: () => Promise<{ removed?: boolean; freedBytes?: number }>;
	cancelDownload: () => Promise<{ cancelled?: boolean }>;
	addListener?: (
		eventName: "runtimeDownloadProgress",
		listenerFunc: (event: RuntimeDownloadProgress) => void,
	) => Promise<NativePluginListenerHandle> | NativePluginListenerHandle;
}

const WEB_RUNTIME_INSTALL_KEY: VersionedKey = {
	key: "musepi.local-runtime.web-install.v1",
	legacy: [],
};

let activeWebDownloadController: AbortController | null = null;

/** Detect Android Capacitor `LocalRuntime` native plugin (direct proxy or `nativePromise`). */
export function getNativeLocalRuntimePlugin(): NativeLocalRuntimePlugin | null {
	if (typeof window === "undefined") return null;
	const cap = window.Capacitor as
		| {
				isNativePlatform?: () => boolean;
				Plugins?: Record<string, unknown>;
				nativePromise?: <O, R>(pluginName: string, methodName: string, options?: O) => Promise<R>;
				addListener?: (
					pluginName: string,
					eventName: string,
					cb: (event: RuntimeDownloadProgress) => void,
				) => Promise<NativePluginListenerHandle> | NativePluginListenerHandle;
		  }
		| undefined;
	if (!cap) return null;

	const registered = cap.Plugins?.LocalRuntime as NativeLocalRuntimePlugin | undefined;
	if (registered && typeof registered.getEnvironment === "function") {
		return registered;
	}

	if (!isNativeShell() || typeof cap.nativePromise !== "function") return null;
	const nativePromise = cap.nativePromise;
	return {
		getEnvironment: () => nativePromise("LocalRuntime", "getEnvironment", {}),
		probeMirrors: options => nativePromise("LocalRuntime", "probeMirrors", options),
		downloadAndInstall: options => nativePromise("LocalRuntime", "downloadAndInstall", options),
		removeRuntime: () => nativePromise("LocalRuntime", "removeRuntime", {}),
		cancelDownload: () => nativePromise("LocalRuntime", "cancelDownload", {}),
		addListener:
			typeof cap.addListener === "function"
				? (eventName, cb) => cap.addListener!("LocalRuntime", eventName, cb)
				: undefined,
	};
}

interface StoredWebRuntimeInstall {
	version: string;
	mirrorId: string;
	mirrorUrl: string;
	fileName: string;
	sha256: string;
	installedBytes: number;
	installedAt: number;
}

function readWebRuntimeInstall(): StoredWebRuntimeInstall | null {
	const raw = readVersioned(WEB_RUNTIME_INSTALL_KEY);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as Partial<StoredWebRuntimeInstall>;
		if (typeof parsed.version !== "string" || typeof parsed.mirrorId !== "string") return null;
		return {
			version: parsed.version,
			mirrorId: parsed.mirrorId,
			mirrorUrl: typeof parsed.mirrorUrl === "string" ? parsed.mirrorUrl : "",
			fileName: typeof parsed.fileName === "string" ? parsed.fileName : DEFAULT_RUNTIME_MANIFEST.fileName,
			sha256: typeof parsed.sha256 === "string" ? parsed.sha256 : "",
			installedBytes: typeof parsed.installedBytes === "number" ? parsed.installedBytes : 0,
			installedAt: typeof parsed.installedAt === "number" ? parsed.installedAt : 0,
		};
	} catch {
		return null;
	}
}

function writeWebRuntimeInstall(record: StoredWebRuntimeInstall | null): void {
	if (record === null) {
		try {
			globalThis.localStorage.removeItem(WEB_RUNTIME_INSTALL_KEY.key);
		} catch {
			// Best-effort clear.
		}
		return;
	}
	writeVersioned(WEB_RUNTIME_INSTALL_KEY, JSON.stringify(record));
}

/** Query the on-device local runtime environment (Android native plugin or web fallback). */
export async function getLocalRuntimeEnvironment(): Promise<LocalRuntimeEnvironment> {
	const plugin = getNativeLocalRuntimePlugin();
	if (plugin) {
		try {
			const env = await plugin.getEnvironment();
			return {
				nativeBridge: true,
				apiLevel: typeof env.apiLevel === "number" ? env.apiLevel : null,
				avfSupported: Boolean(env.avfSupported),
				installed: Boolean(env.installed),
				installedBytes: typeof env.installedBytes === "number" ? env.installedBytes : 0,
				runtimeDir: typeof env.runtimeDir === "string" ? env.runtimeDir : null,
				version: typeof env.version === "string" ? env.version : null,
				mirrorId: typeof env.mirrorId === "string" ? env.mirrorId : null,
				mirrorUrl: typeof env.mirrorUrl === "string" ? env.mirrorUrl : null,
				fileName: typeof env.fileName === "string" ? env.fileName : null,
				sha256: typeof env.sha256 === "string" ? env.sha256 : null,
				installedAt: typeof env.installedAt === "number" && env.installedAt > 0 ? env.installedAt : null,
				downloading: Boolean(env.downloading),
			};
		} catch {
			// Fall back to web state if plugin bridge fails.
		}
	}

	const stored = readWebRuntimeInstall();
	return {
		nativeBridge: false,
		apiLevel: null,
		avfSupported: false,
		installed: stored !== null,
		installedBytes: stored?.installedBytes ?? 0,
		runtimeDir: null,
		version: stored?.version ?? null,
		mirrorId: stored?.mirrorId ?? null,
		mirrorUrl: stored?.mirrorUrl ?? null,
		fileName: stored?.fileName ?? null,
		sha256: stored?.sha256 ?? null,
		installedAt: stored?.installedAt ?? null,
		downloading: activeWebDownloadController !== null,
	};
}

export interface ProbeLocalRuntimeMirrorsOptions {
	mirrors?: readonly RuntimeMirror[];
	mode?: RuntimeMirrorSelectionMode;
	customUrl?: string | null;
	timeoutMs?: number;
	signal?: AbortSignal;
	fetchImpl?: MirrorFetch;
}

/**
 * Race runtime mirrors using native Android `LocalRuntimePlugin.probeMirrors`
 * when inside the Android APK (bypassing WebView CORS limits), or Web `HEAD`
 * probes outside the native shell.
 */
export async function probeLocalRuntimeMirrors(
	options: ProbeLocalRuntimeMirrorsOptions = {},
): Promise<RuntimeMirrorRaceResult> {
	const mirrors =
		options.mirrors ??
		resolveRuntimeMirrors({
			mode: options.mode,
			customUrl: options.customUrl,
		});
	const plugin = getNativeLocalRuntimePlugin();
	return raceRuntimeMirrors(mirrors, {
		timeoutMs: options.timeoutMs ?? DEFAULT_MIRROR_PROBE_TIMEOUT_MS,
		signal: options.signal,
		fetchImpl: options.fetchImpl,
		nativeProbe:
			plugin && options.fetchImpl === undefined
				? async (entries, timeoutMs) => {
						const res = await plugin.probeMirrors({
							urls: entries.map(entry => ({ id: entry.id, url: entry.url })),
							timeoutMs,
						});
						return res?.results ?? null;
					}
				: undefined,
	});
}

export interface InstallOnDemandRuntimeOptions {
	mirrors?: readonly RuntimeMirror[];
	manifest?: RuntimeArtifactManifest;
	signal?: AbortSignal;
	fetchImpl?: MirrorFetch;
	onProgress?: (progress: RuntimeDownloadProgress) => void;
}

export type InstallOnDemandRuntimeResult =
	| {
			ok: true;
			environment: LocalRuntimeEnvironment;
			mirror: RuntimeMirror;
	  }
	| {
			ok: false;
			aborted: boolean;
			error: string;
			fallbackUrl?: string;
	  };

/**
 * Download and install the on-demand Local Linux Runtime bundle with ordered
 * mirror fallback, streaming progress, and SHA-256 verification.
 */
export async function installOnDemandLocalRuntime(
	options: InstallOnDemandRuntimeOptions = {},
): Promise<InstallOnDemandRuntimeResult> {
	const manifest = options.manifest ?? DEFAULT_RUNTIME_MANIFEST;
	const mirrors =
		options.mirrors && options.mirrors.length > 0 ? [...options.mirrors] : resolveRuntimeMirrors({ manifest });
	const firstMirror = mirrors[0];
	if (!firstMirror) {
		return { ok: false, aborted: false, error: "no_mirrors" };
	}

	const plugin = getNativeLocalRuntimePlugin();
	if (plugin && options.fetchImpl === undefined) {
		let handle: NativePluginListenerHandle | null = null;
		const onExternalAbort = (): void => {
			void plugin.cancelDownload().catch(() => {});
		};
		if (options.signal) {
			if (options.signal.aborted) {
				return { ok: false, aborted: true, error: "cancelled" };
			}
			options.signal.addEventListener("abort", onExternalAbort, { once: true });
		}
		try {
			if (typeof plugin.addListener === "function" && options.onProgress) {
				handle = await plugin.addListener("runtimeDownloadProgress", event => {
					options.onProgress?.({
						stage: event.stage ?? "downloading",
						bytesReceived: Number(event.bytesReceived ?? 0),
						totalBytes: Number(event.totalBytes ?? manifest.expectedBytes),
						mirrorId: event.mirrorId ?? firstMirror.id,
						mirrorUrl: event.mirrorUrl,
					});
				});
			}
			const installed = await plugin.downloadAndInstall({
				urls: mirrors.map(m => ({ id: m.id, url: m.url })),
				sha256: manifest.sha256,
				version: manifest.version,
				fileName: manifest.fileName,
				expectedBytes: manifest.expectedBytes,
			});
			const chosenMirror = mirrors.find(m => m.id === installed.mirrorId) ?? firstMirror;
			const environment = await getLocalRuntimeEnvironment();
			return {
				ok: true,
				environment: {
					...environment,
					installed: true,
					version: installed.version ?? manifest.version,
					mirrorId: installed.mirrorId ?? chosenMirror.id,
					mirrorUrl: installed.mirrorUrl ?? chosenMirror.url,
					fileName: installed.fileName ?? manifest.fileName,
					sha256: installed.sha256 ?? environment.sha256,
					installedBytes:
						typeof installed.installedBytes === "number" && installed.installedBytes > 0
							? installed.installedBytes
							: environment.installedBytes,
				},
				mirror: chosenMirror,
			};
		} catch (err) {
			const message = err instanceof Error && err.message ? err.message : String(err ?? "download_failed");
			const aborted = options.signal?.aborted === true || message.toLowerCase().includes("cancel");
			return {
				ok: false,
				aborted,
				error: message,
				fallbackUrl: firstMirror.url,
			};
		} finally {
			options.signal?.removeEventListener("abort", onExternalAbort);
			try {
				await handle?.remove();
			} catch {
				// Ignore listener cleanup errors.
			}
		}
	}

	// Browser/web fallback: run streaming downloadWithMirrorFallback with abort support.
	const controller = new AbortController();
	activeWebDownloadController = controller;
	const onExternalAbort = (): void => controller.abort();
	if (options.signal) {
		if (options.signal.aborted) {
			activeWebDownloadController = null;
			return { ok: false, aborted: true, error: "cancelled" };
		}
		options.signal.addEventListener("abort", onExternalAbort, { once: true });
	}

	try {
		const outcome = await downloadWithMirrorFallback(mirrors, {
			expectedSha256: manifest.sha256,
			expectedBytes: manifest.expectedBytes,
			signal: controller.signal,
			fetchImpl: options.fetchImpl,
			onProgress: event => {
				options.onProgress?.({
					stage: event.stage,
					bytesReceived: event.bytesReceived,
					totalBytes: event.totalBytes,
					mirrorId: event.mirrorId,
					mirrorUrl: event.mirrorUrl,
				});
			},
		});

		if (!outcome.ok) {
			return {
				ok: false,
				aborted: outcome.aborted,
				error: outcome.error,
				fallbackUrl: firstMirror.url,
			};
		}

		const installedAt = Date.now();
		writeWebRuntimeInstall({
			version: manifest.version,
			mirrorId: outcome.mirror.id,
			mirrorUrl: outcome.mirror.url,
			fileName: manifest.fileName,
			sha256: outcome.sha256Hex,
			installedBytes: outcome.bytesReceived,
			installedAt,
		});
		const environment = await getLocalRuntimeEnvironment();
		return { ok: true, environment, mirror: outcome.mirror };
	} finally {
		if (activeWebDownloadController === controller) {
			activeWebDownloadController = null;
		}
		options.signal?.removeEventListener("abort", onExternalAbort);
	}
}

/** Cancel any active native or web on-demand runtime download. */
export async function cancelOnDemandLocalRuntimeDownload(): Promise<void> {
	activeWebDownloadController?.abort();
	activeWebDownloadController = null;
	const plugin = getNativeLocalRuntimePlugin();
	if (plugin) {
		try {
			await plugin.cancelDownload();
		} catch {
			// Best-effort cancellation.
		}
	}
}

/** Remove installed on-demand runtime artifacts and return freed bytes. */
export async function removeOnDemandLocalRuntime(): Promise<LocalRuntimeRemoveResult> {
	await cancelOnDemandLocalRuntimeDownload();
	const plugin = getNativeLocalRuntimePlugin();
	if (plugin) {
		try {
			const res = await plugin.removeRuntime();
			return {
				removed: Boolean(res?.removed ?? true),
				freedBytes: typeof res?.freedBytes === "number" ? res.freedBytes : 0,
			};
		} catch {
			// Fall through to web state cleanup.
		}
	}
	const existing = readWebRuntimeInstall();
	const freedBytes = existing?.installedBytes ?? 0;
	writeWebRuntimeInstall(null);
	return { removed: true, freedBytes };
}

/** Format byte sizes cleanly for storage footprint and download progress displays. */
export function formatRuntimeBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
