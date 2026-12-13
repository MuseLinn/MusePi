/**
 * Plugin detail components section (dsh row shape): icon tile left, title +
 * description + mono id/@package meta right, status dot and switch kept at
 * the right edge, count header in 共N个·运行中·已停用口径. Mounts the REAL
 * PluginDetailDialog with a computer-shaped item so the probe measures the
 * production row layout, not a copy.
 */
import type { ExtensionItem } from "@musepi/client-core/src/lib/slot-registry";
import { PluginDetailDialog } from "@musepi/client-ui-plugin-market/src/client/PluginDetailDialog";
import bannerSvg from "../../../../packages/coding-agent/src/plugins/io/computer/banner.svg" with { type: "text" };
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, measure, mount, sleep } from "../gui-probe-helpers";

const banner = `data:image/svg+xml;utf8,${encodeURIComponent(bannerSvg)}`;

const item: ExtensionItem = {
	id: "computer",
	kind: "computer",
	name: "computer",
	displayName: "Computer Use",
	description: "Operate the host desktop through screenshots, input and the accessibility tree.",
	icon: "💻",
	banner,
	builtin: true,
	path: "packages/coding-agent/src/plugins/io/computer/index.ts",
	source: { provider: "builtin", providerName: "MusePi", level: "native" },
	state: "active",
	components: [
		{
			id: "computer-service",
			name: "Computer service",
			label: "Computer service",
			description:
				"Tool registration plus the supervisor/worker pair that executes desktop scripts. The package switch above is this component's switch.",
			icon: "💻",
			packageName: "musepi-computer",
			enabled: true,
			canToggle: false,
		},
		{
			id: "computer-backend",
			name: "Native desktop backend",
			label: "Native desktop backend",
			description: "pi-natives desktop backend (screenshots, background input, accessibility).",
			icon: "⚙️",
			packageName: "@musepi/pi-natives",
			enabled: true,
			canToggle: false,
		},
		{
			id: "computer-preview",
			name: "Desktop preview",
			label: "Desktop preview",
			description: "Picture-in-picture desktop preview (ComputerViewerPip and its bypass frames).",
			icon: "🖼",
			packageName: "ComputerViewerPip",
			enabled: true,
			canToggle: false,
		},
		{
			id: "computer-glow",
			name: "Screen glow overlay",
			label: "Screen glow overlay",
			description: "Full-screen glow overlay chain (target outline, virtual pointer, status badge).",
			icon: "✨",
			packageName: "electron/glow.html",
			enabled: false,
			canToggle: false,
		},
	],
	config: [
		{ key: "computer.blockPreview", type: "boolean", label: "computer.blockPreview", default: false },
		{ key: "computer.blockAnimations", type: "boolean", label: "computer.blockAnimations", default: false },
		{ key: "computer.blockSystemInput", type: "boolean", label: "computer.blockSystemInput", default: false },
	] as ExtensionItem["config"],
};

export default {
	"plugin-components": {
		capture: ".gui-plugin-dialog",
		async render(root: HTMLElement) {
			await mount(
				<PluginDetailDialog open item={item} rpc={null} onClose={() => {}} onError={() => {}} />,
				root,
			);
			await sleep(400);
		},
		async measure(body: Document) {
			const first = body.querySelector(".gui-plugin-component-row") as HTMLElement | null;
			return {
				elements: measure(body, {
					dialog: ".gui-plugin-dialog",
					banner: ".gui-plugin-banner",
					firstRow: ".gui-plugin-component-row",
					meta: ".gui-plugin-component-meta",
				}),
				rowCount: countAll(body, ".gui-plugin-component-row"),
				metaCount: countAll(body, ".gui-plugin-component-meta"),
				firstRowHeight: first ? first.getBoundingClientRect().height : 0,
				metaText: body.querySelector(".gui-plugin-component-meta")?.textContent ?? "",
			};
		},
		expect: {
			rowCount: 4,
			metaCount: 4,
			firstRowHeight: { min: 40 },
			metaText: "computer-service@musepi-computer",
		},
	},
} satisfies Record<string, GuiScenario>;
