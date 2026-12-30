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
			const headings = sections.map(
				section =>
					section.querySelector("h3")?.textContent?.trim() ||
					section.getAttribute("aria-label")?.trim() ||
					section
						.closest(".ms-settings-category")
						?.querySelector(".ms-settings-category-label")
						?.textContent?.trim() ||
					"",
			);
			const rows = [...body.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")];
			// The narrowest real row: a stacked row (accent swatches, font size)
			// is allowed to be taller, so the shortest one is what says whether a
			// label and a control still share a line.
			const shortest = rows.reduce<number>((min, row) => {
				const height = row.getBoundingClientRect().height;
				return height > 0 && height < min ? height : min;
			}, Number.POSITIVE_INFINITY);
			// A hub row is one that opens a sub-page: it carries a chevron.
			const navRows = [...body.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")].filter(
				row => row.querySelector(".sh-mobile-setting-value > svg") !== null,
			);
			// "语音 / 语音" — a section heading that repeats the only row under it
			// is chrome that says nothing. Counted, not eyeballed: the first cut
			// of this change shipped exactly that, six lines carrying three
			// entries.
			const redundantHeadings = sections.filter(section => {
				const heading = section.querySelector("h3")?.textContent?.trim() ?? "";
				const labels = [...section.querySelectorAll<HTMLElement>(".sh-setting-label")].map(
					label => label.childNodes[0]?.textContent?.trim() ?? "",
				);
				return heading !== "" && labels.length === 1 && labels[0] === heading;
			}).length;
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
				// The hub's budget (docs/mobile-app-redesign.md §3: 6 groups, 29
				// rows) and the rule that a group heading must not restate its
				// only row.
				rowCount: rows.length,
				navRowCount: navRows.length,
				redundantHeadings,
				// A row that opens a page states what that page currently says.
				navRowsWithValue: navRows.filter(row => {
					const value = row.querySelector(".sh-setting-row-value");
					return (value?.textContent?.trim().length ?? 0) > 0;
				}).length,
				// The storage row is the one whose value is provable HERE: the cache
				// footprint comes from the page's own `caches`, no native bridge
				// involved. The About row's version comes from `App.getInfo()`,
				// which does not exist outside a Capacitor shell — the probe cannot
				// prove that one, so it is asserted on device instead.
				storageNavHasValue:
					([...body.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")]
						.find(row => row.textContent?.includes("存储与隐私"))
						?.querySelector(".sh-setting-row-value")
						?.textContent?.trim().length ?? 0) > 0,
				// Page height against the phone viewport: the whole point of the
				// sub-pages was that the hub stopped being 3138px tall.
				pageHeight: Math.round(screen?.getBoundingClientRect().height ?? 0),
			};
		},
		expect: {
			noHorizontalOverflow: true,
			untitledSections: 0,
			hasSavedComputers: true,
			hasDisconnectWithoutSession: false,
			shortestRowOk: true,
			redundantHeadings: 0,
			// Two destinations are reachable without a live session (voice needs
			// one, so the disconnected hub shows storage and about).
			navRowCount: { min: 2 },
			storageNavHasValue: true,
			// The 5-category hub must stay compact enough to scan on a phone.
			pageHeight: { max: 2800 },
		},
	},
	"mobile-settings-subpage": {
		rootClasses: ["sh-has-tabbar"],
		async render(root: HTMLElement) {
			await mount(<MobileSettings />, root);
			await new Promise(resolve => setTimeout(resolve, 300));
			// Open the storage destination the way a thumb does.
			const storage = [...root.querySelectorAll<HTMLElement>(".sh-mobile-setting-row")].find(row =>
				row.textContent?.includes("存储与隐私"),
			);
			storage?.click();
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const page = body.querySelector<HTMLElement>(".sh-settings-subpage");
			const back = body.querySelector<HTMLElement>(".sh-settings-subpage-back");
			const heading = page?.querySelector("h2")?.textContent?.trim() ?? "";
			const backBox = back?.getBoundingClientRect();
			return {
				elements: { page: readElement(page), back: readElement(back) },
				// A sub-page replaced the hub; it did not stack on top of it.
				hubGone: body.querySelector(".sh-mobile-settings") === null,
				subPagePresent: page !== null,
				heading,
				// The back target is a thumb-sized control, not a glyph.
				backSize: Math.round(backBox?.width ?? 0),
				backSizeOk: (backBox?.width ?? 0) >= 44 && (backBox?.height ?? 0) >= 44,
				noHorizontalOverflow: (page?.scrollWidth ?? 0) <= (page?.clientWidth ?? 0) + 1,
			};
		},
		expect: {
			hubGone: true,
			subPagePresent: true,
			heading: "存储与隐私",
			backSizeOk: true,
			noHorizontalOverflow: true,
		},
	},
} satisfies Record<string, GuiScenario>;
