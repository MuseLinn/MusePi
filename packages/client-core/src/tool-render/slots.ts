/**
 * Client-side Cordis-compatible slot host for tool views (`tool.call.toolview`)
 * and tool image galleries (`tool.call.images`).
 *
 * Business toolview modules register through `ctx.slots.inject(...)` and
 * `ctx.slots.register(...)` (supporting generator functions yielding disposers),
 * and every mounted plugin returns a disposer that cleanly restores previous
 * slot occupants on unload.
 */
import type { ComponentType } from "react";
import type { ImageGalleryItem } from "./models/image-search-model";
import type { ToolRenderer } from "./types";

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
	Generator<ToolSlotDisposer, void, unknown> | ToolSlotDisposer | readonly ToolSlotDisposer[] | undefined;

export interface ClientToolSlotService {
	register(descriptor: ToolViewSlotDescriptor, renderer: ToolRenderer): ToolSlotDisposer;
	register(descriptor: ToolImagesSlotDescriptor, gallery: ToolImageGalleryComponent): ToolSlotDisposer;
	inject(slotName: ClientToolSlotName, factory: ClientToolSlotInjectFactory): ToolSlotDisposer;
}

export interface ClientToolViewPluginContext {
	readonly slots: ClientToolSlotService;
}

export interface ClientToolViewPlugin {
	readonly name: string;
	readonly inject: readonly ["slots"];
	apply(ctx: ClientToolViewPluginContext): ToolSlotDisposer | undefined;
}

type ToolViewBinder = (key: string, renderer: ToolRenderer) => ToolSlotDisposer;

let toolViewBinder: ToolViewBinder | null = null;
const pendingToolViewRegistrations: Array<{
	key: string;
	renderer: ToolRenderer;
	released: boolean;
	innerRelease?: ToolSlotDisposer;
}> = [];

/** Bound by `registry.ts` so `tool.call.toolview` registrations share its keyed slot table. */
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
const imageGalleryStack: Array<{ component: ToolImageGalleryComponent; owner: number }> = [];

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

/** Singleton client tool-view slot service (`tool.call.toolview` & `tool.call.images`). */
export const toolSlots: ClientToolSlotService = {
	register(
		descriptor: ToolViewSlotDescriptor | ToolImagesSlotDescriptor,
		target: ToolRenderer | ToolImageGalleryComponent,
	): ToolSlotDisposer {
		if (descriptor.name === "tool.call.images") {
			return registerToolImageGallerySlot(target as ToolImageGalleryComponent);
		}
		return registerToolViewViaSlot(descriptor.key, target as ToolRenderer);
	},

	inject(_slotName: ClientToolSlotName, factory: ClientToolSlotInjectFactory): ToolSlotDisposer {
		const disposers = collectDisposers(factory());
		let released = false;
		return () => {
			if (released) return;
			released = true;
			for (let i = disposers.length - 1; i >= 0; i -= 1) {
				disposers[i]!();
			}
		};
	},
};

/**
 * Mount a Cordis-shaped client toolview plugin against `toolSlots`.
 * Returns a disposer that releases every slot contributed during `apply(ctx)`.
 */
export function mountClientToolViewPlugin(plugin: ClientToolViewPlugin): ToolSlotDisposer {
	const tracked: ToolSlotDisposer[] = [];
	const scopedSlots: ClientToolSlotService = {
		register(
			descriptor: ToolViewSlotDescriptor | ToolImagesSlotDescriptor,
			target: ToolRenderer | ToolImageGalleryComponent,
		): ToolSlotDisposer {
			const dispose =
				descriptor.name === "tool.call.images"
					? toolSlots.register(descriptor, target as ToolImageGalleryComponent)
					: toolSlots.register(descriptor, target as ToolRenderer);
			tracked.push(dispose);
			return dispose;
		},
		inject(slotName: ClientToolSlotName, factory: ClientToolSlotInjectFactory): ToolSlotDisposer {
			const dispose = toolSlots.inject(slotName, factory);
			tracked.push(dispose);
			return dispose;
		},
	};

	const returned = plugin.apply({ slots: scopedSlots });
	if (typeof returned === "function") {
		tracked.push(returned);
	}

	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		for (let i = tracked.length - 1; i >= 0; i -= 1) {
			tracked[i]!();
		}
	};
}
