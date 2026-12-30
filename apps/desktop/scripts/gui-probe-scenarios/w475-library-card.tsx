import { ToolCard } from "@musepi/client-core/src/components/transcript/ToolCard";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core/src/i18n/index.js";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const APP = {
	id: "la_0123456789abcdef",
	name: "晨间简报",
	description: "把昨天的进展整理成一页，打开就能看。",
	rev: 0,
	revisions: [],
	createdAt: 1_700_000_000_000,
	updatedAt: 1_700_000_000_000,
};

const saveArgs = { action: "save", dir: "artifacts/morning-brief", name: "晨间简报", description: APP.description };
const saveResult = {
	role: "toolResult",
	toolCallId: "call_save",
	toolName: "library",
	content: [{ type: "text", text: "Saved 晨间简报 (v1)." }],
	details: { action: "save", created: true, app: APP },
	isError: false,
	timestamp: Date.now(),
};

const listArgs = { action: "list", query: "", category: "all" };
const listResult = {
	role: "toolResult",
	toolCallId: "call_list",
	toolName: "library",
	content: [{ type: "text", text: "4 items" }],
	details: {
		action: "list",
		counts: { all: 4, app: 2, artifact: 1, board: 1 },
		items: [
			{
				id: "app:la_0123456789abcdef",
				kind: "app",
				category: "app",
				title: "晨间简报",
				owner: { kind: "bot", name: "小研" },
			},
			{
				id: "app:la_fedcba9876543210",
				kind: "app",
				category: "app",
				title: "发布清单",
				owner: { kind: "bot", name: "排障" },
			},
			{
				id: "artifact:/proj::artifacts/status",
				kind: "artifact",
				category: "artifact",
				title: "项目周报",
				owner: { kind: "workspace", name: "proj" },
			},
			{ id: "board:main", kind: "board", category: "board", title: "指挥官看板", owner: { kind: "global" } },
		],
	},
	isError: false,
	timestamp: Date.now(),
};

function Stage({ children }: { children: React.ReactNode }) {
	return (
		<div
			className="w475-stage gui-transcript"
			style={{
				width: 780,
				minHeight: 360,
				padding: "22px 24px 28px",
				background: "var(--color-bg)",
				color: "var(--color-text)",
				display: "flex",
				flexDirection: "column",
				gap: 14,
			}}
		>
			<div className="tr-root" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
				{children}
			</div>
		</div>
	);
}

export default {
	"library-save-open": {
		capture: ".w475-stage",
		async render(root) {
			setLocale(getLocaleSnapshot());
			await mount(
				<Stage>
					<div style={{ fontSize: 13, color: "var(--color-text-muted)" }}>小研 · 刚刚</div>
					<ToolCard toolCallId="call_save" name="library" args={saveArgs} result={saveResult as never} />
				</Stage>,
				root,
			);
			await sleep(320);
		},
		async measure(body) {
			const card = body.querySelector<HTMLElement>(".tv-card--library");
			const btn = body.querySelector<HTMLElement>(".tv-library-open");
			return {
				card: card ? card.getBoundingClientRect().toJSON() : null,
				libraryCard: card !== null,
				foldHead: body.querySelector(".tv-head, .tv-chev") !== null,
				preview: body.querySelector("[data-library-preview]")?.getAttribute("data-library-preview") ?? null,
				cover: body.querySelector(".tv-library-cover") !== null,
				openButton: btn
					? { text: btn.textContent?.replace(/\s+/g, " ").trim(), rect: btn.getBoundingClientRect().toJSON() }
					: null,
			};
		},
	},
	"library-save-resting": {
		capture: ".w475-stage",
		async render(root) {
			setLocale(getLocaleSnapshot());
			await mount(
				<Stage>
					<div style={{ fontSize: 13, color: "var(--color-text-muted)" }}>小研 · 刚刚</div>
					<ToolCard toolCallId="call_save" name="library" args={saveArgs} result={saveResult as never} />
				</Stage>,
				root,
			);
			await sleep(260);
		},
		async measure(body) {
			return {
				libraryCard: body.querySelector(".tv-card--library") !== null,
				foldHead: body.querySelector(".tv-head, .tv-chev") !== null,
				height: Math.round(body.querySelector(".w475-stage")?.getBoundingClientRect().height ?? 0),
			};
		},
	},
	"library-list-open": {
		capture: ".w475-stage",
		async render(root) {
			setLocale(getLocaleSnapshot());
			await mount(
				<Stage>
					<div style={{ fontSize: 13, color: "var(--color-text-muted)" }}>排障 · 刚刚</div>
					<ToolCard toolCallId="call_list" name="library" args={listArgs} result={listResult as never} />
				</Stage>,
				root,
			);
			await sleep(260);
		},
		async measure(body) {
			return {
				libraryCard: body.querySelector(".tv-card--library") !== null,
				foldHead: body.querySelector(".tv-head, .tv-chev") !== null,
				rows: body.querySelectorAll(".tv-library-item").length,
				total: body.querySelector(".tv-library-total")?.textContent ?? null,
			};
		},
	},
} satisfies Record<string, GuiScenario>;
