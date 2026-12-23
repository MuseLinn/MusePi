import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rankLanIpv4, resolveClientDistDir } from "../src/collab/local-share";
import { startRelayServer } from "../src/collab/relay-server";

describe("LAN remote access peer web resolution & IP ranking", () => {
	it("prefers MUSEPI_PEER_WEB_DIR and peer-web next to execPath", () => {
		const root = mkdtempSync(join(tmpdir(), "musepi-peer-web-"));
		try {
			const envDir = join(root, "env-web");
			const binDir = join(root, "bin");
			const execPeerWeb = join(binDir, "peer-web");
			mkdirSync(envDir, { recursive: true });
			mkdirSync(execPeerWeb, { recursive: true });
			writeFileSync(join(envDir, "index.html"), "<html>env</html>");
			writeFileSync(join(execPeerWeb, "index.html"), "<html>exec</html>");

			expect(
				resolveClientDistDir({
					env: { MUSEPI_PEER_WEB_DIR: envDir },
					execPath: join(binDir, "musepi.exe"),
					moduleDir: join(root, "missing"),
					cwd: join(root, "missing-cwd"),
				}),
			).toBe(envDir);

			expect(
				resolveClientDistDir({
					env: {},
					execPath: join(binDir, "musepi.exe"),
					moduleDir: join(root, "missing"),
					cwd: join(root, "missing-cwd"),
				}),
			).toBe(execPeerWeb);

			expect(
				resolveClientDistDir({
					env: {},
					execPath: join(root, "other", "musepi.exe"),
					moduleDir: join(root, "missing"),
					cwd: join(root, "missing-cwd"),
				}),
			).toBeUndefined();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("excludes benchmark/TUN IP 198.18.0.1 and ranks physical LAN IP first", () => {
		const ranked = rankLanIpv4([
			{ name: "utun0", address: "198.18.0.1" },
			{ name: "vEthernet (WSL)", address: "172.21.16.1" },
			{ name: "Wi-Fi", address: "192.168.1.42" },
		]);
		expect(ranked.map(i => i.address)).toEqual(["192.168.1.42", "172.21.16.1"]);
	});

	it("serves index.html with HTTP 200 instead of 426 when staticDir is configured", async () => {
		const root = mkdtempSync(join(tmpdir(), "musepi-relay-static-"));
		let handle: Awaited<ReturnType<typeof startRelayServer>> | undefined;
		try {
			writeFileSync(join(root, "index.html"), "<!doctype html><title>MusePi Peer</title>");
			handle = await startRelayServer({ port: 0, host: "127.0.0.1", staticDir: root });
			const res = await fetch(`http://127.0.0.1:${handle.port}/`);
			expect(res.status).toBe(200);
			expect(await res.text()).toContain("MusePi Peer");
		} finally {
			await handle?.close();
			rmSync(root, { recursive: true, force: true });
		}
	});
});
