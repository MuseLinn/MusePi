/**
 * W479 OTA update toast (UpdateToast): the same wrapper/pane fallback contract
 * as ActionToast. `.gui-update-toast` is the square motion box (no radius);
 * `.gui-update-toast-pane.gui-liquid-glass` owns the rounded surface, so the
 * reduced-transparency / no-backdrop-filter fills must target the pane and
 * win32 must leave the toast on real liquid glass.
 */
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import { UpdateToast } from "@musepi/client-ui-layout/src/client/UpdateToast";
import { act, type CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const BUSY =
	"repeating-linear-gradient(45deg, #b3543f 0 24px, #3f6db3 24px 48px, #e0a94a 48px 72px)";

type NoticeCb = (result: { latest?: string; current?: string; otaCapable?: boolean }) => void;

/** Stub the preload bridge so the real UpdateToast renders over the busy stage. */
function installElectronStub(): { emitNotice: () => void } {
	let noticeCb: NoticeCb | null = null;
	(window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI = {
		platform: "win32",
		onUpdateAvailable(cb: NoticeCb) {
			noticeCb = cb;
			return () => {};
		},
		onUpdateState() {
			return () => {};
		},
		getUpdateNotes: async () => null,
		getUpdateState: async () => null,
		downloadUpdate: async () => true,
		downloadInstaller: async () => ({ ok: true }),
		installUpdate: async () => ({ ok: true, reason: "" }),
		openExternal: async () => true,
	};
	return { emitNotice: () => noticeCb?.({ latest: "0.8.3", current: "0.8.2", otaCapable: true }) };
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
	"w479-update-toast-busy": {
		capture: "viewport",
		async render(root) {
			ensureLiquidGlass();
			const stub = installElectronStub();
			await mount(
				<div
					data-w479-update-stage=""
					style={{ position: "fixed", inset: 0, background: BUSY } as CSSProperties}
				>
					<UpdateToast />
				</div>,
				root,
			);
			await act(async () => {
				stub.emitNotice();
				await sleep(50);
			});
			await sleep(500);
		},
		measure(body: ParentNode) {
			const wrapper = body.querySelector<HTMLElement>(".gui-update-toast");
			const pane = wrapper?.querySelector<HTMLElement>(":scope > .gui-update-toast-pane");
			const warp = pane?.querySelector<HTMLElement>(":scope > .gui-liquid-glass-warp") ?? null;
			const frost = warp?.querySelector<HTMLElement>(".gui-liquid-glass-frost") ?? null;
			const wcs = wrapper ? getComputedStyle(wrapper) : null;
			const pcs = pane ? getComputedStyle(pane) : null;
			const pbg = pcs?.backgroundColor ?? "";
			const wrapperBox = rectOf(wrapper);
			const paneBox = rectOf(pane);
			return {
				cardCount: body.querySelectorAll(".gui-update-toast").length,
				wrapperBg: wcs?.backgroundColor ?? "",
				wrapperBgTransparent:
					wcs?.backgroundColor === "rgba(0, 0, 0, 0)" || wcs?.backgroundColor === "transparent",
				wrapperShadow: wcs?.boxShadow ?? "",
				wrapperRadius: wcs?.borderTopLeftRadius ?? "",
				paneHasGlassClass: pane?.classList.contains("gui-liquid-glass") ?? false,
				paneBg: pcs?.backgroundColor ?? "",
				paneHasGlassTint: pbg.includes("/"),
				paneRadius: pcs?.borderTopLeftRadius ?? "",
				paneOverflow: pcs?.overflow ?? "",
				warpDisplay: warp ? getComputedStyle(warp).display : null,
				frostHasBlur: frost ? (getComputedStyle(frost).backdropFilter ?? "").includes("blur(") : false,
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
			wrapperBgTransparent: true,
			wrapperShadow: "none",
			paneHasGlassClass: true,
			paneHasGlassTint: true,
			paneRadius: "12px",
			paneOverflow: "hidden",
			warpDisplay: "block",
			frostHasBlur: true,
			paneInsideWrapper: true,
			wrapperFitsPane: true,
		},
	},
} satisfies Record<string, GuiScenario>;
