/**
 * `ctx.toolManagement` acts on the live session's slate.
 *
 * Tool activation is per session: activating a tool for one must not change another, and asking
 * outside a session must not pretend the session has no tools. Both properties are silent when
 * wrong, so they are locked here.
 */
import { describe, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import { runInSessionScope } from "../../src/extensibility/extensions/session-dispatch";
import type { ExtensionActions, ExtensionSessionScope } from "../../src/extensibility/extensions/types";
import { ToolManagementService } from "../../src/extensibility/plugins/services/tool-management-service";

function scopeWith(actions: Partial<ExtensionActions>): ExtensionSessionScope {
	return {
		key: {},
		promptHostLedgers: new Map(),
		context: {} as never,
		dispose: async () => {},
		actions: actions as ExtensionActions,
	};
}

describe("the toolManagement service", () => {
	test("activation lands on the active session's slate", async () => {
		const app = new Context();
		const service = new ToolManagementService(app);
		let active = ["read"];
		const scope = scopeWith({
			getActiveTools: () => [...active],
			setActiveTools: async names => {
				active = [...names];
			},
		});
		await runInSessionScope(scope, () => service.setActiveTools(["read", "bash"]));
		expect(active).toEqual(["read", "bash"]);
		expect(runInSessionScope(scope, () => service.getActiveTools())).toEqual(["read", "bash"]);
	});

	test("two sessions keep separate slates", async () => {
		const app = new Context();
		const service = new ToolManagementService(app);
		const slates = new Map<string, string[]>([
			["one", ["read"]],
			["two", ["bash"]],
		]);
		const scope = (name: string) =>
			scopeWith({
				getActiveTools: () => [...(slates.get(name) ?? [])],
				setActiveTools: async names => {
					slates.set(name, [...names]);
				},
			});
		await runInSessionScope(scope("one"), () => service.setActiveTools(["edit"]));
		await runInSessionScope(scope("two"), () => service.setActiveTools(["grep"]));
		expect(slates.get("one")).toEqual(["edit"]);
		expect(slates.get("two")).toEqual(["grep"]);
	});

	test("throws outside a session instead of answering with an empty list", () => {
		const app = new Context();
		const service = new ToolManagementService(app);
		expect(() => service.getActiveTools()).toThrow(/only available inside a session/);
	});
});
