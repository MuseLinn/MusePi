/**
 * End-to-end encrypted container for cross-device sync bundles.
 *
 * Container format (mirrors `daemon/full-backup.ts`, distinct magic so sync
 * bundles and whole-install backups are never confused):
 *   MAGIC("MUSESYNC-1\n") || salt(16) || iv(12) || AES-256-GCM(gzip(json)) || tag(16)
 *
 * Key derivation: scrypt(passphrase, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 256MiB }).
 * Header bytes act as GCM AAD, so header tampering and wrong passphrases both
 * fail authentication atomically. Key buffers are zeroed in `finally`.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from "node:crypto";
import { gunzipSync, gzipSync } from "fflate";

export const SYNC_BUNDLE_MAGIC = Buffer.from("MUSESYNC-1\n");
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = SYNC_BUNDLE_MAGIC.length + SALT_BYTES + IV_BYTES;

/** Encrypted remote blob ceiling (keeps GitHub Contents API well within limits). */
export const MAX_SYNC_ENVELOPE_BYTES = 16 * 1024 * 1024;
/** Decompressed JSON payload ceiling (guards against zip/gzip bombs). */
export const MAX_SYNC_PLAINTEXT_BYTES = 16 * 1024 * 1024;
export const MIN_SYNC_PASSPHRASE_LENGTH = 12;
export const MAX_SYNC_PASSPHRASE_BYTES = 1024;

export interface ScryptCost {
	readonly N: number;
	readonly r: number;
	readonly p: number;
	readonly maxmem: number;
}

/** Production scrypt parameters matching `full-backup.ts`. */
export const DEFAULT_SCRYPT_COST: ScryptCost = {
	N: 131_072,
	r: 8,
	p: 1,
	maxmem: 256 * 1024 * 1024,
};

/** Validate sync passphrase bounds without ever echoing passphrase text. */
export function assertValidSyncPassphrase(passphrase: string): void {
	if (
		typeof passphrase !== "string" ||
		passphrase.length < MIN_SYNC_PASSPHRASE_LENGTH ||
		Buffer.byteLength(passphrase, "utf8") > MAX_SYNC_PASSPHRASE_BYTES
	) {
		throw new Error(
			`Use a sync passphrase of at least ${MIN_SYNC_PASSPHRASE_LENGTH} characters (at most ${MAX_SYNC_PASSPHRASE_BYTES} bytes).`,
		);
	}
}

function deriveKey(passphrase: string, salt: Buffer, cost: ScryptCost): Promise<Buffer> {
	assertValidSyncPassphrase(passphrase);
	return new Promise((resolve, reject) => {
		scrypt(passphrase, salt, 32, cost, (error, key) => {
			if (error) reject(error);
			else resolve(key as Buffer);
		});
	});
}

/** Compress + AES-256-GCM seal a JSON-serializable sync payload. */
export async function sealSyncPayload(
	payload: unknown,
	passphrase: string,
	cost: ScryptCost = DEFAULT_SCRYPT_COST,
): Promise<Uint8Array> {
	const jsonBytes = Buffer.from(JSON.stringify(payload), "utf8");
	if (jsonBytes.byteLength > MAX_SYNC_PLAINTEXT_BYTES) {
		throw new Error(`Sync payload exceeds ${MAX_SYNC_PLAINTEXT_BYTES} bytes.`);
	}
	const compressed = gzipSync(new Uint8Array(jsonBytes), { level: 6 });
	const salt = randomBytes(SALT_BYTES);
	const iv = randomBytes(IV_BYTES);
	const key = await deriveKey(passphrase, salt, cost);
	try {
		const header = Buffer.concat([SYNC_BUNDLE_MAGIC, salt, iv]);
		const cipher = createCipheriv("aes-256-gcm", key, iv);
		cipher.setAAD(header);
		const ciphertext = Buffer.concat([cipher.update(Buffer.from(compressed)), cipher.final()]);
		const tag = cipher.getAuthTag();
		const envelope = Buffer.concat([header, ciphertext, tag]);
		if (envelope.byteLength > MAX_SYNC_ENVELOPE_BYTES) {
			throw new Error(`Encrypted sync bundle exceeds ${MAX_SYNC_ENVELOPE_BYTES} bytes.`);
		}
		return new Uint8Array(envelope);
	} finally {
		key.fill(0);
	}
}

/** Detect whether raw bytes start with the MUSESYNC-1 container header. */
export function isSyncEnvelope(bytes: Uint8Array): boolean {
	if (bytes.byteLength < HEADER_BYTES + TAG_BYTES) return false;
	return Buffer.from(bytes.buffer, bytes.byteOffset, SYNC_BUNDLE_MAGIC.length).equals(SYNC_BUNDLE_MAGIC);
}

/** Authenticate, decrypt, decompress, and parse a MUSESYNC-1 container. */
export async function unsealSyncPayload<T = unknown>(
	bytes: Uint8Array,
	passphrase: string,
	cost: ScryptCost = DEFAULT_SCRYPT_COST,
): Promise<T> {
	if (bytes.byteLength < HEADER_BYTES + TAG_BYTES || bytes.byteLength > MAX_SYNC_ENVELOPE_BYTES) {
		throw new Error("Invalid or oversized encrypted sync bundle.");
	}
	const buf = Buffer.from(bytes);
	const header = buf.subarray(0, HEADER_BYTES);
	if (!header.subarray(0, SYNC_BUNDLE_MAGIC.length).equals(SYNC_BUNDLE_MAGIC)) {
		throw new Error("Remote file is not a MusePi encrypted sync bundle.");
	}
	const salt = buf.subarray(SYNC_BUNDLE_MAGIC.length, SYNC_BUNDLE_MAGIC.length + SALT_BYTES);
	const iv = buf.subarray(SYNC_BUNDLE_MAGIC.length + SALT_BYTES, HEADER_BYTES);
	const tag = buf.subarray(buf.length - TAG_BYTES);
	const ciphertext = buf.subarray(HEADER_BYTES, buf.length - TAG_BYTES);
	const key = await deriveKey(passphrase, Buffer.from(salt), cost);
	try {
		const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv));
		decipher.setAAD(Buffer.from(header));
		decipher.setAuthTag(tag);
		let compressed: Buffer;
		try {
			compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
		} catch {
			throw new Error("Sync passphrase is incorrect or the remote sync bundle is corrupted.");
		}
		const inflated = gunzipSync(new Uint8Array(compressed));
		if (inflated.byteLength > MAX_SYNC_PLAINTEXT_BYTES) {
			throw new Error("Decompressed sync payload exceeds size limit.");
		}
		return JSON.parse(new TextDecoder().decode(inflated)) as T;
	} finally {
		key.fill(0);
	}
}

/** Canonical SHA-256 hex digest over deterministic JSON serialization. */
export function stableHashJson(value: unknown): string {
	return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map(item => canonicalJson(item)).join(",")}]`;
	}
	const rec = value as Record<string, unknown>;
	const keys = Object.keys(rec).sort();
	const parts: string[] = [];
	for (const key of keys) {
		if (rec[key] === undefined) continue;
		parts.push(`${JSON.stringify(key)}:${canonicalJson(rec[key])}`);
	}
	return `{${parts.join(",")}}`;
}
