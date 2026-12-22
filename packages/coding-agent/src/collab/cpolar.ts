/**
 * cpolar tunnel lifecycle for collab sharing — China-friendly public HTTPS
 * tunnel alternative that does not require a custom domain.
 *
 * Authtoken is stored in MusePi's encrypted secret store under
 * `collab.cpolar.authtoken` (or detected from the user's `~/.cpolar/cpolar.yml`).
 * When launched with a MusePi-managed token, it is written to a private 0600
 * temp config file passed via `-config=...` and cleaned up on close so the
 * token never appears in argv or logs.
 */
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { spawn } from "@musepi/pi-utils/nodespawn";
import { CONNECTOR_DIR_NAME } from "../connectors/types";
import { deleteSecret, encryptedStore, mergeSecret, readSecretValue } from "../secrets/encrypted-store";
import { getToolPath, isManagedToolInstalled } from "../utils/tools-manager";
import {
	BaseExposure,
	type ExposureCapabilities,
	type ExposureInstallHint,
	type ExposureStartOptions,
	type ExposureStartResult,
	type ExposureStatus,
} from "./exposure";
import { probeTunnelReachable, type TunnelHandle } from "./tunnel";

const CPOLAR_HOST_SUFFIXES = [".cpolar.cn", ".cpolar.io", ".cpolar.top", ".cpolar.com"] as const;
const CPOLAR_ORIGIN_RE = /Tunnel established at (https:\/\/[^"\s]+)/u;
const CPOLAR_SECRET_ID = "collab.cpolar.authtoken";
const URL_TIMEOUT_MS = 45_000;
const STOP_TIMEOUT_MS = 5_000;
const HEALTH_INTERVAL_MS = 30_000;

const CPOLAR_INSTALL: ExposureInstallHint = {
	url: "https://www.cpolar.com/download",
	commands: {
		darwin: "brew tap probezy/core && brew install cpolar",
		linux: "curl -L https://www.cpolar.com/static/downloads/install-release-cpolar.sh | sudo bash",
		win32: "https://www.cpolar.com/download",
	},
	note: "Requires a free cpolar account and Authtoken (no custom domain needed).",
};

function cpolarSecretDir(agentDir = getAgentDir()): string {
	return path.join(agentDir, CONNECTOR_DIR_NAME);
}

/** Save the cpolar Authtoken into MusePi's encrypted secret store. */
export async function storeCpolarAuthtoken(token: string, agentDir = getAgentDir()): Promise<void> {
	const trimmed = token.trim();
	if (!trimmed) throw new Error("cpolar authtoken is empty");
	const store = encryptedStore(cpolarSecretDir(agentDir));
	await mergeSecret(store, CPOLAR_SECRET_ID, { authtoken: trimmed });
}

/** Remove the stored cpolar Authtoken from MusePi's encrypted secret store. */
export async function deleteCpolarAuthtoken(agentDir = getAgentDir()): Promise<void> {
	const store = encryptedStore(cpolarSecretDir(agentDir));
	await deleteSecret(store, CPOLAR_SECRET_ID).catch(() => {});
}

/** Read the stored cpolar Authtoken from MusePi's encrypted secret store, if any. */
export async function readStoredCpolarAuthtoken(agentDir = getAgentDir()): Promise<string | null> {
	const store = encryptedStore(cpolarSecretDir(agentDir));
	const val = await readSecretValue(store, CPOLAR_SECRET_ID, "authtoken").catch(() => null);
	return val?.trim() || null;
}

/** Check whether the user's system cpolar.yml already has an authtoken configured. */
export function hasLocalCpolarConfigAuthtoken(): boolean {
	const candidates = [
		path.join(os.homedir(), ".cpolar", "cpolar.yml"),
		...(process.platform === "win32" && process.env.USERPROFILE
			? [path.join(process.env.USERPROFILE, ".cpolar", "cpolar.yml")]
			: []),
	];
	for (const file of candidates) {
		try {
			const text = fs.readFileSync(file, "utf8");
			if (/^\s*authtoken\s*:\s*\S+/m.test(text)) return true;
		} catch {
			// File missing or unreadable.
		}
	}
	return false;
}

/** Extract a validated public HTTPS origin from cpolar log output. */
export function extractCpolarUrl(output: string): string | null {
	const match = CPOLAR_ORIGIN_RE.exec(output);
	if (!match?.[1]) return null;
	try {
		const url = new URL(match[1]);
		if (url.protocol !== "https:") return null;
		if (!CPOLAR_HOST_SUFFIXES.some(suffix => url.hostname.endsWith(suffix))) return null;
		return url.origin;
	} catch {
		return null;
	}
}

function resolveCpolarBinary(explicit?: string): string {
	if (explicit) return explicit;
	const managedOrPath = getToolPath("cpolar");
	if (managedOrPath) return managedOrPath;
	if (process.platform === "win32") {
		const winCandidates = [
			process.env.ProgramFiles ? path.join(process.env.ProgramFiles, "cpolar", "cpolar.exe") : null,
			process.env["ProgramFiles(x86)"] ? path.join(process.env["ProgramFiles(x86)"], "cpolar", "cpolar.exe") : null,
			process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "cpolar", "cpolar.exe") : null,
		];
		for (const candidate of winCandidates) {
			if (candidate && fs.existsSync(candidate)) return candidate;
		}
	}
	return "cpolar";
}

async function probeCpolarBinary(binary: string): Promise<boolean> {
	return await new Promise(resolve => {
		const child = spawn(binary, ["version"], { stdio: ["ignore", "ignore", "ignore"] });
		let settled = false;
		const finish = (ok: boolean): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(ok);
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(false);
		}, 5_000);
		timer.unref?.();
		child.on("error", () => finish(false));
		child.on("exit", code => finish(code === 0));
	});
}

async function stopChild(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.killed) return;
	const closed = new Promise<void>(resolve => {
		child.once("exit", () => resolve());
	});
	child.kill("SIGTERM");
	const deadline = setTimeout(() => {
		if (child.exitCode === null) child.kill("SIGKILL");
	}, STOP_TIMEOUT_MS);
	deadline.unref?.();
	await closed;
	clearTimeout(deadline);
}

export interface CpolarExposureOptions {
	binary?: string;
	agentDir?: string;
	healthIntervalMs?: number;
	verifyReachable?: boolean;
}

export async function startCpolarTunnel(options: {
	port: number;
	binary?: string;
	authtoken?: string | null;
	onStatus?: (line: string) => void;
	signal?: AbortSignal;
	verifyReachable?: boolean;
}): Promise<TunnelHandle> {
	const binary = resolveCpolarBinary(options.binary);
	const { promise, resolve, reject } = Promise.withResolvers<string>();

	// If MusePi owns the token, write a private 0600 temp config file so the
	// token never appears in process argv or diagnostic logs.
	let tempConfigPath: string | null = null;
	const cleanupTempConfig = (): void => {
		if (!tempConfigPath) return;
		try {
			fs.rmSync(path.dirname(tempConfigPath), { recursive: true, force: true });
		} catch {}
		tempConfigPath = null;
	};

	const args = ["http", "-inspect-addr=127.0.0.1:0", "-redirect-https=true", "-log=stdout"];
	if (options.authtoken) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-cpolar-"));
		tempConfigPath = path.join(dir, "cpolar.yml");
		fs.writeFileSync(tempConfigPath, `authtoken: ${options.authtoken}\n`, { mode: 0o600 });
		args.push(`-config=${tempConfigPath}`);
	}
	args.push(String(options.port));

	options.onStatus?.(`tunnel: starting ${binary} http ${options.port}`);
	const proxyKeys = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]);
	const childEnv = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !proxyKeys.has(key.toUpperCase())),
	);
	let child: ChildProcess;
	try {
		child = spawn(binary, args, { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
	} catch (err) {
		cleanupTempConfig();
		const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
		throw new Error(missing ? `${binary} is not installed` : err instanceof Error ? err.message : String(err));
	}
	let output = "";
	let settled = false;
	let resolveExit: (reason: string) => void = () => {};
	const exited = new Promise<string>(r => {
		resolveExit = r;
	});
	const finish = (fn: () => void): void => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		fn();
	};
	const timer = setTimeout(() => {
		finish(() => {
			void stopChild(child).finally(cleanupTempConfig);
			reject(new Error(`cpolar did not provide a tunnel URL within ${Math.round(URL_TIMEOUT_MS / 1000)}s`));
		});
	}, URL_TIMEOUT_MS);
	timer.unref?.();

	const scan = (chunk: string): void => {
		output += chunk;
		const url = extractCpolarUrl(output);
		if (url) {
			finish(() => resolve(url));
			return;
		}
		const line = chunk.trim().split("\n").at(-1);
		if (line) options.onStatus?.(`tunnel: ${line}`);
	};
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", scan);
	child.stderr?.on("data", scan);
	child.on("error", err => {
		const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
		finish(() => {
			cleanupTempConfig();
			reject(new Error(missing ? `${binary} is not installed` : err.message));
		});
	});
	child.on("exit", code => {
		cleanupTempConfig();
		const tail = output.trim().split("\n").filter(Boolean).at(-1) ?? "";
		resolveExit(`${binary} exited with code ${code}`);
		finish(() =>
			reject(new Error(`${binary} exited with code ${code}${tail ? ` (${tail.slice(-240)})` : ""}`)),
		);
	});

	const onAbort = (): void => {
		finish(() => {
			child.kill("SIGKILL");
			cleanupTempConfig();
			reject(new Error("cpolar tunnel aborted"));
		});
	};
	options.signal?.addEventListener("abort", onAbort, { once: true });

	const url = await promise;
	options.signal?.removeEventListener("abort", onAbort);
	options.onStatus?.(`tunnel: public URL ${url}`);

	if (options.verifyReachable !== false) {
		try {
			await probeTunnelReachable(url);
		} catch (err) {
			await stopChild(child);
			cleanupTempConfig();
			throw err;
		}
	}

	return {
		url,
		close: async () => {
			await stopChild(child);
			cleanupTempConfig();
		},
		exited,
	};
}

/** cpolar as a pluggable share exposure (China-friendly public HTTPS tunnel). */
export class CpolarExposure extends BaseExposure {
	readonly id = "cpolar";
	readonly label = "cpolar";
	readonly capabilities: ExposureCapabilities = {
		peerInstall: false,
		publicExposure: true,
		stableUrl: false,
		thirdParty: true,
	};
	#options: CpolarExposureOptions;
	#handle: TunnelHandle | null = null;
	#monitor: ReturnType<typeof setInterval> | null = null;
	#closing = false;

	constructor(options: CpolarExposureOptions = {}) {
		super("cpolar");
		this.#options = options;
	}

	async probe(): Promise<ExposureStatus> {
		const binary = resolveCpolarBinary(this.#options.binary);
		const installed = await probeCpolarBinary(binary);
		if (!installed) {
			const status: ExposureStatus = {
				id: this.id,
				health: "unavailable",
				detail: `${binary} is not installed`,
				hint: CPOLAR_INSTALL.commands[process.platform] ?? CPOLAR_INSTALL.url,
				install: CPOLAR_INSTALL,
				installable: true,
			};
			this.setStatus(status);
			return status;
		}
		const managedBinary = isManagedToolInstalled("cpolar");
		const stored = await readStoredCpolarAuthtoken(this.#options.agentDir ?? getAgentDir());
		const hasToken = Boolean(stored) || hasLocalCpolarConfigAuthtoken();
		if (!hasToken) {
			const status: ExposureStatus = {
				id: this.id,
				health: "degraded",
				authState: "needs_login",
				managedBinary,
				detail: "cpolar Authtoken is not configured",
				hint: "Sign in to cpolar dashboard, copy your Authtoken, and save it below.",
			};
			this.setStatus(status);
			return status;
		}
		const status: ExposureStatus = {
			id: this.id,
			health: "ready",
			authState: "authenticated",
			managedBinary,
			detail: "public HTTPS tunnel (China-friendly)",
		};
		this.setStatus(status);
		return status;
	}

	async start(options: ExposureStartOptions): Promise<ExposureStartResult> {
		await this.close();
		this.#closing = false;
		this.setStatus({ id: this.id, health: "starting" });
		try {
			const authtoken = await readStoredCpolarAuthtoken(this.#options.agentDir ?? getAgentDir());
			const handle = await startCpolarTunnel({
				port: options.port,
				binary: this.#options.binary,
				authtoken,
				onStatus: options.onStatus,
				signal: options.signal,
				verifyReachable: options.verifyReachable ?? this.#options.verifyReachable,
			});
			this.#handle = handle;
			this.setStatus({
				id: this.id,
				health: "ready",
				authState: "authenticated",
				url: handle.url,
				detail: "public tunnel",
			});
			this.#startMonitoring(handle);
			return { joinUrl: handle.url, webJoinUrl: handle.url };
		} catch (error) {
			this.setStatus({
				id: this.id,
				health: "degraded",
				detail: error instanceof Error ? error.message : String(error),
				hint: CPOLAR_INSTALL.note,
			});
			throw error;
		}
	}

	#startMonitoring(handle: TunnelHandle): void {
		void handle.exited.then(reason => {
			if (this.#closing || this.status().health !== "ready") return;
			this.#degrade(reason);
		});
		const interval = this.#options.healthIntervalMs ?? HEALTH_INTERVAL_MS;
		if (interval <= 0) return;
		this.#monitor = setInterval(() => {
			if (this.status().health !== "ready") return;
			void probeTunnelReachable(handle.url).catch(err => {
				this.#degrade(err instanceof Error ? err.message : String(err));
			});
		}, interval);
		this.#monitor.unref?.();
	}

	#degrade(detail: string): void {
		clearInterval(this.#monitor ?? undefined);
		this.#monitor = null;
		const handle = this.#handle;
		this.#handle = null;
		this.setStatus({
			id: this.id,
			health: "degraded",
			detail,
			hint: "The cpolar tunnel stopped working; restart the share.",
		});
		void handle?.close().catch(() => {});
	}

	override async close(): Promise<void> {
		this.#closing = true;
		clearInterval(this.#monitor ?? undefined);
		this.#monitor = null;
		const handle = this.#handle;
		this.#handle = null;
		if (handle) await handle.close().catch(() => {});
		this.setStatus({ id: this.id, health: this.status().health === "degraded" ? "degraded" : "stopped" });
	}
}
