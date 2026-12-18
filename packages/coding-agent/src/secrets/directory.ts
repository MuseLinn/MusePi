/**
 * Unified agent-credential directory: local encrypted entries merged with the
 * read-only external provider projection. Tools, browser fill and bash read
 * through this module; provider values are resolved only at use time and are
 * never cached or written to the vault.
 */

import * as path from "node:path";
import type { SecretEntryView, SecretProviderSource } from "@musepi/pi-wire";
import { type AgentSecretStore, getAgentSecretStore, secretBotIncludes, secretScopeIncludes } from "./agent-store";
import { ProviderDirectory, type ProviderDirectoryEntry } from "./providers/directory";
import type { ProjectedLoginView } from "./providers/projection";
import { disposeProviderManager, getProviderManager } from "./providers/runtime";
import type { ProviderManager } from "./providers/store";
import {
	PROVIDER_LABELS,
	ProviderError,
	type ProviderKind,
	type ProviderLoginMaterial,
	type ProviderStatus,
} from "./providers/types";

export interface SecretDirectoryListing {
	readonly entry: SecretEntryView;
	readonly available: boolean;
	readonly usable: boolean;
	/** True for a projected read-only external provider entry. */
	readonly provider: boolean;
}

export interface DirectoryLoginFill {
	readonly username: string;
	readonly password: string;
	readonly code?: string;
	readonly extraFields: Array<{ label: string; value: string; hidden: boolean }>;
	readonly site: string;
	readonly alsoOn: string[];
	readonly hosts: string[];
	readonly exactHost: boolean;
}

export interface SecretDirectoryOptions {
	readonly agentDir: string;
	readonly local?: AgentSecretStore;
	readonly providerManager?: ProviderManager;
	readonly providerDirectory?: ProviderDirectory;
}

export interface ProviderValueOptions {
	readonly botId?: string;
	readonly signal?: AbortSignal;
}

export interface ProviderLoginFillOptions extends ProviderValueOptions {
	readonly now?: number;
}

function matchesProviderLogin(login: ProjectedLoginView | undefined, host: string): boolean {
	if (!login) return false;
	const raw = host.trim().toLowerCase();
	if (raw === "") return false;
	let targetHost: string;
	let pageOrigin: string | undefined;
	if (raw.includes("://")) {
		let parsed: URL;
		try {
			parsed = new URL(raw);
		} catch {
			return false;
		}
		if (parsed.username !== "" || parsed.password !== "") return false;
		targetHost = parsed.hostname.toLowerCase();
		pageOrigin = parsed.protocol === "https:" ? parsed.origin : undefined;
	} else {
		targetHost = raw.split("/")[0] ?? raw;
		pageOrigin = `https://${targetHost}`;
	}
	if (targetHost === "") return false;
	if (login.hosts.includes(targetHost)) return true;
	if (!login.exactHost && login.site !== "" && (targetHost === login.site || targetHost.endsWith(`.${login.site}`))) {
		return true;
	}
	// Provider logins have no user-authored `alsoOn`; pageOrigin only guards the
	// no-credentials/invalid-URL cases above.
	void pageOrigin;
	return false;
}

export class SecretDirectory {
	readonly agentDir: string;
	readonly local: AgentSecretStore;
	readonly providers: ProviderManager;
	readonly providerView: ProviderDirectory;

	constructor(options: SecretDirectoryOptions) {
		this.agentDir = path.resolve(options.agentDir);
		this.local = options.local ?? getAgentSecretStore(this.agentDir);
		this.providers = options.providerManager ?? getProviderManager(this.agentDir);
		this.providerView =
			options.providerDirectory ??
			new ProviderDirectory({
				manager: this.providers,
				reservedLocalNames: async () => new Set((await this.local.list()).map(entry => entry.name)),
			});
	}

	async ensureProviders(signal?: AbortSignal): Promise<void> {
		await this.providers.ensureRestored(signal);
	}

	/** All projected provider entries (including those not granted to a bot). */
	async providerEntries(): Promise<ProviderDirectoryEntry[]> {
		await this.ensureProviders();
		return await this.providerView.entries();
	}

	async providerEntry(name: string): Promise<ProviderDirectoryEntry | undefined> {
		return (await this.providerEntries()).find(entry => entry.name === name);
	}

	#viewOf(entry: ProviderDirectoryEntry): SecretEntryView {
		const status = this.providers.status(entry.provider);
		const source: SecretProviderSource = {
			provider: entry.provider,
			label: entry.providerLabel,
			...(entry.vault ? { vault: entry.vault } : {}),
		};
		return {
			name: entry.name,
			purpose: entry.title,
			scope: "all",
			kind: entry.kind,
			bots: entry.bots,
			source,
			readOnly: true,
			readable: entry.available,
			...(entry.kind === "login"
				? {
						login: {
							site: entry.login?.site ?? "",
							hosts: [...(entry.login?.hosts ?? [])],
							exactHost: entry.login?.exactHost === true,
							username: entry.login?.username ?? "",
							hasTotp: entry.login?.hasTotp === true,
							alsoOn: [],
							extraFields: [],
						},
					}
				: {}),
			delivery: "env",
			createdAt: 0,
			updatedAt: status.lastSyncAt ?? 0,
		};
	}

	viewOf(entry: ProviderDirectoryEntry): SecretEntryView {
		return this.#viewOf(entry);
	}

	/** Local entries plus every projected provider entry, for the Vault page/list. */
	async allEntries(): Promise<SecretEntryView[]> {
		const local = await this.local.list();
		const provider = (await this.providerEntries()).map(entry => this.#viewOf(entry));
		return [...local, ...provider].sort((left, right) => left.name.localeCompare(right.name));
	}

	/**
	 * Entries for `list_secrets`: local entries stay listed with `usable` false
	 * when scope/bot excludes them (W501 behaviour); provider entries not granted
	 * to the asking bot are filtered out entirely so one bot cannot enumerate
	 * another bot's provider items.
	 */
	async listAvailable(cwd?: string, botId?: string): Promise<SecretDirectoryListing[]> {
		const out: SecretDirectoryListing[] = [];
		for (const entry of await this.local.list()) {
			const available = await this.local.available(entry.name);
			const usable =
				available &&
				(cwd === undefined || secretScopeIncludes(entry.scope, cwd)) &&
				secretBotIncludes(entry.bots, botId);
			out.push({ entry, available, usable, provider: false });
		}
		for (const providerEntry of await this.providerEntries()) {
			if (!secretBotIncludes(providerEntry.bots, botId)) continue;
			const entry = this.#viewOf(providerEntry);
			out.push({ entry, available: providerEntry.available, usable: providerEntry.available, provider: true });
		}
		return out.sort((left, right) => left.entry.name.localeCompare(right.entry.name));
	}

	/** Resolve one entry by name: local first (local names always win), then provider. */
	async getEntry(name: string): Promise<SecretEntryView | undefined> {
		const local = await this.local.getEntry(name);
		if (local) return local;
		const providerEntry = await this.providerEntry(name);
		return providerEntry ? this.#viewOf(providerEntry) : undefined;
	}

	async isProviderEntry(name: string): Promise<boolean> {
		return (await this.providerEntry(name)) !== undefined;
	}

	/** Availability only (vault unlock for local; provider ready+readable for provider). */
	async available(name: string): Promise<boolean> {
		const local = await this.local.getEntry(name);
		if (local) return await this.local.available(name);
		const providerEntry = await this.providerEntry(name);
		return providerEntry?.available === true;
	}

	async providerStatuses(): Promise<ProviderStatus[]> {
		await this.ensureProviders();
		return this.providers.statuses();
	}

	providerStatus(kind: ProviderKind): ProviderStatus {
		return this.providers.status(kind);
	}

	/** User-facing fixed reason a provider cannot be used right now, or undefined. */
	providerProblem(kind: ProviderKind): string | undefined {
		const status = this.providers.status(kind);
		if (status.state === "ready") return undefined;
		const label = status.label || PROVIDER_LABELS[kind];
		if (status.error) return status.error;
		if (status.state === "locked") {
			return `${label} is locked. Unlock the vault or reconnect it in Settings → Vault.`;
		}
		if (status.state === "connecting") return `${label} is still connecting. Try again in a moment.`;
		if (status.state === "error") return `${label} is not available right now. Try again from Settings → Vault.`;
		return `${label} is not connected. Connect it in Settings → Vault.`;
	}

	providerEntryProblem(entry: ProviderDirectoryEntry): string | undefined {
		const problem = this.providerProblem(entry.provider);
		if (problem) return problem;
		if (!entry.readable) {
			return `${entry.providerLabel} entry "${entry.title}" is not readable right now. Try refreshing it in Settings → Vault.`;
		}
		return undefined;
	}

	async readProviderValue(name: string, options: ProviderValueOptions = {}): Promise<string> {
		const entry = await this.providerEntry(name);
		if (!entry) {
			throw new ProviderError("not-found", `No provider entry named ${name}. Refresh the provider and try again.`);
		}
		if (entry.kind !== "secret") {
			throw new ProviderError(
				"not-found",
				"That provider entry is a login; use fill_login instead of reading a value.",
				entry.provider,
			);
		}
		if (options.botId !== undefined && options.botId !== "" && !secretBotIncludes(entry.bots, options.botId)) {
			throw new ProviderError("refused", "This bot is not allowed to use that provider entry.", entry.provider);
		}
		const problem = this.providerEntryProblem(entry);
		if (problem) throw new ProviderError("unavailable", problem, entry.provider);
		return await this.providers.read(entry.provider, entry.providerItemName, entry.field, options.signal);
	}

	async materializeProviderFile(
		name: string,
		options: ProviderValueOptions = {},
	): Promise<{ filePath: string; value: string }> {
		const value = await this.readProviderValue(name, options);
		await this.local.writeProviderFile(name, value);
		return { filePath: this.local.filePath(name), value };
	}

	async providerLoginCandidatesForHost(host: string): Promise<ProviderDirectoryEntry[]> {
		return (await this.providerEntries()).filter(
			entry => entry.kind === "login" && matchesProviderLogin(entry.login, host),
		);
	}

	/**
	 * Fill material by name: local store result for a local login, or the
	 * provider's on-demand `readLogin` result for a provider login. Never caches
	 * the password or one-time code.
	 */
	async loginFill(name: string, options: ProviderLoginFillOptions = {}): Promise<DirectoryLoginFill | undefined> {
		const local = await this.local.getEntry(name);
		if (local) {
			if (local.kind !== "login") return undefined;
			return await this.local.loginFill(name, options.now ?? Date.now());
		}
		const entry = await this.providerEntry(name);
		if (entry?.kind !== "login") return undefined;
		if (options.botId !== undefined && options.botId !== "" && !secretBotIncludes(entry.bots, options.botId)) {
			throw new ProviderError("refused", "This bot is not allowed to use that provider login.", entry.provider);
		}
		const problem = this.providerEntryProblem(entry);
		if (problem) throw new ProviderError("unavailable", problem, entry.provider);
		const material: ProviderLoginMaterial = await this.providers.readLogin(
			entry.provider,
			entry.providerItemName,
			options.signal,
		);
		return {
			username: material.username,
			password: material.password,
			...(material.totp ? { code: material.totp } : {}),
			extraFields: [],
			site: entry.login?.site ?? "",
			alsoOn: [],
			hosts: [...(entry.login?.hosts ?? [])],
			exactHost: entry.login?.exactHost === true,
		};
	}

	async setProviderBots(name: string, bots: SecretEntryView["bots"]): Promise<SecretEntryView> {
		const entry = await this.providerEntry(name);
		if (!entry) throw new Error(`No provider entry named ${name}`);
		await this.providers.setGrant(entry.provider, entry.providerItemId, bots);
		const updated = (await this.providerEntries()).find(
			candidate =>
				candidate.provider === entry.provider &&
				candidate.providerItemId === entry.providerItemId &&
				candidate.name === entry.name,
		);
		if (updated) return this.#viewOf(updated);
		return this.#viewOf({ ...entry, bots: await this.providers.getGrant(entry.provider, entry.providerItemId) });
	}

	async connectProvider(
		kind: ProviderKind,
		credentials: Parameters<ProviderManager["connect"]>[1],
		signal?: AbortSignal,
	): Promise<ProviderStatus> {
		await this.ensureProviders();
		await this.providers.connect(kind, credentials, signal);
		return await this.providers.refresh(kind, { force: true, ...(signal ? { signal } : {}) });
	}

	async refreshProvider(kind: ProviderKind, signal?: AbortSignal): Promise<ProviderStatus> {
		await this.ensureProviders();
		if (!this.providers.status(kind).connected) {
			const credentials = await this.providers.store.readCredentials(kind);
			if (credentials) {
				try {
					await this.providers.connect(kind, credentials, signal);
				} catch {
					return this.providers.status(kind);
				}
			}
		}
		return await this.providers.refresh(kind, { force: true, ...(signal ? { signal } : {}) });
	}

	async disconnectProvider(kind: ProviderKind): Promise<ProviderStatus> {
		await this.ensureProviders();
		return await this.providers.disconnect(kind);
	}
}

const directories = new Map<string, SecretDirectory>();

/** One merged directory per resolved agent dir, sharing the provider manager. */
export function getSecretDirectory(agentDir: string): SecretDirectory {
	const key = path.resolve(agentDir);
	let directory = directories.get(key);
	if (!directory) {
		directory = new SecretDirectory({ agentDir: key });
		directories.set(key, directory);
	}
	return directory;
}

export function disposeSecretDirectory(agentDir: string): void {
	const key = path.resolve(agentDir);
	const directory = directories.get(key);
	if (!directory) return;
	directories.delete(key);
	disposeProviderManager(key);
}

/** Hint for a request card when no provider alternative is available. */
export function providerCardHint(statuses: readonly ProviderStatus[], hasAlternatives: boolean): string | undefined {
	if (hasAlternatives) return undefined;
	if (statuses.some(status => status.state === "ready")) {
		return "Connected providers have no matching entry here. Type a value below or connect another provider in Settings → Vault.";
	}
	const unavailable = statuses.filter(status => status.state === "locked" || status.state === "error");
	if (unavailable.length > 0) {
		return unavailable.map(status => status.error ?? `${status.label} is not available.`).join(" ");
	}
	return "No external credential provider is connected. Connect 1Password or Bitwarden in Settings → Vault, or type a value below.";
}
