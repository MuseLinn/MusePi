import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const ENTRY_ETS = join(HARMONY, "entry/src/main/ets");
const INDEX = readFileSync(join(ENTRY_ETS, "pages/Index.ets"), "utf8");
const SETTINGS = readFileSync(join(ENTRY_ETS, "components/MuseSettings.ets"), "utf8");
const LAN_SRC = readFileSync(join(ENTRY_ETS, "common/lan-discovery.ets"), "utf8");
const WIDGET_CARD = readFileSync(join(ENTRY_ETS, "form/widget_card.ets"), "utf8");
const FORM_ABILITY = readFileSync(join(ENTRY_ETS, "form/EntryFormAbility.ets"), "utf8");
const ENTRY_ABILITY = readFileSync(join(ENTRY_ETS, "entryability/EntryAbility.ets"), "utf8");
const BASE_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/base/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };
const EN_STRINGS = JSON.parse(
	readFileSync(join(HARMONY, "entry/src/main/resources/en_US/element/string.json"), "utf8"),
) as { string: Array<{ name: string; value: string }> };

function stripImportsAndExports(src: string): string {
	return src.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, "").replace(/^export\s+(default\s+)?/gm, "");
}

interface NearbyLanHost {
	name: string | null;
	address: string;
	pairPort: number;
	lastSeenAt: number;
}

interface LanHelpers {
	LAN_BEACON_PORT: number;
	LAN_HOST_STALE_TTL_MS: number;
	upsertLanHost(hosts: NearbyLanHost[], incoming: NearbyLanHost): NearbyLanHost[];
	pruneStaleLanHosts(hosts: NearbyLanHost[], nowMs?: number, ttlMs?: number): NearbyLanHost[];
	formatLanHostEndpoint(host: NearbyLanHost): string;
}

function loadLanHelpers(): LanHelpers {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(stripImportsAndExports(LAN_SRC));
	const factory = new Function(
		"socket",
		"hilog",
		"util",
		`${js}\nreturn { LAN_BEACON_PORT, LAN_HOST_STALE_TTL_MS, upsertLanHost, pruneStaleLanHosts, formatLanHostEndpoint };`,
	) as (...args: unknown[]) => LanHelpers;
	return factory({}, { warn: () => {} }, { TextDecoder: { create: () => ({ decodeToString: () => "" }) } });
}

interface Wave13IndexHelpers {
	parseIdListPref(raw: string): string[];
	toggleIdInList(list: string[], id: string): string[];
	parseAliasMapPref(raw: string): Record<string, string>;
	matchesHostFilter(rowHost: string | undefined, activeHost: string, filter: string): boolean;
	computeLiveViewProgress(stepCount: number, stopped: boolean): number;
	formatLiveViewElapsed(elapsedMs: number): string;
	truncateLiveViewText(text: string, maxLen: number): string;
	resolveLiveViewPhaseVisual(
		phase: string,
		stopped: boolean,
	): { phase: string; progressColor: string; capsuleBg: string; isMute: boolean; deepLinkUri: string };
}

function loadIndexWave13Helpers(): Wave13IndexHelpers {
	const start = INDEX.indexOf("function parseIdListPref(");
	const end = INDEX.indexOf("/**\n * One section of the session list.", start);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);
	const snippet = INDEX.slice(start, end);
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(snippet);
	const factory = new Function(
		`${js}\nreturn { parseIdListPref, toggleIdInList, parseAliasMapPref, matchesHostFilter, computeLiveViewProgress, formatLiveViewElapsed, truncateLiveViewText, resolveLiveViewPhaseVisual };`,
	) as () => Wave13IndexHelpers;
	return factory();
}

const lanHelpers = loadLanHelpers();
const indexHelpers = loadIndexWave13Helpers();

describe("Wave-13 Stream 13C: Wide Side Rail Settings Pinned at Bottom", () => {
	test("sideRail groups Connect & Chat at top, inserts Blank(), and anchors Settings at bottom", () => {
		const start = INDEX.indexOf("sideRail() {");
		const end = INDEX.indexOf("\n\t@Builder\n\tsideRailItem(", start);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const block = INDEX.slice(start, end);

		const idxConnect = block.indexOf("app.string.tab_connect");
		const idxChat = block.indexOf("app.string.tab_chat");
		const idxBlank = block.indexOf("Blank()");
		const idxSettings = block.indexOf("app.string.tab_settings");

		expect(idxConnect).toBeGreaterThan(-1);
		expect(idxChat).toBeGreaterThan(idxConnect);
		expect(idxBlank).toBeGreaterThan(idxChat);
		expect(idxSettings).toBeGreaterThan(idxBlank);
	});
});

describe("Wave-13 Stream 13C: Session Device Filter + Native Swipe Actions & Long-Press Context Menu", () => {
	test("pure helpers handle pinned session IDs, custom aliases, and device/host filtering", () => {
		expect(indexHelpers.parseIdListPref('["s1","s2","s1",""]')).toEqual(["s1", "s2"]);
		expect(indexHelpers.parseIdListPref("bad-json")).toEqual([]);
		expect(indexHelpers.toggleIdInList(["s1"], "s2")).toEqual(["s2", "s1"]);
		expect(indexHelpers.toggleIdInList(["s2", "s1"], "s2")).toEqual(["s1"]);

		expect(indexHelpers.parseAliasMapPref('{"s1":" Auth Fix ","empty":"   "}')).toEqual({ s1: "Auth Fix" });
		expect(indexHelpers.matchesHostFilter("Mac Studio", "Mac Studio", "all")).toBe(true);
		expect(indexHelpers.matchesHostFilter("Mac Studio", "Other", "mac studio")).toBe(true);
		expect(indexHelpers.matchesHostFilter(undefined, "Workstation", "Workstation")).toBe(true);
		expect(indexHelpers.matchesHostFilter("Box A", "Box A", "Box B")).toBe(false);
	});

	test("sessionPane and sessionsSheetBody include Device Filter Pill and LongPress bindContextMenu; swipeAction (Pin + Delete) lives in the sheet", () => {
		expect(INDEX).toContain("sessionDeviceFilterPill()");
		expect(INDEX).toContain("deviceFilterMenu()");
		expect(INDEX).toContain("app.string.sessions_filter_all_devices");
		expect(INDEX).toContain("app.string.sessions_manage_hosts");

		const paneStart = INDEX.indexOf("sessionPane() {");
		const paneEnd = INDEX.indexOf("private listPaneWidth()", paneStart);
		const paneBlock = INDEX.slice(paneStart, paneEnd);
		expect(paneBlock).toContain("this.sessionDeviceFilterPill()");
		expect(paneBlock).toContain(".bindContextMenu(this.sessionContextMenu(row), ResponseType.LongPress");
		expect(paneBlock).toContain("triggerHaptic('impact')");

		const sheetStart = INDEX.indexOf("sessionsSheetBody() {");
		const sheetEnd = INDEX.indexOf("private primaryTextColor()", sheetStart);
		const sheetBlock = INDEX.slice(sheetStart, sheetEnd);
		expect(sheetBlock).toContain("this.sessionDeviceFilterPill()");
		expect(sheetBlock).toContain(".swipeAction({");
		expect(sheetBlock).toContain("this.sessionSwipeStart(row)");
		expect(sheetBlock).toContain("this.sessionSwipeEnd(row)");
		expect(sheetBlock).toContain(".bindContextMenu(this.sessionContextMenu(row), ResponseType.LongPress");
		expect(sheetBlock).toContain("triggerHaptic('impact')");

		const ctxStart = INDEX.indexOf("sessionContextMenu(row: HarmonySessionRow)");
		const ctxEnd = INDEX.indexOf("renameModalOverlay()", ctxStart);
		const ctxBlock = INDEX.slice(ctxStart, ctxEnd);
		expect(ctxBlock).toContain("app.string.sessions_action_pin");
		expect(ctxBlock).toContain("app.string.sessions_action_unpin");
		expect(ctxBlock).toContain("app.string.sessions_action_rename");
		expect(ctxBlock).toContain("app.string.sessions_action_fork");
		expect(ctxBlock).toContain("app.string.sessions_delete");
	});
});

describe("Wave-13 Stream 13C: Always-Visible Near-Field LAN Auto-Discovery & Multi-Instance Host Manager", () => {
	test("lan-discovery pure helpers upsert by IP, prune stale beacons, and format endpoints", () => {
		expect(lanHelpers.LAN_BEACON_PORT).toBe(47653);
		const initial: NearbyLanHost[] = [{ name: "DevBox", address: "192.168.1.10", pairPort: 8301, lastSeenAt: 1000 }];
		const updated = lanHelpers.upsertLanHost(initial, {
			name: "DevBox Pro",
			address: "192.168.1.10",
			pairPort: 8301,
			lastSeenAt: 5000,
		});
		expect(updated).toHaveLength(1);
		expect(updated[0]?.name).toBe("DevBox Pro");
		expect(updated[0]?.lastSeenAt).toBe(5000);

		const two = lanHelpers.upsertLanHost(updated, {
			name: "Studio",
			address: "192.168.1.22",
			pairPort: 8302,
			lastSeenAt: 40000,
		});
		expect(two).toHaveLength(2);
		expect(lanHelpers.formatLanHostEndpoint(two[1]!)).toBe("192.168.1.22:8302");

		const pruned = lanHelpers.pruneStaleLanHosts(two, 45000, 30000);
		expect(pruned).toHaveLength(1);
		expect(pruned[0]?.address).toBe("192.168.1.22");
	});

	test("Connect screen always renders Near-Field LAN Auto-Discovery and Multi-Instance Host Manager with >=48vp targets", () => {
		const connectStart = INDEX.indexOf("connectRow() {");
		const connectEnd = INDEX.indexOf("connectLocalRuntimeCard()", connectStart);
		const connectBlock = INDEX.slice(connectStart, connectEnd);
		// Must NOT gate connectNearbyLanCard or connectComputers behind length > 0
		expect(connectBlock).not.toContain(
			"if (this.nearbyHosts.length > 0) {\n\t\t\t\t\t\t\tthis.connectNearbyLanCard()",
		);
		expect(connectBlock).not.toContain("if (this.connectHosts.length > 0) {\n\t\t\t\t\t\t\tthis.connectComputers()");
		expect(connectBlock).toContain("this.connectNearbyLanCard()");
		expect(connectBlock).toContain("this.connectComputers()");

		const lanStart = INDEX.indexOf("connectNearbyLanCard() {");
		const lanEnd = INDEX.indexOf("disconnectedRow() {", lanStart);
		const lanBlock = INDEX.slice(lanStart, lanEnd);
		expect(lanBlock).toContain("app.string.connect_lan_title");
		expect(lanBlock).toContain("app.string.connect_lan_scanning");
		expect(lanBlock).toContain("app.string.connect_lan_empty_hint");
		expect(lanBlock).toContain("this.refreshConnectLanScan()");
		expect(lanBlock).toContain(".width(48)");
		expect(lanBlock).toContain(".height(48)");

		const hostsStart = INDEX.indexOf("connectComputers() {");
		const hostsEnd = INDEX.indexOf("connectMethodGroup() {", hostsStart);
		const hostsBlock = INDEX.slice(hostsStart, hostsEnd);
		expect(hostsBlock).toContain("app.string.connect_hosts_manager_title");
		expect(hostsBlock).toContain("app.string.connect_hosts_online");
		expect(hostsBlock).toContain("openRenameHostModalById");
		expect(hostsBlock).toContain("confirmForgetHostById");
		expect(hostsBlock).toContain(".width(48)");
		expect(hostsBlock).toContain(".height(48)");
	});
});

describe("Wave-13 Stream 13C: Vivid Animated Settings Hero Showcase Stages", () => {
	test("MuseSettings animates Hero Showcase Stages via compositor PlayMode.Alternate active ONLY while open & non-hub", () => {
		expect(SETTINGS).toContain("@Local heroStagePulse: boolean = false;");
		expect(SETTINGS).toContain("iterations: -1,");
		expect(SETTINGS).toContain("playMode: PlayMode.Alternate,");
		expect(SETTINGS).toContain("if (!this.open || this.page === 'hub')");
		expect(SETTINGS).toContain("this.stopHeroStageMotion();");
		expect(SETTINGS).not.toContain("requestAnimationFrame");
		// The hero pulse stays compositor-driven; the one interval in the file is the VM status poll.
		expect(SETTINGS.match(/setInterval\(/g)?.length ?? 0).toBe(1);
	});

	test("all 9 settings detail sections render bespoke Hero Showcase Stages with rounded 24vp atmospheric glass", () => {
		expect(SETTINGS).toContain("heroVisualMotif(target: string)");
		expect(SETTINGS).toContain("this.heroVisualMotif('appearance')");
		expect(SETTINGS).toContain("this.heroVisualMotif('notifications')");
		expect(SETTINGS).toContain("this.heroVisualMotif('workbench')");
		expect(SETTINGS).toContain("this.heroVisualMotif('computers')");
		expect(SETTINGS).toContain("this.heroVisualMotif('diagnostics')");
		expect(SETTINGS).toContain("this.heroVisualMotif('about')");
		expect(SETTINGS).toContain("this.heroVisualMotif('storage')");
		// Voice & Language use subpageHero which renders this.heroVisualMotif(target)
		expect(SETTINGS).toContain("this.heroVisualMotif(target)");

		const motifStart = SETTINGS.indexOf("heroVisualMotif(target: string)");
		const motifEnd = SETTINGS.indexOf("subpageHero(", motifStart);
		const motifBlock = SETTINGS.slice(motifStart, motifEnd);
		expect(motifBlock).toContain("app.string.hero_stage_live_preview");
		expect(motifBlock).toContain("ForEach([0, 1, 2, 3, 4]");
		expect(motifBlock).toContain("127.0.0.1");
		expect(motifBlock).toContain("sys.symbol.lock_shield_fill");
		expect(motifBlock).toContain("Text('中')");
		expect(motifBlock).toContain("Text('En')");
		expect(motifBlock).toContain("sys.symbol.bell_fill");
		expect(motifBlock).toContain("ProgressType.Ring");
		expect(motifBlock).toContain("app.media.brand_42");
	});
});

describe("Wave-13 Stream 13C: Upgraded Desktop Form Widget & LiveViewKit Lifecycle", () => {
	test("Form Widget supports warm-obsidian / linen theme, status pill, running-turn indicator, and musepi://new + musepi://sessions deep links", () => {
		expect(FORM_ABILITY).toContain("activeSessionTitle: string;");
		expect(FORM_ABILITY).toContain("runningTurn: string;");
		expect(FORM_ABILITY).toContain("themeMode: string;");

		expect(WIDGET_CARD).toContain("@LocalStorageProp('activeSessionTitle')");
		expect(WIDGET_CARD).toContain("@LocalStorageProp('runningTurn')");
		expect(WIDGET_CARD).toContain("@LocalStorageProp('themeMode')");
		expect(WIDGET_CARD).toContain("musepi://new");
		expect(WIDGET_CARD).toContain("musepi://sessions");
		expect(WIDGET_CARD).toContain("postCardAction(this,");
		expect(ENTRY_ABILITY).toContain("params?.['musepiDeepLink']");
		expect(INDEX).toContain("uri === 'musepi://new'");
		expect(INDEX).toContain("uri === 'musepi://sessions'");
	});

	test("LiveViewKit helpers & payload include monotonic sequence, ProgressLayout, TextCapsule, WantAgent clickAction, and LifeCycleMode", () => {
		expect(indexHelpers.computeLiveViewProgress(1, false)).toBe(32);
		expect(indexHelpers.computeLiveViewProgress(10, false)).toBe(94);
		expect(indexHelpers.computeLiveViewProgress(2, true)).toBe(100);
		expect(indexHelpers.formatLiveViewElapsed(4500)).toBe("4s");
		expect(indexHelpers.formatLiveViewElapsed(125000)).toBe("2m 05s");
		expect(indexHelpers.truncateLiveViewText("hello world", 5)).toBe("hell…");

		expect(INDEX).toContain("MUSEPI_AGENT_SESSION");
		expect(INDEX).toContain("liveViewManager.LayoutType.LAYOUT_TYPE_PROGRESS");
		expect(INDEX).toContain("liveViewManager.LineType.LINE_TYPE_NORMAL_SOLID_LINE");
		expect(INDEX).toContain("liveViewManager.CapsuleType.CAPSULE_TYPE_TEXT");
		expect(INDEX).toContain("liveViewManager.ExtensionType.EXTENSION_TYPE_CAPSULE_TEXT");
		expect(INDEX).toContain("liveViewManager.LifeCycleMode.AUTO_STOP_WHEN_APP_TERMINATE");
		expect(INDEX).toContain("buildLiveViewWantAgent(");
		expect(INDEX).toContain("liveViewManager.startLiveView(");
		expect(INDEX).toContain("liveViewManager.updateLiveView(");
		expect(INDEX).toContain("liveViewManager.stopLiveView(");
	});

	test("LiveView phase visual resolver maps thinking, tool, approval, and done with haptics", () => {
		expect(indexHelpers.resolveLiveViewPhaseVisual("thinking", false)).toEqual({
			phase: "thinking",
			progressColor: "#FF9EA3B0",
			capsuleBg: "#FF1B191F",
			isMute: true,
			deepLinkUri: "musepi://sessions",
		});
		expect(indexHelpers.resolveLiveViewPhaseVisual("tool", false)).toEqual({
			phase: "tool",
			progressColor: "#FFD9A441",
			capsuleBg: "#FF1B191F",
			isMute: true,
			deepLinkUri: "musepi://sessions",
		});
		expect(indexHelpers.resolveLiveViewPhaseVisual("approval", false)).toEqual({
			phase: "approval",
			progressColor: "#FFE05A4F",
			capsuleBg: "#FF3B1A18",
			isMute: false,
			deepLinkUri: "musepi://sessions?focus=approval",
		});
		expect(indexHelpers.resolveLiveViewPhaseVisual("tool", true)).toEqual({
			phase: "done",
			progressColor: "#FF3DBE8A",
			capsuleBg: "#FF142820",
			isMute: true,
			deepLinkUri: "musepi://sessions",
		});
		expect(indexHelpers.resolveLiveViewPhaseVisual("unknown", false).phase).toBe("thinking");
		expect(INDEX).toContain("triggerHaptic('warning');");
		expect(INDEX).toContain("triggerHaptic('success');");
	});
});

describe("Wave-13 Stream 13C: Bilingual string parity (base vs en_US)", () => {
	test("every Wave-13 key exists in both base and en_US string.json with zero drift", () => {
		const baseMap = new Map(BASE_STRINGS.string.map(s => [s.name, s.value]));
		const enMap = new Map(EN_STRINGS.string.map(s => [s.name, s.value]));
		const required = [
			"sessions_filter_all_devices",
			"sessions_manage_hosts",
			"sessions_group_pinned",
			"sessions_action_pin",
			"sessions_action_unpin",
			"sessions_action_rename",
			"sessions_action_fork",
			"connect_lan_title",
			"connect_lan_scanning",
			"connect_lan_empty_hint",
			"connect_lan_refresh",
			"connect_hosts_manager_title",
			"connect_hosts_online",
			"connect_hosts_rename",
			"connect_hosts_forget",
			"hero_stage_live_preview",
			"hero_stage_acoustic",
		];
		for (const key of required) {
			expect(baseMap.get(key), `missing base ${key}`).toBeTruthy();
			expect(enMap.get(key), `missing en_US ${key}`).toBeTruthy();
		}
		const baseOnlyAllow = new Set(["module_desc", "ability_desc"]);
		const missingInEn = [...baseMap.keys()].filter(k => !enMap.has(k) && !baseOnlyAllow.has(k));
		const missingInBase = [...enMap.keys()].filter(k => !baseMap.has(k));
		expect(missingInEn).toEqual([]);
		expect(missingInBase).toEqual([]);
	});
});
