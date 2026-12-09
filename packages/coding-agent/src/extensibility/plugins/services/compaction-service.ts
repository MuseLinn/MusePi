/**
 * `compaction` as a Cordis service — the plugin-facing part of the compaction policy surface.
 *
 * It carries the two seams a plugin contributes: a threshold strategy and a method provider.
 * Each is registered in a process-wide registry with a disposer, so the service ties that
 * disposer to the calling plugin's fiber — unloading the plugin removes its contribution
 * rather than leaving a stale entry in the policy.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { CompactionMethodProvider } from "../../../session/compaction-method-provider";
import { registerCompactionMethodProvider as registerMethod } from "../../../session/compaction-method-provider";
import type { CompactionThresholdStrategy } from "../../../session/compaction-threshold-strategy";
import { registerCompactionThresholdStrategy as registerThresholdStrategy } from "../../../session/compaction-threshold-strategy";

/** The `compaction` service a plugin resolves. */
export class CompactionService extends Service {
	constructor(ctx: Context) {
		super(ctx, "compaction");
	}

	/** Contribute a threshold strategy; it is removed when the plugin unloads. */
	registerThresholdStrategy(strategy: CompactionThresholdStrategy): () => void {
		const dispose = registerThresholdStrategy(strategy);
		let released = false;
		const release = () => {
			if (released) return;
			released = true;
			dispose();
		};
		this.ctx.effect(() => release, `compaction threshold strategy ${strategy.id}`);
		return release;
	}

	/** Contribute a method provider; it is removed when the plugin unloads. */
	registerMethodProvider(provider: CompactionMethodProvider): () => void {
		const dispose = registerMethod(provider);
		this.ctx.effect(() => dispose, `compaction method ${provider.id}`);
		return dispose;
	}
}
