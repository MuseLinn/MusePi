import type { RemoteHost } from "@musepi/client-core/src/lib/remote-hosts";
import { InstanceButton } from "@musepi/client-ui-connection/src/client/InstanceButton";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
/**
 * W578 — top-bar control shapes/baseline + instance menu hierarchy.
 *
 * Covers:
 *  - secondary top-bar controls (hamburger, history arrows, instance pill)
 *    share one 28px / 8px-radius lightweight recipe, vertically centred on
 *    the 48px header band; the command capsule keeps its full-pill glass;
 *  - the instance menu's first screen keeps this computer / remote switch
 *    rows / add-remote one click away, with diagnostics folded behind the
 *    connection-details disclosure and process actions in a separated group;
 *  - diagnostics expands on demand; long host lists scroll inside a bounded
 *    276px / ≤560px menu, keeping the danger group reachable;
 *  - a high-contrast probe backdrop sits behind the menu so its 92% L2
 *    surface can be checked visually for text show-through.
 */
import type { ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, readElement, sleep } from "../gui-probe-helpers";

// The reachability probe opens a real WebSocket per saved host; in the probe
// page a deterministic in-page socket answers instead of hitting the network
// (and does not print console connection errors into the run).
(globalThis as unknown as { WebSocket: unknown }).WebSocket = class {
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	constructor(_url: string) {
		setTimeout(() => this.onopen?.(), 0);
	}
	close(): void {}
};

const rpc = {
	request: async (method: string) => {
		if (method === "system.meta") return { version: "1.2.3", musepiVersion: "1.2.3" };
		if (method === "remote.hosts") return { hosts: [], sshfs: true };
		return {};
	},
	addEventListener: () => () => {},
} as never;

const HOSTS: RemoteHost[] = [
	{ id: "h1", label: "build-box", url: "ws://192.168.1.20:8300", token: "secret-1" },
	{ id: "h2", label: "laptop", url: "ws://127.0.0.1:9400" },
];

const LONG_HOSTS: RemoteHost[] = Array.from({ length: 10 }, (_, i) => ({
	id: `h${i + 1}`,
	label: `render-node-${i + 1}`,
	url: `ws://192.168.1.${20 + i}:${8300 + i}`,
}));

function Stage({ hosts }: { hosts: RemoteHost[] }): ReactNode {
	return (
		<div className="gui-main" style={{ position: "fixed", inset: 0, width: "auto", height: "auto" }}>
			{/* High-contrast content directly behind the menu's drop area: if the
			 * L2 surface were still 74% translucent, these stripes would read
			 * through the diagnostic/rows text. */}
			<div
				aria-hidden="true"
				style={{
					position: "absolute",
					left: 80,
					top: 70,
					width: 440,
					height: 560,
					padding: 10,
					fontSize: 12,
					lineHeight: "16px",
					color: "#111",
					background: "repeating-linear-gradient(45deg, #111 0 10px, #ffe45c 10px 20px)",
				}}
			>
				probe backdrop · probe backdrop · probe backdrop · probe backdrop · probe backdrop · probe backdrop · probe
				backdrop · probe backdrop · probe backdrop · probe backdrop · probe backdrop · probe backdrop · probe
				backdrop · probe backdrop · probe backdrop · probe backdrop
			</div>
			<div aria-hidden="true" style={{ width: 308, flexShrink: 0 }} />
			<GuiHeader
				store={null}
				rpc={rpc}
				sideCollapsed={false}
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
						connected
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
		</div>
	);
}

function round1(value: number): number {
	return Math.round(value * 10) / 10;
}

function centerY(el: Element | null): number | null {
	if (!el) return null;
	const box = el.getBoundingClientRect();
	return round1(box.top + box.height / 2);
}

function alphaOf(color: string): number {
	const slash = color.match(/\/\s*([\d.]+)\s*\)/);
	if (slash) return Number(slash[1]);
	const rgba = color.match(/rgba\([^)]*,\s*([\d.]+)\s*\)/);
	if (rgba) return Number(rgba[1]);
	if (color === "transparent") return 0;
	return 1;
}

function topbarGeometry(body: ParentNode) {
	const pill = body.querySelector<HTMLElement>('[data-header-trigger="instance"]');
	const capsule = body.querySelector<HTMLElement>('[data-header-trigger="command"]');
	const menuBtn = body.querySelector<HTMLElement>('[data-header-trigger="menu"]');
	const header = body.querySelector<HTMLElement>(".gui-header");
	const pillBox = pill?.getBoundingClientRect();
	const capsuleBox = capsule?.getBoundingClientRect();
	const menuBox = menuBtn?.getBoundingClientRect();
	const headerBox = header?.getBoundingClientRect();
	const pillStyle = pill ? getComputedStyle(pill) : null;
	const capsuleStyle = capsule ? getComputedStyle(capsule) : null;
	const menuStyle = menuBtn ? getComputedStyle(menuBtn) : null;
	return {
		pill: readElement(pill),
		capsule: readElement(capsule),
		menuBtn: readElement(menuBtn),
		headerH: headerBox ? Math.round(headerBox.height) : -1,
		pillH: pillBox ? round1(pillBox.height) : -1,
		capsuleH: capsuleBox ? round1(capsuleBox.height) : -1,
		menuBtnH: menuBox ? round1(menuBox.height) : -1,
		pillW: pillBox ? round1(pillBox.width) : -1,
		pillTop: pillBox ? round1(pillBox.top) : -1,
		capsuleTop: capsuleBox ? round1(capsuleBox.top) : -1,
		menuBtnTop: menuBox ? round1(menuBox.top) : -1,
		pillCapsuleTopDelta: pillBox && capsuleBox ? round1(pillBox.top - capsuleBox.top) : -1,
		pillCenterY: centerY(pill),
		capsuleCenterY: centerY(capsule),
		menuBtnCenterY: centerY(menuBtn),
		headerCenterY: headerBox ? round1(headerBox.top + headerBox.height / 2) : -1,
		pillCenterVsHeader:
			pillBox && headerBox ? round1(pillBox.top + pillBox.height / 2 - (headerBox.top + headerBox.height / 2)) : -1,
		capsuleCenterVsHeader:
			capsuleBox && headerBox
				? round1(capsuleBox.top + capsuleBox.height / 2 - (headerBox.top + headerBox.height / 2))
				: -1,
		pillRadius: pillStyle?.borderRadius ?? "",
		capsuleRadius: capsuleStyle?.borderRadius ?? "",
		menuBtnRadius: menuStyle?.borderRadius ?? "",
		pillBg: pillStyle?.backgroundColor ?? "",
		capsuleBg: capsuleStyle?.backgroundColor ?? "",
		menuBtnBg: menuStyle?.backgroundColor ?? "",
		pillExpanded: pill?.getAttribute("aria-expanded") ?? null,
	};
}

async function openMenu(): Promise<HTMLElement> {
	const trigger = document.querySelector<HTMLButtonElement>('[data-header-trigger="instance"]');
	if (!trigger) throw new Error("instance pill missing");
	trigger.click();
	for (let i = 0; i < 30; i++) {
		await sleep(40);
		const menu = document.querySelector<HTMLElement>(".gui-instance-menu");
		if (menu && menu.classList.contains("gui-menu-popup--entered")) return menu;
	}
	throw new Error("instance menu did not open");
}

/** Resolve the menu's own authored surface opacity through Chromium's
 * color-mix evaluation on a bare `.gui-instance-menu` probe node. The painted
 * popup may instead wear the platform's reduced-transparency / win32 solid
 * fallback (also ≥ 0.9), so the two are measured separately. */
function resolvedMenuRuleColor(): { ruleBg: string; ruleBgAlpha: number } {
	const node = document.createElement("div");
	node.className = "gui-instance-menu";
	node.style.cssText = "position:fixed;left:-9999px;top:0;width:10px;height:10px;visibility:hidden";
	document.body.appendChild(node);
	const bg = getComputedStyle(node).backgroundColor;
	node.remove();
	return { ruleBg: bg, ruleBgAlpha: alphaOf(bg) };
}

function menuGeometry(body: ParentNode) {
	const { ruleBg, ruleBgAlpha } = resolvedMenuRuleColor();
	const menu = body.querySelector<HTMLElement>(".gui-instance-menu");
	const scroller = body.querySelector<HTMLElement>(".gui-instance-menu-scroll");
	const box = menu?.getBoundingClientRect();
	const style = scroller ? getComputedStyle(scroller) : null;
	const collapse = menu?.querySelector<HTMLElement>(".gui-instance-diag .gui-collapse");
	const collapseBox = collapse?.getBoundingClientRect();
	const diagBody = menu?.querySelector<HTMLElement>("[data-instance-diagnostics]");
	const toggle = menu?.querySelector<HTMLButtonElement>(".gui-instance-diag-summary");
	const danger = menu?.querySelector<HTMLElement>("[data-instance-danger]");
	const local = menu?.querySelector<HTMLElement>("[data-instance-local]");
	const hosts = menu?.querySelector<HTMLElement>(".gui-instance-hosts");
	const add = menu?.querySelector<HTMLElement>("[data-instance-add]");
	const hostRows = [...(menu?.querySelectorAll<HTMLElement>("[data-instance-host]") ?? [])];
	const lastHost = hostRows.at(-1);
	const diagBox = diagBody?.getBoundingClientRect();
	const dangerBox = danger?.getBoundingClientRect();
	const addBox = add?.getBoundingClientRect();
	const lastHostBox = lastHost?.getBoundingClientRect();
	const reconnect = [...(menu?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(b =>
		(b.textContent ?? "").includes("重新连接"),
	);
	const reconnectBox = reconnect?.getBoundingClientRect();
	const order = (a: Element | null | undefined, b: Element | null | undefined): boolean =>
		Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
	const dangerStyle = danger ? getComputedStyle(danger) : null;
	return {
		menu: readElement(menu),
		menuWidth: box ? round1(box.width) : -1,
		menuHeight: box ? round1(box.height) : -1,
		menuTop: box ? round1(box.top) : -1,
		menuBottom: box ? round1(box.bottom) : -1,
		menuRight: box ? round1(box.right) : -1,
		insideViewport: Boolean(
			box && box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight,
		),
		menuOverflowY: style?.overflowY ?? "",
		menuMaxHeight: style?.maxHeight ?? "",
		menuMaxHeightPx: Number.parseFloat(style?.maxHeight ?? "0"),
		menuBg: menu ? getComputedStyle(menu).backgroundColor : "",
		menuBgAlpha: menu ? alphaOf(getComputedStyle(menu).backgroundColor) : 0,
		ruleBg,
		ruleBgAlpha,
		scrollTop: scroller?.scrollTop ?? -1,
		scrollHeight: scroller?.scrollHeight ?? -1,
		clientHeight: scroller?.clientHeight ?? -1,
		scrollable: Boolean(scroller && scroller.scrollHeight > scroller.clientHeight + 1),
		diagExpanded: toggle?.getAttribute("aria-expanded") ?? null,
		diagCollapseHidden: collapse?.getAttribute("aria-hidden") ?? null,
		diagHeight: collapseBox ? round1(collapseBox.height) : -1,
		diagText: diagBody?.textContent ?? "",
		diagHasEndpoint: (diagBody?.textContent ?? "").includes("192.168.1.20:8300"),
		diagHasLatencyMs: /\d+\s*ms/.test(diagBody?.textContent ?? ""),
		diagHasVersion: (diagBody?.textContent ?? "").includes("1.2.3"),
		diagHasBrowserBridge: (diagBody?.textContent ?? "").includes("浏览器桥"),
		localBeforeDiag: order(local, menu?.querySelector(".gui-instance-diag")),
		diagBeforeHosts: order(menu?.querySelector(".gui-instance-diag"), hosts),
		hostsBeforeAdd: order(hosts, add),
		addBeforeDanger: order(add, danger),
		hostRows: countAll(menu ?? body, "[data-instance-host]"),
		removeButtons: countAll(menu ?? body, "[data-instance-remove]"),
		addVisible: Boolean(addBox && box && addBox.top >= box.top && addBox.bottom <= box.bottom),
		addTop: addBox ? round1(addBox.top) : -1,
		firstHostTop: hostRows[0] ? round1(hostRows[0].getBoundingClientRect().top) : -1,
		lastHostBottom: lastHostBox ? round1(lastHostBox.bottom) : -1,
		dangerRows: countAll(menu ?? body, "[data-instance-process-action]"),
		dangerLabel: danger?.querySelector(".gui-instance-section-label")?.textContent?.trim() ?? "",
		dangerTop: dangerBox ? round1(dangerBox.top) : -1,
		dangerBottom: dangerBox ? round1(dangerBox.bottom) : -1,
		dangerVisibleInViewport: Boolean(dangerBox && box && dangerBox.top >= box.top && dangerBox.bottom <= box.bottom),
		dangerBorderTop: dangerStyle?.borderTopWidth ?? "",
		reconnectBottom: reconnectBox ? round1(reconnectBox.bottom) : -1,
		dangerGapAfterReconnect: reconnectBox && dangerBox ? round1(dangerBox.top - reconnectBox.bottom) : -1,
		dangerContainsQuit: Boolean(danger?.querySelector('[data-instance-process-action="quit-app"]')),
		leaksToken: (menu?.textContent ?? "").includes("secret-1"),
		hostRowsOutsideDanger: hostRows.every(row => !danger?.contains(row)),
	};
}

const topbar = {
	"w578-topbar-controls": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<Stage hosts={HOSTS} />, root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return topbarGeometry(body);
		},
		expect: {
			headerH: { min: 47, max: 49 },
			pillTop: { min: 9, max: 11 },
			capsuleTop: { min: 9, max: 11 },
			menuBtnTop: { min: 9, max: 11 },
			pillCapsuleTopDelta: { min: -0.5, max: 0.5 },
			pillRadius: "8px",
			menuBtnRadius: "8px",
			capsuleRadius: "9999px",
			pillExpanded: "false",
			pillH: { min: 27, max: 29 },
			capsuleH: { min: 27, max: 29 },
			menuBtnH: { min: 27, max: 29 },
			pillW: { min: 90 },
			pillCenterVsHeader: { min: -1, max: 1 },
			capsuleCenterVsHeader: { min: -1, max: 1 },
		},
	},
	"w578-menu-open": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<Stage hosts={HOSTS} />, root);
			await sleep(300);
			await openMenu();
			await sleep(250);
		},
		async measure(body: ParentNode) {
			return { ...topbarGeometry(body), ...menuGeometry(body) };
		},
		expect: {
			pillExpanded: "true",
			diagExpanded: "false",
			diagCollapseHidden: "true",
			diagHeight: { min: 0, max: 1 },
			localBeforeDiag: true,
			diagBeforeHosts: true,
			hostsBeforeAdd: true,
			addBeforeDanger: true,
			hostRows: 2,
			removeButtons: 2,
			addVisible: true,
			dangerRows: 2,
			dangerLabel: "进程操作",
			dangerBorderTop: "1px",
			dangerGapAfterReconnect: { min: 4 },
			dangerContainsQuit: true,
			hostRowsOutsideDanger: true,
			insideViewport: true,
			menuWidth: { min: 260, max: 280 },
			menuBgAlpha: { min: 0.9 },
			ruleBgAlpha: { min: 0.9, max: 0.95 },
			menuOverflowY: "auto",
			menuMaxHeightPx: { min: 400, max: 560 },
			leaksToken: false,
		},
	},
	"w578-menu-diagnostics-expanded": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<Stage hosts={HOSTS} />, root);
			await sleep(300);
			await openMenu();
			const toggle = document.querySelector<HTMLButtonElement>(".gui-instance-diag-summary");
			if (!toggle) throw new Error("diagnostics summary missing");
			toggle.click();
			await sleep(500);
		},
		async measure(body: ParentNode) {
			return menuGeometry(body);
		},
		expect: {
			diagExpanded: "true",
			diagCollapseHidden: "false",
			diagHeight: { min: 60 },
			diagHasEndpoint: true,
			diagHasLatencyMs: true,
			diagHasVersion: true,
			diagHasBrowserBridge: true,
			insideViewport: true,
			menuBgAlpha: { min: 0.9 },
			leaksToken: false,
		},
	},
	"w578-menu-long-list": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<Stage hosts={LONG_HOSTS} />, root);
			await sleep(300);
			await openMenu();
			await sleep(250);
		},
		async measure(body: ParentNode) {
			return menuGeometry(body);
		},
		expect: {
			hostRows: 10,
			scrollable: true,
			insideViewport: true,
			addBeforeDanger: true,
			menuBgAlpha: { min: 0.9 },
			leaksToken: false,
		},
	},
	"w578-menu-danger-scrolled": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(<Stage hosts={LONG_HOSTS} />, root);
			await sleep(300);
			const menu = await openMenu();
			const scroller = menu.querySelector<HTMLElement>(".gui-instance-menu-scroll");
			if (!scroller) throw new Error("instance menu scroller missing");
			scroller.scrollTop = scroller.scrollHeight;
			await sleep(250);
		},
		async measure(body: ParentNode) {
			return menuGeometry(body);
		},
		expect: {
			hostRows: 10,
			scrollable: true,
			scrollTop: { min: 100 },
			dangerVisibleInViewport: true,
			dangerRows: 2,
			dangerContainsQuit: true,
			dangerBorderTop: "1px",
			dangerGapAfterReconnect: { min: 4 },
			addBeforeDanger: true,
			hostRowsOutsideDanger: true,
			hostsBeforeAdd: true,
			insideViewport: true,
			menuBgAlpha: { min: 0.9 },
			leaksToken: false,
		},
	},
	"w578-menu-translucent-surface": {
		// macOS/Linux (and the in-app glass path) do not take the win32 solid
		// fallback in overlay-fallback.css; here the 92% source opacity is the
		// actual painted surface over the high-contrast backdrop.
		capture: "viewport",
		async render(root: HTMLElement) {
			document.documentElement.setAttribute("data-platform", "darwin");
			await mount(<Stage hosts={HOSTS} />, root);
			await sleep(300);
			await openMenu();
			await sleep(250);
		},
		async measure(body: ParentNode) {
			return menuGeometry(body);
		},
		expect: {
			menuBgAlpha: { min: 0.9 },
			ruleBgAlpha: { min: 0.9, max: 0.95 },
			menuWidth: { min: 260, max: 280 },
			insideViewport: true,
			hostRows: 2,
			dangerRows: 2,
			diagExpanded: "false",
			leaksToken: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default topbar;
