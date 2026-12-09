/**
 * `loadSessionPluginsCached` — one plugin instance set per session, never shared.
 *
 * dsh mounts a plugin to the fiber that owns it; there is no cross-session instance cache. The
 * cache MusePi used to have let a per-session reload keep a plugin alive for other sessions,
 * which left the old fiber's listeners answering and re-registering prompt contributions the
 * replacement had replaced. The contract now is the dsh one: every load is its own instances,
 * so a reload disposes exactly what that session mounted.
 */

import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { loadSessionPluginsCached } from "@musepi/pi-coding-agent/extensibility/plugins/runtime/session-loader";
import { TempDir } from "@musepi/pi-utils";
import { EventBus } from "../src/utils/event-bus";

describe("session plugin loading", () => {
	it("gives every load its own instance set", async () => {
		const dir = TempDir.createSync("@session-cache-");
		const entry = path.join(dir.path(), "ext.ts");
		fs.writeFileSync(entry, 'export default function (pi: any) { pi.setLabel("cached"); }');

		const { result: first } = await loadSessionPluginsCached([entry], dir.path(), new EventBus());
		const { result: second } = await loadSessionPluginsCached([entry], dir.path(), new EventBus());

		// The same entry mounted twice is two plugins: one session's reload must be able to
		// dispose its instance without touching another session's.
		expect(second.runtime).not.toBe(first.runtime);
		expect(second.extensions[0]).not.toBe(first.extensions[0]);
		dir.removeSync();
	});

	it("keeps separate instances per cwd, since plugins capture cwd at apply", async () => {
		const dir = TempDir.createSync("@session-cache-cwd-");
		const entry = path.join(dir.path(), "ext.ts");
		fs.writeFileSync(entry, 'export default function (pi: any) { pi.setLabel("cwd"); }');
		const other = path.join(dir.path(), "other");
		fs.mkdirSync(other);

		const { result: first } = await loadSessionPluginsCached([entry], dir.path(), new EventBus());
		const { result: second } = await loadSessionPluginsCached([entry], other, new EventBus());

		expect(second.runtime).not.toBe(first.runtime);
		dir.removeSync();
	});
});
