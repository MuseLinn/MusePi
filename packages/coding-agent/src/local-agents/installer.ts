/**
 * Managed one-click CLI installer for built-in local coding agents.
 *
 * Installs npm-distributed CLIs strictly inside MusePi's isolated prefix
 * (`managedLocalAgentsPrefix()` -> `<agentDir>/local-agents/packages`), never
 * mutating the user's global npm/bun/system paths. Detection appends the
 * managed bin dirs LAST so system installs always win.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir, logger } from "@musepi/pi-utils";
import { planSpawn } from "../connectors/cli";
import { defaultAcpSharedServerPool } from "./acp-shared-server";
import { parseCliVersion } from "./detect";
import { acquireLocalAgentUpdateGate } from "./provider";
import { BUILTIN_LOCAL_AGENTS, builtinLocalAgent, type LocalAgentEngine } from "./registry";
import { managedLocalAgentsBinDirs, managedLocalAgentsPrefix } from "./updates";

const INSTALL_TIMEOUT_MS = 5 * 60_000;
const VERSION_REPROBE_TIMEOUT_MS = 15_000;

export type LocalAgentInstallState = "idle" | "installing" | "installed" | "failed";

export interface LocalAgentInstallStatus {
	engineId: string;
	state: LocalAgentInstallState;
	step?: string;
	version?: string;
	command?: string;
	error?: string;
	updatedAt: number;
}

export interface InstallRunResult {
	ok: boolean;
	output: string;
}

export interface LocalAgentInstallManagerOptions {
	engines?: readonly LocalAgentEngine[];
	agentDir?: string;
	platform?: NodeJS.Platform;
	run?: (program: string, args: readonly string[], cwd: string, timeoutMs: number) => Promise<InstallRunResult>;
	findManagedBin?: (engine: LocalAgentEngine) => string | undefined;
	reprobeVersion?: (binPath: string, versionArgs: readonly string[]) => Promise<string | null>;
	acquireGate?: (engineId: string) => Promise<() => void>;
	retireShared?: (engineId: string) => void;
	onChanged?: () => void;
	now?: () => number;
}

function tailLine(text: string): string {
	return (
		text
			.split(/\r?\n/)
			.map(line => line.trim())
			.filter(Boolean)
			.at(-1)
			?.slice(0, 300) ?? ""
	);
}

/** Ensure `<prefix>` and its private `package.json` exist so bun/npm never walk up to an ancestor project. */
export function ensureManagedPrefix(prefix: string): void {
	fs.mkdirSync(prefix, { recursive: true });
	const pkgJsonPath = path.join(prefix, "package.json");
	if (!fs.existsSync(pkgJsonPath)) {
		fs.writeFileSync(
			pkgJsonPath,
			`${JSON.stringify({ name: "musepi-managed-local-agents", private: true }, null, 2)}\n`,
			"utf8",
		);
	}
}

function defaultBunProgram(): string {
	return typeof process.versions.bun === "string" && process.execPath ? process.execPath : "bun";
}

async function defaultRunInstall(
	program: string,
	args: readonly string[],
	cwd: string,
	timeoutMs: number,
): Promise<InstallRunResult> {
	const env: Record<string, string | undefined> = { ...process.env };
	const plan = planSpawn([program, ...args], env.PATH ?? "");
	let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
	try {
		proc = Bun.spawn({
			cmd: plan.argv,
			windowsVerbatimArguments: plan.verbatim,
			windowsHide: true,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			cwd,
			env,
		});
	} catch (error) {
		return { ok: false, output: error instanceof Error ? error.message : String(error) };
	}
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		try {
			proc.kill();
		} catch {
			// process already exited
		}
	}, timeoutMs);
	timer.unref?.();
	try {
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text().catch(() => ""),
			new Response(proc.stderr).text().catch(() => ""),
			proc.exited.catch(() => -1),
		]);
		const output = `${stdout}\n${stderr}`.trim();
		if (timedOut) return { ok: false, output: output || `Timed out after ${Math.round(timeoutMs / 1000)}s` };
		return { ok: exitCode === 0, output };
	} finally {
		clearTimeout(timer);
	}
}

function defaultFindManagedBin(
	engine: LocalAgentEngine,
	agentDir: string,
	platform: NodeJS.Platform,
): string | undefined {
	const binName = engine.install?.managed?.bin ?? engine.command;
	const joiner = platform === "win32" ? path.win32.join : path.join;
	for (const dir of managedLocalAgentsBinDirs(agentDir, platform)) {
		const candidates =
			platform === "win32"
				? [
						joiner(dir, `${binName}.cmd`),
						joiner(dir, `${binName}.bat`),
						joiner(dir, `${binName}.exe`),
						joiner(dir, binName),
					]
				: [joiner(dir, binName)];
		for (const candidate of candidates) {
			try {
				if (fs.statSync(candidate).isFile()) return candidate;
			} catch {
				// continue checking
			}
		}
	}
	return undefined;
}

export class LocalAgentInstallManager {
	readonly #engines: Map<string, LocalAgentEngine>;
	readonly #agentDir: string | undefined;
	readonly #platform: NodeJS.Platform;
	readonly #run: (
		program: string,
		args: readonly string[],
		cwd: string,
		timeoutMs: number,
	) => Promise<InstallRunResult>;
	readonly #findManagedBin: (engine: LocalAgentEngine) => string | undefined;
	readonly #reprobeVersion: (binPath: string, versionArgs: readonly string[]) => Promise<string | null>;
	readonly #acquireGate: (engineId: string) => Promise<() => void>;
	readonly #retireShared: (engineId: string) => void;
	readonly #onChanged: () => void;
	readonly #now: () => number;

	readonly #statuses = new Map<string, LocalAgentInstallStatus>();
	readonly #inflight = new Map<string, Promise<LocalAgentInstallStatus>>();

	constructor(options: LocalAgentInstallManagerOptions = {}) {
		this.#engines = new Map((options.engines ?? BUILTIN_LOCAL_AGENTS).map(e => [e.id, e]));
		this.#agentDir = options.agentDir;
		this.#platform = options.platform ?? process.platform;
		this.#run = options.run ?? defaultRunInstall;
		this.#findManagedBin =
			options.findManagedBin ?? (engine => defaultFindManagedBin(engine, this.#resolveAgentDir(), this.#platform));
		this.#reprobeVersion =
			options.reprobeVersion ??
			(async (binPath, versionArgs) => {
				const res = await this.#run(binPath, versionArgs, this.#prefix(), VERSION_REPROBE_TIMEOUT_MS);
				if (!res.ok && !res.output) return null;
				return parseCliVersion(res.output) ?? null;
			});
		this.#acquireGate = options.acquireGate ?? acquireLocalAgentUpdateGate;
		this.#retireShared = options.retireShared ?? (engineId => defaultAcpSharedServerPool.retire({ engineId }));
		this.#onChanged = options.onChanged ?? (() => {});
		this.#now = options.now ?? Date.now;
	}

	#resolveAgentDir(): string {
		return this.#agentDir ?? getAgentDir();
	}

	#prefix(): string {
		return managedLocalAgentsPrefix(this.#resolveAgentDir());
	}

	#engine(engineId: string): LocalAgentEngine | undefined {
		return this.#engines.get(engineId) ?? builtinLocalAgent(engineId);
	}

	status(engineId: string): LocalAgentInstallStatus {
		return (
			this.#statuses.get(engineId) ?? {
				engineId,
				state: "idle",
				updatedAt: this.#now(),
			}
		);
	}

	allStatuses(): Record<string, LocalAgentInstallStatus> {
		const out: Record<string, LocalAgentInstallStatus> = {};
		for (const [id, st] of this.#statuses) out[id] = st;
		return out;
	}

	/** Start (or join) a single-flight managed install into `<agentDir>/local-agents/packages`. */
	startInstall(engineId: string): LocalAgentInstallStatus {
		const existing = this.#statuses.get(engineId);
		if (existing?.state === "installing") return existing;
		const engine = this.#engine(engineId);
		const managed = engine?.install?.managed;
		if (!engine || !managed || managed.kind !== "npm") {
			const failed: LocalAgentInstallStatus = {
				engineId,
				state: "failed",
				error: engine
					? `${engine.name} does not support managed one-click installation`
					: `Unknown local agent "${engineId}"`,
				updatedAt: this.#now(),
			};
			this.#statuses.set(engineId, failed);
			return failed;
		}
		const pkg = managed.package;
		const status: LocalAgentInstallStatus = {
			engineId,
			state: "installing",
			step: "preparing",
			command: `bun add --cwd "${this.#prefix()}" ${pkg}`,
			updatedAt: this.#now(),
		};
		this.#statuses.set(engineId, status);

		const run = this.#executeInstall(engine, pkg).finally(() => {
			this.#inflight.delete(engineId);
		});
		this.#inflight.set(engineId, run);
		return status;
	}

	/** Wait for an in-flight install to complete (tests & diagnostics). */
	async waitFor(engineId: string): Promise<LocalAgentInstallStatus> {
		const pending = this.#inflight.get(engineId);
		if (pending) return pending;
		return this.status(engineId);
	}

	async #executeInstall(engine: LocalAgentEngine, pkg: string): Promise<LocalAgentInstallStatus> {
		const prefix = this.#prefix();
		const npmBin = this.#platform === "win32" ? "npm.cmd" : "npm";
		try {
			ensureManagedPrefix(prefix);
			this.#statuses.set(engine.id, {
				engineId: engine.id,
				state: "installing",
				step: "installing",
				command: `bun add --cwd "${prefix}" ${pkg}`,
				updatedAt: this.#now(),
			});
			logger.info("managed local-agent install starting", { engineId: engine.id, pkg, prefix });
			let res = await this.#run(defaultBunProgram(), ["add", "--cwd", prefix, pkg], prefix, INSTALL_TIMEOUT_MS);
			if (!res.ok) {
				logger.warn("managed local-agent bun add failed, falling back to npm install", {
					engineId: engine.id,
					pkg,
					detail: tailLine(res.output),
				});
				this.#statuses.set(engine.id, {
					engineId: engine.id,
					state: "installing",
					step: "npm-fallback",
					command: `${npmBin} install --prefix "${prefix}" ${pkg}`,
					updatedAt: this.#now(),
				});
				res = await this.#run(npmBin, ["install", "--prefix", prefix, pkg], prefix, INSTALL_TIMEOUT_MS);
			}
			if (!res.ok) {
				const failed: LocalAgentInstallStatus = {
					engineId: engine.id,
					state: "failed",
					error: tailLine(res.output) || "package installation failed",
					updatedAt: this.#now(),
				};
				this.#statuses.set(engine.id, failed);
				return failed;
			}
			this.#statuses.set(engine.id, {
				engineId: engine.id,
				state: "installing",
				step: "verifying",
				updatedAt: this.#now(),
			});
			const binPath = this.#findManagedBin(engine);
			if (!binPath) {
				const failed: LocalAgentInstallStatus = {
					engineId: engine.id,
					state: "failed",
					error: `installed ${pkg}, but executable "${engine.install?.managed?.bin ?? engine.command}" was not found`,
					updatedAt: this.#now(),
				};
				this.#statuses.set(engine.id, failed);
				return failed;
			}
			const version = await this.#reprobeVersion(binPath, engine.versionArgs ?? ["--version"]).catch(() => null);
			this.#onChanged();
			const done: LocalAgentInstallStatus = {
				engineId: engine.id,
				state: "installed",
				...(version ? { version } : {}),
				updatedAt: this.#now(),
			};
			this.#statuses.set(engine.id, done);
			return done;
		} catch (error) {
			const failed: LocalAgentInstallStatus = {
				engineId: engine.id,
				state: "failed",
				error: error instanceof Error ? error.message : String(error),
				updatedAt: this.#now(),
			};
			this.#statuses.set(engine.id, failed);
			return failed;
		}
	}

	/** Remove a MusePi-managed package while holding the engine update gate. */
	async uninstallManaged(engineId: string): Promise<{ ok: boolean; engineId: string; error?: string }> {
		const engine = this.#engine(engineId);
		const managed = engine?.install?.managed;
		if (!engine || !managed || managed.kind !== "npm") {
			return { ok: false, engineId, error: `No managed package descriptor for "${engineId}"` };
		}
		const prefix = this.#prefix();
		const pkg = managed.package;
		const npmBin = this.#platform === "win32" ? "npm.cmd" : "npm";
		let releaseGate: (() => void) | null = null;
		try {
			releaseGate = await this.#acquireGate(engineId);
			this.#retireShared(engineId);
			ensureManagedPrefix(prefix);
			let res = await this.#run(defaultBunProgram(), ["remove", "--cwd", prefix, pkg], prefix, INSTALL_TIMEOUT_MS);
			if (!res.ok) {
				res = await this.#run(npmBin, ["uninstall", "--prefix", prefix, pkg], prefix, INSTALL_TIMEOUT_MS);
			}
			if (!res.ok) {
				return { ok: false, engineId, error: tailLine(res.output) || "uninstall failed" };
			}
			this.#statuses.set(engineId, { engineId, state: "idle", updatedAt: this.#now() });
			this.#onChanged();
			return { ok: true, engineId };
		} catch (error) {
			return {
				ok: false,
				engineId,
				error: error instanceof Error ? error.message : String(error),
			};
		} finally {
			releaseGate?.();
		}
	}
}
