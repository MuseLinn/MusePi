import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Settings } from "../config/settings";
import { BrowserTool } from "../tools/browser";
import { ComputerTool } from "../tools/computer";
import {
	BOT_DENIED_TOOL_NAMES,
	botLaneSettings,
	botWorkSurfaceSettings,
	canBotReachBot,
	laneMemorySettings,
	resolveBotCodeMode,
} from "./lane-policy";
import { effectiveBotWorkSurface, parseBotWorkSurface, readBot, writeBot } from "./store";

/** A settings-shaped fake: only the two reads `botLaneSettings` performs. */
function inherited(denied: unknown, configured = true): Pick<Settings, "get" | "isConfigured"> {
	return {
		get: ((key: string) => (key === "tools.disabled" ? denied : undefined)) as never,
		isConfigured: (() => configured) as never,
	} as Pick<Settings, "get" | "isConfigured">;
}

function overrides(denied: unknown): Array<[string, unknown]> {
	return botLaneSettings(inherited(denied)) as Array<[string, unknown]>;
}

describe("botLaneSettings", () => {
	test("denies the coding-only tools and the workbench peer verbs, unioned with the person's own denylist", () => {
		const applied = new Map(overrides(["reader"]));
		const disabled = applied.get("tools.disabled") as string[];
		// The peer verbs are denied because they describe subagents inside the
		// conversation — a bot spawns none, so their roster is empty by
		// construction and read as "no teammates" when a bot asked about its team.
		for (const name of ["goal", "task", "send_message", "list_agents", "check_inbox"]) {
			expect(disabled).toContain(name);
		}
		// The person's own denylist survives the union.
		expect(disabled).toContain("reader");
		expect([...BOT_DENIED_TOOL_NAMES]).toContain("list_agents");
	});

	test("keeps ask and the bot's own surface out of the denylist", () => {
		const disabled = new Map(overrides(undefined)).get("tools.disabled") as string[];
		for (const name of ["ask", "manage_bot_profile", "message_bot", "list_bots", "create_bot", "read"]) {
			expect(disabled).not.toContain(name);
		}
	});

	test("forces musemem and idle compaction on for the bot lane regardless of configured backend", () => {
		const applied = new Map(overrides(undefined));
		expect(applied.get("memory.backend")).toBe("musemem");
		expect(applied.get("compaction.idleEnabled")).toBe(true);
		expect(applied.get("memory.idleEnqueueEnabled")).toBe(true);
		expect(applied.get("autolearn.enabled")).toBe(true);
	});

	test("laneMemorySettings is exactly the shared identity-lane memory set", () => {
		expect(Object.fromEntries(laneMemorySettings())).toEqual({
			"memory.backend": "musemem",
			"autolearn.enabled": true,
			"memory.idleEnqueueEnabled": true,
			"compaction.idleEnabled": true,
		});
	});

	test("does not duplicate a name the person already denies", () => {
		const disabled = new Map(overrides(["task"])).get("tools.disabled") as string[];
		expect(disabled.filter(name => name === "task")).toHaveLength(1);
	});

	test("lane policy is unconditional: denylist + advisor lock + memory lane (W349)", () => {
		const applied = new Map(botLaneSettings(inherited(undefined)) as Array<[string, unknown]>);
		expect(applied.get("tools.disabled")).toEqual(expect.arrayContaining([...BOT_DENIED_TOOL_NAMES]));
		expect(applied.get("advisor.enabled")).toBe(false);
		expect(applied.get("memory.backend")).toBe("musemem");
	});

	test("resolveBotCodeMode: identity pin wins, global default otherwise, off when unset", () => {
		const global = (value: unknown): Pick<Settings, "get"> =>
			({
				get: ((key: string) => (key === "bots.codeMode" ? value : undefined)) as never,
			}) as Pick<Settings, "get">;
		// Legacy boolean global migrates (true -> hybrid).
		expect(resolveBotCodeMode({}, global(true))).toBe("hybrid");
		expect(resolveBotCodeMode({}, global(undefined))).toBe("off");
		expect(resolveBotCodeMode({}, global("code-only"))).toBe("code-only");
		expect(resolveBotCodeMode({ codeMode: "script" }, global("off"))).toBe("script");
		expect(resolveBotCodeMode({ codeMode: "off" }, global("hybrid"))).toBe("off");
		// Legacy boolean identity values parse through the same migration.
		expect(resolveBotCodeMode({ codeMode: true as never }, global("off"))).toBe("hybrid");
		expect(resolveBotCodeMode({ codeMode: false as never }, global("script"))).toBe("off");
	});
});

describe("canBotReachBot", () => {
	test("a public bot is reachable by anyone, a private one only by itself and the main bot", () => {
		const peer = { id: "writer" };
		const main = { id: "chief", main: true };
		expect(canBotReachBot({ id: "helper" }, peer)).toBe(true);
		expect(canBotReachBot({ id: "vault", private: true }, peer)).toBe(false);
		expect(canBotReachBot({ id: "vault", private: true }, { id: "vault" })).toBe(true);
		expect(canBotReachBot({ id: "vault", private: true }, main)).toBe(true);
	});
});

describe("bot workSurface (Works on, orthogonal to Lives on host)", () => {
	test("parses legal values, defaults unset/invalid to auto, and round-trips through bot.json", () => {
		expect(parseBotWorkSurface("auto")).toBe("auto");
		expect(parseBotWorkSurface("browser")).toBe("browser");
		expect(parseBotWorkSurface("local")).toBe("local");
		expect(parseBotWorkSurface("off")).toBe("off");
		expect(parseBotWorkSurface("invalid")).toBeUndefined();
		expect(effectiveBotWorkSurface({})).toBe("auto");
		expect(effectiveBotWorkSurface({ workSurface: "browser" })).toBe("browser");
		expect(Object.fromEntries(botWorkSurfaceSettings({}))).toEqual({ "session.workSurface": "auto" });
		expect(Object.fromEntries(botWorkSurfaceSettings({ workSurface: "off" }))).toEqual({
			"session.workSurface": "off",
		});

		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-bot-surface-"));
		try {
			writeBot({ id: "surf", name: "Surf", workSurface: "browser" }, dir);
			expect(readBot("surf", dir)?.workSurface).toBe("browser");
			writeBot({ id: "surf-off", name: "SurfOff", workSurface: "off" }, dir);
			expect(readBot("surf-off", dir)?.workSurface).toBe("off");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test("ComputerTool refuses browser and off; BrowserTool refuses off", async () => {
		const fakeSession = (workSurface: string) =>
			({
				cwd: process.cwd(),
				settings: {
					get: (key: string) => {
						if (key === "session.workSurface") return workSurface;
						if (key === "computer.level") return "background";
						return undefined;
					},
				},
			}) as never;

		const browserOnlyComputer = new ComputerTool(fakeSession("browser"));
		await expect(browserOnlyComputer.execute("c1", { code: "return 1;" } as never)).rejects.toThrow(
			/workSurface is "browser"/,
		);
		const offComputer = new ComputerTool(fakeSession("off"));
		await expect(offComputer.execute("c2", { code: "return 1;" } as never)).rejects.toThrow(/workSurface "off"/);

		const offBrowser = new BrowserTool(fakeSession("off"));
		await expect(offBrowser.execute("b1", { action: "status" } as never)).rejects.toThrow(/workSurface "off"/);
	});
});
