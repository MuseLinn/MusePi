/**
 * The `compat` boundary, exercised through real mounts: a host-scope plugin can
 * inject it and register a format, while the same declaration under the session
 * registry is refused before the entry runs.
 *
 * The registry-level test pins the name lists; this one proves the delivery
 * half — that `ctx.compat` inside `apply` is the same registry host readers use.
 */
import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PluginRuntime } from "../src/extensibility/plugin-runtime/plugin-api";
import {
	HOST_SCOPE_SERVICES,
	HOST_SERVICES,
	type ServiceRegistry,
} from "../src/extensibility/plugins/runtime/cordis-entry";
import { resetHostRoot } from "../src/extensibility/plugins/runtime/host-root";
import { getHostService } from "../src/extensibility/plugins/runtime/host-services";
import { mountPlugin } from "../src/extensibility/plugins/runtime/mount";
import { ensureCompatService } from "../src/extensibility/plugins/runtime/root-services";
import { EventBus } from "../src/utils/event-bus";

const ENTRY = `
export const name = "fixture-format";
export const inject = ["compat"];
export function apply(ctx) {
	ctx.compat.register({
		id: "fixture-format",
		describe: async dir => ({ format: "fixture-format", declared: ["skills"] }),
	});
}
`;

function registry(host: ReadonlySet<string>, providerNames: ReadonlySet<string> = new Set()): ServiceRegistry {
	return {
		host,
		// A session registry reads only its own ledger; the root's provisions are
		// not its providers. Modelling it with `hasHostService` would make the
		// gate see the root's compat row and let the session plugin through —
		// exactly the bypass the boundary forbids.
		hasProvided: name => providerNames.has(name),
		providerOf: () => undefined,
		resolve: <T>(name: string): T | undefined => getHostService<T>(name),
	};
}

async function entry(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-compat-mount-"));
	const file = path.join(dir, "index.ts");
	await Bun.write(file, ENTRY);
	return file;
}

function context(entryPath: string, serviceRegistry: ServiceRegistry) {
	return {
		entryPath,
		cwd: path.dirname(entryPath),
		eventBus: new EventBus(),
		runtime: new PluginRuntime(),
		readConfig: async () => ({ fields: [], values: {} }),
		serviceRegistry,
	};
}

afterEach(() => {
	resetHostRoot();
});

describe("compat through a mounted plugin", () => {
	it("lets a host-scope plugin register a format into the registry host readers use", async () => {
		const compat = await ensureCompatService();
		const result = await mountPlugin(context(await entry(), registry(HOST_SCOPE_SERVICES)));

		expect(result.ok).toBe(true);
		expect(compat.providers()).toContain("fixture-format");
		expect(await compat.describe("fixture-format", "/somewhere")).toEqual({
			format: "fixture-format",
			declared: ["skills"],
		});
	});

	it("refuses the same declaration under the session registry", async () => {
		await ensureCompatService();
		const result = await mountPlugin(context(await entry(), registry(HOST_SERVICES)));

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe("service-missing");
	});
});
