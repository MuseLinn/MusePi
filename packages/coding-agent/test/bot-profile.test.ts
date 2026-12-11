import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AORA_BODY_IDS, BOT_FACE_FAMILIES, BOT_TINTS, PET_BODY_IDS } from "@musepi/pi-coding-agent/bots/look";
import { readBot, readBotPersona, writeBot, writeBotPersonaPart } from "@musepi/pi-coding-agent/bots/store";
import { createManageBotProfileTool } from "@musepi/pi-coding-agent/tools/manage-bot-profile";

function tempAgentDir(): string {
	delete process.env.MUSEPI_BOT_WORKSPACE;
	return mkdtempSync(join(tmpdir(), "bot-profile-"));
}

function seed(
	agentDir: string,
	patch: Partial<{
		name: string;
		avatar: string;
		color: string;
		preset: string;
		model: string;
		workspace: string;
	}> = {},
) {
	writeBot(
		{
			id: "marvin",
			name: "Marvin",
			avatar: "orbs",
			color: "#22c55e",
			preset: "work",
			model: "mock/mock-model",
			workspace: "/tmp/marvin",
			pinned: true,
			...patch,
		},
		agentDir,
	);
}

async function run(agentDir: string, args: Record<string, unknown>, botId = "marvin") {
	const tool = createManageBotProfileTool({ botId, agentDir: () => agentDir });
	const result = (await tool.execute("call", args as never, undefined, {} as never, undefined)) as {
		content: Array<{ text: string }>;
	};
	return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

describe("manage_bot_profile", () => {
	test("get returns the current look and the legal catalogue", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir);
		writeBotPersonaPart("marvin", "soul", "先确认再动手。", agentDir);
		const result = await run(agentDir, { action: "get" });
		expect(result.ok).toBe(true);
		expect(result.id).toBe("marvin");
		expect(result.name).toBe("Marvin");
		expect(result.avatar).toBe("orbs");
		expect(result.color).toBe("#22c55e");
		expect(result.families).toEqual([...BOT_FACE_FAMILIES]);
		expect(result.styles).toEqual({ aora: [...AORA_BODY_IDS], pet: [...PET_BODY_IDS] });
		expect(result.colors).toEqual([...BOT_TINTS]);
		expect((result.persona as { soul: string }).soul).toBe("先确认再动手。");
		expect(result).not.toHaveProperty("preset");
		expect(result).not.toHaveProperty("model");
		expect(result).not.toHaveProperty("workspace");
	});

	test("update merges name, avatar and colour without wiping the rest of the identity", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir);
		const result = await run(agentDir, {
			action: "update",
			name: "  Eddy  ",
			avatar: "aora/blob",
			color: "#2563eb",
		});
		expect(result.ok).toBe(true);
		expect(result.name).toBe("Eddy");
		expect(result.avatar).toBe("aora/blob");
		expect(result.color).toBe("#2563eb");
		const stored = readBot("marvin", agentDir)!;
		expect(stored).toMatchObject({
			id: "marvin",
			name: "Eddy",
			avatar: "aora/blob",
			color: "#2563eb",
			preset: "work",
			model: "mock/mock-model",
			workspace: "/tmp/marvin",
			pinned: true,
		});
	});

	test("update of a single field leaves the others alone", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir, { avatar: "aora/mochi", color: "#7c3aed" });
		const result = await run(agentDir, { action: "update", name: "Eddie" });
		expect(result.ok).toBe(true);
		expect(result.avatar).toBe("aora/mochi");
		expect(result.color).toBe("#7c3aed");
		expect(readBot("marvin", agentDir)?.preset).toBe("work");
	});

	test("update accepts an r22 companion style from the shared catalogue", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir);
		const result = await run(agentDir, { action: "update", avatar: "pet/heart", color: "#2563eb" });
		expect(result.ok).toBe(true);
		expect(result.avatar).toBe("pet/heart");
		expect(readBot("marvin", agentDir)?.avatar).toBe("pet/heart");
		const rejected = await run(agentDir, { action: "update", avatar: "pet/square" });
		expect(rejected.ok).toBe(false);
		expect(String(rejected.error)).toMatch(/unknown pet style/i);
		expect(readBot("marvin", agentDir)?.avatar).toBe("pet/heart");
	});

	test("rejects an invented avatar or colour", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir);
		const badAvatar = await run(agentDir, { action: "update", avatar: "fluffy/fox" });
		expect(badAvatar.ok).toBe(false);
		expect(String(badAvatar.error)).toMatch(/unknown avatar/i);
		const badStyle = await run(agentDir, { action: "update", avatar: "aora/not-a-shape" });
		expect(badStyle.ok).toBe(false);
		expect(String(badStyle.error)).toMatch(/unknown aora style/i);
		const badColor = await run(agentDir, { action: "update", color: "#ffffff" });
		expect(badColor.ok).toBe(false);
		expect(String(badColor.error)).toMatch(/unknown colour/i);
		expect(readBot("marvin", agentDir)).toMatchObject({
			name: "Marvin",
			avatar: "orbs",
			color: "#22c55e",
			preset: "work",
		});
	});

	test("rejects an empty or overlong name, and a no-op update", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir);
		expect((await run(agentDir, { action: "update", name: "   " })).ok).toBe(false);
		expect((await run(agentDir, { action: "update", name: "x".repeat(41) })).ok).toBe(false);
		expect((await run(agentDir, { action: "update" })).ok).toBe(false);
		expect(readBot("marvin", agentDir)?.name).toBe("Marvin");
	});

	test("cannot be pointed at a different bot", async () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "eddie", name: "Eddie", preset: "chat" }, agentDir);
		seed(agentDir);
		const result = await run(agentDir, { action: "update", name: "Stolen" }, "marvin");
		expect(result.ok).toBe(true);
		expect(readBot("eddie", agentDir)?.name).toBe("Eddie");
		expect(readBot("marvin", agentDir)?.name).toBe("Stolen");
	});

	test("can rewrite a persona note without touching the machine fields", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir);
		const result = await run(agentDir, { action: "update", soul: "先确认再动手。" });
		expect(result.ok).toBe(true);
		expect(readBotPersona("marvin", agentDir).soul).toBe("先确认再动手。");
		expect(readBot("marvin", agentDir)?.preset).toBe("work");
	});

	test("get and update declare read and auto-approved write tiers", () => {
		const tool = createManageBotProfileTool({ botId: "marvin", agentDir: () => tempAgentDir() });
		const approval = tool.approval;
		expect(typeof approval).toBe("function");
		if (typeof approval !== "function") return;
		expect(approval({ action: "get" })).toBe("read");
		expect(approval({ action: "update" })).toEqual({ tier: "write", policy: "allow" });
	});
});
