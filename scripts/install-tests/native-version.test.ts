import { describe, expect, it } from "bun:test";
import { nativeVersionFromExports } from "./native-version";

describe("native addon release sentinel", () => {
	it("normalizes the unique version sentinel", () => {
		expect(nativeVersionFromExports(["load", "__piNativesV17_2_6", "other"])).toBe("17.2.6");
	});

	it("normalizes numbered-beta sentinels", () => {
		expect(nativeVersionFromExports(["load", "__piNativesV0_8_3_beta_1", "other"])).toBe("0.8.3-beta.1");
		expect(nativeVersionFromExports(["__piNativesV2_0_0_rc_2"])).toBe("2.0.0-rc.2");
	});

	it("rejects missing or ambiguous sentinels", () => {
		expect(nativeVersionFromExports(["load"])).toBeUndefined();
		expect(nativeVersionFromExports(["__piNativesV17_2_6", "__piNativesV17_2_7"])).toBeUndefined();
		expect(nativeVersionFromExports(["__piNativesV0_8_3_beta_1", "__piNativesV0_8_3_beta_2"])).toBeUndefined();
	});
});
