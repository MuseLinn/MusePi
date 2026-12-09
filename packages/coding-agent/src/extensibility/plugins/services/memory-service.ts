/**
 * `memory` as a Cordis service: where a plugin REGISTERS a memory backend.
 *
 * The backend itself is a plugin package — `plugins/prompt/memory-musemem` registers the
 * Musemem implementation and its own setting through `ctx.memory`. That split is the point:
 * the service is the registration seam, and the implementation is swappable.
 *
 * dsh has no memory-backend concept (its `memory.ts` files are in-memory test doubles), so the
 * name is MusePi's own rather than borrowed. What IS borrowed is the shape: a plugin reaches
 * the capability as `ctx.memory` on the real Cordis context, like `ctx.tools`.
 *
 * No caller attribution here, unlike `tools`: providers are keyed by backend id globally, so a
 * second plugin claiming the same id is refused outright rather than needing to know whose it
 * was. The disposer is still tied to the fiber, so unloading a plugin unregisters its backend.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { MemoryBackendProvider } from "../../../memory-backend/providers";
import { registerMemoryBackendProvider } from "../../../memory-backend/providers";

/** The `memory` service a plugin resolves. */
export class MemoryService extends Service {
	constructor(ctx: Context) {
		super(ctx, "memory");
	}

	/**
	 * Register a backend implementation.
	 *
	 * The disposer is registered with the calling fiber, so a plugin that unloads takes its
	 * backend with it — and a replacement mount finds the id free rather than colliding with a
	 * provider nobody will ever call again.
	 */
	registerBackendProvider(provider: MemoryBackendProvider): () => void {
		const dispose = registerMemoryBackendProvider(provider);
		this.ctx.effect(() => () => dispose(), `memory-backend:${provider.id}`);
		return dispose;
	}
}

export default MemoryService;
