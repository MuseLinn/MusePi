import { describe, expect, it } from "bun:test";
import type { AgentTool } from "@musepi/pi-agent-core";
import type { ToolResultMessage } from "@musepi/pi-ai";
import { checkOrchestratorReadOnlyToolCall, isBashCommandMutating, isReadOnlyToolResult } from "./orchestrator-guard";

function makeTool(
	name: string,
	approval: AgentTool["approval"] = "read",
): Pick<AgentTool, "name" | "approval" | "formatApprovalDetails"> {
	return { name, approval };
}

function makeResult(toolName: string, details?: unknown): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: `call-${toolName}`,
		toolName,
		content: [{ type: "text", text: "ok" }],
		isError: false,
		details,
		timestamp: Date.now(),
	};
}

describe("isBashCommandMutating", () => {
	it("allows read-only observation and verification commands", () => {
		const allowed = [
			"git status",
			"git diff --stat",
			"git log -n 5 --oneline",
			"git show HEAD",
			"git branch --show-current",
			"git ls-files",
			'rg "foo > bar" packages/coding-agent/src',
			"bun check",
			"bun test test/prewalk-orchestrator.test.ts",
			"bun run check:tools",
			"npm test",
			"cargo check",
			"pytest -q",
			"go test ./...",
			"Get-ChildItem .",
			"ls -la > /dev/null 2>&1",
			"echo ok 2>&1",
			"git worktree list",
			"bunx tsc --noEmit",
			"bunx biome check file.ts",
			'node -e "console.log(1)"',
			'python3 -c "import json; print(json.dumps({}))"',
		];
		for (const cmd of allowed) {
			expect(isBashCommandMutating(cmd), cmd).toEqual({ mutating: false });
		}
	});

	it("blocks file, redirection, git, formatter, and package mutations", () => {
		const blocked = [
			"rm -rf dist",
			"mv a.ts b.ts",
			"cp a.ts b.ts",
			"mkdir foo",
			"echo hello > out.txt",
			"cat a >> b.txt",
			"ls 2> err.log",
			"sed -i 's/a/b/' file.ts",
			"perl -pi -e 's/a/b/' file.ts",
			"biome check --write .",
			"prettier --write src/a.ts",
			"eslint --fix src/a.ts",
			"git add .",
			'git commit -m "wip"',
			"git checkout main",
			"git switch -c feat",
			"git branch -D old",
			"git tag -d v1",
			"bun add lodash",
			"bun install",
			"npm install zod",
			"pnpm add react",
			"yarn add tslib",
			"pip install requests",
			"cargo add serde",
			"Set-Content a.txt 'hi'",
			"Remove-Item a.txt",
			"Out-File -FilePath a.txt",
			"git status && rm temp.txt",
			"bunx biome check --write file.ts",
			"npx prettier -w file.ts",
			"bun x eslint --fix src/",
			"git init",
			"git worktree add ../wt",
			"del foo.txt",
			"copy a b",
			`node -e "require('fs').writeFileSync('a','b')"`,
			`python3 -c "open('a','w').write('x')"`,
			`python3 -c "from pathlib import Path; Path('a').write_text('x')"`,
		];
		for (const cmd of blocked) {
			const res = isBashCommandMutating(cmd);
			expect(res.mutating, cmd).toBe(true);
		}
	});
});

describe("checkOrchestratorReadOnlyToolCall", () => {
	it("always allows orchestrator_handoff and refuses orchestrator_replan", () => {
		expect(checkOrchestratorReadOnlyToolCall(makeTool("orchestrator_handoff", "read"), { plan: "p" }).allowed).toBe(
			true,
		);
		expect(checkOrchestratorReadOnlyToolCall(makeTool("orchestrator_replan", "read"), { reason: "r" }).allowed).toBe(
			false,
		);
	});

	it("blocks mutating built-ins and side-effecting read-tier tools", () => {
		for (const name of [
			"edit",
			"ast_edit",
			"apply_patch",
			"mail_send",
			"mail_draft",
			"settings",
			"manage_skill",
			"learn",
			"send_message",
			"rewind",
			"checkpoint",
			"memory_edit",
			"retain",
			"vibe_spawn",
			"vibe_send",
			"vibe_kill",
		]) {
			const decision = checkOrchestratorReadOnlyToolCall(makeTool(name, "read"), {});
			expect(decision.allowed, name).toBe(false);
		}
	});

	it("allows xd:// writes only when resolved tier is read", () => {
		const xdevWrite = makeTool("write", args => {
			const path = (args as { path?: string }).path ?? "";
			return path.includes("readonly") ? "read" : "write";
		});
		expect(checkOrchestratorReadOnlyToolCall(xdevWrite, { path: "xd://readonly" }).allowed).toBe(true);
		expect(checkOrchestratorReadOnlyToolCall(xdevWrite, { path: "xd://mutating" }).allowed).toBe(false);
		expect(checkOrchestratorReadOnlyToolCall(xdevWrite, { path: "src/file.ts" }).allowed).toBe(false);
	});

	it("allows read-only bash and read-tier MCP tools while blocking write-tier tools", () => {
		expect(checkOrchestratorReadOnlyToolCall(makeTool("bash", "exec"), { command: "git status" }).allowed).toBe(true);
		expect(checkOrchestratorReadOnlyToolCall(makeTool("bash", "exec"), { command: "rm tmp.txt" }).allowed).toBe(
			false,
		);
		expect(checkOrchestratorReadOnlyToolCall(makeTool("task", "exec"), { task: "explore" }).allowed).toBe(true);
		expect(checkOrchestratorReadOnlyToolCall(makeTool("mcp__svc_get", "read"), {}).allowed).toBe(true);
		expect(checkOrchestratorReadOnlyToolCall(makeTool("mcp__svc_create", "write"), {}).allowed).toBe(false);
		expect(checkOrchestratorReadOnlyToolCall(makeTool("eval", "exec"), {}).allowed).toBe(false);
		expect(
			checkOrchestratorReadOnlyToolCall(
				makeTool("custom_throw", () => {
					throw new Error("boom");
				}),
				{},
			).allowed,
		).toBe(false);
	});
});

describe("isReadOnlyToolResult", () => {
	it("distinguishes read-only tool results from mutating execution", () => {
		expect(isReadOnlyToolResult(makeResult("read"))).toBe(true);
		expect(isReadOnlyToolResult(makeResult("grep"))).toBe(true);
		expect(isReadOnlyToolResult(makeResult("glob"))).toBe(true);
		expect(isReadOnlyToolResult(makeResult("todo"))).toBe(true);
		expect(isReadOnlyToolResult(makeResult("orchestrator_handoff"))).toBe(true);
		expect(isReadOnlyToolResult(makeResult("write", { xdev: { mode: "help" } }))).toBe(true);
		expect(isReadOnlyToolResult(makeResult("write", { xdev: { mode: "execute", tier: "read" } }))).toBe(true);

		expect(isReadOnlyToolResult(makeResult("edit"))).toBe(false);
		expect(isReadOnlyToolResult(makeResult("write"))).toBe(false);
		expect(isReadOnlyToolResult(makeResult("write", { xdev: { mode: "execute", tier: "write" } }))).toBe(false);
		expect(isReadOnlyToolResult(makeResult("bash"))).toBe(false);
	});
});
