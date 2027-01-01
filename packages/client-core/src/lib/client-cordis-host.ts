/**
 * Browser-side `@deepseek-ai/cordis` host for MusePi client plugins.
 *
 * Owns the client root `Context` and mounts the `slots` Cordis `Service` so
 * client UI plugins (starting with `tool.call.toolview` and `tool.call.images`)
 * participate in real Cordis dependency resolution (`provide` / `inject`),
 * `ctx.plugin()`, `ctx.effect()`, and cascading fiber disposal.
 */
import { Context, type Fiber, type Plugin, Service } from "@deepseek-ai/cordis";
import type { ComponentType } from "react";
import type { ImageGalleryItem } from "../tool-render/models/image-search-model";
import type { ToolRenderer } from "../tool-render/types";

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

export type ClientToolSlotName = "tool.call.toolview" | "tool.call.images";

export type ClientToolSlotInjectFactory = () =>
	Generator<ToolSlotDisposer, void, unknown> | ToolSlotDisposer | readonly ToolSlotDisposer[] | undefined | void;

export interface ClientToolSlotService {
	register(descriptor: ToolViewSlotDescriptor, renderer: ToolRenderer): ToolSlotDisposer;
	register(descriptor: ToolImagesSlotDescriptor, gallery: ToolImageGalleryComponent): ToolSlotDisposer;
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
	register(
		descriptor: ToolViewSlotDescriptor | ToolImagesSlotDescriptor,
		target: ToolRenderer | ToolImageGalleryComponent,
	): ToolSlotDisposer {
		const rawDispose =
			descriptor.name === "tool.call.images"
				? registerToolImageGallerySlot(target as ToolImageGalleryComponent)
				: registerToolViewViaSlot(descriptor.key, target as ToolRenderer);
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

/** Create an isolated Cordis browser root with `slots` mounted synchronously. */
export function createClientCordisHost(): Context {
	const root = new Context();
	new ClientToolSlotsService(root);
	return root;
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
	const disposeEffect = root.effect(() => {
		const scopedCtx = root.extend();
		const prev = activeSyncDisposerCollector;
		activeSyncDisposerCollector = d => collected.push(d);
		try {
			apply(scopedCtx);
		} finally {
			activeSyncDisposerCollector = prev;
		}
		return () => {
			for (let i = collected.length - 1; i >= 0; i -= 1) {
				collected[i]!();
			}
			collected.length = 0;
		};
	}, name);
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		disposeEffect();
	};
}
