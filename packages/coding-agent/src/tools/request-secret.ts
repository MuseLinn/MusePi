/**
 * `request_secret` — the agent asks the user for a credential it must use
 * inside a bash command. The tool carries only the name and purpose; the GUI
 * card collects the value, and the daemon persists it directly. A read-only
 * external provider entry can also answer by its projected name (delivery
 * `env` or `file`); its value is fetched only when a file is materialized or
 * the bash call actually references it. The result the model sees names the
 * environment variable / file path and never the value.
 */

import { type as arkType } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { botNameForListing } from "../bots/store";
import type { ExtensionUIContext } from "../extensibility/extensions/types";
import requestSecretDescription from "../prompts/tools/request-secret.md" with { type: "text" };
import { notifyAgentSecretSaved } from "../secrets/agent-runtime";
import {
	type AgentSecretAlternative,
	type AgentSecretAnswer,
	type AgentSecretRequest,
	type AgentSecretUIContext,
	agentSecretEnvName,
	getAgentSecretStore,
	type SecretDelivery,
	type SecretEntryView,
	type SecretHttpConfig,
	type SecretScope,
	secretBotIncludes,
	secretScopeIncludes,
	validateSecretName,
} from "../secrets/agent-store";
import { getSecretDirectory, providerCardHint, type SecretDirectory } from "../secrets/directory";
import { normalizeSecretHttpConfig } from "../secrets/http-injection";
import { ProviderError } from "../secrets/providers/types";
import { rankByRelevance } from "../secrets/relevance";
import type { ToolSession } from ".";
import { ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";

const requestSecretSchema = arkType({
	name: arkType("string").describe("environment suffix in A-Z, 0-9 and _, e.g. GITHUB_TOKEN"),
	purpose: arkType("string").describe("one line explaining what the command needs the secret for"),
	delivery: arkType("string")
		.describe(
			'"env" (default) for $MUSEPI_SECRET_<NAME>, "file" for a private path, or "http" for local header injection',
		)
		.optional(),
	http: arkType("object")
		.describe(
			'required for delivery "http": { scheme: "bearer"|"header"|"basic", header?, username?, origins: ["https://exact-origin", ...] }',
		)
		.optional(),
	helpUrl: arkType("string")
		.describe("optional https:// URL where the user can obtain the credential (at most 500 characters)")
		.optional(),
});

type RequestSecretParams = typeof requestSecretSchema.infer;

const MAX_HELP_URL_LENGTH = 500;
const HELP_URL_ERROR = "helpUrl must be an https:// URL of at most 500 characters";

function requestedDelivery(raw: unknown): SecretDelivery {
	if (raw === undefined || raw === null || raw === "") return "env";
	if (raw === "env" || raw === "file" || raw === "http") return raw;
	throw new ToolError('delivery must be "env", "file" or "http"');
}

function requestedHttp(delivery: SecretDelivery, raw: unknown): SecretHttpConfig | undefined {
	if (delivery === "http") {
		if (raw === undefined || raw === null) {
			throw new ToolError('delivery "http" requires an http configuration');
		}
		try {
			return normalizeSecretHttpConfig(raw);
		} catch (error) {
			throw new ToolError(error instanceof Error ? error.message : String(error));
		}
	}
	if (raw !== undefined && raw !== null) {
		throw new ToolError('http configuration is only valid with delivery "http"');
	}
	return undefined;
}

function requestedHelpUrl(raw: unknown): string | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "string") throw new ToolError(HELP_URL_ERROR);
	const trimmed = raw.trim();
	if (trimmed.length === 0 || trimmed.length > MAX_HELP_URL_LENGTH) throw new ToolError(HELP_URL_ERROR);
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new ToolError(HELP_URL_ERROR);
	}
	if (parsed.protocol !== "https:") throw new ToolError(HELP_URL_ERROR);
	return trimmed;
}

function asToolError(error: unknown): unknown {
	if (error instanceof ProviderError) return new ToolError(error.message);
	return error;
}

export interface RequestSecretDetails {
	name: string;
	purpose: string;
	scope: SecretScope;
	delivery: SecretDelivery;
	envName?: string;
	filePath?: string;
	http?: SecretHttpConfig;
	status: "available" | "saved" | "cancelled";
	meta?: import("./output-meta").OutputMeta;
}

export class RequestSecretTool implements AgentTool<typeof requestSecretSchema, RequestSecretDetails> {
	readonly name = "request_secret";
	readonly approval = "read" as const;
	readonly label = "Request secret";
	readonly summary = "Ask the user for a secret; only its environment variable name or file path is returned";
	readonly description = requestSecretDescription.trim();
	readonly parameters = requestSecretSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	#directory(agentDir: string): SecretDirectory {
		return (
			(this.session as unknown as { secretDirectory?: SecretDirectory }).secretDirectory ??
			getSecretDirectory(agentDir)
		);
	}

	async execute(_toolCallId: string, params: RequestSecretParams): Promise<AgentToolResult<RequestSecretDetails>> {
		const name = validateSecretName(params.name);
		const purpose = params.purpose.trim();
		if (purpose.length === 0) throw new ToolError("Purpose must not be empty");
		const delivery = requestedDelivery(params.delivery);
		const http = requestedHttp(delivery, params.http);
		const helpUrl = requestedHelpUrl(params.helpUrl);

		const agentDir = this.session.settings.getAgentDir();
		const store = getAgentSecretStore(agentDir);
		const directory = this.#directory(agentDir);
		const envName = agentSecretEnvName(name);
		const cwd = this.session.cwd;
		// The bot this session acts for, if any. A user's own session has none
		// and is never restricted by the per-bot grant; a subagent inherits its
		// parent's botId so it cannot sidestep the grant.
		const botId = this.session.botId?.trim() || undefined;
		const botName = botId ? (botNameForListing(botId, agentDir) ?? undefined) : undefined;

		// A saved, decryptable value this workspace and this bot may use is
		// immediately usable: the user's save WAS the consent, and bash injection
		// does not gate on a second per-session grant. A value saved for another
		// workspace, or granted to other bots only, still needs the user's
		// permission here, so it gets the `allow` card instead of a fresh fill.
		const existing = await store.getEntry(name);
		const readable = existing !== undefined && (await store.available(name));
		if (existing && readable && secretScopeIncludes(existing.scope, cwd) && secretBotIncludes(existing.bots, botId)) {
			// A file delivery's working copy can be removed outside the store; the
			// path the model is about to receive must exist.
			if (existing.delivery === "file") await store.materializeFile(name);
			if (existing.delivery === "http" && !existing.http) {
				throw new ToolError(`Secret ${name} is stored for HTTP injection but has no valid http configuration.`);
			}
			if (existing.delivery === "proxy" && !existing.proxy) {
				throw new ToolError(`Secret ${name} is stored for the local proxy but has no valid proxy configuration.`);
			}
			return this.#success(
				name,
				purpose,
				existing.scope,
				existing.delivery,
				"available",
				store.filePath(name),
				existing.http,
			);
		}

		// Exact read-only external provider entry: no value is read for env
		// delivery; file delivery materializes the value into the private file
		// only at this point. Provider entries never invent HTTP configs.
		const providerEntry = await directory.providerEntry(name);
		if (providerEntry) {
			if (providerEntry.kind !== "secret") {
				throw new ToolError(
					`${name} is a read-only external provider login. Use request_login, then browser fill_login.`,
				);
			}
			if (delivery === "http") {
				throw new ToolError(
					`Provider entry ${name} cannot be used for HTTP injection. Choose delivery "env" or "file", or save a local HTTP-injection secret with request_secret.`,
				);
			}
			const problem = directory.providerEntryProblem(providerEntry);
			if (problem) throw new ToolError(problem);
			if (secretBotIncludes(providerEntry.bots, botId)) {
				return await this.#providerSuccess(
					directory,
					agentDir,
					providerEntry.name,
					purpose,
					delivery,
					"available",
					botId,
				);
			}
			// A provider entry granted only to other bots gets the same allow card
			// as a local restricted entry; accepting adds only this bot's id.
			const ui = this.session.uiContext as (ExtensionUIContext & AgentSecretUIContext) | undefined;
			if (!ui?.requestSecret) {
				throw new ToolError(
					`The provider entry ${name} is not granted to this bot. Use a host with a secret request card to allow it for this bot.`,
				);
			}
			const alternatives = await this.#alternatives(name, botId, delivery, directory);
			const request: AgentSecretRequest = {
				name: providerEntry.name,
				purpose,
				kind: "allow",
				delivery,
				workspace: cwd,
				...(botId ? { botId } : {}),
				...(botName ? { botName } : {}),
				...(alternatives.length > 0 ? { alternatives } : {}),
			};
			const answer = await ui.requestSecret(request);
			return await this.#finishAnswer(
				directory,
				store,
				agentDir,
				answer,
				providerEntry.name,
				purpose,
				delivery,
				undefined,
				botId,
				cwd,
			);
		}

		const ui = this.session.uiContext as (ExtensionUIContext & AgentSecretUIContext) | undefined;
		if (!ui?.requestSecret) {
			throw new ToolError(
				"This host cannot collect a secret interactively. Add it from Settings → Vault, or expose it through secrets.yml / the environment.",
			);
		}

		const requestDelivery = existing?.delivery ?? delivery;
		const requestHttp =
			requestDelivery === "http" ? (existing?.delivery === "http" ? existing.http : http) : undefined;
		if (requestDelivery === "http" && !requestHttp) {
			throw new ToolError(`Secret ${name} is stored for HTTP injection but has no valid http configuration.`);
		}
		// Offer what is already here so a person who saved this credential under
		// another name can pick it instead of retyping the value. HTTP entries
		// are only offered (and accepted) for HTTP requests; provider entries are
		// offered only for env/file requests and never for HTTP.
		const alternatives = await this.#alternatives(name, botId, requestDelivery, directory);
		const providerHint =
			requestDelivery === "http" || alternatives.length > 0
				? undefined
				: providerCardHint(await directory.providerStatuses(), false);
		const request: AgentSecretRequest = {
			name,
			purpose,
			// A readable value outside this workspace or bot grant asks to extend
			// it; a missing or unreadable one needs a fresh fill. A stored value
			// keeps the delivery it was saved with; this request only proposes one
			// for a new save.
			kind: existing && readable ? "allow" : "fill",
			delivery: requestDelivery,
			...(requestHttp ? { http: requestHttp } : {}),
			workspace: cwd,
			...(helpUrl ? { helpUrl } : {}),
			...(botId ? { botId } : {}),
			...(botName ? { botName } : {}),
			...(providerHint ? { providerHint } : {}),
			...(alternatives.length > 0 ? { alternatives } : {}),
		};
		const answer: AgentSecretAnswer | undefined = await ui.requestSecret(request);
		return await this.#finishAnswer(
			directory,
			store,
			agentDir,
			answer,
			name,
			purpose,
			requestDelivery,
			requestHttp,
			botId,
			cwd,
			existing,
		);
	}

	async #providerSuccess(
		directory: SecretDirectory,
		agentDir: string,
		name: string,
		purpose: string,
		delivery: SecretDelivery,
		status: "available" | "saved",
		botId: string | undefined,
	): Promise<AgentToolResult<RequestSecretDetails>> {
		const store = getAgentSecretStore(agentDir);
		let filePath = store.filePath(name);
		if (delivery === "file") {
			try {
				const materialized = await directory.materializeProviderFile(name, {
					...(botId ? { botId } : {}),
				});
				filePath = materialized.filePath;
				// Keep the fetched file value covered by output scrubbing without
				// writing it to the vault.
				notifyAgentSecretSaved(agentDir, name, materialized.value);
			} catch (error) {
				throw asToolError(error);
			}
		}
		return this.#success(name, purpose, "all", delivery, status, filePath, undefined);
	}

	async #finishAnswer(
		directory: SecretDirectory,
		store: ReturnType<typeof getAgentSecretStore>,
		agentDir: string,
		answer: AgentSecretAnswer | undefined,
		requestedName: string,
		purpose: string,
		requestDelivery: SecretDelivery,
		requestHttp: SecretHttpConfig | undefined,
		botId: string | undefined,
		cwd: string,
		existing?: SecretEntryView,
	): Promise<AgentToolResult<RequestSecretDetails>> {
		if (!answer || answer.action === "cancel") {
			return this.#cancelled(requestedName, purpose, existing?.scope ?? "all", requestDelivery, requestHttp);
		}
		// A pick means the user chose a saved or provider entry: use that name
		// from here on. Nothing was copied, so the entry keeps its own source.
		const effective = answer.picked && answer.picked !== "" ? answer.picked : requestedName;
		const saved = await directory.getEntry(effective);
		if (!saved) {
			throw new ToolError(`The secret ${effective} was not saved; the value is still unavailable.`);
		}
		const providerEntry =
			saved.readOnly === true && saved.source ? await directory.providerEntry(effective) : undefined;
		if (providerEntry) {
			if (providerEntry.kind !== "secret") {
				throw new ToolError(`The secret ${effective} is a login, not a secret.`);
			}
			if (requestDelivery === "http") {
				throw new ToolError(
					`Provider entry ${effective} cannot be used for HTTP injection. Choose delivery "env" or "file".`,
				);
			}
			const problem = directory.providerEntryProblem(providerEntry);
			if (problem) throw new ToolError(problem);
			if (!secretBotIncludes(providerEntry.bots, botId)) {
				throw new ToolError(`The secret ${effective} is not granted to this bot.`);
			}
			return await this.#providerSuccess(directory, agentDir, effective, purpose, requestDelivery, "saved", botId);
		}
		// `save`/`allow` are persisted by the host before the answer resolves, so
		// the tool only verifies reachability — both the value and this workspace.
		if (!(await store.available(effective))) {
			throw new ToolError(`The secret ${effective} was not saved; the value is still unavailable.`);
		}
		if (!secretScopeIncludes(saved.scope, cwd)) {
			throw new ToolError(`The secret ${effective} is not allowed in this workspace.`);
		}
		if (!secretBotIncludes(saved.bots, botId)) {
			throw new ToolError(`The secret ${effective} is not granted to this bot.`);
		}
		if (saved.delivery === "http" && requestDelivery !== "http") {
			throw new ToolError(
				`The secret ${effective} is stored for HTTP injection and cannot be delivered as ${requestDelivery}.`,
			);
		}
		if (requestDelivery === "http" && saved.delivery !== "http") {
			throw new ToolError(`The secret ${effective} is not stored for HTTP injection (delivery: ${saved.delivery}).`);
		}
		if (saved.delivery === "http" && !saved.http) {
			throw new ToolError(`Secret ${effective} is stored for HTTP injection but has no valid http configuration.`);
		}
		if (saved.delivery === "proxy" && !saved.proxy) {
			throw new ToolError(`Secret ${effective} is stored for the local proxy but has no valid proxy configuration.`);
		}
		return this.#success(
			effective,
			purpose,
			saved.scope,
			saved.delivery,
			"saved",
			store.filePath(effective),
			saved.http,
		);
	}

	#cancelled(
		name: string,
		purpose: string,
		scope: SecretScope,
		delivery: SecretDelivery,
		http?: SecretHttpConfig,
	): AgentToolResult<RequestSecretDetails> {
		const envName = agentSecretEnvName(name);
		return toolResult<RequestSecretDetails>({
			name,
			purpose,
			scope,
			delivery,
			...(delivery === "env" ? { envName } : {}),
			...(delivery === "http" && http ? { http } : {}),
			status: "cancelled",
		})
			.text(`Secret request for ${name} was cancelled by the user. Nothing was saved or injected for this session.`)
			.done();
	}

	/**
	 * Saved / provider entries a person might reuse for this request.
	 *
	 * Local entries keep the W500 filter (same kind, workspace, bot grant,
	 * readable, delivery family). Provider entries are added when the request is
	 * not HTTP: readable, granted to this bot and read-only, labelled by source.
	 * Candidates are ranked by relevance together and capped at eight.
	 */
	async #alternatives(
		name: string,
		botId: string | undefined,
		delivery: SecretDelivery,
		directory: SecretDirectory,
	): Promise<AgentSecretAlternative[]> {
		const store = getAgentSecretStore(this.session.settings.getAgentDir());
		const cwd = this.session.cwd;
		const entries = await store.list();
		const offered: AgentSecretAlternative[] = [];
		for (const entry of entries) {
			if (entry.name === name) continue;
			if (entry.kind !== "secret") continue;
			if (delivery === "http" ? entry.delivery !== "http" : entry.delivery === "http") continue;
			if (!secretScopeIncludes(entry.scope, cwd)) continue;
			if (!secretBotIncludes(entry.bots, botId)) continue;
			if (!(await store.available(entry.name))) continue;
			offered.push({ name: entry.name, purpose: entry.purpose, reason: "available" });
		}
		if (delivery !== "http") {
			for (const entry of await directory.providerEntries()) {
				if (entry.name === name) continue;
				if (entry.kind !== "secret" || !entry.available) continue;
				if (!secretBotIncludes(entry.bots, botId)) continue;
				offered.push({
					name: entry.name,
					purpose: entry.title,
					reason: "available",
					source: {
						provider: entry.provider,
						label: entry.providerLabel,
						...(entry.vault ? { vault: entry.vault } : {}),
					},
					readOnly: true,
				});
			}
		}
		const ranked = rankByRelevance(
			offered,
			name,
			candidate => [
				{ text: candidate.name, weight: 4 },
				{ text: candidate.purpose, weight: 1 },
			],
			candidate => candidate.name,
		);
		return ranked.slice(0, 8);
	}

	#success(
		name: string,
		purpose: string,
		scope: SecretScope,
		delivery: SecretDelivery,
		status: RequestSecretDetails["status"],
		filePath: string,
		http?: SecretHttpConfig,
	): AgentToolResult<RequestSecretDetails> {
		const where = scope === "all" ? "" : " in this workspace";
		const envName = agentSecretEnvName(name);
		const details: RequestSecretDetails = {
			name,
			purpose,
			scope,
			delivery,
			status,
			...(delivery === "env" || delivery === "proxy"
				? { envName }
				: delivery === "file"
					? { filePath }
					: http
						? { http }
						: {}),
		};
		const text =
			delivery === "env"
				? `Secret ${name} is available to bash as $${envName}${where}. The value stays on this machine and is never returned to the model.`
				: delivery === "proxy"
					? `Secret ${name} is available to bash through the local credential proxy as $${envName}${where}. The env value is a per-command placeholder; put it in the auth header as usual and the proxy substitutes the real value only for allowlisted HTTPS host/path/method requests. The real value never reaches the shell or the model.`
					: delivery === "file"
						? `Secret ${name} is available as a file at ${filePath}${where}. Give that path to any command that reads one; the value stays on this machine and is never returned to the model.`
						: `Secret ${name} is available only through secret_request for ${(http?.origins ?? []).join(", ")}${where}. Call secret_request with name "${name}" and an https URL on one of those origins; only the local tool adds the value to the request header and the value is never returned to the model.`;
		return toolResult<RequestSecretDetails>(details).text(text).done();
	}
}
