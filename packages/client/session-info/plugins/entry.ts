/**
 * The session info card's "plugins" section.
 *
 * A component of `musepi-session-info` rather than a package of its own: the
 * card renders this section and the subagent one side by side, they share a
 * lifecycle (the card's), and nobody wants one without the other. As two
 * packages that was two discovery hits, two plugin ids and two enable switches
 * for one card.
 */
interface SessionInfoSectionApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string }): void;
	};
}

export default function pluginsSection(ctx: SessionInfoSectionApi): void {
	ctx.slots.register({
		slot: "chat.session-info.plugins",
		moduleUrl: "./page.tsx",
		label: "插件",
	});
}
