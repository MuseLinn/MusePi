import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cancelImageSr, imageSrCapability, resetImageSrCacheForTest, superResolveImage } from "../src/lib/image-sr";

GlobalRegistrator.register();

afterAll(() => {
	void GlobalRegistrator.unregister();
});

afterEach(() => {
	resetImageSrCacheForTest();
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
});

describe("image super-resolution host bridge", () => {
	test("non-HarmonyOS hosts report unavailable and never call native process", async () => {
		const cap = await imageSrCapability();
		expect(cap.available).toBe(false);
		expect(cap.reason).toBe("host");
		const result = await superResolveImage("data:image/png;base64,abc");
		expect(result.ok).toBe(false);
	});

	test("API-gated native capability hides the feature when available is false", async () => {
		(window as unknown as { harmonyNative?: { getImageSrCapability: () => string } }).harmonyNative = {
			getImageSrCapability: () => JSON.stringify({ available: false, api: 23, reason: "api" }),
		};
		const cap = await imageSrCapability();
		expect(cap.available).toBe(false);
		expect(cap.api).toBe(23);
		expect(cap.reason).toBe("api");
	});

	test("available native capability super-resolves one image and rejects a concurrent second call", async () => {
		const native = Promise.withResolvers<string>();
		(
			window as unknown as {
				harmonyNative?: {
					getImageSrCapability: () => string;
					superResolveImage: (dataUrl: string) => Promise<string>;
					cancelImageSr: () => void;
				};
			}
		).harmonyNative = {
			getImageSrCapability: () => JSON.stringify({ available: true, api: 26, reason: "ok" }),
			superResolveImage: () => native.promise,
			cancelImageSr: () => {},
		};
		const first = superResolveImage("data:image/png;base64,abc");
		await Bun.sleep(0);
		const second = await superResolveImage("data:image/png;base64,abc");
		expect(second.ok).toBe(false);
		expect(second.error).toBe("busy");
		native.resolve(
			JSON.stringify({
				ok: true,
				dataUrl: "data:image/jpeg;base64,xyz",
				width: 400,
				height: 320,
				inputWidth: 100,
				inputHeight: 80,
			}),
		);
		const done = await first;
		expect(done.ok).toBe(true);
		expect(done.width).toBe(400);
		expect(done.height).toBe(320);
		cancelImageSr();
	});
});
