import * as path from "node:path";
import type {
	SecretAnswerParams,
	SecretAnswerResult,
	SecretDeleteParams,
	SecretDeleteResult,
	SecretEntryView,
	SecretListResult,
	SecretLoginFieldInput,
	SecretLoginInput,
	SecretMcpGrantsResult,
	SecretPassphraseParams,
	SecretProviderConnectParams,
	SecretProviderConnectResult,
	SecretProviderDisconnectParams,
	SecretProviderDisconnectResult,
	SecretProviderRefreshParams,
	SecretProviderRefreshResult,
	SecretProviderSetBotsParams,
	SecretProviderSetBotsResult,
	SecretProvidersResult,
	SecretProxyApprovalAnswerParams,
	SecretProxyApprovalAnswerResult,
	SecretProxyUsesParams,
	SecretProxyUsesResult,
	SecretRephraseParams,
	SecretScope,
	SecretScopeChoice,
	SecretSetMcpGrantParams,
	SecretSetParams,
	SecretSetResult,
	SecretStatus,
	SecretUpdateParams,
	SecretUpdateResult,
} from "@musepi/pi-wire";
import {
	connectorKeyState,
	decryptConnectorKey,
	encryptConnectorKey,
	rephraseConnectorKey,
	unlockConnectorKey,
} from "../../connectors/secrets";
import { notifyAgentSecretSaved } from "../../secrets/agent-runtime";
import {
	getAgentSecretStore,
	normalizeSecretScope,
	validateSecretBots,
	validateSecretName,
	validateSecretValue,
} from "../../secrets/agent-store";
import { disposeSecretDirectory, getSecretDirectory, type SecretDirectory } from "../../secrets/directory";
import { listMcpGrants, setMcpGrant, validateMcpServerName } from "../../secrets/mcp-grants";
import { isProviderKind } from "../../secrets/providers/store";
import type { ProviderCredentials, ProviderKind } from "../../secrets/providers/types";
import { readSecretProxyUses } from "../../secrets/proxy";
import type { ApprovalBridge, PendingSecret } from "../approval-bridge";
import type { DaemonService } from "./types";

/**
 * SecretService — agent 密钥的设置页/卡片面（L2 宿主服务）。
 *
 * 能力缝声明：
 * - 输入：RPC `secret.status` / `secret.list` / `secret.set` / `secret.delete`
 *   （设置页的半静默管理路径），`secret.unlock` / `encrypt` / `decrypt` /
 *   `rephrase`（主密钥的口令保护），`secret.mcpGrants` / `setMcpGrant`（哪些
 *   MCP server 可以读保险库值），以及 `secret.answer`（应答
 *   `request_secret` 推送的待决卡片）。
 * - 输出：`AgentSecretStore` 的加密落盘（值 AES-256-GCM，元数据 0600
 *   sidecar），`notifyAgentSecretSaved` 把新值动态注册进所有活跃会话的
 *   SecretObfuscator，`ApprovalBridge.resolveSecret` 落定工具侧 promise。
 * - 生命周期：无自有状态。pending 表随 LiveSession 存活；本服务只按
 *   requestId（可选 sessionId 加速）寻址。
 *
 * 硬约束：任何返回值、异常文本与日志都不携带 value；`save` 在落定
 * promise 之前完成落盘，工具只看到 action，永远看不到值。
 */

export interface SecretLiveSession {
	approvals: ApprovalBridge;
}

export interface SecretServiceHostAccess {
	/** Resolved agent dir shared with the session runtime (master key lives here). */
	agentDir(): string;
	get(sessionId: string): SecretLiveSession | undefined;
	allSessions(): Iterable<SecretLiveSession>;
	/**
	 * Configured MCP servers, so a grant can only be pinned to an endpoint that
	 * actually exists. Absent (tests, headless hosts) skips that check.
	 */
	mcpServers?(): Promise<Array<{ name: string; target: string }>>;
	/**
	 * Directory used for provider routes/tests; defaults to the process-wide
	 * directory keyed by agent dir (which shares its ProviderManager with tools).
	 */
	secretDirectory?(agentDir: string): SecretDirectory;
}

/**
 * A login card answer must cover every extra field the request card collected.
 * Missing or empty values are refused instead of silently dropping the field;
 * a matched field without an explicit `hidden` inherits the request's choice.
 */
function resolvePendingLoginExtraFields(
	pendingFields: PendingSecret["extraFields"],
	answerFields: SecretLoginInput["extraFields"],
): SecretLoginInput["extraFields"] {
	if (!pendingFields || pendingFields.length === 0) return answerFields;
	const rows = Array.isArray(answerFields) ? answerFields : [];
	const keyOf = (label: unknown): string =>
		typeof label === "string" ? label.trim().replace(/\s+/g, " ").toLowerCase() : "";
	const byKey = new Map<string, SecretLoginFieldInput>();
	for (const row of rows) {
		if (typeof row !== "object" || row === null) continue;
		const key = keyOf(row.label);
		if (key !== "" && !byKey.has(key)) byKey.set(key, row);
	}
	const missing: string[] = [];
	const pendingByKey = new Map<string, { label: string; hidden?: boolean }>();
	for (const field of pendingFields) {
		const key = keyOf(field.label);
		pendingByKey.set(key, field);
		const row = byKey.get(key);
		if (!row || typeof row.value !== "string" || row.value.trim() === "") missing.push(field.label);
	}
	if (missing.length > 0) throw new Error(`The login needs values for: ${missing.join(", ")}`);
	return rows.map(row => {
		if (typeof row !== "object" || row === null) return row;
		const expected = pendingByKey.get(keyOf(row.label));
		if (!expected || typeof row.hidden === "boolean") return row;
		return { ...row, hidden: expected.hidden ?? true };
	});
}

export class SecretService implements DaemonService {
	readonly key = "secrets";
	readonly routes = {
		"secret.status": "status",
		"secret.list": "list",
		"secret.set": "set",
		"secret.update": "update",
		"secret.delete": "delete",
		"secret.answer": "answer",
		"secret.proxyApprovalAnswer": "proxyApprovalAnswer",
		"secret.proxyUses": "proxyUses",
		"secret.unlock": "unlock",
		"secret.encrypt": "encrypt",
		"secret.decrypt": "decrypt",
		"secret.rephrase": "rephrase",
		"secret.mcpGrants": "mcpGrants",
		"secret.setMcpGrant": "setMcpGrant",
		"secret.providers": "providers",
		"secret.provider.connect": "connectProvider",
		"secret.provider.refresh": "refreshProvider",
		"secret.provider.disconnect": "disconnectProvider",
		"secret.provider.setBots": "setProviderBots",
	} as const;

	readonly #deps: SecretServiceHostAccess;
	readonly #directories = new Map<string, SecretDirectory>();
	#started = false;

	constructor(deps: SecretServiceHostAccess) {
		this.#deps = deps;
	}

	#directory(): SecretDirectory {
		const agentDir = this.#deps.agentDir();
		const directory = this.#deps.secretDirectory?.(agentDir) ?? getSecretDirectory(agentDir);
		this.#directories.set(path.resolve(agentDir), directory);
		return directory;
	}

	async #vaultLocked(): Promise<boolean> {
		return (await getAgentSecretStore(this.#deps.agentDir()).status()).locked === true;
	}

	async #assertUnlocked(): Promise<void> {
		if (await this.#vaultLocked()) {
			throw new Error("The vault is locked. Unlock it before connecting or managing external credential providers.");
		}
	}

	/** Restore stored provider connections at daemon mount (non-blocking). */
	start(): void {
		this.#started = true;
		const directory = this.#directory();
		void directory.ensureProviders().catch(() => {});
	}

	/** Dispose the provider managers this service restored on daemon teardown. */
	stop(): void {
		if (!this.#started) return;
		this.#started = false;
		for (const directory of this.#directories.values()) {
			if (this.#deps.secretDirectory) {
				directory.providers.dispose();
			} else {
				disposeSecretDirectory(directory.agentDir);
			}
		}
		this.#directories.clear();
	}

	async status(): Promise<SecretStatus> {
		const [status, connector] = await Promise.all([
			getAgentSecretStore(this.#deps.agentDir()).status(),
			connectorKeyState(this.#deps.agentDir()),
		]);
		return {
			...status,
			connectors: {
				protectedBy: connector.mode === "passphrase" ? "passphrase" : "key-file",
				locked: connector.mode === "passphrase" && connector.locked,
			},
		};
	}

	async list(): Promise<SecretListResult> {
		const entries = await this.#directory().allEntries();
		return { entries, count: entries.length };
	}

	#providerKind(raw: unknown): ProviderKind {
		if (!isProviderKind(raw)) throw new Error("Unknown external credential provider kind.");
		return raw;
	}

	#providerCredentials(params: unknown): ProviderCredentials {
		const raw = (params ?? {}) as {
			kind?: unknown;
			token?: unknown;
			server?: unknown;
			email?: unknown;
			clientId?: unknown;
			clientSecret?: unknown;
			masterPassword?: unknown;
			accessToken?: unknown;
		};
		const kind = this.#providerKind(raw.kind);
		const text = (value: unknown): string => (typeof value === "string" ? value : "");
		if (kind === "onepassword") return { kind, token: text(raw.token) };
		if (kind === "bitwarden") {
			return {
				kind,
				server: text(raw.server),
				...(typeof raw.email === "string" && raw.email.trim() !== "" ? { email: raw.email.trim() } : {}),
				clientId: text(raw.clientId),
				clientSecret: text(raw.clientSecret),
				masterPassword: text(raw.masterPassword),
			};
		}
		return {
			kind,
			...(typeof raw.server === "string" && raw.server.trim() !== "" ? { server: raw.server.trim() } : {}),
			accessToken: text(raw.accessToken),
		};
	}

	async providers(): Promise<SecretProvidersResult> {
		const directory = this.#directory();
		await directory.ensureProviders();
		return { providers: directory.providers.statuses() };
	}

	async connectProvider(params: SecretProviderConnectParams): Promise<SecretProviderConnectResult> {
		await this.#assertUnlocked();
		const credentials = this.#providerCredentials(params);
		const directory = this.#directory();
		const provider = await directory.connectProvider(credentials.kind, credentials);
		return { provider };
	}

	async refreshProvider(params: SecretProviderRefreshParams): Promise<SecretProviderRefreshResult> {
		const p = (params ?? {}) as { kind?: unknown };
		const kind = this.#providerKind(p.kind);
		await this.#assertUnlocked();
		const directory = this.#directory();
		const provider = await directory.refreshProvider(kind);
		return { provider };
	}

	async disconnectProvider(params: SecretProviderDisconnectParams): Promise<SecretProviderDisconnectResult> {
		const p = (params ?? {}) as { kind?: unknown };
		const kind = this.#providerKind(p.kind);
		await this.#assertUnlocked();
		const directory = this.#directory();
		const provider = await directory.disconnectProvider(kind);
		return { provider };
	}

	async setProviderBots(params: SecretProviderSetBotsParams): Promise<SecretProviderSetBotsResult> {
		const p = (params ?? {}) as Partial<SecretProviderSetBotsParams>;
		const name = validateSecretName(p.name);
		const bots = validateSecretBots(p.bots);
		await this.#assertUnlocked();
		const entry = await this.#directory().setProviderBots(name, bots);
		return { entry };
	}

	async set(params: SecretSetParams): Promise<SecretSetResult> {
		const p = (params ?? {}) as Partial<SecretSetParams>;
		const name = validateSecretName(p.name);
		// The settings page has no session context, so it cannot ask for workspace
		// scope; only a card answer resolves one from the asking session.
		if (p.scope === "workspace") {
			throw new Error("Workspace scope can only be chosen from a secret request card.");
		}
		const bots = p.bots !== undefined ? validateSecretBots(p.bots) : undefined;
		const store = getAgentSecretStore(this.#deps.agentDir());
		if (p.kind === "card") {
			if (p.proxy !== undefined) throw new Error("Proxy delivery is only available for plain secret entries.");
			// A card's number and CVC stay in the encrypted envelope; nothing here
			// reaches bash, a file or the provider-boundary registration.
			if (!p.card) throw new Error("A card entry needs card details");
			const entry = await store.setCard(name, p.card, p.purpose, p.scope === "all" ? "all" : undefined, bots);
			return { entry };
		}
		if (p.kind === "contact") {
			if (p.proxy !== undefined) throw new Error("Proxy delivery is only available for plain secret entries.");
			if (!p.contact) throw new Error("A contact entry needs contact fields");
			const entry = await store.setContact(name, p.contact, p.purpose, p.scope === "all" ? "all" : undefined, bots);
			return { entry };
		}
		const value = validateSecretValue(p.value);
		if (p.kind === "login") {
			if (p.http !== undefined) {
				throw new Error('http configuration is only valid for delivery "http"');
			}
			if (p.delivery === "proxy" || p.proxy !== undefined) {
				throw new Error("Proxy delivery is only available for plain secret entries.");
			}
			// A login saved from Settings → Vault: same rules as the request card —
			// the password passes the shared value floor, site/username are trimmed
			// (site lower-cased by the store), and the password never reaches bash
			// env, the redaction list or provider-boundary registration.
			const login: Partial<SecretLoginInput> = p.login ?? {};
			const site = typeof login.site === "string" ? login.site.trim().toLowerCase() : "";
			if (site === "") throw new Error("Login site must not be empty");
			const username = typeof login.username === "string" ? login.username.trim() : "";
			if (username === "") throw new Error("Login username must not be empty");
			const entry = await store.set(name, value, p.purpose, p.scope === "all" ? "all" : undefined, "env", {
				kind: "login",
				...(bots !== undefined ? { bots } : {}),
				login: {
					site,
					...(Array.isArray(login.hosts) ? { hosts: login.hosts } : {}),
					...(login.exactHost !== undefined ? { exactHost: login.exactHost } : {}),
					username,
					...(typeof login.totp === "string" && login.totp.trim() !== "" ? { totp: login.totp.trim() } : {}),
					...(login.alsoOn !== undefined ? { alsoOn: login.alsoOn } : {}),
					...(login.extraFields !== undefined ? { extraFields: login.extraFields } : {}),
				},
			});
			return { entry };
		}
		if (p.proxy !== undefined && p.delivery !== "proxy") {
			throw new Error('proxy configuration is only valid for delivery "proxy"');
		}
		if (p.delivery === "proxy" && p.proxy === undefined) {
			// Replacing an existing proxy entry's value may omit metadata, but a
			// brand-new proxy entry must carry its rules.
			const existing = await store.getEntry(name);
			if (!(existing?.delivery === "proxy" && existing.proxy)) {
				throw new Error("Proxy delivery requires a proxy configuration with scheme and rules");
			}
		}
		if (p.delivery === "proxy") {
			const entry = await store.set(name, value, p.purpose, p.scope === "all" ? "all" : undefined, p.delivery, {
				...(bots !== undefined ? { bots } : {}),
				...(p.proxy !== undefined ? { proxy: p.proxy } : {}),
			});
			notifyAgentSecretSaved(this.#deps.agentDir(), name, value);
			return { entry };
		}
		const entry = await store.set(name, value, p.purpose, p.scope === "all" ? "all" : undefined, p.delivery, {
			...(bots !== undefined ? { bots } : {}),
			...(p.http !== undefined ? { http: p.http } : {}),
		});
		// Immediate provider-boundary coverage for every live session.
		notifyAgentSecretSaved(this.#deps.agentDir(), name, value);
		return { entry };
	}

	/**
	 * Edit authorization or an entry's non-secret metadata without touching its
	 * secret value: widen `scope` to every session, set `bots`, edit a login's
	 * non-secret half, a card's expiry/holder/billing contact, or a contact's
	 * fields. At least one change is required; an unknown entry is an error.
	 */
	async update(params: SecretUpdateParams): Promise<SecretUpdateResult> {
		const p = (params ?? {}) as Partial<SecretUpdateParams>;
		const name = validateSecretName(p.name);
		const hasScope = p.scope !== undefined;
		const hasBots = p.bots !== undefined;
		const hasLogin = p.login !== undefined;
		const hasCard = p.card !== undefined;
		const hasContact = p.contact !== undefined;
		const hasProxy = p.proxy !== undefined;
		if (!hasScope && !hasBots && !hasLogin && !hasCard && !hasContact && !hasProxy) {
			throw new Error("secret.update needs scope, bots, login, card, contact or proxy metadata to change.");
		}
		if (hasScope && p.scope !== "all") {
			throw new Error("Only widening to every session is supported here.");
		}
		const bots = hasBots ? validateSecretBots(p.bots) : undefined;
		const store = getAgentSecretStore(this.#deps.agentDir());
		let entry: SecretEntryView | undefined;
		// Metadata edits are the steps that can fail on validation after the entry
		// exists, so they run first; bots were validated above, and scope widening
		// only fails on a missing entry (which metadata/bots would have caught).
		if (hasLogin) entry = await store.updateLogin(name, p.login!);
		if (hasCard) entry = await store.updateCard(name, p.card!);
		if (hasContact) entry = await store.updateContact(name, p.contact!);
		if (hasProxy) entry = await store.updateProxy(name, p.proxy);
		if (hasBots && bots !== undefined) entry = await store.setBots(name, bots);
		if (hasScope) entry = await store.setScope(name, "all");
		const result = entry ?? (await store.getEntry(name));
		if (!result) throw new Error(`Secret ${name} is not stored`);
		return { entry: result };
	}

	async delete(params: SecretDeleteParams): Promise<SecretDeleteResult> {
		const p = (params ?? {}) as Partial<SecretDeleteParams>;
		const name = validateSecretName(p.name);
		await getAgentSecretStore(this.#deps.agentDir()).delete(name);
		return { ok: true };
	}

	async answer(params: SecretAnswerParams): Promise<SecretAnswerResult> {
		const p = (params ?? {}) as Partial<SecretAnswerParams>;
		const action = p.action;
		if (action !== "save" && action !== "allow" && action !== "cancel") {
			throw new Error("Invalid secret action: must be save, allow or cancel");
		}
		const { live, pending } = this.#findPending(p.requestId, p.sessionId);
		const store = getAgentSecretStore(this.#deps.agentDir());
		if (action === "save") {
			const scope = resolveScopeChoice(p.scope, pending.workspace);
			// Grant rule: an explicit answer wins; otherwise a stored entry keeps
			// its existing bots, and a brand-new entry saved from a bot session is
			// granted to that bot only (a user's own session defaults to "all").
			// Replacing the value of an entry granted only to other bots also adds
			// the asking bot, so the value the user just supplied is usable here.
			const existing = await store.getEntry(pending.name);
			const bots =
				p.bots !== undefined
					? validateSecretBots(p.bots)
					: existing
						? pending.botId && existing.bots !== "all" && !existing.bots.includes(pending.botId)
							? [...existing.bots, pending.botId]
							: undefined
						: pending.botId
							? [pending.botId]
							: "all";
			if (pending.kind !== "fill" && (p.proxy !== undefined || p.delivery === "proxy")) {
				throw new Error("Proxy delivery is only available for plain secret entries.");
			}
			if (pending.kind === "card") {
				if (!p.card) throw new Error("A card answer needs card details");
				await store.setCard(pending.name, p.card, pending.purpose, scope, bots);
			} else if (pending.kind === "contact") {
				if (!p.contact) throw new Error("A contact answer needs contact fields");
				await store.setContact(pending.name, p.contact, pending.purpose, scope, bots);
			} else if (pending.kind === "login") {
				if (p.http !== undefined) {
					throw new Error('http configuration is only valid for delivery "http"');
				}
				const value = validateSecretValue(p.value);
				// A login's password stays in the vault and is only ever typed into a
				// form; it must never reach the obfuscator's bash env or a file.
				// A brand-new login inherits the request's alsoOn; replacing an existing
				// login without alsoOn keeps its stored origins.
				const alsoOn =
					p.login?.alsoOn !== undefined ? p.login.alsoOn : existing?.kind === "login" ? undefined : pending.alsoOn;
				const extraFields = resolvePendingLoginExtraFields(pending.extraFields, p.login?.extraFields);
				await store.set(pending.name, value, pending.purpose, scope, "env", {
					kind: "login",
					...(bots !== undefined ? { bots } : {}),
					login: {
						site: p.login?.site ?? pending.site ?? "",
						...(p.login?.hosts ? { hosts: p.login.hosts } : {}),
						...(p.login?.exactHost !== undefined ? { exactHost: p.login.exactHost } : {}),
						username: p.login?.username ?? "",
						...(p.login?.totp ? { totp: p.login.totp } : {}),
						...(alsoOn !== undefined ? { alsoOn } : {}),
						...(extraFields !== undefined ? { extraFields } : {}),
					},
				});
			} else {
				const resolvedDelivery = p.delivery ?? pending.delivery;
				if (p.http !== undefined && resolvedDelivery !== "http") {
					throw new Error('http configuration is only valid for delivery "http"');
				}
				if (p.proxy !== undefined && resolvedDelivery !== "proxy") {
					throw new Error('proxy configuration is only valid for delivery "proxy"');
				}
				const http = p.http ?? pending.http;
				const proxy = p.proxy ?? pending.proxy;
				const value = validateSecretValue(p.value);
				// `undefined` keeps what the entry already had; a new entry defaults to
				// every session, which is the pre-scope behaviour.
				await store.set(pending.name, value, pending.purpose, scope, resolvedDelivery, {
					...(bots !== undefined ? { bots } : {}),
					...(http ? { http } : {}),
					...(proxy ? { proxy } : {}),
				});
				notifyAgentSecretSaved(this.#deps.agentDir(), pending.name, value);
			}
		} else if (action === "allow") {
			// The user either confirmed the entry the request named, or picked a
			// different saved one from the card. A pick is authorized exactly the
			// same way — the scope is extended to this workspace — and the tool is
			// then told which name to use, so no value is copied between entries.
			const target = typeof p.picked === "string" && p.picked !== "" ? p.picked : pending.name;
			const entry = await store.getEntry(target);
			if (entry) {
				if (!(await store.available(target))) {
					throw new Error(`No stored value for ${target}; the user must save one first.`);
				}
				if (entry.scope !== "all") {
					if (!pending.workspace) throw new Error("This secret request has no workspace to allow.");
					await store.setScope(target, normalizeSecretScope([...entry.scope, pending.workspace]));
				}
				// Granting a restricted entry to the asking bot is part of allowing it.
				if (pending.botId && entry.bots !== "all" && !entry.bots.includes(pending.botId)) {
					await store.setBots(target, [...entry.bots, pending.botId]);
				}
				if (entry.kind === "secret" && entry.delivery === "file") await store.materializeFile(target);
				await store.touch(target);
			} else {
				// External provider entries are read-only: allowing one records the
				// asking bot on that provider item; no local scope/value is copied.
				const directory = this.#directory();
				const providerEntry = await directory.providerEntry(target);
				if (!providerEntry) {
					throw new Error(`No stored value for ${target}; the user must save one first.`);
				}
				const expectedKind = pending.kind === "login" || pending.site !== undefined ? "login" : "secret";
				if (providerEntry.kind !== expectedKind) {
					throw new Error(`The provider entry ${target} does not match this credential request.`);
				}
				const problem = directory.providerEntryProblem(providerEntry);
				if (problem) throw new Error(problem);
				if (pending.botId && providerEntry.bots !== "all" && !providerEntry.bots.includes(pending.botId)) {
					await directory.setProviderBots(target, [...providerEntry.bots, pending.botId]);
				}
			}
		}
		// Resolve only after a save is durable: the tool verifies the entry on
		// wake and would otherwise see a race with the write.
		if (
			!live.approvals.resolveSecret(
				pending.requestId,
				action,
				typeof p.picked === "string" && p.picked !== "" ? p.picked : undefined,
			)
		) {
			throw new Error(`Unknown secret request: ${pending.requestId}`);
		}
		return { ok: true };
	}

	/** Answer a local-proxy out-of-allowlist approval card. */
	async proxyApprovalAnswer(params: SecretProxyApprovalAnswerParams): Promise<SecretProxyApprovalAnswerResult> {
		const p = (params ?? {}) as Partial<SecretProxyApprovalAnswerParams>;
		if (typeof p.requestId !== "string" || p.requestId === "") throw new Error("Missing proxy requestId");
		const decision = p.decision;
		if (decision !== "once" && decision !== "add" && decision !== "deny") {
			throw new Error("Invalid proxy approval decision: must be once, add or deny");
		}
		const { live, pending } = this.#findPendingProxyApproval(p.requestId, p.sessionId);
		if (decision === "add") {
			try {
				await getAgentSecretStore(this.#deps.agentDir()).addProxyRule(pending.entryName, pending.proposedRule);
			} catch (error) {
				// Persisting the rule is part of `add`; a failure must never inject.
				live.approvals.resolveProxyApproval(p.requestId, "deny");
				throw error;
			}
		}
		if (!live.approvals.resolveProxyApproval(p.requestId, decision)) {
			throw new Error(`Unknown proxy approval: ${p.requestId}`);
		}
		return { ok: true };
	}

	/** Read-only proxy usage ledger query (no values, headers, bodies or queries). */
	async proxyUses(params: SecretProxyUsesParams): Promise<SecretProxyUsesResult> {
		const p = (params ?? {}) as Partial<SecretProxyUsesParams>;
		const entry = typeof p.entry === "string" && p.entry.trim() !== "" ? p.entry.trim() : undefined;
		const limit =
			typeof p.limit === "number" && Number.isFinite(p.limit)
				? Math.min(500, Math.max(1, Math.floor(p.limit)))
				: 100;
		return { uses: readSecretProxyUses(this.#deps.agentDir(), { ...(entry ? { entry } : {}), limit }) };
	}

	/** Unlock a passphrase-protected store for this process; nothing is written. */
	async unlock(params: SecretPassphraseParams): Promise<SecretStatus> {
		const p = (params ?? {}) as Partial<SecretPassphraseParams>;
		const passphrase = String(p.passphrase ?? "");
		const store = getAgentSecretStore(this.#deps.agentDir());
		await store.unlock(passphrase);
		// Connector tokens follow the same passphrase; unlocking only the vault
		// would leave them unreadable while the page claimed the store was open.
		await unlockConnectorKey(passphrase, this.#deps.agentDir());
		// A session that started while the store was locked registered no value,
		// so register what just became readable before a tool call can show it.
		for (const entry of await store.values()) {
			notifyAgentSecretSaved(this.#deps.agentDir(), entry.name, entry.value);
		}
		return await this.status();
	}

	/** Wrap the master key under a passphrase and delete the plain key file. */
	async encrypt(params: SecretPassphraseParams): Promise<SecretStatus> {
		const p = (params ?? {}) as Partial<SecretPassphraseParams>;
		const passphrase = String(p.passphrase ?? "");
		await getAgentSecretStore(this.#deps.agentDir()).encrypt(passphrase);
		await encryptConnectorKey(passphrase, this.#deps.agentDir());
		return await this.status();
	}

	/** Prove the passphrase and restore the plain key file. */
	async decrypt(params: SecretPassphraseParams): Promise<SecretStatus> {
		const p = (params ?? {}) as Partial<SecretPassphraseParams>;
		const passphrase = String(p.passphrase ?? "");
		await getAgentSecretStore(this.#deps.agentDir()).decrypt(passphrase);
		await decryptConnectorKey(passphrase, this.#deps.agentDir());
		return await this.status();
	}

	/** Replace the passphrase without ever writing the plain master key. */
	async rephrase(params: SecretRephraseParams): Promise<SecretStatus> {
		const p = (params ?? {}) as Partial<SecretRephraseParams>;
		const current = String(p.current ?? "");
		const next = String(p.next ?? "");
		await getAgentSecretStore(this.#deps.agentDir()).rephrase(current, next);
		await rephraseConnectorKey(current, next, this.#deps.agentDir());
		return await this.status();
	}

	/** Which MCP servers may read vault entries, and for which endpoints. */
	async mcpGrants(): Promise<SecretMcpGrantsResult> {
		return { servers: await listMcpGrants(this.#deps.agentDir()) };
	}

	/**
	 * Replace one server's allowed names. The endpoint must be one the daemon
	 * has configured: a grant for a target nobody can connect to would only
	 * become usable after a config points there, which is exactly the case the
	 * grant is meant to gate.
	 */
	async setMcpGrant(params: SecretSetMcpGrantParams): Promise<SecretMcpGrantsResult> {
		const p = (params ?? {}) as Partial<SecretSetMcpGrantParams>;
		const server = validateMcpServerName(p.server);
		const target = typeof p.target === "string" ? p.target : "";
		const keys = Array.isArray(p.keys) ? p.keys : [];
		const known = await this.#deps.mcpServers?.();
		if (known && !known.some(entry => entry.name === server && entry.target === target)) {
			throw new Error(`${server} is not configured with that endpoint.`);
		}
		await setMcpGrant(this.#deps.agentDir(), server, target, keys);
		return { servers: await listMcpGrants(this.#deps.agentDir()) };
	}

	#findPendingProxyApproval(
		requestId: string | undefined,
		sessionId: string | undefined,
	): { live: SecretLiveSession; pending: import("../approval-bridge").PendingProxyApproval } {
		if (typeof requestId !== "string" || requestId.length === 0) {
			throw new Error("Missing proxy approval requestId");
		}
		if (typeof sessionId === "string" && sessionId.length > 0) {
			const live = this.#deps.get(sessionId);
			if (!live) throw new Error(`Unknown session: ${sessionId}`);
			const pending = live.approvals.pendingProxyApprovals.get(requestId);
			if (!pending) throw new Error(`Unknown proxy approval: ${requestId}`);
			return { live, pending };
		}
		for (const live of this.#deps.allSessions()) {
			const pending = live.approvals.pendingProxyApprovals.get(requestId);
			if (pending) return { live, pending };
		}
		throw new Error(`Unknown proxy approval: ${requestId}`);
	}

	#findPending(
		requestId: string | undefined,
		sessionId: string | undefined,
	): { live: SecretLiveSession; pending: PendingSecret } {
		if (typeof requestId !== "string" || requestId.length === 0) {
			throw new Error("Missing secret requestId");
		}
		if (typeof sessionId === "string" && sessionId.length > 0) {
			const live = this.#deps.get(sessionId);
			if (!live) throw new Error(`Unknown session: ${sessionId}`);
			const pending = live.approvals.pendingSecrets.get(requestId);
			if (!pending) throw new Error(`Unknown secret request: ${requestId}`);
			return { live, pending };
		}
		for (const live of this.#deps.allSessions()) {
			const pending = live.approvals.pendingSecrets.get(requestId);
			if (pending) return { live, pending };
		}
		throw new Error(`Unknown secret request: ${requestId}`);
	}
}

/** Card choice → stored scope. `undefined` keeps what the entry already had. */
function resolveScopeChoice(
	choice: SecretScopeChoice | undefined,
	workspace: string | undefined,
): SecretScope | undefined {
	if (choice === "all") return "all";
	if (choice === "workspace") {
		if (!workspace) throw new Error("This secret request has no workspace to scope to.");
		return [path.resolve(workspace)];
	}
	return undefined;
}
