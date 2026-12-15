/**
 * Sidebar fold toggle vs modal overlays (#W306): the toggle button lives in
 * the keeper at z-overlay; a hand-rolled modal (the first-launch onboarding
 * primer, not built on DialogFrame) must mark the root modal-open so the
 * toggle — and any already-shown tooltip pill — hides under the scrim
 * instead of floating over the primer. The closed state asserts the
 * toggle is present and visible on the plain session surface.
 */
import type { RpcClient } from "@musepi/client-core";
import { DONE_KEY } from "@musepi/client-core/src/lib/onboarding";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import { SidebarToggleButton } from "@musepi/client-ui-sidebar/src/client/SidebarToggleButton";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep } from "../gui-probe-helpers";

const rpc = {
	request: async (method: string) => {
		if (method === "providers.list") return { oauth: [], api: [] };
		if (method === "settings.get") return {};
		return {};
	},
	addEventListener: () => () => {},
} as unknown as RpcClient;

function keeperScene() {
	return (
		<div style={{ position: "relative", width: 840, height: 640, background: "var(--color-background)" }}>
			<div className="gui-side-keeper" style={{ position: "relative", width: 300, height: 480 }}>
				<SidebarToggleButton
					collapsed={false}
					panelId="home"
					onToggle={() => {}}
					sessions={[]}
					selectedId={null}
					onSelectSession={() => {}}
					onNewSession={() => {}}
				/>
			</div>
			<OnboardingOverlay rpc={rpc} />
		</div>
	);
}

function toggleState(body: ParentNode) {
	const toggle = body.querySelector<HTMLElement>(".gui-sidebar-toggle");
	const style = toggle ? getComputedStyle(toggle) : null;
	// Keyboard reachability: focusing the toggle must paint a visible ring
	// (native button, tabbable, aria-expanded/controls already pinned by
	// the unit test — this is the visual half).
	if (toggle && style?.visibility === "visible") toggle.focus();
	const focusStyle = toggle ? getComputedStyle(toggle) : null;
	return {
		toggleCount: toggle ? 1 : 0,
		toggleVisibility: style?.visibility ?? "",
		toggleDisplay: style?.display ?? "",
		modalMarked: document.documentElement.dataset.guiModalOpen === "true" ? 1 : 0,
		overlayPresent: countAll(body, ".gui-onboarding-backdrop"),
		focusOutlineWidth: focusStyle?.outlineWidth ?? "",
	};
}

export default {
	"sidebar-toggle-under-onboarding": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.removeItem(DONE_KEY);
			await mount(keeperScene(), root);
			await sleep(500);
			return undefined;
		},
		measure: toggleState,
		expect: {
			toggleCount: 1,
			toggleVisibility: "hidden",
			modalMarked: 1,
			overlayPresent: 1,
		},
	},
	"sidebar-toggle-on-session-surface": {
		capture: "viewport",
		async render(root: HTMLElement) {
			localStorage.setItem(DONE_KEY, "1");
			await mount(keeperScene(), root);
			await sleep(400);
			return undefined;
		},
		measure: toggleState,
		expect: {
			toggleCount: 1,
			toggleVisibility: "visible",
			modalMarked: 0,
			overlayPresent: 0,
			focusOutlineWidth: "2px",
		},
	},
} satisfies Record<string, GuiScenario>;
