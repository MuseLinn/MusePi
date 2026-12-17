/**
 * Shared workspace picker for bot identities.
 *
 * A bot keeps a primary `workspace` (the session cwd and the existing memory /
 * knowledge root) plus optional `extraWorkspaces` folders. This component is
 * the one UI for both the settings dialog and the manage pane: chips for the
 * chosen folders with remove / make-primary actions and one native
 * multi-folder picker. Empty primary means the daemon's own per-bot folder.
 */

import { Folder, Plus, X } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { t } from "../../i18n/index.js";
import { pickDirectories } from "../../lib/electron";
import "./WorkspacePicker.css";

export interface WorkspaceSelection {
	workspace?: string;
	extraWorkspaces?: string[];
}

export interface WorkspacePickerProps {
	primary?: string;
	extra?: readonly string[];
	readOnly?: boolean;
	disabled?: boolean;
	onChange(next: WorkspaceSelection): void;
}

/** Normalize a selection: trimmed, deduped, no empty values; primary wins. */
export function normalizeWorkspaceSelection(
	primary: string,
	extra: readonly string[],
): {
	workspace?: string;
	extraWorkspaces?: string[];
} {
	const head = primary.trim();
	const rest: string[] = [];
	for (const raw of extra) {
		const path = raw.trim();
		if (!path || path === head || rest.includes(path)) continue;
		rest.push(path);
	}
	return {
		...(head ? { workspace: head } : {}),
		...(rest.length > 0 ? { extraWorkspaces: rest } : {}),
	};
}

/** Add picked folders: the first fills an empty primary, the rest become extras. */
export function addWorkspacePicks(
	primary: string,
	extra: readonly string[],
	picks: readonly string[],
): { workspace?: string; extraWorkspaces?: string[] } {
	const current = normalizeWorkspaceSelection(primary, extra);
	let head = current.workspace ?? "";
	const rest = [...(current.extraWorkspaces ?? [])];
	for (const raw of picks) {
		const path = raw.trim();
		if (!path) continue;
		if (!head) {
			head = path;
			continue;
		}
		if (path === head || rest.includes(path)) continue;
		rest.push(path);
	}
	return normalizeWorkspaceSelection(head, rest);
}

export function WorkspacePicker({
	primary = "",
	extra = [],
	readOnly = false,
	disabled = false,
	onChange,
}: WorkspacePickerProps): ReactNode {
	const [picking, setPicking] = useState(false);
	const current = normalizeWorkspaceSelection(primary, extra);
	const head = current.workspace ?? "";
	const rest = current.extraWorkspaces ?? [];
	const locked = readOnly || disabled || picking;

	const commit = useCallback(
		(nextPrimary: string, nextExtra: readonly string[]) => {
			onChange(normalizeWorkspaceSelection(nextPrimary, nextExtra));
		},
		[onChange],
	);

	const pick = useCallback(async (): Promise<void> => {
		if (locked) return;
		setPicking(true);
		try {
			const picked = await pickDirectories();
			if (picked.length === 0) return;
			const next = addWorkspacePicks(head, rest, picked);
			if ((next.workspace ?? "") === head && JSON.stringify(next.extraWorkspaces ?? []) === JSON.stringify(rest)) {
				return;
			}
			onChange(next);
		} finally {
			setPicking(false);
		}
	}, [head, locked, onChange, rest]);

	const removePrimary = (): void => {
		if (locked) return;
		// Promoting the first extra keeps a sensible primary when one exists;
		// otherwise the bot falls back to its own folder.
		if (rest.length > 0) commit(rest[0]!, rest.slice(1));
		else commit("", []);
	};

	const removeExtra = (path: string): void => {
		if (locked) return;
		commit(
			head,
			rest.filter(item => item !== path),
		);
	};

	return (
		<div className="gui-workspace-picker" data-workspace-picker="">
			{head === "" && rest.length === 0 ? (
				<div className="gui-workspace-empty" data-workspace-empty="">
					{t("agents.botsWorkspaceEmpty")}
				</div>
			) : null}
			{head !== "" ? (
				<div className="gui-workspace-row" data-workspace-row="" data-workspace-primary="">
					<Folder size={15} aria-hidden className="gui-workspace-icon" />
					<span className="gui-workspace-path" title={head}>
						{head}
					</span>
					<span className="gui-workspace-badge">{t("agents.botsWorkspacePrimary")}</span>
					{!readOnly ? (
						<button
							type="button"
							className="gui-workspace-action"
							data-workspace-remove=""
							disabled={locked}
							aria-label={t("agents.botsWorkspaceRemove")}
							title={t("agents.botsWorkspaceRemove")}
							onClick={removePrimary}
						>
							<X size={14} aria-hidden />
						</button>
					) : null}
				</div>
			) : null}
			{rest.map(path => (
				<div className="gui-workspace-row" data-workspace-row="" data-workspace-extra={path} key={path}>
					<Folder size={15} aria-hidden className="gui-workspace-icon" />
					<span className="gui-workspace-path" title={path}>
						{path}
					</span>
					<span className="gui-workspace-badge gui-workspace-badge--extra">{t("agents.botsWorkspaceExtra")}</span>
					{!readOnly ? (
						<>
							<button
								type="button"
								className="gui-workspace-action gui-workspace-action--text"
								data-workspace-make-primary=""
								disabled={locked}
								onClick={() => commit(path, [head, ...rest.filter(item => item !== path)])}
							>
								{t("agents.botsWorkspaceMakePrimary")}
							</button>
							<button
								type="button"
								className="gui-workspace-action"
								data-workspace-remove=""
								disabled={locked}
								aria-label={t("agents.botsWorkspaceRemove")}
								title={t("agents.botsWorkspaceRemove")}
								onClick={() => removeExtra(path)}
							>
								<X size={14} aria-hidden />
							</button>
						</>
					) : null}
				</div>
			))}
			{!readOnly ? (
				<button
					type="button"
					className="gui-workspace-add"
					data-workspace-add=""
					disabled={locked}
					onClick={() => void pick()}
				>
					<Plus size={14} aria-hidden />
					{t("agents.botsWorkspaceAdd")}
				</button>
			) : null}
			<span className="gui-workspace-hint">{t("agents.botsWorkspacePickerHint")}</span>
		</div>
	);
}
