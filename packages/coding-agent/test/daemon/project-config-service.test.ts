import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	type BaseExtensionSnapshot,
	ProjectConfigService,
	resolveEffectiveExtensionState,
} from "../../src/daemon/services/project-config-service";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-projcfg-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		await fs.rm(dir, { recursive: true, force: true });
	}
});

describe("ProjectConfigService", () => {
	it("enforces builtin < global < repo < local override precedence and parent cascade", () => {
		expect(
			resolveEffectiveExtensionState({
				sourceScope: "global",
				globalEnabled: true,
				localOverride: false,
			}),
		).toMatchObject({ enabled: false, effectiveScope: "project", projectOverride: false });

		expect(
			resolveEffectiveExtensionState({
				sourceScope: "global",
				globalEnabled: false,
				localOverride: true,
			}),
		).toMatchObject({ enabled: true, effectiveScope: "project", projectOverride: true });

		expect(
			resolveEffectiveExtensionState({
				sourceScope: "global",
				globalEnabled: true,
				repoOverride: false,
				localOverride: true,
			}),
		).toMatchObject({ enabled: true, effectiveScope: "project", projectOverride: true });

		expect(
			resolveEffectiveExtensionState({
				sourceScope: "global",
				globalEnabled: true,
				parentEnabled: false,
			}),
		).toMatchObject({ enabled: false, disabledReason: "parent-disabled" });

		expect(
			resolveEffectiveExtensionState({
				sourceScope: "builtin",
				globalEnabled: true,
				localOverride: false,
				readonly: true,
			}),
		).toMatchObject({ enabled: true, effectiveScope: "builtin" });

		expect(
			resolveEffectiveExtensionState({
				sourceScope: "project",
				globalEnabled: true,
			}),
		).toMatchObject({ enabled: true, effectiveScope: "project" });

		expect(
			resolveEffectiveExtensionState({
				sourceScope: "project",
				globalEnabled: true,
				readonly: true,
			}),
		).toMatchObject({ enabled: true, effectiveScope: "project" });
	});

	it("isolates overrides per project, strips secrets, rejects readonly, and cascades to children", async () => {
		const configRoot = await makeTempDir();
		const repoRoot = await makeTempDir();
		await fs.mkdir(path.join(repoRoot, ".musepi"), { recursive: true });
		await fs.writeFile(
			path.join(repoRoot, ".musepi", "plugin-overrides.json"),
			JSON.stringify({ disabled: ["legacy-off"] }),
			"utf8",
		);

		const changed: string[] = [];
		const baseList: BaseExtensionSnapshot[] = [
			{
				id: "plugin:alpha",
				kind: "plugin",
				name: "alpha",
				displayName: "Alpha Plugin",
				sourceScope: "global",
				globalEnabled: true,
			},
			{
				id: "skill:alpha-helper",
				kind: "skill",
				name: "alpha-helper",
				displayName: "Alpha Helper",
				sourceScope: "global",
				globalEnabled: true,
				parentPluginId: "plugin:alpha",
				indexTokens: 150,
				fullTokens: 1500,
			},
			{
				id: "plugin:legacy-off",
				kind: "plugin",
				name: "legacy-off",
				displayName: "Legacy Off",
				sourceScope: "global",
				globalEnabled: true,
			},
			{
				id: "plugin:core-ro",
				kind: "plugin",
				name: "core-ro",
				displayName: "Core Readonly",
				sourceScope: "builtin",
				globalEnabled: true,
				readonly: true,
			},
		];

		const service = new ProjectConfigService({
			configRootDir: () => configRoot,
			onChanged: id => {
				changed.push(id);
			},
			isReadonlyExtension: id => id === "plugin:core-ro",
			resolveProjectRoot: async id => (id === "proj-a" ? repoRoot : undefined),
			listBaseExtensions: async () => baseList,
		});

		await expect(
			service.setExtensionOverride({ projectId: "proj-a", extensionId: "plugin:core-ro", enabled: false }),
		).rejects.toThrow(/read-only/i);

		await service.setExtensionOverride({
			projectId: "proj-a",
			extensionId: "plugin:alpha",
			enabled: false,
			config: { mode: "compact", apiKey: "sk-must-be-stripped" },
		});

		const stateA = await service.extensions({ projectId: "proj-a" });
		const stateB = await service.extensions({ projectId: "proj-b" });

		// Project A: alpha disabled, child skill cascaded, legacy-off inherited from .musepi/plugin-overrides.json
		expect(stateA.extensions.find(e => e.id === "plugin:alpha")?.enabled).toBe(false);
		expect(stateA.extensions.find(e => e.id === "skill:alpha-helper")).toMatchObject({
			enabled: false,
			disabledReason: "parent-disabled",
		});
		expect(stateA.extensions.find(e => e.id === "plugin:legacy-off")?.enabled).toBe(false);

		// Project B: completely untouched
		expect(stateB.extensions.find(e => e.id === "plugin:alpha")?.enabled).toBe(true);
		expect(stateB.extensions.find(e => e.id === "skill:alpha-helper")?.enabled).toBe(true);
		expect(stateB.extensions.find(e => e.id === "plugin:legacy-off")?.enabled).toBe(true);

		// Secret stripped on disk
		const persisted = await service.get({ projectId: "proj-a" });
		expect(persisted.config.extensionOverrides["plugin:alpha"]?.config).toEqual({ mode: "compact" });

		// Clear override restores global enablement
		await service.clearExtensionOverride({ projectId: "proj-a", extensionId: "plugin:alpha" });
		const afterClear = await service.extensions({ projectId: "proj-a" });
		expect(afterClear.extensions.find(e => e.id === "plugin:alpha")?.enabled).toBe(true);
		expect(afterClear.extensions.find(e => e.id === "skill:alpha-helper")?.enabled).toBe(true);
		expect(changed).toEqual(["proj-a", "proj-a"]);
	});
});
