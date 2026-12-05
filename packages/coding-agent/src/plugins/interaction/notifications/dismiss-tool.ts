import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import type { ExtensionUIContext } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import type { OutputMeta } from "@musepi/pi-coding-agent/tools/output-meta";
import { toolResult } from "@musepi/pi-coding-agent/tools/tool-result";

const dismissSchema = type({
	key: type("string").describe("the key the note was published with"),
});

export type DismissNotificationParams = typeof dismissSchema.infer;

export interface DismissNotificationDetails {
	key: string;
	meta?: OutputMeta;
}

/**
 * Retract a note published with `send_notification` under the same `key`.
 *
 * The condition it reported is over (a failure recovered, a wait ended), so the
 * note leaves the bell instead of blinking at the reader until dismissed by
 * hand. Any of this session's successors may retract a key it set.
 */
export class DismissNotificationTool implements AgentTool<typeof dismissSchema, DismissNotificationDetails> {
	readonly name = "dismiss_notification";
	readonly label = "Dismiss notification";
	readonly summary = "Retract a notification published by send_notification";
	readonly description =
		"Retract the notification published with send_notification under this key. Use it when the condition it reported is over.";
	readonly parameters = dismissSchema;
	readonly strict = true;
	readonly approval = "read" as const;
	readonly loadMode = "essential" as const;
	readonly requiresDurableIntent = false;
	readonly intent = (args: Partial<DismissNotificationParams>) => `dismissing ${args.key ?? "a notification"}`;

	async execute(
		_toolCallId: string,
		params: DismissNotificationParams,
		_signal?: AbortSignal,
		_onUpdate?: unknown,
		context?: unknown,
	): Promise<AgentToolResult<DismissNotificationDetails>> {
		const ui = (context as { uiContext?: ExtensionUIContext } | undefined)?.uiContext;
		ui?.dismissNotice?.(params.key);
		return toolResult<DismissNotificationDetails>({ key: params.key }).text("Notification retracted.").done();
	}
}
