/**
 * Mail account store: addresses and server fields in a plain JSON file
 * under `<agentDir>/mail/accounts.json`; passwords live in the connector
 * vault (`mail:<accountId>` entries) so one passphrase covers them with
 * every other connector credential and they never enter a plaintext file.
 *
 * Invariants mirroring the reference products:
 * - at most one `bot` account (the team's shared address), and once opened
 *   it can be neither renamed (address immutable) nor deleted;
 * - `user` accounts are ordinary: many allowed, deletable.
 *
 * Recipient memory (who may be mailed without afresh confirmation card)
 * lives beside the accounts, keyed by account + actor (bot id or "user").
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { deleteConnectorSecrets, mergeConnectorSecrets, readConnectorSecrets } from "../connectors/secrets";
import { writeFileAtomically } from "../utils/atomic-file";
import type {
	MailAccountRecord,
	MailAccountView,
	MailOAuthProvider,
	MailServerFields,
	ResolvedMailAccount,
} from "./types";

interface MailStoreFile {
	version: 1;
	accounts: MailAccountRecord[];
	sendingProblems?: Record<string, string>;
	recipients?: Record<string, string[]>;
}

const EMPTY: MailStoreFile = { version: 1, accounts: [] };
const storeLocks = new Map<string, Promise<unknown>>();

async function withMailStoreLock<T>(agentDir: string, action: () => Promise<T>): Promise<T> {
	const filePath = storePath(agentDir);
	const previous = storeLocks.get(filePath) ?? Promise.resolve();
	const run = previous.then(action, action);
	storeLocks.set(
		filePath,
		run.then(
			() => undefined,
			() => undefined,
		),
	);
	try {
		return await run;
	} finally {
		if (storeLocks.get(filePath) === run) storeLocks.delete(filePath);
	}
}

export function mailDir(agentDir: string = getAgentDir()): string {
	return join(agentDir, "mail");
}

function storePath(agentDir: string): string {
	return join(mailDir(agentDir), "accounts.json");
}

function readStore(agentDir: string): MailStoreFile {
	const path = storePath(agentDir);
	if (!existsSync(path)) return structuredClone(EMPTY);
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<MailStoreFile>;
		if (!Array.isArray(parsed.accounts)) return structuredClone(EMPTY);
		return {
			version: 1,
			accounts: parsed.accounts as MailAccountRecord[],
			sendingProblems: parsed.sendingProblems ?? {},
			recipients: parsed.recipients ?? {},
		};
	} catch {
		return structuredClone(EMPTY);
	}
}

async function writeStore(agentDir: string, store: MailStoreFile): Promise<void> {
	const path = storePath(agentDir);
	mkdirSync(dirname(path), { recursive: true });
	await writeFileAtomically(path, `${JSON.stringify(store, null, 2)}\n`);
}

export function listMailAccounts(agentDir: string = getAgentDir()): MailAccountView[] {
	const store = readStore(agentDir);
	return store.accounts.map(account => ({
		...account,
		...(store.sendingProblems?.[account.id] ? { sendingProblem: store.sendingProblems[account.id] } : {}),
	}));
}

export function getMailAccount(id: string, agentDir: string = getAgentDir()): MailAccountRecord | undefined {
	return readStore(agentDir).accounts.find(account => account.id === id);
}

export function findMailAccountByKind(
	kind: "user" | "bot",
	agentDir: string = getAgentDir(),
): MailAccountRecord | undefined {
	return readStore(agentDir).accounts.find(account => account.kind === kind);
}

export async function resolveMailAccount(
	record: MailAccountRecord,
	agentDir: string = getAgentDir(),
): Promise<ResolvedMailAccount> {
	const secrets = await readConnectorSecrets(`mail:${record.id}`, agentDir);
	if (record.authMethod === "oauth" && record.oauth) {
		return {
			record,
			auth: {
				kind: "oauth",
				provider: record.oauth.provider,
				clientId: record.oauth.clientId,
				accessToken: secrets?.accessToken ?? "",
				refreshToken: secrets?.refreshToken ?? "",
				accessExpiresAt: Number(secrets?.accessExpiresAt ?? 0),
			},
		};
	}
	return {
		record,
		auth: {
			kind: "password",
			password: secrets?.password ?? "",
			smtpPassword: secrets?.smtpPassword ?? secrets?.password ?? "",
		},
	};
}

/** Persist OAuth tokens (refresh rotation replaces both halves atomically). */
export async function saveOAuthTokens(
	accountId: string,
	tokens: { accessToken: string; refreshToken: string; expiresAt: number },
	agentDir: string = getAgentDir(),
): Promise<void> {
	await mergeConnectorSecrets(
		`mail:${accountId}`,
		{
			accessToken: tokens.accessToken,
			...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
			accessExpiresAt: String(tokens.expiresAt),
		},
		agentDir,
	);
}

export interface ConnectMailAccountInput {
	kind: "user" | "bot";
	address: string;
	password: string;
	smtpPassword?: string;
	imap: MailServerFields;
	smtp: MailServerFields;
	authMethod?: "password" | "oauth";
	oauth?: { provider: MailOAuthProvider; clientId: string };
	/** OAuth tokens to vault on connect (access token may be short-lived). */
	oauthTokens?: { accessToken: string; refreshToken: string; expiresAt: number };
}

export async function addMailAccount(
	input: ConnectMailAccountInput,
	agentDir: string = getAgentDir(),
): Promise<MailAccountRecord> {
	return withMailStoreLock(agentDir, () => addMailAccountUnlocked(input, agentDir));
}

async function addMailAccountUnlocked(input: ConnectMailAccountInput, agentDir: string): Promise<MailAccountRecord> {
	const store = readStore(agentDir);
	if (input.kind === "bot" && store.accounts.some(account => account.kind === "bot")) {
		throw new Error("the bot address is already open; a team has exactly one shared bot address");
	}
	const record: MailAccountRecord = {
		id: `mail-${randomBytes(4).toString("hex")}`,
		kind: input.kind,
		address: input.address,
		imap: input.imap,
		smtp: input.smtp,
		...(input.authMethod === "oauth" && input.oauth ? { authMethod: "oauth" as const, oauth: input.oauth } : {}),
		createdAt: Date.now(),
		updatedAt: Date.now(),
	};
	store.accounts.push(record);
	if (input.oauthTokens) {
		await mergeConnectorSecrets(
			`mail:${record.id}`,
			{
				accessToken: input.oauthTokens.accessToken,
				refreshToken: input.oauthTokens.refreshToken,
				accessExpiresAt: String(input.oauthTokens.expiresAt),
			},
			agentDir,
		);
	} else {
		await mergeConnectorSecrets(
			`mail:${record.id}`,
			{
				password: input.password,
				...(input.smtpPassword ? { smtpPassword: input.smtpPassword } : {}),
			},
			agentDir,
		);
	}
	await writeStore(agentDir, store);
	return record;
}

/**
 * Update server fields (and the password when one is supplied). The bot
 * account's address is immutable — the refusal is the product rule, not a
 * missing feature: an opened bot address is never renamed.
 */
export async function updateMailAccount(
	id: string,
	patch: {
		address?: string;
		password?: string;
		smtpPassword?: string;
		imap?: MailServerFields;
		smtp?: MailServerFields;
	},
	agentDir: string = getAgentDir(),
): Promise<MailAccountRecord> {
	return withMailStoreLock(agentDir, () => updateMailAccountUnlocked(id, patch, agentDir));
}

async function updateMailAccountUnlocked(
	id: string,
	patch: {
		address?: string;
		password?: string;
		smtpPassword?: string;
		imap?: MailServerFields;
		smtp?: MailServerFields;
	},
	agentDir: string,
): Promise<MailAccountRecord> {
	const store = readStore(agentDir);
	const account = store.accounts.find(candidate => candidate.id === id);
	if (!account) throw new Error(`no mail account "${id}"`);
	if (patch.address !== undefined && patch.address !== account.address) {
		if (account.kind === "bot") throw new Error("the bot address cannot be renamed once opened");
		account.address = patch.address;
	}
	if (patch.imap) account.imap = patch.imap;
	if (patch.smtp) account.smtp = patch.smtp;
	account.updatedAt = Date.now();
	const secretPatch: Record<string, string> = {};
	if (patch.password) secretPatch.password = patch.password;
	if (patch.smtpPassword) secretPatch.smtpPassword = patch.smtpPassword;
	if (Object.keys(secretPatch).length > 0) await mergeConnectorSecrets(`mail:${id}`, secretPatch, agentDir);
	await writeStore(agentDir, store);
	return account;
}

export async function removeMailAccount(id: string, agentDir: string = getAgentDir()): Promise<void> {
	return withMailStoreLock(agentDir, () => removeMailAccountUnlocked(id, agentDir));
}

async function removeMailAccountUnlocked(id: string, agentDir: string): Promise<void> {
	const store = readStore(agentDir);
	const account = store.accounts.find(candidate => candidate.id === id);
	if (!account) return;
	if (account.kind === "bot") throw new Error("the bot address cannot be deleted once opened");
	store.accounts = store.accounts.filter(candidate => candidate.id !== id);
	if (store.sendingProblems) delete store.sendingProblems[id];
	if (store.recipients) {
		for (const key of Object.keys(store.recipients)) {
			if (key.startsWith(`${id}:`)) delete store.recipients[key];
		}
	}
	await deleteConnectorSecrets(`mail:${id}`, agentDir);
	await writeStore(agentDir, store);
}

export async function recordSendingProblem(
	accountId: string,
	problem: string | undefined,
	agentDir: string = getAgentDir(),
): Promise<void> {
	return withMailStoreLock(agentDir, async () => {
		const store = readStore(agentDir);
		store.sendingProblems = store.sendingProblems ?? {};
		if (problem) store.sendingProblems[accountId] = problem;
		else delete store.sendingProblems[accountId];
		await writeStore(agentDir, store);
	});
}

function recipientKey(accountId: string, actorKey: string): string {
	return `${accountId}:${actorKey}`;
}

/** Addresses this actor has already confirmed sending to on this account. */
export function rememberedRecipients(accountId: string, actorKey: string, agentDir: string = getAgentDir()): string[] {
	return readStore(agentDir).recipients?.[recipientKey(accountId, actorKey)] ?? [];
}

export async function rememberRecipients(
	accountId: string,
	actorKey: string,
	addresses: readonly string[],
	agentDir: string = getAgentDir(),
): Promise<void> {
	if (addresses.length === 0) return;
	await withMailStoreLock(agentDir, async () => {
		const store = readStore(agentDir);
		store.recipients = store.recipients ?? {};
		const key = recipientKey(accountId, actorKey);
		const merged = new Set([...(store.recipients[key] ?? []), ...addresses.map(address => address.toLowerCase())]);
		store.recipients[key] = [...merged].sort();
		await writeStore(agentDir, store);
	});
}
