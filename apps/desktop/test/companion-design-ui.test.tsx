import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { sanitizeSvg, svgDataUrl } from "@musepi/pi-utils/svg-sanitize";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import PetSettingsPage from "../src/plugins/ui-companion/page";

const roots = new Set<Root>();

function svgUrl(fill: string): string {
	const res = sanitizeSvg(
		`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="${fill}"/></svg>`,
	);
	if (!res.ok) throw new Error(res.error);
	return svgDataUrl(res.svg);
}

const STATE_URLS = {
	idle: svgUrl("#6a8"),
	working: svgUrl("#283"),
	waiting: svgUrl("#88a"),
	failed: svgUrl("#a44"),
};

function makeDesign(id = "moss-fox", name = "Moss Fox") {
	return {
		id,
		name,
		description: "A calm moss fox",
		width: 64,
		height: 64,
		states: STATE_URLS,
		sourcePath: `/tmp/companion-designs/${id}`,
		createdAt: 1000,
		updatedAt: 2000,
		provenance: { source: "agent" as const, id },
	};
}

function makeRpc(designs = [makeDesign()], errors: Array<{ id: string; error: string }> = []) {
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			if (method === "companion.designList") return { designs, errors };
			return { ok: true };
		},
	};
	return { rpc: rpc as never, calls };
}

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function until(probe: () => boolean, label: string, ticks = 120): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
}

async function mountPage(rpc: never): Promise<HTMLDivElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<PromptProvider>
				<PetSettingsPage rpc={rpc} />
			</PromptProvider>,
		),
	);
	await flush(10);
	return container;
}

/** Replace the global localStorage with a thin wrapper that fails petdex
 *  writes (simulates quota exceeded). Returns the restore callback. */
function failPetdexWrites(): () => void {
	const real = globalThis.localStorage;
	const originalSetItem = real.setItem.bind(real);
	const wrapper = {
		getItem: (key: string) => real.getItem(key),
		setItem: (key: string, value: string) => {
			if (key === "musepi-gui-petdex") {
				const err = new Error("quota exceeded");
				err.name = "QuotaExceededError";
				throw err;
			}
			originalSetItem(key, value);
		},
		removeItem: (key: string) => real.removeItem(key),
		clear: () => real.clear(),
		key: (index: number) => real.key(index),
		get length(): number {
			return real.length;
		},
	};
	Object.defineProperty(globalThis, "localStorage", {
		value: wrapper,
		configurable: true,
		writable: true,
	});
	return () => {
		Object.defineProperty(globalThis, "localStorage", {
			value: real,
			configurable: true,
			writable: true,
		});
	};
}

function readPetdex(): Array<Record<string, unknown>> {
	return JSON.parse(localStorage.getItem("musepi-gui-petdex") ?? "[]") as Array<Record<string, unknown>>;
}

function pickSvg(container: HTMLElement, file: { name: string; text: string; size?: number }): void {
	const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
	if (!input) throw new Error("svg input not found");
	const fake = {
		name: file.name,
		size: file.size ?? new TextEncoder().encode(file.text).length,
		text: async () => file.text,
	};
	Object.defineProperty(input, "files", { value: [fake], configurable: true });
	input.dispatchEvent(new window.Event("change", { bubbles: true }));
}

beforeEach(() => {
	localStorage.clear();
	localStorage.setItem("musepi-gui-pet", "1");
	localStorage.setItem("musepi-gui-pet-mode", "desktop");
	localStorage.setItem("musepi-gui-pet-capsule-style", "muse");
});

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	localStorage.clear();
});

describe("Settings → companion agent designs (W556)", () => {
	it("lists candidates with source/state previews without applying anything", async () => {
		const { rpc } = makeRpc([makeDesign()], []);
		const container = await mountPage(rpc);
		await until(() => container.querySelector('[data-agent-design="moss-fox"]') !== null, "design row");
		const row = container.querySelector<HTMLElement>('[data-agent-design="moss-fox"]')!;
		expect(row.textContent).toContain("Moss Fox");
		expect(row.textContent).toContain(t("settings.agentDesignSource"));
		expect(row.querySelector("[data-agent-design-source]") !== null).toBe(true);
		expect(row.querySelector('[data-agent-design-state="idle"]') !== null).toBe(true);
		expect(row.querySelector('[data-agent-design-state="working"]') !== null).toBe(true);
		expect(row.getAttribute("data-agent-design-preview-state")).toBe("idle");
		// No auto-apply: selection and storage stay untouched.
		expect(localStorage.getItem("musepi-gui-pet-id")).toBeNull();
		expect(localStorage.getItem("musepi-gui-petdex")).toBeNull();

		// Trying on a state updates the card preview and the capsule preview.
		const preview = container.querySelector<HTMLElement>("[data-pet-capsule-preview]")!;
		expect(preview.getAttribute("data-agent-design-trial-preview")).toBeNull();
		await act(async () => row.querySelector<HTMLButtonElement>('[data-agent-design-state="working"]')!.click());
		await flush(6);
		expect(row.getAttribute("data-agent-design-preview-state")).toBe("working");
		expect(row.getAttribute("data-agent-design-trial")).toBe("true");
		expect(preview.getAttribute("data-agent-design-trial-preview")).toBe("moss-fox");
		expect(preview.getAttribute("data-agent-design-trial-state")).toBe("working");
		expect(preview.innerHTML).toContain(STATE_URLS.working);
		expect(preview.innerHTML).not.toContain(STATE_URLS.idle);
		// Still no persistence from trying on.
		expect(localStorage.getItem("musepi-gui-pet-id")).toBeNull();
		expect(localStorage.getItem("musepi-gui-petdex")).toBeNull();
	});

	it("confirms replacement, applies the svgset package, and undoes once", async () => {
		const { rpc } = makeRpc();
		const container = await mountPage(rpc);
		await until(() => container.querySelector('[data-agent-design-apply="moss-fox"]') !== null, "apply button");
		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-agent-design-apply="moss-fox"]')!.click(),
		);
		await flush(6);
		// Replacing the current companion asks once.
		expect(document.body.textContent).toContain(t("settings.agentDesignConfirmReplace"));
		expect(localStorage.getItem("musepi-gui-pet-id")).toBeNull();
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".gui-dialog--confirm .gui-btn-primary")?.click();
			await Bun.sleep(400);
		});
		await flush(12);
		await until(() => container.querySelector("[data-agent-design-undo]") !== null, "undo bar");
		expect(localStorage.getItem("musepi-gui-pet-id")).toBe("agent-moss-fox");
		const stored = readPetdex();
		expect(stored).toHaveLength(1);
		expect(stored[0]).toMatchObject({
			id: "agent-moss-fox",
			displayName: "Moss Fox",
			format: "svgset",
			width: 64,
			height: 64,
			provenance: { source: "agent", id: "moss-fox" },
		});
		expect((stored[0]!.svgStates as Record<string, string>).working).toBe(STATE_URLS.working);
		expect(container.querySelector('[data-agent-design-applied=""]') !== null).toBe(true);
		expect(container.querySelector("[data-agent-design-undo-bar]")?.textContent).toContain("Moss Fox");

		// Undo restores the previous selection and package list.
		await act(async () => container.querySelector<HTMLButtonElement>("[data-agent-design-undo]")!.click());
		await flush(12);
		expect(localStorage.getItem("musepi-gui-pet-id")).toBe("musepi-note-bot");
		expect(localStorage.getItem("musepi-gui-petdex")).toBe("[]");
		expect(container.querySelector("[data-agent-design-undo-bar]") === null).toBe(true);
	});

	it("shows a storage-full error and keeps the selection when applying exceeds quota", async () => {
		const { rpc } = makeRpc();
		const container = await mountPage(rpc);
		await until(() => container.querySelector('[data-agent-design-apply="moss-fox"]') !== null, "apply button");
		const restore = failPetdexWrites();
		try {
			await act(async () =>
				container.querySelector<HTMLButtonElement>('[data-agent-design-apply="moss-fox"]')!.click(),
			);
			await until(() => document.querySelector(".gui-dialog--confirm .gui-btn-primary") !== null, "confirm dialog");
			await act(async () => {
				document.querySelector<HTMLButtonElement>(".gui-dialog--confirm .gui-btn-primary")?.click();
				await Bun.sleep(400);
			});
			await flush(12);
		} finally {
			restore();
		}
		expect(container.querySelector("[data-agent-design-error]")?.textContent).toContain(t("settings.petStorageFull"));
		expect(localStorage.getItem("musepi-gui-pet-id")).toBeNull();
		expect(localStorage.getItem("musepi-gui-petdex")).toBeNull();
		expect(container.querySelector("[data-agent-design-undo]") === null).toBe(true);
	});

	it("shows invalid-candidate errors and hides the section when the RPC is unavailable", async () => {
		const { rpc } = makeRpc([makeDesign()], [{ id: "broken", error: "invalid-svg:forbidden-element" }]);
		const container = await mountPage(rpc);
		await until(() => container.querySelector("[data-agent-design-errors]") !== null, "errors banner");
		expect(container.querySelector("[data-agent-design-errors]")?.textContent).toContain("broken");
		// An old daemon without companion.designList hides the section quietly.
		const failing = {
			request: async () => {
				throw new Error("unknown method");
			},
		} as never;
		const second = await mountPage(failing);
		await flush(8);
		expect(second.querySelector("[data-agent-design-section]") === null).toBe(true);
	});

	it("builds a copyable prompt that points the agent at the staging folder", async () => {
		const { rpc } = makeRpc();
		const container = await mountPage(rpc);
		await until(() => container.querySelector("[data-agent-design-open-prompt]") !== null, "prompt toggle");
		const writeText = vi.fn(async () => {});
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		await act(async () => container.querySelector<HTMLButtonElement>("[data-agent-design-open-prompt]")!.click());
		await flush(4);
		const textarea = container.querySelector<HTMLTextAreaElement>("[data-agent-design-prompt-text]")!;
		expect(textarea.value).toContain("companion-design");
		expect(textarea.value).toContain("companion-designs/<slug>/");
		expect(textarea.value).toContain("Do not modify MusePi's current companion");
		await act(async () => container.querySelector<HTMLButtonElement>("[data-agent-design-copy]")!.click());
		await flush(4);
		expect(writeText).toHaveBeenCalledWith(textarea.value);
		expect(container.querySelector("[data-agent-design-copy]")?.textContent).toContain(
			t("settings.agentDesignPromptCopied"),
		);
	});
});

describe("SVG import hardening (W556 stage 0)", () => {
	it("rejects script-bearing, non-SVG and oversized files with specific errors and no storage write", async () => {
		const container = await mountPage(undefined as never);
		pickSvg(container, {
			name: "evil.svg",
			text: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>',
		});
		await flush(10);
		expect(container.querySelector(".gui-pet-import-error")?.textContent).toContain(t("settings.petSvgUnsafe"));
		expect(localStorage.getItem("musepi-gui-petdex")).toBeNull();
		expect(localStorage.getItem("musepi-gui-pet-id")).toBeNull();

		pickSvg(container, { name: "notes.txt", text: "hello" });
		await flush(10);
		expect(container.querySelector(".gui-pet-import-error")?.textContent).toContain(t("settings.petSvgInvalid"));

		pickSvg(container, {
			name: "huge.svg",
			text: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>',
			size: 512 * 1024 + 1,
		});
		await flush(10);
		expect(container.querySelector(".gui-pet-import-error")?.textContent).toContain(t("settings.petSvgTooLarge"));
		expect(localStorage.getItem("musepi-gui-petdex")).toBeNull();
	});

	it("imports a valid SVG as a sanitized single-frame package and surfaces quota failures without switching", async () => {
		const container = await mountPage(undefined as never);
		pickSvg(container, {
			name: "fox.svg",
			text: '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 96" data-x="drop" onload="x()"><circle cx="60" cy="48" r="40" fill="#6a8"/></svg>',
		});
		await flush(12);
		// onload is rejected before anything else.
		expect(container.querySelector(".gui-pet-import-error")?.textContent).toContain(t("settings.petSvgUnsafe"));
		expect(localStorage.getItem("musepi-gui-petdex")).toBeNull();

		pickSvg(container, {
			name: "fox.svg",
			text: '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 96" data-x="drop"><circle cx="60" cy="48" r="40" fill="#6a8"/></svg>',
		});
		await flush(12);
		const stored = readPetdex();
		expect(stored).toHaveLength(1);
		expect(stored[0]).toMatchObject({
			displayName: "fox",
			format: "svg",
			width: 128,
			height: 96,
			rows: [1],
			contentH: 96,
			smooth: true,
			provenance: { source: "user" },
		});
		const dataUrl = String(stored[0]!.spritesheet);
		expect(dataUrl).toStartWith("data:image/svg+xml;base64,");
		const decoded = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64").toString("utf8");
		expect(decoded).toContain('width="128"');
		expect(decoded).toContain('height="96"');
		expect(decoded).not.toContain("data-x");
		expect(decoded).not.toContain("onload");
		const importedId = localStorage.getItem("musepi-gui-pet-id")!;
		expect(importedId).toStartWith("svg-");

		// Storage quota on a new import: visible error, previous package/selection intact.
		const restore = failPetdexWrites();
		try {
			pickSvg(container, {
				name: "second.svg",
				text: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#333"/></svg>',
			});
			await flush(12);
		} finally {
			restore();
		}
		expect(container.querySelector(".gui-pet-import-error")?.textContent).toContain(t("settings.petStorageFull"));
		expect(readPetdex()).toHaveLength(1);
		expect(localStorage.getItem("musepi-gui-pet-id")).toBe(importedId);
	});
});
