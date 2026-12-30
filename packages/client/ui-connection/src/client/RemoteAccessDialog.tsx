import type { RpcClient } from "@musepi/client-core";
import { fmtDuration, t } from "@musepi/client-core";
import { openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { ensureDeferredDesktopCss } from "@musepi/client-core/src/lib/lazy-css";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { QrCode } from "@musepi/client-core/src/lib/qrcode";
import { SlotComponentHost } from "@musepi/client-core/src/lib/slot-host-engine";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { DialogFrame, Disclosure, Icon } from "@musepi/client-ui-primitives";
import { ScrollEdgeBlur } from "@musepi/client-ui-primitives/src/client/ScrollEdgeBlur";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ImChannelsManager } from "./ImChannelsManager";
import { type PortalPointerState, type SignalPortalMode, SignalPortalOrb } from "./SignalPortalOrb";

type ShareScope = "workspace" | "session";
type ExposureHealth = "unavailable" | "starting" | "ready" | "degraded" | "stopped";

interface RemoteAccessGuest {
	name: string;
	role: string;
	readOnly: boolean;
}

interface ShareEnd {
	exposure: string;
	health: ExposureHealth;
	at: string;
	reason: string;
	detail?: string;
	hint?: string;
}

interface RemoteAccessInfo {
	hosting: boolean;
	mode?: ShareScope;
	sessionId?: string | null;
	exposure?: string;
	/** Live exposure status from the daemon; `degraded` invalidates the link. */
	health?: { health: ExposureHealth; detail?: string } | null;
	link?: string;
	webLink?: string;

	participants?: RemoteAccessGuest[];
	/** Device-directory rows (presence only here; the devices slot owns the
	 *  list UI). Non-empty hides the participants chips below — same peers,
	 *  two lists was the redundancy. */
	devices?: unknown[];
	/** Wall-clock end of a time-limited share; absent when it runs until stopped. */
	expiresAt?: number;
	lastEnd?: ShareEnd;
	/** A configuration value made part of the share unusable (e.g. collab.webUrl). */
	warning?: string;
}

interface ExposureCapabilities {
	peerInstall: boolean;
	publicExposure: boolean;
	stableUrl: boolean;
	thirdParty: boolean;
}

interface ExposureInstallHint {
	url: string;
	commands: Partial<Record<string, string>>;
	note?: string;
}

interface ExposureOption {
	id: string;
	label: string;
	health: ExposureHealth;
	authState?: "authenticated" | "needs_login" | "anonymous";
	accountLabel?: string;
	detail?: string;
	hint?: string;
	install?: ExposureInstallHint;
	installable?: boolean;
	managedBinary?: boolean;
	capabilities?: ExposureCapabilities;
}

interface ExposuresInfo {
	default: string;
	exposures: ExposureOption[];
}

interface ChannelInfo {
	kind: string;
	state: string;
}

interface GatewayGrantRow {
	id: string;
	name: string;
	scope: "owner" | "viewer";
	online?: boolean;
	revoked?: boolean;
	platform?: string;
	browser?: string;
	expiresAt?: number;
}

const PLATFORM_NAMES: Record<string, string> = {
	darwin: "macOS",
	linux: "Linux",
	win32: "Windows",
};

function drawQr(canvas: HTMLCanvasElement, text: string): void {
	const qr = QrCode.encodeText(text, "M");
	const scale = 6;
	const quiet = 4;
	const size = (qr.size + quiet * 2) * scale;
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	ctx.fillStyle = "#ffffff";
	ctx.fillRect(0, 0, size, size);
	ctx.fillStyle = "#111111";
	for (let y = 0; y < qr.size; y++) {
		for (let x = 0; x < qr.size; x++) {
			if (qr.module(x, y)) ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
		}
	}
}

function exposureIconName(id: string): "computer" | "cloud" | "shield-check" | "global" {
	switch (id) {
		case "lan":
			return "computer";
		case "cloudflared":
			return "cloud";
		case "tailscale":
			return "shield-check";
		default:
			return "global";
	}
}

export function RemoteAccessDialog({
	rpc,
	sessionId,
	sessionTitle,
	initialScope = "workspace",
	open,
	onClose,
	onOpenDisclaimer,
}: {
	rpc: RpcClient | null;
	sessionId: string | null;
	sessionTitle: string | null;
	/** Scope this entrance belongs to: the session menu shares one session, the environment rail the workspace. */
	initialScope?: ShareScope;
	open: boolean;
	onClose(): void;
	onOpenDisclaimer(): void;
}): ReactNode {
	if (open) ensureDeferredDesktopCss();
	const [info, setInfo] = useState<RemoteAccessInfo | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [errorAction, setErrorAction] = useState<"start" | "pair" | "stop">("start");
	const [copied, setCopied] = useState(false);
	const [copiedPairLink, setCopiedPairLink] = useState(false);
	const { confirm } = useConfirm();
	const qrRef = useRef<HTMLCanvasElement | null>(null);
	const [webLink, setWebLink] = useState<string | null>(null);
	const [exposures, setExposures] = useState<ExposureOption[] | null>(null);
	const [exposureId, setExposureId] = useState<string | null>(null);
	const [exposuresError, setExposuresError] = useState(false);
	const [exposuresLoading, setExposuresLoading] = useState(false);
	const [pairCode, setPairCode] = useState<string | null>(null);
	const [pairHost, setPairHost] = useState<string | null>(null);
	const [pairCodeExpiresAt, setPairCodeExpiresAt] = useState<number | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const [copiedView, setCopiedView] = useState(false);
	const [connectedChannelCount, setConnectedChannelCount] = useState(0);
	const [activeTab, setActiveTab] = useState<"devices" | "channels">("devices");
	const portalPointerRef = useRef<PortalPointerState>({ x: 0, y: 0, active: false });
	const [pulseNonce, setPulseNonce] = useState(0);
	const autoMintedLinkRef = useRef<string | null>(null);
	const [tailscaleAuthBusy, setTailscaleAuthBusy] = useState(false);
	const [tailscaleAuthPending, setTailscaleAuthPending] = useState(false);
	const [tailscaleAuthError, setTailscaleAuthError] = useState<string | null>(null);
	const [cfConfigOpen, setCfConfigOpen] = useState(false);
	const [cfHostname, setCfHostname] = useState("");
	const [cfToken, setCfToken] = useState("");
	const [cfBusy, setCfBusy] = useState(false);
	const [cfNotice, setCfNotice] = useState<string | null>(null);
	const [cpolarToken, setCpolarToken] = useState("");
	const [cpolarBusy, setCpolarBusy] = useState(false);
	const [cpolarNotice, setCpolarNotice] = useState<string | null>(null);
	const [ngrokToken, setNgrokToken] = useState("");
	const [ngrokBusy, setNgrokBusy] = useState(false);
	const [ngrokNotice, setNgrokNotice] = useState<string | null>(null);
	const [installingExposure, setInstallingExposure] = useState<string | null>(null);
	const [installError, setInstallError] = useState<string | null>(null);
	const [grants, setGrants] = useState<GatewayGrantRow[]>([]);
	const [grantName, setGrantName] = useState("");
	const [grantScope, setGrantScope] = useState<"viewer" | "owner">("viewer");
	const [grantBusy, setGrantBusy] = useState(false);
	const [grantError, setGrantError] = useState<string | null>(null);
	const [newGrantToken, setNewGrantToken] = useState<string | null>(null);
	const [copiedGrantToken, setCopiedGrantToken] = useState(false);

	const refreshGrants = useCallback(async (): Promise<void> => {
		if (!rpc) {
			setGrants([]);
			return;
		}
		try {
			const res = await rpc.request<{ grants?: GatewayGrantRow[] }>("remote-access.grant.list", {});
			setGrants(Array.isArray(res?.grants) ? res.grants : []);
		} catch {
			// Older daemons / test stubs may omit the grant RPC.
			setGrants([]);
		}
	}, [rpc]);

	const refreshChannelCount = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const list = await rpc.request<ChannelInfo[]>("channels.list", {});
			setConnectedChannelCount(
				list.filter(c => c.state === "connected" || c.state === "connecting" || c.state === "waiting_scan").length,
			);
		} catch {
			// leave badge unchanged on transient failure
		}
	}, [rpc]);

	const refresh = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const st = await rpc.request<RemoteAccessInfo>("remote-access.status", {});
			setInfo(st);
			// A degraded exposure has already lost its link; showing the old QR
			// would invite peers into a dead room until the teardown lands.
			const live = st.hosting && st.health?.health !== "degraded";
			setWebLink(live && st.webLink ? st.webLink : null);
		} catch {
			setInfo({ hosting: false });
			setWebLink(null);
		}
	}, [rpc]);

	const refreshExposures = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		setExposuresLoading(true);
		try {
			const res = await rpc.request<ExposuresInfo>("collab.exposures", {});
			setExposures(res.exposures);
			setExposuresError(false);
			setExposureId(current => {
				if (current && res.exposures.some(entry => entry.id === current)) return current;
				const preferred =
					res.exposures.find(entry => entry.id === "lan" && entry.health === "ready") ??
					res.exposures.find(entry => entry.id === res.default && entry.health !== "unavailable") ??
					res.exposures.find(entry => entry.health === "ready") ??
					res.exposures[0];
				return preferred?.id ?? null;
			});
		} catch {
			setExposuresError(true);
		} finally {
			setExposuresLoading(false);
		}
	}, [rpc]);

	useEffect(() => {
		if (!open) return;
		// Drop the previous visit's answer before the first status round-trip:
		// a share that ended while the panel was closed must not flash its old
		// QR or link for a frame.
		setInfo(null);
		setWebLink(null);
		setError(null);
		setErrorAction("start");
		setPairCode(null);
		setPairHost(null);
		setPairCodeExpiresAt(null);
		autoMintedLinkRef.current = null;
		setTailscaleAuthPending(false);
		setTailscaleAuthError(null);
		setCfConfigOpen(false);
		setCfNotice(null);
		setCpolarNotice(null);
		setNgrokNotice(null);
		setInstallingExposure(null);
		setInstallError(null);
		setGrantError(null);
		setNewGrantToken(null);
		setActiveTab("devices");
		void refresh();
		void refreshExposures();
		void refreshChannelCount();
		void refreshGrants();
	}, [open, initialScope, refresh, refreshExposures, refreshChannelCount, refreshGrants]);

	useEffect(() => {
		if (webLink && qrRef.current) drawQr(qrRef.current, webLink);
	}, [webLink]);

	// The share panel is the only place that answers "did the phone connect?".
	// The status RPC is cheap; polling only while this dialog is open and
	// hosting keeps an idle share honest without a background timer.
	useEffect(() => {
		if (!open || info?.hosting !== true || !rpc) return;
		const timer = window.setInterval(() => void refresh(), 3000);
		return () => window.clearInterval(timer);
	}, [open, info?.hosting, rpc, refresh]);

	const shareExpiresAt = info?.hosting === true ? (info.expiresAt ?? null) : null;
	useEffect(() => {
		// One ticker for every countdown the panel shows (pair code, share TTL);
		// both are wall-clock deadlines, so a single second step keeps them live.
		if (pairCodeExpiresAt === null && shareExpiresAt === null) return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [pairCodeExpiresAt, shareExpiresAt]);

	const genPairCode = useCallback(
		async (silent = false): Promise<void> => {
			if (!rpc) return;
			try {
				const res = await rpc.request<{ code: string; expiresInSeconds: number; lanHost?: string | null }>(
					"remote-access.pair.generate",
					{},
				);
				setPairCode(res.code);
				setPairHost(res.lanHost ?? null);
				setPairCodeExpiresAt(Date.now() + res.expiresInSeconds * 1000);
				setNow(Date.now());
			} catch (err) {
				// A code the phone cannot resolve is worse than no code: say why the
				// LAN endpoint is unavailable instead of leaving an empty slot.
				setPairCode(null);
				setPairHost(null);
				setPairCodeExpiresAt(null);
				if (!silent) {
					setErrorAction("pair");
					setError(err instanceof Error ? err.message : String(err));
				}
			}
		},
		[rpc],
	);

	const startShare = async (overrideExposureId?: string): Promise<void> => {
		const targetExposure = overrideExposureId ?? exposureId;
		if (!rpc || busy || targetExposure === null || (initialScope === "session" && !sessionId)) return;
		if (overrideExposureId && overrideExposureId !== exposureId) {
			setExposureId(overrideExposureId);
		}
		setBusy(true);
		setError(null);
		try {
			const res = await rpc.request<RemoteAccessInfo>("remote-access.start", {
				mode: initialScope,
				exposure: targetExposure,
				...(initialScope === "session" && sessionId !== null ? { sessionId } : {}),
			});
			setInfo({ ...res, hosting: true });
			setWebLink(res.webLink ?? null);
			// A code minted for the previous share was cleared server-side.
			setPairCode(null);
			setPairHost(null);
			setPairCodeExpiresAt(null);
			autoMintedLinkRef.current = null;
		} catch (err) {
			setErrorAction("start");
			setError(err instanceof Error ? err.message : String(err));
			// A start failure often means the transport's prerequisite vanished
			// after the probe; re-probe so its install card appears.
			void refreshExposures();
		} finally {
			setBusy(false);
		}
	};

	const stopShare = async (): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		try {
			await rpc.request("remote-access.stop", {});
			await refresh();
			setPairCode(null);
			setPairHost(null);
			setPairCodeExpiresAt(null);
		} catch (err) {
			setErrorAction("stop");
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const copyLink = async (): Promise<void> => {
		if (!webLink) return;
		try {
			await navigator.clipboard.writeText(webLink);
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch (err) {
			setErrorAction("pair");
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	const copyComputerPairLink = async (): Promise<void> => {
		// Never feed URLs containing `#<secret>` fragments into `encodePairLink`
		// (normalizeRemoteHostUrl rejects fragments). Emit a `musepi://connect?link=`
		// deep link so mobile and desktop scanners decode it cleanly.
		const target = info?.link || webLink;
		if (!target) return;
		try {
			const deepLink = `musepi://connect?link=${encodeURIComponent(target)}`;
			await navigator.clipboard.writeText(deepLink);
			setCopiedPairLink(true);
			setTimeout(() => setCopiedPairLink(false), 1800);
		} catch (err) {
			setErrorAction("pair");
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	const createGatewayGrant = async (): Promise<void> => {
		const trimmed = grantName.trim();
		if (!rpc || grantBusy || !trimmed) return;
		setGrantBusy(true);
		setGrantError(null);
		setNewGrantToken(null);
		try {
			const res = await rpc.request<{ grant: GatewayGrantRow; token: string }>("remote-access.grant.create", {
				name: trimmed,
				scope: grantScope,
			});
			setNewGrantToken(res.token);
			setGrantName("");
			await refreshGrants();
		} catch (err) {
			setGrantError(err instanceof Error ? err.message : String(err));
		} finally {
			setGrantBusy(false);
		}
	};

	const revokeGatewayGrant = async (grant: GatewayGrantRow): Promise<void> => {
		if (!rpc || grantBusy || grant.revoked) return;
		const accepted = await confirm(t("settings.revokeDeviceAction"), t("settings.revokeDeviceAction"), {
			body: `${grant.name} (${grant.scope})`,
			destructive: true,
		});
		if (!accepted) return;
		setGrantBusy(true);
		setGrantError(null);
		try {
			const res = await rpc.request<{ grants?: GatewayGrantRow[] }>("remote-access.grant.revoke", {
				grantId: grant.id,
			});
			if (Array.isArray(res?.grants)) setGrants(res.grants);
			else await refreshGrants();
		} catch (err) {
			setGrantError(err instanceof Error ? err.message : String(err));
		} finally {
			setGrantBusy(false);
		}
	};

	const copyGrantToken = async (): Promise<void> => {
		if (!newGrantToken) return;
		try {
			await navigator.clipboard.writeText(newGrantToken);
			setCopiedGrantToken(true);
			setTimeout(() => setCopiedGrantToken(false), 1500);
		} catch (err) {
			setGrantError(err instanceof Error ? err.message : String(err));
		}
	};

	const channelFields: Record<string, { key: string; label: string; secret: boolean; optional?: boolean }[]> = {
		discord: [
			{ key: "token", label: t("Bot token"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		wechat: [
			{ key: "token", label: t("Token (optional — QR login if empty)"), secret: true, optional: true },
			{ key: "verifyCode", label: t("Phone PIN (when WeChat asks)"), secret: false, optional: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
		"huawei-today": [
			{ key: "authCode", label: t("负一屏 authCode"), secret: true },
			{ key: "apiUrl", label: t("Upload URL (optional)"), secret: false, optional: true },
		],
		telegram: [
			{ key: "token", label: t("Bot token (from @BotFather)"), secret: true },
			{ key: "allowFrom", label: t("Allowed sender IDs (optional)"), secret: false, optional: true },
		],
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

	const exposureName = (id: string | null | undefined): string => {
		const found = id ? exposures?.find(entry => entry.id === id) : undefined;
		if (!found) return id ?? "";
		return found.id === "lan" ? t("settings.exposureLan") : found.label;
	};
	const healthText = (entry: ExposureOption): string => {
		if (entry.health !== "unavailable" && entry.authState === "needs_login") {
			return t("settings.exposureAuthNeedsLogin");
		}
		switch (entry.health) {
			case "ready":
				if (entry.authState === "authenticated" && entry.id !== "lan") {
					return t("settings.exposureAuthSignedIn");
				}
				if (entry.authState === "anonymous") {
					return t("settings.exposureAuthAnonymous");
				}
				return t("settings.exposureHealthReady");
			case "starting":
				return t("settings.exposureHealthStarting");
			case "unavailable":
				return t("settings.exposureHealthUnavailable");
			case "degraded":
				return t("settings.exposureHealthDegraded");
			default:
				return t("settings.exposureHealthStopped");
		}
	};
	const shareEndReason = (end: ShareEnd): string => {
		switch (end.reason) {
			case "exposure degraded":
				return t("settings.shareEndedExposureDegraded");
			case "session switched":
				return t("settings.shareEndedSessionSwitched");
			case "share time limit reached":
				return t("settings.shareEndedTimeLimit");
			case "stopped from gui":
				return t("settings.shareEndedStopped");
			case "previous share ended":
			case "restarting share with a different scope":
				return t("settings.shareEndedRestarted");
			case "share already ended":
				return t("settings.shareEndedGeneric");
			default:
				return end.reason || t("settings.shareEndedGeneric");
		}
	};

	const liveHealth = info?.health?.health;
	const live = info?.hosting === true && liveHealth !== "degraded";
	const degraded = info?.hosting === true && liveHealth === "degraded";
	const currentExposureId = live ? (info?.exposure ?? exposureId) : exposureId;
	const selectedExposure = exposures?.find(entry => entry.id === exposureId) ?? null;
	const exposureAvailable =
		selectedExposure !== null &&
		selectedExposure.health !== "unavailable" &&
		selectedExposure.authState !== "needs_login";
	const hostingScope = info?.mode ?? initialScope;
	const pairSecondsLeft = pairCodeExpiresAt === null ? null : Math.max(0, Math.ceil((pairCodeExpiresAt - now) / 1000));
	const shareSecondsLeft = shareExpiresAt === null ? null : Math.max(0, Math.ceil((shareExpiresAt - now) / 1000));
	const canShare =
		!busy &&
		rpc !== null &&
		!exposuresError &&
		exposureAvailable &&
		(initialScope === "workspace" || sessionId !== null);
	const canRetry =
		!busy && rpc !== null && (errorAction !== "start" || initialScope === "workspace" || sessionId !== null);
	const retryError = (): void => {
		if (errorAction === "pair") void genPairCode();
		else if (errorAction === "stop") void stopShare();
		else void startShare();
	};
	const scopeHint =
		initialScope === "session"
			? sessionId !== null
				? t("settings.shareSessionScopeHint", { title: sessionTitle ?? t("general.currentSession") })
				: t("settings.openCreateSessionFirst")
			: t("general.shareWholeWorkspaceGuests");
	// Who can reach this share and who carries the traffic are the facts that
	// separate the four paths; a probe already reports them, so the option
	// states them instead of leaving the choice to the names alone.
	const exposureFacts = (entry: ExposureOption): string[] => {
		const caps = entry.capabilities;
		if (!caps) return [];
		const facts = [caps.publicExposure ? t("settings.exposurePublic") : t("settings.exposureLanOnly")];
		if (caps.thirdParty) facts.push(t("settings.exposureThirdParty"));
		if (caps.peerInstall) facts.push(t("settings.exposurePeerInstall"));
		if (caps.stableUrl) facts.push(t("settings.exposureStableUrl"));
		return facts.slice(0, 2);
	};
	const titleIcon = initialScope === "session" ? "share-2" : "global";

	const scrollRef = useRef<HTMLDivElement | null>(null);
	const inlinePanelRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(scrollRef);

	const selectExposure = (id: string): void => {
		setExposureId(id);
		setError(null);
		setInstallError(null);
		setPulseNonce(n => n + 1);
	};

	/**
	 * Radio-group keyboard contract: arrows move the selection and focus with
	 * it, Home/End jump to the ends. The group is one tab stop, so a keyboard
	 * user must be able to change the path without tabbing through four rows.
	 */
	const onExposureKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
		const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"];
		if (!keys.includes(event.key)) return;
		const list = exposures ?? [];
		if (list.length === 0) return;
		event.preventDefault();
		const current = list.findIndex(entry => entry.id === exposureId);
		const from = current < 0 ? 0 : current;
		const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
		const next =
			event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : (from + step + list.length) % list.length;
		const target = list[next];
		if (!target) return;
		selectExposure(target.id);
		// Focus follows selection: the newly checked radio is the group's tab stop.
		const group = event.currentTarget;
		requestAnimationFrame(() => {
			group.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
		});
	};

	const isCloudflared429 = Boolean(error && /429|too many requests|provisioning failed with status 429/i.test(error));
	const isCloudflaredBlocked = Boolean(
		error && /not reachable|trycloudflare\.com is filtered|TunnelUnreachableError/i.test(error),
	);
	const isCloudflaredRecoverable = isCloudflared429 || isCloudflaredBlocked;
	const lanReady = exposures?.some(entry => entry.id === "lan" && entry.health === "ready") ?? false;
	const tailscaleEntry = exposures?.find(entry => entry.id === "tailscale") ?? null;
	const tailscaleReady = tailscaleEntry?.health === "ready";
	const tailscaleCanLogin = Boolean(tailscaleEntry && tailscaleEntry.health !== "ready" && !tailscaleEntry.install);
	const cloudflaredEntry = exposures?.find(entry => entry.id === "cloudflared") ?? null;
	const cloudflaredInstalled = Boolean(cloudflaredEntry && !cloudflaredEntry.install);
	const cpolarEntry = exposures?.find(entry => entry.id === "cpolar") ?? null;
	const cpolarInstalled = Boolean(cpolarEntry && !cpolarEntry.install);
	const ngrokEntry = exposures?.find(entry => entry.id === "ngrok") ?? null;
	const ngrokNeedsLogin = Boolean(ngrokEntry && !ngrokEntry.install && ngrokEntry.authState === "needs_login");

	useEffect(() => {
		if (!open || !tailscaleAuthPending) return;
		if (tailscaleReady) {
			setTailscaleAuthPending(false);
			setTailscaleAuthError(null);
			return;
		}
		const timer = window.setInterval(() => void refreshExposures(), 2500);
		return () => window.clearInterval(timer);
	}, [open, tailscaleAuthPending, tailscaleReady, refreshExposures]);

	const loginTailscale = async (): Promise<void> => {
		if (!rpc || tailscaleAuthBusy) return;
		setTailscaleAuthBusy(true);
		setTailscaleAuthError(null);
		try {
			const res = await rpc.request<{ authUrl?: string | null; alreadyConnected?: boolean }>(
				"collab.tailscale.login",
				{},
			);
			if (res.alreadyConnected) {
				setTailscaleAuthPending(false);
				await refreshExposures();
			} else {
				if (res.authUrl) void openExternalUrl(res.authUrl);
				setTailscaleAuthPending(true);
			}
		} catch (err) {
			setTailscaleAuthError(err instanceof Error ? err.message : String(err));
		} finally {
			setTailscaleAuthBusy(false);
		}
	};

	const loginCloudflared = async (): Promise<void> => {
		if (!rpc || cfBusy) return;
		setCfBusy(true);
		setCfNotice(null);
		try {
			const res = await rpc.request<{ authUrl?: string | null }>("collab.cloudflared.login", {});
			if (res.authUrl) void openExternalUrl(res.authUrl);
			setCfNotice(t("settings.cloudflaredLoginOpened"));
		} catch (err) {
			setCfNotice(err instanceof Error ? err.message : String(err));
		} finally {
			setCfBusy(false);
		}
	};

	const saveCloudflaredConfig = async (): Promise<void> => {
		if (!rpc || cfBusy) return;
		setCfBusy(true);
		setCfNotice(null);
		try {
			await rpc.request("collab.cloudflared.configure", {
				hostname: cfHostname.trim(),
				token: cfToken.trim() || undefined,
			});
			setCfToken("");
			setCfConfigOpen(false);
			await refreshExposures();
			await startShare("cloudflared");
		} catch (err) {
			setCfNotice(err instanceof Error ? err.message : String(err));
		} finally {
			setCfBusy(false);
		}
	};

	const clearCloudflaredConfig = async (): Promise<void> => {
		if (!rpc || cfBusy) return;
		setCfBusy(true);
		setCfNotice(null);
		try {
			await rpc.request("collab.cloudflared.configure", { clear: true });
			setCfHostname("");
			setCfToken("");
			await refreshExposures();
		} catch (err) {
			setCfNotice(err instanceof Error ? err.message : String(err));
		} finally {
			setCfBusy(false);
		}
	};

	const saveCpolarToken = async (): Promise<void> => {
		if (!rpc || cpolarBusy || !cpolarToken.trim()) return;
		setCpolarBusy(true);
		setCpolarNotice(null);
		try {
			await rpc.request("collab.cpolar.configure", { authtoken: cpolarToken.trim() });
			setCpolarToken("");
			await refreshExposures();
			await startShare("cpolar");
		} catch (err) {
			setCpolarNotice(err instanceof Error ? err.message : String(err));
		} finally {
			setCpolarBusy(false);
		}
	};

	const clearCpolarToken = async (): Promise<void> => {
		if (!rpc || cpolarBusy) return;
		setCpolarBusy(true);
		setCpolarNotice(null);
		try {
			await rpc.request("collab.cpolar.configure", { clear: true });
			setCpolarToken("");
			await refreshExposures();
		} catch (err) {
			setCpolarNotice(err instanceof Error ? err.message : String(err));
		} finally {
			setCpolarBusy(false);
		}
	};

	const saveNgrokToken = async (): Promise<void> => {
		if (!rpc || ngrokBusy || !ngrokToken.trim()) return;
		setNgrokBusy(true);
		setNgrokNotice(null);
		try {
			await rpc.request("collab.ngrok.configure", { authtoken: ngrokToken.trim() });
			setNgrokToken("");
			await refreshExposures();
			await startShare("ngrok");
		} catch (err) {
			setNgrokNotice(err instanceof Error ? err.message : String(err));
		} finally {
			setNgrokBusy(false);
		}
	};

	const installExposure = async (id: string): Promise<void> => {
		if (!rpc || installingExposure) return;
		setInstallingExposure(id);
		setInstallError(null);
		try {
			await rpc.request("collab.exposure.install", { exposure: id });
			await refreshExposures();
		} catch (err) {
			setInstallError(err instanceof Error ? err.message : String(err));
		} finally {
			setInstallingExposure(null);
		}
	};

	const removeManagedExposure = async (id: string): Promise<void> => {
		if (!rpc || installingExposure) return;
		setInstallingExposure(id);
		setInstallError(null);
		try {
			await rpc.request("collab.exposure.remove", { exposure: id });
			await refreshExposures();
		} catch (err) {
			setInstallError(err instanceof Error ? err.message : String(err));
		} finally {
			setInstallingExposure(null);
		}
	};
	const portalState: "live" | "starting" | "error" | "degraded" | "idle" = live
		? "live"
		: busy
			? "starting"
			: error
				? "error"
				: degraded
					? "degraded"
					: "idle";
	const portalMode: SignalPortalMode =
		currentExposureId === "lan" ||
		currentExposureId === "cloudflared" ||
		currentExposureId === "tailscale" ||
		currentExposureId === "cpolar"
			? currentExposureId
			: "other";

	useEffect(() => {
		if (!open || live || activeTab !== "devices") return;
		const panel = inlinePanelRef.current;
		if (!panel || typeof panel.scrollIntoView !== "function") return;
		const id = requestAnimationFrame(() => {
			panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
		});
		return () => cancelAnimationFrame(id);
	}, [open, live, activeTab, exposureId, cfConfigOpen]);

	const prevPortalStateRef = useRef(portalState);
	useEffect(() => {
		if (prevPortalStateRef.current !== portalState) {
			prevPortalStateRef.current = portalState;
			setPulseNonce(n => n + 1);
		}
	}, [portalState]);

	// Auto-arm the 6-digit pair code & UDP 47653 nearby LAN beacon as soon as a
	// share goes live so phones on the same Wi-Fi discover this host immediately
	// without an extra click — even when the underlying transport is a public tunnel.
	useEffect(() => {
		if (!open || !live || !webLink || !rpc) return;
		if (autoMintedLinkRef.current === webLink) return;
		autoMintedLinkRef.current = webLink;
		void genPairCode(true);
	}, [open, live, webLink, rpc, genPairCode]);

	// Emit a celebratory chromatic shockwave ripple whenever a new device joins.
	const connectedPeerCount =
		(info?.devices?.length ?? 0) + (info?.participants?.filter(p => p.role !== "host").length ?? 0);
	const prevPeerCountRef = useRef(connectedPeerCount);
	useEffect(() => {
		if (connectedPeerCount > prevPeerCountRef.current) {
			setPulseNonce(n => n + 1);
		}
		prevPeerCountRef.current = connectedPeerCount;
	}, [connectedPeerCount]);

	const onPortalPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
		const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
		portalPointerRef.current = { x: nx, y: ny, active: true };
	};
	const onPortalPointerLeave = (): void => {
		portalPointerRef.current = { x: 0, y: 0, active: false };
	};
	const onPortalClick = (): void => {
		setPulseNonce(n => n + 1);
	};

	const errorBlock = error ? (
		<div
			className="gui-collab-recovery"
			data-rate-limited={isCloudflaredRecoverable ? "true" : undefined}
			role="alert"
		>
			<Icon name="error-warning" className="h-5 w-5" />
			<div className="gui-collab-recovery-content">
				<h3>{errorAction === "start" ? t("settings.shareStartFailed") : t("settings.shareActionFailed")}</h3>
				<p>
					{isCloudflared429
						? t("settings.cloudflared429Hint")
						: isCloudflaredBlocked
							? t("settings.cloudflaredBlockedHint")
							: t("settings.shareFailedHint")}
				</p>
				{isCloudflaredRecoverable ? (
					<div className="gui-collab-recovery-actions">
						{lanReady && exposureId !== "lan" ? (
							<button
								type="button"
								className="gui-btn gui-btn-primary gui-btn-sm"
								disabled={busy}
								onClick={() => void startShare("lan")}
							>
								<Icon name="computer" className="h-3.5 w-3.5" />
								<span>{t("settings.switchToLanAndStart")}</span>
							</button>
						) : null}
						{tailscaleReady ? (
							<button
								type="button"
								className="gui-btn gui-btn-sm"
								disabled={busy}
								onClick={() => void startShare("tailscale")}
							>
								<Icon name="shield-check" className="h-3.5 w-3.5" />
								<span>{t("settings.switchToTailscaleAndStart")}</span>
							</button>
						) : tailscaleCanLogin ? (
							<button
								type="button"
								className="gui-btn gui-btn-sm"
								disabled={tailscaleAuthBusy}
								onClick={() => {
									selectExposure("tailscale");
									void loginTailscale();
								}}
							>
								<Icon name="shield-check" className="h-3.5 w-3.5" />
								<span>{t("settings.tailscaleLoginBtn")}</span>
							</button>
						) : null}
						{cloudflaredInstalled ? (
							<button
								type="button"
								className="gui-btn gui-btn-sm"
								onClick={() => {
									selectExposure("cloudflared");
									setCfConfigOpen(true);
								}}
							>
								<Icon name="cloud" className="h-3.5 w-3.5" />
								<span>{t("settings.cloudflaredConfigToggle")}</span>
							</button>
						) : null}
					</div>
				) : null}
				<Disclosure className="gui-collab-technical" summary={t("settings.technicalDetails")}>
					<pre>{error}</pre>
				</Disclosure>
			</div>
		</div>
	) : null;

	const warningBlock = info?.warning ? (
		<div className="gui-collab-scope-summary" role="status">
			<Icon name="information" className="h-4 w-4" />
			<div>
				<p>{t("settings.shareConfigWarning")}</p>
				<Disclosure className="gui-collab-technical" summary={t("settings.technicalDetails")}>
					<pre>{info.warning}</pre>
				</Disclosure>
			</div>
		</div>
	) : null;

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={t("settings.mobileRemoteControl")}
			className="gui-collab-dialog"
		>
			<div className="gui-dialog-head gui-collab-dialog-head">
				<h1 className="gui-collab-dialog-title flex items-center gap-2.5">
					<span className="gui-collab-head-badge" aria-hidden="true">
						<Icon name={titleIcon} className="h-4 w-4" />
					</span>
					{t("settings.mobileRemoteControl")}
				</h1>
				<div className="gui-portal-head-right">
					<div className="gui-portal-tabs" role="tablist" aria-label={t("settings.mobileRemoteControl")}>
						<button
							type="button"
							role="tab"
							aria-selected={activeTab === "devices"}
							className="gui-portal-tab"
							data-active={activeTab === "devices" ? "true" : "false"}
							onClick={() => setActiveTab("devices")}
						>
							<span>{t("settings.portalTabDevices")}</span>
							{live ? <span className="gui-collab-dot" aria-hidden="true" /> : null}
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={activeTab === "channels"}
							className="gui-portal-tab"
							data-active={activeTab === "channels" ? "true" : "false"}
							onClick={() => setActiveTab("channels")}
						>
							<span>{t("settings.portalTabChannels")}</span>
							{connectedChannelCount > 0 ? (
								<span className="gui-portal-tab-badge">{connectedChannelCount}</span>
							) : null}
						</button>
					</div>
					<button type="button" className="gui-tool-btn" onClick={onClose} aria-label={t("settings.close")}>
						<Icon name="close" className="h-4 w-4" />
					</button>
				</div>
			</div>
			{/* The model, stated once and kept outside the scroller. */}
			<p className="gui-collab-lede">{t("settings.remoteAccessModel")}</p>
			<div className="gui-collab-frame gui-scroll-frame gui-scroll-frame--dissolve">
				<div ref={scrollRef} className="gui-collab-grid gui-portal-body" data-scroll-dissolve-target="both">
					{activeTab === "devices" ? (
						<section className="gui-collab-col gui-collab-share">
							<div
								className="gui-portal-stage"
								data-state={portalState}
								data-mode={portalMode}
								data-compact={live ? "true" : "false"}
								onPointerMove={onPortalPointerMove}
								onPointerLeave={onPortalPointerLeave}
								onClick={onPortalClick}
							>
								<div className="gui-portal-prism-bar" aria-hidden="true" />
								<div className="gui-portal-ambient gui-portal-ambient--a" aria-hidden="true" />
								<div className="gui-portal-ambient gui-portal-ambient--b" aria-hidden="true" />
								<div className="gui-portal-aura" aria-hidden="true" />
								<SignalPortalOrb
									mode={portalMode}
									state={portalState}
									size={106}
									pointerRef={portalPointerRef}
									pulseNonce={pulseNonce}
								/>
								<div className="gui-portal-stage-copy">
									<h2 className="gui-portal-stage-title">
										{live
											? t("settings.portalLiveTitle")
											: busy
												? t("settings.portalStartingTitle")
												: error || degraded
													? t("settings.portalErrorTitle")
													: t("settings.portalReadyTitle")}
									</h2>
									{live && (currentExposureId === "lan" || pairCode !== null) ? (
										<p className="gui-portal-nearby-pill">
											<span className="gui-portal-nearby-dot" aria-hidden="true" />
											<span>{t("settings.portalNearbyBroadcasting")}</span>
										</p>
									) : (
										<p className="gui-portal-scope-pill">
											<span>{scopeHint}</span>
										</p>
									)}
								</div>
							</div>
							{live ? (
								<div className="gui-collab-hosting">
									<div className="gui-collab-status">
										<span className="gui-collab-dot" aria-hidden="true" />
										<span>{t("settings.shareWaitingGuests")}</span>
										<span className="gui-collab-status-meta">
											{hostingScope === "workspace" ? t("tools.workspace") : t("general.currentSession")} ·{" "}
											{exposureName(currentExposureId)}
										</span>
										{shareSecondsLeft !== null && shareSecondsLeft > 0 ? (
											<span className="gui-collab-status-deadline">
												{t("settings.shareEndsIn", { time: fmtDuration(shareSecondsLeft * 1000) })}
											</span>
										) : null}
									</div>
									{(info?.participants?.length ?? 0) > 0 && (info?.devices?.length ?? 0) === 0 ? (
										<div className="gui-collab-participants">
											{(info?.participants ?? []).map(p => (
												<span key={`${p.role}:${p.name}`} className="gui-collab-participant">
													<span>{p.name}</span>
													<span className="gui-collab-participant-sep" aria-hidden="true">
														·
													</span>
													<span>
														{p.role === "host"
															? t("settings.participantHost")
															: t("settings.participantDevice")}
													</span>
													{p.readOnly ? (
														<span className="gui-collab-participant-lock">
															<Icon name="lock-2" className="h-3 w-3" aria-hidden="true" />
															{t("general.readOnly")}
														</span>
													) : null}
												</span>
											))}
										</div>
									) : null}
									<SlotComponentHost rpc={rpc} slot="remoteAccess.devices" />
									{error ? errorBlock : null}
									{warningBlock}
									{webLink ? (
										<>
											<div className="gui-collab-qr">
												<canvas ref={qrRef} aria-label={t("settings.scanQrCode")} />
											</div>
											<div className="gui-collab-actions">
												<button
													type="button"
													className="gui-btn gui-btn-primary"
													onClick={() => void copyLink()}
												>
													<Icon name={copied ? "check" : "file-copy"} className="h-3.5 w-3.5" />
													<span aria-live="polite">
														{copied ? t("settings.copied") : t("settings.copyLink")}
													</span>
												</button>
												<button
													type="button"
													className="gui-btn"
													onClick={() => void copyComputerPairLink()}
												>
													<Icon name={copiedPairLink ? "check" : "computer"} className="h-3.5 w-3.5" />
													<span aria-live="polite">
														{copiedPairLink
															? t("settings.copiedPairLink")
															: t("settings.copyComputerPairLink")}
													</span>
												</button>
												<button
													type="button"
													className="gui-btn"
													onClick={() => void openExternalUrl(webLink)}
												>
													<Icon name="external-link" className="h-3.5 w-3.5" />
													<span>{t("settings.openShareInBrowser")}</span>
												</button>
											</div>
											{currentExposureId === "lan" ? (
												<div className="gui-collab-pair">
													<span className="gui-collab-pair-title">
														{t("settings.useMusepiMobilePair")}
													</span>
													<div className="gui-collab-pair-row">
														<span className="gui-collab-pair-code">{pairCode ?? "——————"}</span>
														<button type="button" className="gui-btn" onClick={() => void genPairCode()}>
															<Icon name="refresh" className="h-3.5 w-3.5" />
															<span>{t("settings.getCode")}</span>
														</button>
													</div>
													<div className="gui-collab-pair-hint flex flex-col gap-0.5">
														{pairHost ? (
															<span>{t("settings.pairCodeWithAddress", { host: pairHost })}</span>
														) : null}
														<span className="flex items-center gap-2">
															<span>
																{pairSecondsLeft === null
																	? t("settings.enter6DigitCodeMusepiMobile")
																	: pairSecondsLeft > 0
																		? t("settings.singleUseExpiresSWithSeconds", {
																				seconds: String(pairSecondsLeft),
																			})
																		: t("settings.codeHasExpiredGet")}
															</span>
															{pairSecondsLeft === 0 ? (
																<button
																	type="button"
																	className="gui-btn gui-btn-sm"
																	onClick={() => void genPairCode(false)}
																>
																	<Icon name="refresh" className="h-3 w-3" />
																	<span>{t("settings.portalRefreshPairCode")}</span>
																</button>
															) : null}
														</span>
													</div>
												</div>
											) : (
												<div className="gui-collab-pair">
													<span className="gui-collab-pair-title">{t("settings.shareDirectLink")}</span>
													<code className="select-text break-all rounded-lg border border-[var(--border)] bg-[var(--color-surface-raised)] p-2 font-mono text-[11px] text-[var(--color-text-muted)]">
														{webLink}
													</code>
													<span className="gui-collab-pair-hint">{t("settings.shareDirectLinkHint")}</span>
													{pairCode ? (
														<Disclosure
															className="gui-collab-technical gui-portal-nearby-disclosure"
															summary={t("settings.portalNearbyQuickPair")}
														>
															<div className="gui-collab-pair-row">
																<span className="gui-collab-pair-code">{pairCode}</span>
																<button
																	type="button"
																	className="gui-btn gui-btn-sm"
																	onClick={() => void genPairCode(false)}
																>
																	<Icon name="refresh" className="h-3 w-3" />
																	<span>{t("settings.portalRefreshPairCode")}</span>
																</button>
															</div>
															<div className="gui-collab-pair-hint flex flex-col gap-0.5">
																{pairHost ? (
																	<span>{t("settings.pairCodeWithAddress", { host: pairHost })}</span>
																) : null}
																{pairSecondsLeft !== null ? (
																	<span>
																		{pairSecondsLeft > 0
																			? t("settings.singleUseExpiresSWithSeconds", {
																					seconds: String(pairSecondsLeft),
																				})
																			: t("settings.codeHasExpiredGet")}
																	</span>
																) : null}
															</div>
														</Disclosure>
													) : null}
												</div>
											)}
										</>
									) : null}
								</div>
							) : (
								<div className="gui-collab-setup">
									{degraded ? (
										<div className="gui-collab-recovery" role="alert">
											<Icon name="error-warning" className="h-5 w-5" />
											<div className="gui-collab-recovery-content">
												<h3>{t("settings.shareDegraded")}</h3>
												<p>{t("settings.shareDegradedHint")}</p>
											</div>
										</div>
									) : null}
									{info?.lastEnd ? (
										<div className="gui-collab-scope-summary" role="status">
											<Icon name="information" className="h-4 w-4" />
											<div>
												<h3>{t("settings.shareEnded")}</h3>
												<p>{shareEndReason(info.lastEnd)}</p>
												<p>{info.lastEnd.hint ?? t("settings.shareEndedNextStep")}</p>
												{info.lastEnd.detail ? (
													<Disclosure
														className="gui-collab-technical"
														summary={t("settings.technicalDetails")}
													>
														<pre>{info.lastEnd.detail}</pre>
													</Disclosure>
												) : null}
											</div>
										</div>
									) : null}
									{warningBlock}
									<div className="gui-collab-exposures">
										<div className="gui-collab-group-head">
											<span>{t("settings.shareExposure")}</span>
											<button
												type="button"
												className="gui-tool-btn gui-collab-recheck"
												disabled={busy || exposuresLoading}
												aria-label={t("settings.recheckExposures")}
												title={t("settings.recheckExposures")}
												onClick={() => void refreshExposures()}
											>
												<Icon
													name="refresh"
													className={`h-3.5 w-3.5${exposuresLoading ? " animate-spin" : ""}`}
												/>
											</button>
										</div>
										{exposuresError ? (
											<div className="gui-collab-channel-message" role="alert">
												<Icon name="error-warning" className="h-4 w-4" />
												<div>
													<strong>{t("settings.exposuresLoadFailed")}</strong>
													<p>{t("settings.exposuresLoadFailedHint")}</p>
													<button
														type="button"
														className="gui-btn gui-btn-sm"
														onClick={() => void refreshExposures()}
													>
														<Icon name="refresh" className="h-3 w-3" />
														<span>{t("settings.retry")}</span>
													</button>
												</div>
											</div>
										) : exposures === null && exposuresLoading ? (
											<div className="gui-collab-loading">
												<Icon name="loader" className="h-3.5 w-3.5 animate-spin" />
												<span>{t("settings.loadingExposures")}</span>
											</div>
										) : (
											<div
												role="radiogroup"
												aria-label={t("settings.shareExposure")}
												className="gui-collab-exposure-list"
												onKeyDown={onExposureKeyDown}
											>
												{(exposures ?? []).map(entry => {
													const selected = entry.id === exposureId;
													const ready = entry.health === "ready";
													const facts = exposureFacts(entry);
													return (
														<div
															key={entry.id}
															className="gui-collab-exposure"
															data-mode={entry.id}
															data-selected={selected ? "true" : "false"}
															data-health={entry.health}
														>
															<button
																type="button"
																role="radio"
																aria-checked={selected}
																// A radio group is one tab stop: arrows move the
																// selection, so every option must not be tabbed to.
																tabIndex={selected ? 0 : -1}
																disabled={busy}
																onClick={() => selectExposure(entry.id)}
																className="gui-collab-exposure-row"
															>
																<span className="gui-collab-exposure-icon" aria-hidden="true">
																	<Icon name={exposureIconName(entry.id)} className="h-4 w-4" />
																</span>
																<span className="gui-collab-exposure-copy">
																	<span className="gui-collab-exposure-top">
																		<span className="gui-collab-exposure-name">
																			{exposureName(entry.id)}
																		</span>
																		<span
																			className="gui-collab-health-pill"
																			data-health={entry.health}
																		>
																			<span
																				className={`gui-collab-dot${ready ? "" : " gui-collab-dot--off"}`}
																				aria-hidden="true"
																			/>
																			<span>{healthText(entry)}</span>
																		</span>
																	</span>
																	{facts.length > 0 || entry.accountLabel ? (
																		<span className="gui-collab-exposure-state">
																			<span className="gui-collab-exposure-facts">
																				{[
																					...facts,
																					...(entry.accountLabel ? [entry.accountLabel] : []),
																				].join(" · ")}
																			</span>
																		</span>
																	) : null}
																</span>
																<span
																	className="gui-collab-radio"
																	data-on={selected ? "true" : "false"}
																	aria-hidden="true"
																>
																	{selected ? <span /> : null}
																</span>
															</button>
															{entry.health === "unavailable" && entry.install && !entry.installable ? (
																<Disclosure
																	className="gui-collab-exposure-more"
																	summary={t("settings.exposureInstallTitle", {
																		name: exposureName(entry.id),
																	})}
																>
																	<div className="gui-collab-install-body">
																		<p>{t("settings.exposureInstallNote")}</p>
																		{entry.install?.note ? (
																			<p className="gui-collab-install-source">
																				{entry.install.note}
																			</p>
																		) : null}
																		{Object.entries(entry.install?.commands ?? {}).map(
																			([platform, command]) => (
																				<div key={platform} className="gui-collab-platform">
																					<span>{PLATFORM_NAMES[platform] ?? platform}</span>
																					<code>{command}</code>
																				</div>
																			),
																		)}
																		<button
																			type="button"
																			className="gui-btn gui-btn-sm"
																			onClick={() => void openExternalUrl(entry.install?.url ?? "")}
																		>
																			<Icon name="external-link" className="h-3 w-3" />
																			<span>{t("settings.viewInstallGuide")}</span>
																		</button>
																	</div>
																</Disclosure>
															) : null}
														</div>
													);
												})}
											</div>
										)}
										{selectedExposure?.health === "unavailable" && selectedExposure.installable ? (
											<div ref={inlinePanelRef} className="gui-portal-inline-panel">
												<div className="gui-portal-inline-head">
													<span className="gui-portal-inline-note">
														{t("settings.exposureInstallAutoTip")}
													</span>
													{selectedExposure.install?.url ? (
														<button
															type="button"
															className="gui-btn gui-btn-sm"
															onClick={() => void openExternalUrl(selectedExposure.install?.url ?? "")}
														>
															<Icon name="external-link" className="h-3 w-3" />
															<span>{t("settings.viewInstallGuide")}</span>
														</button>
													) : null}
												</div>
												{installError ? <p className="gui-portal-inline-error">{installError}</p> : null}
											</div>
										) : null}
										{exposureId === "tailscale" && tailscaleCanLogin ? (
											<div ref={inlinePanelRef} className="gui-portal-inline-panel">
												<div className="gui-portal-inline-head">
													<span className="gui-portal-inline-note">
														{tailscaleAuthPending
															? t("settings.tailscaleLoginPending")
															: t("settings.tailscaleNoDomainTip")}
													</span>
												</div>
												{tailscaleAuthError ? (
													<p className="gui-portal-inline-error">{tailscaleAuthError}</p>
												) : null}
											</div>
										) : null}
										{exposureId === "cloudflared" && cloudflaredInstalled ? (
											<div ref={inlinePanelRef} className="gui-portal-inline-panel">
												<div className="gui-portal-inline-head">
													<button
														type="button"
														className="gui-btn gui-btn-sm"
														disabled={cfBusy}
														onClick={() => void loginCloudflared()}
													>
														<Icon name="external-link" className="h-3.5 w-3.5" />
														<span>{t("settings.cloudflaredBrowserLogin")}</span>
													</button>
													<button
														type="button"
														className="gui-btn gui-btn-sm"
														onClick={() => setCfConfigOpen(v => !v)}
													>
														<Icon name="settings-3" className="h-3.5 w-3.5" />
														<span>{t("settings.cloudflaredConfigToggle")}</span>
													</button>
													{cloudflaredEntry?.managedBinary ? (
														<button
															type="button"
															className="gui-btn gui-btn-sm"
															disabled={installingExposure !== null}
															onClick={() => void removeManagedExposure("cloudflared")}
														>
															<span>{t("settings.exposureRemoveManagedBtn")}</span>
														</button>
													) : null}
												</div>
												{cfConfigOpen ? (
													<div className="gui-portal-inline-fields">
														<input
															type="text"
															className="gui-input"
															value={cfHostname}
															onChange={e => setCfHostname(e.target.value)}
															placeholder={t("settings.cloudflaredHostnameLabel")}
															aria-label={t("settings.cloudflaredHostnameLabel")}
														/>
														<input
															type="password"
															className="gui-input"
															value={cfToken}
															onChange={e => setCfToken(e.target.value)}
															placeholder={t("settings.cloudflaredTokenLabel")}
															aria-label={t("settings.cloudflaredTokenLabel")}
														/>
														<div className="gui-portal-inline-actions">
															<button
																type="button"
																className="gui-btn gui-btn-primary gui-btn-sm"
																disabled={cfBusy || !cfHostname.trim()}
																onClick={() => void saveCloudflaredConfig()}
															>
																<span>{t("settings.cloudflaredSaveAndStart")}</span>
															</button>
															<button
																type="button"
																className="gui-btn gui-btn-sm"
																disabled={cfBusy}
																onClick={() => void clearCloudflaredConfig()}
															>
																<span>{t("settings.cloudflaredClearConfig")}</span>
															</button>
														</div>
													</div>
												) : null}
												{cfNotice ? <p className="gui-portal-inline-note">{cfNotice}</p> : null}
											</div>
										) : null}
										{exposureId === "cpolar" && cpolarInstalled ? (
											<div ref={inlinePanelRef} className="gui-portal-inline-panel">
												<div className="gui-portal-inline-fields">
													<input
														type="password"
														className="gui-input"
														value={cpolarToken}
														onChange={e => setCpolarToken(e.target.value)}
														placeholder={t("settings.cpolarAuthtokenLabel")}
														aria-label={t("settings.cpolarAuthtokenLabel")}
													/>
													<div className="gui-portal-inline-actions">
														<button
															type="button"
															className="gui-btn gui-btn-primary gui-btn-sm"
															disabled={cpolarBusy || !cpolarToken.trim()}
															onClick={() => void saveCpolarToken()}
														>
															<span>{t("settings.saveAuthtokenAndStart")}</span>
														</button>
														<button
															type="button"
															className="gui-btn gui-btn-sm"
															onClick={() => void openExternalUrl("https://dashboard.cpolar.com/auth")}
														>
															<Icon name="external-link" className="h-3.5 w-3.5" />
															<span>{t("settings.cpolarGetToken")}</span>
														</button>
														{cpolarEntry?.authState === "authenticated" ? (
															<button
																type="button"
																className="gui-btn gui-btn-sm"
																disabled={cpolarBusy}
																onClick={() => void clearCpolarToken()}
															>
																<span>{t("settings.cloudflaredClearConfig")}</span>
															</button>
														) : null}
														{cpolarEntry?.managedBinary ? (
															<button
																type="button"
																className="gui-btn gui-btn-sm"
																disabled={installingExposure !== null}
																onClick={() => void removeManagedExposure("cpolar")}
															>
																<span>{t("settings.exposureRemoveManagedBtn")}</span>
															</button>
														) : null}
													</div>
												</div>
												{cpolarNotice ? <p className="gui-portal-inline-error">{cpolarNotice}</p> : null}
											</div>
										) : null}
										{exposureId === "ngrok" && (ngrokNeedsLogin || ngrokEntry?.managedBinary) ? (
											<div ref={inlinePanelRef} className="gui-portal-inline-panel">
												<div className="gui-portal-inline-fields">
													{ngrokNeedsLogin ? (
														<input
															type="password"
															className="gui-input"
															value={ngrokToken}
															onChange={e => setNgrokToken(e.target.value)}
															placeholder={t("settings.ngrokAuthtokenLabel")}
															aria-label={t("settings.ngrokAuthtokenLabel")}
														/>
													) : null}
													<div className="gui-portal-inline-actions">
														{ngrokNeedsLogin ? (
															<button
																type="button"
																className="gui-btn gui-btn-primary gui-btn-sm"
																disabled={ngrokBusy || !ngrokToken.trim()}
																onClick={() => void saveNgrokToken()}
															>
																<span>{t("settings.saveAuthtokenAndStart")}</span>
															</button>
														) : null}
														{ngrokEntry?.managedBinary ? (
															<button
																type="button"
																className="gui-btn gui-btn-sm"
																disabled={installingExposure !== null}
																onClick={() => void removeManagedExposure("ngrok")}
															>
																<span>{t("settings.exposureRemoveManagedBtn")}</span>
															</button>
														) : null}
													</div>
												</div>
												{ngrokNotice ? <p className="gui-portal-inline-error">{ngrokNotice}</p> : null}
											</div>
										) : null}
										{selectedExposure?.hint || selectedExposure?.detail ? (
											<Disclosure className="gui-collab-technical" summary={t("settings.technicalDetails")}>
												{selectedExposure.hint ? <p>{selectedExposure.hint}</p> : null}
												{selectedExposure.detail ? <pre>{selectedExposure.detail}</pre> : null}
											</Disclosure>
										) : null}
									</div>
									{error ? errorBlock : null}
								</div>
							)}
							<Disclosure
								className="gui-collab-technical gui-gateway-grants"
								summary={t("tools.gatewayGrantsTitle")}
							>
								<div className="flex flex-col gap-2 pt-2">
									<div className="flex items-center gap-1.5">
										<input
											type="text"
											className="gui-input min-w-0 flex-1"
											value={grantName}
											onChange={e => setGrantName(e.target.value)}
											placeholder={t("tools.gatewayDeviceNamePlaceholder")}
											aria-label={t("tools.gatewayDeviceNamePlaceholder")}
										/>
										<select
											className="gui-input w-auto"
											value={grantScope}
											onChange={e => setGrantScope(e.target.value === "owner" ? "owner" : "viewer")}
											aria-label={t("tools.gatewayAccessScopeLabel")}
										>
											<option value="viewer">{t("tools.gatewayScopeViewer")}</option>
											<option value="owner">{t("tools.gatewayScopeOwner")}</option>
										</select>
										<button
											type="button"
											className="gui-btn gui-btn-sm gui-btn-primary"
											disabled={grantBusy || !grantName.trim() || !rpc}
											onClick={() => void createGatewayGrant()}
										>
											{t("projectDialog.create")}
										</button>
									</div>
									{newGrantToken ? (
										<div className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--color-surface-raised)] p-2">
											<code className="min-w-0 flex-1 select-all break-all font-mono text-[11px]">
												{newGrantToken}
											</code>
											<button
												type="button"
												className="gui-btn gui-btn-sm"
												onClick={() => void copyGrantToken()}
											>
												<Icon name={copiedGrantToken ? "check" : "file-copy"} className="h-3 w-3" />
												<span>{copiedGrantToken ? t("settings.copied") : t("settings.copy")}</span>
											</button>
										</div>
									) : null}
									{grantError ? (
										<p className="text-[11.5px] text-[var(--color-danger)]" role="alert">
											{grantError}
										</p>
									) : null}
									{grants.length > 0 ? (
										<ul className="flex flex-col gap-1">
											{grants.map(grant => (
												<li
													key={grant.id}
													className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-[12px]"
												>
													<span className="min-w-0 flex-1 truncate">
														{grant.name} ·{" "}
														{grant.scope === "owner"
															? t("tools.gatewayScopeOwner")
															: t("tools.gatewayScopeViewer")}{" "}
														·{" "}
														{grant.revoked
															? t("tools.gatewayStatusRevoked")
															: grant.online
																? t("tools.gatewayStatusOnline")
																: t("tools.gatewayStatusOffline")}
														{typeof grant.expiresAt === "number"
															? ` · ${t("tools.gatewayGrantExpires", {
																	when: new Date(grant.expiresAt).toLocaleString(),
																})}`
															: ""}
													</span>
													{!grant.revoked ? (
														<button
															type="button"
															className="gui-btn gui-btn-sm"
															disabled={grantBusy}
															onClick={() => void revokeGatewayGrant(grant)}
														>
															{t("settings.revokeDeviceAction")}
														</button>
													) : null}
												</li>
											))}
										</ul>
									) : null}
								</div>
							</Disclosure>
						</section>
					) : (
						<section className="gui-collab-col gui-collab-channel-col">
							<ImChannelsManager rpc={rpc} showPluginsFooter onActiveCountChange={setConnectedChannelCount} />
						</section>
					)}
				</div>
				<ScrollEdgeBlur edge="top" />
				<ScrollEdgeBlur edge="end" />
			</div>
			<div className="gui-collab-foot">
				<button type="button" className="gui-remote-disclaimer-link" onClick={onOpenDisclaimer}>
					{t("settings.viewRemoteDisclaimer")}
				</button>
				{activeTab !== "devices" ? null : live ? (
					<button
						type="button"
						className="gui-btn gui-btn-stop gui-collab-foot-action"
						disabled={busy}
						onClick={() => void stopShare()}
					>
						<Icon name="stop" className="h-3.5 w-3.5" />
						<span>{t("settings.stopSharing")}</span>
					</button>
				) : error ? (
					<button
						type="button"
						className="gui-btn gui-btn-primary gui-collab-foot-action"
						disabled={!canRetry}
						onClick={retryError}
					>
						<Icon name="refresh" className="h-3.5 w-3.5" />
						<span>{busy ? t("settings.starting") : t("settings.retry")}</span>
					</button>
				) : selectedExposure?.health === "unavailable" && selectedExposure.installable ? (
					<button
						type="button"
						className="gui-btn gui-btn-primary gui-collab-foot-action"
						disabled={installingExposure !== null}
						onClick={() => void installExposure(selectedExposure.id)}
					>
						<Icon
							name={installingExposure === selectedExposure.id ? "loader" : "download-cloud"}
							className={`h-3.5 w-3.5${installingExposure === selectedExposure.id ? " animate-spin" : ""}`}
						/>
						<span>
							{installingExposure === selectedExposure.id
								? t("settings.exposureInstallAutoBusy")
								: t("settings.exposureInstallAutoBtn")}
						</span>
					</button>
				) : exposureId === "tailscale" && tailscaleCanLogin ? (
					<button
						type="button"
						className="gui-btn gui-btn-primary gui-collab-foot-action"
						disabled={tailscaleAuthBusy}
						onClick={() => void loginTailscale()}
					>
						<Icon
							name={tailscaleAuthBusy ? "loader" : "shield-check"}
							className={`h-3.5 w-3.5${tailscaleAuthBusy ? " animate-spin" : ""}`}
						/>
						<span>
							{tailscaleAuthBusy ? t("settings.tailscaleLoginOpening") : t("settings.tailscaleLoginBtn")}
						</span>
					</button>
				) : (
					<button
						type="button"
						className="gui-btn gui-btn-primary gui-collab-foot-action"
						disabled={!canShare}
						onClick={() => void startShare()}
					>
						<Icon name="send-plane" className="h-3.5 w-3.5" />
						<span>{busy ? t("settings.starting") : t("settings.startSharing")}</span>
					</button>
				)}
			</div>
		</DialogFrame>
	);
}
