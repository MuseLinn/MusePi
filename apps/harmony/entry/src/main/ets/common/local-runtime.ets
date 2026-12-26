import { http } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { PrefsStore } from './prefs';

const TAG: string = 'MuseLocalRuntime';
const DOMAIN: number = 0x0000;

/** Default loopback ports probed in priority order for an on-device Linux daemon. */
export const DEFAULT_LOCAL_LINUX_PORTS: number[] = [3113, 8301, 8399];

/** Health routes checked on a listening loopback port. */
export const LOCAL_LINUX_HEALTH_PATHS: string[] = ['/health', '/api/v1/health', '/__daemon.json'];

/** PrefsStore key storing an optional user-configured loopback port. */
export const LOCAL_LINUX_PORT_PREF_KEY: string = 'localRuntimePort';

/** Result of probing `127.0.0.1` for a local MusePi daemon. */
export interface LocalLinuxProbeResult {
	status: string;
	port: number | null;
	url: string | null;
	wsUrl: string | null;
	healthPath: string | null;
	latencyMs: number | null;
	service: string | null;
	version: string | null;
	attemptedPorts: number[];
}

interface ParsedHealthBody {
	wsUrl: string | null;
	service: string | null;
	version: string | null;
}

interface SingleHttpOutcome {
	statusCode: number;
	body: string;
	latencyMs: number;
	responded: boolean;
}

/** Validate a TCP port string (`1..65535`). Returns null when invalid or empty. */
export function parseLocalLinuxPort(raw: string): number | null {
	const trimmed = raw.trim();
	if (!/^\d{1,5}$/.test(trimmed)) {
		return null;
	}
	const value = Number.parseInt(trimmed, 10);
	if (!Number.isInteger(value) || value < 1 || value > 65535) {
		return null;
	}
	return value;
}

/** Read the saved custom loopback port from PrefsStore, or null when unset. */
export function readSavedLocalLinuxPort(): number | null {
	return parseLocalLinuxPort(PrefsStore.get(LOCAL_LINUX_PORT_PREF_KEY, ''));
}

/** Persist or clear the custom loopback port in PrefsStore. */
export function writeSavedLocalLinuxPort(port: number | null): void {
	if (port === null) {
		PrefsStore.set(LOCAL_LINUX_PORT_PREF_KEY, '');
		return;
	}
	PrefsStore.set(LOCAL_LINUX_PORT_PREF_KEY, `${port}`);
}

/** Ordered, deduplicated list of loopback ports to probe. */
export function resolveLocalLinuxPorts(customPort: number | null): number[] {
	const out: number[] = [];
	const pushUnique = (port: number | null): void => {
		if (port !== null && port >= 1 && port <= 65535 && out.indexOf(port) < 0) {
			out.push(port);
		}
	};
	pushUnique(customPort);
	for (const candidate of DEFAULT_LOCAL_LINUX_PORTS) {
		pushUnique(candidate);
	}
	return out;
}

/** Canonical zero-config loopback HTTP URL. */
export function buildLocalLinuxHttpUrl(port: number): string {
	return `http://127.0.0.1:${port}`;
}

/** Direct WebSocket URL consumed by client-core `parseDirectHostLink` without pairing. */
export function buildLocalLinuxWsUrl(result: LocalLinuxProbeResult): string {
	if (result.wsUrl !== null && result.wsUrl !== '') {
		return result.wsUrl;
	}
	const port = result.port !== null ? result.port : DEFAULT_LOCAL_LINUX_PORTS[0];
	return `ws://127.0.0.1:${port}/ws`;
}

/** Copyable 1-line bootstrap command for Alpine (HiShell / Termony) or Debian/Ubuntu. */
export function buildLocalLinuxBootstrapCommand(distro: string, port: number): string {
	const safePort = port >= 1 && port <= 65535 ? port : DEFAULT_LOCAL_LINUX_PORTS[0];
	if (distro === 'debian') {
		return `curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port ${safePort}`;
	}
	return `apk add --no-cache bash curl libstdc++ && curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port ${safePort}`;
}

function parseHealthBody(raw: string, port: number): ParsedHealthBody {
	const empty: ParsedHealthBody = { wsUrl: null, service: null, version: null };
	const trimmed = raw.trim();
	if (!trimmed.startsWith('{')) {
		return empty;
	}
	try {
		const parsed = JSON.parse(trimmed) as Record<string, Object>;
		const serviceVal = parsed['service'];
		const versionVal = parsed['version'];
		const wsUrlVal = parsed['wsUrl'];
		const wsPathVal = parsed['wsPath'];
		const service = typeof serviceVal === 'string' && serviceVal.trim() !== '' ? serviceVal.trim() : null;
		const version = typeof versionVal === 'string' && versionVal.trim() !== '' ? versionVal.trim() : null;
		let wsUrl: string | null = null;
		if (typeof wsUrlVal === 'string' && wsUrlVal.trim() !== '') {
			wsUrl = wsUrlVal.trim();
		} else if (typeof wsPathVal === 'string' && wsPathVal.trim() !== '') {
			const cleanPath = wsPathVal.trim();
			wsUrl = `ws://127.0.0.1:${port}${cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`}`;
		}
		return { wsUrl: wsUrl, service: service, version: version };
	} catch (e) {
		return empty;
	}
}

async function probeSingleEndpoint(endpoint: string, timeoutMs: number): Promise<SingleHttpOutcome> {
	const startedAt = Date.now();
	const request = http.createHttp();
	try {
		const response: http.HttpResponse = await request.request(endpoint, {
			method: http.RequestMethod.GET,
			connectTimeout: timeoutMs,
			readTimeout: timeoutMs,
			expectDataType: http.HttpDataType.STRING,
			usingCache: false,
		});
		const elapsed = Math.max(1, Date.now() - startedAt);
		const body = typeof response.result === 'string' ? response.result : '';
		return {
			statusCode: response.responseCode,
			body: body,
			latencyMs: elapsed,
			responded: true,
		};
	} catch (e) {
		return {
			statusCode: 0,
			body: '',
			latencyMs: Math.max(0, Date.now() - startedAt),
			responded: false,
		};
	} finally {
		try {
			request.destroy();
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'http destroy failed: %{public}s', JSON.stringify(e));
		}
	}
}

/**
 * Probe loopback ports on `127.0.0.1` via `@kit.NetworkKit` HTTP for a running
 * on-device MusePi daemon (uml-ohos / Termony / HiShell / Linux container).
 */
export async function probeLocalLinuxDaemon(
	customPort: number | null,
	timeoutMs: number = 900,
): Promise<LocalLinuxProbeResult> {
	const ports = resolveLocalLinuxPorts(customPort);
	const clampedTimeout = Math.max(150, Math.min(5000, Math.round(timeoutMs)));
	const attempted: number[] = [];

	for (const port of ports) {
		attempted.push(port);
		const baseUrl = buildLocalLinuxHttpUrl(port);
		for (const healthPath of LOCAL_LINUX_HEALTH_PATHS) {
			const endpoint = `${baseUrl}${healthPath}`;
			const outcome = await probeSingleEndpoint(endpoint, clampedTimeout);
			if (!outcome.responded) {
				// Connection refused or timed out — move straight to the next port.
				break;
			}
			if (outcome.statusCode >= 200 && outcome.statusCode < 300) {
				const meta = parseHealthBody(outcome.body, port);
				return {
					status: 'running',
					port: port,
					url: baseUrl,
					wsUrl: meta.wsUrl,
					healthPath: healthPath,
					latencyMs: outcome.latencyMs,
					service: meta.service,
					version: meta.version,
					attemptedPorts: attempted,
				};
			}
			// Non-2xx HTTP status proves a listener answered; try secondary health paths.
		}
	}

	return {
		status: 'unreachable',
		port: null,
		url: null,
		wsUrl: null,
		healthPath: null,
		latencyMs: null,
		service: null,
		version: null,
		attemptedPorts: attempted,
	};
}
