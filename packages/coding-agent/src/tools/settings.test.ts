import { describe, expect, it } from "bun:test";
import { Settings } from "../config/settings";
import { SettingsTool } from "./settings";

function toolWith(values: Record<string, unknown>): SettingsTool {
	const settings = Settings.isolated(values);
	return new SettingsTool({ settings } as never);
}

async function run(tool: SettingsTool, params: Record<string, unknown>) {
	const result = await tool.execute("call-1", params as never);
	return {
		text: (result.content as Array<{ text: string }>)[0]?.text ?? "",
		details: result.details as
			| { count: number; rows?: Array<{ key: string; value: unknown; configured: boolean }> }
			| undefined,
	};
}

describe("settings tool", () => {
	it("lists settings with effective values and configured flags", async () => {
		const out = await run(toolWith({ "memory.backend": "hindsight" }), { action: "search", query: "memory backend" });
		expect(out.details?.count).toBeGreaterThan(0);
		const row = out.details?.rows?.find(r => r.key === "memory.backend");
		expect(row?.value).toBe("hindsight");
		expect(row?.configured).toBe(true);
	});

	it("gets one setting by exact key, including its default", async () => {
		const tool = toolWith({});
		const out = await run(tool, { action: "get", key: "memory.backend" });
		const parsed = JSON.parse(out.text) as { value: unknown; configured: boolean; default?: unknown };
		expect(parsed.value).toBe("musemem");
		expect(parsed.configured).toBe(false);
	});

	it("never returns credential values", async () => {
		const tool = toolWith({ "auth.broker.token": "super-secret-value" });
		const out = await run(tool, { action: "get", key: "auth.broker.token" });
		expect(out.text).not.toContain("super-secret-value");
		expect(out.text).toContain("[redacted]");
	});

	it("reports unknown keys instead of throwing", async () => {
		const out = await run(toolWith({}), { action: "get", key: "no.such.setting" });
		expect(out.text).toContain("Unknown setting");
		expect(out.details?.count).toBe(0);
	});
});
