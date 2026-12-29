import { randomBytes, randomInt } from "node:crypto";

/**
 * Pending push-to-approve pairing requests over the LAN pair endpoint.
 *
 * When a phone taps a discovered computer on the same Wi-Fi, it opens a
 * `pair.request` WebSocket request with its display name and platform.
 * The daemon mints a short-lived `requestId` plus a 6-digit visual
 * confirmation code (`verifyCode`, SAS) shown identically on both screens.
 * Only after the desktop user explicitly approves does the daemon hand back
 * the active share `webLink`, single-use.
 */

export type PairDevicePlatform = "android" | "harmonyos" | "ios" | "web" | "unknown";

export interface PairRequestPublic {
	requestId: string;
	deviceName: string;
	platform: PairDevicePlatform;
	peerAddress: string;
	verifyCode: string;
	createdAt: number;
	expiresAt: number;
}

export type PairRequestResolution =
	| { status: "approved"; webLink: string }
	| { status: "rejected"; reason?: string }
	| { status: "expired" }
	| { status: "cancelled" };

export const PAIR_REQUEST_TTL_MS = 60_000;
export const PAIR_REQUEST_MAX_PENDING = 5;
export const PAIR_REQUEST_WINDOW_MS = 60_000;
export const PAIR_REQUEST_MAX_PER_WINDOW = 6;
export const MAX_PAIR_REQUEST_LIMITER_ENTRIES = 256;

const VALID_PLATFORMS: ReadonlySet<string> = new Set<PairDevicePlatform>([
	"android",
	"harmonyos",
	"ios",
	"web",
	"unknown",
]);

/** Remove control characters, collapse whitespace, and cap length. */
export function sanitizePairDeviceName(raw: unknown): string {
	if (typeof raw !== "string") return "Nearby device";
	let cleaned = "";
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		if (code >= 0x20 && code !== 0x7f) cleaned += raw[i]!;
	}
	const collapsed = cleaned.replace(/\s+/g, " ").trim();
	if (!collapsed) return "Nearby device";
	return collapsed.length > 48 ? collapsed.slice(0, 48).trim() : collapsed;
}

export function normalizePairPlatform(raw: unknown): PairDevicePlatform {
	if (typeof raw !== "string") return "unknown";
	const lower = raw.trim().toLowerCase();
	if (lower === "harmony" || lower === "harmonyos" || lower === "ohos") return "harmonyos";
	if (VALID_PLATFORMS.has(lower)) return lower as PairDevicePlatform;
	return "unknown";
}

interface PendingEntry {
	publicInfo: PairRequestPublic;
	resolveWait: (resolution: PairRequestResolution) => void;
	timer: ReturnType<typeof setTimeout>;
}

export interface PairRequestsOptions {
	ttlMs?: number;
	maxPending?: number;
	onExpired?: (req: PairRequestPublic) => void;
}

export class PairRequests {
	readonly #ttlMs: number;
	readonly #maxPending: number;
	readonly #onExpired?: (req: PairRequestPublic) => void;
	#pending = new Map<string, PendingEntry>();

	constructor(options: PairRequestsOptions = {}) {
		this.#ttlMs = Math.max(100, options.ttlMs ?? PAIR_REQUEST_TTL_MS);
		this.#maxPending = Math.max(1, options.maxPending ?? PAIR_REQUEST_MAX_PENDING);
		this.#onExpired = options.onExpired;
	}

	create(input: { deviceName?: unknown; platform?: unknown; peerAddress?: string; now?: number }): {
		request: PairRequestPublic;
		wait: Promise<PairRequestResolution>;
	} {
		const now = input.now ?? Date.now();
		this.prune(now);
		if (this.#pending.size >= this.#maxPending) {
			throw new Error("too many pending pair requests");
		}
		let requestId = "";
		do {
			requestId = randomBytes(12).toString("hex");
		} while (this.#pending.has(requestId));
		const verifyCode = String(randomInt(0, 1_000_000)).padStart(6, "0");
		const publicInfo: PairRequestPublic = {
			requestId,
			deviceName: sanitizePairDeviceName(input.deviceName),
			platform: normalizePairPlatform(input.platform),
			peerAddress: input.peerAddress?.trim() || "unknown",
			verifyCode,
			createdAt: now,
			expiresAt: now + this.#ttlMs,
		};
		let resolveWait!: (resolution: PairRequestResolution) => void;
		const wait = new Promise<PairRequestResolution>(resolve => {
			resolveWait = resolve;
		});
		const timer = setTimeout(() => {
			const expired = this.resolve(requestId, { status: "expired" });
			if (expired) this.#onExpired?.(expired);
		}, this.#ttlMs);
		if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
			timer.unref();
		}
		this.#pending.set(requestId, { publicInfo, resolveWait, timer });
		return { request: { ...publicInfo }, wait };
	}

	listPending(now = Date.now()): PairRequestPublic[] {
		this.prune(now);
		const out: PairRequestPublic[] = [];
		for (const entry of this.#pending.values()) {
			out.push({ ...entry.publicInfo });
		}
		return out;
	}

	get(requestId: string, now = Date.now()): PairRequestPublic | null {
		this.prune(now);
		const entry = this.#pending.get(requestId);
		return entry ? { ...entry.publicInfo } : null;
	}

	resolve(requestId: string, resolution: PairRequestResolution): PairRequestPublic | null {
		const entry = this.#pending.get(requestId);
		if (!entry) return null;
		this.#pending.delete(requestId);
		clearTimeout(entry.timer);
		entry.resolveWait(resolution);
		return { ...entry.publicInfo };
	}

	cancel(requestId: string): PairRequestPublic | null {
		return this.resolve(requestId, { status: "cancelled" });
	}

	prune(now = Date.now()): void {
		for (const [id, entry] of this.#pending) {
			if (entry.publicInfo.expiresAt <= now) {
				this.#pending.delete(id);
				clearTimeout(entry.timer);
				entry.resolveWait({ status: "expired" });
				this.#onExpired?.({ ...entry.publicInfo });
			}
		}
	}

	clear(): void {
		const entries = [...this.#pending.values()];
		this.#pending.clear();
		for (const entry of entries) {
			clearTimeout(entry.timer);
			entry.resolveWait({ status: "cancelled" });
		}
	}

	get size(): number {
		return this.#pending.size;
	}
}

/** Per-IP sliding-window limiter for `pair.request` to prevent popup spam. */
export class PairRequestLimiter {
	#buckets = new Map<string, number[]>();
	readonly #windowMs: number;
	readonly #maxPerWindow: number;
	readonly #maxEntries: number;

	constructor(
		windowMs = PAIR_REQUEST_WINDOW_MS,
		maxPerWindow = PAIR_REQUEST_MAX_PER_WINDOW,
		maxEntries = MAX_PAIR_REQUEST_LIMITER_ENTRIES,
	) {
		this.#windowMs = Math.max(100, windowMs);
		this.#maxPerWindow = Math.max(1, maxPerWindow);
		this.#maxEntries = Math.max(1, Math.floor(maxEntries));
	}

	allowed(peer: string, now = Date.now()): boolean {
		const cutoff = now - this.#windowMs;
		const existing = this.#buckets.get(peer);
		const fresh = existing ? existing.filter(ts => ts > cutoff) : [];
		if (fresh.length >= this.#maxPerWindow) {
			this.#buckets.delete(peer);
			this.#buckets.set(peer, fresh);
			return false;
		}
		fresh.push(now);
		this.#buckets.delete(peer);
		this.#buckets.set(peer, fresh);
		while (this.#buckets.size > this.#maxEntries) {
			const oldest = this.#buckets.keys().next().value;
			if (oldest === undefined) break;
			this.#buckets.delete(oldest);
		}
		return true;
	}

	clear(): void {
		this.#buckets.clear();
	}
}
