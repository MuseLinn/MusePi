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
import { HeightMorph } from "@musepi/client-ui-primitives";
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
	const [dragOver, setDragOver] = useState(false);
	const photoInputRef = useRef<HTMLInputElement | null>(null);
	const handleFile = (file: File | undefined): void => {
		if (!file) return;
		void readPhotoFile(file).then(dataUrl => {
			if (dataUrl) onUploadPhoto(dataUrl);
		});
	};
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
			<HeightMorph morphKey={tab} className="gui-bot-look-pop-body">
				{tab === "bot" ? (
					botTab
				) : tab === "upload" ? (
					<div className="gui-bot-look-pop-upload">
						{photoSrc ? (
							<div
								className={`gui-bot-photo-card${dragOver ? " gui-bot-photo-card--drag" : ""}`}
								onDragOver={event => {
									event.preventDefault();
									setDragOver(true);
								}}
								onDragLeave={() => setDragOver(false)}
								onDrop={event => {
									event.preventDefault();
									setDragOver(false);
									handleFile(event.dataTransfer.files?.[0]);
								}}
							>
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
								<div className="gui-bot-photo-card-actions">
									<button
										type="button"
										className="gui-btn gui-btn--small"
										data-bot-photo-upload=""
										onClick={() => photoInputRef.current?.click()}
									>
										{t("agents.botsPhotoUpload")}
									</button>
									<button
										type="button"
										className="gui-btn gui-btn--small"
										data-bot-photo-remove=""
										onClick={onRemovePhoto}
									>
										{t("agents.botsPhotoRemove")}
									</button>
								</div>
							</div>
						) : (
							<button
								type="button"
								className={`gui-bot-photo-dropzone${dragOver ? " gui-bot-photo-dropzone--drag" : ""}`}
								data-bot-photo-upload=""
								onClick={() => photoInputRef.current?.click()}
								onDragOver={event => {
									event.preventDefault();
									setDragOver(true);
								}}
								onDragLeave={() => setDragOver(false)}
								onDrop={event => {
									event.preventDefault();
									setDragOver(false);
									handleFile(event.dataTransfer.files?.[0]);
								}}
							>
								<span className="gui-bot-photo-dropzone-icon" aria-hidden="true">
									<svg
										width="18"
										height="18"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										strokeWidth="1.9"
										strokeLinecap="round"
										strokeLinejoin="round"
									>
										<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
										<polyline points="17 8 12 3 7 8" />
										<line x1="12" x2="12" y1="3" y2="15" />
									</svg>
								</span>
								<span className="gui-bot-photo-dropzone-title">{t("agents.botsPhotoUpload")}</span>
								<span className="gui-bot-photo-dropzone-sub">PNG · JPG · WebP · GIF</span>
							</button>
						)}
						<input
							ref={photoInputRef}
							type="file"
							accept="image/png,image/jpeg,image/webp,image/gif"
							data-bot-photo-input=""
							hidden
							onChange={event => {
								const file = event.target.files?.[0];
								event.target.value = "";
								handleFile(file);
							}}
						/>
					</div>
				) : (
					libraryTab
				)}
			</HeightMorph>
		</>
	);
}
