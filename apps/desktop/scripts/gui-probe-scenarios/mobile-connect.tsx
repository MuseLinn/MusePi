/**
 * The phone's connect screen — the first thing a new device shows.
 *
 * It is the one surface that must work before anything else does: a person
 * installs the app, and this screen either gets them paired or it does not.
 * The reference app puts the device list first and the pairing methods behind
 * quiet rows, so the screen reads as "pick a computer" rather than as a form.
 * What is measured here is that shape at a phone's width.
 */
import { ConnectScreen } from "@musepi/client-core/src/components/shell/ConnectScreen";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

export default {
	"mobile-connect": {
		async render(root: HTMLElement) {
			localStorage.setItem("musepi.mobile.onboarding.done.v1", "1");
			// Stub loopback health probes so the scenario stays isolated from any
			// live daemon running on the host (e.g. :8301 without CORS headers).
			const origFetch = window.fetch.bind(window);
			const stubFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				if (/^https?:\/\/(127\.0\.0\.1|localhost):\d+\/(health|api\/v1\/health|__daemon\.json)(\?|$)/.test(url)) {
					return Promise.resolve(new Response(null, { status: 503 }));
				}
				return origFetch(input, init);
			};
			window.fetch = Object.assign(stubFetch, { preconnect: window.fetch.preconnect }) as typeof fetch;
			// `error: null` is the healthy screen this scenario measures; the
			// prop is required because a failed auto-connect renders its reason
			// in the same card.
			await mount(<ConnectScreen defaultName="我的手机" error={null} onConnect={() => {}} />, root);
			await new Promise(resolve => setTimeout(resolve, 300));
		},
		async measure(body: ParentNode) {
			const screen = body.querySelector<HTMLElement>(".sh-connect");
			// The accordion rows wrap their button, and that wrapper carries the
			// same class, so count the buttons only — the wrapper would double
			// every row.
			const rows = [...body.querySelectorAll<HTMLElement>("button.sh-connect-method")];
			const first = rows[0] ?? null;
			const rect = first?.getBoundingClientRect();
			// Press response (docs/mobile-design.md §5.2). Read the cascade, not a
			// simulated `:active` — no event triggers a pseudo-class, so an
			// event-driven check would be green on a control with no rule at all.
			const pressRules = [
				...[...document.styleSheets].flatMap(sheet => {
					try {
						return [...sheet.cssRules];
					} catch {
						return [];
					}
				}),
			].filter(
				(rule): rule is CSSStyleRule =>
					"selectorText" in rule && /\[data-pressable\][^{]*:active/.test((rule as CSSStyleRule).selectorText),
			);
			const pressScale = pressRules
				.map(rule => /scale\(([\d.]+)\)/.exec(rule.style.transform)?.[1])
				.find(value => value !== undefined);
			// Every tappable control on the screen must carry the attribute, or it
			// silently belongs to the old per-control regime. One documented
			// exception: a segmented control's segments are not independent
			// targets — the press response is drawn on the track, because a finger
			// lands on the control and a shrinking segment would fight the thumb
			// sliding under it (docs/mobile-design.md §5.2).
			const tappables = [...body.querySelectorAll<HTMLElement>("button, [role='button'], a[href]")].filter(el => {
				const box = el.getBoundingClientRect();
				if (box.width === 0 || box.height === 0) return false;
				// A segment inherits its track's press response.
				return !el.classList.contains("gui-seg-item");
			});
			const missingPress = tappables.filter(el => !el.hasAttribute("data-pressable")).map(el => el.className);
			return {
				elements: { screen: readElement(screen), firstRow: readElement(first) },
				// No horizontal overflow: a phone screen that can be panned
				// sideways is broken before it is anything else.
				noHorizontalOverflow: (screen?.scrollWidth ?? 0) <= (screen?.clientWidth ?? 0) + 1,
				// At least the pair code stays reachable when the shell denies the
				// camera, so two rows is the floor, not the expectation.
				methods: rows.length,
				hasPairCode: rows.some(row => row.textContent?.includes("配对码")),
				// A row must be a finger's height, not a link's. Boolean, because
				// the probe's expect compares exact values.
				touchHeight: Math.round(rect?.height ?? 0),
				touchHeightOk: (rect?.height ?? 0) >= 44,
				firstRowInView: (rect?.top ?? -1) >= 0 && (rect?.top ?? Infinity) < window.innerHeight,
				// A row must also be WIDE. Height alone passed a layout where the
				// card collapsed to a narrow strip and every label stacked one
				// character per line: the row was still 56px tall.
				firstRowWidth: Math.round(rect?.width ?? 0),
				cardWidth: Math.round(
					body.querySelector<HTMLElement>(".sh-connect-card")?.getBoundingClientRect().width ?? 0,
				),
				screenWidth: Math.round(screen?.clientWidth ?? 0),
				sectionsWidth: Math.round(
					body.querySelector<HTMLElement>(".sh-connect-methods")?.getBoundingClientRect().width ?? 0,
				),
				cardDisplay: getComputedStyle(body.querySelector(".sh-connect-card") ?? document.body).display,
				cardFlexDir: getComputedStyle(body.querySelector(".sh-connect-card") ?? document.body).flexDirection,
				cardPad: getComputedStyle(body.querySelector(".sh-connect-card") ?? document.body).padding,
				gridCols: getComputedStyle(body.querySelector(".sh-connect-methods") ?? document.body).gridTemplateColumns,
				methodsDisplay: getComputedStyle(body.querySelector(".sh-connect-methods") ?? document.body).display,
				innerWidth: window.innerWidth,
				matches840: window.matchMedia("(min-width: 840px)").matches,
				rowColors: rows.slice(0, 3).map(r => {
					const cs = getComputedStyle(r);
					const t = r.querySelector(".sh-connect-method-title");
					return {
						cls: r.className.split(" ").join("."),
						color: cs.color,
						opacity: cs.opacity,
						titleColor: t ? getComputedStyle(t).color : null,
						disabled: r instanceof HTMLButtonElement ? r.disabled : null,
						ariaDisabled: r.getAttribute("aria-disabled"),
					};
				}),
				// Press response facts.
				pressScale: pressScale ?? "none",
				pressTransition: getComputedStyle(first ?? document.body).transition,
				// Zero means every tappable control on the screen opted in.
				missingPress: missingPress.length,
				missingPressClasses: missingPress.slice(0, 4),
				tappableCount: tappables.length,
			};
		},
		expect: {
			noHorizontalOverflow: true,
			hasPairCode: true,
			touchHeightOk: true,
			firstRowInView: true,
			// The one press scale. A different value here means a control went back
			// to declaring its own, which is what produced six scales.
			pressScale: "0.97",
			// No tappable control may be left out of the press protocol.
			missingPress: 0,
		},
	},
	"mobile-connect-found": {
		async render(root: HTMLElement) {
			localStorage.setItem("musepi.mobile.onboarding.done.v1", "1");
			await mount(
				<ConnectScreen
					defaultName="我的手机"
					error={null}
					onConnect={() => {}}
					localRuntimeAutoProbe={false}
					previewDiscoveredHosts={[
						{
							id: "192.168.31.12:8301",
							name: "Studio-PC",
							address: "192.168.31.12",
							pairPort: 8301,
							lastSeenAt: Date.now(),
						},
						{
							id: "192.168.31.48:8301",
							name: "MacBook-Pro",
							address: "192.168.31.48",
							pairPort: 8301,
							lastSeenAt: Date.now(),
						},
					]}
				/>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const screen = body.querySelector<HTMLElement>(".sh-connect");
			const rows = [...body.querySelectorAll<HTMLElement>("[data-lan-host]")];
			const tappables = [...body.querySelectorAll<HTMLElement>("button, [role='button'], a[href]")].filter(el => {
				const box = el.getBoundingClientRect();
				return box.width > 0 && box.height > 0 && !el.classList.contains("gui-seg-item");
			});
			return {
				noHorizontalOverflow: (screen?.scrollWidth ?? 0) <= (screen?.clientWidth ?? 0) + 1,
				discoveredRows: rows.length,
				missingPress: tappables.filter(el => !el.hasAttribute("data-pressable")).length,
			};
		},
		expect: {
			noHorizontalOverflow: true,
			discoveredRows: 2,
			missingPress: 0,
		},
	},
	"mobile-connect-handshake": {
		async render(root: HTMLElement) {
			localStorage.setItem("musepi.mobile.onboarding.done.v1", "1");
			const host = {
				id: "192.168.31.12:8301",
				name: "Studio-PC",
				address: "192.168.31.12",
				pairPort: 8301,
				lastSeenAt: Date.now(),
			};
			await mount(
				<ConnectScreen
					defaultName="我的手机"
					error={null}
					onConnect={() => {}}
					localRuntimeAutoProbe={false}
					previewDiscoveredHosts={[host]}
					previewPushPair={{
						phase: "pending",
						host,
						verifyCode: "482917",
						expiresAt: Date.now() + 47_000,
					}}
				/>,
				root,
			);
			await new Promise(resolve => setTimeout(resolve, 250));
		},
		async measure(body: ParentNode) {
			const screen = body.querySelector<HTMLElement>(".sh-connect");
			const code = body.querySelector("[data-pair-verify-code='true']")?.textContent?.trim() ?? "";
			const tappables = [...body.querySelectorAll<HTMLElement>("button, [role='button'], a[href]")].filter(el => {
				const box = el.getBoundingClientRect();
				return box.width > 0 && box.height > 0 && !el.classList.contains("gui-seg-item");
			});
			return {
				noHorizontalOverflow: (screen?.scrollWidth ?? 0) <= (screen?.clientWidth ?? 0) + 1,
				verifyCode: code,
				missingPress: tappables.filter(el => !el.hasAttribute("data-pressable")).length,
			};
		},
		expect: {
			noHorizontalOverflow: true,
			verifyCode: "482 917",
			missingPress: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
