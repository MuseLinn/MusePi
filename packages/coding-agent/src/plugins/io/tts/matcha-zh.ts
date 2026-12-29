import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { activateTtsEngine } from "@musepi/pi-coding-agent/voice/engine-registry";

export const name = "tts-engine-matcha-zh";

export default function matchaZh(ctx: PluginAPI): void {
	ctx.effect!(() => activateTtsEngine("matcha-zh"), "tts-engine:matcha-zh");
}
