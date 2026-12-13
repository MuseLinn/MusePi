import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * One notification card per app, not one per turn.
 *
 * The id was `ts % 2147483647` — derived from the assistant message timestamp,
 * so every turn scheduled a NEW notification. A phone left in a pocket while an
 * agent worked collected one card per reply, each naming a different turn, and
 * the shade became a wall of "MusePi session update" entries that had to be
 * dismissed one at a time.
 *
 * The HarmonyOS shell settled the same question the same way (a single fixed id
 * so a later turn replaces the previous card). This file pins that on the
 * Android path so the two shells cannot drift.
 */

const APP = fs.readFileSync(path.resolve(import.meta.dir, "../src/app.tsx"), "utf8");
const CAPACITOR = fs.readFileSync(path.resolve(import.meta.dir, "../src/lib/capacitor.ts"), "utf8");
const NOTIFY = fs.readFileSync(path.resolve(import.meta.dir, "../src/lib/notify.ts"), "utf8");

describe("the background notification replaces rather than stacks", () => {
	test("the id is a constant, not derived from the turn", () => {
		// The lookup that carried the bug.
		expect(APP).not.toMatch(/id:\s*ts\s*%/);
		expect(APP).not.toMatch(/id:\s*lastAssistant\.timestamp/);
		// And the constant it must use instead. It lives in capacitor.ts now
		// (shared with the notify.ts dispatcher since W145), under the
		// shell-wide name; the settled-reply watcher still posts under it.
		expect(CAPACITOR).toMatch(/export const MOBILE_NOTIFICATION_ID = \d+/);
		expect(APP).toMatch(/id:\s*MOBILE_NOTIFICATION_ID/);
	});

	test("dispatcher events replace per source, never across sources", () => {
		// Desktop semantics: Web Notification tag `omp-${event}` and toast
		// dedupe `notify:${event}` — same event replaces, different events
		// coexist. The native ladder mirrors it with stable per-event ids
		// instead of one shared id (which let a completion overwrite a
		// still-waiting approval card).
		expect(NOTIFY).toMatch(/tag: `omp-\$\{event\}`/);
		expect(NOTIFY).toMatch(/NATIVE_NOTIFICATION_IDS/);
		expect(NOTIFY).toMatch(/id:\s*NATIVE_NOTIFICATION_IDS\[event\]/);
		expect(NOTIFY).not.toMatch(/id:\s*MOBILE_NOTIFICATION_ID/);
	});

	test("it still notifies only while the app is away", () => {
		// A visible window already shows the transcript; posting a card over it
		// is noise, and the HarmonyOS shell made the same call.
		expect(APP).toMatch(/if\s*\([^)]*document\.hidden[^)]*\)\s*return/);
	});

	test("it still de-duplicates by message time", () => {
		// The fixed id handles stacking; this handles an unrelated re-render
		// re-notifying the same settled message.
		expect(APP).toMatch(/if\s*\(ts <= lastNotifiedRef\.current\)\s*return/);
	});

	test("it keeps the branded channel and the deep link", () => {
		// The channel is created natively in MainActivity; losing the id here
		// silently downgrades the card to the plugin's generic channel.
		expect(APP).toContain('channelId: "musepi-session"');
		expect(APP).toMatch(/extra:\s*link\s*\?/);
	});
});
