/**
 * Pure Windows <-> WSL workspace path mapping (Orca / `wslpath` semantics).
 *
 * Kept platform- and Electron-free so desktop UI, daemon handoff, and unit
 * tests convert drive paths (`D:\...`), extended paths (`\\?\D:\...`), and
 * WSL UNC paths (`\\wsl.localhost\<distro>\...`, `\\wsl$\<distro>\...`)
 * deterministically without spawning `wslpath`.
 */

import type { ConnectionTarget } from "./targets";

export interface ParsedWslUncPath {
	distro: string;
	linuxPath: string;
}

const EXTENDED_DRIVE_PREFIX_RE = /^\\\\\?\\([A-Za-z]:[\\/])/;
const WINDOWS_DRIVE_RE = /^([A-Za-z]):(?:[\\/](.*))?$/;
const WSL_UNC_RE = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\/]+)(?:[\\/](.*))?$/i;
const MNT_DRIVE_RE = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/;

/** Parse `\\wsl.localhost\<distro>\...` or `\\wsl$\<distro>\...` into distro + POSIX path. */
export function parseWslUncPath(rawPath: string): ParsedWslUncPath | null {
	if (typeof rawPath !== "string") return null;
	const trimmed = rawPath.trim();
	const normalized = trimmed.replace(/\//g, "\\");
	const match = WSL_UNC_RE.exec(normalized);
	if (!match) return null;
	const distro = match[1] ?? "";
	if (!distro) return null;
	const tail = (match[2] ?? "").replace(/\\+/g, "/").replace(/^\/+/, "");
	return { distro, linuxPath: tail ? `/${tail}` : "/" };
}

/**
 * Convert a Windows drive path or WSL UNC path to a POSIX path inside WSL.
 *
 * Leaves already-POSIX paths (`/home/...`, `/mnt/...`) unchanged. Returns
 * `null` for relative paths or non-Windows strings that cannot map cleanly.
 */
export function windowsPathToWsl(
	rawPath: string,
	options: { mountRoot?: string; targetDistro?: string } = {},
): string | null {
	if (typeof rawPath !== "string") return null;
	const trimmed = rawPath.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("/")) return trimmed;

	const unc = parseWslUncPath(trimmed);
	if (unc) {
		if (options.targetDistro && unc.distro.toLowerCase() !== options.targetDistro.trim().toLowerCase()) {
			return null;
		}
		return unc.linuxPath;
	}

	const stripped = trimmed.replace(EXTENDED_DRIVE_PREFIX_RE, "$1");
	const drive = WINDOWS_DRIVE_RE.exec(stripped);
	if (!drive) return null;
	const letter = (drive[1] ?? "").toLowerCase();
	const mountRoot = (options.mountRoot ?? "/mnt").replace(/\/+$/, "") || "/mnt";
	const tail = (drive[2] ?? "").replace(/[\\/]+/g, "/").replace(/^\/+/, "");
	return tail ? `${mountRoot}/${letter}/${tail}` : `${mountRoot}/${letter}`;
}

/**
 * Convert a POSIX path inside WSL back to a Windows path.
 *
 * `/mnt/d/Projects/MusePi` becomes `D:\Projects\MusePi`. Other Linux paths
 * become `\\wsl.localhost\<distro>\...` when `distro` is provided; otherwise
 * returns `null`.
 */
export function wslPathToWindows(linuxPath: string, distro?: string): string | null {
	if (typeof linuxPath !== "string") return null;
	const trimmed = linuxPath.trim();
	if (!trimmed.startsWith("/")) return null;

	const mnt = MNT_DRIVE_RE.exec(trimmed);
	if (mnt) {
		const letter = (mnt[1] ?? "").toUpperCase();
		const tail = (mnt[2] ?? "").replace(/\/+/g, "\\").replace(/^\\+/, "");
		return tail ? `${letter}:\\${tail}` : `${letter}:\\`;
	}

	const cleanDistro = distro?.trim();
	if (!cleanDistro) return null;
	const tail = trimmed.replace(/\/+/g, "\\").replace(/^\\+/, "");
	return tail ? `\\\\wsl.localhost\\${cleanDistro}\\${tail}` : `\\\\wsl.localhost\\${cleanDistro}`;
}

export type WorkspacePathResolution =
	| { ok: true; path: string; translated: boolean }
	| { ok: false; reason: "cross-distro-unc"; sourceDistro: string; targetDistro: string };

/** Translate a user-picked workspace path when the target daemon runs inside WSL. */
export function resolveWorkspacePathForTarget(
	rawPath: string,
	target: Pick<ConnectionTarget, "kind" | "distro"> | null | undefined,
): WorkspacePathResolution {
	const trimmed = typeof rawPath === "string" ? rawPath.trim() : "";
	if (target?.kind !== "wsl") return { ok: true, path: trimmed, translated: false };
	if (trimmed.startsWith("/")) return { ok: true, path: trimmed, translated: false };

	const targetDistro = target.distro?.trim() ?? "";
	const unc = parseWslUncPath(trimmed);
	if (unc) {
		if (targetDistro && unc.distro.toLowerCase() !== targetDistro.toLowerCase()) {
			return { ok: false, reason: "cross-distro-unc", sourceDistro: unc.distro, targetDistro };
		}
		return { ok: true, path: unc.linuxPath, translated: true };
	}

	const mapped = windowsPathToWsl(trimmed, { targetDistro });
	if (mapped) return { ok: true, path: mapped, translated: mapped !== trimmed };
	return { ok: true, path: trimmed, translated: false };
}
