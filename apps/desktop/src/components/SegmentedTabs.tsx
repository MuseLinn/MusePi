/**
 * 滑块 tab 条 —— 右面板的分段切换控件。
 *
 * 形态：一颗胶囊底槽，里面一个绝对定位的指示器滑块，激活项的文字压在上面。
 * 切换时指示器横向滑过去，宽度同时过渡（因为 tab 宽度不等）。
 *
 * 为什么不用"给激活项加背景色"：那在切换时是**两次**变化——旧的一项失去
 * 底色、新的一项获得底色，中间那一帧两个都没有，读起来像闪。一个持续存在
 * 的滑块只有一次变化，眼睛跟得住。
 *
 * 键盘：左/右箭头在 tab 间移动并激活（`aria-selected` 跟着走），Home/End
 * 到两端。这是 WAI-ARIA tablist 的自动激活模式，因为切换 tab 的代价只是
 * 换一块面板内容，没有需要用户确认的副作用。
 *
 * 无障碍：指示器是 `aria-hidden` 的纯装饰；语义全在 `role="tablist"` /
 * `role="tab"` / `aria-selected` 上。指示器不参与 tab 顺序。
 */
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useId, useMemo, useRef } from "react";
import { INDICATOR_DURATION_MS, INDICATOR_EASING, useSlidingIndicator } from "./sliding-indicator";

export interface SegmentedTab<T extends string> {
	readonly id: T;
	readonly label: string;
	/** 计数徽章（待审批数、任务数）。0 与 undefined 都不显示。 */
	readonly badge?: number;
	readonly title?: string;
}

interface SegmentedTabsProps<T extends string> {
	readonly tabs: readonly SegmentedTab<T>[];
	readonly active: T;
	readonly onChange: (id: T) => void;
	/** 给 tablist 的可访问名字（"会话面板"）。 */
	readonly ariaLabel: string;
	/** 条本身撑满父容器还是按内容宽度（默认撑满）。 */
	readonly stretch?: boolean;
	/** 附在底槽上的额外类名，用于局部微调（外边距、贴顶）。 */
	readonly className?: string;
}

export function SegmentedTabs<T extends string>({
	tabs,
	active,
	onChange,
	ariaLabel,
	stretch = true,
	className,
}: SegmentedTabsProps<T>): ReactNode {
	const trackRef = useRef<HTMLDivElement | null>(null);
	const baseId = useId();
	// tab id 列表是观察器的依赖：数量变了要重新订阅。
	const tabIds = useMemo(() => tabs.map(tab => tab.id), [tabs]);
	const { box, glide } = useSlidingIndicator(trackRef, active, tabIds);

	const move = useCallback(
		(delta: number): void => {
			const index = tabs.findIndex(tab => tab.id === active);
			if (index === -1) return;
			const next = tabs[Math.min(Math.max(index + delta, 0), tabs.length - 1)];
			if (next && next.id !== active) onChange(next.id);
		},
		[tabs, active, onChange],
	);

	const focusTab = useCallback((index: number): void => {
		const root = trackRef.current;
		if (!root) return;
		const buttons = [...root.querySelectorAll<HTMLElement>('[role="tab"]')];
		buttons[index]?.focus();
	}, []);

	return (
		<div
			ref={trackRef}
			className={`gui-segmented${stretch ? " gui-segmented--stretch" : ""}${className ? ` ${className}` : ""}`}
			role="tablist"
			aria-label={ariaLabel}
			// 指示器宽度/位移由 JS 写；时长与曲线由 CSS 读这两个变量，
			// 保证两边永远同一个数。
			style={
				{
					"--gui-segmented-duration": `${INDICATOR_DURATION_MS}ms`,
					"--gui-segmented-easing": INDICATOR_EASING,
				} as CSSProperties
			}
		>
			{/* One inner row holds BOTH the thumb and the tabs. That nesting is
			 * what lets the strip scroll: an absolutely positioned thumb inside
			 * a scrollport stays pinned to the scrollport while the tabs move,
			 * so the two must share a coordinate space. The inner row is the
			 * thing that scrolls horizontally, and `useSlidingIndicator`
			 * measures inside it — `offsetLeft` is already relative to it. */}
			<div className="gui-segmented-row">
				{box ? (
					<span
						className="gui-segmented-thumb"
						aria-hidden="true"
						data-glide={glide ? "" : undefined}
						style={{ transform: `translateX(${box.left}px)`, width: `${box.width}px` }}
					/>
				) : null}
				{tabs.map((tab, index) => {
					const selected = tab.id === active;
					return (
						<button
							key={tab.id}
							type="button"
							role="tab"
							id={`${baseId}-${tab.id}`}
							data-tab-id={tab.id}
							aria-selected={selected}
							// 只有一个 tabpanel，所以每个 tab 都指向它；切换由
							// onChange 驱动，不靠 aria-controls 的映射。
							tabIndex={selected ? 0 : -1}
							title={tab.title}
							className="gui-segmented-tab"
							data-active={selected ? "" : undefined}
							onClick={() => onChange(tab.id)}
							onKeyDown={event => {
								switch (event.key) {
									case "ArrowLeft":
										event.preventDefault();
										move(-1);
										focusTab(Math.max(index - 1, 0));
										break;
									case "ArrowRight":
										event.preventDefault();
										move(1);
										focusTab(Math.min(index + 1, tabs.length - 1));
										break;
									case "Home":
										event.preventDefault();
										onChange(tabs[0]!.id);
										focusTab(0);
										break;
									case "End": {
										event.preventDefault();
										const last = tabs.length - 1;
										onChange(tabs[last]!.id);
										focusTab(last);
										break;
									}
									default:
										break;
								}
							}}
						>
							<span className="gui-segmented-tab-label">{tab.label}</span>
							{tab.badge ? (
								<span className="gui-segmented-tab-badge" aria-hidden="true">
									{tab.badge > 99 ? "99+" : tab.badge}
								</span>
							) : null}
						</button>
					);
				})}
			</div>
		</div>
	);
}
