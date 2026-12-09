/**
 * `compaction` as a Cordis service — the plugin-facing part of the compaction policy surface.
 *
 * Today that is one thing: a threshold strategy a plugin contributes, which the compactor
 * consults in priority order. The strategy is registered in a process-wide registry with a
 * disposer, so the service ties that disposer to the calling plugin's fiber — unloading the
 * plugin removes its strategy rather than leaving a stale threshold in the policy.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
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
}
