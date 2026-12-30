/**
 * W456 live notification stack: single card, collapsed multi-card deck (with
 * long title/message/details), expanded deck, and the feed's collapsed stack —
 * all on a busy striped backdrop with the real liquid-glass runtime armed.
 *
 * Root cause pinned here:
 *  - the old peek cards were REAL cards clipped with a square clip-path; their
 *    square clip box + outer pane glow printed as a rectangular slab behind
 *    the rounded bottom corners, and the chopped card edge read as a severed
 *    extra edge at the bottom;
 *  - the deck hides its follower cards (`visibility: hidden`, no clip) as
 *    FLIP geometry only and paints two dedicated rounded-bottom glass trays,
 *    inset by the head's corner radius (16px) / +6px and tucked behind its flat
 *    bottom span;
 *  - the trays wear the SAME shared `.gui-liquid-glass` material as the head
 *    (#W457): runtime warp + frost child with blur, lit rim bands, side lines.
 *    The shared warp is clipped to the tray's rounded outline by overflow:
 *    hidden + inherited radius (clip-path stays none), so the frost/gradient
 *    reads as liquid glass and can never spill as a square slab.
 */
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import { NotificationFace } from "@musepi/client-core/src/components/NotificationFace";
import { dismissActionToast, getToasts, pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const BUSY: CSSProperties = {
	position: "relative",
	overflow: "hidden",
	background: "repeating-linear-gradient(45deg, #b3543f 0 26px, #3f6db3 26px 52px, #e0a94a 52px 78px)",
};

const clearToasts = (): void => {
	for (const toast of getToasts()) dismissActionToast(toast.id);
};

function stage(children: React.ReactNode) {
	return (
		<div data-w456-toast-stage style={{ ...BUSY, width: 900, height: 480 }}>
			<div
				style={
					{
						position: "absolute",
						left: 24,
						top: 64,
						fontSize: 110,
						fontWeight: 800,
						letterSpacing: 2,
						color: "rgba(255,255,255,.8)",
					} as CSSProperties
				}
			>
				HELLO
			</div>
			<div
				style={
					{
						position: "absolute",
						top: 24,
						right: 24,
						display: "flex",
						flexDirection: "column",
						alignItems: "flex-end",
					} as CSSProperties
				}
			>
				{children}
			</div>
		</div>
	);
}

function pushLongHead(): void {
	pushActionToast({
		kind: "success",
		title: "已完成任务",
		message: "命令片段：npm run build && npm test -- --runInBand",
		details: "状态：成功 · 用时 2.4s · 退出码 0 · 输出的最后一行很长很长以验证换行不会被卡片裁掉",
		ttlMs: 120_000,
	});
}

function pushDeck(): void {
	pushActionToast({ kind: "info", title: "较早的通知", message: "旧卡一", ttlMs: 120_000 });
	pushActionToast({ kind: "warning", title: "中间的通知", message: "旧卡二", ttlMs: 120_000 });
	pushLongHead();
}

function feedFixture() {
	return (
		<div style={{ ...BUSY, width: 900, height: 480, display: "flex", alignItems: "flex-start", padding: 28 }}>
			<div style={{ width: 420 }}>
				<div className="gui-notification-group-rows">
					<div className="gui-notification-item" data-stack="true">
						<div className="gui-notification-card" data-stack="true">
							<span
								className="gui-notification-stack-shell gui-liquid-glass"
								data-depth="1"
								aria-hidden="true"
							/>
							<span
								className="gui-notification-stack-shell gui-liquid-glass"
								data-depth="2"
								aria-hidden="true"
							/>
							<button
								type="button"
								className="gui-notification-row-open gui-notification-face gui-liquid-glass gui-notification-row-open--unread"
								data-kind="success"
							>
								<NotificationFace
									origin="cron"
									kind="success"
									title="已完成任务"
									message="命令片段：npm run build && npm test"
									details="状态：成功 · 2.4s"
									time="现在"
									unread
								/>
							</button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

function trayGlass(tray: HTMLElement | null) {
	if (!tray) return null;
	const cs = getComputedStyle(tray);
	const after = getComputedStyle(tray, "::after");
	const warp = tray.querySelector<HTMLElement>(":scope > .gui-liquid-glass-warp");
	const frost = warp?.querySelector<HTMLElement>(":scope > .gui-liquid-glass-frost");
	const ws = warp ? getComputedStyle(warp) : null;
	const fs = frost ? getComputedStyle(frost) : null;
	return {
		glassClass: tray.classList.contains("gui-liquid-glass"),
		hasWarp: Boolean(warp),
		hasFrost: Boolean(frost),
		frostBackdrop: fs?.backdropFilter ?? "none",
		warpOverflow: ws?.overflow ?? "",
		warpRadius: ws?.borderBottomLeftRadius ?? "",
		trayRadius: cs.borderBottomLeftRadius,
		trayOverflow: cs.overflow,
		trayClip: cs.clipPath,
		edgeShadow: after.boxShadow,
	};
}

function isGlassTray(info: ReturnType<typeof trayGlass>): boolean {
	if (!info) return false;
	return (
		info.glassClass &&
		info.hasWarp &&
		info.hasFrost &&
		info.frostBackdrop.includes("blur(") &&
		info.warpOverflow === "hidden" &&
		info.trayOverflow === "hidden" &&
		parseFloat(info.trayRadius) > 0 &&
		parseFloat(info.warpRadius) === parseFloat(info.trayRadius) &&
		info.trayClip === "none" &&
		info.edgeShadow !== "none" &&
		info.edgeShadow.includes("inset")
	);
}

function rectOf(el: Element | null | undefined) {
	const r = el?.getBoundingClientRect();
	return r
		? {
				left: Math.round(r.left * 10) / 10,
				top: Math.round(r.top * 10) / 10,
				right: Math.round(r.right * 10) / 10,
				bottom: Math.round(r.bottom * 10) / 10,
				width: Math.round(r.width * 10) / 10,
				height: Math.round(r.height * 10) / 10,
			}
		: null;
}

function measureDeck(body: ParentNode) {
	const stack = body.querySelector<HTMLElement>(".gui-action-toasts");
	const head = body.querySelector<HTMLElement>('.gui-action-toast[data-stack-index="0"]');
	const panes = [...body.querySelectorAll<HTMLElement>(".gui-action-toast-pane")];
	const followers = [
		...body.querySelectorAll<HTMLElement>(
			'.gui-action-toast[data-stack-index="1"], .gui-action-toast[data-stack-index="2"]',
		),
	];
	const shelf1 = body.querySelector<HTMLElement>('.gui-action-toast-stack-shelf[data-depth="1"]');
	const shelf2 = body.querySelector<HTMLElement>('.gui-action-toast-stack-shelf[data-depth="2"]');
	const h = rectOf(head);
	const s1 = rectOf(shelf1);
	const s2 = rectOf(shelf2);
	const pane = panes.find(node => node.closest('.gui-action-toast[data-stack-index="0"]'));
	const paneStyle = pane ? getComputedStyle(pane) : null;
	const shelf1Style = shelf1 ? getComputedStyle(shelf1) : null;
	const shelf2Style = shelf2 ? getComputedStyle(shelf2) : null;
	const glass1 = trayGlass(shelf1);
	const glass2 = trayGlass(shelf2);
	const cards = [...body.querySelectorAll<HTMLElement>(".gui-action-toast")];
	const visibleCards = cards.filter(card => getComputedStyle(card).visibility !== "hidden");
	const visibleCardTops = visibleCards.map(card => rectOf(card)?.top ?? -1);
	const paneOverflowCells: string[] = [];
	for (const p of panes) {
		const cs = getComputedStyle(p);
		if (cs.overflow !== "hidden") paneOverflowCells.push(cs.overflow);
	}
	return {
		deck: stack?.getAttribute("data-deck") ?? null,
		cardCount: cards.length,
		visibleCardCount: visibleCards.length,
		shelfCount: body.querySelectorAll(".gui-action-toast-stack-shelf").length,
		followerCount: followers.length,
		followersHidden: followers.filter(node => getComputedStyle(node).visibility === "hidden").length,
		followersUnclipped: followers.every(node => getComputedStyle(node).clipPath === "none"),
		// Any visible card must still sit inside the stage column, never a
		// detached square strip.
		visibleCardTops,
		paneRadius: paneStyle?.borderTopLeftRadius ?? "",
		paneOverflowOk: paneOverflowCells.length === 0,
		paneWidth: rectOf(pane)?.width ?? -1,
		headRect: h,
		shelf1RightInset: h && s1 ? Math.round(h.right - s1.right) : -1,
		shelf2RightInset: h && s2 ? Math.round(h.right - s2.right) : -1,
		shelf1LeftInset: h && s1 ? Math.round(s1.left - h.left) : -1,
		shelf2LeftInset: h && s2 ? Math.round(s2.left - h.left) : -1,
		shelf1WidthDelta: h && s1 ? Math.round(s1.width - h.width) : 999,
		shelf2WidthDelta: h && s2 ? Math.round(s2.width - h.width) : 999,
		shelf1BottomDelta: h && s1 ? Math.round(s1.bottom - h.bottom) : -1,
		shelf2BottomDelta: h && s2 ? Math.round(s2.bottom - h.bottom) : -1,
		shelfStartsAtHeadBottom: Boolean(h && s1 && s1.top >= h.bottom - 2),
		shelfRounded: Boolean(
			shelf1Style &&
			shelf2Style &&
			parseFloat(shelf1Style.borderBottomLeftRadius) > 0 &&
			parseFloat(shelf2Style.borderBottomLeftRadius) > 0,
		),
		shelfClipNone: shelf1Style?.clipPath === "none" && shelf2Style?.clipPath === "none",
		shelfGlass: isGlassTray(glass1) && isGlassTray(glass2),
		shelfGlassTrays: [glass1, glass2],
		// No square paint outside the rounded tray: the shared warp is clipped
		// by overflow:hidden + inherited radius, and the tray itself is hidden
		// overflow (not a clip-path box).
		shelfGlassContained:
			glass1?.trayOverflow === "hidden" &&
			glass2?.trayOverflow === "hidden" &&
			glass1?.warpOverflow === "hidden" &&
			glass2?.warpOverflow === "hidden" &&
			glass1?.warpRadius === glass1?.trayRadius &&
			glass2?.warpRadius === glass2?.trayRadius,
		longDetailsLines: (() => {
			const details = head?.querySelector<HTMLElement>(".gui-notification-details-line");
			if (!details) return 0;
			return Math.round(details.getBoundingClientRect().height / 16);
		})(),
		detailsClipped: (() => {
			const details = head?.querySelector<HTMLElement>(".gui-notification-details-line");
			return details ? details.scrollWidth > details.clientWidth + 1 : false;
		})(),
	};
}

export default {
	"w456-toast-single-busy": {
		capture: "[data-w456-toast-stage]",
		async render(root: HTMLElement) {
			clearToasts();
			ensureLiquidGlass();
			pushLongHead();
			await mount(stage(<ActionToastStack />), root);
			await sleep(600);
		},
		measure(body: ParentNode) {
			const m = measureDeck(body);
			const card = body.querySelector<HTMLElement>(".gui-action-toast");
			return {
				...m,
				cardCount: m.cardCount,
				shelfCount: m.shelfCount,
				paneOverflowOk: m.paneOverflowOk,
				paneRadius: m.paneRadius,
				cardBottomFits: card ? card.getBoundingClientRect().bottom <= window.innerHeight : false,
			};
		},
		expect: {
			deck: null,
			cardCount: 1,
			visibleCardCount: 1,
			shelfCount: 0,
			paneOverflowOk: true,
			paneRadius: "16px",
			detailsClipped: false,
		},
	},
	"w456-toast-deck-busy": {
		capture: "[data-w456-toast-stage]",
		async render(root: HTMLElement) {
			clearToasts();
			ensureLiquidGlass();
			pushDeck();
			await mount(stage(<ActionToastStack />), root);
			await sleep(600);
		},
		measure: measureDeck,
		expect: {
			deck: "true",
			cardCount: 3,
			visibleCardCount: 1,
			shelfCount: 2,
			followerCount: 2,
			followersHidden: 2,
			followersUnclipped: true,
			paneOverflowOk: true,
			shelf1RightInset: 16,
			shelf2RightInset: 22,
			shelf1LeftInset: 16,
			shelf2LeftInset: 22,
			shelf1WidthDelta: -32,
			shelf2WidthDelta: -44,
			shelf1BottomDelta: 6,
			shelf2BottomDelta: 12,
			shelfStartsAtHeadBottom: true,
			shelfRounded: true,
			shelfClipNone: true,
			shelfGlass: true,
			shelfGlassContained: true,
			detailsClipped: false,
		},
	},
	"w456-toast-deck-expanded-busy": {
		capture: "[data-w456-toast-stage]",
		async render(root: HTMLElement) {
			clearToasts();
			ensureLiquidGlass();
			pushDeck();
			await mount(stage(<ActionToastStack />), root);
			await sleep(400);
			const stack = root.querySelector<HTMLElement>(".gui-action-toasts");
			stack?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			await sleep(420);
		},
		measure: measureDeck,
		expect: {
			deck: null,
			cardCount: 3,
			visibleCardCount: 3,
			shelfCount: 0,
			followersHidden: 0,
			followersUnclipped: true,
			paneOverflowOk: true,
		},
	},
	"w456-feed-stack-busy": {
		capture: "[data-w456-toast-stage]",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			await mount(stage(feedFixture()), root);
			await sleep(600);
		},
		measure(body: ParentNode) {
			const card = body.querySelector<HTMLElement>(".gui-notification-card");
			const shells = [...body.querySelectorAll<HTMLElement>(".gui-notification-stack-shell")];
			const c = rectOf(card);
			const b1 = rectOf(shells[0]);
			const b2 = rectOf(shells[1]);
			const cs = (el: HTMLElement | undefined) => (el ? getComputedStyle(el) : null);
			const pane = body.querySelector<HTMLElement>(".gui-notification-row-open");
			const glass = shells.map(shell => trayGlass(shell));
			return {
				shellCount: shells.length,
				shellClipNone: shells.every(shell => getComputedStyle(shell).clipPath === "none"),
				shellRounded: shells.every(shell => parseFloat(getComputedStyle(shell).borderBottomLeftRadius) > 0),
				shellGlass: glass.every(isGlassTray),
				shellGlassContained: glass.every(
					info =>
						info?.trayOverflow === "hidden" &&
						info.warpOverflow === "hidden" &&
						info.warpRadius === info.trayRadius,
				),
				shell1Inset: c && b1 ? Math.round(b1.left - c.left) : -1,
				shell2Inset: c && b2 ? Math.round(b2.left - c.left) : -1,
				shell1Peek: c && b1 ? Math.round(b1.bottom - c.bottom) : -1,
				shell2Peek: c && b2 ? Math.round(b2.bottom - c.bottom) : -1,
				shell1TopAtHeadBottom: c && b1 ? b1.top >= c.bottom - 2 : false,
				paneOverflow: cs(pane ?? undefined)?.overflow ?? "",
				paneRadius: cs(pane ?? undefined)?.borderTopLeftRadius ?? "",
			};
		},
		expect: {
			shellCount: 2,
			shellClipNone: true,
			shellRounded: true,
			shellGlass: true,
			shellGlassContained: true,
			shell1Inset: 16,
			shell2Inset: 22,
			shell1Peek: 6,
			shell2Peek: 12,
			shell1TopAtHeadBottom: true,
			paneOverflow: "hidden",
			paneRadius: "16px",
		},
	},
} satisfies Record<string, GuiScenario>;
