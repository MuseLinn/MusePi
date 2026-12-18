import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildProcessEnv, resolveExecutable, resolveLaunchCommand, runProcess } from "./process-runner";

const tempDirs: string[] = [];

function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-w507-runner-"));
	tempDirs.push(dir);
	return dir;
}

function cleanup(): void {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

describe("child-process environment and launch", () => {
	it("inherits only whitelisted keys plus explicit extras", () => {
		const env = buildProcessEnv(
			{
				PATH: "/bin",
				SystemRoot: "C:\\Windows",
				ComSpec: "cmd.exe",
				NODE_EXTRA_CA_CERTS: "/ca.pem",
				MUSEPI_AGENT_SECRET_KEY: "vault-master-key",
				OPENAI_API_KEY: "sk-parent",
				HOME: "/home/parent",
				BW_CLIENTID: "parent-client",
			},
			{ HOME: "/state", OP_SERVICE_ACCOUNT_TOKEN: "ops_test", EMPTY: "" },
		);
		expect(env).toEqual({
			PATH: "/bin",
			SystemRoot: "C:\\Windows",
			ComSpec: "cmd.exe",
			NODE_EXTRA_CA_CERTS: "/ca.pem",
			HOME: "/state",
			OP_SERVICE_ACCOUNT_TOKEN: "ops_test",
		});
		expect(env).not.toHaveProperty("MUSEPI_AGENT_SECRET_KEY");
		expect(env).not.toHaveProperty("OPENAI_API_KEY");
		expect(env).not.toHaveProperty("BW_CLIENTID");
	});

	it("resolves an executable on PATH", () => {
		const dir = tempDir();
		const file = path.join(dir, process.platform === "win32" ? "probe.exe" : "probe");
		fs.writeFileSync(file, "");
		const env = { PATH: dir, PATHEXT: process.platform === "win32" ? ".exe" : "" };
		const resolved = resolveExecutable("probe", env, process.platform);
		if (process.platform === "win32") {
			expect(resolved).toBe(file);
		} else {
			expect(resolved).toBe(file);
		}
	});

	it("wraps a Windows .cmd shim through cmd.exe with allowed arguments only", () => {
		const launch = resolveLaunchCommand(
			"C:\\tools\\op.cmd",
			["--cache=false", "read", "op://vault/item/field"],
			"win32",
			{ ComSpec: "C:\\Windows\\System32\\cmd.exe" },
		);
		expect(launch.file).toBe("C:\\Windows\\System32\\cmd.exe");
		expect(launch.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
		expect(launch.windowsVerbatimArguments).toBe(true);
		expect(launch.args[3]).toContain("C:\\tools\\op.cmd --cache=false read op://vault/item/field");
		expect(() =>
			resolveLaunchCommand("C:\\tools\\bw.cmd", ["item", "%PATH%"], "win32", { ComSpec: "cmd.exe" }),
		).toThrow(/unsafe argument/u);
		expect(() => resolveLaunchCommand("C:\\tools\\bw.cmd", ['a"b'], "win32", { ComSpec: "cmd.exe" })).toThrow(
			/unsafe argument/u,
		);
		expect(resolveLaunchCommand("C:\\tools\\op.exe", ["vault", "list"], "win32", {})).toEqual({
			file: "C:\\tools\\op.exe",
			args: ["vault", "list"],
		});
	});

	it("runs a real child with only the supplied environment and captures output", async () => {
		const previous = process.env.W507_PARENT_SECRET;
		process.env.W507_PARENT_SECRET = "must-not-leak";
		try {
			const result = await runProcess({
				file: process.execPath,
				args: [
					"-e",
					'console.log(JSON.stringify({ token: process.env.W507_EXPLICIT ?? null, parent: process.env.W507_PARENT_SECRET ?? null })); console.error("note")',
				],
				env: buildProcessEnv(process.env, { W507_EXPLICIT: "explicit-value" }),
				timeoutMs: 10_000,
			});
			expect(result.errorCode).toBeUndefined();
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout.trim())).toEqual({ token: "explicit-value", parent: null });
			expect(result.stderr).toContain("note");
		} finally {
			if (previous === undefined) delete process.env.W507_PARENT_SECRET;
			else process.env.W507_PARENT_SECRET = previous;
		}
	});

	it("executes a fake CLI script in a temp directory (including a Windows .cmd shim)", async () => {
		const dir = tempDir();
		const script = path.join(dir, "fake-cli.js");
		fs.writeFileSync(
			script,
			"console.log(JSON.stringify({ args: process.argv.slice(2), parent: process.env.MUSEPI_AGENT_SECRET_KEY ?? null }));\n",
		);
		let executable: string;
		if (process.platform === "win32") {
			executable = path.join(dir, "fake-cli.cmd");
			fs.writeFileSync(executable, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
		} else {
			executable = path.join(dir, "fake-cli");
			fs.writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
			fs.chmodSync(executable, 0o755);
		}
		const previous = process.env.MUSEPI_AGENT_SECRET_KEY;
		process.env.MUSEPI_AGENT_SECRET_KEY = "parent-must-not-leak";
		try {
			const result = await runProcess({
				file: executable,
				args: ["vault", "list", "--format=json"],
				env: buildProcessEnv(process.env),
				timeoutMs: 10_000,
			});
			expect(result.errorCode).toBeUndefined();
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout.trim())).toEqual({
				args: ["vault", "list", "--format=json"],
				parent: null,
			});
		} finally {
			if (previous === undefined) delete process.env.MUSEPI_AGENT_SECRET_KEY;
			else process.env.MUSEPI_AGENT_SECRET_KEY = previous;
		}
	});

	it("times out, aborts, caps output, and reports a missing executable", async () => {
		const env = buildProcessEnv(process.env);
		const timeout = await runProcess({
			file: process.execPath,
			args: ["-e", "setTimeout(() => {}, 10000)"],
			env,
			timeoutMs: 50,
		});
		expect(timeout.timedOut).toBe(true);
		expect(timeout.code).not.toBe(0);

		const controller = new AbortController();
		setTimeout(() => controller.abort(), 50);
		const aborted = await runProcess({
			file: process.execPath,
			args: ["-e", "setTimeout(() => {}, 10000)"],
			env,
			timeoutMs: 10_000,
			signal: controller.signal,
		});
		expect(aborted.aborted).toBe(true);

		const overflow = await runProcess({
			file: process.execPath,
			args: ["-e", 'process.stdout.write("x".repeat(5000))'],
			env,
			timeoutMs: 10_000,
			maxOutputBytes: 1000,
		});
		expect(overflow.overflowed).toBe(true);
		expect(overflow.stdout.length).toBeLessThanOrEqual(1000);

		const missing = await runProcess({
			file: "w507-command-that-does-not-exist",
			env: { PATH: tempDir() },
			timeoutMs: 1000,
		});
		expect(missing.errorCode).toBe("ENOENT");
	});
});
