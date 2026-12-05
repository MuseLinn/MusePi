import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import type { ExtensionUIContext } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import type { OutputMeta } from "@musepi/pi-coding-agent/tools/output-meta";
import { toolResult } from "@musepi/pi-coding-agent/tools/tool-result";
import { TOOL_DESCRIPTION } from "./prompts";

const sendSchema = type({
	title: type("string").describe("one-line headline; no markdown, no trailing period"),
	message: type("string").describe("the body a reader needs after the toast is gone"),
	"details?": type("string").describe("technical context: stack, path, reason code"),
	"level?": type("'info'|'warning'|'error'").describe("severity; defaults to info"),
	"key?": type("string").describe("stable identity so dismiss_notification can retract it later"),
	"priority?": type("'critical'|'default'|'passive'").describe(
		"urgency, independent of level: critical pins and announces, passive dims",
	),
	"url?": type("string").describe("an in-app route to open (/sessions, /notifications); never an external URL"),
});

export type SendNotificationParams = typeof sendSchema.infer;

export interface SendNotificationDetails {
	/** Required by the schema above, mirroring the history store: a note with no
	 *  headline renders as a bare line of body on every surface. */
	title: string;
	level: "info" | "warning" | "error";
	key?: string;
	priority?: "critical" | "default" | "passive";
	meta?: OutputMeta;
}

/**
 * Publish a durable notification to the bell.
 *
 * Deliberately not `notify_user`: that one writes a progress row into the
 * transcript and leaves with the turn. This writes to the notification center,
 * where the note survives — the right tool for a condition the user must still
 * see an hour later.
 */
export class SendNotificationTool implements AgentTool<typeof sendSchema, SendNotificationDetails> {
	readonly name = "send_notification";
	readonly label = "Send notification";
	readonly summary = "Publish a notification to the user's notification center";
	readonly description = TOOL_DESCRIPTION;
	readonly parameters = sendSchema;
	readonly strict = true;
	readonly approval = "read" as const;
	readonly loadMode = "essential" as const;
	/** Publishing a notice has no side effect beyond the note itself, so it must
	 *  not take the pre-execution durable flush. */
	readonly requiresDurableIntent = false;
	readonly intent = (args: Partial<SendNotificationParams>) => args.title ?? "publishing a notification";

	async execute(
		_toolCallId: string,
		params: SendNotificationParams,
		_signal?: AbortSignal,
		_onUpdate?: unknown,
		context?: unknown,
	): Promise<AgentToolResult<SendNotificationDetails>> {
		const level = params.level ?? "info";
		const ui = (context as { uiContext?: ExtensionUIContext } | undefined)?.uiContext;
		const notice = {
			level,
			title: params.title,
			message: params.message,
			details: params.details,
			key: params.key,
			// The tool speaks as the agent. A priority it names is passed through;
			// the origin is not its to claim — the host derives it from the key, so
			// a note cannot present itself as coming from a scheduled job.
			origin: "agent",
			priority: params.priority,
			url: params.url,
		};
		// A host with the rich surface publishes the whole note; any other host
		// still shows the headline + body through its plain notify.
		if (ui?.notifyRich) ui.notifyRich(notice);
		else ui?.notify(params.message, level);
		return toolResult<SendNotificationDetails>({
			title: params.title,
			level,
			key: params.key,
			priority: params.priority,
		})
			.text(
				params.key
					? "Notification published. Retract it with dismiss_notification once the condition is over."
					: "Notification published. Do not restate it in your final answer.",
			)
			.done();
	}
}
