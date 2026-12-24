import { readdir } from "node:fs/promises";
import * as path from "node:path";
import { logger } from "@musepi/pi-utils";
import type { ChannelAdapter, ChannelHost } from "./types";

/**
 * Channel plugin contract — a channel is a pluggable module, discoverable
 * from a directory like game mods. A plugin file exports a default object:
 *
 * ```ts
 * // ~/.musepi/agent/channels/my-bot.ts
 * import type { ChannelAdapter, ChannelHost } from "@musepi/pi-coding-agent";
 * export default {
 *   kind: "my-bot",
 *   label: "My Bot",
 *   description: "…",
 *   create: () => ({ …ChannelAdapter }),
 * } satisfies ChannelPlugin;
 * ```
 *
 * Hot-plug: dropping a file in the directory and calling
 * channels.reloadPlugins registers it without a daemon restart; stop/start
 * toggles each channel live.
 */
export interface ChannelPlugin {
	readonly kind: string;
	readonly label: string;
	readonly description?: string;
	create(registry: { host: ChannelHost }): ChannelAdapter;
}

export interface PluginDescriptor {
	kind: string;
	label: string;
	description?: string;
	/** "builtin" for bundled channels, the file path for directory plugins. */
	origin: string;
	capability?: "chat" | "push-only";
}

/** Bundled channel kinds (registered by the daemon at startup). */
export const BUILTIN_PLUGINS: PluginDescriptor[] = [
	{
		kind: "wechat",
		label: "WeChat",
		description: "iLink bot — QR login, bidirectional images/files/voice",
		origin: "builtin",
		capability: "chat",
	},
	{
		kind: "discord",
		label: "Discord",
		description: "Gateway bot — edit streaming, buttons, threads, media",
		origin: "builtin",
		capability: "chat",
	},
	{
		kind: "telegram",
		label: "Telegram",
		description: "Bot API — live drafts, inline buttons, topics, media",
		origin: "builtin",
		capability: "chat",
	},
	{
		kind: "feishu",
		label: "Feishu",
		description: "Long-connection SDK — streaming cards, buttons, comments, media",
		origin: "builtin",
		capability: "chat",
	},
	{
		kind: "lark",
		label: "Lark",
		description: "International Feishu — streaming cards, buttons, comments, media",
		origin: "builtin",
		capability: "chat",
	},
	{
		kind: "huawei-today",
		label: "Huawei Today",
		description: "负一屏 one-way task-result push (not a chat channel)",
		origin: "builtin",
		capability: "push-only",
	},
	{
		kind: "slack",
		label: "Slack",
		description: "Socket Mode — native streaming, Block Kit buttons, files",
		origin: "builtin",
		capability: "chat",
	},
	{
		kind: "wecom",
		label: "WeCom",
		description: "智能机器人 long-connection — streaming replies, voice",
		origin: "builtin",
		capability: "chat",
	},
	{
		kind: "dingtalk",
		label: "DingTalk",
		description: "Stream Mode robot — markdown replies, voice recognition",
		origin: "builtin",
		capability: "chat",
	},
	{
		kind: "qq",
		label: "QQ",
		description: "Official Bot API v2 gateway — C2C, group @, media",
		origin: "builtin",
		capability: "chat",
	},
];

/** Scan a plugin directory for channel plugin modules (.ts/.js, default export).
 *
 * Results are cached per directory for `PLUGIN_CACHE_TTL_MS`: the share
 * dialog's status poll used to rescan + re-import every plugin file on every
 * tick, and a GUI render-loop bug drove that at ~70 scans/s — hundreds of
 * redundant dynamic imports against the same files. `channels.reloadPlugins`
 * (hot-plug) bypasses with `force`. */
const PLUGIN_CACHE_TTL_MS = 2000;
const pluginCache = new Map<string, { at: number; promise: Promise<{ plugin: ChannelPlugin; origin: string }[]> }>();

export async function loadChannelPlugins(
	dir: string,
	opts?: { force?: boolean },
): Promise<{ plugin: ChannelPlugin; origin: string }[]> {
	const cached = pluginCache.get(dir);
	if (!opts?.force && cached && Date.now() - cached.at < PLUGIN_CACHE_TTL_MS) return cached.promise;
	const promise = scanChannelPlugins(dir);
	pluginCache.set(dir, { at: Date.now(), promise });
	return promise;
}

async function scanChannelPlugins(dir: string): Promise<{ plugin: ChannelPlugin; origin: string }[]> {
	const out: { plugin: ChannelPlugin; origin: string }[] = [];
	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch {
		return out; // no plugin directory
	}
	for (const entry of entries) {
		if (!entry.endsWith(".ts") && !entry.endsWith(".js")) continue;
		if (entry.startsWith(".")) continue;
		const file = path.join(dir, entry);
		try {
			const mod = (await import(file)) as { default?: unknown };
			const plugin = mod.default as ChannelPlugin | undefined;
			if (!plugin || typeof plugin.kind !== "string" || typeof plugin.create !== "function") {
				logger.warn(`channel plugin skipped (bad shape): ${entry}`);
				continue;
			}
			out.push({ plugin, origin: file });
		} catch (err) {
			logger.warn(`channel plugin failed to load: ${entry}`, {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
	return out;
}
