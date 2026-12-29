/**
 * Authenticated-device directory for collab peers.
 *
 * A peer may claim a stable device identity at `hello` (a profile id the
 * client keeps in its own storage, plus display facts: kind/platform/
 * browser). The directory binds relay peer ids to device records so the
 * host owner can see who is connected, who left, and revoke a device —
 * revoked devices are refused at hello and their later frames are dropped
 * by the host. Records are claimed facts, not credentials: the write token
 * still decides read/write; the directory only names and remembers.
 *
 * Retained offline records are capped (oldest first out); the revoked set
 * is separate and survives eviction, because a revoke must keep refusing a
 * device the directory has forgotten.
 */

import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/** Display facts a peer claims about itself at hello (all untrusted). */
export interface ClaimedDevice {
	readonly id?: unknown;
	readonly name?: unknown;
	readonly kind?: unknown;
	readonly platform?: unknown;
	readonly browser?: unknown;
	/** Optional server-issued per-peer token echoed back on reconnect. */
	readonly token?: unknown;
}

/** One directory row, as the owner-facing device list renders it. */
export interface CollabDeviceInfo {
	readonly id: string;
	readonly name: string;
	readonly kind?: string;
	readonly platform?: string;
	readonly browser?: string;
	/** True when the peer claimed a stable profile id; false for ephemeral peers. */
	readonly claimed: boolean;
	readonly canWrite: boolean;
	readonly online: boolean;
	readonly firstSeenAt: number;
	readonly lastSeenAt: number;
	readonly revoked: boolean;
}

interface DeviceRecord {
	id: string;
	name: string;
	kind?: string;
	platform?: string;
	browser?: string;
	claimed: boolean;
	peerWrite: Map<number, boolean>;
	firstSeenAt: number;
	lastSeenAt: number;
}

/** Maximum retained device records (offline rows evict oldest-first). */
export const MAX_DEVICE_RECORDS = 256;

const CLAIMED_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

/** Sanitize a claimed profile id; anything else is treated as no claim. */
export function sanitizeClaimedDeviceId(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return CLAIMED_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

function sanitizeText(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim().slice(0, maxLength);
	return trimmed.length > 0 ? trimmed : undefined;
}

/** Thrown by `bind` when the claimed device has been revoked. */
export class CollabDeviceRevokedError extends Error {
	readonly deviceId: string;

	constructor(deviceId: string) {
		super(`device ${deviceId} has been revoked`);
		this.name = "CollabDeviceRevokedError";
		this.deviceId = deviceId;
	}
}

interface PersistedRevocations {
	version: 1;
	revokedDigests: string[];
	revokedTokenDigests: string[];
}

function hashDigest(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

export class CollabDeviceDirectory {
	readonly #devices = new Map<string, DeviceRecord>();
	readonly #revoked = new Set<string>();
	readonly #revokedDigests = new Set<string>();
	readonly #revokedTokenDigests = new Set<string>();
	readonly #peerDevice = new Map<number, string>();
	readonly #peerTokens = new Map<number, string>();
	readonly #now: () => number;
	#storagePath: string | null = null;

	constructor(now: () => number = () => Date.now(), storagePath?: string) {
		this.#now = now;
		if (storagePath) this.attachPersistence(storagePath);
	}

	/** Attach a JSON persistence file (mode 0600, SHA-256 digests only). Idempotent for the same path. */
	attachPersistence(storagePath: string): void {
		if (this.#storagePath === storagePath) return;
		this.#storagePath = storagePath;
		this.#load();
	}

	#load(): void {
		if (!this.#storagePath) return;
		let parsed: Partial<PersistedRevocations>;
		try {
			parsed = JSON.parse(fs.readFileSync(this.#storagePath, "utf8")) as Partial<PersistedRevocations>;
		} catch {
			return;
		}
		if (Array.isArray(parsed.revokedDigests)) {
			for (const digest of parsed.revokedDigests) {
				if (typeof digest === "string" && /^[0-9a-f]{64}$/i.test(digest)) {
					this.#revokedDigests.add(digest.toLowerCase());
				}
			}
		}
		if (Array.isArray(parsed.revokedTokenDigests)) {
			for (const digest of parsed.revokedTokenDigests) {
				if (typeof digest === "string" && /^[0-9a-f]{64}$/i.test(digest)) {
					this.#revokedTokenDigests.add(digest.toLowerCase());
				}
			}
		}
	}

	#save(): void {
		if (!this.#storagePath) return;
		const payload: PersistedRevocations = {
			version: 1,
			revokedDigests: [...this.#revokedDigests],
			revokedTokenDigests: [...this.#revokedTokenDigests],
		};
		const dir = path.dirname(this.#storagePath);
		const tmp = `${this.#storagePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
		try {
			fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
			fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
			fs.renameSync(tmp, this.#storagePath);
			fs.chmodSync(this.#storagePath, 0o600);
		} catch {
			try {
				fs.rmSync(tmp, { force: true });
			} catch {
				// Best-effort cleanup.
			}
		}
	}

	/** Issue a server-side token bound to `peerId`; stores only its SHA-256 digest. */
	issueDeviceToken(peerId: number): string {
		const token = randomBytes(24).toString("base64url");
		this.#peerTokens.set(peerId, hashDigest(token));
		return token;
	}

	/** Whether a server-issued device token has been revoked. */
	isTokenRevoked(token: string): boolean {
		return this.#revokedTokenDigests.has(hashDigest(token));
	}

	/** Bind a peer to its claimed device (or an ephemeral record). Returns the device id. */
	bind(peerId: number, claim: ClaimedDevice | undefined, fallbackName: string, canWrite: boolean): string {
		const claimedId = sanitizeClaimedDeviceId(claim?.id);
		if (claimedId !== undefined && this.isRevoked(claimedId)) {
			throw new CollabDeviceRevokedError(claimedId);
		}
		const claimedToken = typeof claim?.token === "string" ? claim.token.trim() : "";
		if (claimedToken && this.isTokenRevoked(claimedToken)) {
			throw new CollabDeviceRevokedError(claimedId ?? `peer:${peerId}`);
		}
		// A re-hello from the same peer moves it off its previous device.
		this.unbind(peerId);
		const deviceId = claimedId ?? `peer:${peerId}`;
		const now = this.#now();
		let record = this.#devices.get(deviceId);
		if (!record) {
			record = {
				id: deviceId,
				name: sanitizeText(claim?.name, 64) ?? fallbackName,
				claimed: claimedId !== undefined,
				peerWrite: new Map(),
				firstSeenAt: now,
				lastSeenAt: now,
			};
			const kind = sanitizeText(claim?.kind, 32);
			const platform = sanitizeText(claim?.platform, 32);
			const browser = sanitizeText(claim?.browser, 32);
			if (kind !== undefined) record.kind = kind;
			if (platform !== undefined) record.platform = platform;
			if (browser !== undefined) record.browser = browser;
			this.#devices.set(deviceId, record);
		} else {
			const name = sanitizeText(claim?.name, 64);
			if (name !== undefined) record.name = name;
			else if (record.name.startsWith("peer:")) record.name = fallbackName;
			const kind = sanitizeText(claim?.kind, 32);
			const platform = sanitizeText(claim?.platform, 32);
			const browser = sanitizeText(claim?.browser, 32);
			if (kind !== undefined) record.kind = kind;
			if (platform !== undefined) record.platform = platform;
			if (browser !== undefined) record.browser = browser;
			if (claimedId !== undefined) record.claimed = true;
		}
		record.peerWrite.set(peerId, canWrite);
		record.lastSeenAt = now;
		this.#peerDevice.set(peerId, deviceId);
		this.#evictOfflineBeyondCap();
		return deviceId;
	}

	/** Detach a peer; claimed records stay (offline), ephemeral ones are forgotten. */
	unbind(peerId: number): string | undefined {
		this.#peerTokens.delete(peerId);
		const deviceId = this.#peerDevice.get(peerId);
		if (deviceId === undefined) return undefined;
		this.#peerDevice.delete(peerId);
		const record = this.#devices.get(deviceId);
		if (!record) return deviceId;
		record.peerWrite.delete(peerId);
		record.lastSeenAt = this.#now();
		if (record.peerWrite.size === 0 && !record.claimed) this.#devices.delete(deviceId);
		return deviceId;
	}

	/** Detach every bound peer (host teardown): claimed devices go offline. */
	unbindAll(): void {
		for (const peerId of [...this.#peerDevice.keys()]) this.unbind(peerId);
	}

	/** The device a peer is bound to, if any. */
	deviceOfPeer(peerId: number): string | undefined {
		return this.#peerDevice.get(peerId);
	}

	/** Live peer ids bound to one device. */
	peerIdsOf(deviceId: string): number[] {
		const record = this.#devices.get(deviceId);
		return record ? [...record.peerWrite.keys()] : [];
	}

	/** Whether a claimed device id has been revoked (including persisted digests). */
	isRevoked(deviceId: string): boolean {
		return this.#revoked.has(deviceId) || this.#revokedDigests.has(hashDigest(deviceId));
	}

	/**
	 * Revoke a device: future hellos are refused (by device id digest and by
	 * any server-issued peer token digest) and the caller should drop the
	 * returned live peers. Returns the peer ids to disconnect.
	 */
	revoke(deviceId: string): number[] {
		const id = sanitizeClaimedDeviceId(deviceId) ?? deviceId;
		this.#revoked.add(id);
		this.#revokedDigests.add(hashDigest(id));
		const peerIds = this.peerIdsOf(id);
		for (const peerId of peerIds) {
			const tokenDigest = this.#peerTokens.get(peerId);
			if (tokenDigest) this.#revokedTokenDigests.add(tokenDigest);
		}
		this.#save();
		return peerIds;
	}

	/** Whether the directory knows a device id (claimed record or revocation). */
	has(deviceId: string): boolean {
		return this.#devices.has(deviceId) || this.isRevoked(deviceId);
	}

	/** Snapshot rows: online first, then most recently seen. */
	list(): CollabDeviceInfo[] {
		const rows = [...this.#devices.values()].map(record => this.#toInfo(record));
		// Revoked devices whose records were evicted still list as revoked rows
		// only while the owner might look for them; the host panel reads the
		// live records, so evicted revocations stay enforcement-only.
		return rows.sort((a, b) => {
			if (a.online !== b.online) return a.online ? -1 : 1;
			return b.lastSeenAt - a.lastSeenAt;
		});
	}

	#toInfo(record: DeviceRecord): CollabDeviceInfo {
		return {
			id: record.id,
			name: record.name,
			...(record.kind !== undefined ? { kind: record.kind } : {}),
			...(record.platform !== undefined ? { platform: record.platform } : {}),
			...(record.browser !== undefined ? { browser: record.browser } : {}),
			claimed: record.claimed,
			canWrite: [...record.peerWrite.values()].some(Boolean),
			online: record.peerWrite.size > 0,
			firstSeenAt: record.firstSeenAt,
			lastSeenAt: record.lastSeenAt,
			revoked: this.isRevoked(record.id),
		};
	}

	#evictOfflineBeyondCap(): void {
		while (this.#devices.size > MAX_DEVICE_RECORDS) {
			let oldest: DeviceRecord | undefined;
			for (const record of this.#devices.values()) {
				if (record.peerWrite.size > 0) continue;
				if (oldest === undefined || record.firstSeenAt < oldest.firstSeenAt) oldest = record;
			}
			if (!oldest) return;
			this.#devices.delete(oldest.id);
		}
	}
}
