/**
 * The workspace boundary for file tools.
 *
 * Process confinement governs what a *command* may touch. A file tool never spawns a
 * process: it hands a path to the filesystem directly, so the OS sandbox never sees it.
 * That leaves a hole with the same shape — under `review` a write outside the workspace
 * would still land, because nothing asked the question.
 *
 * So the file tools ask it here. The rule is deliberately narrow: `review` is the level
 * that lets writes through without a prompt, and it is the level that promises a
 * workspace boundary. Levels that prompt before writing are already governed by that
 * prompt, and `yolo` promises nothing. The independent sandbox knob
 * (`tools.sandboxMode`, see confine.ts) overrides this derivation: a
 * `read-only` sandbox refuses every file write, and a `workspace-write`
 * sandbox fences writes to the workspace roots even at levels that would
 * otherwise prompt — the process sandbox governs commands, this fence
 * governs file tools, and both must answer for the same effective mode.
 */

import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SandboxMode } from "@musepi/sandbox";
import type { ToolSession } from "..";
import type { ApprovalMode } from "../approval";
import { resolveApprovalMode } from "../approval-mode";
import { targetsLocalSandbox } from "../plan-mode-guard";
import { resolveSandboxMode } from "./confine";

/** Thrown when a file tool would write outside the workspace it promised to stay in. */
export class WorkspaceBoundaryError extends Error {
	readonly code = "WORKSPACE_BOUNDARY";

	constructor(
		readonly attemptedPath: string,
		readonly workspaceRoot: string,
		detail?: string,
	) {
		super(
			detail ??
				`Refusing to write outside the workspace: "${attemptedPath}" is not under "${workspaceRoot}". ` +
					`The current approval level confines writes to the workspace; switch to "yolo" to write elsewhere.`,
		);
		this.name = "WorkspaceBoundaryError";
	}
}

/**
 * Canonicalize a path for boundary checking: walk upward until an existing
 * ancestor is found, resolve symlinks on that ancestor with `realpathSync`,
 * and re-append any non-existent trailing segments. Blocks symlink escapes
 * while keeping synthetic paths (e.g. unit tests) unchanged.
 */
function canonicalizeForBoundary(targetPath: string): string {
	let current = resolve(targetPath);
	const tail: string[] = [];
	for (let depth = 0; depth < 256; depth += 1) {
		if (existsSync(current)) {
			try {
				const real = realpathSync(current);
				return tail.length > 0 ? join(real, ...tail.reverse()) : real;
			} catch {
				return tail.length > 0 ? join(current, ...tail.reverse()) : current;
			}
		}
		const parent = dirname(current);
		if (parent === current) break;
		const rel = relative(parent, current);
		if (rel) tail.push(rel);
		current = parent;
	}
	return resolve(targetPath);
}

/**
 * Whether a path is inside the workspace.
 *
 * `relative` is the right primitive: it answers "how do I get from root to path", and a
 * result that starts with `..` or is absolute means the path left the root. Comparing
 * string prefixes would accept `/work/project-other` for root `/work/project`.
 */
export function isWithinWorkspace(candidate: string, workspaceRoot: string): boolean {
	const rel = relative(canonicalizeForBoundary(workspaceRoot), canonicalizeForBoundary(candidate));
	if (rel === "") return true;
	if (isAbsolute(rel)) return false;
	return rel !== ".." && !rel.startsWith(`..${sep}`);
}

/**
 * Enforce the active session's write boundary for a resolved file path.
 * Session-local `local://` artifacts remain writable unless the sandbox mode
 * is explicitly `read-only`.
 */
export function assertSessionWritable(session: ToolSession, absolutePath: string, rawPath?: string): void {
	const approvalMode = resolveApprovalMode(session.settings).mode;
	const sandboxMode = sandboxModeForSettings(session.settings, approvalMode);
	if (rawPath && targetsLocalSandbox(session, rawPath) && sandboxMode !== "read-only") {
		return;
	}
	assertWritableUnder(
		absolutePath,
		[session.cwd, ...(session.additionalDirectories ?? [])],
		approvalMode,
		sandboxMode,
	);
}

/**
 * The effective sandbox mode for a settings holder: the independent
 * `tools.sandboxMode` knob over the approval-derived mode. One home for the
 * settings read so every fence caller resolves the knob the same way.
 * @param settings - session/global settings, when resolvable.
 * @param approvalMode - the already-resolved approval level for this call.
 * @returns the effective sandbox mode.
 */
export function sandboxModeForSettings(
	settings: { get(key: string): unknown } | undefined,
	approvalMode: ApprovalMode,
): SandboxMode {
	let override: string | undefined;
	try {
		override = settings?.get("tools.sandboxMode") as string | undefined;
	} catch {
		override = undefined;
	}
	return resolveSandboxMode(approvalMode, override);
}

/**
 * Enforce the boundary for one write, if the effective mode asks for it.
 *
 * Returns silently when the write is allowed; throws `WorkspaceBoundaryError` when it is
 * not. Without an explicit sandbox mode only `review` is checked (see the
 * module note); with one, it decides alone: `read-only` refuses every write,
 * `workspace-write` confines to the roots, anything else imposes nothing.
 * @param absolutePath - the path about to be written.
 * @param workspaceRoot - one workspace root or every writable root.
 * @param approvalMode - the resolved approval level (fallback fence signal).
 * @param sandboxMode - the effective sandbox mode, when the caller resolved it.
 */
export function assertWritableUnder(
	absolutePath: string,
	workspaceRoot: string | readonly string[],
	approvalMode: ApprovalMode,
	sandboxMode?: SandboxMode,
): void {
	const roots = Array.isArray(workspaceRoot) ? workspaceRoot : [workspaceRoot];
	const rootsLabel = roots.join(", ");
	if (sandboxMode === "read-only") {
		throw new WorkspaceBoundaryError(
			absolutePath,
			rootsLabel,
			`Refusing to write: the sandbox mode is read-only, so file writes are refused everywhere. ` +
				`Switch tools.sandboxMode to auto or workspace-write to write.`,
		);
	}
	const confined = sandboxMode !== undefined ? sandboxMode === "workspace-write" : approvalMode === "review";
	if (!confined) return;
	if (!roots.some(root => isWithinWorkspace(absolutePath, root))) {
		throw new WorkspaceBoundaryError(absolutePath, rootsLabel);
	}
}
