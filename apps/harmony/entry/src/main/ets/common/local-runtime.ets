import { http } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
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

/** PrefsStore key storing the preferred runtime mirror id (`auto`, preset id, or `custom`). */
export const LOCAL_RUNTIME_MIRROR_ID_PREF_KEY: string = 'localRuntimeMirrorId';

/** PrefsStore key storing an optional user-configured custom mirror base URL. */
export const LOCAL_RUNTIME_CUSTOM_MIRROR_PREF_KEY: string = 'localRuntimeCustomMirror';

/** Sandbox subdirectory inside `filesDir` for the on-demand Linux rootfs image. */
export const LOCAL_RUNTIME_DIR_NAME: string = 'linux-runtime';

/** Local ext4 rootfs image filename ready for `uml-ohos` on-device boot. */
export const LOCAL_RUNTIME_IMAGE_FILENAME: string = 'rootfs.ext4';

/** Metadata JSON written beside `rootfs.ext4` after a verified download. */
export const LOCAL_RUNTIME_META_FILENAME: string = 'runtime-meta.json';

/** Default remote artifact filename fetched from a mirror base URL. */
export const LOCAL_RUNTIME_REMOTE_ARTIFACT: string = 'alpine-minirootfs-3.21.3-aarch64.tar.gz';

/** Runtime edition identifiers for the dual-edition HarmonyOS Code Workbench. */
export const LOCAL_RUNTIME_EDITION_OPENEULER: string = 'openeuler';
export const LOCAL_RUNTIME_EDITION_ALPINE: string = 'alpine';

/** Built-in lightweight container distribution metadata (Edition 2). */
export const LOCAL_RUNTIME_CONTAINER_DISTRO: string = 'Alpine 3.21.3';
export const LOCAL_RUNTIME_CONTAINER_ARCH: string = 'aarch64';

/** Official SHA-256 digest for `alpine-minirootfs-3.21.3-aarch64.tar.gz`. */
export const LOCAL_RUNTIME_ALPINE_SHA256: string =
	'ead8a4b37867bd19e7417dd078748e2312c0aea364403d96758d63ea8ff261ea';

/** Official HarmonyOS Fusion Development Engine (openEuler) package bundle name. */
export const LOCAL_RUNTIME_OPENEULER_BUNDLE: string =
	'com.huawei.developer.rgm.images_openeuler22.03';

/** Bellard TinyEMU RISC-V 64 disk image archive filename. */
export const LOCAL_RUNTIME_VM_ARTIFACT: string = 'diskimage-linux-riscv-2018-09-23.tar.gz';

/** Official SHA-256 digest for `diskimage-linux-riscv-2018-09-23.tar.gz`. */
export const LOCAL_RUNTIME_VM_SHA256: string =
	'808ecc1b32efdd76103172129b77b46002a616dff2270664207c291e4fde9e14';

/** Official SHA-256 digest of the uncompressed tar when HTTP auto-decodes `Content-Encoding: x-gzip`. */
export const LOCAL_RUNTIME_VM_TAR_SHA256: string =
	'69157a04d9effa27ecbee471bde678b6ecff20d295e72825d347eb68d33e7283';

/** Official download URL for the Bellard TinyEMU RISC-V 64 disk image. */
export const LOCAL_RUNTIME_VM_URL: string =
	'https://bellard.org/tinyemu/diskimage-linux-riscv-2018-09-23.tar.gz';

/** Approximate compressed archive size (~7.6 MB) for display before Content-Length arrives. */
export const LOCAL_RUNTIME_VM_APPROX_BYTES: number = 7969810;

/** Subdirectory inside `filesDir/linux-runtime/` for the built-in TinyEMU VM. */
export const LOCAL_RUNTIME_VM_SUBDIR: string = 'vm';

/** Metadata JSON written beside extracted VM disk files. */
export const LOCAL_RUNTIME_VM_META_FILENAME: string = 'vm-meta.json';

/** Default loopback port forwarded from host `127.0.0.1` into the VM guest. */
export const LOCAL_RUNTIME_VM_DEFAULT_PORT: number = 3113;

/** Default guest RAM size in megabytes for TinyEMU RISC-V 64. */
export const LOCAL_RUNTIME_VM_DEFAULT_MEMORY_MB: number = 256;

/** Default per-mirror HEAD probe timeout in milliseconds. */
export const DEFAULT_MIRROR_PROBE_TIMEOUT_MS: number = 1500;

/** Native TinyEMU RISC-V 64 VM engine readiness and runtime snapshot. */
export interface BuiltinVmEngineInfo {
	available: boolean;
	engine: string;
	arch: string;
	abi: string;
	running: boolean;
	booted: boolean;
	forwardPort: number;
	logCount: number;
}

/** Persisted metadata for an extracted TinyEMU RISC-V 64 VM disk image. */
export interface BuiltinVmMeta {
	artifactName: string;
	sourceUrl: string;
	archiveBytes: number;
	sha256: string;
	sha256Verified: boolean;
	biosPath: string;
	kernelPath: string;
	rootfsPath: string;
	installedAtMs: number;
}

/** Outcome of downloading, verifying, and extracting the built-in VM disk image. */
export interface BuiltinVmInstallResult {
	ok: boolean;
	cancelled: boolean;
	bytes: number;
	sha256: string;
	meta: BuiltinVmMeta | null;
	error: string;
}

/** Outcome of starting the built-in TinyEMU RISC-V 64 VM. */
export interface BuiltinVmStartResult {
	ok: boolean;
	running: boolean;
	forwardPort: number;
	error: string;
}

/** Outcome of running a shell command inside the running VM guest. */
export interface BuiltinVmExecResult {
	ok: boolean;
	output: string;
	timedOut: boolean;
	error: string;
}

interface RawBuiltinVmMeta {
	artifactName?: string;
	sourceUrl?: string;
	archiveBytes?: number;
	sha256?: string;
	sha256Verified?: boolean;
	biosPath?: string;
	kernelPath?: string;
	rootfsPath?: string;
	installedAtMs?: number;
}

/** Resolved HarmonyOS form factor and dual-edition priority order. */
export interface RuntimeFormFactorInfo {
	formFactor: string;
	isPcMode: boolean;
	primaryEdition: string;
	secondaryEdition: string;
	editionOrder: string[];
	deviceType: string;
	freeformWindow: boolean;
}

/** Mirror preset entry for global + China accelerated runtime downloads. */
export interface LocalRuntimeMirrorPreset {
	id: string;
	region: string;
	label: string;
	probeUrl: string;
	imageBaseUrl: string;
}

/** Live reachability & latency result for one mirror preset. */
export interface LocalRuntimeMirrorProbe {
	id: string;
	region: string;
	label: string;
	probeUrl: string;
	imageBaseUrl: string;
	reachable: boolean;
	latencyMs: number | null;
	statusCode: number;
}

/** Aggregate result of racing all configured runtime mirrors in parallel. */
export interface LocalRuntimeMirrorRaceResult {
	fastestId: string | null;
	probes: LocalRuntimeMirrorProbe[];
	probedAtMs: number;
}

/** On-disk footprint and metadata of the downloaded sandbox Linux image. */
export interface LocalRuntimeStorageInfo {
	dirPath: string;
	imagePath: string;
	installed: boolean;
	bytes: number;
	sha256: string;
	sha256Verified: boolean;
	distroVersion: string;
	arch: string;
	artifactName: string;
	mirrorId: string;
	sourceUrl: string;
	updatedAtMs: number;
}

/** Streaming download + verification progress snapshot. */
export interface LocalRuntimeDownloadProgress {
	receivedBytes: number;
	totalBytes: number;
	percent: number;
	stage: string;
}

/** Final outcome of an on-demand runtime image download. */
export interface LocalRuntimeDownloadResult {
	ok: boolean;
	cancelled: boolean;
	bytes: number;
	sha256: string;
	imagePath: string;
	error: string;
}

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

interface StoredRuntimeMeta {
	sha256: string;
	sha256Verified: boolean;
	distroVersion: string;
	arch: string;
	artifactName: string;
	mirrorId: string;
	sourceUrl: string;
	updatedAtMs: number;
	bytes: number;
}

/** Built-in Global + China mirrors raced with a 1.5s HEAD timeout. */
export const LOCAL_RUNTIME_MIRRORS: LocalRuntimeMirrorPreset[] = [
	{
		id: 'github',
		region: 'global',
		label: 'GitHub Releases',
		probeUrl: 'https://github.com/musepi-ai/musepi-linux-runtime/releases',
		imageBaseUrl: 'https://github.com/musepi-ai/musepi-linux-runtime/releases/latest/download',
	},
	{
		id: 'cloudflare',
		region: 'global',
		label: 'Cloudflare CDN',
		probeUrl: 'https://dl-cdn.alpinelinux.org/alpine/v3.21/releases/aarch64/alpine-minirootfs-3.21.3-aarch64.tar.gz',
		imageBaseUrl: 'https://dl-cdn.alpinelinux.org/alpine/v3.21/releases/aarch64',
	},
	{
		id: 'tuna',
		region: 'cn',
		label: 'Tsinghua TUNA',
		probeUrl: 'https://mirrors.tuna.tsinghua.edu.cn/alpine/v3.21/releases/aarch64/alpine-minirootfs-3.21.3-aarch64.tar.gz',
		imageBaseUrl: 'https://mirrors.tuna.tsinghua.edu.cn/alpine/v3.21/releases/aarch64',
	},
	{
		id: 'aliyun',
		region: 'cn',
		label: 'Aliyun Mirror',
		probeUrl: 'https://mirrors.aliyun.com/alpine/v3.21/releases/aarch64/alpine-minirootfs-3.21.3-aarch64.tar.gz',
		imageBaseUrl: 'https://mirrors.aliyun.com/alpine/v3.21/releases/aarch64',
	},
	{
		id: 'huawei',
		region: 'cn',
		label: 'Huawei Cloud',
		probeUrl: 'https://repo.huaweicloud.com/alpine/v3.21/releases/aarch64/alpine-minirootfs-3.21.3-aarch64.tar.gz',
		imageBaseUrl: 'https://repo.huaweicloud.com/alpine/v3.21/releases/aarch64',
	},
];

/** Cooperative cancellation token for an in-flight streaming download. */
export class LocalRuntimeDownloadHandle {
	private cancelled: boolean = false;
	private activeRequest: http.HttpRequest | null = null;

	attach(request: http.HttpRequest): void {
		this.activeRequest = request;
		if (this.cancelled) {
			this.destroyActive();
		}
	}

	detach(): void {
		this.activeRequest = null;
	}

	isCancelled(): boolean {
		return this.cancelled;
	}

	cancel(): void {
		this.cancelled = true;
		this.destroyActive();
	}

	private destroyActive(): void {
		const req = this.activeRequest;
		this.activeRequest = null;
		if (req !== null) {
			try {
				req.destroy();
			} catch (e) {
				hilog.warn(DOMAIN, TAG, 'cancel destroy failed: %{public}s', JSON.stringify(e));
			}
		}
	}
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

/** Validate and normalize a custom mirror base URL (`http://` or `https://`). */
export function parseCustomMirrorUrl(raw: string): string | null {
	const trimmed = raw.trim();
	if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) {
		return null;
	}
	return trimmed.replace(/\/+$/, '');
}

/** Read the saved runtime mirror preference (`auto`, preset id, or `custom`). */
export function readSavedLocalRuntimeMirrorId(): string {
	const saved = PrefsStore.get(LOCAL_RUNTIME_MIRROR_ID_PREF_KEY, 'auto').trim();
	return saved !== '' ? saved : 'auto';
}

/** Persist the chosen runtime mirror id. */
export function writeSavedLocalRuntimeMirrorId(mirrorId: string): void {
	const clean = mirrorId.trim();
	PrefsStore.set(LOCAL_RUNTIME_MIRROR_ID_PREF_KEY, clean !== '' ? clean : 'auto');
}

/** Read the persisted custom mirror base URL, or null when unset/invalid. */
export function readSavedCustomMirrorUrl(): string | null {
	return parseCustomMirrorUrl(PrefsStore.get(LOCAL_RUNTIME_CUSTOM_MIRROR_PREF_KEY, ''));
}

/** Persist or clear the custom mirror base URL. */
export function writeSavedCustomMirrorUrl(url: string | null): void {
	if (url === null) {
		PrefsStore.set(LOCAL_RUNTIME_CUSTOM_MIRROR_PREF_KEY, '');
		return;
	}
	const parsed = parseCustomMirrorUrl(url);
	PrefsStore.set(LOCAL_RUNTIME_CUSTOM_MIRROR_PREF_KEY, parsed !== null ? parsed : '');
}

/** Combine built-in Global/China mirrors with an optional user custom mirror. */
export function resolveMirrorPresets(customMirrorUrl: string | null): LocalRuntimeMirrorPreset[] {
	const out: LocalRuntimeMirrorPreset[] = [];
	for (const preset of LOCAL_RUNTIME_MIRRORS) {
		out.push({
			id: preset.id,
			region: preset.region,
			label: preset.label,
			probeUrl: preset.probeUrl,
			imageBaseUrl: preset.imageBaseUrl,
		});
	}
	const parsedCustom = customMirrorUrl !== null ? parseCustomMirrorUrl(customMirrorUrl) : null;
	if (parsedCustom !== null) {
		out.push({
			id: 'custom',
			region: 'custom',
			label: 'Custom Mirror',
			probeUrl: parsedCustom,
			imageBaseUrl: parsedCustom,
		});
	}
	return out;
}

/** Build the downloadable artifact URL from a mirror base URL. */
export function resolveLocalRuntimeImageUrl(
	baseUrl: string,
	artifactName: string = LOCAL_RUNTIME_REMOTE_ARTIFACT,
): string {
	const trimmed = baseUrl.trim().replace(/\/+$/, '');
	if (trimmed.endsWith('.ext4') || trimmed.endsWith('.tar.gz') || trimmed.endsWith('.img')) {
		return trimmed;
	}
	return `${trimmed}/${artifactName}`;
}

/** Pick the fastest reachable mirror id from a set of probe outcomes. */
export function pickFastestMirrorId(probes: LocalRuntimeMirrorProbe[]): string | null {
	let bestId: string | null = null;
	let bestMs: number = Number.MAX_SAFE_INTEGER;
	for (const probe of probes) {
		if (probe.reachable && probe.latencyMs !== null && probe.latencyMs < bestMs) {
			bestMs = probe.latencyMs;
			bestId = probe.id;
		}
	}
	return bestId;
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

/**
 * Resolve current HarmonyOS form factor and primary runtime edition.
 *
 * On HarmonyOS PC (`2in1` / `pc`) or a tablet switched into freeform computer
 * mode, Edition 1 (official Fusion Dev Engine · openEuler) is promoted to the
 * primary top option. On Phone / Tablet touch mode, Edition 2 (on-demand
 * sandbox Alpine 3.21.3 aarch64) is primary and Edition 1 is clearly badged
 * as HarmonyOS PC & tablet computer mode only.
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
	const primaryEdition = isPcMode ? LOCAL_RUNTIME_EDITION_OPENEULER : LOCAL_RUNTIME_EDITION_ALPINE;
	const secondaryEdition = isPcMode ? LOCAL_RUNTIME_EDITION_ALPINE : LOCAL_RUNTIME_EDITION_OPENEULER;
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

/**
 * Resolve the expected official SHA-256 for built-in Alpine 3.21.3 mirrors.
 * Custom mirrors return `''` so arbitrary user images still compute and store
 * their live SHA-256 without failing against the Alpine digest.
 */
export function expectedSha256ForMirror(mirrorId: string, imageUrl: string): string {
	if (mirrorId === 'custom') {
		return '';
	}
	if (imageUrl.endsWith(`/${LOCAL_RUNTIME_REMOTE_ARTIFACT}`)) {
		return LOCAL_RUNTIME_ALPINE_SHA256;
	}
	return '';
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
 */
export function buildOpenEulerBootstrapCommand(port: number): string {
	const safePort = port >= 1 && port <= 65535 ? port : DEFAULT_LOCAL_LINUX_PORTS[0];
	return `dnf install -y git curl unzip bash && curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port ${safePort}`;
}

/** Copyable 1-line bootstrap command for openEuler (Fusion Dev Engine), Alpine (HiShell / Termony), or Debian/Ubuntu. */
export function buildLocalLinuxBootstrapCommand(distro: string, port: number): string {
	const safePort = port >= 1 && port <= 65535 ? port : DEFAULT_LOCAL_LINUX_PORTS[0];
	if (distro === 'openeuler') {
		return buildOpenEulerBootstrapCommand(safePort);
	}
	if (distro === 'debian') {
		return `curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port ${safePort}`;
	}
	return `apk add --no-cache bash curl libstdc++ && curl -fsSL https://bun.sh/install | bash && ~/.bun/bin/bunx musepi daemon --host 127.0.0.1 --port ${safePort}`;
}

/** Normalize a 64-char hex SHA-256 string (empty if invalid/unset). */
export function normalizeSha256(raw: string): string {
	const clean = raw.trim().toLowerCase();
	return /^[0-9a-f]{64}$/.test(clean) ? clean : '';
}

/** Format raw digest bytes into lowercase hex. */
export function bytesToHex(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < bytes.length; i += 1) {
		out += bytes[i].toString(16).padStart(2, '0');
	}
	return out;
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

async function probeSingleMirror(
	preset: LocalRuntimeMirrorPreset,
	timeoutMs: number,
): Promise<LocalRuntimeMirrorProbe> {
	const startedAt = Date.now();
	const request = http.createHttp();
	try {
		const response: http.HttpResponse = await request.request(preset.probeUrl, {
			method: http.RequestMethod.HEAD,
			connectTimeout: timeoutMs,
			readTimeout: timeoutMs,
			usingCache: false,
		});
		const elapsed = Math.max(1, Date.now() - startedAt);
		const ok = response.responseCode >= 200 && response.responseCode < 400;
		return {
			id: preset.id,
			region: preset.region,
			label: preset.label,
			probeUrl: preset.probeUrl,
			imageBaseUrl: preset.imageBaseUrl,
			reachable: ok,
			latencyMs: ok ? elapsed : null,
			statusCode: response.responseCode,
		};
	} catch (e) {
		return {
			id: preset.id,
			region: preset.region,
			label: preset.label,
			probeUrl: preset.probeUrl,
			imageBaseUrl: preset.imageBaseUrl,
			reachable: false,
			latencyMs: null,
			statusCode: 0,
		};
	} finally {
		try {
			request.destroy();
		} catch (e) {
			hilog.warn(DOMAIN, TAG, 'mirror http destroy failed: %{public}s', JSON.stringify(e));
		}
	}
}

/**
 * Race all built-in Global + China mirrors (plus an optional custom mirror)
 * with concurrent `@kit.NetworkKit` HEAD probes and a 1.5s default timeout.
 */
export async function probeLocalRuntimeMirrors(
	customMirrorUrl: string | null = null,
	timeoutMs: number = DEFAULT_MIRROR_PROBE_TIMEOUT_MS,
): Promise<LocalRuntimeMirrorRaceResult> {
	const clampedTimeout = Math.max(300, Math.min(5000, Math.round(timeoutMs)));
	const presets = resolveMirrorPresets(customMirrorUrl);
	const tasks: Promise<LocalRuntimeMirrorProbe>[] = presets.map(
		(preset: LocalRuntimeMirrorPreset): Promise<LocalRuntimeMirrorProbe> =>
			probeSingleMirror(preset, clampedTimeout),
	);
	const probes = await Promise.all(tasks);
	return {
		fastestId: pickFastestMirrorId(probes),
		probes: probes,
		probedAtMs: Date.now(),
	};
}

/** Resolve the sandbox `filesDir/linux-runtime` directory path. */
export function localRuntimeDirOf(filesDir: string): string {
	const clean = filesDir.replace(/\/+$/, '');
	return clean !== '' ? `${clean}/${LOCAL_RUNTIME_DIR_NAME}` : '';
}

function readStoredRuntimeMeta(metaPath: string): StoredRuntimeMeta | null {
	try {
		const raw = fs.readTextSync(metaPath);
		const parsed = JSON.parse(raw) as Record<string, Object>;
		const sha = typeof parsed['sha256'] === 'string' ? parsed['sha256'] as string : '';
		const shaVerified = typeof parsed['sha256Verified'] === 'boolean'
			? parsed['sha256Verified'] as boolean
			: normalizeSha256(sha) !== '';
		const distroVersion = typeof parsed['distroVersion'] === 'string' && (parsed['distroVersion'] as string).trim() !== ''
			? parsed['distroVersion'] as string
			: LOCAL_RUNTIME_CONTAINER_DISTRO;
		const arch = typeof parsed['arch'] === 'string' && (parsed['arch'] as string).trim() !== ''
			? parsed['arch'] as string
			: LOCAL_RUNTIME_CONTAINER_ARCH;
		const artifactName = typeof parsed['artifactName'] === 'string' && (parsed['artifactName'] as string).trim() !== ''
			? parsed['artifactName'] as string
			: LOCAL_RUNTIME_REMOTE_ARTIFACT;
		const mirrorId = typeof parsed['mirrorId'] === 'string' ? parsed['mirrorId'] as string : '';
		const sourceUrl = typeof parsed['sourceUrl'] === 'string' ? parsed['sourceUrl'] as string : '';
		const updatedAtMs = typeof parsed['updatedAtMs'] === 'number' ? parsed['updatedAtMs'] as number : 0;
		const bytes = typeof parsed['bytes'] === 'number' ? parsed['bytes'] as number : 0;
		return {
			sha256: sha,
			sha256Verified: shaVerified,
			distroVersion: distroVersion,
			arch: arch,
			artifactName: artifactName,
			mirrorId: mirrorId,
			sourceUrl: sourceUrl,
			updatedAtMs: updatedAtMs,
			bytes: bytes,
		};
	} catch (e) {
		return null;
	}
}

function writeStoredRuntimeMeta(metaPath: string, meta: StoredRuntimeMeta): void {
	let file: fs.File | null = null;
	try {
		file = fs.openSync(metaPath, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.READ_WRITE);
		fs.writeSync(file.fd, JSON.stringify(meta));
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'write runtime meta failed: %{public}s', JSON.stringify(e));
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

/** Inspect on-disk sandbox storage under `filesDir/linux-runtime/`. */
export function getLocalRuntimeStorageInfo(filesDir: string): LocalRuntimeStorageInfo {
	const dirPath = localRuntimeDirOf(filesDir);
	const imagePath = dirPath !== '' ? `${dirPath}/${LOCAL_RUNTIME_IMAGE_FILENAME}` : '';
	const metaPath = dirPath !== '' ? `${dirPath}/${LOCAL_RUNTIME_META_FILENAME}` : '';
	const empty: LocalRuntimeStorageInfo = {
		dirPath: dirPath,
		imagePath: imagePath,
		installed: false,
		bytes: 0,
		sha256: '',
		sha256Verified: false,
		distroVersion: LOCAL_RUNTIME_CONTAINER_DISTRO,
		arch: LOCAL_RUNTIME_CONTAINER_ARCH,
		artifactName: LOCAL_RUNTIME_REMOTE_ARTIFACT,
		mirrorId: '',
		sourceUrl: '',
		updatedAtMs: 0,
	};
	if (imagePath === '') {
		return empty;
	}
	try {
		const stat = fs.statSync(imagePath);
		if (!stat.isFile() || stat.size <= 0) {
			return empty;
		}
		const meta = readStoredRuntimeMeta(metaPath);
		return {
			dirPath: dirPath,
			imagePath: imagePath,
			installed: true,
			bytes: stat.size,
			sha256: meta !== null ? meta.sha256 : '',
			sha256Verified: meta !== null ? meta.sha256Verified : false,
			distroVersion: meta !== null ? meta.distroVersion : LOCAL_RUNTIME_CONTAINER_DISTRO,
			arch: meta !== null ? meta.arch : LOCAL_RUNTIME_CONTAINER_ARCH,
			artifactName: meta !== null ? meta.artifactName : LOCAL_RUNTIME_REMOTE_ARTIFACT,
			mirrorId: meta !== null ? meta.mirrorId : '',
			sourceUrl: meta !== null ? meta.sourceUrl : '',
			updatedAtMs: meta !== null ? meta.updatedAtMs : 0,
		};
	} catch (e) {
		return empty;
	}
}

/** Delete any downloaded image, partial download, and metadata under `filesDir/linux-runtime/`. */
export function clearLocalRuntimeImage(filesDir: string): boolean {
	const dirPath = localRuntimeDirOf(filesDir);
	if (dirPath === '') {
		return false;
	}
	const targets: string[] = [
		`${dirPath}/${LOCAL_RUNTIME_IMAGE_FILENAME}`,
		`${dirPath}/${LOCAL_RUNTIME_IMAGE_FILENAME}.part`,
		`${dirPath}/${LOCAL_RUNTIME_META_FILENAME}`,
	];
	let removedAny = false;
	for (const target of targets) {
		try {
			fs.unlinkSync(target);
			removedAny = true;
		} catch (e) {
			// File already absent
		}
	}
	return removedAny;
}

/** Compute SHA-256 of a local file using `@kit.CryptoArchitectureKit`. */
export async function computeFileSha256(filePath: string): Promise<string> {
	const md = cryptoFramework.createMd('SHA256');
	let file: fs.File | null = null;
	try {
		file = fs.openSync(filePath, fs.OpenMode.READ_ONLY);
		const buf = new ArrayBuffer(65536);
		let offset = 0;
		while (true) {
			const readLen = fs.readSync(file.fd, buf, { offset: offset });
			if (readLen <= 0) {
				break;
			}
			const view = new Uint8Array(buf, 0, readLen);
			await md.update({ data: view });
			offset += readLen;
		}
		const digest = await md.digest();
		return bytesToHex(digest.data);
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
 * Stream-download the on-demand Linux rootfs image into `filesDir/linux-runtime/rootfs.ext4`,
 * reporting incremental progress, supporting cancellation, and verifying SHA-256 via
 * `@kit.CryptoArchitectureKit` before committing atomically.
 */
export async function downloadLocalRuntimeImage(
	filesDir: string,
	imageUrl: string,
	mirrorId: string,
	expectedSha256: string,
	onProgress: (progress: LocalRuntimeDownloadProgress) => void,
	handle?: LocalRuntimeDownloadHandle,
): Promise<LocalRuntimeDownloadResult> {
	const dirPath = localRuntimeDirOf(filesDir);
	if (dirPath === '') {
		return { ok: false, cancelled: false, bytes: 0, sha256: '', imagePath: '', error: 'Sandbox filesDir unavailable' };
	}
	const imagePath = `${dirPath}/${LOCAL_RUNTIME_IMAGE_FILENAME}`;
	const partPath = `${imagePath}.part`;
	const metaPath = `${dirPath}/${LOCAL_RUNTIME_META_FILENAME}`;
	const expectedClean = normalizeSha256(expectedSha256);

	try {
		fs.mkdirSync(dirPath, true);
	} catch (e) {
		// Directory already exists
	}

	const request = http.createHttp();
	if (handle !== undefined) {
		handle.attach(request);
	}

	let partFile: fs.File | null = null;
	let receivedBytes = 0;
	let totalBytes = 0;
	let writeError = '';
	const md = cryptoFramework.createMd('SHA256');

	try {
		partFile = fs.openSync(partPath, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.READ_WRITE);
		onProgress({ receivedBytes: 0, totalBytes: 0, percent: 0, stage: 'downloading' });

		request.on('dataReceive', (chunk: ArrayBuffer): void => {
			if ((handle !== undefined && handle.isCancelled()) || writeError !== '' || partFile === null) {
				return;
			}
			try {
				if (chunk.byteLength > 0) {
					fs.writeSync(partFile.fd, chunk);
					md.updateSync({ data: new Uint8Array(chunk) });
					receivedBytes += chunk.byteLength;
					const pct = totalBytes > 0 ? Math.min(99, Math.round((receivedBytes * 100) / totalBytes)) : 0;
					onProgress({
						receivedBytes: receivedBytes,
						totalBytes: totalBytes,
						percent: pct,
						stage: 'downloading',
					});
				}
			} catch (e) {
				writeError = e instanceof Error ? e.message : JSON.stringify(e);
			}
		});

		request.on('dataReceiveProgress', (info: http.DataReceiveProgressInfo): void => {
			if (info.totalSize > 0) {
				totalBytes = info.totalSize;
			}
			const pct = totalBytes > 0 ? Math.min(99, Math.round((info.receiveSize * 100) / totalBytes)) : 0;
			onProgress({
				receivedBytes: Math.max(receivedBytes, info.receiveSize),
				totalBytes: totalBytes,
				percent: pct,
				stage: 'downloading',
			});
		});

		const statusCode = await request.requestInStream(imageUrl, {
			method: http.RequestMethod.GET,
			connectTimeout: 10000,
			readTimeout: 60000,
			usingCache: false,
		});

		if (handle !== undefined && handle.isCancelled()) {
			onProgress({ receivedBytes: receivedBytes, totalBytes: totalBytes, percent: 0, stage: 'cancelled' });
			return { ok: false, cancelled: true, bytes: 0, sha256: '', imagePath: imagePath, error: '' };
		}

		if (writeError !== '') {
			return { ok: false, cancelled: false, bytes: 0, sha256: '', imagePath: imagePath, error: writeError };
		}

		if (statusCode < 200 || statusCode >= 300 || receivedBytes <= 0) {
			return {
				ok: false,
				cancelled: false,
				bytes: 0,
				sha256: '',
				imagePath: imagePath,
				error: `HTTP ${statusCode}`,
			};
		}

		if (partFile !== null) {
			fs.closeSync(partFile);
			partFile = null;
		}

		onProgress({ receivedBytes: receivedBytes, totalBytes: Math.max(totalBytes, receivedBytes), percent: 99, stage: 'verifying' });
		const digestBlob = await md.digest();
		const actualSha256 = bytesToHex(digestBlob.data);

		if (expectedClean !== '' && actualSha256 !== expectedClean) {
			try {
				fs.unlinkSync(partPath);
			} catch (e) {
				// ignore unlink failure
			}
			onProgress({ receivedBytes: receivedBytes, totalBytes: totalBytes, percent: 0, stage: 'error' });
			return {
				ok: false,
				cancelled: false,
				bytes: 0,
				sha256: actualSha256,
				imagePath: imagePath,
				error: 'SHA-256 checksum mismatch',
			};
		}

		try {
			fs.unlinkSync(imagePath);
		} catch (e) {
			// No previous image
		}
		fs.renameSync(partPath, imagePath);
		writeStoredRuntimeMeta(metaPath, {
			sha256: actualSha256,
			sha256Verified: expectedClean !== '' ? actualSha256 === expectedClean : normalizeSha256(actualSha256) !== '',
			distroVersion: LOCAL_RUNTIME_CONTAINER_DISTRO,
			arch: LOCAL_RUNTIME_CONTAINER_ARCH,
			artifactName: LOCAL_RUNTIME_REMOTE_ARTIFACT,
			mirrorId: mirrorId,
			sourceUrl: imageUrl,
			updatedAtMs: Date.now(),
			bytes: receivedBytes,
		});
		onProgress({ receivedBytes: receivedBytes, totalBytes: receivedBytes, percent: 100, stage: 'ready' });
		return {
			ok: true,
			cancelled: false,
			bytes: receivedBytes,
			sha256: actualSha256,
			imagePath: imagePath,
			error: '',
		};
	} catch (e) {
		const isCancelled = handle !== undefined && handle.isCancelled();
		onProgress({
			receivedBytes: receivedBytes,
			totalBytes: totalBytes,
			percent: 0,
			stage: isCancelled ? 'cancelled' : 'error',
		});
		return {
			ok: false,
			cancelled: isCancelled,
			bytes: 0,
			sha256: '',
			imagePath: imagePath,
			error: isCancelled ? '' : (e instanceof Error ? e.message : JSON.stringify(e)),
		};
	} finally {
		if (partFile !== null) {
			try {
				fs.closeSync(partFile);
			} catch (e) {
				// ignore close error
			}
		}
		try {
			fs.unlinkSync(partPath);
		} catch (e) {
			// already renamed or absent
		}
		try {
			request.off('dataReceive');
			request.off('dataReceiveProgress');
			request.destroy();
		} catch (e) {
			// ignore teardown error
		}
		if (handle !== undefined) {
			handle.detach();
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

/* ---- Built-in TinyEMU RISC-V 64 Linux VM bridge ----------------------- */

/** Resolve the sandbox `filesDir/linux-runtime/vm` directory path. */
export function builtinVmDirOf(filesDir: string): string {
	const base = localRuntimeDirOf(filesDir);
	return base !== '' ? `${base}/${LOCAL_RUNTIME_VM_SUBDIR}` : '';
}

interface DownloadErrorLike {
	code?: number;
	message?: string;
}

/** Validate a SHA-256 digest for the built-in VM image (accepts gzipped `.tar.gz` or auto-decoded `.tar`). */
export function isValidBuiltinVmSha256(actualSha256: string, imageUrl: string): boolean {
	const actual = normalizeSha256(actualSha256);
	if (actual === '') {
		return false;
	}
	const expected = normalizeSha256(expectedSha256ForVmUrl(imageUrl));
	if (expected === '') {
		return true;
	}
	return actual === expected || actual === LOCAL_RUNTIME_VM_TAR_SHA256;
}

/** Format an OHOS NetStack / Error / string failure into a concise human-readable line. */
export function formatDownloadError(err: Object): string {
	if (err instanceof Error && err.message.trim() !== '') {
		return err.message.trim();
	}
	if (typeof err === 'string') {
		return (err as string).trim();
	}
	const obj = err as DownloadErrorLike;
	const msg = typeof obj.message === 'string' ? obj.message.trim() : '';
	const code = typeof obj.code === 'number' ? obj.code : 0;
	if (msg !== '' && code !== 0) {
		return `${msg} (${code})`;
	}
	if (msg !== '') {
		return msg;
	}
	if (code !== 0) {
		return `HTTP error (${code})`;
	}
	return JSON.stringify(err).slice(0, 160);
}

/** Resolve the expected SHA-256 digest for a built-in VM image URL. */
export function expectedSha256ForVmUrl(imageUrl: string): string {
	const clean = imageUrl.trim();
	if (clean === '' || clean === LOCAL_RUNTIME_VM_URL || clean.endsWith(`/${LOCAL_RUNTIME_VM_ARTIFACT}`)) {
		return LOCAL_RUNTIME_VM_SHA256;
	}
	return '';
}

function offlineBuiltinVmInfo(): BuiltinVmEngineInfo {
	return {
		available: false,
		engine: 'TinyEMU',
		arch: 'riscv64',
		abi: '',
		running: false,
		booted: false,
		forwardPort: 0,
		logCount: 0,
	};
}

/** Query the native `libmusepi_linux_vm.so` engine status safely. */
export function getBuiltinVmInfo(): BuiltinVmEngineInfo {
	try {
		const info = linuxVm.getEngineInfo();
		if (info === undefined || info === null) {
			return offlineBuiltinVmInfo();
		}
		return {
			available: info.available === true,
			engine: typeof info.engine === 'string' && info.engine !== '' ? info.engine : 'TinyEMU',
			arch: typeof info.arch === 'string' && info.arch !== '' ? info.arch : 'riscv64',
			abi: typeof info.abi === 'string' ? info.abi : '',
			running: info.running === true,
			booted: info.booted === true,
			forwardPort: typeof info.forwardPort === 'number' ? info.forwardPort : 0,
			logCount: typeof info.logCount === 'number' ? info.logCount : 0,
		};
	} catch (e) {
		return offlineBuiltinVmInfo();
	}
}

/** Read and validate `filesDir/linux-runtime/vm/vm-meta.json`, or null when absent/incomplete. */
export function readBuiltinVmMeta(filesDir: string): BuiltinVmMeta | null {
	const vmDir = builtinVmDirOf(filesDir);
	if (vmDir === '') {
		return null;
	}
	const metaPath = `${vmDir}/${LOCAL_RUNTIME_VM_META_FILENAME}`;
	try {
		const text = fs.readTextSync(metaPath);
		const raw = JSON.parse(text) as RawBuiltinVmMeta;
		const biosPath = typeof raw.biosPath === 'string' ? raw.biosPath : '';
		const kernelPath = typeof raw.kernelPath === 'string' ? raw.kernelPath : '';
		const rootfsPath = typeof raw.rootfsPath === 'string' ? raw.rootfsPath : '';
		if (biosPath === '' || kernelPath === '' || rootfsPath === '') {
			return null;
		}
		if (!fs.statSync(biosPath).isFile() || !fs.statSync(kernelPath).isFile() || !fs.statSync(rootfsPath).isFile()) {
			return null;
		}
		const sha256 = typeof raw.sha256 === 'string' ? raw.sha256 : '';
		const sourceUrl = typeof raw.sourceUrl === 'string' && raw.sourceUrl !== '' ? raw.sourceUrl : LOCAL_RUNTIME_VM_URL;
		return {
			artifactName: typeof raw.artifactName === 'string' && raw.artifactName !== ''
				? raw.artifactName
				: LOCAL_RUNTIME_VM_ARTIFACT,
			sourceUrl: sourceUrl,
			archiveBytes: typeof raw.archiveBytes === 'number' ? raw.archiveBytes : 0,
			sha256: sha256,
			sha256Verified: raw.sha256Verified === true || isValidBuiltinVmSha256(sha256, sourceUrl),
			biosPath: biosPath,
			kernelPath: kernelPath,
			rootfsPath: rootfsPath,
			installedAtMs: typeof raw.installedAtMs === 'number' ? raw.installedAtMs : 0,
		};
	} catch (e) {
		return null;
	}
}

function writeBuiltinVmMeta(vmDir: string, meta: BuiltinVmMeta): void {
	const metaPath = `${vmDir}/${LOCAL_RUNTIME_VM_META_FILENAME}`;
	let file: fs.File | null = null;
	try {
		file = fs.openSync(metaPath, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.READ_WRITE);
		fs.writeSync(file.fd, JSON.stringify(meta));
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'write vm meta failed: %{public}s', JSON.stringify(e));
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
 * Download the Bellard TinyEMU RISC-V 64 image (~7.6 MB) into `filesDir/linux-runtime/vm/`,
 * verify SHA-256 via `@kit.CryptoArchitectureKit`, extract `bbl64.bin` / `kernel-riscv64.bin` /
 * `root-riscv64.bin` via native `linuxVm.extractDiskImage`, and persist `vm-meta.json`.
 */
export async function downloadAndExtractBuiltinVmImage(
	filesDir: string,
	onProgress: (progress: LocalRuntimeDownloadProgress) => void,
	handle?: LocalRuntimeDownloadHandle,
	customUrl?: string,
): Promise<BuiltinVmInstallResult> {
	const vmDir = builtinVmDirOf(filesDir);
	if (vmDir === '') {
		return { ok: false, cancelled: false, bytes: 0, sha256: '', meta: null, error: 'Sandbox filesDir unavailable' };
	}
	const targetUrl = customUrl !== undefined && customUrl.trim() !== '' ? customUrl.trim() : LOCAL_RUNTIME_VM_URL;
	const archivePath = `${vmDir}/${LOCAL_RUNTIME_VM_ARTIFACT}`;
	const partPath = `${archivePath}.part`;

	try {
		fs.mkdirSync(vmDir, true);
	} catch (e) {
		// Directory already exists
	}

	const request = http.createHttp();
	if (handle !== undefined) {
		handle.attach(request);
	}

	let partFile: fs.File | null = null;
	let writtenBytes = 0;
	let hasWireProgress = false;
	let wireReceived = 0;
	let wireTotal = LOCAL_RUNTIME_VM_APPROX_BYTES;
	let writeError = '';
	const md = cryptoFramework.createMd('SHA256');

	try {
		partFile = fs.openSync(partPath, fs.OpenMode.CREATE | fs.OpenMode.TRUNC | fs.OpenMode.READ_WRITE);
		onProgress({ receivedBytes: 0, totalBytes: wireTotal, percent: 0, stage: 'downloading' });

		request.on('dataReceive', (chunk: ArrayBuffer): void => {
			if ((handle !== undefined && handle.isCancelled()) || writeError !== '' || partFile === null) {
				return;
			}
			try {
				if (chunk.byteLength > 0) {
					fs.writeSync(partFile.fd, chunk);
					md.updateSync({ data: new Uint8Array(chunk) });
					writtenBytes += chunk.byteLength;
					if (!hasWireProgress) {
						const denom = Math.max(wireTotal, writtenBytes);
						const pct = denom > 0 ? Math.min(97, Math.round((writtenBytes * 100) / denom)) : 0;
						onProgress({
							receivedBytes: writtenBytes,
							totalBytes: wireTotal,
							percent: pct,
							stage: 'downloading',
						});
					}
				}
			} catch (e) {
				writeError = formatDownloadError(e as Object);
			}
		});

		request.on('dataReceiveProgress', (info: http.DataReceiveProgressInfo): void => {
			hasWireProgress = true;
			if (info.totalSize > 0) {
				wireTotal = info.totalSize;
			}
			wireReceived = Math.max(wireReceived, info.receiveSize);
			const pct = wireTotal > 0 ? Math.min(97, Math.round((wireReceived * 100) / wireTotal)) : 0;
			onProgress({
				receivedBytes: wireReceived,
				totalBytes: wireTotal,
				percent: pct,
				stage: 'downloading',
			});
		});

		const statusCode = await request.requestInStream(targetUrl, {
			method: http.RequestMethod.GET,
			connectTimeout: 20000,
			readTimeout: 600000,
			usingCache: false,
			header: {
				'Accept-Encoding': 'identity',
			},
		});

		if (handle !== undefined && handle.isCancelled()) {
			onProgress({ receivedBytes: wireReceived, totalBytes: wireTotal, percent: 0, stage: 'cancelled' });
			return { ok: false, cancelled: true, bytes: 0, sha256: '', meta: null, error: '' };
		}

		if (writeError !== '') {
			return { ok: false, cancelled: false, bytes: 0, sha256: '', meta: null, error: writeError };
		}

		if (statusCode < 200 || statusCode >= 300 || writtenBytes <= 0) {
			return {
				ok: false,
				cancelled: false,
				bytes: 0,
				sha256: '',
				meta: null,
				error: `HTTP ${statusCode}`,
			};
		}

		if (partFile !== null) {
			fs.closeSync(partFile);
			partFile = null;
		}

		const displayTotal = hasWireProgress ? Math.max(wireTotal, wireReceived) : Math.max(wireTotal, writtenBytes);
		const displayReceived = hasWireProgress ? wireReceived : writtenBytes;
		onProgress({
			receivedBytes: displayReceived,
			totalBytes: displayTotal,
			percent: 98,
			stage: 'verifying',
		});
		const digestBlob = await md.digest();
		const actualSha256 = bytesToHex(digestBlob.data);

		if (!isValidBuiltinVmSha256(actualSha256, targetUrl)) {
			try {
				fs.unlinkSync(partPath);
			} catch (e) {
				// ignore unlink error
			}
			onProgress({ receivedBytes: displayReceived, totalBytes: displayTotal, percent: 0, stage: 'error' });
			return {
				ok: false,
				cancelled: false,
				bytes: 0,
				sha256: actualSha256,
				meta: null,
				error: 'SHA-256 checksum mismatch',
			};
		}

		try {
			fs.unlinkSync(archivePath);
		} catch (e) {
			// No previous archive
		}
		fs.renameSync(partPath, archivePath);

		onProgress({
			receivedBytes: writtenBytes,
			totalBytes: writtenBytes,
			percent: 99,
			stage: 'extracting',
		});

		const extracted = await linuxVm.extractDiskImage(archivePath, vmDir);
		if (!extracted.ok) {
			onProgress({ receivedBytes: writtenBytes, totalBytes: writtenBytes, percent: 0, stage: 'error' });
			return {
				ok: false,
				cancelled: false,
				bytes: writtenBytes,
				sha256: actualSha256,
				meta: null,
				error: extracted.error !== '' ? extracted.error : 'Failed to extract VM disk image',
			};
		}

		const meta: BuiltinVmMeta = {
			artifactName: LOCAL_RUNTIME_VM_ARTIFACT,
			sourceUrl: targetUrl,
			archiveBytes: writtenBytes,
			sha256: actualSha256,
			sha256Verified: isValidBuiltinVmSha256(actualSha256, targetUrl),
			biosPath: extracted.biosPath,
			kernelPath: extracted.kernelPath,
			rootfsPath: extracted.rootfsPath,
			installedAtMs: Date.now(),
		};
		writeBuiltinVmMeta(vmDir, meta);
		onProgress({ receivedBytes: writtenBytes, totalBytes: writtenBytes, percent: 100, stage: 'ready' });
		return {
			ok: true,
			cancelled: false,
			bytes: writtenBytes,
			sha256: actualSha256,
			meta: meta,
			error: '',
		};
	} catch (e) {
		const isCancelled = handle !== undefined && handle.isCancelled();
		onProgress({
			receivedBytes: hasWireProgress ? wireReceived : writtenBytes,
			totalBytes: wireTotal,
			percent: 0,
			stage: isCancelled ? 'cancelled' : 'error',
		});
		return {
			ok: false,
			cancelled: isCancelled,
			bytes: 0,
			sha256: '',
			meta: null,
			error: isCancelled ? '' : formatDownloadError(e as Object),
		};
	} finally {
		if (partFile !== null) {
			try {
				fs.closeSync(partFile);
			} catch (e) {
				// ignore close error
			}
		}
		try {
			fs.unlinkSync(partPath);
		} catch (e) {
			// already renamed or absent
		}
		try {
			request.off('dataReceive');
			request.off('dataReceiveProgress');
			request.destroy();
		} catch (e) {
			// ignore teardown error
		}
		if (handle !== undefined) {
			handle.detach();
		}
	}
}

/** Start the built-in TinyEMU RISC-V 64 Linux VM from the extracted sandbox image. */
export function startBuiltinVm(
	filesDir: string,
	port: number = LOCAL_RUNTIME_VM_DEFAULT_PORT,
	memoryMb: number = LOCAL_RUNTIME_VM_DEFAULT_MEMORY_MB,
): BuiltinVmStartResult {
	const meta = readBuiltinVmMeta(filesDir);
	if (meta === null) {
		return {
			ok: false,
			running: false,
			forwardPort: 0,
			error: 'VM image not installed',
		};
	}
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_VM_DEFAULT_PORT;
	const safeMem = memoryMb >= 64 && memoryMb <= 2048 ? Math.round(memoryMb) : LOCAL_RUNTIME_VM_DEFAULT_MEMORY_MB;
	try {
		const res = linuxVm.startVm({
			biosPath: meta.biosPath,
			kernelPath: meta.kernelPath,
			rootfsPath: meta.rootfsPath,
			memoryMb: safeMem,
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

/** Build short, self-contained guest bootstrap steps (each safe for BusyBox `ash` / `hvc0`). */
export function buildBuiltinVmBootstrapSteps(port: number = LOCAL_RUNTIME_VM_DEFAULT_PORT): string[] {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_VM_DEFAULT_PORT;
	const payload = `{"service":"musepi-builtin-vm","version":"tinyemu-riscv64","port":${safePort},"wsPath":"/ws"}`;
	return [
		`(ip addr add 10.0.2.15/24 dev eth0 2>/dev/null || ifconfig eth0 10.0.2.15 up); (ip route replace default via 10.0.2.2 2>/dev/null || route add default gw 10.0.2.2 2>/dev/null); echo nameserver 10.0.2.3>/etc/resolv.conf`,
		`mkdir -p /tmp/mw && printf '${payload}\\n'>/tmp/mw/health`,
		`killall httpd 2>/dev/null; httpd -p ${safePort} -h /tmp/mw 2>/dev/null && echo MUSEPI_HEALTH_OK || echo MUSEPI_NO_HTTPD`,
	];
}

/** Build the fallback `nc` listener step used only when BusyBox `httpd` is absent. */
export function buildBuiltinVmNcFallbackStep(port: number = LOCAL_RUNTIME_VM_DEFAULT_PORT): string {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_VM_DEFAULT_PORT;
	return `(while true; do printf 'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nConnection: close\\r\\n\\r\\n'; cat /tmp/mw/health; done | nc -l -p ${safePort}) </dev/null >/dev/null 2>&1 & echo MUSEPI_HEALTH_OK`;
}

/** Build the combined guest network + `/health` HTTP bootstrap command string. */
export function buildBuiltinVmBootstrapCommand(port: number = LOCAL_RUNTIME_VM_DEFAULT_PORT): string {
	const steps = buildBuiltinVmBootstrapSteps(port);
	const fallback = buildBuiltinVmNcFallbackStep(port);
	return `${steps.join('; ')}; ${fallback}`;
}

/**
 * Configure SLiRP networking (`10.0.2.15/24`, gateway `10.0.2.2`, DNS `10.0.2.3`)
 * inside the booted guest and launch a lightweight `/health` listener on `port`
 * so `probeLocalLinuxDaemon()` detects `http://127.0.0.1:<port>/health` `200 OK`.
 */
export async function bootstrapBuiltinVmGuest(
	port: number = LOCAL_RUNTIME_VM_DEFAULT_PORT,
): Promise<boolean> {
	const safePort = port >= 1 && port <= 65535 ? Math.round(port) : LOCAL_RUNTIME_VM_DEFAULT_PORT;
	const steps = buildBuiltinVmBootstrapSteps(safePort);
	let lastOutput = '';
	for (const step of steps) {
		const res = await execInBuiltinVm(step, 10000);
		if (!res.ok) {
			return false;
		}
		lastOutput = res.output;
	}
	if (lastOutput.indexOf('MUSEPI_HEALTH_OK') >= 0) {
		return true;
	}
	if (lastOutput.indexOf('MUSEPI_NO_HTTPD') >= 0) {
		const fb = await execInBuiltinVm(buildBuiltinVmNcFallbackStep(safePort), 10000);
		return fb.ok && fb.output.indexOf('MUSEPI_HEALTH_OK') >= 0;
	}
	return false;
}

/** Stop the built-in TinyEMU RISC-V 64 Linux VM safely. */
export async function stopBuiltinVm(): Promise<boolean> {
	try {
		const res = await linuxVm.stopVm();
		return res.ok === true && res.stopped === true;
	} catch (e) {
		return false;
	}
}

/** Read recent console log lines from the built-in VM ring buffer. */
export function readBuiltinVmLogs(limit: number = 120): string[] {
	const safeLimit = Math.max(1, Math.min(256, Math.round(limit)));
	try {
		const logs = linuxVm.readLogs(safeLimit);
		return Array.isArray(logs) ? logs : [];
	} catch (e) {
		return [];
	}
}

/** Execute a shell command inside the running TinyEMU VM guest. */
export async function execInBuiltinVm(
	command: string,
	timeoutMs: number = 15000,
): Promise<BuiltinVmExecResult> {
	const safeTimeout = Math.max(1000, Math.min(120000, Math.round(timeoutMs)));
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

/** Safely stop the VM if running and remove `filesDir/linux-runtime/vm/`. */
export async function removeBuiltinVm(filesDir: string): Promise<boolean> {
	const vmDir = builtinVmDirOf(filesDir);
	if (vmDir === '') {
		return false;
	}
	await stopBuiltinVm();
	const knownFiles: string[] = [
		`${vmDir}/${LOCAL_RUNTIME_VM_ARTIFACT}`,
		`${vmDir}/${LOCAL_RUNTIME_VM_ARTIFACT}.part`,
		`${vmDir}/${LOCAL_RUNTIME_VM_META_FILENAME}`,
		`${vmDir}/bbl64.bin`,
		`${vmDir}/kernel-riscv64.bin`,
		`${vmDir}/root-riscv64.bin`,
	];
	let removedAny = false;
	for (const filePath of knownFiles) {
		try {
			fs.unlinkSync(filePath);
			removedAny = true;
		} catch (e) {
			// File already absent
		}
	}
	try {
		const entries = fs.listFileSync(vmDir);
		for (const entry of entries) {
			try {
				fs.unlinkSync(`${vmDir}/${entry}`);
				removedAny = true;
			} catch (e) {
				// Ignore nested removal errors; rmdirSync cleans the directory below
			}
		}
	} catch (e) {
		// Directory already absent
	}
	try {
		fs.rmdirSync(vmDir);
		removedAny = true;
	} catch (e) {
		// Directory already absent
	}
	return removedAny;
}
