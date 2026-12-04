/**
 * Cross-plugin `provide`/`inject` resolution in the session loader.
 *
 * The daemon's cordis runtime defers a plugin whose dependency a sibling
 * provides and retries it after that sibling mounts. The session loader had no
 * equivalent: it mounted in discovery order with no service registry, so a
 * consumer that sorted before its provider failed the inject gate and surfaced
 * as a startup warning ("plugin requires service(s) this host does not
 * provide") — the board plugin depends on `genui`, which the visuals plugin
 * publishes, and `board` sorts first alphabetically.
 *
 * These tests hold both halves: the provider mounts first regardless of the
 * given order, and the consumer receives the published object.
 */
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	loadSessionPlugins,
	reloadSessionPlugin,
} from "@musepi/pi-coding-agent/extensibility/plugins/runtime/session-loader";
import { TempDir } from "@musepi/pi-utils";
import { EventBus } from "../src/utils/event-bus";

function writeProvider(dir: string): string {
	const entry = path.join(dir, "provider.ts");
	fs.writeFileSync(
		entry,
		`export const name = "test-provider";
export const inject = [] as const;
export const provide = ["test-service"] as const;
export function apply(ctx: { setLabel(value: string): void }) {
	ctx.setLabel("provider-mounted");
	return { "test-service": { greeting: "from-provider" } };
}
`,
	);
	return entry;
}

function writeConsumer(dir: string, order: number): string {
	const entry = path.join(dir, `${String(order).padStart(2, "0")}-consumer.ts`);
	fs.writeFileSync(
		entry,
		`export const name = "test-consumer-${order}";
export const inject = ["test-service"] as const;
export const provide = [] as const;
export function apply(ctx: {
	setLabel(value: string): void;
	service(name: string): { greeting: string } | undefined;
}) {
	const service = ctx.service("test-service");
	ctx.setLabel(service ? "consumer:" + service.greeting : "consumer:missing");
}
`,
	);
	return entry;
}

describe("session plugin services", () => {
	it("mounts a provider before a consumer that injects its service", async () => {
		const dir = TempDir.createSync("@session-services-");
		// The consumer sorts first on disk, which is exactly the ordering that
		// made the inject gate refuse it.
		const consumer = writeConsumer(dir.path(), 0);
		const provider = writeProvider(dir.path());

		const result = await loadSessionPlugins([consumer, provider], dir.path(), new EventBus());
		dir.removeSync();

		expect(result.errors).toEqual([]);
		expect(result.extensions.map(extension => extension.label).sort()).toEqual([
			"consumer:from-provider",
			"provider-mounted",
		]);
	});

	it("refuses a consumer whose service nothing provides, naming the service", async () => {
		const dir = TempDir.createSync("@session-services-missing-");
		const consumer = writeConsumer(dir.path(), 0);

		const result = await loadSessionPlugins([consumer], dir.path(), new EventBus());
		dir.removeSync();

		expect(result.extensions).toEqual([]);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]?.error).toContain("service-missing");
		expect(result.errors[0]?.error).toContain("test-service");
	});

	it("remounts an injecting plugin through the session's service ledger on hot reload", async () => {
		const dir = TempDir.createSync("@session-services-reload-");
		const consumer = writeConsumer(dir.path(), 0);
		const provider = writeProvider(dir.path());

		const loaded = await loadSessionPlugins([consumer, provider], dir.path(), new EventBus());
		expect(loaded.errors).toEqual([]);

		// A config edit re-evaluates the consumer alone. It must still see what
		// the sibling published at first load, or the edit replaces a working
		// plugin with a `service-missing` failure.
		const reloaded = await reloadSessionPlugin({
			entryPath: consumer,
			cwd: dir.path(),
			runtime: loaded.runtime,
			eventBus: new EventBus(),
		});
		dir.removeSync();

		expect(reloaded.errors).toEqual([]);
		expect(reloaded.extension?.label).toBe("consumer:from-provider");
	});

	it("retracts a service name the replacement no longer declares", async () => {
		const dir = TempDir.createSync("@session-services-retract-");
		const provider = path.join(dir.path(), "provider.ts");
		fs.writeFileSync(
			provider,
			`export const name = "test-provider";
export const inject = [] as const;
export const provide = ["first-service", "second-service"] as const;
export function apply() {
	return { "first-service": { id: 1 }, "second-service": { id: 2 } };
}
`,
		);
		const loaded = await loadSessionPlugins([provider], dir.path(), new EventBus());
		expect(loaded.errors).toEqual([]);
		const ledger = loaded.runtime.sessionServices;
		expect(ledger?.registry.hasProvided("second-service")).toBe(true);

		// The edit drops one declaration. Its name must stop resolving, or a
		// later `inject` passes the gate for a service nothing serves.
		fs.writeFileSync(
			provider,
			`export const name = "test-provider";
export const inject = [] as const;
export const provide = ["first-service"] as const;
export function apply() {
	return { "first-service": { id: 3 } };
}
`,
		);
		const reloaded = await reloadSessionPlugin({
			entryPath: provider,
			cwd: dir.path(),
			runtime: loaded.runtime,
			eventBus: new EventBus(),
		});
		dir.removeSync();

		expect(reloaded.errors).toEqual([]);
		expect(ledger?.registry.hasProvided("first-service")).toBe(true);
		expect(ledger?.registry.hasProvided("second-service")).toBe(false);
		expect(ledger?.registry.resolve<{ id: number }>("first-service")?.id).toBe(3);
	});
});
