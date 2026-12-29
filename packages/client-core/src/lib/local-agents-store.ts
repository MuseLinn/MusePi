/**
 * Headless local-agent catalog store (`localAgents.list` / `localAgents.refresh`).
 *
 * Framework-agnostic: zero React imports. Shares one normalized catalog,
 * in-flight request dedup, stale-response sequence guard, bounded single
 * model-list retry, and `localStorage` cold-start cache per `RpcClient` across
 * Workbench switcher, Workbench model capsule, Bot mode pickers, and Settings.
 */

export const LOCAL_AGENTS_CACHE_KEY = "musepi-gui-local-agents-cache-v1";
const LOCAL_AGENTS_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Minimal RPC surface required by the local-agents catalog controller. */
export interface LocalAgentsRpc {
	request<T>(method: string, params?: unknown): Promise<T>;
}

/** Raw row wire shape accepted from `localAgents.list` / `localAgents.refresh`. */
export interface RawLocalAgentRow {
	id: string;
	name: string;
	kind: string;
	command?: string;
	version?: string;
	versionUnknown?: boolean;
	detected?: boolean;
	signedIn?: boolean | null;
	loginState?: boolean | null;
	drivable?: boolean;
	driver?: string;
	custom?: boolean;
	badge?: { glyph: string; ink: string };
	signIn?: string;
	loginFlow?: string;
	logoutGuided?: boolean;
	accountLabel?: string;
	profileId?: string;
	profileName?: string;
	models?: Array<string | { id: string; label?: string }>;
	defaultModel?: { id: string; label?: string };
	modelsSource?: string;
	modelsCapable?: boolean;
	supportsQuota?: boolean;
	installOrigin?: "system" | "managed";
	installSpec?: { canManagedInstall: boolean; command?: string; unixCommand?: string; docsUrl?: string };
}

/** Normalized local-agent row shared by all Workbench, Bot, and Settings views. */
export interface LocalAgentRow {
	id: string;
	name: string;
	kind: string;
	command?: string;
	version?: string;
	versionUnknown?: boolean;
	detected: boolean;
	signedIn: boolean | null;
	loginState: boolean | null;
	drivable: boolean;
	driver?: string;
	custom?: boolean;
	badge?: { glyph: string; ink: string };
	signIn?: string;
	loginFlow?: string;
	logoutGuided?: boolean;
	accountLabel?: string;
	profileId?: string;
	profileName?: string;
	models?: Array<string | { id: string; label?: string }>;
	defaultModel?: { id: string; label?: string };
	modelsSource?: string;
	modelsCapable?: boolean;
	supportsQuota?: boolean;
	installOrigin?: "system" | "managed";
	installSpec?: { canManagedInstall: boolean; command?: string; unixCommand?: string; docsUrl?: string };
}

export interface LocalAgentsSnapshot {
	readonly rows: LocalAgentRow[];
	/** True once a live RPC request (success or failure) has settled for this RPC client. */
	readonly loaded: boolean;
	readonly loading: boolean;
	readonly refreshing: boolean;
	readonly error: string | null;
	/** True when `rows` currently came from `localStorage` cold-start hydration. */
	readonly fromPersistence: boolean;
}

export interface LocalAgentsLoadOptions {
	/** Force `localAgents.refresh` instead of `localAgents.list`. */
	refresh?: boolean;
	/**
	 * When a cached `localAgents.list` response reports a drivable,
	 * model-capable row with zero enumerated models, issue one bounded
	 * `localAgents.refresh` follow-up per controller cycle.
	 */
	retryEmptyModels?: boolean;
	/** Disable reading/writing `localStorage` for this call (defaults to true). */
	persist?: boolean;
}

export interface LocalAgentsController {
	subscribe(listener: () => void): () => void;
	getSnapshot(): LocalAgentsSnapshot;
	load(opts?: LocalAgentsLoadOptions): Promise<LocalAgentsSnapshot>;
	resetModelRetry(): void;
}

const controllersByRpc = new WeakMap<LocalAgentsRpc, LocalAgentsController>();
const cacheScopesByRpc = new WeakMap<LocalAgentsRpc, string | null>();

/**
 * Scope the `localStorage` cold-start cache for one `RpcClient` instance.
 *
 * - `undefined` (default / unregistered local daemon): uses `LOCAL_AGENTS_CACHE_KEY`.
 * - Non-empty string (remote/WSL host id): uses `${LOCAL_AGENTS_CACHE_KEY}:${scope}`.
 * - `null`: disables `localStorage` read/write entirely for that client.
 */
export function setLocalAgentsCacheScope(rpc: LocalAgentsRpc, scope: string | null | undefined): void {
	if (scope === undefined) {
		cacheScopesByRpc.delete(rpc);
	} else {
		cacheScopesByRpc.set(rpc, scope);
	}
}

function cacheKeyForRpc(rpc: LocalAgentsRpc): string | null {
	if (!cacheScopesByRpc.has(rpc)) return LOCAL_AGENTS_CACHE_KEY;
	const scope = cacheScopesByRpc.get(rpc);
	if (scope === null || scope === undefined) return null;
	const trimmed = scope.trim();
	return trimmed ? `${LOCAL_AGENTS_CACHE_KEY}:${trimmed}` : null;
}

export function normalizeLocalAgentRow(row: RawLocalAgentRow): LocalAgentRow {
	const detected = row.detected ?? Boolean(row.command);
	const authState = row.signedIn !== undefined ? row.signedIn : (row.loginState ?? null);
	const drivable =
		row.drivable ?? (row.driver !== "none" && (row.kind === "acp" || row.kind === "codex" || row.kind === "claude"));
	return {
		id: row.id,
		name: row.name,
		kind: row.kind,
		command: row.command,
		version: row.version,
		versionUnknown: row.versionUnknown,
		detected,
		signedIn: authState,
		loginState: authState,
		drivable,
		driver: row.driver,
		custom: row.custom,
		badge: row.badge,
		signIn: row.signIn,
		loginFlow: row.loginFlow,
		logoutGuided: row.logoutGuided,
		accountLabel: row.accountLabel,
		profileId: row.profileId,
		profileName: row.profileName,
		models: row.models,
		defaultModel: row.defaultModel,
		modelsSource: row.modelsSource,
		modelsCapable: row.modelsCapable,
		supportsQuota: row.supportsQuota,
		installOrigin: row.installOrigin,
		installSpec: row.installSpec,
	};
}

function readPersistedRows(cacheKey: string | null): LocalAgentRow[] | null {
	if (!cacheKey || typeof window === "undefined") return null;
	try {
		const raw = window.localStorage.getItem(cacheKey);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as { at?: unknown; rows?: unknown };
		if (
			typeof parsed?.at !== "number" ||
			Date.now() - parsed.at > LOCAL_AGENTS_CACHE_MAX_AGE_MS ||
			!Array.isArray(parsed.rows) ||
			parsed.rows.length === 0
		) {
			return null;
		}
		return parsed.rows.map(item => normalizeLocalAgentRow(item as RawLocalAgentRow));
	} catch {
		return null;
	}
}

function writePersistedRows(cacheKey: string | null, rows: LocalAgentRow[]): void {
	if (!cacheKey || typeof window === "undefined") return;
	try {
		if (rows.length === 0) {
			window.localStorage.removeItem(cacheKey);
		} else {
			window.localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), rows }));
		}
	} catch {
		// Ignore quota / storage-disabled environments.
	}
}

function hasMissingModels(rows: readonly LocalAgentRow[]): boolean {
	return rows.some(row => row.drivable === true && row.modelsCapable === true && (row.models?.length ?? 0) === 0);
}

function createLocalAgentsController(rpc: LocalAgentsRpc): LocalAgentsController {
	const cacheKey = cacheKeyForRpc(rpc);
	const persisted = readPersistedRows(cacheKey);
	let snapshot: LocalAgentsSnapshot = {
		rows: persisted ?? [],
		loaded: false,
		loading: false,
		refreshing: false,
		error: null,
		fromPersistence: persisted !== null,
	};
	const listeners = new Set<() => void>();
	let seq = 0;
	let inflightList: Promise<LocalAgentsSnapshot> | null = null;
	let retriedEmptyModels = false;

	const emit = (next: LocalAgentsSnapshot): void => {
		snapshot = next;
		for (const listener of listeners) listener();
	};

	const runRefreshFollowUp = async (parentSeq: number, persist: boolean): Promise<void> => {
		try {
			const refreshed = await rpc.request<RawLocalAgentRow[]>("localAgents.refresh", {});
			if (parentSeq !== seq || !Array.isArray(refreshed)) return;
			const nextRows = refreshed.map(normalizeLocalAgentRow);
			if (persist) writePersistedRows(cacheKey, nextRows);
			emit({
				rows: nextRows,
				loaded: true,
				loading: false,
				refreshing: false,
				error: null,
				fromPersistence: false,
			});
		} catch {
			// Leave the settled list snapshot intact if the bounded retry fails.
		}
	};

	const load = (opts?: LocalAgentsLoadOptions): Promise<LocalAgentsSnapshot> => {
		const refresh = opts?.refresh === true;
		const retryEmptyModels = opts?.retryEmptyModels === true;
		const persist = opts?.persist !== false;

		if (!refresh && inflightList) return inflightList;
		const mySeq = ++seq;
		emit({
			...snapshot,
			loading: refresh ? snapshot.loading : true,
			refreshing: refresh ? true : snapshot.refreshing,
			error: null,
		});

		let run: Promise<LocalAgentsSnapshot> | undefined;
		run = (async () => {
			try {
				const raw = await rpc.request<RawLocalAgentRow[]>(refresh ? "localAgents.refresh" : "localAgents.list", {});
				if (mySeq !== seq) return snapshot;
				if (Array.isArray(raw)) {
					const nextRows = raw.map(normalizeLocalAgentRow);
					if (persist) writePersistedRows(cacheKey, nextRows);
					emit({
						rows: nextRows,
						loaded: true,
						loading: false,
						refreshing: false,
						error: null,
						fromPersistence: false,
					});
					if (!refresh && retryEmptyModels && !retriedEmptyModels && hasMissingModels(nextRows)) {
						retriedEmptyModels = true;
						await runRefreshFollowUp(mySeq, persist);
					}
				} else {
					emit({
						...snapshot,
						loaded: true,
						loading: false,
						refreshing: false,
						error: null,
					});
				}
			} catch (err) {
				if (mySeq === seq) {
					emit({
						...snapshot,
						loaded: true,
						loading: false,
						refreshing: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			} finally {
				if (!refresh && inflightList === run) {
					inflightList = null;
				}
			}
			return snapshot;
		})();

		if (!refresh) inflightList = run;
		return run;
	};

	return {
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getSnapshot(): LocalAgentsSnapshot {
			return snapshot;
		},
		load,
		resetModelRetry(): void {
			retriedEmptyModels = false;
		},
	};
}

/** Return the shared headless local-agents controller for one `RpcClient`. */
export function getLocalAgentsController(rpc: LocalAgentsRpc): LocalAgentsController {
	let controller = controllersByRpc.get(rpc);
	if (!controller) {
		controller = createLocalAgentsController(rpc);
		controllersByRpc.set(rpc, controller);
	}
	return controller;
}
