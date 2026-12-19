/**
 * Right-panel side question plugin (`panel.tab.side-question`).
 * Reuses the existing `/btw` slash command (`session.slashCommand`) so users
 * can ask quick questions without interrupting the main conversation.
 */
interface PanelSideQuestionPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-panel-side-question";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PanelSideQuestionPluginApi): void {
	ctx.slots.register({
		slot: "panel.tab.side-question",
		moduleUrl: "./page.tsx",
		label: "侧边提问",
		availability: "always",
	});
}
