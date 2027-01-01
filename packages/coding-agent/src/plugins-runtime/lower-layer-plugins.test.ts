import { describe, expect, test } from "bun:test";
import * as path from "node:path";
import { isCapabilityActive } from "../extensibility/capability-activation";
import { pluginProvidesTool } from "../tools/tool-ownership";
import { createBundledPluginLoader } from "./loader";

const PLUGINS_ROOT = path.resolve(import.meta.dir, "../plugins");

const FIRST_BATCH_ENTRIES = [
	path.join(PLUGINS_ROOT, "delegate/tool-coordination/index.ts"),
	path.join(PLUGINS_ROOT, "capabilities/tool-run-code/index.ts"),
	path.join(PLUGINS_ROOT, "session/tool-workflow/index.ts"),
];

const EXPECTED_TOOLS = [
	"send_message",
	"list_agents",
	"check_inbox",
	"job_list",
	"job_kill",
	"job_output",
	"run_code",
	"wait_for_script",
	"list_workflows",
	"run_workflow",
] as const;

describe("lower-layer Cordis tool plugins (batch 1)", () => {
	test("registers and symmetrically disposes all 10 coordination, code-mode, and workflow tools", async () => {
		const loader = createBundledPluginLoader(async () => FIRST_BATCH_ENTRIES);
		try {
			const loaded = await loader.ensure(process.cwd());
			expect(loaded).toBe(true);

			for (const toolName of EXPECTED_TOOLS) {
				expect(pluginProvidesTool(toolName)).toBe(true);
				expect(isCapabilityActive("tool", toolName)).toBe(true);
			}

			// Idempotent second ensure call returns false without duplicating registrations.
			expect(await loader.ensure(process.cwd())).toBe(false);
		} finally {
			loader.reset();
			// `BundledPluginLoader.reset()` fires `disposePluginPrimitives` asynchronously.
			await Bun.sleep(0);
		}

		for (const toolName of EXPECTED_TOOLS) {
			expect(pluginProvidesTool(toolName)).toBe(false);
			expect(isCapabilityActive("tool", toolName)).toBe(false);
		}
	});
});
