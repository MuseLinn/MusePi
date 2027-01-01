/**
 * Client-side UI extension loader built on MusePi's real browser Cordis host.
 *
 * Modeled after ds-bot's `ui-plugin-loader.js` + `plugin-runtime.js`:
 * - **Single FIFO async queue** (`queueTail`): full manifest/registry syncs and
 *   targeted single-plugin retries serialize cleanly and never race or cancel
 *   each other.
 * - **Per-page lazy activation**: descriptors declaring `pages` stay `idle`
 *   until a matching page is entered via `enterPage()` / `useClientPluginPage()`,
 *   and optionally unload on leave (`unloadOnLeave: true`).
 * - **Per-plugin error isolation & targeted retry**: each plugin runs in its
 *   own `mountClientModuleScope` on the browser Cordis root; a load or `apply`
 *   failure rolls back only that plugin and exposes an isolated `retry(id)`
 *   with cache-busted module reload while healthy siblings stay mounted.
 */
import { useCallback, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { bustArtifactUrl, importCompiledModule, invalidateCompiledModule } from "./artifact-module";
import { type ClientModuleScopeContext, mountClientModuleScope } from "./client-cordis-host";

export type ClientExtensionStatus = "idle" | "loading" | "active" | "error";

export type ClientExtensionKind = "toolview" | "slot" | "cordis" | "esm";

export type ClientExtensionApply = (
	scope: ClientModuleScopeContext,
) => void | (() => void) | Promise<void | (() => void)>;

export type ClientExtensionLoadedModule =
	| ClientExtensionApply
	| {
			readonly apply?: ClientExtensionApply;
			readonly default?: unknown;
	  };

export interface ClientExtensionLoadContext {
	readonly attempt: number;
	readonly epoch: number;
	readonly bust: (url: string) => string;
	readonly signal: AbortSignal;
}

export interface ClientExtensionDescriptor {
	readonly id: string;
	readonly name?: string;
	readonly kind?: ClientExtensionKind;
	readonly url?: string;
	readonly code?: string;
	readonly contentHash?: string;
	/** Page identifiers that activate this plugin; empty/omitted means eager. */
	readonly pages?: readonly string[];
	/** When true, deactivate back to `idle` once all declared `pages` leave. */
	readonly unloadOnLeave?: boolean;
	/** Pre-existing compile or manifest error (enters `error` state without loading). */
	readonly error?: string;
	/** Custom async module/factory loader; defaults to `importCompiledModule`. */
	readonly load?: (ctx: ClientExtensionLoadContext) => Promise<ClientExtensionLoadedModule>;
	/** Direct synchronous or async `apply(scope)` entry when no external module needs fetching. */
	readonly apply?: ClientExtensionApply;
}

export interface ClientExtensionSnapshot {
	readonly id: string;
	readonly name: string;
	readonly scope: string;
	readonly kind: ClientExtensionKind;
	readonly pages: readonly string[];
	readonly status: ClientExtensionStatus;
	readonly error: string | null;
	readonly retryCount: number;
	readonly epoch: number;
}

export interface ClientExtensionLoaderSnapshot {
	readonly plugins: readonly ClientExtensionSnapshot[];
	readonly activePages: readonly string[];
	readonly error: string | null;
}

export interface ClientExtensionSyncOptions {
	/** Logical owner slice (e.g. `"toolviews"`, `"external"`) so distinct callers diff independently. */
	readonly scope?: string;
	/** Bump epoch and force-reload every descriptor in this sync. */
	readonly forceReload?: boolean;
	/** Targeted sync/retry for a single plugin id; healthy siblings stay mounted untouched. */
	readonly onlyId?: string | null;
}

export interface ClientExtensionLoaderOptions {
	/** Optional custom module importer (primarily for tests or alternative transports). */
	readonly importer?: (
		artifact: { code?: string; url?: string },
		options?: { attempt?: number; forceReload?: boolean },
	) => Promise<unknown>;
	/** Optional hook invoked whenever a plugin transitions into `error`. */
	readonly onPluginError?: (snapshot: ClientExtensionSnapshot, error: unknown) => void;
	/** Optional hook invoked whenever a plugin recovers to `active`. */
	readonly onPluginActive?: (snapshot: ClientExtensionSnapshot) => void;
}

interface InternalPluginEntry {
	readonly id: string;
	readonly name: string;
	readonly scope: string;
	readonly kind: ClientExtensionKind;
	readonly pages: readonly string[];
	readonly unloadOnLeave: boolean;
	descriptor: ClientExtensionDescriptor;
	signature: string;
	status: ClientExtensionStatus;
	error: string | null;
	retryCount: number;
	epoch: number;
	everOpened: boolean;
	generation: number;
	disposed: boolean;
	loadedApply: ClientExtensionApply | null;
	teardown: (() => void) | null;
	loadAbort: AbortController | null;
}

const useIsomorphicLayoutEffect =
	typeof window !== "undefined" && typeof document !== "undefined" ? useLayoutEffect : useEffect;

function normalizePages(pages: readonly string[] | undefined): readonly string[] {
	if (!Array.isArray(pages) || pages.length === 0) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of pages) {
		if (typeof raw !== "string") continue;
		const trimmed = raw.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return Object.freeze(out);
}

function errorMessageOf(error: unknown): string {
	if (error instanceof Error && error.message.trim().length > 0) return error.message;
	return String(error);
}

function computeDescriptorSignature(desc: ClientExtensionDescriptor, epoch: number): string {
	return JSON.stringify({
		epoch,
		id: desc.id,
		name: desc.name ?? desc.id,
		kind: desc.kind ?? "esm",
		url: desc.url ?? null,
		code: desc.code ?? null,
		contentHash: desc.contentHash ?? null,
		pages: normalizePages(desc.pages),
		unloadOnLeave: desc.unloadOnLeave === true,
		error: desc.error ?? null,
		hasLoad: typeof desc.load === "function",
		hasApply: typeof desc.apply === "function",
	});
}

function extractApplyFunction(loaded: unknown, pluginId: string): ClientExtensionApply {
	if (typeof loaded === "function") {
		return loaded as ClientExtensionApply;
	}
	if (loaded && typeof loaded === "object") {
		const record = loaded as { apply?: unknown; default?: unknown };
		if (typeof record.apply === "function") {
			return record.apply as ClientExtensionApply;
		}
		if (typeof record.default === "function") {
			return record.default as ClientExtensionApply;
		}
	}
	throw new TypeError(`Client extension "${pluginId}" did not export an apply function`);
}

export interface ClientExtensionLoader {
	/** Synchronize a list of descriptors through the single FIFO queue. */
	sync(
		descriptors: readonly ClientExtensionDescriptor[],
		options?: ClientExtensionSyncOptions,
	): Promise<ClientExtensionLoaderSnapshot>;
	/** Fetch descriptors via an async manifest provider and sync them through the single FIFO queue. */
	syncFromManifest(
		fetcher: () => Promise<readonly ClientExtensionDescriptor[]>,
		options?: ClientExtensionSyncOptions,
	): Promise<ClientExtensionLoaderSnapshot>;
	/** Retry one failed (or forced) plugin in isolation with cache-busted reload. */
	retry(id: string, options?: { force?: boolean }): Promise<boolean>;
	/** Re-activate/reload all plugins (or a single `onlyId`) through the FIFO queue. */
	reload(options?: { onlyId?: string | null; scope?: string }): Promise<ClientExtensionLoaderSnapshot>;
	/** Mark a page active (ref-counted); returns an idempotent disposer for page leave. */
	enterPage(page: string): () => void;
	/** Replace the active page set atomically. */
	setPages(pages: readonly string[]): void;
	/** Current active page identifiers. */
	activePages(): readonly string[];
	/** Current immutable loader snapshot (compatible with `useSyncExternalStore`). */
	getSnapshot(): ClientExtensionLoaderSnapshot;
	/** Subscribe to snapshot changes. */
	subscribe(listener: () => void): () => void;
	/** Dispose all mounted plugins, clear active pages, and invalidate in-flight work. */
	reset(): void;
}

export function createClientExtensionLoader(options: ClientExtensionLoaderOptions = {}): ClientExtensionLoader {
	const importer = options.importer ?? importCompiledModule;
	const entries = new Map<string, InternalPluginEntry>();
	const pluginEpochs = new Map<string, number>();
	const pageCounts = new Map<string, number>();
	const activePagesSet = new Set<string>();
	const listeners = new Set<() => void>();

	// Single FIFO async queue so full syncs and targeted retries never race or cancel each other.
	let queueTail: Promise<void> = Promise.resolve();
	let resetGeneration = 0;
	let loaderError: string | null = null;
	let snapshot: ClientExtensionLoaderSnapshot = Object.freeze({
		plugins: Object.freeze([]),
		activePages: Object.freeze([]),
		error: null,
	});

	const snapshotEntry = (entry: InternalPluginEntry): ClientExtensionSnapshot =>
		Object.freeze({
			id: entry.id,
			name: entry.name,
			scope: entry.scope,
			kind: entry.kind,
			pages: entry.pages,
			status: entry.status,
			error: entry.error,
			retryCount: entry.retryCount,
			epoch: entry.epoch,
		});

	const emit = (): void => {
		snapshot = Object.freeze({
			plugins: Object.freeze(Array.from(entries.values(), snapshotEntry)),
			activePages: Object.freeze(Array.from(activePagesSet)),
			error: loaderError,
		});
		for (const listener of Array.from(listeners)) {
			try {
				listener();
			} catch {
				// Listener failure must never disrupt plugin reconciliation.
			}
		}
	};

	const pageReadyFor = (entry: InternalPluginEntry): boolean =>
		entry.pages.length === 0 ||
		entry.pages.some(page => activePagesSet.has(page)) ||
		(entry.everOpened && !entry.unloadOnLeave);

	const runTeardown = (entry: InternalPluginEntry): void => {
		entry.loadAbort?.abort();
		entry.loadAbort = null;
		const teardown = entry.teardown;
		entry.teardown = null;
		if (!teardown) return;
		try {
			teardown();
		} catch (error) {
			console.error(`[client-extension-loader] plugin "${entry.id}" teardown failed`, error);
		}
	};

	const deactivateEntry = (
		entry: InternalPluginEntry,
		nextStatus: ClientExtensionStatus,
		errorMessage: string | null,
	): void => {
		entry.generation += 1;
		runTeardown(entry);
		entry.status = nextStatus;
		entry.error = errorMessage;
	};

	const failEntry = (entry: InternalPluginEntry, error: unknown): void => {
		const message = errorMessageOf(error);
		entry.loadedApply = null;
		deactivateEntry(entry, "error", message);
		emit();
		options.onPluginError?.(snapshotEntry(entry), error);
	};

	const executeApply = async (
		entry: InternalPluginEntry,
		gen: number,
		myGen: number,
		applyFn: ClientExtensionApply,
	): Promise<void> => {
		if (entry.disposed || entry.generation !== gen || myGen !== resetGeneration) return;
		const applyState: {
			asyncOutcome: Promise<void | (() => void)> | null;
			scopeRef: ClientModuleScopeContext | null;
		} = { asyncOutcome: null, scopeRef: null };
		try {
			entry.teardown = mountClientModuleScope(`ext:${entry.id}`, scope => {
				applyState.scopeRef = scope;
				const outcome = applyFn(scope);
				if (typeof outcome === "function") {
					scope.effect(outcome, `return:${entry.id}`);
				} else if (outcome !== null && outcome !== undefined && typeof outcome.then === "function") {
					applyState.asyncOutcome = Promise.resolve(outcome);
				}
			});
		} catch (error) {
			// Roll back any partial Cordis slot/effect registrations before marking failed.
			failEntry(entry, error);
			return;
		}
		if (applyState.asyncOutcome) {
			try {
				const resolved = await applyState.asyncOutcome;
				if (entry.disposed || entry.generation !== gen || myGen !== resetGeneration) {
					if (typeof resolved === "function") {
						try {
							resolved();
						} catch {
							// Stale disposer after supersede/dispose.
						}
					}
					return;
				}
				if (typeof resolved === "function") {
					applyState.scopeRef?.effect(resolved, `async-return:${entry.id}`);
				}
			} catch (error) {
				if (entry.disposed || entry.generation !== gen || myGen !== resetGeneration) return;
				failEntry(entry, error);
				return;
			}
		}
		if (entry.disposed || entry.generation !== gen || myGen !== resetGeneration) return;
		entry.status = "active";
		entry.error = null;
		emit();
		options.onPluginActive?.(snapshotEntry(entry));
	};

	const activateEntry = async (entry: InternalPluginEntry, myGen: number): Promise<void> => {
		if (entry.disposed || myGen !== resetGeneration) return;
		if (entry.status === "active" || entry.status === "loading" || entry.status === "error") return;
		if (!pageReadyFor(entry)) return;

		entry.everOpened = true;
		const gen = ++entry.generation;

		const manifestError = entry.descriptor.error?.trim();
		if (manifestError) {
			failEntry(entry, new Error(manifestError));
			return;
		}

		const cachedApply = entry.descriptor.apply ?? entry.loadedApply;
		if (typeof cachedApply === "function") {
			await executeApply(entry, gen, myGen, cachedApply);
			return;
		}

		if (!entry.descriptor.load && !entry.descriptor.url && !entry.descriptor.code) {
			failEntry(entry, new Error(`Client extension "${entry.id}" has no apply, load, url, or code entry`));
			return;
		}

		const abort = new AbortController();
		entry.loadAbort = abort;
		entry.status = "loading";
		entry.error = null;
		emit();

		const attempt = entry.retryCount;
		const epoch = entry.epoch;
		const bust = (targetUrl: string): string => {
			const versioned = epoch > 0 ? `${targetUrl}${targetUrl.includes("?") ? "&" : "?"}v=${epoch}` : targetUrl;
			return bustArtifactUrl(versioned, attempt);
		};

		try {
			const loaded = entry.descriptor.load
				? await entry.descriptor.load({ attempt, epoch, bust, signal: abort.signal })
				: await importer(
						{ url: entry.descriptor.url, code: entry.descriptor.code },
						{ attempt: attempt + epoch, forceReload: attempt > 0 || epoch > 0 },
					);
			if (entry.disposed || entry.generation !== gen || myGen !== resetGeneration) return;
			entry.loadAbort = null;
			const applyFn = extractApplyFunction(loaded, entry.id);
			entry.loadedApply = applyFn;
			if (!pageReadyFor(entry)) {
				entry.status = "idle";
				emit();
				return;
			}
			await executeApply(entry, gen, myGen, applyFn);
		} catch (error) {
			if (entry.disposed || entry.generation !== gen || myGen !== resetGeneration) return;
			failEntry(entry, error);
		}
	};

	const reconcilePages = (): void => {
		const myGen = resetGeneration;
		let changed = false;
		const toActivate: InternalPluginEntry[] = [];
		for (const entry of Array.from(entries.values())) {
			if (entry.disposed) continue;
			if (entry.status === "active" && !pageReadyFor(entry)) {
				deactivateEntry(entry, "idle", null);
				changed = true;
			} else if (entry.status === "idle" && pageReadyFor(entry)) {
				toActivate.push(entry);
			}
		}
		if (changed) emit();
		for (const entry of toActivate) {
			void activateEntry(entry, myGen);
		}
	};

	const registerEntry = (
		desc: ClientExtensionDescriptor,
		scope: string,
		epoch: number,
		retryCount: number,
	): InternalPluginEntry => {
		const pages = normalizePages(desc.pages);
		const manifestError = desc.error?.trim() || null;
		const entry: InternalPluginEntry = {
			id: desc.id.trim(),
			name: desc.name?.trim() || desc.id.trim(),
			scope,
			kind: desc.kind ?? "esm",
			pages,
			unloadOnLeave: desc.unloadOnLeave === true,
			descriptor: desc,
			signature: computeDescriptorSignature(desc, epoch),
			status: manifestError ? "error" : "idle",
			error: manifestError,
			retryCount,
			epoch,
			everOpened: pages.length === 0,
			generation: 0,
			disposed: false,
			loadedApply: null,
			teardown: null,
			loadAbort: null,
		};
		entries.set(entry.id, entry);
		return entry;
	};

	const disposeEntry = (entry: InternalPluginEntry): void => {
		if (entry.disposed) return;
		entry.disposed = true;
		deactivateEntry(entry, "idle", null);
		if (entries.get(entry.id) === entry) {
			entries.delete(entry.id);
		}
	};

	const enqueue = <T>(work: (myGen: number) => Promise<T>): Promise<T> => {
		const myGen = resetGeneration;
		const task = queueTail.then(
			() => work(myGen),
			() => work(myGen),
		);
		queueTail = task.then(
			() => undefined,
			() => undefined,
		);
		return task;
	};

	const applySyncBatch = async (
		incoming: readonly ClientExtensionDescriptor[],
		syncOptions: ClientExtensionSyncOptions,
		myGen: number,
	): Promise<ClientExtensionLoaderSnapshot> => {
		if (myGen !== resetGeneration) return snapshot;
		const scope = syncOptions.scope?.trim() || "default";
		const forceReload = syncOptions.forceReload === true;
		const targetId =
			typeof syncOptions.onlyId === "string" && syncOptions.onlyId.trim() !== "" ? syncOptions.onlyId.trim() : null;

		if (targetId !== null) {
			const match = incoming.find(desc => desc && desc.id.trim() === targetId);
			const prev = entries.get(targetId);
			if (!match) {
				if (prev) disposeEntry(prev);
				pluginEpochs.delete(targetId);
				emit();
				return snapshot;
			}
			const nextEpoch = (pluginEpochs.get(targetId) ?? 0) + 1;
			const nextRetryCount = (prev?.retryCount ?? 0) + 1;
			pluginEpochs.set(targetId, nextEpoch);
			if (prev) disposeEntry(prev);
			invalidateCompiledModule({ url: match.url, code: match.code });
			const entry = registerEntry(match, scope, nextEpoch, nextRetryCount);
			emit();
			await activateEntry(entry, myGen);
			return snapshot;
		}

		const nextIds = new Set<string>();
		const toActivate: InternalPluginEntry[] = [];

		for (const desc of incoming) {
			if (!desc || typeof desc.id !== "string" || desc.id.trim() === "") continue;
			const id = desc.id.trim();
			nextIds.add(id);
			const prevEpoch = pluginEpochs.get(id) ?? 0;
			const epoch = forceReload ? prevEpoch + 1 : prevEpoch;
			if (forceReload) pluginEpochs.set(id, epoch);
			const sig = computeDescriptorSignature(desc, epoch);
			const prev = entries.get(id);
			if (prev && prev.scope === scope && prev.signature === sig) {
				continue;
			}
			const carryRetry = prev?.retryCount ?? 0;
			if (prev) disposeEntry(prev);
			if (forceReload) {
				invalidateCompiledModule({ url: desc.url, code: desc.code });
			}
			const entry = registerEntry(desc, scope, epoch, carryRetry);
			toActivate.push(entry);
		}

		for (const entry of Array.from(entries.values())) {
			if (entry.scope === scope && !nextIds.has(entry.id)) {
				disposeEntry(entry);
				pluginEpochs.delete(entry.id);
			}
		}

		emit();
		for (const entry of toActivate) {
			if (myGen !== resetGeneration) return snapshot;
			await activateEntry(entry, myGen);
		}
		return snapshot;
	};

	const sync = (
		descriptors: readonly ClientExtensionDescriptor[],
		syncOptions: ClientExtensionSyncOptions = {},
	): Promise<ClientExtensionLoaderSnapshot> =>
		enqueue(async myGen => {
			if (myGen !== resetGeneration) return snapshot;
			loaderError = null;
			return applySyncBatch(descriptors, syncOptions, myGen);
		});

	const syncFromManifest = (
		fetcher: () => Promise<readonly ClientExtensionDescriptor[]>,
		syncOptions: ClientExtensionSyncOptions = {},
	): Promise<ClientExtensionLoaderSnapshot> =>
		enqueue(async myGen => {
			if (myGen !== resetGeneration) return snapshot;
			try {
				const descriptors = await fetcher();
				if (myGen !== resetGeneration) return snapshot;
				loaderError = null;
				return await applySyncBatch(Array.isArray(descriptors) ? descriptors : [], syncOptions, myGen);
			} catch (error) {
				if (myGen !== resetGeneration) return snapshot;
				loaderError = errorMessageOf(error);
				emit();
				return snapshot;
			}
		});

	const retry = (id: string, retryOptions: { force?: boolean } = {}): Promise<boolean> =>
		enqueue(async myGen => {
			if (myGen !== resetGeneration) return false;
			const targetId = id.trim();
			const entry = entries.get(targetId);
			if (!entry || entry.disposed) return false;
			if (entry.status !== "error" && retryOptions.force !== true) return false;

			const nextEpoch = (pluginEpochs.get(targetId) ?? entry.epoch) + 1;
			pluginEpochs.set(targetId, nextEpoch);
			deactivateEntry(entry, "idle", null);
			entry.loadedApply = null;
			entry.epoch = nextEpoch;
			entry.retryCount += 1;
			entry.signature = computeDescriptorSignature(entry.descriptor, nextEpoch);
			invalidateCompiledModule({ url: entry.descriptor.url, code: entry.descriptor.code });
			emit();

			await activateEntry(entry, myGen);
			return !entry.disposed && (entry.status === "active" || (!pageReadyFor(entry) && entry.status === "idle"));
		});

	const reload = (
		reloadOptions: { onlyId?: string | null; scope?: string } = {},
	): Promise<ClientExtensionLoaderSnapshot> =>
		enqueue(async myGen => {
			if (myGen !== resetGeneration) return snapshot;
			const targetId =
				typeof reloadOptions.onlyId === "string" && reloadOptions.onlyId.trim() !== ""
					? reloadOptions.onlyId.trim()
					: null;
			const scopeFilter = reloadOptions.scope?.trim() || null;

			const targets = targetId
				? [entries.get(targetId)].filter((e): e is InternalPluginEntry => e !== undefined && !e.disposed)
				: Array.from(entries.values()).filter(
						e => !e.disposed && (scopeFilter === null || e.scope === scopeFilter),
					);

			for (const entry of targets) {
				if (myGen !== resetGeneration) return snapshot;
				const nextEpoch = (pluginEpochs.get(entry.id) ?? entry.epoch) + 1;
				pluginEpochs.set(entry.id, nextEpoch);
				deactivateEntry(entry, "idle", null);
				entry.loadedApply = null;
				entry.epoch = nextEpoch;
				entry.retryCount += 1;
				entry.signature = computeDescriptorSignature(entry.descriptor, nextEpoch);
				invalidateCompiledModule({ url: entry.descriptor.url, code: entry.descriptor.code });
			}
			emit();

			for (const entry of targets) {
				if (myGen !== resetGeneration) return snapshot;
				await activateEntry(entry, myGen);
			}
			return snapshot;
		});

	const enterPage = (page: string): (() => void) => {
		const key = page.trim();
		if (!key) return () => {};
		const nextCount = (pageCounts.get(key) ?? 0) + 1;
		pageCounts.set(key, nextCount);
		if (nextCount === 1) {
			activePagesSet.add(key);
			emit();
			reconcilePages();
		}
		let left = false;
		return () => {
			if (left) return;
			left = true;
			const remaining = (pageCounts.get(key) ?? 1) - 1;
			if (remaining <= 0) {
				pageCounts.delete(key);
				activePagesSet.delete(key);
				emit();
				reconcilePages();
			} else {
				pageCounts.set(key, remaining);
			}
		};
	};

	const setPages = (pages: readonly string[]): void => {
		pageCounts.clear();
		activePagesSet.clear();
		for (const raw of pages) {
			const key = raw.trim();
			if (!key) continue;
			pageCounts.set(key, 1);
			activePagesSet.add(key);
		}
		emit();
		reconcilePages();
	};

	const reset = (): void => {
		resetGeneration += 1;
		loaderError = null;
		for (const entry of Array.from(entries.values()).reverse()) {
			disposeEntry(entry);
		}
		entries.clear();
		pluginEpochs.clear();
		pageCounts.clear();
		activePagesSet.clear();
		emit();
	};

	return {
		sync,
		syncFromManifest,
		retry,
		reload,
		enterPage,
		setPages,
		activePages: () => Object.freeze(Array.from(activePagesSet)),
		getSnapshot: () => snapshot,
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		reset,
	};
}

/** Shared singleton client extension loader for the browser Cordis host. */
export const clientExtensionLoader: ClientExtensionLoader = createClientExtensionLoader();

/** Subscribe to the live client extension loader snapshot (status, errors, active pages). */
export function useClientExtensionLoader(
	loader: ClientExtensionLoader = clientExtensionLoader,
): ClientExtensionLoaderSnapshot {
	const subscribe = useCallback((listener: () => void) => loader.subscribe(listener), [loader]);
	const getSnapshot = useCallback(() => loader.getSnapshot(), [loader]);
	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribe to one specific client extension's status/error/retryCount. */
export function useClientExtensionStatus(
	id: string,
	loader: ClientExtensionLoader = clientExtensionLoader,
): ClientExtensionSnapshot | null {
	const snapshot = useClientExtensionLoader(loader);
	return snapshot.plugins.find(plugin => plugin.id === id) ?? null;
}

/** Declare that `page` is currently mounted so page-scoped extensions lazily activate. */
export function useClientPluginPage(
	page: string | null | undefined,
	active = true,
	loader: ClientExtensionLoader = clientExtensionLoader,
): void {
	useIsomorphicLayoutEffect(() => {
		if (!active || !page) return undefined;
		return loader.enterPage(page);
	}, [loader, page, active]);
}

/** Mark a page active on the shared client extension loader. */
export function enterClientPluginPage(page: string): () => void {
	return clientExtensionLoader.enterPage(page);
}

/** Retry one failed client extension in isolation on the shared loader. */
export function retryClientExtension(id: string, options?: { force?: boolean }): Promise<boolean> {
	return clientExtensionLoader.retry(id, options);
}

/** Sync client extension descriptors on the shared loader through its FIFO queue. */
export function syncClientExtensions(
	descriptors: readonly ClientExtensionDescriptor[],
	options?: ClientExtensionSyncOptions,
): Promise<ClientExtensionLoaderSnapshot> {
	return clientExtensionLoader.sync(descriptors, options);
}
