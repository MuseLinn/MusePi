/**
 * Unified external API gateway persistence (`api-config.json`, hashed
 * `api-tokens.json`, metadata-only `api-audit.jsonl`, bounded `api-runs.json`,
 * and `api-endpoint.json` local discovery).
 *
 * Security invariants:
 * - Default config is `enabled: false` bound to `127.0.0.1:17830`.
 * - Token plaintext (`mp_live_<keyId>_<secret>`, 256-bit entropy) is returned
 *   once on creation and never stored or logged; only a per-token salted
 *   SHA-256 hash persists.
 * - Private bots (`bot.private === true`) are never included in `all_public`;
 *   they require explicit `privateBotIds` + `confirmPrivate: true` at creation
 *   and live re-verification on every request.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	EXTERNAL_API_HIGH_RISK_SCOPES,
	EXTERNAL_API_SCOPES,
	type ExternalApiAuditEntry,
	type ExternalApiAuditResult,
	type ExternalApiConfig,
	type ExternalApiCreateTokenInput,
	type ExternalApiCreateTokenResult,
	type ExternalApiDiscoveryRecord,
	type ExternalApiRunRecord,
	type ExternalApiScope,
	type ExternalApiTargetScope,
	type ExternalApiTokenMeta,
	type ExternalApiUpdateConfigInput,
} from "@musepi/pi-wire";
import type { BotIdentity } from "../../bots/store";

export const DEFAULT_EXTERNAL_API_CONFIG: ExternalApiConfig = {
	enabled: false,
	host: "127.0.0.1",
	port: 17830,
	openaiCompat: true,
};

const CONFIG_FILE = "api-config.json";
const TOKENS_FILE = "api-tokens.json";
const AUDIT_FILE = "api-audit.jsonl";
const RUNS_FILE = "api-runs.json";
const MAX_AUDIT_LINES = 5_000;
const MAX_RUNS = 500;
const LAST_USED_FLUSH_MS = 30_000;

const VALID_SCOPE_SET = new Set<string>(EXTERNAL_API_SCOPES);
const lastUsedWrittenAt = new Map<string, number>();

interface StoredTokenRecord {
	meta: ExternalApiTokenMeta;
	salt: string;
	hash: string;
}

export function isLoopbackHost(host: string): boolean {
	const clean = host.trim().toLowerCase();
	return (
		clean === "" ||
		clean === "127.0.0.1" ||
		clean === "localhost" ||
		clean === "::1" ||
		clean === "[::1]" ||
		clean.startsWith("127.")
	);
}

function writePrivateAtomic(file: string, content: string): void {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
	renameSync(tmp, file);
}

function hashTokenSecret(salt: string, token: string): string {
	return createHash("sha256").update(`${salt}:${token}`, "utf8").digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
	const left = Buffer.from(a, "hex");
	const right = Buffer.from(b, "hex");
	return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

function normalizeStringList(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (trimmed) seen.add(trimmed);
	}
	return [...seen];
}

export function readExternalApiConfig(agentDir: string): ExternalApiConfig {
	try {
		const raw = JSON.parse(readFileSync(join(agentDir, CONFIG_FILE), "utf8")) as Partial<ExternalApiConfig>;
		const host = typeof raw.host === "string" && raw.host.trim() ? raw.host.trim() : DEFAULT_EXTERNAL_API_CONFIG.host;
		const port =
			typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port >= 0 && raw.port <= 65535
				? raw.port
				: DEFAULT_EXTERNAL_API_CONFIG.port;
		return {
			enabled: raw.enabled === true,
			host,
			port,
			openaiCompat: raw.openaiCompat !== false,
		};
	} catch {
		return { ...DEFAULT_EXTERNAL_API_CONFIG };
	}
}

export function updateExternalApiConfig(agentDir: string, patch: ExternalApiUpdateConfigInput): ExternalApiConfig {
	const current = readExternalApiConfig(agentDir);
	const nextHost = typeof patch.host === "string" && patch.host.trim() ? patch.host.trim() : current.host;
	const nextPort = patch.port !== undefined ? patch.port : current.port;
	if (!Number.isInteger(nextPort) || nextPort < 0 || nextPort > 65535) {
		throw new Error("Port must be a whole number from 0 to 65535");
	}
	if (!isLoopbackHost(nextHost) && nextHost !== current.host && patch.confirmLan !== true) {
		throw new Error("Binding outside 127.0.0.1 requires explicit confirmLan confirmation");
	}
	const next: ExternalApiConfig = {
		enabled: patch.enabled !== undefined ? patch.enabled === true : current.enabled,
		host: nextHost,
		port: nextPort,
		openaiCompat: patch.openaiCompat !== undefined ? patch.openaiCompat === true : current.openaiCompat,
	};
	writePrivateAtomic(join(agentDir, CONFIG_FILE), `${JSON.stringify(next, null, 2)}\n`);
	return next;
}

function readTokenRecords(agentDir: string): StoredTokenRecord[] {
	try {
		const raw = JSON.parse(readFileSync(join(agentDir, TOKENS_FILE), "utf8")) as unknown;
		return Array.isArray(raw) ? (raw as StoredTokenRecord[]) : [];
	} catch {
		return [];
	}
}

function writeTokenRecords(agentDir: string, records: StoredTokenRecord[]): void {
	writePrivateAtomic(join(agentDir, TOKENS_FILE), `${JSON.stringify(records, null, 2)}\n`);
}

export function listExternalApiTokens(agentDir: string): ExternalApiTokenMeta[] {
	return readTokenRecords(agentDir)
		.map(rec => ({ ...rec.meta }))
		.sort((a, b) => b.createdAt - a.createdAt);
}

export function createExternalApiToken(
	agentDir: string,
	input: ExternalApiCreateTokenInput,
	knownBots: readonly BotIdentity[],
	now: number = Date.now(),
): ExternalApiCreateTokenResult {
	const name = typeof input.name === "string" ? input.name.trim() : "";
	if (!name) throw new Error("Token name is required");
	const scopes = normalizeStringList(input.scopes).filter(s => VALID_SCOPE_SET.has(s)) as ExternalApiScope[];
	if (scopes.length === 0) throw new Error("At least one valid scope is required");
	if (scopes.some(s => EXTERNAL_API_HIGH_RISK_SCOPES.includes(s)) && input.confirmHighRisk !== true) {
		throw new Error("High-risk scope (team:manage) requires explicit confirmation");
	}
	const targetScope: ExternalApiTargetScope = input.targetScope === "all_public" ? "all_public" : "selected";
	const privateIdsSet = new Set(knownBots.filter(b => b.private === true).map(b => b.id));
	const botIds = normalizeStringList(input.botIds).filter(id => !privateIdsSet.has(id));
	const groupIds = normalizeStringList(input.groupIds);
	const privateBotIds = normalizeStringList(input.privateBotIds).filter(id => privateIdsSet.has(id));
	if (privateBotIds.length > 0 && input.confirmPrivate !== true) {
		throw new Error("Granting access to private bots requires explicit confirmation");
	}
	if (input.expiresAt !== undefined && (!Number.isFinite(input.expiresAt) || input.expiresAt <= now)) {
		throw new Error("expiresAt must be a future timestamp");
	}
	if (input.rateLimitPerMin !== undefined && (!Number.isInteger(input.rateLimitPerMin) || input.rateLimitPerMin < 1)) {
		throw new Error("rateLimitPerMin must be a positive integer");
	}
	if (
		input.maxConcurrentRuns !== undefined &&
		(!Number.isInteger(input.maxConcurrentRuns) || input.maxConcurrentRuns < 1)
	) {
		throw new Error("maxConcurrentRuns must be a positive integer");
	}

	const keyId = randomBytes(6).toString("hex");
	const secret = randomBytes(32).toString("base64url");
	const token = `mp_live_${keyId}_${secret}`;
	const salt = randomBytes(16).toString("hex");
	const hash = hashTokenSecret(salt, token);

	const meta: ExternalApiTokenMeta = {
		id: `tok_${keyId}`,
		name,
		prefix: `mp_live_${keyId}`,
		scopes,
		targetScope,
		botIds,
		groupIds,
		privateBotIds,
		createdAt: now,
		...(input.expiresAt !== undefined ? { expiresAt: Math.floor(input.expiresAt) } : {}),
		...(input.rateLimitPerMin !== undefined ? { rateLimitPerMin: input.rateLimitPerMin } : {}),
		...(input.maxConcurrentRuns !== undefined ? { maxConcurrentRuns: input.maxConcurrentRuns } : {}),
	};

	const records = readTokenRecords(agentDir);
	records.push({ meta, salt, hash });
	writeTokenRecords(agentDir, records);
	return { token, meta };
}

export function updateExternalApiToken(
	agentDir: string,
	id: string,
	patch: { paused?: boolean; name?: string },
): ExternalApiTokenMeta {
	const records = readTokenRecords(agentDir);
	const index = records.findIndex(r => r.meta.id === id);
	if (index < 0) throw new Error(`Unknown token "${id}"`);
	const current = records[index]!;
	const nextName = typeof patch.name === "string" && patch.name.trim() ? patch.name.trim() : current.meta.name;
	const nextMeta: ExternalApiTokenMeta = {
		...current.meta,
		name: nextName,
		...(patch.paused !== undefined ? { paused: patch.paused === true } : {}),
	};
	records[index] = { ...current, meta: nextMeta };
	writeTokenRecords(agentDir, records);
	return { ...nextMeta };
}

export function revokeExternalApiToken(agentDir: string, id: string): void {
	const records = readTokenRecords(agentDir);
	const filtered = records.filter(r => r.meta.id !== id);
	if (filtered.length !== records.length) {
		writeTokenRecords(agentDir, filtered);
	}
	lastUsedWrittenAt.delete(id);
}

export function authenticateExternalApiToken(
	token: string,
	agentDir: string,
	now: number = Date.now(),
): ExternalApiTokenMeta | null {
	if (!token?.startsWith("mp_live_")) return null;
	const records = readTokenRecords(agentDir);
	for (let i = 0; i < records.length; i++) {
		const rec = records[i]!;
		if (!token.startsWith(`${rec.meta.prefix}_`)) continue;
		const candidate = hashTokenSecret(rec.salt, token);
		if (!timingSafeHexEqual(candidate, rec.hash)) return null;
		if (rec.meta.paused === true) return null;
		if (rec.meta.expiresAt !== undefined && rec.meta.expiresAt <= now) return null;
		const lastFlush = lastUsedWrittenAt.get(rec.meta.id) ?? 0;
		if (now - lastFlush >= LAST_USED_FLUSH_MS) {
			lastUsedWrittenAt.set(rec.meta.id, now);
			rec.meta.lastUsedAt = now;
			try {
				writeTokenRecords(agentDir, records);
			} catch {
				// Best-effort usage stamp must not fail an authenticated call.
			}
		}
		return { ...rec.meta };
	}
	return null;
}

export function canTokenAccessBot(meta: ExternalApiTokenMeta, bot: Pick<BotIdentity, "id" | "private">): boolean {
	if (bot.private === true) {
		return meta.privateBotIds.includes(bot.id);
	}
	return meta.targetScope === "all_public" || meta.botIds.includes(bot.id);
}

export function canTokenAccessGroup(
	meta: ExternalApiTokenMeta,
	group: { id: string; memberIds: string[] },
	botsById: ReadonlyMap<string, Pick<BotIdentity, "id" | "private">>,
): boolean {
	for (const memberId of group.memberIds) {
		const member = botsById.get(memberId);
		if (member?.private === true && !meta.privateBotIds.includes(member.id)) return false;
	}
	return meta.targetScope === "all_public" || meta.groupIds.includes(group.id);
}

export function hasTokenScope(meta: ExternalApiTokenMeta, scope: ExternalApiScope): boolean {
	return meta.scopes.includes(scope);
}

// ── Metadata-only audit ring ────────────────────────────────────────────────

export function appendExternalApiAudit(agentDir: string, entry: ExternalApiAuditEntry): void {
	const file = join(agentDir, AUDIT_FILE);
	try {
		mkdirSync(dirname(file), { recursive: true });
		appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
		// Bound growth opportunistically without rewriting on every single request.
		const raw = readFileSync(file, "utf8");
		const lines = raw.trim().split("\n");
		if (lines.length > MAX_AUDIT_LINES + 250) {
			writePrivateAtomic(file, `${lines.slice(-MAX_AUDIT_LINES).join("\n")}\n`);
		}
	} catch {
		// Audit failure must never crash request handling.
	}
}

export function readExternalApiAudit(agentDir: string, limit = 100): ExternalApiAuditResult {
	try {
		const raw = readFileSync(join(agentDir, AUDIT_FILE), "utf8").trim();
		if (!raw) return { entries: [], total: 0 };
		const lines = raw.split("\n");
		const capped = Math.max(1, Math.min(500, limit));
		const entries: ExternalApiAuditEntry[] = [];
		for (let i = lines.length - 1; i >= 0 && entries.length < capped; i--) {
			const line = lines[i]!;
			try {
				entries.push(JSON.parse(line) as ExternalApiAuditEntry);
			} catch {
				// Skip corrupt line.
			}
		}
		return { entries, total: lines.length };
	} catch {
		return { entries: [], total: 0 };
	}
}

export function clearExternalApiAudit(agentDir: string): void {
	try {
		rmSync(join(agentDir, AUDIT_FILE), { force: true });
	} catch {
		// Already gone.
	}
}

// ── Bounded persistent Run ledger ───────────────────────────────────────────

export function computeRequestDigest(payload: unknown): string {
	return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export class ExternalApiRunStore {
	readonly #file: string;
	#runs: ExternalApiRunRecord[] = [];
	readonly #listeners = new Map<string, Set<(run: ExternalApiRunRecord) => void>>();

	constructor(agentDir: string) {
		this.#file = join(agentDir, RUNS_FILE);
		this.#load();
	}

	#load(): void {
		try {
			const raw = JSON.parse(readFileSync(this.#file, "utf8")) as unknown;
			this.#runs = Array.isArray(raw) ? (raw as ExternalApiRunRecord[]) : [];
		} catch {
			this.#runs = [];
		}
	}

	#persist(): void {
		if (this.#runs.length > MAX_RUNS) {
			this.#runs = this.#runs.slice(0, MAX_RUNS);
		}
		try {
			writePrivateAtomic(this.#file, `${JSON.stringify(this.#runs)}\n`);
		} catch {
			// Best-effort run persistence.
		}
	}

	#emit(run: ExternalApiRunRecord): void {
		const set = this.#listeners.get(run.id);
		if (!set) return;
		for (const listener of set) {
			try {
				listener({ ...run });
			} catch {
				// Ignore listener error.
			}
		}
	}

	settleStaleOnBoot(now: number = Date.now()): number {
		let changed = 0;
		for (let i = 0; i < this.#runs.length; i++) {
			const run = this.#runs[i]!;
			if (run.status === "queued" || run.status === "running") {
				this.#runs[i] = { ...run, status: "stopped", error: "host-restarted", updatedAt: now };
				changed += 1;
			}
		}
		if (changed > 0) this.#persist();
		return changed;
	}

	findByIdempotencyKey(tokenId: string, key: string): ExternalApiRunRecord | null {
		const found = this.#runs.find(r => r.tokenId === tokenId && r.idempotencyKey === key);
		return found ? { ...found } : null;
	}

	create(
		input: Omit<ExternalApiRunRecord, "id" | "createdAt" | "updatedAt">,
		now: number = Date.now(),
	): ExternalApiRunRecord {
		const run: ExternalApiRunRecord = {
			...input,
			id: `run_${randomBytes(6).toString("hex")}`,
			createdAt: now,
			updatedAt: now,
		};
		this.#runs.unshift(run);
		this.#persist();
		this.#emit(run);
		return { ...run };
	}

	update(
		id: string,
		patch: Partial<Pick<ExternalApiRunRecord, "status" | "output" | "error" | "workId">>,
		now: number = Date.now(),
	): ExternalApiRunRecord | null {
		const idx = this.#runs.findIndex(r => r.id === id);
		if (idx < 0) return null;
		const next: ExternalApiRunRecord = { ...this.#runs[idx]!, ...patch, updatedAt: now };
		this.#runs[idx] = next;
		this.#persist();
		this.#emit(next);
		return { ...next };
	}

	get(id: string): ExternalApiRunRecord | null {
		const found = this.#runs.find(r => r.id === id);
		return found ? { ...found } : null;
	}

	list(options: { tokenId?: string; limit?: number } = {}): ExternalApiRunRecord[] {
		const limit = Math.max(1, Math.min(200, options.limit ?? 50));
		const filtered = options.tokenId ? this.#runs.filter(r => r.tokenId === options.tokenId) : this.#runs;
		return filtered.slice(0, limit).map(r => ({ ...r }));
	}

	subscribe(id: string, listener: (run: ExternalApiRunRecord) => void): () => void {
		let set = this.#listeners.get(id);
		if (!set) {
			set = new Set();
			this.#listeners.set(id, set);
		}
		set.add(listener);
		return () => {
			set?.delete(listener);
			if (set?.size === 0) this.#listeners.delete(id);
		};
	}

	activeCount(tokenId: string): number {
		let count = 0;
		for (const run of this.#runs) {
			if (run.tokenId === tokenId && (run.status === "queued" || run.status === "running")) count += 1;
		}
		return count;
	}
}

// ── Local discovery file (`api-endpoint.json`, zero tokens) ──────────────────

export function writeExternalApiDiscovery(file: string, record: ExternalApiDiscoveryRecord): void {
	writePrivateAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
}

export function removeExternalApiDiscoveryIfOwned(file: string, pid: number, instanceId: string): void {
	try {
		const current = JSON.parse(readFileSync(file, "utf8")) as Partial<ExternalApiDiscoveryRecord>;
		if (current.pid === pid && current.instanceId === instanceId) {
			rmSync(file, { force: true });
		}
	} catch {
		// Already removed or owned by another instance.
	}
}
