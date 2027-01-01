/** Structural AST code search and rewrite (`ast_grep`, `ast_edit`). */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { AstEditTool } from "@musepi/pi-coding-agent/tools/ast-edit";
import { AstGrepTool } from "@musepi/pi-coding-agent/tools/ast-grep";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";

export const name = "musepi-tool-ast";
export const inject = [] as const;

/** Provides `ast_grep` and `ast_edit`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect(() => activateCapability("tool", "ast_grep"), "tool-ast:ast_grep");
	ctx.effect(
		() =>
			registerToolProvider("ast_grep", session => new AstGrepTool(session), {
				packageName: name,
			}),
		"tool-ast:provide:ast_grep",
	);

	ctx.effect(() => activateCapability("tool", "ast_edit"), "tool-ast:ast_edit");
	ctx.effect(
		() =>
			registerToolProvider("ast_edit", session => new AstEditTool(session), {
				packageName: name,
			}),
		"tool-ast:provide:ast_edit",
	);
}
