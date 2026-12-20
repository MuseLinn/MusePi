/**
 * Companion drawing-style labels (vector companion / spritesheet), shared by
 * the companion settings page and onboarding personalization. The core
 * translation map is a frozen client-core dependency, so shell-owned strings
 * register here through the same runtime seam plugins use.
 *
 * Import this file for side effects wherever the style control renders.
 */
import { registerTranslations } from "@musepi/client-core";

const zhPetStyle = {
	"settings.petStyle": "形象类型",
	"settings.petStyleDescription": "矢量形象由代码绘制，像素宠物支持在线绘制与自定义编辑，雪碧图按行帧播放。",
	"settings.petStyleVector": "矢量形象",
	"settings.petStylePixel": "像素宠物",
	"settings.petStyleSprite": "雪碧图",
} as const;

registerTranslations("zh-CN", zhPetStyle);

registerTranslations("en-US", {
	"settings.petStyle": "Companion format",
	"settings.petStyleDescription":
		"Vector companions are drawn in code; pixel pets can be painted and customized; spritesheets play frame rows.",
	"settings.petStyleVector": "Vector companion",
	"settings.petStylePixel": "Pixel pets",
	"settings.petStyleSprite": "Spritesheet",
} as const satisfies Record<keyof typeof zhPetStyle, string>);
