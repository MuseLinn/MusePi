import type { WorkspaceProject } from "@musepi/pi-wire";
import { directoriesEqual, type WorkspaceStorage } from "../workspace-projects";
import type { ConnectionTarget, ConnectionTargetKind } from "./targets";

/**
 * Pure multi-host sidebar index and project-location bindings (Orca parity).
 *
 * Keeps a lightweight cached projection of projects and sessions per host
 * (`local`, `wsl`, `ssh`, `docker`, `manual`) so switching the active daemon
 * never hides another host's projects or sessions. No React imports — the
 * sidebar and app shell subscribe to snapshots built from these helpers.
 */

export const MULTI_HOST_INDEX_KEY = "musepi-gui-multi-host-index-v2";
const LEGACY_MULTI_HOST_INDEX_KEY = "musepi-gui-multi-host-index-v1";
export const PROJECT_BINDINGS_KEY = "musepi-gui-project-bindings-v1";

const MAX_CACHED_PROJECTS_PER_HOST = 64;
const MAX_CACHED_SESSIONS_PER_HOST = 120;
const MAX_BINDINGS = 200;

export type HostPresenceState = "idle" | "connecting" | "online" | "offline" | "error";

export interface CachedHostSession {
	id: string;
	label: string;
	cwd: string;
	updatedAt: number;
	working?: boolean;
	paused?: boolean;
	status?: "complete" | "interrupted" | "aborted" | "error" | "pending" | "unknown";
}

export interface HostSidebarSnapshot {
	hostId: string;
	label: string;
	kind: ConnectionTargetKind;
	state: HostPresenceState;
	projects: WorkspaceProject[];
	sessions: CachedHostSession[];
	error?: string | null;
	updatedAt: number;
}

export type MultiHostIndex = Record<string, HostSidebarSnapshot>;

/**
 * Remembers where a logical project lives on a specific host (Orca
 * `project-host-routing` analog). Keyed by lowercase trimmed project name
 * plus host id so binding `MusePi` on `wsl-ubuntu26` survives restarts.
 */
export interface ProjectLocationBinding {
	projectKey: string;
	displayName: string;
	hostId: string;
	path: string;
	updatedAt: number;
}

/** Icon name from `oc-icons` matching a host kind. */
export function hostIconName(kind: ConnectionTargetKind): "computer" | "terminal-box" | "server" | "stack" {
	switch (kind) {
		case "wsl":
			return "terminal-box";
		case "ssh":
		case "manual":
			return "server";
		case "docker":
			return "stack";
		default:
			return "computer";
	}
}

export function normalizeProjectKey(nameOrRoot: string): string {
	return nameOrRoot.trim().toLowerCase();
}

export function loadMultiHostIndex(storage: WorkspaceStorage | undefined): MultiHostIndex {
	if (!storage) return {};
	try {
		// Drop poisoned v1 caches where stale activeTargetId closures could write
		// local Windows sessions under a WSL host id.
		storage.removeItem(LEGACY_MULTI_HOST_INDEX_KEY);
		const raw = storage.getItem(MULTI_HOST_INDEX_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: MultiHostIndex = {};
		for (const [hostId, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (!value || typeof value !== "object") continue;
			const row = value as Partial<HostSidebarSnapshot>;
			if (typeof row.hostId !== "string" || !row.hostId) continue;
			const projects = Array.isArray(row.projects)
				? row.projects
						.filter(
							(p): p is WorkspaceProject =>
								Boolean(p) && typeof p === "object" && typeof p.id === "string" && typeof p.root === "string",
						)
						.slice(0, MAX_CACHED_PROJECTS_PER_HOST)
				: [];
			const sessions = Array.isArray(row.sessions)
				? row.sessions
						.filter(
							(s): s is CachedHostSession =>
								Boolean(s) && typeof s === "object" && typeof s.id === "string" && typeof s.cwd === "string",
						)
						.map(s => ({
							id: s.id,
							label: typeof s.label === "string" ? s.label : s.id,
							cwd: s.cwd,
							updatedAt: typeof s.updatedAt === "number" ? s.updatedAt : 0,
							...(s.working ? { working: true } : {}),
							...(s.paused ? { paused: true } : {}),
							...(s.status ? { status: s.status } : {}),
						}))
						.slice(0, MAX_CACHED_SESSIONS_PER_HOST)
				: [];
			// Cached entries always start `idle` on reload until live RPC confirms status.
			out[hostId] = {
				hostId: row.hostId,
				label: typeof row.label === "string" ? row.label : row.hostId,
				kind: normalizeHostKind(row.kind),
				state: "idle",
				projects,
				sessions,
				error: null,
				updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
			};
		}
		return out;
	} catch {
		return {};
	}
}

export function saveMultiHostIndex(storage: WorkspaceStorage | undefined, index: MultiHostIndex): void {
	if (!storage) return;
	try {
		const serializable: Record<string, Omit<HostSidebarSnapshot, "state" | "error">> = {};
		for (const [hostId, entry] of Object.entries(index)) {
			serializable[hostId] = {
				hostId: entry.hostId,
				label: entry.label,
				kind: entry.kind,
				projects: entry.projects.slice(0, MAX_CACHED_PROJECTS_PER_HOST),
				sessions: entry.sessions.slice(0, MAX_CACHED_SESSIONS_PER_HOST).map(s => ({
					id: s.id,
					label: s.label,
					cwd: s.cwd,
					updatedAt: s.updatedAt,
					...(s.paused ? { paused: true } : {}),
					...(s.status ? { status: s.status } : {}),
				})),
				updatedAt: entry.updatedAt,
			};
		}
		storage.setItem(MULTI_HOST_INDEX_KEY, JSON.stringify(serializable));
	} catch {
		// Ignore quota errors in private/constrained webviews.
	}
}

export function upsertHostSnapshot(
	index: MultiHostIndex,
	target: Pick<ConnectionTarget, "id" | "label" | "kind">,
	patch: Partial<Pick<HostSidebarSnapshot, "state" | "projects" | "sessions" | "error" | "updatedAt">>,
): MultiHostIndex {
	const existing = index[target.id];
	const next: HostSidebarSnapshot = {
		hostId: target.id,
		label: target.label,
		kind: target.kind,
		state: patch.state ?? existing?.state ?? "idle",
		projects: patch.projects ? patch.projects.slice(0, MAX_CACHED_PROJECTS_PER_HOST) : (existing?.projects ?? []),
		sessions: patch.sessions ? patch.sessions.slice(0, MAX_CACHED_SESSIONS_PER_HOST) : (existing?.sessions ?? []),
		error: patch.error !== undefined ? patch.error : (existing?.error ?? null),
		updatedAt: patch.updatedAt ?? existing?.updatedAt ?? Date.now(),
	};
	return { ...index, [target.id]: next };
}

export function loadProjectBindings(storage: WorkspaceStorage | undefined): ProjectLocationBinding[] {
	if (!storage) return [];
	try {
		const raw = storage.getItem(PROJECT_BINDINGS_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter(
				(row): row is ProjectLocationBinding =>
					Boolean(row) &&
					typeof row === "object" &&
					typeof row.projectKey === "string" &&
					typeof row.hostId === "string" &&
					typeof row.path === "string" &&
					row.path.length > 0,
			)
			.slice(0, MAX_BINDINGS);
	} catch {
		return [];
	}
}

export function saveProjectBindings(
	storage: WorkspaceStorage | undefined,
	bindings: readonly ProjectLocationBinding[],
): void {
	if (!storage) return;
	try {
		storage.setItem(PROJECT_BINDINGS_KEY, JSON.stringify(bindings.slice(0, MAX_BINDINGS)));
	} catch {}
}

export function upsertProjectBinding(
	bindings: readonly ProjectLocationBinding[],
	entry: { displayName: string; hostId: string; path: string; updatedAt?: number },
): ProjectLocationBinding[] {
	const projectKey = normalizeProjectKey(entry.displayName);
	const cleanPath = entry.path.trim();
	if (!projectKey || !entry.hostId || !cleanPath) return [...bindings];
	const next: ProjectLocationBinding = {
		projectKey,
		displayName: entry.displayName.trim(),
		hostId: entry.hostId,
		path: cleanPath,
		updatedAt: entry.updatedAt ?? Date.now(),
	};
	const filtered = bindings.filter(row => !(row.projectKey === projectKey && row.hostId === entry.hostId));
	return [next, ...filtered].slice(0, MAX_BINDINGS);
}

export function findProjectBinding(
	bindings: readonly ProjectLocationBinding[],
	displayName: string,
	hostId: string,
): ProjectLocationBinding | undefined {
	const key = normalizeProjectKey(displayName);
	return bindings.find(row => row.projectKey === key && row.hostId === hostId);
}

/**
 * Group a secondary host's cached sessions under each project root (or fallback
 * to a synthetic entry when a session's `cwd` matches no explicit project).
 */
export interface SecondaryHostProjectGroup {
	project: WorkspaceProject;
	sessions: CachedHostSession[];
}

export interface SecondaryHostSection {
	hostId: string;
	label: string;
	kind: ConnectionTargetKind;
	state: HostPresenceState;
	error: string | null;
	groups: SecondaryHostProjectGroup[];
	orphanSessions: CachedHostSession[];
	updatedAt: number;
}

export function buildSecondaryHostSections(
	activeHostId: string,
	targets: readonly ConnectionTarget[],
	index: MultiHostIndex,
): SecondaryHostSection[] {
	const sections: SecondaryHostSection[] = [];
	for (const target of targets) {
		if (target.id === activeHostId) continue;
		const snap = index[target.id];
		const projects = snap?.projects ?? [];
		const sessions = snap?.sessions ?? [];
		const matchedSessionIds = new Set<string>();
		const groups: SecondaryHostProjectGroup[] = [];
		for (const project of projects) {
			const groupSessions = sessions
				.filter(s => directoriesEqual(s.cwd, project.root))
				.sort((a, b) => b.updatedAt - a.updatedAt);
			for (const s of groupSessions) matchedSessionIds.add(s.id);
			if (project.kind === "implicit" && groupSessions.length === 0) continue;
			groups.push({ project, sessions: groupSessions });
		}
		const orphanSessions = sessions
			.filter(s => !matchedSessionIds.has(s.id))
			.sort((a, b) => b.updatedAt - a.updatedAt);
		sections.push({
			hostId: target.id,
			label: target.label,
			kind: target.kind,
			state: snap?.state ?? "idle",
			error: snap?.error ?? null,
			groups,
			orphanSessions,
			updatedAt: snap?.updatedAt ?? 0,
		});
	}
	return sections;
}

/** Drop cached entries for hosts removed from `targets` (keeps local & live rows). */
export function pruneMultiHostIndex(index: MultiHostIndex, targets: readonly ConnectionTarget[]): MultiHostIndex {
	const keep = new Set(targets.map(t => t.id));
	let changed = false;
	const next: MultiHostIndex = {};
	for (const [id, entry] of Object.entries(index)) {
		if (keep.has(id)) next[id] = entry;
		else changed = true;
	}
	return changed ? next : index;
}

/**
 * Determine which host id genuinely owns an open RPC connection using both its
 * endpoint URL and `system.meta.platform`. Prevents a Windows local daemon
 * (`platform === "win32"`) from ever being recorded under a WSL host id even
 * when both share or fall back to loopback port 8300.
 */
export function resolveVerifiedHostId(input: {
	targets: readonly ConnectionTarget[];
	endpointUrl: string;
	candidateHostId: string | null;
	platform?: string | null;
}): string | null {
	const platform = typeof input.platform === "string" ? input.platform.trim().toLowerCase() : "";
	const candidate = input.candidateHostId
		? input.targets.find(target => target.id === input.candidateHostId)
		: undefined;
	if (candidate) {
		if (candidate.kind === "wsl" && platform === "win32") {
			const local = input.targets.find(target => target.kind === "local");
			return local?.id ?? null;
		}
		return candidate.id;
	}
	if (platform === "win32") {
		const local = input.targets.find(target => target.kind === "local");
		if (local) return local.id;
	}
	return null;
}

function normalizeHostKind(raw: unknown): ConnectionTargetKind {
	switch (raw) {
		case "local":
		case "wsl":
		case "ssh":
		case "docker":
		case "manual":
			return raw;
		default:
			return "manual";
	}
}
