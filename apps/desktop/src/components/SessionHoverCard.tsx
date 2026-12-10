import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import type { SessionSummary } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type ModeLabelEntry, resolveModeLabel } from "../lib/mode-label";
import { useTwoPhaseEnter } from "../lib/use-two-phase-enter";
import { type AskOutcome, NeedsMeRecap, NeedsMeSection } from "./NeedsMeCard";
import { type NeedsMeAsk, type NeedsMeSnapshot, needsMeView } from "./needs-me-card";

/**
 * 会话悬浮卡：鼠标停在侧栏会话行上 ~350ms 后,在该行右侧浮出一张玻璃卡片,
 * 展示标题 / 模式 / 任务工作空间 / 最后活跃 / 创建时间。
 *
 * 表面、字号阶梯、行盒与入场来自 `gui-chrome.css` 的 hover-card 配方
 * （`.gui-hover-card`），本组件只决定会话内容怎么排。
 *
 * 数据分两半,由 bus 消息 + meta map 拼合:
 * - 行侧(SessionRow)只上报它手里有的展示字段(id/label/分叉来源/时间戳)
 *   和锚点矩形 — 不给 SessionRow 加任何 props,保住 memo 契约;
 * - 侧栏(sessionMeta map)持有 cwd/agentPreset,卡片渲染时按 id 现查。
 *
 * 卡片本体 portal 到 document.body:侧栏链路上有 backdrop-filter/transform,
 * fixed 定位会被最近的含 transform 祖先劫持,portal 出去才稳。
 */

/** 会话行的血缘字段(`session.tree` 行 / `session.list` 行的交集)。 */
export interface ForkProvenance {
	/** 会话级父 id。子代理与顾问 transcript 也带它——是磁盘产物目录的
	 *  父子关系,不是用户分叉。 */
	parentId?: string | null;
	/** `session.tree`/`session.list` 的 task/vibe 子代理标记。 */
	subagent?: boolean;
	/** 顾问 transcript 标记(`__advisor[.<slug>].jsonl`)。 */
	advisor?: boolean;
}

/**
 * 这一行是不是用户分叉出的新会话——侧栏分支标记与悬浮卡「分叉自」行的
 * 唯一判据。
 *
 * `parentId` 非空只说明"有父",三种行都满足:用户分叉(`session.forkAt`
 * 写入 header.parentSession)、子代理 transcript、顾问 transcript。后两者
 * 的父链接是产物归属(文件落在父会话目录下),它们已有自己的身份标记
 * (子代理名 chip / 顾问 chip),再挂分叉标记等于说"主会话的顾问是主会话
 * 的分叉"。只有真正由用户分叉出来的会话才画分支。
 *
 * 层级归属不受影响:`session.tree`/`SessionList` 仍按原始 `parentId` 挂
 * 子树,只有标记与文案改由本函数决定。
 */
export function isUserFork(entry: ForkProvenance): boolean {
	return Boolean(entry.parentId) && entry.subagent !== true && entry.advisor !== true;
}

export interface SessionHoverPayload {
	id: string;
	/** 行显示标题(已含"未命名会话"回落)。 */
	label: string;
	/** 这行是否由用户分叉而来——列表侧用 {@link isUserFork} 判定一次,行
	 *  标记与卡片「分叉自」行读同一份结论。 */
	forked: boolean;
	/** 分叉来源会话标题;父行缺席时为 null。 */
	parentLabel: string | null;
	timestamp: string;
	updatedAt?: string;
	/** 这一行是否欠用户东西——来自 `sessionMeta.presence` 的两个计数,由
	 *  列表侧算成布尔再上报。为真时卡片才去拉快照。 */
	needsYou: boolean;
	/** 触发行的几何 — 卡片贴其右侧排布。 */
	anchor: DOMRect;
}

// 模块级单监听 bus:同一时刻只可能悬浮一行。行侧经这两个模块函数上报,
// 引用恒稳定,memo 不受影响;监听端是侧栏挂的唯一一张卡片。
let hoverListener: ((payload: SessionHoverPayload | null) => void) | null = null;

/** SessionRow mouseenter — 上报本行的悬浮数据(带锚点矩形)。 */
export function reportSessionHover(payload: SessionHoverPayload): void {
	hoverListener?.(payload);
}

/** SessionRow mouseleave / 点击 — 请求收卡。 */
export function clearSessionHover(): void {
	hoverListener?.(null);
}

/** 行上悬浮多久才出卡(避免扫过列表时卡片乱闪)。 */
const SHOW_DELAY_MS = 350;
/** 离行后的宽限期:跨行移动(mouseleave→下一行 mouseenter)不闪灭。 */
const HIDE_GRACE_MS = 120;
const CARD_WIDTH = 360;
/** 垂直夹取用的估算高度(真实高度随内容浮动,夹取只需防溢出)。明细段让卡
 *  可以高很多,所以这里按"一条审批 + 概要 + 回复框"的常见高度估。 */
const CARD_EST_HEIGHT = 380;

function baseName(p: string): string {
	const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
	return parts[parts.length - 1] || p;
}

/** 完整时间戳(与 SessionList 行 tooltip 同一读法)。 */
function fullTime(ts: string): string {
	const d = new Date(ts);
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function SessionHoverCard({
	meta,
	modeCatalog,
	rpc,
	onQuickReply,
}: {
	meta: Map<string, { cwd?: string; agentPreset?: string }>;
	/** modes.list catalog — 命名链尾段：用户创建的预设没有 `mode {id}` 词表
	 *  键，真名只在 catalog 里（与 ContextPanel 共用 lib/mode-label.ts）。 */
	modeCatalog?: readonly ModeLabelEntry[] | null;
	/** 需要明细时才用的只读通道。缺席时卡片退回纯展示：计数仍在行上,
	 *  但卡里没有「需要你」区块——非 Electron 宿主没有这条链路。 */
	rpc?: RpcClient | null;
	/** 把一句话发进目标会话（不要求它是当前选中的那个）。 */
	onQuickReply?(sessionId: string, text: string): void;
}): ReactNode {
	const [hover, setHover] = useState<SessionHoverPayload | null>(null);
	// 两阶段入场（`useTwoPhaseEnter`，全仓浮层的同一形状）：卡片先以
	// opacity 0 挂载、合成毛玻璃背景，下一帧才翻 `--entered` 并只动
	// transform。见 gui-chrome.css 配方注释——在 backdrop-filter 上连续
	// 动画 opacity 会让真实屏幕合成器跳过 backdrop 采样。
	const enteredCls = useTwoPhaseEnter(hover !== null);
	const visibleRef = useRef(false);
	const showTimer = useRef<number | null>(null);
	const hideTimer = useRef<number | null>(null);

	// 接上 bus。可见中换行立即换内容(不再吃 350ms 延迟),离行走宽限。
	// 卡片已是可交互浮层：指针落在卡上时不能收卡，否则按钮点不到。收卡计时
	// 与「是否有未发送草稿」都在这里，因为它是唯一定义"卡还开着"的地方。
	const keepCardOpen = useCallback((): void => {
		if (hideTimer.current !== null) {
			window.clearTimeout(hideTimer.current);
			hideTimer.current = null;
		}
	}, []);
	const closeCard = useCallback((): void => {
		if (showTimer.current !== null) {
			window.clearTimeout(showTimer.current);
			showTimer.current = null;
		}
		if (hideTimer.current !== null) {
			window.clearTimeout(hideTimer.current);
			hideTimer.current = null;
		}
		visibleRef.current = false;
		setHover(null);
	}, []);
	const releaseCard = useCallback((): void => {
		if (!visibleRef.current) return;
		if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
		hideTimer.current = window.setTimeout(() => {
			hideTimer.current = null;
			// 卡里有没发出去的草稿时不收：那是用户的输入,不是悬停残留。
			// 焦点在卡内也留（正在输入框里打字）。
			const active = document.activeElement;
			if (active instanceof HTMLElement && active.closest(".gui-session-hover-card")) return;
			visibleRef.current = false;
			setHover(null);
		}, HIDE_GRACE_MS);
	}, []);
	useEffect(() => {
		hoverListener = (payload: SessionHoverPayload | null) => {
			if (showTimer.current !== null) {
				window.clearTimeout(showTimer.current);
				showTimer.current = null;
			}
			if (hideTimer.current !== null) {
				window.clearTimeout(hideTimer.current);
				hideTimer.current = null;
			}
			if (payload === null) {
				if (!visibleRef.current) return;
				hideTimer.current = window.setTimeout(() => {
					hideTimer.current = null;
					visibleRef.current = false;
					setHover(null);
				}, HIDE_GRACE_MS);
				return;
			}
			if (visibleRef.current) {
				setHover(payload);
				return;
			}
			showTimer.current = window.setTimeout(() => {
				showTimer.current = null;
				visibleRef.current = true;
				setHover(payload);
			}, SHOW_DELAY_MS);
		};
		return () => {
			hoverListener = null;
			if (showTimer.current !== null) window.clearTimeout(showTimer.current);
			if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
		};
	}, []);

	// 滚动或改变窗口尺寸即收卡:锚点矩形随之失效,卡会钉在错误位置。scroll
	// 不冒泡,捕获阶段挂 window 才能覆盖侧栏内层滚动容器;resize 走同一段
	// 收卡逻辑（kimi-code 的 workspace 卡同样在 resize 时关闭）。
	useEffect(() => {
		const dismiss = (): void => {
			if (showTimer.current !== null) {
				window.clearTimeout(showTimer.current);
				showTimer.current = null;
			}
			if (hideTimer.current !== null) {
				window.clearTimeout(hideTimer.current);
				hideTimer.current = null;
			}
			if (!visibleRef.current) return;
			visibleRef.current = false;
			setHover(null);
		};
		window.addEventListener("scroll", dismiss, true);
		window.addEventListener("resize", dismiss);
		return () => {
			window.removeEventListener("scroll", dismiss, true);
			window.removeEventListener("resize", dismiss);
		};
	}, []);

	// ── 需要你 ────────────────────────────────────────────────────────────
	// 快照只在真的欠东西、且卡片真的在显示时才拉：一次只读 RPC,不订阅也
	// 不激活那个会话（`session.snapshot` 的契约）。行上的计数来自 5s 的
	// `session.list` 轮询,所以这里不会再引入第二条轮询链路。
	const [view, setView] = useState<{ sessionId: string; asks: NeedsMeAsk[]; recap: string | null } | null>(null);
	const [outcomes, setOutcomes] = useState<ReadonlyMap<string, AskOutcome>>(new Map());
	// 半打字的回复按会话保存：卡会因为指针离开而卸载,重新悬浮时草稿还在。
	const drafts = useRef(new Map<string, string>());
	const [reply, setReply] = useState("");
	const [sending, setSending] = useState(false);
	const [sendError, setSendError] = useState<string | null>(null);
	const hoveredId = hover?.id ?? null;
	const wantsDetail = hover?.needsYou === true && Boolean(rpc);

	useEffect(() => {
		if (!hoveredId || !wantsDetail || !rpc) return;
		let live = true;
		// 两路并发：明细与概要各一次。摘要缺席不是错误（新会话还没攒够轮次），
		// 所以它失败时静默回落到最后一条回复，而不是让整张明细也一起失败。
		const summary = rpc.request<SessionSummary | null>("session.summary", { sessionId: hoveredId }).catch(() => null);
		void Promise.all([rpc.request<NeedsMeSnapshot>("session.snapshot", { sessionId: hoveredId }), summary])
			.then(([snapshot, intentSummary]) => {
				if (!live) return;
				const next = needsMeView(snapshot, t("Reason"), intentSummary);
				setView({ sessionId: hoveredId, asks: next.asks, recap: next.recap });
			})
			.catch(() => {
				// 读不到明细不是卡片的失败：会话可能刚结束、或守护进程在重启。
				// 卡仍显示标题/模式/工作区,「需要你」区块保持缺席,不弹错误条。
				if (live) setView(null);
			});
		return () => {
			live = false;
		};
	}, [hoveredId, wantsDetail, rpc]);

	// 换行时把上一行的结果与草稿换掉,不然 B 行会短暂显示 A 行的「已批准」。
	useEffect(() => {
		if (!hoveredId) return;
		setOutcomes(new Map());
		setSendError(null);
		setSending(false);
		setReply(drafts.current.get(hoveredId) ?? "");
	}, [hoveredId]);

	const decide = useCallback(
		(ask: Extract<NeedsMeAsk, { kind: "approval" }>, approve: boolean): void => {
			const client = rpc;
			const sessionId = hoveredId;
			if (!client || !sessionId) return;
			const mark = (outcome: AskOutcome): void => {
				setOutcomes(previous => new Map(previous).set(ask.requestId, outcome));
			};
			mark("pending");
			void client
				.request(approve ? "tool.approve" : "tool.deny", { sessionId, requestId: ask.requestId })
				.then(() => mark(approve ? "approved" : "denied"))
				.catch((error: unknown) => {
					// 另一台设备先答了、或请求超时:daemon 会以"未知请求"拒绝。
					// 那不是用户这次操作的失败,所以落成状态而不是错误。
					const message = error instanceof Error ? error.message : String(error ?? "");
					mark(/unknown|not found|expired/i.test(message) ? "elsewhere" : "failed");
				});
		},
		[rpc, hoveredId],
	);

	const sendReply = useCallback((): void => {
		const text = reply.trim();
		const sessionId = hoveredId;
		if (!text || !sessionId || sending) return;
		if (!onQuickReply) return;
		setSending(true);
		setSendError(null);
		drafts.current.delete(sessionId);
		try {
			onQuickReply(sessionId, text);
			setReply("");
		} catch {
			drafts.current.set(sessionId, text);
			setSendError(t("general.needsMeSendFailed"));
		} finally {
			setSending(false);
		}
	}, [reply, hoveredId, sending, onQuickReply]);

	if (!hover) return null;
	const metaRow = meta.get(hover.id);
	const cwd = metaRow?.cwd?.trim() || null;
	const hasBothTimes = Boolean(hover.updatedAt && hover.updatedAt !== hover.timestamp);
	const forkParent = hover.forked ? hover.parentLabel : null;
	const modeLabel = resolveModeLabel(metaRow?.agentPreset, modeCatalog);
	const updatedAt = fullTime(hover.updatedAt ?? hover.timestamp);
	// 快照按会话 id 记住：换行时上一行的明细不能借给下一行。只有"这一行欠
	// 东西"才渲染明细段——一个不缺任何东西的会话不该看见空的「需要你」。
	const detail = view && view.sessionId === hover.id && hover.needsYou ? view : null;

	// 贴行右侧;右侧放不下换左侧;垂直方向夹进视口。
	const viewportW = window.innerWidth;
	const viewportH = window.innerHeight;
	const left =
		hover.anchor.right + 10 + CARD_WIDTH > viewportW
			? Math.max(8, hover.anchor.left - 10 - CARD_WIDTH)
			: hover.anchor.right + 10;
	const top = Math.min(Math.max(8, hover.anchor.top - 6), Math.max(8, viewportH - CARD_EST_HEIGHT));

	return createPortal(
		// 可交互卡：卡片本身要能承接指针，否则「需要你」里的按钮永远点不到。
		// 与只读时期的差别写在这里：指针进入卡片即取消收卡计时，离开重新开始；
		// 有未发送的草稿且焦点在卡内时，宽限期也不收（否则打到一半的字被收走）。
		<div
			className={`gui-hover-card gui-session-hover-card${enteredCls ? " gui-hover-card--entered" : ""}`}
			style={{ left, top }}
			role="dialog"
			aria-modal="false"
			aria-label={hover.label}
			onMouseEnter={keepCardOpen}
			onMouseLeave={releaseCard}
			onKeyDown={event => {
				if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					closeCard();
				}
			}}
		>
			<div className="gui-hover-card-title gui-session-hover-card-title" title={hover.label}>
				{hover.label}
			</div>
			{/* 元信息行：一个 chip（模式）+ 一个读数（更新于）。项目的元信息行
			 *  是「目录数 · 会话数」，两张卡同一种读法——先给一个可命名的身份，
			 *  再给一个时间，而不是把所有事实摊成等权的行。 */}
			<div className="gui-hover-card-meta">
				<span className="gui-hover-card-chip gui-session-hover-card-mode" title={modeLabel}>
					{modeLabel}
				</span>
				<span className="gui-hover-card-dot" aria-hidden="true" />
				<span className="gui-session-hover-card-when" title={updatedAt}>
					{t("settings.updated")} {updatedAt}
				</span>
			</div>
			{/* 概要在需要你之前：先说这个会话在干什么,再说它要你做什么。反向
			 *  顺序会让一张卡只剩待办,用户得靠标题猜上下文。 */}
			{detail && <NeedsMeRecap recap={detail.recap} />}
			{detail && <NeedsMeSection asks={detail.asks} outcomes={outcomes} onDecide={decide} />}
			<div className="gui-hover-card-rows">
				{forkParent && (
					<div className="gui-hover-card-row" title={forkParent}>
						<Icon name="git-branch" className="gui-hover-card-icon" />
						<span className="gui-hover-card-text">{t("general.forkedFromWithName", { name: forkParent })}</span>
					</div>
				)}
				{cwd && (
					<div className="gui-hover-card-row" title={cwd}>
						<Icon name="folder" className="gui-hover-card-icon" />
						<span className="gui-hover-card-label">{t("general.sessionWorkspace")}</span>
						<span className="gui-hover-card-text">{baseName(cwd)}</span>
					</div>
				)}
				{hasBothTimes && (
					<div className="gui-hover-card-row">
						<Icon name="history" className="gui-hover-card-icon gui-hover-card-icon--ghost" />
						<span className="gui-hover-card-label">{t("general.createdAt")}</span>
						<span className="gui-hover-card-text">{fullTime(hover.timestamp)}</span>
					</div>
				)}
			</div>
			{onQuickReply && (
				<QuickReply reply={reply} sending={sending} error={sendError} onChange={setReply} onSend={sendReply} />
			)}
		</div>,
		document.body,
	);
}

/**
 * 快捷回复：把一句话发进这个会话,不用先切过去。
 *
 * 它发的是普通用户消息（`session.send`）,不是对某张待答卡的结构化回答:
 * 卡片自己的「需要你」区块已经说明哪些能在原地处理、哪些要打开会话。这条
 * 输入框只解决"我要交代一句"这个需求,不假装能回答选择题。
 */
function QuickReply({
	reply,
	sending,
	error,
	onChange,
	onSend,
}: {
	reply: string;
	sending: boolean;
	error: string | null;
	onChange(next: string): void;
	onSend(): void;
}): ReactNode {
	return (
		<div className="gui-needs-reply">
			<div className="gui-needs-reply-box">
				<textarea
					className="gui-needs-reply-input"
					rows={1}
					value={reply}
					placeholder={t("general.needsMeReplyPlaceholder")}
					aria-label={t("general.needsMeReplyPlaceholder")}
					onChange={event => onChange(event.target.value)}
					onKeyDown={event => {
						if (event.key === "Enter" && !event.shiftKey) {
							event.preventDefault();
							onSend();
						}
					}}
				/>
				<button
					type="button"
					className="gui-btn gui-btn-primary gui-needs-reply-send"
					aria-label={t("general.needsMeSend")}
					disabled={!reply.trim() || sending}
					onClick={onSend}
				>
					<Icon name="arrow-up" className="h-3.5 w-3.5" />
				</button>
			</div>
			{error ? (
				<div className="gui-needs-reply-hint gui-needs-reply-hint--danger">{error}</div>
			) : (
				<div className="gui-needs-reply-hint">{t("general.needsMeReplyHint")}</div>
			)}
		</div>
	);
}
