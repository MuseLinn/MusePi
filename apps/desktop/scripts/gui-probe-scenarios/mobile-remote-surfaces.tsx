/**
 * Mobile remote surfaces at phone size: the connect guide and the connection
 * banners.
 *
 * Two behaviours worth pinning visually:
 *  - the connect guide fits a 390px phone with no horizontal overflow and the
 *    saved-computers/methods stack readable (Android shell and the web entry
 *    render this exact tree; HarmonyOS paints its native twin over it);
 *  - a reconnect stays QUIET through its grace window (1.5s, OpenCode Mobile
 *    parity) and then shows generic copy — never the dialled endpoint, which
 *    no reference client prints in-line.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { clickText, mount, readElement, sleep } from "../gui-probe-helpers";

const observations: Record<string, unknown> = {};

/** Phone-sized scene: the shell's sheets size against a real viewport, and a
 *  zero-height parent collapses every capture to a 0-width element. */
function phoneScene(children: React.ReactNode): React.ReactNode {
	return (
		<div
			className="sh-app"
			data-surface="mobile"
			style={{ width: 390, height: 844, display: "flex", flexDirection: "column" }}
		>
			{children}
		</div>
	);
}

export default {
	"mobile-connect-screen": {
		capture: ".sh-connect",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			localStorage.setItem("musepi.mobile.onboarding.done.v1", "1");
			localStorage.removeItem("musepi.collab.skipped");
			localStorage.removeItem("omp-collab-skipped");
			const { ConnectScreen } = await import("@musepi/client-core/src/components/shell/ConnectScreen");
			await mount(phoneScene(<ConnectScreen defaultName="" error={null} onConnect={() => {}} />) as never, root);
			await sleep(250);
		},
		async measure(body: ParentNode) {
			const connect = body.querySelector<HTMLElement>(".sh-connect");
			const card = connect?.querySelector<HTMLElement>(".sh-connect-card");
			const head = connect?.querySelector<HTMLElement>(".sh-connect-head");
			const prefs = connect?.querySelector<HTMLElement>(".sh-connect-preferences");
			const methods = body.querySelectorAll(".sh-connect-method");
			const cardRight = card?.getBoundingClientRect().right ?? null;
			const prefsRight = prefs?.getBoundingClientRect().right ?? null;
			return {
				elements: { connect: readElement(connect), methods: readElement(methods[0] ?? null) },
				hasCard: card !== null && card !== undefined,
				methodCount: methods.length,
				// No sideways scroll on a phone-width guide.
				noHorizontalOverflow: connect === null ? null : connect.scrollWidth <= connect.clientWidth + 1,
				// The preference pill must sit INSIDE the card: at 390px the
				// 48px touch targets pushed the language toggle off the edge.
				headFits: head === null || head === undefined ? null : head.scrollWidth <= head.clientWidth + 1,
				headScrollWidth: head?.scrollWidth ?? null,
				headClientWidth: head?.clientWidth ?? null,
				prefsInsideCard: cardRight === null || prefsRight === null ? null : prefsRight <= cardRight + 1,
			};
		},
		expect: {
			hasCard: true,
			noHorizontalOverflow: true,
			headFits: true,
			prefsInsideCard: true,
		},
	},
	"mobile-connect-saved-and-pair": {
		capture: ".sh-connect",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			localStorage.setItem("musepi.mobile.onboarding.done.v1", "1");
			localStorage.removeItem("musepi.collab.skipped");
			localStorage.removeItem("omp-collab-skipped");
			localStorage.removeItem("musepi.hosts.v1");
			const proto = await import("@musepi/collab-proto");
			const { rememberHost } = await import("@musepi/client-core/src/lib/hosts");
			const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
			const token = Uint8Array.from({ length: 16 }, (_, i) => 0x41 + i);
			const lanLink = proto.formatCollabLink("ws://192.168.1.5:7654", "roomroomroomA1", key, token, {
				candidates: ["wss://nas.example.com:7655"],
			});
			const relayLink = proto.formatCollabLink("wss://relay.example.com", "roomroomroomB2", key, token);
			await rememberHost(lanLink, "My phone", "Study PC");
			await rememberHost(relayLink, "My phone", "Cloud box");
			const { ConnectScreen } = await import("@musepi/client-core/src/components/shell/ConnectScreen");
			const { t } = await import("@musepi/client-core/src/i18n/index.js");
			await mount(phoneScene(<ConnectScreen defaultName="" error={null} onConnect={() => {}} />) as never, root);
			await sleep(300);
			// Open the pair method: labelled stacked fields + LAN quick picks.
			await clickText(root, "button", t("settings.pairCode"));
			await sleep(500);
		},
		async measure(body: ParentNode) {
			const rows = body.querySelectorAll(".sh-connect-recent-item");
			const chips = body.querySelectorAll(".sh-connect-pair-chip");
			const subtitles = [...body.querySelectorAll(".sh-connect-recent-link")].map(el => el.textContent ?? "");
			const codeInput = body.querySelector<HTMLInputElement>(".sh-connect-pair-code .sh-input");
			return {
				elements: { firstRow: readElement(rows[0] ?? null) },
				savedRows: rows.length,
				quickPickChips: chips.length,
				quickPickLabel: chips[0]?.textContent?.trim() ?? null,
				codeFieldLabelled: codeInput !== null,
				// The multi-route LAN host advertises its route count.
				subtitleHasRoutes: subtitles.some(text => /线路|routes/.test(text)),
			};
		},
		expect: {
			savedRows: 2,
			quickPickChips: 1,
			codeFieldLabelled: true,
			subtitleHasRoutes: true,
		},
	},
	"mobile-reconnect-banner-grace": {
		capture: ".sh-app",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			const { Banners } = await import("@musepi/client-core/src/components/shell/Banners");
			await mount(
				phoneScene(
					<Banners phase="reconnecting" endedReason={null} onRejoin={() => {}} onNewLink={() => {}} />,
				) as never,
				root,
			);
			await sleep(120);
			observations.bannerDuringGrace = root.querySelector(".sh-banner") !== null;
			await sleep(1700);
		},
		async measure(body: ParentNode) {
			const banner = body.querySelector<HTMLElement>(".sh-banner");
			const text = banner?.textContent?.trim() ?? null;
			return {
				elements: { banner: readElement(banner) },
				bannerDuringGrace: observations.bannerDuringGrace ?? null,
				bannerAfterGrace: banner !== null,
				bannerText: text,
				// Generic copy only: no dialled endpoint (host:port) leaks in.
				textHasEndpoint: text !== null && /[\w.-]+:\d+/u.test(text),
			};
		},
		expect: {
			bannerDuringGrace: false,
			bannerAfterGrace: true,
			textHasEndpoint: false,
		},
	},
	"mobile-ended-banner-inline": {
		capture: ".sh-app",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			const { Banners } = await import("@musepi/client-core/src/components/shell/Banners");
			await mount(
				phoneScene(
					<Banners
						phase="ended"
						endedReason="no such room"
						onRejoin={() => {}}
						onNewLink={() => {}}
						blocking={false}
					/>,
				) as never,
				root,
			);
			await sleep(120);
		},
		async measure(body: ParentNode) {
			const banner = body.querySelector<HTMLElement>(".sh-banner--ended");
			return {
				elements: { banner: readElement(banner) },
				hasRejoin: banner?.querySelector(".sh-banner-action") !== null,
				showsReason: banner?.textContent.includes("no such room") ?? null,
			};
		},
		expect: {
			hasRejoin: true,
			showsReason: true,
		},
	},
} satisfies Record<string, GuiScenario>;
