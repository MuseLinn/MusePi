/**
 * Contract: the named Cloudflare tunnel's token lifecycle is actually
 * reachable. The store/read helpers shipped with no writer, so
 * `collab.cloudflaredHostname` could be set while no code path could ever
 * resolve a token — the documented named mode failed at "no token".
 *
 * Covers the encrypted round-trip the CLI (`musepi cloudflared save|list|delete`)
 * and the exposure probe share, plus the hostname/verification contract the
 * failure surfaces to the user.
 */

import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CloudflaredExposure,
	deleteCloudflaredTunnelToken,
	listCloudflaredTunnelIds,
	storeCloudflaredTunnelToken,
	tunnelIdFromToken,
} from "@musepi/pi-coding-agent/collab/tunnel";

const TOKEN = Buffer.from(
	JSON.stringify({ a: "acct", t: "6ff42ae2-765d-4adf-8112-31c55c1551ef", s: "secret" }),
).toString("base64");

const agentDirs: string[] = [];
function isolatedAgentDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "cfd-named-"));
	agentDirs.push(dir);
	return dir;
}

afterAll(() => {
	for (const dir of agentDirs) rmSync(dir, { recursive: true, force: true });
});

describe("named Cloudflare tunnel token lifecycle", () => {
	it("saves, lists, and deletes a token through the encrypted store", async () => {
		const agentDir = isolatedAgentDir();
		expect(await listCloudflaredTunnelIds(agentDir)).toEqual([]);

		const id = await storeCloudflaredTunnelToken(TOKEN, agentDir);
		expect(id).toBe("collab.cloudflared.6ff42ae2-765d-4adf-8112-31c55c1551ef");
		expect(await listCloudflaredTunnelIds(agentDir)).toEqual(["6ff42ae2-765d-4adf-8112-31c55c1551ef"]);

		await deleteCloudflaredTunnelToken("6ff42ae2-765d-4adf-8112-31c55c1551ef", agentDir);
		expect(await listCloudflaredTunnelIds(agentDir)).toEqual([]);
	});

	// The probe is where a user first learns the named mode cannot start. It
	// must name the credential, not just the hostname, or the fix (save a token)
	// stays invisible.
	it("reports a hostname without a token as degraded and names the way to fix it", async () => {
		const exposure = new CloudflaredExposure({
			binary: process.execPath,
			hostname: "collab.example.com",
			agentDir: isolatedAgentDir(),
			verifyReachable: false,
		});
		const status = await exposure.probe();
		expect(status.health).toBe("degraded");
		expect(status.detail).toContain("collab.example.com");
		expect(status.hint).toContain("cloudflared save");
	});

	it("reaches ready from a saved token alone, without an environment variable", async () => {
		const agentDir = isolatedAgentDir();
		await storeCloudflaredTunnelToken(TOKEN, agentDir);
		const exposure = new CloudflaredExposure({
			binary: process.execPath,
			hostname: "https://collab.example.com/ignored/path",
			agentDir,
			verifyReachable: false,
		});
		const status = await exposure.probe();
		expect(status.health).toBe("ready");
		expect(status.url).toBe("https://collab.example.com");
	});

	it("refuses an opaque value rather than storing an id it cannot read back", async () => {
		expect(tunnelIdFromToken("not-a-token")).toBeNull();
		await expect(storeCloudflaredTunnelToken("not-a-token", isolatedAgentDir())).rejects.toThrow(
			/cannot read the tunnel id/,
		);
	});
});
