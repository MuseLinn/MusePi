import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Bounded, persisted TTL seen-key store shared by the inbound event surfaces:
 * webhook delivery idempotency and channel message replay suppression. A
 * daemon restart must not re-fire a delivery/message that already fired, so
 * the map is written through to a small JSON file next to the daemon's other
 * state. Reads/writes are synchronous: the payload is a few hundred kilobyte
 * at worst and a delivery is rare enough that an atomic save is cheap.
 */
export interface InboundSeenStoreOptions {
	file: string;
	/** How long a claimed key stays remembered (ms). */
	ttlMs?: number;
	/** Upper bound on remembered keys; oldest inserted evicted first. */
	maxEntries?: number;
	/** Injectable clock (tests). */
	now?: () => number;
}

const DEFAULT_TTL_MS = 24 * 60 * 60_000;
const DEFAULT_MAX_ENTRIES = 4_096;

export class InboundSeenStore {
	readonly #file: string;
	readonly #ttlMs: number;
	readonly #maxEntries: number;
	readonly #now: () => number;
	/** key → expiry epoch-ms */
	readonly #seen = new Map<string, number>();

	constructor(options: InboundSeenStoreOptions) {
		this.#file = options.file;
		this.#ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
		this.#maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
		this.#now = options.now ?? (() => Date.now());
		this.#load();
	}

	#load(): void {
		try {
			const raw = JSON.parse(readFileSync(this.#file, "utf8")) as unknown;
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
			const now = this.#now();
			for (const [key, expires] of Object.entries(raw as Record<string, unknown>)) {
				if (typeof expires !== "number" || !Number.isFinite(expires) || expires <= now) continue;
				this.#seen.set(key, expires);
				if (this.#seen.size >= this.#maxEntries) break;
			}
		} catch {
			// Missing or corrupt store: start empty rather than refusing traffic.
		}
	}

	#save(): void {
		try {
			mkdirSync(dirname(this.#file), { recursive: true });
			writeFileSync(this.#file, JSON.stringify(Object.fromEntries(this.#seen)), "utf8");
		} catch {
			// A failed write must not break delivery handling; memory still dedupes.
		}
	}

	#prune(now: number): void {
		for (const [key, expires] of this.#seen) {
			if (expires <= now) this.#seen.delete(key);
		}
		if (this.#seen.size > this.#maxEntries) {
			const overflow = this.#seen.size - this.#maxEntries;
			let dropped = 0;
			for (const key of this.#seen.keys()) {
				this.#seen.delete(key);
				if (++dropped >= overflow) break;
			}
		}
	}

	/** True when the key is new (and claims it); false when it was seen within TTL. */
	claim(key: string): boolean {
		const now = this.#now();
		this.#prune(now);
		if (this.#seen.has(key)) return false;
		this.#seen.set(key, now + this.#ttlMs);
		this.#prune(now);
		this.#save();
		return true;
	}

	has(key: string): boolean {
		const expires = this.#seen.get(key);
		if (expires === undefined) return false;
		if (expires <= this.#now()) {
			this.#seen.delete(key);
			this.#save();
			return false;
		}
		return true;
	}

	size(): number {
		return this.#seen.size;
	}

	clear(): void {
		this.#seen.clear();
		this.#save();
	}
}
