"use strict";

/**
 * Listening-port discovery for the "find the dev server that is already
 * running" surface.
 *
 * A project's script runner answers "start this project's dev server"; it does
 * not answer "a server is up on 5173, show me it", which is what a user means
 * after running one in their own terminal. This module supplies that half: it
 * reads the OS listener table, keeps loopback/wildcard binds, and filters out
 * ports that are never a dev server (databases, SMB, the remote-debugging port)
 * plus this app's own listeners.
 *
 * Everything here is pure except {@link scanListeners}: the parsers take the
 * command's stdout as text, so the platform quirks can be tested without a
 * process. Command output is the only source — no network probes and no
 * execution of project code.
 */

/** Ports that host infrastructure, never a project's dev server. */
const IGNORED_PORTS = new Set([22, 53, 445, 631, 5432, 3306, 6379, 27017, 9229]);

/**
 * Process images that ARE a dev server far more often than not. Only used on
 * Windows, where no OS command reports a process's working directory: the
 * listener table there mixes system services, chat apps and background agents,
 * so without this signal nothing could be promoted above "every port on the
 * machine". A pinned port that answers HTTP from one of these is what a user
 * means by "my dev server is running".
 */
const DEV_RUNTIME_IMAGES = new Set([
	"node",
	"bun",
	"deno",
	"python",
	"python3",
	"ruby",
	"php",
	"java",
	"dotnet",
	"vite",
	"next",
	"nuxt",
	"webpack",
	"esbuild",
	"rollup",
	"parcel",
	"http-server",
	"live-server",
	"serve",
	"nginx",
	"caddy",
	"httpd",
]);

function looksLikeDevProcess(command) {
	const name = String(command ?? "").trim().toLowerCase().replace(/\.exe$/, "");
	if (!name) return false;
	if (DEV_RUNTIME_IMAGES.has(name)) return true;
	// A bundled runtime keeps its name in front: `python3.12`, `nodejs`.
	return [...DEV_RUNTIME_IMAGES].some(candidate => name.startsWith(candidate) || name.startsWith(`${candidate} `));
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const WILDCARD_HOSTS = new Set(["*", "0.0.0.0", "[::]", "::"]);

/** `/proc/net/tcp` state value for LISTEN. */
const PROC_LISTEN_STATE = "0A";
const PROC_WILDCARD_ADDRESSES = new Set(["00000000", "00000000000000000000000000000000"]);
const PROC_LOOPBACK_ADDRESSES = new Set(["0100007F", "00000000000000000000000001000000"]);

const SCAN_TIMEOUT_MS = 2500;
const CACHE_TTL_MS = 3000;

/**
 * Split `host:port`. Bracketed IPv6 wins over the last colon; every other form
 * splits at the last colon so `127.0.0.1:5173` and `*:8080` both work.
 */
function splitHostPort(value) {
	const raw = String(value ?? "").trim();
	if (!raw) return null;
	if (raw.startsWith("[")) {
		const close = raw.indexOf("]");
		if (close === -1) return null;
		const rest = raw.slice(close + 1);
		if (!rest.startsWith(":")) return null;
		return { host: raw.slice(0, close + 1), port: rest.slice(1) };
	}
	const at = raw.lastIndexOf(":");
	if (at === -1) return null;
	return { host: raw.slice(0, at), port: raw.slice(at + 1) };
}

function toPort(value) {
	const port = Number.parseInt(String(value ?? "").trim(), 10);
	return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function isLocallyReachableHost(host) {
	const value = String(host ?? "").trim().toLowerCase();
	return LOOPBACK_HOSTS.has(value) || WILDCARD_HOSTS.has(value);
}

/**
 * `lsof -iTCP -sTCP:LISTEN -P -n -F pcn` — one `p`/`c` header per process,
 * then one `n` line per socket. Connected sockets carry `->` and are skipped:
 * only the listening end names a server.
 */
function parseLsofListeners(output) {
	const byPort = new Map();
	let pid = null;
	let command = "";
	for (const line of String(output ?? "").split("\n")) {
		if (!line) continue;
		const tag = line[0];
		const value = line.slice(1);
		if (tag === "p") {
			const parsed = Number.parseInt(value, 10);
			pid = Number.isInteger(parsed) ? parsed : null;
			command = "";
			continue;
		}
		if (tag === "c") {
			command = value.trim();
			continue;
		}
		if (tag !== "n") continue;
		if (value.includes("->")) continue;
		const split = splitHostPort(value);
		if (!split) continue;
		const port = toPort(split.port);
		if (port === null) continue;
		if (!isLocallyReachableHost(split.host)) continue;
		const existing = byPort.get(port);
		if (existing && existing.pid !== null) continue;
		byPort.set(port, { port, pid, command });
	}
	return [...byPort.values()].sort((left, right) => left.port - right.port);
}

/** `lsof -a -d cwd -p <pids> -F pn` — pid header, then its working directory. */
function parseLsofCwds(output) {
	const byPid = new Map();
	let pid = null;
	for (const line of String(output ?? "").split("\n")) {
		if (!line) continue;
		const tag = line[0];
		const value = line.slice(1);
		if (tag === "p") {
			const parsed = Number.parseInt(value, 10);
			pid = Number.isInteger(parsed) ? parsed : null;
			continue;
		}
		if (tag !== "n" || pid === null || !value.startsWith("/")) continue;
		if (!byPid.has(pid)) byPid.set(pid, value);
	}
	return byPid;
}

/**
 * `netstat -ano -p TCP` (Windows): protocol, local, remote, state, pid. The
 * remote column is ignored — a LISTENING socket has no peer.
 */
function parseNetstatListeners(output) {
	const byPort = new Map();
	for (const line of String(output ?? "").split("\n")) {
		const parts = line.trim().split(/\s+/);
		if (parts.length < 4) continue;
		if (!/^tcp$/i.test(parts[0] ?? "")) continue;
		if (!/^LISTENING$/i.test(parts[3] ?? "")) continue;
		const split = splitHostPort(parts[1]);
		if (!split) continue;
		const port = toPort(split.port);
		if (port === null) continue;
		if (!isLocallyReachableHost(split.host)) continue;
		const pid = Number.parseInt(parts[4] ?? "", 10);
		if (byPort.has(port)) continue;
		byPort.set(port, { port, pid: Number.isInteger(pid) ? pid : null, command: "" });
	}
	return [...byPort.values()].sort((left, right) => left.port - right.port);
}

/**
 * `/proc/net/tcp` + `tcp6`: address and port are hex, little-endian by word
 * for IPv4. Only wildcard and loopback binds are kept, the same rule the other
 * parsers apply — a server bound to one LAN address is not what this surface
 * lists.
 */
function parseProcNetTcpListeners(output) {
	const byPort = new Map();
	for (const line of String(output ?? "").split("\n")) {
		const parts = line.trim().split(/\s+/);
		if (parts.length < 4) continue;
		if (parts[3] !== PROC_LISTEN_STATE) continue;
		const [address, portHex] = String(parts[1] ?? "").split(":");
		if (!address || !portHex) continue;
		const normalized = address.toUpperCase();
		if (!PROC_WILDCARD_ADDRESSES.has(normalized) && !PROC_LOOPBACK_ADDRESSES.has(normalized)) continue;
		const port = Number.parseInt(portHex, 16);
		if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
		if (byPort.has(port)) continue;
		byPort.set(port, { port, pid: null, command: "" });
	}
	return [...byPort.values()].sort((left, right) => left.port - right.port);
}

/**
 * Keep what can be a project's dev server. Two kinds of exclusion, both
 * deliberate: a port on {@link IGNORED_PORTS} belongs to infrastructure, and a
 * listener owned by this app (its own port or pid) is the shell, not a project.
 */
function selectDevServerCandidates(listeners, { ownPorts = [], ownPids = [] } = {}) {
	const excludedPorts = new Set(ownPorts.filter(port => Number.isInteger(port)));
	const excludedPids = new Set(ownPids.filter(pid => Number.isInteger(pid)));
	return listeners.filter(entry => {
		if (excludedPorts.has(entry.port)) return false;
		if (entry.pid !== null && excludedPids.has(entry.pid)) return false;
		if (IGNORED_PORTS.has(entry.port)) return false;
		return true;
	});
}

/** Run one OS command and return stdout, or null when it could not run. */
function runCommand(spawn, command, args, timeoutMs) {
	return new Promise(resolve => {
		let child;
		try {
			child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
		} catch {
			resolve(null);
			return;
		}
		let stdout = "";
		let settled = false;
		const finish = value => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				child.kill();
			} catch {
				resolve(value);
				return;
			}
			resolve(value);
		};
		const timer = setTimeout(() => finish(null), timeoutMs);
		child.stdout?.on("data", chunk => {
			stdout += String(chunk);
		});
		child.on("error", () => finish(null));
		child.on("close", code => finish(code === 0 || stdout ? stdout : null));
	});
}

function mergeByPort(listeners) {
	const byPort = new Map();
	for (const entry of listeners) {
		if (!byPort.has(entry.port)) byPort.set(entry.port, entry);
	}
	return [...byPort.values()].sort((left, right) => left.port - right.port);
}

/**
 * Attach each listener's working directory so the UI can say which project a
 * server belongs to. Only `lsof` reports it, so Windows gets process names
 * instead (see {@link withProcessNames}) — a row must still say WHAT is
 * listening, or the list is a wall of port numbers.
 */async function withProcessDirectories(spawn, listeners) {
	const pids = [...new Set(listeners.map(entry => entry.pid).filter(pid => Number.isInteger(pid)))];
	if (pids.length === 0) return listeners;
	const output = await runCommand(spawn, "lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-F", "pn"], SCAN_TIMEOUT_MS);
	if (output === null) return listeners;
	const cwdByPid = parseLsofCwds(output);
	return listeners.map(entry => {
		const directory = entry.pid === null ? undefined : cwdByPid.get(entry.pid);
		return directory ? { ...entry, directory } : entry;
	});
}

/**
 * `tasklist /FO CSV /NH` — Windows has no `lsof -d cwd`, so a row gets the
 * process image name instead of a working directory. Parsed as CSV rather than
 * splitting on whitespace: image names can contain spaces.
 */
function parseTasklistNames(output) {
	const byPid = new Map();
	for (const line of String(output ?? "").split("\n")) {
		const cells = line.trim().match(/"([^"]*)"/g)?.map(cell => cell.slice(1, -1));
		if (!cells || cells.length < 2) continue;
		const [name, pidText] = cells;
		const pid = Number.parseInt(pidText ?? "", 10);
		if (!name || !Number.isInteger(pid)) continue;
		if (!byPid.has(pid)) byPid.set(pid, name.replace(/\.exe$/i, ""));
	}
	return byPid;
}

async function withProcessNames(spawn, listeners) {
	const pids = [...new Set(listeners.map(entry => entry.pid).filter(pid => Number.isInteger(pid)))];
	if (pids.length === 0) return listeners;
	const output = await runCommand(spawn, "tasklist", ["/FO", "CSV", "/NH"], SCAN_TIMEOUT_MS);
	if (output === null) return listeners;
	const nameByPid = parseTasklistNames(output);
	return listeners.map(entry => {
		const command = entry.pid === null ? undefined : nameByPid.get(entry.pid);
		return command ? { ...entry, command } : entry;
	});
}

/**
 * @param {{
 *   spawn: Function,
 *   platform: string,
 *   readFile?: (path: string, encoding: "utf8") => Promise<string>,
 *   log?: (message: string) => void,
 * }} options
 */
function createDevServerScanner({ spawn, platform, readFile, log = () => {} }) {
	let cache = null;

	const scan = async () => {
		if (platform === "win32") {
			const output = await runCommand(spawn, "netstat", ["-ano", "-p", "TCP"], SCAN_TIMEOUT_MS);
			if (output === null) return { ok: false, reason: "netstat-unavailable" };
			return { ok: true, listeners: await withProcessNames(spawn, parseNetstatListeners(output)) };
		}

		let procListeners = null;
		if (typeof readFile === "function") {
			const tables = await Promise.all(
				["/proc/net/tcp", "/proc/net/tcp6"].map(path => readFile(path, "utf8").catch(() => null)),
			);
			if (tables.some(table => table !== null)) {
				procListeners = tables.flatMap(table => (table === null ? [] : parseProcNetTcpListeners(table)));
			}
		}
		const lsofOutput = await runCommand(spawn, "lsof", ["-iTCP", "-sTCP:LISTEN", "-P", "-n", "-F", "pcn"], SCAN_TIMEOUT_MS);
		if (lsofOutput === null && procListeners === null) return { ok: false, reason: "no-listener-source" };
		const listeners = mergeByPort([...(lsofOutput === null ? [] : parseLsofListeners(lsofOutput)), ...(procListeners ?? [])]);
		return { ok: true, listeners: await withProcessDirectories(spawn, listeners) };
	};

	return {
		/** @param {{ ownPorts?: number[], ownPids?: number[], fresh?: boolean }} [options] */
		async discover({ ownPorts = [], ownPids = [], fresh = false } = {}) {
			const now = Date.now();
			if (!fresh && cache && now - cache.at < CACHE_TTL_MS) return cache.value;
			let result;
			try {
				result = await scan();
			} catch (error) {
				log(`scan failed: ${error?.message ?? error}`);
				return { ok: false, reason: "scan-failed" };
			}
			if (!result.ok) {
				log(`scan unavailable: ${result.reason}`);
				return result;
			}
			const servers = selectDevServerCandidates(result.listeners, {
				ownPorts,
				ownPids: [process.pid, ...ownPids],
			}).map(entry => ({
				...entry,
				url: `http://localhost:${entry.port}/`,
				// Decided HERE because only main knows the process name on
				// Windows; the renderer uses it to keep a machine-wide port
				// list out of the way of the project's own servers.
				likelyDev: looksLikeDevProcess(entry.command),
			}));
			const value = { ok: true, servers };
			cache = { at: now, value };
			return value;
		},
	};
}

module.exports = {
	IGNORED_PORTS,
	SCAN_TIMEOUT_MS,
	createDevServerScanner,
	isLocallyReachableHost,
	looksLikeDevProcess,
	parseLsofCwds,
	parseLsofListeners,
	parseNetstatListeners,
	parseProcNetTcpListeners,
	parseTasklistNames,
	selectDevServerCandidates,
	splitHostPort,
};