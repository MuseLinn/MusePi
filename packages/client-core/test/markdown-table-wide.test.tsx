import { afterAll, beforeEach, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Markdown } from "../src/components/transcript/Markdown";
import { t } from "../src/i18n/index.js";

// The table is a React block now: its width, formats and copy feedback are
// component state. These cases drive the rendered controls instead of the DOM
// attributes the string version used, so they survive another refactor of how
// the block is produced.
GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	window.localStorage.clear();
	GlobalRegistrator.unregister();
});

beforeEach(() => {
	window.localStorage.clear();
	vi.restoreAllMocks();
});

const TABLE_A = "| a | b |\n|---|---|\n| 1 | 2 |";
const TABLE_B = "| x | y |\n|---|---|\n| 3 | 4 |";

interface Mounted {
	container: HTMLElement;
	root: Root;
}

async function mount(text: string): Promise<Mounted> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(createElement(Markdown, { text }));
	});
	return { container, root };
}

async function unmount(mounted: Mounted): Promise<void> {
	await act(async () => mounted.root.unmount());
	mounted.container.remove();
}

function tables(container: HTMLElement): HTMLElement[] {
	return Array.from(container.querySelectorAll<HTMLElement>(".tr-table"));
}

/** The width toggle: first control in the bar, `aria-pressed` says the state. */
function wideButton(table: HTMLElement): HTMLButtonElement {
	const button = table.querySelector<HTMLButtonElement>(".tr-table-bar button[aria-pressed]");
	expect(button).not.toBeNull();
	return button!;
}

function caret(table: HTMLElement): HTMLButtonElement {
	const button = table.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]');
	expect(button).not.toBeNull();
	return button!;
}

function menuItems(table: HTMLElement): HTMLElement[] {
	return Array.from(table.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

/** Wide-table hashes the component wrote to storage. */
function storedWide(): string[] {
	const raw = window.localStorage.getItem("musepi-gui-wide-tables");
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
	} catch {
		return [];
	}
}

describe("table width toggle", () => {
	it("widens on press and restores on the second press", async () => {
		const { container, root } = await mount(TABLE_A);
		const table = tables(container)[0]!;
		expect(wideButton(table).getAttribute("aria-pressed")).toBe("false");
		expect(table.classList.contains("tr-table--wide")).toBe(false);

		await act(async () => wideButton(table).click());
		expect(tables(container)[0]!.classList.contains("tr-table--wide")).toBe(true);
		expect(wideButton(tables(container)[0]!).getAttribute("aria-pressed")).toBe("true");

		await act(async () => wideButton(tables(container)[0]!).click());
		expect(tables(container)[0]!.classList.contains("tr-table--wide")).toBe(false);
		await unmount({ container, root });
	});

	it("keys the state by table, so widening one leaves its sibling alone", async () => {
		const { container, root } = await mount(`${TABLE_A}\n\n${TABLE_B}`);
		const [first, second] = tables(container);
		expect(first && second).toBeDefined();

		await act(async () => wideButton(first!).click());
		expect(tables(container)[0]!.classList.contains("tr-table--wide")).toBe(true);
		expect(tables(container)[1]!.classList.contains("tr-table--wide")).toBe(false);
		await unmount({ container, root });
	});

	it("keeps a widened table wide when later text arrives", async () => {
		const { container, root } = await mount(`${TABLE_A}\n\n第一段`);
		await act(async () => wideButton(tables(container)[0]!).click());
		expect(tables(container)[0]!.classList.contains("tr-table--wide")).toBe(true);

		await act(async () => root.render(createElement(Markdown, { text: `${TABLE_A}\n\n第一段\n\n第二段` })));
		expect(tables(container)[0]!.classList.contains("tr-table--wide")).toBe(true);
		await unmount({ container, root });
	});

	it("remembers the width across a remount (session switch)", async () => {
		const first = await mount(TABLE_A);
		await act(async () => wideButton(tables(first.container)[0]!).click());
		await unmount(first);

		const second = await mount(TABLE_A);
		expect(tables(second.container)[0]!.classList.contains("tr-table--wide")).toBe(true);
		await unmount(second);
	});

	it("drops the record when the width is restored", async () => {
		const { container, root } = await mount(TABLE_A);
		const hash = tables(container)[0]!.dataset.tableHash!;
		await act(async () => wideButton(tables(container)[0]!).click());
		expect(storedWide()).toContain(hash);

		await act(async () => wideButton(tables(container)[0]!).click());
		expect(storedWide()).not.toContain(hash);
		await unmount({ container, root });
	});

	it("falls back to the default width when the stored record is unreadable", async () => {
		window.localStorage.setItem("musepi-gui-wide-tables", "{not json");
		const { container, root } = await mount(TABLE_A);
		expect(tables(container)[0]!.classList.contains("tr-table--wide")).toBe(false);
		await unmount({ container, root });
	});
});

describe("table formats", () => {
	function stubClipboard(): { writes: string[]; restore(): void } {
		const original = navigator.clipboard;
		const writes: string[] = [];
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					writes.push(text);
				},
			},
		});
		return {
			writes,
			restore: () => Object.defineProperty(navigator, "clipboard", { configurable: true, value: original }),
		};
	}

	it("opens one format menu and closes it on a second press", async () => {
		const { container, root } = await mount(TABLE_A);
		const table = tables(container)[0]!;
		expect(caret(table).getAttribute("aria-expanded")).toBe("false");
		expect(menuItems(table)).toHaveLength(0);

		await act(async () => caret(table).click());
		expect(caret(tables(container)[0]!).getAttribute("aria-expanded")).toBe("true");
		expect(menuItems(tables(container)[0]!).map(item => item.textContent)).toEqual([
			"CSV",
			"TSV",
			"Markdown",
			"CSV",
			"Markdown",
		]);

		await act(async () => caret(tables(container)[0]!).click());
		expect(menuItems(tables(container)[0]!)).toHaveLength(0);
		await unmount({ container, root });
	});

	it("keeps only one table's menu open at a time", async () => {
		const { container, root } = await mount(`${TABLE_A}\n\n${TABLE_B}`);
		await act(async () => caret(tables(container)[0]!).click());
		expect(menuItems(tables(container)[0]!)).toHaveLength(5);

		await act(async () => caret(tables(container)[1]!).click());
		expect(menuItems(tables(container)[0]!)).toHaveLength(0);
		expect(menuItems(tables(container)[1]!)).toHaveLength(5);
		await unmount({ container, root });
	});

	it("closes the menu on an outside press and on Escape", async () => {
		const { container, root } = await mount(TABLE_A);
		await act(async () => caret(tables(container)[0]!).click());
		expect(menuItems(tables(container)[0]!)).toHaveLength(5);

		await act(async () => {
			document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		});
		expect(menuItems(tables(container)[0]!)).toHaveLength(0);

		await act(async () => caret(tables(container)[0]!).click());
		expect(menuItems(tables(container)[0]!)).toHaveLength(5);
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(menuItems(tables(container)[0]!)).toHaveLength(0);
		await unmount({ container, root });
	});

	it("copies the default format in one press, then announces it", async () => {
		const clipboard = stubClipboard();
		try {
			const { container, root } = await mount(TABLE_A);
			const copy = tables(container)[0]!.querySelector<HTMLButtonElement>(
				".tr-table-bar button:not([aria-pressed]):not([aria-haspopup])",
			)!;
			expect(copy.getAttribute("aria-label")).toBe(t("settings.copy"));

			await act(async () => copy.click());
			await act(async () => {
				await Promise.resolve();
			});

			// One press copies Markdown — the default — not CSV.
			expect(clipboard.writes).toEqual(["| a | b |\n| --- | --- |\n| 1 | 2 |"]);
			// The button and the status region both report it.
			expect(tables(container)[0]!.querySelector(".tr-table-status")?.textContent).toBe(t("settings.copied"));
			await unmount({ container, root });
		} finally {
			clipboard.restore();
		}
	});

	it("copies the format chosen in the menu", async () => {
		const clipboard = stubClipboard();
		try {
			const { container, root } = await mount(TABLE_A);
			await act(async () => caret(tables(container)[0]!).click());
			const csv = menuItems(tables(container)[0]!).find(item => item.textContent === "CSV")!;
			await act(async () => csv.click());
			await act(async () => {
				await Promise.resolve();
			});
			expect(clipboard.writes).toEqual(["a,b\n1,2"]);
			expect(menuItems(tables(container)[0]!)).toHaveLength(0);
			await unmount({ container, root });
		} finally {
			clipboard.restore();
		}
	});
});

describe("table region selection", () => {
	function cellOf(table: HTMLElement, row: number, column: number): HTMLElement {
		return Array.from(table.querySelectorAll("tr"))[row]!.children[column] as HTMLElement;
	}

	/** Each step gets its own `act`: React batches state updates, and a drag
	 *  that is dispatched as one blob would leave the move unrendered. */
	async function drag(table: HTMLElement, from: [number, number], to: [number, number]): Promise<void> {
		const fire = async (type: string, target: HTMLElement, x: number, y: number): Promise<void> => {
			await act(async () => {
				const event = new Event(type, { bubbles: true });
				Object.assign(event, { button: 0, clientX: x, clientY: y, shiftKey: false });
				target.dispatchEvent(event);
			});
		};
		await fire("pointerdown", cellOf(table, ...from), 10, 10);
		await fire("pointermove", cellOf(table, ...to), 80, 60);
		await fire("pointerup", cellOf(table, ...to), 80, 60);
	}

	interface PublishedRegion {
		element: HTMLElement;
		quote: { markdown: string; rect: unknown; messageId?: string } | null;
	}

	/** Every region the block published while the test ran. */
	function captureRegions(): { published: PublishedRegion[]; stop(): void } {
		const published: PublishedRegion[] = [];
		const listen = (event: Event): void => {
			published.push((event as CustomEvent<PublishedRegion>).detail);
		};
		window.addEventListener("musepi-gui-table-region", listen);
		return { published, stop: () => window.removeEventListener("musepi-gui-table-region", listen) };
	}

	it("highlights only the dragged rectangle and publishes it once for the host toolbar", async () => {
		const { container, root } = await mount(TABLE_A);
		const table = tables(container)[0]!;
		const regions = captureRegions();
		await drag(table, [1, 0], [1, 1]);
		regions.stop();

		expect(table.querySelectorAll(".tr-table-cell--selected")).toHaveLength(2);
		// No second affordance floats over the table: the host toolbar quotes it.
		expect(table.querySelector(".tr-table-quote") === null).toBe(true);
		const set = regions.published.filter(entry => entry.quote !== null);
		expect(set).toHaveLength(1);
		// A selection below the header still comes back as a whole table.
		expect(set[0]?.quote?.markdown).toBe("| a | b |\n| --- | --- |\n| 1 | 2 |");
		expect(set[0]?.element).toBe(table);
		await unmount({ container, root });
	});

	it("keeps a drag inside one cell as text selection, not a table region", async () => {
		const { container, root } = await mount(TABLE_A);
		const table = tables(container)[0]!;
		const regions = captureRegions();
		await drag(table, [1, 0], [1, 0]);
		regions.stop();

		expect(table.querySelectorAll(".tr-table-cell--selected")).toHaveLength(0);
		expect(regions.published.filter(entry => entry.quote !== null)).toHaveLength(0);
		// Text selection inside the cell keeps the browser's behavior: the table
		// never applies `user-select: none` to a one-cell gesture.
		expect(table.classList.contains("tr-table--selecting")).toBe(false);
		await unmount({ container, root });
	});

	it("selects a whole column on a header click, header row included", async () => {
		const { container, root } = await mount(TABLE_A);
		const table = tables(container)[0]!;
		const regions = captureRegions();
		const fire = async (type: string, target: HTMLElement): Promise<void> => {
			await act(async () => {
				const event = new Event(type, { bubbles: true });
				Object.assign(event, { button: 0, clientX: 10, clientY: 10, shiftKey: false });
				target.dispatchEvent(event);
			});
		};
		// A click is a press and a release with no movement: a drag that stays
		// in the header cell is text selection, which is why no move is fired.
		await fire("pointerdown", cellOf(table, 0, 1));
		await fire("pointerup", cellOf(table, 0, 1));
		regions.stop();

		expect(table.querySelectorAll(".tr-table-cell--selected")).toHaveLength(2);
		const set = regions.published.filter(entry => entry.quote !== null);
		expect(set).toHaveLength(1);
		expect(set[0]?.quote?.markdown).toBe("| b |\n| --- |\n| 2 |");
		await unmount({ container, root });
	});

	it("clears the highlight and tells the host when Escape dismisses it", async () => {
		const { container, root } = await mount(TABLE_A);
		const table = tables(container)[0]!;
		const regions = captureRegions();
		await drag(table, [1, 0], [1, 1]);

		await act(async () => {
			table.querySelector("table")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		regions.stop();

		expect(table.querySelectorAll(".tr-table-cell--selected")).toHaveLength(0);
		// One set while selected, one clear when it went away.
		expect(regions.published.filter(entry => entry.quote === null)).toHaveLength(1);
		await unmount({ container, root });
	});

	it("clears the highlight when the host toolbar dismisses the region it showed", async () => {
		const { container, root } = await mount(TABLE_A);
		const table = tables(container)[0]!;
		await drag(table, [1, 0], [1, 1]);
		expect(table.querySelectorAll(".tr-table-cell--selected")).toHaveLength(2);

		await act(async () => {
			window.dispatchEvent(new CustomEvent("musepi-gui-table-region", { detail: { element: table, quote: null } }));
		});
		expect(table.querySelectorAll(".tr-table-cell--selected")).toHaveLength(0);
		await unmount({ container, root });
	});
});

describe("table Cards / Grid view switcher", () => {
	const tabButtons = (table: HTMLElement): { cards: HTMLButtonElement; grid: HTMLButtonElement } => {
		const tabs = Array.from(table.querySelectorAll<HTMLButtonElement>('.tr-table-view-switch [role="tab"]'));
		expect(tabs).toHaveLength(2);
		return { cards: tabs[0]!, grid: tabs[1]! };
	};

	it("switches between Grid and Cards, isolates per table, and persists across remount", async () => {
		const first = await mount(`${TABLE_A}\n\n${TABLE_B}`);
		const [tableA, tableB] = tables(first.container);
		expect(tableA?.dataset.viewMode).toBe("grid");
		expect(tableB?.dataset.viewMode).toBe("grid");

		await act(async () => tabButtons(tableA!).cards.click());
		expect(tableA?.dataset.viewMode).toBe("cards");
		expect(tableA?.classList.contains("tr-table--cards")).toBe(true);
		expect(tabButtons(tableA!).cards.getAttribute("aria-selected")).toBe("true");
		expect(tableA?.querySelectorAll(".tr-table-card")).toHaveLength(1);
		expect(tableA?.querySelector(".tr-table-bar button[aria-pressed]")).toBeNull();
		expect(tableB?.dataset.viewMode).toBe("grid");
		expect(tableB?.querySelector(".tr-table-bar button[aria-pressed]")).not.toBeNull();
		await unmount(first);

		const second = await mount(`${TABLE_A}\n\n${TABLE_B}`);
		const [remountA, remountB] = tables(second.container);
		expect(remountA?.dataset.viewMode).toBe("cards");
		expect(remountB?.dataset.viewMode).toBe("grid");
		await act(async () => tabButtons(remountA!).grid.click());
		expect(remountA?.dataset.viewMode).toBe("grid");
		await unmount(second);
	});

	it("defaults to Cards on narrow viewports with >=2 columns and keeps copy/expand working", async () => {
		const originalClipboard = navigator.clipboard;
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		vi.spyOn(window, "matchMedia").mockImplementation(
			(query: string) =>
				({
					matches: query.includes("520px"),
					media: query,
					addEventListener: vi.fn(),
					removeEventListener: vi.fn(),
				}) as unknown as MediaQueryList,
		);
		try {
			const { container, root } = await mount(TABLE_A);
			const table = tables(container)[0]!;
			expect(table.dataset.viewMode).toBe("cards");
			expect(table.querySelectorAll(".tr-table-card-row")).toHaveLength(2);
			expect(table.querySelector(".tr-table-count")?.textContent).toContain("1");

			const copyBtn = table.querySelector<HTMLButtonElement>(
				`.tr-table-bar button[aria-label="${t("settings.copy")}"]`,
			);
			expect(copyBtn).not.toBeNull();
			await act(async () => copyBtn?.click());
			expect(writeText).toHaveBeenCalledTimes(1);

			const expandBtn = table.querySelector<HTMLButtonElement>(
				`.tr-table-bar button[aria-label="${t("general.tableExpand")}"]`,
			);
			expect(expandBtn).not.toBeNull();
			await act(async () => expandBtn?.click());
			expect(document.querySelector("dialog.tr-table-expand")).not.toBeNull();
			await unmount({ container, root });
		} finally {
			Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
		}
	});
});
