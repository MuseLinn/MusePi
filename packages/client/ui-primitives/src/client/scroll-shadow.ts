import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/**
 * 滚动容器边缘羽化(scroll edge feather)的共享机制。
 *
 * 一个机制,两个方向:监听滚动容器,把四个方向的"内容是否溢出且滚离
 * 边缘"写成 `data-top-scroll` / `data-bottom-scroll` /
 * `data-left-scroll` / `data-right-scroll` 属性;CSS mask-image 规则按
 * 属性挂渐变(纵向上下羽化、横向左右羽化),只在对应方向真实可滚动时
 * 显示。桌面端 transcript / 会话列表 / 设置面板与消息内 markdown 表格 /
 * 代码块同配方。
 *
 * - `attachScrollShadow` / `useScrollShadow`:单一容器(桌面端原有
 *   use-scroll-shadow 的归家实现,desktop-app 从这里 re-export)。
 * - `useDeepScrollShadow`:容器树深扫描——给 raw-HTML 渲染区(markdown
 *   表格 / 代码块 / KaTeX / mermaid)和一棵子树里的多个滚动容器统一
 *   挂羽化,DOM 变更(MutationObserver, RAF 节流)时增量补挂 / 清理。
 *
 * 为什么用 JS 判向而不是 CSS scroll-state container queries:既有实现
 * 就是 JS data-attr 配方(见上),全仓库统一跟既有;且 raw-HTML 容器
 * 也走同一套属性,CSS 只需一份。
 */

/** 边缘判定阈值(px):滚动位置距边缘 ≤ 阈值视为"贴在边缘",不羽化。 */
export const SCROLL_EDGE_THRESHOLD = 8;

export interface ScrollEdgeMetrics {
	scrollTop: number;
	clientHeight: number;
	scrollHeight: number;
	scrollLeft: number;
	clientWidth: number;
	scrollWidth: number;
}

export interface ScrollEdgeState {
	top: boolean;
	bottom: boolean;
	left: boolean;
	right: boolean;
}

export interface ScrollEdgeOptions {
	/**
	 * 顶部预留带(px):容器在内容起点之上留了一段浮层区域(例如
	 * transcript 的头部行),内容滚过这段距离才真正贴到顶缘之下。在这
	 * 段距离内显示顶部羽化只会覆盖空白带和容器边缘,读成一条高亮带。
	 * 默认 0(只有自身溢出的容器与既有调用方行为不变)。
	 */
	topInset?: number;
}

/**
 * 由滚动几何算出四方向羽化状态。纯函数:内容不溢出时四个方向全是
 * false(scrollTop/scrollLeft 恒为 0,scrollHeight==clientHeight),
 * 所以"只在可滚动时显示羽化"不需要额外判断。
 */
export function computeScrollEdgeState(m: ScrollEdgeMetrics, options: ScrollEdgeOptions = {}): ScrollEdgeState {
	const topThreshold = SCROLL_EDGE_THRESHOLD + Math.max(0, options.topInset ?? 0);
	return {
		top: m.scrollTop > topThreshold,
		bottom: m.scrollTop + m.clientHeight < m.scrollHeight - SCROLL_EDGE_THRESHOLD,
		left: m.scrollLeft > SCROLL_EDGE_THRESHOLD,
		right: m.scrollLeft + m.clientWidth < m.scrollWidth - SCROLL_EDGE_THRESHOLD,
	};
}

function applyScrollEdgeState(el: HTMLElement, options?: ScrollEdgeOptions): ScrollEdgeState {
	const state = computeScrollEdgeState(
		{
			scrollTop: el.scrollTop,
			clientHeight: el.clientHeight,
			scrollHeight: el.scrollHeight,
			scrollLeft: el.scrollLeft,
			clientWidth: el.clientWidth,
			scrollWidth: el.scrollWidth,
		},
		options,
	);
	// Write only what changed. These attributes drive CSS edge shadows, and the
	// observer that feeds this runs on every subtree mutation — so a streaming
	// reply measured 136 times wrote 544 attribute updates for a state that had
	// not moved. Each write invalidates style for the element, and the reply is
	// the tallest element on the page. Measured during streaming on a device:
	// 466 attribute mutations per 7s window, all four per measurement.
	const next = {
		topScroll: String(state.top),
		bottomScroll: String(state.bottom),
		leftScroll: String(state.left),
		rightScroll: String(state.right),
	};
	for (const [key, value] of Object.entries(next)) {
		if (el.dataset[key] !== value) el.dataset[key] = value;
	}
	return state;
}

interface ScrollShadowSubscriber {
	onMeasure?: (el: HTMLElement) => void;
	options?: ScrollEdgeOptions;
}

interface SharedScrollShadowEntry {
	subs: Set<ScrollShadowSubscriber>;
	measure: () => void;
	destroy: () => void;
}

const sharedScrollShadows = new WeakMap<HTMLElement, SharedScrollShadowEntry>();

function effectiveScrollOptions(subs: Set<ScrollShadowSubscriber>): ScrollEdgeOptions | undefined {
	let maxInset = 0;
	let hasAny = false;
	for (const sub of subs) {
		if (sub.options?.topInset !== undefined) {
			hasAny = true;
			if (sub.options.topInset > maxInset) maxInset = sub.options.topInset;
		}
	}
	return hasAny ? { topInset: maxInset } : undefined;
}

import { observeResize } from "./shared-resize";

/**
 * 监听单个滚动容器,维护四方向 data 属性(见模块头)。scroll / resize /
 * 子树内容变化(流式输出、列表更新不改 scrollTop 但改 scrollHeight)
 * 都会重新测量。同一元素上的多个调用方共享同一组监听器与 observer。
 */
export function attachScrollShadow(
	el: HTMLElement,
	onMeasure?: (el: HTMLElement) => void,
	options?: ScrollEdgeOptions,
): () => void {
	const sub: ScrollShadowSubscriber = { onMeasure, options };
	let entry = sharedScrollShadows.get(el);
	if (!entry) {
		const subs = new Set<ScrollShadowSubscriber>();
		const measure = (): void => {
			if (!el.isConnected) return;
			applyScrollEdgeState(el, effectiveScrollOptions(subs));
			for (const current of subs) current.onMeasure?.(el);
		};
		let raf = 0;
		const schedule = (): void => {
			if (raf) return;
			raf = requestAnimationFrame(() => {
				raf = 0;
				measure();
			});
		};
		el.addEventListener("scroll", measure, { passive: true });
		const unobserveResize = observeResize(el, schedule);
		// 内容增长(流式 / 列表更新)不改 scrollTop 也触不到 ResizeObserver
		// (容器尺寸没变)——子树变更 RAF 节流补测。只看 childList,不观察
		// attribute:我们自己写 data 属性,观察 attribute 会自激循环。
		const mo = new MutationObserver(schedule);
		mo.observe(el, { childList: true, subtree: true });
		const onVis = (): void => {
			if (document.visibilityState === "visible") measure();
		};
		document.addEventListener("visibilitychange", onVis);
		entry = {
			subs,
			measure,
			destroy: () => {
				el.removeEventListener("scroll", measure);
				unobserveResize();
				mo.disconnect();
				cancelAnimationFrame(raf);
				document.removeEventListener("visibilitychange", onVis);
			},
		};
		sharedScrollShadows.set(el, entry);
	}
	const prevInset = effectiveScrollOptions(entry.subs)?.topInset ?? 0;
	entry.subs.add(sub);
	const nextInset = effectiveScrollOptions(entry.subs)?.topInset ?? 0;
	if (entry.subs.size === 1 || nextInset !== prevInset) {
		entry.measure();
	} else {
		sub.onMeasure?.(el);
	}
	return () => {
		const current = sharedScrollShadows.get(el);
		if (!current?.subs.delete(sub)) return;
		if (current.subs.size === 0) {
			current.destroy();
			sharedScrollShadows.delete(el);
		} else {
			current.measure();
		}
	};
}

/**
 * `attachScrollShadow` 的 hook 形态。在提交阶段同步跟踪 `rootRef.current`
 * 的挂载、替换与卸载；稳态下零常驻定时器。若挂载初期ref尚未赋值且未触发
 * 重渲染，仅在 `null` 阶段做有限次短探测并在绑定后立即停止。
 */
export function useScrollShadow(
	rootRef: RefObject<HTMLElement | null>,
	onMeasure?: (el: HTMLElement) => void,
	options?: ScrollEdgeOptions,
): void {
	const lastElRef = useRef<HTMLElement | null>(null);
	const cleanupRef = useRef<(() => void) | undefined>(undefined);
	const onMeasureRef = useRef(onMeasure);
	const optionsRef = useRef(options);
	const topInset = options?.topInset;

	useLayoutEffect(() => {
		const el = rootRef.current;
		const depsChanged = onMeasureRef.current !== onMeasure || optionsRef.current?.topInset !== topInset;
		onMeasureRef.current = onMeasure;
		optionsRef.current = options;
		if (el === lastElRef.current && !depsChanged) return;
		cleanupRef.current?.();
		cleanupRef.current = undefined;
		lastElRef.current = el;
		if (el) {
			cleanupRef.current = attachScrollShadow(el, onMeasure, options);
		}
	});

	// Fallback only while the ref stays null on initial mount (late imperative
	// attachment without a React re-render). Stops immediately once attached or
	// after a short bounded retry budget, leaving 0 steady-state timers.
	useEffect(() => {
		if (rootRef.current !== null) return;
		let attempts = 0;
		const iv = window.setInterval(() => {
			attempts += 1;
			const el = rootRef.current;
			if (el !== null) {
				window.clearInterval(iv);
				if (el !== lastElRef.current) {
					cleanupRef.current?.();
					lastElRef.current = el;
					cleanupRef.current = attachScrollShadow(el, onMeasureRef.current, optionsRef.current);
				}
				return;
			}
			if (attempts >= 10) window.clearInterval(iv);
		}, 200);
		return () => window.clearInterval(iv);
	}, [rootRef]);

	useEffect(
		() => () => {
			cleanupRef.current?.();
			cleanupRef.current = undefined;
			lastElRef.current = null;
		},
		[],
	);
}

/**
 * 深扫描形态:给 `rootRef` 自身及子树里所有匹配 `selector` 的元素挂
 * 羽化,之后 DOM 变更(RAF 节流)时增量补挂新出现的容器、解绑已摘除的
 * 容器。用于 raw-HTML 渲染区(markdown 表格 / 代码块 / KaTeX / mermaid,
 * React 拿不到每个内部元素的 ref)和一棵子树里散落多个横向滚动容器的
 * 面板(右栏 workspace / 扩展中心)。
 */
export function useDeepScrollShadow(
	rootRef: RefObject<HTMLElement | null>,
	selector: string,
	options?: ScrollEdgeOptions,
	enabled = true,
): void {
	useEffect(() => {
		if (!enabled) return;
		let disposed = false;
		let cleanupIv = 0;
		const attached = new Map<Element, () => void>();

		const scan = (): void => {
			if (disposed) return;
			const root = rootRef.current;
			if (!root) return;
			for (const [el, detach] of attached) {
				if (el === root ? !el.isConnected : !el.isConnected || !root.contains(el)) {
					detach();
					attached.delete(el);
				}
			}
			if (!attached.has(root)) attached.set(root, attachScrollShadow(root, undefined, options));
			for (const el of root.querySelectorAll<HTMLElement>(selector)) {
				// inset 描述的是 ROOT 容器预留的头部带;raw-HTML 子容器
				// (表格 / 代码块等)仍用普通边缘阈值。
				if (!attached.has(el)) attached.set(el, attachScrollShadow(el));
			}
		};

		let raf = 0;
		const scheduleScan = (): void => {
			cancelAnimationFrame(raf);
			raf = requestAnimationFrame(scan);
		};

		const mos: MutationObserver[] = [];
		// 根可能晚挂载(条件渲染 / 浮层):轮询到出现为止;出现后靠
		// MutationObserver 捕获后续容器增删,不再依赖轮询。
		cleanupIv = window.setInterval(() => {
			const root = rootRef.current;
			if (!root) return;
			window.clearInterval(cleanupIv);
			cleanupIv = 0;
			scan();
			const mo = new MutationObserver(scheduleScan);
			mo.observe(root, { childList: true, subtree: true });
			mos.push(mo);
		}, 200);
		scan();

		return () => {
			disposed = true;
			if (cleanupIv) window.clearInterval(cleanupIv);
			cancelAnimationFrame(raf);
			for (const mo of mos) mo.disconnect();
			for (const detach of attached.values()) detach();
			attached.clear();
		};
	}, [rootRef, selector, options, enabled]);
}
