// ============================================================
// Assembly — top-level API for the musepi assembly system.
//
// Single global session state (AssemblySessionState) is shared between
// the CLI (musepi assembly *), the daemon (for surface/manifest display),
// and the runRootCommand path (for boot-time verification).
//
// Surface detection maps the internal mode value to a Surface:
//   "tui"           → tui   (isInteractive)
//   "rpc-ui"        → daemon (hasUI from the GUI)
//   "rpc" / "acp"   → headless
//   "print" / "json"/default print-like → headless
// ============================================================

import * as os from "node:os";
import * as path from "node:path";
import { loadAssemblyManifest } from "./manifest.ts";
import type { AssemblyManifest, AssemblyVerifyReport, Surface } from "./types.ts";
import { AssemblyVerifyError, verifyExtensionLoad } from "./verify.ts";

export { AssemblyManifestError } from "./manifest.ts";
export type {
	AssemblyExtensionError,
	AssemblyManifest,
	AssemblyVerifyReport,
	Surface,
	TerminalProvider,
} from "./types.ts";
export {
	AssemblyVerifyError,
	filterExtensionPaths,
	getSessionState,
} from "./verify.ts";

const ASSEMBLY_MANIFEST_FILENAME = "assembly.toml";
const ASSEMBLY_DIR = ".musepi";

interface AssemblyLoadResult {
	manifest: AssemblyManifest | null;
	manifestPath: string | null;
	surface: Surface;
	/** true if no manifest was found (defaults apply). */
	noManifest: boolean;
}

/**
 * Surface from the internal mode string. Used by both main.ts and the
 * daemon when no explicit surface is declared in the manifest.
 */
export function surfaceFromMode(mode: string | undefined, hasUI: boolean | undefined): Surface {
	if (!mode) return "tui"; // interactive default
	switch (mode) {
		case "rpc-ui":
			return hasUI ? "daemon" : "headless";
		case "rpc":
		case "acp":
			return "headless";
		case "print":
		case "json":
			return "headless";
		case "tui":
			return "tui";
		default:
			return "headless";
	}
}

export class AssemblySessionState {
	private _manifest: AssemblyManifest | null = null;
	private _manifestPath: string | null = null;
	private _surface: Surface = "headless";
	private _lastVerify: AssemblyVerifyReport | null = null;

	get manifest(): AssemblyManifest | null {
		return this._manifest;
	}
	get manifestPath(): string | null {
		return this._manifestPath;
	}
	get surface(): Surface {
		return this._surface;
	}
	get lastVerify(): AssemblyVerifyReport | null {
		return this._lastVerify;
	}

	set(state: {
		manifest?: AssemblyManifest | null;
		manifestPath?: string | null;
		surface?: Surface;
		lastVerify?: AssemblyVerifyReport | null;
	}): void {
		if (state.manifest !== undefined) this._manifest = state.manifest;
		if (state.manifestPath !== undefined) this._manifestPath = state.manifestPath;
		if (state.surface !== undefined) this._surface = state.surface;
		if (state.lastVerify !== undefined) this._lastVerify = state.lastVerify;
	}
}

/** Global session state — shared by CLI commands, daemon, and boot path. */
export const assemblySessionState = new AssemblySessionState();

/**
 * Load the assembly manifest for the given cwd/home. Returns null when
 * no manifest file is found anywhere.
 */
export async function loadAssembly(cwd: string, home: string = os.homedir()): Promise<AssemblyLoadResult> {
	const manifest = await loadAssemblyManifest(cwd, home);
	const manifestPath = manifest ? findResolvedManifestPath(cwd, home) : null;
	return { manifest, manifestPath, surface: "headless", noManifest: manifest === null };
}

function findResolvedManifestPath(cwd: string, home: string): string | null {
	const project = path.join(cwd, ASSEMBLY_DIR, ASSEMBLY_MANIFEST_FILENAME);
	if (fsSync.existsSync(project)) return project;
	const agentDir = getCachedAgentDir();
	if (agentDir) {
		const agentPath = path.join(agentDir, ASSEMBLY_MANIFEST_FILENAME);
		if (fsSync.existsSync(agentPath)) return agentPath;
	}
	const user = path.join(home, ASSEMBLY_DIR, ASSEMBLY_MANIFEST_FILENAME);
	if (fsSync.existsSync(user)) return user;
	return null;
}

function getCachedAgentDir(): string | null {
	return null;
}

import * as fsSync from "node:fs";

/**
 * Verify an extension load result against the assembly manifest.
 * When fatal issues exist and degraded_ok=false, throws
 * AssemblyVerifyError so the caller can fail loud at boot.
 */
export async function bootVerifyExtensions(
	cwd: string,
	home: string,
	surface: Surface,
	result: { extensions: any[]; errors: Array<{ path: string; error: string }> },
): Promise<void> {
	const manifest = await loadAssemblySync(cwd, home);
	const report = verifyExtensionLoad(result as any, manifest, surface);
	assemblySessionState.set({
		manifest,
		manifestPath: manifest ? findResolvedManifestPath(cwd, home) : null,
		surface,
		lastVerify: report,
	});
	if (!report.ok && !manifest?.degradedOk) {
		throw new AssemblyVerifyError(report, report.manifestPath);
	}
}

async function loadAssemblySync(cwd: string, home: string): Promise<AssemblyManifest | null> {
	try {
		return await loadAssemblyManifest(cwd, home);
	} catch {
		return null;
	}
}
