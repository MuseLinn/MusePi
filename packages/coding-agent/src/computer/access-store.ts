/**
 * Durable per-owner computer-use app decisions.
 *
 * Stored beside the agent config as `computer-access.json`. Reads are
 * forgiving (missing/corrupt files read as no grants); writes are atomic
 * whole-file replaces. Grants are keyed by owner (`bot:<id>`) and normalized
 * app identity, so one bot never inherits another's approval. Session-only
 * grants stay in memory in `ComputerAccessController` and never reach disk.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export const COMPUTER_ACCESS_FILE = "computer-access.json";

export type ComputerAccessDecision = "allow" | "deny";

export interface ComputerAccessGrant {
	app: string;
	decision: ComputerAccessDecision;
	updatedAt: number;
}

export interface ComputerAccessState {
	version: 1;
	firstUseDismissed?: boolean;
	owners: Record<string, Record<string, ComputerAccessGrant>>;
}

export interface ComputerAccessGrantRow extends ComputerAccessGrant {
	key: string;
}

function emptyState(): ComputerAccessState {
	return { version: 1, owners: {} };
}

/** Normalize an app/window target into a stable permission identity. */
export function computerAppKey(request: { app?: string; title?: string; windowId?: string }): string {
	const app = (request.app ?? "").trim();
	if (app !== "") return app.replace(/\\/g, "/").toLowerCase();
	const title = (request.title ?? "").trim();
	if (title !== "") return `title:${title.toLowerCase()}`;
	return `window:${(request.windowId ?? "").trim()}`;
}

export function computerAccessDisplayName(request: { app?: string; title?: string; windowId?: string }): string {
	const app = (request.app ?? "").trim();
	if (app !== "") {
		const normalized = app.replace(/\\/g, "/").replace(/\/+$/, "");
		const base = normalized.slice(normalized.lastIndexOf("/") + 1);
		return base || app;
	}
	const title = (request.title ?? "").trim();
	if (title !== "") return title;
	return (request.windowId ?? "").trim() || "this application";
}

export function parseComputerAccessState(raw: unknown): ComputerAccessState {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return emptyState();
	const record = raw as Record<string, unknown>;
	const state: ComputerAccessState = {
		version: 1,
		...(record.firstUseDismissed === true ? { firstUseDismissed: true } : {}),
		owners: {},
	};
	const owners = record.owners;
	if (owners === null || typeof owners !== "object" || Array.isArray(owners)) return state;
	for (const [owner, apps] of Object.entries(owners as Record<string, unknown>)) {
		if (apps === null || typeof apps !== "object" || Array.isArray(apps)) continue;
		const parsed: Record<string, ComputerAccessGrant> = {};
		for (const [key, value] of Object.entries(apps as Record<string, unknown>)) {
			if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
			const grant = value as Record<string, unknown>;
			if (grant.decision !== "allow" && grant.decision !== "deny") continue;
			parsed[key] = {
				app: typeof grant.app === "string" && grant.app ? grant.app : key,
				decision: grant.decision,
				updatedAt: typeof grant.updatedAt === "number" && Number.isFinite(grant.updatedAt) ? grant.updatedAt : 0,
			};
		}
		if (Object.keys(parsed).length > 0) state.owners[owner] = parsed;
	}
	return state;
}

export function computerAccessStorePath(agentDir: string): string {
	return path.join(agentDir, COMPUTER_ACCESS_FILE);
}

export function readComputerAccessState(agentDir: string): ComputerAccessState {
	try {
		return parseComputerAccessState(
			JSON.parse(fs.readFileSync(computerAccessStorePath(agentDir), "utf8")) as unknown,
		);
	} catch {
		return emptyState();
	}
}

export function writeComputerAccessState(agentDir: string, state: ComputerAccessState): void {
	const target = computerAccessStorePath(agentDir);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const tmp = `${target}.tmp-${process.pid}`;
	fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
	fs.renameSync(tmp, target);
}

export function readFirstUseDismissed(agentDir: string): boolean {
	return readComputerAccessState(agentDir).firstUseDismissed === true;
}

export function writeFirstUseDismissed(agentDir: string): void {
	const state = readComputerAccessState(agentDir);
	if (state.firstUseDismissed === true) return;
	writeComputerAccessState(agentDir, { ...state, firstUseDismissed: true });
}

export function readComputerAccessGrant(
	agentDir: string,
	owner: string,
	appKey: string,
): ComputerAccessGrant | undefined {
	return readComputerAccessState(agentDir).owners[owner]?.[appKey];
}

export function writeComputerAccessGrant(
	agentDir: string,
	owner: string,
	appKey: string,
	grant: ComputerAccessGrant,
): ComputerAccessGrant {
	const state = readComputerAccessState(agentDir);
	const next: ComputerAccessState = {
		...state,
		owners: {
			...state.owners,
			[owner]: { ...(state.owners[owner] ?? {}), [appKey]: grant },
		},
	};
	writeComputerAccessState(agentDir, next);
	return grant;
}

export function listComputerAccessGrants(agentDir: string, owner?: string): Record<string, ComputerAccessGrantRow[]> {
	const state = readComputerAccessState(agentDir);
	const owners = owner === undefined ? Object.keys(state.owners) : state.owners[owner] ? [owner] : [];
	const result: Record<string, ComputerAccessGrantRow[]> = {};
	for (const name of owners) {
		result[name] = Object.entries(state.owners[name] ?? {})
			.map(([key, grant]) => ({ key, ...grant }))
			.sort((a, b) => a.app.localeCompare(b.app));
	}
	return result;
}

export function revokeComputerAccessGrant(
	agentDir: string,
	owner: string,
	appKey?: string,
): Record<string, ComputerAccessGrantRow[]> {
	const state = readComputerAccessState(agentDir);
	const apps = { ...(state.owners[owner] ?? {}) };
	if (appKey === undefined) delete state.owners[owner];
	else {
		delete apps[appKey];
		if (Object.keys(apps).length === 0) delete state.owners[owner];
		else state.owners = { ...state.owners, [owner]: apps };
	}
	writeComputerAccessState(agentDir, state);
	return listComputerAccessGrants(agentDir, owner);
}
