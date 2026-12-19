import "./happy-dom-shim";
import { afterEach, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
	document.head.innerHTML = "";
});

it("keeps the focused pet inside the frame and lays out placeholder and glow correctly", async () => {
	const sheet = document.createElement("style");
	sheet.textContent = [
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-composer.css"), "utf8"),
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-pet.css"), "utf8"),
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-board.css"), "utf8"),
	].join("\n");
	document.head.appendChild(sheet);
	const host = document.createElement("div");
	host.className = "gui-composer--focused";
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () =>
		root.render(
			<ComposerFrame
				attachments={[]}
				onRemoveAttachment={() => {}}
				onEditSketch={() => {}}
				footerLeft={null}
				footerRight={null}
				pet={<span className="gui-pet" />}
			>
				<div className="gui-ta-stack">
					<textarea className="gui-ta-welcome" />
				</div>
			</ComposerFrame>,
		),
	);

	const pet = host.querySelector<HTMLElement>(".gui-composer-pet");
	const stack = host.querySelector<HTMLElement>(".gui-ta-stack");
	const textarea = host.querySelector<HTMLElement>("textarea");
	expect(pet === null).toBe(false);
	expect(getComputedStyle(pet!).top).toBe("6px");
	expect(getComputedStyle(pet!).bottom).toBe("auto");
	expect(pet!.getBoundingClientRect().height).toBeLessThanOrEqual(64);
	expect(getComputedStyle(stack!).marginTop).toBe("64px");
	expect(getComputedStyle(stack!).alignSelf).toBe("stretch");
	expect(getComputedStyle(textarea!).boxSizing).toBe("border-box");
	// The focused (spotlight) frame clips its glow and the pet to the card. The
	// pet is positioned inside the 64px head band, so clipping is containment,
	// not a pet that escapes the rounded frame. W551's docked-perch overflow
	// override is scoped off in focus mode (W567).
	expect(getComputedStyle(host.querySelector<HTMLElement>(".gui-composer-frame")!).overflow).toBe("hidden");
	expect(host.querySelector(".gui-spotlight-glow") === null).toBe(false);
});

it("lets only the docked non-focused companion perch above the frame and keeps focused cards clipped", async () => {
	const sheet = document.createElement("style");
	sheet.textContent = [
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-composer.css"), "utf8"),
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-pet.css"), "utf8"),
		readFileSync(resolve(import.meta.dir, "../src/styles/gui-board.css"), "utf8"),
	].join("\n");
	document.head.appendChild(sheet);
	const docked = document.createElement("div");
	document.body.appendChild(docked);
	const dockedRoot = createRoot(docked);
	roots.add(dockedRoot);
	await act(async () =>
		dockedRoot.render(
			<ComposerFrame
				attachments={[]}
				onRemoveAttachment={() => {}}
				onEditSketch={() => {}}
				footerLeft={null}
				footerRight={null}
				pet={<span className="gui-pet" />}
			>
				<div className="gui-ta-stack">
					<textarea className="gui-ta-welcome" />
				</div>
			</ComposerFrame>,
		),
	);
	const dockedFrame = docked.querySelector<HTMLElement>(".gui-composer-frame")!;
	expect(dockedFrame.getAttribute("data-pet")).toBe("true");
	expect(getComputedStyle(dockedFrame).overflow).toBe("visible");
	const dockedPet = docked.querySelector<HTMLElement>(".gui-composer-pet")!;
	expect(getComputedStyle(dockedPet).bottom).toBe("calc(100% - 2px)");

	// The welcome focus mode moves the pet into the head band too; its frame
	// must clip again despite carrying data-pet.
	const welcome = document.createElement("div");
	welcome.className = "gui-welcome";
	welcome.dataset.focused = "true";
	document.body.appendChild(welcome);
	const welcomeRoot = createRoot(welcome);
	roots.add(welcomeRoot);
	await act(async () =>
		welcomeRoot.render(
			<ComposerFrame
				attachments={[]}
				onRemoveAttachment={() => {}}
				onEditSketch={() => {}}
				footerLeft={null}
				footerRight={null}
				pet={<span className="gui-pet" />}
			>
				<div className="gui-ta-stack">
					<textarea className="gui-ta-welcome" />
				</div>
			</ComposerFrame>,
		),
	);
	const welcomeFrame = welcome.querySelector<HTMLElement>(".gui-composer-frame")!;
	expect(getComputedStyle(welcomeFrame).overflow).toBe("hidden");
	expect(getComputedStyle(welcome.querySelector<HTMLElement>(".gui-composer-pet")!).top).toBe("6px");
	expect(getComputedStyle(welcome.querySelector<HTMLElement>(".gui-composer-pet")!).bottom).toBe("auto");
});
