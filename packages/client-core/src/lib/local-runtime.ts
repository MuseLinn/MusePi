/**
 * On-device Local Linux Runtime loopback daemon probe and host guidance.
 *
 * Detects a running MusePi daemon inside an on-device Linux userspace or VM
 * (HarmonyOS `uml-ohos` / Termony / HiShell Alpine containers, Android 15/16+
 * AVF Linux Terminal / Termux, or desktop WSL/Linux loopback) by probing
 * configured `127.0.0.1` ports over HTTP and returning a zero-config local URL.
 */

import { isHarmonyShell, isMobileShell } from "./capacitor";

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
