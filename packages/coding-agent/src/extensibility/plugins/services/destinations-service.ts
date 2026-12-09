/**
 * `destinations` as a Cordis service — rail destinations a plugin contributes.
 *
 * A destination is a button in the host rail: id, label, icon, and optionally an animated
 * morph and an ordering hint. The data belongs to the plugin's record; the rail renders it.
 *
 * Re-registering an id replaces the entry rather than appending: a plugin that re-applies on
 * reload must not leave a duplicate button in the column.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { Extension, ExtensionDestination } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** Register one destination on an extension's record, replacing a same-id entry. */
export function registerDestinationFor(extension: Extension, destination: ExtensionDestination): void {
	if (!destination || typeof destination.id !== "string" || destination.id.length === 0) {
		throw new TypeError("registerDestination: id is required");
	}
	if (typeof destination.label !== "string" || destination.label.length === 0) {
		throw new TypeError(`registerDestination: label required for "${destination.id}"`);
	}
	if (typeof destination.icon !== "string" || destination.icon.length === 0) {
		throw new TypeError(`registerDestination: icon required for "${destination.id}"`);
	}
	const morph = destination.morphIcon;
	if (
		morph !== undefined &&
		(typeof morph.idle !== "string" ||
			morph.idle.length === 0 ||
			typeof morph.current !== "string" ||
			morph.current.length === 0)
	) {
		throw new TypeError(`registerDestination: morphIcon needs both idle and current ("${destination.id}")`);
	}
	if (destination.order !== undefined && !Number.isFinite(destination.order)) {
		throw new TypeError(`registerDestination: numeric order required ("${destination.id}")`);
	}
	const entry: ExtensionDestination = {
		id: destination.id,
		label: destination.label,
		icon: destination.icon,
		...(morph ? { morphIcon: { idle: morph.idle, current: morph.current } } : {}),
		...(destination.panelId ? { panelId: destination.panelId } : {}),
		...(destination.keepsLane === true ? { keepsLane: true } : {}),
		...(destination.order !== undefined ? { order: destination.order } : {}),
	};
	const existing = extension.destinations.findIndex(candidate => candidate.id === entry.id);
	if (existing >= 0) extension.destinations.splice(existing, 1, entry);
	else extension.destinations.push(entry);
}

/** The `destinations` service a plugin resolves. */
export class DestinationsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "destinations");
	}

	register(destination: ExtensionDestination): void {
		registerDestinationFor(pluginOf(this.ctx, "destinations"), destination);
	}
}
