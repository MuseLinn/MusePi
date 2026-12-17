/**
 * W456 primary rail morphicons: 问题与拉取请求 (prboard), 产物 (artifacts) and
 * 收件箱 (notifications) now carry the same idle→current glyph morph as the
 * other primary destinations. Each scenario mounts an idle rail beside an
 * active rail and reads the rendered SVG path data: a static glyph renders the
 * SAME path in both rails, a morph renders a different current path.
 */
import type { CSSProperties } from "react";
import { Bell, BellRing, House as HouseNode, HousePlus, Layers, Layers2 } from "lucide";
import { AppRail } from "@musepi/client-ui-layout/src/client/AppRail";
import { railDestinationsFrom } from "../../src/lib/rail-destinations";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount } from "../gui-probe-helpers";

type Target = "artifacts" | "notifications" | "prboard";

function destinationsFor(target: Target | null) {
	const builtin = [
		{ id: "home", label: "rail sessions", icon: "chat-1", panelId: "home", order: 0 },
		{ id: "artifacts", label: "tools.artifacts", icon: "stack", order: 35 },
		{ id: "notifications", label: "shell.notificationInbox", icon: "notification-3", order: 1000 },
	];
	const contributed = [
		{
			id: "prboard",
			label: "settings.prBoard",
			icon: "git-pull-request",
			order: 30,
			morphIcon: { idle: "prboard", current: "prboard" },
		},
	];
	// Mirrors app.tsx builtinDecorations + prboard plugin registration.
	const decorations = {
		home: {
			morphIcon: { idle: HouseNode, current: HousePlus },
			active: false,
			onSelect: () => {},
		},
		artifacts: {
			morphIcon: { idle: Layers, current: Layers2 },
			active: target === "artifacts",
			onSelect: () => {},
		},
		notifications: {
			morphIcon: { idle: Bell, current: BellRing },
			active: target === "notifications",
			unread: true,
			onSelect: () => {},
		},
	};
	return railDestinationsFrom(
		builtin as never,
		contributed as never,
		decorations,
		target === "prboard" ? "prboard" : null,
		() => {},
	);
}

const rails = (target: Target) => (
	<div
		className="gui-w456-rails"
		style={{ display: "flex", gap: 24, padding: 16, background: "var(--color-background)" } as CSSProperties}
	>
		<div>
			<div style={{ fontSize: 11, color: "var(--color-text-muted)", marginBottom: 6 }}>idle</div>
			<div className="gui-main" style={{ width: 248, height: 320 } as CSSProperties}>
				<AppRail
					destinations={destinationsFor(null)}
					panelAvailable
					onTogglePanel={() => {}}
					expanded
					onToggleExpanded={() => {}}
				/>
			</div>
		</div>
		<div>
			<div style={{ fontSize: 11, color: "var(--color-text-muted)", marginBottom: 6 }}>current</div>
			<div className="gui-main" style={{ width: 248, height: 320 } as CSSProperties}>
				<AppRail
					destinations={destinationsFor(target)}
					panelAvailable
					onTogglePanel={() => {}}
					expanded
					onToggleExpanded={() => {}}
				/>
			</div>
		</div>
	</div>
);

function glyphs(body: ParentNode, target: Target) {
	const buttons = [...body.querySelectorAll<HTMLElement>(`[data-rail-destination="${target}"]`)];
	const read = (button: HTMLElement | undefined) => {
		const svg = button?.querySelector("svg");
		const paths = [...(button?.querySelectorAll("path") ?? [])]
			.map(path => path.getAttribute("d") ?? "")
			.filter(Boolean);
		return { paths, rendered: (svg?.getBoundingClientRect().width ?? 0) > 0 };
	};
	const idle = read(buttons[0]);
	const active = read(buttons[1]);
	return {
		idlePathCount: idle.paths.length,
		activePathCount: active.paths.length,
		idleRendered: idle.rendered,
		activeRendered: active.rendered,
		differentPath: JSON.stringify(idle.paths) !== JSON.stringify(active.paths),
		idleAria: buttons[0]?.getAttribute("aria-current") ?? null,
		activeAria: buttons[1]?.getAttribute("aria-current") ?? null,
	};
}

async function renderPair(root: HTMLElement, target: Target): Promise<void> {
	await mount(rails(target), root);
}

function scenarioFor(target: Target): GuiScenario {
	return {
		capture: ".gui-w456-rails",
		render: (root: HTMLElement) => renderPair(root, target),
		measure: (body: ParentNode) => glyphs(body, target),
		expect: {
			idlePathCount: { min: 1 },
			activePathCount: { min: 1 },
			idleRendered: true,
			activeRendered: true,
			differentPath: true,
			idleAria: null,
			activeAria: "page",
		},
	};
}

export default {
	"w456-rail-morph-artifacts": scenarioFor("artifacts"),
	"w456-rail-morph-notifications": scenarioFor("notifications"),
	"w456-rail-morph-prboard": scenarioFor("prboard"),
} satisfies Record<string, GuiScenario>;
