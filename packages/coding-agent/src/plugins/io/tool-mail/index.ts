/** Mailbox listing, search, reading, drafting, sending, and connection (`mail_*`). */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import {
	MailConnectTool,
	MailDraftTool,
	MailListTool,
	MailReadTool,
	MailSearchTool,
	MailSendTool,
} from "@musepi/pi-coding-agent/tools/mail";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";

export const name = "musepi-tool-mail";
export const inject = [] as const;

/** Provides `mail_list`, `mail_search`, `mail_read`, `mail_draft`, `mail_send`, and `mail_connect`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect(() => activateCapability("tool", "mail_list"), "tool-mail:mail_list");
	ctx.effect(
		() =>
			registerToolProvider("mail_list", session => MailListTool.createIf(session), {
				packageName: name,
			}),
		"tool-mail:provide:mail_list",
	);

	ctx.effect(() => activateCapability("tool", "mail_search"), "tool-mail:mail_search");
	ctx.effect(
		() =>
			registerToolProvider("mail_search", session => MailSearchTool.createIf(session), {
				packageName: name,
			}),
		"tool-mail:provide:mail_search",
	);

	ctx.effect(() => activateCapability("tool", "mail_read"), "tool-mail:mail_read");
	ctx.effect(
		() =>
			registerToolProvider("mail_read", session => MailReadTool.createIf(session), {
				packageName: name,
			}),
		"tool-mail:provide:mail_read",
	);

	ctx.effect(() => activateCapability("tool", "mail_draft"), "tool-mail:mail_draft");
	ctx.effect(
		() =>
			registerToolProvider("mail_draft", session => MailDraftTool.createIf(session), {
				packageName: name,
			}),
		"tool-mail:provide:mail_draft",
	);

	ctx.effect(() => activateCapability("tool", "mail_send"), "tool-mail:mail_send");
	ctx.effect(
		() =>
			registerToolProvider("mail_send", session => MailSendTool.createIf(session), {
				packageName: name,
			}),
		"tool-mail:provide:mail_send",
	);

	ctx.effect(() => activateCapability("tool", "mail_connect"), "tool-mail:mail_connect");
	ctx.effect(
		() =>
			registerToolProvider("mail_connect", session => new MailConnectTool(session), {
				packageName: name,
			}),
		"tool-mail:provide:mail_connect",
	);
}
