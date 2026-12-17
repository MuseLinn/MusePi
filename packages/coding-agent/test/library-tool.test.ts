import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { writeBot } from "@musepi/pi-coding-agent/bots/store";
import { type SettingPath, Settings } from "@musepi/pi-coding-agent/config/settings";
import { createTools, type ToolSession } from "@musepi/pi-coding-agent/tools";
import { LibraryTool, type LibraryToolDetails } from "@musepi/pi-coding-agent/tools/library";
import { getAgentDir, setAgentDir } from "@musepi/pi-utils/dirs";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "./helpers/isolate-agent-dir";

let isolated = "";
let original: string | undefined;
const tempDirs: string[] = [];

function tempWorkspace(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function writeArtifact(cwd: string, dir: string, title = "Demo Page", content = "<h1>v1</h1>"): void {
	const abs = path.join(cwd, ...dir.split("/"));
	fs.mkdirSync(abs, { recursive: true });
	fs.writeFileSync(path.join(abs, "index.html"), content, "utf8");
	fs.writeFileSync(
		path.join(abs, "artifact.manifest.json"),
		JSON.stringify({ entry: "index.html", kind: "page", renderer: "html", title, description: "A demo artifact" }),
		"utf8",
	);
}

function makeSession(
	cwd: string,
	options: {
		botId?: string;
		botLane?: boolean;
		sessionId?: string | null;
		settings?: Partial<Record<SettingPath, unknown>>;
	} = {},
): ToolSession {
	return {
		cwd,
		hasUI: false,
		skipPythonPreflight: true,
		getSessionFile: () => null,
		getSessionSpawns: () => "*",
		getSessionId: () => options.sessionId ?? null,
		...(options.botId !== undefined ? { botId: options.botId } : {}),
		...(options.botLane !== undefined ? { botLane: options.botLane } : {}),
		settings: Settings.isolated(options.settings ?? {}),
	};
}

beforeAll(async () => {
	original = getAgentDir();
	isolated = await isolateAgentDirForTest("library-tool-test-");
	setAgentDir(isolated);
}, 30_000);

afterAll(async () => {
	if (original !== undefined) setAgentDir(original);
	await restoreAgentDirForTest(isolated);
}, 30_000);

afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function detailsOf(result: { details?: LibraryToolDetails }): LibraryToolDetails {
	return result.details ?? { action: "" };
}

describe("library tool", () => {
	it("saves, lists, updates, pins, renames and removes an app through one verb entry", async () => {
		const cwd = tempWorkspace("musepi-library-tool-");
		writeArtifact(cwd, "proj/demo");
		const tool = new LibraryTool(makeSession(cwd));
		let call = 0;
		const nextCall = () => `call-${++call}`;

		const saved = await tool.execute(nextCall(), { action: "save", dir: "proj/demo" });
		expect(saved.isError).not.toBe(true);
		const saveDetails = detailsOf(saved);
		expect(saveDetails.action).toBe("save");
		expect(saveDetails.created).toBe(true);
		expect(saveDetails.app).toMatchObject({ name: "Demo Page", description: "A demo artifact", rev: 0 });
		expect(saved.content[0]?.type === "text" ? saved.content[0].text : "").toContain("Saved new app");
		const appId = saveDetails.app!.id;

		// Saving the same source again appends a revision to the same app.
		writeArtifact(cwd, "proj/demo", "Demo Page", "<h1>v2</h1>");
		const second = await tool.execute(nextCall(), { action: "save", dir: "proj/demo" });
		expect(detailsOf(second)).toMatchObject({ action: "save", created: false, app: { id: appId, rev: 1 } });
		expect(detailsOf(second).app?.revisions).toHaveLength(2);

		const listed = await tool.execute(nextCall(), { action: "list" });
		const listDetails = detailsOf(listed);
		expect(listDetails.action).toBe("list");
		expect(listDetails.items?.some(item => item.id === `app:${appId}`)).toBe(true);
		expect(listDetails.counts?.app).toBe(1);
		expect(listed.content[0]?.type === "text" ? listed.content[0].text : "").toContain("Demo Page");

		const filtered = await tool.execute(nextCall(), { action: "list", category: "app", query: "demo" });
		expect(detailsOf(filtered).items?.map(item => item.kind)).toEqual(["app"]);

		writeArtifact(cwd, "proj/demo", "Demo Page", "<h1>v3</h1>");
		const updated = await tool.execute(nextCall(), {
			action: "update",
			id: `app:${appId}`,
			name: "Renamed via update",
		});
		expect(detailsOf(updated)).toMatchObject({
			action: "update",
			app: { id: appId, rev: 2, name: "Renamed via update" },
		});

		const pinned = await tool.execute(nextCall(), { action: "pin", id: appId, rev: 0 });
		expect(detailsOf(pinned).app).toMatchObject({ id: appId, pinnedRev: 0 });
		expect(pinned.content[0]?.type === "text" ? pinned.content[0].text : "").toContain("Version 1");

		const unpinned = await tool.execute(nextCall(), { action: "pin", id: appId });
		expect(detailsOf(unpinned).app?.pinnedRev).toBeUndefined();
		expect(unpinned.content[0]?.type === "text" ? unpinned.content[0].text : "").toContain("newest revision");

		const renamed = await tool.execute(nextCall(), {
			action: "rename",
			id: appId,
			name: "Final Name",
			description: "final",
		});
		expect(detailsOf(renamed).app).toMatchObject({ id: appId, name: "Final Name", description: "final" });

		const removed = await tool.execute(nextCall(), { action: "remove", id: `app:${appId}` });
		expect(removed.isError).not.toBe(true);
		expect(detailsOf(removed).action).toBe("remove");
		const afterRemove = await tool.execute(nextCall(), { action: "list" });
		expect(detailsOf(afterRemove).items?.some(item => item.kind === "app")).toBe(false);
	});

	it("attributes saves from a bot lane session to that bot and scopes list to the bot", async () => {
		const botWorkspace = tempWorkspace("musepi-library-tool-bot-ws-");
		const otherWorkspace = tempWorkspace("musepi-library-tool-workbench-");
		writeBot({ id: "bot-a", name: "Alpha", workspace: botWorkspace }, isolated);
		writeArtifact(botWorkspace, "proj/bot-page", "Bot Page");
		writeArtifact(otherWorkspace, "proj/wb-page", "Workbench Page");

		const botTool = new LibraryTool(
			makeSession(botWorkspace, { botId: "bot-a", botLane: true, sessionId: "session-42" }),
		);
		const saved = await botTool.execute("call-bot-1", { action: "save", dir: "proj/bot-page" });
		const app = detailsOf(saved).app!;
		expect(app.ownerBotId).toBe("bot-a");
		expect(app.createdBy).toBe("bot");
		expect(app.chat).toEqual({ sessionId: "session-42", messageId: "call-bot-1" });

		const botList = await botTool.execute("call-bot-2", { action: "list" });
		const botItems = detailsOf(botList).items ?? [];
		expect(botItems.some(item => item.id === `app:${app.id}`)).toBe(true);
		expect(botItems.some(item => item.kind === "artifact" && item.title === "Bot Page")).toBe(true);
		expect(botItems.some(item => item.kind === "artifact" && item.title === "Workbench Page")).toBe(false);
		expect(botItems.some(item => item.kind === "board")).toBe(false);

		const workbenchTool = new LibraryTool(makeSession(otherWorkspace));
		const wbList = await workbenchTool.execute("call-wb-1", { action: "list" });
		const wbItems = detailsOf(wbList).items ?? [];
		expect(wbItems.some(item => item.id === `app:${app.id}`)).toBe(true);
		expect(wbItems.some(item => item.kind === "artifact" && item.title === "Workbench Page")).toBe(true);

		const wbSave = await workbenchTool.execute("call-wb-2", { action: "save", dir: "proj/wb-page" });
		expect(detailsOf(wbSave).app?.ownerBotId).toBeUndefined();
		expect(detailsOf(wbSave).app?.createdBy).toBe("user");
		expect(detailsOf(wbSave).app?.chat).toEqual({ messageId: "call-wb-2" });
	});

	it("returns structured error details for missing inputs, invalid paths and unknown apps", async () => {
		const cwd = tempWorkspace("musepi-library-tool-errors-");
		const tool = new LibraryTool(makeSession(cwd));

		const missingDir = await tool.execute("e1", { action: "save" });
		expect(missingDir.isError).toBe(true);
		expect(detailsOf(missingDir)).toMatchObject({ action: "save", error: expect.stringMatching(/save needs dir/) });
		expect(missingDir.content[0]?.type === "text" ? missingDir.content[0].text : "").toContain("save needs dir");

		const escaped = await tool.execute("e2", { action: "save", dir: "../escape" });
		expect(escaped.isError).toBe(true);
		expect(detailsOf(escaped).error).toMatch(/escapes/);

		const missingArtifact = await tool.execute("e3", { action: "save", dir: "nope" });
		expect(missingArtifact.isError).toBe(true);
		expect(detailsOf(missingArtifact).error).toMatch(/missing or invalid/);

		const unknownApp = await tool.execute("e4", { action: "update", id: "la_doesnotexist0000" });
		expect(unknownApp.isError).toBe(true);
		expect(detailsOf(unknownApp)).toMatchObject({ action: "update", error: expect.stringMatching(/Unknown app/) });

		const noId = await tool.execute("e5", { action: "remove" });
		expect(noId.isError).toBe(true);
		expect(detailsOf(noId).error).toMatch(/id is required/);

		const badRev = await tool.execute("e6", { action: "pin", id: "la_2111111111111111", rev: -1 });
		expect(badRev.isError).toBe(true);
		expect(detailsOf(badRev).error).toMatch(/rev must be/);

		const invalidCategory = await tool.execute("e7", { action: "list", category: "bogus" });
		expect(invalidCategory.isError).not.toBe(true);
		expect(detailsOf(invalidCategory).action).toBe("list");
	});

	it("progresses through save and update reflecting real content changes", async () => {
		const cwd = tempWorkspace("musepi-library-tool-content-");
		writeArtifact(cwd, "proj/demo", "Demo Page", "<h1>first</h1>");
		const tool = new LibraryTool(makeSession(cwd));
		const saved = await tool.execute("c1", { action: "save", dir: "proj/demo" });
		const id = detailsOf(saved).app!.id;
		writeArtifact(cwd, "proj/demo", "Demo Page", "<h1>second</h1>");
		const updated = await tool.execute("c2", { action: "update", id });
		expect(detailsOf(updated).app?.revisions).toHaveLength(2);
		expect(updated.content[0]?.type === "text" ? updated.content[0].text : "").toContain("Version 2");
	});

	it("attaches a bounded effective-revision preview only for visual renderers", async () => {
		const cwd = tempWorkspace("musepi-library-tool-preview-");
		writeArtifact(cwd, "proj/demo", "Demo Page", "<h1>first</h1>");
		const tool = new LibraryTool(makeSession(cwd));
		const saved = await tool.execute("p1", { action: "save", dir: "proj/demo" });
		const saveDetails = detailsOf(saved);
		expect(saveDetails.preview).toMatchObject({ renderer: "html", artifactKind: "page", rev: 0 });
		expect(saveDetails.preview?.content).toContain("<h1>first</h1>");
		const id = saveDetails.app!.id;

		writeArtifact(cwd, "proj/demo", "Demo Page", "<h1>second</h1>");
		const updated = await tool.execute("p2", { action: "update", id });
		expect(detailsOf(updated).preview).toMatchObject({ rev: 1 });
		expect(detailsOf(updated).preview?.content).toContain("<h1>second</h1>");

		const pinned = await tool.execute("p3", { action: "pin", id, rev: 0 });
		expect(detailsOf(pinned).preview).toMatchObject({ rev: 0 });
		expect(detailsOf(pinned).preview?.content).toContain("<h1>first</h1>");

		const unpinned = await tool.execute("p4", { action: "pin", id });
		expect(detailsOf(unpinned).preview?.rev).toBe(1);

		// Source-only renderer: no preview excerpt (the card keeps its icon cover).
		writeArtifact(cwd, "proj/code", "Code Demo", "<div/>");
		fs.writeFileSync(
			path.join(cwd, "proj/code/artifact.manifest.json"),
			JSON.stringify({ entry: "index.html", kind: "component", renderer: "react-component", title: "Code Demo" }),
			"utf8",
		);
		const codeSaved = await tool.execute("p5", { action: "save", dir: "proj/code" });
		expect(detailsOf(codeSaved).preview).toBeUndefined();

		// Oversized document: no excerpt, so the tool payload stays bounded.
		writeArtifact(cwd, "proj/big", "Big Page", `<h1>big</h1>${"<p>x</p>".repeat(10000)}`);
		const bigSaved = await tool.execute("p6", { action: "save", dir: "proj/big" });
		expect(detailsOf(bigSaved).preview).toBeUndefined();
	});

	it("is included in the built-in tool factory and can be listed by name", async () => {
		const cwd = tempWorkspace("musepi-library-tool-registry-");
		const session = makeSession(cwd);
		const tools = await createTools(session);
		expect(tools.some(tool => tool.name === "library")).toBe(true);
		const only = await createTools(session, ["library"]);
		expect(only.map(tool => tool.name)).toContain("library");
	});
});
