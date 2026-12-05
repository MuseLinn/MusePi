import { afterEach, beforeEach, expect, test, vi } from "bun:test";
import { mkdirSync } from "node:fs";
import { AuthStorage } from "@musepi/pi-ai";
import { parseArgs } from "@musepi/pi-coding-agent/cli/args";
import { ModelRegistry } from "@musepi/pi-coding-agent/config/model-registry";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import * as workspaceRegistryModule from "@musepi/pi-coding-agent/daemon/services/workspace-registry";
import { buildSessionOptions } from "@musepi/pi-coding-agent/main";
import { SessionManager } from "@musepi/pi-coding-agent/session/session-manager";
import { TempDir } from "@musepi/pi-utils";

let tempDir: TempDir;
let authStorage: AuthStorage;

beforeEach(async () => {
	tempDir = await TempDir.create("@cli-project-dirs-");
	authStorage = await AuthStorage.create(tempDir.join("auth.db"));
});

afterEach(async () => {
	vi.restoreAllMocks();
	authStorage.close();
	await tempDir.remove();
});

test("buildSessionOptions merges inherited project directories with --add-dir and settings", async () => {
	const projectRoot = tempDir.join("project");
	const cliDir = tempDir.join("cli-dir");
	const settingsDir = tempDir.join("settings-dir");
	const inheritedDir = tempDir.join("inherited-dir");
	for (const dir of [projectRoot, cliDir, settingsDir, inheritedDir]) {
		mkdirSync(dir, { recursive: true });
	}

	vi.spyOn(workspaceRegistryModule, "resolveInheritedProjectDirectories").mockResolvedValue([inheritedDir, cliDir]);

	const parsed = parseArgs(["--cwd", projectRoot, "--add-dir", cliDir]);
	const settings = Settings.isolated({ "workspace.additionalDirectories": [settingsDir] });
	const modelRegistry = new ModelRegistry(authStorage, tempDir.join("models.yml"));

	const options = await buildSessionOptions(parsed, [], SessionManager.inMemory(), modelRegistry, settings);

	expect(options.additionalDirectories).toEqual([cliDir, settingsDir, inheritedDir]);
});
