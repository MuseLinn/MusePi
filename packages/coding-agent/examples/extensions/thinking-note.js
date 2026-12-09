import { Container, Text } from "@musepi/pi-tui";

export const name = "thinking-note";
export const inject = [];

export function apply(ctx) {
    ctx.setLabel("Thinking note");
    ctx.ui.assistantThinking((context, theme) => {
        const container = new Container();
        container.addChild(new Text(theme.fg("dim", `thinking chars: ${context.text.length}`), 1, 0));
        return container;
    });
}
