/**
 * Cold-start probe for `extensions.list`.
 *
 * Boots a fresh in-process daemon host/server (a new OS process per run, so
 * in-memory caches are cold while the compiled artifact cache directory
 * persists), calls `extensions.list` once and prints a JSON summary plus the
 * profile event emitted under `MUSEPI_EXTENSIONS_PROFILE=1`.
 *
 * Usage (from the repository root):
 *   bun run packages/coding-agent/scripts/extensions-cold-start-probe.ts \
 *     --cache-dir .tmp-verify/w489-after/cache [--mode full|light|url] [--artifacts]
 *
 * `--artifacts` starts the loopback artifact origin so `--mode url` exercises
 * the real URL delivery path instead of falling back to inline payloads.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const args = new Map<string, string>();
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
	const arg = argv[i]!;
	if (arg.startsWith("--")) {
		const next = argv[i + 1];
		args.set(arg, next !== undefined && !next.startsWith("--") ? argv[++i]! : "1");
	}
}
const repoRoot = path.resolve(args.get("--repo-root") ?? path.resolve(import.meta.dir, "../../.."));
const mode = args.get("--mode") ?? "full";
const cacheDir = path.resolve(
	args.get("--cache-dir") ?? path.join(repoRoot, ".tmp-verify", "extensions-artifact-cache"),
);
const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-ext-probe-"));
const daemonDir = path.join(runDir, "daemon");
const agentDir = path.join(runDir, "agent");
const configRoot = path.join(runDir, "config");
for (const dir of [daemonDir, agentDir, configRoot]) fs.mkdirSync(dir, { recursive: true });
process.env.MUSEPI_EXTENSIONS_PROFILE = "1";
process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
process.env.MUSEPI_DAEMON_DIR = daemonDir;
process.env.PI_CONFIG_DIR = configRoot;

const started = performance.now();
const utils = await import("@musepi/pi-utils");
utils.setAgentDir(agentDir);
const events: Array<{ level: string; message: string; context?: unknown; at: number }> = [];
utils.logger.registerLogSink((event: { level: string; message: string; context?: unknown }) => {
	events.push({
		level: event.level,
		message: event.message,
		context: event.context,
		at: Math.round(performance.now() - started),
	});
});
const { DaemonSessionHost } = await import("../src/daemon/session-host");
const { DaemonServer } = await import("../src/daemon/server");
const tImport = performance.now();
const host = new DaemonSessionHost({ cwd: repoRoot });
const tHost = performance.now();
const server = new DaemonServer(host);
let artifactHandle: { close(): Promise<void> } | null = null;
if (args.get("--artifacts") === "1") {
	const { tryStartArtifactServer } = await import("../src/daemon/artifact-server");
	const handle = await tryStartArtifactServer();
	if (handle) {
		artifactHandle = handle;
		server.setArtifactServer(handle);
	}
}
const tServer = performance.now();
let settleError: string | undefined;
try {
	await server.settleHostServices();
} catch (error) {
	settleError = String(error);
}
const tSettle = performance.now();
const cacheFiles = (): string[] => {
	try {
		return fs
			.readdirSync(cacheDir)
			.filter(name => name.endsWith(".json"))
			.sort();
	} catch {
		return [];
	}
};
const beforeFiles = cacheFiles();
const conn = { id: "ext-probe", writableLength: () => 0, send: () => {} };
const params = mode === "light" ? { components: false } : mode === "url" ? { delivery: "url" } : {};
const tRpc = performance.now();
const result = (await server.handle("extensions.list", params, conn as never)) as {
	extensions?: unknown[];
	components?: Array<{ url?: string; code?: string }>;
	toolViews?: unknown[];
	widgets?: unknown[];
	markdownBlocks?: unknown[];
	statusBarSegments?: unknown[];
	scrollbarSkins?: unknown[];
	destinations?: unknown[];
};
const rpcMs = performance.now() - tRpc;
const afterFiles = cacheFiles();
const profileEvents = events.filter(event =>
	["extensions.list phases", "extensions.loadAll phases"].includes(event.message),
);
const summary = {
	mode,
	repoRoot,
	cacheDir,
	totalMs: Math.round(performance.now() - started),
	importMs: Math.round(tImport - started),
	hostConstructMs: Math.round(tHost - tImport),
	serverConstructMs: Math.round(tServer - tHost),
	settleMs: Math.round(tSettle - tServer),
	rpcMs: Math.round(rpcMs),
	payloadBytes: JSON.stringify(result).length,
	extensions: result.extensions?.length ?? -1,
	components: result.components?.length ?? -1,
	urlComponents: result.components?.filter(component => typeof component.url === "string").length ?? -1,
	toolViews: result.toolViews?.length ?? -1,
	widgets: result.widgets?.length ?? -1,
	markdownBlocks: result.markdownBlocks?.length ?? -1,
	statusBar: result.statusBarSegments?.length ?? -1,
	skins: result.scrollbarSkins?.length ?? -1,
	destinations: result.destinations?.length ?? -1,
	cacheFilesBefore: beforeFiles.length,
	cacheFilesAfter: afterFiles.length,
	cacheFilesNew: afterFiles.filter(file => !beforeFiles.includes(file)).length,
	settleError,
	profileEvents,
};
console.log(`EXTENSIONS_PROBE_RESULT ${JSON.stringify(summary)}`);
try {
	await artifactHandle?.close();
} catch {}
try {
	await host.dispose();
} catch {}
// A background host-plugin load can still have the host guard open when the
// probe finishes; unwrap its native-exit symbol (or use the real process.exit)
// so the one-shot measurement process terminates with a clean status.
const nativeExitSymbol = Symbol.for("omp.postmortem.nativeProcessExit");
const exitFn = (Reflect.get(process.reallyExit, nativeExitSymbol) ??
	Reflect.get(process.exit, nativeExitSymbol) ??
	process.exit) as (code?: number) => never;
exitFn(0);
