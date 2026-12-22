import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateDaemonDirForTest } from "../../test/helpers/daemon-dir";
import { MODELS_YML } from "../../test/helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../../test/helpers/isolate-agent-dir";
import { createManageBotProfileTool } from "../tools/manage-bot-profile";
import {
	BOT_AVATAR_PHOTO_MAX_BYTES,
	botWorkspaceDir,
	normalizeBotAvatarPhotoFromFile,
	normalizeBotAvatarPhotoFromInput,
	readBot,
	readBotAvatarPhoto,
	writeBot,
} from "./store";

const daemon = isolateDaemonDirForTest("bot-avatar-tools-daemon-", import.meta.dir, "bot avatar tools tests");
const { DaemonSessionHost } = await import("../daemon/session-host");
const { createCreateBotTool, createUpdateBotTool } = await import("../tools/bot-team");

const cleanupTasks: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanupTasks.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

afterEach(async () => {
	for (const task of cleanupTasks.splice(0).reverse()) await task();
});

async function makeLargeNoisyPng(size = 800): Promise<Buffer> {
	// Pseudo-random RGB noise does not compress well in PNG, guaranteeing > 256 KiB raw bytes.
	const raw = Buffer.allocUnsafe(size * size * 3);
	for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 73 + (i >> 3) * 19) & 0xff;
	const sharpModule: string = "sharp";
	const mod = (await import(sharpModule)) as {
		default: (
			input: Buffer,
			opts: { raw: { width: number; height: number; channels: number } },
		) => {
			png(opts: { compressionLevel: number }): { toBuffer(): Promise<Buffer> };
		};
	};
	return mod
		.default(raw, { raw: { width: size, height: size, channels: 3 } })
		.png({ compressionLevel: 0 })
		.toBuffer();
}

const STAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  <polygon points="60,8 74,44 112,44 82,68 92,106 60,84 28,106 38,68 8,44 46,44" fill="#7c3aed"/>
</svg>`;

describe("bot avatar normalization, SVG rasterization, and team tools", () => {
	it("auto-resizes and compresses oversized raster images to <= 256 KiB", async () => {
		const hugePng = await makeLargeNoisyPng(800);
		expect(hugePng.length).toBeGreaterThan(BOT_AVATAR_PHOTO_MAX_BYTES);

		const dataUrl = `data:image/png;base64,${hugePng.toString("base64")}`;
		const res = await normalizeBotAvatarPhotoFromInput(dataUrl);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.bytes.length).toBeLessThanOrEqual(BOT_AVATAR_PHOTO_MAX_BYTES);
		const meta = await new Bun.Image(res.bytes).metadata();
		expect(meta.width).toBe(256);
		expect(meta.height).toBe(256);
	});

	it("rasterizes raw <svg>, SVG data URLs, and .svg files to PNG while blocking unsafe SVGs", async () => {
		const rawRes = await normalizeBotAvatarPhotoFromInput(STAR_SVG);
		expect(rawRes.ok).toBe(true);
		if (rawRes.ok) {
			expect(rawRes.mime).toBe("image/png");
			const meta = await new Bun.Image(rawRes.bytes).metadata();
			expect(meta.width).toBe(256);
			expect(meta.height).toBe(256);
		}

		const dataUrlRes = await normalizeBotAvatarPhotoFromInput(
			`data:image/svg+xml;base64,${Buffer.from(STAR_SVG, "utf8").toString("base64")}`,
		);
		expect(dataUrlRes.ok).toBe(true);

		const scriptSvg = await normalizeBotAvatarPhotoFromInput(
			`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
		);
		expect(scriptSvg.ok).toBe(false);

		const remoteSvg = await normalizeBotAvatarPhotoFromInput(
			`<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>`,
		);
		expect(remoteSvg.ok).toBe(false);
	});

	it("manage_bot_profile sets SVG/large avatars and attaches image block only when includeAvatarImage is true", async () => {
		const agentDir = makeTempDir("musepi-avatar-profile-");
		writeBot({ id: "purple", name: "小紫", avatar: "pet/star" }, agentDir);
		const tool = createManageBotProfileTool({ botId: "purple", agentDir: () => agentDir });

		// Update with raw SVG markup directly.
		const updated = await tool.execute("c1", { action: "update", avatar: STAR_SVG }, undefined as any, {} as any);
		const updatedJson = JSON.parse((updated.content[0] as { text: string }).text);
		expect(updatedJson.ok).toBe(true);
		expect(updatedJson.avatar).toBe("photo");
		expect(updatedJson.hasAvatarPhoto).toBe(true);

		const stored = readBotAvatarPhoto("purple", agentDir);
		expect(stored).not.toBeNull();
		expect(stored!.mime).toBe("image/png");

		// Default get does NOT attach image bytes.
		const plainGet = await tool.execute("c2", { action: "get" }, undefined as any, {} as any);
		expect(plainGet.content.length).toBe(1);
		expect(plainGet.content[0]?.type).toBe("text");

		// get with includeAvatarImage: true attaches the real image block.
		const imageGet = await tool.execute(
			"c3",
			{ action: "get", includeAvatarImage: true },
			undefined as any,
			{} as any,
		);
		expect(imageGet.content.length).toBe(2);
		expect(imageGet.content[1]?.type).toBe("image");
		const imgBlock = imageGet.content[1] as { type: "image"; data: string; mimeType: string };
		expect(imgBlock.mimeType).toBe("image/png");
		expect(Buffer.from(imgBlock.data, "base64").equals(stored!.bytes)).toBe(true);
	});

	it("blocks reading avatar files from MusePi internal data dir or another private bot's workspace", async () => {
		const agentDir = makeTempDir("musepi-avatar-sec-");
		const privateWs = makeTempDir("musepi-private-ws-");
		writeBot({ id: "chief", name: "Chief", main: true }, agentDir);
		writeBot({ id: "secret", name: "Secret", private: true, workspace: privateWs }, agentDir);

		const secretImg = join(privateWs, "face.svg");
		writeFileSync(secretImg, STAR_SVG, "utf8");
		const blockedPrivate = await normalizeBotAvatarPhotoFromFile(secretImg, {
			baseDir: botWorkspaceDir("chief", agentDir),
			agentDir,
			callerBotId: "chief",
			targetBotId: "writer",
		});
		expect(blockedPrivate.ok).toBe(false);
		if (!blockedPrivate.ok) expect(blockedPrivate.error).toContain("private bot");

		const internalImg = join(agentDir, "bots", "chief", "leak.svg");
		writeFileSync(internalImg, STAR_SVG, "utf8");
		const blockedInternal = await normalizeBotAvatarPhotoFromFile(internalImg, {
			baseDir: botWorkspaceDir("chief", agentDir),
			agentDir,
			callerBotId: "chief",
			targetBotId: "chief",
		});
		expect(blockedInternal.ok).toBe(false);
		if (!blockedInternal.ok) expect(blockedInternal.error).toContain("internal data");
	});

	it("allows Main Bot to create_bot with avatar/color and update_bot teammates from Main Bot's workspace or local path", async () => {
		const configRoot = await isolateConfigRootForTest("bot-avatar-config-");
		const agentDir = await isolateAgentDirForTest("bot-avatar-tools-");
		cleanupTasks.push(async () => {
			await restoreAgentDirForTest(agentDir);
			await restoreConfigRootForTest(configRoot);
		});
		await Bun.write(join(agentDir, "models.yml"), MODELS_YML);
		writeBot({ id: "chief", name: "Chief", main: true }, agentDir);
		writeBot({ id: "writer", name: "Writer" }, agentDir);

		const externalDir = makeTempDir("musepi-avatar-ext-");
		const chiefWs = botWorkspaceDir("chief", agentDir);
		mkdirSync(chiefWs, { recursive: true });
		writeFileSync(join(chiefWs, "writer-face.svg"), STAR_SVG, "utf8");
		const externalPngPath = join(externalDir, "newbot-huge.png");
		writeFileSync(externalPngPath, await makeLargeNoisyPng(640));

		expect(daemon.daemonDir.length).toBeGreaterThan(0);
		const host = new DaemonSessionHost();
		const chiefHandle = host.botMcpToolHandles("chief").team;
		const createTool = createCreateBotTool(chiefHandle);
		const updateTool = createUpdateBotTool(chiefHandle);

		// 1. create_bot with oversized external photo path + theme color in one call
		const createdRaw = await createTool.execute(
			"t1",
			{ name: "Designer", title: "画师", avatar: externalPngPath, color: "#7c3aed" },
			undefined as any,
			{} as any,
		);
		const created = JSON.parse((createdRaw.content[0] as { text: string }).text);
		expect(created.ok).toBe(true);
		const designer = readBot(created.bot.botId, agentDir);
		expect(designer?.avatar).toBe("photo");
		expect(designer?.color).toBe("#7c3aed");
		const designerPhoto = readBotAvatarPhoto(created.bot.botId, agentDir);
		expect(designerPhoto).not.toBeNull();
		expect(designerPhoto!.bytes.length).toBeLessThanOrEqual(BOT_AVATAR_PHOTO_MAX_BYTES);

		// 2. update_bot teammate using a relative SVG path stored in Main Bot's own workspace
		const updatedRaw = await updateTool.execute(
			"t2",
			{ bot: "Writer", avatar: "writer-face.svg" },
			undefined as any,
			{} as any,
		);
		const updated = JSON.parse((updatedRaw.content[0] as { text: string }).text);
		expect(updated.ok).toBe(true);
		expect(readBot("writer", agentDir)?.avatar).toBe("photo");
		const writerPhoto = readBotAvatarPhoto("writer", agentDir);
		expect(writerPhoto).not.toBeNull();
		expect(writerPhoto!.mime).toBe("image/png");
	});
});
