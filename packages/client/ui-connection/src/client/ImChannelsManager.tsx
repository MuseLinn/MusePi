import type { RpcClient } from "@musepi/client-core";
import { Segmented, t } from "@musepi/client-core";
import { onDaemonEvents } from "@musepi/client-core/src/lib/daemon-events-hub";
import { ensureDeferredDesktopCss } from "@musepi/client-core/src/lib/lazy-css";
import { openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { QrCode } from "@musepi/client-core/src/lib/qrcode";
import {
	channelDetailKey,
	channelStateText,
	FEISHU_PERMISSIONS_JSON,
	shortSenderId,
} from "@musepi/client-core/src/lib/remote-access";
import { ChannelBrandIcon, Disclosure, GuiSelect, Icon, IconSwap, Reveal, Switch } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface ChannelCapabilities {
	mode: "chat" | "push-only";
	streaming: "native-card" | "draft" | "edit" | "none";
	interactiveActions: "buttons" | "text-fallback" | "none";
	messageMutation: { edit: boolean; recall: boolean };
	threads: boolean;
	inbound: { images: boolean; files: boolean; voice: boolean; reactions?: boolean; comments?: boolean };
	outbound: { markdown: boolean; images: boolean; files: boolean };
}

interface ChannelInfo {
	kind: string;
	platform?: string;
	label?: string;
	state: string;
	configured?: boolean;
	detail?: string;
	botId?: string;
	capability?: "chat" | "push-only";
	capabilities?: ChannelCapabilities;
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
	senderName?: string;
	code: string;
	expiresAt: number;
}

interface BotRow {
	id: string;
	name: string;
	main?: boolean;
}

type FeishuEdition = "feishu" | "lark";
type FeishuMode = "qr" | "manual";

interface FeishuRegistrationSnapshot {
	id: string;
	edition: FeishuEdition;
	kind: FeishuEdition;
	channelId?: string;
	status: "starting" | "waiting_scan" | "domain_switched" | "connected" | "expired" | "denied" | "cancelled" | "error";
	qrUrl?: string;
	expireAt?: number;
	appId?: string;
	error?: string;
	botId?: string;
}

interface FieldSpec {
	key: string;
	label: () => string;
	placeholder?: () => string;
	secret: boolean;
	optional?: boolean;
}

type PlatformEntryId = "feishu-group" | string;

type ManagerView =
	| { mode: "setup"; platform: PlatformEntryId; createNew?: boolean }
	| { mode: "detail"; kind: string }
	| null;

export interface ImChannelsManagerProps {
	rpc: RpcClient | null;
	/** When inside a specific Bot's Channels pane, lock target bot ownership to this bot. */
	fixedBotId?: string;
	fixedBotName?: string;
	/** Show collapsed channel plugin metadata footer (global dialog only). */
	showPluginsFooter?: boolean;
	/** Notified whenever the count of active/connecting channels changes. */
	onActiveCountChange?(count: number): void;
}

const CHANNEL_NAMES: Record<string, string> = {
	wechat: "微信",
	feishu: "飞书",
	lark: "Lark",
	"feishu-group": "飞书 / Lark",
	telegram: "Telegram",
	dingtalk: "钉钉",
	wecom: "企业微信",
	qq: "QQ",
	discord: "Discord",
	slack: "Slack",
	"huawei-today": "Huawei Today",
};

const CHAT_PLATFORM_ORDER: readonly PlatformEntryId[] = [
	"wechat",
	"feishu-group",
	"telegram",
	"dingtalk",
	"wecom",
	"qq",
	"discord",
	"slack",
];

function platformOfKind(kind: string): string {
	const idx = kind.indexOf("#");
	return idx > 0 ? kind.slice(0, idx) : kind;
}

function platformOfChannel(c: Pick<ChannelInfo, "kind" | "platform">): string {
	return c.platform ?? platformOfKind(c.kind);
}

function channelLabel(kind: string, plugins: ChannelPlugin[] | null): string {
	const base = platformOfKind(kind);
	if (base === "feishu-group") return t("settings.imPlatformFeishuLark");
	if (base === "wechat") return t("settings.imPlatformWechat");
	if (base === "dingtalk") return t("settings.imPlatformDingtalk");
	if (base === "wecom") return t("settings.imPlatformWecom");
	if (base === "feishu") return t("settings.imPlatformFeishu");
	if (base === "lark") return "Lark";
	return plugins?.find(p => p.kind === base || p.kind === kind)?.label ?? CHANNEL_NAMES[base] ?? base;
}

function accountDisplayName(
	c: Pick<ChannelInfo, "kind" | "platform" | "label">,
	plugins: ChannelPlugin[] | null,
): string {
	if (c.label?.trim()) return c.label.trim();
	const baseLabel = channelLabel(platformOfChannel(c), plugins);
	const hashIdx = c.kind.indexOf("#");
	return hashIdx > 0 ? `${baseLabel} #${c.kind.slice(hashIdx + 1)}` : baseLabel;
}

function channelFieldsFor(kind: string): FieldSpec[] {
	switch (kind) {
		case "feishu":
		case "lark":
			return [
				{
					key: "appId",
					label: () => t("App ID"),
					placeholder: () => "cli_a1b2c3d4e5...",
					secret: false,
				},
				{
					key: "appSecret",
					label: () => t("App Secret"),
					placeholder: () => t("settings.imSecretPlaceholder"),
					secret: true,
				},
				{
					key: "allowFrom",
					label: () => t("Allowed sender IDs (optional)"),
					placeholder: () => "ou_xxx, ou_yyy",
					secret: false,
					optional: true,
				},
			];
		case "wechat":
			return [
				{
					key: "token",
					label: () => t("Token (optional — QR login if empty)"),
					placeholder: () => t("settings.imOptionalPlaceholder"),
					secret: true,
					optional: true,
				},
				{
					key: "allowFrom",
					label: () => t("Allowed sender IDs (optional)"),
					placeholder: () => "wxid_xxx",
					secret: false,
					optional: true,
				},
			];
		case "telegram":
			return [
				{
					key: "token",
					label: () => t("settings.imFieldBotToken"),
					placeholder: () => "123456:ABC-DEF...",
					secret: true,
				},
				{
					key: "allowFrom",
					label: () => t("Allowed sender IDs (optional)"),
					placeholder: () => "123456789",
					secret: false,
					optional: true,
				},
			];
		case "dingtalk":
			return [
				{
					key: "clientId",
					label: () => "Client ID / AppKey",
					placeholder: () => "dingxxxxxxxx",
					secret: false,
				},
				{
					key: "clientSecret",
					label: () => "Client Secret",
					placeholder: () => t("settings.imSecretPlaceholder"),
					secret: true,
				},
				{
					key: "allowFrom",
					label: () => t("Allowed sender IDs (optional)"),
					placeholder: () => "staffId",
					secret: false,
					optional: true,
				},
			];
		case "wecom":
			return [
				{
					key: "botId",
					label: () => "Bot ID",
					placeholder: () => "aib_xxxxxxxx",
					secret: false,
				},
				{
					key: "secret",
					label: () => "Secret",
					placeholder: () => t("settings.imSecretPlaceholder"),
					secret: true,
				},
				{
					key: "allowFrom",
					label: () => t("Allowed sender IDs (optional)"),
					placeholder: () => "userid",
					secret: false,
					optional: true,
				},
			];
		case "qq":
			return [
				{
					key: "appId",
					label: () => "App ID",
					placeholder: () => "102030405",
					secret: false,
				},
				{
					key: "clientSecret",
					label: () => "Client Secret",
					placeholder: () => t("settings.imSecretPlaceholder"),
					secret: true,
				},
				{
					key: "allowFrom",
					label: () => t("Allowed sender IDs (optional)"),
					placeholder: () => "openid",
					secret: false,
					optional: true,
				},
			];
		case "discord":
			return [
				{
					key: "token",
					label: () => t("Bot token"),
					placeholder: () => "MTIzNDU2...",
					secret: true,
				},
				{
					key: "allowFrom",
					label: () => t("Allowed sender IDs (optional)"),
					placeholder: () => "123456789012345678",
					secret: false,
					optional: true,
				},
			];
		case "slack":
			return [
				{
					key: "botToken",
					label: () => t("Bot token (xoxb-)"),
					placeholder: () => "xoxb-...",
					secret: true,
				},
				{
					key: "appToken",
					label: () => t("App-level token (xapp-)"),
					placeholder: () => "xapp-...",
					secret: true,
				},
				{
					key: "allowFrom",
					label: () => t("Allowed sender IDs (optional)"),
					placeholder: () => "U01234567",
					secret: false,
					optional: true,
				},
			];
		case "huawei-today":
			return [
				{
					key: "authCode",
					label: () => t("settings.imFieldHuaweiAuthCode"),
					placeholder: () => t("settings.imSecretPlaceholder"),
					secret: true,
				},
				{
					key: "apiUrl",
					label: () => t("Upload URL (optional)"),
					placeholder: () => "https://...",
					secret: false,
					optional: true,
				},
			];
		default:
			return [];
	}
}

interface GuideSpec {
	steps: string[];
	consoleUrl?: string;
	consoleLabel?: string;
}

function guideFor(platform: PlatformEntryId, edition: FeishuEdition, feishuMode: FeishuMode): GuideSpec {
	switch (platform) {
		case "wechat":
			return {
				steps: [t("settings.imGuideWechat1"), t("settings.imGuideWechat2")],
			};
		case "feishu-group":
			if (feishuMode === "qr") {
				return {
					steps: [t("settings.imGuideFeishuQr1"), t("settings.imGuideFeishuQr2")],
				};
			}
			return {
				steps: [
					t("settings.imGuideFeishuManual1"),
					t("settings.imGuideFeishuManual2"),
					t("settings.imGuideFeishuManual3"),
					t("settings.imGuideFeishuManual4"),
				],
				consoleUrl: edition === "lark" ? "https://open.larksuite.com/app" : "https://open.feishu.cn/app",
				consoleLabel: edition === "lark" ? "open.larksuite.com" : "open.feishu.cn",
			};
		case "telegram":
			return {
				steps: [t("settings.imGuideTelegram1"), t("settings.imGuideTelegram2"), t("settings.imGuideTelegram3")],
				consoleUrl: "https://t.me/BotFather",
				consoleLabel: "@BotFather",
			};
		case "dingtalk":
			return {
				steps: [
					t("settings.imGuideDingtalk1"),
					t("settings.imGuideDingtalk2"),
					t("settings.imGuideDingtalk3"),
					t("settings.imGuideDingtalk4"),
				],
				consoleUrl: "https://open-dev.dingtalk.com",
				consoleLabel: "open-dev.dingtalk.com",
			};
		case "wecom":
			return {
				steps: [t("settings.imGuideWecom1"), t("settings.imGuideWecom2"), t("settings.imGuideWecom3")],
				consoleUrl: "https://work.weixin.qq.com",
				consoleLabel: "work.weixin.qq.com",
			};
		case "qq":
			return {
				steps: [t("settings.imGuideQq1"), t("settings.imGuideQq2"), t("settings.imGuideQq3")],
				consoleUrl: "https://q.qq.com",
				consoleLabel: "q.qq.com",
			};
		case "discord":
			return {
				steps: [
					t("settings.imGuideDiscord1"),
					t("settings.imGuideDiscord2"),
					t("settings.imGuideDiscord3"),
					t("settings.imGuideDiscord4"),
				],
				consoleUrl: "https://discord.com/developers/applications",
				consoleLabel: "discord.com/developers",
			};
		case "slack":
			return {
				steps: [
					t("settings.imGuideSlack1"),
					t("settings.imGuideSlack2"),
					t("settings.imGuideSlack3"),
					t("settings.imGuideSlack4"),
				],
				consoleUrl: "https://api.slack.com/apps",
				consoleLabel: "api.slack.com/apps",
			};
		case "huawei-today":
			return {
				steps: [t("settings.imGuideHuawei1"), t("settings.imGuideHuawei2")],
			};
		default:
			return { steps: [] };
	}
}

/** iLink's qrcode_img_content and Feishu's launcher URL are URLs to encode as SVG QR. */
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

function hasSavedConfig(c: ChannelInfo): boolean {
	if (typeof c.configured === "boolean") return c.configured || c.state !== "off";
	if (c.state !== "off") return true;
	if (c.config?.enabled === true) return true;
	for (const [k, v] of Object.entries(c.config ?? {})) {
		if (
			k === "enabled" ||
			k === "domain" ||
			k === "pairedFrom" ||
			k === "qrUrl" ||
			k === "qrCode" ||
			k === "needsVerifyCode" ||
			k === "apiUrl"
		) {
			continue;
		}
		if (typeof v === "string" && v.trim().length > 0) return true;
	}
	return false;
}

function statusDotTone(state: string): "ready" | "connecting" | "error" | "off" {
	if (state === "connected") return "ready";
	if (state === "connecting" || state === "waiting_scan") return "connecting";
	if (state === "error") return "error";
	return "off";
}

function SecretInput({
	value,
	onChange,
	placeholder,
	ariaLabel,
	secret,
}: {
	value: string;
	onChange(next: string): void;
	placeholder?: string;
	ariaLabel: string;
	secret: boolean;
}): ReactNode {
	const [revealed, setRevealed] = useState(false);
	if (!secret) {
		return (
			<input
				className="gui-im-input"
				type="text"
				aria-label={ariaLabel}
				value={value}
				placeholder={placeholder}
				onChange={e => onChange(e.target.value)}
				autoComplete="off"
			/>
		);
	}
	return (
		<div className="gui-im-secret-wrap">
			<input
				className="gui-im-input"
				type={revealed ? "text" : "password"}
				aria-label={ariaLabel}
				value={value}
				placeholder={placeholder}
				onChange={e => onChange(e.target.value)}
				autoComplete="off"
			/>
			<button
				type="button"
				className="gui-im-secret-toggle"
				aria-label={revealed ? t("settings.imHideSecret") : t("settings.imShowSecret")}
				onClick={() => setRevealed(r => !r)}
			>
				<IconSwap
					swapped={revealed}
					primary={<Icon name="eye" className="h-3.5 w-3.5" />}
					secondary={<Icon name="eye-off" className="h-3.5 w-3.5" />}
				/>
			</button>
		</div>
	);
}

/**
 * Shared DS-Bot-style Master-Detail IM Channels Manager.
 *
 * Used identically inside both `RemoteAccessDialog` ("聊天渠道" tab) and
 * `BotChannelsPane` (with `fixedBotId` locked to the active Bot).
 *
 * Levels:
 * - Overview: Pending pairings -> Connected IM bots -> 2-column Platform grid -> Push-only
 * - SetupView: `< Platform` hero with numbered circular steps, Bot selector,
 *   centered QR cards (WeChat + Feishu/Lark official one-click QR registration),
 *   and horizontal label/control rows for credential platforms.
 * - DetailView: `< Connected channel` with enable switch, Bot switcher,
 *   pending pairings, paired account list/revoke, credential update, and unlink.
 */
export function ImChannelsManager({
	rpc,
	fixedBotId,
	fixedBotName,
	showPluginsFooter = false,
	onActiveCountChange,
}: ImChannelsManagerProps): ReactNode {
	ensureDeferredDesktopCss();
	const { confirm } = useConfirm();
	const [channels, setChannels] = useState<ChannelInfo[] | null>(null);
	const [plugins, setPlugins] = useState<ChannelPlugin[] | null>(null);
	const [pairing, setPairing] = useState<PairingRequest[]>([]);
	const [bots, setBots] = useState<BotRow[]>([]);
	const [selectedBotId, setSelectedBotId] = useState<string>(fixedBotId ?? "");
	const [loadError, setLoadError] = useState(false);
	const [view, setView] = useState<ManagerView>(null);
	const [navDir, setNavDir] = useState<"none" | "forward" | "back">("none");

	// Form & action state
	const [configDraft, setConfigDraft] = useState<Record<string, string>>({});
	const [labelDraft, setLabelDraft] = useState("");
	const labelDraftRef = useRef("");
	labelDraftRef.current = labelDraft;
	const [detailLabelDraft, setDetailLabelDraft] = useState("");
	const [setupWechatId, setSetupWechatId] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [pinDraft, setPinDraft] = useState("");
	const [copiedScopes, setCopiedScopes] = useState(false);
	const [reloadingPlugins, setReloadingPlugins] = useState(false);

	// Feishu / Lark setup state
	const [feishuEdition, setFeishuEdition] = useState<FeishuEdition>("feishu");
	const [feishuMode, setFeishuMode] = useState<FeishuMode>("qr");
	const [feishuReg, setFeishuReg] = useState<FeishuRegistrationSnapshot | null>(null);
	const [feishuRegError, setFeishuRegError] = useState<string | null>(null);
	const [feishuRegBusy, setFeishuRegBusy] = useState(false);
	const feishuRegIdRef = useRef<string | null>(null);
	const wechatAutoStartedRef = useRef(false);

	// DetailView paired accounts & post-pairing feedback
	const [pairedIds, setPairedIds] = useState<string[]>([]);
	const [pairedNames, setPairedNames] = useState<Record<string, string>>({});
	const [justQrConnectedKind, setJustQrConnectedKind] = useState<string | null>(null);
	const [freshPairedId, setFreshPairedId] = useState<string | null>(null);
	const [optimisticApproved, setOptimisticApproved] = useState<Record<string, PairingRequest>>({});
	const [testStatus, setTestStatus] = useState<"idle" | "sending" | "sent" | "needs_inbound" | "error">("idle");
	const timersRef = useRef<number[]>([]);
	const scheduleTimer = useCallback((fn: () => void, ms: number): void => {
		const id = window.setTimeout(() => {
			timersRef.current = timersRef.current.filter(t => t !== id);
			fn();
		}, ms);
		timersRef.current.push(id);
	}, []);
	useEffect(() => {
		return () => {
			for (const id of timersRef.current) window.clearTimeout(id);
			timersRef.current = [];
		};
	}, []);
	const viewRef = useRef<ManagerView>(null);
	viewRef.current = view;
	const channelsRef = useRef<ChannelInfo[] | null>(null);
	channelsRef.current = channels;
	/** Unauthenticated WeChat QR draft started by SetupView; cleaned up via
	 *  channels.unlink if the user leaves before scanning (Feishu QR parity). */
	const wechatSetupDraftRef = useRef<{ kind: string; connected: boolean } | null>(null);
	const lastOverviewPairingRef = useRef<PairingRequest[]>([]);
	const lastDetailPairingRef = useRef<PairingRequest[]>([]);
	const lastPairedIdsRef = useRef<string[]>([]);
	const lastActionErrorRef = useRef<string | null>(null);
	const lastActiveChannelsRef = useRef<ChannelInfo[]>([]);
	const lastBoundChannelsRef = useRef<ChannelInfo[]>([]);
	const lastOtherChannelsRef = useRef<ChannelInfo[]>([]);
	if (pairedIds.length > 0) lastPairedIdsRef.current = pairedIds;
	if (actionError) lastActionErrorRef.current = actionError;

	const effectiveBotId = fixedBotId ?? selectedBotId;
	const effectiveBotName =
		fixedBotName ?? (effectiveBotId ? bots.find(b => b.id === effectiveBotId)?.name : undefined) ?? "MusePi Bot";

	const refresh = useCallback(async (): Promise<ChannelInfo[] | null> => {
		if (!rpc) return null;
		try {
			const [list, pluginList, pending, botList] = await Promise.all([
				rpc.request<ChannelInfo[]>("channels.list", {}),
				rpc.request<ChannelPlugin[]>("channels.plugins", {}).catch(() => null),
				rpc.request<PairingRequest[]>("channels.pairing.list", {}).catch(() => []),
				rpc.request<BotRow[]>("bot.list", {}).catch(() => []),
			]);
			setChannels(list);
			if (pluginList) setPlugins(pluginList);
			setPairing(Array.isArray(pending) ? pending : []);
			if (Array.isArray(botList)) {
				setBots(botList);
				if (!fixedBotId) {
					setSelectedBotId(current => {
						if (current && botList.some(b => b.id === current)) return current;
						return botList.find(b => b.main)?.id ?? botList[0]?.id ?? "";
					});
				}
			}
			setLoadError(false);
			onActiveCountChange?.(
				list.filter(c => c.state === "connected" || c.state === "connecting" || c.state === "waiting_scan").length,
			);
			return list;
		} catch {
			setLoadError(true);
			return null;
		}
	}, [rpc, fixedBotId, onActiveCountChange]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const refreshPaired = useCallback(
		async (kind: string): Promise<void> => {
			if (!rpc) return;
			try {
				const res = await rpc.request<{
					paired?: Record<string, string[]>;
					names?: Record<string, Record<string, string>>;
				}>("channels.access.list", { kind });
				setPairedIds(res?.paired?.[kind] ?? []);
				setPairedNames(res?.names?.[kind] ?? {});
			} catch {
				setPairedIds([]);
				setPairedNames({});
			}
		},
		[rpc],
	);

	// Live daemon push: refresh immediately when pairing requests arrive/resolve,
	// credentials save, or channel state changes (no tab switch needed).
	useEffect(() => {
		if (!rpc) return;
		return onDaemonEvents(rpc, ["channels.changed", "extensions.notification"], event => {
			if (event.kind !== "global-event") return;
			const payload = event.payload as { type?: unknown; channel?: unknown } | undefined;
			const isChannelUpdate =
				payload?.type === "channels.changed" ||
				(payload?.type === "extensions.notification" && payload?.channel === "im-pairing");
			if (!isChannelUpdate) return;
			void refresh();
			if (viewRef.current?.mode === "detail") {
				void refreshPaired(viewRef.current.kind);
			}
		});
	}, [rpc, refresh, refreshPaired]);

	useEffect(() => {
		if (view?.mode === "detail") {
			void refreshPaired(view.kind);
		}
	}, [view, refreshPaired]);

	// Poll channels while any channel is connecting / waiting for scan (WeChat QR).
	const needsChannelPoll = channels?.some(c => c.state === "connecting" || c.state === "waiting_scan") ?? false;
	useEffect(() => {
		if (!rpc || !needsChannelPoll) return;
		const timer = window.setInterval(() => {
			void refresh();
		}, 2000);
		return () => window.clearInterval(timer);
	}, [rpc, needsChannelPoll, refresh]);

	// Cancel any in-flight Feishu QR registration session when leaving setup or unmounting.
	const cancelFeishuReg = useCallback(async (): Promise<void> => {
		const id = feishuRegIdRef.current;
		feishuRegIdRef.current = null;
		setFeishuReg(null);
		if (rpc && id) {
			await rpc.request("channels.feishu.registerCancel", { id }).catch(() => {});
		}
	}, [rpc]);

	// Cancel any in-flight unauthenticated WeChat QR draft when leaving setup or unmounting.
	const cancelWechatDraft = useCallback(async (): Promise<void> => {
		const draft = wechatSetupDraftRef.current;
		wechatSetupDraftRef.current = null;
		if (!draft || draft.connected || !rpc) return;
		const live = channelsRef.current?.find(c => c.kind === draft.kind);
		if (live?.state === "connected") return;
		await rpc.request("channels.unlink", { kind: draft.kind }).catch(() => {});
		await refresh();
	}, [rpc, refresh]);

	useEffect(() => {
		return () => {
			const id = feishuRegIdRef.current;
			if (rpc && id) {
				void rpc.request("channels.feishu.registerCancel", { id }).catch(() => {});
			}
			const draft = wechatSetupDraftRef.current;
			wechatSetupDraftRef.current = null;
			if (rpc && draft && !draft.connected) {
				const live = channelsRef.current?.find(c => c.kind === draft.kind);
				if (live?.state !== "connected") {
					void rpc.request("channels.unlink", { kind: draft.kind }).catch(() => {});
				}
			}
		};
	}, [rpc]);

	const startFeishuQr = useCallback(
		async (edition: FeishuEdition): Promise<void> => {
			if (!rpc) return;
			await cancelFeishuReg();
			setFeishuRegBusy(true);
			setFeishuRegError(null);
			const createNew = viewRef.current?.mode === "setup" ? Boolean(viewRef.current.createNew) : false;
			const trimmedLabel = labelDraftRef.current.trim();
			try {
				const snap = await rpc.request<FeishuRegistrationSnapshot>("channels.feishu.registerStart", {
					edition,
					...(effectiveBotId ? { botId: effectiveBotId } : {}),
					...(effectiveBotName ? { botName: effectiveBotName } : {}),
					...(createNew ? { createNew: true } : {}),
					...(trimmedLabel ? { label: trimmedLabel } : {}),
				});
				feishuRegIdRef.current = snap.id;
				setFeishuReg(snap);
			} catch (err) {
				setFeishuRegError(err instanceof Error ? err.message : String(err));
			} finally {
				setFeishuRegBusy(false);
			}
		},
		[rpc, cancelFeishuReg, effectiveBotId, effectiveBotName],
	);

	// Auto-start Feishu QR registration when entering SetupView in QR mode.
	useEffect(() => {
		if (view?.mode !== "setup" || view.platform !== "feishu-group" || feishuMode !== "qr") return;
		void startFeishuQr(feishuEdition);
		return () => {
			void cancelFeishuReg();
		};
	}, [
		view?.mode,
		view?.mode === "setup" ? view.platform : "",
		feishuMode,
		feishuEdition,
		startFeishuQr,
		cancelFeishuReg,
	]);

	// Poll active Feishu QR registration session.
	useEffect(() => {
		if (!rpc || !feishuReg) return;
		if (
			feishuReg.status !== "starting" &&
			feishuReg.status !== "waiting_scan" &&
			feishuReg.status !== "domain_switched"
		) {
			return;
		}
		const regId = feishuReg.id;
		const timer = window.setInterval(async () => {
			try {
				const snap = await rpc.request<FeishuRegistrationSnapshot | null>("channels.feishu.registerStatus", {
					id: regId,
				});
				if (!snap || feishuRegIdRef.current !== regId) return;
				setFeishuReg(snap);
				if (snap.status === "connected") {
					feishuRegIdRef.current = null;
					const targetKind = snap.channelId ?? snap.kind;
					await refresh();
					setJustQrConnectedKind(targetKind);
					setNavDir("forward");
					setView({ mode: "detail", kind: targetKind });
				}
			} catch {
				// transient poll error — keep waiting
			}
		}, 2000);
		return () => window.clearInterval(timer);
	}, [rpc, feishuReg, refresh]);

	// Auto-start WeChat QR flow when entering WeChat SetupView.
	useEffect(() => {
		if (view?.mode !== "setup" || view.platform !== "wechat") {
			wechatAutoStartedRef.current = false;
			setSetupWechatId(null);
			return;
		}
		if (wechatAutoStartedRef.current || !rpc || !channels) return;
		const existingWechat = channels.find(c => platformOfChannel(c) === "wechat");
		const shouldCreateNew = Boolean(view.createNew) && Boolean(existingWechat && hasSavedConfig(existingWechat));
		if (shouldCreateNew) {
			wechatAutoStartedRef.current = true;
			void (async () => {
				setActionError(null);
				try {
					const created = await rpc.request<{ id: string }>("channels.create", {
						platform: "wechat",
						...(effectiveBotId ? { botId: effectiveBotId } : {}),
						...(labelDraft.trim() ? { label: labelDraft.trim() } : {}),
						start: true,
					});
					if (viewRef.current?.mode !== "setup" || viewRef.current.platform !== "wechat") {
						await rpc.request("channels.unlink", { kind: created.id }).catch(() => {});
						return;
					}
					wechatSetupDraftRef.current = { kind: created.id, connected: false };
					setSetupWechatId(created.id);
				} catch (err) {
					setActionError(err instanceof Error ? err.message : String(err));
				} finally {
					await refresh();
				}
			})();
			return;
		}
		if (existingWechat && existingWechat.state === "off") {
			wechatAutoStartedRef.current = true;
			const isFreshDraft = !hasSavedConfig(existingWechat);
			if (isFreshDraft) {
				wechatSetupDraftRef.current = { kind: existingWechat.kind, connected: false };
			}
			setSetupWechatId(existingWechat.kind);
			void (async () => {
				setActionError(null);
				try {
					await rpc.request("channels.start", {
						kind: existingWechat.kind,
						...(effectiveBotId ? { botId: effectiveBotId } : {}),
						...(labelDraft.trim() ? { label: labelDraft.trim() } : {}),
					});
					if (isFreshDraft && (viewRef.current?.mode !== "setup" || viewRef.current.platform !== "wechat")) {
						wechatSetupDraftRef.current = null;
						await rpc.request("channels.unlink", { kind: existingWechat.kind }).catch(() => {});
					}
				} catch (err) {
					if (isFreshDraft) wechatSetupDraftRef.current = null;
					setActionError(err instanceof Error ? err.message : String(err));
				} finally {
					await refresh();
				}
			})();
		}
	}, [view, rpc, channels, effectiveBotId, labelDraft, refresh]);

	// Auto-advance WeChat SetupView → DetailView once QR confirmation completes.
	const activeWechatSetupId = setupWechatId ?? "wechat";
	const wechatSetupConnected =
		view?.mode === "setup" &&
		view.platform === "wechat" &&
		Boolean(channels?.some(c => c.kind === activeWechatSetupId && c.state === "connected"));
	useEffect(() => {
		if (!wechatSetupConnected) return;
		if (wechatSetupDraftRef.current?.kind === activeWechatSetupId) {
			wechatSetupDraftRef.current = { kind: activeWechatSetupId, connected: true };
		}
		const reduceMotion =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const timer = window.setTimeout(
			() => {
				wechatSetupDraftRef.current = null;
				setJustQrConnectedKind(activeWechatSetupId);
				setNavDir("forward");
				setView({ mode: "detail", kind: activeWechatSetupId });
			},
			reduceMotion ? 0 : 420,
		);
		return () => window.clearTimeout(timer);
	}, [wechatSetupConnected, activeWechatSetupId]);

	const goBack = (): void => {
		void cancelFeishuReg();
		void cancelWechatDraft();
		setActionError(null);
		setConfigDraft({});
		setLabelDraft("");
		setPinDraft("");
		setJustQrConnectedKind(null);
		setSetupWechatId(null);
		setTestStatus("idle");
		setFeishuRegError(null);
		setNavDir("back");
		setView(null);
	};

	const openSetup = (platform: PlatformEntryId, createNew = false): void => {
		setActionError(null);
		setConfigDraft({});
		setLabelDraft("");
		setPinDraft("");
		setSetupWechatId(null);
		setFeishuRegError(null);
		setFeishuMode("qr");
		setFeishuEdition("feishu");
		setNavDir("forward");
		setView({ mode: "setup", platform, createNew });
	};

	const openDetail = (kind: string): void => {
		void cancelFeishuReg();
		void cancelWechatDraft();
		setActionError(null);
		setConfigDraft({});
		setPinDraft("");
		setDetailLabelDraft(channels?.find(c => c.kind === kind)?.label ?? "");
		setNavDir("forward");
		setView({ mode: "detail", kind });
	};

	const saveAndConnect = async (kind: string): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		setActionError(null);
		const botPatch = effectiveBotId ? { botId: effectiveBotId } : {};
		const trimmedLabel = labelDraft.trim();
		const labelPatch = trimmedLabel ? { label: trimmedLabel } : {};
		const existingDraft = wechatSetupDraftRef.current?.kind === kind;
		const shouldCreateNew = view?.mode === "setup" && Boolean(view.createNew) && !existingDraft;
		try {
			let targetId = kind;
			if (shouldCreateNew) {
				const res = await rpc.request<{ id: string }>("channels.create", {
					platform: platformOfKind(kind),
					config: configDraft,
					...botPatch,
					...labelPatch,
					start: true,
				});
				targetId = res.id;
			} else {
				await rpc.request("channels.configure", { kind, config: configDraft, ...botPatch, ...labelPatch });
				await rpc.request("channels.start", { kind, ...botPatch, ...labelPatch });
			}
			if (existingDraft) wechatSetupDraftRef.current = null;
			setConfigDraft({});
			setLabelDraft("");
			await refresh();
			setDetailLabelDraft(trimmedLabel);
			setNavDir("forward");
			setView({ mode: "detail", kind: targetId });
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const saveAccountLabel = async (kind: string, raw: string): Promise<void> => {
		if (!rpc) return;
		const next = raw.trim();
		const current = channels?.find(c => c.kind === kind)?.label ?? "";
		if (next === current) return;
		try {
			await rpc.request("channels.configure", { kind, config: {}, label: next || null });
			await refresh();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		}
	};

	const startChannel = async (kind: string): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		setActionError(null);
		const botPatch = effectiveBotId ? { botId: effectiveBotId } : {};
		try {
			await rpc.request("channels.start", { kind, ...botPatch });
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		} finally {
			await refresh();
			setBusy(false);
		}
	};

	const stopChannel = async (kind: string): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		setActionError(null);
		try {
			await rpc.request("channels.stop", { kind });
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		} finally {
			await refresh();
			setBusy(false);
		}
	};

	const bindBot = async (kind: string, botId: string): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		setActionError(null);
		try {
			await rpc.request("channels.configure", { kind, config: {}, botId: botId || null });
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		} finally {
			await refresh();
			setBusy(false);
		}
	};

	const unlinkChannel = async (kind: string, skipConfirm = false): Promise<void> => {
		if (!rpc || busy) return;
		if (!skipConfirm) {
			const ok = await confirm(t("settings.unlinkChannelConfirm"), t("settings.unlink"), { destructive: true });
			if (!ok) return;
		}
		setBusy(true);
		try {
			if (wechatSetupDraftRef.current?.kind === kind) wechatSetupDraftRef.current = null;
			await rpc.request("channels.unlink", { kind });
			await refresh();
			setNavDir("back");
			setView(null);
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const submitWechatPin = async (targetKind = activeWechatSetupId): Promise<void> => {
		const code = pinDraft.trim();
		if (!rpc || !code || busy) return;
		setBusy(true);
		setActionError(null);
		try {
			await rpc.request("channels.configure", {
				kind: targetKind,
				config: { verifyCode: code },
				...(effectiveBotId ? { botId: effectiveBotId } : {}),
			});
			setPinDraft("");
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		} finally {
			await refresh();
			setBusy(false);
		}
	};

	const pairingAction = async (kind: string, code: string, action: "approve" | "reject"): Promise<void> => {
		if (!rpc) return;
		const key = `${kind}:${code}`;
		if (action === "reject") {
			try {
				await rpc.request("channels.pairing.reject", { kind, code });
			} finally {
				await refresh();
			}
			return;
		}
		const targetItem = pairing.find(p => p.kind === kind && p.code === code) ?? {
			kind,
			code,
			senderId: "",
			expiresAt: Date.now(),
		};
		setOptimisticApproved(prev => ({ ...prev, [key]: targetItem }));
		const reduceMotion =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		try {
			const res = await rpc.request<{ ok?: boolean; senderId?: string }>("channels.pairing.approve", { kind, code });
			const approvedSender = res?.senderId || targetItem.senderId;
			if (approvedSender) {
				setFreshPairedId(approvedSender);
				scheduleTimer(() => setFreshPairedId(curr => (curr === approvedSender ? null : curr)), 2000);
			}
		} catch (err) {
			setOptimisticApproved(prev => {
				const next = { ...prev };
				delete next[key];
				return next;
			});
			setActionError(err instanceof Error ? err.message : String(err));
			return;
		}
		await refresh();
		if (viewRef.current?.mode === "detail" && viewRef.current.kind === kind) {
			await refreshPaired(kind);
		}
		scheduleTimer(
			() => {
				setOptimisticApproved(prev => {
					const next = { ...prev };
					delete next[key];
					return next;
				});
			},
			reduceMotion ? 0 : 420,
		);
	};

	const sendTestMessage = async (kind: string): Promise<void> => {
		if (!rpc || testStatus === "sending") return;
		setTestStatus("sending");
		try {
			const res = await rpc.request<{ ok?: boolean; reason?: string }>("channels.testMessage", { kind });
			if (res?.ok) setTestStatus("sent");
			else if (res?.reason === "needs_inbound") setTestStatus("needs_inbound");
			else setTestStatus("error");
		} catch {
			setTestStatus("error");
		}
		scheduleTimer(() => setTestStatus("idle"), 2600);
	};

	const revokePaired = async (kind: string, senderId: string): Promise<void> => {
		if (!rpc) return;
		try {
			await rpc.request("channels.access.revoke", { kind, senderId });
		} finally {
			await refreshPaired(kind);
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

	const reloadPlugins = async (): Promise<void> => {
		if (!rpc || reloadingPlugins) return;
		setReloadingPlugins(true);
		try {
			await rpc.request("channels.reloadPlugins", {});
			await refresh();
		} finally {
			setReloadingPlugins(false);
		}
	};

	const localizedChannelState = (c: ChannelInfo): string => {
		const stateKind = channelStateText(c.state, c.detail);
		const detailKey = channelDetailKey(c.detail);
		const detailText = detailKey ? t(detailKey) : c.detail;
		if (stateKind === "connected") return detailText ?? t("settings.connected");
		if (stateKind === "connecting") return detailText ?? t("settings.connecting");
		if (stateKind === "waiting") return detailText ?? t("settings.waitingForScan");
		if (stateKind === "detail" && detailText) return detailText;
		return t("settings.notConnected");
	};

	const botNameOf = (id: string | undefined): string | null => {
		if (!id) return null;
		if (fixedBotId && id === fixedBotId) return fixedBotName ?? id;
		return bots.find(b => b.id === id)?.name ?? id;
	};

	const botOptions = useMemo(
		() => [{ value: "", label: t("settings.imTargetBotNone") }, ...bots.map(b => ({ value: b.id, label: b.name }))],
		[bots],
	);

	const mergedPairing = useMemo(() => {
		const seen = new Set(pairing.map(p => `${p.kind}:${p.code}`));
		const extras = Object.entries(optimisticApproved)
			.filter(([k]) => !seen.has(k))
			.map(([, item]) => item);
		return extras.length > 0 ? [...pairing, ...extras] : pairing;
	}, [pairing, optimisticApproved]);

	// ── Loading / error guard ──
	if (loadError) {
		return (
			<div className="gui-im-mgr">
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
			</div>
		);
	}

	if (channels === null) {
		return (
			<div className="gui-im-mgr">
				<div className="gui-collab-loading">
					<Icon name="loader" className="h-3.5 w-3.5 animate-spin" />
					<span>{t("settings.loadingChannels")}</span>
				</div>
			</div>
		);
	}

	const renderPairingCard = (items: PairingRequest[], lastRef: { current: PairingRequest[] }): ReactNode => {
		if (items.length > 0) lastRef.current = items;
		const shown = items.length > 0 ? items : lastRef.current;
		const open = items.length > 0;
		return (
			<Reveal open={open} className="gui-im-reveal">
				{shown.length > 0 ? (
					<div className="gui-im-pairing-card gui-edge-glow">
						<div className="gui-im-pairing-head">
							<Icon name="shield-keyhole" className="h-3.5 w-3.5 text-[var(--color-accent)]" />
							<span>{t("settings.imPairingTitle")}</span>
							<span className="gui-im-pairing-count">{shown.length}</span>
						</div>
						<div className="gui-im-pairing-list">
							{shown.map(item => {
								const key = `${item.kind}:${item.code}`;
								const isApproved = Boolean(optimisticApproved[key]);
								const senderLabel = item.senderName?.trim() || shortSenderId(item.senderId);
								return (
									<div key={key} className="gui-im-pairing-item">
										<div className="gui-im-pairing-meta">
											<ChannelBrandIcon kind={item.kind} size="sm" />
											<span className="gui-im-pairing-sender" title={`${item.kind} · ${item.senderId}`}>
												{channelLabel(item.kind, plugins)} · {senderLabel}
											</span>
											<span className="gui-im-pairing-code">{item.code}</span>
										</div>
										<div className="gui-im-pairing-actions">
											{!isApproved ? (
												<button
													type="button"
													className="gui-btn gui-btn-sm"
													onClick={() => void pairingAction(item.kind, item.code, "reject")}
												>
													{t("settings.imPairingReject")}
												</button>
											) : null}
											<button
												type="button"
												className="gui-btn gui-btn-primary gui-btn-sm gui-im-approve-btn"
												data-done={isApproved ? "true" : undefined}
												aria-label={
													isApproved ? t("settings.imPairingApproved") : t("settings.imPairingApprove")
												}
												disabled={isApproved}
												onClick={() => void pairingAction(item.kind, item.code, "approve")}
											>
												<IconSwap
													swapped={isApproved}
													primary={<span>{t("settings.imPairingApprove")}</span>}
													secondary={
														<span className="gui-im-btn-inline">
															<Icon name="check" className="h-3.5 w-3.5" />
															<span>{t("settings.imPairingApproved")}</span>
														</span>
													}
												/>
											</button>
										</div>
									</div>
								);
							})}
						</div>
					</div>
				) : null}
			</Reveal>
		);
	};

	const renderWechatQrBlock = (wechat: ChannelInfo | undefined): ReactNode => {
		const isConnected = wechat?.state === "connected";
		const qrUrl = !isConnected && typeof wechat?.config?.qrUrl === "string" ? wechat.config.qrUrl : "";
		const needsPin = !isConnected && Boolean(wechat?.config?.needsVerifyCode);
		const detailKey = channelDetailKey(wechat?.detail);
		const caption = isConnected
			? t("settings.connected")
			: detailKey
				? t(detailKey)
				: t("settings.imWechatQrCaption");
		return (
			<div className="gui-im-qr-section">
				<div className="gui-im-qr-frame" data-state={wechat?.state ?? "starting"}>
					{isConnected ? (
						<div className="gui-im-qr-done">
							<Icon name="check" className="h-9 w-9" />
						</div>
					) : qrUrl ? (
						<img className="gui-im-qr-img" src={channelQrSrc(qrUrl)} alt={t("WeChat login QR")} />
					) : (
						<span className="gui-im-qr-shimmer" aria-hidden="true" />
					)}
				</div>
				<p className="gui-im-qr-caption">{caption}</p>
				<Reveal open={needsPin}>
					<div className="gui-im-pin-row">
						<input
							className="gui-im-input"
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
							onClick={() => void submitWechatPin(wechat?.kind ?? activeWechatSetupId)}
						>
							{t("settings.imWechatPinSubmit")}
						</button>
					</div>
				</Reveal>
			</div>
		);
	};

	// ── Level 2B: Connected Detail Sub-view ──
	if (view?.mode === "detail") {
		const channel = channels.find(c => c.kind === view.kind);
		if (!channel) {
			setView(null);
			return null;
		}
		const basePlatform = platformOfChannel(channel);
		const label = accountDisplayName(channel, plugins);
		const on = channel.state === "connected" || channel.state === "connecting" || channel.state === "waiting_scan";
		const isUnauthenticatedWechat =
			basePlatform === "wechat" &&
			channel.state === "waiting_scan" &&
			!(typeof channel.config?.token === "string" && channel.config.token.trim().length > 0);
		const ownedHere = fixedBotId ? channel.botId === fixedBotId : false;
		const ownedElsewhere = fixedBotId ? Boolean(channel.botId && channel.botId !== fixedBotId) : false;
		const fields = channelFieldsFor(basePlatform);
		const channelPairings = mergedPairing.filter(p => p.kind === channel.kind);
		const qrUrl = typeof channel.config?.qrUrl === "string" ? channel.config.qrUrl : "";
		const canSubmitFields = fields.filter(f => !f.optional).every(f => (configDraft[f.key] ?? "").trim().length > 0);
		const canSendTest =
			channel.state === "connected" && pairedIds.length > 0 && channel.capabilities?.mode !== "push-only";
		const showQrFootnote =
			justQrConnectedKind === channel.kind &&
			(basePlatform === "wechat" || basePlatform === "feishu" || basePlatform === "lark");

		return (
			<div className="gui-im-mgr">
				<div key={`detail:${channel.kind}`} className="gui-im-view" data-dir={navDir}>
					<button type="button" className="gui-im-back" onClick={goBack}>
						<Icon name="arrow-left-s" className="h-4 w-4" />
						<ChannelBrandIcon kind={channel.kind} size="sm" />
						<span>{label}</span>
						<span className="gui-im-back-status">
							<span className="gui-im-status-dot" data-state={statusDotTone(channel.state)} />
							<span>{localizedChannelState(channel)}</span>
						</span>
					</button>

					{channel.capabilities
						? (() => {
								const caps = channel.capabilities;
								const badges: string[] = [];
								if (caps.streaming !== "none") badges.push(t("settings.imCapStreaming"));
								if (caps.interactiveActions === "buttons") badges.push(t("settings.imCapButtons"));
								if (caps.threads) badges.push(t("settings.imCapThreads"));
								if (caps.inbound.files || caps.inbound.voice) badges.push(t("settings.imCapMedia"));
								if (caps.messageMutation.edit || caps.messageMutation.recall)
									badges.push(t("settings.imCapEditRecall"));
								if (caps.inbound.comments) badges.push(t("settings.imCapComments"));
								if (badges.length === 0) return null;
								return (
									<div className="gui-im-caps" aria-label={label}>
										{badges.map(badge => (
											<span key={badge} className="gui-im-cap-chip">
												{badge}
											</span>
										))}
									</div>
								);
							})()
						: null}

					<div className="gui-im-card gui-edge-glow">
						<div className="gui-im-row gui-im-row--inline">
							<span className="gui-im-row-label">{t("settings.imAccountLabel")}</span>
							<div className="gui-im-row-control">
								<input
									className="gui-im-label-input"
									type="text"
									aria-label={t("settings.imAccountLabel")}
									value={detailLabelDraft}
									placeholder={channelLabel(basePlatform, plugins)}
									onChange={e => setDetailLabelDraft(e.target.value)}
									onBlur={() => void saveAccountLabel(channel.kind, detailLabelDraft)}
									onKeyDown={e => {
										if (e.key === "Enter") {
											e.currentTarget.blur();
										}
									}}
								/>
							</div>
						</div>
						<div className="gui-im-row gui-im-row--inline gui-im-row--border-top">
							<span className="gui-im-row-label">{t("settings.imEnableChannel")}</span>
							<div className="gui-im-row-control">
								<Switch
									checked={on}
									disabled={busy}
									ariaLabel={t("settings.imEnableChannel")}
									onChange={next => {
										if (next) void startChannel(channel.kind);
										else void stopChannel(channel.kind);
									}}
								/>
							</div>
						</div>
						{!fixedBotId && bots.length > 0 ? (
							<div className="gui-im-row gui-im-row--inline">
								<span className="gui-im-row-label">{t("settings.imTargetBotLabel")}</span>
								<div className="gui-im-row-control">
									<GuiSelect
										ariaLabel={t("settings.imTargetBotLabel")}
										value={channel.botId ?? ""}
										options={botOptions}
										disabled={busy}
										onChange={next => void bindBot(channel.kind, next)}
									/>
								</div>
							</div>
						) : fixedBotId ? (
							<div className="gui-im-row gui-im-row--inline">
								<span className="gui-im-row-label">{t("settings.imTargetBotLabel")}</span>
								<div className="gui-im-row-control">
									{ownedElsewhere ? (
										<button
											type="button"
											className="gui-btn gui-btn-sm"
											disabled={busy}
											onClick={() => void bindBot(channel.kind, fixedBotId)}
										>
											{t("agents.botChannelBindHereAction")}
										</button>
									) : (
										<span className="gui-im-static-val">
											{isUnauthenticatedWechat
												? t("settings.imPendingScanBind")
												: ownedHere
													? t("agents.botChannelBoundHere")
													: (fixedBotName ?? fixedBotId)}
										</span>
									)}
								</div>
							</div>
						) : null}
						<Reveal open={canSendTest} className="gui-im-inline-reveal">
							<button
								type="button"
								className="gui-im-test-row gui-im-test-btn"
								data-status={testStatus}
								aria-label={
									testStatus === "sent"
										? t("settings.imTestSent")
										: testStatus === "needs_inbound"
											? t("settings.imTestNeedsInbound")
											: testStatus === "error"
												? t("settings.imTestFailed")
												: t("settings.imSendTest")
								}
								disabled={testStatus === "sending"}
								onClick={() => void sendTestMessage(channel.kind)}
							>
								<IconSwap
									swapped={testStatus === "sent" || testStatus === "needs_inbound" || testStatus === "error"}
									primary={
										<span className="gui-im-btn-inline">
											<Icon
												name={testStatus === "sending" ? "loader" : "send-plane"}
												className={`h-3.5 w-3.5${testStatus === "sending" ? " animate-spin" : ""}`}
											/>
											<span>{t("settings.imSendTest")}</span>
										</span>
									}
									secondary={
										<span className="gui-im-btn-inline">
											<Icon
												name={testStatus === "sent" ? "check" : "error-warning"}
												className="h-3.5 w-3.5"
											/>
											<span>
												{testStatus === "sent"
													? t("settings.imTestSent")
													: testStatus === "needs_inbound"
														? t("settings.imTestNeedsInbound")
														: t("settings.imTestFailed")}
											</span>
										</span>
									}
								/>
							</button>
						</Reveal>
					</div>

					<Reveal open={showQrFootnote} className="gui-im-reveal">
						<p className="gui-im-footnote">
							{basePlatform === "wechat" ? t("settings.imQrTrustedWechat") : t("settings.imQrTrustedFeishu")}
						</p>
					</Reveal>

					<Reveal open={basePlatform === "wechat" && channel.state === "waiting_scan" && Boolean(qrUrl)}>
						<div className="gui-im-card gui-edge-glow">{renderWechatQrBlock(channel)}</div>
					</Reveal>

					<Reveal open={Boolean(actionError)} className="gui-im-reveal">
						{lastActionErrorRef.current ? (
							<div className="gui-collab-error" role={actionError ? "alert" : undefined}>
								<Icon name="error-warning" className="h-4 w-4" />
								<span>{actionError ?? lastActionErrorRef.current}</span>
							</div>
						) : null}
					</Reveal>

					{renderPairingCard(channelPairings, lastDetailPairingRef)}

					<Reveal open={pairedIds.length > 0} className="gui-im-reveal">
						{(pairedIds.length > 0 ? pairedIds : lastPairedIdsRef.current).length > 0 ? (
							<section className="gui-im-section">
								<h3 className="gui-im-section-title">{t("settings.imPairedAccounts")}</h3>
								<div className="gui-im-card gui-edge-glow">
									{(pairedIds.length > 0 ? pairedIds : lastPairedIdsRef.current).map(senderId => {
										const displayName = pairedNames[senderId]?.trim();
										return (
											<div
												key={senderId}
												className="gui-im-row gui-im-row--compact"
												data-fresh={senderId === freshPairedId ? "true" : undefined}
											>
												{displayName ? (
													<div className="gui-im-paired-copy" title={senderId}>
														<span className="gui-im-paired-name">{displayName}</span>
														<span className="gui-im-paired-sub">{shortSenderId(senderId)}</span>
													</div>
												) : (
													<span className="gui-im-paired-id" title={senderId}>
														{shortSenderId(senderId)}
													</span>
												)}
												<button
													type="button"
													className="gui-btn gui-btn-sm gui-im-danger-btn"
													onClick={() => void revokePaired(channel.kind, senderId)}
												>
													{t("settings.imRemoveAccount")}
												</button>
											</div>
										);
									})}
								</div>
							</section>
						) : null}
					</Reveal>

					{fields.length > 0 ? (
						<Disclosure
							className="gui-im-card gui-edge-glow gui-im-disclosure-card"
							summary={t("settings.imUpdateCredentials")}
						>
							<div className="gui-im-disclosure-body">
								{fields.map(field => (
									<div key={field.key} className="gui-im-row">
										<span className="gui-im-row-label">{field.label()}</span>
										<div className="gui-im-row-control">
											<SecretInput
												ariaLabel={field.label()}
												secret={field.secret}
												value={configDraft[field.key] ?? ""}
												placeholder={
													typeof channel.config?.[field.key] === "string"
														? (channel.config[field.key] as string)
														: field.placeholder?.()
												}
												onChange={val => setConfigDraft(prev => ({ ...prev, [field.key]: val }))}
											/>
										</div>
									</div>
								))}
								<div className="gui-im-form-foot">
									<button
										type="button"
										className="gui-btn gui-btn-primary gui-btn-sm"
										disabled={busy || !canSubmitFields}
										onClick={() => void saveAndConnect(channel.kind)}
									>
										{busy ? t("settings.connecting") : t("settings.saveStart")}
									</button>
								</div>
							</div>
						</Disclosure>
					) : null}

					<div className="gui-im-card gui-edge-glow">
						<button
							type="button"
							className="gui-im-danger-row"
							data-im-channel-remove={isUnauthenticatedWechat ? "cancel" : "unlink"}
							disabled={busy}
							onClick={() => void unlinkChannel(channel.kind, isUnauthenticatedWechat)}
						>
							<Icon name={isUnauthenticatedWechat ? "close" : "delete-bin"} className="h-3.5 w-3.5" />
							<span>
								{isUnauthenticatedWechat ? t("settings.imCancelConnect") : t("settings.imRemoveChannel")}
							</span>
						</button>
					</div>
				</div>
			</div>
		);
	}

	// ── Level 2A: Platform Setup Sub-view ──
	if (view?.mode === "setup") {
		const isFeishuGroup = view.platform === "feishu-group";
		const isWechat = view.platform === "wechat";
		const targetKind = isFeishuGroup ? feishuEdition : view.platform;
		const guide = guideFor(view.platform, feishuEdition, feishuMode);
		const fields = channelFieldsFor(targetKind);
		const requiredFields = fields.filter(f => !f.optional);
		const optionalFields = fields.filter(f => f.optional);
		const wechatInfo = isWechat
			? (channels.find(c => c.kind === activeWechatSetupId) ?? channels.find(c => platformOfChannel(c) === "wechat"))
			: undefined;
		const canSubmit = requiredFields.every(f => (configDraft[f.key] ?? "").trim().length > 0);
		const regState = feishuReg?.status ?? (feishuRegBusy ? "starting" : null);
		const regQrCaption = feishuRegError
			? feishuRegError
			: regState === "domain_switched"
				? t("settings.imFeishuQrSwitchedLark")
				: regState === "connected"
					? t("settings.imFeishuQrConnected")
					: regState === "expired"
						? t("settings.imFeishuQrExpired")
						: regState === "denied"
							? t("settings.imFeishuQrDenied")
							: regState === "error"
								? (feishuReg?.error ?? t("settings.connectFailed"))
								: feishuEdition === "lark"
									? t("settings.imFeishuQrCaptionLark")
									: t("settings.imFeishuQrCaption");
		const regNeedsRefresh =
			Boolean(feishuRegError) || regState === "expired" || regState === "denied" || regState === "error";

		return (
			<div className="gui-im-mgr">
				<div key={`setup:${view.platform}`} className="gui-im-view" data-dir={navDir}>
					<button type="button" className="gui-im-back" onClick={goBack}>
						<Icon name="arrow-left-s" className="h-4 w-4" />
						<span>{channelLabel(view.platform, plugins)}</span>
					</button>

					<div className="gui-im-hero">
						<ChannelBrandIcon kind={isFeishuGroup ? feishuEdition : view.platform} />
						<div className="gui-im-guide">
							<ol className="gui-im-steps">
								{guide.steps.map(step => (
									<li key={step}>{step}</li>
								))}
							</ol>
							{guide.consoleUrl ? (
								<div className="gui-im-guide-links">
									<button
										type="button"
										className="gui-im-link-btn"
										onClick={() => openExternalUrl(guide.consoleUrl!)}
									>
										<Icon name="external-link" className="h-3 w-3" />
										<span>{t("settings.imOpenConsoleWithName", { name: guide.consoleLabel ?? "" })}</span>
									</button>
									{isFeishuGroup && feishuMode === "manual" ? (
										<button type="button" className="gui-im-link-btn" onClick={() => void copyFeishuScopes()}>
											<IconSwap
												swapped={copiedScopes}
												primary={<Icon name="file-copy" className="h-3 w-3" />}
												secondary={<Icon name="check" className="h-3 w-3" />}
											/>
											<span>
												{copiedScopes ? t("settings.imFeishuCopied") : t("settings.imFeishuCopyScopes")}
											</span>
										</button>
									) : null}
								</div>
							) : null}
						</div>
					</div>

					<div className="gui-im-card gui-edge-glow">
						<div className="gui-im-row">
							<span className="gui-im-row-label">{t("settings.imAccountLabel")}</span>
							<div className="gui-im-row-control">
								<input
									className="gui-im-input"
									type="text"
									aria-label={t("settings.imAccountLabel")}
									value={labelDraft}
									placeholder={t("settings.imAccountLabelPlaceholder")}
									onChange={e => setLabelDraft(e.target.value)}
									autoComplete="off"
								/>
							</div>
						</div>
						{!fixedBotId && bots.length > 0 ? (
							<div className="gui-im-row">
								<span className="gui-im-row-label">{t("settings.imTargetBotLabel")}</span>
								<div className="gui-im-row-control">
									<GuiSelect
										ariaLabel={t("settings.imTargetBotLabel")}
										value={selectedBotId}
										options={botOptions}
										onChange={setSelectedBotId}
									/>
								</div>
							</div>
						) : fixedBotId ? (
							<div className="gui-im-row">
								<span className="gui-im-row-label">{t("settings.imTargetBotLabel")}</span>
								<div className="gui-im-row-control">
									<span className="gui-im-static-val">{fixedBotName ?? fixedBotId}</span>
								</div>
							</div>
						) : null}

						{isFeishuGroup ? (
							<>
								<div className="gui-im-row">
									<span className="gui-im-row-label">{t("settings.imFeishuEdition")}</span>
									<div className="gui-im-row-control">
										<Segmented<FeishuEdition>
											ariaLabel={t("settings.imFeishuEdition")}
											value={feishuEdition}
											options={[
												{ value: "feishu", label: t("settings.imPlatformFeishu") },
												{ value: "lark", label: "Lark" },
											]}
											onChange={setFeishuEdition}
										/>
									</div>
								</div>
								<div className="gui-im-row">
									<span className="gui-im-row-label">{t("settings.imFeishuConnectMode")}</span>
									<div className="gui-im-row-control">
										<Segmented<FeishuMode>
											ariaLabel={t("settings.imFeishuConnectMode")}
											value={feishuMode}
											options={[
												{ value: "qr", label: t("settings.imFeishuModeQr") },
												{ value: "manual", label: t("settings.imFeishuModeManual") },
											]}
											onChange={setFeishuMode}
										/>
									</div>
								</div>
							</>
						) : null}

						{isWechat ? renderWechatQrBlock(wechatInfo) : null}

						{isFeishuGroup ? (
							<>
								<Reveal open={feishuMode === "qr"}>
									<div className="gui-im-qr-section">
										<div
											className="gui-im-qr-frame"
											data-state={
												regNeedsRefresh
													? "error"
													: regState === "connected"
														? "connected"
														: feishuReg?.qrUrl
															? "ready"
															: "starting"
											}
										>
											{regState === "connected" ? (
												<div className="gui-im-qr-done">
													<Icon name="check" className="h-9 w-9" />
												</div>
											) : feishuReg?.qrUrl && !regNeedsRefresh ? (
												<img
													className="gui-im-qr-img"
													src={channelQrSrc(feishuReg.qrUrl)}
													alt={t("settings.imFeishuQrCaption")}
												/>
											) : (
												<span className="gui-im-qr-shimmer" aria-hidden="true" />
											)}
										</div>
										<p className="gui-im-qr-caption" data-error={regNeedsRefresh ? "true" : undefined}>
											{regQrCaption}
										</p>
										<div className="gui-im-qr-actions">
											{feishuReg?.qrUrl && !regNeedsRefresh ? (
												<button
													type="button"
													className="gui-btn gui-btn-sm"
													onClick={() => openExternalUrl(feishuReg.qrUrl!)}
												>
													<Icon name="external-link" className="h-3 w-3" />
													<span>{t("settings.imFeishuOpenInBrowser")}</span>
												</button>
											) : null}
											{regNeedsRefresh ? (
												<button
													type="button"
													className="gui-btn gui-btn-primary gui-btn-sm"
													disabled={feishuRegBusy}
													onClick={() => void startFeishuQr(feishuEdition)}
												>
													<Icon name="refresh" className="h-3 w-3" />
													<span>{t("settings.imRefreshQr")}</span>
												</button>
											) : null}
										</div>
									</div>
								</Reveal>
								<Reveal open={feishuMode === "manual"}>
									<div className="gui-im-fields-body">
										{requiredFields.map(field => (
											<div key={field.key} className="gui-im-row">
												<span className="gui-im-row-label">{field.label()}</span>
												<div className="gui-im-row-control">
													<SecretInput
														ariaLabel={field.label()}
														secret={field.secret}
														value={configDraft[field.key] ?? ""}
														placeholder={field.placeholder?.()}
														onChange={val => setConfigDraft(prev => ({ ...prev, [field.key]: val }))}
													/>
												</div>
											</div>
										))}
										{optionalFields.length > 0 ? (
											<Disclosure className="gui-im-advanced" summary={t("settings.imAdvancedOptions")}>
												<div className="gui-im-advanced-body">
													{optionalFields.map(field => (
														<div key={field.key} className="gui-im-row">
															<span className="gui-im-row-label">{field.label()}</span>
															<div className="gui-im-row-control">
																<SecretInput
																	ariaLabel={field.label()}
																	secret={field.secret}
																	value={configDraft[field.key] ?? ""}
																	placeholder={field.placeholder?.()}
																	onChange={val =>
																		setConfigDraft(prev => ({ ...prev, [field.key]: val }))
																	}
																/>
															</div>
														</div>
													))}
												</div>
											</Disclosure>
										) : null}
										<div className="gui-im-form-foot">
											{actionError ? <span className="gui-im-form-err">{actionError}</span> : <span />}
											<button
												type="button"
												className="gui-btn gui-btn-primary gui-btn-sm"
												disabled={busy || !canSubmit}
												onClick={() => void saveAndConnect(targetKind)}
											>
												{busy ? t("settings.connecting") : t("settings.connect")}
											</button>
										</div>
									</div>
								</Reveal>
							</>
						) : !isWechat ? (
							<div className="gui-im-fields-body">
								{requiredFields.map(field => (
									<div key={field.key} className="gui-im-row">
										<span className="gui-im-row-label">{field.label()}</span>
										<div className="gui-im-row-control">
											<SecretInput
												ariaLabel={field.label()}
												secret={field.secret}
												value={configDraft[field.key] ?? ""}
												placeholder={field.placeholder?.()}
												onChange={val => setConfigDraft(prev => ({ ...prev, [field.key]: val }))}
											/>
										</div>
									</div>
								))}
								{optionalFields.length > 0 ? (
									<Disclosure className="gui-im-advanced" summary={t("settings.imAdvancedOptions")}>
										<div className="gui-im-advanced-body">
											{optionalFields.map(field => (
												<div key={field.key} className="gui-im-row">
													<span className="gui-im-row-label">{field.label()}</span>
													<div className="gui-im-row-control">
														<SecretInput
															ariaLabel={field.label()}
															secret={field.secret}
															value={configDraft[field.key] ?? ""}
															placeholder={field.placeholder?.()}
															onChange={val => setConfigDraft(prev => ({ ...prev, [field.key]: val }))}
														/>
													</div>
												</div>
											))}
										</div>
									</Disclosure>
								) : null}
								<div className="gui-im-form-foot">
									{actionError ? <span className="gui-im-form-err">{actionError}</span> : <span />}
									<button
										type="button"
										className="gui-btn gui-btn-primary gui-btn-sm"
										disabled={busy || !canSubmit}
										onClick={() => void saveAndConnect(targetKind)}
									>
										{busy ? t("settings.connecting") : t("settings.connect")}
									</button>
								</div>
							</div>
						) : null}
					</div>

					{isWechat && optionalFields.length > 0 ? (
						<Disclosure
							className="gui-im-card gui-edge-glow gui-im-disclosure-card"
							summary={t("settings.imAdvancedOptions")}
						>
							<div className="gui-im-disclosure-body">
								{optionalFields.map(field => (
									<div key={field.key} className="gui-im-row">
										<span className="gui-im-row-label">{field.label()}</span>
										<div className="gui-im-row-control">
											<SecretInput
												ariaLabel={field.label()}
												secret={field.secret}
												value={configDraft[field.key] ?? ""}
												placeholder={field.placeholder?.()}
												onChange={val => setConfigDraft(prev => ({ ...prev, [field.key]: val }))}
											/>
										</div>
									</div>
								))}
								<div className="gui-im-form-foot">
									{actionError ? <span className="gui-im-form-err">{actionError}</span> : <span />}
									<button
										type="button"
										className="gui-btn gui-btn-primary gui-btn-sm"
										disabled={busy}
										onClick={() => void saveAndConnect(activeWechatSetupId)}
									>
										{busy ? t("settings.connecting") : t("settings.saveStart")}
									</button>
								</div>
							</div>
						</Disclosure>
					) : null}
				</div>
			</div>
		);
	}

	// ── Level 1: Overview (Master) ──
	const isPushOnly = (c: ChannelInfo): boolean => {
		const base = platformOfChannel(c);
		const plugin = plugins?.find(p => p.kind === c.kind || p.kind === base);
		return (c.capability ?? plugin?.capability) === "push-only";
	};
	const activeChannels = channels.filter(c => !isPushOnly(c) && hasSavedConfig(c));
	const boundHereChannels = fixedBotId ? activeChannels.filter(c => c.botId === fixedBotId) : [];
	const otherActiveChannels = fixedBotId ? activeChannels.filter(c => c.botId !== fixedBotId) : [];
	if (activeChannels.length > 0) lastActiveChannelsRef.current = activeChannels;
	if (boundHereChannels.length > 0) lastBoundChannelsRef.current = boundHereChannels;
	if (otherActiveChannels.length > 0) lastOtherChannelsRef.current = otherActiveChannels;
	const shownActiveChannels = activeChannels.length > 0 ? activeChannels : lastActiveChannelsRef.current;
	const shownBoundChannels = boundHereChannels.length > 0 ? boundHereChannels : lastBoundChannelsRef.current;
	const shownOtherChannels = otherActiveChannels.length > 0 ? otherActiveChannels : lastOtherChannelsRef.current;
	const pushOnlyChannels = channels.filter(c => isPushOnly(c));
	const extraChatPlatforms = Array.from(
		new Set(
			channels
				.filter(c => !isPushOnly(c))
				.map(c => platformOfChannel(c))
				.filter(p => p !== "feishu" && p !== "lark" && !CHAT_PLATFORM_ORDER.includes(p)),
		),
	);
	const platformEntries: PlatformEntryId[] = [...CHAT_PLATFORM_ORDER, ...extraChatPlatforms];

	const countForPlatform = (entry: PlatformEntryId): number => {
		if (entry === "feishu-group") {
			return activeChannels.filter(c => {
				const p = platformOfChannel(c);
				return p === "feishu" || p === "lark";
			}).length;
		}
		return activeChannels.filter(c => platformOfChannel(c) === entry).length;
	};

	const renderGlobalAccountRow = (c: ChannelInfo): ReactNode => {
		const base = platformOfChannel(c);
		const displayName = accountDisplayName(c, plugins);
		const baseName = channelLabel(base, plugins);
		const showPlatformSub = Boolean(c.label?.trim());
		const owner = botNameOf(c.botId);
		const waiting = pairing.filter(p => p.kind === c.kind).length;
		return (
			<div key={c.kind} className="gui-im-connected-item">
				<button type="button" className="gui-im-connected-row" onClick={() => openDetail(c.kind)}>
					<ChannelBrandIcon kind={c.kind} />
					<span className="gui-im-connected-copy">
						<span className="gui-im-connected-name">{displayName}</span>
						<span className="gui-im-connected-status">
							<span className="gui-im-status-dot" data-state={statusDotTone(c.state)} />
							<span>
								{[
									showPlatformSub ? baseName : null,
									localizedChannelState(c),
									bots.length === 0 && owner ? t("settings.imTalksToBot", { bot: owner }) : null,
								]
									.filter(Boolean)
									.join(" · ")}
							</span>
						</span>
					</span>
					{waiting > 0 ? <span className="gui-im-pairing-count">{waiting}</span> : null}
				</button>
				{bots.length > 0 ? (
					<div className="gui-im-connected-bind">
						<GuiSelect
							ariaLabel={`${displayName} · ${t("settings.imTargetBotLabel")}`}
							value={c.botId ?? ""}
							options={botOptions}
							disabled={busy}
							onChange={next => void bindBot(c.kind, next)}
						/>
					</div>
				) : null}
				<button
					type="button"
					className="gui-im-connected-chevron"
					aria-label={displayName}
					onClick={() => openDetail(c.kind)}
				>
					<Icon name="arrow-right-s" className="h-4 w-4 text-[var(--color-text-faint)]" />
				</button>
			</div>
		);
	};

	const renderBotAccountRow = (c: ChannelInfo, isBoundHere: boolean): ReactNode => {
		const base = platformOfChannel(c);
		const displayName = accountDisplayName(c, plugins);
		const baseName = channelLabel(base, plugins);
		const owner = botNameOf(c.botId);
		const waiting = pairing.filter(p => p.kind === c.kind).length;
		const statusSub = isBoundHere
			? [c.label?.trim() ? baseName : null, localizedChannelState(c)].filter(Boolean).join(" · ")
			: [
					c.label?.trim() ? baseName : null,
					c.botId ? t("settings.imCurrentOwner", { bot: owner ?? c.botId }) : t("settings.imUnbound"),
				]
					.filter(Boolean)
					.join(" · ");
		return (
			<div key={c.kind} className="gui-im-connected-item">
				<button type="button" className="gui-im-connected-row" onClick={() => openDetail(c.kind)}>
					<ChannelBrandIcon kind={c.kind} />
					<span className="gui-im-connected-copy">
						<span className="gui-im-connected-name">{displayName}</span>
						<span className="gui-im-connected-status">
							<span className="gui-im-status-dot" data-state={statusDotTone(c.state)} />
							<span>{statusSub}</span>
						</span>
					</span>
					{waiting > 0 ? <span className="gui-im-pairing-count">{waiting}</span> : null}
				</button>
				{!isBoundHere && fixedBotId ? (
					<button
						type="button"
						className="gui-im-quick-bind-btn"
						disabled={busy}
						onClick={() => void bindBot(c.kind, fixedBotId)}
					>
						{c.botId ? t("settings.imSwitchToThisBot") : t("settings.imBindToThisBot")}
					</button>
				) : (
					<button
						type="button"
						className="gui-im-connected-chevron"
						aria-label={displayName}
						onClick={() => openDetail(c.kind)}
					>
						<Icon name="arrow-right-s" className="h-4 w-4 text-[var(--color-text-faint)]" />
					</button>
				)}
			</div>
		);
	};

	return (
		<div className="gui-im-mgr">
			<div key="overview" className="gui-im-view" data-dir={navDir}>
				{renderPairingCard(mergedPairing, lastOverviewPairingRef)}

				{fixedBotId ? (
					<>
						<Reveal open={boundHereChannels.length > 0} className="gui-im-reveal">
							{shownBoundChannels.length > 0 ? (
								<section className="gui-im-section">
									<h3 className="gui-im-section-title">{t("settings.imBoundToThisBot")}</h3>
									<div className="gui-im-card gui-edge-glow">
										{shownBoundChannels.map(c => renderBotAccountRow(c, true))}
									</div>
								</section>
							) : null}
						</Reveal>

						<Reveal open={otherActiveChannels.length > 0} className="gui-im-reveal">
							{shownOtherChannels.length > 0 ? (
								<section className="gui-im-section">
									<h3 className="gui-im-section-title">{t("settings.imOtherAccounts")}</h3>
									<div className="gui-im-card gui-edge-glow">
										{shownOtherChannels.map(c => renderBotAccountRow(c, false))}
									</div>
								</section>
							) : null}
						</Reveal>
					</>
				) : (
					<Reveal open={activeChannels.length > 0} className="gui-im-reveal">
						{shownActiveChannels.length > 0 ? (
							<section className="gui-im-section">
								<h3 className="gui-im-section-title">{t("settings.imAllAccountsSection")}</h3>
								<div className="gui-im-card gui-edge-glow">
									{shownActiveChannels.map(c => renderGlobalAccountRow(c))}
								</div>
							</section>
						) : null}
					</Reveal>
				)}

				<section className="gui-im-section">
					<h3 className="gui-im-section-title">
						{activeChannels.length > 0 ? t("settings.imAddPlatform") : t("settings.imChoosePlatform")}
					</h3>
					<div className="gui-im-platform-grid">
						{platformEntries.map(entry => {
							const added = countForPlatform(entry);
							const brandKind = entry === "feishu-group" ? "feishu" : entry;
							const label = channelLabel(entry, plugins);
							const isQrFirst = entry === "wechat" || entry === "feishu-group";
							const onTileClick = (): void => {
								openSetup(entry, added > 0);
							};
							return (
								<div
									key={entry}
									className="gui-im-platform-tile gui-edge-glow"
									data-connected={added > 0 ? "true" : undefined}
								>
									<button type="button" className="gui-im-platform-main" onClick={onTileClick}>
										<ChannelBrandIcon kind={brandKind} size="sm" />
										<span className="gui-im-platform-copy">
											<span className="gui-im-platform-name">{label}</span>
											{added > 0 ? (
												<span className="gui-im-platform-meta">
													{t("settings.imPlatformAddedCount", { count: added })}
												</span>
											) : isQrFirst ? (
												<span className="gui-im-platform-meta">{t("settings.imPlatformQrHint")}</span>
											) : null}
										</span>
									</button>
									<button type="button" className="gui-im-platform-btn" onClick={onTileClick}>
										{added > 0 ? t("settings.imAddAccount") : t("settings.connect")}
									</button>
								</div>
							);
						})}
					</div>
				</section>

				{pushOnlyChannels.length > 0 ? (
					<section className="gui-im-section">
						<h3 className="gui-im-section-title">{t("settings.imPushOnlySection")}</h3>
						<div className="gui-im-platform-grid">
							{pushOnlyChannels.map(c => {
								const active = hasSavedConfig(c);
								const label = channelLabel(c.kind, plugins);
								return (
									<div
										key={c.kind}
										className="gui-im-platform-tile gui-edge-glow"
										data-connected={active ? "true" : undefined}
									>
										<button
											type="button"
											className="gui-im-platform-main"
											onClick={() => (active ? openDetail(c.kind) : openSetup(c.kind))}
										>
											<ChannelBrandIcon kind={c.kind} size="sm" />
											<span className="gui-im-platform-copy">
												<span className="gui-im-platform-name">{label}</span>
												<span className="gui-im-platform-meta">{t("Push-only")}</span>
											</span>
										</button>
										<button
											type="button"
											className="gui-im-platform-btn"
											onClick={() => (active ? openDetail(c.kind) : openSetup(c.kind))}
										>
											{active ? t("settings.imManage") : t("settings.connect")}
										</button>
									</div>
								);
							})}
						</div>
					</section>
				) : null}

				{showPluginsFooter ? (
					<Disclosure
						className="gui-collab-plugins"
						summary={
							<>
								<span>{t("settings.channelPlugins")}</span>
								<span className="gui-collab-plugin-count">{plugins?.length ?? 0}</span>
							</>
						}
					>
						<div className="gui-collab-plugin-body">
							<button
								type="button"
								className="gui-btn gui-btn-sm"
								disabled={reloadingPlugins}
								onClick={() => void reloadPlugins().catch(() => {})}
							>
								<Icon name="refresh" className={`h-3 w-3${reloadingPlugins ? " animate-spin" : ""}`} />
								<span>{reloadingPlugins ? t("settings.loading") : t("settings.reloadPlugins")}</span>
							</button>
							<div className="gui-collab-plugin-list">
								{(plugins ?? []).map(plugin => (
									<span key={plugin.kind} title={plugin.origin}>
										{plugin.label}
									</span>
								))}
								{(plugins ?? []).length === 0 ? (
									<span className="gui-collab-no-plugins">{t("settings.noPlugins")}</span>
								) : null}
							</div>
						</div>
					</Disclosure>
				) : null}
			</div>
		</div>
	);
}
