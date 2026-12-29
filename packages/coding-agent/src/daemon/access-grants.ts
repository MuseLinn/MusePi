/**
 * Scoped remote-access device grants for the desktop web gateway.
 *
 * Replaces the legacy room-key / whitelist split with first-class per-device
 * credentials bound to an explicit {@link AccessScope}:
 * - `"owner"`: full control over the daemon JSON-RPC surface.
 * - `"viewer"`: read-only inspection (explicit method allowlist — every write,
 *   execution, settings, and grant-management method fails closed).
 *
 * Revoking a grant immediately invalidates its signed session cookies AND
 * closes every live WebSocket opened with that grant.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export type AccessScope = "owner" | "viewer";

/** Read-only daemon RPC allowlist for `"viewer"` connections. */
const VIEWER_ALLOWED_METHODS = new Set<string>([
	"ping",
	"system.ping",
	"system.meta",
	"system.resources",
	"session.list",
	"session.tree",
	"session.subscribe",
	"session.resume",
	"session.unsubscribe",
	"session.search",
	"session.artifactRead",
	"events.subscribe",
	"extensions.list",
	"models.listAvailable",
	"workspace.list",
	"fs.list",
	"fs.stat",
	"fs.read",
	"attachment.stat",
	"attachment.get",
	"bot.list",
	"bot.activity.list",
	"group.list",
	"board.list",
	"board.read",
	"remote-access.gateway.status",
]);

/** True when `method` may be dispatched for a connection with `scope`. */
export function isMethodAllowedForScope(method: string, scope: AccessScope): boolean {
	if (scope === "owner") return true;
	return VIEWER_ALLOWED_METHODS.has(method);
}

/** Public device row returned by `remote-access.grant.list` and `remote-access.devices`. */
export interface GatewayDeviceGrantInfo {
	readonly id: string;
	readonly name: string;
	readonly scope: AccessScope;
	readonly kind: "gateway";
	readonly platform?: string;
	readonly browser?: string;
	readonly claimed: true;
	readonly canWrite: boolean;
	readonly online: boolean;
	readonly firstSeenAt: number;
	readonly lastSeenAt: number;
	readonly expiresAt?: number;
	readonly revoked: boolean;
}

interface GrantRecord {
	readonly id: string;
	readonly name: string;
	readonly scope: AccessScope;
	/** SHA-256 hex digest of the bearer token; raw secrets are never retained or persisted. */
	readonly tokenHash: string;
	readonly firstSeenAt: number;
	lastSeenAt: number;
	readonly expiresAt?: number;
	revoked: boolean;
	platform?: string;
	browser?: string;
	readonly connections: Map<string, () => void>;
}

interface PersistedGrantState {
	version: 1;
	cookieKeyHex?: string;
	grants: Array<{
		id: string;
		name: string;
		scope: AccessScope;
		tokenHash: string;
		firstSeenAt: number;
		lastSeenAt: number;
		expiresAt?: number;
		revoked: boolean;
		platform?: string;
		browser?: string;
	}>;
}

function hashToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

function timingSafeEqualStr(a: string, b: string): boolean {
	const bufA = Buffer.from(a);
	const bufB = Buffer.from(b);
	if (bufA.length !== bufB.length) return false;
	return timingSafeEqual(bufA, bufB);
}

export class RemoteAccessGrantStore {
	readonly #grants = new Map<string, GrantRecord>();
	readonly #connToGrant = new Map<string, string>();
	readonly #now: () => number;
	#storagePath: string | null = null;
	#cookieKey: Buffer | null = null;

	constructor(now: () => number = () => Date.now(), storagePath?: string) {
		this.#now = now;
		if (storagePath) this.attachPersistence(storagePath);
	}

	/** Attach a JSON persistence file (mode 0600, hashed token digests only). Idempotent for the same path. */
	attachPersistence(storagePath: string): void {
		if (this.#storagePath === storagePath) return;
		this.#storagePath = storagePath;
		this.#load();
	}

	/** Return the persisted 32-byte HMAC session-cookie key (generating and saving on first use). */
	getOrCreateCookieKey(): Buffer {
		if (this.#cookieKey) return this.#cookieKey;
		this.#cookieKey = randomBytes(32);
		this.#save();
		return this.#cookieKey;
	}

	#load(): void {
		if (!this.#storagePath) return;
		let parsed: Partial<PersistedGrantState>;
		try {
			parsed = JSON.parse(fs.readFileSync(this.#storagePath, "utf8")) as Partial<PersistedGrantState>;
		} catch {
			return;
		}
		if (typeof parsed.cookieKeyHex === "string" && /^[0-9a-f]{64}$/i.test(parsed.cookieKeyHex)) {
			this.#cookieKey = Buffer.from(parsed.cookieKeyHex, "hex");
		}
		if (!Array.isArray(parsed.grants)) return;
		for (const row of parsed.grants) {
			if (
				!row ||
				typeof row.id !== "string" ||
				typeof row.name !== "string" ||
				typeof row.tokenHash !== "string" ||
				!/^[0-9a-f]{64}$/i.test(row.tokenHash) ||
				(row.scope !== "owner" && row.scope !== "viewer")
			) {
				continue;
			}
			if (this.#grants.has(row.id)) continue;
			this.#grants.set(row.id, {
				id: row.id,
				name: row.name,
				scope: row.scope,
				tokenHash: row.tokenHash,
				firstSeenAt: typeof row.firstSeenAt === "number" ? row.firstSeenAt : this.#now(),
				lastSeenAt: typeof row.lastSeenAt === "number" ? row.lastSeenAt : this.#now(),
				...(typeof row.expiresAt === "number" ? { expiresAt: row.expiresAt } : {}),
				revoked: row.revoked === true,
				...(typeof row.platform === "string" ? { platform: row.platform } : {}),
				...(typeof row.browser === "string" ? { browser: row.browser } : {}),
				connections: new Map(),
			});
		}
	}

	#save(): void {
		if (!this.#storagePath) return;
		const payload: PersistedGrantState = {
			version: 1,
			...(this.#cookieKey ? { cookieKeyHex: this.#cookieKey.toString("hex") } : {}),
			grants: [...this.#grants.values()].map(record => ({
				id: record.id,
				name: record.name,
				scope: record.scope,
				tokenHash: record.tokenHash,
				firstSeenAt: record.firstSeenAt,
				lastSeenAt: record.lastSeenAt,
				...(record.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
				revoked: record.revoked,
				...(record.platform ? { platform: record.platform } : {}),
				...(record.browser ? { browser: record.browser } : {}),
			})),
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

	/** Mint a new scoped device grant and return its one-time secret token. */
	createGrant(input: { name: string; scope?: AccessScope; ttlMinutes?: number }): {
		grant: GatewayDeviceGrantInfo;
		token: string;
	} {
		const name = input.name.trim();
		if (!name) throw new Error("device name is required");
		const scope: AccessScope = input.scope === "viewer" ? "viewer" : "owner";
		const id = `gw_${randomBytes(8).toString("hex")}`;
		const token = randomBytes(24).toString("base64url");
		const now = this.#now();
		const ttlMinutes =
			typeof input.ttlMinutes === "number" && Number.isFinite(input.ttlMinutes) && input.ttlMinutes > 0
				? input.ttlMinutes
				: undefined;
		const record: GrantRecord = {
			id,
			name: name.slice(0, 64),
			scope,
			tokenHash: hashToken(token),
			firstSeenAt: now,
			lastSeenAt: now,
			...(ttlMinutes !== undefined ? { expiresAt: now + Math.round(ttlMinutes * 60_000) } : {}),
			revoked: false,
			connections: new Map(),
		};
		this.#grants.set(id, record);
		this.#save();
		return { grant: this.#toInfo(record), token };
	}

	/** Authenticate a raw bearer/login token against active grants. */
	authenticateToken(token: string): { id: string; scope: AccessScope } | null {
		if (!token) return null;
		const candidateHash = hashToken(token);
		const now = this.#now();
		for (const record of this.#grants.values()) {
			if (record.revoked) continue;
			if (record.expiresAt !== undefined && now >= record.expiresAt) continue;
			if (timingSafeEqualStr(record.tokenHash, candidateHash)) {
				record.lastSeenAt = now;
				return { id: record.id, scope: record.scope };
			}
		}
		return null;
	}

	/** True (returning identity + scope) while the grant is neither revoked nor expired. */
	isGrantActive(grantId: string): { id: string; scope: AccessScope } | null {
		const record = this.#grants.get(grantId);
		if (!record || record.revoked) return null;
		if (record.expiresAt !== undefined && this.#now() >= record.expiresAt) return null;
		return { id: record.id, scope: record.scope };
	}

	/** True when `grantId` exists in this store (even if already revoked). */
	has(grantId: string): boolean {
		return this.#grants.has(grantId);
	}

	/** Bind a live WebSocket connection to `grantId` so revocation closes it immediately. */
	attachConnection(
		grantId: string,
		connId: string,
		close: () => void,
		meta?: { platform?: string; browser?: string },
	): void {
		const record = this.#grants.get(grantId);
		if (!record) return;
		if (record.revoked || (record.expiresAt !== undefined && this.#now() >= record.expiresAt)) {
			close();
			return;
		}
		if (meta?.platform) record.platform = meta.platform.slice(0, 32);
		if (meta?.browser) record.browser = meta.browser.slice(0, 32);
		record.lastSeenAt = this.#now();
		record.connections.set(connId, close);
		this.#connToGrant.set(connId, grantId);
	}

	/** Release a closed WebSocket binding. */
	detachConnection(connId: string): void {
		const grantId = this.#connToGrant.get(connId);
		if (!grantId) return;
		this.#connToGrant.delete(connId);
		const record = this.#grants.get(grantId);
		if (!record) return;
		record.connections.delete(connId);
		record.lastSeenAt = this.#now();
	}

	/** Revoke a grant, disconnect every live socket it opened, and return how many closed. */
	revoke(grantId: string): number {
		const record = this.#grants.get(grantId);
		if (!record) return 0;
		record.revoked = true;
		let disconnected = 0;
		for (const [connId, close] of [...record.connections.entries()]) {
			record.connections.delete(connId);
			this.#connToGrant.delete(connId);
			disconnected += 1;
			try {
				close();
			} catch {
				// Socket may already be closing.
			}
		}
		record.lastSeenAt = this.#now();
		this.#save();
		return disconnected;
	}

	/** List all grants (never exposing secret tokens). */
	list(): GatewayDeviceGrantInfo[] {
		return [...this.#grants.values()].map(record => this.#toInfo(record));
	}

	#toInfo(record: GrantRecord): GatewayDeviceGrantInfo {
		return {
			id: record.id,
			name: record.name,
			scope: record.scope,
			kind: "gateway",
			...(record.platform ? { platform: record.platform } : {}),
			...(record.browser ? { browser: record.browser } : {}),
			claimed: true,
			canWrite: record.scope === "owner",
			online: !record.revoked && record.connections.size > 0,
			firstSeenAt: record.firstSeenAt,
			lastSeenAt: record.lastSeenAt,
			...(record.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
			revoked: record.revoked,
		};
	}
}
