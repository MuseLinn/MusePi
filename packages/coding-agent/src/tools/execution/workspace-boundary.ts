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
 * prompt, and `yolo` promises nothing.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ApprovalMode } from "../approval";

/** Thrown when a file tool would write outside the workspace it promised to stay in. */
export class WorkspaceBoundaryError extends Error {
	readonly code = "WORKSPACE_BOUNDARY";

	constructor(
		readonly attemptedPath: string,
		readonly workspaceRoot: string,
	) {
		super(
			`Refusing to write outside the workspace: "${attemptedPath}" is not under "${workspaceRoot}". ` +
				`The current approval level confines writes to the workspace; switch to "yolo" to write elsewhere.`,
		);
		this.name = "WorkspaceBoundaryError";
	}
}

/**
 * Whether a path is inside the workspace.
 *
 * `relative` is the right primitive: it answers "how do I get from root to path", and a
 * result that starts with `..` or is absolute means the path left the root. Comparing
 * string prefixes would accept `/work/project-other` for root `/work/project`.
 */
export function isWithinWorkspace(candidate: string, workspaceRoot: string): boolean {
	const rel = relative(resolve(workspaceRoot), resolve(candidate));
	if (rel === "") return true;
	if (isAbsolute(rel)) return false;
	return rel !== ".." && !rel.startsWith(`..${sep}`);
}

/**
 * Enforce the boundary for one write, if the level asks for it.
 *
 * Returns silently when the write is allowed; throws `WorkspaceBoundaryError` when it is
 * not. Only `review` is checked — see the module note for why the other levels need
 * nothing here.
 */
export function assertWritableUnder(
	absolutePath: string,
	workspaceRoot: string,
	approvalMode: ApprovalMode,
): void {
	if (approvalMode !== "review") return;
	if (!isWithinWorkspace(absolutePath, workspaceRoot)) {
		throw new WorkspaceBoundaryError(absolutePath, workspaceRoot);
	}
}