import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	getHostState,
	getPaneGeometry,
	setPaneRect,
	subscribeHost,
	subscribePaneGeometry,
} from "@musepi/client-core/src/lib/managed-browser-host";

afterEach(() => {
	setPaneRect(null);
});

describe("managed browser pane geometry", () => {
	it("does not notify tab/activity subscribers for stay-visible rect moves", () => {
		setPaneRect({ x: 10, y: 20, width: 400, height: 300 });
		let hostNotes = 0;
		let geometryNotes = 0;
		const stopHost = subscribeHost(() => {
			hostNotes++;
		});
		const stopGeometry = subscribePaneGeometry(() => {
			geometryNotes++;
		});
		setPaneRect({ x: 18, y: 20, width: 420, height: 300 });
		expect(hostNotes).toBe(0);
		expect(geometryNotes).toBe(1);
		expect(getHostState().rect?.x).toBe(18);
		expect(getPaneGeometry().rect?.width).toBe(420);
		expect(getHostState().paneVisible).toBe(true);
		stopHost();
		stopGeometry();
	});

	it("notifies host subscribers when the pane becomes hidden", () => {
		setPaneRect({ x: 10, y: 20, width: 400, height: 300 });
		let hostNotes = 0;
		const stopHost = subscribeHost(() => {
			hostNotes++;
		});
		setPaneRect(null);
		expect(hostNotes).toBe(1);
		expect(getHostState().paneVisible).toBe(false);
		expect(getPaneGeometry().rect === null).toBe(true);
		stopHost();
	});

	it("skips work when the reported rect is unchanged", () => {
		setPaneRect({ x: 10, y: 20, width: 400, height: 300 });
		let geometryNotes = 0;
		const stopGeometry = subscribePaneGeometry(() => {
			geometryNotes++;
		});
		setPaneRect({ x: 10, y: 20, width: 400, height: 300 });
		expect(geometryNotes).toBe(0);
		stopGeometry();
	});
});
