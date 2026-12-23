/**
 * Loopback daemon WS has no bearer token. A browser page can still open
 * ws://127.0.0.1, so the upgrade must reject foreign Origin / Host headers.
 */
import { describe, expect, test } from "bun:test";
import * as crypto from "node:crypto";
import * as net from "node:net";
import { startDaemonWs } from "../../src/daemon/ws-transport";

async function upgradeStatus(
	port: number,
	headers: { host?: string; origin?: string; token?: string },
): Promise<string> {
	const socket = net.connect({ host: "127.0.0.1", port });
	await new Promise<void>((resolve, reject) => {
		socket.once("connect", resolve);
		socket.once("error", reject);
	});
	const key = crypto.randomBytes(16).toString("base64");
	const target = headers.token ? `/?token=${encodeURIComponent(headers.token)}` : "/";
	socket.write(
		`GET ${target} HTTP/1.1\r\n` +
			`Host: ${headers.host ?? `127.0.0.1:${port}`}\r\n` +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			`Sec-WebSocket-Key: ${key}\r\n` +
			"Sec-WebSocket-Version: 13\r\n" +
			(headers.origin ? `Origin: ${headers.origin}\r\n` : "") +
			"\r\n",
	);
	const status = await new Promise<string>((resolve, reject) => {
		let header = "";
		socket.on("data", chunk => {
			header += chunk.toString("latin1");
			if (header.includes("\r\n\r\n")) resolve(header.split("\r\n")[0] ?? "");
		});
		socket.once("error", reject);
	});
	socket.destroy();
	return status;
}

describe("loopback WebSocket Origin and Host", () => {
	test("accepts a loopback handshake and rejects a foreign Origin or Host", async () => {
		const token = "loopback-test-token-32chars!!";
		const handle = await startDaemonWs({
			port: 0,
			authToken: token,
			onMessage: () => {},
			onClose: () => {},
		});
		try {
			expect(await upgradeStatus(handle.port, { token })).toContain("101");
			expect(await upgradeStatus(handle.port, { origin: "http://127.0.0.1:5173", token })).toContain("101");
			expect(await upgradeStatus(handle.port, { origin: "https://evil.example", token })).toContain("403");
			expect(await upgradeStatus(handle.port, { host: "evil.example", token })).toContain("403");
			expect(await upgradeStatus(handle.port, {})).toContain("401");
			expect(await upgradeStatus(handle.port, { token: "wrong-token-wrong-token-wrong" })).toContain("401");
		} finally {
			await handle.close();
		}
	});
});
