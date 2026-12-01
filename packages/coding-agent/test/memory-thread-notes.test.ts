import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Settings } from "@musepi/pi-coding-agent/config/settings";
import {
	appendThreadNote,
	buildMemoryToolDeveloperInstructions,
	clipThreadNote,
	getMemoryRoot,
	threadNotePath,
} from "@musepi/pi-coding-agent/memories";
import { TempDir } from "@musepi/pi-utils";

/**
 * A conversation's own notes.
 *
 * A bot serving many clients keeps each matter's facts inside that
 * conversation: "this client prefers invoices in EUR" is useless — and wrong —
 * inside another client's turn. The notes live beside the identity's memory
 * root, keyed by the session file, and load only there.
 */

const temps: TempDir[] = [];
afterEach(async () => {
	for (const dir of temps.splice(0)) await dir.remove();
});

async function fixture() {
	const dir = await TempDir.create("@thread-notes-");
	temps.push(dir);
	const agentDir = dir.path();
	const cwd = path.join(agentDir, "owner-scope");
	return { agentDir, cwd };
}

/** The narrow slice the memory module reads. */
function fakeSettings(): Settings {
	return {
		get: (key: string) => (key === "memory.backend" ? "musemem" : undefined),
		getSettingValue: (key: string) => (key === "musemem.globalScope" ? true : undefined),
		getSetting: () => undefined,
		getCwd: () => "/work/project",
	} as unknown as Settings;
}

function fakeSession(sessionFile: string) {
	return { sessionManager: { getSessionFile: () => sessionFile } };
}

describe("a conversation's own notes", () => {
	it("keys the note by session, inside the identity's memory root", async () => {
		const { agentDir, cwd } = await fixture();
		const a = threadNotePath(agentDir, cwd, "/sessions/one.jsonl");
		const b = threadNotePath(agentDir, cwd, "/sessions/two.jsonl");
		expect(a).not.toBe(b);
		expect(a).toStartWith(getMemoryRoot(agentDir, cwd));
	});

	it("loads in its own conversation and nowhere else", async () => {
		const { agentDir, cwd } = await fixture();
		await appendThreadNote(agentDir, cwd, "/sessions/one.jsonl", { content: "Client A pays in EUR." });

		const mine = await buildMemoryToolDeveloperInstructions(
			agentDir,
			fakeSettings(),
			fakeSession("/sessions/one.jsonl") as never,
			cwd,
		);
		expect(mine).toContain("Client A pays in EUR.");

		const other = await buildMemoryToolDeveloperInstructions(
			agentDir,
			fakeSettings(),
			fakeSession("/sessions/two.jsonl") as never,
			cwd,
		);
		// Another conversation must not see the first one's matter.
		expect(other ?? "").not.toContain("Client A pays in EUR.");
	});

	it("bounds what loads by lines and bytes", () => {
		const many = Array.from({ length: 300 }, (_, index) => `- line ${index}`).join("\n");
		const clipped = clipThreadNote(many);
		expect(clipped.split("\n").length).toBe(100);
		// One enormous line must not load megabytes.
		expect(clipThreadNote("x".repeat(64 * 1024)).length).toBeLessThanOrEqual(12 * 1024);
	});

	it("does not create a file for a conversation that never wrote one", async () => {
		const { agentDir, cwd } = await fixture();
		const note = threadNotePath(agentDir, cwd, "/sessions/quiet.jsonl");
		await expect(fs.stat(note)).rejects.toThrow();
	});
});
