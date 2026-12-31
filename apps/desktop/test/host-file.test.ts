import { describe, expect, it } from "bun:test";
import { downloadHostFile, readHostFileDataUrl } from "../src/lib/host-file";

describe("host file reads", () => {
	it("falls back to daemon fs.readBytes when the Electron bridge is absent", async () => {
		const rpc = {
			request: async (method: string, params: { path: string }) => {
				expect(method).toBe("fs.readBytes");
				expect(params.path).toBe("/work/logo.png");
				return { base64: "AAAA", mime: "image/png" };
			},
		};
		expect(await readHostFileDataUrl("/work/logo.png", rpc)).toBe("data:image/png;base64,AAAA");
	});

	it("returns null when neither the bridge nor the daemon can read the file", async () => {
		expect(await readHostFileDataUrl("/missing.png", null)).toBeNull();
		const rpc = {
			request: async () => ({ error: "not found" }),
		};
		expect(await readHostFileDataUrl("/missing.png", rpc)).toBeNull();
	});

	it("downloads daemon bytes in the browser", async () => {
		const clicks: string[] = [];
		const originalCreate = URL.createObjectURL;
		const originalRevoke = URL.revokeObjectURL;
		URL.createObjectURL = () => "blob:host-file";
		URL.revokeObjectURL = () => {};
		const originalClick = HTMLAnchorElement.prototype.click;
		HTMLAnchorElement.prototype.click = function click() {
			clicks.push(this.download);
		};
		try {
			const ok = await downloadHostFile(
				"/work/notes.txt",
				{
					request: async () => ({ base64: btoa("hello"), mime: "text/plain" }),
				},
				"notes.txt",
			);
			expect(ok).toBe(true);
			expect(clicks).toEqual(["notes.txt"]);
		} finally {
			URL.createObjectURL = originalCreate;
			URL.revokeObjectURL = originalRevoke;
			HTMLAnchorElement.prototype.click = originalClick;
		}
	});
});
