/**
 * The bot look picker's tab shell — ONE component for both surfaces that
 * choose a face: the manage pane's popover and the create dialog.
 *
 * Tabs: 形象 (the host's BotAppearancePicker node) / 照片 (current photo,
 * remove, upload) / 头像库 (the host's BotAvatarLibrary node, which also
 * carries generation). The hosts differ only in write semantics, handed
 * in as callbacks: manage writes through immediately, create holds a
 * pending photo until Confirm. The reset action trails the tab row on
 * surfaces that have one (manage popover head).
 */
import { Segmented, t } from "@musepi/client-core";
import { readPhotoFile } from "@musepi/client-core/src/lib/bot-photo";
import type { ReactNode } from "react";
import { useRef, useState } from "react";

export type BotLookTab = "bot" | "upload" | "library";

export function BotLookTabs({
	botTab,
	libraryTab,
	photoSrc,
	photoActive,
	onPickCurrentPhoto,
	onRemovePhoto,
	onUploadPhoto,
	reset,
}: {
	/** The 形象 panel (BotAppearancePicker with the host's write callbacks). */
	botTab: ReactNode;
	/** The 头像库 panel (BotAvatarLibrary, incl. its generate section). */
	libraryTab: ReactNode;
	/** Current photo data URL, when the bot/draft has one. */
	photoSrc?: string | null;
	/** Whether the photo is the selected face. */
	photoActive: boolean;
	/** The current-photo thumb clicked: make the photo the face. */
	onPickCurrentPhoto(): void;
	onRemovePhoto(): void;
	/** A file picked in the 照片 tab, already read as a data URL. */
	onUploadPhoto(dataUrl: string): void;
	/** Trailing head action (manage popover's reset-to-default). */
	reset?: ReactNode;
}): ReactNode {
	const [tab, setTab] = useState<BotLookTab>("bot");
	const photoInputRef = useRef<HTMLInputElement | null>(null);
	return (
		<>
			<div className="gui-bot-look-pop-head">
				<Segmented<BotLookTab>
					value={tab}
					options={[
						{ value: "bot", label: t("agents.botsAvatar") },
						{ value: "upload", label: t("agents.botsPhoto") },
						{ value: "library", label: t("agents.botsAvatarLibraryTab") },
					]}
					onChange={setTab}
					ariaLabel={t("agents.botsLookEdit")}
					className="gui-bot-look-pop-tabs"
				/>
				{reset}
			</div>
			{tab === "bot" ? (
				botTab
			) : tab === "upload" ? (
				<div className="gui-bot-look-pop-upload">
					{photoSrc ? (
						<>
							<button
								type="button"
								role="radio"
								aria-checked={photoActive}
								aria-label={t("agents.botsPhoto")}
								data-bot-photo-current=""
								className={`gui-bot-look-photo-thumb${photoActive ? " gui-bot-look-photo-thumb--active" : ""}`}
								onClick={onPickCurrentPhoto}
							>
								<img src={photoSrc} alt="" draggable={false} />
							</button>
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-bot-photo-remove=""
								onClick={onRemovePhoto}
							>
								{t("agents.botsPhotoRemove")}
							</button>
						</>
					) : null}
					<button
						type="button"
						className="gui-btn gui-btn--small"
						data-bot-photo-upload=""
						onClick={() => photoInputRef.current?.click()}
					>
						{t("agents.botsPhotoUpload")}
					</button>
					<input
						ref={photoInputRef}
						type="file"
						accept="image/png,image/jpeg,image/webp,image/gif"
						data-bot-photo-input=""
						hidden
						onChange={event => {
							const file = event.target.files?.[0];
							event.target.value = "";
							if (!file) return;
							void readPhotoFile(file).then(dataUrl => {
								if (dataUrl) onUploadPhoto(dataUrl);
							});
						}}
					/>
				</div>
			) : (
				libraryTab
			)}
		</>
	);
}
