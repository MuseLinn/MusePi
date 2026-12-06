/**
 * A silent note from another bot renders as its own row, and says it was silent.
 *
 * The mode exists so a message can reach a bot WITHOUT waking it. If the row looks
 * like any other message, the reader cannot tell whether the bot was woken — which
 * is the only distinction the mode draws. So this measures the three facts the row
 * must carry: who sent it, that it is a silent note, and the body.
 *
 * The fixture is a LIVE custom message (`role: "custom"` + `customType` +
 * `timestamp` as a NUMBER), because that is the shape the daemon appends and the
 * one `readLiveCustomMessage` narrows. A persisted `custom_message` entry takes a
 * different path with an ISO string, and using the wrong one renders nothing.
 */
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

const NOTE = "交接完成：三条结论我已经按裁决改完了。";

function frame() {
	const entries = [
		{
			// `EntryRow` switches on `entry.type`; without it nothing matches and
			// the row renders as an empty box (which is what the blank probe showed).
			type: "message",
			id: "note-1",
			message: {
				role: "custom",
				customType: "bot-note",
				content: NOTE,
				display: true,
				timestamp: 1_700_000_000_000,
				details: { fromBotId: "tinglan", name: "听澜", context: "移动端三条结论" },
			},
		},
	] as never;
	return (
		<div className="gui-transcript" style={{ width: 720, padding: "12px 20px" }}>
			<div className="tr-root" data-message-layout="bubble">
				<Transcript
					entries={entries}
					branchEntries={entries}
					stream={null}
					streamDone={true}
					activeTools={new Map()}
					working={false}
					sessionKey="note-probe"
				/>
			</div>
		</div>
	);
}

export default {
	"bot-note-row": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(frame(), root);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const row = body.querySelector<HTMLElement>("[data-bot-note]");
			const who = row?.querySelector<HTMLElement>(".tr-bot-note-who");
			const tag = row?.querySelector<HTMLElement>(".tr-bot-note-tag");
			const contextLabel = row?.querySelector<HTMLElement>(".tr-bot-note-context");
			const noteBody = row?.querySelector<HTMLElement>(".tr-bot-note-body");
			return {
				rowShown: row !== null,
				sender: who?.textContent ?? "",
				silentTag: tag?.textContent ?? "",
				context: contextLabel?.textContent ?? "",
				bodyText: (noteBody?.textContent ?? "").trim(),
				// An aside must not outrank the conversation: no lift, no rim light.
				boxShadow: row ? getComputedStyle(row).boxShadow : "",
				// The tag is the only thing separating a note from a message; it must
				// not be clipped.
				tagWhole: tag ? tag.scrollWidth <= tag.clientWidth + 1 : false,
			};
		},
		expect: {
			rowShown: true,
			sender: "听澜",
			silentTag: "静默留言",
			context: "移动端三条结论",
			tagWhole: true,
		},
	},
} satisfies Record<string, GuiScenario>;
