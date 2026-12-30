import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import type { MnemopiOptions } from "@musepi/pi-mnemopi";
import { getMemoriesDir, logger } from "@musepi/pi-utils";
import type { Settings } from "../config/settings";
import { readMnemopiBool, readMnemopiNumber, readMnemopiString } from "./settings";

export type MnemopiLlmMode = "none" | "smol" | "remote";

export type MnemopiScoping = "global" | "per-project" | "per-project-tagged";

export type MnemopiProviderOptions = Pick<
	MnemopiOptions,
	"noEmbeddings" | "embeddingModel" | "embeddingApiUrl" | "embeddingApiKey" | "llm" | "debug"
>;

export interface MnemopiBackendConfig {
	dbPath: string;
	baseBank?: string;
	bank: string;
	globalBank?: string;
	retainBank?: string;
	recallBanks?: readonly string[];
	scoping?: MnemopiScoping;
	/** The bank belongs to an identity (a bot, a room) rather than to a folder.
	 *  Such a session always keeps the shared bank open as a write target, so
	 *  `retain scope: global` reaches the team layer. */
	ownerScoped?: boolean;
	autoRecall: boolean;
	autoRetain: boolean;
	polyphonicRecall: boolean;
	enhancedRecall: boolean;
	proactiveLinking: boolean;
	retainEveryNTurns: number;
	recallLimit: number;
	recallContextTurns: number;
	recallMaxQueryChars: number;
	injectionTokenLimit: number;
	debug: boolean;
	providerOptions: MnemopiProviderOptions;
	llmMode: MnemopiLlmMode;
	llmBaseUrl?: string;
	llmApiKey?: string;
	llmModel?: string;
}

export function loadMnemopiConfig(settings: Settings, agentDir: string, memoryScope?: string): MnemopiBackendConfig {
	const configuredDbPath = readMnemopiString(settings, "mnemopi.dbPath");
	const cwd = settings.getCwd();
	const scoping = readMnemopiString(settings, "mnemopi.scoping") as MnemopiScoping;
	const dbPath = configuredDbPath?.trim()
		? configuredDbPath
		: path.join(getMemoriesDir(agentDir), "mnemopi", "mnemopi.db");
	// An owner scope outranks the folder: a bot's memory is the bot's, so a bot
	// whose workspace points at a real project must not answer from that
	// project's store, and two bots sharing a folder must not answer from each
	// other's. The shared bank stays in the recall set, which is the team layer
	// every scope can read.
	const scope = memoryScope?.trim()
		? ownerBankScope(memoryScope.trim(), readMnemopiString(settings, "mnemopi.bank"))
		: computeMnemopiBankScope(readMnemopiString(settings, "mnemopi.bank"), cwd, scoping);
	const recallBanks =
		scoping === "global" ? scope.recallBanks : extendRecallWithLegacyBanks(scope.recallBanks, dbPath, cwd);
	const llmMode = readMnemopiString(settings, "mnemopi.llmMode") as MnemopiLlmMode;
	const embeddingOverride = readMnemopiString(settings, "mnemopi.embeddingModel");
	const embeddingVariant = readMnemopiString(settings, "mnemopi.embeddingVariant");
	// Map the variant explicitly rather than indexing an object with the raw config
	// value (which could resolve an inherited property like `__proto__`); any value
	// other than the multilingual variant falls back to the English default.
	const variantModel =
		embeddingVariant === "multilingual"
			? "intfloat/multilingual-e5-large"
			: embeddingVariant === "gemini-2"
				? "gemini-embedding-2"
				: embeddingVariant === "gemini-001"
					? "gemini-embedding-001"
					: "BAAI/bge-base-en-v1.5";
	// Precedence: explicit `mnemopi.embeddingModel` setting > `MNEMOPI_EMBEDDING_MODEL`
	// env (documented model-level override) > variant-derived default. Without the env
	// term a variant default would silently shadow a user's configured env model.
	const embeddingModel = embeddingOverride?.trim() || Bun.env.MNEMOPI_EMBEDDING_MODEL?.trim() || variantModel;
	return {
		dbPath,
		baseBank: scope.baseBank,
		bank: scope.bank,
		globalBank: scope.globalBank,
		retainBank: scope.retainBank,
		recallBanks,
		scoping,
		...(memoryScope?.trim() ? { ownerScoped: true } : {}),
		autoRecall: readMnemopiBool(settings, "mnemopi.autoRecall"),
		autoRetain: readMnemopiBool(settings, "mnemopi.autoRetain"),
		polyphonicRecall: readMnemopiBool(settings, "mnemopi.polyphonicRecall"),
		enhancedRecall: readMnemopiBool(settings, "mnemopi.enhancedRecall"),
		proactiveLinking: readMnemopiBool(settings, "mnemopi.proactiveLinking"),
		retainEveryNTurns: Math.max(1, Math.floor(readMnemopiNumber(settings, "mnemopi.retainEveryNTurns"))),
		recallLimit: Math.max(1, Math.floor(readMnemopiNumber(settings, "mnemopi.recallLimit"))),
		recallContextTurns: Math.max(1, Math.floor(readMnemopiNumber(settings, "mnemopi.recallContextTurns"))),
		recallMaxQueryChars: Math.max(256, Math.floor(readMnemopiNumber(settings, "mnemopi.recallMaxQueryChars"))),
		injectionTokenLimit: Math.max(256, Math.floor(readMnemopiNumber(settings, "mnemopi.injectionTokenLimit"))),
		debug: readMnemopiBool(settings, "mnemopi.debug"),
		providerOptions: {
			noEmbeddings: readMnemopiBool(settings, "mnemopi.noEmbeddings"),
			debug: readMnemopiBool(settings, "mnemopi.debug"),
			embeddingModel,
			embeddingApiUrl: readMnemopiString(settings, "mnemopi.embeddingApiUrl"),
			embeddingApiKey: readMnemopiString(settings, "mnemopi.embeddingApiKey"),
			llm:
				llmMode === "remote"
					? {
							baseUrl: readMnemopiString(settings, "mnemopi.llmBaseUrl"),
							apiKey: readMnemopiString(settings, "mnemopi.llmApiKey"),
							model: readMnemopiString(settings, "mnemopi.llmModel"),
						}
					: false,
		},
		llmMode,
		llmBaseUrl: readMnemopiString(settings, "mnemopi.llmBaseUrl"),
		llmApiKey: readMnemopiString(settings, "mnemopi.llmApiKey"),
		llmModel: readMnemopiString(settings, "mnemopi.llmModel"),
	};
}

const DEFAULT_SHARED_BANK = "default";

// Cap legacy-bank scanning at session start so a pathological banks/
// directory cannot dominate startup latency.
const LEGACY_BANK_SCAN_LIMIT = 64;

export interface MnemopiBankScope {
	baseBank: string;
	bank: string;
	globalBank: string;
	retainBank: string;
	recallBanks: readonly string[];
}

/**
 * Resolve write/recall banks for a session.
 *
 * Mnemopi has no tag-filtered recall, so `per-project-tagged` maps to a
 * project-local write bank plus a shared recall-visible bank. The project
 * bank is derived purely from {@link cwd} — see {@link projectBank} for the
 * stability contract.
 */
export function computeMnemopiBankScope(
	configured: string | undefined,
	cwd: string,
	scoping: MnemopiScoping,
): MnemopiBankScope {
	const project = projectBank(configured, cwd);
	const globalBank = sharedBank(configured);
	switch (scoping) {
		case "global":
			return {
				baseBank: globalBank,
				bank: globalBank,
				globalBank,
				retainBank: globalBank,
				recallBanks: [globalBank],
			};
		case "per-project":
			return {
				baseBank: globalBank,
				bank: project,
				globalBank,
				retainBank: project,
				recallBanks: [project],
			};
		case "per-project-tagged":
			return {
				baseBank: globalBank,
				bank: project,
				globalBank,
				retainBank: project,
				recallBanks: project === globalBank ? [project] : [project, globalBank],
			};
	}
}

function sharedBank(configured: string | undefined): string {
	return sanitizeBankName(configured) ?? DEFAULT_SHARED_BANK;
}

/**
 * The bank scope for a session owned by an identity (a bot, a room).
 *
 * The owner outranks the folder here for the same reason the session header
 * keeps `owner` off `cwd`: a bot's workspace may be one of the person's real
 * projects, and its memory is still the bot's. Recall also reads the shared
 * bank — the team layer, where a fact explicitly marked for everyone lives —
 * and nothing else: two bots must not read each other's memories by accident.
 *
 * The id is hashed rather than used verbatim so a bot named in a language with
 * separators cannot mint a bank id that collides with a folder-derived one.
 */
export function ownerBankScope(
	owner: string,
	configuredShared?: string,
): {
	baseBank: string;
	bank: string;
	globalBank: string;
	retainBank: string;
	recallBanks: string[];
} {
	const globalBank = sharedBank(configuredShared);
	// The `owner-` prefix keeps this namespace apart from the folder-derived
	// `project-…` banks, so an identity can never collide with a directory.
	const bank = sanitizeBankName(`owner-${owner}`) ?? globalBank;
	return {
		baseBank: globalBank,
		bank,
		globalBank,
		retainBank: bank,
		recallBanks: bank === globalBank ? [bank] : [bank, globalBank],
	};
}

/**
 * Derive the per-project bank id from `cwd` alone.
 *
 * Earlier versions resolved the enclosing git root before hashing, which
 * made the bank id unstable: removing or adding a `.git` anywhere above the
 * cwd repointed the same conversation directory to a different bank and
 * fragmented memories (#2412). The git lookup is gone here; the rescue path
 * for already-fragmented installs lives in {@link extendRecallWithLegacyBanks}.
 */
function projectBank(configured: string | undefined, cwd: string): string {
	const projectRoot = path.resolve(cwd || ".");
	const project = projectBankSegment(projectRoot);
	const base = sanitizeBankName(configured);
	return limitBankName(base ? `${base}-${project}` : project);
}

export function projectBankSegment(projectRoot: string): string {
	const project = sanitizeBankName(path.basename(projectRoot)) ?? "default";
	return limitBankName(`${project}-${Bun.hash(projectRoot).toString(36)}`);
}

/**
 * Discover sibling banks under `<dbDir>/banks/` whose `working_memory` rows
 * all carry the active `cwd` in `metadata_json.$.cwd`, and add those safe
 * single-cwd banks to the recall set. This rescues memories stranded by a
 * previous, less-stable bank derivation (#2412) without recalling mixed-cwd
 * legacy banks wholesale under per-project isolation.
 *
 * Robust by design: a missing banks directory, unreadable bank dir, or
 * corrupt SQLite file is silently skipped. Scanning is capped at
 * {@link LEGACY_BANK_SCAN_LIMIT} to bound startup cost.
 */
export function extendRecallWithLegacyBanks(
	resolved: readonly string[],
	dbPath: string,
	cwd: string,
): readonly string[] {
	const banksDir = path.join(path.dirname(dbPath), "banks");
	const cwdAbs = path.resolve(cwd || ".");
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(banksDir, { withFileTypes: true });
	} catch {
		return resolved;
	}
	const have = new Set(resolved);
	const extras: string[] = [];
	let scanned = 0;
	for (const entry of entries) {
		if (!entry.isDirectory() || have.has(entry.name)) continue;
		if (scanned >= LEGACY_BANK_SCAN_LIMIT) break;
		scanned++;
		const candidate = path.join(banksDir, entry.name, "mnemopi.db");
		if (bankOnlyHasCwd(candidate, cwdAbs)) extras.push(entry.name);
	}
	return extras.length === 0 ? resolved : [...resolved, ...extras];
}

function bankOnlyHasCwd(dbPath: string, cwd: string): boolean {
	let db: Database | undefined;
	try {
		db = new Database(dbPath, { readonly: true });
		const row = db
			.prepare<{ matching: number; unsafe: number }, [string, string]>(
				`
				SELECT
					SUM(CASE WHEN json_extract(metadata_json, '$.cwd') = ? THEN 1 ELSE 0 END) AS matching,
					SUM(CASE WHEN json_extract(metadata_json, '$.cwd') IS NULL OR json_extract(metadata_json, '$.cwd') <> ? THEN 1 ELSE 0 END) AS unsafe
				FROM working_memory
			`,
			)
			.get(cwd, cwd);
		return (row?.matching ?? 0) > 0 && (row?.unsafe ?? 0) === 0;
	} catch (error) {
		logger.debug("Mnemopi: legacy bank probe failed", { dbPath, error: String(error) });
		return false;
	} finally {
		try {
			db?.close();
		} catch {
			// nothing to do — read-only handle.
		}
	}
}

function sanitizeBankName(value: string | undefined): string | undefined {
	const raw = value?.trim();
	if (!raw) return undefined;
	const sanitized = raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
	return sanitized ? limitBankName(sanitized) : undefined;
}

function limitBankName(name: string): string {
	if (name.length <= 64) return name;
	const hash = Bun.hash(name).toString(36);
	const prefixLength = Math.max(1, 63 - hash.length);
	const prefix = name.slice(0, prefixLength).replace(/-+$/g, "") || "bank";
	return `${prefix}-${hash}`;
}

export function truncateApproxTokens(text: string, tokenLimit: number): string {
	const maxChars = Math.max(0, tokenLimit * 4);
	if (text.length <= maxChars) return text;
	return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}
