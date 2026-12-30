/**
 * Bot webhook server — the loopback HTTP trigger surface for routines.
 *
 * Two routes (POST only), both bound to 127.0.0.1 by default; public
 * reachability is the person's own tunnel (cloudflared/ngrok), never a
 * built-in relay:
 * - `POST /api/v1/bots/:botId/webhook` — generic deliveries, authenticated
 *   by per-bot bearer token or a Standard-Webhooks/Svix signature.
 * - `POST /api/v1/bots/:botId/github` — GitHub deliveries, authenticated
 *   by `X-Hub-Signature-256` HMAC over the raw body.
 *
 * Caliber follows rakazo's webhook surface, reimplemented here:
 * - Body size is bounded (64 KiB) BEFORE any bot lookup, so the 413 does
 *   not reveal which bots exist.
 * - Missing bot, missing secret and bad credentials all answer the same
 *   401 body — bot ids are not enumerable through this surface.
 * - Deliveries are matched against the bot's enabled routines of the
 *   matching trigger kind, narrowed first and capped at 5.
 * - Idempotency: signed deliveries dedupe on the signature-covered id;
 *   bearer deliveries on idempotency headers (then byte-identical body);
 *   GitHub deliveries on the full decoded body (the signature covers only
 *   the body). The dedupe set persists under `<agentDir>/webhook-seen.json`
 *   (bounded, 10-minute TTL, expired entries pruned) so a daemon restart
 *   does not re-fire a redelivery.
 * - `GET /api/v1/health` answers `{ok:true}` on the loopback listener so a
 *   tunnel can be checked end to end (see docs/bot-lane.md).
 * - No match answers `{ok:true, ignored:true}` so senders do not retry.
 *
 * The secret is read fresh from the bot's sidecar file per delivery, so a
 * rotation takes effect on the very next request — there is no cache to
 * race (the minimal rotation protection for a single-file store).
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getBotWebhookPortFile, logger } from "@musepi/pi-utils";
import { readBot, readBotWebhookSecret } from "../bots/store";
import type { InboundEventLike } from "./crons";
import { InboundSeenStore } from "./inbound-seen";

export const WEBHOOK_MAX_BODY_BYTES = 64 * 1024;
const WORKBENCH_WEBHOOK_SECRET_FILE = "workbench-webhook-secret";

/** Read the workbench-scoped webhook secret (for non-bot tasks in the task center). */
export function readWorkbenchWebhookSecret(agentDir: string): string | null {
	try {
		const secret = readFileSync(join(agentDir, WORKBENCH_WEBHOOK_SECRET_FILE), "utf8").trim();
		return secret || null;
	} catch {
		return null;
	}
}

/** Issue/rotate the workbench-scoped webhook secret. */
export function rotateWorkbenchWebhookSecret(agentDir: string): string {
	const secret = `wh_${randomBytes(24).toString("base64url")}`;
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, WORKBENCH_WEBHOOK_SECRET_FILE), `${secret}\n`, { encoding: "utf8", mode: 0o600 });
	return secret;
}

/** Revoke the workbench-scoped webhook secret (idempotent). */
export function revokeWorkbenchWebhookSecret(agentDir: string): void {
	try {
		rmSync(join(agentDir, WORKBENCH_WEBHOOK_SECRET_FILE), { force: true });
	} catch {
		// Already gone
	}
}
export const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

function timingSafeStringEqual(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

/** `Authorization: Bearer <secret>` with a timing-safe compare. */
export function hasValidBearerToken(header: string | undefined, secret: string): boolean {
	if (!header?.startsWith("Bearer ")) return false;
	return timingSafeStringEqual(header.slice("Bearer ".length).trim(), secret);
}

/**
 * Standard Webhooks signature: `v1,<base64 HMAC-SHA256("{id}.{timestamp}.{body}")>`
 * keyed with the secret's own bytes. Any listed `v1,` signature may match
 * (senders rotate keys); timestamps outside ±5 minutes fail.
 */
export function hasValidWebhookSignature(
	headers: { id: string | undefined; timestamp: string | undefined; signature: string | undefined },
	secret: string,
	raw: Uint8Array,
	nowMs: number = Date.now(),
): boolean {
	const { id, timestamp, signature } = headers;
	if (!id || !timestamp || !signature) return false;
	if (!/^\d{1,12}$/.test(timestamp)) return false;
	const age = Math.abs(Math.floor(nowMs / 1000) - Number(timestamp));
	if (age > WEBHOOK_SIGNATURE_TOLERANCE_SECONDS) return false;
	const hmacKey = secret.startsWith("whsec_") ? Buffer.from(secret.slice("whsec_".length), "base64") : secret;
	const expected = createHmac("sha256", hmacKey).update(`${id}.${timestamp}.`).update(raw).digest();
	let valid = false;
	for (const entry of signature.split(" ")) {
		if (!entry.startsWith("v1,")) continue;
		const candidate = Buffer.from(entry.slice(3), "base64");
		if (candidate.byteLength === expected.byteLength && timingSafeEqual(candidate, expected)) valid = true;
	}
	return valid;
}

/** GitHub `X-Hub-Signature-256`: `sha256=<hex HMAC-SHA256(secret, raw body)>`. */
export function hasValidGithubSignature(signature: string | undefined, secret: string, raw: Uint8Array): boolean {
	if (!signature || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
	const expected = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
	return timingSafeStringEqual(signature, expected);
}

const GITHUB_EVENT_NAMES = new Set([
	"check_run",
	"check_suite",
	"create",
	"delete",
	"deployment",
	"deployment_status",
	"discussion",
	"discussion_comment",
	"issue_comment",
	"issues",
	"merge_group",
	"ping",
	"pull_request",
	"pull_request_review",
	"pull_request_review_comment",
	"push",
	"release",
	"repository",
	"repository_dispatch",
	"status",
	"workflow_dispatch",
	"workflow_job",
	"workflow_run",
]);

/** The GitHub event name for matching; unlisted names read as plain "event"
 *  (rakazo caliber: verified deliveries outside the list still process). */
export function githubEventName(header: string | undefined): string {
	const value = header?.trim() ?? "";
	return GITHUB_EVENT_NAMES.has(value) ? value : "event";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function textOf(value: unknown): string | undefined {
	return typeof value === "string" && value ? value : undefined;
}

function safeInteger(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function safeSha(value: unknown): string | undefined {
	return typeof value === "string" && /^[0-9a-f]{7,64}$/i.test(value) ? value : undefined;
}

export function parseWebhookPayload(raw: string, contentType: string | undefined): Record<string, unknown> {
	const trimmed = raw.trim();
	if (!trimmed) return {};
	const looksJson = contentType?.includes("application/json") || trimmed.startsWith("{") || trimmed.startsWith("[");
	if (looksJson) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
			return { data: parsed };
		} catch {
			return { text: trimmed };
		}
	}
	return { text: trimmed };
}

/** Dotted-path field lookup into a JSON body (`a.b.c`), arrays by index. */
export function jsonEventField(payload: Record<string, unknown>, name: string): string | string[] | undefined {
	let current: unknown = payload;
	for (const part of name.split(".")) {
		if (Array.isArray(current)) {
			const index = Number(part);
			current = Number.isInteger(index) ? current[index] : undefined;
		} else {
			current = asRecord(current)?.[part];
		}
		if (current === undefined) return undefined;
	}
	if (typeof current === "string") return current;
	if (Array.isArray(current)) {
		const values = current.filter((v): v is string => typeof v === "string");
		return values.length ? values : undefined;
	}
	if (typeof current === "number" || typeof current === "boolean") return String(current);
	return undefined;
}

/**
 * The `where` fields a GitHub delivery carries, named as GIT_EVENT_FIELDS
 * reads them: the PR a change belongs to, the branch, the sender, and how
 * CI ended (conclusion/state).
 */
export function githubEventFields(
	payload: Record<string, unknown>,
	eventName?: string,
): Map<string, string | string[] | number[]> {
	const pullRequest = asRecord(payload.pull_request);
	const issue = asRecord(payload.issue);
	const run =
		asRecord(payload.workflow_run) ??
		asRecord(payload.workflow_job) ??
		asRecord(payload.check_suite) ??
		asRecord(payload.check_run);
	const runSuite = asRecord(asRecord(payload.check_run)?.check_suite);
	const ref = textOf(payload.ref);
	const runPulls = [run?.pull_requests, runSuite?.pull_requests].flatMap(list => (Array.isArray(list) ? list : []));
	const statusBranches = Array.isArray(payload.branches)
		? payload.branches.flatMap(branch => textOf(asRecord(branch)?.name) ?? [])
		: [];
	const pulls = [
		...new Set(
			[
				pullRequest?.number,
				issue?.pull_request ? issue.number : undefined,
				...runPulls.map(pull => asRecord(pull)?.number),
			].filter((n): n is number => safeInteger(n) !== undefined),
		),
	];
	const labelNames = [
		...new Set(
			[
				textOf(asRecord(payload.label)?.name),
				...(Array.isArray(issue?.labels) ? issue.labels.map(l => textOf(asRecord(l)?.name)) : []),
				...(Array.isArray(pullRequest?.labels) ? pullRequest.labels.map(l => textOf(asRecord(l)?.name)) : []),
			].filter((v): v is string => v !== undefined),
		),
	];
	const fields = new Map<string, string | string[] | number[]>();
	const set = (key: string, value: string | string[] | number[] | undefined): void => {
		if (value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0)) fields.set(key, value);
	};
	if (eventName) {
		if (eventName === "issue_comment" && issue?.pull_request) {
			set("event", ["issue_comment", "pull_request_comment"]);
		} else {
			set("event", eventName);
		}
	}
	set("action", textOf(payload.action));
	set("repository", textOf(asRecord(payload.repository)?.full_name));
	if (pulls.length) fields.set("pull_request", pulls);
	if (labelNames.length) fields.set("label", labelNames);
	set("from", textOf(asRecord(payload.sender)?.login));
	set(
		"branch",
		(ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : undefined) ??
			(payload.ref_type === "branch" ? ref : undefined) ??
			textOf(asRecord(pullRequest?.head)?.ref) ??
			textOf(run?.head_branch) ??
			textOf(runSuite?.head_branch) ??
			textOf(asRecord(payload.deployment)?.ref) ??
			(statusBranches.length ? statusBranches : undefined),
	);
	set(
		"result",
		textOf(run?.conclusion) ??
			textOf(asRecord(payload.deployment_status)?.state) ??
			(statusBranches.length || safeSha(payload.sha) ? textOf(payload.state) : undefined),
	);
	return fields;
}

const GITHUB_BODY_EXCERPT_MAX = 6_000;
const GITHUB_PROMPT_CONTEXT_MAX = 16_000;

function clipBlock(text: string | undefined, max: number): string | undefined {
	if (!text) return undefined;
	const trimmed = text.trim();
	if (!trimmed) return undefined;
	return trimmed.length > max ? `${trimmed.slice(0, max)}\n…(truncated)` : trimmed;
}

/**
 * Build a structured Markdown context block for a GitHub webhook delivery so
 * the agent receives full titles, URLs, labels, issue/PR bodies, and comment
 * bodies instead of a raw JSON snippet cut off at 2,000 characters.
 */
export function formatGithubPromptContext(eventName: string, payload: Record<string, unknown>): string {
	const repo = textOf(asRecord(payload.repository)?.full_name);
	const action = textOf(payload.action);
	const sender = textOf(asRecord(payload.sender)?.login);
	const issue = asRecord(payload.issue);
	const pr = asRecord(payload.pull_request);
	const comment = asRecord(payload.comment);
	const review = asRecord(payload.review);
	const run =
		asRecord(payload.workflow_run) ??
		asRecord(payload.workflow_job) ??
		asRecord(payload.check_suite) ??
		asRecord(payload.check_run);
	const isPrComment = eventName === "issue_comment" && Boolean(issue?.pull_request);
	const semanticEvent = isPrComment ? "issue_comment (pull_request)" : eventName;

	const lines: string[] = [`Inbound GitHub event: ${semanticEvent}${action ? ` (${action})` : ""}`];
	if (repo) lines.push(`- Repository: ${repo}`);
	if (sender) lines.push(`- Sender: ${sender}`);

	const labelNames = [
		...new Set(
			[
				textOf(asRecord(payload.label)?.name),
				...(Array.isArray(issue?.labels) ? issue.labels.map(l => textOf(asRecord(l)?.name)) : []),
				...(Array.isArray(pr?.labels) ? pr.labels.map(l => textOf(asRecord(l)?.name)) : []),
			].filter((v): v is string => v !== undefined),
		),
	];
	if (labelNames.length) lines.push(`- Labels: ${labelNames.join(", ")}`);

	const subject = pr ?? issue;
	if (subject) {
		const kindLabel = pr || issue?.pull_request ? "Pull Request" : "Issue";
		const num = safeInteger(subject.number);
		const title = textOf(subject.title);
		const url = textOf(subject.html_url);
		const state = textOf(subject.state);
		const draft = subject.draft === true ? " (draft)" : "";
		lines.push(
			`- ${kindLabel}: ${num !== undefined ? `#${num} ` : ""}${title ?? ""}${state ? ` [${state}${draft}]` : ""}`.trim(),
		);
		if (url) lines.push(`- URL: ${url}`);
		if (pr) {
			const head = textOf(asRecord(pr.head)?.ref);
			const base = textOf(asRecord(pr.base)?.ref);
			if (head || base) lines.push(`- Branch: ${head ?? "?"} -> ${base ?? "?"}`);
		}
		const subjectBody = clipBlock(textOf(subject.body), GITHUB_BODY_EXCERPT_MAX);
		if (subjectBody) {
			lines.push("", `### ${kindLabel} Body`, subjectBody);
		}
	}

	if (comment) {
		const commentUrl = textOf(comment.html_url);
		const commentAuthor = textOf(asRecord(comment.user)?.login);
		if (commentUrl) lines.push(`- Comment URL: ${commentUrl}`);
		const commentBody = clipBlock(textOf(comment.body), GITHUB_BODY_EXCERPT_MAX);
		if (commentBody) {
			lines.push("", `### Comment${commentAuthor ? ` by @${commentAuthor}` : ""}`, commentBody);
		}
	}

	if (review) {
		const reviewState = textOf(review.state);
		const reviewUrl = textOf(review.html_url);
		if (reviewState) lines.push(`- Review State: ${reviewState}`);
		if (reviewUrl) lines.push(`- Review URL: ${reviewUrl}`);
		const reviewBody = clipBlock(textOf(review.body), GITHUB_BODY_EXCERPT_MAX);
		if (reviewBody) {
			lines.push("", "### Review Body", reviewBody);
		}
	}

	if (run) {
		const name = textOf(run.name);
		const conclusion = textOf(run.conclusion) ?? textOf(run.status);
		const runUrl = textOf(run.html_url);
		const headBranch = textOf(run.head_branch);
		if (name) lines.push(`- Workflow/Check: ${name}`);
		if (conclusion) lines.push(`- Result: ${conclusion}`);
		if (headBranch) lines.push(`- Branch: ${headBranch}`);
		if (runUrl) lines.push(`- Run URL: ${runUrl}`);
	}

	if (!subject && !comment && !review && !run) {
		lines.push("", JSON.stringify(payload).slice(0, 4_000));
	}

	const full = lines.join("\n");
	return full.length > GITHUB_PROMPT_CONTEXT_MAX ? `${full.slice(0, GITHUB_PROMPT_CONTEXT_MAX)}\n…(truncated)` : full;
}

async function readBoundedBytes(request: Request, max: number): Promise<Uint8Array | null> {
	const declared = Number(request.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > max) return null;
	const reader = request.body?.getReader();
	if (!reader) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > max) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

const IDEMPOTENCY_MAX = 4_096;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;

export interface WebhookServerDeps {
	agentDir(): string;
	/** Fire matched routines of one bot (or workbench when `botId` is omitted); returns fired task ids. */
	deliver(input: {
		botId?: string;
		kind: "git" | "webhook";
		event: InboundEventLike;
		note: string;
		promptExtra: string;
		eventPayload?: Record<string, unknown>;
	}): string[];
}

export interface BotWebhookServerHandle {
	readonly url: string;
	readonly port: number;
	close(): Promise<void>;
}

function readPortFile(file: string): number | undefined {
	try {
		const port = Number.parseInt(readFileSync(file, "utf8").trim(), 10);
		return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
	} catch {
		return undefined;
	}
}

function writePortFile(file: string, port: number): void {
	try {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, String(port), "utf8");
	} catch (error) {
		logger.warn("webhook port file write failed", { error: String(error) });
	}
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

const unauthorized = (): Response => jsonResponse({ error: "Unauthorized" }, 401);

function excerptOf(raw: string, payload: Record<string, unknown>): string {
	const text = JSON.stringify(payload);
	return text.slice(0, 2_000);
}

/** Start the loopback webhook listener (recorded port first, ephemeral
 *  fallback). Returns null when neither binds — non-fatal for the daemon. */
export async function startBotWebhookServer(
	deps: WebhookServerDeps,
	options: { portFile?: string; seenFile?: string } = {},
): Promise<BotWebhookServerHandle | null> {
	const portFile = options.portFile ?? getBotWebhookPortFile();
	const seen = new InboundSeenStore({
		file: options.seenFile ?? join(deps.agentDir(), "webhook-seen.json"),
		ttlMs: IDEMPOTENCY_TTL_MS,
		maxEntries: IDEMPOTENCY_MAX,
	});

	const claimIdempotency = (key: string): boolean => seen.claim(key);

	const loadBotTarget = (botId: string): { secret: string } | null => {
		const agentDir = deps.agentDir();
		if (!readBot(botId, agentDir)) return null;
		const secret = readBotWebhookSecret(botId, agentDir);
		return secret ? { secret } : null;
	};

	const loadWorkbenchTarget = (): { secret: string } | null => {
		const secret = readWorkbenchWebhookSecret(deps.agentDir());
		return secret ? { secret } : null;
	};

	const handle = async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		if (url.pathname === "/api/v1/health") {
			if (request.method !== "GET" && request.method !== "HEAD") {
				return jsonResponse({ error: "Method not allowed" }, 405);
			}
			return jsonResponse({ ok: true, service: "musepi-webhook" });
		}
		const botMatch = /^\/api\/v1\/bots\/([^/]+)\/(webhook|github)$/.exec(url.pathname);
		const workbenchMatch = botMatch ? null : /^\/api\/v1\/workbench\/(webhook|github)$/.exec(url.pathname);
		if (!botMatch && !workbenchMatch) return jsonResponse({ error: "Not found" }, 404);
		if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
		const botId = botMatch ? decodeURIComponent(botMatch[1]!) : undefined;
		const kind = (botMatch ? botMatch[2] : workbenchMatch![1]) as "webhook" | "github";
		const scopeKey = botId ?? "workbench";

		// Size gate BEFORE any bot/secret lookup, so the 413 reveals nothing.
		const bytes = await readBoundedBytes(request, WEBHOOK_MAX_BODY_BYTES);
		if (bytes === null) return jsonResponse({ error: "Payload too large" }, 413);

		const target = botId !== undefined ? loadBotTarget(botId) : loadWorkbenchTarget();
		if (!target) return unauthorized();

		const rawText = new TextDecoder().decode(bytes);
		const contentType = request.headers.get("content-type") ?? undefined;

		if (kind === "webhook") {
			// Headers.get returns null (not undefined) for absent names.
			const header = (name: string): string | undefined => request.headers.get(name) ?? undefined;
			const signed =
				header("webhook-signature") !== undefined
					? {
							id: header("webhook-id"),
							timestamp: header("webhook-timestamp"),
							signature: header("webhook-signature"),
						}
					: {
							id: header("svix-id"),
							timestamp: header("svix-timestamp"),
							signature: header("svix-signature"),
						};
			const hasKey = hasValidBearerToken(request.headers.get("authorization") ?? undefined, target.secret);
			if (!hasKey && !hasValidWebhookSignature(signed, target.secret, bytes)) return unauthorized();
			const payload = parseWebhookPayload(rawText, contentType);
			const event: InboundEventLike = {
				text: `${rawText}\n${JSON.stringify(payload)}`,
				field: name => jsonEventField(payload, name),
			};
			const idempotencyKey =
				(hasKey ? undefined : signed.id) ||
				request.headers.get("idempotency-key")?.trim() ||
				request.headers.get("x-idempotency-key")?.trim() ||
				request.headers.get("webhook-id")?.trim() ||
				request.headers.get("svix-id")?.trim() ||
				(typeof payload.id === "string" || typeof payload.event_id === "string" ? rawText : "") ||
				undefined;
			if (idempotencyKey && !claimIdempotency(`${scopeKey}:webhook:${idempotencyKey}`)) {
				return jsonResponse({ ok: true, duplicate: true });
			}
			const fired = deps.deliver({
				...(botId !== undefined ? { botId } : {}),
				kind: "webhook",
				event,
				note: `webhook: ${excerptOf(rawText, payload).replace(/\s+/g, " ").slice(0, 200)}`,
				promptExtra: `Inbound webhook payload:\n${excerptOf(rawText, payload)}`,
				eventPayload: payload,
			});
			return fired.length ? jsonResponse({ ok: true, routines: fired }) : jsonResponse({ ok: true, ignored: true });
		}

		// GitHub route.
		if (!hasValidGithubSignature(request.headers.get("x-hub-signature-256") ?? undefined, target.secret, bytes)) {
			return unauthorized();
		}
		const mediaType = contentType?.split(";")[0]?.trim().toLowerCase();
		const body =
			mediaType === "application/x-www-form-urlencoded"
				? (new URLSearchParams(rawText).get("payload") ?? "")
				: rawText;
		const payload = parseWebhookPayload(body, contentType);
		const eventName = githubEventName(request.headers.get("x-github-event") ?? undefined);
		const fields = githubEventFields(payload, eventName);
		const event: InboundEventLike = {
			text: `${body}\n${JSON.stringify(payload)}`,
			field: name => fields.get(name),
		};
		// The signature covers only the body, so key on it: a replay with a
		// fresh delivery id still dedupes.
		if (!claimIdempotency(`${scopeKey}:github:${body}`)) {
			return jsonResponse({ ok: true, duplicate: true });
		}
		const structuredContext = formatGithubPromptContext(eventName, payload);
		const fired = deps.deliver({
			...(botId !== undefined ? { botId } : {}),
			kind: "git",
			event,
			note: `github ${eventName}: ${excerptOf(body, payload).replace(/\s+/g, " ").slice(0, 200)}`,
			promptExtra: structuredContext,
			eventPayload: { githubEvent: eventName, ...payload },
		});
		return fired.length ? jsonResponse({ ok: true, routines: fired }) : jsonResponse({ ok: true, ignored: true });
	};

	const recorded = readPortFile(portFile);
	for (const port of recorded === undefined ? [0] : [recorded, 0]) {
		try {
			const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: handle });
			const bound = server.port;
			if (bound === undefined) continue;
			if (bound !== recorded) writePortFile(portFile, bound);
			return {
				url: `http://127.0.0.1:${bound}`,
				port: bound,
				async close() {
					await server.stop(true);
				},
			};
		} catch {
			// Recorded port taken by a stale daemon: fall through to ephemeral.
		}
	}
	logger.warn("bot webhook server could not bind; webhook surface unavailable");
	return null;
}
