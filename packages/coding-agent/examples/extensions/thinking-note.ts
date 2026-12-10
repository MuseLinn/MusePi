import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { Container, Text } from "@musepi/pi-tui";

export const name = "thinking-note";
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	ctx.setLabel("Thinking note");
	ctx.ui.assistantThinking((context, theme) => {
		const container = new Container();
		container.addChild(new Text(theme.fg("dim", `thinking chars: ${context.text.length}`), 1, 0));
		return container;
	});
}
