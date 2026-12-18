/**
 * `list_secrets` — names, purposes, scopes and availability for stored agent
 * secrets and projected read-only external provider entries. Never reads a
 * value into the result: availability is a boolean derived from decryption or
 * provider readiness, not the value.
 */

import { type as arkType } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import type { SecretProviderSource } from "@musepi/pi-wire";
import listSecretsDescription from "../prompts/tools/list-secrets.md" with { type: "text" };
import {
	agentSecretEnvName,
	getAgentSecretStore,
	type SecretDelivery,
	type SecretHttpConfig,
	type SecretScope,
} from "../secrets/agent-store";
import { getSecretDirectory, type SecretDirectory } from "../secrets/directory";
import type { ToolSession } from ".";
import { toolResult } from "./tool-result";

const listSecretsSchema = arkType({});

export interface ListedSecret {
	name: string;
	purpose: string;
	/** `login` entries are filled into a page; they never become a value. */
	kind: "secret" | "login";
	scope: SecretScope;
	delivery: SecretDelivery;
	/** HTTP-injection configuration for `delivery: "http"` (origins shown; no value). */
	http?: SecretHttpConfig;
	available: boolean;
	usable: boolean;
	/** Present for a read-only entry projected from an external provider. */
	source?: SecretProviderSource;
	readOnly?: boolean;
	/** For a login: the site it belongs to, so the agent can pick by page. */
	site?: string;
	username?: string;
	hasTotp?: boolean;
}

export interface ListSecretsDetails {
	entries: ListedSecret[];
	meta?: import("./output-meta").OutputMeta;
}

export class ListSecretsTool implements AgentTool<typeof listSecretsSchema, ListSecretsDetails> {
	readonly name = "list_secrets";
	readonly approval = "read" as const;
	readonly label = "List secrets";
	readonly summary = "List stored agent secret names without values";
	readonly description = listSecretsDescription.trim();
	readonly parameters = listSecretsSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(): Promise<AgentToolResult<ListSecretsDetails>> {
		const agentDir = this.session.settings.getAgentDir();
		const store = getAgentSecretStore(agentDir);
		const directory =
			(this.session as unknown as { secretDirectory?: SecretDirectory }).secretDirectory ??
			getSecretDirectory(agentDir);
		// The bot this session acts for (subagents inherit it): local entries
		// granted only to other bots stay listed but read as not usable here;
		// provider entries not granted to this bot are filtered out by the
		// directory so one bot cannot enumerate another bot's provider items.
		const botId = this.session.botId?.trim() || undefined;
		const entries = (await directory.listAvailable(this.session.cwd, botId)).map(listing => {
			const { entry, available, usable } = listing;
			return {
				name: entry.name,
				purpose: entry.purpose,
				kind: entry.kind,
				scope: entry.scope,
				delivery: entry.delivery,
				...(entry.http ? { http: entry.http } : {}),
				available,
				usable,
				...(entry.source ? { source: entry.source } : {}),
				...(entry.readOnly ? { readOnly: true } : {}),
				...(entry.kind === "login" && entry.login
					? {
							site: entry.login.site,
							username: entry.login.username,
							hasTotp: entry.login.hasTotp,
						}
					: {}),
			};
		});
		if (entries.length === 0) {
			return toolResult<ListSecretsDetails>({ entries })
				.text("No agent secrets are stored. Use request_secret when a command needs a credential.")
				.done();
		}
		const lines = entries.map(entry => {
			const scope = entry.scope === "all" ? "every session" : `${entry.scope.length} workspace(s)`;
			if (entry.readOnly && entry.source) {
				const from = `read-only from ${entry.source.label}${entry.source.vault ? ` (${entry.source.vault})` : ""}`;
				const reach = !entry.available
					? "unavailable: provider not ready or vault locked"
					: entry.kind === "login"
						? `fill with browser action "fill_login", login "${entry.name}"`
						: "available via request_secret (env or file)";
				if (entry.kind === "login") {
					const who = entry.username ? ` for ${entry.username}` : "";
					const totp = entry.hasTotp ? ", with a 2FA code" : "";
					return `- ${entry.name} — login${who} on ${entry.site || "(no site)"}${totp} [${from}; ${reach}]`;
				}
				return `- ${entry.name} — ${entry.purpose || "(no title)"} [${from}; ${reach}]`;
			}
			if (entry.kind === "login") {
				// A login has no value to reach the agent; what matters is which page
				// it belongs to and whether the agent may fill it here.
				const who = entry.username ? ` for ${entry.username}` : "";
				const totp = entry.hasTotp ? ", with a 2FA code" : "";
				const reach = !entry.available
					? "unavailable: vault locked or unreadable"
					: entry.usable
						? `fill with browser action "fill_login", login "${entry.name}"`
						: "stored, but not usable in this workspace or for this bot; ask with request_login";
				return `- ${entry.name} — login${who} on ${entry.site || "(no site)"}${totp} [scope: ${scope}; ${reach}]`;
			}
			const reach = !entry.available
				? "unavailable: value unreadable"
				: entry.usable
					? entry.delivery === "file"
						? `available as a file at ${store.filePath(entry.name)}`
						: entry.delivery === "http"
							? `available for HTTP via secret_request (${(entry.http?.origins ?? []).join(", ")})`
							: `available as $${agentSecretEnvName(entry.name)}`
					: "stored, but not usable in this workspace or for this bot; ask with request_secret";
			return `- ${entry.name} — ${entry.purpose || "(no purpose recorded)"} [scope: ${scope}; ${reach}]`;
		});
		return toolResult<ListSecretsDetails>({ entries })
			.text([`Stored agent secrets (${entries.length}):`, ...lines].join("\n"))
			.done();
	}
}
