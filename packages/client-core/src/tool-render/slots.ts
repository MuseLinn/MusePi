/**
 * Client tool-view & image-gallery slot façade backed by the real browser
 * `@deepseek-ai/cordis` host (`client-cordis-host.ts`).
 */
import type { Context, Plugin } from "@deepseek-ai/cordis";
import {
	bindToolViewSlotRegistrar,
	type ClientToolSlotInjectFactory,
	type ClientToolSlotName,
	type ClientToolSlotService,
	ClientToolSlotsService,
	createClientCordisHost,
	getClientCordisRoot,
	mountClientCordisPlugin,
	mountClientSlotEffect,
	resolveToolImageGallerySlot,
	type ToolImageGalleryComponent,
	type ToolImageGalleryProps,
	type ToolImagesSlotDescriptor,
	type ToolSlotDisposer,
	type ToolViewSlotDescriptor,
} from "../lib/client-cordis-host";

export {
	bindToolViewSlotRegistrar,
	ClientToolSlotsService,
	createClientCordisHost,
	getClientCordisRoot,
	mountClientCordisPlugin,
	mountClientSlotEffect,
	resolveToolImageGallerySlot,
};
export type {
	ClientToolSlotInjectFactory,
	ClientToolSlotName,
	ClientToolSlotService,
	ToolImageGalleryComponent,
	ToolImageGalleryProps,
	ToolImagesSlotDescriptor,
	ToolSlotDisposer,
	ToolViewSlotDescriptor,
};

export interface ClientToolViewPluginContext {
	readonly slots: ClientToolSlotService;
}

export interface ClientToolViewPlugin {
	readonly name: string;
	readonly inject: readonly string[];
	apply(ctx: Context): void;
}

/** Convenience accessor to the root Cordis `slots` service. */
export function getToolSlots(): ClientToolSlotService {
	return getClientCordisRoot().slots;
}

/**
 * Mount a Cordis client toolview plugin on the shared browser Cordis root.
 *
 * When all declared `inject` services are already provided on the root
 * (e.g. `["slots"]`), runs synchronously inside a Cordis `ctx.effect()` scope
 * so first-frame React renders and SSR/HTML exports see the renderer immediately.
 * Otherwise delegates to `root.plugin()` for deferred Cordis dependency
 * resolution. Returns an idempotent disposer that reclaims all contributed slots.
 */
export function mountClientToolViewPlugin(plugin: ClientToolViewPlugin | Plugin): ToolSlotDisposer {
	const root = getClientCordisRoot();
	if (typeof plugin === "object" && plugin !== null && "apply" in plugin && typeof plugin.apply === "function") {
		const deps = Array.isArray(plugin.inject) ? plugin.inject : [];
		const allReady = deps.every(dep => root.get(dep as never) !== undefined);
		if (allReady) {
			return mountClientSlotEffect(plugin.name ?? "toolview-plugin", ctx => {
				plugin.apply(ctx, undefined);
			});
		}
	}
	const fiber = mountClientCordisPlugin(plugin as Plugin);
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		void fiber.dispose();
	};
}
