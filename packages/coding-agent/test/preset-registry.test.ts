import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordHostExtensionModes, removeHostExtensionModes } from "../src/extensibility/extensions/host-modes";
import { writeProfilePreset } from "../src/extensibility/plugins/profile/profile-presets";
import { PresetRegistry } from "../src/presets/registry";
import type { ModeDefinition } from "../src/presets/resolve";

let home: string;
let cwd: string;
let modesDir: string;
let registry: PresetRegistry;

const def = (id: string, label: string, extra: Partial<ModeDefinition> = {}): ModeDefinition =>
	({ id, label, ...extra }) as ModeDefinition;

function writeFilePreset(d: ModeDefinition): void {
	mkdirSync(modesDir, { recursive: true });
	writeFileSync(join(modesDir, `${d.id}.json`), JSON.stringify(d));
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "preset-registry-home-"));
	cwd = mkdtempSync(join(tmpdir(), "preset-registry-cwd-"));
	modesDir = join(home, ".musepi", "presets");
	registry = new PresetRegistry({ modesDir: () => modesDir, cwd: () => cwd, homeDir: () => home });
});

afterEach(() => {
	removeHostExtensionModes("/tmp/preset-registry-test/ext.ts");
	for (const dir of [home, cwd]) rmSync(dir, { recursive: true, force: true });
});

describe("PresetRegistry.lookup order", () => {
	it("file wins over profile, session, and static layers", async () => {
		writeFilePreset(def("contest", "File"));
		await writeProfilePreset(cwd, home, def("contest", "Profile"), 0);
		await registry.ensureProfile(cwd, home);
		recordHostExtensionModes([
			{ resolvedPath: "/tmp/preset-registry-test/ext.ts", modes: [def("contest", "Static")] } as never,
		]);
		const scope = { cwd, homeDir: home, sessionMode: () => def("contest", "Session") };
		expect(registry.lookup("contest", scope)?.label).toBe("File");
	});

	it("profile wins over session and static once preloaded; unpreloaded partition misses", async () => {
		await writeProfilePreset(cwd, home, def("prof-only", "Profile"), 0);
		const scope = { cwd, homeDir: home, sessionMode: () => def("prof-only", "Session") };
		// Before ensureProfile the profile layer is absent by design (sync lookup
		// reads only the preloaded partition), so the session layer answers.
		expect(registry.lookup("prof-only", scope)?.label).toBe("Session");
		await registry.ensureProfile(cwd, home);
		expect(registry.lookup("prof-only", scope)?.label).toBe("Profile");
	});

	it("session provider is called live on every lookup (never snapshotted)", async () => {
		let calls = 0;
		let label = "V1";
		const scope = {
			sessionMode: () => {
				calls += 1;
				return def("live", label);
			},
		};
		expect(registry.lookup("live", scope)?.label).toBe("V1");
		label = "V2";
		expect(registry.lookup("live", scope)?.label).toBe("V2");
		expect(calls).toBe(2);
	});

	it("static host modes are the last layer", () => {
		recordHostExtensionModes([
			{ resolvedPath: "/tmp/preset-registry-test/ext.ts", modes: [def("hosted", "Static")] } as never,
		]);
		expect(registry.lookup("hosted")?.label).toBe("Static");
		expect(registry.lookup("hosted", { sessionMode: () => def("hosted", "Session") })?.label).toBe("Session");
	});
});

describe("PresetRegistry.resolve caching", () => {
	it("keys resolved entries by sessionVersion: same version serves cache, new version re-resolves", () => {
		let label = "V1";
		let version = "v1";
		const scope = {
			sessionMode: () => def("versioned", label),
			sessionVersion: () => version,
		};
		expect(registry.resolve("versioned", scope).label).toBe("V1");
		label = "V2";
		// Same fingerprint: cache hit by design (the version IS the contract).
		expect(registry.resolve("versioned", scope).label).toBe("V1");
		version = "v2";
		expect(registry.resolve("versioned", scope).label).toBe("V2");
	});

	it("file mtime changes lazily invalidate cached resolutions", () => {
		writeFilePreset(def("mtimed", "First"));
		expect(registry.resolve("mtimed").label).toBe("First");
		const file = join(modesDir, "mtimed.json");
		writeFilePreset(def("mtimed", "Second"));
		const future = new Date(Date.now() + 60_000);
		utimesSync(file, future, future);
		expect(registry.resolve("mtimed").label).toBe("Second");
	});

	it("invalidateAll drops resolved entries and profile partitions", async () => {
		await writeProfilePreset(cwd, home, def("temp-preset", "Profile"), 0);
		await registry.ensureProfile(cwd, home);
		expect(registry.resolve("temp-preset", { cwd, homeDir: home }).label).toBe("Profile");
		registry.invalidateAll();
		expect(registry.lookup("temp-preset", { cwd, homeDir: home })).toBeUndefined();
		await registry.ensureProfile(cwd, home);
		expect(registry.lookup("temp-preset", { cwd, homeDir: home })?.label).toBe("Profile");
	});

	it("unknown ids throw ModeError naming the file layer", () => {
		writeFilePreset(def("known", "Known"));
		expect(() => registry.resolve("ghost")).toThrow(/未找到预设\(available: known\)/);
	});
});
