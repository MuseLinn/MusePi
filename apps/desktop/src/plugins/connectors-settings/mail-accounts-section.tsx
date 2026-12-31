import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { Button, Disclosure } from "@musepi/client-ui-primitives";
import { Reveal } from "@musepi/client-ui-primitives/client";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { openExternalUrl } from "../../lib/electron";

/**
 * The Email section of Settings → Connectors: connected mailboxes (the
 * person's own, plus the team's one shared bot address) and the connect
 * form. Passwords go straight to `mail.connect` and are never shown back;
 * server fields left empty are guessed from the address domain daemon-side.
 */

/** Provider presets (DS parity): known servers + where the app password /
 *  authorization code comes from. Selecting one only pre-fills the
 *  advanced server fields — every value stays editable. */
const MAIL_PRESETS = [
	{
		key: "gmail",
		labelKey: "settings.mailPresetGmail",
		hintKey: "settings.mailPresetGmailHint",
		imapHost: "imap.gmail.com",
		imapPort: "993",
		smtpHost: "smtp.gmail.com",
		smtpPort: "587",
		helpUrl: "https://support.google.com/accounts/answer/185833",
	},
	{
		key: "outlook",
		labelKey: "settings.mailPresetOutlook",
		hintKey: "settings.mailPresetOutlookHint",
		imapHost: "outlook.office365.com",
		imapPort: "993",
		smtpHost: "smtp.office365.com",
		smtpPort: "587",
		helpUrl: "https://support.microsoft.com/account",
	},
	{
		key: "qq",
		labelKey: "settings.mailPresetQQ",
		hintKey: "settings.mailPresetQQHint",
		imapHost: "imap.qq.com",
		imapPort: "993",
		smtpHost: "smtp.qq.com",
		smtpPort: "587",
		helpUrl: "https://help.mail.qq.com/detail/106/985",
	},
	{
		key: "163",
		labelKey: "settings.mailPreset163",
		hintKey: "settings.mailPreset163Hint",
		imapHost: "imap.163.com",
		imapPort: "993",
		smtpHost: "smtp.163.com",
		smtpPort: "994",
		helpUrl:
			"https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b697",
	},
	{
		key: "126",
		labelKey: "settings.mailPreset126",
		hintKey: "settings.mailPreset163Hint",
		imapHost: "imap.126.com",
		imapPort: "993",
		smtpHost: "smtp.126.com",
		smtpPort: "994",
		helpUrl:
			"https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b697",
	},
] as const;

interface MailAccountView {
	id: string;
	kind: "user" | "bot";
	address: string;
	sendingProblem?: string;
}

const KIND_OPTIONS = [
	{ value: "user", labelKey: "settings.mailKindUser" },
	{ value: "bot", labelKey: "settings.mailKindBot" },
] as const;

type Kind = (typeof KIND_OPTIONS)[number]["value"];

function Field({
	label,
	value,
	onChange,
	type = "text",
	placeholder,
	autoComplete,
}: {
	label: string;
	value: string;
	onChange(value: string): void;
	type?: string;
	placeholder?: string;
	autoComplete?: string;
}): ReactNode {
	return (
		<label className="block">
			<span className="text-[11.5px] text-[var(--color-text-muted)]">{label}</span>
			<input
				className="gui-input mt-1 w-full"
				type={type}
				value={value}
				placeholder={placeholder}
				autoComplete={autoComplete}
				onChange={event => onChange(event.target.value)}
			/>
		</label>
	);
}

type AuthMethod = "password" | "oauth";
type Provider = "google" | "microsoft";

const AUTH_OPTIONS = [
	{ value: "password", labelKey: "settings.mailAuthPassword" },
	{ value: "oauth", labelKey: "settings.mailAuthOauth" },
] as const;

const PROVIDER_OPTIONS = [
	{ value: "google", labelKey: "settings.mailOauthGoogle" },
	{ value: "microsoft", labelKey: "settings.mailOauthMicrosoft" },
] as const;

export function MailAccountsSection({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [accounts, setAccounts] = useState<MailAccountView[] | null>(null);
	const [kind, setKind] = useState<Kind>("user");
	const [authMethod, setAuthMethod] = useState<AuthMethod>("password");
	const [provider, setProvider] = useState<Provider>("google");
	const [clientId, setClientId] = useState("");
	const [oauthFlowId, setOauthFlowId] = useState<string | null>(null);
	const [oauthWaiting, setOauthWaiting] = useState(false);
	const oauthPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const [address, setAddress] = useState("");
	const [password, setPassword] = useState("");
	const [smtpPassword, setSmtpPassword] = useState("");
	const [advanced, setAdvanced] = useState(false);
	const [formOpen, setFormOpen] = useState(false);
	const [imapHost, setImapHost] = useState("");
	const [imapPort, setImapPort] = useState("");
	const [smtpHost, setSmtpHost] = useState("");
	const [smtpPort, setSmtpPort] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [presetKey, setPresetKey] = useState<string | null>(null);

	const [oauthConfigured, setOauthConfigured] = useState<{ google: boolean; microsoft: boolean }>({
		google: false,
		microsoft: false,
	});

	const load = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const result = await rpc.request<
				| MailAccountView[]
				| { accounts?: MailAccountView[]; oauthConfigured?: { google?: boolean; microsoft?: boolean } }
			>("mail.accounts", {});
			if (Array.isArray(result)) {
				setAccounts(result);
			} else {
				setAccounts(Array.isArray(result?.accounts) ? result.accounts : []);
				setOauthConfigured({
					google: result?.oauthConfigured?.google === true,
					microsoft: result?.oauthConfigured?.microsoft === true,
				});
			}
		} catch {
			setAccounts([]);
		}
	}, [rpc]);

	useEffect(() => {
		void load();
	}, [load]);

	useEffect(
		() => () => {
			if (oauthPollRef.current) clearInterval(oauthPollRef.current);
		},
		[],
	);

	const stopOauthPoll = (): void => {
		if (oauthPollRef.current) {
			clearInterval(oauthPollRef.current);
			oauthPollRef.current = null;
		}
		setOauthWaiting(false);
	};

	const beginOAuth = async (): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		setError(null);
		setOauthFlowId(null);
		try {
			const begun = await rpc.request<{ flowId: string; authUrl: string }>("mail.oauthBegin", {
				provider,
				...(clientId.trim() ? { clientId: clientId.trim() } : {}),
			});
			await openExternalUrl(begun.authUrl).catch(() => {});
			setOauthWaiting(true);
			stopOauthPoll();
			setOauthWaiting(true);
			let polls = 0;
			oauthPollRef.current = setInterval(() => {
				polls += 1;
				void (async (): Promise<void> => {
					try {
						const result = await rpc.request<{ status: string; address?: string; error?: string }>(
							"mail.oauthResult",
							{ flowId: begun.flowId },
						);
						if (result.status === "done") {
							stopOauthPoll();
							setOauthFlowId(begun.flowId);
							if (result.address) setAddress(result.address);
							setBusy(false);
						} else if (result.status === "error") {
							stopOauthPoll();
							setError(result.error ?? "sign-in failed");
							setBusy(false);
						} else if (polls > 150) {
							stopOauthPoll();
							setError("sign-in timed out");
							setBusy(false);
						}
					} catch (err) {
						stopOauthPoll();
						setError(err instanceof Error ? err.message : String(err));
						setBusy(false);
					}
				})();
			}, 2000);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setBusy(false);
		}
	};

	const hasBotAccount = accounts?.some(account => account.kind === "bot") ?? false;

	const connect = async (): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		setError(null);
		try {
			if (authMethod === "oauth") {
				if (!oauthFlowId) {
					setError(t("settings.mailOauthWaiting"));
					setBusy(false);
					return;
				}
				await rpc.request("mail.connectOAuth", {
					flowId: oauthFlowId,
					kind,
					imap: {
						...(imapHost.trim() ? { host: imapHost.trim() } : {}),
						...(imapPort.trim() ? { port: Number(imapPort) } : {}),
					},
					smtp: {
						...(smtpHost.trim() ? { host: smtpHost.trim() } : {}),
						...(smtpPort.trim() ? { port: Number(smtpPort) } : {}),
					},
				});
				setOauthFlowId(null);
				await load();
				return;
			}
			await rpc.request("mail.connect", {
				kind,
				address: address.trim(),
				password,
				...(smtpPassword.trim() ? { smtpPassword: smtpPassword.trim() } : {}),
				imap: {
					...(imapHost.trim() ? { host: imapHost.trim() } : {}),
					...(imapPort.trim() ? { port: Number(imapPort) } : {}),
				},
				smtp: {
					...(smtpHost.trim() ? { host: smtpHost.trim() } : {}),
					...(smtpPort.trim() ? { port: Number(smtpPort) } : {}),
				},
			});
			setPassword("");
			setSmtpPassword("");
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const disconnect = async (id: string): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		setError(null);
		try {
			await rpc.request("mail.disconnect", { id });
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const testSending = async (id: string): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		setError(null);
		try {
			await rpc.request("mail.test", { id });
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className="gui-settings-section-divider" data-mail-accounts-section="">
			<div className="gui-agent-card gui-connector-card" style={{ display: "block", padding: 14, marginBottom: 12 }}>
				<div className="flex items-center justify-between gap-2">
					<div className="min-w-0 flex-1">
						<div className="flex items-center gap-2">
							<h3 className="gui-settings-page-title m-0" style={{ fontSize: 14 }}>
								{t("settings.mailTitle")}
							</h3>
							{accounts && accounts.length > 0 && (
								<span className="gui-provider-chip">
									{t("settings.mailManageCount", { count: String(accounts.length) })}
								</span>
							)}
						</div>
						<p className="gui-settings-page-desc m-0 mt-0.5">{t("settings.mailDesc")}</p>
					</div>
					<Button variant="ghost" size="sm" aria-expanded={formOpen} onClick={() => setFormOpen(open => !open)}>
						{formOpen ? t("settings.cancel") : t("settings.mailAddAccount")}
					</Button>
				</div>

				{accounts && accounts.length > 0 && (
					<ul className="bm-list" style={{ marginTop: 10 }}>
						{accounts.map(account => (
							<li key={account.id} className="bm-row bm-row--static" data-mail-account={account.id}>
								<span className="bm-row-label">
									{account.address}{" "}
									<span className="text-[11px] text-[var(--color-text-muted)]">
										{account.kind === "bot" ? t("settings.mailKindBot") : t("settings.mailKindUser")}
									</span>
								</span>
								{account.sendingProblem ? (
									<span className="bm-row-value" role="alert">
										{t("settings.mailSendingProblem", { error: account.sendingProblem })}
									</span>
								) : null}
								<Button variant="ghost" size="sm" disabled={busy} onClick={() => void testSending(account.id)}>
									{t("settings.mailTest")}
								</Button>
								{account.kind === "bot" ? (
									<span className="text-[11px] text-[var(--color-text-muted)]">
										{t("settings.mailBotPermanent")}
									</span>
								) : (
									<Button
										variant="ghost"
										size="sm"
										disabled={busy}
										onClick={() => void disconnect(account.id)}
									>
										{t("settings.mailDisconnect")}
									</Button>
								)}
							</li>
						))}
					</ul>
				)}

				<Reveal open={formOpen}>
					<div className="mt-3 flex flex-col gap-2" style={{ maxWidth: 420 }}>
						<p className="gui-settings-page-desc m-0">{t("settings.mailVaultNote")}</p>
						{authMethod === "oauth" ? (
							<>
								<div
									className="flex items-center gap-1.5"
									role="radiogroup"
									aria-label={t("settings.mailOauthBegin")}
								>
									{PROVIDER_OPTIONS.map(option => (
										<button
											key={option.value}
											type="button"
											role="radio"
											aria-checked={provider === option.value}
											className={`gui-skill-market-chip${provider === option.value ? " gui-skill-market-chip--on" : ""}`}
											onClick={() => setProvider(option.value)}
										>
											{t(option.labelKey)}
										</button>
									))}
								</div>
								{oauthConfigured[provider] ? (
									<p className="text-[11px] text-[var(--color-text-muted)]">
										{t("settings.mailOauthBuiltin")}
									</p>
								) : (
									<Field label={t("settings.mailOauthClientId")} value={clientId} onChange={setClientId} />
								)}
								<div>
									<Button disabled={busy || oauthWaiting} onClick={() => void beginOAuth()}>
										{t("settings.mailOauthBegin")}
									</Button>
									{oauthWaiting && (
										<span className="text-[11px] text-[var(--color-text-muted)]" style={{ marginLeft: 8 }}>
											{t("settings.mailOauthWaiting")}
										</span>
									)}
									{oauthFlowId && !oauthWaiting && (
										<span className="text-[11px] text-[var(--color-text-muted)]" style={{ marginLeft: 8 }}>
											{t("settings.mailOauthDone")}
										</span>
									)}
								</div>
								<Field
									label={t("settings.mailAddress")}
									value={address}
									onChange={setAddress}
									placeholder="you@example.com"
								/>
							</>
						) : (
							<>
								<Field
									label={t("settings.mailAddress")}
									value={address}
									onChange={setAddress}
									placeholder="you@example.com"
								/>
								<Field
									label={t("settings.mailPassword")}
									type="password"
									value={password}
									onChange={setPassword}
									autoComplete="current-password"
								/>
							</>
						)}

						<Disclosure summary={t("settings.mailMoreOptions")}>
							<div className="mt-2 flex flex-col gap-2">
								<div
									className="flex flex-wrap items-center gap-1.5"
									role="radiogroup"
									aria-label={t("settings.mailPresetCustom")}
								>
									{MAIL_PRESETS.map(preset => (
										<button
											key={preset.key}
											type="button"
											role="radio"
											aria-checked={presetKey === preset.key}
											className={`gui-skill-market-chip${presetKey === preset.key ? " gui-skill-market-chip--on" : ""}`}
											onClick={() => {
												setPresetKey(preset.key);
												setAdvanced(true);
												setImapHost(preset.imapHost);
												setImapPort(preset.imapPort);
												setSmtpHost(preset.smtpHost);
												setSmtpPort(preset.smtpPort);
											}}
										>
											{t(preset.labelKey)}
										</button>
									))}
								</div>
								{presetKey && (
									<p className="text-[11px] text-[var(--color-text-muted)]">
										{t(MAIL_PRESETS.find(preset => preset.key === presetKey)!.hintKey)}{" "}
										<Button
											variant="ghost"
											size="xs"
											onClick={() =>
												void openExternalUrl(
													MAIL_PRESETS.find(preset => preset.key === presetKey)!.helpUrl,
												).catch(() => {})
											}
										>
											{t("settings.mailPresetHelp")}
										</Button>
									</p>
								)}
								<div
									className="flex items-center gap-1.5"
									role="radiogroup"
									aria-label={t("settings.mailTitle")}
								>
									{KIND_OPTIONS.map(option => (
										<button
											key={option.value}
											type="button"
											role="radio"
											aria-checked={kind === option.value}
											disabled={option.value === "bot" && hasBotAccount}
											className={`gui-skill-market-chip${kind === option.value ? " gui-skill-market-chip--on" : ""}`}
											onClick={() => setKind(option.value)}
										>
											{t(option.labelKey)}
										</button>
									))}
								</div>
								{kind === "bot" && (
									<p className="text-[11px] text-[var(--color-text-muted)]">
										{t("settings.mailBotPermanent")}
									</p>
								)}
								<div
									className="flex items-center gap-1.5"
									role="radiogroup"
									aria-label={t("settings.mailAuthOauth")}
								>
									{AUTH_OPTIONS.map(option => (
										<button
											key={option.value}
											type="button"
											role="radio"
											aria-checked={authMethod === option.value}
											className={`gui-skill-market-chip${authMethod === option.value ? " gui-skill-market-chip--on" : ""}`}
											onClick={() => setAuthMethod(option.value)}
										>
											{t(option.labelKey)}
										</button>
									))}
								</div>
								{authMethod === "password" && (
									<Field
										label={t("settings.mailSmtpPassword")}
										type="password"
										value={smtpPassword}
										onChange={setSmtpPassword}
										autoComplete="current-password"
									/>
								)}
								<Button
									variant="ghost"
									size="sm"
									className="self-start"
									aria-expanded={advanced}
									onClick={() => setAdvanced(open => !open)}
								>
									{t("settings.mailAdvanced")} {advanced ? "▾" : "▸"}
								</Button>
								{advanced && (
									<>
										<Field
											label="IMAP host"
											value={imapHost}
											onChange={setImapHost}
											placeholder="imap.example.com"
										/>
										<Field label="IMAP port" value={imapPort} onChange={setImapPort} placeholder="993" />
										<Field
											label="SMTP host"
											value={smtpHost}
											onChange={setSmtpHost}
											placeholder="smtp.example.com"
										/>
										<Field label="SMTP port" value={smtpPort} onChange={setSmtpPort} placeholder="587" />
									</>
								)}
							</div>
						</Disclosure>

						{error && (
							<div className="gui-mcp-auth-error" role="alert">
								{error}
							</div>
						)}
						<div>
							<Button
								variant="primary"
								disabled={busy || !address.trim() || (authMethod === "password" ? !password : !oauthFlowId)}
								onClick={() => void connect()}
							>
								{t("settings.mailConnect")}
							</Button>
						</div>
					</div>
				</Reveal>
			</div>
		</section>
	);
}
