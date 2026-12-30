/**
 * Pure environment-switching helpers (OpenMausBot `switchLocalEnvironment` &
 * Orca WSL identity/probe discipline).
 *
 * Kept React- and Electron-free so switching decisions, port-collision guards,
 * WSL probe verdicts, and post-connect platform/identity verification are
 * directly unit-testable.
 */

import type { RemoteHost } from "../remote-hosts";
import {
	type EnvironmentIdentityVerdict,
	type EnvironmentMeta,
	verifyEnvironmentIdentity,
} from "./environment-identity";
import {
	type ConnectionTarget,
	daemonPortOf,
	DEFAULT_DAEMON_PORT,
	isLoopbackUrl,
	LOCAL_TARGET_ID,
	stripToken,
} from "./targets";

export type WslProbeResult =
	| { ok: true; installed: true; path: string; version?: string }
	| { ok: true; installed: false; installCommand?: string }
	| { ok: false; reason: string; error?: string };

export const WSL_DEFAULT_INSTALL_COMMAND =
	'mkdir -p "$HOME/.musepi/bin" && npm install --prefix "$HOME/.musepi/bin" --no-save \'@musepi/coding-agent\'';

/**
 * Determine which remote host (or `null` for this computer) is active.
 *
 * When `activeTargetId` is supplied, it is authoritative — preventing a legacy
 * WSL/SSH row that shares `ws://127.0.0.1:8300` with the local daemon from
 * hijacking the active chip or trapping "This computer" clicks.
 */
export function resolveSwitchActiveHost(
	hosts: readonly RemoteHost[] | undefined,
	activeTargetId: string | null | undefined,
	daemonUrl: string | undefined,
): RemoteHost | null {
	if (!hosts || hosts.length === 0) return null;
	if (activeTargetId === LOCAL_TARGET_ID) return null;
	if (typeof activeTargetId === "string" && activeTargetId.length > 0) {
		return hosts.find(host => host.id === activeTargetId) ?? null;
	}
	if (!daemonUrl) return null;
	const clean = stripToken(daemonUrl);
	return hosts.find(host => stripToken(host.url) === clean) ?? null;
}

/** True when a forwarded target's loopback URL collides with the local daemon port. */
export function isTargetPortCollidingWithLocal(
	target: Pick<ConnectionTarget, "kind" | "url">,
	localPort: number = DEFAULT_DAEMON_PORT,
): boolean {
	if (target.kind === "local" || !isLoopbackUrl(target.url)) return false;
	return daemonPortOf(target.url) === localPort;
}

/** Interpret the `probeWslMusepi` answer before touching the live connection. */
export function evaluateWslProbeOutcome(
	probe: WslProbeResult,
	distro: string,
):
	| { ok: true; path: string; version?: string }
	| { ok: false; reason: string; detail: string; installCommand?: string } {
	if (!probe.ok) {
		return {
			ok: false,
			reason: probe.reason,
			detail: probe.error?.trim() || probe.reason,
		};
	}
	if (!probe.installed) {
		const cmd = probe.installCommand?.trim() || WSL_DEFAULT_INSTALL_COMMAND;
		return {
			ok: false,
			reason: "musepi-not-installed",
			detail: `musepi is not installed in WSL "${distro}"`,
			installCommand: cmd,
		};
	}
	return {
		ok: true,
		path: probe.path,
		...(probe.version ? { version: probe.version } : {}),
	};
}

/**
 * Verify a candidate connection's `system.meta` BEFORE committing it as active.
 *
 * Refuses to silently treat a Windows host daemon as a WSL environment when
 * a forwarded loopback URL collided or fell through to the Windows listener,
 * and refuses mismatched `expectedEnvironmentId` pins.
 */
export function evaluateConnectedEnvironment(input: {
	target: Pick<ConnectionTarget, "id" | "kind" | "label" | "expectedEnvironmentId">;
	meta: EnvironmentMeta | null | undefined;
}):
	| { ok: true; verdict: EnvironmentIdentityVerdict }
	| { ok: false; reason: "wrong-platform"; actualPlatform: string }
	| { ok: false; reason: "identity-mismatch"; expectedId: string; actualId: string } {
	const platform = typeof input.meta?.platform === "string" ? input.meta.platform.trim().toLowerCase() : "";
	if (input.target.kind === "wsl" && platform === "win32") {
		return { ok: false, reason: "wrong-platform", actualPlatform: platform };
	}
	const verdict = verifyEnvironmentIdentity(input.target.expectedEnvironmentId, input.meta);
	if (verdict.kind === "mismatch") {
		return {
			ok: false,
			reason: "identity-mismatch",
			expectedId: verdict.expectedId,
			actualId: verdict.actualId,
		};
	}
	return { ok: true, verdict };
}

export type WslDistroGuidVerdict =
	| { kind: "match" }
	| { kind: "pin"; guid: string }
	| { kind: "missing" }
	| { kind: "mismatch"; expectedGuid: string; actualGuid: string };

/** Verify a WSL distro's Lxss registration GUID against the pinned value (Orca parity). */
export function verifyWslDistroGuid(
	expectedGuid: string | undefined,
	observedGuid: string | null | undefined,
): WslDistroGuidVerdict {
	const actual = typeof observedGuid === "string" ? observedGuid.trim().toLowerCase() : "";
	const pinned = typeof expectedGuid === "string" ? expectedGuid.trim().toLowerCase() : "";
	if (!pinned) return actual ? { kind: "pin", guid: actual } : { kind: "missing" };
	if (!actual) return { kind: "missing" };
	if (actual !== pinned) return { kind: "mismatch", expectedGuid: pinned, actualGuid: actual };
	return { kind: "match" };
}
