/**
 * Smart network-aware mirror resolver, SHA-256 verifier, and fallback
 * downloader for the on-demand local Linux runtime (Alpine aarch64 rootfs +
 * MusePi daemon bundle).
 *
 * The base mobile APK/HAP never bundles the ~85 MB rootfs image. Instead,
 * users opt in from Settings → Code Workbench, where this module races
 * multi-region mirrors with abortable HEAD probes, persists user mirror
 * preferences via `storage-keys.ts`, and downloads with ordered fallback +
 * Web Crypto SHA-256 verification.
 */

import { readVersioned, readVersionedOneOf, type VersionedKey, writeVersioned } from "./storage-keys";

export type RuntimeMirrorRegion = "global" | "china" | "custom";

export type RuntimeMirrorSelectionMode = "auto" | "global" | "china" | "custom";

export type RuntimeArch = "aarch64" | "x86_64";

export type RuntimeMirrorId =
	| "github-releases"
	| "cloudflare-r2"
	| "tuna"
	| "aliyun"
	| "huawei"
	| "alpine-cdn"
	| "ubuntu-cdn"
	| "custom";

export type RuntimeMirrorLabelKey =
	| "shell.localRuntime.mirrorNameGithub"
	| "shell.localRuntime.mirrorNameCloudflare"
	| "shell.localRuntime.mirrorNameTuna"
	| "shell.localRuntime.mirrorNameAliyun"
	| "shell.localRuntime.mirrorNameHuawei"
	| "shell.localRuntime.mirrorNameCustom"
	| "settings.localLinux.mirrorNameAlpineCdn"
	| "settings.localLinux.mirrorNameUbuntuCdn";

export interface RuntimeMirror {
	readonly id: RuntimeMirrorId | (string & {});
	readonly labelKey: RuntimeMirrorLabelKey;
	readonly region: RuntimeMirrorRegion;
	readonly url: string;
	/** Lower numbers break ties when latencies match. */
	readonly priority: number;
}

export interface RuntimeArtifactManifest {
	readonly id: string;
	readonly version: string;
	readonly arch: "aarch64";
	readonly rootfs: string;
	readonly daemonBundle: string;
	readonly fileName: string;
	/** Expected compressed bundle size (~85 MB). */
	readonly expectedBytes: number;
	/**
	 * Expected lowercase 64-hex SHA-256 digest of the published release tarball.
	 * Empty string denotes an unpinned dev/preview manifest where integrity
	 * verification is skipped until a signed release digest is published.
	 */
	readonly sha256: string;
	readonly mirrors: readonly RuntimeMirror[];
}

export const DEFAULT_MIRROR_PROBE_TIMEOUT_MS = 1_500;

export const RUNTIME_MIRROR_MODE_KEY: VersionedKey = {
	key: "musepi.local-runtime.mirror-mode.v1",
	legacy: [],
};

export const RUNTIME_MIRROR_ID_KEY: VersionedKey = {
	key: "musepi.local-runtime.mirror-id.v1",
	legacy: [],
};

export const RUNTIME_CUSTOM_MIRROR_URL_KEY: VersionedKey = {
	key: "musepi.local-runtime.custom-mirror-url.v1",
	legacy: [],
};

export const ALPINE_MINIROOTFS_VERSION = "3.21.3";

export const UBUNTU_BASE_VERSION = "24.04.5";

export const UBUNTU_BASE_SHA256: Readonly<Record<RuntimeArch, string>> = {
	aarch64: "a91d5a93010193712d346d761372b7c9db6dfcf093893161c64ca107f05914f2",
	x86_64: "e77b6f10c2590cef872b33ee9f635a0e3fd1f57fb074c0e52b5c7f56147a0c86",
};

export const UBUNTU_BASE_BYTES: Readonly<Record<RuntimeArch, number>> = {
	aarch64: 29_936_675,
	x86_64: 30_028_293,
};

export function getUbuntuBaseFileName(arch: RuntimeArch = "aarch64"): string {
	const debArch = arch === "x86_64" ? "amd64" : "arm64";
	return `ubuntu-base-${UBUNTU_BASE_VERSION}-base-${debArch}.tar.gz`;
}

/**
 * Build arch-matched Ubuntu 24.04.5 LTS (glibc) base rootfs mirrors for
 * `aarch64` (`arm64`) or `x86_64` (`amd64`). Ubuntu uses glibc `SYS_clone`,
 * avoiding Android x86_64 Zygote seccomp `SYS_fork -> ENOSYS` blocks.
 */
export function buildBuiltinRuntimeMirrors(arch: RuntimeArch = "aarch64"): RuntimeMirror[] {
	const fileName = getUbuntuBaseFileName(arch);
	const suffix = `ubuntu-cdimage/ubuntu-base/releases/24.04/release/${fileName}`;
	return [
		{
			id: "tuna",
			labelKey: "shell.localRuntime.mirrorNameTuna",
			region: "china",
			url: `https://mirrors.tuna.tsinghua.edu.cn/${suffix}`,
			priority: 1,
		},
		{
			id: "aliyun",
			labelKey: "shell.localRuntime.mirrorNameAliyun",
			region: "china",
			url: `https://mirrors.aliyun.com/${suffix}`,
			priority: 2,
		},
		{
			id: "huawei",
			labelKey: "shell.localRuntime.mirrorNameHuawei",
			region: "china",
			url: `https://repo.huaweicloud.com/${suffix}`,
			priority: 3,
		},
		{
			id: "ubuntu-cdn",
			labelKey: "settings.localLinux.mirrorNameUbuntuCdn",
			region: "global",
			url: `https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/${fileName}`,
			priority: 4,
		},
	];
}

export const BUILTIN_RUNTIME_MIRRORS: readonly RuntimeMirror[] = [
	{
		id: "github-releases",
		labelKey: "shell.localRuntime.mirrorNameGithub",
		region: "global",
		url: "https://github.com/MuseLinn/MusePi/releases/download/runtime-v0.9.0/musepi-alpine-aarch64-v0.9.0.tar.gz",
		priority: 1,
	},
	{
		id: "cloudflare-r2",
		labelKey: "shell.localRuntime.mirrorNameCloudflare",
		region: "global",
		url: "https://releases.musepi.dev/runtime/v0.9.0/musepi-alpine-aarch64-v0.9.0.tar.gz",
		priority: 2,
	},
	{
		id: "tuna",
		labelKey: "shell.localRuntime.mirrorNameTuna",
		region: "china",
		url: "https://mirrors.tuna.tsinghua.edu.cn/alpine/v3.21/releases/aarch64/alpine-minirootfs-3.21.3-aarch64.tar.gz",
		priority: 3,
	},
	{
		id: "aliyun",
		labelKey: "shell.localRuntime.mirrorNameAliyun",
		region: "china",
		url: "https://mirrors.aliyun.com/alpine/v3.21/releases/aarch64/alpine-minirootfs-3.21.3-aarch64.tar.gz",
		priority: 4,
	},
	{
		id: "huawei",
		labelKey: "shell.localRuntime.mirrorNameHuawei",
		region: "china",
		url: "https://mirrors.huaweicloud.com/alpine/v3.21/releases/aarch64/alpine-minirootfs-3.21.3-aarch64.tar.gz",
		priority: 5,
	},
] as const;

export const DEFAULT_RUNTIME_MANIFEST: RuntimeArtifactManifest = {
	id: "musepi-alpine-aarch64",
	version: "0.9.0",
	arch: "aarch64",
	rootfs: "alpine-3.21-aarch64",
	daemonBundle: "musepi-daemon-linux-arm64",
	fileName: "musepi-alpine-aarch64-v0.9.0.tar.gz",
	expectedBytes: 89_128_960, // 85 MiB
	sha256: "",
	mirrors: BUILTIN_RUNTIME_MIRRORS,
};

export type MirrorFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface RuntimeMirrorProbeResult {
	mirror: RuntimeMirror;
	ok: boolean;
	latencyMs: number | null;
	statusCode?: number;
	error?: string;
}

export interface RuntimeMirrorRaceResult {
	/** Fastest reachable mirror, or null when every mirror failed/timed out. */
	recommended: RuntimeMirrorProbeResult | null;
	/** Every probed mirror ordered reachable-by-latency first, then unreachable. */
	ranked: RuntimeMirrorProbeResult[];
	/** Full ordered download fallback chain (fastest reachable first, then remaining). */
	fallbackChain: RuntimeMirror[];
	/** Epoch milliseconds when the race finished. */
	checkedAt: number;
}

export interface NativeMirrorProbeEntry {
	id: string;
	url: string;
	ok: boolean;
	latencyMs?: number | null;
	statusCode?: number;
	error?: string;
}

export interface RaceRuntimeMirrorsOptions {
	/** Per-mirror HEAD timeout in milliseconds (default 1500ms, clamped to [100, 15000]). */
	timeoutMs?: number;
	/** Optional caller abort signal cancelling every in-flight probe. */
	signal?: AbortSignal;
	/** Injectable fetch implementation for tests or custom transports. */
	fetchImpl?: MirrorFetch;
	/**
	 * Optional native probe transport (e.g. Android LocalRuntimePlugin.probeMirrors)
	 * bypassing WebView CORS restrictions.
	 */
	nativeProbe?: (
		mirrors: readonly RuntimeMirror[],
		timeoutMs: number,
	) => Promise<readonly NativeMirrorProbeEntry[] | null>;
}

export type MirrorDownloadStage = "downloading" | "verifying" | "ready";

export interface MirrorDownloadProgress {
	stage: MirrorDownloadStage;
	mirrorId: string;
	mirrorUrl: string;
	bytesReceived: number;
	totalBytes: number;
}

export interface MirrorDownloadAttempt {
	mirrorId: string;
	url: string;
	ok: boolean;
	statusCode?: number;
	bytesReceived?: number;
	error?: string;
}

export interface DownloadWithMirrorFallbackOptions {
	expectedSha256?: string;
	expectedBytes?: number;
	timeoutMs?: number;
	signal?: AbortSignal;
	fetchImpl?: MirrorFetch;
	onProgress?: (progress: MirrorDownloadProgress) => void;
}

export type MirrorDownloadResult =
	| {
			ok: true;
			mirror: RuntimeMirror;
			buffer: Uint8Array;
			bytesReceived: number;
			sha256Hex: string;
			verified: boolean;
			attempts: MirrorDownloadAttempt[];
	  }
	| {
			ok: false;
			aborted: boolean;
			error: string;
			attempts: MirrorDownloadAttempt[];
	  };

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

/** Validate a 64-character hexadecimal SHA-256 digest string. */
export function isValidSha256Hex(raw: string | null | undefined): boolean {
	if (typeof raw !== "string") return false;
	return SHA256_HEX_RE.test(raw.trim());
}

/** Validate and normalize a user-supplied custom mirror URL (`http:` or `https:`). */
export function normalizeMirrorUrl(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
		if (!parsed.hostname) return null;
		return parsed.toString();
	} catch {
		return null;
	}
}

export function readMirrorSelectionMode(): RuntimeMirrorSelectionMode {
	return readVersionedOneOf(RUNTIME_MIRROR_MODE_KEY, ["auto", "global", "china", "custom"] as const) ?? "auto";
}

export function writeMirrorSelectionMode(mode: RuntimeMirrorSelectionMode): void {
	writeVersioned(RUNTIME_MIRROR_MODE_KEY, mode);
}

export function readSelectedMirrorId(): string | null {
	const raw = readVersioned(RUNTIME_MIRROR_ID_KEY);
	return raw?.trim() ? raw.trim() : null;
}

export function writeSelectedMirrorId(mirrorId: string | null): void {
	try {
		if (!mirrorId?.trim()) {
			globalThis.localStorage.removeItem(RUNTIME_MIRROR_ID_KEY.key);
			return;
		}
		writeVersioned(RUNTIME_MIRROR_ID_KEY, mirrorId.trim());
	} catch {
		// Persistence is best-effort.
	}
}

export function readCustomMirrorUrl(): string | null {
	return normalizeMirrorUrl(readVersioned(RUNTIME_CUSTOM_MIRROR_URL_KEY));
}

export function writeCustomMirrorUrl(raw: string | null): string | null {
	if (raw === null || raw.trim() === "") {
		try {
			globalThis.localStorage.removeItem(RUNTIME_CUSTOM_MIRROR_URL_KEY.key);
		} catch {
			// Best-effort clear.
		}
		return null;
	}
	const normalized = normalizeMirrorUrl(raw);
	if (normalized === null) return null;
	writeVersioned(RUNTIME_CUSTOM_MIRROR_URL_KEY, normalized);
	return normalized;
}

/** Build the candidate mirror list for a given selection mode, optional custom URL, and target arch. */
export function resolveRuntimeMirrors(options?: {
	mode?: RuntimeMirrorSelectionMode;
	customUrl?: string | null;
	manifest?: RuntimeArtifactManifest;
	arch?: RuntimeArch;
}): RuntimeMirror[] {
	const baseMirrors = options?.manifest
		? options.manifest.mirrors
		: options?.arch
			? buildBuiltinRuntimeMirrors(options.arch)
			: DEFAULT_RUNTIME_MANIFEST.mirrors;
	const mode = options?.mode ?? readMirrorSelectionMode();
	const customUrl = options?.customUrl !== undefined ? normalizeMirrorUrl(options.customUrl) : readCustomMirrorUrl();

	const customMirror: RuntimeMirror | null = customUrl
		? {
				id: "custom",
				labelKey: "shell.localRuntime.mirrorNameCustom",
				region: "custom",
				url: customUrl,
				priority: 0,
			}
		: null;

	if (mode === "custom") {
		return customMirror ? [customMirror, ...baseMirrors] : [...baseMirrors];
	}
	if (mode === "global") {
		const primary = baseMirrors.filter(m => m.region === "global");
		const fallback = baseMirrors.filter(m => m.region !== "global");
		return [...primary, ...fallback];
	}
	if (mode === "china") {
		const primary = baseMirrors.filter(m => m.region === "china");
		const fallback = baseMirrors.filter(m => m.region !== "china");
		return [...primary, ...fallback];
	}
	return customMirror ? [customMirror, ...baseMirrors] : [...baseMirrors];
}

function nowMs(): number {
	return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function toArrayBuffer(input: ArrayBuffer | ArrayBufferView): ArrayBuffer {
	if (input instanceof ArrayBuffer) return input;
	const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

/** Compute lowercase SHA-256 hex digest using Web Crypto `crypto.subtle.digest`. */
export async function computeSha256Hex(buffer: ArrayBuffer | ArrayBufferView): Promise<string> {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle || typeof subtle.digest !== "function") {
		throw new Error("Web Crypto subtle.digest is unavailable");
	}
	const digest = await subtle.digest("SHA-256", toArrayBuffer(buffer));
	const bytes = new Uint8Array(digest);
	let hex = "";
	for (let i = 0; i < bytes.length; i++) {
		hex += bytes[i]!.toString(16).padStart(2, "0");
	}
	return hex;
}

/**
 * Verify a payload's SHA-256 digest against an expected 64-char hex string
 * using Web Crypto `crypto.subtle.digest("SHA-256", ...)`.
 */
export async function verifySha256Hex(buffer: ArrayBuffer | ArrayBufferView, expectedHex: string): Promise<boolean> {
	const normalized = expectedHex.trim().toLowerCase();
	if (!SHA256_HEX_RE.test(normalized)) return false;
	const actual = await computeSha256Hex(buffer);
	return actual === normalized;
}

function sortProbeResults(results: RuntimeMirrorProbeResult[]): RuntimeMirrorProbeResult[] {
	return [...results].sort((a, b) => {
		if (a.ok !== b.ok) return a.ok ? -1 : 1;
		if (a.ok && b.ok) {
			const latA = a.latencyMs ?? Number.POSITIVE_INFINITY;
			const latB = b.latencyMs ?? Number.POSITIVE_INFINITY;
			if (latA !== latB) return latA - latB;
		}
		return a.mirror.priority - b.mirror.priority;
	});
}

async function probeSingleMirror(
	mirror: RuntimeMirror,
	timeoutMs: number,
	fetchImpl: MirrorFetch,
	externalSignal?: AbortSignal,
	useNoCors = false,
): Promise<RuntimeMirrorProbeResult> {
	if (externalSignal?.aborted) {
		return { mirror, ok: false, latencyMs: null, error: "aborted" };
	}

	const controller = new AbortController();
	let timedOut = false;
	const onExternalAbort = (): void => controller.abort();
	externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, timeoutMs);

	const startedAt = nowMs();
	try {
		const response = await fetchImpl(mirror.url, {
			method: "HEAD",
			cache: "no-store",
			...(useNoCors ? { mode: "no-cors" as const } : {}),
			signal: controller.signal,
		});
		const latencyMs = Math.max(0, Math.round(nowMs() - startedAt));
		// In browser contexts without a native bridge, `no-cors` returns an opaque
		// response (`status === 0`) when the host completes the TLS+HTTP handshake,
		// measuring real RTT without triggering CORS console errors. Standard CORS
		// / test fetches validate 2xx and 3xx redirect statuses normally.
		const opaque = response.type === "opaque";
		const reachable = opaque || response.ok || (response.status >= 300 && response.status < 400);
		return {
			mirror,
			ok: reachable,
			latencyMs: reachable ? latencyMs : null,
			statusCode: opaque ? undefined : response.status,
			error: reachable ? undefined : `HTTP ${response.status}`,
		};
	} catch (err) {
		const error = externalSignal?.aborted
			? "aborted"
			: timedOut
				? "timeout"
				: err instanceof Error && err.message
					? err.message
					: "unreachable";
		return { mirror, ok: false, latencyMs: null, error };
	} finally {
		clearTimeout(timer);
		externalSignal?.removeEventListener("abort", onExternalAbort);
	}
}

/**
 * Race runtime mirrors in parallel with abortable HEAD probes (default 1500 ms),
 * returning the fastest reachable mirror and full ordered fallback chain.
 */
export async function raceRuntimeMirrors(
	mirrors: readonly RuntimeMirror[] = resolveRuntimeMirrors(),
	options: RaceRuntimeMirrorsOptions = {},
): Promise<RuntimeMirrorRaceResult> {
	const timeoutMs = Math.max(100, Math.min(15_000, Math.round(options.timeoutMs ?? DEFAULT_MIRROR_PROBE_TIMEOUT_MS)));

	if (mirrors.length === 0) {
		return { recommended: null, ranked: [], fallbackChain: [], checkedAt: Date.now() };
	}

	if (options.nativeProbe && !options.signal?.aborted) {
		try {
			const nativeEntries = await options.nativeProbe(mirrors, timeoutMs);
			if (nativeEntries && nativeEntries.length > 0) {
				const byId = new Map<string, NativeMirrorProbeEntry>();
				for (const entry of nativeEntries) byId.set(entry.id, entry);
				const mapped: RuntimeMirrorProbeResult[] = mirrors.map(mirror => {
					const found = byId.get(mirror.id);
					if (!found) return { mirror, ok: false, latencyMs: null, error: "missing" };
					return {
						mirror,
						ok: Boolean(found.ok),
						latencyMs:
							found.ok && typeof found.latencyMs === "number" && Number.isFinite(found.latencyMs)
								? Math.max(0, Math.round(found.latencyMs))
								: null,
						statusCode: found.statusCode,
						error: found.error,
					};
				});
				const ranked = sortProbeResults(mapped);
				const recommended = ranked.find(item => item.ok) ?? null;
				return {
					recommended,
					ranked,
					fallbackChain: ranked.map(item => item.mirror),
					checkedAt: Date.now(),
				};
			}
		} catch {
			// Fall through to web fetch HEAD probes if native probe fails.
		}
	}

	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	if (typeof fetchImpl !== "function") {
		const fallbackResults: RuntimeMirrorProbeResult[] = mirrors.map(mirror => ({
			mirror,
			ok: false,
			latencyMs: null,
			error: "fetch_unavailable",
		}));
		return {
			recommended: null,
			ranked: fallbackResults,
			fallbackChain: [...mirrors],
			checkedAt: Date.now(),
		};
	}

	const useNoCors = options.fetchImpl === undefined && typeof window !== "undefined";
	const rawResults = await Promise.all(
		mirrors.map(mirror => probeSingleMirror(mirror, timeoutMs, fetchImpl, options.signal, useNoCors)),
	);
	const ranked = sortProbeResults(rawResults);
	const recommended = ranked.find(item => item.ok) ?? null;
	return {
		recommended,
		ranked,
		fallbackChain: ranked.map(item => item.mirror),
		checkedAt: Date.now(),
	};
}

function concatChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
	const merged = new Uint8Array(totalLength);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return merged;
}

/**
 * Download a runtime bundle across an ordered mirror chain with streaming
 * progress, caller abort support, optional SHA-256 verification, and automatic
 * fallback to the next mirror on network error, non-2xx HTTP status, or digest
 * mismatch.
 */
export async function downloadWithMirrorFallback(
	mirrors: readonly RuntimeMirror[],
	options: DownloadWithMirrorFallbackOptions = {},
): Promise<MirrorDownloadResult> {
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const attempts: MirrorDownloadAttempt[] = [];
	const expectedSha = options.expectedSha256?.trim().toLowerCase() ?? "";

	if (mirrors.length === 0) {
		return { ok: false, aborted: false, error: "no_mirrors", attempts };
	}
	if (typeof fetchImpl !== "function") {
		return { ok: false, aborted: false, error: "fetch_unavailable", attempts };
	}

	let lastError = "download_failed";

	for (const mirror of mirrors) {
		if (options.signal?.aborted) {
			return { ok: false, aborted: true, error: "aborted", attempts };
		}

		const controller = new AbortController();
		let timedOut = false;
		const onAbort = (): void => controller.abort();
		options.signal?.addEventListener("abort", onAbort, { once: true });
		const timer =
			options.timeoutMs && options.timeoutMs > 0
				? setTimeout(() => {
						timedOut = true;
						controller.abort();
					}, options.timeoutMs)
				: null;

		try {
			const response = await fetchImpl(mirror.url, {
				method: "GET",
				cache: "no-store",
				signal: controller.signal,
			});

			if (!response.ok) {
				const errMsg = `HTTP ${response.status}`;
				lastError = errMsg;
				attempts.push({
					mirrorId: mirror.id,
					url: mirror.url,
					ok: false,
					statusCode: response.status,
					error: errMsg,
				});
				continue;
			}

			const headerLen = Number.parseInt(response.headers.get("content-length") ?? "", 10);
			const totalBytes = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : (options.expectedBytes ?? 0);

			let payload: Uint8Array;
			if (response.body && typeof response.body.getReader === "function") {
				const reader = response.body.getReader();
				const chunks: Uint8Array[] = [];
				let received = 0;
				while (true) {
					if (options.signal?.aborted) {
						try {
							await reader.cancel();
						} catch {
							// Best-effort cancel.
						}
						return { ok: false, aborted: true, error: "aborted", attempts };
					}
					const { done, value } = await reader.read();
					if (done) break;
					if (value && value.byteLength > 0) {
						chunks.push(value);
						received += value.byteLength;
						options.onProgress?.({
							stage: "downloading",
							mirrorId: mirror.id,
							mirrorUrl: mirror.url,
							bytesReceived: received,
							totalBytes: Math.max(totalBytes, received),
						});
					}
				}
				payload = concatChunks(chunks, received);
			} else {
				const ab = await response.arrayBuffer();
				payload = new Uint8Array(ab);
				options.onProgress?.({
					stage: "downloading",
					mirrorId: mirror.id,
					mirrorUrl: mirror.url,
					bytesReceived: payload.byteLength,
					totalBytes: Math.max(totalBytes, payload.byteLength),
				});
			}

			options.onProgress?.({
				stage: "verifying",
				mirrorId: mirror.id,
				mirrorUrl: mirror.url,
				bytesReceived: payload.byteLength,
				totalBytes: Math.max(totalBytes, payload.byteLength),
			});

			const actualSha = await computeSha256Hex(payload);
			let verified = false;
			if (expectedSha.length > 0) {
				const matches = await verifySha256Hex(payload, expectedSha);
				if (!matches) {
					lastError = "sha256_mismatch";
					attempts.push({
						mirrorId: mirror.id,
						url: mirror.url,
						ok: false,
						statusCode: response.status,
						bytesReceived: payload.byteLength,
						error: "sha256_mismatch",
					});
					continue;
				}
				verified = true;
			}

			attempts.push({
				mirrorId: mirror.id,
				url: mirror.url,
				ok: true,
				statusCode: response.status,
				bytesReceived: payload.byteLength,
			});

			options.onProgress?.({
				stage: "ready",
				mirrorId: mirror.id,
				mirrorUrl: mirror.url,
				bytesReceived: payload.byteLength,
				totalBytes: Math.max(totalBytes, payload.byteLength),
			});

			return {
				ok: true,
				mirror,
				buffer: payload,
				bytesReceived: payload.byteLength,
				sha256Hex: actualSha,
				verified,
				attempts,
			};
		} catch (err) {
			if (options.signal?.aborted) {
				return { ok: false, aborted: true, error: "aborted", attempts };
			}
			const errMsg = timedOut ? "timeout" : err instanceof Error && err.message ? err.message : "network_error";
			lastError = errMsg;
			attempts.push({ mirrorId: mirror.id, url: mirror.url, ok: false, error: errMsg });
		} finally {
			if (timer !== null) clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
		}
	}

	return { ok: false, aborted: false, error: lastError, attempts };
}
