import { describe, expect, it } from "bun:test";
import * as os from "node:os";
import {
	createTerminalPtyLauncher,
	resolveDefaultTerminalShell,
	SessionTerminals,
	sanitizeWindowsPowerShellEnv,
	type TerminalLaunchRequest,
	TerminalLimitError,
	TerminalUserControlError,
} from "./session-terminals";
import { createBunPtyBackend } from "./terminal-provider";
import { type TerminalHandle, TerminalRegistry } from "./terminal-registry";

/**
 * Session-owned terminals core: user/agent origins share one registry, a
 * typed keystroke takes an agent terminal over, hand-back is three-state,
 * and the agent handle enforces the control split. PTYs are fakes; screen
 * rendering is the real headless xterm.
 */
class FakeHandle implements TerminalHandle {
	pid = 4242;
	written: string[] = [];
	disposed = false;
	#data: ((data: string) => void) | undefined;
	#exit: ((code: number) => void) | undefined;

	write(data: string): void {
		this.written.push(data);
	}
	resize(): void {}
	dispose(): void {
		this.disposed = true;
	}
	onData(callback: (data: string) => void): void {
		this.#data = callback;
	}
	onExit(callback: (code: number) => void): void {
		this.#exit = callback;
	}
	emit(data: string): void {
		this.#data?.(data);
	}
	exit(code = 0): void {
		this.#exit?.(code);
	}
}

function makeCore() {
	const handles: FakeHandle[] = [];
	const requests: TerminalLaunchRequest[] = [];
	const core = new SessionTerminals({
		launch: async request => {
			requests.push(request);
			const handle = new FakeHandle();
			handles.push(handle);
			return handle;
		},
	});
	return { core, handles, requests };
}

describe("SessionTerminals", () => {
	it("creates user terminals and lists them by session", async () => {
		const { core } = makeCore();
		const info = await core.createUserTerminal({ cwd: "/tmp", sessionId: "s1", title: "shell" });
		expect(info.origin).toBe("user");
		expect(info.control).toBe("user");
		expect(core.list("s1")).toHaveLength(1);
		expect(core.list("s2")).toHaveLength(0);
		expect(core.get(info.id)?.title).toBe("shell");
		// A user terminal can never be handed back.
		expect(await core.handBack(info.id)).toBe("unavailable");
	});

	it("typed input takes an agent terminal over; untyped does not", async () => {
		const { core, handles } = makeCore();
		const agent = await core.openForAgent("s1", { title: "dev", cwd: "/tmp" });
		handles[0]?.emit("ready\r\n");

		core.input(agent.id, "x", { typed: false });
		expect(agent.info().control).toBe("agent");

		core.input(agent.id, "ls\r", { typed: true });
		expect(agent.info().control).toBe("user");
		expect(handles[0]?.written).toContain("ls\r");

		// Agent writes now fail with the typed control error; reads still work.
		expect(() => agent.write("more")).toThrow(TerminalUserControlError);
		expect(await agent.readScreen()).toContain("ready");
	});

	it("hands back in three states and refuses after release", async () => {
		const { core } = makeCore();
		const agent = await core.openForAgent("s1", { title: "dev", cwd: "/tmp" });
		core.input(agent.id, "hi", { typed: true });
		expect(agent.info().control).toBe("user");

		// Foreground cannot be positively identified as the shell (fake pid
		// is not a real process group), so confirmation is required.
		expect(await core.handBack(agent.id)).toBe("needs-confirmation");
		expect(agent.info().control).toBe("user");

		expect(await core.handBack(agent.id, true)).toBe("returned");
		expect(agent.info().control).toBe("agent");
		// Already handed back: idempotent returned.
		expect(await core.handBack(agent.id)).toBe("returned");

		agent.release();
		expect(agent.info().agentReleased).toBe(true);
		expect(await core.handBack(agent.id, true)).toBe("unavailable");
	});

	it("enforces per-session and agent-controlled caps", async () => {
		const { core } = makeCore();
		for (let i = 0; i < 4; i++) {
			await core.openForAgent("s1", { title: `t${i}`, cwd: "/tmp" });
		}
		await expect(core.openForAgent("s1", { title: "one too many", cwd: "/tmp" })).rejects.toBeInstanceOf(
			TerminalLimitError,
		);
		// Another session is unaffected.
		await expect(core.openForAgent("s2", { title: "other", cwd: "/tmp" })).resolves.toBeDefined();
	});

	it("reads the rendered screen and incremental text since a mark", async () => {
		const { core, handles } = makeCore();
		const agent = await core.openForAgent("s1", { title: "dev", cwd: "/tmp" });
		handles[0]?.emit("first line\r\n");
		const mark = agent.mark();
		handles[0]?.emit("second \x1b[31mcolored\x1b[0m line\r\n");

		const screen = await agent.readScreen();
		expect(screen).toContain("first line");
		expect(screen).toContain("second colored line");

		const since = agent.readSince(mark);
		expect(since.truncated).toBe(false);
		expect(since.text).toContain("second colored line");
		expect(since.text).not.toContain("first line");
	});

	it("fans output out to subscribers and keeps the raw tail for replay", async () => {
		const handle = new FakeHandle();
		const sent: Array<{ conn: unknown; kind: string; id?: string; data?: string }> = [];
		const core = new SessionTerminals({
			launch: async () => handle,
			sink: (conn, event) =>
				sent.push({ conn, kind: event.kind, id: event.id, data: "data" in event ? event.data : undefined }),
		});
		const agent = await core.openForAgent("s1", { title: "dev", cwd: "/tmp" });
		expect(core.attach(agent.id, "conn-1")).toBe(true);

		handle.emit("hello\r\n");

		const output = sent.find(entry => entry.kind === "terminal-output");
		expect(output?.conn).toBe("conn-1");
		expect(output?.data).toBe("hello\r\n");
		expect(core.rawTail(agent.id)).toContain("hello");

		// A late subscriber replays from the same tail.
		expect(core.attach(agent.id, "conn-2")).toBe(true);
		handle.emit("again\r\n");
		expect(sent.filter(entry => entry.kind === "terminal-output" && entry.conn === "conn-2")).toHaveLength(1);
	});

	it("marks exited state and close forgets the record", async () => {
		const { core, handles } = makeCore();
		const agent = await core.openForAgent("s1", { title: "dev", cwd: "/tmp" });
		handles[0]?.exit(3);
		expect(agent.info().state).toBe("exited");
		expect(agent.info().exitCode).toBe(3);
		await agent.close();
		expect(core.get(agent.id)).toBeUndefined();
		expect(handles[0]?.disposed).toBe(true);
	});

	it("runs a real PTY end to end: echo, takeover, hand-back", async () => {
		const registry = new TerminalRegistry();
		registry.registerBackend("bun-pty", createBunPtyBackend());
		const real = new SessionTerminals({
			launch: createTerminalPtyLauncher({
				registry,
				settings: async () => null,
			}),
		});
		const agent = await real.openForAgent("smoke-session", { title: "smoke", cwd: os.tmpdir() });
		try {
			const waitForText = async (needle: string): Promise<string> => {
				const deadline = Date.now() + 10_000;
				for (;;) {
					const screen = await agent.readScreen();
					if (screen.includes(needle)) return screen;
					if (Date.now() > deadline) throw new Error(`screen never showed ${JSON.stringify(needle)}`);
					await new Promise(resolve => setTimeout(resolve, 100));
				}
			};

			agent.write("echo musepi-pty-smoke-ok\r");
			expect(await waitForText("musepi-pty-smoke-ok")).toContain("musepi-pty-smoke-ok");

			// Person types into the same terminal: agent writes are refused.
			real.input(agent.id, "echo person-was-here\r", { typed: true });
			expect(agent.info().control).toBe("user");
			expect(() => agent.write("echo should-not-run\n")).toThrow(TerminalUserControlError);
			expect(await waitForText("person-was-here")).toContain("person-was-here");

			// Hand back (foreground is unobservable-to-shell on Windows and
			// racy elsewhere, so confirm explicitly), then the agent drives again.
			expect(await real.handBack(agent.id, true)).toBe("returned");
			agent.write("echo back-with-agent\r");
			expect(await waitForText("back-with-agent")).toContain("back-with-agent");
		} finally {
			await real.disposeAll();
		}
	}, 30_000);

	it("agent close on a user-controlled terminal only releases it", async () => {
		const { core, handles } = makeCore();
		const agent = await core.openForAgent("s1", { title: "dev", cwd: "/tmp" });
		core.input(agent.id, "mine", { typed: true });
		await agent.close();
		// Process keeps running for the person; record remains, released.
		expect(handles[0]?.disposed).toBe(false);
		expect(core.get(agent.id)?.agentReleased).toBe(true);
	});

	it("prefers real pwsh.exe over powershell.exe on win32, skips WindowsApps aliases, and strips PSModulePath for 5.1 fallback", () => {
		expect(
			resolveDefaultTerminalShell("win32", {}, cmd =>
				cmd === "pwsh.exe" ? "C:\\Program Files\\PowerShell\\7\\pwsh.exe" : null,
			),
		).toBe("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
		expect(
			resolveDefaultTerminalShell("win32", {}, cmd =>
				cmd === "pwsh.exe" ? "C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe" : null,
			),
		).toBe("powershell.exe");
		expect(resolveDefaultTerminalShell("win32", {}, () => null)).toBe("powershell.exe");
		expect(resolveDefaultTerminalShell("win32", { SHELL: "C:\\custom\\bash.exe" }, () => "C:\\pwsh.exe")).toBe(
			"C:\\custom\\bash.exe",
		);

		const ps51Env: Record<string, string> = {
			PSModulePath: "C:\\Users\\u\\Documents\\PowerShell\\Modules",
			PATH: "C:\\Windows",
		};
		sanitizeWindowsPowerShellEnv("win32", "powershell.exe", ps51Env);
		expect(ps51Env.PSModulePath).toBeUndefined();
		expect(ps51Env.PATH).toBe("C:\\Windows");

		const pwshEnv: Record<string, string> = { PSModulePath: "C:\\Users\\u\\Documents\\PowerShell\\Modules" };
		sanitizeWindowsPowerShellEnv("win32", "pwsh.exe", pwshEnv);
		expect(pwshEnv.PSModulePath).toBe("C:\\Users\\u\\Documents\\PowerShell\\Modules");
	});
});
