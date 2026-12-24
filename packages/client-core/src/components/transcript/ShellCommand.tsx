import { type ReactNode, useMemo } from "react";
import { openFileInPanel } from "../../lib/open-file-panel.js";
import { resolveCommandFilePath, type ShellTokenKind, tokenizeShellCommand } from "../../lib/shell-command-tokens.js";

const TOKEN_CLASS: Readonly<Partial<Record<ShellTokenKind, string>>> = {
	command: "sh-tok-cmd",
	flag: "sh-tok-flag",
	operator: "sh-tok-op",
	string: "sh-tok-str",
	env: "sh-tok-env",
	variable: "sh-tok-var",
	comment: "sh-tok-comment",
};

export interface ShellCommandProps {
	command: string;
	cwd?: string;
	onOpenFile?: (path: string, line?: number) => void;
}

/**
 * Renders a shell command with lightweight syntax highlighting and clickable
 * file-path tokens that open in the host preview panel (or `onOpenFile`).
 */
export function ShellCommand({ command, cwd, onOpenFile }: ShellCommandProps): ReactNode {
	const tokens = useMemo(() => tokenizeShellCommand(command), [command]);

	return (
		<>
			{tokens.map((tok, index) => {
				if (tok.kind === "plain") {
					return tok.text;
				}
				if (tok.kind === "path") {
					const rawPath = tok.fileTarget?.path ?? tok.text;
					const resolved = resolveCommandFilePath(rawPath, cwd);
					const line = tok.fileTarget?.line ?? undefined;
					return (
						<button
							key={index}
							type="button"
							className="sh-tok-path"
							data-open-path={resolved}
							data-open-line={line !== undefined ? String(line) : undefined}
							title={resolved}
							onClick={event => {
								event.stopPropagation();
								if (onOpenFile) onOpenFile(resolved, line);
								else void openFileInPanel(resolved, line !== undefined ? { line } : undefined);
							}}
						>
							{tok.text}
						</button>
					);
				}
				return (
					<span key={index} className={TOKEN_CLASS[tok.kind]}>
						{tok.text}
					</span>
				);
			})}
		</>
	);
}
