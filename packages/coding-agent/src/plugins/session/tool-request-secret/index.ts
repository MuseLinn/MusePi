/** Ask the user for a secret. */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { RequestSecretTool } from "@musepi/pi-coding-agent/tools/request-secret";
import { SecretRequestTool } from "@musepi/pi-coding-agent/tools/secret-request";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";
export const name = "musepi-tool-request-secret";
export const inject = [] as const;

/** Provides `request_secret` and the authenticated HTTP caller `secret_request`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect!(() => activateCapability("tool", "request"), "tool-request-secret:request");
	ctx.effect!(
		() => registerToolProvider("request_secret", session => new RequestSecretTool(session)),
		"tool-request-secret:provide",
	);
	ctx.effect!(
		() => registerToolProvider("secret_request", session => new SecretRequestTool(session)),
		"tool-secret-request:provide",
	);
}
