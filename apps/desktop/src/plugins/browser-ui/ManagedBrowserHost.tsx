import {
	attachElement,
	entrySrc,
	getHostState,
	getPaneGeometry,
	type HostRect,
	type HostWebview,
	persistTabs,
	restoreTabs,
	subscribeHost,
	subscribePaneGeometry,
	unwireHost,
	wireHost,
} from "@musepi/client-core/src/lib/managed-browser-host";
import { managedTabIsBlank } from "@musepi/client-core/src/lib/managed-browser-visibility";
import { getFloatingMenuOpen, subscribeFloatingMenuOpen } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

/** Guest partition — every managed tab shares it, so logins persist here. */
const MANAGED_BROWSER_PARTITION = "persist:musepi-managed-browser";

/** Event dispatched by portaled overlays (such as right-panel anti-clip tooltips)
 *  so the OOPIF `<webview>` yields pointer hit-testing while hovered. */
export const PORTAL_OVERLAY_EVENT = "musepi-portal-overlay";

const HIDDEN_RECT: HostRect = { x: 0, y: 0, width: 720, height: 480 };

function readModalOpen(): boolean {
	if (typeof document === "undefined") return false;
	return document.documentElement.dataset.guiModalOpen === "true";
}

function useDocumentModalOpen(): boolean {
	const [modalOpen, setModalOpen] = useState(readModalOpen);
	useEffect(() => {
		if (typeof document === "undefined") return;
		const sync = (): void => setModalOpen(readModalOpen());
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-gui-modal-open"],
		});
		return () => observer.disconnect();
	}, []);
	return modalOpen;
}

function usePortalOverlayOpen(): boolean {
	const [open, setOpen] = useState(false);
	useEffect(() => {
		if (typeof window === "undefined") return;
		const onToggle = (event: Event): void => {
			const detail = (event as CustomEvent<{ open?: boolean }>).detail;
			setOpen(Boolean(detail?.open));
		};
		window.addEventListener(PORTAL_OVERLAY_EVENT, onToggle);
		return () => window.removeEventListener(PORTAL_OVERLAY_EVENT, onToggle);
	}, []);
	return open;
}

/** Apply slot geometry without going through React, so a split-pane drag does
 *  not recommit every `<webview>` on each animation frame. */
export function applyManagedHostGeometry(el: HTMLElement, rect: HostRect | null): void {
	const box = rect ?? HIDDEN_RECT;
	el.style.left = `${box.x}px`;
	el.style.top = `${box.y}px`;
	el.style.width = `${box.width}px`;
	el.style.height = `${box.height}px`;
	el.style.transform = rect?.scale && rect.scale !== 1 ? `scale(${rect.scale})` : "";
	el.style.transformOrigin = "top left";
	el.style.clipPath = rect?.clip
		? `inset(${rect.clip.top}px ${rect.clip.right}px ${rect.clip.bottom}px ${rect.clip.left}px)`
		: "";
}

/**
 * 托管浏览器宿主(常驻单例,挂载在 App 根).
 *
 * 页面元素是 DOM 里的 `<webview>`,按统一叠层秩序与模态/菜单/提示协同:
 * - 常规可见时位于 `z-index: 880`(高于最大化右面板 850,严格低于 `--z-dropdown: 1000`、
 *   `--z-overlay: 2500`、`--z-modal: 3000`、`--z-command: 4000`、`--z-menu: 4100`、
 *   `--z-tooltip: 10000`)。
 * - 当应用级模态对话框/命令面板/引导页打开(`data-gui-modal-open="true"`)时,宿主让位至
 *   `z-index: 0` + `opacity: 0` + `pointer-events: none`,同时保留真实盒子与挂载状态,
 *   不破坏 `<webview>` 的 `capturePage()` 合成表面。
 * - 当悬浮菜单或右栏 Portal Tooltip 打开时,禁止内层 `<webview>` 抢占指针事件,并在菜单
 *   打开时挂载透明点击关闭层(`.gui-managed-host-dismiss`)。
 */
export function ManagedBrowserHost(): ReactNode {
	const state = useSyncExternalStore(subscribeHost, getHostState);
	const menuOpen = useSyncExternalStore(subscribeFloatingMenuOpen, getFloatingMenuOpen, getFloatingMenuOpen);
	const modalOpen = useDocumentModalOpen();
	const portalOverlayOpen = usePortalOverlayOpen();
	const hostRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		wireHost();
		restoreTabs();
		return unwireHost;
	}, []);

	useEffect(() => {
		persistTabs();
	}, [state.tabs]);

	useLayoutEffect(() => {
		const apply = (): void => {
			const el = hostRef.current;
			if (!el) return;
			applyManagedHostGeometry(el, getPaneGeometry().rect);
		};
		apply();
		return subscribePaneGeometry(apply);
	}, []);

	// Blank (about:blank) tab: the pane layers its React start page over the
	// slot, and the host sits at the root stacking level — so it must step aside.
	const activeBlank = managedTabIsBlank(state.tabs.find(tab => tab.id === state.activeId) ?? null);
	const baseVisible = state.paneVisible && state.rect !== null && !activeBlank;
	const visible = baseVisible && !modalOpen;
	const yieldPointer = modalOpen || menuOpen || portalOverlayOpen;

	return (
		<div
			ref={hostRef}
			className="gui-managed-host"
			aria-hidden={!visible}
			data-overlay-yield={modalOpen ? "modal" : yieldPointer ? "popover" : undefined}
			style={{
				position: "fixed",
				opacity: visible ? 1 : 0,
				pointerEvents: visible && !modalOpen ? "auto" : "none",
				borderRadius: "var(--radius)",
				overflow: "hidden",
				// Above `.gui-pane-right--maximized` (850) when visible; strictly below
				// dropdowns (1000), modals (3000), command palette (4000), menus (4100),
				// and tooltips (10000). Drops to 0 whenever a modal covers the shell.
				zIndex: visible ? 880 : 0,
			}}
		>
			{state.tabs.map(tab => {
				const active = tab.id === state.activeId;
				return (
					<div
						key={tab.id}
						style={{
							position: "absolute",
							inset: 0,
							opacity: active ? 1 : 0,
							pointerEvents: visible && active && !yieldPointer ? "auto" : "none",
						}}
					>
						<webview
							src={entrySrc(tab.id, tab.url)}
							partition={MANAGED_BROWSER_PARTITION}
							allowpopups
							webpreferences="backgroundThrottling=false"
							ref={el => attachElement(tab.id, el as unknown as HostWebview | null)}
							style={{ width: "100%", height: "100%", border: 0, background: "#fff" }}
						/>
					</div>
				);
			})}
			{menuOpen ? (
				<div
					className="gui-managed-host-dismiss"
					aria-hidden
					onPointerDown={() =>
						window.dispatchEvent(new CustomEvent("musepi-ui-dismiss", { detail: { source: "managed-browser" } }))
					}
				/>
			) : null}
		</div>
	);
}
