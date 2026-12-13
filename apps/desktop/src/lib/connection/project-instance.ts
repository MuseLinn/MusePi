import type { ConnectionTarget } from "@musepi/client-core/src/lib/connection/targets";

/**
 * Which daemon owns a project created at a given location.
 *
 * A workspace belongs to one provider; an unavailable provider makes the
 * request **fail** rather than borrow another. A project is two facts in one row: a directory that exists on one
 * machine, and a registry entry that lives in one daemon's config. Creating it
 * on whichever daemon happens to be connected writes the entry where the path
 * does not exist, and the failure surfaces later as "the folder is missing".
 *
 * So the answer is one of three, and never a guess:
 *
 *  - `current`    — the connected daemon already owns it;
 *  - `switch`     — a named instance owns it, and the shell must connect there;
 *  - `unreachable`/`missing-host` — nobody does, and the caller says so.
 *
 * `unreachable` is deliberately distinct from `switch`: a typed host that is not
 * a stored instance has no endpoint to reach, so it cannot own a registry entry
 * at all.
 */
export interface ProjectDaemonChoice {
	location: "local" | "remote";
	/** The environment axis from the dialog, kept verbatim so an unknown
	 *  value fails named instead of silently landing on the local daemon. */
	environment: string;
	/** `user@host` (ssh), a container name, or a distro name — by environment. */
	host: string;
	/** Remote-container transport: the ssh destination that reaches the named
	 *  container. Disambiguates same-named containers on different hosts. */
	transportHost?: string;
}

export type ProjectDaemonResolution =
	| { kind: "current" }
	| { kind: "switch"; target: ConnectionTarget }
	| { kind: "unreachable"; host: string; environment: string }
	| { kind: "missing-host" };

/** The stored-instance kind each environment names. */
const ENVIRONMENT_KIND: Record<string, ConnectionTarget["kind"] | undefined> = {
	system: "ssh",
	container: "docker",
	wsl: "wsl",
};

/** The host fact each kind matches on. */
function hostOf(row: ConnectionTarget): string | undefined {
	if (row.kind === "docker") return row.container;
	if (row.kind === "wsl") return row.distro;
	if (row.kind === "ssh") return row.sshHost;
	return undefined;
}

export function projectDaemonChoice(
	choice: ProjectDaemonChoice,
	targets: readonly ConnectionTarget[],
	activeTargetId: string | null,
): ProjectDaemonResolution {
	const host = choice.host.trim();
	// System-on-this-machine is the connected daemon (whatever kind it is —
	// local, or a container/WSL row already dialled in).
	if (choice.location === "local" && choice.environment === "system" && !host) return { kind: "current" };
	if (!host) return { kind: "missing-host" };
	const kind = ENVIRONMENT_KIND[choice.environment];
	// Remote × WSL has no row kind to name (a distro is a local Windows
	// feature), and an unknown environment names nothing at all — both fail
	// named rather than borrowing whichever daemon happens to be connected.
	if (kind === undefined || (choice.location === "remote" && choice.environment === "wsl")) {
		return { kind: "unreachable", host, environment: choice.environment };
	}
	const target = targets.find(
		row =>
			row.kind === kind && hostOf(row) === host && (!choice.transportHost || row.sshHost === choice.transportHost),
	);
	if (!target) return { kind: "unreachable", host, environment: choice.environment };
	if (target.id === activeTargetId) return { kind: "current" };
	return { kind: "switch", target };
}
