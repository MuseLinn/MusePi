/**
 * A room's line says who said it, and carries their face.
 *
 * Several identities share one timeline, so an unattributed bubble leaves the
 * reader guessing. The daemon writes `speakerKind`, `botId` and `name` into the
 * entry's `details`; the transcript reads them back and draws a head above the
 * body. This renders the REAL Transcript with a room entry, because the failure
 * is a silent one: the row still appears, still wraps, and only the attribution
 * is missing — invisible to a row-count check.
 */
import type { CustomMessageEntry } from "@musepi/pi-wire";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

function roomEntry(details: unknown, text: string, id: string): CustomMessageEntry {
	return {
		id,
		parentId: null,
		timestamp: new Date(1_700_000_000_000).toISOString(),
		type: "custom_message",
		customType: "room-message",
		content: text,
		details,
		display: true,
	};
}

async function transcript(): Promise<React.ReactNode> {
	const { Transcript } = await import("@musepi/client-core/src/components/transcript/Transcript");
	const entries = [
		roomEntry({ speakerKind: "bot", botId: "hagen", name: "Hagen" }, "我先看配色。", "a"),
		roomEntry({ speakerKind: "bot", botId: "leo", name: "Leo" }, "我改好了。", "b"),
		roomEntry({ speakerKind: "person", name: "林" }, "两位都看一下。", "c"),
	];
	return (
		<div className="gui-transcript" style={{ width: 640, padding: "12px 20px" }}>
			<Transcript
				entries={entries as never}
				stream={null}
				streamDone
				activeTools={new Map()}
				working={false}
				roomAvatar={botId => <AgentAvatar state="listening" size={20} seed={botId} />}
			/>
		</div>
	);
}

const scenarios = {
	"transcript-room-speaker": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await mount(await transcript(), root);
			await new Promise(resolve => setTimeout(resolve, 120));
		},
		async measure(body: ParentNode) {
			const heads = [...body.querySelectorAll<HTMLElement>(".tr-room-head")];
			const faces = [...body.querySelectorAll<HTMLElement>(".tr-room-face")];
			const names = heads.map(head => head.querySelector(".tr-room-speaker")?.textContent ?? "");
			const kinds = heads.map(head => head.dataset.speakerKind ?? "");
			return {
				elements: {
					firstHead: readElement(heads[0] ?? null),
					firstFace: readElement(faces[0] ?? null),
				},
				headCount: heads.length,
				names,
				kinds,
				// Every bot line draws a face; the person's line does not — there is
				// no roster entry to draw for them, and a generic silhouette would
				// read as a third bot.
				faceCount: faces.length,
				canvasPainted: faces[0]?.querySelector("canvas") !== null,
			};
		},
		expect: {
			// Three lines, three speakers named in order.
			headCount: 3,
			names: ["Hagen", "Leo", "林"],
			// The person's line is marked, so it keeps the accent its row carries.
			kinds: ["bot", "bot", "person"],
			// The two bot lines carry a face; the person's carries none.
			faceCount: 2,
			canvasPainted: true,
			firstHead: { "box.h": { min: 14 } },
			firstFace: { "box.w": { min: 14, max: 24 } },
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
