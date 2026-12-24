/**
 * Pure single-pass shell command lexer for syntax highlighting and clickable
 * file-path tokens inside transcript bash cards and `bash` tool views.
 *
 * Guarantees verbatim round-trip preservation:
 * `tokenizeShellCommand(cmd).map(t => t.text).join("") === cmd`.
 */
import { type FileTarget, isInlineCodeFilePath } from "../components/transcript/path-refs.js";

export type ShellTokenKind =
	| "plain"
	| "command"
	| "flag"
	| "operator"
	| "string"
	| "env"
	| "variable"
	| "comment"
	| "path";

export interface ShellToken {
	kind: ShellTokenKind;
	text: string;
	fileTarget?: FileTarget;
}

const COMMAND_WRAPPERS = new Set(["rtk", "sudo", "env", "npx", "bunx", "time", "command", "nohup", "exec"]);
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_VAR_RE = /^\$(?:\{[^}]+\}|[A-Za-z_][A-Za-z0-9_]*|[0-9?*#@$!-])$/;
const WINDOWS_ABS_RE = /^[A-Za-z]:[\\/]/;
const MULTI_OPS = ["2>&1", "&&", "||", ";;", ">>", "<<", ">&"] as const;
const SINGLE_OP_CHARS = new Set(["|", ";", "&", ">", "<", "(", ")"]);
const RESET_CMD_OPS = new Set(["&&", "||", ";", ";;", "|", "("]);

function isWordBoundaryChar(ch: string): boolean {
	return (
		ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "'" || ch === '"' || SINGLE_OP_CHARS.has(ch)
	);
}

export function resolveCommandFilePath(rawPath: string, cwd?: string): string {
	if (!cwd) return rawPath;
	if (
		rawPath.startsWith("/") ||
		rawPath.startsWith("~") ||
		rawPath.startsWith("\\\\") ||
		WINDOWS_ABS_RE.test(rawPath)
	) {
		return rawPath;
	}
	const useBackslash = cwd.includes("\\") && !cwd.includes("/");
	const sep = useBackslash ? "\\" : "/";
	const base = cwd.replace(/[\\/]+$/, "");
	const rel = rawPath.replace(/^\.[\\/]/, "");
	return `${base}${sep}${useBackslash ? rel.replaceAll("/", "\\") : rel}`;
}

export function tokenizeShellCommand(command: string): ShellToken[] {
	const tokens: ShellToken[] = [];
	const len = command.length;
	let i = 0;
	let expectCommand = true;

	while (i < len) {
		const ch = command[i]!;

		if (ch === "\n") {
			tokens.push({ kind: "operator", text: "\n" });
			i += 1;
			expectCommand = true;
			continue;
		}

		if (ch === " " || ch === "\t" || ch === "\r") {
			const start = i;
			while (i < len && (command[i] === " " || command[i] === "\t" || command[i] === "\r")) i += 1;
			tokens.push({ kind: "plain", text: command.slice(start, i) });
			continue;
		}

		if (ch === "#") {
			const start = i;
			while (i < len && command[i] !== "\n") i += 1;
			tokens.push({ kind: "comment", text: command.slice(start, i) });
			continue;
		}

		let matchedMultiOp: string | null = null;
		for (const op of MULTI_OPS) {
			if (command.startsWith(op, i)) {
				matchedMultiOp = op;
				break;
			}
		}
		if (matchedMultiOp) {
			tokens.push({ kind: "operator", text: matchedMultiOp });
			i += matchedMultiOp.length;
			if (RESET_CMD_OPS.has(matchedMultiOp)) expectCommand = true;
			continue;
		}

		if (SINGLE_OP_CHARS.has(ch)) {
			tokens.push({ kind: "operator", text: ch });
			i += 1;
			if (RESET_CMD_OPS.has(ch)) expectCommand = true;
			continue;
		}

		if (ch === "'" || ch === '"') {
			const quote = ch;
			const start = i;
			i += 1;
			while (i < len) {
				const cur = command[i]!;
				if (quote === '"' && cur === "\\" && i + 1 < len) {
					i += 2;
					continue;
				}
				if (cur === quote) {
					i += 1;
					break;
				}
				i += 1;
			}
			const full = command.slice(start, i);
			const closed = full.length >= 2 && full.endsWith(quote);
			if (closed) {
				const inner = full.slice(1, -1);
				const fileTarget =
					inner.length > 0 && !inner.includes("\n") && !expectCommand ? isInlineCodeFilePath(inner) : null;
				if (fileTarget) {
					tokens.push({ kind: "string", text: quote });
					tokens.push({ kind: "path", text: inner, fileTarget });
					tokens.push({ kind: "string", text: quote });
					continue;
				}
			}
			tokens.push({ kind: "string", text: full });
			if (expectCommand) expectCommand = false;
			continue;
		}

		const start = i;
		while (i < len && !isWordBoundaryChar(command[i]!)) {
			if (command[i] === "\\" && i + 1 < len && command[i + 1] !== "\n") {
				i += 2;
				continue;
			}
			i += 1;
		}
		const word = command.slice(start, i);
		if (!word) {
			tokens.push({ kind: "plain", text: command[i]! });
			i += 1;
			continue;
		}

		if (expectCommand) {
			if (ENV_ASSIGN_RE.test(word)) {
				tokens.push({ kind: "env", text: word });
				continue;
			}
			tokens.push({ kind: "command", text: word });
			expectCommand = COMMAND_WRAPPERS.has(word);
			continue;
		}

		if (SHELL_VAR_RE.test(word)) {
			tokens.push({ kind: "variable", text: word });
			continue;
		}

		if (word.startsWith("-") && word.length > 1) {
			const eq = word.indexOf("=");
			if (eq > 1) {
				const value = word.slice(eq + 1);
				const fileTarget = value ? isInlineCodeFilePath(value) : null;
				if (fileTarget) {
					tokens.push({ kind: "flag", text: word.slice(0, eq + 1) });
					tokens.push({ kind: "path", text: value, fileTarget });
					continue;
				}
			}
			tokens.push({ kind: "flag", text: word });
			continue;
		}

		const fileTarget = isInlineCodeFilePath(word);
		if (fileTarget) {
			tokens.push({ kind: "path", text: word, fileTarget });
			continue;
		}

		tokens.push({ kind: "plain", text: word });
	}

	return tokens;
}
