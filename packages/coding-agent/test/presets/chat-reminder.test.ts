import { describe, expect, it } from "bun:test";
import type { PluginAPI } from "../../src/extensibility/extensions/types";
import { apply, LATEST_REMINDER_MESSAGE_TYPE, renderLatestReminder } from "../../src/plugins/prompt/preset-chat/index";

/**
 * The chat preset's date line (dsh `latest-reminder` parity): one
 * `<date>,<weekday>,<location>,<platform>,<language>` line behind every
 * person message so the model knows the date without a web request. The line
 * rides a hidden custom message returned from `before_agent_start`, so these
 * cases pin both the rendering and the registration seam.
 */
describe("chat latest-reminder", () => {
	it("renders date, weekday, empty location, platform and language", () => {
		// 2026-12-12 was a Saturday.
		const line = renderLatestReminder(new Date("2026-12-12T10:00:00Z"), "en-US");
		const [date, weekday, location, platform, language] = line.split(",");
		expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(weekday).toBe("Saturday");
		expect(location).toBe("");
		expect(platform.length).toBeGreaterThan(0);
		expect(language).toBe("English");
	});

	it("localizes weekday and language from the locale", () => {
		const line = renderLatestReminder(new Date("2026-12-12T10:00:00Z"), "zh-CN");
		const parts = line.split(",");
		expect(parts[1]).toBe("星期六");
		expect(parts[4]).toBe("中文");
	});

	it("registers a hidden reminder message on before_agent_start at session_start", () => {
		let sessionHandler: ((event: unknown) => unknown) | undefined;
		let startHandler: (() => void) | undefined;
		const api = {
			systemPrompt: { section: () => {} },
			on: (event: string, handler: () => void) => {
				if (event === "session_start") startHandler = handler;
				return () => {};
			},
			session: {
				on: (event: string, handler: (event: unknown) => unknown) => {
					if (event === "before_agent_start") sessionHandler = handler;
					return () => {};
				},
			},
		} as unknown as PluginAPI;

		apply(api);
		expect(startHandler).toBeDefined();
		startHandler?.();
		expect(sessionHandler).toBeDefined();

		const result = sessionHandler?.({ type: "before_agent_start" }) as {
			message?: { customType?: string; content?: string; display?: boolean; attribution?: string };
		};
		expect(result.message?.customType).toBe(LATEST_REMINDER_MESSAGE_TYPE);
		expect(result.message?.display).toBe(false);
		expect(result.message?.attribution).toBe("agent");
		expect(result.message?.content).toMatch(/^<system-reminder>\n\d{4}-\d{2}-\d{2},.+\n<\/system-reminder>$/);
	});
});
