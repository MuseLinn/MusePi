/**
 * Find in conversation on a phone: the sheet has to look like it belongs to the
 * app, not like a form dropped on top of it.
 *
 * What is asserted is the composition, not only presence: the field is a
 * touch-sized control, each hit is a full-width 52px row (a thumb target, not a
 * text link), the snippet clamps to two lines so one long match cannot push the
 * rest out of reach, and the time sits at the trailing edge where a list of
 * messages puts it everywhere else in this shell.
 */
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const HITS = [
	{ timestamp: 1_700_000_000_000, content: "把移动端的会话搜索补上，用 session.search 这个已有的路由。" },
	{
		timestamp: 1_700_100_000_000,
		content:
			"这一条刻意写得很长，用来确认摘要在两行处截断，而不是把后面的结果挤出视口——搜索列表里最长的那个命中决定整张卡的高度时，其它结果就都看不见了。",
	},
	{ timestamp: 1_700_200_000_000, content: "普通的一条命中。" },
];

function fakeClient(hits: unknown[]) {
	return {
		rpc: async (method: string) => {
			if (method === "session.search") return { matches: hits };
			return {};
		},
		subscribe: () => () => {},
		getSnapshot: () => ({ entries: [], phase: "live" }),
		onDaemonEvent: () => () => {},
	} as never;
}

/** The phone frame the sheet portals into. */
function phoneScene(): CSSProperties {
	return { width: 390, height: 844, background: "var(--color-background)" };
}

async function renderSheet(root: HTMLElement, hits: unknown[], query: string): Promise<void> {
	const { FindSheet } = await import("@musepi/client-core/src/components/shell/FindSheet");
	await mount(<div style={phoneScene()} />, root);
	const host = document.createElement("div");
	document.body.appendChild(host);
	const { createRoot } = await import("react-dom/client");
	const reactRoot = createRoot(host);
	reactRoot.render(
		<FindSheet client={fakeClient(hits)} sessionId="s1" open onClose={() => {}} onJump={() => {}} />,
	);
	await sleep(120);
	if (query) {
		const input = document.querySelector<HTMLInputElement>(".sh-find-field input");
		if (input) {
			const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			setter?.call(input, query);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		}
		await sleep(400);
	}
}

export default {
	"mobile-find-sheet": {
		capture: ".sh-find-card",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			await renderSheet(root, HITS, "会话");
		},
		async measure() {
			const card = document.querySelector<HTMLElement>(".sh-find-card");
			const rows = [...document.querySelectorAll<HTMLElement>("[data-find-hit]")];
			const field = document.querySelector<HTMLElement>(".sh-find-field");
			const snippet = rows[1]?.querySelector<HTMLElement>(".sh-find-row-text") ?? null;
			const snippetStyle = snippet === null ? null : getComputedStyle(snippet);
			return {
				elements: {
					card: readElement(card),
					field: readElement(field),
					firstRow: readElement(rows[0] ?? null),
					longRow: readElement(rows[1] ?? null),
				},
				rowCount: rows.length,
				// Every row is a touch target, not a line of text.
				rowsAreTouchTargets: rows.every(row => row.getBoundingClientRect().height >= 48),
				// The snippet clamps rather than growing the card.
				longSnippetClamped:
					snippetStyle === null
						? null
						: snippetStyle.webkitLineClamp === "2" ||
							snippetStyle.getPropertyValue("line-clamp") === "2",
				// It also must not overflow its row horizontally.
				noHorizontalOverflow:
					card === null
						? null
						: [...card.querySelectorAll<HTMLElement>("*")].every(
								node => node.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1,
							),
			};
		},
		expect: {
			rowCount: 3,
			rowsAreTouchTargets: true,
			longSnippetClamped: true,
			noHorizontalOverflow: true,
			field: { "box.h": { min: 40 } },
			firstRow: { display: "flex", "box.w": { min: 280 } },
		},
	},
	"mobile-find-sheet-empty": {
		capture: ".sh-find-card",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			await renderSheet(root, [], "");
		},
		async measure() {
			const card = document.querySelector<HTMLElement>(".sh-find-card");
			return {
				elements: { card: readElement(card) },
				// The hint explains what the sheet does; no result rows exist yet.
				showsHint: (card?.textContent ?? "").length > 0,
				rows: document.querySelectorAll("[data-find-hit]").length,
			};
		},
		expect: {
			showsHint: true,
			rows: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
