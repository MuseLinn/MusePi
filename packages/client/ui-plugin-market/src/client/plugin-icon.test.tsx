import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PluginIcon } from "./PluginIcon";

let host: HTMLDivElement;
let root: Root;

beforeAll(() => {
	if (typeof window === "undefined") {
		GlobalRegistrator.register();
	}
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

describe("PluginIcon", () => {
	test("renders img for file://, https://, and data:image/ URIs", () => {
		for (const uri of [
			"file:///C:/plugins/demo/assets/logo.svg",
			"https://example.com/logo.png",
			"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>",
		]) {
			act(() => {
				root.render(<PluginIcon name="demo-plugin" icon={uri} size={26} />);
			});
			const img = host.querySelector("img");
			expect(img?.getAttribute("src")).toBe(uri);
		}
	});

	test("renders emoji glyph and derived fallback when no URI icon is given", () => {
		act(() => {
			root.render(<PluginIcon name="demo-plugin" icon="🧩" size={26} />);
		});
		expect(host.querySelector("img")).toBeNull();
		expect(host.textContent).toBe("🧩");

		act(() => {
			root.render(<PluginIcon name="musepi-auth-hub" icon={null} size={26} />);
		});
		expect(host.querySelector("img")).toBeNull();
		expect(host.textContent).toBe("hu");
	});
});
