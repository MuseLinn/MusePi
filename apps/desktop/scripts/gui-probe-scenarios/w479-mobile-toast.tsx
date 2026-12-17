/**
 * W479 mobile single live toast (Toasts strip): the same wrapper/pane fallback
 * question as the desktop ActionToast. `.sh-toast` is the motion/positioning
 * wrapper; `.sh-toast-pane` owns the rounded surface, so the win32 / reduced
 * transparency / no-filter fill must land on the pane or a single mobile card
 * shows a square backing behind its rounded corners.
 */
import { Toasts } from "@musepi/client-core/src/components/shell/Toasts";
import { dismissActionToast, getToasts, pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const BUSY =
	"repeating-linear-gradient(45deg, #b3543f 0 24px, #3f6db3 24px 48px, #e0a94a 48px 72px)";

function clearToasts(): void {
	for (const toast of getToasts()) dismissActionToast(toast.id);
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

export default {
	"w479-mobile-toast-busy": {
		capture: "viewport",
		async render(root: HTMLElement) {
			clearToasts();
			ensureLiquidGlass();
			pushActionToast({
				kind: "success",
				title: "已完成任务",
				message: "发布说明已按模块分组，缺失的两条已补齐。",
				details: "状态：成功 · 用时 2.4s",
				ttlMs: 120_000,
			});
			await mount(
				<div
					data-w479-mobile-stage=""
					style={{ position: "fixed", inset: 0, background: BUSY, borderRadius: 14 } as CSSProperties}
				>
					<Toasts />
				</div>,
				root,
			);
			await sleep(500);
		},
		measure(body: ParentNode) {
			const wrapper = body.querySelector<HTMLElement>(".sh-toast");
			const pane = wrapper?.querySelector<HTMLElement>(":scope > .sh-toast-pane");
			const wcs = wrapper ? getComputedStyle(wrapper) : null;
			const pcs = pane ? getComputedStyle(pane) : null;
			const wrapperBox = rectOf(wrapper);
			const paneBox = rectOf(pane);
			return {
				cardCount: body.querySelectorAll(".sh-toast").length,
				shelfCount: body.querySelectorAll(".sh-toast-stack-shelf").length,
				wrapperBg: wcs?.backgroundColor ?? "",
				wrapperBgTransparent:
					wcs?.backgroundColor === "rgba(0, 0, 0, 0)" || wcs?.backgroundColor === "transparent",
				wrapperShadow: wcs?.boxShadow ?? "",
				paneBg: pcs?.backgroundColor ?? "",
				paneRadius: pcs?.borderTopLeftRadius ?? "",
				paneOverflow: pcs?.overflow ?? "",
				paneInsideWrapper: Boolean(wrapper && pane && pane.parentElement === wrapper),
				wrapperFitsPane:
					wrapperBox !== null &&
					paneBox !== null &&
					Math.abs(wrapperBox.left - paneBox.left) <= 0.5 &&
					Math.abs(wrapperBox.top - paneBox.top) <= 0.5 &&
					Math.abs(wrapperBox.width - paneBox.width) <= 0.5 &&
					Math.abs(wrapperBox.height - paneBox.height) <= 0.5,
			};
		},
		expect: {
			cardCount: 1,
			shelfCount: 0,
			wrapperBgTransparent: true,
			wrapperShadow: "none",
			paneInsideWrapper: true,
			paneOverflow: "hidden",
			wrapperFitsPane: true,
		},
	},
} satisfies Record<string, GuiScenario>;
