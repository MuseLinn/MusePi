/**
 * `request_login` — the agent needs to sign in to a website and must not be
 * given the password.
 *
 * The card collects the site, username, password and an optional 2FA setup key;
 * the daemon stores them as a `login` entry. Read-only external provider
 * logins also match by site/host and can be picked on the card (allow records
 * only this bot's grant). Afterwards the browser tool fills the form itself
 * (`action: "fill_login"`), reading provider login material only at fill time,
 * so passwords and one-time codes never enter the transcript, results or a
 * provider request.
 */

import { type as arkType } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { botNameForListing } from "../bots/store";
import type { ExtensionUIContext } from "../extensibility/extensions/types";
import requestLoginDescription from "../prompts/tools/request-login.md" with { type: "text" };
import {
	type AgentSecretAlternative,
	type AgentSecretAnswer,
	type AgentSecretRequest,
	type AgentSecretUIContext,
	getAgentSecretStore,
	MAX_LOGIN_EXTRA_FIELDS,
	normalizeLoginAlsoOn,
	secretBotIncludes,
	secretScopeIncludes,
	validateLoginFieldLabel,
	validateSecretName,
} from "../secrets/agent-store";
import { getSecretDirectory, providerCardHint, type SecretDirectory } from "../secrets/directory";
import { rankByRelevance } from "../secrets/relevance";
import type { ToolSession } from ".";
import { ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";

const requestLoginSchema = arkType({
	name: arkType("string").describe("name for this login in A-Z, 0-9 and _, e.g. ACME_PORTAL"),
	site: arkType("string").describe("the site to sign in to, e.g. example.com"),
	purpose: arkType("string").describe("one line explaining what you are doing on that site"),
	extraFields: arkType("string[]")
		.describe('optional extra form fields the login should collect, by label (at most 6), e.g. ["Account ID"]')
		.optional(),
	alsoOn: arkType("string[]")
		.describe(
			'optional extra exact https origins this login also fills on (at most 10), e.g. ["https://accounts.example.com"]',
		)
		.optional(),
});

type RequestLoginParams = typeof requestLoginSchema.infer;

export interface RequestLoginDetails {
	name: string;
	site: string;
	status: "available" | "saved" | "cancelled";
	/** The tool that will use it; the agent never receives a password. */
	fillWith: "browser";
	meta?: import("./output-meta").OutputMeta;
}

/** Validate the requested extra-field labels: trimmed, unique, not a built-in field. */
function requestedExtraFields(raw: unknown): Array<{ label: string; hidden: boolean }> {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw)) throw new ToolError("extraFields must be a list of field labels");
	if (raw.length > MAX_LOGIN_EXTRA_FIELDS) {
		throw new ToolError(`extraFields accepts at most ${MAX_LOGIN_EXTRA_FIELDS} labels`);
	}
	const out: Array<{ label: string; hidden: boolean }> = [];
	const seen = new Set<string>();
	for (const item of raw) {
		let label: string;
		try {
			label = validateLoginFieldLabel(item);
		} catch (error) {
			throw new ToolError(error instanceof Error ? error.message : String(error));
		}
		const key = label.toLowerCase();
		if (seen.has(key)) throw new ToolError(`Duplicate extra field label "${label}"`);
		seen.add(key);
		out.push({ label, hidden: true });
	}
	return out;
}

/** Validate the extra origins: https only, normalised to exact origins, at most 10. */
function requestedAlsoOn(raw: unknown, site: string): string[] {
	if (raw === undefined || raw === null) return [];
	try {
		return normalizeLoginAlsoOn(raw, site);
	} catch (error) {
		throw new ToolError(error instanceof Error ? error.message : String(error));
	}
}

export class RequestLoginTool implements AgentTool<typeof requestLoginSchema, RequestLoginDetails> {
	readonly name = "request_login";
	readonly approval = "read" as const;
	readonly label = "Request login";
	readonly summary = "Ask the user to save a website sign-in; only the name comes back";
	readonly description = requestLoginDescription.trim();
	readonly parameters = requestLoginSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	#directory(agentDir: string): SecretDirectory {
		return (
			(this.session as unknown as { secretDirectory?: SecretDirectory }).secretDirectory ??
			getSecretDirectory(agentDir)
		);
	}

	async #verifyLogin(
		directory: SecretDirectory,
		store: ReturnType<typeof getAgentSecretStore>,
		effective: string,
		requestedSite: string,
		cwd: string,
		botId: string | undefined,
		status: "available" | "saved",
	): Promise<AgentToolResult<RequestLoginDetails>> {
		const providerEntry = await directory.providerEntry(effective);
		if (providerEntry) {
			if (providerEntry.kind !== "login") {
				throw new ToolError(`The provider entry ${effective} is not a login.`);
			}
			const problem = directory.providerEntryProblem(providerEntry);
			if (problem) throw new ToolError(problem);
			if (!secretBotIncludes(providerEntry.bots, botId)) {
				throw new ToolError(`The login ${effective} is not granted to this bot.`);
			}
			return this.#done(effective, providerEntry.login?.site ?? requestedSite, status);
		}
		const entry = await store.getEntry(effective);
		if (!entry || !(await store.available(effective))) {
			throw new ToolError(`The login ${effective} was not saved or is unreadable; the vault may be locked.`);
		}
		if (!secretScopeIncludes(entry.scope, cwd)) {
			throw new ToolError(`The login ${effective} is not allowed in this workspace.`);
		}
		if (!secretBotIncludes(entry.bots, botId)) {
			throw new ToolError(`The login ${effective} is not granted to this bot.`);
		}
		return this.#done(effective, entry.login?.site ?? requestedSite, status);
	}

	async execute(_toolCallId: string, params: RequestLoginParams): Promise<AgentToolResult<RequestLoginDetails>> {
		const name = validateSecretName(params.name);
		const purpose = params.purpose.trim();
		if (purpose.length === 0) throw new ToolError("Purpose must not be empty");
		const site = params.site.trim().toLowerCase();
		if (site === "") throw new ToolError("site must not be empty");
		const extraFields = requestedExtraFields(params.extraFields);
		const alsoOn = requestedAlsoOn(params.alsoOn, site);

		const agentDir = this.session.settings.getAgentDir();
		const store = getAgentSecretStore(agentDir);
		const directory = this.#directory(agentDir);
		const cwd = this.session.cwd;
		// The bot this session acts for, if any; subagents inherit it from their
		// parent. A user's own session has none and is never restricted.
		const botId = this.session.botId?.trim() || undefined;
		const botName = botId ? (botNameForListing(botId, agentDir) ?? undefined) : undefined;

		// A login that already covers this site and workspace and is granted to
		// this bot answers without a card, whatever name it carries: the name the
		// agent picked is a label, not the identity of the credential. Filling is
		// not a second use of the value either, so the earlier save stands.
		const candidates = await store.loginsForHost(site);
		const readable = [];
		for (const candidate of candidates) {
			if (await store.available(candidate.name)) readable.push(candidate);
		}
		for (const candidate of readable) {
			if (!secretScopeIncludes(candidate.scope, cwd)) continue;
			if (!secretBotIncludes(candidate.bots, botId)) continue;
			return this.#done(candidate.name, candidate.login?.site ?? site, "available");
		}

		// Read-only external provider logins matching this site/host. Only the
		// metadata snapshot is inspected; material is read at fill_login time.
		const providerCandidates = await directory.providerLoginCandidatesForHost(site);
		const providerReadable = providerCandidates.filter(candidate => candidate.available);
		for (const candidate of providerReadable) {
			if (!secretBotIncludes(candidate.bots, botId)) continue;
			return this.#done(candidate.name, candidate.login?.site ?? site, "available");
		}

		const ui = this.session.uiContext as (ExtensionUIContext & AgentSecretUIContext) | undefined;
		if (!ui?.requestSecret) {
			// A provider login that exists but is locked/unavailable gets the
			// provider's fixed reason instead of a generic "no host UI" error.
			if (providerCandidates.length > 0 && providerReadable.length === 0) {
				const first = providerCandidates[0]!;
				const problem = directory.providerEntryProblem(first);
				if (problem) throw new ToolError(problem);
			}
			throw new ToolError(
				"This host cannot collect a login interactively. Add one from Settings → Vault, then call this again.",
			);
		}

		// A readable local login for this site that is only blocked by workspace
		// scope or the bot grant gets the allow card — the user grants it instead
		// of retyping a password the vault already holds.
		if (readable.length > 0) {
			const target = readable[0]!;
			const alternatives = rankByRelevance(
				readable
					.filter(candidate => candidate.name !== target.name)
					.map(candidate => ({
						name: candidate.name,
						purpose: candidate.purpose,
						site: candidate.login?.site,
						username: candidate.login?.username,
						reason: "same-site" as const,
					})),
				`${name} ${site}`,
				candidate => [
					{ text: candidate.name, weight: 4 },
					{ text: candidate.username, weight: 2 },
					{ text: candidate.site, weight: 1 },
					{ text: candidate.purpose, weight: 1 },
				],
				candidate => candidate.name,
			).slice(0, 8);
			const request: AgentSecretRequest = {
				name: target.name,
				purpose,
				kind: "allow",
				site: target.login?.site ?? site,
				workspace: cwd,
				...(botId ? { botId } : {}),
				...(botName ? { botName } : {}),
				...(alternatives.length > 0 ? { alternatives } : {}),
			};
			const answer: AgentSecretAnswer | undefined = await ui.requestSecret(request);
			if (!answer || answer.action === "cancel") {
				return toolResult<RequestLoginDetails>({
					name: target.name,
					site: target.login?.site ?? site,
					status: "cancelled",
					fillWith: "browser",
				})
					.text(`The user did not allow the saved login ${target.name} for ${site}. Nothing was changed.`)
					.done();
			}
			const effective = answer.picked && answer.picked !== "" ? answer.picked : target.name;
			return await this.#verifyLogin(directory, store, effective, site, cwd, botId, "available");
		}

		// A readable provider login restricted to other bots: allow card adds only
		// the asking bot to that provider item; no local value is minted.
		if (providerCandidates.length > 0) {
			if (providerReadable.length === 0) {
				const first = providerCandidates[0]!;
				const problem = directory.providerEntryProblem(first);
				throw new ToolError(problem ?? `The provider login ${first.name} is not readable right now.`);
			}
			const target = providerReadable[0]!;
			const alternatives = providerReadable
				.filter(candidate => candidate.name !== target.name && secretBotIncludes(candidate.bots, botId))
				.map(candidate => ({
					name: candidate.name,
					purpose: candidate.title,
					site: candidate.login?.site,
					username: candidate.login?.username,
					reason: "same-site" as const,
					source: {
						provider: candidate.provider,
						label: candidate.providerLabel,
						...(candidate.vault ? { vault: candidate.vault } : {}),
					},
					readOnly: true,
				}));
			// Other readable provider logins not yet granted also stay visible as
			// restricted choices? Only already-authorized alternatives are offered.
			const request: AgentSecretRequest = {
				name: target.name,
				purpose,
				kind: "allow",
				site: target.login?.site ?? site,
				workspace: cwd,
				...(botId ? { botId } : {}),
				...(botName ? { botName } : {}),
				...(alternatives.length > 0 ? { alternatives } : {}),
			};
			const answer: AgentSecretAnswer | undefined = await ui.requestSecret(request);
			if (!answer || answer.action === "cancel") {
				return toolResult<RequestLoginDetails>({
					name: target.name,
					site: target.login?.site ?? site,
					status: "cancelled",
					fillWith: "browser",
				})
					.text(`The user did not allow the provider login ${target.name} for ${site}. Nothing was changed.`)
					.done();
			}
			const effective = answer.picked && answer.picked !== "" ? answer.picked : target.name;
			return await this.#verifyLogin(directory, store, effective, site, cwd, botId, "available");
		}

		// Other logins for this site are offered too: local saved logins plus
		// readable provider logins granted to this bot, ranked together with
		// labels so the card shows where each one lives. The password is never
		// read here.
		const offered: AgentSecretAlternative[] = [];
		for (const candidate of candidates) {
			if (candidate.name === name) continue;
			if (!secretScopeIncludes(candidate.scope, cwd)) continue;
			if (!secretBotIncludes(candidate.bots, botId)) continue;
			if (!candidate.login) continue;
			offered.push({
				name: candidate.name,
				purpose: candidate.purpose,
				site: candidate.login.site,
				username: candidate.login.username,
				reason: "same-site",
			});
		}
		for (const candidate of providerReadable) {
			if (candidate.name === name) continue;
			if (!secretBotIncludes(candidate.bots, botId)) continue;
			offered.push({
				name: candidate.name,
				purpose: candidate.title,
				site: candidate.login?.site,
				username: candidate.login?.username,
				reason: "same-site",
				source: {
					provider: candidate.provider,
					label: candidate.providerLabel,
					...(candidate.vault ? { vault: candidate.vault } : {}),
				},
				readOnly: true,
			});
		}
		const alternatives = rankByRelevance(
			offered,
			`${name} ${site}`,
			candidate => [
				{ text: candidate.name, weight: 4 },
				{ text: candidate.username, weight: 2 },
				{ text: candidate.site, weight: 1 },
				{ text: candidate.purpose, weight: 1 },
			],
			candidate => candidate.name,
		).slice(0, 8);
		const providerHint =
			alternatives.length > 0 ? undefined : providerCardHint(await directory.providerStatuses(), false);
		const request: AgentSecretRequest = {
			name,
			purpose,
			kind: "login",
			site,
			workspace: cwd,
			...(botId ? { botId } : {}),
			...(botName ? { botName } : {}),
			...(extraFields.length > 0 ? { extraFields } : {}),
			...(alsoOn.length > 0 ? { alsoOn } : {}),
			...(providerHint ? { providerHint } : {}),
			...(alternatives.length > 0 ? { alternatives } : {}),
		};
		const answer: AgentSecretAnswer | undefined = await ui.requestSecret(request);
		if (!answer || answer.action === "cancel") {
			return toolResult<RequestLoginDetails>({
				name,
				site,
				status: "cancelled",
				fillWith: "browser",
			})
				.text(`The user did not save a login for ${site}. Nothing was stored.`)
				.done();
		}
		// A pick identifies an existing login by name; that is the one to fill.
		if (answer.picked && answer.picked !== "") {
			return await this.#verifyLogin(directory, store, answer.picked, site, cwd, botId, "available");
		}
		if (answer.action === "allow") {
			// The card extended this workspace's access to an existing entry.
			return await this.#verifyLogin(directory, store, name, site, cwd, botId, "available");
		}
		if (await directory.isProviderEntry(name)) {
			return await this.#verifyLogin(directory, store, name, site, cwd, botId, "available");
		}
		const savedEntry = await store.getEntry(name);
		if (savedEntry && !secretBotIncludes(savedEntry.bots, botId)) {
			throw new ToolError(`The login ${name} is not granted to this bot.`);
		}
		return this.#done(name, site, "saved");
	}

	#done(name: string, site: string, status: "available" | "saved"): AgentToolResult<RequestLoginDetails> {
		return toolResult<RequestLoginDetails>({ name, site, status, fillWith: "browser" })
			.text(
				status === "saved"
					? `Saved a login for ${site} as ${name}. Sign in with the browser tool: action "fill_login", login "${name}". You will not see the password or any 2FA code.`
					: `${name} already has a login for ${site}. Use the browser tool: action "fill_login", login "${name}".`,
			)
			.done();
	}
}
