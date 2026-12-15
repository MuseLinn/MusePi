/**
 * Bot-chat message reactions (W372):
 * 1. `bot-reactions-server` — server reactions render aggregated chips
 *    (emoji + count, mine highlighted) and picker toggles route to the
 *    host handler instead of device-local storage.
 * 2. `bot-reactions-legacy` — without the server projection the legacy
 *    localStorage picks still render and toggle locally.
 */
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import type { SessionEntry } from "@musepi/pi-wire";
import { mount } from "../gui-probe-helpers";

const laneEntries = [
	{
		type: "message",
		id: "bp-u1",
		parentId: null,
		timestamp: "2026-01-15T10:00:00.000Z",
		message: { role: "user", content: [{ type: "text", text: "设计稿结论落地了吗？" }] },
	},
	{
		type: "message",
		id: "bp-a1",
		parentId: "bp-u1",
		timestamp: "2026-01-15T10:01:00.000Z",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "已经按裁决改完，结论见附件。" }],
			provider: "agnes",
			model: "agnes-3.0-flash",
			api: "openai-completions",
			usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
		},
	},
] as unknown as SessionEntry[];

let toggled: string[] = [];

function frame(withServer: boolean) {
	return (
		<div className="gui-transcript" style={{ width: 720, padding: "12px 20px" }}>
			<div className="tr-root" data-message-layout="bubble">
				<Transcript
					entries={laneEntries}
					branchEntries={laneEntries}
					stream={null}
					streamDone={true}
					activeTools={new Map()}
					working={false}
					sessionKey="probe-session"
					botChat
					onQuote={() => {}}
					serverReactions={
						withServer
							? new Map([
									[
										"bp-a1",
										[
											{ emoji: "👍", by: "user" },
											{ emoji: "❤️", by: "hagen", name: "Hagen" },
											{ emoji: "❤️", by: "leo", name: "Leo" },
										],
									],
								])
							: undefined
					}
					onToggleReaction={
						withServer
							? (sessionId, entryId, emoji) => {
									toggled.push(`${sessionId}:${entryId}:${emoji}`);
								}
							: undefined
					}
				/>
			</div>
		</div>
	);
}

function chips(body: ParentNode) {
	return [...body.querySelectorAll<HTMLElement>("[data-bot-reaction-chip]")].map(el => ({
		emoji: el.dataset.botReactionChip,
		text: el.textContent?.trim() ?? "",
		mine: el.classList.contains("tr-bot-react--on"),
	}));
}

export default {
	"bot-reactions-server": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			toggled.length = 0;
			await mount(frame(true), root);
			await new Promise(resolve => setTimeout(resolve, 250));
			// Open the picker on the assistant row and pick 😂.
			root.querySelectorAll<HTMLElement>("[data-bot-reaction-button]")[1]?.click();
			await new Promise(resolve => setTimeout(resolve, 200));
			root.querySelector<HTMLElement>("[data-bot-reaction-emoji='😂']")?.click();
			await new Promise(resolve => setTimeout(resolve, 150));
		},
		async measure(body: ParentNode) {
			return { chips: chips(body), toggled: [...toggled] };
		},
		expect: {
			chips: [
				{ emoji: "👍", text: "👍", mine: true },
				{ emoji: "❤️", text: "❤️2", mine: false },
			],
			toggled: ["probe-session:bp-a1:😂"],
		},
	},
	"bot-reactions-legacy": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			try {
				localStorage.setItem(
					"musepi.botReactions.v2",
					JSON.stringify({ "probe-session:bp-a1": ["🙏"] }),
				);
			} catch {}
			await mount(frame(false), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			return { chips: chips(body) };
		},
		expect: {
			chips: [{ emoji: "🙏", text: "🙏", mine: true }],
		},
	},
};
