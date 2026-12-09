/**
 * `ui` as a Cordis service — the renderer-shaped contributions a plugin makes.
 *
 * `slots` owns the structural UI (components, widgets, markdown blocks); this
 * seam owns the pieces a host renders around the conversation: a custom message
 * type's renderer, the assistant-thinking renderer, a composer shape, a
 * notification channel, a theme token and a status-bar segment. They were six
 * flat verbs on the façade; a plugin holding the real Context could not reach
 * any of them.
 *
 * Every method writes the same `Extension` collection the façade wrote, through
 * the calling fiber's record, so unload reclaims the contribution with the
 * plugin.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { isBuiltinComposerStyle } from "@musepi/pi-tui";
import type {
	AssistantThinkingRenderer,
	ComposerShapeDefinition,
	ExtensionNotificationChannel,
	ExtensionNotificationMessage,
	ExtensionStatusBarSegment,
	ExtensionThemeToken,
	MessageRenderer,
} from "../../extensions/types";
import { pluginOf, pluginRuntimeOf } from "./plugin-carrier";

/** The `ui` service a plugin resolves. */
export class UiService extends Service {
	constructor(ctx: Context) {
		super(ctx, "ui");
	}

	/** The renderer for messages of one custom type. */
	message<T = unknown>(customType: string, renderer: MessageRenderer<T>): void {
		if (typeof customType !== "string" || customType.length === 0) {
			throw new TypeError("ctx.ui.message: customType must be a non-empty string");
		}
		pluginOf(this.ctx, "ui").messageRenderers.set(customType, renderer as MessageRenderer);
	}

	/** The renderer used while the assistant's thinking is streamed. */
	assistantThinking(renderer: AssistantThinkingRenderer): void {
		pluginOf(this.ctx, "ui").assistantThinkingRenderers.push(renderer);
	}

	/** A composer shape (an input-surface style). */
	composerShape(definition: ComposerShapeDefinition): void {
		const id = definition.style.id;
		if (id.length === 0 || id !== id.trim()) {
			throw new TypeError("Composer shape id must be a non-empty trimmed string");
		}
		if (definition.label.trim().length === 0) {
			throw new TypeError(`Composer shape "${id}" must have a label`);
		}
		if (isBuiltinComposerStyle(id)) {
			throw new Error(`Cannot replace built-in composer shape "${id}"`);
		}
		pluginOf(this.ctx, "ui").composerShapes.set(id, definition);
	}

	/**
	 * A notification channel, returning the sender bound to it.
	 *
	 * Delivery goes through the shared runtime, the same sink the façade used,
	 * so a channel works whichever shape declared it.
	 */
	notificationChannel(channel: string, options?: { label?: string }): (message: ExtensionNotificationMessage) => void {
		if (typeof channel !== "string" || channel.length === 0) {
			throw new TypeError("ctx.ui.notificationChannel: channel must be a non-empty string");
		}
		const runtime = pluginRuntimeOf(this.ctx, "ui");
		const send = (message: ExtensionNotificationMessage): void => {
			runtime.emitNotification?.(channel, message);
		};
		const entry: ExtensionNotificationChannel = {
			channel,
			...(options?.label ? { label: options.label } : {}),
			send,
		};
		pluginOf(this.ctx, "ui").notificationChannels.push(entry);
		return send;
	}

	/** One theme token (`--name` → value) a theme bundle contributes. */
	themeToken(key: string, value: string): void {
		if (typeof key !== "string" || key.length === 0) {
			throw new TypeError("ctx.ui.themeToken: key must be a non-empty string");
		}
		if (typeof value !== "string") {
			throw new TypeError(`ctx.ui.themeToken: value for "${key}" must be a string`);
		}
		const token: ExtensionThemeToken = { key, value };
		pluginOf(this.ctx, "ui").themeTokens.push(token);
	}

	/** One status-bar segment. */
	statusBarSegment(id: string, options: { label: string; order?: number; renderKey?: string }): void {
		if (typeof id !== "string" || id.length === 0) {
			throw new TypeError("ctx.ui.statusBarSegment: id must be a non-empty string");
		}
		if (typeof options?.label !== "string" || options.label.length === 0) {
			throw new TypeError(`ctx.ui.statusBarSegment: label for "${id}" must be a non-empty string`);
		}
		const segment: ExtensionStatusBarSegment = {
			id,
			label: options.label,
			...(options.order !== undefined ? { order: options.order } : {}),
			...(options.renderKey !== undefined ? { renderKey: options.renderKey } : {}),
		};
		pluginOf(this.ctx, "ui").statusBarSegments.push(segment);
	}
}
