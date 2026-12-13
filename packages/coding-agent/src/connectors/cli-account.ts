/**
 * Managed CLI account service.
 *
 * One implementation of the managed account lifecycle exposed as `ctx.cliAccounts`
 * (check / link / sign-in / sign-out, strictly serial per connector): a pinned
 * vendor CLI is installed into the isolated prefix, its own install script
 * fetches the platform binary (GitHub first, npm mirror fallback, SHA-256
 * verified there), and every later operation runs the resulting absolute
 * binary path — never a bare name another package could shadow on PATH.
 *
 * The account spec lives on the catalog entry (`ConnectorCliSpec.account`);
 * this service owns execution and persistence. Credentials stay where the
 * vendor CLI keeps them (its default config, shared with the user's own
 * terminal): MusePi stores only the observed state.
 */

import { accessSync, constants } from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { cliConnectorPrefix, cliEnvWithPath, installCliConnector, killCliProcess, planSpawn } from "./cli";
import { readConnectorState, setConnectorCliAccount } from "./state";
import type { ConnectorCatalogEntry, ConnectorCliAccountSpec, ConnectorCliAccountState } from "./types";

const CHECK_TIMEOUT_MS = 60_000;
const LINK_TIMEOUT_MS = 10 * 60_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const INSTALL_SCRIPT_TIMEOUT_MS = 120_000;
const SIGNED_OUT_STATUSES = new Set(["missing", "not_configured", "needs_refresh"]);
const SETUP_LINK_LINE = /^\s*(https:\/\/\S+)\s*$/u;

export interface CliAccountRunResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
}

export interface CliAccountRunOptions {
	timeoutMs: number;
	/** Called per stdout line as it arrives (login progress events). */
	onStdoutLine?: (line: string) => void;
	/** Called per stderr line as it arrives (setup link claim). */
	onStderrLine?: (line: string) => void;
}

/** Spawn seam: production spawns for real; tests inject a fake binary's voice. */
export type CliAccountRunner = (
	argv: string[],
	env: Record<string, string>,
	options: CliAccountRunOptions,
) => Promise<CliAccountRunResult>;

async function defaultRunner(
	argv: string[],
	env: Record<string, string>,
	options: CliAccountRunOptions,
): Promise<CliAccountRunResult> {
	const plan = planSpawn(argv, env.PATH ?? "");
	let timedOut = false;
	const proc = Bun.spawn({
		cmd: plan.argv,
		windowsVerbatimArguments: plan.verbatim,
		stdout: "pipe",
		stderr: "pipe",
		env,
		cwd: getAgentDir(),
	});
	const timer = setTimeout(() => {
		timedOut = true;
		killCliProcess(proc);
	}, options.timeoutMs);
	const pump = async (stream: ReadableStream<Uint8Array>, onLine?: (line: string) => void): Promise<string> => {
		const reader = stream.getReader();
		const decoder = new TextDecoder();
		let text = "";
		let carry = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const chunk = decoder.decode(value, { stream: true });
			text += chunk;
			if (onLine) {
				carry += chunk;
				const lines = carry.split("\n");
				carry = lines.pop() ?? "";
				for (const line of lines) onLine(line);
			}
		}
		if (onLine && carry) onLine(carry);
		return text;
	};
	try {
		const [stdout, stderr] = await Promise.all([
			pump(proc.stdout as ReadableStream<Uint8Array>, options.onStdoutLine),
			pump(proc.stderr as ReadableStream<Uint8Array>, options.onStderrLine),
		]);
		const exitCode = await proc.exited;
		return { exitCode, stdout, stderr, timedOut };
	} catch (error) {
		return {
			exitCode: null,
			stdout: "",
			stderr: error instanceof Error ? error.message : String(error),
			timedOut,
		};
	} finally {
		clearTimeout(timer);
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

/** Whether a claimed URL points at an allowed host (exact or subdomain). */
export function linkHostAllowed(url: string, allowedHosts: readonly string[] | undefined): boolean {
	if (!allowedHosts || allowedHosts.length === 0) return true;
	let hostname: string;
	try {
		hostname = new URL(url).hostname.toLowerCase();
	} catch {
		return false;
	}
	return allowedHosts.some(host => {
		const allowed = host.toLowerCase();
		return hostname === allowed || hostname.endsWith(`.${allowed}`);
	});
}

/** The setup URL a link command printed, first claim only, whitelist enforced. */
export function claimSetupLink(stderr: string, allowedHosts: readonly string[] | undefined): string | undefined {
	for (const line of stderr.split("\n")) {
		const match = SETUP_LINK_LINE.exec(line);
		if (match?.[1] && linkHostAllowed(match[1], allowedHosts)) return match[1];
	}
	return undefined;
}

export interface CliCheckOutcome {
	state: Exclude<ConnectorCliAccountState["state"], "unprepared" | "prepared">;
	appId?: string;
	userName?: string;
	openId?: string;
}

/**
 * Map one `auth status --verify --json` run onto the four check states.
 * Throws on output that is neither a status document nor the vendor's
 * not-configured refusal — an unparseable answer is not a state.
 */
export function parseCheckResult(result: CliAccountRunResult): CliCheckOutcome {
	if (result.exitCode !== 0) {
		const refusal = parseJson(result.stderr.trim());
		if (
			isRecord(refusal) &&
			refusal.ok === false &&
			isRecord(refusal.error) &&
			refusal.error.subtype === "not_configured"
		) {
			return { state: "unconfigured" };
		}
		throw new Error(
			`auth status failed (${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 300)}`,
		);
	}
	const status = parseJson(result.stdout.trim());
	if (
		!isRecord(status) ||
		typeof status.appId !== "string" ||
		status.appId.length === 0 ||
		!isRecord(status.identities)
	) {
		throw new Error("auth status returned an unrecognized document");
	}
	const user = status.identities.user;
	if (!isRecord(user)) throw new Error("auth status returned no user identity");
	const base = { appId: status.appId as string };
	const userName = typeof user.userName === "string" && user.userName.length > 0 ? user.userName : undefined;
	const openId = typeof user.openId === "string" && user.openId.length > 0 ? user.openId : undefined;
	if (user.available === true && user.verified === true) {
		return { state: "connected", ...base, ...(userName ? { userName } : {}), ...(openId ? { openId } : {}) };
	}
	return {
		state: SIGNED_OUT_STATUSES.has(String(user.status)) ? "signed-out" : "unverified",
		...base,
		...(openId ? { openId } : {}),
	};
}

export interface CliLoginProgress {
	/** Verification URL offered by a device_authorization event. */
	verificationUrl?: string;
	/** Set once authorization_complete arrives. */
	complete?: { userOpenId: string; missing: string[] };
}

/** Fold one stdout line of `auth login --json` progress into the login state. */
export function foldLoginLine(
	line: string,
	progress: CliLoginProgress,
	allowedHosts: readonly string[] | undefined,
): void {
	if (!line.startsWith("{")) return;
	const event = parseJson(line);
	if (!isRecord(event) || typeof event.event !== "string") return;
	if (
		event.event === "device_authorization" &&
		typeof event.verification_uri_complete === "string" &&
		linkHostAllowed(event.verification_uri_complete, allowedHosts)
	) {
		progress.verificationUrl = event.verification_uri_complete;
	}
	if (event.event === "authorization_complete" && typeof event.user_open_id === "string") {
		progress.complete = {
			userOpenId: event.user_open_id,
			missing: Array.isArray(event.missing) ? event.missing.filter((m): m is string => typeof m === "string") : [],
		};
	}
}

export interface CliAccountServiceDeps {
	agentDir?: string;
	runner?: CliAccountRunner;
	/** Package install seam (tests replace the real npm install). */
	installPackage?: (account: ConnectorCliAccountSpec) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
}

export interface CliAccountOpResult {
	account: ConnectorCliAccountState;
	/** Setup/login URL the operation claimed, when one was offered. */
	linkUrl?: string;
}

/**
 * Serial account operations for managed CLI connectors.
 *
 * One queue per connector id: check/link/sign-in/sign-out/prepare never run
 * concurrently against the same vendor config, so a check cannot observe a
 * half-linked app and two sign-ins cannot race one device grant.
 */
export class CliAccountService {
	readonly #agentDir: string;
	readonly #runner: CliAccountRunner;
	readonly #installPackage: (
		account: ConnectorCliAccountSpec,
	) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
	readonly #queues = new Map<string, Promise<unknown>>();

	constructor(deps: CliAccountServiceDeps = {}) {
		this.#agentDir = deps.agentDir ?? getAgentDir();
		this.#runner = deps.runner ?? defaultRunner;
		this.#installPackage =
			deps.installPackage ??
			(async account => {
				const command = `npm install -g ${account.packageName}@${account.version}`;
				const result = await installCliConnector({
					init: { darwin: command, linux: command, win32: command },
				});
				return { ok: result.ok, stdout: result.stdout, stderr: result.stderr };
			});
	}

	/** The entry's account spec, or a thrown refusal naming the missing half. */
	#spec(entry: ConnectorCatalogEntry): ConnectorCliAccountSpec {
		const account = entry.cli?.account;
		if (!account) throw new Error(`connector ${entry.id} declares no CLI account`);
		return account;
	}

	/** Absolute path of the pinned binary inside the isolated prefix. */
	binaryPath(entry: ConnectorCatalogEntry): string {
		const account = this.#spec(entry);
		const binaryName = account.binaryName ?? (process.platform === "win32" ? "lark-cli.exe" : "lark-cli");
		return path.join(cliConnectorPrefix(this.#agentDir), "node_modules", account.packageName, "bin", binaryName);
	}

	#installed(binaryPath: string): boolean {
		try {
			accessSync(binaryPath, constants.X_OK);
			return true;
		} catch {
			return false;
		}
	}

	#enqueue<T>(id: string, operation: () => Promise<T>): Promise<T> {
		const previous = this.#queues.get(id) ?? Promise.resolve();
		const run = previous.then(operation, operation);
		this.#queues.set(
			id,
			run.then(
				() => undefined,
				() => undefined,
			),
		);
		return run;
	}

	async #stored(entry: ConnectorCatalogEntry): Promise<ConnectorCliAccountState> {
		const state = await readConnectorState(this.#agentDir);
		return state.connectors[entry.id]?.cliAccount ?? { state: "unprepared" };
	}

	async #record(entry: ConnectorCatalogEntry, next: ConnectorCliAccountState): Promise<ConnectorCliAccountState> {
		await setConnectorCliAccount(entry.id, next, this.#agentDir);
		return next;
	}

	/**
	 * Install the pinned package and fetch its platform binary.
	 *
	 * The vendor's own install script owns the download (GitHub first, npm
	 * mirror fallback, at most 120s per source) and verifies the archive's
	 * SHA-256 before copying the binary into the package `bin/`: a digest
	 * mismatch fails there and leaves no executable, which this method
	 * refuses rather than falling back to whatever PATH happens to hold.
	 */
	async prepare(entry: ConnectorCatalogEntry): Promise<CliAccountOpResult> {
		return this.#enqueue(entry.id, async () => {
			const account = this.#spec(entry);
			const binary = this.binaryPath(entry);
			const stored = await this.#stored(entry);
			if (this.#installed(binary)) {
				return {
					account: await this.#record(entry, {
						...stored,
						state: stored.state === "unprepared" ? "prepared" : stored.state,
						binaryPath: binary,
					}),
				};
			}
			const install = await this.#installPackage(account);
			if (!install.ok) {
				throw new Error(
					`CLI prepare failed: ${(install.stderr || install.stdout || "unknown error").trim().slice(0, 300)}`,
				);
			}
			if (account.installScript && !this.#installed(binary)) {
				const script = path.join(
					cliConnectorPrefix(this.#agentDir),
					"node_modules",
					account.packageName,
					account.installScript,
				);
				const result = await this.#runner([process.execPath, script], cliEnvWithPath({ LARK_CLI_RUN: "true" }), {
					timeoutMs: INSTALL_SCRIPT_TIMEOUT_MS,
				});
				if (!result.timedOut && result.exitCode !== 0 && !this.#installed(binary)) {
					throw new Error(
						`CLI prepare failed: install script exited ${result.exitCode}: ${(result.stderr || result.stdout).trim().slice(0, 300)}`,
					);
				}
			}
			if (!this.#installed(binary)) {
				throw new Error(`CLI prepare left no executable at ${binary} (download or digest verification failed)`);
			}
			return { account: await this.#record(entry, { ...stored, state: "prepared", binaryPath: binary }) };
		});
	}

	async #runAccount(
		entry: ConnectorCatalogEntry,
		argvTail: string[],
		options: CliAccountRunOptions,
	): Promise<CliAccountRunResult> {
		const binary = this.binaryPath(entry);
		if (!this.#installed(binary)) {
			throw new Error(`connector ${entry.id} is not prepared: no executable at ${binary}`);
		}
		return this.#runner([binary, ...argvTail], cliEnvWithPath(), options);
	}

	/** Read the account and publish its four-state outcome. */
	async check(entry: ConnectorCatalogEntry): Promise<CliAccountOpResult> {
		return this.#enqueue(entry.id, async () => {
			const account = this.#spec(entry);
			if (!account.check) throw new Error(`connector ${entry.id} declares no account check command`);
			const stored = await this.#stored(entry);
			const result = await this.#runAccount(entry, account.check, { timeoutMs: CHECK_TIMEOUT_MS });
			const outcome = parseCheckResult(result);
			const next: ConnectorCliAccountState = {
				state: outcome.state,
				...(stored.binaryPath ? { binaryPath: stored.binaryPath } : {}),
				...(outcome.appId ? { appId: outcome.appId } : {}),
				...(outcome.userName ? { userName: outcome.userName } : {}),
				checkedAt: Date.now(),
			};
			return { account: await this.#record(entry, next) };
		});
	}

	/**
	 * Link an app (`config init --new`): claim the first whitelisted setup URL
	 * from stderr, then require the check to see a configuration.
	 */
	async link(entry: ConnectorCatalogEntry, onLink?: (url: string) => void): Promise<CliAccountOpResult> {
		return this.#enqueue(entry.id, async () => {
			const account = this.#spec(entry);
			if (!account.link) throw new Error(`connector ${entry.id} declares no account link command`);
			let claimed: string | undefined;
			const result = await this.#runAccount(entry, account.link, {
				timeoutMs: LINK_TIMEOUT_MS,
				onStderrLine: line => {
					if (claimed) return;
					const match = SETUP_LINK_LINE.exec(line);
					if (match?.[1] && linkHostAllowed(match[1], account.allowedLinkHosts)) {
						claimed = match[1];
						onLink?.(claimed);
					}
				},
			});
			if (result.exitCode !== 0) {
				throw new Error(
					`account link failed (${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 300)}`,
				);
			}
			claimed ??= claimSetupLink(result.stderr, account.allowedLinkHosts);
			const checked = await this.#checkLocked(entry);
			if (checked.state === "unconfigured") throw new Error("account link left no app configured");
			return { account: checked, ...(claimed ? { linkUrl: claimed } : {}) };
		});
	}

	/** Device-grant sign-in; exit 3 with listed missing scopes still counts as signed in. */
	async signIn(entry: ConnectorCatalogEntry, onLink?: (url: string) => void): Promise<CliAccountOpResult> {
		return this.#enqueue(entry.id, async () => {
			const account = this.#spec(entry);
			if (!account.signIn) throw new Error(`connector ${entry.id} declares no account sign-in command`);
			const progress: CliLoginProgress = {};
			let offered = false;
			const result = await this.#runAccount(entry, account.signIn, {
				timeoutMs: LOGIN_TIMEOUT_MS,
				onStdoutLine: line => {
					foldLoginLine(line, progress, account.allowedLinkHosts);
					if (progress.verificationUrl && !offered) {
						offered = true;
						onLink?.(progress.verificationUrl);
					}
				},
			});
			for (const line of result.stdout.split("\n")) foldLoginLine(line, progress, account.allowedLinkHosts);
			const complete = progress.complete;
			if (!complete || (result.exitCode !== 0 && !(result.exitCode === 3 && complete.missing.length > 0))) {
				throw new Error("account sign-in did not complete");
			}
			const checked = await this.#checkLocked(entry);
			if (checked.state !== "connected") throw new Error("account sign-in did not verify");
			return {
				account: checked,
				...(progress.verificationUrl ? { linkUrl: progress.verificationUrl } : {}),
			};
		});
	}

	/** Sign out, then publish the state that actually remains. */
	async signOut(entry: ConnectorCatalogEntry): Promise<CliAccountOpResult> {
		return this.#enqueue(entry.id, async () => {
			const account = this.#spec(entry);
			if (!account.signOut) throw new Error(`connector ${entry.id} declares no account sign-out command`);
			const result = await this.#runAccount(entry, account.signOut, { timeoutMs: CHECK_TIMEOUT_MS });
			if (result.exitCode !== 0) {
				throw new Error(
					`account sign-out failed (${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 300)}`,
				);
			}
			return { account: await this.#checkLocked(entry) };
		});
	}

	/** Check without taking the queue again (callers already hold it). */
	async #checkLocked(entry: ConnectorCatalogEntry): Promise<ConnectorCliAccountState> {
		const account = this.#spec(entry);
		if (!account.check) throw new Error(`connector ${entry.id} declares no account check command`);
		const stored = await this.#stored(entry);
		const result = await this.#runAccount(entry, account.check, { timeoutMs: CHECK_TIMEOUT_MS });
		const outcome = parseCheckResult(result);
		return this.#record(entry, {
			state: outcome.state,
			...(stored.binaryPath ? { binaryPath: stored.binaryPath } : {}),
			...(outcome.appId ? { appId: outcome.appId } : {}),
			...(outcome.userName ? { userName: outcome.userName } : {}),
			checkedAt: Date.now(),
		});
	}
}
