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
export const PROJECT_HOST_SETUPS_KEY = "musepi-gui-project-setups-v1";
export const SESSION_HOST_MAP_KEY = "musepi-gui-session-hosts-v1";

const MAX_CACHED_PROJECTS_PER_HOST = 64;
const MAX_CACHED_SESSIONS_PER_HOST = 120;
const MAX_BINDINGS = 200;
const MAX_SESSION_HOSTS = 500;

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
 * Per-host setup attached to a logical `Project` (Phase 2: Orca/Paseo parity).
 * Generalizes `ProjectLocationBinding` with optional per-host runtime/model
 * defaults while keeping the legacy key readable via automatic migration.
 */
export interface ProjectHostSetup {
	projectKey: string;
	displayName: string;
	hostId: string;
	path: string;
	/** Optional default workbench runtime on this host (`"native"` or `"local:<id>"`). */
	defaultEngine?: string;
	/** Optional default model selector on this host (`provider/id`). */
	defaultModel?: string;
	updatedAt: number;
}

/** Host-independent logical project aggregating all configured host setups. */
export interface LogicalProject {
	projectKey: string;
	name: string;
	primaryRoot: string;
	setups: ProjectHostSetup[];
}

/**
 * Remembers where a logical project lives on a specific host (Orca
 * `project-host-routing` analog). Keyed by lowercase trimmed project name
 * plus host id so binding `MusePi` on `wsl-ubuntu26` survives restarts.
 */
export type ProjectLocationBinding = ProjectHostSetup;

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

function normalizeProjectHostSetup(raw: unknown): ProjectHostSetup | null {
	if (!raw || typeof raw !== "object") return null;
	const row = raw as Partial<ProjectHostSetup>;
	if (typeof row.projectKey !== "string" || !row.projectKey.trim()) return null;
	if (typeof row.hostId !== "string" || !row.hostId.trim()) return null;
	if (typeof row.path !== "string" || !row.path.trim()) return null;
	const defaultEngine =
		typeof row.defaultEngine === "string" && row.defaultEngine.trim() ? row.defaultEngine.trim() : undefined;
	const defaultModel =
		typeof row.defaultModel === "string" && row.defaultModel.trim() ? row.defaultModel.trim() : undefined;
	return {
		projectKey: row.projectKey.trim().toLowerCase(),
		displayName:
			typeof row.displayName === "string" && row.displayName.trim() ? row.displayName.trim() : row.projectKey.trim(),
		hostId: row.hostId.trim(),
		path: row.path.trim(),
		...(defaultEngine ? { defaultEngine } : {}),
		...(defaultModel ? { defaultModel } : {}),
		updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
	};
}

export function loadProjectHostSetups(storage: WorkspaceStorage | undefined): ProjectHostSetup[] {
	if (!storage) return [];
	try {
		const raw = storage.getItem(PROJECT_HOST_SETUPS_KEY) ?? storage.getItem(PROJECT_BINDINGS_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		const out: ProjectHostSetup[] = [];
		for (const item of parsed) {
			const normalized = normalizeProjectHostSetup(item);
			if (normalized) out.push(normalized);
			if (out.length >= MAX_BINDINGS) break;
		}
		return out;
	} catch {
		return [];
	}
}

export function saveProjectHostSetups(
	storage: WorkspaceStorage | undefined,
	setups: readonly ProjectHostSetup[],
): void {
	if (!storage) return;
	try {
		const sliced = JSON.stringify(setups.slice(0, MAX_BINDINGS));
		storage.setItem(PROJECT_HOST_SETUPS_KEY, sliced);
		// Mirror to the legacy key so older builds remain readable.
		storage.setItem(PROJECT_BINDINGS_KEY, sliced);
	} catch {}
}

export function upsertProjectHostSetup(
	setups: readonly ProjectHostSetup[],
	entry: {
		displayName: string;
		hostId: string;
		path: string;
		defaultEngine?: string;
		defaultModel?: string;
		updatedAt?: number;
	},
): ProjectHostSetup[] {
	const projectKey = normalizeProjectKey(entry.displayName);
	const cleanPath = entry.path.trim();
	const cleanHostId = entry.hostId.trim();
	if (!projectKey || !cleanHostId || !cleanPath) return [...setups];
	const defaultEngine = entry.defaultEngine?.trim() || undefined;
	const defaultModel = entry.defaultModel?.trim() || undefined;
	const next: ProjectHostSetup = {
		projectKey,
		displayName: entry.displayName.trim(),
		hostId: cleanHostId,
		path: cleanPath,
		...(defaultEngine ? { defaultEngine } : {}),
		...(defaultModel ? { defaultModel } : {}),
		updatedAt: entry.updatedAt ?? Date.now(),
	};
	const filtered = setups.filter(row => !(row.projectKey === projectKey && row.hostId === cleanHostId));
	return [next, ...filtered].slice(0, MAX_BINDINGS);
}

export function removeProjectHostSetup(
	setups: readonly ProjectHostSetup[],
	displayName: string,
	hostId: string,
): ProjectHostSetup[] {
	const key = normalizeProjectKey(displayName);
	return setups.filter(row => !(row.projectKey === key && row.hostId === hostId));
}

export function findProjectHostSetup(
	setups: readonly ProjectHostSetup[],
	displayName: string,
	hostId: string,
): ProjectHostSetup | undefined {
	const key = normalizeProjectKey(displayName);
	return setups.find(row => row.projectKey === key && row.hostId === hostId);
}

export function buildLogicalProjects(
	localProjects: readonly WorkspaceProject[],
	setups: readonly ProjectHostSetup[],
): LogicalProject[] {
	return localProjects.map(project => {
		const projectKey = normalizeProjectKey(project.name);
		return {
			projectKey,
			name: project.name,
			primaryRoot: project.root,
			setups: setups.filter(row => row.projectKey === projectKey),
		};
	});
}

export function loadProjectBindings(storage: WorkspaceStorage | undefined): ProjectLocationBinding[] {
	return loadProjectHostSetups(storage);
}

export function saveProjectBindings(
	storage: WorkspaceStorage | undefined,
	bindings: readonly ProjectLocationBinding[],
): void {
	saveProjectHostSetups(storage, bindings);
}

export function upsertProjectBinding(
	bindings: readonly ProjectLocationBinding[],
	entry: { displayName: string; hostId: string; path: string; updatedAt?: number },
): ProjectLocationBinding[] {
	return upsertProjectHostSetup(bindings, entry);
}

export function findProjectBinding(
	bindings: readonly ProjectLocationBinding[],
	displayName: string,
	hostId: string,
): ProjectLocationBinding | undefined {
	return findProjectHostSetup(bindings, displayName, hostId);
}

/**
 * Persistent mapping from remote/secondary `sessionId` to its owning `hostId`.
 * Local sessions stay omitted so the map remains small and backwards-compatible.
 */
export type SessionHostMap = Record<string, string>;

export function loadSessionHostMap(storage: WorkspaceStorage | undefined): SessionHostMap {
	if (!storage) return {};
	try {
		const raw = storage.getItem(SESSION_HOST_MAP_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: SessionHostMap = {};
		let count = 0;
		for (const [sessionId, hostId] of Object.entries(parsed as Record<string, unknown>)) {
			if (!sessionId || typeof hostId !== "string" || !hostId) continue;
			out[sessionId] = hostId;
			if (++count >= MAX_SESSION_HOSTS) break;
		}
		return out;
	} catch {
		return {};
	}
}

export function saveSessionHostMap(storage: WorkspaceStorage | undefined, map: SessionHostMap): void {
	if (!storage) return;
	try {
		const entries = Object.entries(map).slice(-MAX_SESSION_HOSTS);
		storage.setItem(SESSION_HOST_MAP_KEY, JSON.stringify(Object.fromEntries(entries)));
	} catch {
		// Ignore quota errors in constrained webviews.
	}
}

export function setSessionHost(map: SessionHostMap, sessionId: string, hostId: string | null): SessionHostMap {
	if (!sessionId) return map;
	if (!hostId || hostId === "local") {
		if (!(sessionId in map)) return map;
		const next = { ...map };
		delete next[sessionId];
		return next;
	}
	if (map[sessionId] === hostId) return map;
	return { ...map, [sessionId]: hostId };
}

export interface InlineRemoteSessionItem {
	hostId: string;
	hostLabel: string;
	hostKind: ConnectionTargetKind;
	session: CachedHostSession;
}

function windowsDriveToWslMount(rawPath: string): string | null {
	const trimmed = rawPath.trim().replaceAll("\\", "/");
	const match = /^([A-Za-z]):\/(.*)$/.exec(trimmed);
	if (!match) return null;
	return `/mnt/${match[1]!.toLowerCase()}/${match[2]!.replace(/\/+$/, "")}`;
}

function normalizeAnyPath(rawPath: string): string {
	return rawPath.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * Match secondary-host cached sessions into the primary (local) logical project
 * list so a project like `MusePi` displays both local and WSL/SSH sessions
 * together with host badges (Orca parity). Sessions whose project only exists
 * on the remote host remain in `remainingSections`.
 */
export function partitionRemoteSessionsByProject(
	localProjects: readonly WorkspaceProject[],
	sections: readonly SecondaryHostSection[],
	bindings: readonly ProjectLocationBinding[],
): {
	inlineByProjectRoot: Record<string, InlineRemoteSessionItem[]>;
	remainingSections: SecondaryHostSection[];
} {
	const inlineByProjectRoot: Record<string, InlineRemoteSessionItem[]> = {};
	const remainingSections: SecondaryHostSection[] = [];

	const matchProjectRoot = (hostId: string, hostKind: ConnectionTargetKind, sessionCwd: string): string | null => {
		const normCwd = normalizeAnyPath(sessionCwd);
		if (!normCwd) return null;
		// 1) Explicit ProjectLocationBinding match (authoritative cross-host setup).
		for (const project of localProjects) {
			const binding = findProjectBinding(bindings, project.name, hostId);
			if (binding && normalizeAnyPath(binding.path) === normCwd) {
				return project.root;
			}
		}
		// 2) Exact or Windows <-> /mnt/<drive> path match for WSL.
		for (const project of localProjects) {
			const roots = [project.root, ...project.additionalDirs];
			for (const root of roots) {
				if (directoriesEqual(sessionCwd, root)) return project.root;
				if (hostKind === "wsl") {
					const wslMount = windowsDriveToWslMount(root);
					if (wslMount && normalizeAnyPath(wslMount) === normCwd) return project.root;
				}
			}
		}
		return null;
	};

	for (const section of sections) {
		const leftGroups: SecondaryHostProjectGroup[] = [];
		const leftOrphans: CachedHostSession[] = [];
		const allSessions = [...section.groups.flatMap(g => g.sessions), ...section.orphanSessions];
		const matchedIds = new Set<string>();
		for (const session of allSessions) {
			const root = matchProjectRoot(section.hostId, section.kind, session.cwd);
			if (!root) continue;
			matchedIds.add(session.id);
			let bucket = inlineByProjectRoot[root];
			if (!bucket) {
				bucket = [];
				inlineByProjectRoot[root] = bucket;
			}
			bucket.push({
				hostId: section.hostId,
				hostLabel: section.label,
				hostKind: section.kind,
				session,
			});
		}
		for (const group of section.groups) {
			const unmatched = group.sessions.filter(s => !matchedIds.has(s.id));
			const rootMatched = matchProjectRoot(section.hostId, section.kind, group.project.root) !== null;
			// Hide remote project groups already represented by a matching local logical project.
			if (rootMatched && unmatched.length === 0) continue;
			if (unmatched.length > 0 || group.project.kind !== "implicit") {
				if (group.sessions.length === 0 || unmatched.length > 0) {
					leftGroups.push({ project: group.project, sessions: unmatched });
				}
			}
		}
		for (const orphan of section.orphanSessions) {
			if (!matchedIds.has(orphan.id)) leftOrphans.push(orphan);
		}
		remainingSections.push({
			...section,
			groups: leftGroups,
			orphanSessions: leftOrphans,
		});
	}

	for (const items of Object.values(inlineByProjectRoot)) {
		items.sort((a, b) => b.session.updatedAt - a.session.updatedAt);
	}

	return { inlineByProjectRoot, remainingSections };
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
