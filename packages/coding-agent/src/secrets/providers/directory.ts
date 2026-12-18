/**
 * Read-only provider directory: projected provider entries with bot grants,
 * and on-demand value/login resolution by tool-facing name. Pure logic over a
 * ProviderManager; W507-2 merges this view with the local AgentSecretStore.
 */

import { secretBotIncludes, validateSecretBots } from "../agent-store";
import { type ProjectedProviderEntry, projectProviderItems } from "./projection";
import type { ProviderManager } from "./store";
import {
	PROVIDER_KINDS,
	PROVIDER_LABELS,
	ProviderError,
	type ProviderKind,
	type ProviderLoginMaterial,
	type SecretBots,
} from "./types";

const UNKNOWN_ENTRY_MESSAGE = "That provider entry is no longer listed. Refresh the provider and try again.";
const LOGIN_NOT_SECRET_MESSAGE = "That provider entry is a login; use it with fill_login, not as a value.";
const SECRET_NOT_LOGIN_MESSAGE = "That provider entry is not a login with a password.";
const NOT_ALLOWED_MESSAGE = "This bot is not allowed to use that provider entry.";

export interface ProviderDirectoryEntry extends ProjectedProviderEntry {
	readonly bots: SecretBots;
	/** Provider ready and the item readable in the last snapshot. */
	readonly available: boolean;
}

export interface ProviderDirectoryOptions {
	readonly manager: ProviderManager;
	/** Local secret names that must keep their names; provider entries get suffixed. */
	readonly reservedLocalNames?: () => Promise<ReadonlySet<string>> | ReadonlySet<string>;
}

export interface ProviderReadOptions {
	readonly botId?: string;
	readonly signal?: AbortSignal;
}

export class ProviderDirectory {
	readonly #manager: ProviderManager;
	readonly #reservedLocalNames: ProviderDirectoryOptions["reservedLocalNames"];

	constructor(options: ProviderDirectoryOptions) {
		this.#manager = options.manager;
		this.#reservedLocalNames = options.reservedLocalNames;
	}

	async #reserved(): Promise<ReadonlySet<string>> {
		if (!this.#reservedLocalNames) return new Set<string>();
		return await this.#reservedLocalNames();
	}

	/** Projected entries without grants; local names, when supplied, take precedence. */
	async projected(): Promise<ProjectedProviderEntry[]> {
		const reserved = await this.#reserved();
		const entries: ProjectedProviderEntry[] = [];
		for (const kind of PROVIDER_KINDS) {
			entries.push(
				...projectProviderItems(kind, PROVIDER_LABELS[kind], this.#manager.list(kind), {
					reservedLocalNames: reserved,
				}),
			);
		}
		return entries.sort((left, right) => left.name.localeCompare(right.name));
	}

	/** Bot-authorized entries; a bot id filters out grants that do not include it. */
	async entries(options: { readonly botId?: string } = {}): Promise<ProviderDirectoryEntry[]> {
		const projected = await this.projected();
		const grants = new Map<ProviderKind, Readonly<Record<string, SecretBots>>>();
		for (const kind of PROVIDER_KINDS) {
			grants.set(kind, await this.#manager.store.listGrants(kind));
		}
		const states = new Map<ProviderKind, boolean>(
			PROVIDER_KINDS.map(kind => [kind, this.#manager.status(kind).state === "ready"]),
		);
		const out: ProviderDirectoryEntry[] = [];
		for (const entry of projected) {
			const bots = grants.get(entry.provider)?.[entry.providerItemId] ?? "all";
			if (!secretBotIncludes(bots, options.botId)) continue;
			out.push({
				...entry,
				bots,
				available: (states.get(entry.provider) ?? false) && entry.readable,
			});
		}
		return out;
	}

	/** Filter arbitrary projected entries by the W501 bot grant rule. */
	filterByBots<T extends { readonly bots: SecretBots }>(entries: readonly T[], botId?: string): T[] {
		return entries.filter(entry => secretBotIncludes(entry.bots, botId));
	}

	async #resolve(name: string, botId?: string): Promise<ProviderDirectoryEntry> {
		const entries = await this.entries(botId === undefined ? {} : { botId });
		const found = entries.find(entry => entry.name === name);
		if (!found) {
			// Distinguish "exists but this bot lacks the grant" from "not listed".
			if (botId !== undefined) {
				const all = await this.entries();
				if (all.some(entry => entry.name === name)) {
					throw new ProviderError("refused", NOT_ALLOWED_MESSAGE, undefined);
				}
			}
			throw new ProviderError("not-found", UNKNOWN_ENTRY_MESSAGE);
		}
		return found;
	}

	async entry(name: string, options: { readonly botId?: string } = {}): Promise<ProviderDirectoryEntry | undefined> {
		const entries = await this.entries(options);
		return entries.find(entry => entry.name === name);
	}

	/** Resolve one value by projected name at the moment it is used; never cached here. */
	async read(name: string, options: ProviderReadOptions = {}): Promise<string> {
		const entry = await this.#resolve(name, options.botId);
		if (entry.kind !== "secret") {
			throw new ProviderError("not-found", LOGIN_NOT_SECRET_MESSAGE, entry.provider);
		}
		return await this.#manager.read(entry.provider, entry.providerItemName, entry.field, options.signal);
	}

	/** Resolve one login's fill material at the moment it is used; never cached here. */
	async readLogin(name: string, options: ProviderReadOptions = {}): Promise<ProviderLoginMaterial> {
		const entry = await this.#resolve(name, options.botId);
		if (entry.kind !== "login") {
			throw new ProviderError("not-found", SECRET_NOT_LOGIN_MESSAGE, entry.provider);
		}
		return await this.#manager.readLogin(entry.provider, entry.providerItemName, options.signal);
	}

	/** Update a provider item's bot grant (the grant is keyed by provider + item id). */
	async setBots(name: string, bots: SecretBots): Promise<void> {
		const entry = await this.#resolve(name);
		const normalized = validateSecretBots(bots);
		await this.#manager.setGrant(entry.provider, entry.providerItemId, normalized);
	}

	async getBots(name: string): Promise<SecretBots> {
		const entry = await this.#resolve(name);
		return await this.#manager.getGrant(entry.provider, entry.providerItemId);
	}
}
