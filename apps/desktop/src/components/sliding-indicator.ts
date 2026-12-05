/**
 * 滑块 tab（sliding segmented control）的几何。
 *
 * 为什么需要单独一份：右面板的 tab 条会换数量、会随面板宽度缩放、会因窗口
 * 尺寸变化重排，而"把指示器放在激活项下面"这句话有三种实现方式，三种都有
 * 各自的坑：
 *
 * - 用 `getBoundingClientRect()` 量：拿到的是**视口**坐标，面板一滚动、
 *   一转场就漂，除非每次都换算回容器坐标。
 * - 用百分比：tab 宽度不相等（"审批""资料库""电脑操作"字数差很多），
 *   百分比假设等宽，指示器会错位。
 * - 用 `offsetLeft` / `offsetWidth`：父容器为定位祖先时，这就是**容器内**
 *   坐标，正好是 `translateX` 需要的；宽度也直接拿得到。
 *
 * 这里选第三种，并且用 ResizeObserver 观察**每个 tab**——不是监听 window
 * resize。理由：tab 宽度会因字体加载、标签文字变化（"3 个待审批"）、
 * 面板拖动而变，这些都不触发 window resize。
 *
 * 首帧门控：指示器第一次落位时不能有过渡，否则它会从 0 滑到目标位置，
 * 打开面板就看到一段没人要求的动画。`glide` 只在落位之后才为真。
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** 指示器移动时长。与 CSS 里的过渡时长必须是同一个数，否则两者会互相追赶。 */
export const INDICATOR_DURATION_MS = 220;

/** 缓动曲线：起步快、收尾长，读起来像"被推过去"而不是"被拖着走"。 */
export const INDICATOR_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

export interface IndicatorBox {
	left: number;
	width: number;
}

/**
 * 要不要在这一帧播放过渡。
 *
 * 抽成纯函数是因为它是一个**逐帧**决定，而任何跨过一帧的测试都看不到它
 * 成立前的样子：`glide` 在落位之后的下一个 rAF 才为真，写一个 `await` 就
 * 已经越过了那条线。这里把判断与调度分开——{@link useSlidingIndicator} 负责
 * 在正确的时机问，这个函数负责回答，于是答案本身可以被直接断言。
 *
 * @param placedBefore - 在这次落位**之前**指示器是否已经落过位。
 * @param hasBox - 这次落位是否真的算出位置（没有 tab、没有容器时为 false）。
 * @returns `shouldArm` 为真表示该排一帧把 `glide` 打开；
 *   `show` 为真表示这一帧该画指示器。
 */
export function indicatorPlacement(placedBefore: boolean, hasBox: boolean): { show: boolean; shouldArm: boolean } {
	if (!hasBox) return { show: false, shouldArm: false };
	// 第一次落位：画出来，但这一帧本身不许有过渡，否则指示器会从 0 滑到
	// 目标位置——打开面板时看到一段没人要求的动画。
	if (!placedBefore) return { show: true, shouldArm: true };
	return { show: true, shouldArm: false };
}

/**
 * 跟踪激活 tab 的容器内位置。
 *
 * @param containerRef - 指示器的定位容器（与 tab 同一个 offsetParent）。
 * @param activeId - 当前激活 tab 的 id；null 时指示器隐藏。
 * @param tabIds - 当前全部 tab 的 id，用来订阅尺寸变化。
 * @returns 位置、宽度，以及是否可以播放过渡（首帧之后）。
 */
export function useSlidingIndicator(
	containerRef: React.RefObject<HTMLElement | null>,
	activeId: string | null,
	tabIds: readonly string[],
): { box: IndicatorBox | null; glide: boolean } {
	const [box, setBox] = useState<IndicatorBox | null>(null);
	const [glide, setGlide] = useState(false);
	// 已经落过位：首帧不播过渡。
	const placed = useRef(false);

	const place = useCallback((): void => {
		const root = containerRef.current;
		const tab =
			root && activeId !== null ? root.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeId)}"]`) : null;
		const plan = indicatorPlacement(placed.current, tab !== null);
		if (!plan.show || !tab) {
			setBox(null);
			return;
		}
		const next: IndicatorBox = { left: tab.offsetLeft, width: tab.offsetWidth };
		setBox(current => (current && current.left === next.left && current.width === next.width ? current : next));
		if (!plan.shouldArm) return;
		placed.current = true;
		// 下一帧再允许过渡：这一帧的落位本身必须是瞬间的。
		requestAnimationFrame(() => setGlide(true));
	}, [containerRef, activeId]);

	useEffect(() => {
		place();
	}, [place]);

	// 每个 tab 一个观察器：字体加载、标签文字变化、面板拖动都会改宽度，
	// 而这些都不触发 window resize。
	useEffect(() => {
		const root = containerRef.current;
		if (!root || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => place());
		for (const id of tabIds) {
			const tab = root.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`);
			if (tab) observer.observe(tab);
		}
		// 容器本身也会变宽（面板拖动），指示器的左偏移随之前移。
		observer.observe(root);
		return () => observer.disconnect();
	}, [containerRef, tabIds, place]);

	return { box, glide };
}

/**
 * 溢出提示：滚动区两侧的渐隐。
 *
 * 按 `scrollWidth - clientWidth` 判断，而不是永远开着渐隐——一个没溢出的
 * 条不该在边缘蒙一层灰。`dir` 参与是因为 RTL 下"右"才是起点。
 */
export function edgeFade(element: HTMLElement | null): { left: boolean; right: boolean } {
	if (!element) return { left: false, right: false };
	const overflow = element.scrollWidth - element.clientWidth;
	if (overflow <= 1) return { left: false, right: false };
	const max = element.scrollLeft;
	const rtl = getComputedStyle(element).direction === "rtl";
	const atStart = rtl ? max >= -1 : max <= 1;
	const atEnd = rtl ? max >= -overflow - 1 : max >= overflow - 1;
	return { left: !atStart, right: !atEnd };
}
