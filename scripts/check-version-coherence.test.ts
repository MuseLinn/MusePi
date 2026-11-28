/**
 * The version-family gate names the offending manifest and the version the
 * family agrees on — a failure has to point at the edit, not at the release that
 * shipped a stale number.
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

function runGate(root: string): { code: number; stdout: string; stderr: string } {
	const result = Bun.spawnSync({
		cmd: ["bun", path.join(REPO_ROOT, "scripts", "check-version-coherence.ts")],
		cwd: root,
	});
	return {
		code: result.exitCode,
		stdout: result.stdout.toString(),
		stderr: result.stderr.toString(),
	};
}

/** Write one manifest, creating its directory. */
function writeManifest(root: string, relative: string, version: string, extra: Record<string, unknown> = {}): void {
	const file = path.join(root, relative);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ name: relative.replaceAll("/", "-"), version, ...extra }, null, "\t"));
}

/**
 * A workspace laid out like the real one: an engine package, the apps, the GUI
 * client packages, the bundled plugins, and the two independent lines.
 */
function writeWorkspace(versions: {
	engine: string;
	app: string;
	client?: string;
	plugin?: string;
	tool?: string;
}): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "version-coherence-"));
	writeManifest(dir, "packages/coding-agent/package.json", versions.engine);
	writeManifest(dir, "apps/desktop/package.json", versions.app);
	writeManifest(dir, "packages/client/ui-shell/package.json", versions.client ?? versions.app);
	writeManifest(dir, "packages/client/ui-sidebar/package.json", versions.client ?? versions.app);
	writeManifest(dir, "packages/coding-agent/src/plugins/web/browser/package.json", versions.plugin ?? versions.app);
	writeManifest(dir, "tools/metaharness/package.json", versions.tool ?? "0.4.4");
	writeManifest(dir, "apps/harmony/package.json", "1.0.0");
	return dir;
}

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("check-version-coherence", () => {
	test("passes when every family holds together", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		expect(runGate(root).code).toBe(0);
	});

	test("names the manifest that carries a stale version", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3", plugin: "1.2.2" });
		dirs.push(root);
		const result = runGate(root);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("packages/coding-agent/src/plugins/web/browser/package.json");
		expect(result.stderr).toContain("1.2.2");
	});

	test("follows the anchor rather than the largest group", () => {
		// The bulk of the product family is bundled plugins; a bump that skipped
		// their nested glob leaves them in the majority while the shipped app is
		// the only member on the new line. The anchor decides, so the failure
		// names the plugins and not the app.
		const root = writeWorkspace({ engine: "2.0.0", app: "2.0.0", client: "2.0.0", plugin: "1.9.0" });
		dirs.push(root);
		writeManifest(root, "packages/coding-agent/src/plugins/web/tool-web/package.json", "1.9.0");
		const result = runGate(root);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("expected 2.0.0");
		expect(result.stderr).toContain("1.9.0");
	});

	test("leaves an independent line alone", () => {
		// Tools are never shipped; their version must not be dragged along.
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3", tool: "0.4.4" });
		dirs.push(root);
		expect(runGate(root).code).toBe(0);
	});

	test("rejects a version npm cannot publish", () => {
		const root = writeWorkspace({ engine: "1.2", app: "1.2" });
		dirs.push(root);
		const result = runGate(root);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("packages/coding-agent/package.json");
	});
});

describe("check-version-coherence --tag", () => {
	function runTagGate(root: string, tag: string): { code: number; stdout: string; stderr: string } {
		const result = Bun.spawnSync({
			cmd: ["bun", path.join(REPO_ROOT, "scripts", "check-version-coherence.ts"), "--tag", tag],
			cwd: root,
		});
		return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
	}

	test("accepts the tag that names the family's version", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		expect(runTagGate(root, "v1.2.3").code).toBe(0);
	});

	test("rejects a tag that names another version", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		const result = runTagGate(root, "v1.2.4");
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("v1.2.4");
		expect(result.stderr).toContain("1.2.3");
	});

	test("rejects a tag the family cannot name at all", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3", plugin: "1.2.2" });
		dirs.push(root);
		const result = runTagGate(root, "v1.2.3");
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("carries 2 versions");
	});

	test("rejects a tag without the release prefix", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		expect(runTagGate(root, "1.2.3").code).toBe(1);
	});
});
