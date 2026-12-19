import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MemoryModeChip, type SessionMemoryMode } from "@musepi/client-ui-composer/src/composer/MemoryModePicker";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let host: HTMLDivElement;
let root: Root;
let value: SessionMemoryMode;

beforeEach(() => {
	host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	root = createRoot(host);
	value = "persistent";
});

afterEach(async () => {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 160));
		root.unmount();
	});
	host.remove();
});

describe("MemoryModeChip", () => {
	test("shows the active mode, not a placeholder, and switches its mode icon", async () => {
		await act(async () => root.render(<MemoryModeChip value={value} onChange={mode => (value = mode)} />));
		const initial = host.querySelector<HTMLButtonElement>(".gui-memory-chip");
		expect(initial?.textContent).toBe("Persistent");
		expect(initial?.getAttribute("aria-label")).toContain("Persistent");
		expect(initial?.querySelector("svg") !== null).toBe(true);
		await act(async () => {
			initial?.click();
			await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		});
		expect(document.querySelectorAll(".gui-memory-mode-option").length).toBe(3);
		await act(async () => document.querySelector<HTMLButtonElement>('[data-memory-mode="incognito"]')?.click());
		expect(value).toBe("incognito");
		await act(async () => root.render(<MemoryModeChip value={value} onChange={mode => (value = mode)} />));
		expect(host.querySelector(".gui-memory-chip")?.textContent).toBe("Incognito");
	});
});
