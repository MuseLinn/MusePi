/**
 * `ctx.memory` registers a backend implementation, and unloading the plugin unregisters it.
 *
 * The second half is the reason this is a service rather than a module function: the backend
 * registry refuses a second provider for the same id, so a plugin that unloads WITHOUT
 * releasing its id would block any replacement mount. That failure only appears on reload —
 * which is exactly when nobody is watching.
 */
import { describe, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import type { Extension } from "../../src/extensibility/extensions/types";
import { MemoryService } from "../../src/extensibility/plugins/services/memory-service";
import { PLUGIN_KEY } from "../../src/extensibility/plugins/services/plugin-carrier";
import { findMemoryBackendProvider } from "../../src/memory-backend/providers";

function pluginRecord(path: string): Extension {
	return { path, resolvedPath: `/abs/${path}` } as unknown as Extension;
}

/** Mount a plugin and keep its fiber, so the test can unload it like the host does. */
function mountPlugin(app: Context, plugin: Extension, body: (ctx: Context) => void): Promise<unknown> {
	return app.inject({}, async scope => {
		const tagged = (scope as Context).extend({ [PLUGIN_KEY]: plugin });
		body(tagged);
	}) as unknown as Promise<unknown>;
}

describe("the memory service", () => {
	test("a plugin registers a backend through the context", async () => {
		const app = new Context();
		new MemoryService(app);
		const fiber = mountPlugin(app, pluginRecord("mem-plugin"), ctx => {
			ctx.memory.registerBackendProvider({
				id: "probe-backend",
				label: "Probe",
				create: () => ({}) as never,
			} as never);
		});
		await fiber;
		expect(findMemoryBackendProvider("probe-backend" as never)).toBeDefined();
	});

	test("unloading the plugin releases the id, so a replacement can register", async () => {
		// The regression this guards: a backend that outlives its plugin holds the id forever,
		// and the next mount of the same plugin fails with "already registered" — on reload,
		// where nobody is watching.
		const app = new Context();
		new MemoryService(app);
		const plugin = pluginRecord("reload-plugin");
		const fiber = (await mountPlugin(app, plugin, ctx => {
			ctx.memory.registerBackendProvider({ id: "reload-backend", create: () => ({}) as never } as never);
		})) as never as { dispose(): Promise<void> };
		expect(findMemoryBackendProvider("reload-backend" as never)).toBeDefined();

		await fiber.dispose();
		expect(findMemoryBackendProvider("reload-backend" as never)).toBeUndefined();

		// And the id is free again: the same plugin mounts a second time.
		const again = (await mountPlugin(app, plugin, ctx => {
			ctx.memory.registerBackendProvider({ id: "reload-backend", create: () => ({}) as never } as never);
		})) as never as { dispose(): Promise<void> };
		expect(findMemoryBackendProvider("reload-backend" as never)).toBeDefined();
		await again.dispose();
	});

	test("two plugins claiming one id is refused rather than silently replacing", async () => {
		// Asserted through the registry directly: a throw inside a Cordis fiber is recorded on
		// the fiber and reported by the host's mount path, it does not reject `inject`. What
		// matters for this service is that it does not swallow the refusal on the way through.
		const app = new Context();
		new MemoryService(app);
		const service = app.get("memory") as MemoryService;
		const fiber = mountPlugin(app, pluginRecord("holder"), ctx => {
			ctx.memory.registerBackendProvider({ id: "shared-backend", create: () => ({}) as never } as never);
		});
		await fiber;

		// A second registration for the same id throws out of the service method.
		expect(() =>
			service.registerBackendProvider({ id: "shared-backend", create: () => ({}) as never } as never),
		).toThrow(/already registered/);
	});
});
