/**
 * Lane终态 frames (#W382): the same journal under workbench / bot / group
 * derivations — settled frames must match the committed lane (turn-nav rail
 * and tool activity are the visible lane signatures).
 */
import type { SessionEntry } from "@musepi/pi-wire";
import type { CSSProperties } from "react";
import { Transcript } from "../../../../packages/client-core/src/components/transcript/Transcript";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

const ENTRIES = [
	{
		type: "message",
		id: "user-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", timestamp: 1, content: "check the tree" },
	},
	{
		type: "message",
		id: "assistant-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:01.000Z",
		message: {
			role: "assistant",
			timestamp: 2,
			content: [
				{ type: "text", text: "Running it." },
				{ type: "toolCall", id: "call-1", name: "probe_tool", arguments: { path: "." } },
			],
			stopReason: "toolUse",
		},
	},
	{
		type: "message",
		id: "result-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:02.000Z",
		message: {
			role: "toolResult",
			toolCallId: "call-1",
			toolName: "probe_tool",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: 3,
		},
	},
] as unknown as SessionEntry[];

export default {
	"session-switch-lanes": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(
				<div style={{ width: 900, background: "var(--color-background)", padding: 16 } as CSSProperties}>
					<div data-lane-frame="workbench">
						<Transcript
							entries={ENTRIES}
							stream={null}
							streamDone
							activeTools={new Map()}
							working={false}
							lane="workbench"
							sessionKey="wb-1"
						/>
					</div>
					<div data-lane-frame="bot">
						<Transcript
							entries={ENTRIES}
							stream={null}
							streamDone
							activeTools={new Map()}
							working={false}
							lane="bot"
							botChat
							sessionKey="bot-1"
						/>
					</div>
					<div data-lane-frame="group">
						<Transcript
							entries={ENTRIES}
							stream={null}
							streamDone
							activeTools={new Map()}
							working={false}
							lane="bot"
							botChat
							directRoom
							sessionKey="grp-1"
						/>
					</div>
				</div>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 400));
		},
		async measure(body: ParentNode) {
			const frame = (lane: string): HTMLElement | null =>
				body.querySelector<HTMLElement>(`[data-lane-frame="${lane}"]`);
			const wb = frame("workbench");
			const bot = frame("bot");
			const grp = frame("group");
			return {
				elements: {
					workbench: readElement(wb),
					bot: readElement(bot),
					group: readElement(grp),
				},
				workbenchHasToolCard: wb?.textContent?.includes("Probe tool") ?? false,
				botHidesToolCard: !(bot?.textContent?.includes("Probe tool") ?? false),
				groupHidesToolCard: !(grp?.textContent?.includes("Probe tool") ?? false),
			};
		},
		expect: {
			workbenchHasToolCard: true,
			botHidesToolCard: true,
			groupHidesToolCard: true,
		},
	},
} satisfies Record<string, GuiScenario>;
