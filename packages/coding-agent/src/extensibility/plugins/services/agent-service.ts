/**
 * `agent` as a Cordis service — the agent knobs a plugin adjusts.
 *
 * Model, thinking level, service tier and session name were flat façade verbs
 * that delegated to the shared runtime. They are read/write actions rather than
 * registrations, so they live on their own seam instead of stretching
 * `sessionActions` (which is the session's message surface).
 *
 * Every call goes to the shared runtime the plugin's fiber carries, so a native
 * plugin and a Track B extension drive the same agent.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ThinkingLevel } from "@musepi/pi-agent-core";
import type { Model, ServiceTier, ServiceTierByFamily, ServiceTierFamily } from "@musepi/pi-ai";
import { isServiceTierFamily, isServiceTierForFamily } from "../../../config/service-tier";
import { pluginRuntimeOf } from "./plugin-carrier";

/** The `agent` service a plugin resolves. */
export class AgentService extends Service {
	constructor(ctx: Context) {
		super(ctx, "agent");
	}

	/** Switch the session's model. */
	setModel(model: Model): Promise<boolean> {
		return pluginRuntimeOf(this.ctx, "agent").setModel(model);
	}

	/** The session's current thinking level. */
	getThinkingLevel(): ThinkingLevel | undefined {
		return pluginRuntimeOf(this.ctx, "agent").getThinkingLevel();
	}

	/** Set the thinking level; `persist` writes it to the session header. */
	setThinkingLevel(level: ThinkingLevel, persist?: boolean): void {
		pluginRuntimeOf(this.ctx, "agent").setThinkingLevel(level, persist);
	}

	/** Per-family service tiers in effect. */
	getServiceTiers(): Readonly<ServiceTierByFamily> {
		return { ...pluginRuntimeOf(this.ctx, "agent").getServiceTiers() };
	}

	/** Set (or clear) one family's service tier. */
	setServiceTier(family: ServiceTierFamily, tier: ServiceTier | undefined): void {
		if (!isServiceTierFamily(family) || (tier !== undefined && !isServiceTierForFamily(family, tier))) {
			throw new TypeError(`Invalid service tier "${String(tier)}" for family "${String(family)}"`);
		}
		pluginRuntimeOf(this.ctx, "agent").setServiceTier(family, tier);
	}

	/** The live session's title, when it has one. */
	getSessionName(): string | undefined {
		return pluginRuntimeOf(this.ctx, "agent").getSessionName();
	}

	/** Rename the live session. */
	setSessionName(name: string): Promise<void> {
		return pluginRuntimeOf(this.ctx, "agent").setSessionName(name);
	}
}
