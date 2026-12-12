import { t } from "@musepi/client-core";
import { timeFormatOptions } from "@musepi/client-core/src/lib/appearance";
import type { TrajectoryTurnGroup } from "@musepi/client-core/src/lib/trajectory-data";
import type { ReactNode } from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

/**
 * 轨迹 Overview 时间轴(DSH Trajectory Overview parity):固定顶栏,把
 * 真实记录的起止时刻按时间从左→右投影成横向条带——每 turn 一段(agent_end
 * 冻结的回合时长命中时该段 = 完整回合跨度),记录在各自时刻落点。
 *
 * 交互:悬停段/点 120ms 后出时刻+时长提示;在条带上拖拽 = 选中时间区间
 * (上游列表按区间高亮/置灰);单击某 turn 段 = 选中该整轮;单击空白 = 清除。
 * 纯展示层,零数据依赖(只消费 buildTrajectoryTree 的输出)。
 */
export interface TimelineRange {
	startMs: number;
	endMs: number;
}

const MIN_SEGMENT_PX = 3;

/** 记录点颜色与轨迹行标签同源(assistant/tool/system/user/advisor)。 */
const KIND_COLOR: Record<string, string> = {
	user: "var(--color-accent)",
	assistant: "#b39ddb",
	tool: "#d4a35c",
	system: "var(--color-text-faint)",
	advisor: "#6fc3b8",
};

/** 泳道投影(DSH laneFor parity):system/user → 上道,message(assistant)
 *  → 中道,tool → 下道,advisor(顾问笔记) → 第四道。三道分开后密集会话的点
 *  不再互相叠压。 */
function laneFor(kind: string): number {
	if (kind === "tool") return 2;
	if (kind === "assistant") return 1;
	if (kind === "advisor") return 3;
	return 0;
}

function clock(ms: number, withDate: boolean): string {
	const d = new Date(ms);
	const time = d.toLocaleTimeString(
		undefined,
		timeFormatOptions({ hour: "2-digit", minute: "2-digit", second: "2-digit" }),
	);
	if (!withDate) return time;
	// 跨天时间域只报时分秒会把 200h 跨度读成同一天的两个时刻——带上月日。
	const date = d.toLocaleDateString(undefined, timeFormatOptions({ month: "2-digit", day: "2-digit" }));
	return `${date} ${time}`;
}

function clockDetail(ms: number): string {
	const d = new Date(ms);
	const base = d.toLocaleTimeString(
		undefined,
		timeFormatOptions({ hour: "2-digit", minute: "2-digit", second: "2-digit" }),
	);
	return `${base}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

/** 时长口语化:0.8s / 12.3s / 1m 23s / 1h 02m(与状态栏用时同语感)。 */
export function durationText(ms: number): string {
	if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
	const totalSec = Math.round(ms / 1000);
	if (totalSec < 60) return `${totalSec}s`;
	if (totalSec < 3600) return `${Math.floor(totalSec / 60)}m ${String(totalSec % 60).padStart(2, "0")}s`;
	return `${Math.floor(totalSec / 3600)}h ${String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0")}m`;
}

interface HoverInfo {
	/** 提示气泡锚点:center 在 wrap 坐标系中的 px(由 clientX 换算;旧实现用
	 *  track 的百分比定位 wrap 内的气泡——坐标系不一致且右侧必溢出面板裁剪)。 */
	xPx: number;
	title: string;
	time: string;
	duration: string;
}

export function TimelineOverview({
	turns,
	selection,
	onSelectionChange,
}: {
	turns: readonly TrajectoryTurnGroup[];
	selection: TimelineRange | null;
	onSelectionChange(sel: TimelineRange | null): void;
}): ReactNode {
	const trackRef = useRef<HTMLDivElement | null>(null);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const tipRef = useRef<HTMLDivElement | null>(null);
	const [draft, setDraft] = useState<TimelineRange | null>(null);
	const [hover, setHover] = useState<HoverInfo | null>(null);
	const [hoverVisible, setHoverVisible] = useState(false);
	/** 气泡横向修正(px):实测溢出 wrap 后把气泡拉回面板内(长标题 + 靠右
	 *  锚点时 translateX(-50%) 必溢出——面板 overflow 裁剪直接吃掉文字)。 */
	const [tipShift, setTipShift] = useState(0);
	useLayoutEffect(() => {
		const tip = tipRef.current;
		const wrap = wrapRef.current;
		if (!tip || !wrap || !hoverVisible) return;
		if (tipShift !== 0) {
			setTipShift(0);
			return;
		}
		const wr = wrap.getBoundingClientRect();
		const tr = tip.getBoundingClientRect();
		const pad = 6;
		let shift = 0;
		if (tr.right > wr.right - pad) shift = wr.right - pad - tr.right;
		else if (tr.left < wr.left + pad) shift = wr.left + pad - tr.left;
		if (shift !== 0) setTipShift(shift);
	}, [hover, hoverVisible, tipShift]);
	const dragAnchor = useRef<{ ms: number; x: number } | null>(null);
	const movedRef = useRef(0);
	const hideTimer = useRef<Timer | null>(null);

	// 时间域 = 全部 turn 的 [最早 start, 最晚 end];无有效时刻返回 null(不渲染条带)。
	const domain = useMemo(() => {
		let min = Infinity;
		let max = -Infinity;
		let any = false;
		for (const turn of turns) {
			if (turn.startMs !== undefined) {
				min = Math.min(min, turn.startMs);
				any = true;
			}
			const end = turn.endMs ?? turn.startMs;
			if (end !== undefined) max = Math.max(max, end);
		}
		if (!any || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
		return { min, max, span: max - min };
	}, [turns]);
	if (!domain) return null;
	// 跨天时间域(>24h):起止时钟带月日,否则只报时分秒会读成同一天。
	const longSpan = domain.span > 24 * 60 * 60 * 1000;
	// 顾问泳道图例行:仅当轨迹里存在 advisor 事件时显示(第四道)。
	const hasAdvisor = turns.some(g => g.events.some(e => e.kind === "advisor"));

	const pctOf = (ms: number): number => ((ms - domain.min) / domain.span) * 100;

	const showHover = (info: Omit<HoverInfo, "xPx">, clientX: number): void => {
		if (hideTimer.current) {
			clearTimeout(hideTimer.current);
			hideTimer.current = null;
		}
		const wrapRect = wrapRef.current?.getBoundingClientRect();
		setTipShift(0);
		setHover({ ...info, xPx: wrapRect ? clientX - wrapRect.left : clientX });
		setHoverVisible(true);
	};
	const hideHover = (): void => {
		// 悬停提示按「500ms 级」的克制节奏:离开条带后延迟隐藏,供在提示间滑移。
		if (hideTimer.current) clearTimeout(hideTimer.current);
		hideTimer.current = setTimeout(() => setHoverVisible(false), 140);
	};

	const msAtClientX = (clientX: number): number => {
		const el = trackRef.current;
		if (!el) return domain.min;
		const rect = el.getBoundingClientRect();
		const frac = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
		return domain.min + frac * domain.span;
	};

	const commitRange = (a: number, b: number): void => {
		const startMs = Math.min(a, b);
		const endMs = Math.max(a, b);
		onSelectionChange(endMs - startMs >= 1 ? { startMs, endMs } : null);
	};

	return (
		<div ref={wrapRef} className="traj-ov-wrap" role="group" aria-label={t("settings.trajectoryTimeline")}>
			{/* 时钟行在绘图区之外(DSH 标签列 parity 的变体):起止时刻 + 总时长
			 * 不再 absolute 进 track 内部——旧布局里起点附近的条/点被时钟文字
			 * 盖住,投影域也被迫横跨含文字的全宽。 */}
			<div className="traj-ov-clocks" aria-hidden="true">
				<span>{clock(domain.min, longSpan)}</span>
				<span className="traj-ov-clocks-span">{durationText(domain.span)}</span>
				<span>{clock(domain.max, longSpan)}</span>
			</div>
			<div className="traj-ov-body">
				{/* 泳道标签列(DSH 44px labels 列 parity):色点 + 短词。 */}
				<div className="traj-ov-labels" aria-hidden="true">
					<span style={{ top: 6 }}>
						<i style={{ background: KIND_COLOR.user }} />
						{t("settings.trajectoryLaneUsers")}
					</span>
					<span style={{ top: 20 }}>
						<i style={{ background: KIND_COLOR.assistant }} />
						{t("settings.trajectoryLaneReplies")}
					</span>
					<span style={{ top: 34 }}>
						<i style={{ background: KIND_COLOR.tool }} />
						{t("settings.trajectoryLaneTools")}
					</span>
					{hasAdvisor && (
						<span style={{ top: 48 }}>
							<i style={{ background: KIND_COLOR.advisor }} />
							{t("general.advisor")}
						</span>
					)}
				</div>
				<div
					ref={trackRef}
					className="traj-ov-track"
					onPointerDown={e => {
						if (e.button !== 0) return;
						dragAnchor.current = { ms: msAtClientX(e.clientX), x: e.clientX };
						movedRef.current = 0;
						e.currentTarget.setPointerCapture(e.pointerId);
					}}
					onPointerMove={e => {
						if (dragAnchor.current) {
							movedRef.current += Math.abs(e.clientX - dragAnchor.current.x);
							dragAnchor.current.x = e.clientX;
							const ms = msAtClientX(e.clientX);
							const a = dragAnchor.current.ms;
							const start = Math.min(a, ms);
							const end = Math.max(a, ms);
							setDraft(end - start >= 1 ? { startMs: start, endMs: end } : null);
						}
					}}
					onPointerUp={e => {
						const anchor = dragAnchor.current;
						if (!anchor) return;
						dragAnchor.current = null;
						const moved = movedRef.current;
						const target = e.target;
						// 单击段 = 选中该整轮;单击空白 = 清除;拖动(>3px)= 区间。
						if (moved < 3) {
							const seg = target instanceof Element ? target.closest<HTMLElement>(".traj-ov-segment") : null;
							if (seg) {
								const turn = seg.dataset.turn;
								const group = turns.find(g => String(g.turn) === turn);
								if (group?.startMs !== undefined && group.endMs !== undefined) {
									commitRange(group.startMs, group.endMs);
								}
							} else {
								onSelectionChange(null);
							}
							setDraft(null);
							return;
						}
						const ms = msAtClientX(e.clientX);
						commitRange(anchor.ms, ms);
						setDraft(null);
					}}
					onPointerLeave={() => hideHover()}
				>
					{/* Turn 分界竖线(DSH turnBoundary parity):相邻回合不再糊成一条。 */}
					{turns.map(group =>
						group.startMs === undefined || group.turn === 0 ? null : (
							<div
								key={`bd-${group.turn}`}
								className="traj-ov-boundary"
								style={{ left: `${pctOf(group.startMs)}%` }}
							/>
						),
					)}
					{turns.map(group => {
						if (group.startMs === undefined) return null;
						// 闭包内属性收窄会失效(TS 不把对象属性收窄带进箭头函数),
						// 提前拷成局部常量供事件处理器使用。
						const start = group.startMs;
						const end = group.endMs ?? start;
						const left = pctOf(start);
						const width = Math.max(pctOf(end) - left, MIN_SEGMENT_PX);
						const active =
							selection !== null && start <= selection.endMs && (group.endMs ?? start) >= selection.startMs;
						return (
							<div
								key={group.turn}
								className={`traj-ov-segment${active ? " traj-ov-segment--active" : ""}`}
								role="button"
								tabIndex={0}
								aria-label={t("transcript.turnMapTurnLabel", {
									turn: group.displayTurnLabel ?? group.displayTurn ?? group.turn,
								})}
								data-turn={group.turn}
								style={{ left: `${left}%`, width: `${width}%` }}
								onKeyDown={e => {
									if (e.key !== "Enter" && e.key !== " ") return;
									e.preventDefault();
									commitRange(start, end);
								}}
								onPointerEnter={e => {
									showHover(
										{
											title: t("transcript.turnMapTurnLabel", {
												turn: group.displayTurnLabel ?? group.displayTurn ?? group.turn,
											}),
											time: `${clock(start, longSpan)} → ${clock(end, longSpan)}`,
											duration: durationText(group.endMs !== undefined ? group.endMs - start : 0),
										},
										e.clientX,
									);
								}}
							/>
						);
					})}
					{/* 记录条:每条带 tsMs 的事件按泳道落位(DSH span parity)——
					 * 三道分行后 user/回复/工具各自成排,密集会话可读。 */}
					{turns.map(group =>
						group.events.map(ev => {
							if (ev.tsMs === undefined) return null;
							const t = ev.tsMs;
							const dl = pctOf(t);
							const lane = laneFor(ev.kind);
							return (
								<span
									key={ev.id}
									className="traj-ov-dot"
									data-kind={ev.kind}
									data-turn={group.turn}
									style={{
										left: `${dl}%`,
										top: 5 + lane * 14,
										background: KIND_COLOR[ev.kind] ?? "var(--color-text-faint)",
									}}
									onPointerEnter={e => {
										showHover(
											{ title: ev.title, time: clockDetail(t), duration: durationText(0) },
											e.clientX,
										);
									}}
								/>
							);
						}),
					)}
					{/* 拖拽中的区间覆盖层。 */}
					{draft && (
						<div
							className="traj-ov-draft"
							style={{
								left: `${pctOf(draft.startMs)}%`,
								width: `${Math.max(pctOf(draft.endMs) - pctOf(draft.startMs), 0.5)}%`,
							}}
						/>
					)}
					{/* 已提交区间覆盖层。 */}
					{selection && (
						<div
							className="traj-ov-range"
							style={{
								left: `${pctOf(selection.startMs)}%`,
								width: `${Math.max(pctOf(selection.endMs) - pctOf(selection.startMs), 0.5)}%`,
							}}
						/>
					)}
				</div>
			</div>
			{/* 悬停提示放到 wrap(track 是 overflow:hidden,提示在 track 内会被
			 * 顶部裁掉 — 2026-08-21 实测 stripped)。wrap 同宽同坐标空间。 */}
			{hover && hoverVisible && (
				<div
					ref={tipRef}
					className="traj-ov-tip"
					style={{ left: `${hover.xPx}px`, transform: `translateX(calc(-50% + ${tipShift}px))` }}
				>
					<div className="traj-ov-tip-title">{hover.title}</div>
					<div className="traj-ov-tip-time">{hover.time}</div>
					<div className="traj-ov-tip-dur">{hover.duration}</div>
				</div>
			)}
		</div>
	);
}
