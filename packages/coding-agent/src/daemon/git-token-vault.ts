/**
 * OS-backed secure storage for daemon-owned GitHub tokens.
 *
 * Tokens never go into `git-accounts.json` or any log/diagnostic. The platform
 * providers use the operating system's credential protection instead of a
 * home-grown cipher:
 *   - Windows: DPAPI (CurrentUser) via `ProtectedData`, ciphertext files under
 *     `<agentDir>/git-tokens.dpapi/` (mode 0600 where supported).
 *   - macOS: login Keychain generic passwords through `security`.
 *   - Linux: freedesktop Secret Service through `secret-tool` (libsecret).
 *
 * Every operation is intentionally synchronous: the account store API is
 * synchronous and used from both RPC handlers and sync tool-auth paths. A
 * failure throws {@link GitTokenVaultError}; there is no plaintext fallback.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export type GitTokenVaultErrorCode = "unavailable" | "corrupted" | "write_failed" | "delete_failed";

export interface VaultCommandResult {
	status: number | null;
	stdout: string;
	stderr: string;
	error?: NodeJS.ErrnoException;
}

export type VaultCommandRunner = (command: string, args: readonly string[], input?: string) => VaultCommandResult;

/** Platform credential store adapter. `agentDir` scopes entries per data root. */
export interface GitTokenVault {
	/** Short backend name used in diagnostics (not a secret). */
	readonly backend?: string;
	get(agentDir: string, ref: string): string | null;
	set(agentDir: string, ref: string, token: string): void;
	delete(agentDir: string, ref: string): boolean;
}

export class GitTokenVaultError extends Error {
	readonly code: GitTokenVaultErrorCode;
	readonly backend: string;

	constructor(code: GitTokenVaultErrorCode, backend: string, detail: string) {
		super(gitTokenVaultMessage(code, backend, detail));
		this.name = "GitTokenVaultError";
		this.code = code;
		this.backend = backend;
	}
}

function backendLabel(backend: string): string {
	switch (backend) {
		case "windows-dpapi":
			return "Windows DPAPI";
		case "macos-keychain":
			return "macOS Keychain";
		case "linux-secret-service":
			return "Linux Secret Service";
		case "memory":
			return "in-memory test credential store";
		default:
			return backend;
	}
}

function gitTokenVaultMessage(code: GitTokenVaultErrorCode, backend: string, detail: string): string {
	const label = backendLabel(backend);
	const suffix = "No plaintext token was saved.";
	switch (code) {
		case "unavailable":
			return `GitHub token secure storage (${label}) is unavailable: ${detail}. ${suffix} Fix or unlock the OS credential store, then reconnect GitHub.`;
		case "corrupted":
			return `GitHub token secure storage (${label}) entry is unreadable or corrupted: ${detail}. ${suffix} Reconnect this account to store a fresh token.`;
		case "write_failed":
			return `GitHub token secure storage (${label}) failed to store the token: ${detail}. ${suffix} Check the OS credential store and retry.`;
		case "delete_failed":
			return `GitHub token secure storage (${label}) failed to delete the token entry: ${detail}. ${suffix} Check the OS credential store and retry.`;
	}
}

/** User-facing message wrapper; never includes token material. */
export function gitTokenVaultErrorText(error: unknown): string {
	if (error instanceof GitTokenVaultError) return error.message;
	const detail = error instanceof Error ? error.message : String(error);
	return `GitHub token secure storage failed: ${detail}. No plaintext token was saved.`;
}

function safeDetail(result: VaultCommandResult, secret?: string): string {
	let text = (result.stderr || result.stdout || result.error?.message || "").replace(/\s+/g, " ").trim();
	if (secret) {
		const forms = [secret, Buffer.from(secret, "utf8").toString("base64")];
		for (const form of forms) {
			if (form) text = text.split(form).join("[secret]");
		}
	}
	if (!text && result.error?.code) text = result.error.code;
	if (text.length > 220) text = `${text.slice(0, 220)}…`;
	return text || `command failed (exit ${result.status ?? "none"})`;
}

function runCommand(command: string, args: readonly string[], input?: string): VaultCommandResult {
	try {
		const res = spawnSync(command, [...args], {
			input,
			encoding: "utf8",
			windowsHide: true,
			timeout: 15_000,
			maxBuffer: 1024 * 1024,
		});
		return {
			status: res.status,
			stdout: res.stdout ?? "",
			stderr: res.stderr ?? "",
			...(res.error ? { error: res.error as NodeJS.ErrnoException } : {}),
		};
	} catch (err) {
		return { status: null, stdout: "", stderr: "", error: err as NodeJS.ErrnoException };
	}
}

function isMissingCommand(result: VaultCommandResult): boolean {
	return result.error?.code === "ENOENT";
}

/** Scope entries to one data root so tests/dev roots and production do not collide. */
export function gitTokenVaultScope(agentDir: string): string {
	return createHash("sha256").update(path.resolve(agentDir)).digest("hex").slice(0, 24);
}

export function gitTokenVaultRefHash(ref: string): string {
	return createHash("sha256").update(ref).digest("hex");
}

const WINDOWS_DPAPI_DIR = "git-tokens.dpapi";

export function gitTokenDpapiDir(agentDir: string): string {
	return path.join(path.resolve(agentDir), WINDOWS_DPAPI_DIR);
}

export function gitTokenDpapiFile(agentDir: string, ref: string): string {
	return path.join(gitTokenDpapiDir(agentDir), `${gitTokenVaultRefHash(ref)}.dpapi`);
}

function defaultPowerShellPath(): string {
	const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
	const candidate = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	return fs.existsSync(candidate) ? candidate : "powershell.exe";
}

const DPAPI_PROTECT_SCRIPT = [
	"$ErrorActionPreference='Stop'",
	"[Console]::InputEncoding=[Text.Encoding]::UTF8",
	"[Console]::OutputEncoding=[Text.Encoding]::UTF8",
	"Add-Type -AssemblyName System.Security",
	"$raw=[Console]::In.ReadToEnd().Trim()",
	"$data=[Convert]::FromBase64String($raw)",
	"$scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser",
	"$enc=[System.Security.Cryptography.ProtectedData]::Protect($data,$null,$scope)",
	"[Console]::Out.Write([Convert]::ToBase64String($enc))",
].join("; ");

const DPAPI_UNPROTECT_SCRIPT = [
	"$ErrorActionPreference='Stop'",
	"[Console]::InputEncoding=[Text.Encoding]::UTF8",
	"[Console]::OutputEncoding=[Text.Encoding]::UTF8",
	"Add-Type -AssemblyName System.Security",
	"$raw=[Console]::In.ReadToEnd().Trim()",
	"$data=[Convert]::FromBase64String($raw)",
	"$scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser",
	"$plain=[System.Security.Cryptography.ProtectedData]::Unprotect($data,$null,$scope)",
	"[Console]::Out.Write([Convert]::ToBase64String($plain))",
].join("; ");

/**
 * Windows DPAPI provider. A token is encrypted with the current user's DPAPI
 * key and stored as an opaque base64 blob under the agent dir; decryption on
 * another Windows user/machine fails. PowerShell receives the plaintext/cipher
 * only through stdin so it never enters process argv.
 */
export class WindowsDpapiGitTokenVault implements GitTokenVault {
	readonly backend = "windows-dpapi";

	constructor(
		private readonly runner: VaultCommandRunner = runCommand,
		private readonly powerShell: () => string = defaultPowerShellPath,
	) {}

	private call(args: string[], input: string, code: GitTokenVaultErrorCode, secret?: string): VaultCommandResult {
		const result = this.runner(this.powerShell(), args, input);
		if (isMissingCommand(result)) {
			throw new GitTokenVaultError("unavailable", this.backend, "PowerShell is not available for Windows DPAPI");
		}
		if (result.status !== 0) {
			throw new GitTokenVaultError(code, this.backend, safeDetail(result, secret));
		}
		return result;
	}

	get(agentDir: string, ref: string): string | null {
		const file = gitTokenDpapiFile(agentDir, ref);
		let cipher: string;
		try {
			if (!fs.existsSync(file)) return null;
			cipher = fs.readFileSync(file, "utf8").trim();
		} catch (err) {
			throw new GitTokenVaultError("corrupted", this.backend, err instanceof Error ? err.message : String(err));
		}
		if (!cipher) throw new GitTokenVaultError("corrupted", this.backend, "empty DPAPI entry");
		const result = this.call(
			["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", DPAPI_UNPROTECT_SCRIPT],
			cipher,
			"corrupted",
		);
		const encoded = result.stdout.trim();
		if (!encoded) throw new GitTokenVaultError("corrupted", this.backend, "DPAPI returned an empty value");
		try {
			const token = Buffer.from(encoded, "base64").toString("utf8");
			if (!token) throw new Error("empty token");
			return token;
		} catch (err) {
			throw new GitTokenVaultError("corrupted", this.backend, err instanceof Error ? err.message : String(err));
		}
	}

	set(agentDir: string, ref: string, token: string): void {
		const file = gitTokenDpapiFile(agentDir, ref);
		const dir = path.dirname(file);
		const input = Buffer.from(token, "utf8").toString("base64");
		const result = this.call(
			["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", DPAPI_PROTECT_SCRIPT],
			input,
			"write_failed",
			token,
		);
		const cipher = result.stdout.trim();
		if (!cipher) throw new GitTokenVaultError("write_failed", this.backend, "DPAPI returned an empty blob");
		const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
		try {
			fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
			fs.writeFileSync(tmp, cipher, { mode: 0o600 });
			fs.renameSync(tmp, file);
		} catch (err) {
			try {
				fs.unlinkSync(tmp);
			} catch {
				// best effort
			}
			throw new GitTokenVaultError("write_failed", this.backend, err instanceof Error ? err.message : String(err));
		}
	}

	delete(agentDir: string, ref: string): boolean {
		const file = gitTokenDpapiFile(agentDir, ref);
		try {
			if (!fs.existsSync(file)) return false;
			fs.unlinkSync(file);
			return true;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
			throw new GitTokenVaultError("delete_failed", this.backend, err instanceof Error ? err.message : String(err));
		}
	}
}

const KEYCHAIN_SERVICE = "com.musepi.github-tokens";

export class MacKeychainGitTokenVault implements GitTokenVault {
	readonly backend = "macos-keychain";

	constructor(
		private readonly runner: VaultCommandRunner = runCommand,
		private readonly security: () => string = () =>
			process.platform === "darwin" && fs.existsSync("/usr/bin/security") ? "/usr/bin/security" : "security",
	) {}

	private account(agentDir: string, ref: string): string {
		return `${gitTokenVaultScope(agentDir)}:${ref}`;
	}

	private unavailable(result: VaultCommandResult, secret?: string): boolean {
		if (isMissingCommand(result) || result.status === null) return true;
		return /user interaction is not allowed|keychain.*locked|not authorized|failed to open|errSecAuthFailed/i.test(
			`${result.stderr} ${result.error?.message ?? ""}`,
		);
	}

	get(agentDir: string, ref: string): string | null {
		const args = ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", this.account(agentDir, ref), "-w"];
		const result = this.runner(this.security(), args);
		if (result.status === 0) {
			return result.stdout.replace(/\r?\n$/, "");
		}
		if (result.status === 44 || /could not be found|item not found/i.test(result.stderr)) return null;
		if (this.unavailable(result)) {
			throw new GitTokenVaultError("unavailable", this.backend, safeDetail(result));
		}
		throw new GitTokenVaultError("corrupted", this.backend, safeDetail(result));
	}

	set(agentDir: string, ref: string, token: string): void {
		const args = [
			"add-generic-password",
			"-U",
			"-s",
			KEYCHAIN_SERVICE,
			"-a",
			this.account(agentDir, ref),
			"-w",
			token,
		];
		const result = this.runner(this.security(), args);
		if (result.status === 0) return;
		throw new GitTokenVaultError(
			this.unavailable(result) ? "unavailable" : "write_failed",
			this.backend,
			safeDetail(result, token),
		);
	}

	delete(agentDir: string, ref: string): boolean {
		const args = ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", this.account(agentDir, ref)];
		const result = this.runner(this.security(), args);
		if (result.status === 0) return true;
		if (result.status === 44 || /could not be found|item not found/i.test(result.stderr)) return false;
		throw new GitTokenVaultError(
			this.unavailable(result) ? "unavailable" : "delete_failed",
			this.backend,
			safeDetail(result),
		);
	}
}

const SECRET_TOOL_SERVICE = "github-tokens";
const SECRET_TOOL_LABEL = "--label=MusePi GitHub token";

export class LinuxSecretServiceGitTokenVault implements GitTokenVault {
	readonly backend = "linux-secret-service";

	constructor(
		private readonly runner: VaultCommandRunner = runCommand,
		private readonly secretTool: () => string = () => "secret-tool",
	) {}

	private attributes(agentDir: string, ref: string): string[] {
		return [
			"application",
			"musepi",
			"service",
			SECRET_TOOL_SERVICE,
			"scope",
			gitTokenVaultScope(agentDir),
			"account",
			ref,
		];
	}

	private unavailable(result: VaultCommandResult): boolean {
		if (isMissingCommand(result) || result.status === null) return true;
		return /cannot autolaunch|could not connect|dbus|secret service.*not available|no such name|timed out/i.test(
			`${result.stderr} ${result.error?.message ?? ""}`,
		);
	}

	get(agentDir: string, ref: string): string | null {
		const result = this.runner(this.secretTool(), ["lookup", ...this.attributes(agentDir, ref)]);
		if (result.status === 0) return result.stdout.replace(/\r?\n$/, "");
		if (result.status === 1 && (result.stderr.trim() === "" || /no such secret/i.test(result.stderr))) {
			return null;
		}
		if (this.unavailable(result)) {
			throw new GitTokenVaultError(
				"unavailable",
				this.backend,
				`${safeDetail(result)} (install libsecret-tools / unlock the Secret Service)`,
			);
		}
		throw new GitTokenVaultError(result.status === 1 ? "unavailable" : "corrupted", this.backend, safeDetail(result));
	}

	set(agentDir: string, ref: string, token: string): void {
		const result = this.runner(
			this.secretTool(),
			["store", SECRET_TOOL_LABEL, ...this.attributes(agentDir, ref)],
			token,
		);
		if (result.status === 0) return;
		throw new GitTokenVaultError(
			this.unavailable(result) ? "unavailable" : "write_failed",
			this.backend,
			`${safeDetail(result, token)}${isMissingCommand(result) ? " (install libsecret-tools)" : ""}`,
		);
	}

	delete(agentDir: string, ref: string): boolean {
		const result = this.runner(this.secretTool(), ["clear", ...this.attributes(agentDir, ref)]);
		if (result.status === 0) return true;
		if (result.status === 1 && result.stderr.trim() === "") return false;
		if (result.status === 1 && /no such secret/i.test(result.stderr)) return false;
		throw new GitTokenVaultError(
			this.unavailable(result) ? "unavailable" : "delete_failed",
			this.backend,
			safeDetail(result),
		);
	}
}

export interface PlatformVaultOptions {
	platform?: NodeJS.Platform;
	runner?: VaultCommandRunner;
}

export function createPlatformGitTokenVault(options: PlatformVaultOptions = {}): GitTokenVault {
	const platform = options.platform ?? process.platform;
	const runner = options.runner ?? runCommand;
	if (platform === "win32") return new WindowsDpapiGitTokenVault(runner);
	if (platform === "darwin") return new MacKeychainGitTokenVault(runner);
	return new LinuxSecretServiceGitTokenVault(runner);
}

let testVaultOverride: GitTokenVault | null = null;
let cachedPlatformVault: GitTokenVault | null = null;

/** Test seam: install an isolated vault for this process; `null` restores the platform vault. */
export function setGitTokenVaultForTests(vault: GitTokenVault | null): void {
	testVaultOverride = vault;
	cachedPlatformVault = null;
}

export function getGitTokenVault(): GitTokenVault {
	if (testVaultOverride) return testVaultOverride;
	if (!cachedPlatformVault) cachedPlatformVault = createPlatformGitTokenVault();
	return cachedPlatformVault;
}

export function currentGitTokenVaultBackend(): string {
	return getGitTokenVault().backend ?? "custom";
}
