/**
 * The per-bot avatar library (#W245): saved faces beside the single photo
 * slot, plus generation through the existing `generate_image` tool face.
 *
 * Entries are metadata-only over RPC (`bot.avatarLibraryList`); thumbnails
 * fetch on demand (`bot.avatarLibraryRead`) so a list poll never carries
 * image bytes — the same rule the single photo slot follows. Picking an
 * entry copies it into the slot daemon-side (`avatarLibrarySetCurrent`);
 * the host then writes the `photo` token through its usual identity save.
 * Generation returns candidates for preview only — nothing lands in the
 * library until the person saves it there.
 */
import { type RpcClient, Segmented, t } from "@musepi/client-core";
import { downscalePhotoDataUrl, readPhotoFile } from "@musepi/client-core/src/lib/bot-photo";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

interface LibraryEntry {
	name: string;
	mime: string;
	bytes: number;
	modifiedAt: number;
}

const PAGE_SIZE = 24;

export function BotAvatarLibrary({
	rpc,
	botId,
	busy,
	draft = false,
	onApplyPhoto,
	onError,
}: {
	rpc: RpcClient | null;
	botId: string;
	busy: boolean;
	/** Create-dialog mode: the bot has no identity (and no library) yet.
	 *  The list stays empty without an RPC (the daemon's library routes
	 *  require a saved bot), uploads are hidden, and generation still
	 *  works — a picked candidate applies straight as the pending photo
	 *  and lands through the save's avatarWrite, never via the library. */
	draft?: boolean;
	/** A library entry (or a fresh candidate) became the current photo. */
	onApplyPhoto(dataUrl: string): void;
	/** Surface a failure message (the host's action toast). */
	onError(message: string): void;
}): ReactNode {
	const { confirm } = useConfirm();
	const [entries, setEntries] = useState<LibraryEntry[]>([]);
	const [total, setTotal] = useState(0);
	const [thumbs, setThumbs] = useState<Record<string, string>>({});
	const [loading, setLoading] = useState(false);
	const [localBusy, setLocalBusy] = useState(false);
	const [prompt, setPrompt] = useState("");
	const [count, setCount] = useState<"1" | "2" | "3" | "4">("2");
	const [candidates, setCandidates] = useState<string[]>([]);
	const [savedCandidates, setSavedCandidates] = useState<ReadonlySet<number>>(new Set());
	const [dragOver, setDragOver] = useState(false);
	const fileRef = useRef<HTMLInputElement | null>(null);
	// Keep onError in a ref so parent re-renders with an inline callback never
	// re-trigger `loadPage` and cause the library popover to flicker/jump.
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;
	const disabled = busy || localBusy || loading;

	const loadPage = useCallback(
		async (offset: number, append: boolean) => {
			if (!rpc || draft) return;
			setLoading(true);
			try {
				const page = await rpc.request<{ entries: LibraryEntry[]; total: number }>("bot.avatarLibraryList", {
					id: botId,
					offset,
					limit: PAGE_SIZE,
				});
				setTotal(page.total);
				setEntries(current => (append ? [...current, ...page.entries] : page.entries));
				// Thumbnails ride on demand, one read per visible entry.
				void Promise.all(
					page.entries.map(async entry => {
						try {
							const read = await rpc.request<{ dataUrl: string | null }>("bot.avatarLibraryRead", {
								id: botId,
								name: entry.name,
							});
							if (read.dataUrl) {
								setThumbs(current =>
									current[entry.name] ? current : { ...current, [entry.name]: read.dataUrl! },
								);
							}
						} catch {
							// A missing thumbnail leaves the tile empty, not broken.
						}
					}),
				);
			} catch (error) {
				onErrorRef.current(error instanceof Error ? error.message : String(error));
			} finally {
				setLoading(false);
			}
		},
		[rpc, botId, draft],
	);

	useEffect(() => {
		void loadPage(0, false);
	}, [loadPage]);

	const reload = useCallback(() => loadPage(0, false), [loadPage]);

	const uploadFiles = async (files: FileList | null): Promise<void> => {
		if (!rpc || draft || !files?.length) return;
		setLocalBusy(true);
		try {
			const dataUrls: string[] = [];
			for (const file of Array.from(files).slice(0, 50)) {
				const dataUrl = await readPhotoFile(file);
				if (dataUrl) dataUrls.push(dataUrl);
			}
			if (dataUrls.length === 0) return;
			const added = await rpc.request<{
				entries: LibraryEntry[];
				errors: Array<{ index: number; message: string }>;
			}>("bot.avatarLibraryAdd", { id: botId, dataUrls });
			if (added.errors.length > 0) onError(added.errors[0]!.message);
			await reload();
		} catch (error) {
			onError(error instanceof Error ? error.message : String(error));
		} finally {
			setLocalBusy(false);
		}
	};

	const applyEntry = async (entry: LibraryEntry): Promise<void> => {
		if (!rpc || disabled) return;
		setLocalBusy(true);
		try {
			const applied = await rpc.request<{ dataUrl: string }>("bot.avatarLibrarySetCurrent", {
				id: botId,
				name: entry.name,
			});
			onApplyPhoto(applied.dataUrl);
		} catch (error) {
			onError(error instanceof Error ? error.message : String(error));
		} finally {
			setLocalBusy(false);
		}
	};

	const removeEntry = async (entry: LibraryEntry): Promise<void> => {
		if (!rpc || disabled) return;
		const accepted = await confirm(t("agents.botsAvatarLibraryDeleteConfirm"), t("agents.botsAvatarLibraryDelete"), {
			destructive: true,
		});
		if (!accepted) return;
		setLocalBusy(true);
		try {
			await rpc.request("bot.avatarLibraryRemove", { id: botId, name: entry.name });
			setThumbs(current => {
				const next = { ...current };
				delete next[entry.name];
				return next;
			});
			await reload();
		} catch (error) {
			onError(error instanceof Error ? error.message : String(error));
		} finally {
			setLocalBusy(false);
		}
	};

	const generate = async (): Promise<void> => {
		if (!rpc || disabled || !prompt.trim()) return;
		setLocalBusy(true);
		setCandidates([]);
		setSavedCandidates(new Set());
		try {
			const generated = await rpc.request<{ candidates: string[]; failures: string[] }>("bot.avatarGenerate", {
				id: botId,
				prompt: prompt.trim(),
				count: Number(count),
			});
			setCandidates(generated.candidates);
			if (generated.failures.length > 0) {
				onError(`${t("agents.botsAvatarGenerateFailed")}: ${generated.failures[0]}`);
			}
		} catch (error) {
			onError(error instanceof Error ? error.message : String(error));
		} finally {
			setLocalBusy(false);
		}
	};

	const saveCandidate = async (index: number, setCurrent: boolean): Promise<void> => {
		if (!rpc || disabled) return;
		const candidate = candidates[index];
		if (!candidate) return;
		// Draft: no library to save into — the pick applies as the pending
		// photo directly (the save writes it through avatarWrite).
		if (draft) {
			setLocalBusy(true);
			try {
				onApplyPhoto(await downscalePhotoDataUrl(candidate));
				setSavedCandidates(current => new Set(current).add(index));
			} catch (error) {
				onError(error instanceof Error ? error.message : String(error));
			} finally {
				setLocalBusy(false);
			}
			return;
		}
		setLocalBusy(true);
		try {
			const dataUrl = await downscalePhotoDataUrl(candidate);
			const added = await rpc.request<{ entries: LibraryEntry[]; errors: Array<{ message: string }> }>(
				"bot.avatarLibraryAdd",
				{ id: botId, dataUrls: [dataUrl] },
			);
			const entry = added.entries[0];
			if (!entry) {
				onError(added.errors[0]?.message ?? t("agents.botsAvatarGenerateFailed"));
				return;
			}
			setSavedCandidates(current => new Set(current).add(index));
			if (setCurrent) {
				const applied = await rpc.request<{ dataUrl: string }>("bot.avatarLibrarySetCurrent", {
					id: botId,
					name: entry.name,
				});
				onApplyPhoto(applied.dataUrl);
			}
			await reload();
		} catch (error) {
			onError(error instanceof Error ? error.message : String(error));
		} finally {
			setLocalBusy(false);
		}
	};

	return (
		<div className="gui-bot-avatar-library" data-bot-avatar-library="">
			{!draft ? (
				<section
					className={`gui-bot-avatar-library-section${dragOver ? " gui-bot-avatar-library-section--drag" : ""}`}
					onDragOver={event => {
						event.preventDefault();
						setDragOver(true);
					}}
					onDragLeave={() => setDragOver(false)}
					onDrop={event => {
						event.preventDefault();
						setDragOver(false);
						void uploadFiles(event.dataTransfer.files);
					}}
				>
					<div className="gui-bot-avatar-library-head">
						<span className="gui-bot-avatar-library-title">
							{t("agents.botsAvatarLibraryTab")}
							{total > 0 ? <span className="gui-bot-avatar-library-count">{total}</span> : null}
						</span>
						<div className="gui-bot-avatar-library-actions">
							<button
								type="button"
								className="gui-btn gui-btn--small"
								data-bot-avatar-library-upload=""
								disabled={disabled}
								onClick={() => fileRef.current?.click()}
							>
								{t("agents.botsPhotoUpload")}
							</button>
							<input
								ref={fileRef}
								type="file"
								accept="image/png,image/jpeg,image/webp,image/gif"
								multiple
								data-bot-avatar-library-input=""
								hidden
								onChange={event => {
									const files = event.target.files;
									event.target.value = "";
									void uploadFiles(files);
								}}
							/>
						</div>
					</div>
					{entries.length === 0 ? (
						<p className="gui-bot-avatar-library-empty">{t("agents.botsAvatarLibraryEmpty")}</p>
					) : (
						<div
							className="gui-bot-avatar-library-grid"
							role="radiogroup"
							aria-label={t("agents.botsAvatarLibraryTab")}
						>
							{entries.map(entry => (
								<div key={entry.name} className="gui-bot-avatar-library-tile-wrap">
									<button
										type="button"
										role="radio"
										aria-checked={false}
										aria-label={t("agents.botsAvatarLibraryUse")}
										title={t("agents.botsAvatarLibraryUse")}
										data-bot-avatar-library-entry={entry.name}
										className="gui-bot-avatar-library-tile"
										disabled={disabled}
										onClick={() => void applyEntry(entry)}
									>
										{thumbs[entry.name] ? (
											<img src={thumbs[entry.name]} alt="" draggable={false} />
										) : (
											<span className="gui-bot-avatar-library-tile-pending" aria-hidden="true" />
										)}
									</button>
									<button
										type="button"
										className="gui-btn gui-btn--small gui-bot-avatar-library-delete"
										data-bot-avatar-library-remove={entry.name}
										aria-label={t("agents.botsAvatarLibraryDelete")}
										title={t("agents.botsAvatarLibraryDelete")}
										disabled={disabled}
										onClick={() => void removeEntry(entry)}
									>
										×
									</button>
								</div>
							))}
						</div>
					)}
					{entries.length < total ? (
						<button
							type="button"
							className="gui-btn gui-btn--small"
							data-bot-avatar-library-more=""
							disabled={disabled}
							onClick={() => void loadPage(entries.length, true)}
						>
							{t("agents.botsAvatarLibraryLoadMore")}
						</button>
					) : null}
				</section>
			) : null}
			<section className="gui-bot-avatar-library-section">
				<div className="gui-bot-avatar-generate">
					<input
						type="text"
						className="gui-bot-avatar-generate-prompt"
						data-bot-avatar-generate-prompt=""
						value={prompt}
						placeholder={t("agents.botsAvatarGeneratePrompt")}
						aria-label={t("agents.botsAvatarGeneratePrompt")}
						disabled={disabled}
						onChange={event => setPrompt(event.target.value)}
						onKeyDown={event => {
							if (event.key === "Enter") void generate();
						}}
					/>
					<div className="gui-bot-avatar-generate-bar">
						<Segmented<"1" | "2" | "3" | "4">
							value={count}
							options={[
								{ value: "1", label: "1" },
								{ value: "2", label: "2" },
								{ value: "3", label: "3" },
								{ value: "4", label: "4" },
							]}
							onChange={setCount}
							ariaLabel={t("agents.botsAvatarGenerateCount")}
							className="gui-bot-avatar-count-seg"
						/>
						<button
							type="button"
							className="gui-btn gui-btn--small gui-bot-avatar-generate-btn"
							data-bot-avatar-generate=""
							disabled={disabled || !prompt.trim()}
							onClick={() => void generate()}
						>
							{localBusy && candidates.length === 0 && prompt.trim() ? "…" : t("agents.botsAvatarGenerate")}
						</button>
					</div>
				</div>
				{candidates.length > 0 ? (
					<div className="gui-bot-avatar-library-grid gui-bot-avatar-candidates" data-bot-avatar-candidates="">
						{candidates.map((candidate, index) => (
							<div key={index} className="gui-bot-avatar-library-tile-wrap gui-bot-avatar-candidate">
								<span className="gui-bot-avatar-library-tile">
									<img src={candidate} alt="" draggable={false} />
								</span>
								<div className="gui-bot-avatar-candidate-actions">
									{!draft && !savedCandidates.has(index) ? (
										<button
											type="button"
											className="gui-btn gui-btn--small"
											data-bot-avatar-candidate-save={String(index)}
											disabled={disabled}
											onClick={() => void saveCandidate(index, false)}
										>
											{t("agents.botsAvatarGenerateSave")}
										</button>
									) : null}
									<button
										type="button"
										className="gui-btn gui-btn--small gui-bot-avatar-generate-btn"
										data-bot-avatar-candidate-use={String(index)}
										disabled={disabled}
										onClick={() => void saveCandidate(index, true)}
									>
										{t("agents.botsAvatarGenerateUse")}
									</button>
								</div>
							</div>
						))}
					</div>
				) : null}
			</section>
		</div>
	);
}
