/**
 * W540: the default model cache (`models.db`) reads/writes under
 * `<agentDir>/cache/models.db`; an existing legacy `<agentDir>/models.db` is
 * migrated on first use and a corrupt legacy file is rebuilt rather than
 * crashing model lookups.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	getAgentDir,
	getLegacyModelDbPath,
	getModelDbPath,
	removeSyncWithRetries,
	setAgentDir,
} from "@musepi/pi-utils";
import { readModelCache, resetModelCacheForTests, writeModelCache } from "../src/model-cache";
import type { Model } from "../src/types";

const model = (id: string): Model =>
	({
		id,
		name: id,
		api: "openai-completions",
		provider: "test-provider",
		baseUrl: "https://example.invalid/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
	}) as unknown as Model;

let root: string;
let originalAgentDir: string;

beforeEach(() => {
	originalAgentDir = getAgentDir();
	root = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-model-cache-paths-"));
	setAgentDir(path.join(root, "agent"));
	fs.mkdirSync(getAgentDir(), { recursive: true });
	resetModelCacheForTests();
});

afterEach(() => {
	resetModelCacheForTests();
	setAgentDir(originalAgentDir);
	removeSyncWithRetries(root);
});

describe("model cache derived-cache location", () => {
	test("migrates a legacy models.db into cache/ and reads its rows through the default path", () => {
		const legacy = getLegacyModelDbPath();
		writeModelCache("test-provider", Date.now(), [model("legacy-model")], true, "fp", legacy);
		expect(fs.existsSync(legacy)).toBe(true);

		const cached = readModelCache("test-provider", 60_000, () => Date.now());
		expect(cached?.models.map(item => item.id)).toEqual(["legacy-model"]);
		expect(fs.existsSync(getModelDbPath())).toBe(true);
		expect(fs.existsSync(legacy)).toBe(false);
		expect(getModelDbPath()).toBe(path.join(getAgentDir(), "cache", "models.db"));
	});

	test("prefers an existing cache/models.db over a legacy models.db", () => {
		writeModelCache("test-provider", Date.now(), [model("old-model")], true, "fp", getLegacyModelDbPath());
		fs.mkdirSync(path.dirname(getModelDbPath()), { recursive: true });
		writeModelCache("test-provider", Date.now(), [model("new-model")], true, "fp", getModelDbPath());

		const cached = readModelCache("test-provider", 60_000, () => Date.now());
		expect(cached?.models.map(item => item.id)).toEqual(["new-model"]);
		expect(readModelCache("test-provider", 60_000, () => Date.now(), getLegacyModelDbPath())?.models[0]?.id).toBe(
			"old-model",
		);
	});

	test("rebuilds at the new path when the legacy models.db is corrupt, leaving the legacy file untouched", () => {
		const legacy = getLegacyModelDbPath();
		fs.writeFileSync(legacy, "not a sqlite database");
		const cached = readModelCache("test-provider", 60_000, () => Date.now());
		expect(cached).toBeNull();
		expect(fs.readFileSync(legacy, "utf8")).toBe("not a sqlite database");

		// The new cache works (writes land in cache/models.db) while legacy stays as a reportable leftover.
		writeModelCache("test-provider", Date.now(), [model("fresh-model")], true, "fp");
		expect(readModelCache("test-provider", 60_000, () => Date.now())?.models[0]?.id).toBe("fresh-model");
		expect(fs.existsSync(getModelDbPath())).toBe(true);
	});
});
