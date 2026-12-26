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

/**
 * Run the gate against a family definition that drops the product line's
 * hand-over of `packages/tui`, reproducing a manifest claimed by two lines.
 *
 * The overlap has to come from the definitions, not from a stray file: the gate
 * is correct against the shipped table, and a test that edited manifests would
 * be exercising something else.
 */
function runGateWithOverlap(root: string): { code: number; stdout: string; stderr: string } {
	const script = `
		import { VERSION_FAMILIES } from ${JSON.stringify(path.join(REPO_ROOT, "scripts", "version-families.ts"))};
		const product = VERSION_FAMILIES.find(f => f.id === "product");
		product.excludes = [];
		const { findVersionViolations } = await import(${JSON.stringify(path.join(REPO_ROOT, "scripts", "version-families.ts"))});
		const violations = await findVersionViolations(process.cwd());
		for (const v of violations) console.error(v.family + "  " + v.member.path + "  " + v.rationale);
		process.exit(violations.length === 0 ? 0 : 1);
	`;
	const result = Bun.spawnSync({ cmd: ["bun", "-e", script], cwd: root });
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
 * client packages, the bundled plugins, and the independent lines. Every line a
 * gate walks must exist here, or the fixture proves only that the gate can fail
 * on a missing directory.
 */
function writeWorkspace(versions: {
	engine: string;
	app: string;
	client?: string;
	plugin?: string;
	tool?: string;
	mobile?: string;
	tui?: string;
}): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "version-coherence-"));
	writeManifest(dir, "packages/coding-agent/package.json", versions.engine);
	writeManifest(dir, "apps/desktop/package.json", versions.app);
	writeManifest(dir, "packages/client/ui-shell/package.json", versions.client ?? versions.app);
	writeManifest(dir, "packages/client/ui-sidebar/package.json", versions.client ?? versions.app);
	writeManifest(dir, "packages/coding-agent/src/plugins/web/browser/package.json", versions.plugin ?? versions.app);
	writeManifest(dir, "apps/mobile/package.json", versions.mobile ?? "0.3.0");
	writeManifest(dir, "packages/tui/package.json", versions.tui ?? "0.5.0");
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

	test("a product release never constrains the mobile or terminal line", () => {
		// The whole point of the split: the shell and daemon must agree, while the
		// Capacitor shell and the renderer library advance on their own. A gate
		// that forced them to match would make every client change a release of
		// three artefacts, which is what this fixture exists to prevent.
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3", mobile: "0.1.0", tui: "0.0.7" });
		dirs.push(root);
		expect(runGate(root).code).toBe(0);
	});

	test("still holds each independent line together", () => {
		// Independence is not licence: one line drifting inside itself is still a
		// defect, and it must be reported under its own name.
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		writeManifest(root, "packages/tui/package.json", "not-a-version");
		const result = runGate(root);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("packages/tui/package.json");
	});

	test("rejects a version npm cannot publish", () => {
		const root = writeWorkspace({ engine: "1.2", app: "1.2" });
		dirs.push(root);
		const result = runGate(root);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("packages/coding-agent/package.json");
	});

	test("refuses a manifest two lines both claim", () => {
		// `packages/*` reaches every package, so a line that selects a directory
		// tree must hand its own members over. This is the defect the split
		// introduced once: `packages/tui` lived in both the product line and its
		// own, and whichever release ran renumbered it away from the other. The
		// fixture reproduces it by dropping the hand-over, so the gate must fail
		// even though every version in it agrees.
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3", tui: "1.2.3" });
		dirs.push(root);
		const result = runGateWithOverlap(root);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("packages/tui/package.json");
		expect(result.stderr).toContain("claimed by");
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

	test("keeps the split lines out of the product tag's reach", () => {
		// A mobile or renderer version is not the product's, so the product tag
		// must neither match it nor be tested against it.
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3", mobile: "0.1.0", tui: "0.0.7" });
		dirs.push(root);
		expect(runTagGate(root, "v1.2.3").code).toBe(0);
		expect(runTagGate(root, "mobile-v0.1.0").code).toBe(1);
	});

	test("rejects a tag without the release prefix", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		expect(runTagGate(root, "1.2.3").code).toBe(1);
	});
});

describe("harmony-shell surface coherence", () => {
	function writeHarmonyAppConfig(root: string, versionName: string, versionCode: number): void {
		const file = path.join(root, "apps/harmony/AppScope/app.json5");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			JSON.stringify(
				{
					app: {
						bundleName: "com.musepi.mobile",
						vendor: "musepi",
						versionCode,
						versionName,
					},
				},
				null,
				"\t",
			),
		);
	}

	function runFamilyTagGate(
		root: string,
		family: string,
		tag: string,
	): { code: number; stdout: string; stderr: string } {
		const result = Bun.spawnSync({
			cmd: ["bun", path.join(REPO_ROOT, "scripts", "check-version-coherence.ts"), "--family", family, "--tag", tag],
			cwd: root,
		});
		return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
	}

	test("passes when AppScope/app.json5 agrees with apps/harmony/package.json", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		writeHarmonyAppConfig(root, "1.0.0", 1000000);
		expect(runGate(root).code).toBe(0);
		expect(runFamilyTagGate(root, "harmony-shell", "harmony-v1.0.0").code).toBe(0);
	});

	test("fails when AppScope/app.json5 versionName drifts from apps/harmony/package.json", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		writeHarmonyAppConfig(root, "0.9.0", 1000000);
		const gate = runGate(root);
		expect(gate.code).toBe(1);
		expect(gate.stderr).toContain("apps/harmony/AppScope/app.json5");
		expect(gate.stderr).toContain("0.9.0");

		const tagGate = runFamilyTagGate(root, "harmony-shell", "harmony-v1.0.0");
		expect(tagGate.code).toBe(1);
		expect(tagGate.stderr).toContain("apps/harmony/AppScope/app.json5");
	});

	test("fails when AppScope/app.json5 versionCode is not a positive integer", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		writeHarmonyAppConfig(root, "1.0.0", 0);
		const gate = runGate(root);
		expect(gate.code).toBe(1);
		expect(gate.stderr).toContain("apps/harmony/AppScope/app.json5");
		expect(gate.stderr).toContain("versionCode=0");
	});

	test("rejects wrong tag prefix for harmony-shell family", () => {
		const root = writeWorkspace({ engine: "1.2.3", app: "1.2.3" });
		dirs.push(root);
		writeHarmonyAppConfig(root, "1.0.0", 1000000);
		const res = runFamilyTagGate(root, "harmony-shell", "v1.0.0");
		expect(res.code).toBe(1);
		expect(res.stderr).toContain("harmony-v<version>");
	});
});
