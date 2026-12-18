import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CompanionDesignService } from "../src/daemon/services/companion-design-service";

const SCRIPT = path.resolve(
	import.meta.dir,
	"../src/plugins/prompt/product-skills/skills/companion-design/scripts/pack-companion-design.mjs",
);

const SVG = (fill = "#6a8") =>
	`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="${fill}"/></svg>`;

let root: string;
let agentDir: string;
let service: CompanionDesignService;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-companion-designs-"));
	agentDir = path.join(root, "agent");
	fs.mkdirSync(path.join(agentDir, "companion-designs"), { recursive: true });
	service = new CompanionDesignService({ agentDir: () => agentDir });
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function writeDesign(
	slug: string,
	options: {
		manifest?: Record<string, unknown>;
		states?: Record<string, string>;
	} = {},
): string {
	const dir = path.join(agentDir, "companion-designs", slug);
	fs.mkdirSync(dir, { recursive: true });
	const stateFiles = options.states ?? { idle: "idle.svg" };
	for (const file of Object.values(stateFiles)) {
		const target = path.join(dir, file);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, SVG());
	}
	const manifest = {
		schemaVersion: 1,
		id: slug,
		name: "Moss Fox",
		description: "A calm moss fox",
		format: "svgset",
		width: 64,
		height: 64,
		states: stateFiles,
		...options.manifest,
	};
	fs.writeFileSync(path.join(dir, "pet.json"), JSON.stringify(manifest));
	return dir;
}

describe("CompanionDesignService staging scan", () => {
	it("lists and reads a valid svgset design with sanitized data URLs", async () => {
		writeDesign("moss-fox", {
			states: { idle: "idle.svg", working: "working.svg", waiting: "waiting.svg", failed: "failed.svg" },
		});
		const listed = (await service.designList({})) as {
			designs: Array<{
				id: string;
				name: string;
				description?: string;
				width: number;
				height: number;
				states: Record<string, string>;
				sourcePath: string;
				provenance: { source: string; id: string };
			}>;
			errors: unknown[];
		};
		expect(listed.errors).toEqual([]);
		expect(listed.designs).toHaveLength(1);
		const design = listed.designs[0]!;
		expect(design).toMatchObject({
			id: "moss-fox",
			name: "Moss Fox",
			description: "A calm moss fox",
			width: 64,
			height: 64,
			provenance: { source: "agent", id: "moss-fox" },
		});
		expect(Object.keys(design.states).sort()).toEqual(["failed", "idle", "waiting", "working"]);
		for (const url of Object.values(design.states)) {
			expect(url).toStartWith("data:image/svg+xml;base64,");
			const text = Buffer.from(url.slice(url.indexOf(",") + 1), "base64").toString("utf8");
			expect(text).toContain("<svg");
			expect(text).not.toContain("<script");
		}
		expect(design.sourcePath).toBe(path.join(agentDir, "companion-designs", "moss-fox"));
		const read = (await service.designRead({ id: "moss-fox" })) as { design: { id: string } };
		expect(read.design.id).toBe("moss-fox");
		expect(await service.designRead({ id: "missing" })).toEqual({ error: "not-found" });
		expect(await service.designRead({ id: "../escape" })).toEqual({ error: "invalid-id" });
		expect(await service.designRead({})).toEqual({ error: "id required" });
	});

	it("reports invalid entries per slug without failing the whole list", async () => {
		writeDesign("valid-one");
		writeDesign("con");
		writeDesign("com1");
		writeDesign("bad-format", { manifest: { format: "sheet" } });
		writeDesign("no-idle", { states: { working: "working.svg" }, manifest: { states: { working: "working.svg" } } });
		writeDesign("trav", { manifest: { states: { idle: "../outside.svg" } } });
		writeDesign("id-mismatch", { manifest: { id: "other" } });
		writeDesign("dims", { manifest: { width: 4096 } });
		// A script-bearing SVG must be rejected by the shared sanitizer.
		const evilDir = writeDesign("evil-svg");
		fs.writeFileSync(
			path.join(evilDir, "idle.svg"),
			'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>',
		);
		// An oversized single state.
		const bigDir = writeDesign("too-big");
		fs.writeFileSync(
			path.join(bigDir, "idle.svg"),
			`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${" ".repeat(256 * 1024)}</svg>`,
		);
		// Missing manifest file.
		const noManifest = path.join(agentDir, "companion-designs", "no-manifest");
		fs.mkdirSync(noManifest, { recursive: true });

		const listed = (await service.designList({})) as {
			designs: Array<{ id: string }>;
			errors: Array<{ id: string; error: string }>;
		};
		expect(listed.designs.map(d => d.id)).toEqual(["valid-one"]);
		const errors = Object.fromEntries(listed.errors.map(e => [e.id, e.error]));
		expect(errors["con"]).toBe("invalid-id");
		expect(errors["com1"]).toBe("invalid-id");
		expect(errors["bad-format"]).toBe("unsupported-format");
		expect(errors["no-idle"]).toBe("missing-idle");
		expect(errors["trav"]).toBe("invalid-state-path");
		expect(errors["id-mismatch"]).toBe("id-mismatch");
		expect(errors["dims"]).toBe("invalid-dimensions");
		expect(errors["evil-svg"]).toBe("invalid-svg:forbidden-element");
		expect(errors["too-big"]).toBe("state-too-large");
		expect(errors["no-manifest"]).toBe("missing-manifest");
	});

	it("rejects a package whose raw states exceed 1MB and a symlinked directory/file", async () => {
		const dir = writeDesign("heavy", {
			states: { idle: "idle.svg", working: "working.svg", waiting: "waiting.svg", failed: "failed.svg" },
			manifest: {},
		});
		const padded = (fill: string) =>
			`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle r="1" fill="${fill}"/>${" ".repeat(220 * 1024)}</svg>`;
		for (const [index, state] of ["idle", "working", "waiting", "failed", "running_left"].entries()) {
			fs.writeFileSync(path.join(dir, `${state}.svg`), padded(`#${index}aaa`));
		}
		fs.writeFileSync(
			path.join(dir, "pet.json"),
			JSON.stringify({
				schemaVersion: 1,
				id: "heavy",
				name: "Heavy",
				format: "svgset",
				width: 64,
				height: 64,
				states: {
					idle: "idle.svg",
					working: "working.svg",
					waiting: "waiting.svg",
					failed: "failed.svg",
					running_left: "running_left.svg",
				},
			}),
		);
		const heavy = (await service.designRead({ id: "heavy" })) as { error?: string };
		expect(heavy.error).toBe("package-too-large");

		// Symlink containment: skip gracefully when the OS denies symlink creation.
		let canSymlink = true;
		const linkDir = path.join(agentDir, "companion-designs", "linked");
		try {
			fs.symlinkSync(writeDesign("real-design"), linkDir, "dir");
		} catch {
			canSymlink = false;
		}
		if (canSymlink) {
			const linked = (await service.designRead({ id: "linked" })) as { error?: string };
			expect(linked.error).toBe("symlink");
			const listed = (await service.designList({})) as { errors: Array<{ id: string; error: string }> };
			expect(listed.errors).toContainEqual({ id: "linked", error: "symlink" });
		}
	});

	it("packs and validates a design directory with the bundled companion-design script", async () => {
		const dir = path.join(agentDir, "companion-designs", "skill-fox");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "idle.svg"), SVG("#6a8"));
		fs.writeFileSync(path.join(dir, "working.svg"), SVG("#283"));
		const pack = Bun.spawnSync({
			cmd: [
				process.execPath,
				SCRIPT,
				dir,
				"--id",
				"skill-fox",
				"--name",
				"Skill Fox",
				"--description",
				"A script-packed fox",
				"--width",
				"64",
				"--height",
				"64",
			],
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(pack.exitCode, pack.stderr.toString()).toBe(0);
		const manifest = JSON.parse(fs.readFileSync(path.join(dir, "pet.json"), "utf8"));
		expect(manifest).toMatchObject({
			schemaVersion: 1,
			id: "skill-fox",
			name: "Skill Fox",
			format: "svgset",
			width: 64,
			height: 64,
			states: { idle: "idle.svg", working: "working.svg" },
		});
		const check = Bun.spawnSync({ cmd: [process.execPath, SCRIPT, dir, "--check"], stdout: "pipe", stderr: "pipe" });
		expect(check.exitCode, check.stderr.toString()).toBe(0);
		const listed = (await service.designList({})) as {
			designs: Array<{ id: string; states: Record<string, string> }>;
		};
		expect(listed.designs.map(d => d.id)).toEqual(["skill-fox"]);
		expect(Object.keys(listed.designs[0]!.states).sort()).toEqual(["idle", "working"]);

		// The script rejects unsafe SVGs and reserved slugs before writing.
		fs.writeFileSync(
			path.join(dir, "failed.svg"),
			'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>x</script></svg>',
		);
		const unsafe = Bun.spawnSync({ cmd: [process.execPath, SCRIPT, dir], stdout: "pipe", stderr: "pipe" });
		expect(unsafe.exitCode).not.toBe(0);
		const reservedDir = path.join(root, "con");
		fs.mkdirSync(reservedDir, { recursive: true });
		fs.writeFileSync(path.join(reservedDir, "idle.svg"), SVG());
		const reserved = Bun.spawnSync({ cmd: [process.execPath, SCRIPT, reservedDir], stdout: "pipe", stderr: "pipe" });
		expect(reserved.exitCode).not.toBe(0);
	});
});
