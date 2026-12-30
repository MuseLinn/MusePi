import { describe, expect, test } from "bun:test";
import {
	MAX_RIGHT_PANEL_SESSIONS,
	RIGHT_PANEL_BY_SESSION_KEY,
	RIGHT_PANEL_DEFAULT_KEY,
	type RightPanelStorageLike,
	readRightPanelDefaultCollapsed,
	readRightPanelSessionCollapsed,
	writeRightPanelCollapsed,
} from "./right-panel-state";

function createMemoryStorage(initial: Record<string, string> = {}): RightPanelStorageLike & {
	data: Map<string, string>;
} {
	const data = new Map<string, string>(Object.entries(initial));
	return {
		data,
		getItem: key => data.get(key) ?? null,
		setItem: (key, value) => {
			data.set(key, value);
		},
	};
}

describe("per-session right panel collapse state", () => {
	test("falls back to legacy musepi-gui-right default for unseen sessions", () => {
		const storage = createMemoryStorage({ [RIGHT_PANEL_DEFAULT_KEY]: "0" });
		expect(readRightPanelDefaultCollapsed(storage)).toBe(true);
		expect(readRightPanelSessionCollapsed("sess-new", storage)).toBe(true);

		const openStorage = createMemoryStorage({ [RIGHT_PANEL_DEFAULT_KEY]: "1" });
		expect(readRightPanelSessionCollapsed("sess-new", openStorage)).toBe(false);
	});

	test("keeps collapse state independent per session while updating the fallback default", () => {
		const storage = createMemoryStorage();
		writeRightPanelCollapsed("sess-a", true, storage);
		writeRightPanelCollapsed("sess-b", false, storage);

		expect(readRightPanelSessionCollapsed("sess-a", storage)).toBe(true);
		expect(readRightPanelSessionCollapsed("sess-b", storage)).toBe(false);
		// Unseen session inherits the latest explicit choice (sess-b = open).
		expect(readRightPanelDefaultCollapsed(storage)).toBe(false);
		expect(readRightPanelSessionCollapsed("sess-c", storage)).toBe(false);

		writeRightPanelCollapsed("sess-a", false, storage);
		expect(readRightPanelSessionCollapsed("sess-a", storage)).toBe(false);
		writeRightPanelCollapsed("sess-b", true, storage);
		expect(readRightPanelSessionCollapsed("sess-a", storage)).toBe(false);
		expect(readRightPanelSessionCollapsed("sess-b", storage)).toBe(true);
		expect(readRightPanelSessionCollapsed("sess-d", storage)).toBe(true);
	});

	test("ignores corrupted persisted JSON safely", () => {
		const storage = createMemoryStorage({
			[RIGHT_PANEL_DEFAULT_KEY]: "0",
			[RIGHT_PANEL_BY_SESSION_KEY]: "{not-json",
		});
		expect(readRightPanelSessionCollapsed("sess-a", storage)).toBe(true);
	});

	test("bounds the persisted map with LRU eviction", () => {
		const storage = createMemoryStorage();
		for (let i = 0; i < MAX_RIGHT_PANEL_SESSIONS; i++) {
			writeRightPanelCollapsed(`s-${i}`, true, storage);
		}
		// Refresh s-0 so s-1 becomes the oldest entry.
		writeRightPanelCollapsed("s-0", false, storage);
		writeRightPanelCollapsed("s-new", true, storage);

		const saved = JSON.parse(storage.data.get(RIGHT_PANEL_BY_SESSION_KEY) ?? "{}") as Record<string, boolean>;
		expect(Object.keys(saved)).toHaveLength(MAX_RIGHT_PANEL_SESSIONS);
		expect(saved["s-0"]).toBe(false);
		expect(Object.hasOwn(saved, "s-1")).toBe(false);
		expect(saved["s-new"]).toBe(true);
	});
});
