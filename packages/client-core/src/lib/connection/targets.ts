/**
 * Connection targets — the rows the connection manager shows and the shell
 * boots from.
 *
 * A target is a daemon endpoint plus how that endpoint is produced. The
 * endpoint itself is always a plain WebSocket URL, because that is the only
 * thing {@link RpcClient} can open; the target kind only explains where the
 * URL comes from and which command gets a daemon listening there.
 *
 * Ownership boundary (deliberate): this module stores the endpoint and
 * connects to it. Starting the process behind a forwarded endpoint (ssh
 * tunnel, WSL daemon, container) is the managed lifecycle's job
 * (`remote-lifecycle.ts` decides, `electron/remote-targets.cjs` owns the
 * processes) — and it must never claim a tunnel it did not start: a row
 * whose endpoint already answers on its own stays a copyable command.
 */

/** How a target's endpoint is produced. */
export type ConnectionTargetKind = "local" | "wsl" | "ssh" | "docker" | "manual";

/** Kinds that need an external process before the endpoint can answer. */
export function isForwardedKind(kind: ConnectionTargetKind): boolean {
	return kind === "wsl" || kind === "ssh" || kind === "docker";
}

/** Default daemon port, matching the shell's `DEFAULT_PORT` fallback. */
export const DEFAULT_DAEMON_PORT = 8300;

/** Reserved id of the always-present local row. */
export const LOCAL_TARGET_ID = "local";

/**
 * One stored target. Field-for-field the persisted `RemoteHost` shape plus the
 * kind and its parameters, so `remote-hosts.ts` stays the single owner of the
 * storage slot (no second store, no migration step).
 *
 * The two axes are deliberately separate, because the same host catalog now
 * feeds both:
 *
 *  - an **instance** target (this type) says *where the daemon runs* — this
 *    machine, an ssh host, a container, a WSL distribution;
 *  - a **workspace** (`ConnectDialog`'s `mountPath`, persisted per session)
 *    says *where the files live* — a local path, or a remote path reached
 *    through an sshfs mount.
 *
 * The common case is the same location on both axes, and nothing here should
 * be read as merging them: a target carries the host facts (`sshHost`,
 * `sshPort`, `proxyJump`, `keyPath`), while the mounted-remote workspace keeps
 * its own path and stays a different row type.
 */
/** Loopback-only SSH reverse forward (`-R 127.0.0.1:<remotePort>:127.0.0.1:<localPort>`). */
export interface ReverseForward {
	remotePort: number;
	localPort: number;
}

export interface ConnectionTarget {
	id: string;
	label: string;
	/** WebSocket endpoint the shell connects to (no token; see buildWsUrl). */
	url: string;
	/**
	 * Alternate endpoints for the SAME daemon, in priority order (LAN address
	 * at home, tunnel URL away, forwarded loopback port from an ssh target).
	 * The connection walks them until one handshake completes and remembers
	 * the winner first — one row, several routes, no manual switching.
	 */
	candidates?: string[];
	token?: string;
	kind: ConnectionTargetKind;
	/** `wsl` — distribution name as `wsl.exe -l -q` reports it. */
	distro?: string;
	/** `ssh` — `user@host` or `host`. */
	sshHost?: string;
	/** `ssh` — daemon port on the remote side (defaults to the daemon port). */
	remotePort?: number;
	/** `ssh` — port ssh(1) itself dials, when it is not 22. */
	sshPort?: number;
	/** `ssh` — `ProxyJump` chain (`bastion` or `a,b`), passed to ssh as `-J`. */
	proxyJump?: string;
	/** `ssh` — identity file passed to ssh as `-i`. */
	keyPath?: string;
	/** `ssh` — optional loopback-only reverse forwards (e.g. local auth-gateway or proxy). */
	reverseForwards?: ReverseForward[];
	/** Last confirmed daemon environment UUID (`system.meta.environmentId`). */
	expectedEnvironmentId?: string;
	/** Last confirmed WSL Lxss registration GUID (lowercase, unbraced; Orca parity). */
	expectedWslDistroGuid?: string;
	/** `docker` — container name. */
	container?: string;
}

/** Local daemon URL for the default port. */
export function localTargetUrl(port: number = DEFAULT_DAEMON_PORT): string {
	return `ws://127.0.0.1:${port}`;
}

/** The row every install has, even before the user adds anything. */
export function localTarget(port: number = DEFAULT_DAEMON_PORT): ConnectionTarget {
	return {
		id: LOCAL_TARGET_ID,
		label: "local",
		url: localTargetUrl(port),
		kind: "local",
	};
}

/** Is this endpoint a loopback URL (the only kind the shell may spawn for)? */
export function isLoopbackUrl(url: string): boolean {
	try {
		const host = new URL(url).hostname;
		return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
	} catch {
		return false;
	}
}

/**
 * The endpoint without its `?token=`. A stored row keeps its secret out of its
 * own `url` (the token rides the URL only at connect time), so comparing raw
 * strings would leave a token-bearing connection unmatched to its row.
 */
export function stripToken(url: string): string {
	const index = url.indexOf("?");
	if (index === -1) return url;
	const params = new URLSearchParams(url.slice(index));
	params.delete("token");
	const rest = params.toString();
	return rest ? `${url.slice(0, index)}?${rest}` : url.slice(0, index);
}

/** Redact any `?token=...` or `&token=...` secret embedded in arbitrary error text. */
export function scrubTokenFromText(text: string): string {
	return text.replace(/([?&]token=)[^&#\s"'<>]+/gi, "$1***");
}

/**
 * The command a user copies to get a daemon listening on a forwarded endpoint.
 * Empty for `local` (the shell owns that process) and `manual` (the user
 * already has an endpoint).
 */
export function targetCommand(target: ConnectionTarget): string | null {
	switch (target.kind) {
		case "wsl": {
			if (!target.distro) return null;
			const port = portOf(target.url) ?? DEFAULT_DAEMON_PORT;
			return `wsl.exe -d ${shellWord(target.distro)} -- musepi serve --port ${port}`;
		}
		case "ssh": {
			if (!target.sshHost) return null;
			// The local listener and the remote daemon port differ whenever the
			// user typed a custom local endpoint; the forward maps one to the other.
			const local = portOf(target.url) ?? DEFAULT_DAEMON_PORT;
			const remote = target.remotePort ?? DEFAULT_DAEMON_PORT;
			// Deliberately not the managed tunnel's argv: this command is for a
			// person's own shell, so it keeps ssh's interactive defaults (a
			// password prompt must work) and adds only the facts the row knows.
			// The managed start uses the same destination and forward, plus
			// `BatchMode=yes` because a background child has no terminal.
			const parts = ["ssh", "-N"];
			if (target.sshPort && target.sshPort !== 22) parts.push("-p", String(target.sshPort));
			if (target.keyPath) parts.push("-i", shellWord(target.keyPath));
			if (target.proxyJump) parts.push("-J", shellWord(target.proxyJump));
			for (const fwd of target.reverseForwards ?? []) {
				parts.push("-R", `127.0.0.1:${fwd.remotePort}:127.0.0.1:${fwd.localPort}`);
			}
			parts.push("-L", `${local}:127.0.0.1:${remote}`, shellWord(target.sshHost));
			return parts.join(" ");
		}
		case "docker": {
			if (!target.container) return null;
			const port = portOf(target.url) ?? DEFAULT_DAEMON_PORT;
			// A remote container is reached the same way the managed start does it:
			// one ssh hop that both forwards the published port and execs the
			// daemon. Showing only the `docker exec` half here would hand the user a
			// command that cannot reach anything from this machine.
			if (target.sshHost) {
				const parts = ["ssh", "-N"];
				if (target.sshPort && target.sshPort !== 22) parts.push("-p", String(target.sshPort));
				if (target.keyPath) parts.push("-i", shellWord(target.keyPath));
				if (target.proxyJump) parts.push("-J", shellWord(target.proxyJump));
				parts.push("-L", `${port}:127.0.0.1:${port}`, shellWord(target.sshHost));
				return parts.join(" ");
			}
			return `docker exec ${shellWord(target.container)} musepi serve --port ${port}`;
		}
		default:
			return null;
	}
}

/** Secondary line under the command: the container publish requirement. */
export function targetPublishHint(target: ConnectionTarget): string | null {
	if (target.kind !== "docker") return null;
	const port = portOf(target.url) ?? DEFAULT_DAEMON_PORT;
	// `-p 127.0.0.1:` binds the far loopback, which is right on either machine:
	// locally it is this machine, and remotely it is the host the ssh forward
	// reaches. Publishing on 0.0.0.0 would expose the daemon to a network for no
	// reason.
	return `docker run -d -p 127.0.0.1:${port}:${port} --name ${shellWord(target.container ?? "<name>")} musepi`;
}

/**
 * The daemon port a stored endpoint names, or `fallback` when it names none.
 *
 * Boot resolves its first port from a persisted URL, which a user or an older
 * build may have written in a shape `new URL` refuses. That is a value, not a
 * bug here, so this never throws: an unparseable endpoint falls back to the
 * default port and the attempt fails normally, instead of stranding boot before
 * it can record that anything was tried.
 */
export function daemonPortOf(url: string, fallback: number = DEFAULT_DAEMON_PORT): number {
	try {
		const parsed = new URL(url);
		// A scheme the daemon does not speak names no daemon port, even though
		// `new URL` happily parses it (`ftp://nope` resolves to port 80).
		if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return fallback;
		const port = Number.parseInt(parsed.port, 10);
		if (Number.isInteger(port) && port > 0) return port;
		// A portless loopback endpoint means "the daemon on this machine", which
		// is the serve default — not port 80. `ws://localhost` resolves to 80
		// otherwise, so the local probe would check a port nothing listens on,
		// skip the dial and never reach the spawn: a first launch whose stored
		// endpoint is portless could never start the daemon. Remote hosts keep
		// the ws/wss 80/443 default, because there the default really is HTTP(S).
		if (isLoopbackUrl(url)) return fallback;
		return parsed.protocol === "wss:" ? 443 : 80;
	} catch {
		return fallback;
	}
}

/** First unused loopback port after `localPort`, skipping every stored target's port. */
export function suggestForwardedPort(
	existingTargets: readonly Pick<ConnectionTarget, "url">[],
	localPort: number = DEFAULT_DAEMON_PORT,
): number {
	const used = new Set<number>([localPort]);
	for (const row of existingTargets) {
		if (isLoopbackUrl(row.url)) {
			const port = portOf(row.url);
			if (port !== null) used.add(port);
		}
	}
	for (let candidate = localPort + 1; candidate <= 65535; candidate++) {
		if (!used.has(candidate)) return candidate;
	}
	for (let candidate = 1024; candidate < localPort; candidate++) {
		if (!used.has(candidate)) return candidate;
	}
	return localPort + 1;
}

/** Return `url` with its port replaced, preserving protocol, host, path, and query. */
export function withReplacedPort(url: string, port: number): string {
	try {
		const parsed = new URL(url);
		parsed.port = String(port);
		return parsed.toString().replace(/\/$/, "");
	} catch {
		return localTargetUrl(port);
	}
}

/**
 * The port a row's own endpoint names. One rule with {@link daemonPortOf}: a
 * portless loopback endpoint means the daemon on this machine, so a row that
 * says `localhost` must not produce `-L 80:…` or `--port 80`. Unparseable
 * values resolve to no port at all, letting the caller apply its default.
 */
function portOf(url: string): number | null {
	// No port at all for a value that is not a ws/wss endpoint, so the caller's
	// own default applies instead of a borrowed HTTP one.
	try {
		const protocol = new URL(url).protocol;
		if (protocol !== "ws:" && protocol !== "wss:") return null;
	} catch {
		return null;
	}
	return daemonPortOf(url);
}

/** Quote a word for a shell when it is not already plain. */
function shellWord(value: string): string {
	// `~` stays unquoted so `-i ~/.ssh/id_ed25519` expands the way ssh(1) and the
	// shell expect; quoting it would hand ssh a literal `~`.
	return /^[A-Za-z0-9_@%+=:,./\\~-]+$/.test(value) ? value : `"${value.replace(/"/g, '\\"')}"`;
}

/**
 * Build a target from the manager's form draft. The URL is normalized by the
 * caller (`normalizeRemoteHostUrl`); this only attaches the kind parameters.
 */
/**
 * Host facts belong to any kind that runs something on another machine, and a
 * remote container is exactly that: the form asks for an ssh host once, and the
 * kind decides whether the daemon is that host's own or one of its containers.
 * Keeping the fields for `docker` too is what lets `targetAxes` read the
 * location back without a second discriminant to migrate.
 */
const HOST_FACTS: ReadonlySet<ConnectionTargetKind> = new Set(["ssh", "docker"]);

/** Sanitize alternate endpoints: strings only, deduped against the primary, capped. */
export function sanitizeCandidates(value: unknown, primaryUrl: string): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>([primaryUrl]);
	const out: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
		if (out.length >= 7) break;
	}
	return out;
}

export function createTarget(input: {
	id: string;
	label: string;
	url: string;
	candidates?: readonly string[];
	token?: string;
	kind: ConnectionTargetKind;
	distro?: string;
	sshHost?: string;
	remotePort?: number;
	sshPort?: number;
	proxyJump?: string;
	keyPath?: string;
	reverseForwards?: readonly ReverseForward[];
	expectedEnvironmentId?: string;
	expectedWslDistroGuid?: string;
	container?: string;
}): ConnectionTarget {
	const target: ConnectionTarget = {
		id: input.id,
		label: input.label.trim(),
		url: input.url,
		kind: input.kind,
	};
	const hostKind = HOST_FACTS.has(input.kind);
	const candidates = sanitizeCandidates(input.candidates, input.url);
	if (candidates.length > 0) target.candidates = candidates;
	if (input.token) target.token = input.token;
	if (input.kind === "wsl" && input.distro) target.distro = input.distro;
	if (hostKind && input.sshHost) target.sshHost = input.sshHost;
	if (hostKind && input.remotePort) target.remotePort = input.remotePort;
	if (hostKind && input.sshPort) target.sshPort = input.sshPort;
	if (hostKind && input.proxyJump) target.proxyJump = input.proxyJump;
	if (hostKind && input.keyPath) target.keyPath = input.keyPath;
	if (input.kind === "ssh" && input.reverseForwards && input.reverseForwards.length > 0) {
		target.reverseForwards = input.reverseForwards.map(f => ({
			remotePort: f.remotePort,
			localPort: f.localPort,
		}));
	}
	if (input.kind === "docker" && input.container) target.container = input.container;
	if (input.expectedEnvironmentId?.trim()) target.expectedEnvironmentId = input.expectedEnvironmentId.trim();
	if (input.kind === "wsl" && input.expectedWslDistroGuid?.trim()) {
		target.expectedWslDistroGuid = input.expectedWslDistroGuid.trim().toLowerCase();
	}
	return target;
}

const KINDS: readonly ConnectionTargetKind[] = ["local", "wsl", "ssh", "docker", "manual"];

/** Coerce a persisted row into a target, or null when it is unusable. */
export function asTarget(value: unknown): ConnectionTarget | null {
	if (typeof value !== "object" || value === null) return null;
	const row = value as Partial<ConnectionTarget>;
	if (typeof row.id !== "string" || typeof row.label !== "string" || typeof row.url !== "string") return null;
	if (!row.id || !row.url) return null;
	const kind = KINDS.includes(row.kind as ConnectionTargetKind) ? (row.kind as ConnectionTargetKind) : "manual";
	const target: ConnectionTarget = { id: row.id, label: row.label, url: row.url, kind };
	const candidates = sanitizeCandidates(row.candidates, row.url);
	if (candidates.length > 0) target.candidates = candidates;
	if (typeof row.token === "string" && row.token.length > 0) target.token = row.token;
	if (typeof row.distro === "string" && row.distro) target.distro = row.distro;
	if (typeof row.sshHost === "string" && row.sshHost) target.sshHost = row.sshHost;
	if (typeof row.remotePort === "number" && Number.isInteger(row.remotePort) && row.remotePort > 0) {
		target.remotePort = row.remotePort;
	}
	if (typeof row.sshPort === "number" && Number.isInteger(row.sshPort) && row.sshPort > 0) {
		target.sshPort = row.sshPort;
	}
	if (typeof row.proxyJump === "string" && row.proxyJump) target.proxyJump = row.proxyJump;
	if (typeof row.keyPath === "string" && row.keyPath) target.keyPath = row.keyPath;
	if (typeof row.container === "string" && row.container) target.container = row.container;
	if (typeof row.expectedEnvironmentId === "string" && row.expectedEnvironmentId.trim()) {
		target.expectedEnvironmentId = row.expectedEnvironmentId.trim();
	}
	if (kind === "wsl" && typeof row.expectedWslDistroGuid === "string" && row.expectedWslDistroGuid.trim()) {
		target.expectedWslDistroGuid = row.expectedWslDistroGuid.trim().toLowerCase();
	}
	return target;
}

/** Insert or replace a target by id, keeping list order stable. */
export function upsertTarget(targets: readonly ConnectionTarget[], target: ConnectionTarget): ConnectionTarget[] {
	const index = targets.findIndex(row => row.id === target.id);
	if (index === -1) return [...targets, target];
	const next = [...targets];
	next[index] = target;
	return next;
}

/** Remove a target; the local row is not removable. */
export function removeTarget(targets: readonly ConnectionTarget[], id: string): ConnectionTarget[] {
	if (id === LOCAL_TARGET_ID) return [...targets];
	return targets.filter(row => row.id !== id);
}

/** The target a boot should try: an explicitly chosen one, else local. */
export function bootTarget(targets: readonly ConnectionTarget[], chosenId: string | null): ConnectionTarget {
	const chosen = chosenId ? targets.find(row => row.id === chosenId) : undefined;
	return chosen ?? targets[0] ?? localTarget();
}

/**
 * The two axes a target is chosen on, kept separate from the stored `kind`.
 *
 * `kind` mixes transport with environment (`wsl` is both, `ssh` is a
 * transport, `docker` is an environment), so asking a user to pick a `kind`
 * asks them to think in our vocabulary. The form asks two questions instead —
 * *where does the daemon run* and *in what* — and this maps the answer back.
 *
 * `manual` is a typed endpoint: it names no machine, so its location is
 * `unknown` rather than a guess. Everything that reads these axes must handle
 * that, which is why it is a value and not an omission.
 */
export type TargetLocation = "local" | "remote" | "unknown";
export type TargetEnvironment = "system" | "container" | "wsl";

/**
 * Where a target actually runs.
 *
 * `docker` is the one kind that can sit on either side, so it cannot answer
 * from its own discriminant: a container on this machine and a container on a
 * build box are the same `kind` and different `location`. The host facts
 * decide, which is why they are an argument rather than a second kind — a
 * second kind would mean every existing `kind === "docker"` branch needed a
 * twin, and a stored row would have to be migrated to the new one.
 */
export function targetAxes(
	kind: ConnectionTargetKind,
	sshHost?: string,
): {
	location: TargetLocation;
	environment: TargetEnvironment;
} {
	switch (kind) {
		case "local":
			return { location: "local", environment: "system" };
		case "manual":
			return { location: "unknown", environment: "system" };
		case "wsl":
			return { location: "local", environment: "wsl" };
		case "docker":
			return { location: sshHost ? "remote" : "local", environment: "container" };
		case "ssh":
			return { location: "remote", environment: "system" };
	}
}

/**
 * The kind a chosen pair produces.
 *
 * All six pairs resolve now. Remote containers used to be refused here because
 * no backend could reach one; the backend reaches them by execing docker over
 * the ssh hop the tunnel already uses, so refusing would be claiming a limit
 * the implementation no longer has.
 *
 * A remote pair produces `docker` (or `wsl`) with host facts, not a distinct
 * kind: the form fills `sshHost` from the same fields the `ssh` kind uses, and
 * `targetAxes` reads it back.
 */
export function kindForAxes(
	location: Exclude<TargetLocation, "unknown">,
	environment: TargetEnvironment,
): ConnectionTargetKind | null {
	if (location === "remote") {
		if (environment === "system") return "ssh";
		if (environment === "container") return "docker";
		// A WSL distribution is a local Windows feature, not something reachable
		// over ssh; the chip stays disabled for that pair.
		return null;
	}
	if (environment === "system") return "manual";
	if (environment === "wsl") return "wsl";
	return "docker";
}
