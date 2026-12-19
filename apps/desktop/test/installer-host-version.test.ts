import { describe, expect, it } from "bun:test";
import { installerHostAssemblyVersion } from "../scripts/installer-host-version.mjs";

describe("installer host assembly version", () => {
	it("maps stable and numbered beta product versions to numeric four-part versions", () => {
		expect(installerHostAssemblyVersion("0.8.3")).toBe("0.8.3.0");
		expect(installerHostAssemblyVersion("0.8.3-beta.1")).toBe("0.8.3.1");
		expect(installerHostAssemblyVersion("0.8.3-beta.12")).toBe("0.8.3.12");
	});

	it("rejects prerelease forms the product line does not use and out-of-range parts", () => {
		expect(() => installerHostAssemblyVersion("0.8.3-rc.1")).toThrow();
		expect(() => installerHostAssemblyVersion("0.8.3-beta.0")).toThrow();
		expect(() => installerHostAssemblyVersion("70000.1.0")).toThrow();
		expect(() => installerHostAssemblyVersion("")).toThrow();
	});
});
