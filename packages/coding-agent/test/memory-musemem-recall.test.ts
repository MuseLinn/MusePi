import { afterEach, describe, expect, it } from "bun:test";
import * as path from "node:path";
import type { Settings } from "@musepi/pi-coding-agent/config/settings";
import { getMemoryRoot, saveLearnedLesson } from "@musepi/pi-coding-agent/memories";
import { musememBackend } from "@musepi/pi-coding-agent/memory-backend/musemem-backend";
import { TempDir } from "@musepi/pi-utils";

/**
 * Recall before the turn, for the default backend.
 *
 * MuseMem's summary is already in the system prompt, so what is worth
 * recalling is the LESSONS the bot wrote later. The text rides `context`,
 * which applies to THIS turn only — a fact relevant to one question must not
 * poison a later prompt.
 */

const temps: TempDir[] = [];
afterEach(async () => {
	for (const dir of temps.splice(0)) await dir.remove();
});

async function fixture() {
	const dir = await TempDir.create("@musemem-recall-");
	temps.push(dir);
	const agentDir = dir.path();
	const cwd = path.join(agentDir, "project");
	return { agentDir, cwd, root: getMemoryRoot(agentDir, cwd) };
}

function settingsFor(agentDir: string, cwd: string): Settings {
	return {
		get: (key: string) => (key === "memory.backend" ? "musemem" : undefined),
		getSettingValue: (key: string) => (key === "musemem.globalScope" ? true : undefined),
		getSetting: () => undefined,
		getAgentDir: () => agentDir,
		getCwd: () => cwd,
	} as unknown as Settings;
}

function session(cwd: string) {
	return {
		settings: settingsFor(path.dirname(cwd), cwd),
		sessionManager: { getCwd: () => cwd, getSessionFile: () => undefined },
		getMemoryScope: () => undefined,
	} as never;
}

describe("recall before the turn", () => {
	it("brings back the lessons that mention the question", async () => {
		const { agentDir, cwd } = await fixture();
		await saveLearnedLesson(agentDir, cwd, { content: "Invoices for client A are filed in EUR." });
		await saveLearnedLesson(agentDir, cwd, { content: "The staging box reboots at 3am." });

		const preparation = await musememBackend.beforeAgentStartPrompt?.(
			session(cwd),
			"where do I put the EUR invoices?",
		);
		expect(preparation?.context).toContain("client A are filed in EUR");
		// An unrelated lesson stays out: recall is a hint, not the whole file.
		expect(preparation?.context ?? "").not.toContain("staging box");
	});

	it("says nothing when nothing matches", async () => {
		const { agentDir, cwd } = await fixture();
		await saveLearnedLesson(agentDir, cwd, { content: "Invoices for client A are filed in EUR." });
		expect(await musememBackend.beforeAgentStartPrompt?.(session(cwd), "how is the weather")).toBeUndefined();
	});

	it("ignores a prompt too short to mean anything", async () => {
		const { agentDir, cwd } = await fixture();
		await saveLearnedLesson(agentDir, cwd, { content: "Invoices for client A are filed in EUR." });
		// Two characters match most of any file.
		expect(await musememBackend.beforeAgentStartPrompt?.(session(cwd), "hi")).toBeUndefined();
	});
});
