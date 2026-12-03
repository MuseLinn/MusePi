/**
 * The phone's settings screen, with nothing connected.
 *
 * This is the tab a person lands on when pairing failed, so it has to stand on
 * its own: saved computers, appearance, language — all local, none of it
 * depending on a live session. What is measured is that shape at a phone's
 * width, not the individual controls.
 */
import { MobileSettings } from "@musepi/client-core/src/components/shell/MobileSettings";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

export default {
	"mobile-settings": {
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			// No client and no phase: the disconnected case, which is the one that
			// must not render a hole where the session controls would be.
			await mount(<MobileSettings />, root);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const screen = body.querySelector<HTMLElement>(".sh-mobile-settings");
			const sections = [...body.querySelectorAll<HTMLElement>(".sh-mobile-settings-section")];
			const headings = sections.map(section => section.querySelector("h3")?.textContent?.trim() ?? "");
			const rows = [...body.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")];
			// The narrowest real row: a stacked row (accent swatches, font size)
			// is allowed to be taller, so the shortest one is what says whether a
			// label and a control still share a line.
			const shortest = rows.reduce<number>((min, row) => {
				const height = row.getBoundingClientRect().height;
				return height > 0 && height < min ? height : min;
			}, Number.POSITIVE_INFINITY);
			return {
				elements: { screen: readElement(screen), firstSection: readElement(sections[0] ?? null) },
				// A phone settings page that can be panned sideways is broken.
				noHorizontalOverflow: (screen?.scrollWidth ?? 0) <= (screen?.clientWidth ?? 0) + 1,
				// Every section must be titled — an untitled block of controls is
				// the thing that reads as unfinished.
				sections: sections.length,
				untitledSections: headings.filter(title => title.length === 0).length,
				hasSavedComputers: headings.some(title => title.includes("电脑") || title.includes("Computer")),
				// "Disconnect" is absent when nothing is connected; offering it
				// would be a dead control.
				hasDisconnectWithoutSession: body.querySelector(".sh-mobile-disconnect") !== null,
				shortestRow: Math.round(Number.isFinite(shortest) ? shortest : 0),
				shortestRowOk: (Number.isFinite(shortest) ? shortest : 0) >= 44,
			};
		},
		expect: {
			noHorizontalOverflow: true,
			untitledSections: 0,
			hasSavedComputers: true,
			hasDisconnectWithoutSession: false,
			shortestRowOk: true,
		},
	},
} satisfies Record<string, GuiScenario>;
