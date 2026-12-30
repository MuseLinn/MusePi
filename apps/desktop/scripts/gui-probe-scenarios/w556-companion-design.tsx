import type { CompanionArtDescriptor, SpritePackage } from "@musepi/client-core/src/lib/companion";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { CompanionCapsuleWindow } from "@musepi/client-ui-composer/src/composer/CompanionCapsule";
/**
 * W556: companion agent designs + multi-state SVG capsule with the real
 * PetSettingsPage / CompanionCapsuleWindow and stylesheets.
 *
 * Scenes: candidate trial (state preview + capsule preview, no apply),
 * applied (confirm + undo bar), undo (restored default), storage error,
 * and the desktop capsule rendering idle/working/waiting/failed SVG states.
 */
import { act } from "react";
import PetSettingsPage from "../../src/plugins/ui-companion/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function dataUrl(svg: string): string {
	const bytes = new TextEncoder().encode(svg);
	let binary = "";
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
	return `data:image/svg+xml;base64,${btoa(binary)}`;
}

function makeStateSvg(fill: string, mouth: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="27" fill="${fill}"/><circle cx="22" cy="26" r="4" fill="#fff"/><circle cx="42" cy="26" r="4" fill="#fff"/><path d="${mouth}" fill="none" stroke="#17261e" stroke-width="3" stroke-linecap="round"/></svg>`;
}

const URLS = {
	idle: dataUrl(makeStateSvg("#6fa487", "M24 42 Q32 46 40 42")),
	working: dataUrl(makeStateSvg("#4f9270", "M24 43 L40 43")),
	waiting: dataUrl(makeStateSvg("#7f8fc4", "M26 44 Q32 40 38 44")),
	failed: dataUrl(makeStateSvg("#c07a72", "M26 45 Q32 37 38 45")),
};

function makeDesign() {
	return {
		id: "moss-fox",
		name: "苔绿小狐",
		description: "安静专注的苔绿色小狐伙伴",
		width: 64,
		height: 64,
		states: URLS,
		sourcePath: "/home/user/.musepi/agent/companion-designs/moss-fox",
		createdAt: 1766000000000,
		updatedAt: 1766000000000,
		provenance: { source: "agent", id: "moss-fox" },
	};
}

function makeRpc() {
	const calls: string[] = [];
	const rpc = {
		request: async (method: string) => {
			calls.push(method);
			if (method === "companion.designList") {
				return { designs: [makeDesign()], errors: [{ id: "broken-fox", error: "invalid-svg:forbidden-element" }] };
			}
			return { ok: true };
		},
	};
	return { rpc: rpc as never, calls };
}

function resetPrefs(): void {
	localStorage.clear();
	localStorage.setItem("musepi-gui-pet", "1");
	localStorage.setItem("musepi-gui-pet-mode", "desktop");
	localStorage.setItem("musepi-gui-pet-capsule-style", "muse");
}

async function renderPage(root: HTMLElement, action: "trial" | "apply" | "undo" | "error"): Promise<void> {
	resetPrefs();
	const ctx = makeRpc();
	(window as unknown as { __W556?: unknown }).__W556 = ctx;
	await mount(
		<PromptProvider>
			<div
				data-w556-page
				style={{
					width: "100%",
					maxWidth: 860,
					padding: "18px 22px 26px",
					background: "var(--color-background)",
					color: "var(--color-text)",
				}}
			>
				<PetSettingsPage rpc={ctx.rpc} />
			</div>
		</PromptProvider>,
		root,
	);
	await sleep(220);
	if (action === "trial") {
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-agent-design-state="waiting"]')?.click();
			await sleep(160);
		});
	}
	if (action === "apply" || action === "undo" || action === "error") {
		let restoreStorage: (() => void) | null = null;
		if (action === "error") {
			const real = globalThis.localStorage;
			const original = real.setItem.bind(real);
			const wrapper = {
				getItem: (key: string) => real.getItem(key),
				setItem: (key: string, value: string) => {
					if (key === "musepi-gui-petdex") {
						const err = new Error("quota exceeded");
						err.name = "QuotaExceededError";
						throw err;
					}
					original(key, value);
				},
				removeItem: (key: string) => real.removeItem(key),
				clear: () => real.clear(),
				key: (index: number) => real.key(index),
				get length() {
					return real.length;
				},
			};
			Object.defineProperty(globalThis, "localStorage", {
				value: wrapper,
				configurable: true,
				writable: true,
			});
			restoreStorage = () => {
				Object.defineProperty(globalThis, "localStorage", {
					value: real,
					configurable: true,
					writable: true,
				});
			};
		}
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-agent-design-apply="moss-fox"]')?.click();
			await sleep(120);
		});
		await act(async () => {
			document.querySelector<HTMLButtonElement>(".gui-dialog--confirm .gui-btn-primary")?.click();
			await sleep(420);
		});
		if (action === "undo") {
			await act(async () => {
				document.querySelector<HTMLButtonElement>("[data-agent-design-undo]")?.click();
				await sleep(200);
			});
		}
		restoreStorage?.();
	}
}

function measurePage(body: ParentNode) {
	const ctx = (window as unknown as { __W556?: ReturnType<typeof makeRpc> }).__W556;
	const preview = body.querySelector<HTMLElement>("[data-pet-capsule-preview]");
	const petdex = JSON.parse(localStorage.getItem("musepi-gui-petdex") ?? "[]") as SpritePackage[];
	const row = body.querySelector<HTMLElement>('[data-agent-design="moss-fox"]');
	const errorEl = body.querySelector<HTMLElement>("[data-agent-design-error]");
	const errorsEl = body.querySelector<HTMLElement>("[data-agent-design-errors]");
	return {
		designCount: body.querySelectorAll("[data-agent-design]").length,
		rowText: row?.textContent?.replace(/\s+/g, " ").trim() ?? "",
		rowPreviewState: row?.getAttribute("data-agent-design-preview-state") ?? "",
		trialPreview: preview?.getAttribute("data-agent-design-trial-preview") ?? "",
		trialState: preview?.getAttribute("data-agent-design-trial-state") ?? "",
		capsuleHasWorking: preview?.innerHTML.includes(URLS.working) ?? false,
		capsuleHasWaiting: preview?.innerHTML.includes(URLS.waiting) ?? false,
		capsuleHasIdle: preview?.innerHTML.includes(URLS.idle) ?? false,
		selectedId: localStorage.getItem("musepi-gui-pet-id") ?? "",
		petdexCount: petdex.length,
		petdexFormat: petdex[0]?.format ?? "",
		hasUndo: body.querySelector("[data-agent-design-undo-bar]") !== null,
		appliedBadge: body.querySelector("[data-agent-design-applied]") !== null,
		errorVisible: errorEl !== null,
		errorText: errorEl?.textContent?.trim() ?? "",
		invalidEntriesVisible: errorsEl !== null,
		calls: ctx?.calls ?? [],
	};
}

function capsuleArt(): CompanionArtDescriptor {
	const pkg: SpritePackage = {
		id: "agent-moss-fox",
		displayName: "苔绿小狐",
		spritesheet: URLS.idle,
		width: 64,
		height: 64,
		format: "svgset",
		rows: [1],
		svgStates: URLS,
		contentH: 64,
		smooth: true,
		importedAt: 1,
		provenance: { source: "agent", id: "moss-fox" },
	};
	return { mode: "vector", kind: "petdex", pkg };
}

async function renderCapsules(root: HTMLElement): Promise<void> {
	resetPrefs();
	const art = capsuleArt();
	const noop = (): void => {};
	const states = [
		{ name: "idle", mood: "rest", state: "idle" },
		{ name: "working", mood: "working", state: "working" },
		{ name: "waiting", mood: "waiting", state: "notifying" },
		{ name: "failed", mood: "error", state: "alerting" },
	] as const;
	await mount(
		<div
			data-w556-capsules
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: 18,
				padding: "22px 24px",
				background: "var(--color-background)",
				color: "var(--color-text)",
			}}
		>
			{states.map(entry => (
				<div
					key={entry.name}
					data-w556-capsule={entry.name}
					style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "center" }}
				>
					<CompanionCapsuleWindow
						kind="pure"
						art={art}
						name="苔绿小狐"
						expanded={false}
						hideLabel="隐藏桌宠"
						onHide={noop}
						mood={entry.mood}
						state={entry.state}
						onPointerDown={noop}
						onPointerMove={noop}
						onPointerUp={noop}
						onPointerCancel={noop}
						onLostPointerCapture={noop}
						onContextMenu={noop}
					/>
					<span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>{entry.name}</span>
				</div>
			))}
		</div>,
		root,
	);
	await sleep(200);
}

function measureCapsules(body: ParentNode) {
	const result: Record<string, unknown> = {};
	for (const name of ["idle", "working", "waiting", "failed"] as const) {
		const el = body.querySelector<HTMLElement>(`[data-w556-capsule="${name}"]`);
		result[`${name}Ok`] = el?.innerHTML.includes(URLS[name]) ?? false;
	}
	result.capsuleCount = body.querySelectorAll("[data-w556-capsule]").length;
	return result;
}

export default {
	"w556-design-trial": {
		capture: "[data-w556-page]",
		render: (root: HTMLElement) => renderPage(root, "trial"),
		measure: measurePage,
		expect: {
			designCount: 1,
			rowPreviewState: "waiting",
			trialPreview: "moss-fox",
			trialState: "waiting",
			capsuleHasWaiting: true,
			selectedId: "",
			petdexCount: 0,
			invalidEntriesVisible: true,
		},
	},
	"w556-design-applied": {
		capture: "[data-w556-page]",
		render: (root: HTMLElement) => renderPage(root, "apply"),
		measure: measurePage,
		expect: {
			selectedId: "agent-moss-fox",
			petdexCount: 1,
			petdexFormat: "svgset",
			hasUndo: true,
			appliedBadge: true,
			capsuleHasIdle: true,
		},
	},
	"w556-design-undo": {
		capture: "[data-w556-page]",
		render: (root: HTMLElement) => renderPage(root, "undo"),
		measure: measurePage,
		expect: {
			selectedId: "musepi-note-bot",
			petdexCount: 0,
			hasUndo: false,
			appliedBadge: false,
		},
	},
	"w556-design-error": {
		capture: "[data-w556-page]",
		render: (root: HTMLElement) => renderPage(root, "error"),
		measure: measurePage,
		expect: {
			errorVisible: true,
			selectedId: "",
			petdexCount: 0,
			hasUndo: false,
		},
	},
	"w556-capsule-states": {
		capture: "[data-w556-capsules]",
		render: renderCapsules,
		measure: measureCapsules,
		expect: {
			idleOk: true,
			workingOk: true,
			waitingOk: true,
			failedOk: true,
			capsuleCount: 4,
		},
	},
} satisfies Record<string, GuiScenario>;
