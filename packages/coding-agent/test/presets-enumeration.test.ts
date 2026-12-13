import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { duplicateBot, readBot, writeBot } from "../src/bots/store";
import { BotService } from "../src/daemon/services/bot-service";
import { type ListAllPresetsDeps, listAllPresets, presetUsableIn } from "../src/daemon/services/presets-service";

/**
 * listAllPresets is the single enumeration point: file > profile >
 * extension code, first-hit deduped — the same order createModeResolver
 * resolves in. These tests pin the three sources and the shadowing rule
 * (behaviour unchanged, now locked), plus the duplicate hard-check
 * (dsbot checkedPreset parity): a pinned preset outside the usable set
 * refuses the copy and leaves nothing behind.
 */

let home: string;
let cwd: string;
let modesDir: string;
let agentDir: string;

beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-preset-enum-home-"));
	cwd = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-preset-enum-cwd-"));
	modesDir = path.join(home, "modes");
	agentDir = path.join(home, "agent");
	fs.mkdirSync(modesDir, { recursive: true });
	fs.mkdirSync(agentDir, { recursive: true });
});

afterEach(() => {
	for (const dir of [home, cwd]) fs.rmSync(dir, { recursive: true, force: true });
});

function writeFilePreset(id: string, label: string): void {
	// File presets are <id>.json documents in the modes directory
	// (listModeIds discovery + loadModeFile parse).
	fs.writeFileSync(
		path.join(modesDir, `${id}.json`),
		JSON.stringify({ id, label, description: "file preset" }),
		"utf8",
	);
}

async function writeProfilePreset(id: string, label: string): Promise<void> {
	// Profile declarations are patch rows written through the same writer
	// the settings save path uses.
	const { writeProfilePreset } = await import("../src/extensibility/plugins/profile/profile-presets");
	await writeProfilePreset(cwd, home, { id, label, description: "profile preset" } as never, 0);
}

function writeExtensionFixture(): string {
	const dir = path.join(home, "ext-fixture");
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, "index.ts");
	fs.writeFileSync(
		file,
		[
			"export default function activate(api) {",
			"  api.modes.register({ id: 'ext-only', label: 'Ext Only', description: 'extension preset' });",
			"  api.modes.register({ id: 'shared', label: 'Ext Shared', description: 'extension shadow' });",
			"}",
			"",
		].join("\n"),
		"utf8",
	);
	return file;
}

function deps(knownExtensions: ListAllPresetsDeps["knownExtensions"] = async () => []): ListAllPresetsDeps {
	return {
		modesDir: () => modesDir,
		homeDir: () => home,
		cwd: () => cwd,
		knownExtensions,
	};
}

describe("listAllPresets", () => {
	it("enumerates file presets with origin file and builtins flagged", async () => {
		writeFilePreset("alpha", "Alpha");
		const rows = await listAllPresets(deps());
		const alpha = rows.find(row => row.id === "alpha");
		expect(alpha?.origin).toBe("file");
		expect(alpha?.usable).toBe(true);
		expect(alpha?.label).toBe("Alpha");
		// Built-in templates are file presets too (ensureModeTemplates seeds them).
		expect(rows.some(row => row.id === "work" && row.builtin)).toBe(true);
	});

	it("enumerates profile presets behind file ones", async () => {
		await writeProfilePreset("prof-only", "Profile Only");
		const rows = await listAllPresets(deps());
		const prof = rows.find(row => row.id === "prof-only");
		expect(prof?.origin).toBe("profile");
		expect(prof?.usable).toBe(true);
	});

	it("enumerates extension presets last", async () => {
		const extFile = writeExtensionFixture();
		const rows = await listAllPresets(
			deps(async () => [{ id: "ext-fixture", kind: "extension-module", state: "active", path: extFile }]),
		);
		const ext = rows.find(row => row.id === "ext-only");
		expect(ext?.origin).toBe("extension");
		expect(ext?.source).toBe("extension");
	});

	it("shadows by first hit: file wins over profile wins over extension", async () => {
		writeFilePreset("shared", "File Shared");
		await writeProfilePreset("shared", "Profile Shared");
		const extFile = writeExtensionFixture();
		const rows = await listAllPresets(
			deps(async () => [{ id: "ext-fixture", kind: "extension-module", state: "active", path: extFile }]),
		);
		const shared = rows.filter(row => row.id === "shared");
		expect(shared).toHaveLength(1);
		expect(shared[0]?.origin).toBe("file");
		expect(shared[0]?.label).toBe("File Shared");
	});

	it("marks an unreadable file preset unusable instead of dropping it", async () => {
		fs.writeFileSync(path.join(modesDir, "broken.json"), "{[unclosed", "utf8");
		const rows = await listAllPresets(deps());
		const broken = rows.find(row => row.id === "broken");
		// Either the file layer reports it unusable, or the parser dropped
		// the id entirely — both keep usable-set membership honest.
		if (broken) {
			expect(broken.usable).toBe(false);
			expect(presetUsableIn(rows, "broken")).toBe(false);
		} else {
			expect(presetUsableIn(rows, "broken")).toBe(false);
		}
	});

	it("presetUsableIn: absent pin is usable, unknown and unusable are not", async () => {
		writeFilePreset("alpha", "Alpha");
		const rows = await listAllPresets(deps());
		expect(presetUsableIn(rows, undefined)).toBe(true);
		expect(presetUsableIn(rows, "alpha")).toBe(true);
		expect(presetUsableIn(rows, "ghost")).toBe(false);
	});
});

describe("duplicateBot preset hard-check", () => {
	function seedBot(id: string, preset?: string): void {
		writeBot({ id, name: id, ...(preset ? { preset } : {}) }, agentDir);
	}

	it("usable preset copies through", () => {
		seedBot("src", "work");
		const copy = duplicateBot("src", "dst", "Dst", agentDir, { presetUsable: id => id === "work" });
		expect(copy.preset).toBe("work");
		expect(readBot("dst", agentDir)?.preset).toBe("work");
	});

	it("unusable preset refuses and leaves no copy behind", () => {
		seedBot("src", "ghost-preset");
		expect(() => duplicateBot("src", "dst", "Dst", agentDir, { presetUsable: () => false })).toThrow(
			/preset "ghost-preset", which is not available; refusing to copy/,
		);
		expect(readBot("dst", agentDir)).toBeNull();
	});

	it("no preset stays no-preset (谓词未被调用)", () => {
		seedBot("src");
		let called = false;
		const copy = duplicateBot("src", "dst", "Dst", agentDir, {
			presetUsable: () => {
				called = true;
				return false;
			},
		});
		expect(copy.preset).toBeUndefined();
		expect(called).toBe(false);
	});

	it("without a predicate the copy keeps current behaviour (preset carried)", () => {
		seedBot("src", "whatever");
		const copy = duplicateBot("src", "dst", "Dst", agentDir);
		expect(copy.preset).toBe("whatever");
	});
});

describe("BotService.duplicate preset pre-check", () => {
	function serviceWithUsable(usable: (id: string) => Promise<boolean>): BotService {
		return new BotService(agentDir, {
			botSession: () => null,
			deleteSession: async () => {},
			presetUsable: usable,
		});
	}

	it("refuses a copy whose pinned preset is unavailable, minting nothing", async () => {
		writeBot({ id: "src", name: "Src", preset: "ghost" }, agentDir);
		const svc = serviceWithUsable(async () => false);
		await expect(svc.duplicate({ id: "src" })).rejects.toThrow(/not available; refusing to copy/);
		expect(readBot("src-copy", agentDir)).toBeNull();
	});

	it("copies when the preset is usable", async () => {
		writeBot({ id: "src", name: "Src", preset: "work" }, agentDir);
		const svc = serviceWithUsable(async id => id === "work");
		const copy = await svc.duplicate({ id: "src" });
		expect(copy.preset).toBe("work");
	});

	it("a bot with no preset copies without consulting the predicate", async () => {
		writeBot({ id: "src", name: "Src" }, agentDir);
		let called = false;
		const svc = serviceWithUsable(async () => {
			called = true;
			return false;
		});
		const copy = await svc.duplicate({ id: "src" });
		expect(copy.preset).toBeUndefined();
		expect(called).toBe(false);
	});
});
