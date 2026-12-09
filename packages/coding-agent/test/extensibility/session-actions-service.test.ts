/**
 * `ctx.sessionActions` answers for the live session, and says so when there is none.
 *
 * The failure this guards is silent: a send routed to the wrong session's actions looks
 * identical to one routed correctly until someone notices the message in another conversation.
 * The second property — throwing outside a session instead of dropping the message — is what
 * turns "the plugin did nothing" into a named error.
 */
import { describe, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import { runInSessionScope } from "../../src/extensibility/extensions/session-dispatch";
import type { ExtensionActions, ExtensionSessionScope } from "../../src/extensibility/extensions/types";
import { SessionActionsService } from "../../src/extensibility/plugins/services/session-actions-service";

function scopeWith(actions: Partial<ExtensionActions>): ExtensionSessionScope {
	return {
		key: {},
		promptHostLedgers: new Map(),
		context: {} as never,
		dispose: async () => {},
		actions: actions as ExtensionActions,
	};
}

describe("the sessionActions service", () => {
	test("appendEntry reaches the active session's action", () => {
		const app = new Context();
		const service = new SessionActionsService(app);
		const appended: Array<[string, unknown]> = [];
		const scope = scopeWith({ appendEntry: (type, data) => appended.push([type, data]) });
		runInSessionScope(scope, () => service.appendEntry("note", { ok: true }));
		expect(appended).toEqual([["note", { ok: true }]]);
	});

	test("two sessions send through their own actions", () => {
		const app = new Context();
		const service = new SessionActionsService(app);
		const sent: string[] = [];
		const first = scopeWith({
			sendMessage: message => sent.push(`first:${String((message as never as { text: string }).text)}`),
		});
		const second = scopeWith({
			sendMessage: message => sent.push(`second:${String((message as never as { text: string }).text)}`),
		});
		runInSessionScope(first, () => service.sendMessage({ text: "a" } as never));
		runInSessionScope(second, () => service.sendMessage({ text: "b" } as never));
		expect(sent).toEqual(["first:a", "second:b"]);
	});

	test("throws outside a session instead of dropping the message", () => {
		const app = new Context();
		const service = new SessionActionsService(app);
		expect(() => service.appendEntry("note", {})).toThrow(/only available inside a session/);
	});
});
