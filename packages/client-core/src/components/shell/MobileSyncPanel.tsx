/**
 * Mobile / responsive Cross-Device Encrypted Sync card (`sync.*` daemon RPCs).
 *
 * Uses separate sync passphrase + GitHub private repo (Contents API + blob SHA
 * lock) or WebDAV (`If-Match` ETag); Google Drive `appDataFolder` stays visibly
 * reserved. Passwords/PATs/passphrases default to `type="password"` with
 * `MorphIcon` Eye <-> EyeOff toggle and are cleared from memory right after save.
 */
import { Eye as EyeIconData, EyeOff as EyeOffIconData } from "lucide";
import { AlertCircle, Check, Cloud, KeyRound, Lock, RefreshCw, ShieldCheck, Undo2, Unplug } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { t } from "../../i18n/index.js";
import type { SessionClient } from "../../lib/client";
import { hapticSemantic } from "../../lib/haptics";
import {
	parseLocalOnlyProviders,
	redactSyncError,
	type SyncApplyResponse,
	type SyncBackendKind,
	type SyncPartKey,
	type SyncPlanResponse,
	type SyncRemoteProbeResponse,
	type SyncStatusResponse,
	type SyncUndoResponse,
} from "../../lib/sync-client";
import { pressableProps } from "./Pressable";
import { Segmented } from "./Segmented";

type ActionState = "idle" | "loading" | "success" | "error";

const SYNC_PART_META: ReadonlyArray<{ key: SyncPartKey; labelKey: Parameters<typeof t>[0] }> = [
	{ key: "providers", labelKey: "shell.sync.partProviders" },
	{ key: "apiKeys", labelKey: "shell.sync.partApiKeys" },
	{ key: "oauth", labelKey: "shell.sync.partOAuth" },
	{ key: "settings", labelKey: "shell.sync.partSettings" },
];

export function MobileSyncPanel({ client, onSynced }: { client: SessionClient; onSynced?(): void }): ReactNode {
	const [status, setStatus] = useState<SyncStatusResponse | null>(null);
	const [expanded, setExpanded] = useState(false);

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
		if (next.configured) setExpanded(true);
	}, []);

	const loadStatus = useCallback(async (): Promise<void> => {
		try {
			const res = await client.rpc<SyncStatusResponse>("sync.status", {});
			if (res) hydrate(res);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
		}
	}, [client, hydrate]);

	useEffect(() => {
		void loadStatus();
	}, [loadStatus]);

	const buildConfigPayload = (includeSecrets: boolean): Record<string, unknown> => ({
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
		...(includeSecrets && tokenDraft.trim() !== "" ? { token: tokenDraft.trim() } : {}),
		...(includeSecrets && passphraseDraft.trim() !== "" ? { passphrase: passphraseDraft.trim() } : {}),
	});

	const handleSave = async (): Promise<void> => {
		if (saveState === "loading") return;
		setSaveState("loading");
		setErrorMsg("");
		setFeedback("");
		setPlan(null);
		try {
			const next = await client.rpc<SyncStatusResponse>("sync.configure", buildConfigPayload(true));
			setTokenDraft("");
			setPassphraseDraft("");
			setShowToken(false);
			setShowPassphrase(false);
			if (next) hydrate(next);
			setFeedback(t("shell.sync.saved"));
			hapticSemantic("confirm");
			setSaveState("success");
			setTimeout(() => setSaveState("idle"), 2000);
		} catch (err) {
			hapticSemantic("error");
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
			setSaveState("error");
		}
	};

	const handleTest = async (): Promise<void> => {
		if (testState === "loading") return;
		setTestState("loading");
		setErrorMsg("");
		setFeedback("");
		try {
			const res = await client.rpc<SyncRemoteProbeResponse>("sync.testRemote", {
				backend,
				target: target.trim(),
				branch: branch.trim() || undefined,
				prefix: prefix.trim() || undefined,
				username: username.trim() || undefined,
				token: tokenDraft.trim() || undefined,
			});
			if (res?.ok) {
				setFeedback(t("shell.sync.testOk"));
				hapticSemantic("confirm");
				setTestState("success");
			} else {
				const reason = redactSyncError(res?.message ?? res?.detail ?? "unreachable");
				setErrorMsg(t("shell.sync.testFail", { reason }));
				hapticSemantic("error");
				setTestState("error");
			}
			setTimeout(() => setTestState("idle"), 2400);
		} catch (err) {
			const reason = redactSyncError(err instanceof Error ? err.message : String(err));
			hapticSemantic("error");
			setErrorMsg(t("shell.sync.testFail", { reason }));
			setTestState("error");
		}
	};

	const handlePreview = async (): Promise<void> => {
		if (previewState === "loading") return;
		setPreviewState("loading");
		setErrorMsg("");
		setFeedback("");
		try {
			const res = await client.rpc<SyncPlanResponse>("sync.preview", {
				...(tokenDraft.trim() !== "" ? { token: tokenDraft.trim() } : {}),
				...(passphraseDraft.trim() !== "" ? { passphrase: passphraseDraft.trim() } : {}),
			});
			setPlan(res ?? null);
			setPreviewState("success");
			setTimeout(() => setPreviewState("idle"), 1800);
		} catch (err) {
			hapticSemantic("error");
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
			setPreviewState("error");
		}
	};

	const handleApply = async (): Promise<void> => {
		if (applyState === "loading" || !plan) return;
		setApplyState("loading");
		setErrorMsg("");
		setFeedback("");
		try {
			await client.rpc<SyncApplyResponse>("sync.apply", {
				expectedToken: plan.token,
				...(tokenDraft.trim() !== "" ? { token: tokenDraft.trim() } : {}),
				...(passphraseDraft.trim() !== "" ? { passphrase: passphraseDraft.trim() } : {}),
			});
			setTokenDraft("");
			setPassphraseDraft("");
			setPlan(null);
			setNeedsForceUndo(false);
			setFeedback(t("shell.sync.applied"));
			hapticSemantic("confirm");
			setApplyState("success");
			await loadStatus();
			onSynced?.();
			setTimeout(() => setApplyState("idle"), 2200);
		} catch (err) {
			hapticSemantic("error");
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
			setApplyState("error");
		}
	};

	const handleUndo = async (force = false): Promise<void> => {
		if (undoState === "loading") return;
		setUndoState("loading");
		setErrorMsg("");
		setFeedback("");
		try {
			await client.rpc<SyncUndoResponse>("sync.undo", {
				force,
				...(passphraseDraft.trim() !== "" ? { passphrase: passphraseDraft.trim() } : {}),
			});
			setNeedsForceUndo(false);
			setPlan(null);
			setFeedback(t("shell.sync.undone"));
			hapticSemantic("confirm");
			setUndoState("success");
			await loadStatus();
			onSynced?.();
			setTimeout(() => setUndoState("idle"), 2200);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (!force && /changed since/i.test(msg)) {
				setNeedsForceUndo(true);
				setErrorMsg(t("shell.sync.undoConfirmWarn"));
			} else {
				setErrorMsg(redactSyncError(msg));
			}
			hapticSemantic("error");
			setUndoState("error");
		}
	};

	const handleDisconnect = async (): Promise<void> => {
		try {
			const res = await client.rpc<SyncStatusResponse>("sync.disconnect", {});
			setPlan(null);
			if (res) hydrate(res);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
		}
	};

	const handleClearSecrets = async (): Promise<void> => {
		try {
			const res = await client.rpc<SyncStatusResponse>("sync.clearSecrets", {});
			setTokenDraft("");
			setPassphraseDraft("");
			setFeedback(t("shell.sync.secretsCleared"));
			if (res) hydrate(res);
		} catch (err) {
			setErrorMsg(redactSyncError(err instanceof Error ? err.message : String(err)));
		}
	};

	const actionLabel = (action: string): string => {
		switch (action) {
			case "in":
				return t("shell.sync.actionIn");
			case "up":
				return t("shell.sync.actionUp");
			case "same":
				return t("shell.sync.actionSame");
			default:
				return t("shell.sync.actionOff");
		}
	};

	return (
		<section className="mmu-section-card mmu-sync-card" data-sync-panel="true">
			<div className="mmu-sync-head">
				<div className="mmu-sync-title-wrap">
					<ShieldCheck size={16} aria-hidden="true" />
					<div>
						<h4 className="mmu-sync-title">{t("shell.sync.sectionTitle")}</h4>
						<p className="mmu-sync-subtitle">
							{status?.configured ? t("shell.sync.statusConfigured") : t("shell.sync.statusUnconfigured")}
							{status?.secretBackend
								? ` · ${t("shell.sync.secretBackendLabel", { backend: status.secretBackend })}`
								: ""}
						</p>
					</div>
				</div>
				<button
					type="button"
					className="mmu-pill-btn"
					data-sync-toggle-expand="true"
					aria-expanded={expanded}
					onClick={() => setExpanded(prev => !prev)}
					{...pressableProps()}
				>
					<Cloud size={14} aria-hidden="true" />
					<span>{t("shell.sync.tabTitle")}</span>
				</button>
			</div>

			{expanded && (
				<div className="mmu-sync-body">
					<p className="mmu-sync-desc">{t("shell.sync.sectionDesc")}</p>

					{status?.lastSyncedAt && (
						<div className="mmu-sync-meta-line">
							{t("shell.sync.lastSynced", { time: new Date(status.lastSyncedAt).toLocaleString() })}
						</div>
					)}

					<div className="mmu-field">
						<span className="mmu-field-label">{t("shell.sync.backendLabel")}</span>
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

					{backend === "gdrive" ? (
						<div className="mmu-banner-note" data-sync-gdrive-reserved="true">
							{t("shell.sync.gdriveReserved")}
						</div>
					) : (
						<>
							<label className="mmu-field">
								<span className="mmu-field-label">
									{backend === "github"
										? t("shell.sync.targetGithubLabel")
										: t("shell.sync.targetWebdavLabel")}
								</span>
								<input
									type="text"
									className="mmu-input"
									data-sync-target-input="true"
									value={target}
									onChange={event => setTarget(event.target.value)}
									placeholder={
										backend === "github"
											? t("shell.sync.targetGithubPlaceholder")
											: t("shell.sync.targetWebdavPlaceholder")
									}
									autoComplete="off"
								/>
							</label>

							{backend === "github" ? (
								<div className="mmu-sync-grid-2">
									<label className="mmu-field">
										<span className="mmu-field-label">{t("shell.sync.branchLabel")}</span>
										<input
											type="text"
											className="mmu-input"
											value={branch}
											onChange={event => setBranch(event.target.value)}
											placeholder={t("shell.sync.branchPlaceholder")}
										/>
									</label>
									<label className="mmu-field">
										<span className="mmu-field-label">{t("shell.sync.prefixLabel")}</span>
										<input
											type="text"
											className="mmu-input"
											value={prefix}
											onChange={event => setPrefix(event.target.value)}
											placeholder={t("shell.sync.prefixPlaceholder")}
										/>
									</label>
								</div>
							) : (
								<label className="mmu-field">
									<span className="mmu-field-label">{t("shell.sync.usernameLabel")}</span>
									<input
										type="text"
										className="mmu-input"
										value={username}
										onChange={event => setUsername(event.target.value)}
										placeholder={t("shell.sync.usernamePlaceholder")}
									/>
								</label>
							)}

							<label className="mmu-field">
								<span className="mmu-field-label">{t("shell.sync.tokenLabel")}</span>
								<div className="mmu-secret-wrap">
									<input
										type={showToken ? "text" : "password"}
										className="mmu-input mmu-input--secret"
										data-sync-token-input="true"
										value={tokenDraft}
										onChange={event => setTokenDraft(event.target.value)}
										placeholder={t("shell.sync.tokenPlaceholder")}
										autoComplete="new-password"
										spellCheck={false}
									/>
									<button
										type="button"
										className="mmu-secret-toggle"
										aria-label={
											showToken ? t("shell.sync.toggleSecretHide") : t("shell.sync.toggleSecretShow")
										}
										aria-pressed={showToken}
										onClick={() => setShowToken(prev => !prev)}
									>
										<MorphIcon
											icon={showToken ? EyeOffIconData : EyeIconData}
											size={15}
											spring="snappy"
											reducedMotion="user"
										/>
									</button>
								</div>
								{status?.hasToken && (
									<small className="mmu-field-hint">{t("shell.sync.tokenStoredHint")}</small>
								)}
							</label>

							<label className="mmu-field">
								<span className="mmu-field-label">
									<Lock size={12} aria-hidden="true" /> {t("shell.sync.passphraseLabel")}
								</span>
								<div className="mmu-secret-wrap">
									<input
										type={showPassphrase ? "text" : "password"}
										className="mmu-input mmu-input--secret"
										data-sync-passphrase-input="true"
										value={passphraseDraft}
										onChange={event => setPassphraseDraft(event.target.value)}
										placeholder={t("shell.sync.passphrasePlaceholder")}
										autoComplete="new-password"
										spellCheck={false}
									/>
									<button
										type="button"
										className="mmu-secret-toggle"
										aria-label={
											showPassphrase ? t("shell.sync.toggleSecretHide") : t("shell.sync.toggleSecretShow")
										}
										aria-pressed={showPassphrase}
										onClick={() => setShowPassphrase(prev => !prev)}
									>
										<MorphIcon
											icon={showPassphrase ? EyeOffIconData : EyeIconData}
											size={15}
											spring="snappy"
											reducedMotion="user"
										/>
									</button>
								</div>
								{status?.hasPassphrase && (
									<small className="mmu-field-hint">{t("shell.sync.passphraseStoredHint")}</small>
								)}
							</label>

							<label className="mmu-check-row">
								<input
									type="checkbox"
									checked={rememberPassphrase}
									onChange={event => setRememberPassphrase(event.target.checked)}
								/>
								<span>{t("shell.sync.rememberPassphrase")}</span>
							</label>

							<div className="mmu-sync-parts">
								<div className="mmu-field-label">{t("shell.sync.partsTitle")}</div>
								<label className="mmu-check-row">
									<input
										type="checkbox"
										data-sync-part="providers"
										checked={includeProviders}
										onChange={event => setIncludeProviders(event.target.checked)}
									/>
									<span>{t("shell.sync.partProviders")}</span>
								</label>
								<label className="mmu-check-row">
									<input
										type="checkbox"
										data-sync-part="apiKeys"
										checked={includeApiKeys}
										onChange={event => setIncludeApiKeys(event.target.checked)}
									/>
									<span>{t("shell.sync.partApiKeys")}</span>
								</label>
								<label className="mmu-check-row">
									<input
										type="checkbox"
										data-sync-part="oauth"
										checked={includeOAuth}
										onChange={event => setIncludeOAuth(event.target.checked)}
									/>
									<span>{t("shell.sync.partOAuth")}</span>
								</label>
								{includeOAuth && (
									<p className="mmu-field-hint mmu-sync-warn">{t("shell.sync.partOAuthWarn")}</p>
								)}
								<label className="mmu-check-row">
									<input
										type="checkbox"
										data-sync-part="settings"
										checked={includeSettings}
										onChange={event => setIncludeSettings(event.target.checked)}
									/>
									<span>{t("shell.sync.partSettings")}</span>
								</label>
							</div>

							<button type="button" className="mmu-link-btn" onClick={() => setShowAdvanced(prev => !prev)}>
								{t("shell.sync.advancedTitle")} {showAdvanced ? "▾" : "▸"}
							</button>

							{showAdvanced && (
								<div className="mmu-sync-advanced">
									<label className="mmu-check-row">
										<input
											type="checkbox"
											checked={providerSettingsHere}
											onChange={event => setProviderSettingsHere(event.target.checked)}
										/>
										<span>{t("shell.sync.providerSettingsHere")}</span>
									</label>
									<label className="mmu-check-row">
										<input
											type="checkbox"
											checked={followServer}
											onChange={event => setFollowServer(event.target.checked)}
										/>
										<span>{t("shell.sync.followServer")}</span>
									</label>
									<label className="mmu-field">
										<span className="mmu-field-label">{t("shell.sync.localOnlyLabel")}</span>
										<input
											type="text"
											className="mmu-input"
											value={localOnlyText}
											onChange={event => setLocalOnlyText(event.target.value)}
											placeholder={t("shell.sync.localOnlyPlaceholder")}
										/>
									</label>
								</div>
							)}

							<div className="mmu-sync-actions">
								<button
									type="button"
									className="mmu-btn mmu-btn--primary"
									data-sync-save-btn="true"
									disabled={saveState === "loading"}
									onClick={() => void handleSave()}
								>
									{saveState === "success" ? (
										<Check size={14} aria-hidden="true" />
									) : saveState === "loading" ? (
										<RefreshCw size={14} className="lr-spin" aria-hidden="true" />
									) : (
										<KeyRound size={14} aria-hidden="true" />
									)}
									<span>{saveState === "loading" ? t("shell.sync.saving") : t("shell.sync.saveBtn")}</span>
								</button>

								<button
									type="button"
									className="mmu-btn mmu-btn--secondary"
									data-sync-test-btn="true"
									disabled={testState === "loading" || !target.trim()}
									onClick={() => void handleTest()}
								>
									{testState === "loading" ? (
										<RefreshCw size={14} className="lr-spin" aria-hidden="true" />
									) : testState === "success" ? (
										<Check size={14} aria-hidden="true" />
									) : testState === "error" ? (
										<AlertCircle size={14} aria-hidden="true" />
									) : null}
									<span>{testState === "loading" ? t("shell.sync.testing") : t("shell.sync.testBtn")}</span>
								</button>

								<button
									type="button"
									className="mmu-btn mmu-btn--secondary"
									data-sync-preview-btn="true"
									disabled={previewState === "loading" || !status?.configured}
									onClick={() => void handlePreview()}
								>
									<span>
										{previewState === "loading" ? t("shell.sync.previewing") : t("shell.sync.previewBtn")}
									</span>
								</button>

								{status?.hasUndo && (
									<button
										type="button"
										className="mmu-btn mmu-btn--secondary"
										data-sync-undo-btn="true"
										disabled={undoState === "loading"}
										onClick={() => void handleUndo(needsForceUndo)}
									>
										<Undo2 size={14} aria-hidden="true" />
										<span>{needsForceUndo ? t("shell.sync.undoForceBtn") : t("shell.sync.undoBtn")}</span>
									</button>
								)}
							</div>

							{plan && (
								<div className="mmu-sync-plan" data-sync-plan="true">
									<div className="mmu-sync-plan-head">
										<strong>{t("shell.sync.planTitle")}</strong>
										<span>
											{plan.remoteExists
												? t("shell.sync.planRemoteFound", { version: plan.remoteVersion ?? "—" })
												: t("shell.sync.planRemoteNew")}
										</span>
									</div>
									<div className="mmu-sync-plan-rows">
										{SYNC_PART_META.map(meta => {
											const row = plan.parts[meta.key];
											if (!row) return null;
											return (
												<div key={meta.key} className="mmu-sync-plan-row" data-sync-plan-part={meta.key}>
													<span>{t(meta.labelKey)}</span>
													<span
														className={`mmu-badge mmu-badge--${row.action === "same" || row.action === "off" ? "muted" : "ok"}`}
													>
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
										<ul className="mmu-sync-warnings">
											{plan.warnings.map((warn, idx) => (
												<li key={idx}>{warn}</li>
											))}
										</ul>
									)}
									<div className="mmu-sync-actions">
										{plan.willApplyLocal || plan.willWriteRemote ? (
											<button
												type="button"
												className="mmu-btn mmu-btn--primary"
												data-sync-apply-btn="true"
												disabled={applyState === "loading"}
												onClick={() => void handleApply()}
											>
												{applyState === "loading" ? t("shell.sync.applying") : t("shell.sync.applyBtn")}
											</button>
										) : (
											<span className="mmu-field-hint">{t("shell.sync.planNoChanges")}</span>
										)}
									</div>
								</div>
							)}

							<div className="mmu-sync-footer-actions">
								{status?.configured && (
									<button type="button" className="mmu-link-btn" onClick={() => void handleDisconnect()}>
										<Unplug size={12} aria-hidden="true" /> {t("shell.sync.disconnectBtn")}
									</button>
								)}
								{(status?.hasToken || status?.hasPassphrase) && (
									<button type="button" className="mmu-link-btn" onClick={() => void handleClearSecrets()}>
										{t("shell.sync.clearSecretsBtn")}
									</button>
								)}
							</div>
						</>
					)}

					<div className="mmu-status-slot" role="status" aria-live="polite">
						{feedback !== "" && (
							<span className="mmu-status-ok" data-sync-feedback="true">
								<Check size={13} aria-hidden="true" />
								<span>{feedback}</span>
							</span>
						)}
						{errorMsg !== "" && (
							<span className="mmu-form-error" role="alert" data-sync-error="true">
								{errorMsg}
							</span>
						)}
					</div>
				</div>
			)}
		</section>
	);
}
