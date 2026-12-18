/**
 * `secret_request` — call an HTTPS endpoint with a stored HTTP-injection
 * secret. The value is decrypted only inside this local tool, placed in the
 * configured auth header for an allow-listed exact origin, and never returned
 * in the result, headers, transcript or provider context. Redirects are
 * followed only on the same origin (max five hops); responses are bounded to
 * 1 MiB and redacted through the stored-secret redactor.
 */

import { type as arkType } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import secretRequestDescription from "../prompts/tools/secret-request.md" with { type: "text" };
import { redactAgentSecretText } from "../secrets/agent-runtime";
import {
	getAgentSecretStore,
	secretBotIncludes,
	secretScopeIncludes,
	validateSecretName,
} from "../secrets/agent-store";
import { getSecretDirectory, type SecretDirectory } from "../secrets/directory";
import {
	HTTP_REQUEST_TIMEOUT_MS,
	MAX_HTTP_REDIRECTS,
	MAX_HTTP_RESPONSE_BYTES,
	performSecretHttpRequest,
	type SecretHttpResponse,
} from "../secrets/http-injection";
import type { ToolSession } from ".";
import { ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";

const secretRequestSchema = arkType({
	name: arkType("string").describe("stored HTTP-injection secret name, e.g. GITHUB_TOKEN"),
	url: arkType("string").describe("https URL on an origin allowed by that secret's HTTP configuration"),
	"method?": arkType("string").describe("GET (default), POST, PUT, PATCH, DELETE or HEAD"),
	"headers?": arkType("object").describe("optional request headers; must not override the injected auth header"),
	"body?": arkType("string").describe("optional request body text (not allowed with GET or HEAD)"),
});

type SecretRequestParams = typeof secretRequestSchema.infer;

export interface SecretRequestDetails {
	name: string;
	delivery: "http";
	method: string;
	url: string;
	status: number;
	statusText?: string;
	redirects: number;
	truncated: boolean;
	bytes: number;
	meta?: import("./output-meta").OutputMeta;
}

export interface SecretRequestToolOptions {
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	maxBytes?: number;
	maxRedirects?: number;
}

export class SecretRequestTool implements AgentTool<typeof secretRequestSchema, SecretRequestDetails> {
	readonly name = "secret_request";
	readonly approval = "read" as const;
	readonly label = "Secret request";
	readonly summary = "Call an HTTPS endpoint with a stored HTTP-injection secret; headers and value never return";
	readonly description = secretRequestDescription.trim();
	readonly parameters = secretRequestSchema;
	readonly strict = true;

	constructor(
		private readonly session: ToolSession,
		private readonly options: SecretRequestToolOptions = {},
	) {}

	async execute(_toolCallId: string, params: SecretRequestParams): Promise<AgentToolResult<SecretRequestDetails>> {
		const name = validateSecretName(params.name);
		const agentDir = this.session.settings.getAgentDir();
		const store = getAgentSecretStore(agentDir);
		const entry = await store.getEntry(name);
		if (!entry) {
			const directory =
				(this.session as unknown as { secretDirectory?: SecretDirectory }).secretDirectory ??
				getSecretDirectory(agentDir);
			if (await directory.isProviderEntry(name)) {
				throw new ToolError(
					`${name} is a read-only external provider entry and has no HTTP-injection configuration. Use request_secret with delivery "env" or "file" for provider entries, or save a local HTTP-injection secret.`,
				);
			}
			throw new ToolError(
				`No stored secret named ${name}. Use request_secret with delivery "http" first, or pick an existing name from list_secrets.`,
			);
		}
		if (entry.kind === "login") {
			throw new ToolError(`${name} is a saved login; use browser fill_login instead of secret_request.`);
		}
		if (entry.delivery !== "http") {
			throw new ToolError(
				`Secret ${name} is not configured for HTTP injection (delivery: ${entry.delivery}). Use request_secret with delivery "http" or use its ${entry.delivery} delivery directly.`,
			);
		}
		if (!entry.http) {
			throw new ToolError(`Secret ${name} has no valid HTTP-injection configuration.`);
		}
		if (!secretScopeIncludes(entry.scope, this.session.cwd)) {
			throw new ToolError(
				`Secret ${name} is not allowed in this workspace. Ask with request_secret to extend its scope.`,
			);
		}
		const botId = this.session.botId?.trim() || undefined;
		if (!secretBotIncludes(entry.bots, botId)) {
			throw new ToolError(
				`Secret ${name} is not granted to this bot. Ask with request_secret to allow it for this bot.`,
			);
		}
		if (!(await store.available(name))) {
			throw new ToolError(`Secret ${name} is unavailable (the vault is locked or the value cannot be read).`);
		}
		const value = await store.getValue(name);
		if (value === undefined) {
			throw new ToolError(`Secret ${name} is unavailable (the vault is locked or the value cannot be read).`);
		}
		let result: SecretHttpResponse;
		try {
			result = await performSecretHttpRequest(
				entry.http,
				value,
				{
					url: params.url,
					...(params.method === undefined ? {} : { method: params.method }),
					...(params.headers === undefined ? {} : { headers: params.headers }),
					...(params.body === undefined ? {} : { body: params.body }),
				},
				{
					...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
					timeoutMs: this.options.timeoutMs ?? HTTP_REQUEST_TIMEOUT_MS,
					maxBytes: this.options.maxBytes ?? MAX_HTTP_RESPONSE_BYTES,
					maxRedirects: this.options.maxRedirects ?? MAX_HTTP_REDIRECTS,
				},
			);
		} catch (error) {
			throw error instanceof ToolError
				? error
				: new ToolError(error instanceof Error ? error.message : String(error));
		}
		const body = await redactAgentSecretText(agentDir, result.body);
		await store.touch(name).catch(() => {});
		const details: SecretRequestDetails = {
			name,
			delivery: "http",
			method: result.method,
			url: result.url,
			status: result.status,
			...(result.statusText ? { statusText: result.statusText } : {}),
			redirects: result.redirects,
			truncated: result.truncated,
			bytes: result.bytes,
		};
		const lines = [
			`HTTP ${result.status}${result.statusText ? ` ${result.statusText}` : ""} · ${result.method} ${result.url}`,
		];
		if (result.redirects > 0) {
			lines.push(`Followed ${result.redirects} same-origin redirect${result.redirects === 1 ? "" : "s"}.`);
		}
		if (body.length > 0) lines.push("", body);
		if (result.truncated) {
			lines.push("", `[response body truncated at ${Math.round(MAX_HTTP_RESPONSE_BYTES / (1024 * 1024))} MiB]`);
		}
		return toolResult<SecretRequestDetails>(details).text(lines.join("\n")).done();
	}
}
