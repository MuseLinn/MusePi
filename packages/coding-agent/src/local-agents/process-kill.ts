/**
 * Shared child-process termination for local agent drivers.
 *
 * Waits briefly after the initial graceful kill signal, then escalates to
 * process-tree termination on Windows (`taskkill /T /F` clears orphaned agents
 * spawned behind `.cmd` / `cmd.exe` shims) or POSIX process-group `SIGKILL`.
 */

export interface TerminableProcess {
	pid?: number;
	kill(signal?: number): void;
	exited: Promise<unknown>;
}

async function waitForExit(exited: Promise<unknown>, ms: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			exited.then(
				() => true,
				() => true,
			),
			new Promise<boolean>(resolve => {
				timer = setTimeout(() => resolve(false), ms);
				timer.unref?.();
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

export async function terminateChildProcess(proc: TerminableProcess, graceMs = 1_500): Promise<void> {
	try {
		proc.kill();
	} catch {
		// already gone
	}
	if (await waitForExit(proc.exited, graceMs)) return;

	if (process.platform === "win32" && typeof proc.pid === "number" && proc.pid > 0) {
		try {
			const killer = Bun.spawn(["taskkill", "/PID", String(proc.pid), "/T", "/F"], {
				stdout: "ignore",
				stderr: "ignore",
			});
			await waitForExit(killer.exited, 1_000);
		} catch {
			// Best-effort escalation; fall through to direct kill.
		}
	} else if (typeof proc.pid === "number" && proc.pid > 0) {
		try {
			process.kill(-proc.pid, "SIGKILL");
		} catch {
			// Process may not lead a process group or may have exited.
		}
	}
	try {
		proc.kill(9);
	} catch {
		// already gone
	}
	await waitForExit(proc.exited, 500);
}
