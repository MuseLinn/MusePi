import { describe, expect, it } from "bun:test";
import { installLegacyPiSpecifierShim } from "@musepi/pi-coding-agent/extensibility/plugins/compat/legacy-pi-compat";

// Bun 1.5's runtime Bun.plugin onResolve also intercepts host modules loaded by
// later dynamic imports. Once the legacy specifier shim is installed, a host
// module importing @musepi/pi-* must still resolve to the real package rather
// than the legacy shim (whose own canonical import previously cycled back into
// itself and broke `bun packages/coding-agent/src/cli.ts --smoke-test`).
installLegacyPiSpecifierShim();

describe("legacy pi specifier shim", () => {
	it("keeps canonical host imports resolving after the shim is installed", async () => {
		const host = await import("../../src/utils/title-generator");
		expect(typeof host.formatSessionTerminalTitle).toBe("function");
	});
});
