import { describe, expect, test } from "bun:test";
import * as path from "node:path";
import { isCapabilityActive } from "../extensibility/capability-activation";
import { BUILTIN_TOOLS } from "../tools";
import { pluginProvidesTool } from "../tools/tool-ownership";
import { createBundledPluginLoader } from "./loader";

const PLUGINS_ROOT = path.resolve(import.meta.dir, "../plugins");

const PLUGINIZED_BATCH_ENTRIES = [
	path.join(PLUGINS_ROOT, "delegate/tool-coordination/index.ts"),
	path.join(PLUGINS_ROOT, "capabilities/tool-run-code/index.ts"),
	path.join(PLUGINS_ROOT, "session/tool-workflow/index.ts"),
	path.join(PLUGINS_ROOT, "shell/tool-terminal/index.ts"),
	path.join(PLUGINS_ROOT, "fs/tool-ast/index.ts"),
	path.join(PLUGINS_ROOT, "io/tool-mail/index.ts"),
	path.join(PLUGINS_ROOT, "io/tool-handoff/index.ts"),
	path.join(PLUGINS_ROOT, "interaction/tool-request-forms/index.ts"),
	path.join(PLUGINS_ROOT, "session/tool-host-meta/index.ts"),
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
	"terminal_open",
	"terminal_send",
	"terminal_read",
	"terminal_list",
	"terminal_close",
	"terminal_signal",
	"user_terminal_list",
	"user_terminal_read",
	"ast_grep",
	"ast_edit",
	"mail_list",
	"mail_search",
	"mail_read",
	"mail_draft",
	"mail_send",
	"mail_connect",
	"computer_handoff",
	"browser_handoff",
	"request_card",
	"request_contact",
	"request_one_time_code",
	"library",
	"client_introspect",
	"settings",
] as const;

describe("lower-layer Cordis tool plugins", () => {
	test("registers and symmetrically disposes all 34 newly verified Cordis-provided tools", async () => {
		const loader = createBundledPluginLoader(async () => PLUGINIZED_BATCH_ENTRIES);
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

	test("all single-entry BUILTIN_TOOLS are auto-discovered and provided by bundled Cordis plugins", async () => {
		// Component-sliced plugins (`fs/file-tools`, `web/browser`, `prompt/memory-tools`)
		// mount their sub-components through the session component host rather than
		// top-level `extensions: ["./index.ts"]`.
		const componentMountedTools = new Set([
			"read",
			"write",
			"edit",
			"glob",
			"grep",
			"browser",
			"memory_edit",
			"retain",
			"recall",
			"reflect",
			"learn",
		]);
		const loader = createBundledPluginLoader();
		try {
			await loader.ensure(process.cwd());
			const missing = Object.keys(BUILTIN_TOOLS).filter(
				name => !componentMountedTools.has(name) && !pluginProvidesTool(name),
			);
			expect(missing).toEqual([]);
		} finally {
			loader.reset();
			await Bun.sleep(0);
		}
	});
});
