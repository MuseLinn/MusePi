/**
 * Bot-lane message layout (#W230 item 1): a REAL Transcript in botChat mode
 * must actually draw the bubble surface when the layout resolves to bubble.
 * The hand-written fixture in transcript-message-layout.tsx uses classes no
 * real row emits; this scenario mounts the real rows (user + assistant,
 * two turns) so the cascade is measured on production markup. It also
 * inventories where per-row timestamps land (item 3).
 */
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import type { SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const entries = [
	{
		type: "message",
		id: "u1",
		parentId: null,
		timestamp: "2026-01-15T03:41:00.000Z",
		message: { role: "user", content: "你能做什么？" },
	},
	{
		type: "message",
		id: "a1",
		parentId: "u1",
		timestamp: "2026-01-15T03:41:30.000Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "在的！我是 Bot 2，你的 Main Bot——管 bot 队伍的事都可以找我。" }],
			provider: "agnes",
			model: "agnes-3.0-flash",
			api: "openai-completions",
			usage: {
				input: 10,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
		},
	},
	{
		type: "message",
		id: "u2",
		parentId: "a1",
		timestamp: "2026-01-15T03:59:00.000Z",
		message: { role: "user", content: "继续说说派活与协作。" },
	},
	{
		type: "message",
		id: "a2",
		parentId: "u2",
		timestamp: "2026-01-15T03:59:30.000Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "已经按裁决改完，结论见附件。派活与协作的细节在下一条展开说明。" }],
			provider: "agnes",
			model: "agnes-3.0-flash",
			api: "openai-completions",
			usage: {
				input: 10,
				output: 5,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 15,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
		},
	},
] as unknown as SessionEntry[];

function frame(layout: "bubble" | "flat") {
	return (
		<div className="gui-transcript" style={{ width: 720, padding: "12px 20px" }}>
			<div className="tr-root">
				<Transcript
					entries={entries}
					branchEntries={entries}
					stream={null}
					streamDone={true}
					activeTools={new Map()}
					working={false}
					sessionKey="botlane-layout-probe"
					botChat
					messageLayout={layout}
					messageWidth={layout === "bubble" ? 78 : 88}
					onQuote={() => {}}
				/>
			</div>
		</div>
	);
}

function timeInventory(body: ParentNode): string[] {
	const out: string[] = [];
	for (const el of body.querySelectorAll<HTMLElement>(".tr-row *")) {
		const text = el.textContent?.trim() ?? "";
		if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(text) && el.children.length === 0) {
			out.push(`${el.className}::${text}`);
		}
	}
	return out;
}

function layoutMeasure(body: ParentNode) {
	const md = body.querySelector<HTMLElement>(".tr-row--assistant .tr-body > .tr-md");
	const body2 = body.querySelector<HTMLElement>(".tr-row--assistant .tr-body");
	const row = body.querySelector<HTMLElement>(".tr-row--assistant");
	const cs = md ? getComputedStyle(md) : null;
	return {
		layout: body.querySelector<HTMLElement>(".tr-root[data-message-layout]")?.dataset.messageLayout ?? null,
		mdClass: md?.className ?? null,
		mdBg: cs?.backgroundColor ?? null,
		mdHasSurface: cs ? cs.backgroundColor !== "rgba(0, 0, 0, 0)" : false,
		mdPaddingLeft: cs?.paddingLeft ?? null,
		mdRadius: cs?.borderTopLeftRadius ?? null,
		bodyWidthRatio:
			body2 && row
				? Math.round((body2.getBoundingClientRect().width / row.getBoundingClientRect().width) * 100)
				: -1,
		times: timeInventory(body),
		// W479: every bot-chat row keeps its clock visible in both bubble and
		// flat layouts (user right-aligned, agent left-aligned).
		visibleTimes: [...body.querySelectorAll(".tr-row .tr-bot-time")].filter(
			el => getComputedStyle(el).display !== "none",
		).length,
	};
}

export default {
	"botlane-bubble": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(frame("bubble"), root);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			return layoutMeasure(body);
		},
		expect: {
			layout: "bubble",
			mdHasSurface: true,
			visibleTimes: 4,
		},
	},
	"botlane-flat": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(frame("flat"), root);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			return layoutMeasure(body);
		},
		expect: {
			layout: "flat",
			mdHasSurface: false,
			visibleTimes: 4,
		},
	},
} satisfies Record<string, GuiScenario>;
