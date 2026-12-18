/**
 * Agent secret runtime bridge.
 *
 * Three seams live here, all keyed by the resolved agent dir:
 * - session start: stored secrets become plain obfuscator entries, so provider
 *   requests never carry them even before `request_secret` is called;
 * - save: a newly stored value is registered into every live session's
 *   obfuscator immediately (`SecretObfuscator.addSecret`);
 * - bash: the child environment receives `MUSEPI_SECRET_<NAME>`, the process
 *   environment never does, and tool output is scrubbed to `[secret:NAME]`.
 *
 * P0 scope is `"all"` for every entry; a future workspace/bot union filters
 * here rather than in callers.
 */

import * as path from "node:path";
import { logger } from "@musepi/pi-utils";
import {
	agentSecretEnvName,
	getAgentSecretStore,
	type SecretEntryView,
	type SecretScope,
	secretBotIncludes,
	secretScopeIncludes,
} from "./agent-store";
import { getSecretDirectory, type SecretDirectory } from "./directory";
import { registerExactSecret } from "./exact-guard";
import { secretForms } from "./forms";
import type { SecretEntry, SecretObfuscator } from "./obfuscator";
import { ProviderError } from "./providers/types";
import { createSecretProxyGrant } from "./proxy";
import { type SecretProxyApprovalRequest, type SecretProxyApprovalResult, SecretProxyError } from "./proxy/types";

/** A live obfuscator per session, weakly held so a disposed session is collectable. */
const obfuscators = new Map<string, Set<WeakRef<SecretObfuscator>>>();

/** Names already touched in this process (one metadata write per name). */
const touched = new Map<string, Set<string>>();

function agentKey(agentDir: string): string {
	return path.resolve(agentDir);
}

/** Stored agent secrets as constructor entries for a session obfuscator. */
export async function loadAgentSecretEntries(agentDir: string): Promise<SecretEntry[]> {
	try {
		const values = await getAgentSecretStore(agentDir).redactionValues();
		for (const { value } of values) registerExactSecret(value);
		return values.flatMap(({ name, value }) =>
			secretForms(value).map(form => ({
				type: "plain" as const,
				content: form,
				mode: "obfuscate" as const,
				friendlyName: name,
			})),
		);
	} catch (error) {
		// A failed load is a degraded security control, not a normal empty store.
		// Startup must continue, but the failure has to be observable.
		logger.warn("Agent secrets could not be loaded into the session obfuscator", {
			agentDir: agentKey(agentDir),
			error: error instanceof Error ? error.message : String(error),
		});
		return [];
	}
}

/** Keep the session obfuscator reachable for mid-session saves. */
export function registerAgentSecretObfuscator(agentDir: string, obfuscator: SecretObfuscator): void {
	const key = agentKey(agentDir);
	let set = obfuscators.get(key);
	if (!set) {
		set = new Set();
		obfuscators.set(key, set);
	}
	set.add(new WeakRef(obfuscator));
}

function liveObfuscators(agentDir: string): SecretObfuscator[] {
	const set = obfuscators.get(agentKey(agentDir));
	if (!set) return [];
	const live: SecretObfuscator[] = [];
	for (const ref of set) {
		const obfuscator = ref.deref();
		if (obfuscator) live.push(obfuscator);
		else set.delete(ref);
	}
	if (set.size === 0) obfuscators.delete(agentKey(agentDir));
	return live;
}

/** Register a just-saved value into every live session for this agent dir. */
export function notifyAgentSecretSaved(agentDir: string, name: string, value: string): void {
	registerExactSecret(value);
	for (const obfuscator of liveObfuscators(agentDir)) {
		for (const form of secretForms(value)) obfuscator.addSecret(form, name);
	}
}

/**
 * One-time code saved for a browser fill: register its byte forms into every
 * live session's obfuscator and the exact-value guard from the moment it is
 * stored, so a leaked echo in a tool result, transcript or memory sink is
 * redacted. Spent codes stay registered for the process/session lifetime.
 */
export function notifyOneTimeCodeSaved(value: string): void {
	if (!value) return;
	registerExactSecret(value);
	const forms = secretForms(value);
	for (const set of obfuscators.values()) {
		for (const ref of [...set]) {
			const obfuscator = ref.deref();
			if (obfuscator) for (const form of forms) obfuscator.addSecret(form, "ONE_TIME_CODE");
		}
	}
}

/** Child-process environment for a bash call: `MUSEPI_SECRET_<NAME>` → value. */
export interface AgentSecretSnapshot {
	/** Only values that reached the child environment. */
	env: Record<string, string>;
	/** Proxy routing env (HTTPS_PROXY/CA/curlrc) for this grant, if a proxy entry was included. */
	proxyEnv?: Record<string, string>;
	/** Release the proxy grant (called once the command/async job ends). */
	dispose?: () => void;
	/** Synchronous scrubber for this call's output paths. */
	redact(text: string): string;
}

/** Matches the reversible plain-secret floor: below it a value is only matched
 *  where it stands alone, so a short PIN never redacts part of a word. */
const WHOLE_VALUE_SECRET_LEN = 8;

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One-pass output scrubber. A `[secret:NAME]` label already in the text is kept
 * verbatim, so a short value that spells part of a name cannot nest markers on a
 * second pass, and values shorter than the reversible floor match only when no
 * letter or digit sits on either side.
 */
function buildSecretRedactor(entries: ReadonlyArray<{ name: string; value: string }>): (text: string) => string {
	const pairs = entries
		.filter(({ value }) => value.length > 0)
		.flatMap(({ name, value }) => {
			const marker = `[secret:${name}]`;
			const short = value.length < WHOLE_VALUE_SECRET_LEN;
			return secretForms(value).map(form => ({ value: form, marker, short }));
		})
		.sort((a, b) => b.value.length - a.value.length);
	if (pairs.length === 0) return text => text;
	const byValue = new Map<string, string>();
	for (const pair of pairs) if (!byValue.has(pair.value)) byValue.set(pair.value, pair.marker);
	const alternatives = pairs.map(pair => {
		const escaped = escapeRegExp(pair.value);
		return pair.short ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])` : escaped;
	});
	const pattern = new RegExp(`(\\[secret:[A-Z][A-Z0-9_]{0,63}\\])|${alternatives.join("|")}`, "gu");
	return text =>
		text.length === 0
			? text
			: text.replace(pattern, (match: string, label: string | undefined) => label ?? byValue.get(match) ?? match);
}

/** Redact every stored non-login value from text returned to the model. */
export async function redactAgentSecretText(agentDir: string, text: string): Promise<string> {
	const values = await getAgentSecretStore(agentDir).redactionValues();
	const redact = buildSecretRedactor(values);
	return redact(text);
}

/**
 * Read the stored values once per bash call: the env map plus a synchronous
 * redactor. The synchronous part matters because output streaming callbacks
 * cannot await a store read on every chunk.
 */
export async function agentSecretSnapshot(
	agentDir: string,
	cwd: string,
	options: {
		command?: string;
		referencedOnly?: boolean;
		botId?: string;
		botName?: string;
		sessionId?: string;
		toolCallId?: string;
		secretDirectory?: SecretDirectory;
		requestProxyApproval?: (request: SecretProxyApprovalRequest) => Promise<SecretProxyApprovalResult>;
		proxyApprovalTimeoutMs?: number;
		proxyDenyMode?: "forward" | "reject";
		proxyAuditRetentionDays?: number;
	} = {},
): Promise<AgentSecretSnapshot> {
	const store = getAgentSecretStore(agentDir);
	// Redaction covers every readable value (including file/http) regardless of
	// this session's scope or bot grant; only `env` entries reach the child.
	const values = await store.redactionValues();
	const key = agentKey(agentDir);
	let touchedNames = touched.get(key);
	if (!touchedNames) {
		touchedNames = new Set();
		touched.set(key, touchedNames);
	}
	const env: Record<string, string> = {};
	// Two filters decide what this session may use: the workspace scope and the
	// per-bot grant. `file` and `http` entries are never exported to the child:
	// their consumers read the private path or make the local request. The
	// redactor still covers every readable value, so output can never echo a
	// credential this session was not granted.
	const sorted = values.sort((a, b) => b.value.length - a.value.length);
	const allowed = sorted.filter(
		({ scope, bots }) => scopeMatches(scope, cwd) && secretBotIncludes(bots, options.botId),
	);
	const referenced = new Set<string>();
	if (options.command !== undefined) {
		for (const match of options.command.matchAll(/MUSEPI_SECRET_([A-Z][A-Z0-9_]{0,63})/gu)) {
			referenced.add(match[1]!);
		}
	}
	for (const { name, value, delivery } of allowed) {
		if (delivery !== "env") continue;
		// Narrowed injection: a name the command does not mention never enters the
		// child environment. The redactor below still covers every stored value.
		if (options.referencedOnly === true && !referenced.has(name)) continue;
		env[agentSecretEnvName(name)] = value;
		// lastUsedAt is best-effort: a metadata failure must not break the command.
		void store.touch(name, touchedNames).catch(() => {});
	}

	// Provider entries are never preloaded: only a name the command actually
	// references is read from the provider at use time, even when
	// `bashInjection: "all"` asks for all local env entries. One read per name
	// per call; a failure propagates (the bash tool turns it into a ToolError)
	// instead of silently running with a missing credential.
	const providerValues: Array<{ name: string; value: string }> = [];
	if (referenced.size > 0) {
		const directory = options.secretDirectory ?? getSecretDirectory(agentDir);
		await directory.ensureProviders();
		for (const entry of await directory.providerEntries()) {
			if (entry.kind !== "secret" || !referenced.has(entry.name)) continue;
			if (!secretBotIncludes(entry.bots, options.botId)) continue;
			const problem = directory.providerEntryProblem(entry);
			if (problem) throw new ProviderError("unavailable", problem, entry.provider);
			const value = await directory.readProviderValue(entry.name, {
				...(options.botId ? { botId: options.botId } : {}),
			});
			env[agentSecretEnvName(entry.name)] = value;
			providerValues.push({ name: entry.name, value });
			// Register the transient provider value for output/stream scrubbing
			// without writing it to the vault or any file.
			notifyAgentSecretSaved(agentDir, entry.name, value);
		}
	}

	// `proxy` entries never reach the child as real values: each included entry
	// gets a random per-grant fake plus the grant's HTTPS_PROXY/CA env. Starting
	// the server/grant is fail-closed — a typed SecretProxyError becomes a
	// ToolError in bash instead of degrading to env or a raw value.
	const proxyNames = allowed
		.filter(
			({ name, delivery }) => delivery === "proxy" && !(options.referencedOnly === true && !referenced.has(name)),
		)
		.map(({ name }) => name);
	let proxyGrant: Awaited<ReturnType<typeof createSecretProxyGrant>> | undefined;
	const fakeValues: Array<{ name: string; value: string }> = [];
	let proxyCleanup: (() => void) | undefined;
	if (proxyNames.length > 0) {
		try {
			proxyGrant = await createSecretProxyGrant(agentDir, {
				cwd,
				sessionId: options.sessionId ?? "unknown",
				...(options.botId ? { botId: options.botId } : {}),
				...(options.botName ? { botName: options.botName } : {}),
				...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
				entryNames: proxyNames,
				...(options.requestProxyApproval ? { requestApproval: options.requestProxyApproval } : {}),
				...(options.proxyApprovalTimeoutMs !== undefined
					? { approvalTimeoutMs: options.proxyApprovalTimeoutMs }
					: {}),
				...(options.proxyDenyMode ? { denyMode: options.proxyDenyMode } : {}),
				...(options.proxyAuditRetentionDays !== undefined
					? { auditRetentionDays: options.proxyAuditRetentionDays }
					: {}),
			});
		} catch (error) {
			if (error instanceof SecretProxyError) throw error;
			throw new SecretProxyError(
				"unavailable",
				`The local credential proxy could not prepare this command: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		proxyCleanup = proxyGrant.dispose;
		for (const name of proxyNames) {
			const fake = proxyGrant.env[agentSecretEnvName(name)];
			if (fake === undefined) continue;
			env[agentSecretEnvName(name)] = fake;
			fakeValues.push({ name, value: fake });
		}
		// The grant token is a capability too: scrub it from outputs if a command
		// echoes HTTPS_PROXY. It is never persisted or audited.
		try {
			const token = new URL(proxyGrant.proxyEnv.HTTPS_PROXY ?? "").username;
			if (token) fakeValues.push({ name: "PROXY_GRANT", value: token });
		} catch {
			// malformed URL impossible here; fake values remain covered
		}
	}
	return {
		env,
		...(proxyGrant
			? {
					proxyEnv: proxyGrant.proxyEnv,
					dispose: () => {
						proxyCleanup?.();
						proxyCleanup = undefined;
					},
				}
			: {}),
		redact: buildSecretRedactor([...sorted, ...providerValues, ...fakeValues]),
	};
}

/**
 * Names that are available right now (decryptable), for `list_secrets`.
 * `usable` also requires the workspace scope and the bot grant to cover this
 * session; the entry itself is still listed so the agent knows it exists.
 */
export async function listAvailableAgentSecrets(
	agentDir: string,
	cwd?: string,
	botId?: string,
): Promise<Array<{ entry: SecretEntryView; available: boolean; usable: boolean }>> {
	const store = getAgentSecretStore(agentDir);
	const entries = await store.list();
	const out: Array<{ entry: SecretEntryView; available: boolean; usable: boolean }> = [];
	for (const entry of entries) {
		const available = await store.available(entry.name);
		const usable =
			available &&
			(cwd === undefined || secretScopeIncludes(entry.scope, cwd)) &&
			secretBotIncludes(entry.bots, botId);
		out.push({ entry, available, usable });
	}
	return out;
}

/** Scope filter: every entry is injected in a session whose workspace it covers. */
export function scopeMatches(scope: SecretScope, cwd: string): boolean {
	return secretScopeIncludes(scope, cwd);
}
