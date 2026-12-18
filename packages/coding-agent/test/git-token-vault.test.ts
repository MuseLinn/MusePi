import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	createPlatformGitTokenVault,
	GitTokenVaultError,
	getGitTokenVault,
	gitTokenDpapiDir,
	LinuxSecretServiceGitTokenVault,
	MacKeychainGitTokenVault,
	setGitTokenVaultForTests,
	type VaultCommandResult,
	type VaultCommandRunner,
	WindowsDpapiGitTokenVault,
} from "../src/daemon/git-token-vault";

type Call = { command: string; args: string[]; input?: string };

function runner(handler: (call: Call) => VaultCommandResult): { calls: Call[]; runner: VaultCommandRunner } {
	const calls: Call[] = [];
	return {
		calls,
		runner: (command, args, input) => {
			const call = { command, args: [...args], ...(input !== undefined ? { input } : {}) };
			calls.push(call);
			return handler(call);
		},
	};
}

function enoent(): NodeJS.ErrnoException {
	return Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" as const });
}

/** Fake DPAPI: "protect" wraps the base64 input in an opaque token; "unprotect" reverses it. */
function fakeDpapiRunner(overrides: { failStatus?: number; failStderr?: string; missing?: boolean } = {}): {
	calls: Call[];
	runner: VaultCommandRunner;
} {
	return runner(call => {
		if (overrides.missing) {
			return { status: null, stdout: "", stderr: "", error: enoent() };
		}
		if (overrides.failStatus !== undefined) {
			return { status: overrides.failStatus, stdout: "", stderr: overrides.failStderr ?? "DPAPI failure" };
		}
		const script = call.args[call.args.length - 1] ?? "";
		const input = call.input ?? "";
		if (script.includes("::Protect(")) {
			return { status: 0, stdout: Buffer.from(`CIPHER:${input}`, "utf8").toString("base64"), stderr: "" };
		}
		if (script.includes("::Unprotect(")) {
			const decoded = Buffer.from(input, "base64").toString("utf8");
			if (!decoded.startsWith("CIPHER:")) return { status: 1, stdout: "", stderr: "bad cipher" };
			return { status: 0, stdout: decoded.slice("CIPHER:".length), stderr: "" };
		}
		return { status: 1, stdout: "", stderr: "unexpected script" };
	});
}

describe("Windows DPAPI git token vault", () => {
	it("stores only opaque DPAPI ciphertext under the agent dir and round-trips through stdin", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-vault-dpapi-"));
		try {
			const fake = fakeDpapiRunner();
			const vault = new WindowsDpapiGitTokenVault(fake.runner, () => "powershell.exe");
			const token = "ghp_super_secret_dpapi_1234";
			vault.set(dir, "github.com/octo", token);
			expect(fs.existsSync(gitTokenDpapiDir(dir))).toBe(true);
			const files = fs.readdirSync(gitTokenDpapiDir(dir));
			expect(files).toHaveLength(1);
			const fileText = fs.readFileSync(path.join(gitTokenDpapiDir(dir), files[0]!), "utf8");
			expect(fileText).not.toContain(token);
			expect(fileText).not.toContain(Buffer.from(token).toString("base64"));
			for (const call of fake.calls) {
				expect(call.args.join(" ")).not.toContain(token);
				expect(call.args.join(" ")).not.toContain(Buffer.from(token).toString("base64"));
			}
			expect(fake.calls[0]?.input).toBe(Buffer.from(token).toString("base64"));
			expect(vault.get(dir, "github.com/octo")).toBe(token);
			expect(vault.get(dir, "github.com/other")).toBeNull();
			expect(vault.delete(dir, "github.com/octo")).toBe(true);
			expect(vault.delete(dir, "github.com/octo")).toBe(false);
			expect(vault.get(dir, "github.com/octo")).toBeNull();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("fails closed with a clear error when DPAPI/PowerShell is unavailable or corrupt", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-vault-dpapi-fail-"));
		try {
			const token = "ghp_never_echoed_9999";
			const missing = fakeDpapiRunner({ missing: true });
			const missingVault = new WindowsDpapiGitTokenVault(missing.runner, () => "powershell.exe");
			let thrown: unknown;
			try {
				missingVault.set(dir, "github.com/octo", token);
			} catch (err) {
				thrown = err;
			}
			expect(thrown instanceof GitTokenVaultError).toBe(true);
			expect((thrown as GitTokenVaultError).code).toBe("unavailable");
			expect((thrown as Error).message).toContain("Windows DPAPI");
			expect((thrown as Error).message).not.toContain(token);

			const corruptFile = path.join(gitTokenDpapiDir(dir), "broken.entry");
			const fake = fakeDpapiRunner();
			const vault = new WindowsDpapiGitTokenVault(fake.runner, () => "powershell.exe");
			vault.set(dir, "github.com/octo", token);
			const storedFile = path.join(
				gitTokenDpapiDir(dir),
				fs.readdirSync(gitTokenDpapiDir(dir)).find(f => f.endsWith(".dpapi"))!,
			);
			fs.writeFileSync(storedFile, "not-a-valid-cipher", "utf8");
			expect(fs.existsSync(corruptFile)).toBe(false);
			let corruptError: unknown;
			try {
				vault.get(dir, "github.com/octo");
			} catch (err) {
				corruptError = err;
			}
			expect(corruptError instanceof GitTokenVaultError).toBe(true);
			expect((corruptError as GitTokenVaultError).code).toBe("corrupted");
			expect((corruptError as Error).message).not.toContain(token);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it.skipIf(process.platform !== "win32")(
		"round-trips a real Windows DPAPI ciphertext without plaintext on disk",
		() => {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-vault-real-dpapi-"));
			try {
				const vault = new WindowsDpapiGitTokenVault();
				const token = "ghp_real_dpapi_roundtrip_2468";
				vault.set(dir, "github.com/octo", token);
				const files = fs.readdirSync(gitTokenDpapiDir(dir));
				expect(files).toHaveLength(1);
				const disk = fs.readFileSync(path.join(gitTokenDpapiDir(dir), files[0]!), "utf8");
				expect(disk).not.toContain(token);
				expect(vault.get(dir, "github.com/octo")).toBe(token);
				expect(vault.delete(dir, "github.com/octo")).toBe(true);
				expect(vault.get(dir, "github.com/octo")).toBeNull();
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		},
		20_000,
	);
});

describe("macOS Keychain git token vault", () => {
	it("uses security add/find/delete with a scoped service account", () => {
		const dirA = path.resolve("/tmp/musepi-keychain-a");
		const dirB = path.resolve("/tmp/musepi-keychain-b");
		const token = "ghp_keychain_token_1234";
		const fake = runner(call => {
			if (call.args[0] === "add-generic-password") return { status: 0, stdout: "", stderr: "" };
			if (call.args[0] === "find-generic-password") {
				return { status: 0, stdout: `${token}\n`, stderr: "" };
			}
			if (call.args[0] === "delete-generic-password") return { status: 0, stdout: "", stderr: "" };
			return { status: 1, stdout: "", stderr: "unexpected" };
		});
		const vault = new MacKeychainGitTokenVault(fake.runner, () => "/usr/bin/security");
		vault.set(dirA, "github.com/octo", token);
		const add = fake.calls[0]!;
		expect(add.command).toBe("/usr/bin/security");
		expect(add.args.slice(0, 3)).toEqual(["add-generic-password", "-U", "-s"]);
		expect(add.args).toContain("com.musepi.github-tokens");
		const accountA = add.args[add.args.indexOf("-a") + 1]!;
		expect(accountA).toContain("github.com/octo");
		expect(add.args[add.args.length - 1]).toBe(token);
		expect(vault.get(dirA, "github.com/octo")).toBe(token);
		expect(vault.get(dirB, "github.com/octo")).toBe(token);
		const findB = fake.calls[fake.calls.length - 1]!;
		expect(findB.args[findB.args.indexOf("-a") + 1]).not.toBe(accountA);
		expect(vault.delete(dirA, "github.com/octo")).toBe(true);
	});

	it("separates missing entries from unavailable or locked keychains", () => {
		const dir = path.resolve("/tmp/musepi-keychain-missing");
		const missing = runner(() => ({
			status: 44,
			stdout: "",
			stderr: "The specified item could not be found in the keychain.",
		}));
		const vault = new MacKeychainGitTokenVault(missing.runner, () => "/usr/bin/security");
		expect(vault.get(dir, "github.com/octo")).toBeNull();
		expect(vault.delete(dir, "github.com/octo")).toBe(false);

		const locked = runner(() => ({ status: 36, stdout: "", stderr: "User interaction is not allowed." }));
		const lockedVault = new MacKeychainGitTokenVault(locked.runner, () => "/usr/bin/security");
		let err: unknown;
		try {
			lockedVault.set(dir, "github.com/octo", "ghp_locked_1234");
		} catch (e) {
			err = e;
		}
		expect(err instanceof GitTokenVaultError).toBe(true);
		expect((err as GitTokenVaultError).code).toBe("unavailable");
		expect((err as Error).message).toContain("macOS Keychain");
	});
});

describe("Linux Secret Service git token vault", () => {
	it("sends the token on stdin and scopes lookup/clear attributes", () => {
		const dirA = path.resolve("/tmp/musepi-secret-a");
		const token = "ghp_secret_service_5678";
		const fake = runner(call => {
			if (call.args[0] === "store") return { status: 0, stdout: "", stderr: "" };
			if (call.args[0] === "lookup") return { status: 0, stdout: `${token}\n`, stderr: "" };
			if (call.args[0] === "clear") return { status: 0, stdout: "", stderr: "" };
			return { status: 1, stdout: "", stderr: "" };
		});
		const vault = new LinuxSecretServiceGitTokenVault(fake.runner, () => "secret-tool");
		vault.set(dirA, "github.com/octo", token);
		const store = fake.calls[0]!;
		expect(store.args[0]).toBe("store");
		expect(store.args).toContain("application");
		expect(store.args).toContain("musepi");
		expect(store.args).toContain("github-tokens");
		expect(store.args).toContain("github.com/octo");
		expect(store.args.join(" ")).not.toContain(token);
		expect(store.input).toBe(token);
		expect(vault.get(dirA, "github.com/octo")).toBe(token);
		expect(vault.delete(dirA, "github.com/octo")).toBe(true);
	});

	it("distinguishes no entry, missing secret-tool and locked/DBus failures", () => {
		const dir = path.resolve("/tmp/musepi-secret-missing");
		const none = runner(() => ({ status: 1, stdout: "", stderr: "" }));
		const vault = new LinuxSecretServiceGitTokenVault(none.runner, () => "secret-tool");
		expect(vault.get(dir, "github.com/octo")).toBeNull();
		expect(vault.delete(dir, "github.com/octo")).toBe(false);

		const noTool = runner(() => ({ status: null, stdout: "", stderr: "", error: enoent() }));
		const missingVault = new LinuxSecretServiceGitTokenVault(noTool.runner, () => "secret-tool");
		let missingErr: unknown;
		try {
			missingVault.set(dir, "github.com/octo", "ghp_missing_1234");
		} catch (e) {
			missingErr = e;
		}
		expect(missingErr instanceof GitTokenVaultError).toBe(true);
		expect((missingErr as GitTokenVaultError).code).toBe("unavailable");
		expect((missingErr as Error).message).toContain("Linux Secret Service");

		const dbus = runner(() => ({
			status: 1,
			stdout: "",
			stderr: "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY",
		}));
		const dbusVault = new LinuxSecretServiceGitTokenVault(dbus.runner, () => "secret-tool");
		let dbusErr: unknown;
		try {
			dbusVault.get(dir, "github.com/octo");
		} catch (e) {
			dbusErr = e;
		}
		expect(dbusErr instanceof GitTokenVaultError).toBe(true);
		expect((dbusErr as GitTokenVaultError).code).toBe("unavailable");
	});
});

describe("platform vault selection and test seam", () => {
	it("selects the provider matching the platform", () => {
		expect(createPlatformGitTokenVault({ platform: "win32" }).backend).toBe("windows-dpapi");
		expect(createPlatformGitTokenVault({ platform: "darwin" }).backend).toBe("macos-keychain");
		expect(createPlatformGitTokenVault({ platform: "linux" }).backend).toBe("linux-secret-service");
	});

	it("lets tests install an isolated vault and restores the platform default", () => {
		const memory = {
			backend: "memory",
			get: () => "tok",
			set: () => {},
			delete: () => true,
		};
		try {
			setGitTokenVaultForTests(memory);
			expect(getGitTokenVault()).toBe(memory);
		} finally {
			setGitTokenVaultForTests(null);
		}
		expect(getGitTokenVault().backend).not.toBe("memory");
	});
});
