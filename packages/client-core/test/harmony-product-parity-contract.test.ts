import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const MODULE = readFileSync(join(HARMONY, "entry/src/main/module.json5"), "utf8");
const ENTRY = readFileSync(join(HARMONY, "entry/src/main/ets/entryability/EntryAbility.ets"), "utf8");
const SETTINGS = readFileSync(join(HARMONY, "entry/src/main/ets/components/MuseSettings.ets"), "utf8");
const CAPACITOR = readFileSync(join(import.meta.dir, "../src/lib/capacitor.ts"), "utf8");
const APP = readFileSync(join(import.meta.dir, "../src/app.tsx"), "utf8");
const SHARE = readFileSync(join(import.meta.dir, "../src/lib/share-target.ts"), "utf8");
const NOTIFY = readFileSync(join(import.meta.dir, "../src/lib/notify.ts"), "utf8");
const BRIDGE = readFileSync(join(import.meta.dir, "../src/lib/shell-bridge.ts"), "utf8");

describe("HarmonyOS product-parity wiring", () => {
	test("settings agent runs the connected mobile runner instead of a permanent offline stub", () => {
		expect(APP).toContain("runMobileSettingsAgent");
		expect(APP).toContain("serializeHarmonySettingsAgentResult");
		expect(APP).not.toContain('errorCode: "bridge_unavailable"');
	});

	test("insight intents and share receive are registered on EntryAbility", () => {
		expect(MODULE).toContain('"ohos.insight_intent"');
		expect(MODULE).toContain("$profile:insight_intent");
		expect(MODULE).toContain("ohos.want.action.sendData");
		expect(ENTRY).toContain("captureShareWant");
		expect(ENTRY).toContain("parseApprovalDeepLink");
	});

	test("notifications carry a tap WantAgent and approval actions drain through the bridge", () => {
		expect(INDEX).toContain("request.wantAgent = tapAgent");
		expect(INDEX).toContain("request.actionButtons = actionButtons");
		expect(INDEX).toContain("consumePendingApprovalAction");
		expect(INDEX).toContain("consumePendingShare");
		expect(CAPACITOR).toContain("musepi://approval?requestId=");
		expect(BRIDGE).toContain("consumePendingApprovalAction");
		expect(SHARE).toContain("isHarmonyShell()");
		expect(NOTIFY).toContain("NATIVE_NOTIFICATION_IDS[event]");
	});

	test("Today / negative-one-screen copy stays one-way and cancel is localized", () => {
		expect(SETTINGS).toContain("today_service_body");
		expect(SETTINGS).toContain("today_service_title");
		expect(INDEX).toContain("$r('app.string.action_cancel')");
		expect(INDEX).not.toContain("Text('取消')");
	});
});
