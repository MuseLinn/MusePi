/**
 * Managed target lifecycle — the renderer's half.
 *
 * `targets.ts` used to say outright that nothing here starts a tunnel. That is
 * no longer true: a forwarded target now asks the main process to run the
 * process its endpoint needs, and reads back the supervisor's status. The
 * split matters:
 *
 *  - the **process** lives in the main process (`electron/remote-targets.cjs`),
 *    which alone knows which handles this run owns;
 *  - the **decision** (does this row need a process at all? is a status a
 *    failure the row should show?) lives here, pure, so it is testable without
 *    Electron;
 *  - the **bridge** is one injectable object, so a test drives the same code
 *    paths the packaged shell does.
 *
 * The rows keep their copyable command. Managed lifecycle is an offer beside
 * it, not a replacement: a user with their own ssh config and their own tunnel
 * reads the command and runs it, and this module must never claim a tunnel it
 * did not start.
 */

import { mergeHostCatalog, parseSshConfig } from "./ssh-config";
import {
	type ConnectionTarget,
	daemonPortOf,
	DEFAULT_DAEMON_PORT,
	type ReverseForward,
	withReplacedPort,
} from "./targets";

/** What the main process reports about one target it manages. */
export interface ManagedTargetStatus {
	targetId: string;
	kind: "ssh" | "wsl" | "docker";
	status: "connecting" | "running" | "failed" | "stopped";
	pid: number | null;
	startedAt: number | null;
	listeningPort: number | null;
	/** ssh/docker/wsl's own words when the process failed. */
	error: string | null;
	/** Tail of the process's stderr, kept apart from the error summary. */
	stderr: string;
	command: string | null;
}

/** One catalog host, merged from MusePi's ssh.json and `~/.ssh/config`. */
export interface CatalogHost {
	name: string;
	host: string;
	username?: string;
	port?: number;
	keyPath?: string;
	proxyJump?: string;
	source: "musepi" | "ssh-config";
}

/** Result shape every lifecycle call returns (never throws for a known cause). */
type LifecycleResult =
	| { ok: true; status: ManagedTargetStatus }
	| { ok: false; reason: string; error?: string; status?: ManagedTargetStatus };

/**
 * The ssh hop that reaches a docker CLI on another machine.
 *
 * Deliberately the same four fields the tunnel takes, because it is the same
 * hop: a host that works for a shell must work for its containers, and a user
 * configuring one should not have to answer the same questions twice.
 */
export interface DockerTransport {
	destination: string;
	sshPort?: number;
	keyPath?: string;
	proxyJump?: string;
}

/**
 * The transport for a target, or `undefined` when docker runs here.
 *
 * A container target is remote exactly when it carries a host, which is the
 * same test `targetAxes` uses — one fact, read one way.
 */
export function dockerTransportOf(target: ConnectionTarget): DockerTransport | undefined {
	if (target.kind !== "docker" || !target.sshHost) return undefined;
	return {
		destination: target.sshHost,
		sshPort: target.sshPort,
		keyPath: target.keyPath,
		proxyJump: target.proxyJump,
	};
}

/**
 * The preload bridge. Absent outside Electron (and in a test that did not
 * inject one), which is what {@link hasManagedLifecycle} answers.
 */
export interface ShellBridge {
	platform?: string;
	listWslDistributions?(): Promise<string | null>;
	sshConfig?(): Promise<{
		ok: boolean;
		documents: Array<{ path: string; text: string }>;
		musepi?: Array<{
			name: string;
			host: string;
			username?: string;
			port?: number;
			keyPath?: string;
			proxyJump?: string;
		}>;
		error?: string;
	}>;
	startSshTunnel?(input: {
		id: string;
		localPort: number;
		remotePort: number;
		destination: string;
		sshPort?: number;
		proxyJump?: string;
		keyPath?: string;
		reverseForwards?: ReverseForward[];
	}): Promise<LifecycleResult>;
	startRemoteMusepiDaemon?(input: {
		destination: string;
		remotePort: number;
		musepiPath?: string;
		sshPort?: number;
		proxyJump?: string;
		keyPath?: string;
	}): Promise<{ ok: true; pid: number | null; logPath: string } | { ok: false; reason: string; error?: string }>;
	/** Explicit user-triggered remote install over SSH (tarball stream if bundled for Linux arch, else npm). */
	installRemoteMusepi?(input: {
		destination: string;
		platform?: string | null;
		arch?: string | null;
		version?: string;
		sshPort?: number;
		proxyJump?: string;
		keyPath?: string;
	}): Promise<
		| { ok: true; mode: "tarball"; path: string; version: string; arch: string; slot: string; cached: boolean }
		| { ok: true; mode: "npm"; command: string; output: string }
		| { ok: false; reason: string; error?: string }
	>;
	startWslDaemon?(input: {
		id: string;
		distro: string;
		port: number;
		remotePort?: number;
		musepiPath?: string;
		stdioBridge?: boolean;
	}): Promise<LifecycleResult>;
	probeWslMusepi?(input: {
		distro: string;
	}): Promise<
		| { ok: true; installed: true; path: string; version?: string }
		| { ok: true; installed: false; installCommand?: string }
		| { ok: false; reason: string; error?: string }
	>;
	/** Read a WSL distro's Windows Lxss registration GUID to catch replaced or renamed distros. */
	readWslDistroGuid?(input: {
		distro: string;
		expectedGuid?: string;
	}): Promise<
		| { ok: true; guid: string; version: 1 | 2 | null; distro?: string; renamedFrom?: string }
		| { ok: false; reason: string; error?: string }
	>;
	/** Read the WSL daemon's per-boot loopback `ws.token` in memory (never persisted). */
	readWslDaemonToken?(input: {
		distro: string;
	}): Promise<{ ok: true; token: string } | { ok: false; reason: string; error?: string }>;
	/** Explicit user-triggered install into `$HOME/.musepi/bin` inside WSL. */
	installWslMusepi?(input: {
		distro: string;
		version?: string;
	}): Promise<{ ok: true; command: string; output: string } | { ok: false; reason: string; error?: string }>;
	/** Inspect whether a bundled offline Linux daemon tarball matches the target WSL distro. */
	getWslArtifactStatus?(input: {
		distro?: string;
	}): Promise<
		| { available: true; arch: string; version: string; filename: string; size: number; sha256: string }
		| { available: false; reason: string; arch?: string }
	>;
	/** Stream the bundled offline Linux daemon archive into WSL with SHA-256 verification. */
	deployWslArtifact?(input: {
		distro: string;
	}): Promise<
		| { ok: true; path: string; version: string; arch: string; slot: string; cached: boolean; sha256: string }
		| { ok: false; reason: string; error?: string }
	>;
	/** Allocate a free loopback port, avoiding the shell's local daemon port(s). */
	findFreeLoopbackPort?(avoid?: readonly number[]): Promise<number | null>;
	stopTarget?(targetId: string): Promise<{ ok: boolean; stopped: boolean; reason?: string }>;
	listTargets?(): Promise<ManagedTargetStatus[]>;
	detectDocker?(input?: { transport?: DockerTransport }): Promise<{
		available: boolean;
		version?: string;
		reason?: string;
		error?: string;
	}>;
	/** What a *remote* host can run, asked through ssh. Local detection cannot
	 *  answer this, which is why remote container / remote WSL used to be
	 *  refused outright; absence of this method means the bridge predates it. */
	probeRemoteCapabilities?(input: {
		destination: string;
		sshPort?: number;
		keyPath?: string;
		proxyJump?: string;
		daemonPort?: number;
	}): Promise<
		| {
				ok: true;
				docker: { available: boolean; version?: string; reason?: string } | null;
				wsl: { available: boolean; distros: string[] } | null;
				platform?: string | null;
				arch?: string | null;
				musepi?: { installed: true; path: string; version?: string } | { installed: false } | null;
				daemonListening?: boolean | null;
		  }
		| { ok: false; reason: string; error?: string; rawError?: string }
	>;
	/**
	 * Where docker runs, when it is not this machine.
	 *
	 * Absent means local: a user with only a local daemon never produces a hop.
	 * Present, it is the same destination/key/jump tuple the ssh tunnel uses, so
	 * a host configured once works for its shells and its containers alike.
	 */
	transport?: DockerTransport;
	dockerContainers?(input: { daemonPort: number; transport?: DockerTransport }): Promise<{
		ok: boolean;
		containers?: Array<{ name: string; image: string; status?: string; hostPort: number; containerPort: number }>;
		/** Every container the host reported (name/image/status), not only the
		 *  ones publishing `daemonPort` — discovery picks from all of them. */
		all?: Array<{ name: string; image: string; status?: string }>;
		reason?: string;
		error?: string;
	}>;
	dockerRun?(input: {
		name: string;
		port: number;
		image?: string;
		transport?: DockerTransport;
	}): Promise<LifecycleResult>;
	dockerExec?(input: {
		id: string;
		container: string;
		/** Host side: what the container publishes and the endpoint dials. */
		port: number;
		/** Container side: the port the daemon must bind inside. */
		containerPort?: number;
		transport?: DockerTransport;
		reverseForwards?: ReverseForward[];
	}): Promise<LifecycleResult>;
	onTargetStatus?(cb: (status: ManagedTargetStatus) => void): () => void;
}

/** Read the injected bridge (or the real preload one) from `window`. */
export function shellBridge(): ShellBridge | null {
	const bridge = (globalThis as { musepiShell?: ShellBridge }).musepiShell;
	return bridge ?? null;
}

/** Can this shell spawn and supervise processes at all? */
export function hasManagedLifecycle(bridge: ShellBridge | null = shellBridge()): boolean {
	return Boolean(bridge?.startSshTunnel);
}

/**
 * Why a managed start is not possible for this row, or `null` when it is.
 *
 * A row that cannot be managed still works — the user runs the command. This
 * only decides whether to offer the button, so the answer has to be honest
 * rather than optimistic: offering 启动 on a row whose command needs a
 * parameter it lacks would fail on the first click.
 */
export function managedStartBlocker(target: ConnectionTarget, platform: string | undefined): string | null {
	if (target.kind === "local" || target.kind === "manual") return "not-managed-kind";
	if (target.kind === "wsl" && platform !== "win32") return "not-this-platform";
	if (target.kind === "ssh" && !target.sshHost) return "missing-host";
	if (target.kind === "docker" && !target.container) return "missing-container";
	if (target.kind === "wsl" && !target.distro) return "missing-distro";
	return null;
}

/** Rewrite a forwarded target onto the local port the tunnel actually bound. */
export function targetWithListeningPort(
	target: ConnectionTarget,
	status: ManagedTargetStatus | undefined,
): ConnectionTarget {
	const port = status?.listeningPort;
	if (typeof port === "number" && port > 0 && port !== daemonPortOf(target.url)) {
		return { ...target, url: withReplacedPort(target.url, port) };
	}
	return target;
}

/**
 * Start an SSH tunnel or Docker forward when Connect is pressed, then wait
 * until the local port is live. A missing bridge leaves the stored URL alone
 * so a browser or a user-run tunnel can still dial it.
 */
export async function ensureManagedForwardedTarget(options: {
	target: ConnectionTarget;
	defaultPort?: number;
	bridge?: ShellBridge | null;
	getStatus: () => ManagedTargetStatus | undefined;
	timeoutMs?: number;
	pollMs?: number;
	cannotReachMessage: string;
}): Promise<{ ok: true; effectiveTarget: ConnectionTarget } | { ok: false; message: string }> {
	const { target } = options;
	const current = options.getStatus();
	if (current?.status === "running") {
		return { ok: true, effectiveTarget: targetWithListeningPort(target, current) };
	}
	const bridge = options.bridge === undefined ? shellBridge() : options.bridge;
	if (!bridge || managedStartBlocker(target, bridge.platform) !== null) {
		return { ok: true, effectiveTarget: target };
	}
	const defaultPort = options.defaultPort ?? DEFAULT_DAEMON_PORT;
	const localPort = daemonPortOf(target.url, defaultPort);
	if (target.kind === "ssh") {
		void bridge.startSshTunnel?.({
			id: target.id,
			localPort,
			remotePort: remoteDaemonPort(target, defaultPort),
			destination: target.sshHost ?? "",
			sshPort: target.sshPort,
			proxyJump: target.proxyJump,
			keyPath: target.keyPath,
		});
	} else if (target.kind === "docker") {
		void bridge.dockerExec?.({
			id: target.id,
			container: target.container ?? "",
			port: localPort,
			containerPort: remoteDaemonPort(target, defaultPort),
			transport: dockerTransportOf(target),
		});
	}
	const timeoutMs = options.timeoutMs ?? 20_000;
	const pollMs = options.pollMs ?? 200;
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const status = options.getStatus();
		if (status?.status === "running") {
			return { ok: true, effectiveTarget: targetWithListeningPort(target, status) };
		}
		if (status?.status === "failed") {
			return {
				ok: false,
				message: status.error || status.stderr || options.cannotReachMessage,
			};
		}
		await new Promise(resolve => setTimeout(resolve, pollMs));
	}
	return { ok: false, message: options.cannotReachMessage };
}
/**
 * The daemon port on the far side of a forward.
 *
 * The local endpoint and the remote daemon are two different ports whenever
 * the user typed a custom local endpoint, so this must not be the local one.
 */
export function remoteDaemonPort(target: ConnectionTarget, fallback: number): number {
	return target.remotePort ?? fallback;
}

/** What the row's status should read, given the supervisor's last word. */
export type ManagedRowState = "idle" | "starting" | "running" | "failed";

/**
 * Fold a supervisor status into the row's state.
 *
 * `stopped` is `idle`, not `failed`: a user who pressed 停止 got what they
 * asked for, and showing an error for it would make an intentional action look
 * like a fault — the same distinction the connection state model makes between
 * a deliberate disconnect and an unreachable daemon.
 */
export function managedRowState(status: ManagedTargetStatus | undefined): ManagedRowState {
	if (!status) return "idle";
	switch (status.status) {
		case "connecting":
			return "starting";
		case "running":
			return "running";
		case "failed":
			return "failed";
		default:
			return "idle";
	}
}

/**
 * The failure text a row shows for a managed target.
 *
 * ssh's own stderr is the answer when it exists: "Permission denied
 * (publickey)" and "bind: Address already in use" are actionable in a way that
 * "tunnel failed" never is. The summary stands in only when stderr was silent.
 */
export function managedFailureText(status: ManagedTargetStatus | undefined): string | null {
	if (status?.status !== "failed") return null;
	const stderr = status.stderr.trim();
	if (stderr) return stderr;
	const error = (status.error ?? "").trim();
	return error || null;
}

/** Whether a failed SSH status is blocked on user action or transient (auto-retryable). */
export type SshFailureKind = "transient" | "blocked";

const BLOCKED_SSH_FAILURE_PATTERN =
	/Permission denied|Host key verification failed|Address already in use|Could not resolve hostname|not installed or not on PATH|No such file or directory|remote port forwarding failed|windows-shell/i;

export function classifySshFailureKind(status: ManagedTargetStatus | undefined): SshFailureKind | null {
	if (status?.status !== "failed") return null;
	const detail = managedFailureText(status) ?? "";
	return BLOCKED_SSH_FAILURE_PATTERN.test(detail) ? "blocked" : "transient";
}

/** Merge a pushed status into a status map without dropping other rows. */
export function applyTargetStatus(
	statuses: Record<string, ManagedTargetStatus>,
	status: ManagedTargetStatus,
): Record<string, ManagedTargetStatus> {
	return { ...statuses, [status.targetId]: status };
}

/**
 * Drop statuses whose target no longer exists.
 *
 * A removed row would otherwise leave a live process behind with nothing on
 * screen naming it, so removal has to stop it first; this only cleans the map
 * once that happened.
 */
export function pruneTargetStatuses(
	statuses: Record<string, ManagedTargetStatus>,
	targets: readonly ConnectionTarget[],
): Record<string, ManagedTargetStatus> {
	const live = new Set(targets.map(target => target.id));
	const next: Record<string, ManagedTargetStatus> = {};
	for (const [id, status] of Object.entries(statuses)) {
		if (live.has(id)) next[id] = status;
	}
	return next;
}

/** The `ssh` argv the tunnel builder would produce, for the row's preview. */
export function tunnelPreview(input: {
	localPort: number;
	remotePort: number;
	destination: string;
	sshPort?: number;
	proxyJump?: string;
	keyPath?: string;
	reverseForwards?: ReverseForward[];
}): string {
	const parts = ["ssh", "-N", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes"];
	if (input.sshPort && input.sshPort !== 22) parts.push("-p", String(input.sshPort));
	if (input.keyPath) parts.push("-i", input.keyPath);
	if (input.proxyJump) parts.push("-J", input.proxyJump);
	for (const fwd of input.reverseForwards ?? []) {
		parts.push("-R", `127.0.0.1:${fwd.remotePort}:127.0.0.1:${fwd.localPort}`);
	}
	parts.push("-L", `${input.localPort}:127.0.0.1:${input.remotePort}`, input.destination);
	return parts.join(" ");
}

/** Explicit copyable command for installing MusePi into an isolated remote prefix. */
export function remoteInstallCommand(options?: { installDir?: string; version?: string }): string {
	const installDir = options?.installDir?.trim() || "$HOME/.musepi/bin";
	const version = options?.version?.trim();
	const pkg = version ? `@musepi/coding-agent@${version}` : "@musepi/coding-agent";
	const quoted = `'${pkg.replace(/'/g, "'\\''")}'`;
	return `mkdir -p "${installDir}" && npm install --prefix "${installDir}" --no-save ${quoted}`;
}

/**
 * The one host catalog both surfaces read.
 *
 * Two sources feed it — MusePi's `ssh.json` and the user's `~/.ssh/config` —
 * and {@link mergeHostCatalog} states the precedence (MusePi wins a name
 * collision). A missing or malformed `~/.ssh/config` contributes nothing
 * instead of failing, so a user with no ssh setup still gets their MusePi
 * hosts, and a user with only an ssh config still gets theirs.
 *
 * Reading goes through the shell bridge because the renderer cannot touch the
 * filesystem; without the bridge (a browser build, or a test) the catalog is
 * empty and every caller keeps its manual form.
 */
export async function loadHostCatalog(bridge: ShellBridge | null = shellBridge()): Promise<CatalogHost[]> {
	if (!bridge?.sshConfig) return [];
	let payload: Awaited<ReturnType<NonNullable<ShellBridge["sshConfig"]>>>;
	try {
		payload = await bridge.sshConfig();
	} catch {
		// A bridge that threw is the same as no bridge: no catalog, manual form.
		return [];
	}
	const documents = Array.isArray(payload?.documents) ? payload.documents : [];
	const fromSshConfig = parseSshConfig(documents);
	const fromMusepi = (Array.isArray(payload?.musepi) ? payload.musepi : []).map(row => ({
		name: row.name,
		host: row.host,
		...(row.username ? { username: row.username } : {}),
		...(row.port ? { port: row.port } : {}),
		...(row.keyPath ? { keyPath: row.keyPath } : {}),
		...(row.proxyJump ? { proxyJump: row.proxyJump } : {}),
	}));
	return mergeHostCatalog(fromMusepi, fromSshConfig);
}

/**
 * A target row for a catalog host, ready for the manager's list.
 *
 * The endpoint is loopback with the daemon default because that is what the
 * tunnel publishes; the host facts ride along so the managed start can build
 * the same forward, and `sshHost` stays the raw destination so a row written
 * before the catalog existed still matches its entry.
 */
export function targetFromCatalogHost(
	entry: CatalogHost,
	port: number,
): Omit<ConnectionTarget, "url"> & { url: string } {
	return {
		id: `ssh-${entry.name}`,
		label: entry.name,
		url: `ws://127.0.0.1:${port}`,
		kind: "ssh",
		sshHost: entry.username ? `${entry.username}@${entry.host}` : entry.host,
		remotePort: port,
		...(entry.port ? { sshPort: entry.port } : {}),
		...(entry.proxyJump ? { proxyJump: entry.proxyJump } : {}),
		...(entry.keyPath ? { keyPath: entry.keyPath } : {}),
	};
}
