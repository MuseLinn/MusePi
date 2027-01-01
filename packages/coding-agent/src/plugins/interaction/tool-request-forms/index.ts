/** Structured user input requests (`request_card`, `request_contact`, `request_one_time_code`). */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { RequestCardTool } from "@musepi/pi-coding-agent/tools/request-card";
import { RequestContactTool } from "@musepi/pi-coding-agent/tools/request-contact";
import { RequestOneTimeCodeTool } from "@musepi/pi-coding-agent/tools/request-one-time-code";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";

export const name = "musepi-tool-request-forms";
export const inject = [] as const;

/** Provides `request_card`, `request_contact`, and `request_one_time_code`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect(() => activateCapability("tool", "request_card"), "tool-request-forms:request_card");
	ctx.effect(
		() =>
			registerToolProvider("request_card", session => new RequestCardTool(session), {
				packageName: name,
			}),
		"tool-request-forms:provide:request_card",
	);

	ctx.effect(() => activateCapability("tool", "request_contact"), "tool-request-forms:request_contact");
	ctx.effect(
		() =>
			registerToolProvider("request_contact", session => new RequestContactTool(session), {
				packageName: name,
			}),
		"tool-request-forms:provide:request_contact",
	);

	ctx.effect(() => activateCapability("tool", "request_one_time_code"), "tool-request-forms:request_one_time_code");
	ctx.effect(
		() =>
			registerToolProvider("request_one_time_code", session => new RequestOneTimeCodeTool(session), {
				packageName: name,
			}),
		"tool-request-forms:provide:request_one_time_code",
	);
}
