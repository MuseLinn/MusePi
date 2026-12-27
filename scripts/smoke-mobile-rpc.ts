/**
 * Mobile / HarmonyOS daemon RPC contract smoke test (inspired by Orca's headless
 * mobile RPC verification scripts). Validates the exact method names, request
 * parameters, and response shapes consumed by `client-core` (`HeaderBar`,
 * `SessionsSheet`, `MobileCapabilitiesPanel`) and HarmonyOS (`daemon-client.ets`)
 * without needing to build or push to a physical phone/tablet.
 *
 * Usage:
 *   bun scripts/smoke-mobile-rpc.ts [wsPort]
 *   bun scripts/smoke-mobile-rpc.ts --url ws://127.0.0.1:17777/ws --token <tok>
 *   bun scripts/smoke-mobile-rpc.ts 17777 --probe-mcp <serverName>
 *   bun scripts/dev-smoke.ts --no-auth -- bun scripts/smoke-mobile-rpc.ts --spawn-isolated
 *
 * Exits 0 when every mobile contract check passes, 1 on any failure or timeout.
 * Safe against a live daemon: read-only except a single ephemeral session ID
 * round-trip on `sessionStatus.mark` (marked unread then immediately read).
 */
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface CliOptions {
	url: string;
	probeMcp: string;
	timeoutMs: number;
	spawnIsolated: boolean;
}

function parseArgs(argv: string[]): CliOptions {
	let port = 17777;
	let explicitUrl = "";
	let explicitToken = "";
	let probeMcp = "";
	let timeoutMs = 30_000;
	let spawnIsolated = false;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] ?? "";
		if (arg === "--url" && argv[i + 1]) {
			explicitUrl = argv[++i]!;
		} else if (arg === "--token" && argv[i + 1]) {
			explicitToken = argv[++i]!;
		} else if (arg === "--probe-mcp" && argv[i + 1]) {
			probeMcp = argv[++i]!;
		} else if (arg === "--timeout" && argv[i + 1]) {
			timeoutMs = Math.max(3_000, Number(argv[++i]) || 30_000);
		} else if (arg === "--spawn-isolated") {
			spawnIsolated = true;
		} else if (/^\d+$/.test(arg)) {
			port = Number(arg);
		}
	}

	let token = explicitToken;
	if (!token && !explicitUrl.includes("token=")) {
		const tokenFile = join(process.env.MUSEPI_DAEMON_DIR || join(tmpdir(), "musepi-daemon"), "ws.token");
		try {
			token = readFileSync(tokenFile, "utf8").trim();
		} catch {
			token = "";
		}
	}

	const baseUrl = explicitUrl || `ws://127.0.0.1:${port}`;
	const url =
		token && !baseUrl.includes("token=")
			? `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`
			: baseUrl;

	return { url, probeMcp, timeoutMs, spawnIsolated };
}

interface Pending {
	resolve: (v: unknown) => void;
	reject: (e: Error) => void;
	method: string;
}

const VALID_APPROVAL_MODES = new Set(["always-ask", "write", "review", "yolo"]);

function assert(cond: unknown, label: string, detail?: string): void {
	if (!cond) {
		throw new Error(`CONTRACT ASSERT FAILED: ${label}${detail ? ` (${detail})` : ""}`);
	}
	console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ""}`);
}

function runChecks(wsUrl: string, probeMcp: string, timeoutMs: number): Promise<void> {
	return new Promise<void>((resolveAll, rejectAll) => {
		let seq = 0;
		const pending = new Map<number, Pending>();

		const rpc = <T>(ws: WebSocket, method: string, params?: unknown): Promise<{ result: T; ms: number }> =>
			new Promise((resolve, reject) => {
				const id = ++seq;
				const startedAt = performance.now();
				pending.set(id, {
					resolve: value => resolve({ result: value as T, ms: Math.round(performance.now() - startedAt) }),
					reject,
					method,
				});
				ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }));
			});

		const sanitizedTarget = wsUrl.replace(/token=[^&]+/, "token=***");
		console.log(`Connecting to MusePi daemon: ${sanitizedTarget}`);

		const ws = new WebSocket(wsUrl);
		const timeout = setTimeout(() => {
			ws.close();
			rejectAll(new Error(`MOBILE RPC SMOKE TIMEOUT after ${timeoutMs}ms`));
		}, timeoutMs);

		ws.onmessage = ev => {
			const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message?: string } };
			if (msg.id !== undefined && pending.has(msg.id)) {
				const p = pending.get(msg.id)!;
				pending.delete(msg.id);
				if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message ?? "RPC error"}`));
				else p.resolve(msg.result);
			}
		};

		ws.onerror = ev => {
			clearTimeout(timeout);
			rejectAll(new Error(`WebSocket error: ${String(ev)}`));
		};

		ws.onopen = async () => {
			try {
				// 1. Connectivity
				const ping = await rpc<Record<string, unknown>>(ws, "system.ping");
				assert(ping.result && typeof ping.result === "object", "system.ping", `${ping.ms}ms`);

				// 2. Session read-state list + mark round-trip (guards against `{ read: false }` regression)
				const statusList = await rpc<{ states?: unknown[] }>(ws, "sessionStatus.list");
				assert(
					Array.isArray(statusList.result?.states),
					"sessionStatus.list",
					`${statusList.result?.states?.length ?? 0} tracked (${statusList.ms}ms)`,
				);

				const probeSessionId = `mobile-smoke-${Date.now()}`;
				const markedUnread = await rpc<{ unread?: boolean; error?: string }>(ws, "sessionStatus.mark", {
					sessionId: probeSessionId,
					unread: true,
				});
				assert(
					markedUnread.result?.unread === true && !markedUnread.result?.error,
					"sessionStatus.mark { unread: true }",
					`${markedUnread.ms}ms`,
				);

				const markedRead = await rpc<{ unread?: boolean; error?: string }>(ws, "sessionStatus.mark", {
					sessionId: probeSessionId,
					read: true,
				});
				assert(
					markedRead.result?.unread === false && !markedRead.result?.error,
					"sessionStatus.mark { read: true }",
					`${markedRead.ms}ms`,
				);

				// 3. Permissions & approval rules
				const approval = await rpc<{ mode?: string; entries?: unknown[] }>(ws, "approval.rules.list");
				assert(
					typeof approval.result?.mode === "string" &&
						VALID_APPROVAL_MODES.has(approval.result.mode) &&
						Array.isArray(approval.result?.entries),
					"approval.rules.list",
					`mode=${approval.result?.mode}, rules=${approval.result?.entries?.length ?? 0} (${approval.ms}ms)`,
				);

				// 4. Presets
				const presets = await rpc<{ modes?: unknown[] }>(ws, "presets.list");
				assert(
					Array.isArray(presets.result?.modes),
					"presets.list",
					`${presets.result?.modes?.length ?? 0} presets (${presets.ms}ms)`,
				);
				const defaultPreset = await rpc<{ id?: string }>(ws, "presets.getDefault");
				assert(
					typeof defaultPreset.result?.id === "string",
					"presets.getDefault",
					`id=${defaultPreset.result?.id || "(none)"} (${defaultPreset.ms}ms)`,
				);

				// 5. Memory status & entries
				const memStatus = await rpc<{ id?: string; status?: unknown }>(ws, "memory.status");
				assert(
					memStatus.result && typeof memStatus.result === "object",
					"memory.status",
					`backend=${memStatus.result?.id ?? "unknown"} (${memStatus.ms}ms)`,
				);
				const memEntries = await rpc<{ supported?: boolean; entries?: unknown[] }>(ws, "memory.entries");
				assert(
					typeof memEntries.result?.supported === "boolean" && Array.isArray(memEntries.result?.entries),
					"memory.entries",
					`supported=${memEntries.result?.supported}, count=${memEntries.result?.entries?.length ?? 0} (${memEntries.ms}ms)`,
				);

				// 6. Plugins, Connectors & MCP servers
				const plugins = await rpc<{ plugins?: unknown[] }>(ws, "plugins.packages");
				assert(
					Array.isArray(plugins.result?.plugins),
					"plugins.packages",
					`${plugins.result?.plugins?.length ?? 0} packages (${plugins.ms}ms)`,
				);

				const connectors = await rpc<{ connectors?: unknown[] }>(ws, "connectors.catalog.list");
				assert(
					Array.isArray(connectors.result?.connectors),
					"connectors.catalog.list",
					`${connectors.result?.connectors?.length ?? 0} connectors (${connectors.ms}ms)`,
				);

				const mcpServers = await rpc<{ servers?: Array<{ name?: string }> }>(ws, "mcp.servers.list");
				assert(
					Array.isArray(mcpServers.result?.servers),
					"mcp.servers.list",
					`${mcpServers.result?.servers?.length ?? 0} servers (${mcpServers.ms}ms)`,
				);

				if (probeMcp) {
					const probe = await rpc<{ ok?: boolean; toolNames?: string[]; error?: string }>(
						ws,
						"mcp.servers.probe",
						{
							name: probeMcp,
						},
					);
					assert(
						typeof probe.result?.ok === "boolean" &&
							(probe.result.ok ? Array.isArray(probe.result.toolNames) : typeof probe.result.error === "string"),
						`mcp.servers.probe (${probeMcp})`,
						probe.result?.ok
							? `ok, ${probe.result.toolNames?.length ?? 0} tools (${probe.ms}ms)`
							: `err=${probe.result?.error} (${probe.ms}ms)`,
					);
				}

				// 7. Encrypted Sync & Role Settings
				const sync = await rpc<{ configured?: boolean; backend?: string }>(ws, "sync.status");
				assert(
					typeof sync.result?.configured === "boolean",
					"sync.status",
					`configured=${sync.result?.configured}, backend=${sync.result?.backend ?? "none"} (${sync.ms}ms)`,
				);

				const roles = await rpc<Record<string, unknown>>(ws, "settings.get", {
					keys: ["modelRoles", "resolvedRoleModels", "modelRoleSources"],
				});
				assert(roles.result && typeof roles.result === "object", "settings.get (modelRoles)", `${roles.ms}ms`);

				clearTimeout(timeout);
				ws.close();
				resolveAll();
			} catch (err) {
				clearTimeout(timeout);
				ws.close();
				rejectAll(err instanceof Error ? err : new Error(String(err)));
			}
		};
	});
}

const opts = parseArgs(process.argv.slice(2));

async function main(): Promise<void> {
	let closeDaemon: (() => Promise<void>) | null = null;
	let targetUrl = opts.url;

	if (opts.spawnIsolated) {
		if (!process.env.MUSEPI_DAEMON_DIR || !process.env.PI_CODING_AGENT_DIR) {
			throw new Error(
				"--spawn-isolated must run inside `bun scripts/dev-smoke.ts --no-auth -- ...` so PI_CODING_AGENT_DIR and MUSEPI_DAEMON_DIR are isolated from production.",
			);
		}
		const { startDaemon } = await import("../packages/coding-agent/src/daemon/server");
		const token = `mobile-smoke-${process.pid}-${Date.now()}`;
		const socketPath =
			process.platform === "win32"
				? `\\\\.\\pipe\\musepi-mobile-smoke-${process.pid}-${Date.now()}`
				: join(process.env.MUSEPI_DAEMON_DIR, "daemon.sock");
		const handle = await startDaemon({
			socketPath,
			wsPort: 18777,
			wsHost: "127.0.0.1",
			remoteToken: token,
			cwd: process.cwd(),
			onShutdownComplete: () => {},
		});
		closeDaemon = handle.close;
		targetUrl = `ws://127.0.0.1:${handle.wsPort}?token=${encodeURIComponent(token)}`;
	}

	try {
		await runChecks(targetUrl, opts.probeMcp, opts.timeoutMs);
		console.log("\nMOBILE RPC SMOKE PASS — all mobile/HarmonyOS daemon contracts verified.");
	} finally {
		if (closeDaemon) {
			await closeDaemon();
		}
	}
}

main()
	.then(() => process.exit(0))
	.catch(err => {
		console.error("\nMOBILE RPC SMOKE FAIL:", err instanceof Error ? err.message : String(err));
		process.exit(1);
	});
