import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import {
	applyBrowserControlFrameGeometry,
	browserControlActionIcon,
	browserControlActionKind,
	getBrowserControlFrame,
	setBrowserControlFrame,
} from "../src/plugins/browser-ui/browser-control-action";
import { applyManagedHostGeometry } from "../src/plugins/browser-ui/ManagedBrowserHost";

describe("browser control action mapping", () => {
	it("maps ledger actions onto compact capsule kinds and icons", () => {
		expect(browserControlActionKind("navigate", "dispatched")).toBe("navigate");
		expect(browserControlActionKind("click", "dispatched")).toBe("click");
		expect(browserControlActionKind("fill", "dispatched")).toBe("type");
		expect(browserControlActionKind("scroll", "dispatched")).toBe("scroll");
		expect(browserControlActionKind("wait", "dispatched")).toBe("wait");
		expect(browserControlActionKind("screenshot", "dispatched")).toBe("capture");
		expect(browserControlActionKind("observe", "dispatched")).toBe("inspect");
		expect(browserControlActionKind("evaluate", "dispatched")).toBe("script");
		expect(browserControlActionKind("click", "failed")).toBe("error");
		expect(browserControlActionKind("click", "completed")).toBe("click");
		expect(browserControlActionKind("goto", "dispatched")).toBe("navigate");
		expect(browserControlActionIcon("navigate")).toBe("global");
		expect(browserControlActionIcon("click")).toBe("cursor");
		expect(browserControlActionIcon("type")).toBe("edit");
		expect(browserControlActionIcon("wait")).toBe("time");
		expect(browserControlActionIcon("capture")).toBe("camera");
	});
});

describe("browser control frame store", () => {
	it("ignores sub-pixel jitter so overlay geometry does not thrash", () => {
		setBrowserControlFrame({ x: 10, y: 20, width: 300, height: 200 });
		const first = getBrowserControlFrame();
		setBrowserControlFrame({ x: 10.4, y: 20.2, width: 300.3, height: 200.1 });
		expect(getBrowserControlFrame()).toBe(first);
		setBrowserControlFrame({ x: 18, y: 20, width: 300, height: 200 });
		expect(getBrowserControlFrame()?.x).toBe(18);
		setBrowserControlFrame(null);
		expect(getBrowserControlFrame() === null).toBe(true);
	});

	it("applies overlay geometry without a React commit", () => {
		const el = document.createElement("div");
		applyBrowserControlFrameGeometry(el, { x: 8, y: 12, width: 320, height: 200 });
		expect(el.style.left).toBe("8px");
		expect(el.style.top).toBe("12px");
		expect(el.style.width).toBe("320px");
		expect(el.style.height).toBe("200px");
	});
});

describe("managed host geometry", () => {
	it("writes slot rect onto the host without requiring a React commit", () => {
		const el = document.createElement("div");
		applyManagedHostGeometry(el, { x: 12, y: 24, width: 400, height: 280, scale: 1.25 });
		expect(el.style.left).toBe("12px");
		expect(el.style.top).toBe("24px");
		expect(el.style.width).toBe("400px");
		expect(el.style.height).toBe("280px");
		expect(el.style.transform).toBe("scale(1.25)");
	});
});
