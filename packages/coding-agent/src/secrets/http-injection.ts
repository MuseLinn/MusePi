/**
 * HTTP-injection policy for stored agent secrets (W503).
 *
 * An `http` secret never enters bash environments, child processes or files.
 * The only consumer is the local `secret_request` tool: it builds the auth
 * header here, refuses to send it anywhere outside the configured exact HTTPS
 * origins, and reads at most 1 MiB of response body. Validation is shared by
 * the store, `request_secret`, Vault `secret.set`, and the request tool so all
 * four agree on what an origin and a header configuration are.
 */

import type { SecretHttpConfig } from "@musepi/pi-wire";

export const MAX_HTTP_ORIGINS = 10;
export const MAX_HTTP_RESPONSE_BYTES = 1024 * 1024;
export const HTTP_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_HTTP_REDIRECTS = 5;

const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const ALLOWED_HTTP_KEYS = new Set(["scheme", "header", "username", "origins"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeOrigin(raw: unknown): string {
	if (typeof raw !== "string") {
		throw new Error("HTTP origin must be a string");
	}
	const trimmed = raw.trim();
	if (trimmed === "") throw new Error("HTTP origin must not be empty");
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error(`HTTP origin is not a valid URL: ${trimmed}`);
	}
	if (parsed.protocol !== "https:") {
		throw new Error(`HTTP origin must use https: ${trimmed}`);
	}
	if (parsed.username !== "" || parsed.password !== "") {
		throw new Error("HTTP origin must not contain credentials");
	}
	if (parsed.pathname !== "/" && parsed.pathname !== "") {
		throw new Error("HTTP origin must be an exact origin without a path");
	}
	if (parsed.search !== "" || parsed.hash !== "") {
		throw new Error("HTTP origin must not contain a query or fragment");
	}
	if (!parsed.hostname || parsed.hostname.includes("*")) {
		throw new Error("HTTP origin must name an exact host, not a wildcard");
	}
	return parsed.origin;
}

/** Validate and canonicalize one HTTP-injection configuration. */
export function normalizeSecretHttpConfig(raw: unknown): SecretHttpConfig {
	if (!isRecord(raw)) throw new Error("http configuration must be an object");
	const unknownKeys = Object.keys(raw).filter(key => !ALLOWED_HTTP_KEYS.has(key));
	if (unknownKeys.length > 0) {
		throw new Error(`http configuration has unknown field(s): ${unknownKeys.join(", ")}`);
	}
	const scheme = raw.scheme;
	if (scheme !== "bearer" && scheme !== "header" && scheme !== "basic") {
		throw new Error('http.scheme must be "bearer", "header" or "basic"');
	}
	const rawHeader = raw.header;
	const rawUsername = raw.username;
	if (rawHeader !== undefined && rawHeader !== null && typeof rawHeader !== "string") {
		throw new Error("http.header must be a string");
	}
	if (rawUsername !== undefined && rawUsername !== null && typeof rawUsername !== "string") {
		throw new Error("http.username must be a string");
	}
	const header = typeof rawHeader === "string" ? rawHeader.trim() : "";
	const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
	if (scheme === "header") {
		if (header === "" || !HEADER_NAME_RE.test(header)) {
			throw new Error('http.header must be a valid HTTP header name for the "header" scheme');
		}
		if (username !== "") throw new Error('http.username is only valid for the "basic" scheme');
	} else {
		if (header !== "") throw new Error('http.header is only valid for the "header" scheme');
		if (scheme === "basic") {
			if (username === "") throw new Error('http.username is required for the "basic" scheme');
		} else if (username !== "") {
			throw new Error('http.username is only valid for the "basic" scheme');
		}
	}
	if (!Array.isArray(raw.origins)) {
		throw new Error("http.origins must be an array of 1 to 10 exact https origins");
	}
	const origins: string[] = [];
	const seen = new Set<string>();
	for (const candidate of raw.origins) {
		const origin = normalizeOrigin(candidate);
		if (seen.has(origin)) continue;
		seen.add(origin);
		origins.push(origin);
	}
	if (origins.length < 1 || origins.length > MAX_HTTP_ORIGINS) {
		throw new Error(`http.origins must contain 1 to ${MAX_HTTP_ORIGINS} unique https origins`);
	}
	return {
		scheme,
		...(scheme === "header" ? { header } : {}),
		...(scheme === "basic" ? { username } : {}),
		origins,
	};
}

/** Whether a URL is allowed by this entry's exact-origin whitelist. */
export function isAllowedSecretHttpUrl(rawUrl: unknown, origins: readonly string[]): URL {
	if (typeof rawUrl !== "string") throw new Error("url must be a string");
	const trimmed = rawUrl.trim();
	if (trimmed === "") throw new Error("url must not be empty");
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error("url is not a valid URL");
	}
	if (url.protocol !== "https:") throw new Error("url must use https");
	if (url.username !== "" || url.password !== "") throw new Error("url must not contain credentials");
	if (!origins.includes(url.origin)) {
		throw new Error(`url origin ${url.origin} is not allowed for this secret`);
	}
	return url;
}

function validateHeaderRecord(raw: unknown): Record<string, string> {
	if (raw === undefined || raw === null) return {};
	if (!isRecord(raw)) throw new Error("headers must be an object mapping header names to strings");
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(raw)) {
		if (!HEADER_NAME_RE.test(name)) throw new Error(`Invalid request header name: ${name}`);
		if (typeof value !== "string") throw new Error(`Request header ${name} must be a string`);
		if (/[\r\n]/u.test(value)) throw new Error(`Request header ${name} must not contain a newline`);
		headers[name] = value;
	}
	return headers;
}

/**
 * Inject the stored value for `config` into a copy of caller headers.
 *
 * Rejects any caller header whose case-insensitive name collides with the
 * authentication header: letting a model overwrite Authorization with a
 * caller-supplied value would both break the credential and blur who owns it.
 */
export function injectSecretHttpAuth(
	config: SecretHttpConfig,
	value: string,
	rawHeaders?: unknown,
): { headers: Record<string, string>; authHeader: string } {
	const headers = validateHeaderRecord(rawHeaders);
	const authHeader = config.scheme === "header" ? (config.header ?? "") : "Authorization";
	if (authHeader === "" || !HEADER_NAME_RE.test(authHeader)) {
		throw new Error("Stored HTTP secret has an invalid authentication header configuration");
	}
	const authLower = authHeader.toLowerCase();
	for (const name of Object.keys(headers)) {
		if (name.toLowerCase() === authLower) {
			throw new Error(`Caller headers must not override the authentication header ${authHeader}`);
		}
	}
	switch (config.scheme) {
		case "bearer":
			headers[authHeader] = `Bearer ${value}`;
			break;
		case "header":
			headers[authHeader] = value;
			break;
		case "basic":
			if (typeof config.username !== "string" || config.username.trim() === "") {
				throw new Error("Stored HTTP secret is missing the Basic username");
			}
			headers[authHeader] = `Basic ${Buffer.from(`${config.username}:${value}`, "utf8").toString("base64")}`;
			break;
	}
	return { headers, authHeader };
}

export interface SecretHttpRequestInput {
	url: string;
	method?: string;
	headers?: unknown;
	body?: string;
}

export interface SecretHttpResponse {
	status: number;
	statusText: string;
	method: string;
	url: string;
	redirects: number;
	body: string;
	bytes: number;
	truncated: boolean;
}

export interface SecretHttpRequestOptions {
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	maxBytes?: number;
	maxRedirects?: number;
}

async function readLimitedBody(
	response: Response,
	limit: number,
): Promise<{ body: string; bytes: number; truncated: boolean }> {
	const body = (response as Response & { body?: ReadableStream<Uint8Array> | null }).body;
	if (body && typeof body.getReader === "function") {
		const reader = body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		let truncated = false;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value || value.byteLength === 0) continue;
				const remaining = limit - total;
				if (value.byteLength > remaining) {
					if (remaining > 0) chunks.push(value.subarray(0, remaining));
					total = limit;
					truncated = true;
					try {
						await reader.cancel();
					} catch {
						// The stream may already be closed; the truncation stands.
					}
					break;
				}
				chunks.push(value);
				total += value.byteLength;
			}
		} finally {
			try {
				reader.releaseLock();
			} catch {
				// Ignore already released locks.
			}
		}
		const merged = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			merged.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return { body: new TextDecoder().decode(merged), bytes: offset, truncated };
	}
	const text = typeof response.text === "function" ? await response.text() : "";
	const encoded = new TextEncoder().encode(text);
	if (encoded.byteLength > limit) {
		return { body: new TextDecoder().decode(encoded.subarray(0, limit)), bytes: limit, truncated: true };
	}
	return { body: text, bytes: encoded.byteLength, truncated: false };
}

function normalizeMethod(raw: unknown): string {
	if (raw === undefined || raw === null || raw === "") return "GET";
	if (typeof raw !== "string") throw new Error("method must be a string");
	const method = raw.trim().toUpperCase();
	if (!ALLOWED_METHODS.has(method)) {
		throw new Error("method must be GET, POST, PUT, PATCH, DELETE or HEAD");
	}
	return method;
}

/**
 * Perform one authenticated HTTPS request with a stored `http` secret.
 *
 * Redirects are followed manually only when they stay on the initial origin,
 * at most five hops. The auth header is built only here; the returned object
 * carries no request headers and no secret value.
 */
export async function performSecretHttpRequest(
	config: SecretHttpConfig,
	value: string,
	input: SecretHttpRequestInput,
	options: SecretHttpRequestOptions = {},
): Promise<SecretHttpResponse> {
	if (!isRecord(input)) throw new Error("secret_request parameters must be an object");
	const initial = isAllowedSecretHttpUrl(input.url, config.origins);
	let method = normalizeMethod(input.method);
	let body = input.body;
	if (body !== undefined && typeof body !== "string") throw new Error("body must be a string");
	if (body !== undefined && (method === "GET" || method === "HEAD")) {
		throw new Error(`body is not allowed with ${method}`);
	}
	const { headers } = injectSecretHttpAuth(config, value, input.headers);
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	if (typeof fetchImpl !== "function") throw new Error("HTTP requests are unavailable in this runtime");
	const timeoutMs = options.timeoutMs ?? HTTP_REQUEST_TIMEOUT_MS;
	const maxBytes = options.maxBytes ?? MAX_HTTP_RESPONSE_BYTES;
	const maxRedirects = options.maxRedirects ?? MAX_HTTP_REDIRECTS;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	const initialOrigin = initial.origin;
	let current = initial;
	let redirects = 0;
	let response: Response;
	try {
		for (;;) {
			try {
				response = await fetchImpl(current.toString(), {
					method,
					headers,
					...(body === undefined ? {} : { body }),
					redirect: "manual",
					signal: controller.signal,
				});
			} catch (error) {
				if (controller.signal.aborted) {
					throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
				}
				throw new Error(`Request failed: ${error instanceof Error ? error.message : String(error)}`);
			}
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers?.get?.("location") ?? null;
				if (location) {
					if (redirects >= maxRedirects) {
						throw new Error(`Too many redirects (max ${maxRedirects})`);
					}
					let next: URL;
					try {
						next = new URL(location, current);
					} catch {
						throw new Error("Redirect location is not a valid URL");
					}
					if (next.protocol !== "https:") throw new Error("Refusing redirect to a non-https URL");
					if (next.username !== "" || next.password !== "") {
						throw new Error("Refusing redirect with credentials");
					}
					if (next.origin !== initialOrigin) {
						throw new Error(`Refusing cross-origin redirect to ${next.origin}`);
					}
					try {
						await response.body?.cancel();
					} catch {
						// A redirect body is irrelevant; cancellation is best effort.
					}
					redirects += 1;
					if (
						response.status === 303 ||
						((response.status === 301 || response.status === 302) && method === "POST")
					) {
						method = "GET";
						body = undefined;
					}
					current = next;
					continue;
				}
			}
			break;
		}
		const read = await readLimitedBody(response, maxBytes);
		return {
			status: response.status,
			statusText: response.statusText ?? "",
			method,
			url: current.toString(),
			redirects,
			body: read.body,
			bytes: read.bytes,
			truncated: read.truncated,
		};
	} finally {
		clearTimeout(timer);
	}
}
