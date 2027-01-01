import type { WorkspaceProject } from "@musepi/pi-wire";
import type { SessionListNode } from "../session-list-types";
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
const MAX_CACHED_CHILDREN_PER_NODE = 64;
const MAX_CACHED_SESSION_DEPTH = 8;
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
	/** Parent session id for nested child sessions (advisor, subagent, fork). */
	parentId?: string | null;
	/** True when this session is a subagent transcript under a parent session. */
	subagent?: boolean;
	/** True when this session is a read-only advisor transcript under a parent session. */
	advisor?: boolean;
	/** Subagent definition name (e.g. `sonic`). */
	agentName?: string;
	/** Nested child sessions (advisor transcripts, subagent runs, forked branches). */
	children?: CachedHostSession[];
}

/** Minimal `session.list` row shape needed to enrich a remote `session.tree`. */
export interface RemoteSessionListMeta {
	id: string;
	title?: string;
	cwd?: string;
	timestamp?: string;
	updatedAt?: number | string;
	working?: boolean;
	paused?: boolean;
	status?: CachedHostSession["status"];
	subagent?: boolean;
	advisor?: boolean;
	agentRole?: { id?: string } | null;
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

function normalizeCachedSession(raw: unknown, depth: number): CachedHostSession | null {
	if (depth > MAX_CACHED_SESSION_DEPTH || !raw || typeof raw !== "object") return null;
	const s = raw as Partial<CachedHostSession>;
	if (typeof s.id !== "string" || !s.id || typeof s.cwd !== "string") return null;
	const children = Array.isArray(s.children)
		? s.children
				.map(child => normalizeCachedSession(child, depth + 1))
				.filter((child): child is CachedHostSession => child !== null)
				.slice(0, MAX_CACHED_CHILDREN_PER_NODE)
		: [];
	return {
		id: s.id,
		label: typeof s.label === "string" ? s.label : s.advisor ? "" : s.id,
		cwd: s.cwd,
		updatedAt: typeof s.updatedAt === "number" ? s.updatedAt : 0,
		...(s.working ? { working: true } : {}),
		...(s.paused ? { paused: true } : {}),
		...(s.status ? { status: s.status } : {}),
		...(typeof s.parentId === "string" && s.parentId ? { parentId: s.parentId } : {}),
		...(s.subagent ? { subagent: true } : {}),
		...(s.advisor ? { advisor: true } : {}),
		...(typeof s.agentName === "string" && s.agentName ? { agentName: s.agentName } : {}),
		...(children.length > 0 ? { children } : {}),
	};
}

function serializeCachedSession(s: CachedHostSession, depth: number): CachedHostSession {
	const children =
		depth < MAX_CACHED_SESSION_DEPTH && Array.isArray(s.children) && s.children.length > 0
			? s.children.slice(0, MAX_CACHED_CHILDREN_PER_NODE).map(child => serializeCachedSession(child, depth + 1))
			: [];
	return {
		id: s.id,
		label: s.label,
		cwd: s.cwd,
		updatedAt: s.updatedAt,
		...(s.paused ? { paused: true } : {}),
		...(s.status ? { status: s.status } : {}),
		...(typeof s.parentId === "string" && s.parentId ? { parentId: s.parentId } : {}),
		...(s.subagent ? { subagent: true } : {}),
		...(s.advisor ? { advisor: true } : {}),
		...(typeof s.agentName === "string" && s.agentName ? { agentName: s.agentName } : {}),
		...(children.length > 0 ? { children } : {}),
	};
}

function isBotOrGroupRole(role: { id?: string } | null | undefined): boolean {
	return role?.id === "bot" || role?.id === "group";
}

/**
 * Build multi-host sidebar `CachedHostSession[]` from a daemon's `session.tree`
 * enriched with `session.list` metadata so remote/WSL workbench sessions keep
 * their nested advisor, subagent, and forked child sessions. Falls back to flat
 * `session.list` roots when `session.tree` is unavailable or empty.
 */
export function buildCachedHostSessionsFromTree(
	tree: readonly SessionListNode[] | null | undefined,
	rows: readonly RemoteSessionListMeta[] | null | undefined,
): CachedHostSession[] {
	const metaById = new Map<string, RemoteSessionListMeta>();
	for (const row of rows ?? []) {
		if (row?.id) metaById.set(row.id, row);
	}
	if (tree && tree.length > 0) {
		const mapNode = (
			node: SessionListNode,
			parentId: string | null,
			parentCwd: string,
			depth: number,
		): CachedHostSession | null => {
			const id = node.entry.id;
			const meta = metaById.get(id);
			if (isBotOrGroupRole(meta?.agentRole)) return null;
			const advisor = node.entry.advisor === true || meta?.advisor === true;
			const subagent = node.entry.subagent === true || meta?.subagent === true;
			const cwd = meta?.cwd ?? parentCwd;
			const rawLabel = meta?.title?.trim() || node.entry.label?.trim() || node.label?.trim() || "";
			const label = rawLabel || (advisor ? "" : id.slice(0, 8));
			const updatedAt =
				typeof meta?.updatedAt === "number"
					? meta.updatedAt
					: Date.parse(
							(typeof meta?.updatedAt === "string" ? meta.updatedAt : undefined) ??
								meta?.timestamp ??
								node.entry.updatedAt ??
								node.entry.timestamp ??
								"",
						) || 0;
			const resolvedParentId = node.entry.parentId ?? parentId;
			const children =
				depth < MAX_CACHED_SESSION_DEPTH && Array.isArray(node.children) && node.children.length > 0
					? node.children
							.map(child => mapNode(child, id, cwd, depth + 1))
							.filter((child): child is CachedHostSession => child !== null)
							.slice(0, MAX_CACHED_CHILDREN_PER_NODE)
					: [];
			return {
				id,
				label,
				cwd,
				updatedAt,
				...(meta?.working ? { working: true } : {}),
				...(meta?.paused ? { paused: true } : {}),
				...(meta?.status ? { status: meta.status } : {}),
				...(resolvedParentId ? { parentId: resolvedParentId } : {}),
				...(subagent ? { subagent: true } : {}),
				...(advisor ? { advisor: true } : {}),
				...(node.entry.agentName ? { agentName: node.entry.agentName } : {}),
				...(children.length > 0 ? { children } : {}),
			};
		};
		const out: CachedHostSession[] = [];
		for (const root of tree) {
			if (out.length >= MAX_CACHED_SESSIONS_PER_HOST) break;
			const mapped = mapNode(root, null, "", 0);
			if (mapped) out.push(mapped);
		}
		return out;
	}
	return (rows ?? [])
		.filter(r => !r.subagent && !r.advisor && !isBotOrGroupRole(r.agentRole))
		.slice(0, MAX_CACHED_SESSIONS_PER_HOST)
		.map(r => ({
			id: r.id,
			label: r.title?.trim() || r.id.slice(0, 8),
			cwd: r.cwd ?? "",
			updatedAt:
				typeof r.updatedAt === "number"
					? r.updatedAt
					: Date.parse((typeof r.updatedAt === "string" ? r.updatedAt : undefined) ?? r.timestamp ?? "") || 0,
			...(r.working ? { working: true } : {}),
			...(r.paused ? { paused: true } : {}),
			...(r.status ? { status: r.status } : {}),
		}));
}

/** Find a session (root or nested child) across all cached host snapshots. */
export function findCachedSessionInMultiHostIndex(
	index: MultiHostIndex,
	sessionId: string,
): { hostId: string; session: CachedHostSession; parent: CachedHostSession | null } | null {
	if (!sessionId) return null;
	const walk = (
		list: readonly CachedHostSession[],
		parent: CachedHostSession | null,
		hostId: string,
	): { hostId: string; session: CachedHostSession; parent: CachedHostSession | null } | null => {
		for (const session of list) {
			if (session.id === sessionId) return { hostId, session, parent };
			if (session.children && session.children.length > 0) {
				const found = walk(session.children, session, hostId);
				if (found) return found;
			}
		}
		return null;
	};
	for (const [hostId, snap] of Object.entries(index)) {
		const found = walk(snap.sessions, null, hostId);
		if (found) return found;
	}
	return null;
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
						.map(s => normalizeCachedSession(s, 0))
						.filter((s): s is CachedHostSession => s !== null)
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
				sessions: entry.sessions.slice(0, MAX_CACHED_SESSIONS_PER_HOST).map(s => serializeCachedSession(s, 0)),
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

function canonicalWslForm(rawPath: string): string {
	const asWsl = windowsDriveToWslMount(rawPath);
	return normalizeAnyPath(asWsl ?? rawPath);
}

function pathsEquivalentAcrossWsl(a: string, b: string): boolean {
	if (directoriesEqual(a, b)) return true;
	const normA = canonicalWslForm(a);
	const normB = canonicalWslForm(b);
	return Boolean(normA && normB && normA === normB);
}

function isSubPathAcrossWsl(child: string, parent: string): boolean {
	const normChild = canonicalWslForm(child);
	const normParent = canonicalWslForm(parent);
	if (!normChild || !normParent || normChild === normParent) return false;
	return normChild.startsWith(`${normParent}/`);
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

	const matchProjectRoot = (hostId: string, _hostKind: ConnectionTargetKind, sessionCwd: string): string | null => {
		const normCwd = normalizeAnyPath(sessionCwd);
		if (!normCwd) return null;
		// 1) Explicit ProjectLocationBinding match (authoritative cross-host setup).
		for (const project of localProjects) {
			const binding = findProjectBinding(bindings, project.name, hostId);
			if (binding && normalizeAnyPath(binding.path) === normCwd) {
				return project.root;
			}
		}
		// 2) Exact or bidirectional Windows <-> /mnt/<drive> path match (works whether active host is Windows or WSL).
		for (const project of localProjects) {
			const roots = [project.root, ...project.additionalDirs];
			for (const root of roots) {
				if (pathsEquivalentAcrossWsl(sessionCwd, root)) return project.root;
			}
		}
		// 3) Deepest subdirectory match across Windows <-> /mnt/<drive> so monorepo subpackage sessions
		// merge into their parent logical project instead of falling into orphan/secondary lists.
		let bestRoot: string | null = null;
		let bestLen = -1;
		for (const project of localProjects) {
			const roots = [project.root, ...project.additionalDirs];
			for (const root of roots) {
				if (isSubPathAcrossWsl(sessionCwd, root)) {
					const len = canonicalWslForm(root).length;
					if (len > bestLen) {
						bestLen = len;
						bestRoot = project.root;
					}
				}
			}
		}
		return bestRoot;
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
