import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AORA_BODY_IDS,
	BOT_FACE_FAMILIES,
	BOT_TINTS,
	PET_BODY_IDS,
	PIXEL_PET_BODY_IDS,
} from "@musepi/pi-coding-agent/bots/look";
import {
	botHasAvatarPhoto,
	readBot,
	readBotAvatarPhoto,
	readBotPersona,
	writeBot,
	writeBotPersonaPart,
} from "@musepi/pi-coding-agent/bots/store";
import { createManageBotProfileTool } from "@musepi/pi-coding-agent/tools/manage-bot-profile";

function tempAgentDir(): string {
	delete process.env.MUSEPI_BOT_WORKSPACE;
	return mkdtempSync(join(tmpdir(), "bot-profile-"));
}

function seed(
	agentDir: string,
	patch: Partial<{
		name: string;
		title: string;
		description: string;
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
		expect(result.styles).toEqual({
			aora: [...AORA_BODY_IDS],
			pet: [...PET_BODY_IDS],
			pixel: [...PIXEL_PET_BODY_IDS],
		});
		expect(result.colors).toEqual([...BOT_TINTS]);
		expect((result.persona as { soul: string }).soul).toBe("先确认再动手。");
		expect(result).not.toHaveProperty("preset");
		expect(result.model).toBe("mock/mock-model");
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
		const rejected = await run(agentDir, { action: "update", avatar: "pet/noteHint" });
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

	test("get returns title and description, update writes them, and empty clears", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir, { title: "画师", description: "负责视觉设计" });
		const got = await run(agentDir, { action: "get" });
		expect(got.title).toBe("画师");
		expect(got.description).toBe("负责视觉设计");

		const updated = await run(agentDir, {
			action: "update",
			title: "  代码审查员  ",
			description: "  审查代码并指出风险  ",
		});
		expect(updated.ok).toBe(true);
		expect(updated.title).toBe("代码审查员");
		expect(updated.description).toBe("审查代码并指出风险");
		expect(readBot("marvin", agentDir)).toMatchObject({
			title: "代码审查员",
			description: "审查代码并指出风险",
			preset: "work",
			model: "mock/mock-model",
		});

		const cleared = await run(agentDir, { action: "update", title: "", description: "   " });
		expect(cleared.ok).toBe(true);
		expect(cleared.title).toBe("");
		expect(cleared.description).toBe("");
		expect(readBot("marvin", agentDir)?.title).toBeUndefined();
		expect(readBot("marvin", agentDir)?.description).toBeUndefined();
	});

	test("schema declares title and description, and no preset or engine key", () => {
		const tool = createManageBotProfileTool({ botId: "marvin", agentDir: () => tempAgentDir() });
		const toJsonSchema = (tool.parameters as { toJsonSchema?: () => unknown }).toJsonSchema;
		expect(typeof toJsonSchema).toBe("function");
		const schema = toJsonSchema!.call(tool.parameters) as { properties?: Record<string, unknown> };
		expect(schema.properties).toHaveProperty("title");
		expect(schema.properties).toHaveProperty("description");
		expect(schema.properties).not.toHaveProperty("preset");
		expect(schema.properties).not.toHaveProperty("engine");
	});

	test("rejects an overlong title or description without writing", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir, { title: "画师", description: "负责视觉设计" });
		// Caps follow the settings fields' own caliber: title 24, description 80.
		const badTitle = await run(agentDir, { action: "update", title: "x".repeat(25) });
		expect(badTitle.ok).toBe(false);
		expect(String(badTitle.error)).toMatch(/title must be at most 24 characters/);
		const badDescription = await run(agentDir, { action: "update", description: "x".repeat(81) });
		expect(badDescription.ok).toBe(false);
		expect(String(badDescription.error)).toMatch(/description must be at most 80 characters/);
		// Boundary values pass.
		const atLimit = await run(agentDir, {
			action: "update",
			title: "x".repeat(24),
			description: "y".repeat(80),
		});
		expect(atLimit.ok).toBe(true);
		expect(readBot("marvin", agentDir)).toMatchObject({ title: "x".repeat(24), description: "y".repeat(80) });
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

	test("a bot may change its own model (and clear it back to inherited)", async () => {
		const agentDir = tempAgentDir();
		seed(agentDir);
		const moved = await run(agentDir, { action: "update", model: "mock/other-model:high" });
		expect(moved.ok).toBe(true);
		expect(moved.model).toBe("mock/other-model:high");
		expect(readBot("marvin", agentDir)?.model).toBe("mock/other-model:high");
		expect(readBot("marvin", agentDir)?.preset).toBe("work");

		const cleared = await run(agentDir, { action: "update", model: "" });
		expect(cleared.ok).toBe(true);
		expect(cleared.model).toBe("");
		expect(readBot("marvin", agentDir)?.model).toBeUndefined();
	});

	test("a bot may wear a photo supplied as a data URL or workspace file", async () => {
		const agentDir = tempAgentDir();
		// The workspace must live OUTSIDE the agent dir (resolveBotWorkspace
		// refuses agent-data folders as bot workspaces).
		const workspace = mkdtempSync(join(tmpdir(), "bot-profile-ws-"));
		seed(agentDir, { workspace });
		const bytes = Buffer.from("fake-png-bytes");

		const viaDataUrl = await run(agentDir, {
			action: "update",
			avatar: `data:image/png;base64,${bytes.toString("base64")}`,
		});
		expect(viaDataUrl.ok).toBe(true);
		expect(viaDataUrl.avatar).toBe("photo");
		expect(botHasAvatarPhoto("marvin", agentDir)).toBe(true);
		expect(readBotAvatarPhoto("marvin", agentDir)?.bytes.equals(bytes)).toBe(true);

		writeFileSync(join(workspace, "face2.jpg"), Buffer.from("jpeg-bytes"));
		const viaFile = await run(agentDir, { action: "update", avatar: "face2.jpg" });
		expect(viaFile.ok).toBe(true);
		expect(readBotAvatarPhoto("marvin", agentDir)?.mime).toBe("image/jpeg");

		// A file inside MusePi's internal data directory is refused.
		const outside = join(agentDir, "outside.png");
		writeFileSync(outside, bytes);
		const rejected = await run(agentDir, { action: "update", avatar: outside });
		expect(rejected.ok).toBe(false);
		expect(String(rejected.error)).toMatch(/MusePi internal data directory/);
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
