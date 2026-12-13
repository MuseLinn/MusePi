import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AboutSettingsPage from "../src/plugins/ui-settings-about/page";

const mounted = new Set<Root>();

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await act(async () => {
		for (let i = 0; i < 3; i++) await Bun.sleep(10);
	});
	return container;
}

const rpc = {
	request: async (method: string) => {
		if (method === "system.meta")
			return { version: "1.2.3", musepiVersion: "1.2.3", engineVersion: "0.9.0", configDir: "C:\\cfg\\musepi" };
		return null;
	},
	addEventListener: () => () => {},
} as never;

describe("AboutSettingsPage", () => {
	it("renders product/version, update row, links and config directory from system.meta", async () => {
		const container = await mount(<AboutSettingsPage rpc={rpc} />);
		const text = container.textContent ?? "";
		expect(text).toContain("MusePi");
		expect(text).toContain("1.2.3");
		expect(text).toContain("C:\\cfg\\musepi");
		expect(text).toContain("https://github.com/MuseLinn/MusePi");
		// Update row starts unchecked with its check action present.
		expect(
			[...container.querySelectorAll("button")].some(b => (b.textContent ?? "").includes(t("settings.check"))),
		).toBe(true);
		expect(container.querySelector("[data-setting-key]") === null).toBe(true);
	});
});
