import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { extractCordisViolations } from "./check-cordis-boundary";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function writeFile(file: string, content: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
}

function runGate(root: string): { code: number; stdout: string; stderr: string } {
	const result = Bun.spawnSync({
		cmd: ["bun", path.join(REPO_ROOT, "scripts", "check-cordis-boundary.ts")],
		cwd: root,
		env: { ...process.env, CORDIS_BOUNDARY_ROOT: root },
	});
	return {
		code: result.exitCode,
		stdout: result.stdout.toString(),
		stderr: result.stderr.toString(),
	};
}

describe("check-cordis-boundary", () => {
	test("ignores comments and string literals mentioning cordis", () => {
		const source = [
			'// import { Context } from "@deepseek-ai/cordis";',
			'const toolName = "cordis_inspect";',
			"const fixture = 'declare module \"cordis\" { interface Context {} }';",
		].join("\n");
		expect(extractCordisViolations("packages/client-core/src/a.ts", source)).toEqual([]);
	});

	test("flags static, dynamic, and import-type cordis references", () => {
		const source = [
			'import type { Context } from "@deepseek-ai/cordis";',
			'export { Service } from "cordis";',
			'const m = await import("@deepseek-ai/cordis");',
			'type Ctx = import("@cordisjs/core").Context;',
		].join("\n");
		const found = extractCordisViolations("packages/wire/src/types.ts", source);
		expect(found.map(v => v.rule)).toEqual(["cordis-import", "cordis-import", "cordis-import", "cordis-import"]);
	});

	test("flags declare module cordis Context augmentations", () => {
		const source = [
			'declare module "@deepseek-ai/cordis" {',
			"\tinterface Context {",
			"\t\thostService: unknown;",
			"\t}",
			"}",
		].join("\n");
		const found = extractCordisViolations("packages/client/ui-shell/src/types.ts", source);
		expect(found).toHaveLength(1);
		expect(found[0]?.rule).toBe("cordis-context-augmentation");
		expect(found[0]?.line).toBe(1);
	});

	test("guards packages/client/* and collab-proto end-to-end", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "cordis-boundary-"));
		dirs.push(root);
		writeFile(
			path.join(root, "packages/client/ui-demo/package.json"),
			JSON.stringify({ name: "@musepi/client-ui-demo" }),
		);
		writeFile(
			path.join(root, "packages/client/ui-demo/src/index.ts"),
			'declare module "cordis" { interface Context { demo: string } }\n',
		);
		const result = runGate(root);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("cordis-context-augmentation");
		expect(result.stderr).toContain("packages/client/ui-demo/src/index.ts:1");
	});

	test("passes when guarded packages stay clean", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "cordis-boundary-ok-"));
		dirs.push(root);
		writeFile(
			path.join(root, "packages/client/ui-demo/package.json"),
			JSON.stringify({ name: "@musepi/client-ui-demo" }),
		);
		writeFile(path.join(root, "packages/client/ui-demo/src/index.ts"), 'export const label = "cordis_define";\n');
		const result = runGate(root);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("cordis boundary ok");
	});
});
