/**
 * Local agents pane (Settings → Models → Local agents tab).
 *
 * Detection, sign-in, named-account profiles and custom ACP/Codex/Claude
 * entries. Rows are compact: status dot, monogram, name/account and a short
 * meta line (version, driver, model count); actions stay on the row's right
 * side. The daemon owns probing and login flows; this pane only renders the
 * rows and sends `localAgents.*` RPCs.
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { GuidedLoginPanel, useLocalAgentLogin } from "@musepi/client-ui-agents/src/client/model-picker";
import { GuiSelect } from "@musepi/client-ui-primitives";
import { type ReactNode, useCallback, useEffect, useState } from "react";

interface DetectedRow {
	id: string;
	name: string;
	kind: string;
	command?: string;
	version?: string;
	signedIn: boolean | null;
	versionUnknown?: boolean;
	custom?: boolean;
	/** A driver exists for this kind today (daemon-computed). */
	drivable?: boolean;
	driver?: string;
	badge?: { glyph: string; ink: string };
	/** Copyable sign-in command when the daemon generated one (absent rows
	 *  get no copy button — fail-closed). */
	signIn?: string;
	/** Guided login flow kind when the daemon offers one on this platform. */
	loginFlow?: string;
	/** Guided logout available for this engine. */
	logoutGuided?: boolean;
	/** Account subtitle ("email · Plan") when the CLI vouches for one. */
	accountLabel?: string;
	/** Named-account profile this row belongs to; rows show name (profile). */
	profileId?: string;
	profileName?: string;
	/** Enumerated concrete model ids (detect time). */
	models?: Array<string | { id: string; label?: string }>;
	modelsSource?: string;
}

const PROFILE_ENGINE_IDS = ["claude", "codex", "devin", "cursor", "grok", "antigravity"] as const;

function BadgeChip({ badge }: { badge?: { glyph: string; ink: string } }): ReactNode {
	if (!badge) return null;
	return (
		<span className="local-agent-badge" data-ink={badge.ink} data-local-agent-badge={badge.glyph} aria-hidden="true">
			{badge.glyph}
		</span>
	);
}

function kindLabel(kind: string): string {
	if (kind === "codex") return t("agents.localAgentsKindCodex");
	if (kind === "claude") return t("agents.localAgentsKindClaude");
	return t("agents.localAgentsKindAcp");
}

interface CustomEntry {
	id: string;
	name: string;
	command: string;
	args: string[];
	kind: string;
	env?: Record<string, string>;
}

const KIND_OPTIONS = [
	{ value: "acp", labelKey: "agents.localAgentsKindAcp" },
	{ value: "codex", labelKey: "agents.localAgentsKindCodex" },
	{ value: "claude", labelKey: "agents.localAgentsKindClaude" },
] as const;

function signInLabel(row: DetectedRow): string {
	if (row.signedIn === true) return t("agents.localAgentsSignedIn");
	if (row.signedIn === false) return t("agents.localAgentsSignedOut");
	return t("agents.localAgentsSignInUnknown");
}

function rowState(row: DetectedRow): "ok" | "warn" | "off" {
	if (!row.command) return "off";
	if (row.drivable === false) return "warn";
	if (row.signedIn === true) return "ok";
	if (row.signedIn === false) return "warn";
	return "off";
}

function modelCount(row: DetectedRow | undefined): number {
	return row?.models?.length ?? 0;
}

interface FormState {
	id?: string;
	name: string;
	command: string;
	argsText: string;
	kind: string;
}

export function LocalAgentsPane({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const guidedLogin = useLocalAgentLogin(rpc);
	const [rows, setRows] = useState<DetectedRow[] | null>(null);
	const [custom, setCustom] = useState<CustomEntry[]>([]);
	const [busy, setBusy] = useState(false);
	const [form, setForm] = useState<FormState | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [profileForm, setProfileForm] = useState<{ engineId: string; name: string; configDir: string } | null>(null);
	const [armedProfile, setArmedProfile] = useState<string | null>(null);

	const load = useCallback(
		async (refresh = false): Promise<void> => {
			if (!rpc) return;
			setBusy(true);
			setLoadError(null);
			try {
				const detected = await rpc.request<DetectedRow[]>(refresh ? "localAgents.refresh" : "localAgents.list", {});
				setRows(Array.isArray(detected) ? detected : []);
				const stored = await rpc.request<CustomEntry[]>("localAgents.customList", {});
				setCustom(Array.isArray(stored) ? stored : []);
			} catch (error) {
				setLoadError(error instanceof Error ? error.message : String(error));
				pushActionToast({ kind: "error", message: t("agents.localAgentsLoadFailed") });
			} finally {
				setBusy(false);
			}
		},
		[rpc],
	);

	useEffect(() => {
		void load(false);
	}, [load]);

	const saveCustom = useCallback(async (): Promise<void> => {
		if (!rpc || !form) return;
		setBusy(true);
		try {
			const args = form.argsText.split(/\s+/).filter(Boolean);
			const result = await rpc.request<{ entry: CustomEntry; list: CustomEntry[] }>("localAgents.customUpsert", {
				entry: {
					...(form.id ? { id: form.id } : {}),
					name: form.name.trim(),
					command: form.command.trim(),
					args,
					kind: form.kind,
				},
			});
			setCustom(result.list);
			setForm(null);
			await load(false);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.localAgentsSaveFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, form, load]);

	const removeCustom = useCallback(
		async (id: string): Promise<void> => {
			if (!rpc) return;
			setBusy(true);
			try {
				const result = await rpc.request<{ list: CustomEntry[] }>("localAgents.customRemove", { id });
				setCustom(result.list);
				await load(false);
			} catch (error) {
				pushActionToast({
					kind: "error",
					message: t("agents.localAgentsSaveFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			} finally {
				setBusy(false);
			}
		},
		[rpc, load],
	);

	const saveProfile = useCallback(async (): Promise<void> => {
		if (!rpc || !profileForm) return;
		setBusy(true);
		try {
			await rpc.request("localAgents.profileUpsert", {
				entry: {
					engineId: profileForm.engineId,
					name: profileForm.name.trim(),
					...(profileForm.configDir.trim() ? { configDir: profileForm.configDir.trim() } : {}),
				},
			});
			setProfileForm(null);
			await load(true);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.localAgentsSaveFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, profileForm, load]);

	const removeProfile = useCallback(
		async (engineId: string, profileId: string): Promise<void> => {
			if (!rpc) return;
			setBusy(true);
			try {
				await rpc.request("localAgents.profileRemove", { engineId, profileId });
				setArmedProfile(null);
				await load(false);
			} catch (error) {
				// Bound-bot refusal lands here by design (the error names the bot).
				pushActionToast({
					kind: "error",
					message: t("agents.localAgentsSaveFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			} finally {
				setBusy(false);
			}
		},
		[rpc, load],
	);

	if (rows === null) {
		return (
			<div className="gui-settings-group-card gui-schema-card local-agents-pane" data-local-agents="">
				<div className="local-agents-loading" role="status">
					<span className="local-agent-dot" data-state="off" aria-hidden="true" />
					<span>{loadError ?? t("agents.localAgentsLoading")}</span>
				</div>
			</div>
		);
	}

	const builtinRows = rows.filter(row => row.custom !== true);
	const customRows = rows.filter(row => row.custom === true);
	const profileEngines = PROFILE_ENGINE_IDS.filter(id => builtinRows.some(row => row.id === id));

	const openProfileForm = (): void => {
		setProfileForm({
			engineId: profileEngines[0] ?? "claude",
			name: "",
			configDir: "",
		});
	};

	const renderRow = (row: DetectedRow, customEntry?: CustomEntry): ReactNode => {
		const isCustom = customEntry !== undefined || row.custom === true;
		const name = row.profileId ? `${row.name} (${row.profileName ?? row.profileId})` : row.name;
		const version = row.command
			? (row.version ?? t("agents.localAgentsVersionUnknown"))
			: t("agents.localAgentsNotFound");
		const models = modelCount(row);
		return (
			<li
				key={row.id}
				className="local-agent-row"
				data-local-agent-row={row.id}
				data-state={rowState(row)}
				data-custom={isCustom ? "true" : undefined}
			>
				<span className="local-agent-dot" data-state={rowState(row)} aria-hidden="true" />
				<BadgeChip badge={row.badge} />
				<div className="local-agent-main">
					<span className="local-agent-name">{name}</span>
					<span className="local-agent-meta">
						<span>{kindLabel(row.kind)}</span>
						<span>{version}</span>
						<span className={row.drivable === false ? "is-muted" : undefined}>
							{row.drivable === false ? t("agents.botEngineNoDriver") : t("agents.localAgentsDrivable")}
						</span>
						{models > 0 ? <span>{t("agents.localAgentsModels", { count: models })}</span> : null}
						{row.accountLabel ? <span className="local-agent-account">{row.accountLabel}</span> : null}
					</span>
				</div>
				<div className="local-agent-side">
					<span className="local-agent-state" data-state={rowState(row)}>
						<span className="local-agent-dot" data-state={rowState(row)} aria-hidden="true" />
						{signInLabel(row)}
					</span>
					<div className="local-agent-actions">
						{row.signedIn === true && row.loginFlow ? (
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-local-agent-guided-relogin={row.id}
								disabled={busy}
								onClick={() => guidedLogin.begin(row.id)}
							>
								{t("agents.localLoginAgain")}
							</button>
						) : null}
						{row.signedIn !== true && row.loginFlow ? (
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-local-agent-guided-signin={row.id}
								disabled={busy}
								onClick={() => guidedLogin.begin(row.id)}
							>
								{t("agents.localLoginGuided")}
							</button>
						) : null}
						{row.signedIn === true && row.logoutGuided ? (
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-local-agent-guided-logout={row.id}
								disabled={busy}
								onClick={() =>
									void guidedLogin.logout(row.id).then(ok => {
										if (ok) void load(true);
									})
								}
							>
								{t("agents.localLoginLogout")}
							</button>
						) : null}
						{row.signedIn !== true && row.signIn ? (
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-local-agent-signin-copy={row.id}
								onClick={() => {
									if (row.signIn) void navigator.clipboard?.writeText(row.signIn).catch(() => {});
								}}
							>
								{t("agents.botEngineSignIn")}
							</button>
						) : null}
						{row.profileId ? (
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-local-agent-profile-remove={row.id}
								disabled={busy}
								onClick={() => {
									if (armedProfile === row.id) {
										void removeProfile(row.id.split("@")[0] ?? row.id, row.profileId as string);
									} else {
										setArmedProfile(row.id);
									}
								}}
							>
								{armedProfile === row.id
									? t("agents.localAgentProfileDeleteArmed")
									: t("agents.localAgentProfileDelete")}
							</button>
						) : null}
						{customEntry ? (
							<>
								<button
									type="button"
									className="gui-btn gui-btn--small"
									disabled={busy}
									onClick={() =>
										setForm({
											id: customEntry.id,
											name: customEntry.name,
											command: customEntry.command,
											argsText: customEntry.args.join(" "),
											kind: customEntry.kind,
										})
									}
									data-local-agent-edit={customEntry.id}
								>
									{t("agents.localAgentsEdit")}
								</button>
								<button
									type="button"
									className="gui-btn gui-btn--small"
									disabled={busy}
									onClick={() => void removeCustom(customEntry.id)}
									data-local-agent-delete={customEntry.id}
								>
									{t("agents.localAgentsDelete")}
								</button>
							</>
						) : null}
					</div>
				</div>
			</li>
		);
	};

	return (
		<div className="gui-settings-group-card gui-schema-card local-agents-pane" data-local-agents="">
			<div className="local-agents-toolbar">
				<div className="local-agents-toolbar-actions">
					<button
						type="button"
						className="gui-btn gui-btn--small"
						disabled={busy || profileEngines.length === 0}
						onClick={openProfileForm}
						data-local-agent-add-profile=""
					>
						{t("agents.localAgentAddProfile")}
					</button>
					<button
						type="button"
						className="gui-btn gui-btn--small"
						disabled={busy}
						onClick={() => setForm({ name: "", command: "", argsText: "", kind: "acp" })}
						data-local-agent-add=""
					>
						{t("agents.localAgentsAddCustom")}
					</button>
					<button
						type="button"
						className="gui-btn gui-btn--small gui-btn--ghost"
						disabled={busy}
						onClick={() => void load(true)}
						data-local-agent-refresh=""
					>
						{t("agents.localAgentsRefresh")}
					</button>
				</div>
			</div>

			<ul className="local-agent-list" data-local-agent-rows="">
				{builtinRows.map(row => renderRow(row))}
			</ul>

			{profileForm ? (
				<form
					className="local-agent-form"
					data-local-agent-profile-form=""
					onSubmit={event => {
						event.preventDefault();
						void saveProfile();
					}}
				>
					<div className="local-agent-form-grid">
						<label className="local-agent-field">
							<span>{t("agents.localAgentsKind")}</span>
							<div data-local-agent-profile-form-engine="">
								<GuiSelect
									ariaLabel={t("agents.localAgentsKind")}
									value={profileForm.engineId}
									onChange={engineId => setProfileForm({ ...profileForm, engineId })}
									options={profileEngines.map(id => ({
										value: id,
										label: builtinRows.find(row => row.id === id)?.name ?? id,
									}))}
								/>
							</div>
						</label>
						<label className="local-agent-field">
							<span>{t("agents.localAgentProfileName")}</span>
							<input
								className="gui-input"
								value={profileForm.name}
								onChange={event => setProfileForm({ ...profileForm, name: event.target.value })}
								data-local-agent-profile-form-name=""
							/>
						</label>
						<label className="local-agent-field local-agent-field--wide">
							<span>{t("agents.localAgentProfileDir")}</span>
							<input
								className="gui-input"
								value={profileForm.configDir}
								onChange={event => setProfileForm({ ...profileForm, configDir: event.target.value })}
								placeholder={t("agents.localAgentProfileDirAuto")}
								data-local-agent-profile-form-dir=""
							/>
						</label>
					</div>
					<div className="local-agent-form-actions">
						<button
							type="submit"
							className="gui-btn gui-btn--small"
							disabled={busy}
							data-local-agent-profile-form-save=""
						>
							{t("agents.localAgentsSave")}
						</button>
						<button
							type="button"
							className="gui-btn gui-btn--small"
							disabled={busy}
							onClick={() => setProfileForm(null)}
							data-local-agent-profile-form-cancel=""
						>
							{t("agents.localAgentsCancel")}
						</button>
					</div>
				</form>
			) : null}

			{guidedLogin.state ? (
				<GuidedLoginPanel
					state={guidedLogin.state}
					onSubmit={value => guidedLogin.submit(value)}
					onCancel={() => guidedLogin.cancel()}
					onRetry={id => guidedLogin.begin(id)}
					onDismiss={() => {
						const completed = guidedLogin.state?.phase === "complete";
						guidedLogin.dismiss();
						if (completed) void load(true);
					}}
				/>
			) : null}

			<div className="local-agents-section-head">
				<h3 className="local-agents-section-title">{t("agents.localAgentsCustomSection")}</h3>
			</div>

			{form ? (
				<form
					className="local-agent-form"
					data-local-agent-form=""
					onSubmit={event => {
						event.preventDefault();
						void saveCustom();
					}}
				>
					<div className="local-agent-form-grid">
						<label className="local-agent-field">
							<span>{t("agents.localAgentsName")}</span>
							<input
								className="gui-input"
								value={form.name}
								onChange={event => setForm({ ...form, name: event.target.value })}
								data-local-agent-form-name=""
							/>
						</label>
						<label className="local-agent-field">
							<span>{t("agents.localAgentsCommand")}</span>
							<input
								className="gui-input"
								value={form.command}
								onChange={event => setForm({ ...form, command: event.target.value })}
								data-local-agent-form-command=""
							/>
						</label>
						<label className="local-agent-field">
							<span>{t("agents.localAgentsArgs")}</span>
							<input
								className="gui-input"
								value={form.argsText}
								onChange={event => setForm({ ...form, argsText: event.target.value })}
								placeholder={t("agents.localAgentsArgsPlaceholder")}
								data-local-agent-form-args=""
							/>
						</label>
						<label className="local-agent-field">
							<span>{t("agents.localAgentsKind")}</span>
							<div data-local-agent-form-kind="">
								<GuiSelect
									ariaLabel={t("agents.localAgentsKind")}
									value={form.kind}
									onChange={kind => setForm({ ...form, kind })}
									options={KIND_OPTIONS.map(option => ({
										value: option.value,
										label: t(option.labelKey as never),
									}))}
								/>
							</div>
						</label>
					</div>
					<div className="local-agent-form-actions">
						<button
							type="submit"
							className="gui-btn gui-btn--small"
							disabled={busy}
							data-local-agent-form-save=""
						>
							{t("agents.localAgentsSave")}
						</button>
						<button
							type="button"
							className="gui-btn gui-btn--small"
							disabled={busy}
							onClick={() => setForm(null)}
							data-local-agent-form-cancel=""
						>
							{t("agents.localAgentsCancel")}
						</button>
					</div>
				</form>
			) : null}

			{custom.length > 0 ? (
				<ul className="local-agent-list" data-local-agent-custom-rows="">
					{customRows.length > 0
						? custom.map(entry =>
								renderRow(
									customRows.find(row => row.id === entry.id) ?? {
										id: entry.id,
										name: entry.name,
										kind: entry.kind,
										signedIn: null,
										custom: true,
									},
									entry,
								),
							)
						: custom.map(entry => (
								<li
									key={entry.id}
									className="local-agent-row"
									data-local-agent-row={entry.id}
									data-state="off"
									data-custom="true"
								>
									<span className="local-agent-dot" data-state="off" aria-hidden="true" />
									<BadgeChip />
									<div className="local-agent-main">
										<span className="local-agent-name">{entry.name}</span>
										<span className="local-agent-meta">
											<span>{kindLabel(entry.kind)}</span>
											<span>{t("agents.localAgentsNotFound")}</span>
										</span>
									</div>
									<div className="local-agent-side">
										<div className="local-agent-actions">
											<button
												type="button"
												className="gui-btn gui-btn--small"
												disabled={busy}
												onClick={() =>
													setForm({
														id: entry.id,
														name: entry.name,
														command: entry.command,
														argsText: entry.args.join(" "),
														kind: entry.kind,
													})
												}
												data-local-agent-edit={entry.id}
											>
												{t("agents.localAgentsEdit")}
											</button>
											<button
												type="button"
												className="gui-btn gui-btn--small"
												disabled={busy}
												onClick={() => void removeCustom(entry.id)}
												data-local-agent-delete={entry.id}
											>
												{t("agents.localAgentsDelete")}
											</button>
										</div>
									</div>
								</li>
							))}
				</ul>
			) : null}
		</div>
	);
}
