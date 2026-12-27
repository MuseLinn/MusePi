/**
 * SyncSettingsPane — Desktop Cross-Device Encrypted Sync tab (`sync.*` RPCs).
 *
 * Uses the exact same daemon `SyncEngine` contract (`@musepi/client-core`
 * `sync-client`) as Mobile/Android and HarmonyOS: separate AES-256-GCM + scrypt
 * passphrase, GitHub private repo (Contents API + blob SHA lock) or WebDAV
 * (`If-Match` ETag), Google Drive `appDataFolder` reserved seam, `KeepOwn` &
 * `localOnlyProviders`, dry-run Preview (`expectedToken`), and sealed Undo.
 */
import type { RpcClient } from "@musepi/client-core";
import {
	parseLocalOnlyProviders,
	redactSyncError,
	Segmented,
	type SyncApplyResponse,
	type SyncBackendKind,
	type SyncPartKey,
	type SyncPlanResponse,
	type SyncRemoteProbeResponse,
	type SyncStatusResponse,
	type SyncUndoResponse,
	t,
} from "@musepi/client-core";
import { Button, HeightMorph, Icon } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-primitives/client";
import { Eye as EyeIconData, EyeOff as EyeOffIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";

type ActionState = "idle" | "loading" | "success" | "error";

const SYNC_PARTS: ReadonlyArray<{ key: SyncPartKey; labelKey: Parameters<typeof t>[0] }> = [
	{ key: "providers", labelKey: "shell.sync.partProviders" },
	{ key: "apiKeys", labelKey: "shell.sync.partApiKeys" },
	{ key: "oauth", labelKey: "shell.sync.partOAuth" },
	{ key: "settings", labelKey: "shell.sync.partSettings" },
];

export function SyncSettingsPane({ rpc, onSynced }: { rpc: RpcClient | null; onSynced?(): void }): ReactNode {
	const [status, setStatus] = useState<SyncStatusResponse | null>(null);
	const [backend, setBackend] = useState<SyncBackendKind>("github");
	const [target, setTarget] = useState("");
	const [branch, setBranch] = useState("");
	const [prefix, setPrefix] = useState("");
	const [username, setUsername] = useState("");
	const [tokenDraft, setTokenDraft] = useState("");
	const [showToken, setShowToken] = useState(false);
	const [passphraseDraft, setPassphraseDraft] = useState("");
	const [showPassphrase, setShowPassphrase] = useState(false);
	const [rememberPassphrase, setRememberPassphrase] = useState(true);

	const [includeProviders, setIncludeProviders] = useState(true);
	const [includeApiKeys, setIncludeApiKeys] = useState(true);
	const [includeOAuth, setIncludeOAuth] = useState(false);
	const [includeSettings, setIncludeSettings] = useState(true);
	const [providerSettingsHere, setProviderSettingsHere] = useState(false);
	const [followServer, setFollowServer] = useState(false);
	const [localOnlyText, setLocalOnlyText] = useState("");
	const [showAdvanced, setShowAdvanced] = useState(false);

	const [saveState, setSaveState] = useState<ActionState>("idle");
	const [testState, setTestState] = useState<ActionState>("idle");
	const [previewState, setPreviewState] = useState<ActionState>("idle");
	const [applyState, setApplyState] = useState<ActionState>("idle");
	const [undoState, setUndoState] = useState<ActionState>("idle");
	const [feedback, setFeedback] = useState("");
	const [errorMsg, setErrorMsg] = useState("");
	const [plan, setPlan] = useState<SyncPlanResponse | null>(null);
	const [needsForceUndo, setNeedsForceUndo] = useState(false);

	const hydrate = useCallback((next: SyncStatusResponse): void => {
		setStatus(next);
		setBackend(next.backend);
		setTarget(next.target);
		setBranch(next.branch ?? "");
		setPrefix(next.prefix ?? "");
		setUsername(next.username ?? "");
		setIncludeProviders(next.includeProviders);
		setIncludeApiKeys(next.includeApiKeys);
		setIncludeOAuth(next.includeOAuth);
		setIncludeSettings(next.includeSettings);
		setProviderSettingsHere(next.providerSettingsHere);
		setFollowServer(next.followServer);
		setLocalOnlyText(next.localOnlyProviders.join(", "));
	}, []);

	const loadStatus = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<SyncStatusResponse>("sync.status", {});
			if (res) hydrate(res);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
		}
	}, [rpc, hydrate]);

	useEffect(() => {
		void loadStatus();
	}, [loadStatus]);

	if (!rpc) return null;

	const handleSave = async (): Promise<void> => {
		setSaveState("loading");
		setErrorMsg("");
		setFeedback("");
		setPlan(null);
		try {
			const next = await rpc.request<SyncStatusResponse>("sync.configure", {
				backend,
				target: target.trim(),
				branch: branch.trim(),
				prefix: prefix.trim(),
				username: username.trim(),
				includeProviders,
				includeApiKeys,
				includeOAuth,
				includeSettings,
				providerSettingsHere,
				followServer,
				localOnlyProviders: parseLocalOnlyProviders(localOnlyText),
				rememberPassphrase,
				...(tokenDraft.trim() !== "" ? { token: tokenDraft.trim() } : {}),
				...(passphraseDraft.trim() !== "" ? { passphrase: passphraseDraft.trim() } : {}),
			});
			setTokenDraft("");
			setPassphraseDraft("");
			setShowToken(false);
			setShowPassphrase(false);
			if (next) hydrate(next);
			setFeedback(t("shell.sync.saved"));
			setSaveState("success");
			window.setTimeout(() => setSaveState("idle"), 2000);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
			setSaveState("error");
		}
	};

	const handleTest = async (): Promise<void> => {
		setTestState("loading");
		setErrorMsg("");
		setFeedback("");
		try {
			const res = await rpc.request<SyncRemoteProbeResponse>("sync.testRemote", {
				backend,
				target: target.trim(),
				branch: branch.trim() || undefined,
				prefix: prefix.trim() || undefined,
				username: username.trim() || undefined,
				token: tokenDraft.trim() || undefined,
			});
			if (res?.ok) {
				setFeedback(t("shell.sync.testOk"));
				setTestState("success");
			} else {
				const reason = redactSyncError(res?.message ?? res?.detail ?? "unreachable");
				setErrorMsg(t("shell.sync.testFail", { reason }));
				setTestState("error");
			}
			window.setTimeout(() => setTestState("idle"), 2400);
		} catch (err) {
			const reason = redactSyncError(err instanceof Error ? err.message : String(err));
			setErrorMsg(t("shell.sync.testFail", { reason }));
			setTestState("error");
		}
	};

	const handlePreview = async (): Promise<void> => {
		setPreviewState("loading");
		setErrorMsg("");
		setFeedback("");
		try {
			const res = await rpc.request<SyncPlanResponse>("sync.preview", {
				...(tokenDraft.trim() !== "" ? { token: tokenDraft.trim() } : {}),
				...(passphraseDraft.trim() !== "" ? { passphrase: passphraseDraft.trim() } : {}),
			});
			setPlan(res ?? null);
			setPreviewState("success");
			window.setTimeout(() => setPreviewState("idle"), 1800);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
			setPreviewState("error");
		}
	};

	const handleApply = async (): Promise<void> => {
		if (!plan) return;
		setApplyState("loading");
		setErrorMsg("");
		setFeedback("");
		try {
			await rpc.request<SyncApplyResponse>("sync.apply", {
				expectedToken: plan.token,
				...(tokenDraft.trim() !== "" ? { token: tokenDraft.trim() } : {}),
				...(passphraseDraft.trim() !== "" ? { passphrase: passphraseDraft.trim() } : {}),
			});
			setTokenDraft("");
			setPassphraseDraft("");
			setPlan(null);
			setNeedsForceUndo(false);
			setFeedback(t("shell.sync.applied"));
			setApplyState("success");
			await loadStatus();
			onSynced?.();
			window.setTimeout(() => setApplyState("idle"), 2200);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
			setApplyState("error");
		}
	};

	const handleUndo = async (force = false): Promise<void> => {
		setUndoState("loading");
		setErrorMsg("");
		setFeedback("");
		try {
			await rpc.request<SyncUndoResponse>("sync.undo", {
				force,
				...(passphraseDraft.trim() !== "" ? { passphrase: passphraseDraft.trim() } : {}),
			});
			setNeedsForceUndo(false);
			setPlan(null);
			setFeedback(t("shell.sync.undone"));
			setUndoState("success");
			await loadStatus();
			onSynced?.();
			window.setTimeout(() => setUndoState("idle"), 2200);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (!force && /changed since/i.test(msg)) {
				setNeedsForceUndo(true);
				setErrorMsg(t("shell.sync.undoConfirmWarn"));
			} else {
				setErrorMsg(redactSyncError(msg));
			}
			setUndoState("error");
		}
	};

	const handleDisconnect = async (): Promise<void> => {
		try {
			const next = await rpc.request<SyncStatusResponse>("sync.disconnect", {});
			setPlan(null);
			if (next) hydrate(next);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
		}
	};

	const handleClearSecrets = async (): Promise<void> => {
		try {
			const next = await rpc.request<SyncStatusResponse>("sync.clearSecrets", {});
			setTokenDraft("");
			setPassphraseDraft("");
			setFeedback(t("shell.sync.secretsCleared"));
			if (next) hydrate(next);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
		}
	};

	const actionLabel = (action: string): string => {
		if (action === "in") return t("shell.sync.actionIn");
		if (action === "up") return t("shell.sync.actionUp");
		if (action === "same") return t("shell.sync.actionSame");
		return t("shell.sync.actionOff");
	};

	return (
		<div className="gui-settings-section" data-desktop-sync-pane="true">
			<div className="flex items-start justify-between gap-3">
				<div>
					<div className="gui-settings-section-title">{t("shell.sync.sectionTitle")}</div>
					<div className="gui-settings-section-desc">{t("shell.sync.sectionDesc")}</div>
				</div>
				<span className="gui-provider-tag shrink-0">
					{status?.configured ? t("shell.sync.statusConfigured") : t("shell.sync.statusUnconfigured")}
				</span>
			</div>

			{(status?.lastSyncedAt || status?.secretBackend) && (
				<div className="mt-2 flex flex-wrap gap-3 text-[12px] text-[var(--color-text-faint)]">
					{status?.secretBackend && (
						<span>{t("shell.sync.secretBackendLabel", { backend: status.secretBackend })}</span>
					)}
					{status?.lastSyncedAt && (
						<span>{t("shell.sync.lastSynced", { time: new Date(status.lastSyncedAt).toLocaleString() })}</span>
					)}
				</div>
			)}

			<div className="mt-4 flex flex-col gap-3">
				<div className="gui-settings-row">
					<div className="gui-settings-row-label">{t("shell.sync.backendLabel")}</div>
					<Segmented
						ariaLabel={t("shell.sync.backendLabel")}
						value={backend}
						options={[
							{ value: "github", label: t("shell.sync.backendGithub") },
							{ value: "webdav", label: t("shell.sync.backendWebdav") },
							{ value: "gdrive", label: t("shell.sync.backendGdrive") },
						]}
						onChange={next => {
							setBackend(next as SyncBackendKind);
							setPlan(null);
							setErrorMsg("");
						}}
					/>
				</div>

				<HeightMorph morphKey={backend}>
					{backend === "gdrive" ? (
						<div
							className="rounded-[var(--radius-xl)] border border-dashed border-[var(--color-border)] p-3 text-[13px] text-[var(--color-text-muted)]"
							data-desktop-sync-gdrive-reserved="true"
						>
							{t("shell.sync.gdriveReserved")}
						</div>
					) : (
						<div className="flex flex-col gap-3">
							<label className="flex flex-col gap-1">
								<span className="text-[12px] font-medium text-[var(--color-text-muted)]">
									{backend === "github"
										? t("shell.sync.targetGithubLabel")
										: t("shell.sync.targetWebdavLabel")}
								</span>
								<input
									className="gui-input"
									data-desktop-sync-target="true"
									value={target}
									onChange={e => setTarget(e.target.value)}
									placeholder={
										backend === "github"
											? t("shell.sync.targetGithubPlaceholder")
											: t("shell.sync.targetWebdavPlaceholder")
									}
									autoComplete="off"
								/>
							</label>

							{backend === "github" ? (
								<div className="grid grid-cols-2 gap-3">
									<label className="flex flex-col gap-1">
										<span className="text-[12px] font-medium text-[var(--color-text-muted)]">
											{t("shell.sync.branchLabel")}
										</span>
										<input
											className="gui-input"
											value={branch}
											onChange={e => setBranch(e.target.value)}
											placeholder={t("shell.sync.branchPlaceholder")}
										/>
									</label>
									<label className="flex flex-col gap-1">
										<span className="text-[12px] font-medium text-[var(--color-text-muted)]">
											{t("shell.sync.prefixLabel")}
										</span>
										<input
											className="gui-input"
											value={prefix}
											onChange={e => setPrefix(e.target.value)}
											placeholder={t("shell.sync.prefixPlaceholder")}
										/>
									</label>
								</div>
							) : (
								<label className="flex flex-col gap-1">
									<span className="text-[12px] font-medium text-[var(--color-text-muted)]">
										{t("shell.sync.usernameLabel")}
									</span>
									<input
										className="gui-input"
										value={username}
										onChange={e => setUsername(e.target.value)}
										placeholder={t("shell.sync.usernamePlaceholder")}
									/>
								</label>
							)}

							<div className="grid grid-cols-2 gap-3">
								<label className="flex flex-col gap-1">
									<span className="text-[12px] font-medium text-[var(--color-text-muted)]">
										{t("shell.sync.tokenLabel")}
									</span>
									<div className="flex items-center gap-1.5">
										<input
											className="gui-input flex-1"
											data-desktop-sync-token="true"
											type={showToken ? "text" : "password"}
											value={tokenDraft}
											onChange={e => setTokenDraft(e.target.value)}
											placeholder={t("shell.sync.tokenPlaceholder")}
											autoComplete="new-password"
											spellCheck={false}
										/>
										<Button
											variant="ghost"
											size="icon"
											aria-label={
												showToken ? t("shell.sync.toggleSecretHide") : t("shell.sync.toggleSecretShow")
											}
											aria-pressed={showToken}
											onClick={() => setShowToken(prev => !prev)}
										>
											<MorphIcon
												icon={showToken ? EyeOffIconData : EyeIconData}
												size={14}
												spring="snappy"
												reducedMotion="user"
											/>
										</Button>
									</div>
									{status?.hasToken && (
										<span className="text-[11px] text-[var(--color-text-faint)]">
											{t("shell.sync.tokenStoredHint")}
										</span>
									)}
								</label>

								<label className="flex flex-col gap-1">
									<span className="text-[12px] font-medium text-[var(--color-text-muted)]">
										{t("shell.sync.passphraseLabel")}
									</span>
									<div className="flex items-center gap-1.5">
										<input
											className="gui-input flex-1"
											data-desktop-sync-passphrase="true"
											type={showPassphrase ? "text" : "password"}
											value={passphraseDraft}
											onChange={e => setPassphraseDraft(e.target.value)}
											placeholder={t("shell.sync.passphrasePlaceholder")}
											autoComplete="new-password"
											spellCheck={false}
										/>
										<Button
											variant="ghost"
											size="icon"
											aria-label={
												showPassphrase ? t("shell.sync.toggleSecretHide") : t("shell.sync.toggleSecretShow")
											}
											aria-pressed={showPassphrase}
											onClick={() => setShowPassphrase(prev => !prev)}
										>
											<MorphIcon
												icon={showPassphrase ? EyeOffIconData : EyeIconData}
												size={14}
												spring="snappy"
												reducedMotion="user"
											/>
										</Button>
									</div>
									{status?.hasPassphrase && (
										<span className="text-[11px] text-[var(--color-text-faint)]">
											{t("shell.sync.passphraseStoredHint")}
										</span>
									)}
								</label>
							</div>

							<div className="gui-settings-row">
								<span className="text-[13px]">{t("shell.sync.rememberPassphrase")}</span>
								<Switch
									checked={rememberPassphrase}
									onChange={setRememberPassphrase}
									ariaLabel={t("shell.sync.rememberPassphrase")}
								/>
							</div>

							<div className="rounded-[var(--radius-xl)] border border-[var(--color-border)] p-3">
								<div className="mb-2 text-[12px] font-semibold text-[var(--color-text-muted)]">
									{t("shell.sync.partsTitle")}
								</div>
								<div className="flex flex-col gap-2">
									<div className="gui-settings-row">
										<span className="text-[13px]">{t("shell.sync.partProviders")}</span>
										<Switch
											checked={includeProviders}
											onChange={setIncludeProviders}
											ariaLabel={t("shell.sync.partProviders")}
										/>
									</div>
									<div className="gui-settings-row">
										<span className="text-[13px]">{t("shell.sync.partApiKeys")}</span>
										<Switch
											checked={includeApiKeys}
											onChange={setIncludeApiKeys}
											ariaLabel={t("shell.sync.partApiKeys")}
										/>
									</div>
									<div className="gui-settings-row">
										<span className="text-[13px]">{t("shell.sync.partOAuth")}</span>
										<Switch
											checked={includeOAuth}
											onChange={setIncludeOAuth}
											ariaLabel={t("shell.sync.partOAuth")}
										/>
									</div>
									{includeOAuth && (
										<div className="text-[12px] text-[var(--color-warn,#d97706)]">
											{t("shell.sync.partOAuthWarn")}
										</div>
									)}
									<div className="gui-settings-row">
										<span className="text-[13px]">{t("shell.sync.partSettings")}</span>
										<Switch
											checked={includeSettings}
											onChange={setIncludeSettings}
											ariaLabel={t("shell.sync.partSettings")}
										/>
									</div>
								</div>
							</div>

							<button
								type="button"
								className="gui-link self-start text-[12px]"
								onClick={() => setShowAdvanced(prev => !prev)}
							>
								{t("shell.sync.advancedTitle")} {showAdvanced ? "▾" : "▸"}
							</button>

							<HeightMorph morphKey={showAdvanced ? "adv-open" : "adv-closed"}>
								{showAdvanced && (
									<div className="flex flex-col gap-2 rounded-[var(--radius-xl)] border border-[var(--color-border)] p-3">
										<div className="gui-settings-row">
											<span className="text-[13px]">{t("shell.sync.providerSettingsHere")}</span>
											<Switch
												checked={providerSettingsHere}
												onChange={setProviderSettingsHere}
												ariaLabel={t("shell.sync.providerSettingsHere")}
											/>
										</div>
										<div className="gui-settings-row">
											<span className="text-[13px]">{t("shell.sync.followServer")}</span>
											<Switch
												checked={followServer}
												onChange={setFollowServer}
												ariaLabel={t("shell.sync.followServer")}
											/>
										</div>
										<label className="flex flex-col gap-1">
											<span className="text-[12px] text-[var(--color-text-muted)]">
												{t("shell.sync.localOnlyLabel")}
											</span>
											<input
												className="gui-input"
												value={localOnlyText}
												onChange={e => setLocalOnlyText(e.target.value)}
												placeholder={t("shell.sync.localOnlyPlaceholder")}
											/>
										</label>
									</div>
								)}
							</HeightMorph>

							<div className="flex flex-wrap items-center gap-2 pt-1">
								<Button
									variant="primary"
									size="sm"
									disabled={saveState === "loading"}
									onClick={() => void handleSave()}
								>
									{saveState === "loading" ? t("shell.sync.saving") : t("shell.sync.saveBtn")}
								</Button>
								<Button
									size="sm"
									disabled={testState === "loading" || !target.trim()}
									onClick={() => void handleTest()}
								>
									{testState === "loading" ? t("shell.sync.testing") : t("shell.sync.testBtn")}
								</Button>
								<Button
									size="sm"
									disabled={previewState === "loading" || !status?.configured}
									onClick={() => void handlePreview()}
								>
									{previewState === "loading" ? t("shell.sync.previewing") : t("shell.sync.previewBtn")}
								</Button>
								{status?.hasUndo && (
									<Button
										size="sm"
										disabled={undoState === "loading"}
										onClick={() => void handleUndo(needsForceUndo)}
									>
										{needsForceUndo ? t("shell.sync.undoForceBtn") : t("shell.sync.undoBtn")}
									</Button>
								)}
								{status?.configured && (
									<Button variant="ghost" size="sm" onClick={() => void handleDisconnect()}>
										{t("shell.sync.disconnectBtn")}
									</Button>
								)}
								{(status?.hasToken || status?.hasPassphrase) && (
									<Button variant="ghost" size="sm" onClick={() => void handleClearSecrets()}>
										{t("shell.sync.clearSecretsBtn")}
									</Button>
								)}
							</div>

							<HeightMorph morphKey={plan ? plan.token : "no-plan"}>
								{plan && (
									<div
										className="flex flex-col gap-2 rounded-[var(--radius-xl)] border border-[var(--color-border)] bg-[var(--color-surface-sunken,transparent)] p-3"
										data-desktop-sync-plan="true"
									>
										<div className="flex items-center justify-between text-[13px] font-medium">
											<span>{t("shell.sync.planTitle")}</span>
											<span className="text-[12px] text-[var(--color-text-faint)]">
												{plan.remoteExists
													? t("shell.sync.planRemoteFound", { version: plan.remoteVersion ?? "—" })
													: t("shell.sync.planRemoteNew")}
											</span>
										</div>
										<div className="flex flex-col gap-1.5">
											{SYNC_PARTS.map(meta => {
												const row = plan.parts[meta.key];
												if (!row) return null;
												return (
													<div
														key={meta.key}
														className="flex items-center justify-between text-[12px]"
														data-desktop-sync-plan-part={meta.key}
													>
														<span>{t(meta.labelKey)}</span>
														<span className="gui-provider-tag tabular-nums">
															{actionLabel(row.action)} ·{" "}
															{t("shell.sync.planCounts", {
																added: row.added,
																updated: row.updated,
																removed: row.removed,
															})}
														</span>
													</div>
												);
											})}
										</div>
										{plan.warnings.length > 0 && (
											<ul className="m-0 list-disc pl-5 text-[12px] text-[var(--color-warn,#d97706)]">
												{plan.warnings.map((w, i) => (
													<li key={i}>{w}</li>
												))}
											</ul>
										)}
										<div className="pt-1">
											{plan.willApplyLocal || plan.willWriteRemote ? (
												<Button
													variant="primary"
													size="sm"
													disabled={applyState === "loading"}
													onClick={() => void handleApply()}
												>
													{applyState === "loading" ? t("shell.sync.applying") : t("shell.sync.applyBtn")}
												</Button>
											) : (
												<span className="text-[12px] text-[var(--color-text-faint)]">
													{t("shell.sync.planNoChanges")}
												</span>
											)}
										</div>
									</div>
								)}
							</HeightMorph>
						</div>
					)}
				</HeightMorph>

				<div className="min-h-[20px] text-[12px]" role="status" aria-live="polite">
					{feedback && (
						<span className="inline-flex items-center gap-1 text-[var(--color-success,#16a34a)]">
							<Icon name="check" className="h-3.5 w-3.5" />
							<span>{feedback}</span>
						</span>
					)}
					{errorMsg && (
						<span className="text-[var(--color-danger,#dc2626)]" role="alert">
							{errorMsg}
						</span>
					)}
				</div>
			</div>
		</div>
	);
}
