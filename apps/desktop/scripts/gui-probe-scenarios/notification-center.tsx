import type { ReactNode } from "react";
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import NotificationCenter from "../../src/plugins/notification-center/bell";
import NotificationInbox from "../../src/plugins/notification-center/page";
import {
	clearNotificationHistory,
	recordNotificationHistory,
} from "@musepi/client-core/src/lib/notification-history";
import { ensureLiquidGlass } from "@musepi/client-core/src/lib/liquid-glass";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

function seed(count: number): void {
	clearNotificationHistory();
	for (let id = 0; id < count; id++) {
		recordNotificationHistory({
			id,
			kind: id % 4 === 0 ? "success" : id % 4 === 1 ? "warning" : id % 4 === 2 ? "error" : "info",
			title: id === count - 1 ? "Session update" : `Notification ${id + 1}`,
			message: `Notification message ${id + 1}`,
			details: id === count - 1 ? "TypeError: cannot read properties of undefined" : undefined,
			source: id >= count - 4 ? "session:notice:daemon" : undefined,
			createdAt: Date.now() - id * 60_000,
		});
	}
}

/** The reported shape: a collapsed stack whose HEAD carries a session jump
 *  (the 「前往会话」row action under its card), plus one plain card with the
 *  same action below it as the no-shell control. The store lists newest
 *  recorded first, so the last-recorded stacked entry (id 5, the stack head)
 *  is the one that wears the shells AND the action row. */
function seedStackWithSession(): void {
	clearNotificationHistory();
	for (let id = 0; id < 6; id++) {
		recordNotificationHistory({
			id,
			kind: id % 4 === 0 ? "success" : id % 4 === 1 ? "warning" : id % 4 === 2 ? "error" : "info",
			title: id === 5 ? "Session update" : `Notification ${id + 1}`,
			message: `Notification message ${id + 1}`,
			details: id === 5 ? "TypeError: cannot read properties of undefined" : undefined,
			source: id >= 2 ? "session:notice:daemon" : undefined,
			...(id === 5 || id === 1 ? { sessionId: "sess-1" } : {}),
			createdAt: Date.now() - id * 60_000,
		});
	}
}

/** Where the collapsed deck's shells sit against the head card, its face and
 *  the action row under it — geometry plus hit-testing, because "the edges
 *  paint on the first card / on the action row" is a paint-order claim and
 *  elementFromPoint is the only honest witness. */
function stackMeasure(body: ParentNode): Record<string, unknown> {
	const item = body.querySelector<HTMLElement>('.gui-notification-item[data-stack="true"]');
	const card = item?.querySelector<HTMLElement>(".gui-notification-card");
	const face = item?.querySelector<HTMLElement>(".gui-notification-row-open");
	const shells = Array.from(item?.querySelectorAll<HTMLElement>(".gui-notification-stack-shell") ?? []);
	const actions = item?.querySelector<HTMLElement>(".gui-notification-row-actions");
	const pill = actions?.querySelector<HTMLElement>(".gui-notification-row-action");
	const cardBox = card?.getBoundingClientRect();
	const faceBox = face?.getBoundingClientRect();
	const shellBoxes = shells.map(shell => shell.getBoundingClientRect());
	const actionsBox = actions?.getBoundingClientRect();
	const pillBox = pill?.getBoundingClientRect();
	const hitAt = (x: number, y: number): string | null => {
		const hit = document.elementFromPoint(x, y);
		return hit instanceof Element ? `${hit.tagName.toLowerCase()}.${hit.className}` : null;
	};
	const centerX = cardBox ? Math.round(cardBox.left + cardBox.width / 2) : 0;
	const shellGlass = (() => {
		if (shells.length !== 2) return false;
		return shells.every(shell => {
			const style = getComputedStyle(shell);
			const after = getComputedStyle(shell, "::after");
			const warp = shell.querySelector<HTMLElement>(":scope > .gui-liquid-glass-warp");
			const frost = warp?.querySelector<HTMLElement>(":scope > .gui-liquid-glass-frost");
			const ws = warp ? getComputedStyle(warp) : null;
			const fs = frost ? getComputedStyle(frost) : null;
			return (
				shell.classList.contains("gui-liquid-glass") &&
				Boolean(warp) &&
				Boolean(frost) &&
				(fs?.backdropFilter ?? "").includes("blur(") &&
				ws?.overflow === "hidden" &&
				style.overflow === "hidden" &&
				parseFloat(style.borderBottomLeftRadius) > 0 &&
				parseFloat(ws.borderBottomLeftRadius) === parseFloat(style.borderBottomLeftRadius) &&
				style.clipPath === "none" &&
				after.boxShadow !== "none" &&
				after.boxShadow.includes("inset")
			);
		});
	})();
	return {
		elements: {
			deck: {
				// The deepest shelf peeks a fixed 12px below the head at ANY
				// column width, never reaches the action row under a stack, and
				// is a rounded tray — not a clipped real card whose square clip
				// box / frost glow showed behind the head's corner arcs (W456).
				peekBelow: shellBoxes[1] && cardBox ? Math.round(shellBoxes[1].bottom - cardBox.bottom) : null,
				shellOverActions:
					shellBoxes[1] && actionsBox ? Math.round(shellBoxes[1].bottom - actionsBox.top) : null,
				shelfRounded:
					shells[1] && shells[1].checkVisibility({ visibilityProperty: true })
						? getComputedStyle(shells[1]).clipPath === "none" &&
							parseFloat(getComputedStyle(shells[1]).borderBottomLeftRadius) > 0
						: null,
				stepsInward:
					shellBoxes.length === 2 ? Math.round(shellBoxes[0].width - shellBoxes[1].width) : null,
				glassTray: shellGlass,
			},
		},
		hasStack: !!item,
		hasActions: !!actions,
		hasWarp: !!face?.querySelector(".gui-liquid-glass-warp"),
		peekBelow: shellBoxes[1] && cardBox ? Math.round(shellBoxes[1].bottom - cardBox.bottom) : null,
		shellTopInset: shellBoxes[0] && cardBox ? Math.round(shellBoxes[0].top - cardBox.top) : null,
		actionsGap: actionsBox && cardBox ? Math.round(actionsBox.top - cardBox.bottom) : null,
		shellOverActions:
			shellBoxes[1] && actionsBox ? Math.round(shellBoxes[1].bottom - actionsBox.top) : null,
		shellLeftInset: shellBoxes[0] && cardBox ? Math.round(shellBoxes[0].left - cardBox.left) : null,
		// Inside the head card near its bottom edge: the face must win over
		// both shells (they span this area geometrically).
		hitInsideCardBottom: cardBox ? hitAt(centerX, cardBox.bottom - 3) : null,
		// In the peek zone just under the card: a shell, the action pill, or
		// bare list — whichever paints there owns the overlap.
		hitBelowCard: cardBox ? hitAt(centerX, cardBox.bottom + 3) : null,
		// Two px under the pill's top edge: if a shell paints over the pill,
		// the shell answers here instead of the button.
		hitPillTop:
			pillBox ? hitAt(Math.round(pillBox.left + pillBox.width / 2), pillBox.top + 2) : null,
		hitPillCenter:
			pillBox ? hitAt(Math.round(pillBox.left + pillBox.width / 2), pillBox.top + pillBox.height / 2) : null,
		cardZ: card ? getComputedStyle(card).zIndex : null,
		faceZ: face ? getComputedStyle(face).zIndex : null,
		shellZ: shells.map(shell => getComputedStyle(shell).zIndex),
		faceTopVsCardTop: faceBox && cardBox ? Math.round(faceBox.top - cardBox.top) : null,
	};
}

const frame = (): ReactNode => (
	<div className="gui-chat-col" style={{ width: 640, height: 120 }}>
		<header className="gui-header flex h-12 flex-shrink-0 items-center gap-2 px-4">
			<div className="gui-header-title">MusePi</div>
			<div className="ml-auto flex shrink-0 items-center gap-1">
				<NotificationCenter />
			</div>
		</header>
	</div>
);

async function renderCount(root: HTMLElement, count: number): Promise<void> {
	seed(count);
	await mount(frame(), root);
}

async function openPanel(): Promise<void> {
	document.querySelector<HTMLButtonElement>(".gui-notification-trigger")?.click();
	await sleep(200);
}

async function openFirstDetail(): Promise<void> {
	document.querySelector<HTMLButtonElement>(".gui-notification-row-open")?.click();
	await sleep(200);
}

async function renderInbox(root: HTMLElement, count: number): Promise<void> {
	seed(count);
	await mount(
		<div className="gui-chat-col" style={{ width: 1180, height: 720 }}>
			<div className="gui-page-card flex min-h-0 flex-1 flex-col">
				<NotificationInbox onBack={() => {}} />
			</div>
		</div>,
		root,
	);
	await sleep(200);
}

function measurements(body: ParentNode): Record<string, unknown> {
	const center = body.querySelector<HTMLElement>(".gui-notification-sheet");
	const centerStyle = center ? getComputedStyle(center) : null;
	const rect = center?.getBoundingClientRect();
	const hit = rect ? document.elementFromPoint(rect.left + 24, rect.top + 24) : null;
	const detail = body.querySelector<HTMLElement>(".gui-notification-detail");
	return {
		elements: {
			trigger: readElement(body.querySelector(".gui-notification-trigger")),
			badge: readElement(body.querySelector(".gui-notification-badge")),
			center: readElement(center),
			panelBody: readElement(body.querySelector("#gui-notification-sheet")),
			heading: readElement(body.querySelector(".gui-notification-head strong")),
			empty: readElement(body.querySelector(".gui-notification-empty")),
			firstRow: readElement(body.querySelector(".gui-notification-row-open")),
			groupLabel: readElement(body.querySelector(".gui-notification-group-label")),
			detail: readElement(detail),
			inbox: readElement(body.querySelector(".gui-notification-page")),
			summary: readElement(body.querySelector(".gui-notification-summary")),
		},
		rowCount: body.querySelectorAll(".gui-notification-row-open").length,
		groupLabels: Array.from(body.querySelectorAll(".gui-notification-group-label")).map(n => n.textContent),
		statValues: Array.from(body.querySelectorAll(".gui-notification-stat-value")).map(n => n.textContent),
		centerState: centerStyle
			? {
					width: centerStyle.width,
					visibility: centerStyle.visibility,
					transform: centerStyle.transform,
					zIndex: centerStyle.zIndex,
					clipPath: centerStyle.clipPath,
					hit: hit instanceof Element ? `${hit.tagName}.${hit.className}` : null,
				}
			: null,
		detailColumns: detail ? getComputedStyle(detail.parentElement as Element).gridTemplateColumns : null,
	};
}

const scenarios = {
	"notifications-zero": {
		capture: ".gui-header",
		async render(root: HTMLElement) {
			await renderCount(root, 0);
		},
		async measure(body: ParentNode) {
			return measurements(body);
		},
	},
	"notifications-three": {
		capture: ".gui-header",
		async render(root: HTMLElement) {
			await renderCount(root, 3);
		},
		async measure(body: ParentNode) {
			return measurements(body);
		},
	},
	"notifications-99-plus": {
		capture: ".gui-header",
		async render(root: HTMLElement) {
			await renderCount(root, 105);
		},
		async measure(body: ParentNode) {
			return measurements(body);
		},
	},
	"notifications-empty-panel": {
		capture: ".gui-notification-sheet",
		async render(root: HTMLElement) {
			await renderCount(root, 0);
			await openPanel();
		},
		async measure(body: ParentNode) {
			return measurements(body);
		},
	},
	"notifications-populated-panel": {
		capture: "body",
		async render(root: HTMLElement) {
			await renderCount(root, 4);
			await openPanel();
		},
		async measure(body: ParentNode) {
			return measurements(body);
		},
	},
	"notifications-detail-panel": {
		// A fixed, full-height sheet cannot be captured by its own element:
		// the screenshot clips at the panel's box. Capture the page instead.
		capture: "body",
		async render(root: HTMLElement) {
			await renderCount(root, 4);
			await openPanel();
			await openFirstDetail();
		},
		async measure(body: ParentNode) {
			return measurements(body);
		},
	},
	"notifications-inbox": {
		capture: ".gui-notification-page",
		async render(root: HTMLElement) {
			await renderInbox(root, 6);
		},
		async measure(body: ParentNode) {
			return measurements(body);
		},
	},
	"notifications-page-detail": {
		capture: ".gui-notification-page",
		async render(root: HTMLElement) {
			await renderInbox(root, 6);
			// The newest note heads a stack, so the SECOND row is a plain note —
			// clicking the head would expand the deck instead of opening detail.
			const rows = document.querySelectorAll<HTMLButtonElement>(".gui-notification-row-open");
			(rows[1] ?? rows[0])?.click();
			await sleep(240);
		},
		async measure(body: ParentNode) {
			return measurements(body);
		},
	},
	"notifications-page-member-detail": {
		// The selected-row highlight must stay inside the card box on STACK
		// MEMBER rows too (the reported bleed: the wash ran edge-to-edge past
		// the column on expanded test-notification stacks). Expand the stack,
		// select a member, and measure both boxes.
		capture: ".gui-notification-page",
		async render(root: HTMLElement) {
			// The real shell arms the liquid-glass enhancement (warp/frost
			// children); the harness does not — the reported highlight bleed
			// only exists under it, so arm it here.
			ensureLiquidGlass();
			await renderInbox(root, 6);
			document.querySelector<HTMLButtonElement>('[data-collapsed-stack="true"]')?.click();
			await sleep(320);
			const rows = document.querySelectorAll<HTMLButtonElement>(".gui-notification-row-open");
			(rows[2] ?? rows[0])?.click();
			await sleep(400);
		},
		async measure(body: ParentNode) {
			return {
				...measurements(body),
				activeRow: readElement(body.querySelector('[data-active="true"]')),
				activeItem: readElement(
					body.querySelector('[data-active="true"]')?.closest(".gui-notification-item") ?? null,
				),
				activeShadow: (() => {
					const el = body.querySelector('[data-active="true"]');
					return el ? getComputedStyle(el).boxShadow : null;
				})(),
				activeWarp: readElement(body.querySelector('[data-active="true"] .gui-liquid-glass-warp')),
				activeFrost: readElement(body.querySelector('[data-active="true"] .gui-liquid-glass-frost')),
			};
		},
	},
	"notifications-anchor": {
		// The deck's right edge sits on the SHEET's card edge (17px from the
		// window's right: columns 8 + groups 4 + gutter 5), not under the
		// bell — a live card and the history row it becomes share one column
		// edge in every shell, while the bell's own inset carries the Windows
		// titleBarOverlay carve. Trailing controls after the bell (the
		// pause/mini-chat cluster) must not move the deck.
		capture: ".gui-header",
		async render(root: HTMLElement) {
			// The real shell arms liquid glass on boot (app.tsx); the live
			// pane's edge bands and frost only exist under it.
			ensureLiquidGlass();
			clearNotificationHistory();
			pushActionToast({ kind: "info", title: "Compacting context", message: "Summarising the earlier turns…" });
			await mount(
				<div className="gui-chat-col" style={{ width: 900, height: 260 }}>
					<header className="gui-header flex h-12 flex-shrink-0 items-center gap-2 px-4">
						<div className="gui-header-title">MusePi</div>
						<div className="ml-auto flex shrink-0 items-center gap-1">
							<NotificationCenter />
							<button type="button" className="gui-tool-btn gui-tool-btn--p2" style={{ width: 28, height: 28 }}>
								P
							</button>
							<button type="button" className="gui-tool-btn gui-tool-btn--p2" style={{ width: 28, height: 28 }}>
								M
							</button>
						</div>
					</header>
					<div className="gui-toast-deck">
						<ActionToastStack />
					</div>
				</div>,
				root,
			);
			await sleep(320);
		},
		async measure(body: ParentNode) {
			const trigger = body.querySelector<HTMLElement>(".gui-notification-trigger")?.getBoundingClientRect();
			const toast = body.querySelector<HTMLElement>(".gui-action-toast")?.getBoundingClientRect();
			return {
				elements: {
					// The deck's right edge against the window's, in px: 17 is
					// the sheet cards' own edge (8 columns + 4 groups + 5 gutter).
					alignment: {
						sheetGap: toast ? Math.round(window.innerWidth - toast.right) : null,
						triggerRight: trigger ? Math.round(trigger.right) : null,
						toastRight: toast ? Math.round(toast.right) : null,
					},
				},
				rows: body.querySelectorAll(".gui-action-toast").length,
			};
		},
		expect: {
			alignment: { sheetGap: { min: 15, max: 19 } },
		},
	},
	"notifications-deck-without-bell": {
		// Settings owns the chat column and keeps the header mounted with
		// `display: none`, so the bell measures 0x0 there. Its published anchor
		// used to become the WHOLE viewport (right: 960px at 960 wide) and the
		// deck parked at `left: -379` — a card raised from Settings showed
		// nothing at all. The deck must stay inside the viewport while the bell
		// is unmeasurable, and come back to the bell's own edge afterwards.
		capture: "body",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			clearNotificationHistory();
			await mount(
				<div className="gui-chat-col" style={{ width: 900, height: 320 }}>
					<header className="gui-header flex h-12 flex-shrink-0 items-center gap-2 px-4" id="probe-header">
						<div className="gui-header-title">MusePi</div>
						<div className="ml-auto flex shrink-0 items-center gap-1">
							<NotificationCenter />
						</div>
					</header>
					<div className="gui-toast-deck">
						<ActionToastStack />
					</div>
				</div>,
				root,
			);
			await sleep(200);
			const alignedRight = document.querySelector<HTMLElement>(".gui-action-toast")?.getBoundingClientRect().right;
			// The settings shell hides the whole chat column while it owns the
			// surface; ResizeObserver then reports a 0x0 box for the bell.
			(root.querySelector("#probe-header") as HTMLElement).style.display = "none";
			await sleep(160);
			pushActionToast({ kind: "info", title: "Test notification", message: "Notifications are working" });
			await sleep(140);
			const hiddenRight = document.querySelector<HTMLElement>(".gui-action-toast")?.getBoundingClientRect().right;
			document.getElementById("root")!.dataset.probeJson = JSON.stringify({ alignedRight, hiddenRight });
		},
		async measure(body: ParentNode) {
			const card = body.querySelector<HTMLElement>(".gui-action-toast");
			const box = card?.getBoundingClientRect();
			const probe = JSON.parse(document.getElementById("root")!.dataset.probeJson ?? "{}");
			return {
				elements: {
					card: card ? { box: { w: Math.round(box!.width), left: Math.round(box!.left), h: Math.round(box!.height) } } : null,
				},
				rows: body.querySelectorAll(".gui-action-toast").length,
				hiddenRight: typeof probe.hiddenRight === "number" ? Math.round(probe.hiddenRight) : null,
				viewport: window.innerWidth,
			};
		},
		expect: {
			// One card exists and it is on screen: an off-screen deck renders 0
			// rows here only if the card unmounts, so the box is the evidence.
			card: { "box.left": { min: 0 }, "box.h": { min: 40 }, "box.w": { min: 300 } },
			rows: 1,
			// Its right edge stays at the window's right, not past it.
			hiddenRight: { min: 300, max: 960 },
		},
	},
	"notifications-stack-collapsed": {
		capture: "body",
		async render(root: HTMLElement) {
			await renderCount(root, 6);
			await openPanel();
		},
		async measure(body: ParentNode) {
			const m = measurements(body);
			const rows = body.querySelectorAll(".gui-notification-row-open");
			return {
				...m,
				// A collapsed stack shows ONE head plus its count pill.
				rows: rows.length,
				counts: Array.from(body.querySelectorAll(".gui-notification-stack-count")).map(n => n.textContent),
				children: body.querySelectorAll('[data-child="true"]').length,
			};
		},
	},
	"notifications-stack-deck": {
		capture: "body",
		async render(root: HTMLElement) {
			await renderCount(root, 6);
			await openPanel();
		},
		async measure(body: ParentNode) {
			// The collapsed deck, measured: two blank glass shells pinned behind
			// the head card, scaled about its top centre (the live deck's
			// geometry). The deepest shell must peek BELOW the head's bottom
			// edge and step inward from the shallower one.
			const item = body.querySelector<HTMLElement>('.gui-notification-item[data-stack="true"]');
			const card = item?.querySelector<HTMLElement>(".gui-notification-card");
			const shells = Array.from(item?.querySelectorAll<HTMLElement>(".gui-notification-stack-shell") ?? []);
			const cardBox = card?.getBoundingClientRect();
			const shellBoxes = shells.map(shell => shell.getBoundingClientRect());
			// Bounds live on an ELEMENT row: the runner only compares scalars for
			// exact equality, and these are ranges.
			const deck = Object.assign(readElement(card ?? null) ?? {}, {
				// How far the deepest shell's bottom edge sits below the head's.
				peekBelow: shellBoxes[1] && cardBox ? Math.round(shellBoxes[1].bottom - cardBox.bottom) : null,
				// Each shell narrower than the one above it.
				stepsInward:
					shellBoxes.length === 2 ? Math.round(shellBoxes[0].width - shellBoxes[1].width) : null,
			});
			return {
				elements: {
					deck,
					shells: shellBoxes.map(box => ({ width: Math.round(box.width), top: Math.round(box.top) })),
				},
			};
		},
		expect: {
			// Scaled shells behind the head: the deepest peeks a few px below
			// it (12px offset less the 6% scale-back over the card's height)
			// and the pair steps inward by the scale difference.
			deck: { peekBelow: { min: 4, max: 16 }, stepsInward: { min: 8, max: 24 } },
		},
	},
	"notifications-inbox-stack-actions": {
		// The reported defect surface: the inbox page (variant="page" wrapped
		// in the page-list scroller), liquid glass armed as the real shell
		// arms it, a collapsed stack head carrying the go-to-session row.
		capture: ".gui-notification-page",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			seedStackWithSession();
			await mount(
				<div className="gui-chat-col" style={{ width: 1180, height: 720 }}>
					<div className="gui-page-card flex min-h-0 flex-1 flex-col">
						<NotificationInbox onBack={() => {}} />
					</div>
				</div>,
				root,
			);
			await sleep(400);
		},
		async measure(body: ParentNode) {
			return stackMeasure(body);
		},
		expect: {
			deck: {
				peekBelow: { min: 10, max: 14 },
				shellOverActions: { max: 0 },
				shelfRounded: true,
				glassTray: true,
				stepsInward: { min: 10, max: 14 },
			},
		},
	},
	"notifications-sheet-stack-actions": {
		// The control surface: the same entries, same armed glass, in the
		// bell sheet (variant="popover") the report calls correct.
		capture: "body",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			seedStackWithSession();
			await mount(frame(), root);
			await openPanel();
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return stackMeasure(body);
		},
		expect: {
			deck: {
				peekBelow: { min: 10, max: 14 },
				shellOverActions: { max: 0 },
				shelfRounded: true,
				glassTray: true,
				stepsInward: { min: 10, max: 14 },
			},
		},
	},
	"notifications-stack-expanded": {
		capture: "body",
		async render(root: HTMLElement) {
			await renderCount(root, 6);
			await openPanel();
			// The stack's head is the newest of the four sharing a source.
			document.querySelector<HTMLButtonElement>(".gui-notification-row-open")?.click();
			await sleep(220);
		},
		async measure(body: ParentNode) {
			const m = measurements(body);
			const head = body.querySelector<HTMLElement>(".gui-notification-stack-head");
			const card = body.querySelector<HTMLElement>(".gui-notification-card");
			const headBox = head?.getBoundingClientRect();
			const cardBox = card?.getBoundingClientRect();
			const headRead = readElement(head);
			const elements: Record<string, unknown> = Object.assign({}, m.elements ?? {});
			// The header must be a full-width row ABOVE the card, not a column
			// squeezed beside it: the item is a stack of the two. A narrower
			// header means it became a column; a gap above the card means it
			// landed below the last note instead.
			elements.stackHeader = headRead
				? {
						...headRead,
						widthDelta: headBox && cardBox ? Math.round(headBox.width - cardBox.width) : null,
						cardGap: headBox && cardBox ? Math.round(cardBox.top - headBox.bottom) : null,
					}
				: null;
			return {
				...m,
				elements,
				rows: body.querySelectorAll(".gui-notification-row-open").length,
				children: body.querySelectorAll('[data-child="true"]').length,
				stackLabel: body.querySelector(".gui-notification-stack-label")?.textContent ?? null,
				stackActions: Array.from(body.querySelectorAll(".gui-notification-stack-action")).map(n => n.textContent),
			};
		},
		expect: {
			stackHeader: { widthDelta: { min: -4, max: 0 }, cardGap: { min: -1, max: 8 } },
		},
	},
	"notifications-toast-deck": {
		capture: ".gui-toast-deck",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			clearNotificationHistory();
			pushActionToast({ kind: "info", title: "Compacting context", message: "Summarising the earlier turns…" });
			pushActionToast({ kind: "warning", message: "Dictation is off" });
			pushActionToast({ kind: "error", title: "Reload failed", message: "The session could not be reloaded", details: "TypeError: boom" });
			// The bell is mounted beside the deck so the scenario can measure BOTH
			// surfaces in one frame: the point is that a live card and a sheet row
			// are one column, and that can only be checked with both on screen.
			await mount(
				<div className="gui-chat-col" style={{ width: 900, height: 420 }}>
					<header className="gui-header flex h-12 flex-shrink-0 items-center gap-2 px-4">
						<div className="gui-header-title">MusePi</div>
						<div className="ml-auto flex shrink-0 items-center gap-1">
							<NotificationCenter />
						</div>
					</header>
					<div className="gui-toast-deck">
						<ActionToastStack />
					</div>
				</div>,
				root,
			);
			await sleep(260);
		},
		async measure(body: ParentNode) {
			const deck = body.querySelector<HTMLElement>(".gui-action-toasts");
			const cards = Array.from(body.querySelectorAll<HTMLElement>(".gui-action-toast"));
			const boxes = cards.map(card => {
				const box = card.getBoundingClientRect();
				const style = getComputedStyle(card);
				return {
					index: card.dataset.stackIndex ?? null,
					// A collapsed deck is the CARDS shrunk about their top centre, so
					// what has to be true is that each older card is narrower than the
					// head and still its own box — not a 10px stripe.
					width: Math.round(box.width),
					top: Math.round(box.top),
					transform: style.transform === "none" ? null : style.transform,
					faceVisible: getComputedStyle(
						card.querySelector(".gui-notification-face") ?? card,
					).visibility,
				};
			});
			const head = boxes.find(box => box.index === "0");
			// The sheet's own row, rendered in the same frame: the two surfaces are
			// one column, so their cards must measure the same.
			const row = body.querySelector<HTMLElement>(".gui-notification-row-open");
			const rowBox = row?.getBoundingClientRect();
			const headBox = cards.find(card => card.dataset.stackIndex === "0")?.getBoundingClientRect();
			return {
				elements: {
					deck: Object.assign(readElement(deck ?? null) ?? {}, {
						rowWidthDelta: rowBox && headBox ? Math.round(headBox.width - rowBox.width) : null,
					}),
					first: readElement(body.querySelector(".gui-action-toast")),
					badge: readElement(body.querySelector(".gui-notification-badge")),
					// The collapsed deck, measured: each deeper card narrower than the
					// head and pulled under it, with its face out of view.
					boxes,
					peekBelowHead:
						head && boxes.length > 1 ? Math.round(Math.max(...boxes.map(b => b.top)) - head.top) : null,
				},
				rowCount: cards.length,
				deckState: deck ? { deck: deck.getAttribute("data-deck"), rows: deck.children.length } : null,
			};
		},
		expect: {
			// The live card is the bell's card. The row it becomes measures
			// `--gui-notification-list-w - columns padding - scrollbar gutter`, and
			// the card derives its width from the same expression, so both are 379px
			// at the default list width — a card that lands and the row it becomes
			// share one column edge.
			deck: { "box.w": { min: 370, max: 390 } },
		},
	},
	"notifications-deck-motion": {
		capture: "body",
		async render(root: HTMLElement) {
			ensureLiquidGlass();
			clearNotificationHistory();
			pushActionToast({ kind: "info", title: "One", message: "First card" });
			pushActionToast({ kind: "warning", title: "Two", message: "Second card" });
			pushActionToast({ kind: "error", title: "Three", message: "Third card" });
			await mount(
				<div className="gui-chat-col" style={{ width: 900, height: 460 }}>
					<div className="gui-toast-deck">
						<ActionToastStack />
					</div>
				</div>,
				root,
			);
			await sleep(320);
		},
		async measure(body: ParentNode) {
			// Sample the deck's geometry WHILE it expands. A deck expressed by
			// `position: absolute` cannot animate back into flow — those two values
			// do not interpolate — so a snap shows up as "the same box at 0ms and
			// 220ms, with the final layout reached in one frame".
			// Sub-pixel: the oldest card only travels 12px, and the ease-out is
			// most of done by 90ms — integer rounding called it "final" while
			// it was still a pixel out (measured false failures, animated=2).
			const tops = (): number[] =>
				Array.from(body.querySelectorAll<HTMLElement>(".gui-action-toast")).map(card =>
					Math.round(card.getBoundingClientRect().top * 10) / 10,
				);
			const stack = body.querySelector<HTMLElement>(".gui-action-toasts");
			const collapsed = tops();
			stack?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			const at0 = tops();
			await sleep(90);
			const at90 = tops();
			await sleep(180);
			const at270 = tops();
			// The expanded cards carry SHORT copy — the witness for face
			// width: the shared face must fill the pane (its 1fr copy column
			// pushing the trailing stamp to the right edge, as in feed rows),
			// not shrink-wrap the copy and leave dead pane at the right.
			const firstCardEl = body.querySelector<HTMLElement>(".gui-action-toast");
			const faceEl = firstCardEl?.querySelector<HTMLElement>(".gui-notification-face");
			const trailingEl = faceEl?.querySelector<HTMLElement>(".gui-notification-trailing");
			const cardBoxNow = firstCardEl?.getBoundingClientRect();
			const faceBoxNow = faceEl?.getBoundingClientRect();
			const trailingBoxNow = trailingEl?.getBoundingClientRect();
			return {
				elements: {
					deck: Object.assign(readElement(stack ?? null) ?? {}, {
					// Interpolated positions at 90ms that match neither endpoint.
					animated: at90.filter((top, i) => top !== at0[i] && top !== at270[i]).length,
					// Pane padding (12px each side) is all that may lie between
					// the card edge and the face box.
					faceFillDelta:
						cardBoxNow && faceBoxNow ? Math.round(cardBoxNow.width - faceBoxNow.width) : null,
					// The trailing border box ends at the pane's content edge:
					// only the pane's own 12px right padding lies beyond it
					// (the trailing column's 20px close-control reservation is
					// padding INSIDE that box).
					trailingGap:
						cardBoxNow && trailingBoxNow
							? Math.round(cardBoxNow.right - trailingBoxNow.right)
							: null,
				}),
				},
				collapsed,
				at0,
				at90,
				at270,
				// An interpolating deck differs at 90ms from both ends; a snapping one
				// is already final at 0ms, which is what this measured before FLIP.
			};
		},
		expect: {
			// Ranges live on an element row: the runner only compares scalars for
			// exact equality.
			// The two follower cards start tucked at the head's slot (#W456) and
			// must both be mid-flight at 90ms; the head already sits at its final
			// slot, so only the followers need to be interpolating (a snapping
			// follower would be final at 0ms).
			deck: {
				animated: { min: 2, max: 3 },
				faceFillDelta: { min: 20, max: 28 },
				trailingGap: { min: 10, max: 14 },
			},
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
