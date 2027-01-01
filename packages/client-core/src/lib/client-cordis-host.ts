/**
 * Browser-side `@deepseek-ai/cordis` host for MusePi client plugins.
 *
 * Owns the client root `Context` and mounts the `slots` Cordis `Service` so
 * client UI plugins (`tool.call.toolview`, `tool.call.images`, and any named
 * UI slot hosted by `SlotComponentHost`) participate in real Cordis dependency
 * resolution (`provide` / `inject`), `ctx.plugin()`, `ctx.effect()`, and
 * cascading fiber disposal.
 */
import { Context, type Fiber, type Plugin, Service } from "@deepseek-ai/cordis";
import { slotKindOf } from "@musepi/collab-proto/extension-slots";
import type { ComponentType } from "react";
import type { ImageGalleryItem } from "../tool-render/models/image-search-model";
import type { ToolRenderer } from "../tool-render/types";
import {
	ClientI18nService,
	type ClientI18nServiceApi,
	ClientRpcService,
	type ClientRpcServiceApi,
	ClientThemeService,
	type ClientThemeServiceApi,
} from "./client-cordis-services";
import type { RpcClient } from "./rpc";
import { mergeListSeatEntries } from "./slot-core";

export {
	ClientI18nService,
	ClientRpcService,
	ClientThemeService,
	type ClientI18nServiceApi,
	type ClientRpcServiceApi,
	type ClientThemeServiceApi,
};

export type ToolSlotDisposer = () => void;

export interface ToolImageGalleryProps {
	readonly items: readonly ImageGalleryItem[];
	readonly emptyText: string;
	readonly mediaTitle: string;
	readonly openImageLabel: string;
	readonly untitledLabel: string;
	readonly formatMatchPercent?: (percent: number) => string;
}

export type ToolImageGalleryComponent = ComponentType<ToolImageGalleryProps>;

export type ToolViewSlotDescriptor = {
	readonly name: "tool.call.toolview";
	readonly key: string;
};

export type ToolImagesSlotDescriptor = {
	readonly name: "tool.call.images";
};

/** Descriptor for contributing a live React component to any named UI slot. */
export interface ClientUISlotDescriptor {
	readonly name: string;
	/** Dispatch key for `keyed` slots (e.g. `sidebar.panel.*`, `settings.section`, `main`). */
	readonly key?: string;
	/** Addressable entry id within a `list` slot (later registration with same id replaces earlier). */
	readonly id?: string;
	/** Ascending render order within a `list` / `single` slot. */
	readonly order?: number;
	/** Optional plugin/extension identifier for diagnostics & error boundaries. */
	readonly extensionId?: string;
	/** Optional display label for diagnostics. */
	readonly label?: string;
}

// biome-ignore lint/suspicious/noExplicitAny: UI slot components accept varied host-specific prop bags.
export type ClientUISlotComponent = ComponentType<any>;

export interface ClientUISlotContribution {
	readonly owner: number;
	readonly slot: string;
	readonly key?: string;
	readonly id?: string;
	readonly order?: number;
	readonly extensionId: string;
	readonly label?: string;
	readonly component: ClientUISlotComponent;
}

export type ClientToolSlotName = "tool.call.toolview" | "tool.call.images" | (string & {});

export type ClientToolSlotInjectFactory = () =>
	Generator<ToolSlotDisposer, void, unknown> | ToolSlotDisposer | readonly ToolSlotDisposer[] | undefined | void;

export interface ClientToolSlotService {
	register(descriptor: ToolViewSlotDescriptor, renderer: ToolRenderer): ToolSlotDisposer;
	register(descriptor: ToolImagesSlotDescriptor, gallery: ToolImageGalleryComponent): ToolSlotDisposer;
	register(descriptor: ClientUISlotDescriptor, component: ClientUISlotComponent): ToolSlotDisposer;
	inject(slotName: ClientToolSlotName, factory: ClientToolSlotInjectFactory): ToolSlotDisposer;
}

declare module "@deepseek-ai/cordis" {
	interface Context {
		slots: ClientToolSlotService;
	}
}

type ToolViewBinder = (key: string, renderer: ToolRenderer) => ToolSlotDisposer;

let toolViewBinder: ToolViewBinder | null = null;
const pendingToolViewRegistrations: Array<{
	key: string;
	renderer: ToolRenderer;
	released: boolean;
	innerRelease?: ToolSlotDisposer;
}> = [];

/** Bound by `tool-render/registry.ts` so `tool.call.toolview` shares its keyed slot stack. */
export function bindToolViewSlotRegistrar(binder: ToolViewBinder): void {
	toolViewBinder = binder;
	for (const entry of pendingToolViewRegistrations) {
		if (!entry.released && !entry.innerRelease) {
			entry.innerRelease = binder(entry.key, entry.renderer);
		}
	}
	pendingToolViewRegistrations.length = 0;
}

let imageGalleryOwnerSeq = 0;
const imageGalleryStack: Array<{
	component: ToolImageGalleryComponent;
	owner: number;
}> = [];

/** Resolve the currently active `tool.call.images` gallery component, if any. */
export function resolveToolImageGallerySlot(): ToolImageGalleryComponent | null {
	const top = imageGalleryStack[imageGalleryStack.length - 1];
	return top ? top.component : null;
}

function registerToolImageGallerySlot(component: ToolImageGalleryComponent): ToolSlotDisposer {
	const entry = { component, owner: ++imageGalleryOwnerSeq };
	imageGalleryStack.push(entry);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const index = imageGalleryStack.indexOf(entry);
		if (index >= 0) imageGalleryStack.splice(index, 1);
	};
}

function registerToolViewViaSlot(key: string, renderer: ToolRenderer): ToolSlotDisposer {
	if (toolViewBinder) {
		return toolViewBinder(key, renderer);
	}
	const pending: {
		key: string;
		renderer: ToolRenderer;
		released: boolean;
		innerRelease?: ToolSlotDisposer;
	} = { key, renderer, released: false };
	pendingToolViewRegistrations.push(pending);
	return () => {
		if (pending.released) return;
		pending.released = true;
		pending.innerRelease?.();
	};
}

// ── Reactive browser UI slot contributions (hosted by SlotComponentHost) ────

let uiSlotOwnerSeq = 0;
let uiSlotVersion = 0;
const uiSlotEntries: ClientUISlotContribution[] = [];
const uiSlotListeners = new Set<() => void>();

function notifyUISlotListeners(): void {
	uiSlotVersion += 1;
	for (const listener of uiSlotListeners) listener();
}

/** Subscribe to client-side Cordis UI slot changes (for `useSyncExternalStore`). */
export function subscribeClientUISlots(listener: () => void): () => void {
	uiSlotListeners.add(listener);
	return () => {
		uiSlotListeners.delete(listener);
	};
}

/** Monotonic snapshot version of client-side Cordis UI slot registrations. */
export function getClientUISlotVersion(): number {
	return uiSlotVersion;
}

/**
 * Select active client-side Cordis UI contributions for `slot` (and optional
 * `entryKey` for `keyed` slots), applying the same `single` / `keyed` / `list`
 * election rules as `slot-core.ts`.
 */
export function resolveClientUISlotContributions(slot: string, entryKey?: string): readonly ClientUISlotContribution[] {
	const matching = uiSlotEntries
		.filter(entry => entry.slot === slot)
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.owner - b.owner);
	if (matching.length === 0) return [];
	const kind = slotKindOf(slot);
	if (kind === "keyed") {
		if (entryKey === undefined) return mergeListSeatEntries(matching);
		return matching.filter(entry => entry.key === entryKey).slice(-1);
	}
	if (kind === "single") {
		return matching.slice(-1);
	}
	return mergeListSeatEntries(matching);
}

function registerClientUISlot(descriptor: ClientUISlotDescriptor, component: ClientUISlotComponent): ToolSlotDisposer {
	const owner = ++uiSlotOwnerSeq;
	const entry: ClientUISlotContribution = {
		owner,
		slot: descriptor.name,
		...(descriptor.key !== undefined ? { key: descriptor.key } : {}),
		...(descriptor.id !== undefined ? { id: descriptor.id } : {}),
		...(descriptor.order !== undefined ? { order: descriptor.order } : {}),
		extensionId: descriptor.extensionId ?? `cordis:${descriptor.name}#${owner}`,
		...(descriptor.label !== undefined ? { label: descriptor.label } : {}),
		component,
	};
	uiSlotEntries.push(entry);
	notifyUISlotListeners();
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const index = uiSlotEntries.indexOf(entry);
		if (index >= 0) {
			uiSlotEntries.splice(index, 1);
			notifyUISlotListeners();
		}
	};
}

function collectDisposers(result: ReturnType<ClientToolSlotInjectFactory>): ToolSlotDisposer[] {
	if (!result) return [];
	if (typeof result === "function") return [result];
	if (Array.isArray(result)) return result.filter((fn): fn is ToolSlotDisposer => typeof fn === "function");
	if (typeof (result as Generator<ToolSlotDisposer>).next === "function") {
		const disposers: ToolSlotDisposer[] = [];
		for (const item of result as Generator<ToolSlotDisposer>) {
			if (typeof item === "function") disposers.push(item);
		}
		return disposers;
	}
	return [];
}

let activeSyncDisposerCollector: ((dispose: ToolSlotDisposer) => void) | null = null;

/**
 * Cordis `Service` exposing `ctx.slots` to browser plugins.
 *
 * Every `register()` and `inject()` call attaches its disposer to the caller's
 * Cordis fiber (`this.ctx.effect(...)`), so disposing a plugin's fiber
 * automatically reclaims all slots it contributed without manual tracking.
 */
export class ClientToolSlotsService extends Service implements ClientToolSlotService {
	constructor(ctx: Context) {
		super(ctx, "slots");
	}

	register(descriptor: ToolViewSlotDescriptor, renderer: ToolRenderer): ToolSlotDisposer;
	register(descriptor: ToolImagesSlotDescriptor, gallery: ToolImageGalleryComponent): ToolSlotDisposer;
	register(descriptor: ClientUISlotDescriptor, component: ClientUISlotComponent): ToolSlotDisposer;
	register(
		descriptor: ToolViewSlotDescriptor | ToolImagesSlotDescriptor | ClientUISlotDescriptor,
		target: ToolRenderer | ToolImageGalleryComponent | ClientUISlotComponent,
	): ToolSlotDisposer {
		let rawDispose: ToolSlotDisposer;
		if (descriptor.name === "tool.call.images") {
			rawDispose = registerToolImageGallerySlot(target as ToolImageGalleryComponent);
		} else if (descriptor.name === "tool.call.toolview") {
			rawDispose = registerToolViewViaSlot((descriptor as ToolViewSlotDescriptor).key, target as ToolRenderer);
		} else {
			rawDispose = registerClientUISlot(descriptor as ClientUISlotDescriptor, target as ClientUISlotComponent);
		}
		const dispose = this.ctx.effect(() => rawDispose);
		activeSyncDisposerCollector?.(dispose);
		return dispose;
	}

	inject(_slotName: ClientToolSlotName, factory: ClientToolSlotInjectFactory): ToolSlotDisposer {
		const disposers = collectDisposers(factory());
		const dispose = this.ctx.effect(() => () => {
			for (let i = disposers.length - 1; i >= 0; i -= 1) {
				disposers[i]!();
			}
		});
		activeSyncDisposerCollector?.(dispose);
		return dispose;
	}
}

/**
 * Create an isolated Cordis browser root with core platform services
 * (`slots`, `i18n`, `theme`, `rpc`) mounted synchronously.
 */
export function createClientCordisHost(): Context {
	const root = new Context();
	new ClientToolSlotsService(root);
	new ClientI18nService(root);
	new ClientThemeService(root);
	new ClientRpcService(root);
	return root;
}

/** Bind the active daemon `RpcClient` onto the shared browser Cordis root's `rpc` service. */
export function bindClientCordisRpc(client: RpcClient | null): ToolSlotDisposer {
	return getClientCordisRoot().rpc.bind(client);
}

let sharedRoot: Context | null = null;

/** Singleton browser Cordis root `Context` (lazily initialized on first use). */
export function getClientCordisRoot(): Context {
	sharedRoot ??= createClientCordisHost();
	return sharedRoot;
}

/**
 * Mount a Cordis plugin asynchronously on the shared browser root via
 * `root.plugin()`, returning the live Cordis `Fiber` (which is also awaitable
 * and exposes `fiber.dispose()`).
 */
export function mountClientCordisPlugin<T = unknown>(plugin: Plugin<T>, config?: T): Fiber & PromiseLike<Fiber> {
	const root = getClientCordisRoot();
	return root.plugin(plugin as never, config as never);
}

/**
 * Execute a slot-contributing callback synchronously inside a Cordis
 * `ctx.effect()` scope on the shared browser root.
 *
 * Every `ctx.slots.register()` / `ctx.slots.inject()` call made during `apply`
 * is automatically collected as a child effect of this scope and disposed
 * synchronously when the returned disposer runs.
 */
export function mountClientSlotEffect(name: string, apply: (ctx: Context) => void): ToolSlotDisposer {
	const root = getClientCordisRoot();
	const collected: ToolSlotDisposer[] = [];
	const rollbackCollected = (): void => {
		for (let i = collected.length - 1; i >= 0; i -= 1) {
			collected[i]!();
		}
		collected.length = 0;
	};
	const disposeEffect = root.effect(() => {
		const scopedCtx = root.extend();
		const prev = activeSyncDisposerCollector;
		activeSyncDisposerCollector = d => collected.push(d);
		try {
			apply(scopedCtx);
		} catch (error) {
			rollbackCollected();
			throw error;
		} finally {
			activeSyncDisposerCollector = prev;
		}
		return rollbackCollected;
	}, name);
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		disposeEffect();
	};
}

export interface ClientModuleScopeContext {
	readonly cordis: Context;
	readonly slots: ClientToolSlotService;
	readonly signal: AbortSignal;
	effect(dispose: () => void, label?: string): void;
}

/**
 * Create a per-mount Cordis effect scope for compiled UI extension modules
 * (`SlotComponentMount`'s `apply(ctx)`).
 *
 * Teardown aborts `signal`, runs user `ctx.effect()` disposers in reverse
 * order, and reclaims any `ctx.slots` registrations made during `apply`.
 */
export function mountClientModuleScope(
	name: string,
	setup: (scope: ClientModuleScopeContext) => void,
): ToolSlotDisposer {
	const controller = new AbortController();
	const userDisposers: Array<() => void> = [];
	const runUserDisposers = (): void => {
		for (let i = userDisposers.length - 1; i >= 0; i -= 1) {
			userDisposers[i]?.();
		}
		userDisposers.length = 0;
	};
	let disposeSlotScope: ToolSlotDisposer;
	try {
		disposeSlotScope = mountClientSlotEffect(name, cordis => {
			setup({
				cordis,
				slots: cordis.slots,
				signal: controller.signal,
				effect(dispose, label) {
					void label;
					userDisposers.push(dispose);
				},
			});
		});
	} catch (error) {
		controller.abort();
		runUserDisposers();
		throw error;
	}
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		controller.abort();
		runUserDisposers();
		disposeSlotScope();
	};
}
