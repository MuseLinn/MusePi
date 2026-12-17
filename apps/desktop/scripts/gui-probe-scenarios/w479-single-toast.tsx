/**
 * W479 single live notification card (ActionToast): one card, no shelf, on a
 * busy and a soft app-like backdrop. The wrapper is only the motion box and
 * must stay transparent; the rounded liquid-glass pane inside is the only
 * painted surface. overlay-fallback.css is loaded by the real desktop entry
 * after component styles: its win32 block leaves the toast on real glass (the
 * glass material's own tint/warp/frost stay active), while the reduced-
 * transparency and no-backdrop-filter blocks target the rounded pane rather
 * than the square wrapper. (Chrome 159 headless spills an oversampled
 * backdrop-filter past rounded corners for this and the KiroCrew primitive
 * alike; Electron 45 renders both clean — see .tmp-verify/electron-glass-probe.)
 */
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import { dismissActionToast, getToasts, pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const BUSY =
	"repeating-linear-gradient(45deg, #b3543f 0 24px, #3f6db3 24px 48px, #e0a94a 48px 72px)";
const SOFT =
	"linear-gradient(135deg, color-mix(in oklab, var(--color-accent) 26%, var(--color-bg)), var(--color-bg) 54%, color-mix(in oklab, var(--color-warning) 24%, var(--color-bg)))";

function clearToasts(): void {
	for (const toast of getToasts()) dismissActionToast(toast.id);
}

function pushSingle(): void {
	pushActionToast({
		kind: "success",
		title: "已完成任务",
		message: "发布说明已按模块分组，缺失的两条已补齐。",
		details: "状态：成功 · 用时 2.4s · 退出码 0",
		ttlMs: 120_000,
	});
}

function stage(backdrop: string, children: ReactNode): ReactNode {
	return (
		<div
			data-w479-toast-stage=""
			style={
				{
					position: "relative",
					overflow: "hidden",
					width: "min(820px, calc(100vw - 40px))",
					height: 440,
					background: backdrop,
					borderRadius: 14,
				} as CSSProperties
			}
		>
			<div
				style={
					{
						position: "absolute",
						left: 28,
						top: 30,
						display: "flex",
						flexDirection: "column",
						gap: 8,
						color: "rgba(255,255,255,.86)",
						fontSize: 13,
						letterSpacing: ".04em",
						textTransform: "uppercase",
						pointerEvents: "none",
					} as CSSProperties
				}
			>
				<span>Live notification</span>
				<span style={{ fontSize: 40, lineHeight: 1.05, fontWeight: 800, maxWidth: 430 }}>Single toast</span>
			</div>
			<div
				className="gui-toast-deck"
				style={{ position: "absolute", top: 22, right: 22, bottom: "auto", left: "auto" } as CSSProperties}
			>
				{children}
			</div>
		</div>
	);
}

function rectOf(el: Element | null | undefined) {
	const box = el?.getBoundingClientRect();
	if (!box) return null;
	return {
		left: Math.round(box.left * 10) / 10,
		top: Math.round(box.top * 10) / 10,
		right: Math.round(box.right * 10) / 10,
		bottom: Math.round(box.bottom * 10) / 10,
		width: Math.round(box.width * 10) / 10,
		height: Math.round(box.height * 10) / 10,
	};
}

function measureToast(body: ParentNode) {
	const stack = body.querySelector<HTMLElement>(".gui-action-toasts");
	const wrapper = body.querySelector<HTMLElement>(".gui-action-toast");
	const pane = wrapper?.querySelector<HTMLElement>(":scope > .gui-action-toast-pane");
	const wcs = wrapper ? getComputedStyle(wrapper) : null;
	const pcs = pane ? getComputedStyle(pane) : null;
	const after = pane ? getComputedStyle(pane, "::after") : null;
	const wrapperBox = rectOf(wrapper);
	const paneBox = rectOf(pane);
	const warp = pane?.querySelector<HTMLElement>(":scope > .gui-liquid-glass-warp") ?? null;
	const frost = warp?.querySelector<HTMLElement>(".gui-liquid-glass-frost") ?? null;
	const pbg = pcs?.backgroundColor ?? "";
	return {
		deck: stack?.getAttribute("data-deck") ?? null,
		cardCount: body.querySelectorAll(".gui-action-toast").length,
		shelfCount: body.querySelectorAll(".gui-action-toast-stack-shelf").length,
		wrapperBg: wcs?.backgroundColor ?? "",
		wrapperBgTransparent:
			wcs?.backgroundColor === "rgba(0, 0, 0, 0)" || wcs?.backgroundColor === "transparent",
		wrapperShadow: wcs?.boxShadow ?? "",
		wrapperRadius: wcs?.borderTopLeftRadius ?? "",
		wrapperOverflow: wcs?.overflow ?? "",
		paneBg: pcs?.backgroundColor ?? "",
		paneBgTransparent:
			pcs?.backgroundColor === "rgba(0, 0, 0, 0)" || pcs?.backgroundColor === "transparent",
		paneRadius: pcs?.borderTopLeftRadius ?? "",
		paneOverflow: pcs?.overflow ?? "",
		paneShadow: pcs?.boxShadow ?? "",
		paneBackdrop: pcs?.backdropFilter ?? "",
		paneClip: pcs?.clipPath ?? "",
		paneAfterShadow: after?.boxShadow ?? "",
		paneHasGlassClass: pane?.classList.contains("gui-liquid-glass") ?? false,
		// The toast keeps its real liquid-glass material on win32 like the
		// KiroCrew primitive it came from: the translucent tint background, a
		// visible warp, and the frost backdrop filter stay active.
		paneHasGlassTint: pbg.includes("/"),
		warpDisplay: warp ? getComputedStyle(warp).display : null,
		frostBackdrop: frost ? getComputedStyle(frost).backdropFilter : null,
		paneInsideWrapper: Boolean(wrapper && pane && pane.parentElement === wrapper),
		wrapperFitsPane:
			wrapperBox !== null &&
			paneBox !== null &&
			Math.abs(wrapperBox.left - paneBox.left) <= 0.5 &&
			Math.abs(wrapperBox.top - paneBox.top) <= 0.5 &&
			Math.abs(wrapperBox.width - paneBox.width) <= 0.5 &&
			Math.abs(wrapperBox.height - paneBox.height) <= 0.5,
		cardInsideStage: (() => {
			const stageEl = body.querySelector<HTMLElement>("[data-w479-toast-stage]");
			const stageBox = rectOf(stageEl);
			return Boolean(
				stageBox &&
					wrapperBox &&
					wrapperBox.left >= stageBox.left - 0.5 &&
					wrapperBox.top >= stageBox.top - 0.5 &&
					wrapperBox.right <= stageBox.right + 0.5 &&
					wrapperBox.bottom <= stageBox.bottom + 0.5,
			);
		})(),
		closeInsidePane: (() => {
			const close = wrapper?.querySelector<HTMLElement>(".gui-action-toast-close");
			const closeBox = rectOf(close);
			return Boolean(
				paneBox &&
					closeBox &&
					closeBox.right <= paneBox.right + 0.5 &&
					closeBox.bottom <= paneBox.bottom + 0.5 &&
					closeBox.top >= paneBox.top - 0.5,
			);
		})(),
	};
}

const toastExpect = {
	deck: null,
	cardCount: 1,
	shelfCount: 0,
	wrapperBgTransparent: true,
	wrapperShadow: "none",
	paneHasGlassClass: true,
	paneInsideWrapper: true,
	paneRadius: "16px",
	paneOverflow: "hidden",
	paneClip: "none",
	paneHasGlassTint: true,
	warpDisplay: "block",
	wrapperFitsPane: true,
	cardInsideStage: true,
	closeInsidePane: true,
} as const;

function renderScene(backdrop: string) {
	return async (root: HTMLElement) => {
		clearToasts();
		ensureLiquidGlass();
		pushSingle();
		await mount(stage(backdrop, <ActionToastStack />), root);
		await sleep(500);
	};
}

export default {
	"w479-single-toast-busy": {
		capture: "[data-w479-toast-stage]",
		render: renderScene(BUSY),
		measure: measureToast,
		expect: toastExpect,
	},
	"w479-single-toast-soft": {
		capture: "[data-w479-toast-stage]",
		render: renderScene(SOFT),
		measure: measureToast,
		expect: toastExpect,
	},
} satisfies Record<string, GuiScenario>;
