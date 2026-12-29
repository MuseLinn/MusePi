import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { activateSttEngine } from "@musepi/pi-coding-agent/voice/engine-registry";

export const name = "stt-engine-qwen3";

export default function qwen3(ctx: PluginAPI): void {
	ctx.effect!(() => activateSttEngine("qwen3"), "stt-engine:qwen3");
}
