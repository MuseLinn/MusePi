/**
 * The context a Track A (Cordis plugin) entry receives — `apply(ctx: PluginAPI, config)`.
 *
 * This is the real Cordis `Context` the plugin's fiber is mounted under, not a facade: every
 * capability it reaches (`ctx.tools`, `ctx.settings`, `ctx.systemPrompt`, …) is a service the
 * host publishes on that context, and `ctx.effect` / `ctx.on` / `ctx.logger` are Cordis's own.
 * dsh plugins are written this way, which is why a MusePi plugin and a dsh plugin share a shape.
 *
 * Track B (a legacy `export default (pi)` extension) still receives {@link ExtensionAPI} from the
 * compat loader: that surface is upstream's and stays byte-identical, flat `pi.register*` aliases
 * included.
 */
import type { Context } from "@deepseek-ai/cordis";

export type PluginAPI = Context;
