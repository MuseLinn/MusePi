import { common } from '@kit.AbilityKit';
import { http } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import linuxVm from 'libmusepi_linux_vm.so';
import { PrefsStore } from './prefs';

const TAG: string = 'MuseLocalRuntime';
const DOMAIN: number = 0x0000;

/** Default loopback ports probed in priority order for an on-device Linux daemon. */
export const DEFAULT_LOCAL_LINUX_PORTS: number[] = [3113, 8301, 8399];

/** Health routes checked on a listening loopback port. */
export const LOCAL_LINUX_HEALTH_PATHS: string[] = ['/health', '/api/v1/health', '/__daemon.json'];

/** PrefsStore key storing an optional user-configured loopback port. */
export const LOCAL_LINUX_PORT_PREF_KEY: string = 'localRuntimePort';

/** PrefsStore key storing an optional custom daemon binary URL override (for testing/mirrors). */
export const LOCAL_LINUX_DAEMON_URL_PREF_KEY: string = 'localRuntimeDaemonUrl';

/** Sandbox subdirectory inside `filesDir` for the built-in Linux runtime. */
export const LOCAL_RUNTIME_DIR_NAME: string = 'linux-runtime';

/** Subdirectory inside `filesDir/linux-runtime/` for the ARM64 UML 6.18 runtime. */
export const LOCAL_RUNTIME_UML_SUBDIR: string = 'uml';

/** Bundled rawfile path for the Alpine 3.24.4 ARM64 sparse extent seed. */
export const LOCAL_RUNTIME_UML_RAWFILE_PATH: string = 'vm/musepi-alpine-arm64.extents.gz';

/** Extracted seed filename inside `filesDir/linux-runtime/uml/`. */
export const LOCAL_RUNTIME_UML_SEED_FILENAME: string = 'seed.extents.gz';

/** Materialized 128 GiB sparse ext4 disk filename inside `filesDir/linux-runtime/uml/`. */
export const LOCAL_RUNTIME_UML_DISK_FILENAME: string = 'rootfs.img';

/** Metadata JSON written beside `rootfs.img` after seed materialization. */
export const LOCAL_RUNTIME_UML_META_FILENAME: string = 'uml-meta.json';

/** Verified SHA-256 digest of `musepi-alpine-arm64.extents.gz` (matches upstream HiSH). */
export const LOCAL_RUNTIME_UML_SEED_SHA256: string =
	'da848292db7bf97af5998b3e8f5f8e80624fc9b8395c0f9c6eac9a07026cecc9';

/** Exact size of the bundled compressed Alpine 3.24.4 ARM64 seed image (bytes). */
export const LOCAL_RUNTIME_UML_SEED_BYTES: number = 4736581;

/** Runtime edition identifiers for the dual-mode HarmonyOS Code Workbench. */
export const LOCAL_RUNTIME_EDITION_OPENEULER: string = 'openeuler';
export const LOCAL_RUNTIME_EDITION_UML: string = 'uml';

/** Built-in ARM64 UML guest distribution metadata. */
export const LOCAL_RUNTIME_CONTAINER_DISTRO: string = 'Alpine 3.24.4';
export const LOCAL_RUNTIME_CONTAINER_ARCH: string = 'arm64';
export const LOCAL_RUNTIME_KERNEL_VERSION: string = 'Linux 6.18.67 UML';

/** Official HarmonyOS Fusion Development Engine (openEuler) package bundle name. */
export const LOCAL_RUNTIME_OPENEULER_BUNDLE: string =
	'com.huawei.developer.rgm.images_openeuler22.03';

/** Official Huawei HiShell terminal ability bundle name for openEuler PC mode. */
export const LOCAL_RUNTIME_HISHELL_BUNDLE: string = 'com.huawei.hmos.hishell';

/** Default loopback port forwarded from host `127.0.0.1` into the UML guest. */
export const LOCAL_RUNTIME_UML_DEFAULT_PORT: number = 3113;

/** Default guest RAM size in MiB for ARM64 UML 6.18. */
export const LOCAL_RUNTIME_UML_DEFAULT_MEMORY_MB: number = 1024;

/** Default vCPU count for ARM64 UML 6.18 (clamped natively to host cores, max 4). */
export const LOCAL_RUNTIME_UML_DEFAULT_CPUS: number = 2;

/** Native `libmusepi_linux_vm.so` ARM64 UML 6.18 engine snapshot. */
export interface BuiltinVmEngineInfo {
	available: boolean;
	engine: string;
	arch: string;
	abi: string;
	running: boolean;
	booted: boolean;
	forwardPort: number;
	logCount: number;
	cpuCount: number;
	memoryMb: number;
	error: string;
}

/** Persisted metadata for the materialized ARM64 UML sparse ext4 disk. */
export interface BuiltinVmMeta {
	diskPath: string;
	seedPath: string;
	seedBytes: number;
	seedSha256: string;
	distro: string;
	arch: string;
	installedAtMs: number;
}

/** Outcome of extracting the bundled rawfile seed and materializing `rootfs.img`. */
export interface BuiltinVmPrepareResult {
	ok: boolean;
	meta: BuiltinVmMeta | null;
	error: string;
}

/** Outcome of starting the built-in ARM64 UML 6.18 runtime. */
export interface BuiltinVmStartResult {
	ok: boolean;
	running: boolean;
	forwardPort: number;
	error: string;
}

/** Outcome of executing a command inside the running UML guest console. */
export interface BuiltinVmExecResult {
	ok: boolean;
	output: string;
	timedOut: boolean;
	error: string;
}

/** Resolved HarmonyOS form factor and dual-mode runtime priority order. */
export interface RuntimeFormFactorInfo {
	formFactor: string;
	isPcMode: boolean;
	primaryEdition: string;
	secondaryEdition: string;
	editionOrder: string[];
	deviceType: string;
	freeformWindow: boolean;
}

/** Result of probing `127.0.0.1` for a local MusePi runtime / daemon. */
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

interface RawBuiltinVmMeta {
	diskPath?: string;
	seedPath?: string;
	seedBytes?: number;
	seedSha256?: string;
	distro?: string;
	arch?: string;
	installedAtMs?: number;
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

/** Read an optional custom daemon download URL (`http://` / `https://`) from PrefsStore. */
export function readSavedDaemonDownloadUrl(): string {
	const raw = PrefsStore.get(LOCAL_LINUX_DAEMON_URL_PREF_KEY, '').trim();
	return /^https?:\/\/\S+$/i.test(raw) ? raw : '';
}

/** Persist or clear the optional custom daemon download URL in PrefsStore. */
export function writeSavedDaemonDownloadUrl(url: string): void {
	const clean = url.trim();
	PrefsStore.set(LOCAL_LINUX_DAEMON_URL_PREF_KEY, /^https?:\/\/\S+$/i.test(clean) ? clean : '');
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

/** Direct WebSocket URL consumed by client-core `parseDirectHostLink`. */
export function buildLocalLinuxWsUrl(result: LocalLinuxProbeResult, daemonToken: string = ''): string {
	let base = '';
	if (result.wsUrl !== null && result.wsUrl !== '') {
		base = result.wsUrl;
	} else {
		const port = result.port !== null ? result.port : DEFAULT_LOCAL_LINUX_PORTS[0];
		base = `ws://127.0.0.1:${port}/ws`;
	}
	const cleanToken = daemonToken.trim();
	if (cleanToken === '' || base.includes('token=')) {
		return base;
	}
	const sep = base.includes('?') ? '&' : '?';
	return `${base}${sep}token=${encodeURIComponent(cleanToken)}`;
}

/**
 * Resolve current HarmonyOS form factor and primary runtime edition.
 *
 * - HarmonyOS PC (`2in1` / `pc`) or tablet computer mode (`freeformWindow`):
 *   Official Fusion Dev Engine (`openEuler`) first, built-in ARM64 UML second.
 * - Phone / Tablet touch mode:
 *   Built-in ARM64 UML 6.18 (`uml`) first, official `openEuler` second.
 */
export function resolveRuntimeFormFactor(
	deviceType: string,
	freeformWindow: boolean,
): RuntimeFormFactorInfo {
	const raw = deviceType.trim().toLowerCase();
	const isPcMode = raw === '2in1' || raw === 'pc' || freeformWindow;
	let formFactor = 'phone';
	if (isPcMode) {
		formFactor = 'pc';
	} else if (raw === 'tablet') {
		formFactor = 'tablet';
	}
	const primaryEdition = isPcMode ? LOCAL_RUNTIME_EDITION_OPENEULER : LOCAL_RUNTIME_EDITION_UML;
	const secondaryEdition = isPcMode ? LOCAL_RUNTIME_EDITION_UML : LOCAL_RUNTIME_EDITION_OPENEULER;
	return {
		formFactor: formFactor,
		isPcMode: isPcMode,
		primaryEdition: primaryEdition,
		secondaryEdition: secondaryEdition,
		editionOrder: [primaryEdition, secondaryEdition],
		deviceType: raw !== '' ? raw : 'unknown',
		freeformWindow: freeformWindow,
	};
}

/** Normalize a 64-char hex SHA-256 string (empty if invalid/unset). */
export function normalizeSha256(raw: string): string {
	const clean = raw.trim().toLowerCase();
	return /^[0-9a-f]{64}$/.test(clean) ? clean : '';
}

/** Format a short SHA-256 prefix for compact UI display (empty when unset). */
export function formatSha256Prefix(sha256: string, length: number = 12): string {
	const clean = normalizeSha256(sha256);
	if (clean === '') {
		return '';
	}
	const clamped = Math.max(8, Math.min(64, Math.round(length)));
	return clamped >= 64 ? clean : `${clean.slice(0, clamped)}…`;
}

/**
 * Copyable 1-line bootstrap & start command for Huawei's official Fusion
 * Development Engine (openEuler) on HarmonyOS PC / MatePad Edge computer mode.
 * Launches the real `musepi serve` daemon with a persisted local bearer token.
 */
export function buildOpenEulerBootstrapCommand(port: number): string {
	const safePort = port >= 1 && port <= 65535 ? port : DEFAULT_LOCAL_LINUX_PORTS[0];
	return `dnf install -y git curl unzip bash openssl && mkdir -p ~/.musepi ~/.local/bin && (test -s ~/.musepi/local-daemon.token || openssl rand -hex 24 > ~/.musepi/local-daemon.token) && chmod 600 ~/.musepi/local-daemon.token && (test -x ~/.local/bin/musepi || (curl -fsSL https://github.com/MuseLinn/MusePi/releases/latest/download/musepi-linux-arm64 -o ~/.local/bin/musepi && chmod +x ~/.local/bin/musepi)) && TOKEN="$(cat ~/.musepi/local-daemon.token)" && VM_IP="$(hostname -I 2>/dev/null | awk '{print $1}')" && echo "Connect link: musepi-host://\${VM_IP:-127.0.0.1}:${safePort}/ws?token=$TOKEN" && ~/.local/bin/musepi serve --port ${safePort} --host 0.0.0.0 --remote-token "$TOKEN"`;
}

/**
 * Launch Huawei's official HiShell terminal (`com.huawei.hmos.hishell`) to
 * interact directly with the Fusion Dev Engine (`openEuler`) environment.
 */
export async function launchOpenEulerTerminal(context: common.Context | undefined): Promise<boolean> {
	if (context === undefined) {
		return false;
	}
	try {
		const abilityCtx = context as common.UIAbilityContext;
		await abilityCtx.startAbility({
			bundleName: LOCAL_RUNTIME_HISHELL_BUNDLE,
			abilityName: 'EntryAbility',
		});
		return true;
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'launch HiShell failed: %{public}s', JSON.stringify(e));
		return false;
	}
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
		const nodeVersionVal = parsed['nodeVersion'];
		const wsUrlVal = parsed['wsUrl'];
		const wsPathVal = parsed['wsPath'];
		const service = typeof serviceVal === 'string' && serviceVal.trim() !== '' ? serviceVal.trim() : null;
		let version: string | null = null;
		if (typeof versionVal === 'string' && versionVal.trim() !== '') {
			version = versionVal.trim();
		} else if (typeof nodeVersionVal === 'string' && nodeVersionVal.trim() !== '') {
			version = nodeVersionVal.trim();
		}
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
 * on-device MusePi runtime (ARM64 UML 6.18 or Fusion Dev Engine openEuler).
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

/* ---- Built-in ARM64 UML 6.18 Linux Runtime bridge --------------------- */

/** Resolve the sandbox `filesDir/linux-runtime` directory path. */
export function localRuntimeDirOf(filesDir: string): string {
	const clean = filesDir.replace(/\/+$/, '');
	return clean !== '' ? `${clean}/${LOCAL_RUNTIME_DIR_NAME}` : '';
}

/** Resolve the sandbox `filesDir/linux-runtime/uml` directory path. */
export function builtinVmDirOf(filesDir: string): string {
	const base = localRuntimeDirOf(filesDir);
	return base !== '' ? `${base}/${LOCAL_RUNTIME_UML_SUBDIR}` : '';
}

/** Measure local bytes used by the bundled seed / runtime files in `uml/`. */
export function builtinVmDiskBytes(filesDir: string): number {
	const umlDir = builtinVmDirOf(filesDir);
	if (umlDir === '') {
		return 0;
	}
	let total = 0;
	const names: string[] = [
		LOCAL_RUNTIME_UML_SEED_FILENAME,
		LOCAL_RUNTIME_UML_META_FILENAME,
	];
	for (const name of names) {
		try {
			const stat = fs.statSync(`${umlDir}/${name}`);
			if (stat.isFile() && stat.size > 0) {
				total += stat.size;
			}
		} catch (e) {
			// File absent
		}
	}
	return total;
}

function offlineBuiltinVmInfo(): BuiltinVmEngineInfo {
	return {
		available: false,
		engine: 'UML 6.18',
		arch: 'arm64',
		abi: '',
		running: false,
		booted: false,
		forwardPort: 0,
		logCount: 0,
		cpuCount: 0,
		memoryMb: 0,
		error: '',
	};
}

/** Query the native `libmusepi_linux_vm.so` engine snapshot safely. */
export function getBuiltinVmInfo(): BuiltinVmEngineInfo {
	try {
		const info = linuxVm.getEngineInfo();
		if (info === undefined || info === null) {
			return offlineBuiltinVmInfo();
		}
		return {
			available: info.available === true,
			engine: typeof info.engine === 'string' && info.engine !== '' ? info.engine : 'UML 6.18',
			arch: typeof info.arch === 'string' && info.arch !== '' ? info.arch : 'arm64',
			abi: typeof info.abi === 'string' ? info.abi : '',
			running: info.running === true,
			booted: info.booted === true,
			forwardPort: typeof info.forwardPort === 'number' ? info.forwardPort : 0,
			logCount: typeof info.logCount === 'number' ? info.logCount : 0,
			cpuCount: typeof info.cpuCount === 'number' ? info.cpuCount : 0,
			memoryMb: typeof info.memoryMb === 'number' ? info.memoryMb : 0,
			error: typeof info.error === 'string' ? info.error : '',
		};
	} catch (e) {
		return offlineBuiltinVmInfo();
	}
}

/** Read and validate `filesDir/linux-runtime/uml/uml-meta.json`, or null when absent/incomplete. */
export function readBuiltinVmMeta(filesDir: string): BuiltinVmMeta | null {
	const umlDir = builtinVmDirOf(filesDir);
	if (umlDir === '') {
		return null;
	}
	const metaPath = `${umlDir}/${LOCAL_RUNTIME_UML_META_FILENAME}`;
	try {
		const text = fs.readTextSync(metaPath);
		const raw = JSON.parse(text) as RawBuiltinVmMeta;
		const diskPath = typeof raw.diskPath === 'string' ? raw.diskPath : '';
		const seedPath = typeof raw.seedPath === 'string' ? raw.seedPath : '';
		if (diskPath === '' || !fs.statSync(diskPath).isFile()) {
			return null;
		}
		return {
			diskPath: diskPath,
			seedPath: seedPath,
			seedBytes: typeof raw.seedBytes === 'number' ? raw.seedBytes : LOCAL_RUNTIME_UML_SEED_BYTES,
			seedSha256: typeof raw.seedSha256 === 'string' && raw.seedSha256 !== ''
				? raw.seedSha256
				: LOCAL_RUNTIME_UML_SEED_SHA256,
			distro: typeof raw.distro === 'string' && raw.distro !== ''
				? raw.distro
				: LOCAL_RUNTIME_CONTAINER_DISTRO,
			arch: typeof raw.arch === 'string' && raw.arch !== ''
				? raw.arch
				: LOCAL_RUNTIME_CONTAINER_ARCH,
			installedAtMs: typeof raw.installedAtMs === 'number' ? raw.installedAtMs : 0,
		};
	} catch (e) {
		return null;
	}
}

function writeBuiltinVmMeta(umlDir: string, meta: BuiltinVmMeta): void {
	const metaPath = `${umlDir}/${LOCAL_RUNTIME_UML_META_FILENAME}`;
	let file: fs.File | null = null;
	try {
		file = fs.openSync(metaPath, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.READ_WRITE);
		fs.writeSync(file.fd, JSON.stringify(meta));
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'write uml meta failed: %{public}s', JSON.stringify(e));
	} finally {
		if (file !== null) {
			try {
				fs.closeSync(file);
			} catch (e) {
				// ignore close error
			}
		}
	}
}

function mkdirSafe(path: string): void {
	try {
		fs.mkdirSync(path, true);
	} catch (e) {
		// Directory already exists
	}
}

function writeBinaryFile(path: string, data: Uint8Array): void {
	let file: fs.File | null = null;
	try {
		file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.READ_WRITE);
		const buf: ArrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
		fs.writeSync(file.fd, buf);
	} finally {
		if (file !== null) {
			try {
				fs.closeSync(file);
			} catch (e) {
				// ignore close error
			}
		}
	}
}

/**
 * Extract the bundled `rawfile/vm/musepi-alpine-arm64.extents.gz` seed into
 * `filesDir/linux-runtime/uml/seed.extents.gz` and materialize the sparse
 * `128 GiB` ext4 rootfs image (`rootfs.img`) via `linuxVm.prepareDisk()`.
 */
export async function extractBundledUmlSeed(
	context: common.Context | undefined,
	filesDir: string,
): Promise<BuiltinVmPrepareResult> {
	const umlDir = builtinVmDirOf(filesDir);
	if (umlDir === '') {
		return { ok: false, meta: null, error: 'Sandbox filesDir unavailable' };
	}
	const existing = readBuiltinVmMeta(filesDir);
	if (existing !== null) {
		return { ok: true, meta: existing, error: '' };
	}
	if (context === undefined) {
		return { ok: false, meta: null, error: 'Ability context unavailable' };
	}
	mkdirSafe(umlDir);
	const seedPath = `${umlDir}/${LOCAL_RUNTIME_UML_SEED_FILENAME}`;
	let seedBytes = LOCAL_RUNTIME_UML_SEED_BYTES;

	try {
		let needCopy = true;
		try {
			const stat = fs.statSync(seedPath);
			if (stat.isFile() && stat.size > 0) {
				needCopy = false;
				seedBytes = stat.size;
			}
		} catch (e) {
			needCopy = true;
		}
		if (needCopy) {
			const rawBytes: Uint8Array = await context.resourceManager.getRawFileContent(LOCAL_RUNTIME_UML_RAWFILE_PATH);
			writeBinaryFile(seedPath, rawBytes);
			seedBytes = rawBytes.byteLength;
		}
	} catch (e) {
		const msg = e instanceof Error ? e.message : JSON.stringify(e);
		hilog.error(DOMAIN, TAG, 'extract bundled UML seed failed: %{public}s', msg);
		return { ok: false, meta: null, error: `Seed extraction failed: ${msg}` };
	}

	try {
		const prep = await linuxVm.prepareDisk(seedPath, umlDir, LOCAL_RUNTIME_UML_DISK_FILENAME);
		if (!prep.ok || prep.diskPath === '') {
			return {
				ok: false,
				meta: null,
				error: prep.error !== '' ? prep.error : 'Failed to materialize UML rootfs disk',
			};
		}
		const meta: BuiltinVmMeta = {
			diskPath: prep.diskPath,
			seedPath: seedPath,
			seedBytes: seedBytes,
			seedSha256: LOCAL_RUNTIME_UML_SEED_SHA256,
			distro: LOCAL_RUNTIME_CONTAINER_DISTRO,
			arch: LOCAL_RUNTIME_CONTAINER_ARCH,
			installedAtMs: Date.now(),
		};
		writeBuiltinVmMeta(umlDir, meta);
		return { ok: true, meta: meta, error: '' };
	} catch (e) {
		const msg = e instanceof Error ? e.message : JSON.stringify(e);
		return { ok: false, meta: null, error: msg };
	}
}

/**
 * Start the built-in ARM64 UML 6.18 Linux runtime from the materialized
 * sandbox sparse ext4 disk (`filesDir/linux-runtime/uml/rootfs.img`).
 */
export function startBuiltinVm(
	filesDir: string,
	port: number = LOCAL_RUNTIME_UML_DEFAULT_PORT,
	memoryMb: number = LOCAL_RUNTIME_UML_DEFAULT_MEMORY_MB,
	cpuCount: number = LOCAL_RUNTIME_UML_DEFAULT_CPUS,
): BuiltinVmStartResult {
	const meta = readBuiltinVmMeta(filesDir);
	if (meta === null) {
		return {
			ok: false,
			running: false,
			forwardPort: 0,
			error: 'UML rootfs disk not initialized',
		};
	}
	const umlDir = builtinVmDirOf(filesDir);
	const cacheDir = `${umlDir}/cache`;
	const mgmtDir = `${umlDir}/mgmt`;
	mkdirSafe(cacheDir);
	mkdirSafe(mgmtDir);

	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_UML_DEFAULT_PORT;
	const safeMem = memoryMb >= 256 && memoryMb <= 4096 ? Math.round(memoryMb) : LOCAL_RUNTIME_UML_DEFAULT_MEMORY_MB;
	const safeCpus = Math.max(1, Math.min(4, Math.round(cpuCount)));

	try {
		const res = linuxVm.startVm({
			diskPath: meta.diskPath,
			cacheDir: cacheDir,
			managementDir: mgmtDir,
			memoryMb: safeMem,
			cpuCount: safeCpus,
			forwardPort: safePort,
		});
		return {
			ok: res.ok === true,
			running: res.running === true,
			forwardPort: typeof res.forwardPort === 'number' ? res.forwardPort : safePort,
			error: typeof res.error === 'string' ? res.error : '',
		};
	} catch (e) {
		return {
			ok: false,
			running: false,
			forwardPort: 0,
			error: e instanceof Error ? e.message : JSON.stringify(e),
		};
	}
}

/**
 * Build short guest bootstrap steps that preserve HiSH's `udhcpc` DHCP/DNS
 * lease (falling back to static SLiRP settings only when absent) and start the
 * real `musepi serve` daemon when `/usr/local/bin/musepi` is installed (falling
 * back to the Node `/health` responder or BusyBox `httpd` beforehand).
 */
export function buildBuiltinVmBootstrapSteps(port: number = LOCAL_RUNTIME_UML_DEFAULT_PORT): string[] {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_UML_DEFAULT_PORT;
	const payload = `{"ok":true,"service":"musepi-uml-runtime","arch":"arm64","port":${safePort},"wsPath":"/ws"}`;
	return [
		`ip link set lo up 2>/dev/null; ip link set eth0 up 2>/dev/null; if ! ip addr show eth0 2>/dev/null | grep -q 'inet '; then udhcpc -i eth0 -n -q -s /usr/share/udhcpc/default.script 2>/dev/null || (ip addr replace 10.0.2.15/24 dev eth0 2>/dev/null; ip route replace default via 10.0.2.2 dev eth0 2>/dev/null); fi; grep -q nameserver /etc/resolv.conf 2>/dev/null || echo nameserver 10.0.2.3>/etc/resolv.conf`,
		`mkdir -p /tmp/mw /root/.musepi/agent /root/workspace && printf '${payload}\\n'>/tmp/mw/health && printf '#!/bin/sh\\nprintf "HTTP/1.1 200 OK\\\\r\\\\nContent-Type: application/json\\\\r\\\\nConnection: close\\\\r\\\\n\\\\r\\\\n"\\ncat /tmp/mw/health\\n'>/tmp/mw/reply.sh && chmod +x /tmp/mw/reply.sh`,
		`if [ -x /usr/local/bin/musepi ]; then (test -s /root/.musepi/local-daemon.token || head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \\n' > /root/.musepi/local-daemon.token); chmod 600 /root/.musepi/local-daemon.token; T="$(cat /root/.musepi/local-daemon.token)"; (pgrep -f "[m]usepi serve" >/dev/null 2>&1 || (pkill -f "[m]usepi-health.js" 2>/dev/null; killall nc httpd 2>/dev/null; (cd /root/workspace && HOME=/root PI_CODING_AGENT_DIR=/root/.musepi/agent /usr/local/bin/musepi serve --port ${safePort} --host 0.0.0.0 --remote-token "$T" </dev/null >/tmp/musepi-daemon.log 2>&1 & echo $! > /tmp/musepi-daemon.pid))) && echo MUSEPI_DAEMON_OK; elif command -v node >/dev/null 2>&1 && [ -f /root/musepi-health.js ]; then (pgrep -f "[m]usepi-health.js" >/dev/null 2>&1 || (node /root/musepi-health.js </dev/null >/tmp/musepi-health.log 2>&1 &)) && echo MUSEPI_HEALTH_OK; elif command -v httpd >/dev/null 2>&1; then killall httpd 2>/dev/null; httpd -p ${safePort} -h /tmp/mw && echo MUSEPI_HEALTH_OK; else pkill -f "[/]tmp/mw/reply.sh" 2>/dev/null; killall nc 2>/dev/null; (while true; do nc -l -p ${safePort} -e /tmp/mw/reply.sh >/dev/null 2>&1 || break; done) </dev/null >/dev/null 2>&1 & echo MUSEPI_HEALTH_OK; fi`,
	];
}

/** Build Alpine v3.24 `musepi-linux-musl-arm64` daemon install + start steps. */
export function buildBuiltinVmDaemonSetupSteps(
	port: number = LOCAL_RUNTIME_UML_DEFAULT_PORT,
	downloadUrl: string = 'https://github.com/MuseLinn/MusePi/releases/latest/download/musepi-linux-musl-arm64',
): string[] {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_UML_DEFAULT_PORT;
	const safeUrl = downloadUrl.replace(/'/g, '').trim();
	const isGzipUrl = /\.gz(\?.*)?$/i.test(safeUrl);
	const downloadStep = isGzipUrl
		? `curl -fL --retry 2 '${safeUrl}' -o /usr/local/bin/musepi.tmp.gz && gzip -dc /usr/local/bin/musepi.tmp.gz > /usr/local/bin/musepi.tmp && rm -f /usr/local/bin/musepi.tmp.gz && mv /usr/local/bin/musepi.tmp /usr/local/bin/musepi`
		: `curl -fL --retry 2 '${safeUrl}' -o /usr/local/bin/musepi.tmp && mv /usr/local/bin/musepi.tmp /usr/local/bin/musepi`;
	return [
		`printf 'https://mirrors.aliyun.com/alpine/v3.24/main\\nhttps://mirrors.aliyun.com/alpine/v3.24/community\\n'>/etc/apk/repositories && apk add --no-cache bash ca-certificates curl git libstdc++ libgcc openssl`,
		`mkdir -p /root/.musepi/agent /root/workspace /usr/local/bin && if [ ! -x /usr/local/bin/musepi ]; then if [ -f /root/musepi-linux-musl-arm64.gz ]; then gzip -dc /root/musepi-linux-musl-arm64.gz > /usr/local/bin/musepi; elif [ -f /root/musepi-linux-musl-arm64 ]; then cp /root/musepi-linux-musl-arm64 /usr/local/bin/musepi; else ${downloadStep}; fi; chmod 755 /usr/local/bin/musepi; fi && /usr/local/bin/musepi --version`,
		`(test -s /root/.musepi/local-daemon.token || openssl rand -hex 24 > /root/.musepi/local-daemon.token) && chmod 600 /root/.musepi/local-daemon.token && T="$(cat /root/.musepi/local-daemon.token)" && pkill -f "[m]usepi serve" 2>/dev/null; pkill -f "[m]usepi-health.js" 2>/dev/null; pkill -f "[/]tmp/mw/reply.sh" 2>/dev/null; killall nc httpd 2>/dev/null; (cd /root/workspace && HOME=/root PI_CODING_AGENT_DIR=/root/.musepi/agent /usr/local/bin/musepi serve --port ${safePort} --host 0.0.0.0 --remote-token "$T" </dev/null >/tmp/musepi-daemon.log 2>&1 & echo $! > /tmp/musepi-daemon.pid) && OK=0; i=0; while [ $i -lt 60 ]; do curl -fsS http://127.0.0.1:${safePort}/health >/dev/null 2>&1 && OK=1 && echo MUSEPI_DAEMON_OK && break; i=$((i+1)); sleep 1; done; if [ "$OK" != "1" ]; then tail -n 20 /tmp/musepi-daemon.log 2>/dev/null || true; fi`,
	];
}

/**
 * Read the persistent bearer token stored inside the running UML guest over the
 * private native console (never exposed via HTTP `/health`). Returns `''` when absent.
 */
export async function readBuiltinVmDaemonToken(): Promise<string> {
	const res = await execInBuiltinVm('cat /root/.musepi/local-daemon.token 2>/dev/null || true', 8000);
	if (!res.ok) {
		return '';
	}
	const lines = res.output.split('\n');
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		const candidate = lines[i].trim().toLowerCase();
		if (/^[0-9a-f]{32,128}$/.test(candidate)) {
			return candidate;
		}
	}
	return '';
}

/** Build the fallback `nc` listener step used only when neither Node nor BusyBox `httpd` is present. */
export function buildBuiltinVmNcFallbackStep(port: number = LOCAL_RUNTIME_UML_DEFAULT_PORT): string {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_UML_DEFAULT_PORT;
	return `(while true; do nc -l -p ${safePort} -e /tmp/mw/reply.sh >/dev/null 2>&1 || break; done) </dev/null >/dev/null 2>&1 & echo MUSEPI_HEALTH_OK`;
}

/** Build the Alpine v3.24 mirror + Node.js install + real Node `/health` server steps. */
export function buildBuiltinVmNodeSetupSteps(port: number = LOCAL_RUNTIME_UML_DEFAULT_PORT): string[] {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_UML_DEFAULT_PORT;
	const jsLines: string[] = [
		`const http=require("http");`,
		`const body=JSON.stringify({ok:true,service:"musepi-uml-runtime",arch:"arm64",nodeVersion:process.version,wsPath:"/ws"});`,
		`http.createServer((req,res)=>{res.writeHead(200,{"Content-Type":"application/json"});res.end(body);}).listen(${safePort},"0.0.0.0");`,
	];
	const serverScript = jsLines.join('');
	return [
		`printf 'https://mirrors.aliyun.com/alpine/v3.24/main\\nhttps://mirrors.aliyun.com/alpine/v3.24/community\\n'>/etc/apk/repositories`,
		`apk add --no-cache nodejs npm curl git`,
		`printf '%s\\n' '${serverScript}' >/root/musepi-health.js && pkill -f musepi-health.js 2>/dev/null; pkill -f /tmp/mw/reply.sh 2>/dev/null; killall nc httpd 2>/dev/null; (node /root/musepi-health.js </dev/null >/tmp/musepi-health.log 2>&1 &) && sleep 1 && node -v && echo MUSEPI_NODE_OK`,
	];
}

/**
 * Configure guest SLiRP networking (`eth0` explicitly UP, `10.0.2.15/24`,
 * gateway `10.0.2.2`, DNS `10.0.2.3`) and launch a `/health` responder on `port`.
 */
export async function bootstrapBuiltinVmGuest(
	port: number = LOCAL_RUNTIME_UML_DEFAULT_PORT,
): Promise<boolean> {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_UML_DEFAULT_PORT;
	const steps = buildBuiltinVmBootstrapSteps(safePort);
	let lastOutput = '';
	for (const step of steps) {
		const res = await execInBuiltinVm(step, 12000);
		if (!res.ok) {
			return false;
		}
		lastOutput = res.output;
	}
	if (lastOutput.indexOf('MUSEPI_DAEMON_OK') >= 0 || lastOutput.indexOf('MUSEPI_HEALTH_OK') >= 0) {
		return true;
	}
	if (lastOutput.indexOf('MUSEPI_NO_HTTPD') >= 0) {
		const fb = await execInBuiltinVm(buildBuiltinVmNcFallbackStep(safePort), 10000);
		return fb.ok && fb.output.indexOf('MUSEPI_HEALTH_OK') >= 0;
	}
	return false;
}

/**
 * Install (or reuse pre-staged) real `musepi-linux-musl-arm64` binary inside
 * the ARM64 UML 6.18 guest and launch `musepi serve --host 0.0.0.0 --port <port>`
 * with persistent `/root/.musepi` config/sessions and bearer token authentication.
 */
export async function installDaemonInBuiltinVm(
	port: number = LOCAL_RUNTIME_UML_DEFAULT_PORT,
	downloadUrl?: string,
): Promise<BuiltinVmExecResult> {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_UML_DEFAULT_PORT;
	await bootstrapBuiltinVmGuest(safePort);
	const steps = buildBuiltinVmDaemonSetupSteps(safePort, downloadUrl);
	let lastRes: BuiltinVmExecResult = { ok: false, output: '', timedOut: false, error: '' };
	for (let i = 0; i < steps.length; i += 1) {
		const timeout = i === 1 ? 180000 : 60000;
		const res = await execInBuiltinVm(steps[i], timeout);
		lastRes = res;
		if (!res.ok) {
			return res;
		}
	}
	return lastRes;
}

/**
 * Install `nodejs`, `npm`, `curl`, and `git` from Alpine v3.24 (Aliyun mirror)
 * inside the running ARM64 UML guest and start a real Node HTTP `/health`
 * service on `0.0.0.0:<port>` forwarded to `http://127.0.0.1:<port>/health`.
 */
export async function installNodeInBuiltinVm(
	port: number = LOCAL_RUNTIME_UML_DEFAULT_PORT,
): Promise<BuiltinVmExecResult> {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_UML_DEFAULT_PORT;
	await bootstrapBuiltinVmGuest(safePort);
	const steps = buildBuiltinVmNodeSetupSteps(safePort);
	let lastRes: BuiltinVmExecResult = { ok: false, output: '', timedOut: false, error: '' };
	for (let i = 0; i < steps.length; i += 1) {
		const timeout = i === 1 ? 120000 : 20000;
		const res = await execInBuiltinVm(steps[i], timeout);
		lastRes = res;
		if (!res.ok) {
			return res;
		}
	}
	return lastRes;
}

/** Stop the built-in ARM64 UML 6.18 runtime cleanly via mconsole shutdown ladder. */
export async function stopBuiltinVm(): Promise<boolean> {
	try {
		const res = await linuxVm.stopVm();
		return res.ok === true && res.stopped === true;
	} catch (e) {
		return false;
	}
}

/** Read recent console log lines from the built-in UML ring buffer, redacting bearer tokens. */
export function readBuiltinVmLogs(limit: number = 120): string[] {
	const safeLimit = Math.max(1, Math.min(256, Math.round(limit)));
	try {
		const logs = linuxVm.readLogs(safeLimit);
		if (!Array.isArray(logs)) {
			return [];
		}
		const redacted: string[] = [];
		for (let i = 0; i < logs.length; i += 1) {
			const rawLine = typeof logs[i] === 'string' ? logs[i] : '';
			redacted.push(
				rawLine
					.replace(/(\btoken=)([0-9a-f]{24,128})/gi, '$1[redacted]')
					.replace(/(--remote-token\s+)([0-9a-f]{24,128})/gi, '$1[redacted]')
					.replace(/^[0-9a-f]{40,128}$/i, '[redacted-token]'),
			);
		}
		return redacted;
	} catch (e) {
		return [];
	}
}

/** Execute a shell command inside the running ARM64 UML guest. */
export async function execInBuiltinVm(
	command: string,
	timeoutMs: number = 15000,
): Promise<BuiltinVmExecResult> {
	const safeTimeout = Math.max(1000, Math.min(180000, Math.round(timeoutMs)));
	try {
		const res = await linuxVm.execCommand(command, safeTimeout);
		return {
			ok: res.ok === true,
			output: typeof res.output === 'string' ? res.output : '',
			timedOut: res.timedOut === true,
			error: typeof res.error === 'string' ? res.error : '',
		};
	} catch (e) {
		return {
			ok: false,
			output: '',
			timedOut: false,
			error: e instanceof Error ? e.message : JSON.stringify(e),
		};
	}
}

function unlinkSafe(path: string): boolean {
	try {
		fs.unlinkSync(path);
		return true;
	} catch (e) {
		return false;
	}
}

function clearDirEntriesSafe(dirPath: string): void {
	try {
		const entries = fs.listFileSync(dirPath);
		for (const entry of entries) {
			unlinkSafe(`${dirPath}/${entry}`);
		}
	} catch (e) {
		// Directory absent
	}
}

/**
 * Safely stop the running UML instance and remove `rootfs.img`, `uml-meta.json`,
 * and `cache`/`mgmt` runtime artifacts so the next start re-materializes cleanly
 * from the bundled rawfile seed.
 */
export async function resetBuiltinVmDisk(filesDir: string): Promise<boolean> {
	const umlDir = builtinVmDirOf(filesDir);
	if (umlDir === '') {
		return false;
	}
	await stopBuiltinVm();
	let removedAny = false;
	removedAny = unlinkSafe(`${umlDir}/${LOCAL_RUNTIME_UML_DISK_FILENAME}`) || removedAny;
	removedAny = unlinkSafe(`${umlDir}/${LOCAL_RUNTIME_UML_META_FILENAME}`) || removedAny;
	removedAny = unlinkSafe(`${umlDir}/${LOCAL_RUNTIME_UML_SEED_FILENAME}`) || removedAny;
	clearDirEntriesSafe(`${umlDir}/cache`);
	clearDirEntriesSafe(`${umlDir}/mgmt`);
	return removedAny;
}
