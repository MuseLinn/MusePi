import type { RpcClient } from "@musepi/client-core";
import { Segmented, type SegmentedOption, t } from "@musepi/client-core";
import { DialogFrame, Icon } from "@musepi/client-ui-primitives";
import type { FormEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { copyToClipboard } from "../../lib/electron";
import {
	MEMORY_IMPORT_MAX_TEXT_CHARS,
	MEMORY_IMPORT_PROVIDERS,
	type MemoryImportProviderId,
	memoryImportProvider,
} from "./import-providers";

export interface MemoryImportResult {
	provider: MemoryImportProviderId;
	source: string;
	added: number;
	skipped: number;
	section: string;
	importedAt: string;
	file: string;
}

const PROVIDER_OPTIONS: SegmentedOption<MemoryImportProviderId>[] = MEMORY_IMPORT_PROVIDERS.map(provider => ({
	value: provider.id,
	label: provider.label,
}));

type CopyState = "idle" | "copied" | "failed";

/** Settings → Memory entry row: opens the assistant-import dialog when the
 *  daemon supports `memory.importMemories` (MuseMem/local). Old daemons omit
 *  the `import` capability and the section hides instead of exposing a dead
 *  action. */
export function MemoryImportSection({
	rpc,
	available,
	globalScope,
	onImported,
}: {
	rpc: RpcClient | null;
	available: boolean;
	globalScope: boolean;
	onImported?: () => void;
}): ReactNode {
	const [open, setOpen] = useState(false);
	if (!available) return null;
	return (
		<>
			<div className="gui-settings-section" data-memory-import-section="">
				<div className="gui-settings-section-title">{t("settings.memoryImportTitle")}</div>
				<div className="gui-settings-section-desc">{t("settings.memoryImportDesc")}</div>
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.memoryImportEntryLabel")}</div>
						<div className="gui-settings-row-desc">
							{globalScope ? t("settings.memoryImportEntryDesc") : t("settings.memoryImportDisabledGlobalScope")}
						</div>
					</div>
					<button
						type="button"
						className="gui-btn"
						data-memory-import-open=""
						disabled={!globalScope || !rpc}
						onClick={() => setOpen(true)}
					>
						{t("settings.memoryImportAction")}
					</button>
				</div>
			</div>
			<MemoryImportDialog open={open} onClose={() => setOpen(false)} rpc={rpc} onImported={onImported} />
		</>
	);
}

/** Two-step dialog: copy the provider prompt, paste the assistant's reply,
 *  then add it to local cross-project memory. */
export function MemoryImportDialog({
	open,
	onClose,
	rpc,
	onImported,
}: {
	open: boolean;
	onClose(): void;
	rpc: RpcClient | null;
	onImported?: () => void;
}): ReactNode {
	const [providerId, setProviderId] = useState<MemoryImportProviderId>("gemini");
	const [pasted, setPasted] = useState("");
	const [copyState, setCopyState] = useState<CopyState>("idle");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState<MemoryImportResult | null>(null);
	const copyTimer = useRef<number | null>(null);

	const provider = memoryImportProvider(providerId);
	useEffect(() => {
		if (open) {
			setPasted("");
			setError(null);
			setSuccess(null);
			setCopyState("idle");
			setBusy(false);
		}
	}, [open]);

	useEffect(
		() => () => {
			if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
		},
		[],
	);

	const copyPrompt = async (): Promise<void> => {
		const copied = await copyToClipboard(provider.prompt);
		setCopyState(copied ? "copied" : "failed");
		if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
		copyTimer.current = window.setTimeout(() => setCopyState("idle"), 1800);
	};

	const tooLong = pasted.length > MEMORY_IMPORT_MAX_TEXT_CHARS;
	const canSubmit = Boolean(rpc) && !busy && !tooLong && pasted.trim().length > 0;

	const submit = async (event?: FormEvent): Promise<void> => {
		event?.preventDefault();
		if (!rpc || !canSubmit) return;
		setBusy(true);
		setError(null);
		setSuccess(null);
		try {
			const response = await rpc.request<MemoryImportResult | { error?: string }>("memory.importMemories", {
				provider: providerId,
				text: pasted,
			});
			if (response && typeof response === "object" && "error" in response && response.error) {
				throw new Error(response.error);
			}
			const result = response as MemoryImportResult;
			setSuccess(result);
			setPasted("");
			onImported?.();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setBusy(false);
		}
	};

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={t("settings.memoryImportTitle")}
			labelledBy="gui-memory-import-title"
			describedBy="gui-memory-import-desc"
			className="gui-dialog--memory-import"
			morphKey={`${providerId}:${busy ? "busy" : ""}:${success ? "ok" : error ? "err" : "form"}`}
		>
			<form className="gui-memory-import-body" onSubmit={event => void submit(event)} data-memory-import-dialog="">
				<header className="gui-memory-import-head">
					<h3 className="gui-settings-page-title" id="gui-memory-import-title">
						{t("settings.memoryImportTitle")}
					</h3>
					<p className="gui-settings-page-desc" id="gui-memory-import-desc">
						{t("settings.memoryImportDialogDesc")}
					</p>
				</header>

				<div className="gui-memory-import-provider">
					<div className="gui-memory-import-field-label">{t("settings.memoryImportProviderLabel")}</div>
					<Segmented
						value={providerId}
						options={PROVIDER_OPTIONS}
						ariaLabel={t("settings.memoryImportProviderLabel")}
						onChange={next => {
							setProviderId(next);
							setSuccess(null);
							setError(null);
							setCopyState("idle");
						}}
					/>
				</div>

				<section className="gui-memory-import-step" data-memory-import-step="prompt">
					<div className="gui-memory-import-step-head">
						<span className="gui-memory-import-step-title">{t("settings.memoryImportStep1Title")}</span>
						<span className="gui-memory-import-step-hint">{t("settings.memoryImportStep1Hint")}</span>
					</div>
					<div className="gui-memory-import-prompt-wrap">
						<textarea
							className="gui-input gui-memory-import-prompt"
							data-memory-import-prompt=""
							aria-label={t("settings.memoryImportPromptLabel", { provider: provider.label })}
							value={provider.prompt}
							readOnly
							spellCheck={false}
						/>
						<button
							type="button"
							className="gui-btn gui-memory-import-copy"
							data-memory-import-copy=""
							onClick={() => void copyPrompt()}
						>
							<Icon name={copyState === "copied" ? "check" : "clipboard"} className="h-3.5 w-3.5" />
							{copyState === "copied"
								? t("settings.memoryImportCopied")
								: copyState === "failed"
									? t("settings.memoryImportCopyFailed")
									: t("settings.memoryImportCopy")}
						</button>
					</div>
				</section>

				<section className="gui-memory-import-step" data-memory-import-step="paste">
					<div className="gui-memory-import-step-head">
						<label className="gui-memory-import-step-title" htmlFor="gui-memory-import-input">
							{t("settings.memoryImportStep2Title")}
						</label>
					</div>
					<textarea
						id="gui-memory-import-input"
						className="gui-input gui-textarea gui-memory-import-paste"
						data-memory-import-paste=""
						value={pasted}
						rows={6}
						placeholder={t("settings.memoryImportPlaceholder")}
						spellCheck={false}
						aria-invalid={tooLong}
						onChange={event => {
							setPasted(event.target.value);
							setError(null);
							setSuccess(null);
						}}
					/>
					<div className="gui-memory-import-meta">
						<span className="gui-memory-import-count" data-memory-import-count="">
							{t("settings.memoryImportCounter", {
								count: String(pasted.length),
								max: String(MEMORY_IMPORT_MAX_TEXT_CHARS),
							})}
						</span>
						<span>{t("settings.memoryImportSupportHint")}</span>
					</div>
					{tooLong && (
						<div className="gui-memory-import-error" role="alert" data-memory-import-too-long="">
							{t("settings.memoryImportTooLong", { max: String(MEMORY_IMPORT_MAX_TEXT_CHARS) })}
						</div>
					)}
				</section>

				{error && (
					<div className="gui-memory-import-error" role="alert" data-memory-import-error="">
						{error}
					</div>
				)}
				{success && (
					<div className="gui-memory-import-success" role="status" data-memory-import-success="">
						{success.added > 0
							? t("settings.memoryImportSuccess", {
									count: String(success.added),
									source: success.source,
									skipped: String(success.skipped),
								})
							: t("settings.memoryImportAllDuplicates", { skipped: String(success.skipped) })}
					</div>
				)}

				<p className="gui-memory-import-privacy" data-memory-import-privacy="">
					{t("settings.memoryImportPrivacy")}
				</p>

				<div className="gui-memory-import-actions">
					<button type="button" className="gui-btn" onClick={onClose}>
						{t("settings.cancel")}
					</button>
					<button
						type="submit"
						className="gui-btn gui-btn-primary"
						data-memory-import-submit=""
						disabled={!canSubmit}
					>
						{busy ? t("settings.memoryImportBusy") : t("settings.memoryImportSubmit")}
					</button>
				</div>
			</form>
		</DialogFrame>
	);
}
