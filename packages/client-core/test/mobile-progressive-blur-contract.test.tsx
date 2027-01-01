import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../..");
const MOBILE_CSS = readFileSync(join(ROOT, "packages/client-core/src/styles/mobile.css"), "utf8");
const MOBILE_SPLIT_CSS = readFileSync(join(ROOT, "packages/client-core/src/styles/mobile-split.css"), "utf8");
const MOBILE_SETTINGS_SPLIT_CSS = readFileSync(
	join(ROOT, "packages/client-core/src/styles/mobile-settings-split.css"),
	"utf8",
);
const SHELL_CSS = readFileSync(join(ROOT, "packages/client-core/src/components/shell/shell.css"), "utf8");
const CONNECT_TSX = readFileSync(join(ROOT, "packages/client-core/src/components/shell/ConnectScreen.tsx"), "utf8");
const SETTINGS_TSX = readFileSync(join(ROOT, "packages/client-core/src/components/shell/MobileSettings.tsx"), "utf8");
const ADAPTIVE_SHEET_TSX = readFileSync(
	join(ROOT, "packages/client-core/src/components/shell/AdaptiveModalSheet.tsx"),
	"utf8",
);
const SESSIONS_SHEET_TSX = readFileSync(
	join(ROOT, "packages/client-core/src/components/shell/SessionsSheet.tsx"),
	"utf8",
);
const SPLIT_SIDEBAR_TSX = readFileSync(
	join(ROOT, "packages/client-core/src/components/shell/MobileSplitSidebar.tsx"),
	"utf8",
);
const TRANSCRIPT_TSX = readFileSync(
	join(ROOT, "packages/client-core/src/components/transcript/Transcript.tsx"),
	"utf8",
);
const VIEWPORT_EDGE_BLUR_TSX = readFileSync(
	join(ROOT, "packages/client-core/src/components/shell/MobileViewportEdgeBlur.tsx"),
	"utf8",
);

describe("mobile progressive scroll-edge blur contracts", () => {
	test("reuses ScrollEdgeBlur primitive across all mobile scrollable surfaces", () => {
		for (const src of [CONNECT_TSX, SETTINGS_TSX, ADAPTIVE_SHEET_TSX, SESSIONS_SHEET_TSX, SPLIT_SIDEBAR_TSX]) {
			expect(src).toContain("ScrollEdgeBlur");
			expect(src).toContain("gui-scroll-frame");
		}
		expect(CONNECT_TSX).toContain("sh-connect-frame gui-scroll-frame");
		expect(ADAPTIVE_SHEET_TSX).toContain("ams-body-frame gui-scroll-frame");
		expect(SESSIONS_SHEET_TSX).toContain("ss-list-frame gui-scroll-frame");
		expect(SPLIT_SIDEBAR_TSX).toContain("ms-session-scroll-frame gui-scroll-frame");
		expect(SETTINGS_TSX).toContain("ms-settings-master-frame gui-scroll-frame");
		expect(SETTINGS_TSX).toContain("ms-settings-detail-frame gui-scroll-frame");
	});

	test("uses portaled MobileViewportEdgeBlur for externally owned mobile scrollers", () => {
		expect(VIEWPORT_EDGE_BLUR_TSX).toContain("createPortal(");
		expect(VIEWPORT_EDGE_BLUR_TSX).toContain("ScrollEdgeBlur");
		expect(VIEWPORT_EDGE_BLUR_TSX).toContain("isHarmonyShell()");
		expect(SETTINGS_TSX).toContain("<MobileViewportEdgeBlur");
		expect(SETTINGS_TSX).toContain('selector=".sh-tab-page, .sh-panel"');
		expect(TRANSCRIPT_TSX).toContain("<MobileViewportEdgeBlur");
		expect(TRANSCRIPT_TSX).toContain('.sh-app[data-surface="mobile"]');
	});

	test("defines progressive blur frame styles and suppresses double-blur on HarmonyOS", () => {
		expect(MOBILE_CSS).toContain(".sh-connect-frame");
		expect(MOBILE_CSS).toContain(".sh-mobile-edge-blur-host");
		expect(MOBILE_CSS).toContain('html[data-native-modal-open="true"] .gui-edge-blur-layer');
		expect(MOBILE_CSS).toContain("html.sh-native-chrome .sh-mobile-edge-blur-host");
		expect(MOBILE_CSS).toContain("html.sh-native-chrome .gui-edge-blur-layer");
		expect(MOBILE_CSS).toContain("html.sh-ime-open .sh-connect-frame");
		expect(MOBILE_CSS).toContain("html.sh-ime-open .sh-mobile-edge-blur-host");
		expect(MOBILE_SPLIT_CSS).toContain(".ams-body-frame");
		expect(MOBILE_SPLIT_CSS).toContain(".ms-session-scroll-frame");
		expect(MOBILE_SETTINGS_SPLIT_CSS).toContain(".ms-settings-master-frame");
		expect(MOBILE_SETTINGS_SPLIT_CSS).toContain(".ms-settings-detail-frame");
		expect(SHELL_CSS).toContain(".ss-list-frame");
	});

	test("keeps .sh-panel free of backdrop-filter alongside mask-image", () => {
		const panelBlocks = [...SHELL_CSS.matchAll(/\.sh-panel\s*\{([^}]*)\}/g)].map(m => m[1]!);
		for (const block of panelBlocks) {
			expect(block).not.toContain("backdrop-filter");
		}
	});

	test("keeps mobile pill segmented thumbs concentric and HarmonyOS composer full-width", () => {
		const tabbarThumb = /\.sh-has-tabbar\s+\.gui-seg-thumb\s*\{([^}]*)\}/.exec(SHELL_CSS)?.[1] ?? "";
		expect(tabbarThumb).not.toBe("");
		expect(tabbarThumb).not.toContain("border-radius: var(--radius-lg)");

		const harmonyIndex = readFileSync(join(ROOT, "apps/harmony/entry/src/main/ets/pages/Index.ets"), "utf8");
		expect(harmonyIndex).not.toContain("tabRowOpen");
		const moreMenu = /headerMoreMenu\(\)\s*\{[\s\S]{0,2000}header_leave_session/.exec(harmonyIndex)?.[0] ?? "";
		expect(moreMenu).toContain("app.string.tab_connect");
	});

	test("uses shared Button primitive for SessionsSheet and MobileSplitSidebar footers", () => {
		expect(SESSIONS_SHEET_TSX).toContain("Button,");
		expect(SESSIONS_SHEET_TSX).toContain("sh-has-tabbar");
		expect(SESSIONS_SHEET_TSX).toContain("knownProjects.length > 1");
		expect(SESSIONS_SHEET_TSX).not.toContain("ss-footer-project-btn");
		expect(SPLIT_SIDEBAR_TSX).toContain("Button,");
		expect(SPLIT_SIDEBAR_TSX).toContain("knownProjects.length > 1");
		expect(SPLIT_SIDEBAR_TSX).not.toContain("ms-search-toggle");
	});
});
