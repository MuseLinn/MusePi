/**
 * `settings` as a Cordis service — dsh's seam for a plugin's declared settings rows.
 *
 * dsh mounts it as its own plugin row (`- id: settings` / `@deepseek-ai/dsh-settings`) and a
 * plugin reaches `ctx.settings.register(...)` on the real context. MusePi's façade had the same
 * call spelling but kept the registration logic inside the façade object, so the name meant one
 * thing and the implementation lived somewhere else.
 *
 * The registration rules are the interesting part and they stay in one function
 * ({@link registerExtensionSetting}) so the façade's no-fiber fallback and the service cannot
 * drift: a core descriptor keeps ownership of value and default while a plugin may present it;
 * two plugins may not claim one row; and a rejected claim never removes the extension's own
 * entry, because its config surface may still read it.
 *
 * The owner token is per extension record, not per mount: the same path mounted twice is two
 * records, which is what the façade's per-instance token protected.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { logger } from "@musepi/pi-utils";
import { settingsRegistry } from "../../../config/settings-registry";
import type { Extension, ExtensionSetting } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

let settingOwnerSequence = 0;

/** One owner token per extension record, shared by every registration it makes. */
export function settingOwnerFor(extension: Extension): string {
	const key = "__musepiSettingOwner" as const;
	const tagged = extension as Extension & { [key]?: string };
	tagged[key] ??= `extension-instance:${settingOwnerSequence++}`;
	return tagged[key];
}

/**
 * Register one setting row for an extension.
 *
 * Kept as a function rather than a method so the façade fallback and the service share it.
 */
export function registerExtensionSetting(extension: Extension, setting: ExtensionSetting, owner: string): void {
	extension.settings.set(setting.key, setting);
	try {
		const source = `extension:${extension.path}`;
		const existing = settingsRegistry.get(setting.key);
		if (existing) {
			// A core descriptor owns the value/default; the plugin may own the
			// presentation (the migration path for built-in backend settings).
			// Two plugins cannot both claim one row.
			if (settingsRegistry.source(setting.key) !== "core") {
				throw new Error(`Setting "${setting.key}" is already owned by another plugin.`);
			}
			if (existing.type !== setting.type) {
				throw new Error(
					`Setting "${setting.key}" is declared as ${existing.type}; the plugin cannot present it as ${setting.type}.`,
				);
			}
			extension.settingDisposers ??= [];
			extension.settingDisposers.push(settingsRegistry.registerUi(setting.key, setting.ui, source, owner));
			return;
		}
		extension.settingDisposers ??= [];
		extension.settingDisposers.push(
			settingsRegistry.register(
				{
					key: setting.key,
					type: setting.type,
					default: setting.default,
					ui: setting.ui,
					...(setting.credential ? { credential: setting.credential } : {}),
					...(setting.validate ? { validate: setting.validate } : {}),
				},
				source,
				owner,
			),
		);
	} catch (error) {
		// Another owner already claimed the key: keep the extension's own map
		// (its config surface may still read it) but do not shadow the winner.
		logger.warn("Extension setting was not registered", {
			extensionPath: extension.path,
			key: setting.key,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

/** The `settings` service a plugin resolves. */
export class SettingsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "settings");
	}

	/** Declare one setting row owned by the calling plugin. */
	register(setting: ExtensionSetting): void {
		const extension = pluginOf(this.ctx, "settings");
		registerExtensionSetting(extension, setting, settingOwnerFor(extension));
	}
}
