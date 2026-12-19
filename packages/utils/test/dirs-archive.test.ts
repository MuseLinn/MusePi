import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getArchiveDir, getArchivedSessionsDir, getArchivedTmpSessionsDir } from "@musepi/pi-utils";

let root: string;
let agentDir: string;

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-archive-paths-"));
	agentDir = path.join(root, "agent");
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("archive path helpers", () => {
	it("places session and temporary-session archives under the agent archive directory", () => {
		expect(getArchiveDir(agentDir)).toBe(path.join(agentDir, "archive"));
		expect(getArchivedSessionsDir(agentDir)).toBe(path.join(agentDir, "archive", "sessions"));
		expect(getArchivedTmpSessionsDir(agentDir)).toBe(path.join(agentDir, "archive", "tmp-sessions"));
	});
});
