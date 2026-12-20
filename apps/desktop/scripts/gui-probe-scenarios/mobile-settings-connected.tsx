/**
 * The phone's settings tab WHILE a computer is connected.
 *
 * The disconnected case is covered by `mobile-settings`; this one is the other
 * half. It is the only place a phone can disconnect, switch computers or reach
 * voice settings, so a section that silently disappears when a session is live
 * leaves the user with no way back out.
 */
import { MobileSettings } from "@musepi/client-core/src/components/shell/MobileSettings";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

/** VoicePanel builds a TtsController, which subscribes to the session and
 *  baselines its transcript — so the stand-in needs `subscribe` and a
 *  snapshot with `entries`, not just `rpc`. */
const snapshot = {
	entries: [],
	phase: "live",
	stream: null,
	streamDone: false,
	working: false,
	agents: [],
	header: null,
	readOnly: false,
	plaintext: false,
};
const fakeClient = {
	rpc: async () => ({}),
	subscribe: () => () => {},
	onDaemonEvent: () => () => {},
	getSnapshot: () => snapshot,
} as never;

export default {
	"mobile-settings-connected": {
		async render(root: HTMLElement) {
			await mount(
				<MobileSettings
					client={fakeClient}
					currentLink="wss://192.168.1.20:7655/r/room.key"
					phase="live"
					onSwitchTo={() => {}}
					onLeave={() => {}}
				/>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 350));
		},
		async measure(body: ParentNode) {
			const screen = body.querySelector<HTMLElement>(".sh-mobile-settings");
			const sections = [...body.querySelectorAll<HTMLElement>(".sh-mobile-settings-section")];
			const headings = sections.map(
				section =>
					section.querySelector("h3")?.textContent?.trim() ??
					// A section may be named without a visible heading when the
					// component inside paints its own title (the voice block does).
					section.getAttribute("aria-label")?.trim() ??
					"",
			);
			const rows = [...body.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")];
			const shortest = rows.reduce<number>((min, row) => {
				const height = row.getBoundingClientRect().height;
				return height > 0 && height < min ? height : min;
			}, Number.POSITIVE_INFINITY);
			return {
				elements: { screen: readElement(screen), firstSection: readElement(sections[0] ?? null) },
				noHorizontalOverflow: (screen?.getBoundingClientRect().width ?? 0) <= window.innerWidth,
				sections: sections.length,
				untitledSections: headings.filter(title => title.length === 0).length,
				// The two things that exist ONLY while connected: a way out, and
				// the voice destination row (VoicePanel itself lives on a sub-page
				// per settings-hub-contract).
				hasDisconnect: body.querySelector(".sh-mobile-disconnect") !== null,
				hasVoice: [...body.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")].some(
					row => row.querySelector(".sh-setting-tile[data-tile='voice']") !== null,
				),
				// "Connected" is stated on the saved-computers section, so the row
				// for the computer in use is not just another entry.
				statesConnected: body.textContent?.includes("已连接") ?? false,
				shortestRow: Math.round(Number.isFinite(shortest) ? shortest : 0),
				shortestRowOk: (Number.isFinite(shortest) ? shortest : 0) >= 44,
			};
		},
		expect: {
			noHorizontalOverflow: true,
			untitledSections: 0,
			hasDisconnect: true,
			hasVoice: true,
			statesConnected: true,
			shortestRowOk: true,
		},
	},
} satisfies Record<string, GuiScenario>;
