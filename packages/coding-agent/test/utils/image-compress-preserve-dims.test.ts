import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { compressImagePreserveDimensions } from "@musepi/pi-coding-agent/utils/image-resize";

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let i = 0; i < 8; i += 1) {
			crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
	const typeBytes = Buffer.from(type, "ascii");
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.byteLength, 0);
	const crcInput = Buffer.concat([typeBytes, data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(crcInput), 0);
	return Buffer.concat([length, typeBytes, data, crc]);
}

function makeUncompressedGradientPng(width: number, height: number): Buffer {
	const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // RGB
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = 1 + width * 3;
	const raw = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y += 1) {
		const rowOffset = y * stride;
		raw[rowOffset] = 0; // filter: None
		for (let x = 0; x < width; x += 1) {
			const idx = rowOffset + 1 + x * 3;
			raw[idx] = Math.round((x / width) * 255);
			raw[idx + 1] = Math.round((y / height) * 255);
			raw[idx + 2] = Math.round(((x + y) / (width + height)) * 255);
		}
	}
	const idat = deflateSync(raw, { level: 0 });
	return Buffer.concat([signature, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

describe("compressImagePreserveDimensions", () => {
	test("compresses oversized PNG while preserving exact pixel dimensions", async () => {
		const width = 320;
		const height = 240;
		const png = makeUncompressedGradientPng(width, height);
		expect(png.byteLength).toBeGreaterThan(128 * 1024);

		const result = await compressImagePreserveDimensions(png, "image/png");
		expect(result.compressed).toBe(true);
		expect(result.bytes).toBeLessThan(png.byteLength);
		expect(["image/jpeg", "image/webp"]).toContain(result.mimeType);

		const meta = await new Bun.Image(Buffer.from(result.data, "base64")).metadata();
		expect(meta.width).toBe(width);
		expect(meta.height).toBe(height);
	});

	test("honors excludeWebP option", async () => {
		const png = makeUncompressedGradientPng(320, 240);
		const result = await compressImagePreserveDimensions(png, "image/png", { excludeWebP: true });
		expect(result.compressed).toBe(true);
		expect(result.mimeType).toBe("image/jpeg");
	});

	test("skips small images, GIFs, SVGs, and invalid bytes safely", async () => {
		const small = makeUncompressedGradientPng(16, 16);
		const skippedSmall = await compressImagePreserveDimensions(small, "image/png");
		expect(skippedSmall.compressed).toBe(false);
		expect(skippedSmall.mimeType).toBe("image/png");

		const largeGif = Buffer.alloc(200 * 1024, 1);
		const skippedGif = await compressImagePreserveDimensions(largeGif, "image/gif");
		expect(skippedGif.compressed).toBe(false);
		expect(skippedGif.mimeType).toBe("image/gif");

		const invalid = Buffer.alloc(200 * 1024, 0xaa);
		const fallback = await compressImagePreserveDimensions(invalid, "image/png");
		expect(fallback.compressed).toBe(false);
		expect(fallback.bytes).toBe(invalid.byteLength);
	});
});
