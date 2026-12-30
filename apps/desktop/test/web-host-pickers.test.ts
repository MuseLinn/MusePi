import { afterEach, describe, expect, it } from "bun:test";
import { openMiniChat, openWith, pickDirectory, pickFile, saveText } from "@musepi/client-core/src/lib/electron";

describe("hosted browser path pickers", () => {
	afterEach(() => {
		delete window.electronAPI;
	});

	it("asks for a host directory path instead of returning null", async () => {
		delete window.electronAPI;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { protocol: "http:", host: "127.0.0.1:8321" },
		});
		window.prompt = () => " /srv/project ";
		expect(await pickDirectory()).toBe("/srv/project");
		expect(await pickFile({ multiple: false })).toEqual(["/srv/project"]);
	});

	it("downloads exported text in a hosted browser", async () => {
		delete window.electronAPI;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { protocol: "https:", host: "my-mac.tailnet.ts.net" },
		});
		const clicks: string[] = [];
		const originalCreate = URL.createObjectURL;
		const originalRevoke = URL.revokeObjectURL;
		URL.createObjectURL = () => "blob:export";
		URL.revokeObjectURL = () => {};
		const originalClick = HTMLAnchorElement.prototype.click;
		HTMLAnchorElement.prototype.click = function click() {
			clicks.push(this.download);
		};
		try {
			const result = await saveText({ text: "{}", defaultName: "bot.json" });
			expect(result.ok).toBe(true);
			expect(clicks).toEqual(["bot.json"]);
		} finally {
			URL.createObjectURL = originalCreate;
			URL.revokeObjectURL = originalRevoke;
			HTMLAnchorElement.prototype.click = originalClick;
		}
	});

	it("opens the mini chat surface in a new browser tab", async () => {
		delete window.electronAPI;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { protocol: "https:", host: "my-mac.tailnet.ts.net", href: "https://my-mac.tailnet.ts.net/" },
		});
		const opened: string[] = [];
		const originalOpen = window.open;
		window.open = ((url?: string | URL) => {
			opened.push(String(url ?? ""));
			return window;
		}) as typeof window.open;
		try {
			expect(await openMiniChat("sess-1")).toBe(true);
			expect(opened).toEqual(["https://my-mac.tailnet.ts.net/?mini=1&session=sess-1"]);
		} finally {
			window.open = originalOpen;
		}
	});

	it("copies a host path when the browser cannot launch a local app", async () => {
		delete window.electronAPI;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { protocol: "http:", host: "127.0.0.1:8321", href: "http://127.0.0.1:8321/" },
		});
		const written: string[] = [];
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					written.push(text);
				},
			},
		});
		expect(await openWith("Visual Studio Code", "/srv/project")).toBe(true);
		expect(written).toEqual(["/srv/project"]);
	});
});
