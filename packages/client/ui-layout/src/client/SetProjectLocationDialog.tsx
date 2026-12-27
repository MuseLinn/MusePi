import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { hostIconName } from "@musepi/client-core/src/lib/connection/multi-host-sidebar";
import type { ConnectionTargetKind } from "@musepi/client-core/src/lib/connection/targets";
import { resolveWorkspacePathForTarget } from "@musepi/client-core/src/lib/connection/wsl-paths";
import { isElectron, pickDirectory } from "@musepi/client-core/src/lib/electron";
import { createProject, type WorkspaceMutationResult } from "@musepi/client-core/src/lib/workspace-projects";
import { DialogFrame, Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RemotePathPicker } from "./RemotePathPicker";

export interface LocationGuideHost {
	id: string;
	label: string;
	kind: ConnectionTargetKind;
	/** WSL distro name when `kind === "wsl"`, used for Windows→WSL path preview. */
	distro?: string;
}

export interface SetProjectLocationDialogProps {
	open: boolean;
	/** Project display name being located on `host`. */
	projectName: string;
	/** Optional initial path suggestion (e.g. saved binding or mapped path). */
	defaultPath?: string;
	/** Target host where the project directory lives. */
	host: LocationGuideHost | null;
	/**
	 * Lazily obtain an open `RpcClient` for `host` (reusing the active daemon
	 * or connecting via `NodeConnectionPool` without hiding other hosts).
	 */
	resolveHostRpc(): Promise<RpcClient | null>;
	onClose(): void;
	onSaved(result: { hostId: string; path: string; workspace: WorkspaceMutationResult["workspace"] }): void;
}

type GuideView = "choose" | "existing" | "create-folder";

function isValidAutoFolderName(raw: string): boolean {
	const name = raw.trim();
	return name.length > 0 && name.length <= 100 && !/[\\/]/.test(name) && name !== "." && !name.includes("..");
}

/**
 * Guided per-host project-location dialog (Orca `SetProjectLocationDialog`
 * parity). Lets the user bind a project to a specific WSL/SSH/Docker/local
 * host by choosing an existing folder (with a host-scoped directory browser)
 * or creating `<home>/Projects/<name>` on that host — without switching away
 * from or hiding the active host's sessions.
 */
export function SetProjectLocationDialog({
	open,
	projectName,
	defaultPath = "",
	host,
	resolveHostRpc,
	onClose,
	onSaved,
}: SetProjectLocationDialogProps): ReactNode {
	const [view, setView] = useState<GuideView>("choose");
	const [folderPath, setFolderPath] = useState(defaultPath);
	const [newFolderName, setNewFolderName] = useState(projectName);
	const [pickerOpen, setPickerOpen] = useState(false);
	const [pickerRpc, setPickerRpc] = useState<RpcClient | null>(null);
	const [connecting, setConnecting] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const resetKey = `${open ? "1" : "0"}:${host?.id ?? ""}:${projectName}:${defaultPath}`;
	useEffect(() => {
		if (!open) return;
		setView("choose");
		setFolderPath(defaultPath);
		setNewFolderName(projectName);
		setPickerOpen(false);
		setPickerRpc(null);
		setConnecting(false);
		setSubmitting(false);
		setError(null);
	}, [resetKey]);

	const wslPreview = useMemo(() => {
		if (host?.kind !== "wsl" || !folderPath.trim()) return null;
		return resolveWorkspacePathForTarget(folderPath, { kind: "wsl", distro: host.distro });
	}, [host, folderPath]);

	const pathPlaceholder = host?.kind === "local" ? "D:\\Projects\\my-app" : "/home/user/projects/my-app";

	const openHostBrowser = useCallback(async (): Promise<void> => {
		if (!host || connecting || submitting) return;
		setError(null);
		if (host.kind === "local" && isElectron()) {
			const picked = (await pickDirectory())?.trim();
			if (picked && mountedRef.current) setFolderPath(picked);
			return;
		}
		setConnecting(true);
		try {
			const client = await resolveHostRpc();
			if (!mountedRef.current) return;
			if (!client) {
				setError(t("locationGuide.connectFailed", { host: host.label }));
				return;
			}
			setPickerRpc(client);
			setPickerOpen(true);
		} catch (failure) {
			if (!mountedRef.current) return;
			setError(
				t("locationGuide.connectFailedDetail", {
					host: host.label,
					error: failure instanceof Error ? failure.message : String(failure),
				}),
			);
		} finally {
			if (mountedRef.current) setConnecting(false);
		}
	}, [host, connecting, submitting, resolveHostRpc]);

	const submitExisting = useCallback(async (): Promise<void> => {
		if (!host || submitting || connecting) return;
		const trimmed = folderPath.trim();
		if (!trimmed) {
			setError(t("locationGuide.pathRequired"));
			return;
		}
		const resolved = resolveWorkspacePathForTarget(trimmed, { kind: host.kind, distro: host.distro });
		if (!resolved.ok) {
			setError(
				t("settings.wslCrossDistroPath", {
					source: resolved.sourceDistro,
					target: resolved.targetDistro,
				}),
			);
			return;
		}
		setError(null);
		setSubmitting(true);
		try {
			const client = await resolveHostRpc();
			if (!mountedRef.current) return;
			if (!client) {
				setError(t("locationGuide.connectFailed", { host: host.label }));
				return;
			}
			const result = await createProject(client, resolved.path, projectName.trim() || undefined);
			if (!mountedRef.current) return;
			onSaved({ hostId: host.id, path: result.workspace.root, workspace: result.workspace });
			onClose();
		} catch (failure) {
			if (!mountedRef.current) return;
			setError(
				t("locationGuide.saveFailed", {
					error: failure instanceof Error ? failure.message : String(failure),
				}),
			);
		} finally {
			if (mountedRef.current) setSubmitting(false);
		}
	}, [host, submitting, connecting, folderPath, resolveHostRpc, projectName, onSaved, onClose]);

	const submitCreateFolder = useCallback(async (): Promise<void> => {
		if (!host || submitting || connecting) return;
		const safeName = newFolderName.trim();
		if (!isValidAutoFolderName(safeName)) {
			setError(t("projectDialog.autoCreateInvalidName"));
			return;
		}
		setError(null);
		setSubmitting(true);
		try {
			const client = await resolveHostRpc();
			if (!mountedRef.current) return;
			if (!client) {
				setError(t("locationGuide.connectFailed", { host: host.label }));
				return;
			}
			const result = await createProject(client, "", safeName);
			if (!mountedRef.current) return;
			onSaved({ hostId: host.id, path: result.workspace.root, workspace: result.workspace });
			onClose();
		} catch (failure) {
			if (!mountedRef.current) return;
			setError(
				t("locationGuide.saveFailed", {
					error: failure instanceof Error ? failure.message : String(failure),
				}),
			);
		} finally {
			if (mountedRef.current) setSubmitting(false);
		}
	}, [host, submitting, connecting, newFolderName, resolveHostRpc, onSaved, onClose]);

	const busy = connecting || submitting;

	return (
		<>
			<DialogFrame
				open={open && host !== null}
				onClose={() => {
					if (!busy) onClose();
				}}
				label={t("locationGuide.title")}
				className="gui-location-guide"
			>
				{host ? (
					<div className="gui-location-guide-body">
						<div className="gui-dialog-head">
							<div className="min-w-0 flex-1">
								<h2 className="m-0 text-[15px] font-semibold text-[var(--color-text)]">
									{t("locationGuide.title")}
								</h2>
								<p className="gui-location-guide-desc">
									<Icon name={hostIconName(host.kind)} className="h-3.5 w-3.5 flex-none" />
									<span className="truncate">
										{t("locationGuide.description", {
											project: projectName || t("locationGuide.unnamedProject"),
											host: host.label,
										})}
									</span>
								</p>
							</div>
							<button
								type="button"
								className="gui-tool-btn"
								disabled={busy}
								onClick={onClose}
								aria-label={t("settings.close")}
							>
								<Icon name="close" className="h-4 w-4" />
							</button>
						</div>

						{view === "choose" && (
							<div className="gui-location-guide-choices">
								<button
									type="button"
									className="gui-location-choice-card"
									data-location-choice="existing"
									disabled={busy}
									onClick={() => {
										setError(null);
										setView("existing");
										if (host.kind === "local" && !folderPath && isElectron()) {
											void openHostBrowser();
										}
									}}
								>
									<span className="gui-location-choice-icon">
										<Icon name="folder-open" className="h-4 w-4" />
									</span>
									<span className="min-w-0 flex-1 text-left">
										<span className="block text-[13px] font-semibold text-[var(--color-text)]">
											{t("locationGuide.existingTitle")}
										</span>
										<span className="block text-[12px] text-[var(--color-text-muted)]">
											{t("locationGuide.existingDesc", { host: host.label })}
										</span>
									</span>
									<Icon name="arrow-right-s" className="h-4 w-4 flex-none opacity-60" />
								</button>
								<button
									type="button"
									className="gui-location-choice-card"
									data-location-choice="create-folder"
									disabled={busy}
									onClick={() => {
										setError(null);
										setView("create-folder");
									}}
								>
									<span className="gui-location-choice-icon">
										<Icon name="folder-add" className="h-4 w-4" />
									</span>
									<span className="min-w-0 flex-1 text-left">
										<span className="block text-[13px] font-semibold text-[var(--color-text)]">
											{t("locationGuide.createTitle")}
										</span>
										<span className="block text-[12px] text-[var(--color-text-muted)]">
											{t("locationGuide.createDesc", { host: host.label })}
										</span>
									</span>
									<Icon name="arrow-right-s" className="h-4 w-4 flex-none opacity-60" />
								</button>
							</div>
						)}

						{view === "existing" && (
							<div className="gui-location-guide-form">
								<button
									type="button"
									className="gui-location-back"
									disabled={busy}
									onClick={() => {
										setError(null);
										setView("choose");
									}}
								>
									<Icon name="arrow-left" className="h-3.5 w-3.5" />
									{t("locationGuide.existingTitle")}
								</button>
								<div className="gui-location-path-row">
									<input
										className="gui-input min-w-0 flex-1 font-mono"
										value={folderPath}
										placeholder={pathPlaceholder}
										spellCheck={false}
										disabled={busy}
										autoFocus
										data-location-path-input=""
										aria-label={t("locationGuide.folderPathLabel")}
										onChange={event => {
											setFolderPath(event.target.value);
											setError(null);
										}}
										onKeyDown={event => {
											if (event.key === "Enter" && !busy) void submitExisting();
										}}
									/>
									<button
										type="button"
										className="gui-btn flex-none"
										disabled={busy}
										data-location-browse=""
										onClick={() => void openHostBrowser()}
										aria-label={t("locationGuide.browseHost")}
										title={t("locationGuide.browseHost")}
									>
										{connecting ? (
											<Icon name="refresh" className="h-3.5 w-3.5 oc-icon-spin" />
										) : (
											<Icon name="folder" className="h-3.5 w-3.5" />
										)}
									</button>
								</div>
								{wslPreview?.ok && wslPreview.translated && (
									<p className="gui-project-dialog-hint" data-location-wsl-preview="">
										{t("locationGuide.wslMappedHint", { path: wslPreview.path })}
									</p>
								)}
								{wslPreview && !wslPreview.ok && (
									<p className="gui-project-dialog-error" role="alert">
										{t("settings.wslCrossDistroPath", {
											source: wslPreview.sourceDistro,
											target: wslPreview.targetDistro,
										})}
									</p>
								)}
							</div>
						)}

						{view === "create-folder" && (
							<div className="gui-location-guide-form">
								<button
									type="button"
									className="gui-location-back"
									disabled={busy}
									onClick={() => {
										setError(null);
										setView("choose");
									}}
								>
									<Icon name="arrow-left" className="h-3.5 w-3.5" />
									{t("locationGuide.createTitle")}
								</button>
								<div className="gui-new-project-field">
									<div className="gui-new-project-label">{t("settings.projectName")}</div>
									<input
										className="gui-input w-full"
										value={newFolderName}
										placeholder={t("settings.projectNamePlaceholder")}
										spellCheck={false}
										disabled={busy}
										autoFocus
										data-location-folder-name=""
										onChange={event => {
											setNewFolderName(event.target.value);
											setError(null);
										}}
										onKeyDown={event => {
											if (event.key === "Enter" && !busy) void submitCreateFolder();
										}}
									/>
								</div>
								<p className="gui-project-dialog-hint">
									{t("projectDialog.autoCreateHint", {
										path: `~/Projects/${newFolderName.trim() || "my-app"}`,
									})}
								</p>
							</div>
						)}

						<div className="gui-project-dialog-errors" aria-live="polite">
							{connecting && !error ? (
								<p className="gui-project-dialog-hint">
									{t("locationGuide.connectingHost", { host: host.label })}
								</p>
							) : error ? (
								<p className="gui-project-dialog-error" role="alert" data-location-error="">
									{error}
								</p>
							) : null}
						</div>

						{view !== "choose" && (
							<div className="gui-project-dialog-footer">
								<button type="button" className="gui-btn" disabled={busy} onClick={onClose}>
									{t("settings.cancel")}
								</button>
								<button
									type="button"
									className="gui-btn gui-btn-primary"
									disabled={busy}
									data-location-submit=""
									onClick={() => void (view === "existing" ? submitExisting() : submitCreateFolder())}
								>
									{submitting && <Icon name="refresh" className="h-3.5 w-3.5 oc-icon-spin" />}
									{submitting ? t("settings.saving") : t("locationGuide.saveAction")}
								</button>
							</div>
						)}
					</div>
				) : null}
			</DialogFrame>
			<RemotePathPicker
				open={pickerOpen}
				rpc={pickerRpc}
				hostLabel={host?.label}
				onClose={() => setPickerOpen(false)}
				onPick={picked => {
					setFolderPath(picked);
					setError(null);
				}}
			/>
		</>
	);
}
