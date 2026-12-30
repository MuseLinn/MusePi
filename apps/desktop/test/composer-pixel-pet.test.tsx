import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { companionArtForId } from "@musepi/client-core/src/lib/companion";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import { CompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Root[] = [];

afterEach(() => {
	while (roots.length) act(() => roots.pop()?.unmount());
	document.body.innerHTML = "";
	document.head.innerHTML = "";
	localStorage.clear();
	document.documentElement.classList.remove("gui-motion-off");
});

function mountStyles(): void {
	const sheet = document.createElement("style");
	sheet.textContent = [
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-composer.css"), "utf8"),
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-pet.css"), "utf8"),
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-pixel-pet.css"), "utf8"),
	].join("\n");
	document.head.appendChild(sheet);
}

async function mountPet(options: {
	mood?: "rest" | "hover" | "working" | "waiting" | "error";
	state?: "writing" | "searching" | "drowsy" | null;
	focused?: boolean;
}): Promise<HTMLDivElement> {
	mountStyles();
	const host = document.createElement("div");
	if (options.focused) host.className = "gui-composer--focused";
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	const art = companionArtForId("pixel:musepi");
	await act(async () => {
		root.render(
			<ComposerFrame
				attachments={[]}
				onRemoveAttachment={() => {}}
				onEditSketch={() => {}}
				footerLeft={null}
				footerRight={null}
				pet={({ hovered, hopping, reaction }) => (
					<CompanionArt
						mood={hopping ? "dragging" : hovered ? "hover" : (options.mood ?? "rest")}
						state={hovered ? null : (options.state ?? null)}
						art={art}
						size={48}
						interaction={reaction}
					/>
				)}
			>
				<div className="gui-ta-stack">
					<textarea className="gui-ta-welcome" />
				</div>
			</ComposerFrame>,
		);
	});
	return host;
}

describe("composer-mounted pixel companion", () => {
	it("keeps the docked pixel pet out of the tab order and preserves the caret on poke", async () => {
		const host = await mountPet({});
		const pet = host.querySelector<HTMLElement>(".gui-composer-pet");
		const textarea = host.querySelector<HTMLTextAreaElement>("textarea");
		expect(pet !== null).toBe(true);
		expect(pet?.getAttribute("aria-hidden")).toBe("true");
		expect(pet?.tabIndex).toBe(-1);
		textarea?.focus();
		expect(document.activeElement).toBe(textarea);

		await act(async () => {
			pet?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
		});
		expect(document.activeElement).toBe(textarea);
		expect(pet?.dataset.hopping).toBe("true");
		expect(host.querySelector(".gui-pixel-stage") !== null).toBe(true);
		expect(host.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame")).toBe("happy");
	});

	it("shows a pointer-inert hover hint and maps session states onto pixel frames", async () => {
		const idle = await mountPet({ mood: "rest" });
		expect(idle.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame")).toBe("idle");

		const writing = await mountPet({ mood: "working", state: "writing" });
		expect(writing.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame")).toBe("working");

		const waiting = await mountPet({ mood: "waiting" });
		expect(waiting.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame")).toBe("idle");

		const error = await mountPet({ mood: "error" });
		expect(error.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame")).toBe("idle");

		const sleep = await mountPet({ mood: "rest", state: "drowsy" });
		expect(sleep.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame")).toBe("sleep");

		const hoverHost = idle;
		const pet = hoverHost.querySelector<HTMLElement>(".gui-composer-pet");
		await act(async () => {
			pet?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
		});
		const hint = hoverHost.querySelector<HTMLElement>(".gui-composer-pet__hint");
		expect(hint !== null).toBe(true);
		expect(getComputedStyle(hint!).pointerEvents).toBe("none");
		expect(hoverHost.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame")).toBe("happy");
	});

	it("hides the docked pet while the composer is focused so typing stays clear", async () => {
		const host = await mountPet({ focused: true });
		const pet = host.querySelector<HTMLElement>(".gui-composer-pet");
		expect(pet !== null).toBe(true);
		expect(getComputedStyle(pet!).display).toBe("none");
	});

	it("renders pixel art with pixelated sampling and an integer scale", async () => {
		const host = await mountPet({});
		const img = host.querySelector<HTMLImageElement>(".gui-pixel-stage");
		expect(img !== null).toBe(true);
		expect(img?.style.imageRendering).toBe("pixelated");
		const scale = Number(img?.dataset.pixelScale ?? "0");
		expect(scale).toBeGreaterThanOrEqual(1);
		expect(Number.isInteger(scale)).toBe(true);
		const css = readFileSync(resolve(import.meta.dir, "../src/styles/gui-pet.css"), "utf8");
		const docked = css.slice(css.indexOf(".gui-composer-pet\n"), css.indexOf(".gui-composer-pet>.gui-pet"));
		expect(docked.includes("drop-shadow")).toBe(false);
		expect(css).toContain(".gui-composer-pet__hint");
	});
});
