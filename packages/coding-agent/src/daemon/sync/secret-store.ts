/**
 * Secure local storage for sync credentials (GitHub PAT / WebDAV password /
 * optional remembered sync passphrase).
 *
 * Precedence:
 *   1. OS-backed `GitTokenVault` (Windows DPAPI, macOS Keychain, Linux `secret-tool`).
 *   2. On headless Linux sandboxes without Secret Service (Alpine UML 6.18,
 *      Android PRoot, containers), an AES-256-GCM encrypted `<agentDir>/.sync/secrets.enc`
 *      (mode `0600`) keyed by the profile's unified master key (`mcp-oauth-cipher` pattern).
 *
 * Plaintext secrets are NEVER written to `config.json`, `state.json`, logs, or RPC status.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { readMasterKey } from "@musepi/pi-utils/unified-master-key";
import {
	getGitTokenVault,
	type GitTokenVault,
	GitTokenVaultError,
} from "../git-token-vault";

export const SYNC_REMOTE_TOKEN_REF = "musepi.sync.remote-token";
export const SYNC_PASSPHRASE_REF = "musepi.sync.passphrase";

const SECRETS_FILE_NAME = "secrets.enc";
const LEGACY_KEY_REL = ".sync/device.key";
const IV_BYTES = 12;
const TAG_BYTES = 16;

interface SecretFileEnvelope {
	v: 1;
	iv: string;
	tag: string;
	ct: string;
}

export class SyncSecretStore {
	readonly #agentDir: string;
	readonly #vault: GitTokenVault;
	#cachedBackend: "os-vault" | "encrypted-file" | null = null;

	constructor(agentDir: string, vault?: GitTokenVault) {
		this.#agentDir = path.resolve(agentDir);
		this.#vault = vault ?? getGitTokenVault();
	}

	get activeBackend(): string {
		if (this.#cachedBackend === "os-vault") return this.#vault.backend ?? "os-vault";
		if (this.#cachedBackend === "encrypted-file") return "aes256gcm-file";
		return this.#vault.backend ?? "auto";
	}

	#syncDir(): string {
		return path.join(this.#agentDir, ".sync");
	}

	#secretsFile(): string {
		return path.join(this.#syncDir(), SECRETS_FILE_NAME);
	}

	#readDeviceKey(): Buffer {
		return readMasterKey({
			agentDir: this.#agentDir,
			legacyKeyPath: LEGACY_KEY_REL,
		});
	}

	#readFallbackMap(): Record<string, string> {
		const file = this.#secretsFile();
		if (!fs.existsSync(file)) return {};
		const env = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<SecretFileEnvelope>;
		if (env.v !== 1 || typeof env.iv !== "string" || typeof env.tag !== "string" || typeof env.ct !== "string") {
			throw new Error("Local encrypted sync secret store is corrupted.");
		}
		const iv = Buffer.from(env.iv, "base64");
		const tag = Buffer.from(env.tag, "base64");
		const ct = Buffer.from(env.ct, "base64");
		if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
			throw new Error("Local encrypted sync secret store has invalid envelope length.");
		}
		const key = this.#readDeviceKey();
		try {
			const decipher = createDecipheriv("aes-256-gcm", key, iv);
			decipher.setAAD(Buffer.from("musepi-sync-secrets-v1", "utf8"));
			decipher.setAuthTag(tag);
			const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
			const parsed = JSON.parse(plain) as unknown;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
			const out: Record<string, string> = {};
			for (const [k, v] of Object.entries(parsed)) {
				if (typeof v === "string") out[k] = v;
			}
			return out;
		} finally {
			key.fill(0);
		}
	}

	#writeFallbackMap(map: Record<string, string>): void {
		const dir = this.#syncDir();
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		const key = this.#readDeviceKey();
		try {
			const iv = randomBytes(IV_BYTES);
			const cipher = createCipheriv("aes-256-gcm", key, iv);
			cipher.setAAD(Buffer.from("musepi-sync-secrets-v1", "utf8"));
			const ct = Buffer.concat([cipher.update(JSON.stringify(map), "utf8"), cipher.final()]);
			const envelope: SecretFileEnvelope = {
				v: 1,
				iv: iv.toString("base64"),
				tag: cipher.getAuthTag().toString("base64"),
				ct: ct.toString("base64"),
			};
			const target = this.#secretsFile();
			const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
			fs.writeFileSync(tmp, JSON.stringify(envelope), { mode: 0o600 });
			fs.renameSync(tmp, target);
			try {
				fs.chmodSync(target, 0o600);
			} catch {
				// Windows ignores POSIX mode.
			}
		} finally {
			key.fill(0);
		}
	}

	get(ref: string): string | null {
		if (this.#cachedBackend !== "encrypted-file") {
			try {
				const value = this.#vault.get(this.#agentDir, ref);
				this.#cachedBackend = "os-vault";
				if (value !== null) return value;
			} catch (err) {
				if (!(err instanceof GitTokenVaultError && err.code === "unavailable")) throw err;
				this.#cachedBackend = "encrypted-file";
			}
		}
		return this.#readFallbackMap()[ref] ?? null;
	}

	set(ref: string, secret: string): void {
		if (!secret) {
			this.delete(ref);
			return;
		}
		if (this.#cachedBackend !== "encrypted-file") {
			try {
				this.#vault.set(this.#agentDir, ref, secret);
				this.#cachedBackend = "os-vault";
				return;
			} catch (err) {
				if (!(err instanceof GitTokenVaultError && err.code === "unavailable")) throw err;
				this.#cachedBackend = "encrypted-file";
			}
		}
		const map = this.#readFallbackMap();
		map[ref] = secret;
		this.#writeFallbackMap(map);
	}

	delete(ref: string): boolean {
		let removed = false;
		if (this.#cachedBackend !== "encrypted-file") {
			try {
				removed = this.#vault.delete(this.#agentDir, ref);
				this.#cachedBackend = "os-vault";
			} catch (err) {
				if (!(err instanceof GitTokenVaultError && err.code === "unavailable")) throw err;
				this.#cachedBackend = "encrypted-file";
			}
		}
		try {
			const map = this.#readFallbackMap();
			if (ref in map) {
				delete map[ref];
				this.#writeFallbackMap(map);
				removed = true;
			}
		} catch {
			// Ignore unreadable fallback during explicit clear.
		}
		return removed;
	}

	clearAll(): void {
		this.delete(SYNC_REMOTE_TOKEN_REF);
		this.delete(SYNC_PASSPHRASE_REF);
		try {
			fs.rmSync(this.#secretsFile(), { force: true });
		} catch {
			// Best effort cleanup.
		}
	}
}
