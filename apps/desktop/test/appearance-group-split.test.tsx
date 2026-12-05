/**
 * The appearance page splits the `appearance` tab's schema rows by `ui.group`:
 * the 图片 section renders the "Images" group and the terminal-only block
 * excludes it. `SchemaTabSection` compares the name exactly, so both filters
 * were written as "images" and matched no row at all — the 图片 section then
 * rendered empty (only its own inline toggle was left) while the image rows
 * fell through into the terminal-only section instead.
 *
 * These assertions drive the real page against a fake daemon schema and hold
 * the split by SECTION OWNERSHIP: a row must live in the section that asks for
 * its group, never in the terminal-only one. A third test pins the guard that
 * turns a misspelled filter name into a visible error rather than an empty
 * section.
 */
import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SchemaTabSection } from "../src/components/settings-sections/schema";
import AppearanceSettingsPage from "../src/plugins/ui-settings-appearance/page";

interface FakeRow {
	key: string;
	type: "boolean" | "string" | "number" | "array" | "enum";
	default: unknown;
	ui: { tab: string; group?: string; label: string; description?: string; tuiOnly?: boolean };
}

const ROWS: FakeRow[] = [
	{
		key: "images.showInline",
		type: "boolean",
		default: true,
		ui: { tab: "appearance", group: "Images", label: "Show Inline Images" },
	},
	{
		key: "images.autoResize",
		type: "boolean",
		default: true,
		ui: { tab: "appearance", group: "Images", label: "Auto-Resize Images" },
	},
	{
		key: "display.tight",
		type: "boolean",
		default: false,
		ui: { tab: "appearance", group: "Display", label: "Tight Layout", tuiOnly: true },
	},
];

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	if (root) act(() => root?.unmount());
	root = null;
	host?.remove();
	host = null;
	localStorage.clear();
	setLocale("en-US");
});

function mountWithSchema(rows: FakeRow[] = ROWS): HTMLDivElement {
	setLocale("en-US");
	const rpc = {
		request: async (method: string) => {
			if (method === "settings.schema") return { appearance: rows };
			if (method === "settings.get") return {};
			return {};
		},
		addEventListener: () => () => {},
	};
	const el = document.createElement("div");
	document.body.appendChild(el);
	root = createRoot(el);
	act(() => {
		root?.render(<AppearanceSettingsPage showAvatars onToggleAvatars={() => {}} rpc={rpc as never} />);
	});
	host = el;
	return el;
}

/** The `.gui-settings-section` a row rendered in, or null when it is absent. */
function sectionOf(scope: HTMLDivElement, key: string): Element | null {
	const row = scope.querySelector(`[data-setting-key="${key}"]`);
	return row?.closest(".gui-settings-section") ?? null;
}

describe("appearance page group split", () => {
	it("renders the Images rows on the page, not nowhere", async () => {
		const scope = mountWithSchema();
		await act(async () => {});

		// Both images settings exist in the daemon schema; the page must show
		// them somewhere. Before the filter name was fixed, neither rendered.
		expect(sectionOf(scope, "images.showInline") !== null).toBe(true);
		expect(sectionOf(scope, "images.autoResize") !== null).toBe(true);
	});

	it("keeps the Images rows out of the terminal-only section", async () => {
		const scope = mountWithSchema();
		await act(async () => {});

		// The 图片 section owns them; the section that carries the terminal-only
		// block must not receive them as a fallthrough.
		const section = sectionOf(scope, "images.showInline");
		expect(section !== null).toBe(true);
		expect((section?.querySelector(".gui-settings-tui-block") ?? null) === null).toBe(true);
	});

	it("reports an undeclared group name instead of rendering an empty section", async () => {
		const scope = mountWithSchema([
			{
				key: "images.showInline",
				type: "boolean",
				default: true,
				// `images` (lowercase) is the typo this test exists for.
				ui: { tab: "appearance", group: "images", label: "Show Inline Images" },
			},
		]);
		await act(async () => {});

		// The page's own include filter asks for "Images"; the row declares
		// "images", so the filter names a group no row carries.
		expect(scope.textContent ?? "").toContain("is not declared by any appearance setting");
	});

	it("renders a section whose exclude filter names another tab's group", async () => {
		// `excludeGroups` may legitimately name a group the requested tab does
		// not declare: the interaction page excludes "Speech", which the voice
		// tab owns. Validation covers the include filter only — checking the
		// exclude list against this tab's rows threw and took out the page.
		setLocale("en-US");
		const rpc = {
			request: async (method: string) => {
				if (method === "settings.schema") {
					return {
						interaction: [
							{
								key: "interaction.keep",
								type: "boolean",
								default: true,
								ui: { tab: "interaction", group: "Notifications", label: "Completion Notification" },
							},
						],
					};
				}
				return {};
			},
		};
		const el = document.createElement("div");
		document.body.appendChild(el);
		root = createRoot(el);
		act(() => {
			root?.render(
				<SchemaTabSection
					rpc={rpc as never}
					tabs={["interaction"]}
					excludeGroups={["Speech", "Approvals", "Language"]}
				/>,
			);
		});
		host = el;
		await act(async () => {});

		expect(el.textContent ?? "").not.toContain("is not declared by any");
		expect(el.querySelector('[data-setting-key="interaction.keep"]') !== null).toBe(true);
	});
});
