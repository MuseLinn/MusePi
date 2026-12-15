/**
 * Local agents pane (Settings → Models → Local agents tab).
 *
 * Detection half only (phase one): the daemon probes each registered CLI
 * (executable, `--version`, credential files) and reports it; custom
 * entries are CRUD over `localAgents.custom` settings. Sign-in actions
 * (re-login / sign-out) belong to the driving phase and are deliberately
 * absent here — the row shows detection state, nothing more.
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { GuidedLoginPanel, useLocalAgentLogin } from "@musepi/client-ui-agents/src/client/model-picker";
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
}

const PROFILE_ENGINE_IDS = ["claude", "codex", "devin", "cursor", "grok", "antigravity"] as const;

const INK_VARS: Record<string, string> = {
	accent: "var(--color-accent)",
	success: "var(--color-success)",
	warning: "var(--color-warning)",
	danger: "var(--color-danger)",
	muted: "var(--color-text-faint)",
};

function BadgeChip({ badge }: { badge?: { glyph: string; ink: string } }): ReactNode {
	if (!badge) return null;
	return (
		<span
			aria-hidden="true"
			data-local-agent-badge={badge.glyph}
			style={{
				display: "inline-flex",
				alignItems: "center",
				justifyContent: "center",
				minWidth: 24,
				height: 24,
				padding: "0 4px",
				borderRadius: 6,
				fontSize: 10,
				fontWeight: 700,
				letterSpacing: 0.5,
				color: INK_VARS[badge.ink] ?? INK_VARS.accent,
				background: "var(--color-surface-sunken)",
				flexShrink: 0,
			}}
		>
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

function signInToneClass(row: DetectedRow): string {
	return row.signedIn === true ? "text-[var(--color-success)]" : "text-[var(--color-text-faint)]";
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
			<div className="gui-settings-group-card gui-schema-card" data-local-agents="">
				<p className="text-[13px] text-[var(--color-text-faint)]">{loadError ?? t("pr checks loading")}</p>
			</div>
		);
	}

	const builtinRows = rows.filter(row => row.custom !== true);
	const customRows = rows.filter(row => row.custom === true);

	return (
		<div className="gui-settings-group-card gui-schema-card" data-local-agents="">
			<div className="flex items-start justify-between gap-3">
				<p className="text-[13px] text-[var(--color-text-muted)]">{t("agents.localAgentsDesc")}</p>
				<div className="flex shrink-0 gap-2">
					<button
						type="button"
						className="gui-btn gui-btn--small"
						disabled={busy}
						onClick={() =>
							setProfileForm({
								engineId: PROFILE_ENGINE_IDS.find(id => builtinRows.some(row => row.id === id)) ?? "claude",
								name: "",
								configDir: "",
							})
						}
						data-local-agent-add-profile=""
					>
						{t("agents.localAgentAddProfile")}
					</button>
					<button
						type="button"
						className="gui-btn gui-btn--small"
						disabled={busy}
						onClick={() => void load(true)}
						data-local-agent-refresh=""
					>
						{t("agents.localAgentsRefresh")}
					</button>
				</div>
			</div>

			<ul className="mt-3 flex flex-col gap-1" data-local-agent-rows="">
				{builtinRows.map(row => (
					<li key={row.id} className="flex items-center gap-3 text-[13px]" data-local-agent-row={row.id}>
						<span
							aria-hidden="true"
							style={{
								width: 8,
								height: 8,
								borderRadius: "50%",
								background: row.command ? "var(--color-success, #3da35d)" : "var(--color-text-faint)",
								flexShrink: 0,
							}}
						/>
						<BadgeChip badge={row.badge} />
						<span className="flex min-w-0 flex-col">
							<span className="font-medium">
								{row.profileId ? `${row.name} (${row.profileName ?? row.profileId})` : row.name}
							</span>
							{row.accountLabel ? (
								<span className="text-[var(--color-text-faint)]">{row.accountLabel}</span>
							) : null}
						</span>
						<span className="text-[var(--color-text-faint)]">{kindLabel(row.kind)}</span>
						<span className="text-[var(--color-text-faint)]">
							{row.command
								? (row.version ?? t("agents.localAgentsVersionUnknown"))
								: t("agents.localAgentsNotFound")}
						</span>
						<span className={row.drivable === false ? "text-[var(--color-text-faint)]" : ""}>
							{row.drivable === false ? t("agents.botEngineNoDriver") : t("agents.localAgentsDrivable")}
						</span>
						<span className={`ml-auto ${signInToneClass(row)}`}>{signInLabel(row)}</span>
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
					</li>
				))}
			</ul>

			{profileForm ? (
				<form
					className="mt-2 flex flex-col gap-2"
					data-local-agent-profile-form=""
					onSubmit={event => {
						event.preventDefault();
						void saveProfile();
					}}
				>
					<label className="flex flex-col gap-1 text-[13px]">
						<span>{t("agents.localAgentsKind")}</span>
						<select
							className="gui-input"
							value={profileForm.engineId}
							onChange={event => setProfileForm({ ...profileForm, engineId: event.target.value })}
							data-local-agent-profile-form-engine=""
						>
							{PROFILE_ENGINE_IDS.filter(id => builtinRows.some(row => row.id === id)).map(id => (
								<option key={id} value={id}>
									{builtinRows.find(row => row.id === id)?.name ?? id}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1 text-[13px]">
						<span>{t("agents.localAgentProfileName")}</span>
						<input
							className="gui-input"
							value={profileForm.name}
							onChange={event => setProfileForm({ ...profileForm, name: event.target.value })}
							data-local-agent-profile-form-name=""
						/>
					</label>
					<label className="flex flex-col gap-1 text-[13px]">
						<span>{t("agents.localAgentProfileDir")}</span>
						<input
							className="gui-input"
							value={profileForm.configDir}
							onChange={event => setProfileForm({ ...profileForm, configDir: event.target.value })}
							placeholder={t("agents.localAgentProfileDirAuto")}
							data-local-agent-profile-form-dir=""
						/>
					</label>
					<div className="flex gap-2">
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

			<div className="mt-5 flex items-center justify-between">
				<h3 className="text-[13px] font-semibold">{t("agents.localAgentsCustomSection")}</h3>
				<button
					type="button"
					className="gui-btn gui-btn--small"
					disabled={busy}
					onClick={() => setForm({ name: "", command: "", argsText: "", kind: "acp" })}
					data-local-agent-add=""
				>
					{t("agents.localAgentsAddCustom")}
				</button>
			</div>

			{form ? (
				<form
					className="mt-2 flex flex-col gap-2"
					data-local-agent-form=""
					onSubmit={event => {
						event.preventDefault();
						void saveCustom();
					}}
				>
					<label className="flex flex-col gap-1 text-[13px]">
						<span>{t("agents.localAgentsName")}</span>
						<input
							className="gui-input"
							value={form.name}
							onChange={event => setForm({ ...form, name: event.target.value })}
							data-local-agent-form-name=""
						/>
					</label>
					<label className="flex flex-col gap-1 text-[13px]">
						<span>{t("agents.localAgentsCommand")}</span>
						<input
							className="gui-input"
							value={form.command}
							onChange={event => setForm({ ...form, command: event.target.value })}
							data-local-agent-form-command=""
						/>
					</label>
					<label className="flex flex-col gap-1 text-[13px]">
						<span>{t("agents.localAgentsArgs")}</span>
						<input
							className="gui-input"
							value={form.argsText}
							onChange={event => setForm({ ...form, argsText: event.target.value })}
							placeholder={t("agents.localAgentsArgsPlaceholder")}
							data-local-agent-form-args=""
						/>
					</label>
					<label className="flex flex-col gap-1 text-[13px]">
						<span>{t("agents.localAgentsKind")}</span>
						<select
							className="gui-input"
							value={form.kind}
							onChange={event => setForm({ ...form, kind: event.target.value })}
							data-local-agent-form-kind=""
						>
							{KIND_OPTIONS.map(option => (
								<option key={option.value} value={option.value}>
									{t(option.labelKey as never)}
								</option>
							))}
						</select>
					</label>
					<div className="flex gap-2">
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
			) : customRows.length === 0 && custom.length === 0 ? null : (
				<ul className="mt-2 flex flex-col gap-1" data-local-agent-custom-rows="">
					{custom.map(entry => {
						const detected = customRows.find(row => row.id === entry.id);
						return (
							<li key={entry.id} className="flex items-center gap-3 text-[13px]" data-local-agent-row={entry.id}>
								<BadgeChip badge={detected?.badge} />
								<span className="font-medium">{entry.name}</span>
								<span className="text-[var(--color-text-faint)]">{kindLabel(entry.kind)}</span>
								<span className={detected?.drivable === false ? "text-[var(--color-text-faint)]" : ""}>
									{detected?.drivable === false
										? t("agents.botEngineNoDriver")
										: t("agents.localAgentsDrivable")}
								</span>
								<span className="text-[var(--color-text-faint)]">
									{detected?.command
										? (detected.version ?? t("agents.localAgentsVersionUnknown"))
										: t("agents.localAgentsNotFound")}
								</span>
								<span className="ml-auto flex gap-2">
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
								</span>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
