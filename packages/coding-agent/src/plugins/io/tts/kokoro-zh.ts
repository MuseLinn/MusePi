import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { activateTtsEngine } from "@musepi/pi-coding-agent/voice/engine-registry";

export const name = "tts-engine-kokoro-zh";

export default function kokoroZh(ctx: PluginAPI): void {
	ctx.effect!(() => activateTtsEngine("kokoro-zh"), "tts-engine:kokoro-zh");
}
