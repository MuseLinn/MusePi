import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { useMcpOAuth } from "@musepi/client-ui-settings-form/src/client/use-mcp-oauth";
import { AlertTriangle, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { PluginAccountRow } from "./plugin-detail-tabs";

/**
 * Overview warning banner shown when one or more declared plugin services
 * require sign-in or app credentials before they can connect.
 */
export function PluginAuthRequiredBanner({
	count,
	onViewAccounts,
}: {
	count: number;
	onViewAccounts(): void;
}): ReactNode {
	if (count <= 0) return null;
	return (
		<div className="gui-plugin-alert-banner gui-plugin-alert-banner--warn" role="alert">
			<AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
			<span className="min-w-0 flex-1">
				{count === 1
					? t("marketplace.pluginAuthRequiredBanner")
					: t("marketplace.pluginAuthRequiredBannerCount", { count })}
			</span>
			<button type="button" className="gui-btn gui-btn--sm" onClick={onViewAccounts}>
				{t("marketplace.pluginAuthGoToAccounts")}
			</button>
		</div>
	);
}

function authKindBadge(kind: PluginAccountRow["authKind"]): string {
	if (kind === "oauth") return "OAUTH";
	if (kind === "token") return "TOKEN";
	return "API KEY";
}

function accountStatusLabel(status: PluginAccountRow["status"]): string {
	switch (status) {
		case "authenticated":
			return t("marketplace.pluginAuthAuthenticated");
		case "connecting":
			return t("marketplace.pluginMcpStatusConnecting");
		case "needs-setup":
			return t("marketplace.pluginAuthNeedsSetup");
		default:
			return t("marketplace.pluginAuthUnauthenticated");
	}
}

/**
 * Dedicated Accounts tab panel inside plugin detail dialogs.
 * Reuses `useMcpOAuth` so one-click browser OAuth uses the exact same
 * daemon loopback flow and encrypted credential store as Settings → Connectors.
 */
export function PluginAccountsPanel({
	accounts,
	rpc,
	onAuthChanged,
	onClose,
}: {
	accounts: readonly PluginAccountRow[];
	rpc: RpcClient | null;
	onAuthChanged?(): void;
	onClose(): void;
}): ReactNode {
	const { flows, login, cancel } = useMcpOAuth(rpc, serverName => {
		if (serverName.startsWith("connector:") && rpc) {
			const id = serverName.slice("connector:".length);
			void rpc
				.request("connectors.setEnabled", { id, enabled: true })
				.catch(() => {})
				.finally(() => onAuthChanged?.());
			return;
		}
		onAuthChanged?.();
	});

	if (accounts.length === 0) return null;

	return (
		<div className="gui-plugin-tab-stack">
			<p className="gui-ext-plugins-desc">{t("marketplace.pluginAuthIntro")}</p>
			{accounts.map(account => {
				const flow = flows[account.serverName];
				const isStarting = flow?.kind === "starting";
				const isWaiting = flow?.kind === "waiting";
				const needsBadgeWarn = account.status === "unauthenticated" || account.status === "needs-setup";
				return (
					<div
						key={account.serverName}
						className={`gui-plugin-account-card${needsBadgeWarn ? " gui-plugin-account-card--warn" : ""}`}
					>
						<div className="gui-plugin-account-main">
							<div className="gui-plugin-account-head">
								<span className="gui-plugin-account-name">{account.label}</span>
								<span className="gui-ext-item-tag">{authKindBadge(account.authKind)}</span>
								<span
									className={`gui-ext-item-tag${
										needsBadgeWarn
											? " gui-ext-item-tag--warn"
											: account.status === "authenticated"
												? " gui-ext-item-tag--ok"
												: ""
									}`}
								>
									{accountStatusLabel(account.status)}
								</span>
							</div>
							<dl className="gui-plugin-account-meta">
								<div>
									<dt>{t("marketplace.pluginAuthUsedFor")}</dt>
									<dd>
										<code>{account.serverName}</code>
									</dd>
								</div>
								{account.domain && (
									<div>
										<dt>{t("marketplace.pluginAuthDomains")}</dt>
										<dd>{account.domain}</dd>
									</div>
								)}
								{account.scopes && account.scopes.length > 0 && (
									<div>
										<dt>{t("marketplace.pluginAuthScopes")}</dt>
										<dd className="gui-plugin-account-scopes">
											{account.scopes.map(scope => (
												<code key={scope}>{scope}</code>
											))}
										</dd>
									</div>
								)}
							</dl>
							{account.status === "needs-setup" && (
								<div className="gui-plugin-account-hint">{t("marketplace.pluginAuthNeedsSetupHint")}</div>
							)}
							{account.status === "unauthenticated" && account.canOAuthLogin && !flow && (
								<div className="gui-plugin-account-hint">{t("marketplace.pluginAuthNotSignedInHint")}</div>
							)}
							{isStarting && (
								<div className="gui-plugin-account-hint" role="status">
									{t("settings.mcpOauthLoginStarting")}
								</div>
							)}
							{isWaiting && (
								<div className="gui-plugin-account-hint" role="status">
									{t("settings.mcpOauthLoginWaiting")}
								</div>
							)}
							{flow?.kind === "error" && (
								<div className="gui-plugin-mcp-probe-msg gui-plugin-mcp-probe-msg--error" role="alert">
									{flow.message}
								</div>
							)}
						</div>
						<div className="gui-plugin-account-actions">
							{isWaiting ? (
								<>
									<button
										type="button"
										className="gui-btn gui-btn--sm gui-btn-primary"
										onClick={() => void openExternalUrl(flow.authorizationUrl).catch(() => {})}
									>
										{t("settings.mcpOpenAuthorization")}
									</button>
									<button
										type="button"
										className="gui-btn gui-btn--sm"
										onClick={() => void cancel(account.serverName, flow.flowId)}
									>
										{t("settings.cancel")}
									</button>
								</>
							) : account.canOAuthLogin ? (
								<button
									type="button"
									className={`gui-btn gui-btn--sm${account.needsAuth ? " gui-btn-primary" : ""}`}
									disabled={!rpc || isStarting}
									onClick={() => void login(account.serverName)}
								>
									{account.needsAuth ? t("marketplace.pluginAuthSignIn") : t("marketplace.pluginAuthReauth")}
								</button>
							) : (
								<button
									type="button"
									className="gui-btn gui-btn--sm gui-btn-primary"
									onClick={() => {
										dispatchDeepLink(`app://mcp/${encodeURIComponent(account.serverName)}`);
										onClose();
									}}
								>
									<span>{t("marketplace.pluginAuthConfigureInConnectors")}</span>
									<ExternalLink size={11} aria-hidden="true" />
								</button>
							)}
							{account.docsUrl && (
								<button
									type="button"
									className="gui-plugin-meta-link"
									onClick={() => void openExternalUrl(account.docsUrl!).catch(() => {})}
								>
									<span>{t("marketplace.pluginAuthDocs")}</span>
									<ExternalLink size={11} aria-hidden="true" />
								</button>
							)}
						</div>
					</div>
				);
			})}
		</div>
	);
}
