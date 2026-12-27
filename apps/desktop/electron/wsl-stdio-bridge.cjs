/**
 * Loopback TCP <-> wsl.exe stdio bridge (Orca `wsl-orcad-stdio-bridge` parity).
 *
 * Avoids relying on WSL2 `localhostForwarding` (which can be disabled in
 * `.wslconfig` or suffer startup refusal windows across network modes). Each
 * accepted loopback socket on `127.0.0.1:<localPort>` owns one `wsl.exe` child
 * piping raw bytes to `127.0.0.1:<remotePort>` inside the distribution.
 *
 * Pure Node — no electron import — so unit tests verify bidirectional relay,
 * half-close, channel cap, and clean teardown with a fake `wsl.exe`.
 */
"use strict";

const net = require("node:net");
const { spawn: defaultSpawn } = require("node:child_process");

const DEFAULT_MAX_CHANNELS = 32;

/** Inline POSIX relay script (prefers bun/node, falls back to python3/socat). */
const WSL_STDIO_RELAY_SCRIPT = [
	'port="$1"',
	'js=\'const n=require("node:net"),p=Number(process.argv[1]);const s=n.connect({host:"127.0.0.1",port:p});let done=false;const end=c=>{if(done)return;done=true;try{s.destroy()}catch{};process.exit(c)};s.on("connect",()=>{process.stdin.pipe(s);s.pipe(process.stdout)});s.on("end",()=>end(0));s.on("error",()=>end(1));process.stdin.on("end",()=>{try{s.end()}catch{}});process.stdin.on("error",()=>end(1));process.stdout.on("error",()=>end(0));\'',
	'if command -v bun >/dev/null 2>&1; then exec bun -e "$js" "$port"; fi',
	'if [ -x "$HOME/.bun/bin/bun" ]; then exec "$HOME/.bun/bin/bun" -e "$js" "$port"; fi',
	'if command -v node >/dev/null 2>&1; then exec node -e "$js" "$port"; fi',
	'if command -v python3 >/dev/null 2>&1; then exec python3 -c \'import os,select,socket,sys;p=int(sys.argv[1]);s=socket.create_connection(("127.0.0.1",p),10);fds=[0,s.fileno()];\nwhile fds:\n r,_,_=select.select(fds,[],[])\n if 0 in r:\n  d=os.read(0,65536)\n  if not d:\n   fds.remove(0)\n   try:s.shutdown(socket.SHUT_WR)\n   except OSError:pass\n  else:s.sendall(d)\n if s.fileno() in r:\n  d=s.recv(65536)\n  if not d:break\n  os.write(1,d)\ns.close()\' "$port"; fi',
	'if command -v socat >/dev/null 2>&1; then exec socat STDIO "TCP:127.0.0.1:$port"; fi',
	'echo "no stdio relay runtime (bun/node/python3/socat) found inside WSL" >&2',
	"exit 127",
].join("\n");

/** Inline POSIX wait loop checking `127.0.0.1:<port>` inside WSL (1 spawn). */
const WSL_WAIT_PORT_SCRIPT = [
	'port="$1"; timeout_ms="$2"',
	'js=\'const n=require("node:net"),p=Number(process.argv[1]),dl=Date.now()+Number(process.argv[2]);(function t(){const s=n.connect({host:"127.0.0.1",port:p});s.setTimeout(500);s.once("connect",()=>{s.destroy();process.exit(0)});const retry=()=>{s.destroy();if(Date.now()>=dl)process.exit(1);setTimeout(t,120)};s.once("error",retry);s.once("timeout",retry)})()\'',
	'if command -v bun >/dev/null 2>&1; then exec bun -e "$js" "$port" "$timeout_ms"; fi',
	'if [ -x "$HOME/.bun/bin/bun" ]; then exec "$HOME/.bun/bin/bun" -e "$js" "$port" "$timeout_ms"; fi',
	'if command -v node >/dev/null 2>&1; then exec node -e "$js" "$port" "$timeout_ms"; fi',
	'if command -v python3 >/dev/null 2>&1; then exec python3 -c \'import socket,sys,time;p=int(sys.argv[1]);dl=time.time()+int(sys.argv[2])/1000.0\nwhile True:\n try:\n  s=socket.create_connection(("127.0.0.1",p),0.5);s.close();sys.exit(0)\n except OSError:\n  if time.time()>=dl:sys.exit(1)\n  time.sleep(0.12)\' "$port" "$timeout_ms"; fi',
	"exit 127",
].join("\n");

function buildWslRelayArgs(distro, remotePort) {
	// `--exec` bypasses the distro user's login shell so `$1` and quotes reach `sh -c` intact.
	return ["-d", distro, "--exec", "sh", "-c", WSL_STDIO_RELAY_SCRIPT, "--", String(remotePort)];
}

function buildWslWaitPortArgs(distro, remotePort, timeoutMs) {
	return ["-d", distro, "--exec", "sh", "-c", WSL_WAIT_PORT_SCRIPT, "--", String(remotePort), String(timeoutMs)];
}

/**
 * Start a loopback-only TCP listener whose accepted sockets tunnel through
 * `wsl.exe` stdio to `127.0.0.1:<remotePort>` inside `distro`.
 */
async function createWslStdioBridge(options = {}) {
	const distro = typeof options.distro === "string" ? options.distro.trim() : "";
	const localPort = Number(options.localPort ?? 0);
	const remotePort = Number(options.remotePort);
	const wslCommand = options.wslCommand ?? "wsl.exe";
	const spawnImpl = options.spawnImpl ?? defaultSpawn;
	const maxChannels = Number.isInteger(options.maxChannels) && options.maxChannels > 0
		? options.maxChannels
		: DEFAULT_MAX_CHANNELS;

	if (!distro || distro.startsWith("-")) throw new Error("invalid WSL distro");
	if (!Number.isInteger(remotePort) || remotePort <= 0 || remotePort > 65535) {
		throw new Error("invalid WSL remote port");
	}
	if (!Number.isInteger(localPort) || localPort < 0 || localPort > 65535) {
		throw new Error("invalid local bridge port");
	}

	let closed = false;
	const sockets = new Set();
	const children = new Set();

	const server = net.createServer(socket => {
		if (closed || children.size >= maxChannels) {
			socket.destroy();
			return;
		}
		sockets.add(socket);
		let child;
		try {
			const args = options.relayArgs
				? options.relayArgs(distro, remotePort)
				: buildWslRelayArgs(distro, remotePort);
			child = spawnImpl(wslCommand, args, {
				stdio: ["pipe", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch {
			sockets.delete(socket);
			socket.destroy();
			return;
		}
		children.add(child);
		let cleaned = false;
		const cleanup = () => {
			if (cleaned) return;
			cleaned = true;
			sockets.delete(socket);
			children.delete(child);
			try {
				socket.destroy();
			} catch {}
			try {
				if (child.exitCode === null && child.signalCode === null) child.kill();
			} catch {}
		};
		child.stderr?.on?.("data", () => {
			// Drain stderr so the child cannot stall on a full pipe.
		});
		if (child.stdin && child.stdout) {
			socket.pipe(child.stdin);
			child.stdout.pipe(socket);
			child.stdin.on("error", cleanup);
			child.stdout.on("error", cleanup);
		}
		socket.on("error", cleanup);
		socket.on("close", cleanup);
		child.once("error", cleanup);
		child.once("exit", cleanup);
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(localPort, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});

	const addr = server.address();
	const boundPort = addr && typeof addr === "object" ? addr.port : localPort;

	const close = () =>
		new Promise(resolve => {
			if (closed) {
				resolve();
				return;
			}
			closed = true;
			for (const socket of [...sockets]) {
				try {
					socket.destroy();
				} catch {}
			}
			sockets.clear();
			for (const child of [...children]) {
				try {
					if (child.exitCode === null && child.signalCode === null) child.kill();
				} catch {}
			}
			children.clear();
			server.close(() => resolve());
		});

	return {
		port: boundPort,
		remotePort,
		distro,
		close,
		activeChannels: () => children.size,
	};
}

module.exports = {
	WSL_STDIO_RELAY_SCRIPT,
	WSL_WAIT_PORT_SCRIPT,
	buildWslRelayArgs,
	buildWslWaitPortArgs,
	createWslStdioBridge,
};
