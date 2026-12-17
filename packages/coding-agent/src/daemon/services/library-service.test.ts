import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	LIBRARY_CATEGORIES,
	LIBRARY_FILE_IMAGE_MAX_BYTES,
	LIBRARY_FILE_MEDIA_MAX_BYTES,
	LIBRARY_FILE_TEXT_MAX_BYTES,
	type LibraryItem,
} from "@musepi/library";
import type { BoardRecord } from "../../board/store";
import type { BotIdentity } from "../../bots/store";
import type {
	LibraryBotSkills,
	LibraryMemoryFileRead,
	LibraryMemoryWorkspace,
	LibraryServiceDeps,
} from "./library-service";
import { LibraryService } from "./library-service";

const tempDirs: string[] = [];

function makeTemp(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
	agentDir: string;
	workspaces: Record<string, string>;
	bots: BotIdentity[];
	skills: Record<string, LibraryBotSkills>;
	memory: Record<string, LibraryMemoryWorkspace>;
	memoryContent: Record<string, LibraryMemoryFileRead>;
	boards: BoardRecord[];
	service: LibraryService;
	setDeps(overrides: Partial<LibraryServiceDeps>): void;
}

function makeFixture(): Fixture {
	const agentDir = makeTemp("musepi-library-svc-");
	const workspaceA = path.join(makeTemp("musepi-library-ws-a-"), "bot-a");
	const workspaceB = path.join(makeTemp("musepi-library-ws-b-"), "bot-b");
	fs.mkdirSync(workspaceA, { recursive: true });
	fs.mkdirSync(workspaceB, { recursive: true });
	const bots: BotIdentity[] = [
		{ id: "bot-a", name: "Alpha Bot", color: "#ff0000", workspace: workspaceA },
		{ id: "bot-b", name: "Beta Bot", workspace: workspaceB },
	];
	const skills: Record<string, LibraryBotSkills> = {
		"bot-a": { approved: [], pending: [] },
		"bot-b": { approved: [], pending: [] },
	};
	const memory: Record<string, LibraryMemoryWorkspace> = {};
	const memoryContent: Record<string, LibraryMemoryFileRead> = {};
	const boards: BoardRecord[] = [];

	const baseDeps = (): LibraryServiceDeps => ({
		agentDir: () => agentDir,
		cwd: () => workspaceA,
		listBots: () => bots,
		botSkills: botId => skills[botId] ?? { approved: [], pending: [] },
		readBoards: () => boards,
		memoryWorkspace: async ({ botId }) => memory[botId] ?? null,
		memoryRead: async ({ botId, name }) => {
			const key = `${botId}:${name}`;
			return memoryContent[key] ?? null;
		},
	});

	let activeDeps = baseDeps();
	const service = new LibraryService(activeDeps);
	const fixture: Fixture = {
		agentDir,
		workspaces: { "bot-a": workspaceA, "bot-b": workspaceB },
		bots,
		skills,
		memory,
		memoryContent,
		boards,
		service,
		setDeps(overrides) {
			activeDeps = { ...baseDeps(), ...overrides };
			// A fresh service picks up the new closure; tests that need the switch
			// assert against the returned instance instead of the initial one.
			(fixture as { service: LibraryService }).service = new LibraryService(activeDeps);
		},
	};
	return fixture;
}

function writeArtifact(
	workspace: string,
	dir: string,
	options: {
		entry?: string;
		content?: string;
		manifest?: Record<string, unknown> | null;
	} = {},
): { absDir: string; dir: string } {
	const entry = options.entry ?? "index.html";
	const absDir = path.join(workspace, ...dir.split("/"));
	fs.mkdirSync(absDir, { recursive: true });
	if (options.content !== undefined) fs.writeFileSync(path.join(absDir, entry), options.content, "utf8");
	if (options.manifest !== null) {
		const manifest = {
			entry,
			kind: "page",
			renderer: "html",
			title: "Demo Page",
			description: "A demo artifact",
			...(options.manifest ?? {}),
		};
		fs.writeFileSync(path.join(absDir, "artifact.manifest.json"), JSON.stringify(manifest), "utf8");
	}
	return { absDir, dir };
}

function writeFile(root: string, rel: string, content: string | Buffer = "x"): void {
	const abs = path.join(root, ...rel.split("/"));
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, content);
}

function byId(items: readonly LibraryItem[]): Map<string, LibraryItem> {
	return new Map(items.map(item => [item.id, item]));
}

describe("LibraryService.list aggregation", () => {
	it("saves, lists and filters apps with bot owner attribution and idempotent source lookup", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		const wsB = fx.workspaces["bot-b"]!;
		writeArtifact(wsA, "proj/demo", { content: "<h1>one</h1>" });
		writeArtifact(wsB, "proj/other", { content: "<h1>two</h1>", manifest: { title: "Other" } });

		const saved = await fx.service.appSave({ cwd: wsA, dir: "proj/demo" });
		expect(saved.created).toBe(true);
		expect(saved.app.name).toBe("Demo Page");
		expect(saved.app.description).toBe("A demo artifact");
		expect(saved.app.ownerBotId).toBe("bot-a");
		expect(saved.app.rev).toBe(0);
		expect(saved.app.source).toEqual({ cwd: wsA, dir: "proj/demo", entry: "index.html" });

		const global = await fx.service.list({ cwd: wsA });
		const appItem = byId(global.items).get(`app:${saved.app.id}`);
		expect(appItem).toMatchObject({
			kind: "app",
			category: "app",
			title: "Demo Page",
			description: "A demo artifact",
			owner: { kind: "bot", id: "bot-a", name: "Alpha Bot", color: "#ff0000" },
			artifact: { cwd: wsA, dir: "proj/demo", entry: "index.html", kind: "page", renderer: "html" },
			app: { appId: saved.app.id, rev: 0, openRev: 0, versionCount: 1 },
		});
		expect(appItem?.createdAt).toBe(saved.app.createdAt);
		expect(appItem?.updatedAt).toBe(saved.app.updatedAt);

		// Bot scope: only apps owned by that bot; no-owner apps never appear there.
		const botA = await fx.service.list({ botId: "bot-a" });
		expect(byId(botA.items).has(`app:${saved.app.id}`)).toBe(true);
		const botB = await fx.service.list({ botId: "bot-b" });
		expect(byId(botB.items).has(`app:${saved.app.id}`)).toBe(false);

		// Same source + same owner appends a revision instead of creating a second app.
		writeArtifact(wsA, "proj/demo", { content: "<h1>two</h1>" });
		const again = await fx.service.appSave({ cwd: wsA, dir: "proj/demo" });
		expect(again.created).toBe(false);
		expect(again.app.id).toBe(saved.app.id);
		expect(again.app.rev).toBe(1);
		expect(again.app.revisions).toHaveLength(2);
		const afterSecond = byId((await fx.service.list({ cwd: wsA })).items).get(`app:${saved.app.id}`);
		expect(afterSecond?.app).toMatchObject({ rev: 1, openRev: 1, versionCount: 2 });

		// Same source with another owner is a separate app.
		const otherOwner = await fx.service.appSave({ cwd: wsA, dir: "proj/demo", botId: "bot-b", name: "B's copy" });
		expect(otherOwner.created).toBe(true);
		expect(otherOwner.app.id).not.toBe(saved.app.id);
		expect(otherOwner.app.ownerBotId).toBe("bot-b");

		// Saving from a plain workspace (no bot owner) keeps it out of bot scopes.
		const plainWorkspace = makeTemp("musepi-library-plain-");
		writeArtifact(plainWorkspace, "x/app", { content: "<h1>plain</h1>", manifest: { title: "Plain App" } });
		const plain = await fx.service.appSave({ cwd: plainWorkspace, dir: "x/app" });
		expect(plain.created).toBe(true);
		expect(plain.app.ownerBotId).toBeUndefined();
		const globalPlain = byId((await fx.service.list({ cwd: plainWorkspace })).items).get(`app:${plain.app.id}`);
		expect(globalPlain?.owner).toEqual({
			kind: "workspace",
			path: plainWorkspace,
			name: path.basename(plainWorkspace),
		});
		const botAPlain = await fx.service.list({ botId: "bot-a" });
		expect(byId(botAPlain.items).has(`app:${plain.app.id}`)).toBe(false);
	});

	it("uses the manifest title/dir basename for default names and truncates to 80 characters", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		const longTitle = "T".repeat(120);
		writeArtifact(wsA, "long-name", { content: "<p>long</p>", manifest: { title: longTitle } });
		const saved = await fx.service.appSave({ cwd: wsA, dir: "long-name" });
		expect(saved.app.name).toHaveLength(80);
		expect(saved.app.name).toBe("T".repeat(80));

		writeArtifact(wsA, "dir-fallback", { content: "<p>dir</p>", manifest: { title: "" } });
		const fromDir = await fx.service.appSave({ cwd: wsA, dir: "dir-fallback" });
		expect(fromDir.app.name).toBe("dir-fallback");

		await expect(fx.service.appSave({ cwd: wsA, dir: "dir-fallback", name: "x".repeat(81) })).rejects.toThrow(
			/at most 80/,
		);
		await expect(fx.service.appSave({ cwd: wsA, dir: "dir-fallback", botId: "bot-a", name: "  " })).rejects.toThrow(
			/required/,
		);
	});

	it("lists artifacts from cwd + every bot workspace, dedupes absolute dirs with bot owner priority, and keeps invalid manifests", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		const wsB = fx.workspaces["bot-b"]!;
		const cwd = makeTemp("musepi-library-cwd-");
		writeArtifact(wsA, "proj/demo", { content: "<h1>a</h1>" });
		writeArtifact(wsB, "proj/beta", { content: "<h1>b</h1>", manifest: { title: "Beta Page" } });
		writeArtifact(cwd, "shared", { content: "<h1>c</h1>", manifest: { title: "Cwd Page" } });
		writeArtifact(cwd, "broken", { manifest: null });
		fs.writeFileSync(path.join(cwd, "broken", "artifact.manifest.json"), "{not json", "utf8");

		const result = await fx.service.list({ cwd });
		const items = byId(result.items);
		const artifactItems = result.items.filter(item => item.kind === "artifact");
		expect(artifactItems).toHaveLength(4);
		expect(items.get(`artifact:${wsA}::proj/demo`)?.owner).toEqual({
			kind: "bot",
			id: "bot-a",
			name: "Alpha Bot",
			color: "#ff0000",
		});
		expect(items.get(`artifact:${wsB}::proj/beta`)?.title).toBe("Beta Page");
		expect(items.get(`artifact:${cwd}::shared`)?.owner).toEqual({
			kind: "workspace",
			path: cwd,
			name: path.basename(cwd),
		});
		const broken = items.get(`artifact:${cwd}::broken`);
		expect(broken).toMatchObject({
			kind: "artifact",
			category: "artifact",
			title: "broken",
			owner: { kind: "workspace", path: cwd },
			artifact: { cwd, dir: "broken", entry: "", kind: "", renderer: "" },
		});
		expect(broken?.errors?.length).toBeGreaterThan(0);
		expect(broken?.artifact?.errors).toEqual(broken?.errors);

		// Bot scope scans only that bot's workspace.
		const botOnly = await fx.service.list({ botId: "bot-b" });
		const botArtifacts = botOnly.items.filter(item => item.kind === "artifact");
		expect(botArtifacts.map(item => item.id)).toEqual([`artifact:${wsB}::proj/beta`]);

		// cwd equal to a bot workspace: one row, owner = bot (not a duplicate workspace row).
		const sameAsBot = await fx.service.list({ cwd: wsA });
		expect(sameAsBot.items.filter(item => item.id === `artifact:${wsA}::proj/demo`)).toHaveLength(1);
		expect(byId(sameAsBot.items).get(`artifact:${wsA}::proj/demo`)?.owner).toMatchObject({
			kind: "bot",
			id: "bot-a",
		});
	});

	it("lists boards only in global mode with Untitled fallback and widget counts", async () => {
		const fx = makeFixture();
		fx.boards.push(
			{ id: "b1", title: "", widgets: [{}, {}] as never, builtin: true } as BoardRecord,
			{ id: "b2", title: "Roadmap", widgets: [] as never } as BoardRecord,
		);
		const global = await fx.service.list({});
		const items = byId(global.items);
		expect(items.get("board:b1")).toMatchObject({
			kind: "board",
			category: "board",
			title: "Untitled",
			owner: { kind: "global" },
			board: { boardId: "b1", widgetCount: 2, builtin: true },
		});
		expect(items.get("board:b2")).toMatchObject({ title: "Roadmap", board: { boardId: "b2", widgetCount: 0 } });
		const bot = await fx.service.list({ botId: "bot-a" });
		expect(bot.items.some(item => item.kind === "board")).toBe(false);
	});

	it("lists bot workspace files (skipping artifacts/hidden/depth) plus memory files, deduping shared workspaces", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		writeArtifact(wsA, "proj/demo", { content: "<h1>artifact</h1>" });
		writeFile(wsA, "notes.md", "# notes");
		writeFile(wsA, "pic.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		writeFile(wsA, "clip.mp4", Buffer.from("mp4"));
		writeFile(wsA, "song.mp3", Buffer.from("mp3"));
		writeFile(wsA, "data.bin", Buffer.from([1, 2, 3]));
		writeFile(wsA, ".hidden.md", "hidden");
		writeFile(wsA, "node_modules/pkg/readme.md", "skip");
		writeFile(wsA, ".musepi/skills/a/SKILL.md", "skip");
		writeFile(wsA, "a/b/c.md", "depth 3 included");
		writeFile(wsA, "a/b/c/d.md", "depth 4 skipped");
		writeFile(wsA, "proj/demo/asset.txt", "artifact dir skipped");
		fx.memory["bot-a"] = {
			supported: true,
			files: [
				{ name: "memory_summary.md", size: 10, mtimeMs: 123 },
				{ name: "MEMORY.md", size: 5, mtimeMs: 122 },
			],
		};

		const bot = await fx.service.list({ botId: "bot-a" });
		const ids = bot.items.filter(item => item.kind === "file").map(item => item.id);
		expect(ids).toContain(`file:${wsA}::notes.md`);
		expect(ids).toContain(`file:${wsA}::a/b/c.md`);
		expect(ids).toContain("file:memory:bot-a::memory_summary.md");
		expect(ids).toContain("file:memory:bot-a::MEMORY.md");
		expect(ids).not.toContain(`file:${wsA}::a/b/c/d.md`);
		expect(ids).not.toContain(`file:${wsA}::proj/demo/asset.txt`);
		expect(ids).not.toContain(`file:${wsA}::.hidden.md`);
		expect(ids).not.toContain(`file:${wsA}::node_modules/pkg/readme.md`);
		expect(ids).not.toContain(`file:${wsA}::.musepi/skills/a/SKILL.md`);

		const items = byId(bot.items);
		expect(items.get(`file:${wsA}::notes.md`)).toMatchObject({
			kind: "file",
			category: "doc",
			title: "notes.md",
			owner: { kind: "bot", id: "bot-a" },
			file: { root: wsA, rel: "notes.md", name: "notes.md", ext: "md", scope: "workspace" },
		});
		expect(items.get(`file:${wsA}::pic.png`)?.category).toBe("image");
		expect(items.get(`file:${wsA}::clip.mp4`)?.category).toBe("video");
		expect(items.get(`file:${wsA}::song.mp3`)?.category).toBe("audio");
		expect(items.get(`file:${wsA}::data.bin`)?.category).toBe("file");
		expect(items.get("file:memory:bot-a::memory_summary.md")).toMatchObject({
			category: "doc",
			title: "memory_summary.md",
			owner: { kind: "bot", id: "bot-a" },
			file: { root: "memory", rel: "memory_summary.md", name: "memory_summary.md", scope: "memory" },
			updatedAt: 123,
		});
		expect(items.get("file:memory:bot-a::memory_summary.md")?.file?.path).toBeUndefined();

		// Global aggregates both bots; a second bot sharing the same workspace does
		// not duplicate files, and owner stays the first bot that owns the root.
		fx.bots.push({ id: "bot-c", name: "Clone", workspace: wsA });
		const global = await fx.service.list({});
		expect(global.items.filter(item => item.id === `file:${wsA}::notes.md`)).toHaveLength(1);
		expect(byId(global.items).get(`file:${wsA}::notes.md`)?.owner).toMatchObject({ kind: "bot", id: "bot-a" });
	});

	it("reads skills from the injected bot.skills source with approved priority and dedupe", async () => {
		const fx = makeFixture();
		fx.skills["bot-a"] = {
			approved: ["alpha", "beta"],
			pending: [{ name: "beta" }, { name: "gamma" }, { name: "gamma" }],
		};
		fx.skills["bot-b"] = { approved: [], pending: [{ name: "delta" }] };

		const botA = await fx.service.list({ botId: "bot-a" });
		const skillsA = botA.items.filter(item => item.kind === "skill");
		expect(skillsA.map(item => item.id)).toEqual(["skill:bot-a:alpha", "skill:bot-a:beta", "skill:bot-a:gamma"]);
		expect(byId(botA.items).get("skill:bot-a:alpha")).toMatchObject({
			title: "alpha",
			owner: { kind: "bot", id: "bot-a", name: "Alpha Bot" },
			skill: { name: "alpha", state: "approved" },
		});
		expect(byId(botA.items).get("skill:bot-a:gamma")?.skill).toEqual({ name: "gamma", state: "pending" });
		expect(byId(botA.items).get("skill:bot-a:beta")?.skill).toEqual({ name: "beta", state: "approved" });
		expect(botA.items.some(item => item.id === "skill:bot-b:delta")).toBe(false);

		const global = await fx.service.list({});
		expect(byId(global.items).get("skill:bot-b:delta")?.skill).toEqual({ name: "delta", state: "pending" });
	});

	it("computes counts after scope+query and before the category filter, and sorts by timestamp then title", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		writeArtifact(wsA, "demo-art", {
			content: "<h1>artifact</h1>",
			manifest: { title: "Demo Artifact", description: "demo" },
		});
		await fx.service.appSave({ cwd: wsA, dir: "demo-art", name: "Demo App", description: "demo desc" });
		fx.boards.push({ id: "road", title: "Roadmap", widgets: [] as never } as BoardRecord);
		fx.skills["bot-a"] = { approved: [], pending: [] };

		const full = await fx.service.list({ cwd: wsA });
		expect(Object.keys(full.counts).sort()).toEqual([...LIBRARY_CATEGORIES].sort());
		expect(full.counts.all).toBe(full.items.length);

		const query = await fx.service.list({ cwd: wsA, query: "DEMO" });
		expect(query.items.map(item => item.kind).sort()).toEqual(["app", "artifact"]);
		expect(query.counts).toMatchObject({ all: 2, app: 1, artifact: 1, board: 0, skill: 0 });

		const filtered = await fx.service.list({ cwd: wsA, query: "demo", category: "artifact" });
		expect(filtered.items.map(item => item.kind)).toEqual(["artifact"]);
		expect(filtered.counts).toMatchObject({ all: 2, app: 1, artifact: 1 });

		// Invalid category falls back to all.
		const bogus = await fx.service.list({ cwd: wsA, category: "not-a-category" as never });
		expect(bogus.items).toHaveLength(full.items.length);

		// Query matches owner name and relative paths.
		const ownerMatch = await fx.service.list({ botId: "bot-a", query: "alpha bot" });
		expect(ownerMatch.items.length).toBeGreaterThan(0);
		expect(ownerMatch.items.every(item => item.owner.kind === "bot" && item.owner.id === "bot-a")).toBe(true);
		writeFile(wsA, "deep/needle.md", "needle");
		const pathMatch = await fx.service.list({ botId: "bot-a", query: "deep/needle" });
		expect(pathMatch.items.map(item => item.id)).toContain(`file:${wsA}::deep/needle.md`);

		// Bot scope query does not match another bot's items.
		fx.boards.push({ id: "other", title: "Demo Board", widgets: [] as never } as BoardRecord);
		const botQuery = await fx.service.list({ botId: "bot-a", query: "demo board" });
		expect(botQuery.items).toEqual([]);
	});

	it("soft-skips failing sources instead of failing the whole listing", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		writeFile(wsA, "keep.md", "keep");
		fx.skills["bot-a"] = { approved: ["alpha"], pending: [] };
		fx.setDeps({
			listBots: () => fx.bots,
			botSkills: botId => {
				if (botId === "bot-a") throw new Error("skills boom");
				return { approved: [], pending: [] };
			},
			readBoards: () => {
				throw new Error("boards boom");
			},
			memoryWorkspace: async () => {
				throw new Error("memory boom");
			},
			agentDir: () => fx.agentDir,
			cwd: () => wsA,
		});
		const result = await fx.service.list({ cwd: wsA });
		expect(byId(result.items).has(`file:${wsA}::keep.md`)).toBe(true);
		expect(result.items.some(item => item.kind === "board")).toBe(false);
		expect(result.items.some(item => item.kind === "skill")).toBe(false);
	});
});

describe("LibraryService.read", () => {
	it("reads apps by pinned/latest/default revision and rejects unknown revisions", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		writeArtifact(wsA, "app", { content: "<h1>v0</h1>", manifest: { title: "Readable", description: "desc" } });
		const { app } = await fx.service.appSave({ cwd: wsA, dir: "app" });
		writeArtifact(wsA, "app", { content: "<h1>v1</h1>", manifest: { title: "Readable", description: "v1 desc" } });
		const updated = await fx.service.appUpdate({ id: app.id });
		expect(updated.app.rev).toBe(1);

		const latest = await fx.service.read({ id: `app:${app.id}` });
		expect(latest).toMatchObject({
			kind: "app",
			rev: 1,
			content: "<h1>v1</h1>",
			renderer: "html",
			artifactKind: "page",
			title: "Readable",
			description: "v1 desc",
		});
		if (latest.kind === "app") {
			expect(latest.app.id).toBe(app.id);
			expect(latest.item).toMatchObject({ id: `app:${app.id}`, category: "app", app: { rev: 1, openRev: 1 } });
		}

		await fx.service.appSetPinnedRev({ id: app.id, rev: 0 });
		const pinned = await fx.service.read({ id: `app:${app.id}` });
		expect(pinned).toMatchObject({ kind: "app", rev: 0, content: "<h1>v0</h1>" });
		if (pinned.kind === "app") {
			expect(pinned.item.app).toMatchObject({ rev: 1, pinnedRev: 0, openRev: 0, versionCount: 2 });
		}

		const explicit = await fx.service.read({ id: `app:${app.id}`, rev: 1 });
		expect(explicit).toMatchObject({ kind: "app", rev: 1, content: "<h1>v1</h1>" });
		await expect(fx.service.read({ id: `app:${app.id}`, rev: 9 })).rejects.toThrow(/Unknown revision 9/);
		await expect(fx.service.read({ id: "app:la_doesnotexist0000" })).rejects.toThrow(/Unknown app/);
		await expect(fx.service.read({ id: "app:bad" })).rejects.toThrow(/Invalid app id/);
		await fx.service.appSetPinnedRev({ id: app.id, rev: null });
		expect(await fx.service.read({ id: `app:${app.id}` })).toMatchObject({ rev: 1, content: "<h1>v1</h1>" });
	});

	it("truncates app documents at the 512 KiB cap and reports truncated", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		const big = "a".repeat(512 * 1024 + 16);
		writeArtifact(wsA, "big", { content: big });
		const { app } = await fx.service.appSave({ cwd: wsA, dir: "big" });
		expect(app.revisions[0]?.bytes).toBe(512 * 1024);
		const read = await fx.service.read({ id: `app:${app.id}` });
		expect(read.kind).toBe("app");
		if (read.kind === "app") {
			expect(read.truncated).toBe(true);
			expect(read.content.length).toBe(512 * 1024);
		}
	});

	it("reads artifacts with manifest validation and soft errors for invalid or missing entries", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		writeArtifact(wsA, "proj/demo", { content: "<p>hello</p>" });
		const list = await fx.service.list({ cwd: wsA });
		const id = `artifact:${wsA}::proj/demo`;
		expect(byId(list.items).has(id)).toBe(true);
		const read = await fx.service.read({ id });
		expect(read).toMatchObject({
			kind: "artifact",
			content: "<p>hello</p>",
			renderer: "html",
			artifactKind: "page",
		});
		if (read.kind === "artifact") {
			expect(read.item).toMatchObject({ id, category: "artifact", title: "Demo Page" });
		}

		writeArtifact(wsA, "proj/broken", { manifest: null });
		fs.writeFileSync(path.join(wsA, "proj/broken/artifact.manifest.json"), "{}", "utf8");
		const brokenId = `artifact:${wsA}::proj/broken`;
		const broken = await fx.service.read({ id: brokenId });
		expect(broken.kind).toBe("artifact");
		if (broken.kind === "artifact") {
			expect(broken.error?.length).toBeGreaterThan(0);
			expect(broken.item.id).toBe(brokenId);
			expect(broken.item.errors?.length).toBeGreaterThan(0);
		}

		// Entry escapes are refused by the shared manifest validator (invalid manifest).
		writeArtifact(wsA, "proj/escape", { manifest: { entry: "../outside.txt" } });
		const escapeId = `artifact:${wsA}::proj/escape`;
		const escaped = await fx.service.read({ id: escapeId });
		expect(escaped).toMatchObject({ kind: "artifact", error: expect.stringMatching(/entry must stay inside/) });

		// Id-level traversal is rejected before touching disk.
		await expect(fx.service.read({ id: `artifact:${wsA}::../outside` })).rejects.toThrow(/escapes its root/);
		await expect(fx.service.read({ id: `artifact:${wsA}::/etc` })).rejects.toThrow(/relative path/);
		await expect(fx.service.read({ id: "artifact:broken" })).rejects.toThrow(/invalid artifact id/);
	});

	it("reads workspace text, image, audio/video data URLs and enforces per-family caps", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		writeFile(wsA, "notes.md", "# hi");
		writeFile(wsA, "tiny.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
		writeFile(wsA, "clip.mp4", Buffer.from("fake-mp4"));
		writeFile(wsA, "song.mp3", Buffer.from("fake-mp3"));
		writeFile(wsA, "data.bin", Buffer.from([0, 1, 2, 3]));
		writeFile(wsA, "big.txt", "b".repeat(LIBRARY_FILE_TEXT_MAX_BYTES + 1));
		writeFile(wsA, "big.png", Buffer.alloc(LIBRARY_FILE_IMAGE_MAX_BYTES + 1));
		writeFile(wsA, "big.mp4", Buffer.alloc(LIBRARY_FILE_MEDIA_MAX_BYTES + 1));
		writeFile(wsA, "large.mp3", Buffer.alloc(LIBRARY_FILE_MEDIA_MAX_BYTES + 1));

		const text = await fx.service.read({ id: `file:${wsA}::notes.md` });
		expect(text).toMatchObject({ kind: "file", text: "# hi", mime: "text/markdown" });
		if (text.kind === "file") {
			expect(text.item).toMatchObject({
				id: `file:${wsA}::notes.md`,
				category: "doc",
				owner: { kind: "bot", id: "bot-a" },
				file: { root: wsA, rel: "notes.md", name: "notes.md", scope: "workspace" },
			});
		}

		const image = await fx.service.read({ id: `file:${wsA}::tiny.png` });
		expect(image).toMatchObject({ kind: "file", mime: "image/png" });
		if (image.kind === "file") {
			expect(image.dataUrl).toBe(
				`data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64")}`,
			);
		}

		const video = await fx.service.read({ id: `file:${wsA}::clip.mp4` });
		expect(video).toMatchObject({ kind: "file", mime: "video/mp4" });
		if (video.kind === "file") expect(video.dataUrl).toStartWith("data:video/mp4;base64,");

		const audio = await fx.service.read({ id: `file:${wsA}::song.mp3` });
		expect(audio).toMatchObject({ kind: "file", mime: "audio/mpeg" });
		if (audio.kind === "file") expect(audio.dataUrl).toStartWith("data:audio/mpeg;base64,");

		const binary = await fx.service.read({ id: `file:${wsA}::data.bin` });
		expect(binary.kind).toBe("file");
		if (binary.kind === "file") {
			expect(binary.text).toBeUndefined();
			expect(binary.dataUrl).toBeUndefined();
			expect(binary.error).toBeUndefined();
			expect(binary.item.file?.size).toBe(4);
		}

		for (const [name, tooLarge] of [
			["big.txt", true],
			["big.png", true],
			["big.mp4", true],
			["large.mp3", true],
		] as const) {
			const result = await fx.service.read({ id: `file:${wsA}::${name}` });
			expect(result.kind).toBe("file");
			if (result.kind === "file") {
				expect(result.tooLarge).toBe(tooLarge);
				expect(result.text).toBeUndefined();
				expect(result.dataUrl).toBeUndefined();
			}
		}
	});

	it("rejects workspace escapes (.., absolute, symlink) and returns a soft error for missing files", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		const outside = makeTemp("musepi-library-outside-");
		writeFile(outside, "secret.md", "top secret");
		fs.mkdirSync(path.join(wsA, "sub"), { recursive: true });

		await expect(fx.service.read({ id: `file:${wsA}::../secret.md` })).rejects.toThrow(/escapes its root/);
		await expect(fx.service.read({ id: `file:${wsA}::/etc/passwd` })).rejects.toThrow(/relative path/);
		await expect(fx.service.read({ id: "file:relative/root::a.md" })).rejects.toThrow(/absolute path/);
		await expect(fx.service.read({ id: `file:${wsA}::sub/../../secret.md` })).rejects.toThrow(/escapes its root/);
		await expect(fx.service.read({ id: "file:memory::MEMORY.md" })).rejects.toThrow(/bot scope/);

		const missing = await fx.service.read({ id: `file:${wsA}::missing.md` });
		expect(missing.kind).toBe("file");
		if (missing.kind === "file") {
			expect(missing.error).toBe("File not found");
			expect(missing.item.id).toBe(`file:${wsA}::missing.md`);
		}

		// Symlink inside the workspace pointing outside must not be followed for a read.
		const linkPath = path.join(wsA, "link.md");
		try {
			fs.symlinkSync(path.join(outside, "secret.md"), linkPath, "file");
		} catch {
			return; // Windows without symlink privilege: the path checks above still ran.
		}
		await expect(fx.service.read({ id: `file:${wsA}::link.md` })).rejects.toThrow(/escapes workspace/);
	});

	it("reads memory files through the injected memory service using the bot scope in the id", async () => {
		const fx = makeFixture();
		fx.memoryContent["bot-a:memory_summary.md"] = {
			name: "memory_summary.md",
			content: "# summary",
			mtimeMs: 777,
		};
		const read = await fx.service.read({ id: "file:memory:bot-a::memory_summary.md" });
		expect(read).toMatchObject({ kind: "file", text: "# summary", mime: "text/markdown" });
		if (read.kind === "file") {
			expect(read.item).toMatchObject({
				id: "file:memory:bot-a::memory_summary.md",
				title: "memory_summary.md",
				owner: { kind: "bot", id: "bot-a", name: "Alpha Bot" },
				file: { root: "memory", rel: "memory_summary.md", scope: "memory" },
				updatedAt: 777,
			});
		}

		const unknown = await fx.service.read({ id: "file:memory:nope::MEMORY.md" });
		expect(unknown).toMatchObject({ kind: "file", error: "Unknown bot: nope" });

		const noContent = await fx.service.read({ id: "file:memory:bot-a::MEMORY.md" });
		expect(noContent).toMatchObject({ kind: "file", error: "Memory workspace is unavailable" });

		fx.setDeps({
			agentDir: () => fx.agentDir,
			cwd: () => fx.workspaces["bot-a"]!,
			listBots: () => fx.bots,
			memoryRead: async () => {
				throw new Error("memory read boom");
			},
		});
		const boom = await fx.service.read({ id: "file:memory:bot-a::memory_summary.md" });
		expect(boom).toMatchObject({ kind: "file", error: "memory read boom" });
	});
});

describe("LibraryService app mutations", () => {
	it("updates from the recorded source, keeps pinned revisions, renames and removes", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		writeArtifact(wsA, "app", { content: "<h1>v0</h1>", manifest: { title: "App" } });
		const { app } = await fx.service.appSave({ cwd: wsA, dir: "app" });
		writeArtifact(wsA, "app", { content: "<h1>v1</h1>", manifest: { title: "Readable", description: "v1 desc" } });
		const firstUpdate = await fx.service.appUpdate({ id: app.id, name: "Renamed", description: "new desc" });
		expect(firstUpdate.app.rev).toBe(1);
		expect(firstUpdate.app.name).toBe("Renamed");
		expect(firstUpdate.app.description).toBe("new desc");
		expect(firstUpdate.app.source).toEqual({ cwd: wsA, dir: "app", entry: "index.html" });

		await fx.service.appSetPinnedRev({ id: app.id, rev: 0 });
		writeArtifact(wsA, "app", { content: "<h1>v2</h1>" });
		const secondUpdate = await fx.service.appUpdate({ id: app.id });
		expect(secondUpdate.app.rev).toBe(2);
		expect(secondUpdate.app.pinnedRev).toBe(0);
		expect(secondUpdate.app.name).toBe("Renamed");

		const readPinned = await fx.service.read({ id: `app:${app.id}` });
		expect(readPinned).toMatchObject({ rev: 0, content: "<h1>v0</h1>" });

		// Updating with an explicit new artifact source records it.
		writeArtifact(wsA, "other", {
			content: "<h1>other</h1>",
			manifest: { title: "Other", kind: "poster", renderer: "html" },
		});
		const moved = await fx.service.appUpdate({ id: app.id, cwd: wsA, dir: "other" });
		expect(moved.app.source).toEqual({ cwd: wsA, dir: "other", entry: "index.html" });
		expect(moved.app.revisions.at(-1)?.artifactKind).toBe("poster");
		expect(moved.app.pinnedRev).toBe(0);

		const renamed = await fx.service.appRename({ id: app.id, name: "Final", description: "" });
		expect(renamed.app.name).toBe("Final");
		expect(renamed.app.description).toBeUndefined();
		await expect(fx.service.appRename({ id: app.id, name: "" })).rejects.toThrow(/required/);
		await expect(fx.service.appRename({ id: app.id, name: "x".repeat(81) })).rejects.toThrow(/at most 80/);

		await expect(fx.service.appSetPinnedRev({ id: app.id, rev: 99 })).rejects.toThrow(/Unknown revision 99/);
		await expect(fx.service.appSetPinnedRev({ id: app.id })).rejects.toThrow(/rev is required/);
		const cleared = await fx.service.appSetPinnedRev({ id: app.id, rev: null });
		expect(cleared.app.pinnedRev).toBeUndefined();

		expect(await fx.service.appRemove({ id: app.id })).toEqual({ ok: true });
		await expect(fx.service.appRemove({ id: app.id })).rejects.toThrow(/Unknown app/);
		await expect(fx.service.read({ id: `app:${app.id}` })).rejects.toThrow(/Unknown app/);
	});

	it("rejects app mutations that reference traversal paths or missing/invalid artifacts", async () => {
		const fx = makeFixture();
		const wsA = fx.workspaces["bot-a"]!;
		await expect(fx.service.appSave({ cwd: wsA, dir: "../escape" })).rejects.toThrow(/escapes its root/);
		await expect(fx.service.appSave({ cwd: wsA, dir: "/etc" })).rejects.toThrow(/relative path/);
		await expect(fx.service.appSave({ cwd: wsA, dir: "nope" })).rejects.toThrow(/missing or invalid/);
		await expect(fx.service.appSave({ cwd: "", dir: "x" })).rejects.toThrow(/cwd is required/);
		await expect(fx.service.appUpdate({ id: "la_doesnotexist0000" })).rejects.toThrow(/Unknown app/);
		await expect(fx.service.appUpdate({ id: "bad" })).rejects.toThrow(/Invalid app id/);
		await expect(fx.service.appRename({ id: "la_doesnotexist0000", name: "X" })).rejects.toThrow(/Unknown app/);
		await expect(fx.service.appRemove({ id: "" })).rejects.toThrow(/id is required/);

		writeArtifact(wsA, "bad-entry", { manifest: { entry: "../outside.txt" } });
		await expect(fx.service.appSave({ cwd: wsA, dir: "bad-entry" })).rejects.toThrow(/invalid/);
	});
});
