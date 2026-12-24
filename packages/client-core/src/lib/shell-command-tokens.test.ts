import { describe, expect, test } from "bun:test";
import { resolveCommandFilePath, tokenizeShellCommand } from "./shell-command-tokens.js";

describe("tokenizeShellCommand", () => {
	test("preserves every character verbatim on round-trip", () => {
		const samples = [
			'FOO=bar rtk git add changelog.d/README.md scripts/changelog-fragments.ts && git commit -m "feat: add files"',
			"bun test --watch=false packages/client-core/src/components/transcript/file-badge.test.ts # verify",
			"cat 'src/my file.ts' | grep -n \"TODO\" 2>&1\necho $HOME",
			"bun scripts/render-release-notes.ts --out=dist/RELEASE_NOTES.md",
		];
		for (const cmd of samples) {
			const tokens = tokenizeShellCommand(cmd);
			expect(tokens.map(t => t.text).join("")).toBe(cmd);
		}
	});

	test("classifies env prefixes, wrapper commands, flags, operators, variables, and comments", () => {
		const tokens = tokenizeShellCommand('NODE_ENV=test rtk git commit -m "msg" && echo $EXIT # done');
		expect(tokens.find(t => t.text === "NODE_ENV=test")?.kind).toBe("env");
		expect(tokens.find(t => t.text === "rtk")?.kind).toBe("command");
		expect(tokens.find(t => t.text === "git")?.kind).toBe("command");
		expect(tokens.find(t => t.text === "commit")?.kind).toBe("plain");
		expect(tokens.find(t => t.text === "-m")?.kind).toBe("flag");
		expect(tokens.find(t => t.text === '"msg"')?.kind).toBe("string");
		expect(tokens.find(t => t.text === "&&")?.kind).toBe("operator");
		expect(tokens.find(t => t.text === "echo")?.kind).toBe("command");
		expect(tokens.find(t => t.text === "$EXIT")?.kind).toBe("variable");
		expect(tokens.find(t => t.text === "# done")?.kind).toBe("comment");
	});

	test("turns unquoted, quoted, and --flag=value file paths into path tokens without false positives", () => {
		const cmd = 'bun test scripts/a.ts "docs/guide.md" --config=tsconfig.json origin/main https://example.com/a.ts';
		const tokens = tokenizeShellCommand(cmd);
		const paths = tokens.filter(t => t.kind === "path").map(t => t.text);
		expect(paths).toEqual(["scripts/a.ts", "docs/guide.md", "tsconfig.json"]);
		expect(tokens.find(t => t.text === "--config=")?.kind).toBe("flag");
		expect(tokens.find(t => t.text === "origin/main")?.kind).toBe("plain");
		expect(tokens.find(t => t.text === "https://example.com/a.ts")?.kind).toBe("plain");
	});
});

describe("resolveCommandFilePath", () => {
	test("keeps absolute paths unchanged and joins relative paths against cwd", () => {
		expect(resolveCommandFilePath("/abs/file.ts", "/repo")).toBe("/abs/file.ts");
		expect(resolveCommandFilePath("D:/repo/a.ts", "D:\\other")).toBe("D:/repo/a.ts");
		expect(resolveCommandFilePath("~/notes.md", "/repo")).toBe("~/notes.md");
		expect(resolveCommandFilePath("src/a.ts", "/repo/")).toBe("/repo/src/a.ts");
		expect(resolveCommandFilePath("./src/a.ts", "D:\\MusePi")).toBe("D:\\MusePi\\src\\a.ts");
		expect(resolveCommandFilePath("src/a.ts")).toBe("src/a.ts");
	});
});
