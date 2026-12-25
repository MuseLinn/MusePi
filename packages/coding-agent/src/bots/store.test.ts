import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR_NAME } from "@musepi/pi-utils";
import { projectSlug } from "../knowledge/store";
import { getMemoryRoot } from "../memories/index";
import { memoryDirectoryFor } from "../memory-backend/memory-directory";
import {
	botNameForListing,
	botsDir,
	botWorkspaceDir,
	botWorkspaceRoot,
	deleteBot,
	duplicateBot,
	listBots,
	nextDuplicateBotName,
	readBot,
	readBotMcpToken,
	readBotPersona,
	readBotWebhookSecret,
	resolveBotExtraWorkspaces,
	resolveBotWorkspace,
	rotateBotMcpToken,
	rotateBotWebhookSecret,
	setBotCurrentPart,
	setBotFlags,
	setBotPinOrder,
	writeBot,
	writeBotPersonaPart,
} from "./store";

function tempAgentDir(): string {
	return mkdtempSync(join(tmpdir(), "bots-"));
}

describe("bots store", () => {
	it("writes and reads one bot", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin", preset: "chat" }, agentDir);
		expect(readBot("marvin", agentDir)).toEqual({ id: "marvin", name: "Marvin", preset: "chat" });
	});

	it("returns null for an unknown id", () => {
		expect(readBot("nobody", tempAgentDir())).toBeNull();
	});

	it("round-trips codeMode tiers: enum persists, legacy booleans migrate on read", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "script", name: "Script", codeMode: "script" }, agentDir);
		writeBot({ id: "off", name: "Off", codeMode: "off" }, agentDir);
		writeBot({ id: "unset", name: "Unset" }, agentDir);
		// Pre-enum on-disk fixtures: raw bot.json with boolean / junk values.
		const writeRaw = (id: string, codeMode: unknown): void => {
			mkdirSync(join(botsDir(agentDir), id), { recursive: true });
			writeFileSync(join(botsDir(agentDir), id, "bot.json"), JSON.stringify({ id, name: id, codeMode }));
		};
		writeRaw("legacy-on", true);
		writeRaw("legacy-off", false);
		writeRaw("legacy-junk", "banana");
		expect(readBot("script", agentDir)?.codeMode).toBe("script");
		expect(readBot("off", agentDir)?.codeMode).toBe("off");
		expect(readBot("unset", agentDir)?.codeMode).toBeUndefined();
		expect(readBot("legacy-on", agentDir)?.codeMode).toBe("hybrid");
		expect(readBot("legacy-off", agentDir)?.codeMode).toBe("off");
		expect(readBot("legacy-junk", agentDir)?.codeMode).toBeUndefined();
		// A rewrite after read persists the migrated enum, not the old boolean.
		writeBot(readBot("legacy-on", agentDir)!, agentDir);
		const raw = JSON.parse(readFileSync(join(botsDir(agentDir), "legacy-on", "bot.json"), "utf8")) as {
			codeMode?: unknown;
		};
		expect(raw.codeMode).toBe("hybrid");
	});

	it("lists every bot directory, ignoring non-directories", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		writeBot({ id: "trillian", name: "Trillian" }, agentDir);
		writeFileSync(join(botsDir(agentDir), "notes.txt"), "x");
		expect(
			listBots(agentDir)
				.map(b => b.id)
				.sort(),
		).toEqual(["marvin", "trillian"]);
	});

	it("skips a bot whose bot.json is a directory instead of failing the list", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		mkdirSync(join(botsDir(agentDir), "broken", "bot.json"), { recursive: true });
		expect(listBots(agentDir).map(b => b.id)).toEqual(["marvin"]);
	});

	it("reads persona markdown and treats a missing file as empty", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		mkdirSync(join(botsDir(agentDir), "marvin"), { recursive: true });
		writeFileSync(join(botsDir(agentDir), "marvin", "SOUL.md"), "dry and precise");
		expect(readBotPersona("marvin", agentDir)).toEqual({ identity: "", soul: "dry and precise", user: "" });
	});

	it("refuses an id that would escape the bots directory", () => {
		const agentDir = tempAgentDir();
		expect(() => writeBot({ id: "../escape", name: "x" }, agentDir)).toThrow(/invalid bot id/i);
	});
});

describe("bot pinOrder (#W360 item 4)", () => {
	function pinnedLane(agentDir: string): void {
		writeBot({ id: "alpha", name: "Alpha", pinned: true }, agentDir);
		writeBot({ id: "bravo", name: "Bravo", pinned: true }, agentDir);
		writeBot({ id: "charlie", name: "Charlie", pinned: true }, agentDir);
		writeBot({ id: "delta", name: "Delta" }, agentDir);
	}

	it("round-trips through bot.json and reads back unset on legacy rows", () => {
		const agentDir = tempAgentDir();
		pinnedLane(agentDir);
		expect(readBot("alpha", agentDir)?.pinOrder).toBeUndefined();
		setBotPinOrder(["charlie", "alpha", "bravo"], agentDir);
		expect(readBot("charlie", agentDir)?.pinOrder).toBe(0);
		expect(readBot("alpha", agentDir)?.pinOrder).toBe(1);
		expect(readBot("bravo", agentDir)?.pinOrder).toBe(2);
		const raw = JSON.parse(readFileSync(join(botsDir(agentDir), "alpha", "bot.json"), "utf8")) as {
			pinOrder?: unknown;
		};
		expect(raw.pinOrder).toBe(1);
	});

	it("refuses partial, duplicate, unknown and unpinned lists", () => {
		const agentDir = tempAgentDir();
		pinnedLane(agentDir);
		expect(() => setBotPinOrder(["alpha", "bravo"], agentDir)).toThrow(/missing/);
		expect(() => setBotPinOrder(["alpha", "alpha", "bravo", "charlie"], agentDir)).toThrow(/duplicate/);
		expect(() => setBotPinOrder(["alpha", "bravo", "charlie", "nobody"], agentDir)).toThrow(/invalid or duplicate/);
		expect(() => setBotPinOrder(["alpha", "bravo", "charlie", "delta"], agentDir)).toThrow(/not pinned/);
	});

	it("unpinning clears the manual order; pinOrder alone leaves the pin untouched", () => {
		const agentDir = tempAgentDir();
		pinnedLane(agentDir);
		setBotPinOrder(["bravo", "alpha", "charlie"], agentDir);
		setBotFlags("bravo", { pinOrder: 7 }, agentDir);
		expect(readBot("bravo", agentDir)?.pinOrder).toBe(7);
		expect(readBot("bravo", agentDir)?.pinned).toBe(true);
		setBotFlags("bravo", { pinned: false }, agentDir);
		expect(readBot("bravo", agentDir)?.pinned).toBeUndefined();
		expect(readBot("bravo", agentDir)?.pinOrder).toBeUndefined();
		setBotFlags("bravo", { pinned: true, pinOrder: null }, agentDir);
		expect(readBot("bravo", agentDir)?.pinned).toBe(true);
		expect(readBot("bravo", agentDir)?.pinOrder).toBeUndefined();
	});
});

describe("bot conversation parts", () => {
	it("archives the outgoing part once and points current at the new session", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin", preset: "chat" }, agentDir);
		setBotCurrentPart("marvin", null, "s1", agentDir);
		let stored = readBot("marvin", agentDir);
		expect(stored?.currentSessionId).toBe("s1");
		expect(stored?.parts).toBeUndefined();
		expect(stored?.preset).toBe("chat");

		setBotCurrentPart("marvin", "s1", "s2", agentDir);
		setBotCurrentPart("marvin", "s1", "s3", agentDir); // retry: no duplicate archive row
		stored = readBot("marvin", agentDir);
		expect(stored?.currentSessionId).toBe("s3");
		expect(stored?.parts).toEqual(["s1"]);
	});

	it("a whole-replace write that carries parts through keeps them (upsert contract)", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin", preset: "chat" }, agentDir);
		setBotCurrentPart("marvin", null, "s1", agentDir);
		setBotCurrentPart("marvin", "s1", "s2", agentDir);
		const current = readBot("marvin", agentDir)!;
		writeBot({ ...current, name: "Marvin II" }, agentDir);
		const stored = readBot("marvin", agentDir);
		expect(stored?.name).toBe("Marvin II");
		expect(stored?.currentSessionId).toBe("s2");
		expect(stored?.parts).toEqual(["s1"]);
	});

	it("rejects an empty current session id", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		expect(() => setBotCurrentPart("marvin", null, " ", agentDir)).toThrow(/current session id/);
	});
});

describe("bot delete", () => {
	it("removes the identity directory and leaves a sibling bot alone", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin", preset: "chat" }, agentDir);
		writeBot({ id: "trillian", name: "Trillian" }, agentDir);
		mkdirSync(join(botsDir(agentDir), "marvin"), { recursive: true });
		writeFileSync(join(botsDir(agentDir), "marvin", "SOUL.md"), "dry");

		deleteBot("marvin", agentDir);
		expect(existsSync(join(botsDir(agentDir), "marvin"))).toBe(false);
		expect(readBot("marvin", agentDir)).toBeNull();
		expect(readBot("trillian", agentDir)?.name).toBe("Trillian");
	});

	it("is idempotent for a bot that is not there", () => {
		const agentDir = tempAgentDir();
		expect(() => deleteBot("nobody", agentDir)).not.toThrow();
	});

	it("refuses an id that would escape the bots directory before touching disk", () => {
		// The guard is the same one `writeBot` uses; a traversal id must not reach
		// `rm` on a path outside the bot store.
		const agentDir = tempAgentDir();
		const sibling = join(agentDir, "keep-me");
		mkdirSync(sibling, { recursive: true });
		expect(() => deleteBot("../keep-me", agentDir)).toThrow(/invalid bot id/i);
		expect(existsSync(sibling)).toBe(true);
	});
});

describe("bot name for listing", () => {
	it("holds an out-of-band edit for the TTL, and a store write drops the cache at once", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		expect(botNameForListing("marvin", agentDir, 1_000)).toBe("Marvin");

		// A hand edit of bot.json inside the TTL keeps the polled name: the
		// list is not a per-row disk read.
		writeFileSync(
			join(botsDir(agentDir), "marvin", "bot.json"),
			JSON.stringify({ id: "marvin", name: "Marvin Prime" }),
		);
		expect(botNameForListing("marvin", agentDir, 3_999)).toBe("Marvin");

		// Past it the next poll sees the new name.
		expect(botNameForListing("marvin", agentDir, 4_001)).toBe("Marvin Prime");

		// A store write (rename through writeBot) drops the cache entry, so
		// the new name shows on the next read rather than after the TTL.
		writeBot({ id: "marvin", name: "Marvin III" }, agentDir);
		expect(botNameForListing("marvin", agentDir, 4_002)).toBe("Marvin III");
	});

	it("returns null for a bot that does not exist", () => {
		expect(botNameForListing("nobody", tempAgentDir(), 1_000)).toBeNull();
	});

	it("returns null for an id the store would refuse, instead of throwing", () => {
		// The listing reads this on every bot row; one bad owner id in a
		// hand-edited transcript must not reject the whole session list.
		const agentDir = tempAgentDir();
		expect(botNameForListing("../escape", agentDir, 1_000)).toBeNull();
		expect(botNameForListing(".", agentDir, 1_000)).toBeNull();
		expect(botNameForListing("", agentDir, 1_000)).toBeNull();
	});
});

describe("bot workspace", () => {
	// `MUSEPI_BOT_WORKSPACE` would move the root out from under the temp agent
	// dir; clear it so the default-resolution assertions hold, and drop whatever
	// a case sets before the next one runs.
	beforeEach(() => {
		delete process.env.MUSEPI_BOT_WORKSPACE;
	});
	afterEach(() => {
		delete process.env.MUSEPI_BOT_WORKSPACE;
	});

	it("defaults to a directory under the agent workspace root, never the identity dir", () => {
		const agentDir = tempAgentDir();
		expect(resolveBotWorkspace({ id: "marvin" }, agentDir)).toEqual({
			path: join(botWorkspaceRoot(agentDir), "marvin"),
		});
	});

	it("refuses the identity directory even when the bot root contains it", () => {
		const agentDir = tempAgentDir();
		// `MUSEPI_BOT_WORKSPACE` pointed at `bots/` makes the root exception cover
		// the identity dir, which is the whole thing this guard exists to prevent.
		process.env.MUSEPI_BOT_WORKSPACE = botsDir(agentDir);
		const identity = join(botsDir(agentDir), "marvin");
		expect(resolveBotWorkspace({ id: "marvin", workspace: identity }, agentDir)).toEqual({
			error: expect.stringContaining(identity),
		});
	});

	it("refuses a bot root that is the identity tree", () => {
		const agentDir = tempAgentDir();
		process.env.MUSEPI_BOT_WORKSPACE = botsDir(agentDir);
		const identity = join(botsDir(agentDir), "marvin");
		expect(resolveBotWorkspace({ id: "marvin" }, agentDir)).toEqual({
			error: expect.stringContaining(identity),
		});
	});

	it("refuses an id that would resolve to the agent data root", () => {
		expect(resolveBotWorkspace({ id: ".." }, tempAgentDir())).toEqual({
			error: expect.stringMatching(/invalid bot id/i),
		});
	});

	it("honours an explicit workspace outside the agent dir", () => {
		const agentDir = tempAgentDir();
		const project = mkdtempSync(join(tmpdir(), "proj-"));
		expect(resolveBotWorkspace({ id: "marvin", workspace: project }, agentDir)).toEqual({ path: project });
	});

	it("refuses an explicit workspace inside the agent dir but outside the bot root", () => {
		const agentDir = tempAgentDir();
		const forbidden = join(agentDir, "presets");
		// It must EXIST, or the missing-directory rule fires first and the
		// agent-data guard this case names is never exercised.
		mkdirSync(forbidden);
		expect(resolveBotWorkspace({ id: "marvin", workspace: forbidden }, agentDir)).toEqual({
			error: `${forbidden} holds MusePi agent data, so a bot cannot work there`,
		});
	});

	it("refuses a relative workspace", () => {
		expect(resolveBotWorkspace({ id: "marvin", workspace: "proj" }, tempAgentDir())).toEqual({
			error: expect.any(String),
		});
	});

	it("refuses an explicit workspace that does not exist", () => {
		const agentDir = tempAgentDir();
		const missing = join(mkdtempSync(join(tmpdir(), "proj-")), "notes");
		expect(resolveBotWorkspace({ id: "marvin", workspace: missing }, agentDir)).toEqual({
			error: `The bot workspace ${missing} does not exist`,
		});
	});

	it("resolves the default workspace without creating it", () => {
		const agentDir = tempAgentDir();
		const resolved = resolveBotWorkspace({ id: "marvin" }, agentDir);
		expect(resolved).toEqual({ path: join(botWorkspaceRoot(agentDir), "marvin") });
		if (!("path" in resolved)) throw new Error("expected a path");
		expect(existsSync(resolved.path)).toBe(false);
	});

	it("round-trips extraWorkspaces and keeps old single-folder records intact", () => {
		const agentDir = tempAgentDir();
		const primary = mkdtempSync(join(tmpdir(), "proj-primary-"));
		const first = mkdtempSync(join(tmpdir(), "proj-first-"));
		const second = mkdtempSync(join(tmpdir(), "proj-second-"));
		writeBot(
			{
				id: "marvin",
				name: "Marvin",
				workspace: primary,
				extraWorkspaces: [first, second, first, "  "],
			},
			agentDir,
		);
		expect(readBot("marvin", agentDir)).toMatchObject({
			workspace: primary,
			extraWorkspaces: [first, second],
		});

		// A record written before extraWorkspaces existed reads with no extras.
		writeBot({ id: "ford", name: "Ford", workspace: primary }, agentDir);
		const ford = readBot("ford", agentDir);
		expect(ford).toEqual({ id: "ford", name: "Ford", workspace: primary });
		expect("extraWorkspaces" in (ford ?? {})).toBe(false);

		// Empty arrays normalize away rather than leaving an empty field.
		writeBot({ id: "zaphod", name: "Zaphod", workspace: primary, extraWorkspaces: [] }, agentDir);
		expect("extraWorkspaces" in (readBot("zaphod", agentDir) ?? {})).toBe(false);
	});

	it("validates extraWorkspaces with the same law as the primary folder", () => {
		const agentDir = tempAgentDir();
		const goodA = mkdtempSync(join(tmpdir(), "proj-a-"));
		const goodB = mkdtempSync(join(tmpdir(), "proj-b-"));
		expect(resolveBotExtraWorkspaces([goodA, goodB, goodA, " "], agentDir)).toEqual({ paths: [goodA, goodB] });
		expect(resolveBotExtraWorkspaces([], agentDir)).toEqual({ paths: [] });
		expect(resolveBotExtraWorkspaces(["relative/path"], agentDir)).toEqual({
			error: expect.stringContaining("full path"),
		});
		const missing = join(mkdtempSync(join(tmpdir(), "proj-parent-")), "missing");
		expect(resolveBotExtraWorkspaces([missing], agentDir)).toEqual({
			error: `The bot workspace ${missing} does not exist`,
		});
		const forbidden = join(agentDir, "presets");
		mkdirSync(forbidden);
		expect(resolveBotExtraWorkspaces([forbidden], agentDir)).toEqual({
			error: `${forbidden} holds MusePi agent data, so a bot cannot work there`,
		});
	});
});

describe("nextDuplicateBotName & duplicateBot", () => {
	it("increments cleanly without stacking copy / 副本 / (N) / N suffixes", () => {
		expect(nextDuplicateBotName("小紫", ["小紫"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫", ["小紫", "小紫 2"])).toBe("小紫 3");
		// Picks lowest unused clean increment when there is a gap.
		expect(nextDuplicateBotName("小紫", ["小紫", "小紫 3"])).toBe("小紫 2");
		// Strips legacy copy / 副本 / parenthesized / numeric suffixes without stacking.
		expect(nextDuplicateBotName("小紫 copy", ["小紫", "小紫 copy"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫 copy copy", ["小紫", "小紫 copy", "小紫 copy copy"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫 copy 2", ["小紫", "小紫 2", "小紫 copy 2"])).toBe("小紫 3");
		expect(nextDuplicateBotName("小紫 副本", ["小紫", "小紫 副本"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫 副本 2", ["小紫", "小紫 2"])).toBe("小紫 3");
		expect(nextDuplicateBotName("小紫 (2)", ["小紫", "小紫 (2)"])).toBe("小紫 2");
		expect(nextDuplicateBotName("小紫（3）", ["小紫", "小紫 2"])).toBe("小紫 3");
		expect(nextDuplicateBotName("小紫 2", ["小紫", "小紫 2"])).toBe("小紫 3");
		// Case-insensitive collision detection.
		expect(nextDuplicateBotName("Marvin", ["marvin", "MARVIN 2"])).toBe("Marvin 3");
		// Never strips a bot whose entire name is "Copy" or "副本" to empty.
		expect(nextDuplicateBotName("Copy", ["Copy"])).toBe("Copy 2");
		expect(nextDuplicateBotName("副本", ["副本"])).toBe("副本 2");
	});

	it("uses smart naming when omitted, respects custom trimmed name, and defaults copy-scope flags off", () => {
		const agentDir = tempAgentDir();
		writeBot(
			{
				id: "xiaozi",
				name: "小紫",
				preset: "chat",
				model: "mock/one",
				effort: "high",
				pinned: true,
			},
			agentDir,
		);
		writeBotPersonaPart("xiaozi", "soul", "冷静、细致", agentDir);
		rotateBotMcpToken("xiaozi", agentDir);
		rotateBotWebhookSecret("xiaozi", agentDir);

		// Seed memory and knowledge on the source bot.
		const sourceCwd = botWorkspaceDir("xiaozi", agentDir);
		const sourceMemRoot = getMemoryRoot(agentDir, memoryDirectoryFor(sourceCwd, "bot:xiaozi"));
		mkdirSync(join(sourceMemRoot, "threads"), { recursive: true });
		writeFileSync(join(sourceMemRoot, "MEMORY.md"), "# Long-term memory\n");
		writeFileSync(join(sourceMemRoot, "threads", "old-session.md"), "thread secret\n");

		const sourceSlug = projectSlug(sourceCwd);
		mkdirSync(join(agentDir, "notes", sourceSlug), { recursive: true });
		writeFileSync(join(agentDir, "notes", sourceSlug, "n1.md"), "note one");
		mkdirSync(join(agentDir, "todos"), { recursive: true });
		writeFileSync(join(agentDir, "todos", `${sourceSlug}.json`), JSON.stringify([{ id: "t1", text: "Ship" }]));

		// Default duplicate: smart name, persona/model/effort copied, memory/knowledge/secrets NOT copied.
		const copy1 = duplicateBot("xiaozi", "xiaozi-2", undefined, agentDir);
		expect(copy1.name).toBe("小紫 2");
		expect(copy1.preset).toBe("chat");
		expect(copy1.model).toBe("mock/one");
		expect(copy1.effort).toBe("high");
		expect(copy1.pinned).toBeUndefined();
		expect(readBotPersona("xiaozi-2", agentDir).soul).toBe("冷静、细致");
		expect(readBotMcpToken("xiaozi-2", agentDir)).toBeNull();
		expect(readBotWebhookSecret("xiaozi-2", agentDir)).toBeNull();

		const copy1Cwd = botWorkspaceDir("xiaozi-2", agentDir);
		const copy1MemRoot = getMemoryRoot(agentDir, memoryDirectoryFor(copy1Cwd, "bot:xiaozi-2"));
		expect(existsSync(join(copy1MemRoot, "MEMORY.md"))).toBe(false);
		expect(existsSync(join(agentDir, "notes", projectSlug(copy1Cwd), "n1.md"))).toBe(false);

		// Custom trimmed name via options.name.
		const copy2 = duplicateBot("xiaozi", "xiaozi-custom", undefined, agentDir, { name: "  小紫实验版  " });
		expect(copy2.name).toBe("小紫实验版");
	});

	it("copies memory (excluding thread notes) and knowledge/skills only when opted in", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "src", name: "Source" }, agentDir);
		const sourceCwd = botWorkspaceDir("src", agentDir);

		const sourceMemRoot = getMemoryRoot(agentDir, memoryDirectoryFor(sourceCwd, "bot:src"));
		mkdirSync(join(sourceMemRoot, "threads"), { recursive: true });
		writeFileSync(join(sourceMemRoot, "MEMORY.md"), "remembered fact");
		writeFileSync(join(sourceMemRoot, "learned.md"), "learned lesson");
		writeFileSync(join(sourceMemRoot, "threads", "s1.md"), "private thread note");

		const sourceSlug = projectSlug(sourceCwd);
		mkdirSync(join(agentDir, "notes", sourceSlug), { recursive: true });
		writeFileSync(join(agentDir, "notes", sourceSlug, "note.md"), "project note");
		mkdirSync(join(agentDir, "plans", sourceSlug), { recursive: true });
		writeFileSync(join(agentDir, "plans", sourceSlug, "plan.md"), "project plan");
		mkdirSync(join(agentDir, "todos"), { recursive: true });
		writeFileSync(join(agentDir, "todos", `${sourceSlug}.json`), JSON.stringify([{ id: "1", text: "Check" }]));
		mkdirSync(join(sourceCwd, CONFIG_DIR_NAME, "skills", "deploy"), { recursive: true });
		writeFileSync(join(sourceCwd, CONFIG_DIR_NAME, "skills", "deploy", "SKILL.md"), "# Deploy");

		duplicateBot("src", "dst", "Source 2", agentDir, { copyMemory: true, copyKnowledge: true });

		const destCwd = botWorkspaceDir("dst", agentDir);
		const destMemRoot = getMemoryRoot(agentDir, memoryDirectoryFor(destCwd, "bot:dst"));
		expect(readFileSync(join(destMemRoot, "MEMORY.md"), "utf8")).toBe("remembered fact");
		expect(readFileSync(join(destMemRoot, "learned.md"), "utf8")).toBe("learned lesson");
		expect(existsSync(join(destMemRoot, "threads"))).toBe(false);

		const destSlug = projectSlug(destCwd);
		expect(readFileSync(join(agentDir, "notes", destSlug, "note.md"), "utf8")).toBe("project note");
		expect(readFileSync(join(agentDir, "plans", destSlug, "plan.md"), "utf8")).toBe("project plan");
		expect(JSON.parse(readFileSync(join(agentDir, "todos", `${destSlug}.json`), "utf8"))).toEqual([
			{ id: "1", text: "Check" },
		]);
		expect(readFileSync(join(destCwd, CONFIG_DIR_NAME, "skills", "deploy", "SKILL.md"), "utf8")).toBe("# Deploy");
	});
});
