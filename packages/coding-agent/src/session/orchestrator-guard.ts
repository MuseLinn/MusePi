/**
 * Read-only defense-in-depth guard for Orchestrator mode's Planner and Final
 * Review phases.
 *
 * Enforced in `AgentSession.#beforeToolCall` regardless of whether extensions
 * are loaded, so mutating tools, mutating shell commands, and side-effecting
 * integrations cannot execute while the Planner is supposed to be read-only —
 * without churning the active tool list or rebuilding system prompts per turn.
 */
import type { AgentTool } from "@musepi/pi-agent-core";
import type { ToolResultMessage } from "@musepi/pi-ai";
import { parseXdUrl } from "../internal-urls/xd-protocol";
import { resolveToolTier } from "../tools/approval";
import { tokenizeShellSegments } from "../tools/shell-tokenize";

/**
 * Tools that always mutate workspace, external state, or session state and are
 * refused during Orchestrator read-only phases regardless of declared tier.
 */
const ALWAYS_REFUSED_TOOLS: ReadonlySet<string> = new Set([
	"edit",
	"ast_edit",
	"apply_patch",
	"mail_send",
	"mail_draft",
	"mail_connect",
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
	"orchestrator_replan",
]);

/** Read-only tools whose results do not count as mutating Executor work. */
const READ_ONLY_RESULT_TOOLS: ReadonlySet<string> = new Set([
	"read",
	"grep",
	"glob",
	"ast_grep",
	"todo",
	"orchestrator_handoff",
	"orchestrator_replan",
	"list_agents",
	"check_inbox",
	"job_list",
	"job_output",
	"web_search",
	"inspect_image",
	"recall",
	"reflect",
	"terminal_read",
	"terminal_list",
	"user_terminal_list",
	"user_terminal_read",
	"list_secrets",
	"connector_catalog",
	"client_introspect",
	"knowledge",
	"library",
	"mail_list",
	"mail_search",
	"mail_read",
	"ask",
]);

const POSIX_MUTATORS: ReadonlySet<string> = new Set([
	"rm",
	"mv",
	"cp",
	"mkdir",
	"rmdir",
	"touch",
	"chmod",
	"chown",
	"ln",
	"dd",
	"tee",
	"truncate",
	"install",
	"patch",
]);

const WINDOWS_MUTATORS: ReadonlySet<string> = new Set([
	"del",
	"erase",
	"move",
	"copy",
	"xcopy",
	"robocopy",
	"ren",
	"rename",
	"mklink",
]);

const POWERSHELL_MUTATORS: ReadonlySet<string> = new Set([
	"out-file",
	"set-content",
	"add-content",
	"clear-content",
	"remove-item",
	"move-item",
	"copy-item",
	"new-item",
	"set-item",
]);

const MUTATING_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
	"init",
	"add",
	"commit",
	"push",
	"pull",
	"merge",
	"rebase",
	"reset",
	"checkout",
	"switch",
	"restore",
	"stash",
	"clean",
	"cherry-pick",
	"revert",
	"am",
	"apply",
	"rm",
	"mv",
]);

const MUTATING_WORKTREE_SUBCOMMANDS: ReadonlySet<string> = new Set(["add", "remove", "prune", "move", "repair"]);

const PACKAGE_MANAGER_MUTATING_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
	bun: new Set(["install", "i", "add", "remove", "rm", "update", "pm"]),
	npm: new Set(["install", "i", "ci", "uninstall", "remove", "update"]),
	pnpm: new Set(["add", "install", "i", "remove", "rm", "update"]),
	yarn: new Set(["add", "remove", "install", "upgrade"]),
	pip: new Set(["install", "uninstall"]),
	pip3: new Set(["install", "uninstall"]),
	cargo: new Set(["add", "remove"]),
};

const RUNNER_VALUE_FLAGS: ReadonlySet<string> = new Set(["-p", "--package", "-c", "--call", "--shell"]);

const JS_INLINE_WRITE_PATTERN =
	/\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|rm(?:Sync)?|unlink(?:Sync)?|mkdir(?:Sync)?|rmdir(?:Sync)?|rename(?:Sync)?|copyFile(?:Sync)?|truncate(?:Sync)?|chmod(?:Sync)?|Bun\.write)\s*\(/;

const PY_INLINE_WRITE_PATTERN =
	/(?:\bopen\s*\([^)]*,\s*['"][^'"]*[wax+]|\bos\.(?:remove|unlink|rmdir|mkdir|makedirs|rename|replace)|\bshutil\.(?:rmtree|move|copy|copy2|copytree)|\.write_(?:text|bytes)\s*\()/;

const HARMLESS_REDIRECT_TARGETS: ReadonlySet<string> = new Set(["/dev/null", "$null", "nul"]);

function isEnvAssignment(token: string): boolean {
	return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

function stripLeadingEnvAssignments(tokens: string[]): string[] {
	let idx = 0;
	while (idx < tokens.length && isEnvAssignment(tokens[idx]!)) idx++;
	return tokens.slice(idx);
}

function basenameLower(token: string): string {
	const normalized = token.replaceAll("\\", "/");
	const slash = normalized.lastIndexOf("/");
	return (slash >= 0 ? normalized.slice(slash + 1) : normalized).toLowerCase();
}

/**
 * Scan unquoted shell text for output redirections (`>`, `>>`, `>|`, `1>`, `2>`,
 * `&>`, `*>`) while ignoring fd duplications (`2>&1`, `1>&2`, `>&2`),
 * null sinks (`/dev/null`, `$null`, `NUL`), and quoted strings.
 */
function findMutatingRedirection(command: string): string | undefined {
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;
		if (inSingle) {
			if (ch === "'") inSingle = false;
			continue;
		}
		if (inDouble) {
			if (ch === "\\") {
				i++;
				continue;
			}
			if (ch === '"') inDouble = false;
			continue;
		}
		if (ch === "\\") {
			i++;
			continue;
		}
		if (ch === "'") {
			inSingle = true;
			continue;
		}
		if (ch === '"') {
			inDouble = true;
			continue;
		}
		if (ch !== ">") continue;

		// Ignore `->` and `=>` arrows if they appear unquoted.
		const prev = i > 0 ? command[i - 1] : "";
		if (prev === "-" || prev === "=") continue;

		let end = i + 1;
		if (command[end] === ">" || command[end] === "|") end++;

		// Allow fd duplication such as `2>&1`, `1>&2`, `>&2`.
		if (command[end] === "&") {
			let j = end + 1;
			while (j < command.length && /[0-9]/.test(command[j]!)) j++;
			if (j > end + 1) {
				i = j - 1;
				continue;
			}
		}

		// Inspect the redirect target token.
		let targetStart = end;
		while (targetStart < command.length && (command[targetStart] === " " || command[targetStart] === "\t")) {
			targetStart++;
		}
		let targetEnd = targetStart;
		while (targetEnd < command.length && !/[\s;&|()<>]/.test(command[targetEnd]!)) {
			targetEnd++;
		}
		const target = command
			.slice(targetStart, targetEnd)
			.replaceAll(/^['"]|['"]$/g, "")
			.toLowerCase();
		if (HARMLESS_REDIRECT_TARGETS.has(target)) {
			i = targetEnd - 1;
			continue;
		}
		return `output redirection (${command.slice(Math.max(0, i - 1), Math.min(command.length, targetEnd)).trim()})`;
	}
	return undefined;
}

function checkGitMutation(args: string[]): string | undefined {
	let idx = 0;
	while (idx < args.length) {
		const token = args[idx]!;
		if (token === "-C" || token === "-c" || token === "--git-dir" || token === "--work-tree") {
			idx += 2;
			continue;
		}
		if (token.startsWith("-")) {
			idx += 1;
			continue;
		}
		break;
	}
	const sub = args[idx]?.toLowerCase();
	if (!sub) return undefined;
	if (MUTATING_GIT_SUBCOMMANDS.has(sub)) {
		return `mutating git subcommand "${sub}"`;
	}
	const rest = args.slice(idx + 1);
	if (
		sub === "branch" &&
		rest.some(
			arg => arg === "-d" || arg === "-D" || arg === "-m" || arg === "-M" || arg === "--delete" || arg === "--move",
		)
	) {
		return "mutating git branch operation";
	}
	if (sub === "tag" && rest.some(arg => arg === "-d" || arg === "--delete")) {
		return "mutating git tag operation";
	}
	if (sub === "worktree" && rest.some(arg => MUTATING_WORKTREE_SUBCOMMANDS.has(arg.toLowerCase()))) {
		return "mutating git worktree operation";
	}
	return undefined;
}

function checkInlineScriptMutation(cmd: string, args: string[]): string | undefined {
	const isJs = cmd === "node" || cmd === "bun";
	const isPy = cmd === "python" || cmd === "python3" || cmd === "py";
	if (!isJs && !isPy) return undefined;
	const pattern = isJs ? JS_INLINE_WRITE_PATTERN : PY_INLINE_WRITE_PATTERN;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === "--") break;
		let snippet: string | undefined;
		if (isJs) {
			if (arg === "-e" || arg === "--eval" || arg === "-p" || arg === "--print") {
				snippet = args[i + 1];
				i += 1;
			} else if (arg.startsWith("--eval=")) {
				snippet = arg.slice("--eval=".length);
			} else if (arg.startsWith("--print=")) {
				snippet = arg.slice("--print=".length);
			}
		} else if (arg === "-c") {
			snippet = args[i + 1];
			i += 1;
		} else if (arg.startsWith("-c") && arg.length > 2) {
			snippet = arg.slice(2);
		}
		if (snippet && pattern.test(snippet)) {
			return `mutating inline ${cmd} script`;
		}
	}
	return undefined;
}

function checkSegmentMutation(rawTokens: string[], depth = 0): string | undefined {
	if (depth > 3) return undefined;
	const tokens = stripLeadingEnvAssignments(rawTokens);
	if (tokens.length === 0) return undefined;
	const cmd = basenameLower(tokens[0]!).replace(/(?:\.exe|\.cmd|\.bat)$/i, "");
	const args = tokens.slice(1);
	const lowerArgs = args.map(arg => arg.toLowerCase());

	if (POSIX_MUTATORS.has(cmd) || WINDOWS_MUTATORS.has(cmd)) {
		return `mutating command "${cmd}"`;
	}
	if (POWERSHELL_MUTATORS.has(cmd)) {
		return `mutating PowerShell cmdlet "${tokens[0]}"`;
	}
	if (cmd === "sed" || cmd === "perl") {
		for (let i = 0; i < args.length; i++) {
			const arg = args[i]!;
			if (arg === "--") break;
			if (arg === "-e" || arg === "-f" || arg === "--expression" || arg === "--file") {
				i += 1;
				continue;
			}
			if (/^-[A-Za-z]*i/.test(arg) || arg === "--in-place" || arg.startsWith("--in-place=")) {
				return `in-place ${cmd} edit`;
			}
		}
	}
	if (cmd === "biome" && lowerArgs.includes("--write")) {
		return "biome --write mutates files";
	}
	if (cmd === "prettier" && (lowerArgs.includes("--write") || lowerArgs.includes("-w"))) {
		return "prettier --write mutates files";
	}
	if (cmd === "eslint" && lowerArgs.includes("--fix")) {
		return "eslint --fix mutates files";
	}
	if (cmd === "git") {
		return checkGitMutation(args);
	}
	const inlineReason = checkInlineScriptMutation(cmd, args);
	if (inlineReason) {
		return inlineReason;
	}
	const isRunner = cmd === "bunx" || cmd === "npx" || (cmd === "bun" && lowerArgs[0] === "x");
	if (isRunner) {
		const runnerArgs = cmd === "bun" ? args.slice(1) : args;
		let innerStart = 0;
		while (innerStart < runnerArgs.length) {
			const token = runnerArgs[innerStart]!;
			if (token === "--") {
				innerStart += 1;
				break;
			}
			if (RUNNER_VALUE_FLAGS.has(token)) {
				innerStart += 2;
				continue;
			}
			if (token.startsWith("-")) {
				innerStart += 1;
				continue;
			}
			break;
		}
		if (innerStart < runnerArgs.length) {
			const nested = checkSegmentMutation(runnerArgs.slice(innerStart), depth + 1);
			if (nested) return nested;
		}
		if (lowerArgs.includes("--write") || lowerArgs.includes("--fix")) {
			return `mutating "${cmd === "bun" ? "bun x" : cmd}" invocation`;
		}
		return undefined;
	}
	const pkgMutators = PACKAGE_MANAGER_MUTATING_SUBCOMMANDS[cmd];
	if (pkgMutators && lowerArgs[0] && pkgMutators.has(lowerArgs[0])) {
		return `package mutation "${cmd} ${lowerArgs[0]}"`;
	}
	return undefined;
}

/**
 * Conservatively detect shell commands that mutate files, git state, or
 * installed packages while permitting read-only observation and verification.
 */
export function isBashCommandMutating(command: string): { mutating: boolean; reason?: string } {
	const trimmed = command.trim();
	if (!trimmed) return { mutating: false };

	const redirectReason = findMutatingRedirection(trimmed);
	if (redirectReason) {
		return { mutating: true, reason: redirectReason };
	}

	const segments = tokenizeShellSegments(trimmed);
	for (const segment of segments) {
		const reason = checkSegmentMutation(segment);
		if (reason) return { mutating: true, reason };
	}
	return { mutating: false };
}

function writeTargetPath(args: unknown): string | undefined {
	if (!args || typeof args !== "object") return undefined;
	const record = args as Record<string, unknown>;
	if (typeof record.path === "string") return record.path;
	if (typeof record.file_path === "string") return record.file_path;
	return undefined;
}

function refused(detail: string): { allowed: false; reason: string } {
	return {
		allowed: false,
		reason: `Orchestrator read-only phase: ${detail}. Call orchestrator_handoff with a finalized plan to switch to the Executor before making changes.`,
	};
}

/**
 * Enforce read-only constraints during Orchestrator's Planner and Final Review
 * phases across built-in, shell, `xd://`, MCP, and extension tools.
 */
export function checkOrchestratorReadOnlyToolCall(
	tool: Pick<AgentTool, "name" | "approval" | "formatApprovalDetails">,
	args: unknown,
): { allowed: true } | { allowed: false; reason: string } {
	if (tool.name === "orchestrator_handoff") return { allowed: true };
	if (tool.name === "orchestrator_replan") {
		return {
			allowed: false,
			reason:
				"Already in a read-only Planner phase. Finish directly or call orchestrator_handoff to dispatch the Executor.",
		};
	}
	if (ALWAYS_REFUSED_TOOLS.has(tool.name)) {
		return refused(`tool "${tool.name}" is blocked while planning/reviewing`);
	}
	if (tool.name === "write") {
		const target = writeTargetPath(args);
		if (target && parseXdUrl(target) !== null) {
			try {
				if (resolveToolTier(tool, args) === "read") return { allowed: true };
			} catch {
				// Fall through to refusal on approval evaluation error.
			}
		}
		return refused('tool "write" is blocked while planning/reviewing');
	}
	// Subagents spawned during read-only planning are confined by
	// `structured-subagent.ts` (`createPlanModeAgent`).
	if (tool.name === "task" || tool.name === "run_subagent") {
		return { allowed: true };
	}
	if (tool.name === "bash") {
		const rawCommand = args && typeof args === "object" ? (args as Record<string, unknown>).command : undefined;
		const command = typeof rawCommand === "string" ? rawCommand : "";
		const check = isBashCommandMutating(command);
		if (check.mutating) {
			return refused(`bash command blocked (${check.reason ?? "mutating command"})`);
		}
		return { allowed: true };
	}
	try {
		if (resolveToolTier(tool, args) === "read") return { allowed: true };
	} catch {
		return refused(`tool "${tool.name}" could not be verified as read-only`);
	}
	return refused(`tool "${tool.name}" requires write/exec access`);
}

/** Extract `details.xdev` metadata from a completed tool result, when present. */
export function extractXdevResultMeta(result: ToolResultMessage): { mode?: unknown; tier?: unknown } | undefined {
	const details = result.details;
	if (!details || typeof details !== "object" || !("xdev" in details)) return undefined;
	const xdev = (details as { xdev?: unknown }).xdev;
	if (!xdev || typeof xdev !== "object") return undefined;
	return xdev as { mode?: unknown; tier?: unknown };
}

/**
 * Whether a completed Executor tool result represents pure read-only activity
 * (used to skip unnecessary Final Review round-trips when nothing mutated).
 */
export function isReadOnlyToolResult(result: ToolResultMessage): boolean {
	if (READ_ONLY_RESULT_TOOLS.has(result.toolName)) return true;
	if (result.toolName === "write") {
		const xdev = extractXdevResultMeta(result);
		if (xdev) return xdev.mode === "help" || xdev.tier === "read";
	}
	return false;
}
