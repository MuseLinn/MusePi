/**
 * 「电脑操作」tab —— 这个 Bot 使用的那台电脑：屏幕、开关、能做什么、授权状态。
 *
 * 为什么这四件事放在一起：一个人打开这个页，问的其实是一个问题——"它现在
 * 能不能自己动我的电脑，动到什么程度，动的又是我哪块屏"。所以顺序是：
 * 看（屏幕预览）→ 能不能（开关）→ 能做什么（动作清单）→ 系统让不让（权限）。
 * 任何一段单独放都会让人再去别处找。
 *
 * 屏幕预览用的是本项目自己的实时帧（`details.viewer`，2 fps、480px 长边），
 * 不是定时截一张补一张的做法：3 秒一帧的"预览"看着像卡住了，而 2 fps 已经
 * 够看出 agent 在点哪里。帧只在 computer 工具运行时才有；跑完保留最后一帧
 * 当静帧，让人知道它刚才动的是哪里。
 *
 * 与审批的关系是分开的：审批管"这个动作要不要问你"，这里管"这个能力开没开"。
 * 两个都关掉才是真的关掉，而这句话在界面上要能读出来。
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { ComputerPermissionsSection } from "@musepi/client-core/src/lib/computer-permissions/rows";
import type { ComputerPlace } from "@musepi/client-core/src/lib/computer-place";
import { ComputerPlaces, type ComputerTabId } from "@musepi/client-ui-agents/src/client/ComputerWindow";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

interface ComputerCapabilities {
	/** 屏幕捕获是否可用。 */
	capture?: boolean;
	/** 辅助功能（读窗口树）是否可用。 */
	ax?: boolean;
	/** 合成输入是否可用。 */
	input?: boolean;
	capturePermission?: string;
	axPermission?: string;
	inputPermission?: string;
	/** 屏幕尺寸等，仅用于"看得见"的确认。 */
	screen?: { width?: number; height?: number };
	error?: string;
}

/** One live preview frame (mirrors `ComputerViewerFrame` in the tool protocol). */
interface ViewerFrame {
	data: string;
	mimeType: string;
	width: number;
	height: number;
	target: string;
	at?: number;
}

/** Reads the newest viewer frame out of a running tool's partial result. */
function readFrame(partialResult: unknown): ViewerFrame | undefined {
	if (!partialResult || typeof partialResult !== "object") return undefined;
	const details = (partialResult as { details?: unknown }).details;
	if (!details || typeof details !== "object") return undefined;
	const viewer = (details as { viewer?: unknown }).viewer;
	if (!viewer || typeof viewer !== "object") return undefined;
	const frame = viewer as Partial<ViewerFrame>;
	if (typeof frame.data !== "string" || frame.data.length === 0) return undefined;
	if (typeof frame.mimeType !== "string") return undefined;
	return frame as ViewerFrame;
}

/** One holders-registry row (defensive shape; the RPC may not exist yet). */
interface HolderEntry {
	botId?: string;
	name?: string;
	appName?: string;
	sinceTs?: number;
	level?: string;
	color?: string;
}

/** Computer-tier label keys, shared with the settings glow preview (#W329). */
export const COMPUTER_LEVEL_LABEL_KEYS: Record<string, string> = {
	off: "agents.botControlOff",
	view: "agents.botControlView",
	background: "agents.botControlBackground",
	foreground: "agents.botControlForeground",
	full: "agents.botControlFull",
};

function formatHeldFor(sinceTs: number | undefined): string {
	if (typeof sinceTs !== "number" || !Number.isFinite(sinceTs)) return "";
	const s = Math.max(0, Math.floor((Date.now() - sinceTs) / 1000));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const x = s % 60;
	return h > 0
		? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`
		: `${m}:${String(x).padStart(2, "0")}`;
}

interface BotComputerPaneProps {
	rpc: RpcClient;
	sessionId?: string;
	/** This bot's id: matches its holders-registry row for the identity bar. */
	botId?: string;
	/** The bot's tint (#W329): the live stage ring wears it while running. */
	accent?: string;
	/** 这个会话的工具开关状态（`computer` 在不在工具表里）。 */
	enabled?: boolean;
	onToggle?(next: boolean): void;
	busy?: boolean;
	/** 运行中的工具表（会话快照的 `activeTools`）：实时帧从这里读。 */
	activeTools?: ReadonlyMap<string, { toolCallId: string; toolName: string; partialResult?: unknown }>;
	/** 打开「这台电脑」窗口。缺席时屏幕是一张不能点的图（CLI/测试里没有窗口）。 */
	onOpenWindow?(tab?: ComputerTabId): void;
	/** 工作位置瓷砖（与窗口底部同一组）：归 BotManagePane 持有，与窗口共用一份状态。 */
	botName?: string;
	place?: ComputerPlace;
	onPlaceChange?(next: ComputerPlace): void;
}

/** 一行"它能做什么"，带可用状态。 */
function CapabilityRow({
	icon,
	label,
	detail,
	ok,
	unknown,
}: {
	icon: string;
	label: string;
	detail: string;
	ok: boolean;
	unknown: boolean;
}): ReactNode {
	return (
		<div className="bm-cap-row" data-ok={ok ? "" : undefined} data-unknown={unknown ? "" : undefined}>
			<Icon name={icon as never} className="bm-row-icon" />
			<span className="bm-cap-copy">
				<span className="bm-cap-label">{label}</span>
				<span className="bm-cap-detail">{detail}</span>
			</span>
			<span className="bm-cap-state" aria-hidden="true" />
		</div>
	);
}

export function BotComputerPane({
	rpc,
	sessionId,
	botId,
	accent,
	enabled,
	onToggle,
	busy = false,
	activeTools,
	onOpenWindow,
	botName,
	place,
	onPlaceChange,
}: BotComputerPaneProps): ReactNode {
	const [caps, setCaps] = useState<ComputerCapabilities | null | undefined>(undefined);
	const [error, setError] = useState<string | null>(null);
	// The tool's availability lives on the live AgentSession (`session.modes`),
	// not on the session state frames — so this pane reads it the same way the
	// composer's toggle does, instead of taking a copy that could go stale when
	// the TUI or another device flips it.
	const [sessionEnabled, setSessionEnabled] = useState<boolean | undefined>(undefined);
	// The last frame a finished run left behind. A live frame always wins; this
	// keeps the pane from going blank the moment the agent stops, so the person
	// still sees where it had been working.
	const [retained, setRetained] = useState<ViewerFrame | undefined>(undefined);

	const readModes = useCallback((): void => {
		if (!sessionId) {
			setSessionEnabled(undefined);
			return;
		}
		void rpc
			.request<{ computerEnabled?: boolean }>("session.modes", { sessionId })
			.then(res => setSessionEnabled(res?.computerEnabled === true))
			.catch(() => setSessionEnabled(undefined));
	}, [rpc, sessionId]);

	useEffect(() => {
		readModes();
	}, [readModes]);

	const refresh = useCallback((): void => {
		void rpc
			.request<ComputerCapabilities>("computer.capabilities", {})
			.then(next => {
				setCaps(next ?? null);
				setError(null);
			})
			.catch(err => {
				setCaps(null);
				setError(err instanceof Error ? err.message : String(err));
			});
	}, [rpc]);

	useEffect(() => {
		refresh();
	}, [refresh]);

	// A running `computer` call is the only producer of preview frames.
	const running = useMemo(() => {
		if (!activeTools) return undefined;
		for (const tool of activeTools.values()) if (tool.toolName === "computer") return tool;
		return undefined;
	}, [activeTools]);
	const liveFrame = useMemo(() => (running ? readFrame(running.partialResult) : undefined), [running]);

	useEffect(() => {
		// Retain the newest live frame; clear it on a session switch so one
		// conversation never shows another's screen.
		if (liveFrame) setRetained(liveFrame);
	}, [liveFrame]);

	useEffect(() => {
		setRetained(undefined);
	}, [sessionId]);

	// Holder identity (#W329): poll the holders registry defensively — the
	// RPC lands separately; until then this stays empty and the bar runs
	// on the running/botName facts the pane already owns (no fake rows).
	const [holder, setHolder] = useState<HolderEntry | null>(null);
	useEffect(() => {
		let alive = true;
		const tick = (): void => {
			void rpc
				.request<{ holders?: unknown; rows?: unknown } | unknown[]>("cua.holders", {})
				.then(res => {
					if (!alive) return;
					const rows = Array.isArray(res)
						? res
						: ((res as { holders?: unknown })?.holders ?? (res as { rows?: unknown })?.rows);
					const list = Array.isArray(rows) ? (rows as HolderEntry[]) : [];
					const hit =
						list.find(row => botId && row?.botId === botId) ??
						list.find(row => botName && row?.name === botName) ??
						null;
					setHolder(hit);
				})
				.catch(() => {});
		};
		tick();
		const id = window.setInterval(tick, 2000);
		return () => {
			alive = false;
			window.clearInterval(id);
		};
	}, [rpc, botId, botName]);

	const frame = liveFrame ?? retained;
	const holderName = holder?.name?.trim() || botName || "";
	const holderApp = holder?.appName?.trim() || frame?.target?.trim() || "";
	const holderLevelKey = holder?.level ? COMPUTER_LEVEL_LABEL_KEYS[holder.level] : undefined;
	const heldFor = formatHeldFor(holder?.sinceTs);
	// `undefined` = 还在读；`null` = 后端没有桌面能力（非 macOS / 未启动）。
	const reading = caps === undefined;
	const available = caps !== null && caps !== undefined;
	const captureOk = caps?.capture === true;
	const axOk = caps?.ax === true;
	const inputOk = caps?.input === true;
	// The prop wins when the caller tracks it; otherwise the read value does.
	const effective = enabled ?? sessionEnabled;

	return (
		<div className="bm-page" data-bot-computer={sessionId ?? ""}>
			<section className="bm-section" data-computer-section="preview">
				<div className="bm-section-label">
					<span>{t("tools.computerPreview")}</span>
					{onOpenWindow ? (
						<button
							type="button"
							className="bm-section-action"
							data-bot-computer-open=""
							onClick={() => onOpenWindow()}
						>
							{t("tools.computerWindowOpen")}
							<Icon name="arrow-right-s" className="bm-section-action-icon" />
						</button>
					) : null}
				</div>
				{/* The stage is the way into the full window. A separate "open"
				 * row underneath would make the picture look like a readout and
				 * the row like the real control; the picture IS the control, and
				 * clicking it is what everyone tries first. */}
				<button
					type="button"
					className="bm-computer-stage"
					data-live={running ? "" : undefined}
					data-empty={frame ? undefined : ""}
					style={accent ? ({ "--bm-computer-accent": accent } as React.CSSProperties) : undefined}
					aria-label={t("tools.computerWindowOpen")}
					onClick={() => onOpenWindow?.()}
					disabled={!onOpenWindow}
				>
					{frame ? (
						<img
							className="bm-computer-frame"
							src={`data:${frame.mimeType};base64,${frame.data}`}
							alt={running ? t("tools.computerViewerLive") : t("tools.computerViewerRecent")}
							draggable={false}
						/>
					) : (
						<div className="bm-computer-idle">
							<Icon name="computer" className="bm-computer-idle-icon" />
							<span className="bm-computer-idle-text">
								{running ? t("tools.computerViewerConnecting") : t("tools.computerNotInUse")}
							</span>
						</div>
					)}
					{/* Identity bar (#W329): who holds this machine, mirroring the
					    floating indicator — real holder row when the registry has
					    one, the running state + this bot's name until it does. */}
					{running || holder ? (
						<span className="bm-computer-idbar" aria-hidden="true">
							<span className="bm-computer-live-dot" />
							<span className="bm-computer-idbar-name">{holderName}</span>
							{holderApp ? <span className="bm-computer-idbar-app">{holderApp}</span> : null}
							{holderLevelKey ? (
								<span className="bm-computer-idbar-level">{t(holderLevelKey as never)}</span>
							) : null}
							{heldFor ? <span className="bm-computer-idbar-dur">{heldFor}</span> : null}
						</span>
					) : null}
					{running ? (
						<span className="bm-computer-live" aria-hidden="true">
							<span className="bm-computer-live-dot" />
							{t("tools.computerViewerLive")}
						</span>
					) : null}
				</button>
				{frame ? <p className="bm-computer-cursor-note">{t("tools.computerViewerCursorNote")}</p> : null}
			</section>

			{/* 状态行（OMB 页同款）：谁在用、停下。开关在下面的能力区，停下在这里。 */}
			<div className="bm-computer-status" data-computer-status={running ? "live" : effective ? "idle" : "off"}>
				<span className="bm-computer-status-dot" aria-hidden="true" />
				<span className="bm-computer-status-text">
					{running
						? t("tools.computerViewerLive")
						: effective === true
							? t("agents.botComputerEntryIdle")
							: t("agents.botComputerEntryOff")}
				</span>
				{effective === true && onToggle ? (
					<button
						type="button"
						className="gui-btn gui-btn--sm bm-computer-stop"
						data-bot-computer-stop=""
						disabled={busy}
						onClick={() => {
							onToggle(false);
							setSessionEnabled(false);
						}}
					>
						{t("tools.computerStop")}
					</button>
				) : null}
			</div>

			{/* 工作位置瓷砖：与全窗底部同一组（ComputerPlaces），状态由上层持有。 */}
			{botName && place && onPlaceChange ? (
				<section className="bm-section" data-computer-section="place">
					<ComputerPlaces botName={botName} place={place} busy={busy} onPlaceChange={onPlaceChange} />
				</section>
			) : null}

			{/* 浏览器 / 数据 / 文件：深层内容在全窗里，这一页只给入口行（OMB 同款）。 */}
			{onOpenWindow ? (
				<section className="bm-section" data-computer-section="entries">
					<div className="bm-card">
						{(
							[
								{ tab: "browser", icon: "global", labelKey: "tools.computerTabsBrowser" },
								{ tab: "data", icon: "key", labelKey: "tools.computerTabsData" },
								{ tab: "files", icon: "folder", labelKey: "tools.computerTabsFiles" },
							] as const
						).map(entry => (
							<button
								key={entry.tab}
								type="button"
								className="bm-row"
								data-computer-entry={entry.tab}
								onClick={() => onOpenWindow(entry.tab)}
							>
								<Icon name={entry.icon} className="bm-row-icon" />
								<span className="bm-row-label">{t(entry.labelKey)}</span>
								<Icon name="arrow-right-s" className="bm-row-go" />
							</button>
						))}
					</div>
				</section>
			) : null}

			<section className="bm-section">
				<div className="bm-section-label">{t("tools.computerUse")}</div>
				{/* 开关与"能做什么"分开：开关是这个会话的工具是否在表里，
				 * 能力是这台机器让不让。两者独立，所以不合成一行。 */}
				{onToggle ? (
					<button
						type="button"
						className="bm-row"
						data-bot-computer-toggle=""
						aria-pressed={effective === true}
						disabled={busy || !available}
						onClick={() => {
							const next = effective !== true;
							onToggle(next);
							setSessionEnabled(next);
						}}
					>
						<Icon name="computer" className="bm-row-icon" />
						<span className="bm-row-label">{t("tools.computerUse")}</span>
						<span className="bm-row-value">
							{effective === true ? t("tools.computerEnabledOn") : t("tools.computerEnabledOff")}
						</span>
					</button>
				) : null}
				{reading ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : !available ? (
					<p className="bm-empty">{t("tools.computerUnavailable")}</p>
				) : (
					<div className="bm-cap-list">
						<CapabilityRow
							icon="camera"
							label={t("tools.screenRecording")}
							detail={t("tools.permissionScreenRecordingDescription")}
							ok={captureOk}
							unknown={false}
						/>
						<CapabilityRow
							icon="eye"
							label={t("tools.accessibility")}
							detail={t("tools.permissionAccessibilityDescription")}
							ok={axOk}
							unknown={false}
						/>
						<CapabilityRow
							icon="key"
							label={t("tools.inputMonitoring")}
							detail={t("tools.permissionInputDescription")}
							ok={inputOk}
							unknown={false}
						/>
					</div>
				)}
				{error ? (
					<p className="bm-empty" role="status">
						{error}
					</p>
				) : null}
			</section>

			{/* 权限区复用设置页那一份：同一份 TCC 状态、同一套深链，避免两处
			 * 各自判断"授权了没有"而给出不同答案。非 macOS 时它自己渲染空。 */}
			<ComputerPermissionsSection rpc={rpc} onRefreshTick={refresh} />

			{available && caps?.screen?.width ? (
				<section className="bm-section">
					<div className="bm-section-label">{t("tools.computerDisplay")}</div>
					<div className="bm-row bm-row--static">
						<Icon name="computer" className="bm-row-icon" />
						<span className="bm-row-label">{t("tools.computerDisplay")}</span>
						<span className="bm-row-value">{`${caps.screen.width} × ${caps.screen.height ?? 0}`}</span>
					</div>
				</section>
			) : null}
		</div>
	);
}
