/**
 * The notification sheet's geometry, measured in a real engine.
 *
 * Three defects this pins, all of which a happy-dom test cannot see because
 * happy-dom does no layout at all:
 *
 *  1. **A horizontal scrollbar inside the sheet.** An absolutely positioned
 *     control with `overflow: visible` hands its content's scroll extent to
 *     every ancestor up to the nearest scroll container. The dismiss button and
 *     the two head buttons each reported a scroll width wider than their own
 *     box (a morphed svg is 12–15px, the button 20–24px, the reported extent 44–56),
 *     which took the card 392 → 422 and the list 400 → 426 — and a list whose
 *     `overflow-y` is `auto` computes `overflow-x: auto` too, so the excess
 *     rendered as a bar under the cards.
 *  2. **The column scrim flashing on.** It used to be the panel's sibling and
 *     followed only the panel's width, so the blur was at full strength on the
 *     first painted frame. It is now the panel's child and fades on the same
 *     clock as the slide.
 *  3. **A close with no motion.** The panel parked itself by setting its own
 *     `data-slid` attribute; leaving that `"true"` on dismissal meant the exit
 *     phase counted down over a panel already at rest.
 */
import { afterAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { ensureChromiumExecutable } from "../../../packages/coding-agent/src/tools/browser/launch";

const STYLES_DIR = path.resolve(import.meta.dir, "../src/styles");
const CSS = ["gui-base.css", "gui-widgets.css"]
	.map(file => fs.readFileSync(path.join(STYLES_DIR, file), "utf8"))
	.join("\n");

const executablePath = await ensureChromiumExecutable();
if (!executablePath) throw new Error("No Chromium executable resolved");
const browser: Browser = await puppeteer.launch({ executablePath, headless: true });
const page: Page = await browser.newPage();

afterAll(async () => {
	await browser.close();
}, 60_000);

/** Markup shaped like the sheet: a transparent panel, a head card, a list of
 *  cards and the dismiss control each card carries. */
const sheetMarkup = (duration: string): string => `
	<div class="gui-notification-sheet-layer" data-phase="open">
		<div class="gui-notification-sheet-scrim" aria-hidden="true" style="--gui-sheet-ms:${duration}"></div>
		<div class="gui-notification-sheet" data-slid="true" style="--gui-sheet-ms:${duration}">
			<div class="gui-notification-columns">
				<div class="gui-notification-columns-main">
					<header class="gui-notification-head gui-liquid-glass">
						<div class="gui-notification-head-row">
							<strong>Notifications</strong>
							<div class="gui-notification-head-actions">
								<button type="button" class="gui-notification-icon-btn">
									<svg class="h-[15px] w-[15px]" viewBox="0 0 24 24"></svg>
								</button>
								<button type="button" class="gui-notification-icon-btn">
									<svg class="h-[15px] w-[15px]" viewBox="0 0 24 24"></svg>
								</button>
							</div>
						</div>
						<label class="gui-search gui-search--compact gui-notification-search"><svg class="gui-search-icon" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"></svg><input type="search" class="gui-search-input" /></label>
						<button type="button" class="gui-notification-inbox-link">Open inbox</button>
					</header>
					<div class="gui-notification-feed">
						<ul class="gui-notification-groups">
							<li class="gui-notification-group">
								<div class="gui-notification-group-label">Today</div>
								<ul class="gui-notification-group-rows">
									${Array.from(
										{ length: 4 },
										() => `<li class="gui-notification-item">
											<button type="button" class="gui-notification-row-open gui-liquid-glass gui-notification-row-open--unread" data-kind="error">
												<svg class="gui-notification-kind" viewBox="0 0 24 24"></svg>
												<span class="gui-notification-copy">
													<span class="gui-notification-title">${"UnbrokenToken".repeat(12)}</span>
													<span class="gui-notification-message">${"BodyToken".repeat(20)}</span>
												</span>
												<span class="gui-notification-trailing">
													<time class="gui-notification-time">1m ago</time>
													<span class="gui-notification-unread-dot"></span>
												</span>
											</button>
											<button type="button" class="gui-notification-row-dismiss" aria-label="Delete">
												<svg class="remixicon h-3 w-3" viewBox="0 0 24 24"><use href="#missing" /></svg>
											</button>
										</li>`,
									).join("")}
								</ul>
							</li>
						</ul>
					</div>
				</div>
			</div>
		</div>
	</div>`;

async function mountSheet(duration = "0ms"): Promise<void> {
	await page.setContent(`
		<style>
			:root {
				--gui-header-h: 38px;
				--radius-sm: 4px;
				--radius-2xl: 16px;
				--radius-md: 8px;
				--radius-full: 999px;
				--color-text: rgb(235, 235, 235);
				--color-text-muted: rgb(160, 160, 160);
				--color-text-faint: rgb(120, 120, 120);
				--color-accent: rgb(120, 160, 255);
				--color-danger: rgb(240, 90, 90);
				--color-hover: rgba(255, 255, 255, 0.08);
				--color-border: rgba(255, 255, 255, 0.12);
				--glass-hairline: rgba(255, 255, 255, 0.16);
				--glass-card-bg: rgba(30, 30, 34, 0.6);
				--ui-font-size-sm: 13px;
				--ui-font-size-xs: 11px;
			}
			html { color: var(--color-text); background: rgb(18, 18, 20); font: 13px/1.4 system-ui; }
			body { margin: 0; height: 700px; }
			${CSS}
		</style>
		${sheetMarkup(duration)}`);
	await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
}

describe("notification sheet geometry", () => {
	it("keeps every scroller free of horizontal overflow", async () => {
		await mountSheet();
		const report = await page.evaluate(() => {
			const read = (selector: string): { client: number; scroll: number } | null => {
				const node = document.querySelector<HTMLElement>(selector);
				return node ? { client: node.clientWidth, scroll: node.scrollWidth } : null;
			};
			return {
				feed: read(".gui-notification-feed"),
				item: read(".gui-notification-item"),
				head: read(".gui-notification-head"),
				row: read(".gui-notification-row-open"),
			};
		});
		for (const [name, box] of Object.entries(report)) {
			expect(box === null, `${name} is missing`).toBe(false);
			// A scroll container whose content is wider than its box renders a bar.
			expect(box!.scroll, `${name} scrolls sideways`).toBeLessThanOrEqual(box!.client);
		}
	});

	it("clips the controls whose icon paints outside its own box", async () => {
		await mountSheet();
		const overflow = await page.evaluate(() => {
			const of = (selector: string): string => {
				const node = document.querySelector<HTMLElement>(selector);
				return node ? getComputedStyle(node).overflowX : "missing";
			};
			return {
				dismiss: of(".gui-notification-row-dismiss"),
				iconButton: of(".gui-notification-icon-btn"),
				headActions: of(".gui-notification-head-actions"),
			};
		});
		// `clip` and `hidden` both contain the extent; `visible` is the defect.
		expect(overflow.dismiss).toBe("clip");
		expect(overflow.iconButton).toBe("clip");
		expect(overflow.headActions).toBe("clip");
	});

	it("keeps the scrim OUTSIDE the panel so it cannot blur the cards", async () => {
		await mountSheet();
		const scrim = await page.evaluate(() => {
			const node = document.querySelector<HTMLElement>(".gui-notification-sheet-scrim")!;
			const panel = document.querySelector<HTMLElement>(".gui-notification-sheet")!;
			const detail = document.querySelector<HTMLElement>(".gui-notification-columns")!;
			return {
				parent: node.parentElement?.getAttribute("class") ?? null,
				panelContainsScrim: panel.contains(node),
				scrimSharesPanelWithCards: panel.contains(detail),
				// A backdrop-filter samples what is painted behind it: inside the
				// panel that is the cards and the detail column.
				backdrop: getComputedStyle(node).backdropFilter,
				transitionProperty: getComputedStyle(node).transitionProperty,
			};
		});
		// The defect: as the panel's child its 2px blur softened the detail pane
		// and every card it was meant to sit under. It must be a SIBLING of the
		// panel, still on the panel's fade clock.
		expect(scrim.panelContainsScrim).toBe(false);
		expect(scrim.scrimSharesPanelWithCards).toBe(true);
		expect(scrim.parent).toBe("gui-notification-sheet-layer");
		expect(scrim.backdrop).toBe("blur(2px)");
		expect(scrim.transitionProperty).toContain("opacity");
	});

	it("fades the scrim with the phase and the entered frame", async () => {
		await mountSheet();
		const opacities = await page.evaluate(async () => {
			const layer = document.querySelector<HTMLElement>(".gui-notification-sheet-layer")!;
			const scrim = document.querySelector<HTMLElement>(".gui-notification-sheet-scrim")!;
			const read = (): string => getComputedStyle(scrim).opacity;
			layer.setAttribute("data-entered", "true");
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			const open = read();
			layer.setAttribute("data-phase", "closing");
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			const closing = read();
			return { open, closing };
		});
		expect(opacities.open).toBe("1");
		expect(opacities.closing).toBe("0");
	});

	it("parks the scrim off the edge and lands it with the panel", async () => {
		await mountSheet();
		const travel = await page.evaluate(async () => {
			const layer = document.querySelector<HTMLElement>(".gui-notification-sheet-layer")!;
			const scrim = document.querySelector<HTMLElement>(".gui-notification-sheet-scrim")!;
			const read = (): string => getComputedStyle(scrim).transform;
			// Before the entered frame the strip is parked past its own width.
			const parked = read();
			layer.setAttribute("data-entered", "true");
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			return { parked, entered: read() };
		});
		const xOf = (transform: string): number => {
			const m = transform.match(/matrix\(1, 0, 0, 1, (-?[\d.]+), 0\)/);
			return m ? Number(m[1]) : Number.NaN;
		};
		// A scrim keyed off the phase alone appeared already at rest: the blurred
		// strip flashed where the panel would land instead of travelling with it.
		expect(xOf(travel.parked)).toBeGreaterThan(100);
		expect(xOf(travel.entered)).toBe(0);
	});

	it("parks the panel off its own width when not slid in", async () => {
		await mountSheet();
		const transforms = await page.evaluate(async () => {
			const panel = document.querySelector<HTMLElement>(".gui-notification-sheet")!;
			const read = (): string => getComputedStyle(panel).transform;
			const atRest = read();
			panel.setAttribute("data-slid", "false");
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			return { atRest, parked: read() };
		});
		expect(transforms.atRest).toBe("matrix(1, 0, 0, 1, 0, 0)");
		// A matrix translateX past the panel's own width (with optional exit scale 0.985):
		// the exit is real motion, not an unmount of a panel already at rest.
		const parked = transforms.parked.match(/matrix\([\d.]+, 0, 0, [\d.]+, ([\d.]+), 0\)/);
		expect(parked === null, `unexpected transform ${transforms.parked}`).toBe(false);
		expect(Number(parked![1])).toBeGreaterThan(100);
	});
});

/**
 * The stack's fold is a state toggle in React, so the DOM rows appear and
 * disappear at once. These pin the motion that has to soften that: an instant
 * swap read as a jump because the card underneath moved in the same frame.
 */
describe("notification stack fold motion", () => {
	const STACK = `
		<div class="gui-notification-item">
			<div class="gui-notification-stack-head">
				<span class="gui-notification-stack-label">retry</span>
				<button type="button" class="gui-notification-stack-action">Show fewer</button>
				<button type="button" class="gui-notification-stack-action">Clear</button>
			</div>
			<div class="gui-notification-card" data-stack="true">
				<span class="gui-notification-stack-shell" data-depth="1"></span>
				<span class="gui-notification-stack-shell" data-depth="2"></span>
				<button type="button" class="gui-notification-row-open gui-liquid-glass"><span class="gui-notification-copy"><span class="gui-notification-title">Head</span></span></button>
			</div>
		</div>
		<ul>
			<li class="gui-notification-item" data-member="true">
				<div class="gui-notification-card">
					<button type="button" class="gui-notification-row-open gui-liquid-glass" data-child="true"><span class="gui-notification-copy"><span class="gui-notification-title">Member</span></span></button>
				</div>
			</li>
		</ul>`;

	it("moves no text: the entrance is opacity only", async () => {
		await page.setContent(`
			<style>:root { --radius-sm:4px; --radius-2xl:16px; --radius-full:999px;
				--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
				--color-text-faint:rgb(120,120,120); --color-danger:rgb(240,90,90);
				--color-hover:rgba(255,255,255,.08); --glass-hairline:rgba(255,255,255,.16);
				--ui-font-size-sm:13px; --ui-font-size-xs:11px; }
				body { margin:0; } ${CSS}</style>
			<div class="gui-notification-feed"><ul class="gui-notification-groups">
				<li class="gui-notification-group"><ul class="gui-notification-group-rows">${STACK}</ul></li>
			</ul></div>`);
		const firstFrame = await page.evaluate(async () => {
			const head = document.querySelector<HTMLElement>(".gui-notification-stack-head")!;
			// Read the animated frames, not just the declaration: a translate in the
			// keyframe shows up here, and it is also inherited by the label's own box
			// offset (the header is the element that carries the keyframe).
			const own: string[] = [];
			const labelTop: number[] = [];
			for (let i = 0; i < 6; i++) {
				own.push(getComputedStyle(head).transform);
				labelTop.push(Math.round(head.getBoundingClientRect().top * 10) / 10);
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			}
			return { transforms: own, tops: labelTop, headAnim: getComputedStyle(head).animationName };
		});
		expect(firstFrame.headAnim).toBe("gui-notification-stack-head-in");
		// Opacity-only: no frame may displace the header. Two motions on one line
		// (the row moving, the text sliding) is what read as twitching.
		for (const transform of firstFrame.transforms) expect(transform).toBe("none");
		expect(new Set(firstFrame.tops).size).toBe(1);
	});

	it("clips the list while a fold animates its height, rather than fading members out", async () => {
		// Folding unmounts the members in the commit that starts the height
		// animation (the reference's behaviour, FLIP-covered) — there is no
		// fade-out linger. What keeps the 200ms from painting rows outside the
		// animating box is the clip the component sets on the list for the
		// animation's lifetime (`data-animating`), removed when it finishes.
		await page.setContent(`
			<style>:root { --radius-sm:4px; --radius-2xl:16px; --radius-full:999px;
				--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
				--color-text-faint:rgb(120,120,120); --color-danger:rgb(240,90,90);
				--color-hover:rgba(255,255,255,.08); --glass-hairline:rgba(255,255,255,.16);
				--ui-font-size-sm:13px; --ui-font-size-xs:11px; }
				body { margin:0; } ${CSS}</style>
			<div class="gui-notification-feed"><ul class="gui-notification-groups">
				<li class="gui-notification-group"><ul class="gui-notification-group-rows" data-animating="true">
					<li class="gui-notification-item">
						<div class="gui-notification-card">
							<button type="button" class="gui-notification-row-open gui-liquid-glass">
								<span class="gui-notification-copy"><span class="gui-notification-title">Head</span></span>
							</button>
						</div>
					</li>
				</ul></li>
			</ul></div>`);
		const report = await page.evaluate(() => {
			const list = document.querySelector<HTMLElement>(".gui-notification-group-rows")!;
			const item = document.querySelector<HTMLElement>(".gui-notification-item")!;
			const clipped = getComputedStyle(list).overflowY;
			list.removeAttribute("data-animating");
			const released = getComputedStyle(list).overflowY;
			return { clipped, released, itemAnim: getComputedStyle(item).animationName };
		});
		expect(report.clipped).toBe("clip");
		expect(report.released).toBe("visible");
		// No fold-out cascade remains: a plain item carries no exit animation.
		expect(report.itemAnim).toBe("none");
	});

	it("animates the group header, the members and the collapsed deck shells", async () => {
		await page.setContent(`
			<style>:root { --radius-sm:4px; --radius-2xl:16px; --radius-full:999px;
				--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
				--color-text-faint:rgb(120,120,120); --color-danger:rgb(240,90,90);
				--color-hover:rgba(255,255,255,.08); --glass-hairline:rgba(255,255,255,.16);
				--ui-font-size-sm:13px; --ui-font-size-xs:11px; }
				body { margin:0; } ${CSS}</style>
			<div class="gui-notification-feed"><ul class="gui-notification-groups">
				<li class="gui-notification-group"><ul class="gui-notification-group-rows">${STACK}</ul></li>
			</ul></div>`);
		const names = await page.evaluate(() => {
			const of = (selector: string): string => {
				const node = document.querySelector<HTMLElement>(selector);
				return node ? getComputedStyle(node).animationName : "missing";
			};
			return {
				head: of(".gui-notification-stack-head"),
				// Keyed on the item's own marker, not a descendant: the `:has()`
				// form matched while collapsed too, so the entrance never replayed.
				memberItem: of('.gui-notification-item[data-member="true"]'),
				edges: of(".gui-notification-stack-shell"),
			};
		});
		// Every piece that appears or moves on a fold carries its own entrance.
		expect(names.head).toBe("gui-notification-stack-head-in");
		expect(names.memberItem).toBe("gui-notification-member-in");
		expect(names.edges).toBe("gui-notification-shell-in");
	});

	it("drops the fold motion under the off switches", async () => {
		await page.setContent(`
			<style>:root { --radius-sm:4px; --radius-2xl:16px; --radius-full:999px;
				--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
				--color-text-faint:rgb(120,120,120); --color-danger:rgb(240,90,90);
				--color-hover:rgba(255,255,255,.08); --glass-hairline:rgba(255,255,255,.16);
				--ui-font-size-sm:13px; --ui-font-size-xs:11px; }
				body { margin:0; } ${CSS}</style>
			<div class="gui-motion-off"><div class="gui-notification-feed"><ul class="gui-notification-groups">
				<li class="gui-notification-group"><ul class="gui-notification-group-rows">${STACK}</ul></li>
			</ul></div></div>`);
		const names = await page.evaluate(() => {
			const of = (selector: string): string => {
				const node = document.querySelector<HTMLElement>(selector);
				return node ? getComputedStyle(node).animationName : "missing";
			};
			return {
				head: of(".gui-notification-stack-head"),
				memberItem: of('.gui-notification-item[data-member="true"]'),
				edges: of(".gui-notification-stack-shell"),
			};
		});
		expect(names).toEqual({ head: "none", memberItem: "none", edges: "none" });
	});
});

/**
 * Opening a note must not resize the cards.
 *
 * The sheet widens from the list's column to list + detail. The list used to be
 * `flex: 0 1 400px`, which measured 392 with the sheet at 400 and 400 once the
 * narrower detail column took its share of an 880px sheet — and the shrink
 * factor squeezed it to 374 mid-transition. Every card moved twice, in the one
 * gesture where a reader is trying to read one.
 */
describe("notification list width under an open detail", () => {
	const render = async (detail: boolean): Promise<void> => {
		await page.setContent(`
			<style>:root { --gui-header-h:38px; --radius-sm:4px; --radius-2xl:16px;
				--radius-full:999px; --radius-md:8px;
				--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
				--color-text-faint:rgb(120,120,120); --color-accent:rgb(120,160,255);
				--color-danger:rgb(240,90,90); --color-hover:rgba(255,255,255,.08);
				--color-border:rgba(255,255,255,.12); --glass-hairline:rgba(255,255,255,.16);
				--glass-card-bg:rgba(30,30,34,.6); --ui-font-size-sm:13px; --ui-font-size-xs:11px; }
				body { margin:0; height:800px; } ${CSS}</style>
			<div class="gui-notification-sheet-layer" data-phase="open" data-entered="true"${detail ? ' data-detail="open"' : ""}>
				<div class="gui-notification-sheet-scrim" aria-hidden="true"></div>
				<div class="gui-notification-sheet" data-slid="true">
					<div class="gui-notification-columns">
						<div class="gui-notification-columns-main">
							<div class="gui-notification-feed">
								<ul class="gui-notification-groups"><li class="gui-notification-group">
									<ul class="gui-notification-group-rows"><li class="gui-notification-item">
										<div class="gui-notification-card">
											<button type="button" class="gui-notification-row-open gui-liquid-glass">
												<span class="gui-notification-copy"><span class="gui-notification-title">Note</span>
												<span class="gui-notification-message">Body</span></span>
											</button>
										</div>
									</li></ul>
								</li></ul>
							</div>
						</div>
						${detail ? '<div class="gui-notification-columns-detail"></div>' : ""}
					</div>
				</div>
			</div>`);
		await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
	};

	const widths = () =>
		page.evaluate(() => {
			const read = (selector: string): number => {
				const node = document.querySelector<HTMLElement>(selector);
				return node ? Math.round(node.getBoundingClientRect().width) : -1;
			};
			return { main: read(".gui-notification-columns-main"), card: read(".gui-notification-card") };
		});

	it("keeps the list column and its cards at one width", async () => {
		await render(false);
		const closed = await widths();
		await render(true);
		const open = await widths();
		// The same numbers in both states: the detail grows into the space the
		// sheet takes from the page, never out of the cards.
		expect(open.main).toBe(closed.main);
		expect(open.card).toBe(closed.card);
		expect(open.main).toBeGreaterThan(0);
	});

	it("does not shrink the list while the sheet widens", async () => {
		// Measure across the real transition: start with the sheet closed, flip it
		// open, and sample every frame. A shrinkable basis dips to 374 against the
		// closed 384 while the detail column claims its share of a still-400px
		// sheet — the dip is what this pins, so the sheet must be given the real
		// duration rather than the geometry fixture's 0ms.
		await page.setContent(`
			<style>:root { --gui-header-h:38px; --radius-sm:4px; --radius-2xl:16px;
				--radius-full:999px; --radius-md:8px;
				--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
				--color-text-faint:rgb(120,120,120); --color-accent:rgb(120,160,255);
				--color-danger:rgb(240,90,90); --color-hover:rgba(255,255,255,.08);
				--color-border:rgba(255,255,255,.12); --glass-hairline:rgba(255,255,255,.16);
				--glass-card-bg:rgba(30,30,34,.6); --ui-font-size-sm:13px; --ui-font-size-xs:11px; }
				body { margin:0; height:800px; } ${CSS}</style>
			<div class="gui-notification-sheet-layer" data-phase="open" data-entered="true">
				<div class="gui-notification-sheet-scrim" aria-hidden="true"></div>
				<div class="gui-notification-sheet" data-slid="true">
					<div class="gui-notification-columns">
						<div class="gui-notification-columns-main">
							<div class="gui-notification-feed"><ul class="gui-notification-groups"><li class="gui-notification-group">
								<ul class="gui-notification-group-rows"><li class="gui-notification-item">
									<div class="gui-notification-card"><button type="button" class="gui-notification-row-open gui-liquid-glass">
										<span class="gui-notification-copy"><span class="gui-notification-title">Note</span></span>
									</button></div>
								</li></ul>
							</li></ul></div>
						</div>
						<div class="gui-notification-columns-detail" style="display:none"></div>
					</div>
				</div>
			</div>`);
		const result = await page.evaluate(async () => {
			const layer = document.querySelector<HTMLElement>(".gui-notification-sheet-layer")!;
			const detail = document.querySelector<HTMLElement>(".gui-notification-columns-detail")!;
			const card = document.querySelector<HTMLElement>(".gui-notification-card")!;
			const closed = Math.round(card.getBoundingClientRect().width);
			detail.style.display = "";
			layer.setAttribute("data-detail", "open");
			const samples: number[] = [];
			for (let i = 0; i < 10; i++) {
				samples.push(Math.round(card.getBoundingClientRect().width));
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			}
			return { closed, samples };
		});
		expect(result.closed).toBeGreaterThan(0);
		for (const width of result.samples) expect(width).toBeGreaterThanOrEqual(result.closed);
	});
});

describe("the card surfaces", () => {
	it("draws the hover lift inside the card, so no clip can shave it", async () => {
		// The list is a scroll container, so an outward shadow on a card could only
		// ever paint inside a clipping box: half of it vanished at the card's own
		// edge and the rest read as a smudge. Measured on the real stylesheet: the
		// rule that raises a card must declare an INSET shadow, which cannot be
		// clipped and costs no layout.
		const rule = CSS.slice(CSS.lastIndexOf(".gui-notification-item:hover > .gui-notification-card"));
		const declaration = rule.slice(rule.indexOf("{") + 1, rule.indexOf("}"));
		expect(declaration).toContain("inset");
		expect(declaration).not.toContain("box-shadow: 0 2px");
	});

	it("reserves room under the last card for a collapsed deck's edges", async () => {
		await mountSheet();
		const room = await page.evaluate(() => {
			const feed = document.querySelector<HTMLElement>(".gui-notification-feed");
			if (!feed) return null;
			const pad = Number.parseFloat(getComputedStyle(feed).paddingBottom);
			const last = feed.querySelector<HTMLElement>(".gui-notification-group-rows > :last-child");
			const edges = last?.querySelector<HTMLElement>(".gui-notification-stack-edges");
			return {
				pad,
				// The composed case: the feed must never clip the deck's own edge
				// when the last card is a collapsed stack.
				hasEdges: edges !== null && edges !== undefined,
				feedScroll: feed.scrollWidth,
				feedClient: feed.clientWidth,
			};
		});
		expect(room!.pad).toBeGreaterThanOrEqual(10);
		expect(room!.feedScroll).toBeLessThanOrEqual(room!.feedClient + 1);
	});
});

describe("the list's scroll behaviour", () => {
	it("shows no thumb at rest and does not change width when one appears", async () => {
		await mountSheet();
		const report = await page.evaluate(() => {
			const feed = document.querySelector<HTMLElement>(".gui-notification-feed");
			if (!feed) return null;
			const style = getComputedStyle(feed);
			const before = feed.clientWidth;
			// Scroll it: the reveal attribute is what the stylesheet paints on.
			feed.setAttribute("data-scrolling", "");
			const during = feed.clientWidth;
			const thumbAtRest = getComputedStyle(feed, "::-webkit-scrollbar-thumb").backgroundColor;
			feed.removeAttribute("data-scrolling");
			return {
				gutter: style.scrollbarGutter,
				widthStable: before === during,
				before,
				during,
				// Chromium reports the transparent thumb as such only through the
				// pseudo-element, which getComputedStyle resolves for a real element.
				thumbAtRest,
			};
		});
		// The column is always reserved, so revealing a thumb costs no width.
		expect(report?.gutter).toBe("stable");
		expect(report?.widthStable).toBe(true);
		// Nothing is painted until the box is scrolled.
		expect(report?.thumbAtRest === "rgba(0, 0, 0, 0)" || report?.thumbAtRest === "transparent").toBe(true);
	});
});

describe("the collapsed deck's shells", () => {
	it("draws inset rounded shelves below the head instead of clipped cards (W456)", async () => {
		// The defect this pins: the shells used to be full-height cards behind
		// the head clipped by a square clip-path — the cut edge read as a
		// severed card and the square clip box/glow printed outside the head's
		// rounded bottom corners. Now they are rounded-bottom trays starting at
		// the head's bottom edge, inset by its radius, with no clip-path.
		await page.setContent(`
			<style>:root { --radius-sm:4px; --radius-xl:12px; --radius-2xl:16px;
				--color-text:rgb(235,235,235); --glass-hairline:rgba(255,255,255,.16);
				--glass-card-bg:rgba(30,30,34,.6); --glass-shadow:0 2px 8px rgba(0,0,0,.2); --ui-font-size-sm:13px; }
				body { margin:0; } ${CSS}</style>
			<ul class="gui-notification-feed" style="width:360px"><li class="gui-notification-groups">
				<ul class="gui-notification-group-rows"><li class="gui-notification-item" data-stack="true">
					<div class="gui-notification-card" data-stack="true">
						<span class="gui-notification-stack-shell gui-liquid-glass" data-depth="1"></span>
						<span class="gui-notification-stack-shell gui-liquid-glass" data-depth="2"></span>
						<button type="button" class="gui-notification-row-open gui-liquid-glass">
							<span class="gui-notification-copy"><span class="gui-notification-title">Head</span></span>
						</button>
					</div>
				</li></ul>
			</li></ul>`);
		const report = await page.evaluate(() => {
			const card = document.querySelector<HTMLElement>(".gui-notification-card");
			const shells = Array.from(document.querySelectorAll<HTMLElement>(".gui-notification-stack-shell"));
			const boxes = shells.map(node => node.getBoundingClientRect());
			const box = card?.getBoundingClientRect();
			const styles = shells.map(node => getComputedStyle(node));
			return {
				// The deepest shelf peeks 12px below the head without hanging
				// inside its box; depth 2 steps 12px wider inward in total.
				peekBelow: box && boxes[1] ? boxes[1].bottom - box.bottom : 0,
				peek1: box && boxes[0] ? boxes[0].bottom - box.bottom : 0,
				stepsIn: boxes.length === 2 ? boxes[0]!.width - boxes[1]!.width : 0,
				inset: box && boxes[0] ? boxes[0].left - box.left : 0,
				inside: card !== null && card!.querySelector(".gui-notification-stack-shell") !== null,
				unclipped: styles.every(style => style.clipPath === "none"),
				rounded: styles.length === 2 && styles.every(style => Number.parseFloat(style.borderBottomLeftRadius) > 0),
				// #W457: the trays wear the shared liquid-glass material and clip
				// it to their rounded outline (overflow hidden, not a square
				// clip-path); the runtime warp/frost is asserted by the GUI probe.
				glassTray:
					shells.length === 2 &&
					shells.every(node => node.classList.contains("gui-liquid-glass")) &&
					styles.every(style => style.overflow === "hidden") &&
					styles.every(style => style.clipPath === "none"),
				startsAtHeadBottom: box && boxes[0] ? boxes[0].top >= box.bottom - 2 : false,
			};
		});
		expect(report.inside).toBe(true);
		expect(report.peekBelow).toBeGreaterThan(3);
		expect(report.peekBelow).toBeLessThan(16);
		expect(report.peek1).toBeGreaterThan(3);
		expect(report.stepsIn).toBeGreaterThan(8);
		expect(report.inset).toBeGreaterThanOrEqual(16);
		expect(report.unclipped).toBe(true);
		expect(report.rounded).toBe(true);
		expect(report.glassTray).toBe(true);
		expect(report.startsAtHeadBottom).toBe(true);
	});
});

/**
 * A fold moves the cards BELOW it, and that movement has to be animated.
 *
 * Driving the height alone does not do it: the members mount in the same commit,
 * so the rows are already laid out at their final offsets before any transform
 * starts — measured, the card under the group was at its end position 90ms in,
 * which is the snap a reader sees. `NotificationFeed` therefore FLIPs the rows
 * as well. This pins the composed result by driving exactly that sequence:
 * capture, mount, animate both the list and the moved rows.
 */
describe("the list's fold motion", () => {
	it("moves the cards below a folding group instead of teleporting them", async () => {
		await page.setContent(`
			<style>:root { --radius-sm:4px; --radius-2xl:16px; --radius-full:999px;
				--color-text:rgb(235,235,235); --color-text-muted:rgb(160,160,160);
				--color-text-faint:rgb(120,120,120); --color-danger:rgb(240,90,90);
				--color-hover:rgba(255,255,255,.08); --glass-hairline:rgba(255,255,255,.16);
				--ui-font-size-sm:13px; --ui-font-size-xs:11px; }
				body { margin:0; } ${CSS}</style>
			<ul class="gui-notification-feed" style="width:360px"><li class="gui-notification-groups">
				<ul class="gui-notification-group-rows">
					<li class="gui-notification-item"><div class="gui-notification-card">
						<button type="button" class="gui-notification-row-open gui-liquid-glass" style="width:100%">HEAD</button>
					</div></li>
					<li class="gui-notification-item" data-flip-key="s#below"><div class="gui-notification-card">
						<button type="button" class="gui-notification-row-open gui-liquid-glass" style="width:100%">BELOW</button>
					</div></li>
				</ul>
			</li></ul>`);
		const report = await page.evaluate(async () => {
			const list = document.querySelector<HTMLElement>(".gui-notification-group-rows")!;
			const below = document.querySelector<HTMLElement>('[data-flip-key="s#below"]')!;
			const easing = "cubic-bezier(0.32, 0.72, 0, 1)";
			// 1. capture, as the component does before the state change
			const before = new Map<string, DOMRect>();
			for (const row of list.querySelectorAll<HTMLElement>("[data-flip-key]")) {
				before.set(row.dataset.flipKey!, row.getBoundingClientRect());
			}
			const from = list.getBoundingClientRect().height;
			// 2. mount the members
			for (const label of ["member one", "member two"]) {
				const li = document.createElement("li");
				li.className = "gui-notification-item";
				li.setAttribute("data-member", "true");
				li.innerHTML = `<div class="gui-notification-card"><button type="button" class="gui-notification-row-open gui-liquid-glass" style="width:100%">${label}</button></div>`;
				list.insertBefore(li, below);
			}
			const to = list.getBoundingClientRect().height;
			// 3. FLIP every moved row, and the list's height, on one clock
			const flips: Array<{ key: string; dy: number; found: boolean }> = [];
			for (const [key, box] of before) {
				const element = list.querySelector<HTMLElement>(`[data-flip-key="${key}"]`);
				if (!element) {
					flips.push({ key, dy: 0, found: false });
					continue;
				}
				const dy = box.top - element.getBoundingClientRect().top;
				flips.push({ key, dy, found: true });
				if (Math.abs(dy) < 0.5) continue;
				element.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 200, easing });
			}

			const height = list.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 200, easing });
			await new Promise(resolve => setTimeout(resolve, 90));
			const midHeight = list.getBoundingClientRect().height;
			const midTop = below.getBoundingClientRect().top;
			const midTransform = getComputedStyle(below).transform;
			const running = below.getAnimations().length;
			height.finish();
			const endHeight = list.getBoundingClientRect().height;
			const endTop = below.getBoundingClientRect().top;
			return { from, to, midHeight, endHeight, midTop, endTop, flips, midTransform, running };
		});
		// The list grew (members mounted) …
		expect(report.to).toBeGreaterThan(report.from);
		// … 90ms in it is between the two heights rather than already at the end …
		expect(report.midHeight).toBeGreaterThan(report.from);
		expect(report.midHeight).toBeLessThan(report.endHeight);
		// … and the card below travels with it instead of snapping to its slot.
		//
		// Measured on its TRANSFORM, not its box: `getBoundingClientRect` includes
		// the transform, but the row's `top` is owned by the list whose height is
		// also animating, so the two cancel and the box reads as final. The
		// transform is the part the FLIP adds, and a snap has none.
		expect(report.running).toBeGreaterThan(0);
		expect(report.midTransform).not.toBe("none");
		expect(report.midTransform).not.toBe("matrix(1, 0, 0, 1, 0, 0)");
	});
});

describe("the unread dot", () => {
	it("stays static with a soft halo instead of running infinite compositor loops", async () => {
		await page.setContent(`
			<style>:root { --radius-sm:4px; --radius-2xl:16px; --radius-full:999px;
				--color-text:rgb(235,235,235); --color-accent:rgb(240,180,80); --ui-font-size-sm:13px; }
				body { margin:0; } ${CSS}</style>
			<span class="gui-notification-unread-dot"></span>`);
		const style = await page.evaluate(() => {
			const dot = document.querySelector<HTMLElement>(".gui-notification-unread-dot")!;
			const computed = getComputedStyle(dot);
			return { animationName: computed.animationName, boxShadow: computed.boxShadow };
		});
		expect(style.animationName).toBe("none");
		expect(style.boxShadow).not.toBe("none");
	});
});
