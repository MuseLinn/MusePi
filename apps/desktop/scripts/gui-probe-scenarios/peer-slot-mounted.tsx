/**
 * A peer's slot with a plugin contribution mounted in it — rendered, not just
 * registered.
 *
 * The seam could be wired and still show nothing, and that is exactly what a
 * unit test of the registry cannot rule out. This mounts a real contribution
 * through the real `mountHostExtensions` path and photographs the slot, so the
 * claim "the plugin surface appears on a phone" is something a reader can see.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

/** A contribution body the blob-import path can evaluate. */
const MODULE_SOURCE = `
const h = globalThis.__PROBE_REACT__.createElement;
export default function ProbeCard(props) {
	return h("div", { style: {
		display: "flex", flexDirection: "column", gap: 4,
		padding: "12px 14px", margin: "0 12px 10px",
		borderRadius: 12, border: "0.5px solid var(--border)",
		background: "var(--bg-raised)",
	} },
		h("span", { style: { fontSize: 13, fontWeight: 600, color: "var(--fg)" } }, "插件分区"),
		h("span", { style: { fontSize: 12, color: "var(--fg-muted)" } },
			"由宿主下发，在手机上渲染（extensionId: " + props.extensionId + "）"),
	);
}
`;

type Registered = { slot: string; extensionId: string };

/** Install the registry the way production does, plus a recorder. */
function installRegistry(): Registered[] {
	const bySlot = new Map<string, Array<{ Component: unknown; extensionId: string; entryKinds: string[] }>>();
	const registered: Registered[] = [];
	const host = {
		register(slot: string, entryKinds: string[], Component: unknown, extensionId: string): void {
			const list = bySlot.get(slot) ?? [];
			const index = list.findIndex(entry => entry.extensionId === extensionId);
			if (index >= 0) list.splice(index, 1);
			list.push({ Component, extensionId, entryKinds });
			bySlot.set(slot, list);
			registered.push({ slot, extensionId });
		},
		getForSlot(slot: string): unknown[] {
			return bySlot.get(slot) ?? [];
		},
		get(slot: string, kind: string): unknown {
			const hit = (bySlot.get(slot) ?? []).find(
				item => item.entryKinds.includes(kind) || item.entryKinds.length === 0,
			);
			return hit ? { Component: hit.Component, extensionId: hit.extensionId } : undefined;
		},
	};
	(globalThis as Record<string, unknown>).MusePiCompatHost = host;
	return registered;
}

async function mountProbe(root: HTMLElement, reachable: boolean): Promise<void> {
	const react = await import("react");
	(globalThis as Record<string, unknown>).__PROBE_REACT__ = react;
	installRegistry();
	const { mountHostExtensions } = await import("@musepi/client-core/src/lib/peer-artifacts");
	const { CompatSlotHost } = await import("@musepi/client-core/src/lib/compat-slot-host");

	if (reachable) {
		await mountHostExtensions((async () => ({
			components: [{ extensionId: "probe-ext", slot: "main.conversation", code: MODULE_SOURCE }],
		})) as never);
	} else {
		await mountHostExtensions((async () => {
			throw new Error("host unreachable");
		}) as never);
	}

	await mount(
		(
			<div
				className="sh-app"
				data-surface="mobile"
				style={{ width: 390, height: 400, display: "flex", flexDirection: "column", background: "var(--bg)" }}
			>
				{/* A built-in row, so "the plugin appears beside the app's own UI" is
				 * visible rather than implied. */}
				<div className="sh-mobile-setting-row" style={{ padding: "12px 14px" }}>
					内建的会话信息
				</div>
				<CompatSlotHost slot="main.conversation" className="sh-compat-slot" />
			</div>
		) as never,
		root,
	);
	await sleep(300);
}

export default {
	"peer-slot-mounted": {
		capture: ".sh-app",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			await mountProbe(root, true);
		},
		async measure() {
			const slot = document.querySelector<HTMLElement>("[data-compat-slot='main.conversation']");
			const ext = document.querySelector<HTMLElement>("[data-compat-extension='probe-ext']");
			return {
				elements: { slot: readElement(slot), contribution: readElement(ext) },
				hasSlot: slot !== null,
				// The contribution rendered actual content, not an empty wrapper.
				renderedContent: (ext?.textContent ?? "").includes("插件分区"),
				// And it is visible, not collapsed to zero height.
				renderedHeight: ext === null ? 0 : Math.round(ext.getBoundingClientRect().height),
			};
		},
		expect: {
			hasSlot: true,
			renderedContent: true,
			contribution: { "box.h": { min: 40 } },
		},
	},
	"peer-slot-unreachable": {
		// The floor: no host, no plugin, and the built-in row is untouched.
		capture: ".sh-app",
		rootClasses: ["sh-mobile"],
		async render(root: HTMLElement) {
			await mountProbe(root, false);
		},
		async measure() {
			const app = document.querySelector<HTMLElement>(".sh-app");
			return {
				hasSlot: document.querySelector("[data-compat-slot]") !== null,
				builtInStillThere: (app?.textContent ?? "").includes("内建的会话信息"),
			};
		},
		expect: {
			hasSlot: false,
			builtInStillThere: true,
		},
	},
} satisfies Record<string, GuiScenario>;
