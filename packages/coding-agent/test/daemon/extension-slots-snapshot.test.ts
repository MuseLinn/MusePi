/**
 * `extensions.slots` — the read-only slot snapshot a REMOTE peer may see.
 *
 * The contract this pins is an omission, so it is worth stating plainly:
 * `extensions.list` ships the compiled module per contribution (`code`,
 * `codeFile`, `cssFile`). That is fine for the host's own renderer, which is
 * the machine that authored the code. It is not fine for a phone holding a
 * share link: `code` is evaluated to render a slot, so re-serving it would turn
 * "reads the session" into "executes host JavaScript in the client".
 *
 * So the assertions are about what must NOT be present, plus the filtering rule
 * (`on-demand` seats are not advertised to a peer, which has no session content
 * and no host action to open them from).
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { ExtensionService } from "../../src/daemon/services/extension-service";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "../helpers/isolate-agent-dir";

type SlotSnapshot = {
	slots: Array<{ slot: string; extensionId: string; label?: string; order?: number; id?: string }>;
	version: string;
};

const ALWAYS_EXTENSION = "always-seat";
const DEMAND_EXTENSION = "demand-seat";

/** A user extension declaring one slot seat, with an optional availability. */
async function writeSeatExtension(dir: string, name: string, slot: string, availability?: string): Promise<void> {
	await fs.mkdir(path.join(dir, name), { recursive: true });
	await Bun.write(
		path.join(dir, name, "index.ts"),
		`export default function (pi: any): void {
	pi.registerComponent({
		slot: ${JSON.stringify(slot)},
		moduleUrl: "./ui/panel.tsx",
		label: ${JSON.stringify(name)},
		${availability ? `availability: ${JSON.stringify(availability)},` : ""}
	});
}
`,
	);
}

describe("extensions.slots (remote peer snapshot)", () => {
	let agentDir: string;
	let cwd: string;
	let settings: Settings;
	let service: ExtensionService;

	beforeAll(async () => {
		agentDir = await isolateAgentDirForTest("extension-slots-");
		cwd = await fs.mkdtemp(path.join(os.tmpdir(), "extension-slots-cwd-"));
		settings = Settings.isolated({} as never);
		await writeSeatExtension(path.join(agentDir, "extensions"), ALWAYS_EXTENSION, "settings.extensions");
		await writeSeatExtension(
			path.join(agentDir, "extensions"),
			DEMAND_EXTENSION,
			"panel.tab.probe-demand",
			"on-demand",
		);
		service = new ExtensionService({
			settings: () => settings,
			ensureRegistry: async () => ({}),
			cwd: () => cwd,
			webUrl: () => null,
			webPortFile: () => path.join(agentDir, "web.port"),
			// The service fans `extensions.changed` out through this. A test that never
			// exercises a change has nothing to broadcast, but the dependency is required —
			// leaving it out would make the service read as optional when it is not.
			onChanged: () => {},
		});
		// Warm the registry/compile cache here: the first slotSnapshots() call
		// compiles the whole extension graph (measured ~14s locally, over the
		// old 30s test budget inside a loaded CI chunk). Without the warm-up
		// the first test times out with the cache still cold and every later
		// call re-pays the compile against the 5s suite default.
		await service.slotSnapshots();
	}, 120_000);

	afterAll(async () => {
		await fs.rm(cwd, { recursive: true, force: true });
		await restoreAgentDirForTest(agentDir);
	}, 30_000);

	it("carries no executable field", async () => {
		const snapshot = await service.slotSnapshots();
		// The whole point of the route. A future field added to SlotComponent must
		// not appear here by spreading it through.
		for (const row of snapshot.slots) {
			expect(row).not.toHaveProperty("code");
			expect(row).not.toHaveProperty("codeFile");
			expect(row).not.toHaveProperty("cssFile");
			expect(row).not.toHaveProperty("css");
			expect(row).not.toHaveProperty("moduleUrl");
			expect(row).not.toHaveProperty("error");
		}
		// Serialized too: an object can carry a getter that the key check misses.
		const wire = JSON.stringify(snapshot);
		expect(wire).not.toContain("react");
		expect(wire).not.toContain("moduleUrl");
		// Reads the registry cache warmed in beforeAll; the cold compile is
		// paid there, not against this test's budget.
	}, 30_000);

	it("advertises an always-available seat with its declarative fields", async () => {
		const { slots } = await service.slotSnapshots();
		const row = slots.find(entry => entry.slot === "settings.extensions");
		expect(row).toBeDefined();
		expect(row?.label).toBe(ALWAYS_EXTENSION);
		// The declaring extension travels so a client can group by plugin.
		expect(typeof row?.extensionId).toBe("string");
		expect(row?.extensionId.length).toBeGreaterThan(0);
	}, 30_000);

	it("filters out on-demand seats", async () => {
		const { slots } = await service.slotSnapshots();
		// A peer has no session content and no host action to open one from, so
		// advertising it would be an entry that cannot be used.
		expect(slots.some(entry => entry.slot === "panel.tab.probe-demand")).toBe(false);
	}, 30_000);

	it("is sorted and stamped with the contribution version", async () => {
		const snapshot = await service.slotSnapshots();
		const slotIds = snapshot.slots.map(entry => entry.slot);
		expect([...slotIds].sort((a, b) => a.localeCompare(b))).toEqual(slotIds);
		// The version lets a client re-read only when the set actually changed.
		expect(typeof snapshot.version).toBe("string");
	}, 30_000);
});
