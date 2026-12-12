/**
 * A brand-new bot's first screen.
 *
 * The intro is the only place a person says what the bot is FOR, and it is
 * shown exactly once — on a bot with no messages. It was never rendered by a
 * scenario, so nothing caught that its input was 32px, under the touch floor on
 * the screen a phone reaches first.
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";
import { BotIntro } from "@musepi/client-ui-agents/src/client/BotIntro";

export default {
  "bot-intro": {
    capture: ".gui-bot-intro",
    async render(root: HTMLElement) {
      await mount(
        <div style={{ width: 600, padding: 24 }}>
          <BotIntro rpc={{ request: async () => ({ ok: true }) } as never} bot={{ botId: "new-bot", name: "新 bot" }} hasMessages={false} />
        </div>,
        root,
      );
      await new Promise(r => setTimeout(r, 400));
    },
    async measure(body: ParentNode) {
      const intro = body.querySelector<HTMLElement>(".gui-bot-intro");
      const input = intro?.querySelector<HTMLInputElement>("input");
      const btn = intro?.querySelector<HTMLButtonElement>("button");
      const ib = input?.getBoundingClientRect();
      return {
        elements: { intro: readElement(intro) },
        present: Boolean(intro),
        title: intro?.querySelector(".gui-bot-intro-title")?.textContent ?? "",
        placeholder: input?.placeholder ?? "",
        inputH: ib ? Math.round(ib.height) : 0,
        saveDisabled: btn?.disabled ?? null,
      };
    },
    expect: { present: true, inputH: { min: 36 } },
  },
} satisfies Record<string, GuiScenario>;
