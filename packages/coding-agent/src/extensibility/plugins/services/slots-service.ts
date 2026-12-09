/**
 * `slots` as a Cordis service — the plugin-facing contribution seam for UI seats.
 *
 * A plugin contributes three kinds of surface: a component bound to a named seat (`register`),
 * a widget type the GUI can render, and a markdown block renderer. All three are pure data on
 * the plugin's own record — the host mounts them later — so the service needs nothing from the
 * loader except which plugin is calling, which is what `pluginOf` resolves.
 *
 * dsh keeps this class of contribution in the client slot layer rather than as a backend
 * service, but MusePi's Track A plugins are backend packages that declare UI surfaces; the seam
 * belongs where the plugin runs. Naming follows the seat vocabulary the GUI already uses.
 *
 * Validation is fail-loud for the same reason as before: an unknown slot would otherwise be
 * registered and never mounted, and nobody would notice until a panel failed to appear.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { rememberRegisteredWidget } from "../../../daemon/registered-widgets";
import { assertKnownComponentSlot, declareSeats, injectSeat } from "../../extensions/seat-lifecycle";
import type { Extension, ExtensionComponent, ExtensionMarkdownBlock, ExtensionWidget } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/**
 * Bind a component to a seat on an extension's record.
 *
 * `provides` declares the seats this component renders, so they are live exactly while it is.
 * Declaration happens before the push: a conflict throws here and the component never enters
 * the list, which keeps a failed registration from leaving seats alive for a component the
 * host will not mount.
 */
export function registerComponentFor(extension: Extension, component: ExtensionComponent): void {
	assertKnownComponentSlot(component.slot);
	if (component.provides !== undefined && component.provides.length > 0) {
		for (const seat of component.provides) assertKnownComponentSlot(seat);
		const release = declareSeats(`${extension.path}#${component.slot}`, component.provides);
		extension.seatDeclarations = [...(extension.seatDeclarations ?? []), release];
	}
	extension.components.push(component);
}

/** Contribute a widget type. The module is compiled by the daemon and imported by the GUI, so
 *  the parts the host cannot infer are required up front. */
export function registerWidgetFor(extension: Extension, widget: ExtensionWidget): void {
	if (!widget || typeof widget.type !== "string" || widget.type.length === 0) {
		throw new TypeError("registerWidget: widget.type is required");
	}
	if (typeof widget.label !== "string" || widget.label.trim().length === 0) {
		throw new TypeError(`registerWidget: label required for "${widget.type}"`);
	}
	if (typeof widget.moduleUrl !== "string" || widget.moduleUrl.length === 0) {
		throw new TypeError(`registerWidget: moduleUrl required for "${widget.type}"`);
	}
	if (typeof widget.defaults !== "function") {
		throw new TypeError(`registerWidget: defaults() required for "${widget.type}"`);
	}
	if (!Array.isArray(widget.fields)) {
		throw new TypeError(`registerWidget: fields must be an array for "${widget.type}"`);
	}
	extension.widgets.push({
		type: widget.type,
		label: widget.label,
		...(widget.description ? { description: widget.description } : {}),
		fields: widget.fields,
		defaults: widget.defaults,
		...(widget.tone ? { tone: widget.tone } : {}),
		moduleUrl: widget.moduleUrl,
	});
	rememberRegisteredWidget(widget);
}

/** Contribute a markdown block renderer. Same validation shape as {@link registerWidgetFor}. */
export function registerMarkdownBlockFor(extension: Extension, block: ExtensionMarkdownBlock): void {
	if (!block || typeof block.kind !== "string" || block.kind.length === 0) {
		throw new TypeError("registerMarkdownBlock: block.kind is required");
	}
	if (typeof block.label !== "string" || block.label.trim().length === 0) {
		throw new TypeError(`registerMarkdownBlock: label required for "${block.kind}"`);
	}
	if (typeof block.moduleUrl !== "string" || block.moduleUrl.length === 0) {
		throw new TypeError(`registerMarkdownBlock: moduleUrl required for "${block.kind}"`);
	}
	extension.markdownBlocks.push({
		kind: block.kind,
		label: block.label,
		...(block.description ? { description: block.description } : {}),
		moduleUrl: block.moduleUrl,
	});
}

/** The `slots` service a plugin resolves. */
export class SlotsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "slots");
	}

	register(component: ExtensionComponent): void {
		registerComponentFor(pluginOf(this.ctx, "slots"), component);
	}

	registerWidget(widget: ExtensionWidget): void {
		registerWidgetFor(pluginOf(this.ctx, "slots"), widget);
	}

	registerMarkdownBlock(block: ExtensionMarkdownBlock): void {
		registerMarkdownBlockFor(pluginOf(this.ctx, "slots"), block);
	}

	/**
	 * Ride a seat for its whole declaration lifetime.
	 *
	 * The returned disposer stops the ride. A rider that arrives before the seat is declared
	 * waits and starts when the declaration appears, which is why this is not a one-shot
	 * registration.
	 */
	inject(slot: string, register: () => () => void): () => void {
		return injectSeat(slot, register);
	}
}
