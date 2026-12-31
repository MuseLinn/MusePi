import { describe, expect, it } from "bun:test";
import { ensureManagedForwardedTarget, type ManagedTargetStatus, type ShellBridge } from "./remote-lifecycle";
import type { ConnectionTarget } from "./targets";

const sshTarget: ConnectionTarget = {
	id: "ssh-lab",
	label: "lab",
	url: "ws://127.0.0.1:8301",
	kind: "ssh",
	sshHost: "lab.example",
	remotePort: 8300,
};

function runningStatus(port: number): ManagedTargetStatus {
	return {
		targetId: sshTarget.id,
		kind: "ssh",
		status: "running",
		pid: 12,
		startedAt: 1,
		listeningPort: port,
		error: null,
		stderr: "",
		command: "ssh",
	};
}

describe("ensureManagedForwardedTarget", () => {
	it("rewrites the endpoint onto the port a live tunnel already bound", async () => {
		const result = await ensureManagedForwardedTarget({
			target: sshTarget,
			getStatus: () => runningStatus(9311),
			cannotReachMessage: "unreachable",
		});
		expect(result).toEqual({
			ok: true,
			effectiveTarget: { ...sshTarget, url: "ws://127.0.0.1:9311" },
		});
	});

	it("leaves the stored URL alone when this shell cannot start a tunnel", async () => {
		const result = await ensureManagedForwardedTarget({
			target: sshTarget,
			bridge: null,
			getStatus: () => undefined,
			cannotReachMessage: "unreachable",
		});
		expect(result).toEqual({ ok: true, effectiveTarget: sshTarget });
	});

	it("starts an SSH tunnel and waits until the supervisor reports running", async () => {
		let status: ManagedTargetStatus | undefined;
		const started: string[] = [];
		const bridge: ShellBridge = {
			platform: "linux",
			startSshTunnel: async input => {
				started.push(input.destination);
				status = runningStatus(8301);
				return { ok: true, status };
			},
		};
		const result = await ensureManagedForwardedTarget({
			target: sshTarget,
			bridge,
			getStatus: () => status,
			timeoutMs: 500,
			pollMs: 10,
			cannotReachMessage: "unreachable",
		});
		expect(started).toEqual(["lab.example"]);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.effectiveTarget.url).toBe("ws://127.0.0.1:8301");
	});

	it("surfaces the tunnel's own failure instead of a generic timeout", async () => {
		let status: ManagedTargetStatus | undefined;
		const bridge: ShellBridge = {
			platform: "linux",
			startSshTunnel: async () => {
				status = {
					...runningStatus(8301),
					status: "failed",
					listeningPort: null,
					error: "Permission denied (publickey)",
				};
				return { ok: false, reason: "failed", error: status.error ?? undefined, status };
			},
		};
		const result = await ensureManagedForwardedTarget({
			target: sshTarget,
			bridge,
			getStatus: () => status,
			timeoutMs: 500,
			pollMs: 10,
			cannotReachMessage: "unreachable",
		});
		expect(result).toEqual({ ok: false, message: "Permission denied (publickey)" });
	});
});
