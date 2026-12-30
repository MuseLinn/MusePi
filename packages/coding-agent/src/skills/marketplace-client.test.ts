import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { installSkillFromLocalDir } from "./install";
import { querySkillMarket, topSkillHub } from "./marketplace-client";
import { readSkillSource } from "./skill-source";

/**
 * An entry's id is `source:slug` and doubles as the renderer's React key. The
 * catalog lists a slug more than once — once per published version, or once per
 * namespace alias — and two rows under one key make React drop the whole
 * subtree rather than one card: the marketplace went blank behind the error
 * boundary, and the person was offered a retry button that could not help
 * because the duplicate came back with the next fetch.
 *
 * These cases feed the client a catalog that repeats itself and check what
 * reaches the list.
 */
function catalogResponse(skills: unknown[], total?: number): Response {
	const body = JSON.stringify({ data: { skills, total: total ?? skills.length } });
	return new Response(body, { headers: { "content-type": "application/json" } });
}

describe("skill catalog duplicate slugs", () => {
	afterEach(() => {
		spyOn(globalThis, "fetch").mockRestore();
	});

	it("collapses a slug the catalog lists twice into one row", async () => {
		// The failure itself: two rows, one id, blank screen.
		spyOn(globalThis, "fetch").mockResolvedValue(
			catalogResponse([
				{ slug: "dev-expert", name: "Dev Expert", downloads: 10 },
				{ slug: "dev-expert", name: "Dev Expert", downloads: 10 },
			]),
		);

		const entries = await topSkillHub(12);

		expect(entries.map(e => e.id)).toEqual(["skillhub:dev-expert"]);
	});

	it("keeps distinct slugs that happen to share a name", async () => {
		// Deduplication is by id, not by display name: two skills can legitimately
		// be called the same thing, and collapsing them would hide one.
		spyOn(globalThis, "fetch").mockResolvedValue(
			catalogResponse([
				{ slug: "team-a/dev-expert", name: "Dev Expert" },
				{ slug: "team-b/dev-expert", name: "Dev Expert" },
			]),
		);

		const entries = await topSkillHub(12);

		expect(entries.map(e => e.slug)).toEqual(["team-a/dev-expert", "team-b/dev-expert"]);
	});

	it("still fills the requested page when the head of the catalog repeats", async () => {
		// Slicing before deduplication would shrink the page: ask for eight and get
		// six because the first two rows were the same skill. A page that returns
		// fewer cards than asked for reads as an empty result.
		const rows: unknown[] = [];
		for (let i = 0; i < 3; i++) rows.push({ slug: "top-skill", downloads: 100 });
		for (let i = 0; i < 10; i++) rows.push({ slug: `skill-${i}`, downloads: 50 - i });
		spyOn(globalThis, "fetch").mockResolvedValue(catalogResponse(rows));

		const entries = await topSkillHub(8);

		expect(entries).toHaveLength(8);
		expect(new Set(entries.map(e => e.id)).size).toBe(8);
		expect(entries[0]?.id).toBe("skillhub:top-skill");
	});
});

describe("skills.sh totals and local folder install", () => {
	afterEach(() => {
		spyOn(globalThis, "fetch").mockRestore();
	});

	it("counts skills.sh hits in querySkillMarket total", async () => {
		spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(
				JSON.stringify({
					skills: [
						{ id: "owner/repo/alpha", skillId: "alpha", name: "Alpha", source: "owner/repo", installs: 42 },
						{ id: "owner/repo/beta", skillId: "beta", name: "Beta", source: "owner/repo", installs: 18 },
					],
				}),
				{ headers: { "content-type": "application/json" } },
			),
		);

		const res = await querySkillMarket({
			keyword: "react",
			sources: ["skills.sh"],
			sortBy: "installs",
			pageSize: 15,
		});
		expect(res.total).toBe(2);
		expect(res.entries.map(e => e.id)).toEqual(["skills.sh:alpha", "skills.sh:beta"]);
		expect(res.liveSources).toEqual(["skills.sh"]);
	});

	it("installs a local skill folder with SKILL.md and records local provenance", async () => {
		const root = await mkdtemp(path.join(tmpdir(), "musepi-local-skill-"));
		const src = path.join(root, "src-skill");
		const destRoot = path.join(root, "dest");
		await Bun.write(path.join(src, "SKILL.md"), "---\nname: my-local-skill\n---\n# Hello\n");
		await Bun.write(path.join(src, "notes.txt"), "ok");
		await writeFile(path.join(root, "not-a-dir"), "x");
		try {
			const installed = await installSkillFromLocalDir({ localPath: src, destRoot });
			expect(installed.name).toBe("my-local-skill");
			expect(await readFile(path.join(installed.dir, "notes.txt"), "utf8")).toBe("ok");
			const meta = await readSkillSource(installed.dir);
			expect(meta?.source).toBe("local");
			expect(meta?.contentHash).toBeTruthy();
			await expect(installSkillFromLocalDir({ localPath: src, destRoot })).rejects.toThrow(/already exists/i);
			await expect(installSkillFromLocalDir({ localPath: path.join(root, "not-a-dir"), destRoot })).rejects.toThrow(
				/not a directory/i,
			);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
