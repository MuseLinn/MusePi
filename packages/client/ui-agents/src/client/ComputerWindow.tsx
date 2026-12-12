/**
 * 「这台电脑」——一个独立的多 tab 窗口，讲清一个 Bot 的电脑。
 *
 * 四个 tab 各自回答一个不同的问题，这个划分是有意义的，不是凑数：
 *
 * - **屏幕**：它现在在你哪块屏上，在做什么，你能不能接手。
 * - **浏览器**：它开着哪些受管页面、登录了哪些站点。
 * - **数据**：它能读到哪些会话、记忆与产出。
 * - **文件**：它能碰的工作目录。
 *
 * 下面那栏「工作位置」是整个窗口的**授权底座**：上面四个 tab 展示的是
 * "现在是什么"，这一栏决定"可以是哪一个"。所以它不在某个 tab 里面，
 * 而是常驻——换位置会让上面四个 tab 的内容全部换掉，把它塞进其中一个
 * 会让人以为只影响那一页。
 *
 * 位置用的是 `computerProvider` 槽位：同一时刻只有一个 provider 接单，
 * 没注册时由 worker 内置的桌面会话回答。界面上的六选一就是那个槽位的
 * 可读投影——不自创第二套位置概念。
 */

import type { TranslationKey } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import type { ComputerControl } from "@musepi/client-core/src/lib/computer-control";
import { type ComputerPlace, placeChoices, resolvePlace } from "@musepi/client-core/src/lib/computer-place";
import type { ViewerFrame } from "@musepi/client-core/src/lib/computer-viewer";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useState } from "react";
import { ControlBar } from "./ComputerControlBar";

export type ComputerTabId = "home" | "browser" | "data" | "files";

const TABS: ReadonlyArray<{ id: ComputerTabId; labelKey: TranslationKey }> = [
	{ id: "home", labelKey: "tools.computerTabsHome" },
	{ id: "browser", labelKey: "tools.computerTabsBrowser" },
	{ id: "data", labelKey: "tools.computerTabsData" },
	{ id: "files", labelKey: "tools.computerTabsFiles" },
];

interface ComputerWindowProps {
	/** 这个窗口属于哪个 Bot（显示在标题与屏幕标题里）。 */
	/** Tab to open on (the pane's browser/files rows land here directly). */
	initialTab?: ComputerTabId;
	botName: string;
	/** 当前控制状态。 */
	control: ComputerControl;
	/** 最新一帧（实时或保留的静帧）。 */
	frame?: ViewerFrame;
	/** 这一帧是不是正在产生。 */
	live: boolean;
	cwd?: string | null;
	/** 浏览器的受管页面标题列表（没有就显示空态）。 */
	browserPages?: readonly string[];
	/** 已登录站点数。 */
	signedInSites?: number;
	/** 当前位置；`auto` 表示由它自己挑。 */
	place: ComputerPlace;
	/** 哪些位置现在真的能选（不可达的显示原因而不是禁用得无声无息）。 */
	reachable?: Partial<Record<ComputerPlace, boolean>>;
	busy?: boolean;
	onPlaceChange?(next: ComputerPlace): void;
	onTakeOver?(): void;
	onHandBack?(): void;
	onContinue?(): void;
	onStop?(): void;
	/** 打开工作目录所在的文件面板。 */
	onOpenFiles?(path: string): void;
	onClose?(): void;
}

/** 窗口里的一个空白态：说清这里会出现什么，而不是"暂无数据"。 */
function EmptyNote({ text }: { text: string }): ReactNode {
	return <p className="cw-empty">{text}</p>;
}

export function ComputerWindow({
	initialTab,
	botName,
	control,
	frame,
	live,
	cwd = null,
	browserPages,
	signedInSites,
	place,
	reachable,
	busy = false,
	onPlaceChange,
	onTakeOver,
	onHandBack,
	onContinue,
	onStop,
	onOpenFiles,
	onClose,
}: ComputerWindowProps): ReactNode {
	const [tab, setTab] = useState<ComputerTabId>(initialTab ?? "home");
	const effective = resolvePlace(place);

	return (
		<div className="cw" data-computer-window="" data-control={control.state}>
			<header className="cw-head">
				{/* The tab strip is the window's own, not the panel's: this is a
				 * separate surface with its own four questions. */}
				<nav className="cw-tabs" role="tablist" aria-label={t("tools.computerWindowTitle")}>
					{TABS.map(item => (
						<button
							key={item.id}
							type="button"
							role="tab"
							aria-selected={tab === item.id}
							className="cw-tab"
							data-active={tab === item.id ? "" : undefined}
							onClick={() => setTab(item.id)}
						>
							{t(item.labelKey)}
						</button>
					))}
				</nav>
				{onClose ? (
					<button type="button" className="cw-close" aria-label={t("tools.computerClose")} onClick={onClose}>
						<Icon name="close" />
					</button>
				) : null}
			</header>

			<div className="cw-body">
				{tab === "home" ? (
					<>
						<div className="cw-screen-head">
							<span className="cw-screen-title">{t("tools.computerPreviewOf", { name: botName })}</span>
							<span className="cw-screen-place">{t(placeLabelKey(effective))}</span>
						</div>
						{/* The stage keeps one proportion for every frame, so a
						 * 21:9 capture and a 16:10 one do not make the window
						 * jump as frames arrive. */}
						<div className="cw-stage" data-live={live ? "" : undefined}>
							{frame ? (
								<img
									className="cw-stage-frame"
									src={`data:${frame.mimeType};base64,${frame.data}`}
									alt={live ? t("tools.computerViewerLive") : t("tools.computerViewerRecent")}
									draggable={false}
								/>
							) : (
								<div className="cw-stage-idle">
									<Icon name="computer" className="cw-stage-idle-icon" />
									<span>{t("tools.computerNotInUse")}</span>
								</div>
							)}
						</div>
						{/* Who is holding the machine, and the one action that
						 * changes it. A state, not two switches. */}
						<ControlBar
							control={control}
							busy={busy}
							onTakeOver={onTakeOver}
							onHandBack={onHandBack}
							onContinue={onContinue}
							onStop={onStop}
						/>
					</>
				) : tab === "browser" ? (
					<section className="cw-section">
						<div className="cw-section-label">{t("tools.computerTabsBrowser")}</div>
						{browserPages && browserPages.length > 0 ? (
							<ul className="cw-list">
								{browserPages.map(page => (
									<li key={page} className="cw-row">
										<Icon name="global" className="cw-row-icon" />
										<span className="cw-row-label">{page}</span>
									</li>
								))}
							</ul>
						) : (
							<EmptyNote text={t("tools.computerBrowserEmpty")} />
						)}
						<div className="cw-row cw-row--static">
							<Icon name="key" className="cw-row-icon" />
							<span className="cw-row-label">{t("tools.computerSites")}</span>
							<span className="cw-row-value">
								{signedInSites && signedInSites > 0
									? t("tools.computerSitesCount", { count: signedInSites })
									: t("tools.computerSitesNone")}
							</span>
						</div>
					</section>
				) : tab === "data" ? (
					<section className="cw-section">
						<div className="cw-section-label">{t("tools.computerTabsData")}</div>
						<EmptyNote text={t("tools.computerDataEmpty")} />
					</section>
				) : (
					<section className="cw-section">
						<div className="cw-section-label">{t("tools.computerTabsFiles")}</div>
						{cwd ? (
							<button type="button" className="cw-row" onClick={() => onOpenFiles?.(cwd)}>
								<Icon name="folder" className="cw-row-icon" />
								<span className="cw-row-label">{cwd}</span>
								<Icon name="arrow-right-s" className="cw-row-go" />
							</button>
						) : (
							<EmptyNote text={t("tools.computerFilesEmpty")} />
						)}
					</section>
				)}
			</div>

			{/* The workplace is the window's base, not one of its tabs: changing
			 * it swaps what EVERY tab shows. Putting it inside a tab would read
			 * as affecting only that page. */}
			<footer className="cw-foot">
				<ComputerPlaces
					botName={botName}
					place={place}
					reachable={reachable}
					busy={busy}
					onPlaceChange={onPlaceChange}
				/>
			</footer>
		</div>
	);
}

/** 位置 → 它自己的名字，用作屏幕标题右上角那行。 */
/**
 * The workplace tiles （工作位置）, shared by the full window's footer and the
 * bot pane's computer page — one tile grid, two surfaces, so the choices and
 * their unavailable hints cannot drift between them.
 */
export function ComputerPlaces({
	botName,
	place,
	reachable,
	busy = false,
	onPlaceChange,
}: {
	botName: string;
	place: ComputerPlace;
	reachable?: Partial<Record<ComputerPlace, boolean>>;
	busy?: boolean;
	onPlaceChange?(next: ComputerPlace): void;
}): ReactNode {
	const effective = resolvePlace(place);
	const choices = placeChoices();
	return (
		<>
			<div className="cw-foot-title">{t("tools.computerWorkplaceOf", { name: botName })}</div>
			<div className="cw-places" role="radiogroup" aria-label={t("tools.computerWorkplace")}>
				{choices.map(choice => {
					const selected = choice.id === effective;
					const ok = reachable?.[choice.id] !== false;
					return (
						<button
							key={choice.id}
							type="button"
							role="radio"
							aria-checked={selected}
							className="cw-place"
							data-place={choice.id}
							data-selected={selected ? "" : undefined}
							data-unavailable={ok ? undefined : ""}
							disabled={busy || !ok || !onPlaceChange}
							onClick={() => onPlaceChange?.(choice.id)}
						>
							<Icon name={choice.icon} className="cw-place-icon" />
							<span className="cw-place-label">{t(choice.labelKey)}</span>
							{!ok ? (
								<span className="cw-place-hint">{t("tools.computerPlaceUnavailable")}</span>
							) : choice.id === "cloud" || choice.id === "vm" ? (
								<span className="cw-place-hint">{t(choice.hintKey)}</span>
							) : null}
						</button>
					);
				})}
			</div>
			<p className="cw-foot-note">{t("tools.computerPlaceNote")}</p>
		</>
	);
}

function placeLabelKey(place: ComputerPlace): TranslationKey {
	switch (place) {
		case "browser":
			return "tools.computerPlaceBrowser";
		case "cloud":
			return "tools.computerPlaceCloud";
		case "vm":
			return "tools.computerPlaceVm";
		case "off":
			return "tools.computerPlaceOff";
		case "local":
			return "tools.computerPlaceLocal";
		default:
			return "tools.computerPlaceAuto";
	}
}
