/**
 * The `compat` service contract: one registry of foreign-format detectors,
 * mounted as a root row, with the dsh-bundle provider registered by the
 * root-services owner.
 *
 * The behavior that matters is the negative space: an unregistered format
 * answers `undefined` (never a fabricated empty inventory), a duplicate id
 * throws, and `compat` stays out of the session plugin pool — only the
 * host-scope registry names it, so session and preset mounts refuse it
 * while a host-scope plugin can register another format into the same
 * registry host readers use.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { describeDshBundle } from "../src/extensibility/plugins/dsh/dsh-bundle";
import {
	HOST_SCOPE_SERVICES,
	HOST_SERVICES,
	missingServiceDependencies,
} from "../src/extensibility/plugins/runtime/cordis-entry";
import { hostRoot, resetHostRoot } from "../src/extensibility/plugins/runtime/host-root";
import { ensureCompatService } from "../src/extensibility/plugins/runtime/root-services";
import { CompatService } from "../src/extensibility/plugins/services/compat-service";
import { PLUGIN_SERVICE_NAMES } from "../src/extensibility/plugins/services/plugin-carrier";

afterEach(() => {
	resetHostRoot();
});

describe("compat service", () => {
	it("registers the bundle and every foreign packet format on first use", async () => {
		const compat = await ensureCompatService();
		expect(compat).toBeInstanceOf(CompatService);
		expect(compat.providers()).toEqual([
			"dsh-bundle",
			"agent-plugins",
			"claude-plugin",
			"codex-plugin",
			"pi-manifest",
		]);
	});

	it("describes a non-bundle directory as not a bundle", async () => {
		const compat = await ensureCompatService();
		const inventory = await compat.describe<{ isBundle: boolean }>("dsh-bundle", "");
		expect(inventory?.isBundle).toBe(false);
	});

	it("answers the same inventory the direct detector returns", async () => {
		const compat = await ensureCompatService();
		const viaRegistry = await compat.describe("dsh-bundle", "");
		const direct = await describeDshBundle("");
		expect(viaRegistry).toEqual(direct);
	});

	it("answers undefined for a format with no provider", async () => {
		const compat = await ensureCompatService();
		expect(await compat.describe("no-such-format", "")).toBeUndefined();
	});

	it("answers nothing for a directory that does not exist", async () => {
		// No directory means no declaration. The report must not turn that into
		// "every provider answered", and the read path must not pay one
		// filesystem round trip per provider for a package that has no path yet.
		const compat = await ensureCompatService();
		expect(await compat.describeAll("")).toEqual([]);
	});

	it("mounts compat alone, not the other root service rows", async () => {
		// A host reader that only needs a format answer must not pay for
		// twenty-eight unrelated service fibers. A plugin mount still gets them
		// through ensureRootServices, which awaits this same compat promise.
		await ensureCompatService();
		expect(hostRoot().get("compat", false)).toBeDefined();
		expect(hostRoot().get("tools", false)).toBeUndefined();
	});

	it("refuses a duplicate provider id instead of replacing it", async () => {
		const compat = await ensureCompatService();
		expect(() =>
			compat.register({
				id: "dsh-bundle",
				describe: async () => ({}),
			}),
		).toThrow('compat provider "dsh-bundle" is already registered');
	});

	it("routes a newly registered provider by id", async () => {
		const compat = await ensureCompatService();
		compat.register({
			id: "test-format",
			describe: async dir => ({ dir, format: "test" }),
		});
		expect(compat.providers()).toEqual([
			"dsh-bundle",
			"agent-plugins",
			"claude-plugin",
			"codex-plugin",
			"pi-manifest",
			"test-format",
		]);
		expect(await compat.describe("test-format", "/somewhere")).toEqual({
			dir: "/somewhere",
			format: "test",
		});
	});

	it("shares one provider registry across ensure calls", async () => {
		const first = await ensureCompatService();
		const second = await ensureCompatService();
		// Cordis can hand out a fresh resolving proxy per access, so singleton
		// identity is proven by shared mutable registry state instead of `toBe`.
		first.register({
			id: "shared-format",
			describe: async dir => ({ dir, format: "shared" }),
		});
		expect(second.providers()).toEqual([
			"dsh-bundle",
			"agent-plugins",
			"claude-plugin",
			"codex-plugin",
			"pi-manifest",
			"shared-format",
		]);
	});

	it("stays out of the session plugin pool but is host-injectable", () => {
		expect(PLUGIN_SERVICE_NAMES).not.toContain("compat");
		expect(HOST_SERVICES.has("compat")).toBe(false);
		expect(HOST_SCOPE_SERVICES.has("compat")).toBe(true);
		expect(
			missingServiceDependencies({
				name: "session-plugin",
				inject: ["compat"],
				apply: () => {},
			}),
		).toEqual(["compat"]);
	});
});
