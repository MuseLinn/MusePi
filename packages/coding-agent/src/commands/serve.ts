/**
 * `musepi serve` — start the MusePi daemon (unix socket JSON-RPC, see
 * daemon Phase 3). Prints the socket path and stays in the
 * foreground until interrupted.
 *
 * Options:
 *   --port <n>     also listen for browser JSON-RPC on ws://127.0.0.1:<n>
 *   --web-port <n> also serve the renderer on http://127.0.0.1:<n>.
 *                  CLI serve defaults to the desktop SPA; the Electron
 *                  compat shell still loads the client-core bundle.
 */
import { Command, Flags } from "@musepi/pi-utils/cli";

export default class Serve extends Command {
	static description = "Start the MusePi daemon (unix socket JSON-RPC)";
	static flags = {
		port: Flags.integer({ description: "WebSocket port for browser GUI connections" }),
		host: Flags.string({
			description: "Bind host for --port WebSocket transport (non-loopback requires --remote-token)",
		}),
		"web-port": Flags.integer({
			description: "HTTP port serving the renderer bundle (desktop web gateway or compat shell target)",
		}),
		"web-surface": Flags.string({
			options: ["desktop", "compat"],
			description: "Web UI bundle to serve on --web-port (desktop or compat)",
		}),
		"web-lan": Flags.boolean({
			description: "Bind --web-port on LAN interfaces (private networks only, requires token auth)",
		}),
		"remote-token": Flags.string({
			description:
				"Enable remote connections: bind the WS to all interfaces and require this bearer token (Authorization: Bearer, or ?token= for browsers). NEVER share this token.",
		}),
		"parent-pid": Flags.integer({
			description: "Exit once this pid is gone and no work is running (the desktop shell's lease).",
		}),
	};

	async run(): Promise<void> {
		// Phase timing for the desktop shell's spawn: `performance.now()` counts
		// from process start, so the first mark includes module loading — the part
		// a caller cannot see and the part that dominates a cold daemon.
		const trace = (label: string): void => {
			if (process.env.MUSEPI_STARTUP_PERF === "1") {
				console.error(`[serve] ${label} ${Math.round(performance.now())}ms`);
			}
		};
		trace("run.start");
		const { flags } = await this.parse(Serve);
		trace("parsed");
		const wsPort = flags.port;
		if (wsPort !== undefined && (wsPort < 1 || wsPort > 65535)) {
			throw new Error(`Invalid --port: ${wsPort}`);
		}
		const wsHost = flags.host?.trim() || undefined;
		const webPort = flags["web-port"];
		if (webPort !== undefined && (webPort < 0 || webPort > 65535)) {
			throw new Error(`Invalid --web-port: ${webPort}`);
		}
		const webSurface = flags["web-surface"] as "desktop" | "compat" | undefined;
		const webLan = flags["web-lan"] === true;
		const remoteToken = flags["remote-token"];
		if (remoteToken !== undefined && remoteToken.length < 16) {
			throw new Error("--remote-token must be at least 16 characters");
		}
		if (wsHost && wsHost !== "127.0.0.1" && wsHost !== "localhost" && wsHost !== "::1" && !remoteToken) {
			throw new Error(`--host ${wsHost} requires --remote-token`);
		}
		if (webLan && !remoteToken) {
			throw new Error("--web-lan requires --remote-token");
		}
		const parentPid = flags["parent-pid"];
		if (parentPid !== undefined && parentPid <= 0) {
			throw new Error(`Invalid --parent-pid: ${parentPid}`);
		}
		// The daemon graph loads only here: --help rendering and flag
		// validation above must not pay the cold-start module graph.
		const { startDaemon } = await import("../daemon/server");
		const {
			socketPath,
			wsPort: boundWsPort,
			webUrl,
			close,
		} = await startDaemon({
			wsPort,
			wsHost,
			webPort,
			webSurface,
			webLan,
			remoteToken,
			parentPid,
		});
		trace("daemon.started");
		process.stdout.write(`musepi daemon listening on ${socketPath}\n`);
		if (boundWsPort) {
			const effectiveHost = wsHost ?? (remoteToken ? "0.0.0.0" : "127.0.0.1");
			process.stdout.write(
				remoteToken
					? `browser GUI: ws://${effectiveHost}:${boundWsPort} (token required; health: /health)\n`
					: `browser GUI: ws://127.0.0.1:${boundWsPort} (token required; see ws.token; health: /health)\n`,
			);
		}
		if (webUrl) {
			const effectiveSurface =
				webSurface ?? (webPort !== undefined && (remoteToken || parentPid === undefined) ? "desktop" : "compat");
			process.stdout.write(
				effectiveSurface === "desktop"
					? remoteToken
						? `desktop web UI: ${webUrl} (same-origin /ws, token required)\n`
						: `desktop web UI: ${webUrl} (same-origin /ws, loopback)\n`
					: `renderer (compat shell): ${webUrl}\n`,
			);
		}
		process.stdout.write("press Ctrl+C to stop\n");

		const shutdown = async (signal: string): Promise<void> => {
			process.stdout.write(`\nreceived ${signal}, shutting down…\n`);
			await close();
			process.exit(0);
		};
		process.on("SIGINT", () => void shutdown("SIGINT"));
		process.on("SIGTERM", () => void shutdown("SIGTERM"));

		// Keep the process alive; the socket server does not hold the loop by itself.
		await new Promise<void>(() => {});
	}
}
