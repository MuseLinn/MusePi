import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	extensionRemovalFacts,
	extensionRemovalTarget,
	managedExtensionRoots,
	removeManagedExtension,
} from "../../src/extensibility/extensions-center/removability";
import type { Extension } from "../../src/extensibility/extensions-center/types";

const tempDirs: string[] = [];

async function mkTmp(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

function makeExt(extPath: string): Extension {
	return {
		id: "linked-plugin",
		name: "linked-plugin",
		kind: "plugin-module",
		path: extPath,
		source: { provider: "musepi-plugins", level: "user" },
		state: "active",
		builtin: false,
	} as Extension;
}

describe("symlink plugin removability", () => {
	it("marks a plugins/node_modules symlink as removable and unlinks only the symlink", async () => {
		const agentDir = await mkTmp("musepi-agent-");
		const cwd = await mkTmp("musepi-cwd-");
		const pluginsDir = await mkTmp("musepi-plugins-");
		const sourceDir = await mkTmp("musepi-user-source-");
		await Bun.write(path.join(sourceDir, "index.js"), "export default () => {};\n");
		const nodeModulesDir = path.join(pluginsDir, "node_modules");
		await fs.mkdir(nodeModulesDir, { recursive: true });
		const linkPath = path.join(nodeModulesDir, "linked-plugin");
		await fs.symlink(sourceDir, linkPath, process.platform === "win32" ? "junction" : "dir");

		const roots = managedExtensionRoots({ userAgentDir: agentDir, cwd });
		const ext = makeExt(path.join(sourceDir, "index.js"));

		// Without pluginsDir, an external path remains unmanaged.
		expect(extensionRemovalFacts(ext, roots)).toEqual({
			removable: false,
			removeBlockedReason: "unmanaged-path",
		});

		// With pluginsDir, the managed symlink is removable and targets the symlink itself.
		expect(extensionRemovalFacts(ext, roots, { pluginsDir })).toEqual({ removable: true });
		const target = extensionRemovalTarget(ext, roots, { pluginsDir });
		expect(target).toBe(linkPath);

		await removeManagedExtension(target!);
		expect(
			await fs.lstat(linkPath).then(
				() => true,
				() => false,
			),
		).toBe(false);
		expect(await Bun.file(path.join(sourceDir, "index.js")).exists()).toBe(true);
	});
});
