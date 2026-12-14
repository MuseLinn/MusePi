/**
 * The instance pill in the header's leading seat.
 *
 * It replaced two buried seats (the rail account menu's embedded section
 * and the sidebar footer) — each measured here against the failures that
 * motivated the move:
 *  - the trigger named every daemon 「本地」: connected to build-box (its
 *    live URL carrying `?token=`), the pill must read `build-box`;
 *  - the pill must lead the session switcher without overlapping it, at
 *    header height, in both themes;
 *  - the open menu must stay inside the viewport and never print a token;
 *  - disconnected paints the offline tint on the whole pill.
 */
import type { ReactNode } from "react";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import { InstanceButton } from "@musepi/client-ui-connection/src/client/InstanceButton";
import { SettingsView } from "../../src/plugins/settings-shell/SettingsView";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount, readElement, sleep } from "../gui-probe-helpers";

async function stubRequest(method: string): Promise<unknown> {
	if (method === "system.meta") return { version: "1.2.3", musepiVersion: "1.2.3" };
	if (method === "remote.hosts") return { hosts: [], sshfs: true };
	if (method === "extensions.list") {
		return {
			extensions: [],
			tabs: [],
			providers: [],
			components: [],
			toolViews: [],
			widgets: [],
			statusBarSegments: [],
			slots: { exact: [], prefixes: [] },
		};
	}
	if (method === "providers.list") return { oauth: [], api: [] };
	if (method === "models.listCustom") return { providers: {} };
	if (method === "session.list") return [];
	return {};
}

const rpc = {
	request: stubRequest,
	addEventListener: () => () => {},
} as never;

/**
 * Settings strip variant: the extension registry never answers, so
 * `contributionsKnown` stays false and `navGroups` keeps its unfiltered
 * built-in rows. (With the resolving stub above, the known-but-empty
 * contribution list filters every plugin-owned section out — including
 * the active one's label — which is correct app behavior against a real
 * daemon whose bundled pages claim their rows, but leaves the drag-strip
 * title unmeasurable here.)
 */
const settingsRpc = {
	request: (method: string) =>
		method === "extensions.list" ? new Promise<unknown>(() => {}) : stubRequest(method),
	addEventListener: () => () => {},
} as never;

const instancePill = (connected: boolean): ReactNode => (
	<InstanceButton
		rpc={rpc}
		connected={connected}
		daemonUrl="ws://192.168.1.20:8300?token=secret-1"
		hosts={hosts}
		onSwitchHost={() => {}}
		onRemoveHost={() => {}}
		onReconnect={() => {}}
		onOpenManager={() => {}}
		onOpenDisclaimer={() => {}}
	/>
);

const hosts = [
	{ id: "h1", label: "build-box", url: "ws://192.168.1.20:8300", token: "secret-1" },
	{ id: "h2", label: "laptop", url: "ws://127.0.0.1:9400" },
];

const header = (connected: boolean, sideCollapsed = false): ReactNode => (
	<GuiHeader
		store={null}
		rpc={rpc}
		sideCollapsed={sideCollapsed}
		onNewSession={() => {}}
		onOpenSettings={() => {}}
		onOpenSearch={() => {}}
		onGoBack={() => {}}
		onGoForward={() => {}}
		canGoBack={false}
		canGoForward
		terminalOpen={false}
		onToggleTerminal={() => {}}
		project={null}
		onAddProject={() => {}}
		sessions={[]}
		onSelectSession={() => {}}
		onRenameSession={() => {}}
		onOpenCollab={() => {}}
		onDeleteSession={async () => true}
		instanceControl={
			<InstanceButton
				rpc={rpc}
				connected={connected}
				daemonUrl="ws://192.168.1.20:8300?token=secret-1"
				hosts={hosts}
				onSwitchHost={() => {}}
				onRemoveHost={() => {}}
				onReconnect={() => {}}
				onOpenManager={() => {}}
				onOpenDisclaimer={() => {}}
			/>
		}
	/>
);

function pillGeometry(body: ParentNode) {
	const pill = body.querySelector<HTMLElement>('[data-header-trigger="instance"]');
	const title = body.querySelector<HTMLElement>('[data-header-trigger="switcher"]');
	const p = pill?.getBoundingClientRect();
	const t = title?.getBoundingClientRect();
	const back = body.querySelector<HTMLButtonElement>('[data-header-nav="back"]');
	const forward = body.querySelector<HTMLButtonElement>('[data-header-nav="forward"]');
	const capsule = body.querySelector<HTMLElement>('[data-header-trigger="command"]');
	const c = capsule?.getBoundingClientRect();
	const headerEl = body.querySelector<HTMLElement>(".gui-header");
	const headerTitleSpan = title?.querySelector<HTMLElement>(".gui-header-title-row > span");
	const titleStyle = headerTitleSpan ? getComputedStyle(headerTitleSpan) : null;
	return {
		headerH: headerEl ? Math.round(headerEl.getBoundingClientRect().height) : -1,
		headerTitleSize: titleStyle ? Number.parseFloat(titleStyle.fontSize) : -1,
		headerTitleWeight: titleStyle ? Number.parseInt(titleStyle.fontWeight, 10) : -1,
		pill: readElement(pill),
		pillBeforeTitle: Boolean(p && t && p.right <= t.left),
		overlap: Boolean(p && t && p.right > t.left && t.right > p.left),
		offline: pill?.classList.contains("gui-instance-btn--offline") ?? null,
		pillCount: countAll(body, '[data-header-trigger="instance"]'),
		// The leading cluster (hamburger row): arrows between hamburger and
		// pill, disabled at the stack end instead of dead-looking live ones.
		backDisabled: back?.disabled ?? null,
		forwardDisabled: forward?.disabled ?? null,
		arrowsInCluster: Boolean(
			body.querySelector(".gui-header-menu")?.contains(back) &&
				body.querySelector(".gui-header-menu")?.contains(forward),
		),
		pillInCluster: body.querySelector(".gui-header-menu")?.contains(pill) ?? false,
		capsule: readElement(capsule),
		capsuleAfterTitle: Boolean(c && t && c.left >= t.left),
	};
}

const scenarios = {
	"header-instance-pill": {
		// The pill lives in the fixed leading cluster now, outside the
		// header element's own box — capture the cluster.
		capture: ".gui-header-menu",
		async render(root: HTMLElement) {
			await mount(header(true), root);
		},
		async measure(body: ParentNode) {
			return { elements: measure(body, { pill: '[data-header-trigger="instance"]' }), ...pillGeometry(body) };
		},
		expect: {
			// The current-instance name, not the hardcoded local label: the
			// live endpoint carries `?token=`, the stored row does not.
			pill: { text: "build-box", "box.h": { min: 24, max: 32 }, "box.w": { min: 72 } },
			pillBeforeTitle: true,
			overlap: false,
			offline: false,
			pillCount: 1,
			backDisabled: true,
			forwardDisabled: false,
			arrowsInCluster: true,
			pillInCluster: true,
			capsuleAfterTitle: true,
			headerH: { min: 47, max: 49 },
			headerTitleSize: { min: 13, max: 15 },
			headerTitleWeight: { min: 499, max: 501 },
		},
	},
	"header-instance-offline": {
		capture: ".gui-header",
		async render(root: HTMLElement) {
			await mount(header(false), root);
		},
		async measure(body: ParentNode) {
			return { elements: measure(body, { pill: '[data-header-trigger="instance"]' }), ...pillGeometry(body) };
		},
		expect: {
			pill: { "box.h": { min: 24, max: 32 } },
			offline: true,
			pillCount: 1,
		},
	},
	"header-instance-collapsed": {
		// Sidebar folded: the spacer must carve the whole fixed cluster
		// (hamburger + arrows + pill) out of the chat column, or the
		// session title slides underneath the pill. This is the scenario
		// the floatRef double-attach bug broke silently.
		capture: ".gui-header",
		async render(root: HTMLElement) {
			await mount(header(true, true), root);
			await sleep(200);
		},
		async measure(body: ParentNode) {
			return { elements: measure(body, { pill: '[data-header-trigger="instance"]' }), ...pillGeometry(body) };
		},
		expect: {
			pill: { text: "build-box", "box.h": { min: 24, max: 32 } },
			pillBeforeTitle: true,
			overlap: false,
			pillInCluster: true,
		},
	},
	"settings-instance-pill": {
		// The chat header (pill included) hides with the chat keeper while
		// settings fills the column, so the settings drag strip carries its
		// own mount of the same pill — the bell precedent. The pill leads
		// the strip; the bell slot trails it.
		capture: ".gui-settings-drag",
		async render(root: HTMLElement) {
			await mount(
				<SettingsView
					rpc={settingsRpc}
					sessionId={null}
					settingsShell={{ providerEvent: null, onBack: () => {}, instanceControl: instancePill(true) }}
				/>,
				root,
			);
			// The drag-strip title appears only once the nav groups resolve;
			// poll for it instead of trusting a fixed sleep.
			for (let i = 0; i < 40; i++) {
				await sleep(100);
				if (root.querySelector(".gui-settings-drag-title")) break;
			}
			await sleep(200);
		},
		async measure(body: ParentNode) {
			const strip = body.querySelector<HTMLElement>(".gui-settings-drag");
			const pill = strip?.querySelector<HTMLElement>('[data-header-trigger="instance"]');
			const s = strip?.getBoundingClientRect();
			const p = pill?.getBoundingClientRect();
			const dragTitle = strip?.querySelector<HTMLElement>(".gui-settings-drag-title");
			const titleStyle = dragTitle ? getComputedStyle(dragTitle) : null;
			return {
				elements: measure(body, { pill: '[data-header-trigger="instance"]', strip: ".gui-settings-drag" }),
				insideStrip: Boolean(s && p && p.left >= s.left && p.right <= s.right && p.top >= s.top && p.bottom <= s.bottom),
				pillInStrip: strip?.contains(pill ?? null) ?? false,
				// Topbar parity with GuiHeader (h-12 = 48px row, session-title
				// voice 14px medium): the strip IS the header row while
				// settings fills the column, so it must measure like one.
				stripH: s ? Math.round(s.height) : -1,
				dragTitleSize: titleStyle ? Number.parseFloat(titleStyle.fontSize) : -1,
				dragTitleWeight: titleStyle ? Number.parseInt(titleStyle.fontWeight, 10) : -1,
			};
		},
		expect: {
			pill: { text: "build-box", "box.h": { min: 24, max: 32 } },
			insideStrip: true,
			pillInStrip: true,
			stripH: { min: 47, max: 49 },
			dragTitleSize: { min: 13, max: 15 },
			dragTitleWeight: { min: 499, max: 501 },
		},
	},
	"instance-menu-open": {
		// No capture element: the menu portals to <body>, and an element
		// screenshot of a fixed portal comes back blank under CDP clipping.
		// The measurements below carry the geometry/text contract.
		async render(root: HTMLElement) {
			await mount(header(true), root);
			body_query(root)?.click();
			await sleep(900);
		},
		async measure(body: ParentNode) {
			const menu = body.querySelector<HTMLElement>(".gui-instance-menu");
			const box = menu?.getBoundingClientRect();
			return {
				elements: { menu: readElement(menu) },
				// The menu drops below the pill inside the window: its right
				// edge must not spill past the viewport.
				insideViewport: Boolean(box && box.right <= window.innerWidth && box.top >= 0),
				hostRows: countAll(body, "[data-instance-host]"),
				removeButtons: countAll(body, "[data-instance-remove]"),
				// A stored secret must never paint, on any surface.
				leaksToken: (menu?.textContent ?? "").includes("secret-1"),
				mentionsBuildBox: (menu?.textContent ?? "").includes("build-box"),
			};
		},
		expect: {
			menu: { "box.w": { min: 240, max: 460 } },
			insideViewport: true,
			hostRows: 2,
			removeButtons: 2,
			leaksToken: false,
			mentionsBuildBox: true,
		},
	},
} satisfies Record<string, GuiScenario>;

function body_query(root: HTMLElement): HTMLButtonElement | null {
	return root.querySelector<HTMLButtonElement>('[data-header-trigger="instance"]');
}

export default scenarios;
