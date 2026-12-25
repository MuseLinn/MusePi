import ClaudeColor from "@lobehub/icons/es/Claude/components/Color";
import ClaudeMono from "@lobehub/icons/es/Claude/components/Mono";
import CodeBuddyColor from "@lobehub/icons/es/CodeBuddy/components/Color";
import CodeBuddyMono from "@lobehub/icons/es/CodeBuddy/components/Mono";
import CodexColor from "@lobehub/icons/es/Codex/components/Color";
import CodexMono from "@lobehub/icons/es/Codex/components/Mono";
import DeepSeekColor from "@lobehub/icons/es/DeepSeek/components/Color";
import DeepSeekMono from "@lobehub/icons/es/DeepSeek/components/Mono";
import GrokMono from "@lobehub/icons/es/Grok/components/Mono";
import KimiColor from "@lobehub/icons/es/Kimi/components/Color";
import KimiMono from "@lobehub/icons/es/Kimi/components/Mono";
import OpenCodeMono from "@lobehub/icons/es/OpenCode/components/Mono";
import PiMono from "@lobehub/icons/es/Pi/components/Mono";
import WorkBuddyColor from "@lobehub/icons/es/WorkBuddy/components/Color";
import WorkBuddyMono from "@lobehub/icons/es/WorkBuddy/components/Mono";
import { useBrandIconStyle } from "@musepi/client-core/src/lib/brand-icon-style";
import type { FOREIGN_SESSION_SOURCE_IDS } from "@musepi/pi-wire";
import { Bot } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ComponentType, ReactNode } from "react";

type IconComponent = ComponentType<{ size?: number }>;
type SourceBrand = { mono: IconComponent; color?: IconComponent };

function brand(mono: IconComponent, color?: IconComponent): SourceBrand {
	return color ? { mono, color } : { mono };
}

export const SOURCE_BRANDS = {
	omp: brand(PiMono),
	pi: brand(PiMono),
	opencode: brand(OpenCodeMono),
	grok: brand(GrokMono),
	kimicode: brand(KimiMono, KimiColor),
	workbuddy: brand(WorkBuddyMono, WorkBuddyColor),
	codebuddy: brand(CodeBuddyMono, CodeBuddyColor),
	dsh: brand(DeepSeekMono, DeepSeekColor),
	deepseek: brand(DeepSeekMono, DeepSeekColor),
	claude: brand(ClaudeMono, ClaudeColor),
	codex: brand(CodexMono, CodexColor),
} as const;

type SourceWithoutMark = Exclude<(typeof FOREIGN_SESSION_SOURCE_IDS)[number], keyof typeof SOURCE_BRANDS>;
const _everySourceHasAMark: SourceWithoutMark extends never ? true : never = true;

/** Source mark in the active style, or the generic bot for an unknown source. */
export function SourceGlyph({ source, size }: { source: string; size: number }): ReactNode {
	const style = useBrandIconStyle();
	const sourceBrand = SOURCE_BRANDS[source as keyof typeof SOURCE_BRANDS];
	const Brand = style === "color" ? (sourceBrand?.color ?? sourceBrand?.mono) : sourceBrand?.mono;
	if (Brand) return <Brand size={size} />;
	return <MorphIcon icon={Bot} size={size} spring="snappy" />;
}
