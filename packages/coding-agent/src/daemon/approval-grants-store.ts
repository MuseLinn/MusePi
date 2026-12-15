/**
 * Approval folder-grant files (#W360 item 1): one JSON sidecar per owner
 * domain — `<agentDir>/bots/<id>/approval-grants.json` for a bot,
 * `<agentDir>/groups/<id>/approval-grants.json` for a room. Reads are
 * forgiving (missing/corrupt = no grants); writes are whole-file replaces
 * through the pure grant transforms in `approval/grants.ts`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { type ApprovalGrant, parseApprovalGrantStore, withGrant, withoutGrant } from "../approval/grants";

export const APPROVAL_GRANTS_FILE = "approval-grants.json";

export function approvalGrantsPath(agentDir: string, kind: "bot" | "group", id: string): string {
	return path.join(agentDir, kind === "bot" ? "bots" : "groups", id, APPROVAL_GRANTS_FILE);
}

export function readApprovalGrants(agentDir: string, kind: "bot" | "group", id: string): ApprovalGrant[] {
	try {
		return parseApprovalGrantStore(
			JSON.parse(fs.readFileSync(approvalGrantsPath(agentDir, kind, id), "utf8")) as unknown,
		);
	} catch {
		return [];
	}
}

export function writeApprovalGrants(
	agentDir: string,
	kind: "bot" | "group",
	id: string,
	grants: readonly ApprovalGrant[],
): void {
	const target = approvalGrantsPath(agentDir, kind, id);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const tmp = `${target}.tmp-${process.pid}`;
	fs.writeFileSync(tmp, JSON.stringify({ grants }, null, 2), "utf8");
	fs.renameSync(tmp, target);
}

export function addApprovalGrant(agentDir: string, grant: ApprovalGrant & { ownerId: string }): ApprovalGrant[] {
	const { ownerId, ...stored } = grant;
	const current = readApprovalGrants(agentDir, grant.scope, ownerId);
	const next = withGrant(current, stored);
	if (next !== current) writeApprovalGrants(agentDir, grant.scope, grant.ownerId, next);
	return next;
}

export function removeApprovalGrant(agentDir: string, kind: "bot" | "group", id: string, dir: string): ApprovalGrant[] {
	const next = withoutGrant(readApprovalGrants(agentDir, kind, id), dir, kind, kind === "group" ? id : undefined);
	writeApprovalGrants(agentDir, kind, id, next);
	return next;
}
