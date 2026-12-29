import { describe, expect, it } from "bun:test";
import { resolveTtsBackend } from "../../src/tools/tts";

describe("edge TTS backend routing", () => {
	it("routes explicit edge preference regardless of credentials", () => {
		expect(
			resolveTtsBackend({
				preference: "edge",
				wantsMp3: false,
				hasXaiCreds: false,
				hasGeminiCreds: false,
			}),
		).toBe("edge");
		expect(
			resolveTtsBackend({
				preference: "edge",
				wantsMp3: true,
				hasXaiCreds: true,
				hasGeminiCreds: true,
			}),
		).toBe("edge");
	});
});
