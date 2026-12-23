import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { QrCode } from "@musepi/client-core/src/lib/qrcode";
import {
	channelDetailKey,
	channelStateText,
	FEISHU_PERMISSIONS_JSON,
	shortSenderId,
} from "@musepi/client-core/src/lib/remote-access";
import { ChannelBrandIcon, Disclosure, Icon } from "@musepi/client-ui-primitives";
import { type ReactNode, useCallback, useEffect, useState } from "react";

interface ChannelInfo {
	kind: string;
	state: string;
	detail?: string;
	botId?: string;
	capability?: "chat" | "push-only";
	config: Record<string, unknown>;
}

interface ChannelPlugin {
	kind: string;
	label: string;
	origin: string;
	registered: boolean;
	capability?: "chat" | "push-only";
	description?: string;
}

interface PairingRequest {
	kind: string;
	senderId: string;
	code: string;
	expiresAt: number;
}

const CHANNEL_NAMES: Record<string, string> = {
	feishu: "Feishu",
	lark: "Lark",
	wechat: "WeChat",
	telegram: "Telegram",
	discord: "Discord",
	"huawei-today": "Huawei Today",
	slack: "Slack",
	wecom: "WeCom",
	dingtalk: "DingTalk",
	qq: "QQ",
};

function channelQrSrc(raw: string): string {
	if (raw.startsWith("data:")) return raw;
	if (/^https?:\/\//i.test(raw)) {
		if (/\.(png|jpe?g|gif|webp)([?#]|$)/i.test(raw)) return raw;
		const qr = QrCode.encodeText(raw, "M");
		const cells: string[] = [];
		for (let y = 0; y < qr.size; y++) {
			for (let x = 0; x < qr.size; x++) {
				if (qr.module(x, y)) cells.push(`M${x} ${y}h1v1h-1z`);
			}
		}
		const svg =
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${qr.size} ${qr.size}" shape-rendering="crispEdges">` +
			`<rect width="100%" height="100%" fill="#fff"/><path d="${cells.join("")}" fill="#000"/></svg>`;
		return `data:image/svg+xml,${encodeURIComponent(svg)}`;
	}
	return `data:image/png;base64,${raw}`;
}

/**
 * Per-bot IM channel binding surface inside BotManagePane.
 *
 * Feishu, Lark, Telegram, Discord, WeChat, Slack, WeCom, DingTalk, QQ and Huawei Today belong to a bot role
 * (persona, memory, tools, permissions) rather than to a raw workspace tunnel.
 * Connecting or configuring a channel here writes `botId` on the daemon channel
 * entry so inbound messages route directly to this bot's session.
 */
export function BotChannelsPane({
	rpc,
	botId,
	botName,
}: {
	rpc: RpcClient;
	botId: string;
	botName: string;
}): ReactNode {
	const { confirm } = useConfirm();
	const [channels, setChannels] = useState<ChannelInfo[] | null>(null);
	const [plugins, setPlugins] = useState<ChannelPlugin[] | null>(null);
	const [pairing, setPairing] = useState<PairingRequest[]>([]);
	const [error, setError] = useState(false);
	const [expandedKind, setExpandedKind] = useState<string | null>(null);
	const [configDraft, setConfigDraft] = useState<Record<string, string>>({});
	const [startErrors, setStartErrors] = useState<Record<string, string>>({});
	const [busyKind, setBusyKind] = useState<string | null>(null);
	const [pinDraft, setPinDraft] = useState("");
	const [copiedScopes, setCopiedScopes] = useState(false);

	const refresh = useCallback(async (): Promise<void> => {
		try {
			const [list, pluginList, pending] = await Promise.all([
				rpc.request<ChannelInfo[]>("channels.list", {}),
				rpc.request<ChannelPlugin[]>("channels.plugins", {}).catch(() => null),
				rpc.request<PairingRequest[]>("channels.pairing.list", {}).catch(() => []),
			]);
			setChannels(list);
			if (pluginList) setPlugins(pluginList);
			setPairing(Array.isArray(pending) ? pending : []);
			setError(false);
		} catch {
			setError(true);
		}
	}, [rpc]);

	useEffect(() => {
		void refresh();
	}, [refresh, botId]);

	const needsPoll = channels?.some(c => c.state === "waiting_scan" || c.state === "connecting") ?? false;
	useEffect(() => {
		if (!needsPoll) return;
		const timer = window.setInterval(() => {
			void refresh();
		}, 2000);
		return () => window.clearInterval(timer);
	}, [needsPoll, refresh]);

	const channelFields: Record<string, { key: string; label: string; secret: boolean; optional?: boolean }[]> = {
		feishu: [
			{ key: "appId", label: t("App ID"), secret: false },
			{ key: "appSecret", label: t("App Secret"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		lark: [
			{ key: "appId", label: t("App ID"), secret: false },
			{ key: "appSecret", label: t("App Secret"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		wechat: [
			{ key: "token", label: t("Token (optional — QR login if empty)"), secret: true, optional: true },
			{ key: "verifyCode", label: t("Phone PIN (when WeChat asks)"), secret: false, optional: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		telegram: [
			{ key: "token", label: t("Bot token (from @BotFather)"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		discord: [
			{ key: "token", label: t("Bot token"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		"huawei-today": [
			{ key: "authCode", label: t("负一屏 authCode"), secret: true },
			{ key: "apiUrl", label: t("Upload URL (optional)"), secret: false, optional: true },
		],
		slack: [
			{ key: "botToken", label: t("Bot token (xoxb-)"), secret: true },
			{ key: "appToken", label: t("App-level token (xapp-)"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		wecom: [
			{ key: "botId", label: t("Bot ID"), secret: false },
			{ key: "secret", label: t("Secret"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		dingtalk: [
			{ key: "clientId", label: t("Client ID / AppKey"), secret: false },
			{ key: "clientSecret", label: t("Client Secret"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		qq: [
			{ key: "appId", label: t("App ID"), secret: false },
			{ key: "clientSecret", label: t("Client Secret"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
	};

	const toggleConfig = (kind: string): void => {
		if (expandedKind !== kind) setConfigDraft({});
		setExpandedKind(expandedKind === kind ? null : kind);
		setStartErrors(prev => ({ ...prev, [kind]: "" }));
	};

	const saveAndConnect = async (kind: string): Promise<void> => {
		if (busyKind) return;
		setBusyKind(kind);
		setStartErrors(prev => ({ ...prev, [kind]: "" }));
		try {
			await rpc.request("channels.configure", { kind, config: configDraft, botId });
			await rpc.request("channels.start", { kind, botId });
			setExpandedKind(null);
			setConfigDraft({});
		} catch (err) {
			setStartErrors(prev => ({ ...prev, [kind]: err instanceof Error ? err.message : String(err) }));
		} finally {
			await refresh();
			setBusyKind(null);
		}
	};

	const startChannel = async (kind: string): Promise<void> => {
		if (busyKind) return;
		setBusyKind(kind);
		setStartErrors(prev => ({ ...prev, [kind]: "" }));
		try {
			await rpc.request("channels.start", { kind, botId });
		} catch (err) {
			setStartErrors(prev => ({ ...prev, [kind]: err instanceof Error ? err.message : String(err) }));
		} finally {
			await refresh();
			setBusyKind(null);
		}
	};

	const bindToThisBot = async (kind: string): Promise<void> => {
		if (busyKind) return;
		setBusyKind(kind);
		setStartErrors(prev => ({ ...prev, [kind]: "" }));
		try {
			await rpc.request("channels.configure", { kind, config: {}, botId });
		} catch (err) {
			setStartErrors(prev => ({ ...prev, [kind]: err instanceof Error ? err.message : String(err) }));
		} finally {
			await refresh();
			setBusyKind(null);
		}
	};

	const stopChannel = async (kind: string): Promise<void> => {
		if (busyKind) return;
		setBusyKind(kind);
		try {
			await rpc.request("channels.stop", { kind });
		} catch (err) {
			setStartErrors(prev => ({ ...prev, [kind]: err instanceof Error ? err.message : String(err) }));
		} finally {
			await refresh();
			setBusyKind(null);
		}
	};

	const unlinkChannel = async (kind: string): Promise<void> => {
		if (busyKind) return;
		const ok = await confirm(t("settings.unlinkChannelConfirm"), t("settings.unlink"), { destructive: true });
		if (!ok) return;
		setBusyKind(kind);
		try {
			await rpc.request("channels.unlink", { kind });
		} catch (err) {
			setStartErrors(prev => ({ ...prev, [kind]: err instanceof Error ? err.message : String(err) }));
		} finally {
			await refresh();
			setBusyKind(null);
		}
	};

	const submitWechatPin = async (): Promise<void> => {
		const code = pinDraft.trim();
		if (!code || busyKind) return;
		setBusyKind("wechat");
		try {
			await rpc.request("channels.configure", { kind: "wechat", config: { verifyCode: code }, botId });
			setPinDraft("");
		} catch (err) {
			setStartErrors(prev => ({ ...prev, wechat: err instanceof Error ? err.message : String(err) }));
		} finally {
			await refresh();
			setBusyKind(null);
		}
	};

	const copyFeishuScopes = async (): Promise<void> => {
		try {
			await navigator.clipboard.writeText(FEISHU_PERMISSIONS_JSON);
			setCopiedScopes(true);
			window.setTimeout(() => setCopiedScopes(false), 1800);
		} catch {
			// clipboard blocked
		}
	};

	const pairingAction = async (kind: string, code: string, action: "approve" | "reject"): Promise<void> => {
		try {
			await rpc.request(action === "approve" ? "channels.pairing.approve" : "channels.pairing.reject", {
				kind,
				code,
			});
		} finally {
			await refresh();
		}
	};

	return (
		<div className="flex flex-col gap-3 px-1 py-1" data-bot-channels-pane="">
			<p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
				{t("agents.botChannelsDesc", { name: botName })}
			</p>
			{pairing.length > 0 ? (
				<div className="gui-im-pairing-card">
					<div className="gui-im-pairing-head">
						<Icon name="shield-keyhole" className="h-3.5 w-3.5 text-[var(--color-accent)]" />
						<span>{t("settings.imPairingTitle")}</span>
						<span className="gui-im-pairing-count">{pairing.length}</span>
					</div>
					<div className="gui-im-pairing-list">
						{pairing.map(item => (
							<div key={`${item.kind}:${item.code}`} className="gui-im-pairing-item">
								<div className="gui-im-pairing-meta">
									<ChannelBrandIcon kind={item.kind} />
									<span className="gui-im-pairing-sender" title={`${item.kind} · ${item.senderId}`}>
										{CHANNEL_NAMES[item.kind] ?? item.kind} · {shortSenderId(item.senderId)}
									</span>
									<span className="gui-im-pairing-code">{item.code}</span>
								</div>
								<div className="gui-im-pairing-actions">
									<button
										type="button"
										className="gui-btn gui-btn-sm"
										onClick={() => void pairingAction(item.kind, item.code, "reject")}
									>
										{t("settings.imPairingReject")}
									</button>
									<button
										type="button"
										className="gui-btn gui-btn-primary gui-btn-sm"
										onClick={() => void pairingAction(item.kind, item.code, "approve")}
									>
										{t("settings.imPairingApprove")}
									</button>
								</div>
							</div>
						))}
					</div>
				</div>
			) : null}
			{error ? (
				<div className="gui-collab-channel-message" role="alert">
					<Icon name="error-warning" className="h-4 w-4" />
					<div>
						<strong>{t("settings.channelsLoadFailed")}</strong>
						<p>{t("settings.channelsLoadFailedHint")}</p>
						<button type="button" className="gui-btn gui-btn-sm" onClick={() => void refresh()}>
							<Icon name="refresh" className="h-3 w-3" />
							<span>{t("settings.retry")}</span>
						</button>
					</div>
				</div>
			) : channels === null ? (
				<div className="gui-collab-loading">
					<Icon name="loader" className="h-3.5 w-3.5 animate-spin" />
					<span>{t("settings.loadingChannels")}</span>
				</div>
			) : channels.length === 0 ? (
				<div className="gui-collab-loading">{t("settings.noChannelsConfigured")}</div>
			) : (
				<ul className="gui-collab-bots">
					{channels.map(c => {
						const plugin = plugins?.find(p => p.kind === c.kind);
						const label = plugin?.label ?? CHANNEL_NAMES[c.kind] ?? c.kind;
						const pushOnly = (c.capability ?? plugin?.capability) === "push-only";
						const on = c.state === "connected" || c.state === "connecting" || c.state === "waiting_scan";
						const ownedHere = c.botId === botId;
						const ownedElsewhere = Boolean(c.botId && c.botId !== botId);
						const fields = channelFields[c.kind];
						const needsForm = !!fields && fields.some(f => !f.optional);
						const qrUrl = typeof c.config?.qrUrl === "string" ? c.config.qrUrl : "";
						const waitingScan = c.state === "waiting_scan";
						const busy = busyKind === c.kind;
						const stateKind = channelStateText(c.state, c.detail);
						const detailKey = channelDetailKey(c.detail);
						const localizedDetail = detailKey ? t(detailKey) : c.detail;
						const baseState =
							stateKind === "connected"
								? (localizedDetail ?? t("settings.connected"))
								: stateKind === "connecting"
									? (localizedDetail ?? t("settings.connecting"))
									: stateKind === "waiting"
										? (localizedDetail ?? t("settings.waitingForScan"))
										: stateKind === "detail"
											? localizedDetail
											: t("settings.notConnected");
						const requiredFields = fields?.filter(f => !f.optional) ?? [];
						const optionalFields = fields?.filter(f => f.optional) ?? [];
						const needsPin = c.kind === "wechat" && Boolean(c.config?.needsVerifyCode);
						const isFeishuLike = c.kind === "feishu" || c.kind === "lark";
						const ownershipSuffix = ownedHere
							? t("agents.botChannelBoundHere")
							: ownedElsewhere
								? t("agents.botChannelBoundOther", { botId: c.botId ?? "" })
								: null;
						const statusLine = ownershipSuffix ? `${baseState} · ${ownershipSuffix}` : baseState;

						return (
							<li key={c.kind} className="gui-collab-bot-wrap">
								<div className="gui-collab-bot">
									<ChannelBrandIcon kind={c.kind} />
									<div className="gui-collab-bot-copy">
										<div className="gui-collab-bot-title">
											<span>{label}</span>
											{c.state === "connected" && ownedHere ? (
												<span className="gui-collab-dot" aria-hidden="true" />
											) : null}
										</div>
										<div className="gui-collab-bot-status">
											{pushOnly ? `${t("Push-only")} · ${statusLine}` : statusLine}
										</div>
									</div>
									{on && ownedHere ? (
										<div className="gui-collab-bot-actions">
											<button
												type="button"
												className="gui-btn gui-btn-sm"
												disabled={busy || c.state === "connecting"}
												onClick={() => void stopChannel(c.kind)}
											>
												{busy ? t("settings.stopping") : t("settings.stop")}
											</button>
											<button
												type="button"
												className="gui-btn gui-btn-sm gui-collab-icon-action"
												title={t("settings.unlinkChannelWithName", { name: label })}
												aria-label={t("settings.unlinkChannelWithName", { name: label })}
												disabled={busy}
												onClick={() => void unlinkChannel(c.kind)}
											>
												<Icon name="link-unlink-m" className="h-3.5 w-3.5" />
											</button>
										</div>
									) : on && !ownedHere ? (
										<div className="gui-collab-bot-actions">
											<button
												type="button"
												className="gui-btn gui-btn-sm"
												disabled={busy}
												onClick={() => void bindToThisBot(c.kind)}
											>
												{t("agents.botChannelBindHereAction")}
											</button>
										</div>
									) : (
										<div className="gui-collab-bot-actions">
											<button
												type="button"
												className="gui-btn gui-btn-sm"
												disabled={busy}
												onClick={() => {
													if (needsForm) toggleConfig(c.kind);
													else void startChannel(c.kind);
												}}
											>
												{busy ? t("settings.connecting") : t("settings.connect")}
											</button>
											{fields ? (
												<button
													type="button"
													className="gui-btn gui-btn-sm gui-collab-icon-action"
													title={t("settings.configureChannelWithName", { name: label })}
													aria-label={t("settings.configureChannelWithName", { name: label })}
													disabled={busy}
													onClick={() => toggleConfig(c.kind)}
												>
													<Icon name="settings-3" className="h-3.5 w-3.5" />
												</button>
											) : null}
										</div>
									)}
								</div>
								{waitingScan && qrUrl ? (
									<div className="gui-collab-channel-qr">
										<img src={channelQrSrc(qrUrl)} alt={t("WeChat login QR")} />
										<span>{localizedDetail ?? t("settings.scanQrCode")}</span>
										{needsPin ? (
											<div className="gui-im-pin-row">
												<input
													className="gui-collab-channel-input"
													type="text"
													value={pinDraft}
													placeholder={t("settings.imWechatPinPlaceholder")}
													onChange={e => setPinDraft(e.target.value)}
													autoComplete="off"
												/>
												<button
													type="button"
													className="gui-btn gui-btn-primary gui-btn-sm"
													disabled={busy || !pinDraft.trim()}
													onClick={() => void submitWechatPin()}
												>
													{t("settings.imWechatPinSubmit")}
												</button>
											</div>
										) : null}
									</div>
								) : null}
								{startErrors[c.kind] ? (
									<div className="gui-collab-error" role="alert">
										<Icon name="error-warning" className="h-4 w-4" />
										<span>{startErrors[c.kind]}</span>
									</div>
								) : null}
								{expandedKind === c.kind && fields ? (
									<div className="gui-collab-channel-config">
										{isFeishuLike ? (
											<div className="gui-im-guide-card">
												<div className="gui-im-guide-title">{t("settings.imFeishuGuideTitle")}</div>
												<ol className="gui-im-guide-steps">
													<li>{t("settings.imFeishuGuideStep1")}</li>
													<li>{t("settings.imFeishuGuideStep2")}</li>
													<li>{t("settings.imFeishuGuideStep3")}</li>
												</ol>
												<div className="gui-im-guide-actions">
													<button
														type="button"
														className="gui-btn gui-btn-sm"
														onClick={() =>
															openExternalUrl(
																c.kind === "lark"
																	? "https://open.larksuite.com/app"
																	: "https://open.feishu.cn/app",
															)
														}
													>
														<Icon name="external-link" className="h-3 w-3" />
														<span>{t("settings.imFeishuOpenConsole")}</span>
													</button>
													<button
														type="button"
														className="gui-btn gui-btn-sm"
														onClick={() => void copyFeishuScopes()}
													>
														<Icon name={copiedScopes ? "check" : "file-copy"} className="h-3 w-3" />
														<span>
															{copiedScopes
																? t("settings.imFeishuCopied")
																: t("settings.imFeishuCopyScopes")}
														</span>
													</button>
												</div>
											</div>
										) : null}
										{requiredFields.map(field => (
											<label key={field.key} className="gui-collab-channel-field">
												<span>{field.label}</span>
												<input
													className="gui-collab-channel-input"
													type={field.secret ? "password" : "text"}
													aria-label={field.label}
													required
													value={configDraft[field.key] ?? ""}
													placeholder={
														typeof c.config?.[field.key] === "string"
															? (c.config[field.key] as string)
															: ""
													}
													onChange={e =>
														setConfigDraft(prev => ({ ...prev, [field.key]: e.target.value }))
													}
													autoComplete="off"
												/>
											</label>
										))}
										{optionalFields.length > 0 ? (
											<Disclosure
												className="gui-im-advanced"
												summary={<span>{t("settings.imAdvancedOptions")}</span>}
											>
												<div className="gui-im-advanced-body">
													{optionalFields.map(field => (
														<label key={field.key} className="gui-collab-channel-field">
															<span>{field.label}</span>
															<input
																className="gui-collab-channel-input"
																type={field.secret ? "password" : "text"}
																aria-label={field.label}
																value={configDraft[field.key] ?? ""}
																placeholder={
																	typeof c.config?.[field.key] === "string"
																		? (c.config[field.key] as string)
																		: ""
																}
																onChange={e =>
																	setConfigDraft(prev => ({
																		...prev,
																		[field.key]: e.target.value,
																	}))
																}
																autoComplete="off"
															/>
														</label>
													))}
												</div>
											</Disclosure>
										) : null}
										<button
											type="button"
											className="gui-btn gui-btn-primary gui-btn-sm"
											disabled={
												busy || !requiredFields.every(field => (configDraft[field.key] ?? "").trim())
											}
											onClick={() => void saveAndConnect(c.kind)}
										>
											{busy ? t("settings.connecting") : t("settings.saveStart")}
										</button>
									</div>
								) : null}
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
