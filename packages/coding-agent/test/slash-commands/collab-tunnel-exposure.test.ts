import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import * as net from "node:net";
import {
	BaseExposure,
	type ExposureCapabilities,
	ExposureRegistry,
	type ExposureStartOptions,
	type ExposureStartResult,
} from "@musepi/pi-coding-agent/collab/exposure";
import { CollabHost } from "@musepi/pi-coding-agent/collab/host";
import {
	findLanIpv4,
	type LanShareUrls,
	LocalShareManager,
} from "@musepi/pi-coding-agent/collab/local-share";
import { resetSettingsForTest, Settings } from "@musepi/pi-coding-agent/config/settings";
import type { InteractiveModeContext } from "@musepi/pi-coding-agent/modes/types";
import { initTheme } from "@musepi/pi-coding-agent/render/theme/theme";
import {
	type BuiltinSlashCommandRuntime,
	executeBuiltinSlashCommand,
} from "@musepi/pi-coding-agent/slash-commands/builtin-registry";

/**
 * Contract: `collab.exposure` chooses the default transport for `/collab tunnel`,
 * and an inline provider named on the command overrides it. The relay serves no
 * page now, so a share has no hosted-UI origin to forward.
 */

let settings: Settings;

beforeAll(async () => {
	resetSettingsForTest();
	settings = await Settings.init({ inMemory: true });
	await initTheme(false);
});

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(() => {
	resetSettingsForTest();
});

class StubExposure extends BaseExposure {
	readonly id = "stub";
	readonly label = "Stub exposure";
	readonly capabilities: ExposureCapabilities = {
		peerInstall: false,
		publicExposure: true,
		stableUrl: true,
		thirdParty: false,
	};

	constructor() {
		super("stub");
	}

	async probe() {
		this.setStatus({ id: this.id, health: "ready" });
		return this.status();
	}

	async start(_options: ExposureStartOptions): Promise<ExposureStartResult> {
		this.setStatus({ id: this.id, health: "ready", url: "https://stub.example" });
		return { joinUrl: "wss://stub.example", webJoinUrl: "wss://stub.example" };
	}
}

function stubRegistry(): ExposureRegistry {
	const registry = new ExposureRegistry();
	registry.register("stub", () => new StubExposure());
	return registry;
}

/** Send the WebSocket handshake and resolve its status line. */
function handshake(port: number, origin: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
			socket.write(
				[
					`GET /r/${"a".repeat(16)}?role=host HTTP/1.1`,
					`Host: 127.0.0.1:${port}`,
					"Upgrade: websocket",
					"Connection: Upgrade",
					"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
					"Sec-WebSocket-Version: 13",
					`Origin: ${origin}`,
					"",
					"",
				].join("\r\n"),
			);
		});
		let settled = false;
		const finish = (line: string) => {
			if (settled) return;
			settled = true;
			socket.destroy();
			resolve(line);
		};
		let buffer = "";
		socket.on("data", chunk => {
			buffer += chunk.toString("latin1");
			const end = buffer.indexOf("\r\n");
			if (end !== -1) finish(buffer.slice(0, end));
		});
		socket.on("error", reject);
		setTimeout(() => finish(buffer.split("\r\n")[0] ?? ""), 2_000).unref?.();
	});
}


function fakeShareUrls(): LanShareUrls {
	return {
		joinUrl: "wss://stub.example",
		webJoinUrl: "wss://stub.example",
	};
}

function createRuntimeHarness() {
	const setText = vi.fn();
	const showStatus = vi.fn();
	const showError = vi.fn();
	const present = vi.fn();
	const ctx = {
		editor: { setText },
		showStatus,
		showError,
		present,
		settings: { get: vi.fn(() => "") },
		sessionManager: { getSessionId: () => "sess-1" },
		session: { isStreaming: false, subscribe: vi.fn(() => () => {}) },
	} as unknown as InteractiveModeContext;
	return {
		ctx,
		setText,
		showStatus,
		showError,
		present,
		runtime: { ctx } as BuiltinSlashCommandRuntime,
	};
}

function mockStartedHost(): void {
	vi.spyOn(CollabHost.prototype, "start").mockImplementation(function (this: CollabHost): Promise<void> {
		Object.defineProperties(this, {
			link: { value: "relay.example.com/r/full-control", configurable: true },
			webLink: { value: "https://stub.example/#started", configurable: true },
			participants: { value: [{ name: "host", role: "host" as const }], configurable: true },
		});
		return Promise.resolve();
	});
}

describe("/collab tunnel exposure", () => {
	it("uses collab.exposure when no provider is named inline", async () => {
		settings.set("collab.exposure", "tailscale");
		mockStartedHost();
		const startTunnel = vi.spyOn(LocalShareManager.prototype, "startTunnel").mockResolvedValue(fakeShareUrls());
		const harness = createRuntimeHarness();

		await executeBuiltinSlashCommand("/collab tunnel", harness.runtime);

		expect(startTunnel).toHaveBeenCalledWith("tailscale");
	});

	it("lets an inline provider override collab.exposure", async () => {
		settings.set("collab.exposure", "tailscale");
		mockStartedHost();
		const startTunnel = vi.spyOn(LocalShareManager.prototype, "startTunnel").mockResolvedValue(fakeShareUrls());
		const harness = createRuntimeHarness();

		await executeBuiltinSlashCommand("/collab tunnel ngrok", harness.runtime);

		expect(startTunnel).toHaveBeenCalledWith("ngrok");
	});
});

describe("/collab workspace tunnel exposure", () => {
	it("uses collab.exposure when no provider is named inline", async () => {
		settings.set("collab.exposure", "tailscale");
		mockStartedHost();
		const startTunnel = vi.spyOn(LocalShareManager.prototype, "startTunnel").mockResolvedValue(fakeShareUrls());
		const harness = createRuntimeHarness();

		await executeBuiltinSlashCommand("/collab workspace tunnel", harness.runtime);

		expect(startTunnel).toHaveBeenCalledWith("tailscale");
		expect(harness.ctx.collabHost).toBeInstanceOf(CollabHost);
	});

	it("accepts an inline provider inside the workspace scope", async () => {
		settings.set("collab.exposure", "tailscale");
		mockStartedHost();
		const startTunnel = vi.spyOn(LocalShareManager.prototype, "startTunnel").mockResolvedValue(fakeShareUrls());
		const harness = createRuntimeHarness();

		await executeBuiltinSlashCommand("/collab workspace tunnel ngrok", harness.runtime);

		expect(startTunnel).toHaveBeenCalledWith("ngrok");
		expect(harness.ctx.collabHost).toBeInstanceOf(CollabHost);
	});
});
