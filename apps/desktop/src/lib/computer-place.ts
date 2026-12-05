/**
 * 「工作位置」——这个 Bot 从哪儿操作电脑。
 *
 * 六个位置不是一个 UI 自由选项，每一个都对应宿主里谁在回答 `computer`
 * 调用：
 *
 * | 位置 | 谁回答 |
 * | --- | --- |
 * | `auto` | 不指定，槽位空时由 worker 内置桌面会话回答 |
 * | `local` | 同上，但意图是"就是你眼前这块屏" |
 * | `browser` | 受管浏览器通道 |
 * | `cloud` / `vm` | 需要先连一个远程 provider，没连就是不可达 |
 * | `off` | 不注册任何 provider，也不开工具 |
 *
 * `auto` 与 `local` 在后端最终跑的是同一个内置会话，但它们**不是一个选项**：
 * 一个说"你挑"，一个说"就用这块屏"。合并它们会让一个想锁定本机的用户
 * 每轮都被重新猜一次。
 */
import type { TranslationKey } from "@musepi/client-core";

export type ComputerPlace = "auto" | "local" | "browser" | "cloud" | "vm" | "off";

export interface ComputerPlaceChoice {
	readonly id: ComputerPlace;
	readonly labelKey: TranslationKey;
	readonly hintKey: TranslationKey;
	/** 图标名，只取本项目牌子集里真有的那几个。 */
	readonly icon: "sparkling" | "cloud" | "stack" | "computer" | "global" | "cloud-off";
}

/**
 * 六个位置，按"离你多近"排：自动 → 远程桌面 → 本机 → 浏览器 → 关。
 *
 * 顺序是有意的：一个人打开这个选择时，最常问的是"能不能就在这台机器上"，
 * 所以本机紧挨着自动；云与私有放在最前，因为它们是需要先准备的东西——
 * 没准备好时它们显示为不可达，而不是被藏起来（藏起来会让人以为没有）。
 */
export function placeChoices(): readonly ComputerPlaceChoice[] {
	return [
		{ id: "auto", labelKey: "tools.computerPlaceAuto", hintKey: "tools.computerPlaceAutoHint", icon: "sparkling" },
		{ id: "cloud", labelKey: "tools.computerPlaceCloud", hintKey: "tools.computerPlaceCloudHint", icon: "cloud" },
		{ id: "vm", labelKey: "tools.computerPlaceVm", hintKey: "tools.computerPlaceVmHint", icon: "stack" },
		{ id: "local", labelKey: "tools.computerPlaceLocal", hintKey: "tools.computerPlaceLocalHint", icon: "computer" },
		{
			id: "browser",
			labelKey: "tools.computerPlaceBrowser",
			hintKey: "tools.computerPlaceBrowserHint",
			icon: "global",
		},
		{ id: "off", labelKey: "tools.computerPlaceOff", hintKey: "tools.computerPlaceOffHint", icon: "cloud-off" },
	];
}

const PLACES: ReadonlySet<string> = new Set(["auto", "local", "browser", "cloud", "vm", "off"]);

/** 这个字符串是不是一个合法位置。盘上/设置里的脏值不能变成一个新的位置。 */
export function isComputerPlace(value: unknown): value is ComputerPlace {
	return typeof value === "string" && PLACES.has(value);
}

/** 读出来的位置折成一个能用的值；读不懂就是 `auto`。 */
export function resolvePlace(value: unknown): ComputerPlace {
	return isComputerPlace(value) ? value : "auto";
}
