/**
 * The `compat` service contract: one registry of foreign-format detectors,
 * host-only, with the dsh-bundle provider mounted on first use.
 *
 * The behavior that matters is the negative space: an unregistered format
 * answers `undefined` (never a fabricated empty inventory), a duplicate id
 * throws, and `compat` stays out of the plugin-facing name lists — the mount
 * gate refusing `inject: ["compat"]` is what makes it host-only, and these
 * tests pin the names lists so that does not regress by accident.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { describeDshBundle } from "../src/extensibility/plugins/dsh/dsh-bundle";
import { HOST_SERVICES } from "../src/extensibility/plugins/runtime/cordis-entry";
import { resetHostRoot } from "../src/extensibility/plugins/runtime/host-root";
import { CompatService, ensureCompatService } from "../src/extensibility/plugins/services/compat-service";
import { PLUGIN_SERVICE_NAMES } from "../src/extensibility/plugins/services/plugin-carrier";

afterEach(() => {
	resetHostRoot();
});

describe("compat service", () => {
	it("mounts the dsh-bundle provider on first use", async () => {
		const compat = await ensureCompatService();
		expect(compat).toBeInstanceOf(CompatService);
		expect(compat.providers()).toEqual(["dsh-bundle"]);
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
		expect(compat.providers()).toEqual(["dsh-bundle", "test-format"]);
		expect(await compat.describe("test-format", "/somewhere")).toEqual({
			dir: "/somewhere",
			format: "test",
		});
	});

	it("returns the same instance across calls", async () => {
		const first = await ensureCompatService();
		const second = await ensureCompatService();
		expect(second).toBe(first);
	});

	it("stays out of the plugin-facing service names", () => {
		expect(PLUGIN_SERVICE_NAMES).not.toContain("compat");
		expect(HOST_SERVICES.has("compat")).toBe(false);
	});
});
