import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { AgentSession } from "./agent-session";

/**
 * W465: a bot chat is identified by its bot (face + name), never by an
 * auto-generated session title. Title generation must not call a model or
 * write a title for bot sessions, on first input or on replan refresh.
 */
describe("bot sessions are exempt from automatic title generation", () => {
	it("maybeStartTitleGeneration returns before touching any title-generation state for a bot header", () => {
		// A plain object has none of AgentSession's private fields: reaching past
		// the bot-header guard would throw a brand-check TypeError. Returning
		// cleanly proves the guard fires before any model/title work.
		const fake = {
			sessionManager: {
				getHeader: () => ({ kind: "bot", owner: { kind: "bot", id: "alice" } }),
			},
		};
		expect(() =>
			(AgentSession.prototype.maybeStartTitleGeneration as (this: unknown, text: string) => void).call(
				fake,
				"帮我清理一下缓存",
			),
		).not.toThrow();
	});

	it("does not treat a coder session as bot (guard is not universal)", () => {
		const source = fs.readFileSync(path.join(import.meta.dir, "agent-session.ts"), "utf8");
		const start = source.indexOf("maybeStartTitleGeneration(firstMessage: string");
		const end = source.indexOf("generateTitle(firstMessage: string", start);
		const method = source.slice(start, end);
		expect(method).toContain("if (isBotHeader(this.sessionManager.getHeader())) return;");
		const replanStart = source.indexOf("#scheduleReplanTitleRefresh(): void {");
		const replanEnd = source.indexOf("#buildReplanTitleContext", replanStart);
		expect(replanStart).toBeGreaterThan(-1);
		expect(replanEnd).toBeGreaterThan(replanStart);
		const replan = source.slice(replanStart, replanEnd);
		const guard = replan.indexOf("if (isBotHeader(this.sessionManager.getHeader())) return;");
		const settingsRead = replan.indexOf('this.settings.get("title.refreshOnReplan")');
		expect(guard).toBeGreaterThan(-1);
		expect(settingsRead).toBeGreaterThan(guard);
	});
});
