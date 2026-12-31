import { DmCloseCapsule } from "@musepi/client-ui-agents/src/client/BotDirectMessageButton";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { AssistantMessage, AttachmentGetResult, AttachmentStatResult, SessionEntry } from "@musepi/pi-wire";
import { PanelLeft } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { AgentDrawer } from "./components/agents/AgentDrawer";
import { AgentsPanel } from "./components/agents/AgentsPanel";
import { type AskAnswer, AskCard, type AskDialogQuestion, type AskRequest } from "./components/AskCard";
import {
	BrowserHandoffCard,
	type BrowserHandoffDecision,
	type BrowserHandoffRequest,
} from "./components/BrowserHandoffCard";
import {
	ComputerHandoffCard,
	type ComputerHandoffDecision,
	type ComputerHandoffRequest,
} from "./components/ComputerHandoffCard";
import { type ConnectorRequest, ConnectorRequestCard } from "./components/ConnectorRequestCard";
import {
	CredentialUseCard,
	type CredentialUseDecision,
	type CredentialUseRequest,
} from "./components/CredentialUseCard";
import {
	MailConnectCard,
	type MailConnectOAuthOutcome,
	type MailConnectPasswordInput,
	type MailConnectRequest,
} from "./components/MailConnectCard";
import { MailSendCard, type MailSendDecision, type MailSendRequest } from "./components/MailSendCard";
import { McpAuthCard, type McpAuthRequest } from "./components/McpAuthCard";
import { type OneTimeCodeAnswer, OneTimeCodeCard, type OneTimeCodeRequest } from "./components/OneTimeCodeCard";
import { ProxyApprovalCard, secretProxyApprovalFromPayload } from "./components/ProxyApprovalCard";
import { type SecretAnswer, SecretCard, type SecretRequest } from "./components/SecretCard";
import { AdaptiveModalSheet } from "./components/shell/AdaptiveModalSheet";
import { ApprovalCard } from "./components/shell/ApprovalCard";
import { Banners } from "./components/shell/Banners";
import { Composer } from "./components/shell/Composer";
import { ComputerViewerPip } from "./components/shell/ComputerViewerPip";
import {
	ConnectScreen,
	formatActionableConnectError,
	isLoopbackConnectTarget,
	LEGACY_SKIP_KEY,
	linkFromScannedCode,
	PAIR_HOST_KEY,
	resolvePairCodeOnLan,
	SKIP_KEY,
} from "./components/shell/ConnectScreen";
import { DevicesSheet } from "./components/shell/DevicesSheet";
import { findEntryIdForHit, FindSheet } from "./components/shell/FindSheet";
import { HeaderBar, type PeerPanel } from "./components/shell/HeaderBar";
import { type InspectorTab, MobileInspectorPane } from "./components/shell/MobileInspectorPane";
import { MobileSplitDivider } from "./components/shell/MobileSplitDivider";
import { MobileSplitSidebar, projectBasename, useMobileSplitMode } from "./components/shell/MobileSplitSidebar";
import { type MobileTab, MobileTabBar, mobileTabDirection } from "./components/shell/MobileTabBar";
import { PullToRefresh } from "./components/shell/PullToRefresh";
import { laneOf, toolLaneOfLane } from "./components/shell/session-lane";
import { type LaneIdentity, parseLaneIdentities } from "./components/shell/SessionsSheet";
import { ThemeWallpaperLayer } from "./components/shell/ThemeWallpaperLayer";
import { Toasts } from "./components/shell/Toasts";
import { TranscriptSkeleton } from "./components/shell/TranscriptSkeleton";
import { WelcomeHint, type WelcomeHintProps } from "./components/shell/WelcomeHint";
import { WorkspaceView } from "./components/shell/WorkspaceView";
import { msgText, type ReactionEntryView, Transcript } from "./components/transcript/Transcript";
import { deriveTreeOutline } from "./components/transcript/tree-outline";
import { TreeOutlineNav } from "./components/transcript/tree-outline-nav";
import type { TurnTrace, TurnTraceTarget } from "./components/transcript/turn-trace";
import { t } from "./i18n/index.js";
import { pushActionToast } from "./lib/action-toast";
import { useBackLayer } from "./lib/back-stack";
import { readRequireAuthPref, requireSystemAuthIfEnabled } from "./lib/biometric-auth";
import { botFace } from "./lib/bot-face";
import { tintFromText } from "./lib/bot-tints";
import {
	askBtwTurn,
	clearBtwTurns,
	closeBtw,
	consumeBtwPendingQuestion,
	dockBtwToPanel,
	openBtwFloating,
	stopBtwTurn,
	useBtwSessionState,
} from "./lib/btw-store";
import {
	clearBadge,
	consumePendingDeepLink,
	consumePendingShortcut,
	DEEP_LINK_EVENT,
	DISMISS_TRANSIENT_EVENT,
	incrementBadge,
	isHarmonyShell,
	isMobileShell,
	isNativeShell,
	MOBILE_NOTIFICATION_ID,
	setNotificationLink,
	SHORTCUT_EVENT,
} from "./lib/capacitor";
import { type ConnectionPhase, type InteractiveRequest, PeerClient, type PendingAskRequest } from "./lib/client";
import { isCompatShell } from "./lib/compat-shell";
import { CompatSlotHost } from "./lib/compat-slot-host";
import { useConnectionHealth } from "./lib/connection-health";
import { electronBridge } from "./lib/electron-bridge";
import { hapticSemantic } from "./lib/haptics";
import { serializeHarmonySettingsAgentResult } from "./lib/harmony-settings-agent";
import { HostClient } from "./lib/host-client";
import { hostIdForLink, hostOf, loadHosts, loadResolvedHosts } from "./lib/hosts";
import { SHELL_MEDIUM_MAX_PX } from "./lib/layout-metrics";
import { liveActivitySignature, projectLiveActivity } from "./lib/live-activity";
import { writeSavedLocalRuntimePort } from "./lib/local-runtime";
import { readStoredMobileSplitRatio, useMobileInspectorSplitMode } from "./lib/mobile-split-ratio";
import { enableNativeGlass } from "./lib/native-glass";
import { nativeNotificationId, setViewedNotifySession } from "./lib/notify";
import { openFileInPanel } from "./lib/open-file-panel";
import { mountHostExtensions } from "./lib/peer-artifacts";
import { useShellLayout } from "./lib/responsive-shell";
import { cacheMorphRects, stageLeavingScene } from "./lib/scene-morph";
import { secureSet } from "./lib/secure-store";
import { inQuietHours } from "./lib/sfx";
import { hasPendingShare, SHARE_RECEIVED_EVENT } from "./lib/share-target";
import {
	chromeProfile,
	hasWindowForm,
	mirrorActiveTab,
	mirrorLiveActivity,
	mirrorTurnFinished,
	onNativeApprovalAction,
	onNativeConnectIntent,
} from "./lib/shell-bridge";
import { loadSlotSnapshot, resetSlotSnapshot } from "./lib/slot-snapshot";
import { isMobileSurface, setReportedDesktopCapability } from "./lib/surface";
import {
	applySyncedThemePreference,
	isFollowDesktopThemeEnabled,
	setPluginThemes,
	type SyncedThemePreference,
} from "./lib/theme";
import type { ResolvedPluginTheme, ThemeLoadError } from "./lib/theme-plugin";
import { useTts } from "./lib/tts";
import { hashLink, storedName as storedNameFrom, useConnection } from "./lib/use-connection";
import { useFoldScreen } from "./lib/use-fold-screen";
import { useDesktopSurface, useMobileSurface } from "./lib/use-mobile-surface";
import { type SessionClient, usePeerSelector } from "./lib/use-peer";
import { usePredictiveBack } from "./lib/use-predictive-back";
import type { McpAppToolCardMeta } from "./mcp-apps/tool-card-meta";
import type { ToolRenderHost } from "./tool-render";
import { UI_BLOCK_ANSWER_EVENT } from "./ui-blocks/answers.js";
import "./components/shell/shell.css";
import "./styles/mobile-connect-polish.css";
import "./styles/mobile-onboarding.css";
import "./styles/mobile-settings-split.css";
import "./styles/mobile-split.css";

const MarketplacePanel = lazy(() =>
	import("./components/marketplace/MarketplacePanel").then(m => ({ default: m.MarketplacePanel })),
);
const BoardPanel = lazy(() => import("./components/panels/BoardPanel").then(m => ({ default: m.BoardPanel })));
const ScheduledPanel = lazy(() =>
	import("./components/panels/ScheduledPanel").then(m => ({ default: m.ScheduledPanel })),
);
const VoicePanel = lazy(() => import("./components/panels/VoicePanel").then(m => ({ default: m.VoicePanel })));
const WorkspacePanel = lazy(() =>
	import("./components/panels/WorkspacePanel").then(m => ({ default: m.WorkspacePanel })),
);
const MobileSettings = lazy(() =>
	import("./components/shell/MobileSettings").then(m => ({ default: m.MobileSettings })),
);

// Compat shell + Electron bridge → opt the served renderer into the native
// window glass (transparent root + translucent shell scrims + material
// mirroring). Runs at import time so the first paint is already glass —
// a plain-browser peer no-ops (no bridge, no marker).
enableNativeGlass();

const NAME_KEY = "omp.collab.name";
const KNOWN_AVATAR_PRESETS = AVATAR_PRESETS.map(preset => preset.id);
const DOUBLE_BACK_EXIT_MS = 1500;

interface TranscriptPrefs {
	showThinking?: boolean;
	toolCallSummary?: boolean;
	stickyUserPrompt?: boolean;
	smoothStreaming?: boolean;
	showTokenUsage?: boolean;
	collapseCompacted?: boolean;
	collapseLongUserMessages?: boolean;
	hideToolActivity?: boolean;
	hideBotToolActivity?: boolean;
	taskCardStyle?: "swarm" | "classic";
	colorBlind?: boolean;
}

function readBoolPref(key: string): boolean | undefined {
	try {
		const raw = localStorage.getItem(key);
		if (raw === "1" || raw === "true") return true;
		if (raw === "0" || raw === "false") return false;
		return undefined;
	} catch {
		return undefined;
	}
}

function readTranscriptPrefs(): TranscriptPrefs {
	let taskCardStyle: "swarm" | "classic" | undefined;
	try {
		const raw = localStorage.getItem("musepi-gui-task-card-style");
		if (raw === "swarm" || raw === "classic") taskCardStyle = raw;
	} catch {
		// storage unavailable
	}
	return {
		showThinking: readBoolPref("musepi-gui-show-thinking"),
		toolCallSummary: readBoolPref("musepi-gui-tool-call-summary"),
		stickyUserPrompt: readBoolPref("musepi-gui-sticky-user-prompt"),
		smoothStreaming: readBoolPref("musepi-gui-smooth-streaming"),
		showTokenUsage: readBoolPref("musepi-gui-show-token-usage"),
		collapseCompacted: readBoolPref("musepi-gui-collapse-compacted"),
		collapseLongUserMessages: readBoolPref("musepi-gui-collapse-long-user"),
		hideToolActivity: readBoolPref("musepi-gui-hide-tool-activity"),
		hideBotToolActivity: readBoolPref("musepi-gui-hide-bot-tool-activity"),
		taskCardStyle,
		colorBlind: readBoolPref("musepi-gui-color-blind"),
	};
}

function useTranscriptPrefs(): TranscriptPrefs {
	const [prefs, setPrefs] = useState<TranscriptPrefs>(readTranscriptPrefs);
	useEffect(() => {
		const sync = (): void => setPrefs(readTranscriptPrefs());
		window.addEventListener("storage", sync);
		return () => window.removeEventListener("storage", sync);
	}, []);
	return prefs;
}

function parseServerReactionsProjection(raw: unknown): ReadonlyMap<string, ReactionEntryView[]> | undefined {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
	const map = new Map<string, ReactionEntryView[]>();
	for (const [entryId, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!Array.isArray(value)) continue;
		const rows: ReactionEntryView[] = [];
		for (const item of value) {
			if (typeof item !== "object" || item === null) continue;
			const rec = item as Record<string, unknown>;
			const emoji = typeof rec.emoji === "string" ? rec.emoji : "";
			if (!emoji) continue;
			rows.push({
				emoji,
				by: rec.by === "bot" ? "bot" : "user",
				...(typeof rec.botId === "string" ? { botId: rec.botId } : {}),
				...(typeof rec.name === "string" ? { name: rec.name } : {}),
				...(typeof rec.at === "number" ? { at: rec.at } : {}),
			});
		}
		map.set(entryId, rows);
	}
	return map;
}

function secretAnswerToPayload(answer: SecretAnswer): Record<string, unknown> {
	return {
		requestId: answer.requestId,
		action: answer.action,
		...(answer.value !== undefined ? { value: answer.value } : {}),
		...(answer.scope !== undefined ? { scope: answer.scope } : {}),
		...(answer.delivery !== undefined ? { delivery: answer.delivery } : {}),
		...(answer.http !== undefined ? { http: answer.http } : {}),
		...(answer.login !== undefined ? { login: answer.login } : {}),
		...(answer.card !== undefined ? { card: answer.card } : {}),
		...(answer.contact !== undefined ? { contact: answer.contact } : {}),
		...(answer.bots !== undefined ? { bots: answer.bots } : {}),
		...(answer.picked !== undefined ? { picked: answer.picked } : {}),
	};
}

function asAskRequest(raw: PendingAskRequest): AskRequest | null {
	if (raw.mode === "dialog" && Array.isArray(raw.questions) && raw.questions.length > 0) {
		return {
			requestId: raw.requestId,
			title: raw.title,
			options: raw.options ?? null,
			multi: raw.multi === true,
			mode: "dialog",
			questions: raw.questions as AskDialogQuestion[],
		};
	}
	return null;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function MobileMcpAppPreview({ meta }: { meta: McpAppToolCardMeta }): ReactNode {
	return (
		<div className="sh-mcp-app-preview" role="region" aria-label={t("tools.mcpAppPreviewLabel")}>
			<div className="sh-mcp-app-preview-copy">
				<span className="sh-mcp-app-preview-title">
					{meta.serverName} · {meta.toolName}
				</span>
				<span className="sh-mcp-app-preview-uri">{meta.resourceUri}</span>
			</div>
			<span className="sh-dock-stack-badge">{t("tools.mcpAppPreviewLabel")}</span>
		</div>
	);
}

function MobileInteractiveDock({ client, sessionId }: { client: SessionClient; sessionId: string | null }): ReactNode {
	const pendingAsks = usePeerSelector(client, s => s.pendingAsks);
	const interactiveRequests = usePeerSelector(client, s => s.interactiveRequests);
	const pendingHandoffs = usePeerSelector(client, s => s.pendingHandoffs);
	const [settledIds, setSettledIds] = useState<ReadonlySet<string>>(() => new Set());

	const markSettled = useCallback((requestId: string): void => {
		setSettledIds(prev => {
			if (prev.has(requestId)) return prev;
			const next = new Set(prev);
			next.add(requestId);
			return next;
		});
	}, []);

	const dialogAsks = useMemo(
		() =>
			(pendingAsks ?? [])
				.filter(req => !settledIds.has(req.requestId))
				.map(raw => ({ requestId: raw.requestId, ask: asAskRequest(raw) }))
				.filter((item): item is { requestId: string; ask: AskRequest } => item.ask !== null),
		[pendingAsks, settledIds],
	);

	const mergedRequests = useMemo(() => {
		const out: InteractiveRequest[] = [];
		const seen = new Set<string>();
		for (const item of interactiveRequests ?? []) {
			if (settledIds.has(item.requestId) || seen.has(item.requestId)) continue;
			seen.add(item.requestId);
			out.push(item);
		}
		for (const handoff of pendingHandoffs ?? []) {
			if (settledIds.has(handoff.requestId) || seen.has(handoff.requestId)) continue;
			seen.add(handoff.requestId);
			out.push({
				requestId: handoff.requestId,
				kind: handoff.kind === "browser" ? "browser-handoff" : "computer-handoff-request",
				payload: {
					requestId: handoff.requestId,
					reason: handoff.reason,
					...(handoff.origin ? { origin: handoff.origin } : {}),
					...(handoff.botId ? { botId: handoff.botId } : {}),
				},
			});
		}
		return out;
	}, [interactiveRequests, pendingHandoffs, settledIds]);

	if (dialogAsks.length === 0 && mergedRequests.length === 0) return null;

	const openExternal = async (url: string): Promise<void> => {
		const bridge = electronBridge() as { openExternal?: (target: string) => Promise<unknown> } | null;
		if (bridge?.openExternal) {
			await bridge.openExternal(url).catch(() => {});
			return;
		}
		window.open(url, "_blank", "noopener,noreferrer");
	};

	const totalCards = dialogAsks.length + mergedRequests.length;
	let cardPos = 0;

	return (
		<div className="sh-dock-stack" data-mobile-interactive-dock="">
			{dialogAsks.map(({ requestId, ask }) => {
				cardPos += 1;
				return (
					<div key={`ask-${requestId}`} className="sh-dock-stack-item">
						{totalCards > 1 && (
							<span className="sh-dock-stack-badge">
								{t("tools.dockCardCount", { index: String(cardPos), total: String(totalCards) })}
							</span>
						)}
						<AskCard
							ask={ask}
							onAnswer={(answer: AskAnswer) => {
								void client
									.rpc("session.askAnswer", {
										...(sessionId ? { sessionId } : {}),
										requestId,
										answer,
									})
									.then(() => markSettled(requestId))
									.catch(() => {});
							}}
						/>
					</div>
				);
			})}
			{mergedRequests.map(item => {
				cardPos += 1;
				const p = item.payload;
				const badge =
					totalCards > 1 ? (
						<span className="sh-dock-stack-badge">
							{t("tools.dockCardCount", { index: String(cardPos), total: String(totalCards) })}
						</span>
					) : null;
				if (item.kind === "browser-handoff") {
					const req: BrowserHandoffRequest = {
						requestId: item.requestId,
						reason: typeof p.reason === "string" ? p.reason : "",
						...(typeof p.origin === "string" ? { origin: p.origin } : {}),
						...(typeof p.botId === "string" ? { botId: p.botId } : {}),
					};
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<BrowserHandoffCard
								request={req}
								onTakeOver={async () => {
									if (req.origin && /^https?:\/\//i.test(req.origin)) await openExternal(req.origin);
								}}
								onAnswer={async (decision: BrowserHandoffDecision) => {
									await client.rpc("browser.handoffAnswer", { requestId: item.requestId, decision });
								}}
								onSettled={markSettled}
							/>
						</div>
					);
				}
				if (item.kind === "computer-handoff-request") {
					const req: ComputerHandoffRequest = {
						requestId: item.requestId,
						reason: typeof p.reason === "string" ? p.reason : "",
						...(typeof p.botId === "string" ? { botId: p.botId } : {}),
					};
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<ComputerHandoffCard
								request={req}
								onAnswer={async (decision: ComputerHandoffDecision) => {
									await client.rpc("computer.handoffAnswer", {
										requestId: item.requestId,
										decision,
										...(sessionId ? { sessionId } : {}),
									});
								}}
								onSettled={markSettled}
							/>
						</div>
					);
				}
				if (item.kind === "secret-request" && typeof p.name === "string") {
					const req = { ...p, requestId: item.requestId } as unknown as SecretRequest;
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<SecretCard
								request={req}
								onAnswer={async (answer: SecretAnswer) => {
									await client.rpc("secret.answer", secretAnswerToPayload(answer));
								}}
								onSettled={markSettled}
							/>
						</div>
					);
				}
				if (item.kind === "secret-proxy-approval") {
					const req = secretProxyApprovalFromPayload({ ...p, requestId: item.requestId });
					if (!req) return null;
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<ProxyApprovalCard
								request={req}
								onAnswer={decision => {
									void client
										.rpc("secret.proxyApprovalAnswer", {
											requestId: item.requestId,
											decision,
											...(sessionId ? { sessionId } : {}),
										})
										.then(() => markSettled(item.requestId))
										.catch(() => {});
								}}
								onTimeout={() => markSettled(item.requestId)}
							/>
						</div>
					);
				}
				if (
					item.kind === "credential-use-request" &&
					(p.kind === "card" || p.kind === "contact") &&
					typeof p.name === "string"
				) {
					const req: CredentialUseRequest = {
						requestId: item.requestId,
						kind: p.kind,
						name: p.name,
						origin: typeof p.origin === "string" ? p.origin : "",
						summary: typeof p.summary === "string" ? p.summary : "",
						fields: Array.isArray(p.fields) ? p.fields.filter((f): f is string => typeof f === "string") : [],
					};
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<CredentialUseCard
								request={req}
								onAnswer={async (decision: CredentialUseDecision) => {
									await client.rpc("credential.useAnswer", { requestId: item.requestId, decision });
								}}
								onSettled={markSettled}
							/>
						</div>
					);
				}
				if (item.kind === "code-request") {
					const req: OneTimeCodeRequest = {
						requestId: item.requestId,
						purpose: typeof p.purpose === "string" ? p.purpose : "",
						origin: typeof p.origin === "string" ? p.origin : "",
					};
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<OneTimeCodeCard
								request={req}
								onAnswer={async (answer: OneTimeCodeAnswer) => {
									await client.rpc("code.answer", {
										requestId: item.requestId,
										action: answer.action,
										...(answer.action === "save" ? { value: answer.value } : {}),
									});
								}}
								onSettled={markSettled}
							/>
						</div>
					);
				}
				if (item.kind === "mcp-auth-request" && typeof p.authorizationUrl === "string") {
					const req: McpAuthRequest = {
						requestId: item.requestId,
						serverName: typeof p.serverName === "string" ? p.serverName : "MCP",
						flowId: typeof p.flowId === "string" ? p.flowId : "",
						authorizationUrl: p.authorizationUrl,
					};
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<McpAuthCard
								request={req}
								onAuthorize={r => {
									void openExternal(r.authorizationUrl);
								}}
								onCancel={r => {
									if (r.flowId) {
										void client.rpc("mcp.oauth.cancel", { flowId: r.flowId }).catch(() => {});
									}
									markSettled(r.requestId);
								}}
								onDismiss={r => markSettled(r.requestId)}
							/>
						</div>
					);
				}
				if (item.kind === "connector-request" && typeof p.id === "string") {
					const authMode = p.authMode === "oauth" || p.authMode === "token" ? p.authMode : "none";
					const req: ConnectorRequest = {
						requestId: item.requestId,
						id: p.id,
						name: typeof p.name === "string" ? p.name : p.id,
						purpose: typeof p.purpose === "string" ? p.purpose : "",
						authMode,
					};
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<ConnectorRequestCard
								request={req}
								onAnswer={async decision => {
									await client.rpc("connector.request.answer", {
										requestId: item.requestId,
										decision,
									});
								}}
								onSettled={markSettled}
							/>
						</div>
					);
				}
				if (item.kind === "mail-connect-request" && (p.mode === "oauth" || p.mode === "password")) {
					const req: MailConnectRequest = {
						requestId: item.requestId,
						mode: p.mode,
						...(p.provider === "google" || p.provider === "microsoft" ? { provider: p.provider } : {}),
						...(p.kind === "user" || p.kind === "bot" ? { kind: p.kind } : {}),
						...(typeof p.botId === "string" ? { botId: p.botId } : {}),
						...(typeof p.clientId === "string" ? { clientId: p.clientId } : {}),
						...(sessionId ? { sessionId } : {}),
					};
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<MailConnectCard
								request={req}
								onBeginOAuth={async () => {
									const begun = await client.rpc<{ flowId: string; authUrl: string }>("mail.oauthBegin", {
										provider: req.provider ?? "google",
										...(req.clientId ? { clientId: req.clientId } : {}),
									});
									if (begun.authUrl) await openExternal(begun.authUrl);
									return { flowId: begun.flowId };
								}}
								onPollOAuth={async (flowId): Promise<MailConnectOAuthOutcome> => {
									const result = await client.rpc<{ status: string; address?: string; error?: string }>(
										"mail.oauthResult",
										{ flowId },
									);
									if (result.status === "done") {
										return { status: "done", flowId, address: result.address ?? "" };
									}
									if (result.status === "error") {
										return { status: "error", error: result.error ?? "sign-in failed" };
									}
									return { status: "pending" };
								}}
								onCompleteOAuth={async input => {
									const view = await client.rpc<{ id: string; address: string }>("mail.connectOAuth", {
										flowId: input.flowId,
										kind: input.kind,
									});
									await client.rpc("mail.connectResolve", {
										requestId: item.requestId,
										status: "connected",
										accountId: view.id,
										address: view.address,
										...(sessionId ? { sessionId } : {}),
									});
								}}
								onConnectPassword={async (input: MailConnectPasswordInput) => {
									await client.rpc("mail.connectPassword", {
										requestId: item.requestId,
										kind: input.kind,
										address: input.address,
										password: input.password,
										...(input.smtpPassword ? { smtpPassword: input.smtpPassword } : {}),
										...(sessionId ? { sessionId } : {}),
									});
								}}
								onCancel={async () => {
									await client.rpc("mail.connectResolve", {
										requestId: item.requestId,
										status: "cancelled",
										...(sessionId ? { sessionId } : {}),
									});
								}}
								onSettled={markSettled}
							/>
						</div>
					);
				}
				if (item.kind === "mail-send-request") {
					const req: MailSendRequest = {
						requestId: item.requestId,
						accountKind: p.accountKind === "bot" ? "bot" : "user",
						from: typeof p.from === "string" ? p.from : "",
						to: Array.isArray(p.to) ? p.to.filter((s): s is string => typeof s === "string") : [],
						subject: typeof p.subject === "string" ? p.subject : "",
						text: typeof p.text === "string" ? p.text : "",
						...(typeof p.tag === "string" ? { tag: p.tag } : {}),
						attachmentNames: Array.isArray(p.attachmentNames)
							? p.attachmentNames.filter((s): s is string => typeof s === "string")
							: [],
						...(typeof p.botId === "string" ? { botId: p.botId } : {}),
					};
					return (
						<div key={item.requestId} className="sh-dock-stack-item">
							{badge}
							<MailSendCard
								request={req}
								onAnswer={async (decision: MailSendDecision) => {
									await client.rpc("mail.sendAnswer", {
										requestId: item.requestId,
										decision,
										...(sessionId ? { sessionId } : {}),
									});
								}}
								onSettled={markSettled}
							/>
						</div>
					);
				}
				return null;
			})}
		</div>
	);
}

function MobileBtwOverlay({ client, sessionId }: { client: SessionClient; sessionId: string | null }): ReactNode {
	const btw = useBtwSessionState(sessionId);
	const [draft, setDraft] = useState("");
	const btwRpc = useMemo(
		() => ({
			request: <T = unknown,>(method: string, params?: Record<string, unknown>): Promise<T> =>
				client.rpc<T>(method, params),
			subscribe:
				client instanceof HostClient
					? (listener: (event: unknown) => void) => client.onDaemonEvent(listener)
					: undefined,
		}),
		[client],
	);

	// Auto-submit questions handed off by Composer's `/btw <question>`.
	useEffect(() => {
		if (!sessionId || !btw.pendingQuestion) return;
		const question = consumeBtwPendingQuestion(sessionId);
		if (!question) return;
		void askBtwTurn(btwRpc, sessionId, question, t("tools.btwUnavailable"), t("tools.btwFailed"));
	}, [btw.pendingQuestion, btwRpc, sessionId]);

	if (!sessionId) return null;
	const hasTurns = btw.turns.length > 0;
	if (btw.viewMode === "closed" && !hasTurns && !btw.asking) return null;

	const submit = (event?: { preventDefault(): void }): void => {
		event?.preventDefault();
		const q = draft.trim();
		if (!q || btw.asking) return;
		setDraft("");
		void askBtwTurn(btwRpc, sessionId, q, t("tools.btwUnavailable"), t("tools.btwFailed"));
	};

	if (btw.viewMode !== "floating") {
		const latest = btw.turns[btw.turns.length - 1];
		const label = btw.asking ? t("agents.agentStatusRunning") : latest?.question?.slice(0, 28) || t("tools.btwTitle");
		return (
			<button
				type="button"
				className="sh-btw-capsule"
				data-btw-capsule=""
				aria-label={t("tools.btwTitle")}
				onClick={() => openBtwFloating(sessionId)}
			>
				<span className="sh-btw-capsule-text">{label}</span>
			</button>
		);
	}

	return (
		<AdaptiveModalSheet
			open
			title={t("tools.btwTitle")}
			titleAlign="left"
			size="md"
			backPriority={85}
			sheetKind="btw"
			onClose={() => (hasTurns || btw.asking ? dockBtwToPanel(sessionId) : closeBtw(sessionId))}
			body={
				<div className="sh-btw-sheet" data-btw-composer="true">
					<div className="sh-btw-turns">
						{btw.turns.length === 0 ? (
							<p className="sh-btw-empty">{t("tools.btwEmptyHint")}</p>
						) : (
							btw.turns.map((turn, idx) => (
								<div key={turn.id ?? `btw-${idx}`} className="sh-btw-turn">
									<div className="sh-btw-q">{turn.question}</div>
									<div className="sh-btw-a">
										{turn.answer || (!turn.error && btw.asking && idx === btw.turns.length - 1 ? "…" : "")}
									</div>
									{turn.error && <div className="sh-btw-err">{turn.error}</div>}
								</div>
							))
						)}
					</div>
					<form className="sh-btw-form" onSubmit={submit}>
						<input
							type="text"
							className="sh-btw-input"
							value={draft}
							placeholder={t("tools.btwPlaceholder")}
							aria-label={t("tools.btwTitle")}
							onChange={e => setDraft(e.target.value)}
						/>
						{btw.asking ? (
							<button type="button" className="sh-btn" onClick={() => stopBtwTurn(sessionId)}>
								{t("tools.dockCancel")}
							</button>
						) : (
							<button type="submit" className="sh-btn sh-btn-primary" disabled={!draft.trim()}>
								{t("tools.btwAsk")}
							</button>
						)}
					</form>
					<div className="sh-btw-actions">
						{hasTurns && (
							<button type="button" className="sh-btn" onClick={() => clearBtwTurns(sessionId)}>
								{t("tools.btwClear")}
							</button>
						)}
						<button type="button" className="sh-btn" onClick={() => closeBtw(sessionId)}>
							{t("tools.dockDismiss")}
						</button>
					</div>
				</div>
			}
		/>
	);
}

/** Whether a client phase represents a completed initial handshake ready to enter chat. */
export function isHandshakeReadyPhase(phase: ConnectionPhase | null | undefined): boolean {
	return phase === "live" || phase === "workspace";
}

/** Sanitized host summary for connecting progress UI (strips keys, hashes, and tokens). */
export function formatConnectTarget(raw: string | null | undefined): string {
	const value = raw?.trim() ?? "";
	if (!value) return "";
	const withoutHash = value.split("#", 1)[0] ?? value;
	try {
		const normalized = withoutHash.replace(/^musepi-host:\/\//i, "https://");
		const parsed = new URL(normalized.includes("://") ? normalized : `wss://${normalized}`);
		return parsed.host || parsed.pathname || "";
	} catch {
		return withoutHash.split("?", 1)[0] ?? "";
	}
}

function useConnectionPhaseKey(client: PeerClient | HostClient | null): string {
	const subscribe = useCallback((listener: () => void) => (client ? client.subscribe(listener) : () => {}), [client]);
	const getSnapshot = useCallback((): string => {
		if (!client) return "";
		const snap = client.getSnapshot();
		return `${snap.phase}\0${snap.endedReason ?? ""}`;
	}, [client]);
	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Saved peer name for the connect card's default value. */
const storedName = (): string => storedNameFrom(NAME_KEY);

/**
 * Detect a bare loopback HTTP(S) origin (`http://127.0.0.1:<port>` or
 * `http://localhost:<port>`) emitted by LocalRuntimePanel / ConnectScreen's
 * Local Linux card so App can resolve its direct daemon WebSocket URL and
 * connect cleanly via HostClient instead of failing collab-link parsing.
 */
function parseLoopbackHttpTarget(raw: string): { httpBase: string; defaultWsUrl: string; port: number } | null {
	const trimmed = raw.trim();
	if (!/^https?:\/\//i.test(trimmed)) return null;
	try {
		const parsed = new URL(trimmed);
		const host = parsed.hostname.toLowerCase();
		if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") return null;
		if (/^\/r\/[A-Za-z0-9_-]{10,64}/.test(parsed.pathname) || parsed.hash.length > 1) return null;
		const wsProto = parsed.protocol === "https:" ? "wss:" : "ws:";
		const pathname = parsed.pathname === "/" || parsed.pathname === "" ? "/ws" : parsed.pathname;
		const port = Number.parseInt(parsed.port || (parsed.protocol === "https:" ? "443" : "80"), 10);
		return {
			httpBase: parsed.origin,
			defaultWsUrl: `${wsProto}//${parsed.host}${pathname}${parsed.search}`,
			port,
		};
	} catch {
		return null;
	}
}

/** Resolve the loopback daemon's `/__daemon.json` config if advertised, falling back to `/ws`. */
async function resolveLoopbackDaemonWsUrl(target: { httpBase: string; defaultWsUrl: string }): Promise<string> {
	if (typeof fetch !== "function") return target.defaultWsUrl;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 800);
	try {
		const res = await fetch(`${target.httpBase}/__daemon.json`, {
			method: "GET",
			cache: "no-store",
			signal: controller.signal,
		});
		if (!res.ok) return target.defaultWsUrl;
		const config = (await res.json()) as { wsUrl?: unknown; wsPath?: unknown; token?: unknown };
		let baseWs = target.defaultWsUrl;
		if (typeof config.wsUrl === "string" && /^wss?:\/\//i.test(config.wsUrl.trim())) {
			baseWs = config.wsUrl.trim();
		} else if (typeof config.wsPath === "string" && config.wsPath.trim() !== "") {
			const wsPath = config.wsPath.trim();
			const origin = new URL(target.httpBase);
			const wsProto = origin.protocol === "https:" ? "wss:" : "ws:";
			baseWs = `${wsProto}//${origin.host}${wsPath.startsWith("/") ? wsPath : `/${wsPath}`}`;
		}
		if (typeof config.token === "string" && config.token.trim() !== "") {
			const withToken = new URL(baseWs);
			withToken.searchParams.set("token", config.token.trim());
			return withToken.toString();
		}
		return baseWs;
	} catch {
		return target.defaultWsUrl;
	} finally {
		clearTimeout(timer);
	}
}

const SYNCED_THEME_PREF_KEYS = [
	"unifiedMode",
	"unifiedThemeId",
	"lightThemeId",
	"darkThemeId",
	"strongContrast",
	"wallpapersEnabled",
	"wallpaperVeilMode",
	"accent",
	"customAccent",
	"updatedAt",
] as const;

function extractSyncedThemePreference(raw: unknown): SyncedThemePreference | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const record = raw as Record<string, unknown>;
	const candidate =
		typeof record.preference === "object" && record.preference !== null && !Array.isArray(record.preference)
			? (record.preference as Record<string, unknown>)
			: record;
	if (!SYNCED_THEME_PREF_KEYS.some(key => key in candidate)) return null;
	return candidate as SyncedThemePreference;
}

/** Whether this device has ever completed a connect ("bound"). Reads the
 *  synchronous public metadata only — credential resolution stays async in
 *  the boot restore below. */
function hasSavedHosts(): boolean {
	try {
		return loadHosts().length > 0;
	} catch {
		return false;
	}
}

/** Where the app lands on a cold start. A bound device goes straight to the
 *  session page and the boot effect reconnects the last computer behind it
 *  (the rakazo/ds-bot shape: the connect wizard is a first-run wall, not the
 *  front door). Only a never-bound device — or one arriving on a deep link,
 *  which names its own destination — starts elsewhere. */
function initialMobileTab(): MobileTab {
	if (hasSavedHosts()) return "chat";
	return typeof window !== "undefined" && hashLink() ? "chat" : "connect";
}

export function App(): ReactNode {
	// Connection lifecycle lives in its own hook (lib/use-connection): which
	// transport is live, how it is replaced, and how it comes back. What stays
	// here is presentation — the surface, the tab, the panels.
	const {
		client,
		connectError,
		returnHost,
		connect,
		connectHost,
		returnToPreviousHost,
		leave,
		rejoin,
		refs: connRefs,
	} = useConnection({ nameKey: NAME_KEY });
	const clientRef = connRefs.client;
	const credsRef = connRefs.creds;
	const hostRef = connRefs.host;
	const autoRestoreRef = connRefs.autoRestore;
	const connectionGenerationRef = connRefs.generation;
	// Cold-start facts, decided once: this device has bound before (so the
	// connect screen is a management page, never a collapsible first-run
	// wall), and the boot restore below is still in flight (so the session
	// page can say "connecting" instead of flashing its disconnected empty
	// state at a user who never asked to disconnect).
	const [boundBefore, setBoundBefore] = useState<boolean>(hasSavedHosts);
	const [hostMissing, setHostMissing] = useState(false);
	const [bootRestorePending, setBootRestorePending] = useState<boolean>(() => hasSavedHosts() && !hashLink());
	const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
	const [pendingFocusApprovalNonce, setPendingFocusApprovalNonce] = useState(0);
	const [pendingAskPrompt, setPendingAskPrompt] = useState<{ text: string; nonce: number } | null>(null);
	const localConnectSeqRef = useRef(0);
	const deepLinkPromptNonceRef = useRef(0);
	const deepLinkApprovalNonceRef = useRef(0);

	// Liveness (bitfun useConnectionHealth parity): a socket the OS tore down
	// during suspension never fires `close`, so the shell would keep claiming
	// "live" while every frame vanished — and the next prompt would land in a
	// dead link with the composer stuck on "sending". Two missed probes run the
	// same recovery as an ended session (full re-hello + snapshot), and every
	// foreground return probes immediately.
	useConnectionHealth(client, rejoin);

	// Shell height. Native WebViews keep a fixed layout viewport (Capacitor
	// Keyboard resize:'none', ArkWeb full-window Web component), so
	// documentElement.clientHeight is the real available height there.
	// visualViewport.height can disagree by a few px once the window is
	// immersive (it counts the system strips the component does not own),
	// which made the connect screen scroll slightly even though every element
	// was visible. Browser/PWA keeps the visual-viewport contract instead:
	// there the layout viewport does not shrink when the IME opens, so
	// vv.height remains the only correct number.
	useEffect(() => {
		const vv = window.visualViewport;
		const root = document.documentElement;
		const updateHeight = (): void => {
			const height = isMobileShell() ? root.clientHeight : (vv?.height ?? root.clientHeight);
			root.style.setProperty("--viewport-height", `${height}px`);
			window.scrollTo(0, 0);
		};

		updateHeight();
		window.addEventListener("resize", updateHeight);
		vv?.addEventListener("resize", updateHeight);
		vv?.addEventListener("scroll", updateHeight);
		return () => {
			window.removeEventListener("resize", updateHeight);
			vv?.removeEventListener("resize", updateHeight);
			vv?.removeEventListener("scroll", updateHeight);
		};
	}, []);

	const applyDeepLink = useCallback(
		(raw: string): boolean => {
			const trimmed = raw.trim();
			if (!trimmed) return false;
			if (trimmed === "musepi://chat") {
				setMobileTab("chat");
				return true;
			}
			try {
				const parsed = new URL(trimmed);
				if (parsed.protocol === "musepi:") {
					const host = parsed.hostname.toLowerCase();
					if (host === "session") {
						const sessionId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
						if (sessionId) setPendingSessionId(sessionId);
						setMobileTab("chat");
						return true;
					}
					if (host === "sessions") {
						setMobileTab("chat");
						if (parsed.searchParams.get("focus") === "approval") {
							deepLinkApprovalNonceRef.current += 1;
							setPendingFocusApprovalNonce(deepLinkApprovalNonceRef.current);
						} else {
							window.dispatchEvent(new CustomEvent("musepi:open-sessions"));
						}
						return true;
					}
					if (host === "pair") {
						const resolved = linkFromScannedCode(trimmed);
						if (resolved) {
							connect(resolved, storedName());
							setMobileTab("chat");
						} else {
							setMobileTab("connect");
						}
						return true;
					}
					if (host === "intent" || host === "shortcut") {
						const action = parsed.searchParams.get("action");
						if (action === "ask") {
							const prompt = parsed.searchParams.get("prompt")?.trim() ?? "";
							setMobileTab("chat");
							if (prompt) {
								deepLinkPromptNonceRef.current += 1;
								setPendingAskPrompt({ text: prompt, nonce: deepLinkPromptNonceRef.current });
							}
							return true;
						}
						if (action === "continue") {
							const sessionId = parsed.searchParams.get("sessionId")?.trim() ?? "";
							if (sessionId) setPendingSessionId(sessionId);
							setMobileTab("chat");
							return true;
						}
					}
				}
			} catch {
				// Not a structured URL — fall through to direct connect link handling.
			}
			const scanned = linkFromScannedCode(trimmed);
			connect(scanned ?? trimmed, storedName());
			return true;
		},
		[connect],
	);

	// Boot precedence: explicit hash / native deep link → local daemon config →
	// latest saved peer host. Generation checks keep slow probes from winning
	// over a connection the user started while they were in flight.
	useEffect(() => {
		const generation = connectionGenerationRef.current;
		const link = hashLink();
		if (link) {
			connect(link, storedName());
			setBootRestorePending(false);
			return;
		}
		const stashed = isMobileShell() ? consumePendingDeepLink() : null;
		if (stashed && applyDeepLink(stashed)) {
			// If the deep link named a session/approval/intent rather than a peer
			// address, still allow saved-host restore below so the session opens.
			if (!/^musepi:\/\/(chat|session\/|sessions|intent|shortcut)/i.test(stashed)) {
				setBootRestorePending(false);
				return;
			}
		}
		let cancelled = false;
		const current = (): boolean =>
			!cancelled && generation === connectionGenerationRef.current && clientRef.current === null;
		void (async () => {
			try {
				const res = await fetch("/__daemon.json");
				if (res.ok) {
					const config = (await res.json()) as { wsUrl?: string; wsPath?: string; token?: string };
					if (config.wsUrl && current()) {
						connectHost(config.wsUrl, config.token);
						setBootRestorePending(false);
						return;
					}
					if (config.wsPath && current()) {
						const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
						const wsUrl = `${proto}//${window.location.host}${config.wsPath.startsWith("/") ? config.wsPath : `/${config.wsPath}`}`;
						connectHost(wsUrl, config.token);
						setBootRestorePending(false);
						return;
					}
				}
			} catch {
				// A static or mobile host has no local daemon config; restore below.
			}
			const hosts = await loadResolvedHosts();
			const latest = hosts[0];
			if (latest && current()) connect(latest.link, latest.deviceName);
			setBootRestorePending(false);
		})();
		return () => {
			cancelled = true;
		};
	}, [applyDeepLink, connect, connectHost]);

	// Native links arriving after boot replace the current session directly.
	// Notification taps carry musepi://session/<id> (or the bare chat jump):
	// route directly to the target session or pending approval without forcing
	// an unnecessary reconnect.
	useEffect(() => {
		if (!isMobileShell()) return;
		const onLink = (event: Event): void => {
			const link = (event as CustomEvent<{ link: string }>).detail?.link;
			if (!link) return;
			applyDeepLink(link);
		};
		const onShortcut = (event: Event): void => {
			const detail = (event as CustomEvent<{ action?: string; prompt?: string; sessionId?: string; focus?: string }>)
				.detail;
			if (!detail?.action) return;
			if (detail.action === "ask") {
				setMobileTab("chat");
				const prompt = detail.prompt?.trim() ?? "";
				if (prompt) {
					deepLinkPromptNonceRef.current += 1;
					setPendingAskPrompt({ text: prompt, nonce: deepLinkPromptNonceRef.current });
				}
				return;
			}
			if (detail.action === "continue") {
				if (detail.sessionId) setPendingSessionId(detail.sessionId);
				setMobileTab("chat");
				return;
			}
			if (detail.action === "sessions" && detail.focus === "approval") {
				setMobileTab("chat");
				deepLinkApprovalNonceRef.current += 1;
				setPendingFocusApprovalNonce(deepLinkApprovalNonceRef.current);
			}
		};
		const onShare = (): void => {
			setMobileTab("chat");
		};
		window.addEventListener(DEEP_LINK_EVENT, onLink);
		window.addEventListener(SHORTCUT_EVENT, onShortcut);
		window.addEventListener(SHARE_RECEIVED_EVENT, onShare);
		if (hasPendingShare()) setMobileTab("chat");
		return () => {
			window.removeEventListener(DEEP_LINK_EVENT, onLink);
			window.removeEventListener(SHORTCUT_EVENT, onShortcut);
			window.removeEventListener(SHARE_RECEIVED_EVENT, onShare);
		};
	}, [applyDeepLink]);

	// CollabSocket owns live reconnect backoff. This application-level path is
	// only for an ended peer/host (or the initial empty restore), so foreground
	// and online events can never create a second socket around a live client.
	useEffect(() => {
		let settling: Timer | null = null;
		const recover = (): void => {
			if (document.hidden || !navigator.onLine || settling !== null) return;
			const active = clientRef.current;
			if (active instanceof HostClient) {
				if (active.getSnapshot().phase !== "ended") return;
				settling = setTimeout(() => {
					settling = null;
				}, 0);
				rejoin();
				return;
			}
			if (active instanceof PeerClient && active.getSnapshot().phase !== "ended") return;
			if (active === null && !autoRestoreRef.current) return;
			const generation = connectionGenerationRef.current;
			const creds = credsRef.current;
			settling = setTimeout(() => {
				settling = null;
			}, 0);
			if (creds) {
				connect(creds.link, creds.name);
				return;
			}
			void loadResolvedHosts().then(hosts => {
				const latest = hosts[0];
				if (
					latest &&
					generation === connectionGenerationRef.current &&
					clientRef.current === null &&
					autoRestoreRef.current
				) {
					connect(latest.link, latest.deviceName);
				}
			});
		};
		const onVisible = (): void => {
			if (!document.hidden) recover();
		};
		window.addEventListener("online", recover);
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			if (settling !== null) clearTimeout(settling);
			window.removeEventListener("online", recover);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [connect, rejoin]);

	useEffect(() => {
		if (!client) document.title = t("shell.musepiCollab");
	}, [client]);

	// A completed connect binds the device for good: the connect screen is a
	// management page from then on, never the collapsible first-run wall.
	useEffect(() => {
		if (client) setBoundBefore(true);
	}, [client]);

	// Compat-host presence, checked once at mount. Both entries initialize
	// the registry before first paint (main.tsx / mobile.tsx); if a future
	// entry forgets, host plugins would vanish silently — the exact failure
	// this guards. The strip below makes it visible instead of blank.
	useEffect(() => {
		const host = (globalThis as { MusePiCompatHost?: { register?: unknown } }).MusePiCompatHost;
		if (!host || typeof host.register !== "function") {
			console.error("[musepi] compat host not initialized on this entry — extension components cannot mount");
			setHostMissing(true);
		}
	}, []);

	useMobileNotifications(client, credsRef.current?.link ?? null);

	// Paired-desktop theme hydration & live sync for HostClient sessions.
	useEffect(() => {
		if (!(client instanceof HostClient)) return;
		let disposed = false;
		let hydrated = false;
		let latestSyncedPref: SyncedThemePreference | null = null;
		let prefSeq = 0;

		const isReady = (): boolean => {
			const phase = client.getSnapshot().phase;
			return phase === "live" || phase === "workspace";
		};

		const applyIfFollowing = (pref: SyncedThemePreference | null): void => {
			if (!pref || !isFollowDesktopThemeEnabled()) return;
			applySyncedThemePreference(pref);
		};

		const fetchThemes = async (): Promise<void> => {
			try {
				const res = await client.rpc<{
					themes?: ResolvedPluginTheme[];
					errors?: ThemeLoadError[];
				}>("themes.list", {});
				if (disposed) return;
				setPluginThemes(Array.isArray(res?.themes) ? res.themes : [], Array.isArray(res?.errors) ? res.errors : []);
				// Re-apply after plugin hydration so plugin theme tokens materialize immediately.
				applyIfFollowing(latestSyncedPref);
			} catch {
				// Host without themes.list — keep built-in themes.
			}
		};

		const fetchPreference = async (): Promise<void> => {
			const seq = ++prefSeq;
			try {
				const res = await client.rpc<unknown>("themes.getPreference", {});
				if (disposed || seq !== prefSeq) return;
				const pref = extractSyncedThemePreference(res);
				if (!pref) return;
				latestSyncedPref = pref;
				applyIfFollowing(pref);
			} catch {
				// Host without themes.getPreference — keep local preference.
			}
		};

		const hydrate = (): void => {
			if (hydrated || disposed || !isReady()) return;
			hydrated = true;
			void Promise.all([fetchThemes(), fetchPreference()]);
		};

		const unsubState = client.subscribe(hydrate);
		const unsubEvents = client.onDaemonEvent(payload => {
			if (disposed) return;
			if (payload.type === "themes.changed") {
				void fetchThemes();
			} else if (payload.type === "themes.preferenceChanged") {
				const pref = extractSyncedThemePreference(payload);
				if (!pref) return;
				latestSyncedPref = pref;
				applyIfFollowing(pref);
			}
		});
		hydrate();

		return () => {
			disposed = true;
			unsubState();
			unsubEvents();
		};
	}, [client]);

	// The connected session's running state, for the tab bar's chat dot: the
	// same snapshot field Session's header island reads, lifted here so the
	// chrome can say "something is working" from any destination tab.
	const tabWorking = useTabWorking(client);

	// The bottom tab bar belongs to App, not Session: the connect screen had
	// no settings destination at all before, and a tab bar that disappears on
	// disconnect reads as a broken app rather than a two-state layout.
	const mobileSurface = useMobileSurface();
	// A desktop window (HarmonyOS PC / MatePad desktop mode) gets the desktop
	// ladder: no floating pill, and `data-surface="desktop"` so the existing
	// desktop rules apply without a second breakpoint. The shell reports the
	// capability; this page only records the label.
	const desktopSurface = useDesktopSurface();
	const tabSurface = desktopSurface ? "desktop" : mobileSurface ? "mobile" : undefined;
	const [mobileTab, setMobileTab] = useState<MobileTab>(initialMobileTab);
	const [tabDir, setTabDir] = useState<"forward" | "backward" | "none">("none");
	// Preload MobileSettings on Android/mobile PWA once idle so the first tap
	// into Settings slides in immediately instead of flashing an empty Suspense fallback.
	useEffect(() => {
		if (!mobileSurface || isHarmonyShell()) return;
		const timer = window.setTimeout(() => {
			void import("./components/shell/MobileSettings");
		}, 400);
		return () => window.clearTimeout(timer);
	}, [mobileSurface]);
	// Set when the USER picks a tab (selectTab). Automatic arrivals — the
	// first-run handover below, Session's own chat requests — do not set it,
	// which is how the handover tells a chosen destination from a default.
	const tabChosenRef = useRef(false);
	const showTabBar = mobileSurface && !desktopSurface;

	useEffect(() => {
		const root = document.documentElement;
		root.classList.toggle("sh-has-tabbar", showTabBar);
		// The shell reports the two facts the page cannot derive itself: whether
		// its engine composites blur over scrolling content, and how tall its
		// floating bar is. The page only applies them.
		const profile = chromeProfile();
		root.classList.toggle("sh-native-chrome", profile.nativeChrome);
		// lg tier (≥840px, the same threshold the HarmonyOS shell's metricsOf
		// uses): the bottom pill becomes a left side rail, so the bottom
		// reserve collapses and the app column takes the rail's width as
		// left padding instead (shell.css `.sh-side-rail`). HarmonyOS never
		// gets here — its native bar owns navigation and this bar renders
		// null there — so this only ever serves Android / mobile PWA.
		const railQuery = window.matchMedia(`(min-width: ${SHELL_MEDIUM_MAX_PX + 1}px)`);
		const applyRail = (): void => {
			const rail = showTabBar && railQuery.matches;
			root.classList.toggle("sh-side-rail", rail);
			root.style.setProperty(
				"--sh-tabbar-space",
				rail || root.dataset.harmonyChrome === "rail" ? "0px" : profile.tabBarSpace,
			);
		};
		applyRail();
		railQuery.addEventListener("change", applyRail);
		return () => {
			railQuery.removeEventListener("change", applyRail);
			root.classList.remove("sh-has-tabbar");
			root.classList.remove("sh-side-rail");
			root.classList.remove("sh-native-chrome");
			root.style.removeProperty("--sh-tabbar-space");
		};
	}, [showTabBar]);

	// First-run handover only: wait until the new client completes its initial
	// handshake ("live" or "workspace") before moving the Connect wall aside.
	// Handing over on an in-flight/failed client flashes a blank Sessions page.
	useEffect(() => {
		if (!client) return;
		const maybeHandover = (): void => {
			if (client && !tabChosenRef.current) {
				if (isHandshakeReadyPhase(client.getSnapshot().phase)) {
					setMobileTab(prev => (prev === "connect" ? "chat" : prev));
				}
			}
		};
		maybeHandover();
		return client.subscribe(maybeHandover);
	}, [client]);

	const connectionPhaseKey = useConnectionPhaseKey(client);
	const connectionSep = connectionPhaseKey.indexOf("\0");
	const connectionPhase: ConnectionPhase | null =
		client === null
			? null
			: ((connectionSep >= 0 ? connectionPhaseKey.slice(0, connectionSep) : connectionPhaseKey) as ConnectionPhase);
	const connectionEndedReason: string | null =
		client === null || connectionSep < 0 ? null : connectionPhaseKey.slice(connectionSep + 1) || null;
	const connectionTarget = formatConnectTarget(credsRef.current?.link ?? hostRef.current?.wsUrl ?? null);

	// A destination change invalidates every transient popover.
	//
	// This is keyed on the TAB, not on a tap, because the tab also changes
	// without one: connecting auto-switches to chat and disconnecting
	// auto-switches back. Before this, a menu opened on one destination stayed
	// over the next one — measured on device, the header's "more" popover was
	// still open over the Settings page with its scrim swallowing taps.
	useEffect(() => {
		window.dispatchEvent(new CustomEvent(DISMISS_TRANSIENT_EVENT));
	}, [mobileTab]);

	// Mirror every tab change — including the connect / disconnect switches
	// above, which do not come from a tap — into a native bar that owns its own
	// selection. A shell without one ignores the call.
	useEffect(() => {
		mirrorActiveTab(mobileTab);
	}, [mobileTab, client]);

	const selectTab = useCallback(
		(tab: MobileTab): void => {
			tabChosenRef.current = true;
			// One-take tab switch: the leaving scene freezes and collapses while
			// the incoming one plays its enter beat. Without this the switch was a
			// bare fade-in — the outgoing screen vanished on the same frame, which
			// on a phone reads as a page reload rather than a move. Same mechanism
			// the workspace ↔ session switch already uses.
			if (tab !== mobileTab) {
				const dir = mobileTabDirection(mobileTab, tab);
				setTabDir(dir);
				// Either the disconnected wrapper (.sh-tab-scene) or the connected
				// destination element ([data-tab-scene]) — the connected screens
				// carry the marker instead of being wrapped, so this must match
				// both or the cache-and-freeze step silently never ran there and
				// the accent tile jumped between slots with no flight.
				const leaving = document.querySelector<HTMLElement>(".sh-tab-scene, .sh-content[data-tab-scene]");
				if (leaving) {
					cacheMorphRects(document);
					stageLeavingScene(leaving, { direction: dir === "none" ? "vertical" : dir });
				}
			}
			setMobileTab(tab);
			// Immediate mirror for a native bar, so its selection does not lag a
			// render. The shell marks this as page-originated and never echoes it
			// back into `selectTab`.
			mirrorActiveTab(tab);
			// A tab is a DESTINATION, never a destructive action. This used to
			// call `leave()` when a session was live, so tapping "Connect" to go
			// and look at the saved computers silently dropped the conversation —
			// measured on device: `phase live` before the tap, disconnected after.
			// It existed only because the render path below could not show the
			// connect screen while connected, which was the actual defect; the
			// render condition now handles it, so the tab can be honest.
		},
		[mobileTab],
	);

	// Launcher shortcuts that only need the tab: "scan to connect" is the
	// connect screen's own entry point, and "new session" with nothing live is
	// honestly the connect screen too. The LIVE case belongs to Session (it
	// owns the panel and rail state a new session has to reset), so this
	// listener deliberately ignores it and the event is handled there.
	useEffect(() => {
		if (!isMobileShell()) return;
		const applyShortcut = (action: string | null | undefined): void => {
			if (action === "scan-connect") {
				selectTab("connect");
			} else if ((action === "new-session" || action === "sessions") && clientRef.current === null) {
				selectTab("connect");
			}
		};
		const pending = consumePendingShortcut(["scan-connect"]);
		if (pending) applyShortcut(pending);
		const onShortcut = (event: Event): void => {
			applyShortcut((event as CustomEvent<{ action: string }>).detail?.action);
		};
		window.addEventListener(SHORTCUT_EVENT, onShortcut);
		return () => window.removeEventListener(SHORTCUT_EVENT, onShortcut);
	}, [selectTab]);

	// HarmonyOS native bar → page. The page stays the source of truth for
	// connect/session state: a tap in the native bar only requests a
	// destination, and the page decides what that renders.
	useEffect(() => {
		const handler = (name: string): void => {
			if (name === "connect" || name === "chat" || name === "settings") selectTab(name);
		};
		(window as unknown as Record<string, unknown>).__musepiTab = handler;
		return () => {
			delete (window as unknown as Record<string, unknown>).__musepiTab;
		};
	}, [selectTab]);

	// The destination, and the bar that navigates between them — mounted ONCE.
	//
	// The bar used to be written out twice, once per branch, and the two copies
	// disagreed about the same fact: the disconnected one passed
	// `chatAvailable={false}`, the connected one `chatAvailable`. React happened
	// to reuse the DOM node across a connect (same position, same type), so the
	// duplication was invisible in a screenshot and in a tag-and-check probe —
	// but it was still two owners of one piece of chrome. One insertion before
	// it in either branch would have remounted the bar and dropped its glass
	// warp and its indicator geometry.
	//
	// The bar is chrome: it belongs to the shell, not to a screen, so it renders
	// as a sibling of whichever screen is current and never inside one.
	//
	// WHICH screen is current is the tab's job, and the connection is not part of
	// that answer. A live session renders only on Chat and Settings; the Connect
	// tab shows the connect screen while the session stays alive in `client`, so
	// going to look at the other computers — or at the address of this one — no
	// longer costs the conversation. `client !== null && mobileTab !== "connect"`
	// is the whole rule.
	// Unified entry for ConnectScreen and MobileSettings (including Local Linux
	// 127.0.0.1 one-click connect): loopback HTTP URLs resolve their direct
	// daemon WebSocket URL and route into HostClient, then switch to Chat so the
	// user lands straight in the on-device workspace.
	const connectTarget = useCallback(
		(link: string, name: string): void => {
			const loopback = parseLoopbackHttpTarget(link);
			if (!loopback) {
				localConnectSeqRef.current += 1;
				connect(link, name);
				return;
			}
			writeSavedLocalRuntimePort(loopback.port);
			const seq = ++localConnectSeqRef.current;
			const generation = connectionGenerationRef.current;
			void resolveLoopbackDaemonWsUrl(loopback).then(wsUrl => {
				if (seq !== localConnectSeqRef.current || generation !== connectionGenerationRef.current) return;
				const currentWs = hostRef.current?.wsUrl;
				const normalizedTarget = wsUrl.split("?")[0];
				if (
					clientRef.current instanceof HostClient &&
					currentWs === normalizedTarget &&
					clientRef.current.getSnapshot().phase !== "ended"
				) {
					setMobileTab("chat");
					return;
				}
				connect(wsUrl, name);
				setMobileTab("chat");
			});
		},
		[connect, clientRef, hostRef, connectionGenerationRef],
	);

	// Keep HarmonyOS native connect intents (`__musepiConnectLink`, `__musepiPair`,
	// `__musepiConnectHost`, `__musepiScanResult`, `__musepiCancelConnect`, etc.)
	// registered at App level so submitting a remote link or pair code from the
	// wide-window disconnected welcome overlay works even when ConnectScreen is
	// not mounted. ConnectScreen pushes its own UI-aware handler on top while
	// mounted and leaves this fallback alive on unmount.
	const nativeBridgeRefs = useRef({
		connectTarget,
		leave,
		selectTab,
		connectionPhase,
		connectionTarget,
	});
	nativeBridgeRefs.current = {
		connectTarget,
		leave,
		selectTab,
		connectionPhase,
		connectionTarget,
	};
	useEffect(() => {
		const reportConnectError = (rawMessage: string): void => {
			const { connectionPhase: phase, connectionTarget: target } = nativeBridgeRefs.current;
			window.harmonyNative?.setConnectInfo?.(
				JSON.stringify({
					skipped: false,
					offline: typeof navigator !== "undefined" && !navigator.onLine,
					error: formatActionableConnectError(rawMessage),
					phase: phase ?? "",
					target: target ?? "",
				}),
			);
		};
		const connectWithGuard = (target: string, who: string): void => {
			const finalize = (): void => {
				nativeBridgeRefs.current.connectTarget(target, who);
				hapticSemantic("confirm");
				if (isHarmonyShell()) window.harmonyNative?.closeConnectSheet?.();
			};
			if (isLoopbackConnectTarget(target) || !readRequireAuthPref()) {
				finalize();
				return;
			}
			void requireSystemAuthIfEnabled({
				title: t("shell.security.authPromptTitle"),
				subtitle: t("shell.security.authPromptSubtitle"),
			}).then(result => {
				if (!result.authenticated) {
					reportConnectError(t("shell.security.authFailed"));
					hapticSemantic("error");
					return;
				}
				finalize();
			});
		};
		return onNativeConnectIntent({
			pair: (code: string, host: string): void => {
				const trimmedCode = code.trim();
				const trimmedHost = host.trim();
				if (!trimmedCode || !trimmedHost) {
					reportConnectError(t("settings.enterPairCodeComputer"));
					return;
				}
				void resolvePairCodeOnLan(trimmedCode, trimmedHost)
					.then(webLink => {
						try {
							localStorage.setItem(PAIR_HOST_KEY, trimmedHost);
						} catch {
							// storage unavailable
						}
						void secureSet(PAIR_HOST_KEY, trimmedHost);
						connectWithGuard(webLink, storedName() || t("settings.myPhone"));
					})
					.catch(err => {
						reportConnectError(err instanceof Error ? err.message : String(err));
						hapticSemantic("error");
					});
			},
			connectLink: (url: string, deviceName: string): void => {
				const trimmed = url.trim();
				if (!trimmed) {
					reportConnectError(t("shell.pasteJoinLinkFirst"));
					return;
				}
				connectWithGuard(trimmed, deviceName.trim() || storedName() || t("settings.myPhone"));
			},
			connectHost: (id: string): void => {
				void loadResolvedHosts().then(hosts => {
					const host = hosts.find(item => item.id === id);
					if (host) connectWithGuard(host.link, host.deviceName);
				});
			},
			skip: (): void => {
				try {
					localStorage.setItem(SKIP_KEY, "1");
					localStorage.removeItem(LEGACY_SKIP_KEY);
				} catch {
					// storage unavailable
				}
				nativeBridgeRefs.current.selectTab("chat");
			},
			returnToGuide: (): void => {
				try {
					localStorage.removeItem(SKIP_KEY);
				} catch {
					// storage unavailable
				}
				nativeBridgeRefs.current.selectTab("connect");
			},
			openScanner: (): void => {
				nativeBridgeRefs.current.selectTab("connect");
			},
			scanResult: (raw: string): void => {
				const link = linkFromScannedCode(raw);
				if (!link) {
					reportConnectError(t("settings.scanNotPairCode"));
					hapticSemantic("error");
					return;
				}
				connectWithGuard(link, storedName() || t("settings.myPhone"));
			},
			cancelConnect: (): void => {
				nativeBridgeRefs.current.leave();
			},
		});
	}, []);

	// Ensure the native session mirror never retains stale rows after leaving,
	// disconnecting, or switching to a fresh HostClient whose session list has
	// not arrived yet (e.g. reconnecting to a new daemon on the same port).
	useEffect(() => {
		if (!isHarmonyShell()) return;
		if (client === null || (client instanceof HostClient && client.getSnapshot().workspace === null)) {
			window.harmonyNative?.setSessions?.(
				JSON.stringify({ current: "", sessions: [], orphans: [], canCreateGroup: false }),
			);
		}
	}, [client]);

	const showSession = client !== null && mobileTab !== "connect";
	const screen = showSession ? (
		<Session
			client={client}
			onLeave={leave}
			onRejoin={rejoin}
			currentLink={credsRef.current?.link ?? ""}
			onSwitchTo={connectTarget}
			mobileTab={mobileTab}
			mobileTabDir={tabDir}
			onMobileTabChange={setMobileTab}
			pendingSessionId={pendingSessionId}
			onClearPendingSession={() => setPendingSessionId(null)}
			pendingFocusApprovalNonce={pendingFocusApprovalNonce}
			pendingAskPrompt={pendingAskPrompt}
			onClearPendingAskPrompt={() => setPendingAskPrompt(null)}
		/>
	) : (
		/* key on the destination so every tab switch replays the enter beat —
		 * without it the two screens swapped instantly.
		 *
		 * `data-surface` here too: the disconnected screens are not inside
		 * `.sh-app` (that wrapper is the Session's), so every rule scoped to
		 * `.sh-app[data-surface="mobile"]` — the whole mobile surface ladder —
		 * silently skipped the connect screen. Measured on a HarmonyOS device:
		 * `.sh-app` count was 0 while the connect card was on screen. */
		<div className="sh-tab-scene" key={mobileTab} data-surface={tabSurface} data-tab-dir={tabDir}>
			{mobileTab === "settings" ? (
				<div className="sh-tab-page">
					{/* Saved computers and Local Linux work offline: `connectTarget`
					 * is the same path the connect screen uses, so connecting from
					 * here needs neither an existing session nor a detour. */}
					<Suspense fallback={null}>
						<MobileSettings onConnectHost={connectTarget} />
					</Suspense>
				</div>
			) : mobileTab === "chat" ? (
				/* Chat while offline: a real destination with an empty state, not a
				 * bounce back. Bouncing made the native bar's icon and label
				 * disagree for a frame. */
				<div className="sh-tab-page sh-tab-page--empty">
					<ThemeWallpaperLayer surface="home" />
					<div className="sh-not-connected">
						{/* Boot restore still in flight: the session page says so
						 * in place (requirement: connecting is a status on the
						 * page, not a wall in front of it). Once it settles —
						 * connected, or failed — this becomes the disconnected
						 * empty state with its door to the connect page. */}
						{bootRestorePending && !client ? (
							<p>{t("shell.connectingRelay")}</p>
						) : (
							<>
								<p>{t("settings.notConnectedYetConnect")}</p>
								<button type="button" className="sh-btn sh-btn-primary" onClick={() => selectTab("connect")}>
									{t("settings.connectComputer")}
								</button>
							</>
						)}
					</div>
				</div>
			) : (
				<ConnectScreen
					defaultName={storedName()}
					defaultLink={hashLink() ?? undefined}
					currentLink={credsRef.current?.link ?? ""}
					error={connectError}
					connectPhase={connectionPhase}
					connectEndedReason={connectionEndedReason}
					connectTarget={connectionTarget}
					returnHostLabel={returnHost ? returnHost.name || hostOf(returnHost.link) : null}
					onReturnToPreviousHost={returnHost ? returnToPreviousHost : undefined}
					onCancelConnect={leave}
					onConnect={connectTarget}
					destination={client !== null || boundBefore}
				/>
			)}
		</div>
	);

	return (
		<>
			{hostMissing && (
				<div className="sh-host-error" role="alert">
					{t("shell.hostMissing")}
				</div>
			)}
			{screen}
			{/* Chat is a destination only once there is a session to show; that is
			 * a property of the connection, read in one place. */}
			{showTabBar && (
				<MobileTabBar
					active={mobileTab}
					chatAvailable={client !== null}
					working={tabWorking}
					onChange={selectTab}
				/>
			)}
		</>
	);
}

/**
 * Local notifications for the Capacitor shell: when the app is backgrounded,
 * a newly settled assistant message fires a native notification (session
 * update while away from the desk). Desktop web and foreground shells no-op —
 * the plugin is lazily imported and never touches non-Capacitor builds.
 * This is the LAN-architecture equivalent of openchamber's APNs/FCM relay
 * (which requires a cloud server we do not have).
 */

/**
 * The connected session's `working` flag for App-level chrome. `client` is
 * null before the first connect, which `usePeerSelector` (typed for the
 * always-connected Session subtree) cannot express — subscribe directly,
 * mirroring useMobileNotifications' imperative pattern below.
 */
function useTabWorking(client: SessionClient | null): boolean {
	const subscribe = useCallback(
		(onStoreChange: () => void) => (client ? client.subscribe(onStoreChange) : () => {}),
		[client],
	);
	const get = useCallback(() => client?.getSnapshot().working === true, [client]);
	return useSyncExternalStore(subscribe, get, () => false);
}

function useMobileNotifications(client: SessionClient | null, link: string | null): void {
	// Register the connect link as the fallback tap target for notes the
	// notify.ts dispatcher posts without a session of their own.
	useEffect(() => {
		setNotificationLink(link);
	}, [link]);
	const lastNotifiedRef = useRef(0);
	// Android 13+ requires an explicit POST_NOTIFICATIONS grant before
	// schedule() does anything; without it the call silently no-ops. Request
	// once on the first live connection (native shell only — browsers have no
	// notification permission here, and the plugin import is lazy anyway).
	const permissionRequestedRef = useRef(false);
	useEffect(() => {
		if (!client) return;
		if (!permissionRequestedRef.current && isNativeShell()) {
			permissionRequestedRef.current = true;
			void (async () => {
				try {
					const { LocalNotifications } = await import("@capacitor/local-notifications");
					const status = await LocalNotifications.checkPermissions();
					if (status.display !== "granted") {
						await LocalNotifications.requestPermissions();
					}
				} catch {
					// permission prompt unavailable (older Android / browser) — silent;
					// scheduling below still no-ops rather than crashing
				}
			})();
		}
		let disposed = false;
		/** Timestamp of the newest settled assistant reply in the transcript. */
		const latestAssistantTs = (): number => {
			const entries = client.getSnapshot().entries;
			for (let i = entries.length - 1; i >= 0; i--) {
				const e = entries[i];
				if (e.type === "message" && e.message.role === "assistant") return e.message.timestamp;
			}
			return 0;
		};
		// Baseline: whatever is already in the transcript when we start
		// listening has been on screen — only replies that land after this point
		// are worth a notification. Starting from 0 (the old behaviour) meant the
		// FIRST background state frame — a progress/agents update, not a message
		// at all — re-announced the last old reply.
		lastNotifiedRef.current = Math.max(lastNotifiedRef.current, latestAssistantTs());
		const workspaceSignals = new Map<string, string>();
		const seedWorkspace = (): void => {
			for (const row of client.getSnapshot().workspace ?? []) {
				const rec = row as unknown as Record<string, unknown>;
				const presence = typeof rec.presence === "string" ? rec.presence : "";
				const read = rec.read === true ? "1" : "0";
				workspaceSignals.set(row.id, `${presence}|${read}`);
			}
		};
		seedWorkspace();
		const fallbackLink = link;
		const postedNoteIds = new Set<number>();
		const pushNativeNote = (
			noteTitle: string,
			body: string,
			sessionId?: string | null,
			event: "completion" | "question" = "completion",
		): void => {
			if (inQuietHours()) return;
			const link = sessionId ? `musepi://session/${encodeURIComponent(sessionId)}` : fallbackLink;
			const id = sessionId ? nativeNotificationId(event, sessionId) : MOBILE_NOTIFICATION_ID;
			const text = body.slice(0, 140) || t("settings.sessionUpdate");
			void (async () => {
				try {
					if (isHarmonyShell()) {
						window.harmonyNative?.notify?.(noteTitle, text, link ?? undefined, id);
					} else {
						const { LocalNotifications } = await import("@capacitor/local-notifications");
						await LocalNotifications.schedule({
							notifications: [
								{
									id,
									title: noteTitle,
									body: text,
									smallIcon: "ic_stat_musepi",
									channelId: "musepi-session",
									extra: link ? { link } : undefined,
								},
							],
						});
					}
					if (!postedNoteIds.has(id)) {
						postedNoteIds.add(id);
						void incrementBadge();
					}
				} catch {
					// notifications unavailable (permission/plugin) — silent
				}
			})();
		};
		const unsub = client.subscribe(() => {
			if (disposed) return;
			const snap = client.getSnapshot();
			const focusedId = snap.focusedSessionId;
			setViewedNotifySession(focusedId);
			const focusedRow = focusedId ? snap.workspace?.find(row => row.id === focusedId) : undefined;
			const noteTitle =
				focusedRow?.ownerName?.trim() || snap.header?.title?.trim() || t("settings.musepiSessionUpdate");
			// Foreground: the transcript itself is the notification, but still
			// update workspace baselines so returning to background never replays old turns.
			if (typeof document !== "undefined" && !document.hidden) {
				seedWorkspace();
				return;
			}
			// Check background bot/group workspace rows for newly finished or approval-waiting turns.
			for (const row of snap.workspace ?? []) {
				const rec = row as unknown as Record<string, unknown>;
				const presence = typeof rec.presence === "string" ? rec.presence : "";
				const read = rec.read === true ? "1" : "0";
				const sig = `${presence}|${read}`;
				const prevSig = workspaceSignals.get(row.id);
				workspaceSignals.set(row.id, sig);
				if (prevSig === undefined || prevSig === sig || row.id === focusedId) continue;
				const rowTitle = row.ownerName?.trim() || row.title?.trim() || t("settings.musepiSessionUpdate");
				if (presence === "waiting" || presence === "approval") {
					pushNativeNote(rowTitle, t("shell.approvalNeeded"), row.id, "question");
					continue;
				}
				if (read === "0" && (presence === "idle" || presence === "done" || presence === "unread")) {
					pushNativeNote(rowTitle, t("agents.notifyTurnDone"), row.id, "completion");
				}
			}
			let lastAssistant: AssistantMessage | null = null;
			for (let i = snap.entries.length - 1; i >= 0; i--) {
				const e = snap.entries[i];
				if (e.type === "message" && e.message.role === "assistant") {
					lastAssistant = e.message;
					break;
				}
			}
			if (!lastAssistant) return;
			const ts = lastAssistant.timestamp;
			if (ts <= lastNotifiedRef.current) return;
			lastNotifiedRef.current = ts;
			const text = msgText(lastAssistant);
			pushNativeNote(noteTitle, text, focusedId);
		});
		return () => {
			disposed = true;
			unsub();
		};
	}, [client, link]);

	// Foreground return: the user has seen the app — clear the badge.
	useEffect(() => {
		if (!isMobileShell()) return;
		const onVisible = (): void => {
			if (!document.hidden) void clearBadge();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => document.removeEventListener("visibilitychange", onVisible);
	}, []);
}

/** Persistent warning strip for plaintext (no-E2E) sessions. */
function PlaintextBanner(): ReactNode {
	return (
		<div className="plaintext-banner" role="alert">
			{t("collab.plaintextSessionNot.info")}
		</div>
	);
}

interface SessionProps {
	client: SessionClient;
	onLeave(): void;
	onRejoin(): void;
	/** Current connection link (switcher highlight). */
	currentLink: string;
	onSwitchTo(link: string, name: string): void;
	/** Selected bottom tab, owned by App so it survives connect/disconnect. */
	mobileTab: MobileTab;
	/** Travel direction of the most recent tab switch (for directional slide-in). */
	mobileTabDir?: "forward" | "backward" | "none";
	/** Report a destination change back to App.
	 *
	 * The panel stack lives here while the tab lives in App, and the back stack
	 * closed the panel without telling App: measured on device, pressing back on
	 * the Settings destination dropped to the transcript while the pill still
	 * showed Settings as the active tab. Two owners, one visible destination —
	 * so anything that changes the destination has to say so. */
	onMobileTabChange?(tab: MobileTab): void;
	pendingSessionId?: string | null;
	onClearPendingSession?(): void;
	pendingFocusApprovalNonce?: number;
	pendingAskPrompt?: { text: string; nonce: number } | null;
	onClearPendingAskPrompt?(): void;
}

/**
 * Message-plane fields only: entries/stream/activeTools change on every
 * transcript frame, so this pane is the only thing that re-renders during
 * a stream — never the shell, header, composer, or toasts.
 */
function TranscriptPane({
	client,
	host,
	findTarget,
	welcomeProps,
	laneIdentities,
	onOpenBotIdentity,
	onOpenTrace,
	onOpenCompaction,
	renderMcpApp,
}: {
	client: SessionClient;
	host: ToolRenderHost;
	/** A find hit to land on, already timestamped; translated to an entry here. */
	findTarget?: { timestampMs: number; nonce: number } | null;
	/** Context pills and callbacks for the mobile WelcomeHint hero. */
	welcomeProps?: WelcomeHintProps;
	laneIdentities: readonly LaneIdentity[];
	onOpenBotIdentity(botId: string): void;
	onOpenTrace(trace: TurnTrace, target?: TurnTraceTarget): void;
	onOpenCompaction(entry: Extract<SessionEntry, { type: "compaction" }>): void;
	renderMcpApp?(meta: McpAppToolCardMeta): ReactNode;
}): ReactNode {
	const mobileSurface = useMobileSurface();
	const transcriptPrefs = useTranscriptPrefs();
	const entries = usePeerSelector(client, s => s.entries);
	const stream = usePeerSelector(client, s => s.stream);
	const streamDone = usePeerSelector(client, s => s.streamDone);
	const activeTools = usePeerSelector(client, s => s.activeTools);
	const working = usePeerSelector(client, s => s.working);
	const roundDurations = usePeerSelector(client, s => s.roundDurations);
	const phase = usePeerSelector(client, s => s.phase);
	const approvalsCount = usePeerSelector(client, s => s.approvals?.length ?? (s.approvalRequest ? 1 : 0));
	const paused = usePeerSelector(client, s => s.paused === true);
	const thinkingLevel = usePeerSelector(client, s => s.state?.thinkingLevel);
	const projections = usePeerSelector(client, s => s.projections);
	const serverReactions = useMemo(
		() => parseServerReactionsProjection(projections?.get("session.reactions")),
		[projections],
	);
	// A one-to-one session (one owner + one agent) does not need "HOST"/"AGENT"
	// over every message: the bubble side already says who spoke. Labels return
	// as soon as another participant joins.
	const participants = usePeerSelector(client, s => s.state?.participants);
	// Read-only (shared/guest) sessions: tree mutations must not be offered —
	// the composer is disabled there, so a revert backfill would land nowhere
	// while branchAt still moved the host's leaf.
	const readOnly = usePeerSelector(client, s => s.readOnly);
	// A find hit becomes a `jumpRequest` the transcript already understands.
	// Memoized on the nonce so re-rendering for a stream frame does not re-issue
	// the same jump (which would fight the reader's own scrolling).
	const findJumpRequest = useMemo(
		() =>
			findTarget == null
				? null
				: (() => {
						const entryId = findEntryIdForHit(entries, findTarget.timestampMs);
						return entryId === null ? null : { entryId, nonce: findTarget.nonce };
					})(),
		[entries, findTarget],
	);

	// Distinct names, not list length: a reconnecting peer can appear twice.
	const singleParty = new Set((participants ?? []).map(p => p.name.trim() || p.role)).size <= 2;

	const focusedSessionId = usePeerSelector(client, s => s.focusedSessionId);
	const workspace = usePeerSelector(client, s => s.workspace);
	/** The lane of the conversation on screen. A peer has no `session.list`
	 *  row, so it reads the same card the session list shows — `laneOf` is the
	 *  one place that decides, and the desktop reads it too. */
	const lane = usePeerSelector(client, s =>
		toolLaneOfLane(laneOf(s.workspace?.find(card => card.id === s.focusedSessionId) ?? {})),
	);
	// Bot lane on a touch surface reads as a chat, not a workbench: the
	// transcript gets botChat (reactions beside the bubble, quote primary,
	// secondary actions under a "more" menu) and the tree-surgery actions
	// (fork / edit-resend / retry / revert) are withheld below — a bot
	// conversation is a message stream, not a tree to operate on.
	const botChat = mobileSurface && lane === "bot";
	/** Two-bot DM room (#W392): the card's `dm` flag is the host's own
	 *  isDirectRoom verdict, so the phone opens the same read-only direct
	 *  form the desktop derives from its room lookup. The owner-group
	 *  check is the belt-and-suspenders for hosts whose directory frame
	 *  predates the flag: `dm-` id + group owner can only be a direct room
	 *  (directRoomId sorts the pair into that prefix). */
	const directRoom = usePeerSelector(client, s => {
		const card = s.workspace?.find(c => c.id === s.focusedSessionId);
		return card?.dm === true || (card?.owner?.kind === "group" && card.owner.id.startsWith("dm-"));
	});
	const treeActionsOff = readOnly || botChat || directRoom;
	const [loadingOlder, setLoadingOlder] = useState(false);
	const [historyBlocked, setHistoryBlocked] = useState(false);
	const loadingOlderRef = useRef(false);
	useEffect(() => {
		loadingOlderRef.current = false;
		setLoadingOlder(false);
		setHistoryBlocked(false);
	}, [focusedSessionId]);
	const handleLoadOlder = useCallback((): void => {
		if (!client.loadOlderHistory || loadingOlderRef.current || historyBlocked) return;
		loadingOlderRef.current = true;
		setLoadingOlder(true);
		const reqSessionId = focusedSessionId;
		void client
			.loadOlderHistory(entries[0]?.id)
			.then(page => {
				if (reqSessionId !== focusedSessionId) return;
				if (page.stale || !page.hasMore) setHistoryBlocked(true);
			})
			.catch(() => {
				if (reqSessionId === focusedSessionId) setHistoryBlocked(true);
			})
			.finally(() => {
				loadingOlderRef.current = false;
				setLoadingOlder(false);
			});
	}, [client, entries, focusedSessionId, historyBlocked]);
	const botById = useMemo(() => {
		const map = new Map<string, LaneIdentity>();
		for (const item of laneIdentities) {
			if (item.kind === "bot") map.set(item.id, item);
		}
		return map;
	}, [laneIdentities]);
	const roomAvatar = useCallback(
		(botId: string): ReactNode => {
			const identity = botById.get(botId);
			const face = botFace(
				{
					id: botId,
					avatar: identity?.avatar,
					mascotFaceColor: identity?.color,
				},
				KNOWN_AVATAR_PRESETS,
			);
			return (
				<AgentAvatar
					size={24}
					preset={face.preset}
					seed={face.seed}
					style={face.style}
					ink={face.faceColor}
					material={face.material}
				/>
			);
		},
		[botById],
	);
	const roomSpeakerTint = useCallback(
		(botId: string, name: string): string | undefined => {
			const identity = botById.get(botId);
			return identity?.color || tintFromText(name || botId);
		},
		[botById],
	);
	const handleOpenBot = useCallback(
		(botName: string): void => {
			const normalized = botName.trim().toLowerCase();
			const match = laneIdentities.find(
				item =>
					item.kind === "bot" &&
					(item.id.toLowerCase() === normalized || item.name.trim().toLowerCase() === normalized),
			);
			if (match) onOpenBotIdentity(match.id);
		},
		[laneIdentities, onOpenBotIdentity],
	);
	const handleToggleReaction = useCallback(
		(sessionId: string, entryId: string, emoji: string): void => {
			void client.rpc("session.reactionToggle", { sessionId, entryId, emoji }).catch(() => {});
		},
		[client],
	);
	const handleQuote = useCallback((text: string, messageId?: string): void => {
		window.dispatchEvent(
			new CustomEvent("musepi-gui-quote-append", {
				detail: { text, ...(messageId ? { messageId } : {}) },
			}),
		);
	}, []);
	const focusedCardOwner = usePeerSelector(client, s => s.workspace?.find(c => c.id === s.focusedSessionId)?.owner);
	const tailAvatar = botChat && focusedCardOwner?.kind === "bot" ? roomAvatar(focusedCardOwner.id) : undefined;
	// Read-aloud wiring (design 「语音输出四帧」): the Transcript's onSpeak slot
	// was always there — this is the shell side that was never connected. The
	// controller is shared with the composer mini-player/barge-in via the
	// per-client singleton; only the speaking id subscribes here.
	const tts = useTts(client);
	const speakingId = useSyncExternalStore(
		tts.subscribe,
		() => tts.getSnapshot().speakingId,
		() => tts.getSnapshot().speakingId,
	);
	// Mobile empty state gets the time-aware greeting + rotating tip in place
	// of the bare "no activity yet" line (gui DraftComposer parity). While a
	// session is still hydrating the transcript is empty too, and the greeting
	// would announce an existing conversation as brand new — the skeleton owns
	// that window instead. The new-session draft is the one genuinely empty
	// state: it keeps the greeting.
	const draftSession = workspace !== null && focusedSessionId === null;
	// "Hydrating" means a snapshot is still arriving. An ENDED connection is not
	// hydrating — nothing more is coming — yet the old test excluded only `live`,
	// so a peer that timed out sat on a pulsing skeleton forever: the screen said
	// "Loading session…" while the notice underneath said the host never
	// answered. Measured on a device: 6 skeleton rows still animating, phase
	// `ended`. The notice owns that state; the skeleton must stop claiming work.
	const hydrating = entries.length === 0 && stream === null && !draftSession && phase !== "live" && phase !== "ended";
	const emptySlot = mobileSurface ? hydrating ? <TranscriptSkeleton /> : <WelcomeHint {...welcomeProps} /> : undefined;
	// Revert (撤回) is a session-tree operation: branchAt moves the leaf IN
	// PLACE at the target node (TUI /tree parity) — the old leaf and its
	// subtree stay reachable as a sibling branch, never truncated. Nothing is
	// re-sent: the user is parked at the branch point, which is what makes
	// the fork hint and the undo row meaningful (same contract as the desktop
	// 撤回; auto-resending the prompt here would commit the new branch and
	// leave undo with nothing to undo).
	//
	// The RPC answer carries the post-move leaf; the session's own events do
	// not (a tree move appends no entry), so the leaf is tracked locally.
	// `leafPin` is scoped to the session that produced it — switching sessions
	// falls back to the tip instead of pinning an id the new tree lacks.
	interface BranchResult {
		ok?: boolean;
		leafId?: string | null;
	}
	const [leafPin, setLeafPin] = useState<{
		sessionId: string | null;
		/** 移动之前转录尖端的 id:尖端一变,说明用户已从该节点继续。 */
		tipId: string | null;
		leaf: { mode: "tip" } | { mode: "root" } | { mode: "node"; id: string };
	} | null>(null);
	// 撤回后可撤销:原 leaf 变成兄弟分支,再发一次 branchAt 就能回去。
	// `tipId` 与 leafPin 同理 —— 用户从撤回点继续发送就提交了新分支,
	// 撤销窗口随之关闭。
	const [reverted, setReverted] = useState<{
		sessionId: string | null;
		tipId: string | null;
		fromLeafId: string;
		label: string;
	} | null>(null);
	const requestBranch = (messageId: string): Promise<BranchResult> => {
		if (!focusedSessionId) return Promise.reject(new Error("no focused session"));
		return client.rpc<BranchResult>("session.branchAt", {
			sessionId: focusedSessionId,
			messageId,
		});
	};
	// Retry (重试) on an assistant reply regenerates it IN PLACE: the daemon
	// truncates to just before the reply (old reply + tail stay as a sibling
	// branch) and re-runs the agent — no user text re-send (re-sending the
	// producing user message duplicated the turn, user report 2026-10-01).
	const regenerateAt = (messageId: string): void => {
		if (!focusedSessionId) return;
		void client
			.rpc<{ ok?: boolean }>("session.regenerateAt", {
				sessionId: focusedSessionId,
				messageId,
			})
			.then(result => {
				// ok:false = daemon refused (busy / not an assistant reply) —
				// surface it like moveLeaf does; a console.error reads as a
				// dead button on mobile.
				if (result?.ok === false) {
					pushActionToast({ kind: "error", message: t("general.branchFailed") });
				}
			})
			.catch(err => {
				pushActionToast({
					kind: "error",
					message: `${t("general.branchFailed")}: ${err instanceof Error ? err.message : String(err)}`,
				});
			});
	};
	// Fork (分叉): copy the session truncated at this message into a NEW
	// session (non-destructive — original untouched). User messages re-answer
	// via backfilled text; assistant/toolResult nodes pass includeTarget to
	// keep the node and continue from it. The daemon returns the new session
	// id; the GUI switches the workspace focus to it.
	const forkAt = (messageId: string, _text: string | undefined, includeTarget?: boolean): void => {
		if (!focusedSessionId) return;
		void client
			.rpc<{ sessionId?: string | null; sessionFile?: string | null }>("session.forkAt", {
				sessionId: focusedSessionId,
				messageId,
				includeTarget,
			})
			.then(result => {
				if (result.sessionId) client.selectWorkspaceSession(result.sessionId);
				else pushActionToast({ kind: "error", message: t("general.branchFailed") });
			})
			.catch(err => {
				pushActionToast({
					kind: "error",
					message: `${t("general.branchFailed")}: ${err instanceof Error ? err.message : String(err)}`,
				});
			});
	};
	// Branch topology for the transcript's session-tree nav (layer-1 branch
	// bars + sibling switching): child counts keyed by entry id from
	// parentId links, the active path (root → leaf), and switch → branchAt.
	// The branch bar and the mobile breadcrumb consume ONE derivation, so the
	// highlighted path and the breadcrumb can never disagree.
	const tipId = entries.length > 0 ? entries[entries.length - 1]!.id : null;
	// A pin survives only while the transcript tip is still where it was when
	// the branch moved: the daemon moves the leaf without appending, so the
	// first new entry is the user continuing from that node — at which point
	// the view must follow the tip again, not stay on the branch point.
	const pin = leafPin && leafPin.sessionId === focusedSessionId && leafPin.tipId === tipId ? leafPin.leaf : null;
	const outline = useMemo(() => deriveTreeOutline(entries, pin ?? { mode: "tip" }), [entries, pin]);
	const messageLabel = (id: string): string => {
		const entry = entries.find(candidate => candidate.id === id);
		if (entry?.type !== "message") return "";
		const message = entry.message;
		if (message.role === "bashExecution") return message.command.replace(/\s+/g, " ").trim().slice(0, 60);
		return msgText(message).replace(/\s+/g, " ").trim().slice(0, 60);
	};
	/** 把 leaf 移到 `id`。撤回要留撤销入口,面包屑与分支条切换不留(与桌面端
	 *  显式节点切换会清掉撤销浮层一致)。 */
	const moveLeaf = (messageId: string, remember = false): Promise<boolean> => {
		const fromLeafId = outline.leafId;
		return requestBranch(messageId)
			.then(result => {
				if (result.ok === false) {
					pushActionToast({ kind: "error", message: t("general.branchFailed") });
					return false;
				}
				setLeafPin({
					sessionId: focusedSessionId,
					tipId,
					leaf: result.leafId ? { mode: "node", id: result.leafId } : { mode: "root" },
				});
				setReverted(
					remember && fromLeafId
						? { sessionId: focusedSessionId, tipId, fromLeafId, label: messageLabel(messageId) }
						: null,
				);
				return true;
			})
			.catch(err => {
				pushActionToast({
					kind: "error",
					message: `${t("general.branchFailed")}: ${err instanceof Error ? err.message : String(err)}`,
				});
				return false;
			});
	};
	const branchInfo = useMemo(() => {
		if (!focusedSessionId || entries.length === 0) return undefined;
		return {
			childCount: outline.childCount,
			activePathIds: new Set(outline.path.map(node => node.id)),
			onSwitchBranch: (leafEntryId: string) => moveLeaf(leafEntryId),
		};
		// moveLeaf 每次渲染都是新函数,但它只读当次渲染的 outline/entries,
		// 而这两者已在依赖里;把它列为依赖只会让 memo 每次都失效。
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [entries, focusedSessionId, client, outline]);
	// 撤销:原 leaf 仍在树上(撤回从不截断),再发一次 branchAt 就回去了。
	const undoRevert = (): void => {
		const target = reverted;
		if (!target) return;
		void client
			.rpc<{ ok?: boolean; leafId?: string | null }>("session.branchAt", {
				sessionId: target.sessionId ?? focusedSessionId,
				messageId: target.fromLeafId,
			})
			.then(result => {
				if (result.ok === false) {
					pushActionToast({ kind: "error", message: t("general.branchFailed") });
					return;
				}
				setLeafPin({ sessionId: focusedSessionId, tipId, leaf: { mode: "tip" } });
				setReverted(null);
			})
			.catch(err => {
				pushActionToast({
					kind: "error",
					message: `${t("general.branchFailed")}: ${err instanceof Error ? err.message : String(err)}`,
				});
			});
	};
	// Shared 撤回/编辑 composer restore: the reverted prompt — text and
	// pictures — goes back through the restore event. `mode: "replace"`
	// (编辑并重发, an explicit per-message intent) always lands; the default
	// (撤回 / tree moves) lands only in an empty draft — the TUI /tree rule,
	// so a tree move never clobbers text the user already typed.
	const restorePromptToComposer = (id: string, text: string, mode?: "replace"): void => {
		const entry = entries.find(candidate => candidate.id === id);
		const content = entry?.type === "message" ? (entry.message as { content?: unknown }).content : undefined;
		const images = Array.isArray(content)
			? content.filter(
					(block): block is { type: "image"; data: string; mimeType: string } =>
						typeof block === "object" &&
						block !== null &&
						(block as { type?: unknown }).type === "image" &&
						typeof (block as { data?: unknown }).data === "string" &&
						typeof (block as { mimeType?: unknown }).mimeType === "string",
				)
			: [];
		if (text || images.length > 0) {
			window.dispatchEvent(
				new CustomEvent("musepi-gui-restore-prompt", {
					detail: { text, ...(images.length > 0 ? { images } : {}), ...(mode ? { mode } : {}) },
				}),
			);
		}
	};
	return (
		<>
			{mobileSurface && !readOnly && !botChat && !directRoom && (
				<TreeOutlineNav
					outline={outline}
					undo={
						reverted && reverted.sessionId === focusedSessionId && reverted.tipId === tipId
							? { label: reverted.label, onUndo: undoRevert, onDismiss: () => setReverted(null) }
							: null
					}
					// 面包屑点击 = 把 leaf 移到该节点(旧尾部保留为兄弟分支),与
					// 桌面端 switchToNode 同一语义;不滚动到该行。
					onJump={id => void moveLeaf(id)}
				/>
			)}
			<Transcript
				sessionKey={focusedSessionId ?? undefined}
				entries={entries}
				stream={stream}
				streamDone={streamDone}
				jumpRequest={findJumpRequest}
				activeTools={activeTools}
				working={working}
				roundDurations={roundDurations}
				thinkingLevel={thinkingLevel}
				tailAvatar={tailAvatar}
				roomAvatar={roomAvatar}
				roomSpeakerTint={roomSpeakerTint}
				onOpenBot={handleOpenBot}
				approvals={approvalsCount}
				paused={paused}
				lane={lane}
				botChat={botChat}
				directRoom={directRoom}
				serverReactions={serverReactions}
				onToggleReaction={focusedSessionId ? handleToggleReaction : undefined}
				messageLayout={botChat || directRoom ? "bubble" : "flat"}
				host={host}
				emptySlot={emptySlot}
				userGutter={singleParty ? "" : undefined}
				agentGutter={singleParty ? "" : undefined}
				onLoadOlder={client.loadOlderHistory && !historyBlocked ? handleLoadOlder : undefined}
				loadingOlder={loadingOlder}
				historyBlocked={historyBlocked}
				onQuote={handleQuote}
				onOpenTrace={onOpenTrace}
				onOpenCompaction={onOpenCompaction}
				renderMcpApp={renderMcpApp}
				showThinking={transcriptPrefs.showThinking}
				toolCallSummary={transcriptPrefs.toolCallSummary}
				stickyUserPrompt={transcriptPrefs.stickyUserPrompt}
				smoothStreaming={transcriptPrefs.smoothStreaming}
				showTokenUsage={transcriptPrefs.showTokenUsage}
				collapseCompacted={transcriptPrefs.collapseCompacted}
				collapseLongUserMessages={transcriptPrefs.collapseLongUserMessages}
				hideToolActivity={transcriptPrefs.hideToolActivity}
				hideBotToolActivity={transcriptPrefs.hideBotToolActivity}
				taskCardStyle={transcriptPrefs.taskCardStyle}
				colorBlind={transcriptPrefs.colorBlind}
				onRevert={
					treeActionsOff
						? undefined
						: (id, text) => {
								// Await branchAt success before restoring text so a refused
								// tree move never clobbers the composer draft.
								void moveLeaf(id, true).then(ok => {
									if (ok) restorePromptToComposer(id, text);
								});
							}
				}
				// 编辑并重发: same leaf move as 撤回, restoring only after branchAt succeeds.
				onEdit={
					treeActionsOff
						? undefined
						: (id, text) => {
								void moveLeaf(id, true).then(ok => {
									if (ok) restorePromptToComposer(id, text, "replace");
								});
							}
				}
				onRetry={treeActionsOff ? undefined : (id, _text) => regenerateAt(id)}
				onFork={treeActionsOff ? undefined : (id, text, includeTarget) => forkAt(id, text, includeTarget)}
				onSpeak={(text, id) => tts.speak(text, id)}
				speakingId={speakingId}
				onStopSpeak={() => tts.stop()}
				branchInfo={branchInfo}
			/>
		</>
	);
}

/** Subagent rail state: agents/progress/lifecycle change independently of the transcript. */
function AgentsRail({
	client,
	selectedId,
	onSelect,
}: {
	client: SessionClient;
	selectedId: string | null;
	onSelect(id: string | null): void;
}): ReactNode {
	const agents = usePeerSelector(client, s => s.agents);
	const progress = usePeerSelector(client, s => s.progress);
	const lifecycle = usePeerSelector(client, s => s.lifecycle);
	return (
		<AgentsPanel
			agents={agents}
			progress={progress}
			lifecycle={lifecycle}
			selectedId={selectedId}
			onSelect={onSelect}
		/>
	);
}

/** Transient mobile utility panels that render inside `AdaptiveModalSheet`
 *  so they never permanently steal chat width on phone or foldable screens. */
function isMobileUtilityPanel(panel: PeerPanel | null): boolean {
	return (
		panel === "board" ||
		panel === "scheduled" ||
		panel === "marketplace" ||
		panel === "voice" ||
		panel === "dock" ||
		panel === "utilities" ||
		panel === "agents"
	);
}

function mobilePanelTitle(panel: PeerPanel | null): string {
	switch (panel) {
		case "board":
			return t("settings.board");
		case "scheduled":
			return t("settings.scheduledTasks");
		case "marketplace":
			return t("peer.marketplace");
		case "voice":
			return t("settings.voice");
		case "dock":
			return t("settings.workbench");
		case "utilities":
			return t("shell.panelUtilities");
		case "agents":
			return t("shell.panelAgents");
		case "files":
			return t("shell.inspectorFiles");
		case "changes":
			return t("shell.inspectorChanges");
		case "settings":
			return t("settings.settings");
		default:
			return t("general.panels");
	}
}

function Session({
	client,
	onLeave,
	onRejoin,
	currentLink,
	onSwitchTo,
	mobileTab,
	mobileTabDir = "none",
	onMobileTabChange,
	pendingSessionId = null,
	onClearPendingSession,
	pendingFocusApprovalNonce = 0,
	pendingAskPrompt = null,
	onClearPendingAskPrompt,
}: SessionProps): ReactNode {
	const layout = useShellLayout();
	const [railOpen, setRailOpen] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [activePanel, setActivePanel] = useState<PeerPanel | null>(mobileTab === "settings" ? "settings" : null);

	// Mirror the App-owned tab into the session's panel stack. HeaderBar panel
	// switches stay local — the tab bar represents the two destinations, not
	// every transient panel (board / files / voice …).
	//
	// This runs in a LAYOUT effect, not a passive one: the tab bar flips its
	// selected item in the same commit that App's `mobileTab` changes, so a
	// passive effect let one painted frame show Settings as the active tab
	// while the transcript was still on screen — read as a flash on every
	// switch to Settings. A layout effect lands in the same frame as the
	// paint, so the destination and the selection are never out of step.
	useLayoutEffect(() => {
		setActivePanel(current => {
			if (mobileTab === "settings") return "settings";
			if (mobileTab === "chat") return null;
			return current;
		});
	}, [mobileTab]);
	const autoOpenedRef = useRef(false);
	/** Whether the currently open rail came from the wide-layout auto-reveal
	 * rather than a user action. Only the auto-revealed one is retracted when
	 * rotation or folding narrows the window: on compact/medium the rail turns
	 * into an overlay whose backdrop covers the transcript. */
	const railAutoOwnedRef = useRef(false);
	const refreshTranscript = useCallback(() => onRejoin(), [onRejoin]);

	// Low-frequency fields only. The shell never subscribes to the message
	// plane (entries/stream/activeTools) — those live in TranscriptPane.
	const phase = usePeerSelector(client, s => s.phase);
	const endedReason = usePeerSelector(client, s => s.endedReason);
	const header = usePeerSelector(client, s => s.header);
	const state = usePeerSelector(client, s => s.state);
	const agents = usePeerSelector(client, s => s.agents);
	const workspace = usePeerSelector(client, s => s.workspace);
	const focusedSessionId = usePeerSelector(client, s => s.focusedSessionId);
	const readOnly = usePeerSelector(client, s => s.readOnly);
	const working = usePeerSelector(client, s => s.working);

	// Live activity: subscribe directly to the client store so streaming tokens
	// never re-render the shell; deduplicate native pushes by snapshot signature.
	const liveWasActiveRef = useRef(false);
	const liveLastSigRef = useRef("");
	const focusedCard = focusedSessionId ? workspace?.find(card => card.id === focusedSessionId) : undefined;
	// Bot and group chats are named by their ownerName, not a stored/generated title.
	const focusedBotName =
		focusedCard &&
		(focusedCard.kind === "bot" ||
			focusedCard.owner?.kind === "bot" ||
			focusedCard.kind === "group" ||
			focusedCard.owner?.kind === "group")
			? focusedCard.ownerName?.trim() || focusedCard.title?.trim() || t("rail bots")
			: null;
	useEffect(() => {
		const publish = (): void => {
			const snap = client.getSnapshot();
			const activeRow = snap.focusedSessionId
				? snap.workspace?.find(card => card.id === snap.focusedSessionId)
				: undefined;
			const liveTitle =
				activeRow?.ownerName?.trim() || focusedBotName || snap.header?.title?.trim() || t("shell.musepiCollab");
			const activity = projectLiveActivity({
				working: snap.working,
				streaming: snap.stream !== null,
				activeTools: snap.activeTools,
				approvalRequest: snap.approvalRequest,
				uiRequest: snap.uiRequest,
				title: liveTitle,
				wasActive: liveWasActiveRef.current,
				labels: {
					running: t("agents.agentStatusRunning"),
					done: t("agents.agentStatusIdle"),
					approvalNeeded: t("shell.approvalNeeded"),
					approve: t("shell.approveTool"),
					deny: t("shell.denyTool"),
					formatTool: tool => t("general.agentIslandRunningTool", { tool }),
				},
			});
			liveWasActiveRef.current = activity.active;
			const sig = liveActivitySignature(activity);
			if (sig === liveLastSigRef.current) return;
			liveLastSigRef.current = sig;
			mirrorLiveActivity(activity);
		};
		publish();
		return client.subscribe(publish);
	}, [client, focusedBotName]);

	// HarmonyOS Settings Agent bridge: native MuseSettings asks through
	// `window.__musepiSettingsAgent`. The connected daemon path is the same
	// ephemeral-session runner the mobile settings page uses.
	useEffect(() => {
		const host = window as unknown as Record<string, unknown>;
		host.__musepiSettingsAgent = async (prompt: string, model: string, _requestId: string): Promise<string> => {
			const safeModel = model?.trim() || "auto";
			try {
				const { runMobileSettingsAgent } = await import("./components/shell/MobileSettings");
				const result = await runMobileSettingsAgent({
					query: prompt,
					client,
					model: safeModel === "auto" ? null : safeModel,
				});
				return serializeHarmonySettingsAgentResult(result, safeModel);
			} catch (err) {
				return serializeHarmonySettingsAgentResult(
					{
						status: "error",
						model: safeModel,
						message: err instanceof Error ? err.message : String(err),
					},
					safeModel,
				);
			}
		};
		return () => {
			delete host.__musepiSettingsAgent;
		};
	}, [client]);

	// Lock-screen Approve / Deny intents from Android live-activity notifications.
	// Guard against stale actions by checking the active approvalRequest id.
	useEffect(() => {
		return onNativeApprovalAction((requestId, approve) => {
			if (client.approvalRequest?.requestId !== requestId) return;
			client.respondApproval(requestId, approve);
		});
	}, [client]);

	// A system notification for a turn that ended while the app was away. The
	// session socket does not survive the background (the platform cuts TCP
	// without a working long task — measured on device), so a turn that finishes
	// out of sight is otherwise silent until the user comes back.
	//
	// Only while hidden: the transcript is already on screen when the app is
	// visible, so a card there would be noise. `working` going true→false is the
	// end of a turn; the ref keeps the previous value across renders.
	const wasWorking = useRef(false);
	useEffect(() => {
		const settled = wasWorking.current && !working;
		wasWorking.current = working;
		if (!settled || !document.hidden) return;
		mirrorTurnFinished(
			focusedBotName || focusedCard?.ownerName?.trim() || header?.title?.trim() || t("shell.musepiCollab"),
			t("agents.notifyTurnDone"),
		);
	}, [working, focusedBotName, focusedCard, header]);

	// The shell pushes its window FORM, not the device name: the chrome layout
	// (`rail` on a tablet / unfolded foldable / landscape, `bottom` on a phone),
	// the left gutter the rail occupies, and the bottom strip the floating bar
	// occupies. The page swaps one reservation for the other and exposes the
	// breakpoints so the stylesheet can pick a reading column.
	useEffect(() => {
		if (!hasWindowForm()) return;
		const root = document.documentElement;
		const applyChrome = (layout: string, rail: number, reserve?: number): void => {
			if (layout === "rail") {
				root.dataset.harmonyChrome = "rail";
				// The shell reports the PAGE-side gutter (0: its own Row has
				// already placed the WebView past the painted rail), never a
				// window-space width — a positive value here would pad twice.
				root.style.setProperty("--harmony-rail", `${rail}px`);
			} else {
				delete root.dataset.harmonyChrome;
			}
			// The bar strip is inline (inline beats the stylesheet), so the rail
			// layout clears it here instead of fighting it from CSS. `reserve` is
			// the native bar's own geometry (gesture inset + bar + gaps) so the
			// composer dock and the bar can never drift apart.
			root.style.setProperty(
				"--sh-tabbar-space",
				layout === "rail" ? "0px" : `${reserve && reserve > 0 ? reserve : 96}px`,
			);
		};
		const applyForm = (raw: string): void => {
			try {
				const form = JSON.parse(raw) as {
					width?: string;
					height?: string;
					fold?: string;
					rail?: number;
					crease?: { vertical?: boolean } | null;
					desktopMode?: boolean;
					pointer?: string;
					hasHardwareKeyboard?: boolean;
					titleButtonsReserve?: number;
				};
				root.dataset.harmonyWindow = form.width ?? "";
				root.dataset.harmonyHeight = form.height ?? "";
				root.dataset.harmonyFold = form.fold ?? "";
				root.style.setProperty(
					"--harmony-title-reserve",
					`${typeof form.titleButtonsReserve === "number" && form.titleButtonsReserve > 0 ? Math.round(form.titleButtonsReserve) : 0}px`,
				);
				// Crease orientation is a shell fact (`fold` alone cannot tell a
				// laptop half-fold from a book half-fold). The shell reports the
				// hinge band with its shape; the page only records the axis —
				// fold-posture.css keys its vertical-split skeleton off it.
				// No crease reported (null/absent) deletes the attribute;
				// Android/web never send the field and stay unaffected.
				if (form.crease) root.dataset.harmonyCrease = form.crease.vertical === true ? "vertical" : "horizontal";
				else delete root.dataset.harmonyCrease;
				// `form.rail` is the session column's window width (reading
				// column geometry), NOT a page-side gutter — the gutter is
				// applyChrome's number (0: the shell placed the WebView), so
				// the form must not overwrite `--harmony-rail` with it.
				// Desktop capability. The shell is the only party that can tell a
				// desktop window from a large phone: an unfolded foldable is ~940
				// CSS px with a finger for input. Width alone cannot answer it, so
				// the shell reports the combination and this page just records it.
				if (typeof form.desktopMode === "boolean") {
					setReportedDesktopCapability({
						desktopMode: form.desktopMode,
						pointer: form.pointer === "fine" ? "fine" : "coarse",
						hasHardwareKeyboard: form.hasHardwareKeyboard === true,
					});
				}
			} catch {
				// Malformed payload — the previous form keeps describing the window.
			}
		};
		const host = window as unknown as Record<string, unknown>;
		host.__harmonyChrome = applyChrome;
		host.__harmonyWindow = applyForm;
		// The shell pushes on every window change, but a push that lands before
		// this effect registers is simply lost — and unfolding the phone once
		// left the rail overlapping the content because exactly that happened.
		// Re-read the two bridge answers here too: they are synchronous, cheap,
		// and make the page recover on any resize it survives.
		const syncFromShell = (): void => {
			const native = window.harmonyNative;
			if (!native) return;
			// Chrome first, then the form: pass 0 for the page-side gutter (the
			// native Row already places the WebView past the painted rail).
			applyChrome(native.getChromeLayout?.() ?? "bottom", 0);
			const form = native.getWindowForm?.();
			if (form) applyForm(form);
		};
		syncFromShell();
		window.addEventListener("resize", syncFromShell);
		window.addEventListener("orientationchange", syncFromShell);
		return () => {
			window.removeEventListener("resize", syncFromShell);
			window.removeEventListener("orientationchange", syncFromShell);
			delete host.__harmonyChrome;
			delete host.__harmonyWindow;
		};
	}, []);

	// A block's collected choice arrives as one message (see ui-blocks/answers):
	// user decisions travel as a normal prompt, whereas renderer-originated
	// repair diagnostics go through `sendUiRepair` (`display: false` custom
	// message) so they never appear as a synthetic user bubble.
	useEffect(() => {
		const onAnswer = (event: Event): void => {
			const detail = (
				event as CustomEvent<{
					text?: unknown;
					repair?: {
						auto?: boolean;
						signature?: string;
						targetKind?: "ui-block" | "widget";
						artifactKey?: string;
						toolCallId?: string;
						blockHash?: string;
						chainId?: string;
						attempt?: number;
					};
				}>
			).detail;
			const text = typeof detail?.text === "string" ? detail.text : "";
			if (!text) return;
			if (detail?.repair && client.sendUiRepair) {
				void client.sendUiRepair(text, detail.repair).catch(error => {
					console.error("[ui-block] repair failed:", error);
				});
				return;
			}
			void client.sendPrompt(text).catch(error => {
				console.error("[ui-block] answer failed:", error);
			});
		};
		window.addEventListener(UI_BLOCK_ANSWER_EVENT, onAnswer);
		return () => window.removeEventListener(UI_BLOCK_ANSWER_EVENT, onAnswer);
	}, [client]);

	const subCount = agents.filter(a => a.kind === "sub").length;
	const agentIds = useMemo(() => new Set(agents.map(a => a.id)), [agents]);
	const bridge = electronBridge();
	const toolHost = useMemo<ToolRenderHost>(
		() => ({
			hasAgent: id => agentIds.has(id),
			openAgent: id => {
				if (agentIds.has(id)) setSelectedId(id);
			},
			...(bridge?.openPath
				? {
						openFile: (path: string) => bridge.openPath!(path),
						revealFile: (path: string) => {
							const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
							return bridge.openPath!(index > 0 ? path.slice(0, index) : path);
						},
					}
				: {
						openFile: (path: string) => openFileInPanel(path),
						revealFile: (path: string) => {
							const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
							return openFileInPanel(index > 0 ? path.slice(0, index) : path);
						},
					}),
			...(client.restoreEntryPayload
				? {
						restoreEntryPayload: (entryId: string) => client.restoreEntryPayload!(entryId),
					}
				: {}),
			sendPrompt: text => {
				void client.sendPrompt(text).catch(error => {
					console.error("[transcript] prompt failed:", error);
				});
			},
			// A page that holds the turn answers its own tool call here; the daemon
			// settles the pending `widget` execute and the turn continues.
			answerWidget: async (toolCallId, text, data) => {
				await client.rpc("widget.answer", { toolCallId, text, data });
			},
			// User-message attachment cards: size probe and paged text preview.
			// Both methods already exist on the daemon; the host only exposes them.
			attachment: {
				stat: hash => client.rpc<AttachmentStatResult>("attachment.stat", { hash }),
				read: (hash, offset, limit) =>
					client.rpc<AttachmentGetResult | { error: string }>("attachment.get", { hash, offset, limit }),
			},
		}),
		// eslint-disable-next-line react-hooks/exhaustive-deps -- bridge is a stable window property
		[agentIds, client, bridge],
	);

	// Wide screens can reveal the first subagent without covering the transcript.
	// Compact and medium rails are overlays, so only an explicit action opens them.
	// Retract the auto-revealed rail when the window narrows (rotation, folding or
	// a desktop resize): leaving it open swaps the split column for a backdrop
	// that hides the transcript and clips messages at the overlay's edge.
	useEffect(() => {
		if (layout === "wide") {
			if (subCount > 0 && !autoOpenedRef.current) {
				autoOpenedRef.current = true;
				railAutoOwnedRef.current = true;
				setRailOpen(true);
			}
			return;
		}
		if (railAutoOwnedRef.current) {
			railAutoOwnedRef.current = false;
			// Re-arm so returning to a wide layout reveals the rail again.
			autoOpenedRef.current = false;
			setRailOpen(false);
		}
	}, [layout, subCount]);

	const mobile = useMobileSurface();
	/** Inner foldable screen: the chat stays visible beside a centred panel, so
	 *  a panel no longer replaces the conversation the way it does on the
	 *  one-pane outer screen. */
	const foldScreen = useFoldScreen();
	const innerScreen = mobile && foldScreen === "inner";
	const draftSession = mobile && workspace !== null && focusedSessionId === null;
	const title = draftSession
		? t("settings.newSession")
		: (focusedBotName ?? header?.title ?? state?.sessionName ?? t("settings.session2"));
	useEffect(() => {
		document.title = `${title} · ${t("shell.musepiCollab")}`;
	}, [title]);

	const drawerAgent = selectedId != null ? agents.find(a => a.id === selectedId) : undefined;
	const inWorkspace = workspace !== null && focusedSessionId === null && !mobile;
	// Mobile 列表↔会话 morph (M1.10 §3.3 批次 B): freeze + collapse the
	// outgoing scene and cache the shared-element rects before the state
	// flip commits. Desktop/web shells keep the plain hard switch — the
	// navigation paths outside the mobile shell never change.
	const stageMobileSceneMorph = useCallback((): void => {
		if (!isMobileSurface()) return;
		const root =
			document.querySelector<HTMLElement>(".sh-workspace") ?? document.querySelector<HTMLElement>(".sh-content");
		if (!root) return;
		cacheMorphRects(document);
		stageLeavingScene(root);
	}, []);
	const selectSession = useCallback(
		(id: string): void => {
			if (inWorkspace) stageMobileSceneMorph();
			setSplitDraft(false);
			setActivePanel(null);
			onMobileTabChange?.("chat");
			client.selectWorkspaceSession(id);
		},
		[client, inWorkspace, onMobileTabChange, stageMobileSceneMorph],
	);
	const backToWorkspace = useCallback((): void => {
		// Back is only reachable while a session is focused (workspace →
		// session direction), and only the transcript scene morphs — a panel
		// occupies .sh-content when one is open.
		if (!inWorkspace && activePanel === null) stageMobileSceneMorph();
		client.selectWorkspaceSession(null);
	}, [activePanel, client, inWorkspace, stageMobileSceneMorph]);
	/** Two-bot DM room (see TranscriptPane's directRoom): same verdict as
	 *  there — card `dm` flag, with the `dm-` group-owner fallback. */
	const directRoom = usePeerSelector(client, s => {
		const card = s.workspace?.find(c => c.id === s.focusedSessionId);
		return card?.dm === true || (card?.owner?.kind === "group" && card.owner.id.startsWith("dm-"));
	});
	/** The last non-DM session, for the DM close capsule's return target
	 *  (desktop parity: a DM is a detour, not a destination). */
	const lastNonDmSessionRef = useRef<string | null>(null);
	useEffect(() => {
		if (focusedSessionId && !directRoom) lastNonDmSessionRef.current = focusedSessionId;
	}, [focusedSessionId, directRoom]);
	const closeDirectRoom = useCallback((): void => {
		const target = lastNonDmSessionRef.current;
		if (target && target !== focusedSessionId) selectSession(target);
		else backToWorkspace();
	}, [backToWorkspace, focusedSessionId, selectSession]);
	const newSession = useCallback((): void => {
		setActivePanel(null);
		setRailOpen(false);
		setSplitDraft(true);
		client.selectWorkspaceSession(null);
		// A new session is a chat destination: leaving the pill on Settings
		// after starting one showed the conversation behind a tab that claimed
		// to be somewhere else.
		onMobileTabChange?.("chat");
	}, [client, onMobileTabChange]);

	const sessionCwd = state?.cwd ?? null;
	/** The panel body, shared by the outer full page and the inner screen's
	 *  centred modal so the two surfaces can never drift apart. */
	const renderActivePanel = (): ReactNode => (
		<Suspense fallback={null}>
			{activePanel === "board" && <BoardPanel client={client} />}
			{activePanel === "scheduled" && <ScheduledPanel client={client} cwd={sessionCwd} readOnly={readOnly} />}
			{activePanel === "files" && (
				<WorkspacePanel client={client} cwd={sessionCwd} readOnly={readOnly} initialTab="files" />
			)}
			{activePanel === "changes" && (
				<WorkspacePanel client={client} cwd={sessionCwd} readOnly={readOnly} initialTab="changes" />
			)}
			{activePanel === "utilities" && (
				<WorkspacePanel
					client={client}
					cwd={sessionCwd}
					readOnly={readOnly}
					initialTab="terminal"
					tabs={["terminal", "notes", "mcp"]}
				/>
			)}
			{activePanel === "agents" && <AgentsRail client={client} selectedId={selectedId} onSelect={setSelectedId} />}
			{activePanel === "marketplace" && <MarketplacePanel client={client} />}
			{activePanel === "dock" && <CompatSlotHost slot="panel.tab.dock" className="sh-compat-panel" />}
			{activePanel === "voice" && <VoicePanel client={client} />}
			{activePanel === "settings" && (
				<MobileSettings
					client={client}
					currentLink={currentLink}
					phase={phase}
					onSwitchTo={onSwitchTo}
					onLeave={onLeave}
				/>
			)}
		</Suspense>
	);
	// Android back key: each layer registers its own close handler on the
	// shared back stack (lib/back-stack). dispatchBack() walks from the
	// topmost modal down; the first handler returning true consumes the
	// press, so exactly one layer closes per back press (never two).
	useBackLayer(
		100,
		selectedId !== null,
		useCallback(() => {
			setSelectedId(null);
			return true;
		}, []),
	);
	useBackLayer(
		80,
		railOpen,
		useCallback(() => {
			setRailOpen(false);
			return true;
		}, []),
	);
	const panelRef = useRef<HTMLDivElement>(null);
	const onPanelBackProgress = usePredictiveBack(panelRef);
	useBackLayer(
		60,
		activePanel !== null,
		useCallback(() => {
			// Closing a destination closes it in BOTH owners. Leaving `mobileTab`
			// on Settings is what made the pill claim a destination the screen had
			// already left.
			setActivePanel(null);
			onMobileTabChange?.("chat");
			return true;
		}, [onMobileTabChange]),
		onPanelBackProgress,
	);
	const desktop = useDesktopSurface();
	const mobileTouch = mobile && !desktop;
	const splitViewport = useMobileSplitMode(mobile, desktop);
	const splitMode = splitViewport && workspace !== null;
	const inspectorSplitViewport = useMobileInspectorSplitMode(mobile, desktop);
	const [inspectorSplitRatio, setInspectorSplitRatio] = useState(() => readStoredMobileSplitRatio());
	const [splitSidebarOpen, setSplitSidebarOpen] = useState(true);
	const [splitDraft, setSplitDraft] = useState(false);
	const lastBackPressRef = useRef(0);
	useBackLayer(
		40,
		workspace !== null && focusedSessionId !== null,
		useCallback(() => {
			if (mobileTouch && !splitMode) {
				// On phone, Back inside a session opens SessionsSheet instead of
				// dumping the user onto a blank New Session draft.
				window.dispatchEvent(new CustomEvent("musepi:open-sessions"));
				return true;
			}
			backToWorkspace();
			return true;
		}, [backToWorkspace, mobileTouch, splitMode]),
	);
	useBackLayer(
		10,
		mobileTouch && !splitMode && (workspace === null || focusedSessionId === null),
		useCallback(() => {
			const now = Date.now();
			if (now - lastBackPressRef.current < DOUBLE_BACK_EXIT_MS) {
				lastBackPressRef.current = 0;
				return false;
			}
			lastBackPressRef.current = now;
			pushActionToast({ kind: "info", message: t("tools.backPressAgainExit") });
			return true;
		}, []),
	);

	// The LIVE half of the launcher shortcut & Android home-widget deep links.
	// Placed after splitMode so "sessions" can open the split sidebar on tablets
	// or the phone SessionsSheet via musepi:open-sessions.
	useEffect(() => {
		if (!isMobileShell()) return;
		const applyShortcut = (action: string | null | undefined): void => {
			if (action === "new-session") {
				newSession();
			} else if (action === "sessions") {
				setActivePanel(null);
				setRailOpen(false);
				onMobileTabChange?.("chat");
				if (splitMode) {
					setSplitSidebarOpen(true);
				} else {
					window.dispatchEvent(new CustomEvent("musepi:open-sessions"));
				}
			}
		};
		const pending = consumePendingShortcut(["new-session", "sessions"]);
		if (pending) applyShortcut(pending);
		const onShortcut = (event: Event): void => {
			applyShortcut((event as CustomEvent<{ action: string }>).detail?.action);
		};
		window.addEventListener(SHORTCUT_EVENT, onShortcut);
		return () => window.removeEventListener(SHORTCUT_EVENT, onShortcut);
	}, [newSession, onMobileTabChange, splitMode]);
	const [inspectorTab, setInspectorTab] = useState<InspectorTab | null>(null);
	const [devicesOpen, setDevicesOpen] = useState(false);
	const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
	const [laneIdentities, setLaneIdentities] = useState<LaneIdentity[]>([]);
	const refreshLaneIdentities = useCallback((): void => {
		void Promise.all([client.rpc("bot.list").catch(() => []), client.rpc("group.list").catch(() => [])]).then(
			([bots, groups]) => {
				setLaneIdentities([...parseLaneIdentities(bots, "bot"), ...parseLaneIdentities(groups, "group")]);
			},
		);
	}, [client]);
	useEffect(() => {
		refreshLaneIdentities();
	}, [refreshLaneIdentities, workspace?.length]);
	useEffect(() => {
		if (!(client instanceof HostClient)) return;
		return client.onDaemonEvent(payload => {
			if (payload.type === "bots.changed") refreshLaneIdentities();
		});
	}, [client, refreshLaneIdentities]);
	const hostMode = client instanceof HostClient;
	const [openTrace, setOpenTrace] = useState<{ trace: TurnTrace; target?: TurnTraceTarget } | null>(null);
	const [openCompaction, setOpenCompaction] = useState<Extract<SessionEntry, { type: "compaction" }> | null>(null);
	const replayingOpenFileRef = useRef(false);
	const pendingOpenFileRef = useRef<{ path: string; line?: number } | null>(null);
	useEffect(() => {
		if (!pendingSessionId) return;
		if (workspace?.some(row => row.id === pendingSessionId)) {
			selectSession(pendingSessionId);
			onClearPendingSession?.();
		} else if (phase === "live" || phase === "workspace") {
			selectSession(pendingSessionId);
			onClearPendingSession?.();
		}
	}, [onClearPendingSession, pendingSessionId, phase, selectSession, workspace]);
	const handledApprovalNonceRef = useRef(0);
	useEffect(() => {
		if (pendingFocusApprovalNonce <= 0 || pendingFocusApprovalNonce === handledApprovalNonceRef.current) return;
		if (workspace === null && phase !== "live") return;
		handledApprovalNonceRef.current = pendingFocusApprovalNonce;
		const awaiting = workspace?.find(row => {
			const rec = row as unknown as Record<string, unknown>;
			return rec.presence === "waiting" || rec.presence === "approval";
		});
		if (awaiting && awaiting.id !== focusedSessionId) {
			selectSession(awaiting.id);
		}
		const timer = window.setTimeout(() => {
			document.querySelector(".sh-approval")?.scrollIntoView?.({ behavior: "smooth", block: "center" });
		}, 120);
		return () => window.clearTimeout(timer);
	}, [focusedSessionId, pendingFocusApprovalNonce, phase, selectSession, workspace]);
	useEffect(() => {
		if (!pendingAskPrompt?.text) return;
		const timer = window.setTimeout(() => {
			window.dispatchEvent(
				new CustomEvent("musepi-gui-restore-prompt", {
					detail: { text: pendingAskPrompt.text, mode: "replace" },
				}),
			);
			onClearPendingAskPrompt?.();
		}, 80);
		return () => window.clearTimeout(timer);
	}, [onClearPendingAskPrompt, pendingAskPrompt]);
	const openBotIdentity = useCallback(
		(botId: string): void => {
			void client
				.rpc<{ sessionId?: string }>("bot.open", { botId })
				.then(res => {
					if (res?.sessionId) selectSession(res.sessionId);
				})
				.catch(() => {
					pushActionToast({ kind: "error", message: t("agents.botsLoadFailed") });
				});
		},
		[client, selectSession],
	);
	const openGroupIdentity = useCallback(
		(groupId: string): void => {
			void client
				.rpc<{ sessionId?: string }>("group.open", { groupId })
				.then(res => {
					if (res?.sessionId) selectSession(res.sessionId);
				})
				.catch(() => {
					pushActionToast({ kind: "error", message: t("agents.botsLoadFailed") });
				});
		},
		[client, selectSession],
	);
	useEffect(() => {
		const dismiss = (): void => setDevicesOpen(false);
		window.addEventListener(DISMISS_TRANSIENT_EVENT, dismiss);
		return () => window.removeEventListener(DISMISS_TRANSIENT_EVENT, dismiss);
	}, []);
	useEffect(() => {
		if (mobileTab !== "chat") setInspectorTab(null);
	}, [mobileTab]);
	const openInspector = useCallback(
		(tab: InspectorTab): void => {
			setActivePanel(null);
			onMobileTabChange?.("chat");
			setInspectorTab(tab);
			if (splitMode) setSplitSidebarOpen(false);
			setRailOpen(false);
		},
		[onMobileTabChange, splitMode],
	);
	useEffect(() => {
		if (!mobileTouch) return;
		const onOpenInspector = (event: Event): void => {
			const detail = (event as CustomEvent<{ tab?: InspectorTab }>).detail;
			const tab = detail?.tab;
			openInspector(tab === "changes" || tab === "terminal" || tab === "preview" ? tab : "files");
		};
		const onOpenFile = (event: Event): void => {
			if (replayingOpenFileRef.current) return;
			const detail = (event as CustomEvent<{ path?: unknown; line?: unknown }>).detail;
			const filePath = typeof detail?.path === "string" ? detail.path.trim() : "";
			if (!filePath) return;
			const line = typeof detail?.line === "number" && Number.isFinite(detail.line) ? detail.line : undefined;
			pendingOpenFileRef.current = { path: filePath, ...(line !== undefined ? { line } : {}) };
			openInspector("files");
		};
		window.addEventListener("musepi:open-inspector", onOpenInspector);
		window.addEventListener("musepi-open-file", onOpenFile);
		return () => {
			window.removeEventListener("musepi:open-inspector", onOpenInspector);
			window.removeEventListener("musepi-open-file", onOpenFile);
		};
	}, [mobileTouch, openInspector]);
	useEffect(() => {
		if (!mobileTouch || inspectorTab !== "files" || !pendingOpenFileRef.current) return;
		const target = pendingOpenFileRef.current;
		pendingOpenFileRef.current = null;
		const timer = window.setTimeout(() => {
			replayingOpenFileRef.current = true;
			try {
				void openFileInPanel(target.path, target.line !== undefined ? { line: target.line } : undefined);
			} finally {
				replayingOpenFileRef.current = false;
			}
		}, 120);
		return () => window.clearTimeout(timer);
	}, [inspectorTab, mobileTouch]);
	const toggleSplitSidebar = useCallback((): void => {
		setSplitSidebarOpen(open => {
			const next = !open;
			if (next) setInspectorTab(null);
			return next;
		});
	}, []);
	const selectPanel = useCallback(
		(panel: PeerPanel | null): void => {
			if (mobileTouch && (panel === "files" || panel === "changes")) {
				setActivePanel(null);
				onMobileTabChange?.("chat");
				setInspectorTab(current => {
					const next = current === panel ? null : panel;
					if (next !== null && splitMode) setSplitSidebarOpen(false);
					return next;
				});
				return;
			}
			if (panel === null) {
				setActivePanel(null);
				onMobileTabChange?.("chat");
				return;
			}
			setActivePanel(panel);
		},
		[mobileTouch, onMobileTabChange, splitMode],
	);
	const openConnectFlow = useCallback((): void => {
		if (onMobileTabChange) {
			onMobileTabChange("connect");
			return;
		}
		onLeave();
	}, [onLeave, onMobileTabChange]);
	const savedHosts = loadHosts();
	const currentHostId = currentLink ? hostIdForLink(currentLink) : null;
	const currentHostRecord = currentHostId ? savedHosts.find(host => host.id === currentHostId) : undefined;
	const activeHostName = currentHostRecord?.label ?? (currentLink ? hostOf(currentLink) : t("shell.devicesRemote"));
	const hostPillLabel =
		selectedHostId === null
			? t("shell.allDevices")
			: (savedHosts.find(host => host.id === selectedHostId)?.label ?? activeHostName);
	const activeProjectLabel = projectBasename(state?.cwd ?? focusedCard?.cwd) || null;
	const welcomeProps = useMemo<WelcomeHintProps>(
		() => ({
			hostLabel: activeHostName,
			onOpenDevices: () => setDevicesOpen(true),
			projectLabel: activeProjectLabel,
			onOpenWorkspace: activeProjectLabel ? () => selectPanel("files") : undefined,
		}),
		[activeHostName, activeProjectLabel, selectPanel],
	);
	// Once per connection: discover which seats the host has, then mount the
	// compiled components it publishes into those seats.
	//
	// Both are fired here rather than per surface. The host compiles its extension
	// graph on a cold call, so four components asking at mount would be one compile
	// and three waits on the same in-flight promise. Mounting after discovery also
	// keeps a failed discovery from paying for a compile it cannot use.
	//
	// This is the hybrid the app is built for: the shipped UI is the floor and is
	// what the reader sees when the host is unreachable, and the host's own plugins
	// are added on top when it answers.
	useEffect(() => {
		let alive = true;
		void (async () => {
			// A new client is a new host (or a fresh socket to the same one):
			// seats cached from the previous connection belong to it, and a
			// failed read must not pin empty seats across the switch.
			resetSlotSnapshot();
			await loadSlotSnapshot(client);
			if (!alive) return;
			await mountHostExtensions((method, params) =>
				client.rpc(method, params as Record<string, unknown> | undefined),
			);
		})();
		return () => {
			alive = false;
		};
	}, [client]);
	const surface = desktop ? "desktop" : mobile ? "mobile" : undefined;
	// Find-in-conversation. The sheet produces a message TIMESTAMP and the
	// transcript addresses rows by entry id, so the translation has to happen
	// where `entries` is in scope — that is TranscriptPane, not here. This level
	// only carries the request down and bumps a nonce so the same hit can be
	// jumped to twice.
	const [findOpen, setFindOpen] = useState(false);
	const [findTarget, setFindTarget] = useState<{ timestampMs: number; nonce: number } | null>(null);
	const findNonceRef = useRef(0);
	const jumpToFindHit = useCallback((timestampMs: number): void => {
		findNonceRef.current += 1;
		setFindTarget({ timestampMs, nonce: findNonceRef.current });
		setFindOpen(false);
	}, []);
	const mobileUtilityModalOpen = mobileTouch && !inWorkspace && isMobileUtilityPanel(activePanel);
	const inlinePanelOpen = activePanel !== null && !mobileUtilityModalOpen;
	const inspectorActive = mobileTouch && !inWorkspace && inspectorTab !== null;
	const inspectorSplitActive = inspectorSplitViewport && inspectorActive;
	useEffect(() => {
		if (!inspectorSplitActive) return;
		if (!railAutoOwnedRef.current && !railOpen) return;
		railAutoOwnedRef.current = false;
		setRailOpen(false);
	}, [inspectorSplitActive, railOpen]);
	const splitQuietEmpty =
		splitMode &&
		!inlinePanelOpen &&
		focusedSessionId === null &&
		!splitDraft &&
		!inspectorActive &&
		(workspace?.length ?? 0) > 0;
	const splitWelcomeDraft =
		splitMode &&
		!inlinePanelOpen &&
		focusedSessionId === null &&
		!inspectorActive &&
		(splitDraft || (workspace?.length ?? 0) === 0);

	const detailContent = (
		<>
			{splitQuietEmpty || splitWelcomeDraft ? (
				<div className="ms-detail-topbar">
					<button
						type="button"
						className="ms-sidebar-toggle"
						data-split-sidebar-toggle=""
						onClick={toggleSplitSidebar}
						title={splitSidebarOpen ? t("shell.collapseSidebar") : t("shell.expandSidebar")}
						aria-label={splitSidebarOpen ? t("shell.collapseSidebar") : t("shell.expandSidebar")}
						aria-expanded={splitSidebarOpen}
					>
						<PanelLeft size={16} aria-hidden="true" />
					</button>
				</div>
			) : (
				<HeaderBar
					client={client}
					railOpen={railOpen}
					onToggleRail={() => {
						// The user owns the rail from here on; a later resize must not
						// close it behind their back.
						railAutoOwnedRef.current = false;
						setRailOpen(open => !open);
					}}
					onLeave={onLeave}
					onBack={focusedSessionId !== null && workspace !== null ? backToWorkspace : undefined}
					activePanel={activePanel}
					activeInspectorTab={inspectorActive ? inspectorTab : null}
					currentLink={currentLink}
					onSwitchTo={onSwitchTo}
					onSelectPanel={selectPanel}
					sessions={workspace}
					focusedSessionId={focusedSessionId}
					onSelectSession={selectSession}
					onNewSession={newSession}
					findOpen={findOpen}
					onToggleFind={() => setFindOpen(open => !open)}
					splitSidebarOpen={splitMode ? splitSidebarOpen : undefined}
					onToggleSplitSidebar={splitMode ? toggleSplitSidebar : undefined}
					onOpenDevices={mobile ? () => setDevicesOpen(true) : undefined}
					externalLaneIdentities={laneIdentities}
				/>
			)}
			{client.plaintext && <PlaintextBanner />}
			<main className="sh-main">
				{inWorkspace && workspace !== null ? (
					<WorkspaceView
						client={client}
						sessions={workspace}
						onSelect={selectSession}
						onCreateSession={() => client.rpc("session.create", {})}
						onDeleteSession={id => client.rpc("session.delete", { sessionId: id })}
						onRenameSession={(id, title) => client.rpc("session.rename", { sessionId: id, title })}
						onStopSession={id => client.rpc("session.abort", { sessionId: id })}
						mobile={mobile}
					/>
				) : splitQuietEmpty ? (
					<section className="sh-content" data-rail="false">
						<div className="ms-empty-pane" data-split-empty-pane="">
							<ThemeWallpaperLayer surface="home" />
							<p className="ms-empty-prompt">{t("shell.splitEmptyPrompt")}</p>
						</div>
					</section>
				) : inlinePanelOpen && (!innerScreen || splitMode || activePanel === "settings") ? (
					// Full-page destination panel (Settings on mobile, or desktop panels).
					<section
						key={`tab-panel-${activePanel}`}
						className="sh-content"
						data-rail="false"
						data-tab-scene={mobileTab}
						data-tab-dir={mobileTabDir}
					>
						<div ref={panelRef} className="sh-panel">
							{renderActivePanel()}
						</div>
					</section>
				) : (
					<section
						key="tab-chat"
						className="sh-content"
						data-rail={railOpen ? "true" : "false"}
						data-tab-scene={!inlinePanelOpen ? mobileTab : undefined}
						data-tab-dir={!inlinePanelOpen ? mobileTabDir : undefined}
					>
						<div className="sh-transcript">
							{mobile && <ThemeWallpaperLayer surface="chat" />}
							<PullToRefresh onRefresh={refreshTranscript}>
								<TranscriptPane
									client={client}
									host={toolHost}
									findTarget={findTarget}
									welcomeProps={mobile ? welcomeProps : undefined}
									laneIdentities={laneIdentities}
									onOpenBotIdentity={openBotIdentity}
									onOpenTrace={(trace, target) => setOpenTrace({ trace, target })}
									onOpenCompaction={entry => setOpenCompaction(entry)}
									renderMcpApp={mobile ? meta => <MobileMcpAppPreview meta={meta} /> : undefined}
								/>
							</PullToRefresh>
							<ComputerViewerPip client={client} />
						</div>
					</section>
				)}
			</main>
			{/* Transient mobile utility panels (board, scheduled, agents, marketplace,
			 * voice, dock, tools/MCP) mount inside AdaptiveModalSheet: bottom sheet on
			 * portrait phone (<600px), centred floating modal on foldable/tablet (>=600px),
			 * keeping chat intact underneath. */}
			{mobileTouch && (
				<AdaptiveModalSheet
					open={mobileUtilityModalOpen}
					title={mobilePanelTitle(activePanel)}
					titleAlign="left"
					size="md"
					backPriority={60}
					sheetKind={activePanel ?? "panel"}
					backdropClassName="sh-panel-modal-backdrop"
					sheetClassName="sh-panel-modal"
					onClose={() => {
						setActivePanel(null);
						onMobileTabChange?.("chat");
					}}
					body={mobileUtilityModalOpen ? renderActivePanel() : null}
				/>
			)}
			{railOpen && !inWorkspace && !inlinePanelOpen && !splitQuietEmpty && (
				<>
					<div
						className="sh-rail-backdrop"
						onClick={() => {
							railAutoOwnedRef.current = false;
							setRailOpen(false);
						}}
					/>
					<aside className="sh-rail">
						<AgentsRail client={client} selectedId={selectedId} onSelect={setSelectedId} />
					</aside>
				</>
			)}
			{/* Docked asks sit above the composer so Submit clears the floating tab bar. */}
			{!inWorkspace && !splitQuietEmpty && !inlinePanelOpen && (
				<MobileInteractiveDock client={client} sessionId={focusedSessionId} />
			)}
			{/* The composer stays on chat/welcome drafts and behind adaptive modal
			 * sheets; the quiet split empty state and full-page Settings hide it. */}
			{!inWorkspace && !splitQuietEmpty && !inlinePanelOpen && !directRoom && (
				<>
					<CompatSlotHost slot="conversation.composer.dock" className="sh-compat-dock" />
					<Composer client={client} draftScope={currentLink} />
				</>
			)}
			{!inWorkspace && directRoom && <DmCloseCapsule onClose={closeDirectRoom} />}
			{!inWorkspace && !splitQuietEmpty && !inlinePanelOpen && <ApprovalCard client={client} />}
			{mobileTouch && !inWorkspace && !inlinePanelOpen && (
				<MobileBtwOverlay client={client} sessionId={focusedSessionId} />
			)}
			{openCompaction && (
				<AdaptiveModalSheet
					open
					title={t("tools.compactionSummaryTitle")}
					titleAlign="left"
					size="md"
					backPriority={90}
					sheetKind="compaction"
					onClose={() => setOpenCompaction(null)}
					body={<div className="sh-meta-sheet-body">{openCompaction.summary}</div>}
				/>
			)}
			{openTrace && (
				<AdaptiveModalSheet
					open
					title={t("tools.turnTraceTitle")}
					titleAlign="left"
					size="md"
					backPriority={90}
					sheetKind="trace"
					onClose={() => setOpenTrace(null)}
					body={<pre className="sh-meta-sheet-body">{JSON.stringify(openTrace.trace, null, 2)}</pre>}
				/>
			)}
			{/* Find sits above the transcript and below the sheets that own a
			 * destructive decision: a search result must never cover an approval
			 * card or a confirm. */}
			<FindSheet
				client={client}
				sessionId={focusedSessionId}
				open={findOpen && !inWorkspace && !inlinePanelOpen && !splitQuietEmpty}
				onClose={() => setFindOpen(false)}
				onJump={jumpToFindHit}
			/>
			{!inWorkspace && !inlinePanelOpen && <CompatSlotHost slot="statusbar" className="sh-compat-statusbar" />}
		</>
	);

	return (
		<div
			className={[
				"sh-app",
				splitMode ? "sh-app--split" : null,
				inspectorSplitActive && !splitMode ? "sh-app--inspector-split" : null,
				isCompatShell() ? "sh-app--compat" : null,
				hostMode ? "sh-app--host" : null,
			]
				.filter(Boolean)
				.join(" ")}
			data-layout={layout}
			data-surface={surface}
			data-split={splitMode ? "true" : undefined}
			data-inspector-open={inspectorSplitActive ? "true" : undefined}
			data-inspector-split={inspectorSplitActive ? "true" : undefined}
			style={
				inspectorSplitActive
					? ({ ["--mi-chat-share" as string]: String(inspectorSplitRatio) } as CSSProperties)
					: undefined
			}
		>
			{isCompatShell() && <div className="compat-titlebar" aria-hidden="true" />}
			{splitMode && workspace !== null ? (
				<>
					<MobileSplitSidebar
						open={splitSidebarOpen}
						sessions={workspace}
						focusedSessionId={focusedSessionId}
						hostPillLabel={hostPillLabel}
						hostRowName={activeHostName}
						client={client}
						laneIdentities={laneIdentities}
						onOpenDevices={() => setDevicesOpen(true)}
						onOpenSettings={() => selectPanel(activePanel === "settings" ? null : "settings")}
						onSelectSession={selectSession}
						onNewSession={newSession}
						onOpenBot={openBotIdentity}
						onOpenGroup={openGroupIdentity}
						onRefresh={refreshTranscript}
					/>
					<div className="ms-detail" data-mobile-split-detail="">
						{detailContent}
					</div>
					{inspectorActive && inspectorTab !== null && inspectorSplitViewport && (
						<>
							<MobileSplitDivider ratio={inspectorSplitRatio} onRatioChange={setInspectorSplitRatio} />
							<MobileInspectorPane
								open
								mode="split"
								client={client}
								cwd={sessionCwd}
								readOnly={readOnly}
								activeTab={inspectorTab}
								onTabChange={setInspectorTab}
								onClose={() => setInspectorTab(null)}
								sidebarOpen={splitSidebarOpen}
								onToggleSidebar={toggleSplitSidebar}
								splitRatio={inspectorSplitRatio}
							/>
						</>
					)}
				</>
			) : inspectorSplitActive && inspectorTab !== null ? (
				<>
					<div className="ms-detail" data-mobile-split-detail="">
						{detailContent}
					</div>
					<MobileSplitDivider ratio={inspectorSplitRatio} onRatioChange={setInspectorSplitRatio} />
					<MobileInspectorPane
						open
						mode="split"
						client={client}
						cwd={sessionCwd}
						readOnly={readOnly}
						activeTab={inspectorTab}
						onTabChange={setInspectorTab}
						onClose={() => setInspectorTab(null)}
						splitRatio={inspectorSplitRatio}
					/>
				</>
			) : (
				<>
					{detailContent}
					{mobileTouch && inspectorActive && inspectorTab !== null && (
						<MobileInspectorPane
							open
							mode="sheet"
							client={client}
							cwd={sessionCwd}
							readOnly={readOnly}
							activeTab={inspectorTab}
							onTabChange={setInspectorTab}
							onClose={() => setInspectorTab(null)}
						/>
					)}
				</>
			)}
			{drawerAgent && (
				<>
					<div className="ag-drawer-backdrop" onClick={() => setSelectedId(null)} />
					<AgentDrawer
						agent={drawerAgent}
						client={client}
						readOnly={readOnly}
						host={toolHost}
						onClose={() => setSelectedId(null)}
					/>
				</>
			)}
			<Banners
				phase={phase}
				endedReason={endedReason}
				onRejoin={onRejoin}
				onNewLink={onLeave}
				onPairAgain={openConnectFlow}
				// On a phone the ended card belongs to the chat destination; over
				// 连接/设置 it was a modal with no dismiss covering live controls.
				blocking={!mobile || mobileTab === "chat"}
			/>
			<Toasts />
			{mobile && (
				<DevicesSheet
					open={devicesOpen}
					onClose={() => setDevicesOpen(false)}
					currentLink={currentLink}
					phase={phase}
					selectedHostId={selectedHostId}
					onSelectHostFilter={setSelectedHostId}
					onSwitchTo={onSwitchTo}
					onConnectNew={openConnectFlow}
				/>
			)}
		</div>
	);
}
