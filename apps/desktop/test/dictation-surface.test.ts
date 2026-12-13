import { afterEach, describe, expect, test } from "bun:test";
import {
	DICTATE_NO_SURFACE_ERROR,
	type DictationSnapshotUpdate,
	dispatchDictateToggle,
	registerDictationSurface,
	reportDictationSnapshot,
	subscribeDictationSnapshots,
} from "@musepi/client-ui-composer/src/composer/dictation-surface";

/**
 * The pet dictation path used to broadcast one window event that every
 * mounted composer answered — the main session composer and the
 * side-session composer both toggled (and both wrote transcripts) from a
 * single pet click. The registry must dispatch to exactly one surface —
 * the highest-priority mounted one — and forward only its snapshots.
 * Toggles/reports here are fakes; the real engine path is covered by the
 * use-dictation contract tests.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const fn of cleanups.splice(0)) fn();
});

function track<T extends () => void>(fn: T): T {
	cleanups.push(fn);
	return fn;
}

describe("dictation surface registry", () => {
	test("no surface mounted: dispatch declines and subscribers start idle", () => {
		expect(dispatchDictateToggle()).toBe(false);
		const seen: DictationSnapshotUpdate[] = [];
		track(subscribeDictationSnapshots(u => seen.push(u)));
		expect(seen).toEqual([{ phase: "idle", error: null, starting: false, surface: null }]);
		expect(DICTATE_NO_SURFACE_ERROR).toBe("no-dictation-surface");
	});

	test("session + side mounted: one dispatch toggles only the session surface", () => {
		let sessionToggles = 0;
		let sideToggles = 0;
		track(
			registerDictationSurface("session", () => {
				sessionToggles++;
			}),
		);
		track(
			registerDictationSurface("side", () => {
				sideToggles++;
			}),
		);

		expect(dispatchDictateToggle()).toBe(true);
		expect(sessionToggles).toBe(1);
		expect(sideToggles).toBe(0);
	});

	test("hero only: dispatch reaches the hero surface", () => {
		let heroToggles = 0;
		track(
			registerDictationSurface("hero", () => {
				heroToggles++;
			}),
		);
		expect(dispatchDictateToggle()).toBe(true);
		expect(heroToggles).toBe(1);
	});

	test("losing the session surface promotes side and forwards its cached snapshot", () => {
		const seen: DictationSnapshotUpdate[] = [];
		track(subscribeDictationSnapshots(u => seen.push(u)));
		const unregisterSession = registerDictationSurface("session", () => {});
		track(unregisterSession);
		track(registerDictationSurface("side", () => {}));

		// Side reports while session is active: cached, not forwarded.
		reportDictationSnapshot("side", { phase: "recording", error: null, starting: false });
		expect(seen.every(u => u.surface !== "side")).toBe(true);

		// Session unmounts (scene switch): the side snapshot takes over.
		unregisterSession();
		const last = seen[seen.length - 1];
		expect(last).toEqual({ phase: "recording", error: null, starting: false, surface: "side" });
	});

	test("only the active surface's reports are forwarded (starting flag included)", () => {
		const seen: DictationSnapshotUpdate[] = [];
		track(subscribeDictationSnapshots(u => seen.push(u)));
		track(registerDictationSurface("session", () => {}));
		track(registerDictationSurface("side", () => {}));
		const before = seen.length;

		reportDictationSnapshot("side", { phase: "transcribing", error: null, starting: false });
		expect(seen.length).toBe(before);

		reportDictationSnapshot("session", { phase: "idle", error: null, starting: true });
		expect(seen[seen.length - 1]).toEqual({ phase: "idle", error: null, starting: true, surface: "session" });
	});

	test("unmounting the last surface falls back to an idle, surfaceless snapshot", () => {
		const seen: DictationSnapshotUpdate[] = [];
		track(subscribeDictationSnapshots(u => seen.push(u)));
		const unregister = registerDictationSurface("session", () => {});
		track(unregister);
		reportDictationSnapshot("session", { phase: "recording", error: null, starting: false });
		expect(seen[seen.length - 1]?.phase).toBe("recording");

		unregister();
		expect(seen[seen.length - 1]).toEqual({ phase: "idle", error: null, starting: false, surface: null });
		expect(dispatchDictateToggle()).toBe(false);
	});
});
