import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	appendAppRevision,
	appsRoot,
	createApp,
	findAppBySource,
	listApps,
	normalizeLibraryAppName,
	readApp,
	readAppDocument,
	removeApp,
	renameApp,
	setAppPinnedRev,
} from "../src/store";
import {
	LIBRARY_APP_DOCUMENT_MAX_BYTES,
	LIBRARY_APP_ID,
	LIBRARY_APP_NAME_MAX,
	LIBRARY_APP_VERSIONS_MAX,
	LIBRARY_APPS_MAX,
} from "../src/types";

const tempDirs: string[] = [];

function tempAgentDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-library-store-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function snapshot(content = "<h1>hi</h1>", extra: Record<string, unknown> = {}) {
	return {
		content,
		artifactKind: "page" as const,
		renderer: "html" as const,
		title: "A page",
		description: "one-liner",
		...extra,
	};
}

describe("library app store", () => {
	it("creates an app as app.json metadata plus revs/0.json, never embedding content in the manifest", () => {
		const agentDir = tempAgentDir();
		const app = createApp(
			{
				name: "  Demo  ",
				description: "  a demo  ",
				ownerBotId: "bot-1",
				source: { cwd: "/work/project", dir: "./out\\demo/", entry: "index.html" },
				chat: { sessionId: "s1", messageId: "m1" },
				createdBy: "bot",
				snapshot: snapshot(),
				now: 1000,
			},
			agentDir,
		);
		expect(app.id).toMatch(LIBRARY_APP_ID);
		expect(app.name).toBe("Demo");
		expect(app.description).toBe("a demo");
		expect(app.ownerBotId).toBe("bot-1");
		expect(app.rev).toBe(0);
		expect(app.createdAt).toBe(1000);
		expect(app.updatedAt).toBe(1000);
		expect(app.revisions).toHaveLength(1);
		expect(app.revisions[0]).toMatchObject({
			rev: 0,
			at: 1000,
			artifactKind: "page",
			renderer: "html",
			bytes: Buffer.byteLength("<h1>hi</h1>"),
		});
		expect(app.source).toEqual({ cwd: "/work/project", dir: "out/demo", entry: "index.html" });
		expect(app.chat).toEqual({ sessionId: "s1", messageId: "m1" });

		const dir = path.join(appsRoot(agentDir), app.id);
		const manifest = JSON.parse(fs.readFileSync(path.join(dir, "app.json"), "utf8"));
		expect(manifest.revisions).toHaveLength(1);
		expect(manifest.revisions[0].content).toBeUndefined();
		expect(fs.readdirSync(path.join(dir, "revs"))).toEqual(["0.json"]);
		expect(readAppDocument(app.id, 0, agentDir)).toEqual({
			rev: 0,
			content: "<h1>hi</h1>",
			bytes: 11,
		});
		const leaked = fs.readdirSync(dir).filter(name => name.endsWith(".tmp"));
		expect(leaked).toEqual([]);
	});

	it("keeps an explicit id and refuses a duplicate or invalid id", () => {
		const agentDir = tempAgentDir();
		const id = "la_abcdefghijklmnop";
		const app = createApp({ id, name: "First", snapshot: snapshot() }, agentDir);
		expect(app.id).toBe(id);
		expect(() => createApp({ id, name: "Second", snapshot: snapshot() }, agentDir)).toThrow(/already exists/);
		expect(() => createApp({ id: "../escape", name: "Bad", snapshot: snapshot() }, agentDir)).toThrow(
			/Invalid app id/,
		);
		expect(() => readApp("la_short", agentDir)).toThrow(/Invalid app id/);
	});

	it("validates names, descriptions and snapshot shape", () => {
		const agentDir = tempAgentDir();
		expect(normalizeLibraryAppName("  ok  ")).toBe("ok");
		expect(() => normalizeLibraryAppName("   ")).toThrow(/required/);
		expect(() => normalizeLibraryAppName("x".repeat(LIBRARY_APP_NAME_MAX + 1))).toThrow(/at most/);
		expect(() => createApp({ name: " ", snapshot: snapshot() }, agentDir)).toThrow(/required/);
		expect(() =>
			createApp({ name: "Big", snapshot: snapshot("x".repeat(LIBRARY_APP_DOCUMENT_MAX_BYTES + 1)) }, agentDir),
		).toThrow(/exceeds/);
		expect(() => createApp({ name: "Bad", snapshot: { ...snapshot(), content: 123 as never } }, agentDir)).toThrow(
			/content must be a string/,
		);
	});

	it("appends revisions and keeps each document readable", () => {
		const agentDir = tempAgentDir();
		const app = createApp({ name: "Demo", snapshot: snapshot("v0"), now: 100 }, agentDir);
		const updated = appendAppRevision(app.id, snapshot("v1", { at: 150 }), { now: 200 }, agentDir);
		expect(updated.rev).toBe(1);
		expect(updated.createdAt).toBe(100);
		expect(updated.updatedAt).toBe(200);
		expect(updated.revisions.map(rev => rev.rev)).toEqual([0, 1]);
		expect(updated.revisions[1]?.at).toBe(150);
		expect(readAppDocument(app.id, 0, agentDir).content).toBe("v0");
		expect(readAppDocument(app.id, 1, agentDir).content).toBe("v1");
		expect(readApp(app.id, agentDir)).toEqual(updated);
		expect(() => readAppDocument(app.id, 2, agentDir)).toThrow(/Unknown revision 2/);
	});

	it("prunes the oldest revision past the cap, drops its file and clears a pin that pointed at it", () => {
		const agentDir = tempAgentDir();
		const app = createApp({ name: "Long", snapshot: snapshot("v0") }, agentDir);
		setAppPinnedRev(app.id, 0, agentDir);
		let latest = app;
		for (let i = 1; i <= LIBRARY_APP_VERSIONS_MAX; i++) {
			latest = appendAppRevision(app.id, snapshot(`v${i}`), {}, agentDir);
		}
		expect(latest.rev).toBe(LIBRARY_APP_VERSIONS_MAX);
		expect(latest.revisions).toHaveLength(LIBRARY_APP_VERSIONS_MAX);
		expect(latest.revisions[0]?.rev).toBe(1);
		expect(latest.revisions.at(-1)?.rev).toBe(LIBRARY_APP_VERSIONS_MAX);
		expect(latest.pinnedRev).toBeUndefined();
		expect(fs.existsSync(path.join(appsRoot(agentDir), app.id, "revs", "0.json"))).toBe(false);
		expect(fs.existsSync(path.join(appsRoot(agentDir), app.id, "revs", `${LIBRARY_APP_VERSIONS_MAX}.json`))).toBe(
			true,
		);
	});

	it("keeps a pin on a surviving revision while the oldest revisions roll off", () => {
		const agentDir = tempAgentDir();
		const app = createApp({ name: "KeepPin", snapshot: snapshot("v0") }, agentDir);
		appendAppRevision(app.id, snapshot("v1"), {}, agentDir);
		setAppPinnedRev(app.id, 1, agentDir);
		let latest = app;
		for (let i = 2; i <= LIBRARY_APP_VERSIONS_MAX; i++) {
			latest = appendAppRevision(app.id, snapshot(`v${i}`), {}, agentDir);
		}
		expect(latest.revisions[0]?.rev).toBe(1);
		expect(latest.pinnedRev).toBe(1);
	});

	it("validates pinned revisions and clears the pin with null", () => {
		const agentDir = tempAgentDir();
		const app = createApp({ name: "Pin", snapshot: snapshot() }, agentDir);
		expect(() => setAppPinnedRev(app.id, 3, agentDir)).toThrow(/Unknown revision 3/);
		const pinned = setAppPinnedRev(app.id, 0, agentDir);
		expect(pinned.pinnedRev).toBe(0);
		expect(readApp(app.id, agentDir).pinnedRev).toBe(0);
		const cleared = setAppPinnedRev(app.id, null, agentDir);
		expect(cleared.pinnedRev).toBeUndefined();
		expect("pinnedRev" in readApp(app.id, agentDir)).toBe(false);
	});

	it("renames, edits description (empty removes it) and refuses an empty patch", () => {
		const agentDir = tempAgentDir();
		const app = createApp({ name: "Old", description: "desc", snapshot: snapshot() }, agentDir);
		const renamed = renameApp(app.id, { name: "New" }, agentDir);
		expect(renamed.name).toBe("New");
		expect(renamed.description).toBe("desc");
		const cleared = renameApp(app.id, { description: "  " }, agentDir);
		expect(cleared.description).toBeUndefined();
		expect(() => renameApp(app.id, {}, agentDir)).toThrow(/requires a name or description/);
		expect(() => renameApp(app.id, { name: "x".repeat(100) }, agentDir)).toThrow(/at most/);
	});

	it("removes the whole app directory and refuses a second removal", () => {
		const agentDir = tempAgentDir();
		const app = createApp({ name: "Gone", snapshot: snapshot() }, agentDir);
		expect(fs.existsSync(path.join(appsRoot(agentDir), app.id))).toBe(true);
		removeApp(app.id, agentDir);
		expect(fs.existsSync(path.join(appsRoot(agentDir), app.id))).toBe(false);
		expect(() => removeApp(app.id, agentDir)).toThrow(/Unknown app/);
		expect(() => readApp(app.id, agentDir)).toThrow(/Unknown app/);
	});

	it("lists readable apps only, skips corrupt manifests and sorts by updatedAt", () => {
		const agentDir = tempAgentDir();
		const older = createApp({ name: "Older", snapshot: snapshot(), now: 100 }, agentDir);
		const newer = createApp({ name: "Newer", snapshot: snapshot(), now: 200 }, agentDir);
		const corruptDir = path.join(appsRoot(agentDir), "la_corruptcorruptco");
		fs.mkdirSync(corruptDir, { recursive: true });
		fs.writeFileSync(path.join(corruptDir, "app.json"), "{not json", "utf8");
		const ignoredDir = path.join(appsRoot(agentDir), "not-an-app");
		fs.mkdirSync(ignoredDir, { recursive: true });
		fs.writeFileSync(path.join(ignoredDir, "app.json"), JSON.stringify({ id: "nope" }), "utf8");

		expect(listApps(agentDir).map(app => app.id)).toEqual([newer.id, older.id]);
		expect(() => readApp("la_corruptcorruptco", agentDir)).toThrow(/Corrupt app manifest/);
	});

	it("refuses to create past LIBRARY_APPS_MAX apps", () => {
		const agentDir = tempAgentDir();
		const root = appsRoot(agentDir);
		const revisions = [
			{
				rev: 0,
				at: 1,
				artifactKind: "page",
				renderer: "html",
				bytes: 0,
			},
		];
		for (let i = 0; i < LIBRARY_APPS_MAX; i++) {
			const id = `la_${i.toString().padStart(16, "0")}`;
			const dir = path.join(root, id, "revs");
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, "0.json"), JSON.stringify({ rev: 0, content: "", bytes: 0 }), "utf8");
			fs.writeFileSync(
				path.join(root, id, "app.json"),
				JSON.stringify({ id, name: `App ${i}`, createdAt: i, updatedAt: i, rev: 0, revisions }),
				"utf8",
			);
		}
		expect(listApps(agentDir)).toHaveLength(LIBRARY_APPS_MAX);
		expect(() => createApp({ name: "Too many", snapshot: snapshot() }, agentDir)).toThrow(/Library is full/);
	});

	it("finds the same-source app by resolved cwd + normalized dir + owner scope", () => {
		const agentDir = tempAgentDir();
		const owned = createApp(
			{
				name: "Owned",
				ownerBotId: "bot-a",
				source: { cwd: "/work/project", dir: "out/demo", entry: "index.html" },
				snapshot: snapshot(),
			},
			agentDir,
		);
		const unowned = createApp(
			{
				name: "Unowned",
				source: { cwd: "/work/project", dir: "out/other", entry: "index.html" },
				snapshot: snapshot(),
			},
			agentDir,
		);
		const apps = listApps(agentDir);
		expect(findAppBySource(apps, { cwd: "/work/project", dir: "./out/demo/" }, "bot-a")?.id).toBe(owned.id);
		expect(findAppBySource(apps, { cwd: "/work/project", dir: "out\\demo" }, "bot-b")).toBeUndefined();
		expect(findAppBySource(apps, { cwd: "/work/project", dir: "out/other" }, undefined)?.id).toBe(unowned.id);
		expect(findAppBySource(apps, { cwd: "/work/project", dir: "out/other" }, "  ")?.id).toBe(unowned.id);
	});

	it("survives concurrent creates without losing apps or leaving temp files", async () => {
		const agentDir = tempAgentDir();
		const created = await Promise.all(
			Array.from({ length: 8 }, (_, index) =>
				Promise.resolve().then(() =>
					createApp({ name: `App ${index}`, snapshot: snapshot(`body ${index}`) }, agentDir),
				),
			),
		);
		expect(new Set(created.map(app => app.id)).size).toBe(8);
		expect(listApps(agentDir)).toHaveLength(8);
		for (let index = 0; index < created.length; index++) {
			expect(readAppDocument(created[index]!.id, 0, agentDir).content).toBe(`body ${index}`);
		}
		const leftovers: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				if (entry.isDirectory()) walk(path.join(dir, entry.name));
				else if (entry.name.endsWith(".tmp")) leftovers.push(entry.name);
			}
		};
		walk(agentDir);
		expect(leftovers).toEqual([]);
	});
});
