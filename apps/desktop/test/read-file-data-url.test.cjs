const { afterEach, describe, expect, test } = require("bun:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
	readFileDataUrl,
	rememberPickedPath,
	resetPickedPathsForTests,
} = require("../electron/read-file-data-url.cjs");

const temps = [];

afterEach(() => {
	resetPickedPathsForTests();
	for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	temps.push(dir);
	return dir;
}

describe("gui-read-file-data-url confinement", () => {
	test("reads an image inside an authorized workspace root", async () => {
		const workspace = tempDir("musepi-img-ws-");
		const file = path.join(workspace, "ok.png");
		fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		const result = await readFileDataUrl(file, { allowedRoots: [workspace] });
		expect(result.error).toBeUndefined();
		expect(result.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
	});

	test("refuses an image outside every authorized root", async () => {
		const workspace = tempDir("musepi-img-ws-");
		const outside = tempDir("musepi-img-out-");
		const secret = path.join(outside, "private.png");
		fs.writeFileSync(secret, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		const result = await readFileDataUrl(secret, { allowedRoots: [workspace] });
		expect(result.dataUrl).toBeUndefined();
		expect(result.error).toBe("forbidden");
	});

	test("refuses a symlink that escapes the workspace", async () => {
		const workspace = tempDir("musepi-img-ws-");
		const outside = tempDir("musepi-img-out-");
		const secret = path.join(outside, "private.png");
		fs.writeFileSync(secret, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		const link = path.join(workspace, "escape.png");
		fs.symlinkSync(secret, link);
		const result = await readFileDataUrl(link, { allowedRoots: [workspace] });
		expect(result.dataUrl).toBeUndefined();
		expect(result.error).toBe("forbidden");
	});

	test("allows a native-dialog pick outside the workspace", async () => {
		const workspace = tempDir("musepi-img-ws-");
		const outside = tempDir("musepi-img-pick-");
		const picked = path.join(outside, "picked.png");
		fs.writeFileSync(picked, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		rememberPickedPath(picked);
		const denied = await readFileDataUrl(picked, { allowedRoots: [workspace] });
		expect(denied.error).toBe("forbidden");
		const allowed = await readFileDataUrl(picked, { configRoot: workspace, daemonDir: workspace });
		expect(allowed.error).toBeUndefined();
		expect(allowed.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
	});
});
