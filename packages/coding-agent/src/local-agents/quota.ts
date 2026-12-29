/**
 * Official-CLI quota probing, normalization, passive live ingestion, and
 * bounded caching for local coding agents.
 *
 * Security & protocol discipline:
 * - Zero reading of external credential files or OS keyrings. Every probe
 *   speaks the vendor CLI's own read-only protocol:
 *   - Claude Code: stream-json `control_request` (`get_usage`, `skip_behaviors: true`)
 *     spawned with `node:child_process` (Bun's stdin sink buffers small writes
 *     and starves Claude stream-json handshakes).
 *   - Codex: short-lived read-only `codex app-server --listen stdio://`
 *     (`account/rateLimits/read`).
 *   - Antigravity: `agy usage --json` (gated on `>= 1.5.22`, with unknown-command
 *     and model-turn latches so older CLIs never bill a prompt turn).
 *   - OpenCode Go: `opencode api --standalone GET /api/experimental/usage/limits`
 *     (or `OPENCODE_API_KEY` fetch to the official usage endpoint when present in env).
 *   - Grok CLI: `grok usage --json` with unknown-command latch.
 * - Passive live ingestion refreshes cached meters at zero cost during active
 *   Claude (`rate_limit_event`) and Codex (`account/rateLimits/updated`) turns.
 * - Keep-last-good on transient refresh failures (`stale: true`, `staleError`),
 *   single-flight dedup per route, and bounded TTL / exponential backoff.
 */
import { type ChildProcess, spawn } from "node:child_process";
import * as os from "node:os";
import type { UsageLimit, UsageReport, UsageStatus } from "@musepi/pi-ai";
import { compareVersions, logger } from "@musepi/pi-utils";
import { planSpawn } from "../connectors/cli";

export const QUOTA_TTL_MS = 60_000;
export const UNSUPPORTED_TTL_MS = 5 * 60_000;
export const ERROR_BACKOFF_BASE_MS = 60_000;
export const ERROR_BACKOFF_MAX_MS = 10 * 60_000;
export const RATE_LIMIT_BACKOFF_MS = 2 * 60_000;

const USAGE_TIMEOUT_MS = 20_000;
const CODEX_INIT_TIMEOUT_MS = 15_000;
const CODEX_RPC_TIMEOUT_MS = 10_000;
const CLAUDE_TIMEOUT_MS = 12_000;
const GROK_TIMEOUT_MS = 12_000;
const OPENCODE_TIMEOUT_MS = 10_000;
const MAX_STREAM_BYTES = 256 * 1024;
const AGY_USAGE_SUBCOMMAND_MIN = "1.5.22";
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";

const WEEKLY_MINS = 7 * 24 * 60;
const MONTHLY_MINS = 30 * 24 * 60;

export const QUOTA_CAPABLE_ENGINES = new Set(["claude", "codex", "antigravity", "opencode", "grok"]);

export function engineSupportsQuota(engineId: string): boolean {
	const base = engineId.split("@")[0] ?? engineId;
	return QUOTA_CAPABLE_ENGINES.has(base);
}

export type LocalQuotaUnsupportedReason = "not-signed-in" | "api-key" | "version" | "unavailable";
export type LocalQuotaErrorCode = "timeout" | "rate-limited" | "invalid-response" | "probe-failed";

export interface LocalQuotaWindow {
	/** Normalized window id: `"5h"` | `"weekly"` | `"monthly"` | `"3h"` | etc. */
	window: string;
	/** Optional display label (e.g. `"Opus"`, `"Sonnet"`, `"Monthly spend"`). */
	label?: string | null;
	/** Remaining fraction in `0..1`, or null when disabled/unknown. */
	remainingFraction: number | null;
	/** Reset epoch timestamp (ms), or null when not reported. */
	resetAt: number | null;
	disabled: boolean;
}

export interface LocalQuotaGroup {
	label: string | null;
	description: string | null;
	windows: LocalQuotaWindow[];
}

export interface LocalAgentQuotaResult {
	status: "ok" | "unsupported" | "error";
	fetchedAt: number | null;
	groups: LocalQuotaGroup[];
	planType?: string;
	codexCredits?: true;
	source?: "cli" | "rpc" | "live";
	unsupportedReason?: LocalQuotaUnsupportedReason | null;
	error?: LocalQuotaErrorCode | null;
	stale?: boolean;
	staleError?: LocalQuotaErrorCode | null;
}

export interface LocalQuotaProbeOptions {
	signal?: AbortSignal;
	timeoutMs?: number;
	rpcTimeoutMs?: number;
	env?: Record<string, string | undefined>;
	version?: string;
	cwd?: string;
	fetchImpl?: typeof fetch;
}

export interface LocalQuotaTargetMeta {
	engineId: string;
	engineName: string;
	profileId?: string;
	profileName?: string;
	accountLabel?: string;
	email?: string;
}

const latchedUnsupportedAgy = new Set<string>();
const latchedUnsupportedGrok = new Set<string>();

export function resetLocalQuotaLatches(): void {
	latchedUnsupportedAgy.clear();
	latchedUnsupportedGrok.clear();
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function textOrNull(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function clamp01(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	return Math.min(1, Math.max(0, value));
}

function resetTimeEpoch(value: unknown): number | null {
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return null;
		if (/^\d+(?:\.\d+)?$/.test(trimmed)) return resetTimeEpoch(Number(trimmed));
		const ms = Date.parse(trimmed);
		return Number.isFinite(ms) && ms > 0 ? ms : null;
	}
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
	return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
}

function extractSemver(raw: string | undefined): string {
	return /\d+\.\d+\.\d+(?:[-+][\w.-]+)?/.exec(raw ?? "")?.[0] ?? "";
}

function looksLikeSignInError(text: string): boolean {
	return /please sign in|not signed in|not logged in|login required|sign in again|unauthorized|unauthenticated|could not be refreshed|authentication/i.test(
		text,
	);
}

function looksLikeRateLimitError(text: string): boolean {
	return /\b429\b|rate[\s_-]?limit|too many requests/i.test(text);
}

function looksLikeApiKeyError(text: string): boolean {
	return /api[\s_-]?key|no subscription/i.test(text);
}

function looksLikeUnknownCommand(text: string): boolean {
	return /unexpected argument|unknown (?:command|subcommand|option|argument|flag)|unrecognized (?:command|option|arguments?)|not a valid command|invalid command/i.test(
		text,
	);
}

function sanitizeEnv(extra?: Record<string, string | undefined>): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) env[key] = value;
	}
	for (const key of Object.keys(env)) {
		if (key !== "PATH" && key.toLowerCase() === "path") delete env[key];
	}
	if (extra) {
		for (const [key, value] of Object.entries(extra)) {
			if (value === undefined) continue;
			if (key !== "PATH" && key.toLowerCase() === "path") {
				env.PATH = value;
			} else {
				env[key] = value;
			}
		}
	}
	return env;
}

function terminateChild(child: ChildProcess, waitMs = 1_500): Promise<void> {
	try {
		child.stdin?.end();
	} catch {
		// ignore
	}
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
	const { promise, resolve } = Promise.withResolvers<void>();
	let settled = false;
	const finish = (): void => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		child.off("close", finish);
		child.off("exit", finish);
		resolve();
	};
	const timer = setTimeout(finish, waitMs);
	timer.unref?.();
	child.once("close", finish);
	child.once("exit", finish);
	try {
		child.kill("SIGTERM");
	} catch {
		// ignore
	}
	const killTimer = setTimeout(() => {
		if (child.exitCode === null && child.signalCode === null) {
			try {
				child.kill("SIGKILL");
			} catch {
				// ignore
			}
		}
	}, 500);
	killTimer.unref?.();
	return promise;
}

function runCommand(
	argv: string[],
	opts: { timeoutMs: number; env: Record<string, string>; signal?: AbortSignal; cwd?: string },
): Promise<{ ok: boolean; stdout: string; stderr: string; timedOut: boolean }> {
	const plan = planSpawn(argv, opts.env.PATH ?? "");
	let child: ChildProcess;
	try {
		child = spawn(plan.argv[0] ?? argv[0] ?? "", plan.argv.slice(1), {
			cwd: opts.cwd ?? os.tmpdir(),
			env: opts.env,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
			windowsVerbatimArguments: plan.verbatim,
		});
	} catch (error) {
		return Promise.resolve({
			ok: false,
			stdout: "",
			stderr: error instanceof Error ? error.message : String(error),
			timedOut: false,
		});
	}
	const { promise, resolve } = Promise.withResolvers<{
		ok: boolean;
		stdout: string;
		stderr: string;
		timedOut: boolean;
	}>();
	let stdout = "";
	let stderr = "";
	let timedOut = false;
	let settled = false;
	const finish = (ok: boolean): void => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		opts.signal?.removeEventListener("abort", onAbort);
		resolve({ ok, stdout, stderr, timedOut });
	};
	const onAbort = (): void => {
		void terminateChild(child).then(() => finish(false));
	};
	opts.signal?.addEventListener("abort", onAbort, { once: true });
	const timer = setTimeout(() => {
		timedOut = true;
		void terminateChild(child).then(() => finish(false));
	}, opts.timeoutMs);
	timer.unref?.();
	child.stdout?.on("data", (chunk: Buffer) => {
		if (stdout.length < MAX_STREAM_BYTES) stdout += chunk.toString("utf8");
	});
	child.stderr?.on("data", (chunk: Buffer) => {
		if (stderr.length < 32 * 1024) stderr += chunk.toString("utf8");
	});
	child.once("error", err => {
		stderr += err.message;
		finish(false);
	});
	child.once("close", code => finish(code === 0 && !timedOut));
	return promise;
}

// ── Antigravity (`agy usage --json`) ────────────────────────────────────────

export interface ParsedProbeResult {
	status: "ok" | "unsupported" | "error";
	groups?: LocalQuotaGroup[];
	planType?: string;
	codexCredits?: true;
	source?: "cli" | "rpc" | "live";
	unsupportedReason?: LocalQuotaUnsupportedReason;
	error?: LocalQuotaErrorCode;
	sawModelTurn?: boolean;
}

export function parseAntigravityQuotaOutput(stdout: string): ParsedProbeResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return { status: "error", error: "invalid-response" };
	}
	const root = asRecord(parsed);
	const entries = asRecord(asRecord(root?.command)?.data)?.groups;
	if (!Array.isArray(entries)) {
		// Guard against older CLIs interpreting `/usage` as a billed prompt turn.
		if (typeof root?.num_turns === "number" && root.num_turns > 0) {
			return { status: "unsupported", unsupportedReason: "version", sawModelTurn: true };
		}
		return { status: "error", error: "invalid-response" };
	}
	const groups: LocalQuotaGroup[] = [];
	const groupsByLabel = new Map<string | null, LocalQuotaGroup>();
	for (const rawEntry of entries) {
		const entry = asRecord(rawEntry);
		if (!entry) return { status: "error", error: "invalid-response" };
		const nested = entry.buckets !== undefined;
		const buckets = nested ? entry.buckets : [entry];
		if (!Array.isArray(buckets)) return { status: "error", error: "invalid-response" };
		const label = textOrNull(entry.label) ?? textOrNull(entry.name);
		const description = textOrNull(entry.description);
		let group = nested ? undefined : groupsByLabel.get(label);
		if (!group) {
			group = { label, description, windows: [] };
			groups.push(group);
			if (!nested && label !== null) groupsByLabel.set(label, group);
		} else if (!group.description) {
			group.description = description;
		}
		for (const rawBucket of buckets) {
			const bucket = asRecord(rawBucket);
			const window = textOrNull(bucket?.window);
			if (!bucket || !window) return { status: "error", error: "invalid-response" };
			const disabled = bucket.disabled === true;
			const remainingFraction = disabled ? null : clamp01(bucket.remaining_fraction);
			group.windows.push({
				window,
				remainingFraction,
				resetAt: resetTimeEpoch(bucket.reset_time),
				disabled,
			});
		}
	}
	return { status: "ok", groups, source: "cli" };
}

export async function probeAntigravityQuota(
	executable: string,
	opts: LocalQuotaProbeOptions = {},
): Promise<ParsedProbeResult> {
	if (latchedUnsupportedAgy.has(executable)) {
		return { status: "unsupported", unsupportedReason: "version" };
	}
	const semver = extractSemver(opts.version);
	const useSubcommand = semver !== "" && compareVersions(semver, AGY_USAGE_SUBCOMMAND_MIN) >= 0;
	if (!useSubcommand && semver !== "") {
		// Older versions have no safe non-billing subcommand.
		return { status: "unsupported", unsupportedReason: "version" };
	}
	const env = sanitizeEnv({ ...opts.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
	const result = await runCommand([executable, "usage", "--json"], {
		timeoutMs: opts.timeoutMs ?? USAGE_TIMEOUT_MS,
		env,
		signal: opts.signal,
		cwd: opts.cwd,
	});
	if (!result.ok) {
		if (result.timedOut) return { status: "error", error: "timeout" };
		if (looksLikeUnknownCommand(result.stderr)) {
			latchedUnsupportedAgy.add(executable);
			return { status: "unsupported", unsupportedReason: "version" };
		}
		if (looksLikeSignInError(result.stderr)) return { status: "unsupported", unsupportedReason: "not-signed-in" };
		if (looksLikeRateLimitError(result.stderr)) return { status: "error", error: "rate-limited" };
		return { status: "error", error: "probe-failed" };
	}
	const parsed = parseAntigravityQuotaOutput(result.stdout);
	if (parsed.sawModelTurn) {
		latchedUnsupportedAgy.add(executable);
		return { status: "unsupported", unsupportedReason: "version" };
	}
	return parsed;
}

// ── Codex (`app-server` `account/rateLimits/read`) ──────────────────────────

function codexWindowKind(mins: unknown, fallback: number): string {
	const duration = typeof mins === "number" && Number.isFinite(mins) && mins > 0 ? mins : fallback;
	if (duration >= MONTHLY_MINS) return "monthly";
	if (duration >= WEEKLY_MINS) return "weekly";
	if (duration === 300) return "5h";
	if (duration >= 1_440 && duration % 1_440 === 0) return `${duration / 1_440}d`;
	if (duration >= 60) return `${Math.round(duration / 60)}h`;
	return `${Math.round(duration)}m`;
}

function codexHasCredits(credits: unknown): boolean {
	const rec = asRecord(credits);
	if (!rec) return false;
	if (rec.hasCredits === true || rec.unlimited === true) return true;
	const balance = typeof rec.balance === "string" ? Number.parseFloat(rec.balance) : rec.balance;
	return typeof balance === "number" && Number.isFinite(balance) && balance > 0;
}

export function parseCodexRateLimits(
	payload: unknown,
	opts: { source?: "rpc" | "live"; ignoreNonMain?: boolean } = {},
): ParsedProbeResult | null {
	const source = opts.source ?? "rpc";
	const root = asRecord(payload);
	if (!root) return { status: "error", error: "invalid-response" };
	const byId = asRecord(root.rateLimitsByLimitId);
	const snapshot = asRecord(byId?.codex) ?? asRecord(root.rateLimits) ?? root;
	if (!snapshot) return { status: "error", error: "invalid-response" };
	if (typeof snapshot.limitId === "string" && snapshot.limitId !== "codex") {
		if (opts.ignoreNonMain) return null;
		const planType = textOrNull(snapshot.planType);
		return {
			status: "ok",
			groups: [],
			...(planType ? { planType } : {}),
			source,
		};
	}
	const planType = textOrNull(snapshot.planType);
	const isMonthlyPlan = planType === "free" || planType === "go";
	const windows: LocalQuotaWindow[] = [];
	const seen = new Set<string>();
	const addWindow = (raw: unknown, fallbackMins: number, label: string | null = null): void => {
		const rec = asRecord(raw);
		if (!rec || typeof rec.usedPercent !== "number" || !Number.isFinite(rec.usedPercent)) return;
		const window = codexWindowKind(rec.windowDurationMins, fallbackMins);
		const key = `${window}:${label ?? ""}`;
		if (seen.has(key)) return;
		seen.add(key);
		windows.push({
			window,
			...(label !== null ? { label } : {}),
			remainingFraction: clamp01(1 - rec.usedPercent / 100),
			resetAt: resetTimeEpoch(rec.resetsAt),
			disabled: false,
		});
	};
	addWindow(snapshot.primary, isMonthlyPlan ? MONTHLY_MINS : 300);
	addWindow(snapshot.secondary, WEEKLY_MINS);
	const individual = asRecord(snapshot.individualLimit);
	if (
		windows.length === 0 &&
		individual &&
		typeof individual.remainingPercent === "number" &&
		Number.isFinite(individual.remainingPercent)
	) {
		windows.push({
			window: "monthly",
			remainingFraction: clamp01(individual.remainingPercent / 100),
			resetAt: resetTimeEpoch(individual.resetsAt),
			disabled: false,
		});
	}
	const groups: LocalQuotaGroup[] = windows.length > 0 ? [{ label: null, description: null, windows }] : [];
	if (byId) {
		const mainId = typeof snapshot.limitId === "string" ? snapshot.limitId : "codex";
		for (const [id, rawSub] of Object.entries(byId)) {
			if (id === mainId) continue;
			const sub = asRecord(rawSub);
			if (!sub) continue;
			const subWindows: LocalQuotaWindow[] = [];
			const addSub = (raw: unknown, fallbackMins: number): void => {
				const rec = asRecord(raw);
				if (!rec || typeof rec.usedPercent !== "number" || !Number.isFinite(rec.usedPercent)) return;
				subWindows.push({
					window: codexWindowKind(rec.windowDurationMins, fallbackMins),
					remainingFraction: clamp01(1 - rec.usedPercent / 100),
					resetAt: resetTimeEpoch(rec.resetsAt),
					disabled: false,
				});
			};
			addSub(sub.primary, 300);
			addSub(sub.secondary, WEEKLY_MINS);
			if (subWindows.length > 0) {
				groups.push({
					label: textOrNull(sub.limitName) ?? id,
					description: null,
					windows: subWindows,
				});
			}
		}
	}
	return {
		status: "ok",
		groups,
		...(planType ? { planType } : {}),
		...(codexHasCredits(snapshot.credits) ? { codexCredits: true as const } : {}),
		source,
	};
}

export async function probeCodexQuota(
	executable: string,
	opts: LocalQuotaProbeOptions = {},
): Promise<ParsedProbeResult> {
	if (opts.signal?.aborted) return { status: "error", error: "probe-failed" };
	const env = sanitizeEnv(opts.env);
	const args = ["-c", "approval_policy=never", "-c", "features.plugins=false", "app-server", "--listen", "stdio://"];
	const plan = planSpawn([executable, ...args], env.PATH ?? "");
	let child: ChildProcess;
	try {
		child = spawn(plan.argv[0] ?? executable, plan.argv.slice(1), {
			cwd: opts.cwd ?? os.tmpdir(),
			env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
			windowsVerbatimArguments: plan.verbatim,
		});
	} catch {
		return { status: "error", error: "probe-failed" };
	}
	const { promise, resolve } = Promise.withResolvers<ParsedProbeResult>();
	let settled = false;
	let buffer = "";
	let stderr = "";
	let stdoutBytes = 0;
	let rateLimitsId: number | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const settle = (result: ParsedProbeResult): void => {
		if (settled) return;
		settled = true;
		if (timer) clearTimeout(timer);
		opts.signal?.removeEventListener("abort", onAbort);
		void terminateChild(child).then(() => resolve(result));
	};
	const armTimer = (ms: number): void => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => settle({ status: "error", error: "timeout" }), ms);
		timer.unref?.();
	};
	const onAbort = (): void => settle({ status: "error", error: "probe-failed" });
	opts.signal?.addEventListener("abort", onAbort, { once: true });
	armTimer(opts.timeoutMs ?? CODEX_INIT_TIMEOUT_MS);

	const send = (payload: Record<string, unknown>): void => {
		try {
			child.stdin?.write(`${JSON.stringify(payload)}\n`, "utf8");
		} catch {
			settle({ status: "error", error: "probe-failed" });
		}
	};
	child.stdin?.on("error", () => {});
	child.stderr?.on("data", (chunk: Buffer) => {
		if (settled || stderr.length >= 32 * 1024) return;
		stderr += chunk.toString("utf8");
	});
	child.stdout?.on("data", (chunk: Buffer) => {
		if (settled) return;
		stdoutBytes += chunk.length;
		if (stdoutBytes > MAX_STREAM_BYTES) {
			settle({ status: "error", error: "invalid-response" });
			return;
		}
		buffer += chunk.toString("utf8");
		let newline = buffer.indexOf("\n");
		while (newline >= 0) {
			const line = buffer.slice(0, newline).trim();
			buffer = buffer.slice(newline + 1);
			newline = buffer.indexOf("\n");
			if (!line) continue;
			let message: Record<string, unknown>;
			try {
				const raw = JSON.parse(line);
				const rec = asRecord(raw);
				if (!rec) continue;
				message = rec;
			} catch {
				continue;
			}
			if (message.id === 1) {
				armTimer(opts.rpcTimeoutMs ?? CODEX_RPC_TIMEOUT_MS);
				send({ jsonrpc: "2.0", method: "initialized", params: {} });
				rateLimitsId = 2;
				send({ jsonrpc: "2.0", id: rateLimitsId, method: "account/rateLimits/read", params: {} });
				continue;
			}
			if (rateLimitsId !== null && message.id === rateLimitsId) {
				const errRec = asRecord(message.error);
				if (errRec) {
					const msg = `${typeof errRec.message === "string" ? errRec.message : ""} ${stderr}`;
					if (looksLikeApiKeyError(msg)) settle({ status: "unsupported", unsupportedReason: "api-key" });
					else if (looksLikeSignInError(msg))
						settle({ status: "unsupported", unsupportedReason: "not-signed-in" });
					else if (looksLikeRateLimitError(msg)) settle({ status: "error", error: "rate-limited" });
					else if (errRec.code === -32601) settle({ status: "unsupported", unsupportedReason: "version" });
					else settle({ status: "error", error: "probe-failed" });
					return;
				}
				settle(
					parseCodexRateLimits(message.result, { source: "rpc" }) ?? {
						status: "error",
						error: "invalid-response",
					},
				);
				return;
			}
		}
	});
	child.once("error", () => settle({ status: "error", error: "probe-failed" }));
	child.once("close", () => {
		if (settled) return;
		if (looksLikeApiKeyError(stderr)) settle({ status: "unsupported", unsupportedReason: "api-key" });
		else if (looksLikeSignInError(stderr)) settle({ status: "unsupported", unsupportedReason: "not-signed-in" });
		else if (looksLikeRateLimitError(stderr)) settle({ status: "error", error: "rate-limited" });
		else settle({ status: "error", error: "probe-failed" });
	});
	send({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: { clientInfo: { name: "musepi", title: "MusePi", version: "1" } },
	});
	return promise;
}

// ── Claude Code (`control_request` `get_usage` + live `rate_limit_event`) ───

const CLAUDE_READ_ONLY_ARGS = [
	"--print",
	"--input-format",
	"stream-json",
	"--output-format",
	"stream-json",
	"--verbose",
	"--no-session-persistence",
	"--strict-mcp-config",
	"--mcp-config",
	'{"mcpServers":{}}',
	"--setting-sources",
	"user",
] as const;

const CLAUDE_RATE_LIMIT_TYPES: Record<string, { window: string; label: string | null }> = {
	five_hour: { window: "5h", label: null },
	seven_day: { window: "weekly", label: null },
	seven_day_opus: { window: "weekly", label: "Opus" },
	seven_day_sonnet: { window: "weekly", label: "Sonnet" },
	seven_day_oauth_apps: { window: "weekly", label: "OAuth apps" },
	seven_day_overage_included: { window: "weekly", label: "Overage" },
	overage: { window: "weekly", label: "Overage" },
};

function ratioPercent(used: unknown, limit: unknown): number | null {
	if (typeof used !== "number" || typeof limit !== "number") return null;
	if (!Number.isFinite(used) || !Number.isFinite(limit) || used < 0 || limit <= 0) return null;
	return (used / limit) * 100;
}

export function parseClaudeUsageResponse(response: unknown, opts: { source?: "cli" | "live" } = {}): ParsedProbeResult {
	const source = opts.source ?? "cli";
	const rec = asRecord(response);
	if (!rec) return { status: "error", error: "invalid-response" };
	if (rec.rate_limits_available === false) {
		return { status: "unsupported", unsupportedReason: "api-key" };
	}
	const planType = textOrNull(rec.subscription_type);
	const limits = rec.rate_limits;
	if (limits === null) {
		return { status: "ok", groups: [], ...(planType ? { planType } : {}), source };
	}
	const limitsRec = asRecord(limits);
	if (!limitsRec) return { status: "error", error: "invalid-response" };
	const windows: LocalQuotaWindow[] = [];
	const seen = new Set<string>();
	const addWindow = (window: string, raw: unknown, label: string | null = null): void => {
		const entry = asRecord(raw);
		if (!entry || typeof entry.utilization !== "number" || !Number.isFinite(entry.utilization)) return;
		const key = `${window}:${label ?? ""}`;
		if (seen.has(key)) return;
		seen.add(key);
		windows.push({
			window,
			...(label !== null ? { label } : {}),
			remainingFraction: clamp01(1 - entry.utilization / 100),
			resetAt: resetTimeEpoch(entry.resets_at ?? entry.resetsAt),
			disabled: false,
		});
	};
	addWindow("5h", limitsRec.five_hour);
	addWindow("weekly", limitsRec.seven_day);
	addWindow("weekly", limitsRec.seven_day_opus, "Opus");
	addWindow("weekly", limitsRec.seven_day_sonnet, "Sonnet");
	addWindow("weekly", limitsRec.seven_day_oauth_apps, "OAuth apps");
	addWindow("weekly", limitsRec.overage, "Overage");
	if (Array.isArray(limitsRec.model_scoped)) {
		for (const rawScoped of limitsRec.model_scoped) {
			const scoped = asRecord(rawScoped);
			const displayName = textOrNull(scoped?.display_name);
			if (!scoped || !displayName) continue;
			addWindow("weekly", scoped, displayName);
		}
	}
	let spendPct: number | null = null;
	const spend = asRecord(limitsRec.spend);
	const spendUsed = asRecord(spend?.used);
	const spendLimit = asRecord(spend?.limit);
	if (
		spend?.enabled === true &&
		spendUsed &&
		spendLimit &&
		textOrNull(spendUsed.currency) !== null &&
		spendUsed.currency === spendLimit.currency &&
		spendUsed.exponent === spendLimit.exponent
	) {
		spendPct = ratioPercent(spendUsed.amount_minor, spendLimit.amount_minor);
	}
	const extra = asRecord(limitsRec.extra_usage);
	if (spendPct === null && extra?.is_enabled === true) {
		spendPct =
			ratioPercent(extra.used_credits, extra.monthly_limit) ??
			(typeof extra.utilization === "number" && Number.isFinite(extra.utilization) ? extra.utilization : null);
	}
	if (spendPct !== null) {
		windows.push({
			window: "monthly",
			label: "Monthly spend",
			remainingFraction: clamp01(1 - spendPct / 100),
			resetAt: null,
			disabled: false,
		});
	}
	const groups: LocalQuotaGroup[] = windows.length > 0 ? [{ label: null, description: null, windows }] : [];
	return { status: "ok", groups, ...(planType ? { planType } : {}), source };
}

function parseClaudeLiveEntry(raw: unknown): LocalQuotaWindow | null {
	const entry = asRecord(raw);
	if (!entry) return null;
	const rawType = entry.rateLimitType ?? entry.rate_limit_type ?? entry.type ?? entry.window;
	const mapped =
		typeof rawType === "string" && Object.hasOwn(CLAUDE_RATE_LIMIT_TYPES, rawType)
			? CLAUDE_RATE_LIMIT_TYPES[rawType]
			: null;
	if (!mapped || typeof entry.utilization !== "number" || !Number.isFinite(entry.utilization)) return null;
	const fractionUsed = entry.utilization > 1 ? entry.utilization / 100 : entry.utilization;
	const label = textOrNull(entry.displayName ?? entry.display_name ?? entry.label) ?? mapped.label;
	return {
		window: mapped.window,
		...(label !== null ? { label } : {}),
		remainingFraction: clamp01(1 - fractionUsed),
		resetAt: resetTimeEpoch(entry.resetsAt ?? entry.resets_at),
		disabled: false,
	};
}

export function parseClaudeRateLimitEvent(info: unknown): LocalQuotaWindow[] | null {
	const rec = asRecord(info);
	if (!rec) return null;
	const windows: LocalQuotaWindow[] = [];
	const seen = new Set<string>();
	const push = (win: LocalQuotaWindow | null): void => {
		if (!win) return;
		const key = `${win.window}:${win.label ?? ""}`;
		if (seen.has(key)) return;
		seen.add(key);
		windows.push(win);
	};
	const unified = rec.unifiedWindows ?? rec.unified_windows;
	if (Array.isArray(unified)) {
		for (const item of unified) push(parseClaudeLiveEntry(item));
	} else {
		const unifiedRec = asRecord(unified);
		if (unifiedRec) {
			for (const [key, item] of Object.entries(unifiedRec)) {
				const itemRec = asRecord(item);
				if (itemRec) push(parseClaudeLiveEntry({ rateLimitType: key, ...itemRec }));
			}
		}
	}
	push(parseClaudeLiveEntry(rec));
	return windows.length > 0 ? windows : null;
}

/** Uses node:child_process (not Bun.spawn): Bun's stdin sink buffers small
 *  writes and starves Claude's stream-json handshake (see claude-driver.ts). */
export async function probeClaudeQuota(
	executable: string,
	opts: LocalQuotaProbeOptions = {},
): Promise<ParsedProbeResult> {
	if (opts.signal?.aborted) return { status: "error", error: "probe-failed" };
	const env = sanitizeEnv(opts.env);
	const plan = planSpawn([executable, ...CLAUDE_READ_ONLY_ARGS], env.PATH ?? "");
	let child: ChildProcess;
	try {
		child = spawn(plan.argv[0] ?? executable, plan.argv.slice(1), {
			cwd: opts.cwd ?? os.tmpdir(),
			env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
			windowsVerbatimArguments: plan.verbatim,
		});
	} catch {
		return { status: "error", error: "probe-failed" };
	}
	const { promise, resolve } = Promise.withResolvers<ParsedProbeResult>();
	let settled = false;
	let buffer = "";
	let stderr = "";
	let stdoutBytes = 0;
	let usageRequested = false;
	const settle = (result: ParsedProbeResult): void => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		opts.signal?.removeEventListener("abort", onAbort);
		void terminateChild(child).then(() => resolve(result));
	};
	const onAbort = (): void => settle({ status: "error", error: "probe-failed" });
	opts.signal?.addEventListener("abort", onAbort, { once: true });
	const timer = setTimeout(() => settle({ status: "error", error: "timeout" }), opts.timeoutMs ?? CLAUDE_TIMEOUT_MS);
	timer.unref?.();

	const send = (payload: Record<string, unknown>): void => {
		try {
			child.stdin?.write(`${JSON.stringify(payload)}\n`, "utf8");
		} catch {
			settle({ status: "error", error: "probe-failed" });
		}
	};
	const requestUsage = (): void => {
		if (usageRequested || settled) return;
		usageRequested = true;
		send({
			type: "control_request",
			request_id: "usage-1",
			request: { subtype: "get_usage", skip_behaviors: true },
		});
	};
	child.stdin?.on("error", () => {});
	child.stderr?.on("data", (chunk: Buffer) => {
		if (settled || stderr.length >= 32 * 1024) return;
		stderr += chunk.toString("utf8");
	});
	child.stdout?.on("data", (chunk: Buffer) => {
		if (settled) return;
		stdoutBytes += chunk.length;
		if (stdoutBytes > MAX_STREAM_BYTES) {
			settle({ status: "error", error: "invalid-response" });
			return;
		}
		buffer += chunk.toString("utf8");
		let newline = buffer.indexOf("\n");
		while (newline >= 0) {
			const line = buffer.slice(0, newline).trim();
			buffer = buffer.slice(newline + 1);
			newline = buffer.indexOf("\n");
			if (!line) continue;
			let event: Record<string, unknown>;
			try {
				const rec = asRecord(JSON.parse(line));
				if (!rec) continue;
				event = rec;
			} catch {
				continue;
			}
			if (event.type === "control_response") {
				const resp = asRecord(event.response) ?? {};
				if (resp.request_id === "init-1") {
					if (resp.subtype === "error") {
						const msg = `${typeof resp.error === "string" ? resp.error : ""} ${stderr}`;
						settle(
							looksLikeSignInError(msg)
								? { status: "unsupported", unsupportedReason: "not-signed-in" }
								: { status: "unsupported", unsupportedReason: "version" },
						);
						return;
					}
					requestUsage();
					continue;
				}
				if (resp.request_id === "usage-1") {
					if (resp.subtype === "error") {
						const msg = `${typeof resp.error === "string" ? resp.error : ""} ${stderr}`;
						if (looksLikeApiKeyError(msg)) settle({ status: "unsupported", unsupportedReason: "api-key" });
						else if (looksLikeSignInError(msg))
							settle({ status: "unsupported", unsupportedReason: "not-signed-in" });
						else if (looksLikeRateLimitError(msg)) settle({ status: "error", error: "rate-limited" });
						else if (/unknown|unsupported|invalid|subtype/i.test(msg)) {
							settle({ status: "unsupported", unsupportedReason: "version" });
						} else settle({ status: "error", error: "probe-failed" });
						return;
					}
					settle(parseClaudeUsageResponse(resp.response ?? resp, { source: "cli" }));
					return;
				}
			}
		}
	});
	child.once("error", () => settle({ status: "error", error: "probe-failed" }));
	child.once("close", () => {
		if (settled) return;
		if (looksLikeApiKeyError(stderr)) settle({ status: "unsupported", unsupportedReason: "api-key" });
		else if (looksLikeSignInError(stderr)) settle({ status: "unsupported", unsupportedReason: "not-signed-in" });
		else if (looksLikeRateLimitError(stderr)) settle({ status: "error", error: "rate-limited" });
		else settle({ status: "error", error: "probe-failed" });
	});
	send({ type: "control_request", request_id: "init-1", request: { subtype: "initialize" } });
	return promise;
}

// ── OpenCode Go (`opencode api` or env `OPENCODE_API_KEY`) ──────────────────

export function parseOpenCodeUsageOutput(payload: unknown): ParsedProbeResult {
	const root = asRecord(payload);
	const usage = asRecord(root?.usage) ?? asRecord(asRecord(root?.data)?.go);
	if (!usage) return { status: "unsupported", unsupportedReason: "unavailable" };
	const readMeter = (raw: unknown, window: string, label?: string): LocalQuotaWindow | null => {
		const rec = asRecord(raw);
		if (!rec || typeof rec.percent !== "number" || !Number.isFinite(rec.percent)) return null;
		return {
			window,
			...(label ? { label } : {}),
			remainingFraction: clamp01(1 - rec.percent / 100),
			resetAt: resetTimeEpoch(rec.resetsAt),
			disabled: false,
		};
	};
	const windows: LocalQuotaWindow[] = [];
	const rolling = readMeter(usage.rolling, "5h");
	const weekly = readMeter(usage.weekly, "weekly");
	const monthly = readMeter(usage.monthly, "monthly", "Monthly");
	if (rolling) windows.push(rolling);
	if (weekly) windows.push(weekly);
	if (monthly) windows.push(monthly);
	if (windows.length === 0) return { status: "unsupported", unsupportedReason: "unavailable" };
	return { status: "ok", groups: [{ label: null, description: null, windows }], planType: "Go", source: "cli" };
}

export async function probeOpenCodeQuota(
	executable: string,
	opts: LocalQuotaProbeOptions = {},
): Promise<ParsedProbeResult> {
	const env = sanitizeEnv(opts.env);
	const apiKey = textOrNull(env.OPENCODE_API_KEY);
	if (apiKey) {
		const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
		try {
			const response = await fetchImpl(OPENCODE_GO_USAGE_URL, {
				headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
				signal: AbortSignal.timeout(opts.timeoutMs ?? OPENCODE_TIMEOUT_MS),
			});
			if (response.status === 403) return { status: "unsupported", unsupportedReason: "api-key" };
			if (response.status === 401) return { status: "unsupported", unsupportedReason: "not-signed-in" };
			if (response.status === 429) return { status: "error", error: "rate-limited" };
			if (!response.ok) return { status: "error", error: "probe-failed" };
			const body = await response.json();
			return parseOpenCodeUsageOutput(body);
		} catch {
			return { status: "error", error: "probe-failed" };
		}
	}
	const result = await runCommand([executable, "api", "--standalone", "GET", "/api/experimental/usage/limits"], {
		timeoutMs: opts.timeoutMs ?? OPENCODE_TIMEOUT_MS,
		env,
		signal: opts.signal,
		cwd: opts.cwd,
	});
	if (!result.ok) {
		if (result.timedOut) return { status: "error", error: "timeout" };
		if (looksLikeUnknownCommand(result.stderr)) return { status: "unsupported", unsupportedReason: "version" };
		if (looksLikeSignInError(result.stderr)) return { status: "unsupported", unsupportedReason: "not-signed-in" };
		if (looksLikeRateLimitError(result.stderr)) return { status: "error", error: "rate-limited" };
		return { status: "error", error: "probe-failed" };
	}
	try {
		return parseOpenCodeUsageOutput(JSON.parse(result.stdout));
	} catch {
		return { status: "error", error: "invalid-response" };
	}
}

// ── Grok CLI (`grok usage --json`) ──────────────────────────────────────────

function parseMoneyNumber(value: unknown): number | null {
	const raw = asRecord(value)?.val ?? value;
	const num = typeof raw === "string" ? Number.parseFloat(raw) : raw;
	return typeof num === "number" && Number.isFinite(num) ? num : null;
}

export function parseGrokUsagePayload(stdout: string): ParsedProbeResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return { status: "error", error: "invalid-response" };
	}
	const root = asRecord(parsed);
	if (!root) return { status: "error", error: "invalid-response" };
	const body = asRecord(root.config) ? root : (asRecord(root.result) ?? root);
	const config = asRecord(body.config) ?? body;
	const period = asRecord(config.currentPeriod);
	const periodEnd = resetTimeEpoch(period?.end ?? config.billingPeriodEnd ?? config.resetAt ?? config.reset_time);
	const windows: LocalQuotaWindow[] = [];
	const usedPercent =
		typeof config.creditUsagePercent === "number" && Number.isFinite(config.creditUsagePercent)
			? config.creditUsagePercent
			: typeof config.usedPercent === "number" && Number.isFinite(config.usedPercent)
				? config.usedPercent
				: config.isUnifiedBillingUser === true && period?.type === "USAGE_PERIOD_TYPE_WEEKLY"
					? 0
					: null;
	if (usedPercent !== null) {
		const isMonthly = /month/i.test(String(period?.type ?? ""));
		windows.push({
			window: isMonthly ? "monthly" : "weekly",
			remainingFraction: clamp01(1 - usedPercent / 100),
			resetAt: periodEnd,
			disabled: false,
		});
	} else {
		const limit = parseMoneyNumber(config.monthlyLimit);
		const used = parseMoneyNumber(config.used);
		if (limit !== null && used !== null && limit > 0) {
			windows.push({
				window: "monthly",
				remainingFraction: clamp01(1 - used / limit),
				resetAt: periodEnd,
				disabled: false,
			});
		}
	}
	if (windows.length === 0 && Array.isArray(config.windows)) {
		for (const rawItem of config.windows) {
			const item = asRecord(rawItem);
			const window = textOrNull(item?.window) ?? textOrNull(item?.name);
			if (!item || !window) continue;
			const remaining =
				clamp01(item.remainingFraction) ??
				clamp01(item.remaining_fraction) ??
				(typeof item.usedPercent === "number" && Number.isFinite(item.usedPercent)
					? clamp01(1 - item.usedPercent / 100)
					: null);
			windows.push({
				window,
				remainingFraction: remaining,
				resetAt: resetTimeEpoch(item.resetAt ?? item.reset_time ?? item.resetsAt),
				disabled: item.disabled === true,
			});
		}
	}
	if (windows.length === 0) return { status: "error", error: "invalid-response" };
	const planType = textOrNull(body.subscription_tier ?? config.subscriptionTier ?? config.planType);
	return {
		status: "ok",
		groups: [{ label: null, description: null, windows }],
		...(planType ? { planType } : {}),
		source: "cli",
	};
}

export async function probeGrokQuota(
	executable: string,
	opts: LocalQuotaProbeOptions = {},
): Promise<ParsedProbeResult> {
	if (latchedUnsupportedGrok.has(executable)) {
		return { status: "unsupported", unsupportedReason: "version" };
	}
	const result = await runCommand([executable, "usage", "--json"], {
		timeoutMs: opts.timeoutMs ?? GROK_TIMEOUT_MS,
		env: sanitizeEnv(opts.env),
		signal: opts.signal,
		cwd: opts.cwd,
	});
	if (!result.ok) {
		if (result.timedOut) return { status: "error", error: "timeout" };
		if (looksLikeUnknownCommand(result.stderr)) {
			latchedUnsupportedGrok.add(executable);
			return { status: "unsupported", unsupportedReason: "version" };
		}
		if (looksLikeSignInError(result.stderr)) return { status: "unsupported", unsupportedReason: "not-signed-in" };
		if (looksLikeRateLimitError(result.stderr)) return { status: "error", error: "rate-limited" };
		return { status: "error", error: "probe-failed" };
	}
	return parseGrokUsagePayload(result.stdout);
}

// ── Dispatcher + Normalized Store ───────────────────────────────────────────

export async function probeLocalAgentQuota(
	engineId: string,
	executable: string,
	opts: LocalQuotaProbeOptions = {},
): Promise<ParsedProbeResult> {
	const base = engineId.split("@")[0] ?? engineId;
	if (base === "claude") return probeClaudeQuota(executable, opts);
	if (base === "codex") return probeCodexQuota(executable, opts);
	if (base === "antigravity") return probeAntigravityQuota(executable, opts);
	if (base === "opencode") return probeOpenCodeQuota(executable, opts);
	if (base === "grok") return probeGrokQuota(executable, opts);
	return { status: "unsupported", unsupportedReason: "unavailable" };
}

interface QuotaCacheEntry {
	result: LocalAgentQuotaResult;
	updatedAt: number;
	nextAllowedAt: number;
	errorCount: number;
}

export interface LocalAgentQuotaStoreOptions {
	now?: () => number;
	probe?: (engineId: string, executable: string, opts: LocalQuotaProbeOptions) => Promise<ParsedProbeResult>;
}

export class LocalAgentQuotaStore {
	readonly #now: () => number;
	readonly #probe: (engineId: string, executable: string, opts: LocalQuotaProbeOptions) => Promise<ParsedProbeResult>;
	readonly #cache = new Map<string, QuotaCacheEntry>();
	readonly #inflight = new Map<string, Promise<LocalAgentQuotaResult>>();

	constructor(options: LocalAgentQuotaStoreOptions = {}) {
		this.#now = options.now ?? Date.now;
		this.#probe = options.probe ?? probeLocalAgentQuota;
	}

	peek(route: string): LocalAgentQuotaResult | null {
		return this.#cache.get(route)?.result ?? null;
	}

	peekAll(): Record<string, LocalAgentQuotaResult> {
		const out: Record<string, LocalAgentQuotaResult> = {};
		for (const [route, entry] of this.#cache) out[route] = entry.result;
		return out;
	}

	invalidate(route?: string): void {
		if (route) {
			this.#cache.delete(route);
			this.#inflight.delete(route);
		} else {
			this.#cache.clear();
			this.#inflight.clear();
		}
	}

	async read(
		route: string,
		executable: string,
		opts: LocalQuotaProbeOptions & { refresh?: boolean } = {},
	): Promise<LocalAgentQuotaResult> {
		const now = this.#now();
		const cached = this.#cache.get(route);
		if (!opts.refresh && cached && now < cached.nextAllowedAt) {
			return cached.result;
		}
		const existing = this.#inflight.get(route);
		if (existing) return existing;

		const run = (async (): Promise<LocalAgentQuotaResult> => {
			let raw: ParsedProbeResult;
			try {
				raw = await this.#probe(route, executable, opts);
			} catch (err) {
				logger.debug("Local agent quota probe failed", { route, error: String(err) });
				raw = { status: "error", error: "probe-failed" };
			}
			const at = this.#now();
			const prev = this.#cache.get(route);
			if (raw.status === "ok") {
				const normalized: LocalAgentQuotaResult = {
					status: "ok",
					fetchedAt: at,
					groups: raw.groups ?? [],
					...(raw.planType ? { planType: raw.planType } : {}),
					...(raw.codexCredits ? { codexCredits: true as const } : {}),
					source: raw.source ?? "cli",
					unsupportedReason: null,
					error: null,
				};
				this.#cache.set(route, {
					result: normalized,
					updatedAt: at,
					nextAllowedAt: at + QUOTA_TTL_MS,
					errorCount: 0,
				});
				return normalized;
			}
			if (raw.status === "unsupported") {
				const normalized: LocalAgentQuotaResult = {
					status: "unsupported",
					fetchedAt: at,
					groups: [],
					unsupportedReason: raw.unsupportedReason ?? "unavailable",
					error: null,
				};
				this.#cache.set(route, {
					result: normalized,
					updatedAt: at,
					nextAllowedAt: at + UNSUPPORTED_TTL_MS,
					errorCount: 0,
				});
				return normalized;
			}
			const errorCode = raw.error ?? "probe-failed";
			const errorCount = (prev?.errorCount ?? 0) + 1;
			const backoff =
				errorCode === "rate-limited"
					? RATE_LIMIT_BACKOFF_MS
					: Math.min(ERROR_BACKOFF_MAX_MS, ERROR_BACKOFF_BASE_MS * 2 ** Math.max(0, errorCount - 1));
			// Keep-last-good: preserve prior OK readings marked stale instead of blanking UI.
			const normalized: LocalAgentQuotaResult =
				prev?.result.status === "ok"
					? { ...prev.result, stale: true, staleError: errorCode }
					: {
							status: "error",
							fetchedAt: at,
							groups: [],
							unsupportedReason: null,
							error: errorCode,
						};
			this.#cache.set(route, {
				result: normalized,
				updatedAt: at,
				nextAllowedAt: at + backoff,
				errorCount,
			});
			return normalized;
		})().finally(() => {
			if (this.#inflight.get(route) === run) this.#inflight.delete(route);
		});
		this.#inflight.set(route, run);
		return run;
	}

	/** Merge passive live windows from Claude `rate_limit_event` without spawning a CLI. */
	ingestClaudeLiveEvent(route: string, info: unknown): boolean {
		const windows = parseClaudeRateLimitEvent(info);
		if (!windows || windows.length === 0) return false;
		const at = this.#now();
		const prev = this.#cache.get(route)?.result;
		const existing = prev?.status === "ok" && prev.groups[0]?.windows ? [...prev.groups[0].windows] : [];
		const merged = new Map<string, LocalQuotaWindow>();
		for (const win of existing) merged.set(`${win.window}:${win.label ?? ""}`, win);
		for (const win of windows) merged.set(`${win.window}:${win.label ?? ""}`, win);
		const result: LocalAgentQuotaResult = {
			status: "ok",
			fetchedAt: at,
			groups: [{ label: null, description: null, windows: [...merged.values()] }],
			...(prev?.planType ? { planType: prev.planType } : {}),
			source: "live",
			unsupportedReason: null,
			error: null,
		};
		this.#cache.set(route, {
			result,
			updatedAt: at,
			nextAllowedAt: at + QUOTA_TTL_MS,
			errorCount: 0,
		});
		return true;
	}

	/** Merge passive live snapshot from Codex `account/rateLimits/updated`. */
	ingestCodexLiveEvent(route: string, params: unknown): boolean {
		const parsed = parseCodexRateLimits(params, { source: "live", ignoreNonMain: true });
		if (parsed?.status !== "ok") return false;
		const at = this.#now();
		const prev = this.#cache.get(route)?.result;
		const groups = (parsed.groups ?? []).length > 0 ? parsed.groups! : (prev?.groups ?? []);
		if (groups.length === 0) return false;
		const result: LocalAgentQuotaResult = {
			status: "ok",
			fetchedAt: at,
			groups,
			planType: parsed.planType ?? prev?.planType,
			...(parsed.codexCredits || prev?.codexCredits ? { codexCredits: true as const } : {}),
			source: "live",
			unsupportedReason: null,
			error: null,
		};
		this.#cache.set(route, {
			result,
			updatedAt: at,
			nextAllowedAt: at + QUOTA_TTL_MS,
			errorCount: 0,
		});
		return true;
	}
}

export const defaultLocalAgentQuotaStore = new LocalAgentQuotaStore();

// ── UsageReport conversion ──────────────────────────────────────────────────

function windowDurationMsOf(windowId: string): number | undefined {
	if (windowId === "5h") return 5 * 60 * 60 * 1000;
	if (windowId === "weekly") return 7 * 24 * 60 * 60 * 1000;
	if (windowId === "monthly") return 30 * 24 * 60 * 60 * 1000;
	const hours = /^(\d+)h$/.exec(windowId);
	if (hours) return Number(hours[1]) * 60 * 60 * 1000;
	const days = /^(\d+)d$/.exec(windowId);
	if (days) return Number(days[1]) * 24 * 60 * 60 * 1000;
	return undefined;
}

function windowLabelOf(win: LocalQuotaWindow): string {
	if (win.label) return win.label;
	if (win.window === "5h") return "5-hour";
	if (win.window === "weekly") return "Weekly";
	if (win.window === "monthly") return "Monthly";
	return win.window;
}

function statusOfFraction(usedFraction: number | undefined, disabled: boolean): UsageStatus {
	if (disabled || usedFraction === undefined) return "unknown";
	if (usedFraction >= 1) return "exhausted";
	if (usedFraction >= 0.8) return "warning";
	return "ok";
}

export function localQuotaToUsageReport(
	route: string,
	result: LocalAgentQuotaResult,
	meta: LocalQuotaTargetMeta,
): UsageReport | null {
	if (result.status !== "ok" || result.groups.length === 0) return null;
	const limits: UsageLimit[] = [];
	for (const [groupIdx, group] of result.groups.entries()) {
		for (const [winIdx, win] of group.windows.entries()) {
			const remainingFraction = win.disabled ? undefined : (win.remainingFraction ?? undefined);
			const usedFraction =
				remainingFraction !== undefined ? Math.min(1, Math.max(0, 1 - remainingFraction)) : undefined;
			const baseLabel = windowLabelOf(win);
			const label = group.label ? `${group.label} · ${baseLabel}` : baseLabel;
			const durationMs = windowDurationMsOf(win.window);
			limits.push({
				id: `${route}:${groupIdx}:${win.window}:${win.label ?? winIdx}`,
				label,
				scope: {
					provider: meta.engineId,
					...(meta.profileId
						? { accountId: meta.profileId }
						: meta.accountLabel
							? { accountId: meta.accountLabel }
							: {}),
					...(group.label ? { tier: group.label } : {}),
					windowId: win.window,
				},
				window: {
					id: win.window,
					label: baseLabel,
					...(durationMs !== undefined ? { durationMs } : {}),
					...(win.resetAt !== null ? { resetsAt: win.resetAt } : {}),
				},
				amount: {
					unit: "percent",
					...(usedFraction !== undefined ? { usedFraction, used: Math.round(usedFraction * 100) } : {}),
					...(remainingFraction !== undefined ? { remainingFraction } : {}),
				},
				status: statusOfFraction(usedFraction, win.disabled),
			});
		}
	}
	if (limits.length === 0) return null;
	return {
		provider: meta.engineId,
		fetchedAt: result.fetchedAt ?? Date.now(),
		limits,
		metadata: {
			source: "local-cli",
			engineId: meta.engineId,
			engineName: meta.engineName,
			route,
			...(meta.profileId ? { profileId: meta.profileId } : {}),
			...(meta.profileName ? { profileName: meta.profileName } : {}),
			...(meta.accountLabel ? { accountLabel: meta.accountLabel } : {}),
			...(meta.email ? { email: meta.email } : {}),
			...(result.planType ? { planType: result.planType } : {}),
			...(result.codexCredits ? { codexCredits: true } : {}),
			...(result.stale ? { stale: true } : {}),
			...(result.staleError ? { staleError: result.staleError } : {}),
			...(result.source ? { quotaSource: result.source } : {}),
			quotaStatus: result.status,
		},
	};
}
