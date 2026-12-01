import type { ReactNode } from "react";
import { ActionToastStack } from "../../src/components/ActionToast";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import NotificationCenter from "../../src/plugins/notification-center/bell";
import NotificationInbox from "../../src/plugins/notification-center/page";
import {
	clearNotificationHistory,
	recordNotificationHistory,
} from "@musepi/client-core/src/lib/notification-history";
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
	"notifications-anchor": {
		// The deck must sit under the BELL, not under the window's right edge.
		// A trailing control stands in for the header's pause/mini-chat/open-in
		// cluster so a viewport-aligned deck would visibly miss the trigger.
		capture: ".gui-header",
		async render(root: HTMLElement) {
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
					// The deck's right edge against the bell's, in px. 0 means the
					// card lands in the bell's own column.
					alignment: {
						delta: trigger && toast ? Math.round(toast.right - trigger.right) : null,
						triggerRight: trigger ? Math.round(trigger.right) : null,
						toastRight: toast ? Math.round(toast.right) : null,
					},
				},
				rows: body.querySelectorAll(".gui-action-toast").length,
			};
		},
		expect: {
			alignment: { delta: 0 },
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
			clearNotificationHistory();
			pushActionToast({ kind: "info", title: "Compacting context", message: "Summarising the earlier turns…" });
			pushActionToast({ kind: "warning", message: "Dictation is off" });
			pushActionToast({ kind: "error", title: "Reload failed", message: "The session could not be reloaded", details: "TypeError: boom" });
			await mount(
				<div className="gui-chat-col" style={{ width: 640, height: 200 }}>
					<div className="gui-toast-deck">
						<ActionToastStack />
					</div>
				</div>,
				root,
			);
			await sleep(320);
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
			return {
				elements: {
					deck: readElement(deck),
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
			// The head card keeps its full width, so the deck's recess is the older
			// cards shrinking rather than the head being clipped.
			first: { "box.w": { min: 300, max: 340 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
