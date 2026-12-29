/**
 * Mobile / companion sheet for creating a new bot from a template or blank
 * starting point.
 *
 * Uses the daemon's real creation contract:
 *   1. `bot.templates` for curated starting bundles
 *   2. `bot.list` (fresh) to mint a collision-free id via `freeBotId`
 *   3. `bot.upsert` with the full identity (including optional model/workspace)
 *   4. `bot.personaWrite` when the chosen template includes starter persona notes
 *   5. `bot.open` + `bot.opening` when opening the fresh empty bot chat
 */

import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { GuiSelect } from "@musepi/client-ui-primitives";
import { Disclosure, SearchField, useScrollShadow } from "@musepi/client-ui-primitives/client";
import { freeBotId } from "@musepi/pi-utils/bot-id";
import { ChevronDown, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n/index.js";
import { pushActionToast } from "../../lib/action-toast";
import { useBackLayer } from "../../lib/back-stack";
import { botFace } from "../../lib/bot-face";
import { tintFromText } from "../../lib/bot-tints";
import type { SessionClient } from "../../lib/client";
import { haptic } from "../../lib/haptics";
import { isTopModal, useModalFocus } from "../../lib/modal-focus";
import type { BotManageIdentity } from "./BotManagePages";
import "../../styles/bot-manage-hub.css";

interface BotTemplateItem {
	id: string;
	name: string;
	description?: string;
	title?: string;
	preset?: string;
	model?: string;
	avatar?: string;
	color?: string;
	persona?: { identity?: string; soul?: string; user?: string };
}

interface ModelOptionRow {
	id?: unknown;
	name?: unknown;
	provider?: unknown;
	providerLabel?: unknown;
}

const LOOK_COLORS = [
	"#4f7cff",
	"#e24a4a",
	"#e08a2b",
	"#c9a227",
	"#3f8f5a",
	"#2f9e9e",
	"#7a5cff",
	"#c44e9a",
	"#6b7280",
	"#1f2937",
	"#f4efe6",
	"#8b6914",
] as const;

const KNOWN_PRESET_IDS = AVATAR_PRESETS.map(preset => preset.id);

export interface CreateBotSheetProps {
	client: SessionClient;
	open: boolean;
	onClose(): void;
	/** Existing bot names/ids to avoid collisions when minting a slug. */
	existingBots?: ReadonlyArray<{ id: string; name: string }>;
	/** Called after `bot.upsert` + `bot.open` succeeds (with created identity and opened sessionId when available). */
	onCreated?(result: { botId: string; sessionId: string | null; identity: BotManageIdentity }): void;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function CreateBotSheet({
	client,
	open,
	onClose,
	existingBots = [],
	onCreated,
}: CreateBotSheetProps): ReactNode {
	const [templates, setTemplates] = useState<BotTemplateItem[] | null>(null);
	const [templateQuery, setTemplateQuery] = useState("");
	const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
	const [name, setName] = useState("");
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [avatar, setAvatar] = useState<string>(AVATAR_PRESETS[0]?.id ?? "aora");
	const [color, setColor] = useState<string>(LOOK_COLORS[0]);
	const [model, setModel] = useState<string>("");
	const [workspace, setWorkspace] = useState<string>("");
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const [models, setModels] = useState<Array<{ value: string; label: string }>>([]);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const sheetRef = useModalFocus<HTMLDivElement>(open);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(bodyRef);

	useEffect(() => {
		if (!open) return;
		setSelectedTemplateId("");
		setTemplateQuery("");
		setName("");
		setTitle("");
		setDescription("");
		setAvatar(AVATAR_PRESETS[0]?.id ?? "aora");
		setColor(LOOK_COLORS[0]);
		setModel("");
		setWorkspace("");
		setAdvancedOpen(false);
		setError(null);
		setSubmitting(false);
	}, [open]);

	useEffect(() => {
		if (!open) return;
		let alive = true;
		void client
			.rpc<BotTemplateItem[] | { templates?: BotTemplateItem[] }>("bot.templates", {})
			.then(res => {
				if (!alive) return;
				const rows = Array.isArray(res) ? res : Array.isArray(res?.templates) ? res.templates : [];
				setTemplates(rows.filter(item => item && typeof item.id === "string" && typeof item.name === "string"));
			})
			.catch(() => {
				if (alive) setTemplates([]);
			});
		return () => {
			alive = false;
		};
	}, [client, open]);

	useEffect(() => {
		if (!open || !advancedOpen || models.length > 0) return;
		let alive = true;
		void client
			.rpc<ModelOptionRow[]>("models.listAvailable", {})
			.then(res => {
				if (!alive || !Array.isArray(res)) return;
				const options = res
					.filter(row => typeof row?.id === "string" && row.id !== "" && typeof row.provider === "string")
					.map(row => ({
						value: `${row.provider as string}/${row.id as string}`,
						label: `${typeof row.name === "string" && row.name ? row.name : (row.id as string)} (${String(row.providerLabel ?? row.provider)})`,
					}));
				setModels(options);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [client, open, advancedOpen, models.length]);

	useBackLayer(
		89,
		open,
		useCallback(() => {
			if (!submitting) onClose();
			return true;
		}, [onClose, submitting]),
	);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			const sheet = sheetRef.current;
			if (event.key !== "Escape" || !sheet || !isTopModal(sheet)) return;
			event.preventDefault();
			event.stopPropagation();
			if (!submitting) onClose();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, onClose, sheetRef, submitting]);

	const selectedTemplate = useMemo(
		() => (templates ?? []).find(item => item.id === selectedTemplateId) ?? null,
		[templates, selectedTemplateId],
	);

	const filteredTemplates = useMemo(() => {
		const list = templates ?? [];
		const q = templateQuery.trim().toLowerCase();
		if (!q) return list;
		return list.filter(
			item =>
				item.name.toLowerCase().includes(q) ||
				(item.description ?? "").toLowerCase().includes(q) ||
				item.id.toLowerCase().includes(q),
		);
	}, [templates, templateQuery]);

	const applyTemplate = (tpl: BotTemplateItem | null): void => {
		if (!tpl) {
			setSelectedTemplateId("");
			return;
		}
		setSelectedTemplateId(tpl.id);
		if (!name.trim() || name === selectedTemplate?.name) {
			setName(tpl.name);
		}
		setTitle(tpl.title ?? "");
		setDescription(tpl.description ?? "");
		if (tpl.avatar) setAvatar(tpl.avatar);
		if (tpl.color) setColor(tpl.color);
		if (tpl.model) setModel(tpl.model);
		haptic(6);
	};

	const submit = useCallback(async (): Promise<void> => {
		const trimmedName = name.trim();
		if (!trimmedName) {
			setError(t("agents.botsSettingsNameRequired"));
			return;
		}
		if (submitting) return;
		setSubmitting(true);
		setError(null);
		try {
			const list = await client.rpc<Array<{ id?: unknown }>>("bot.list");
			if (!Array.isArray(list)) {
				throw new Error(t("agents.botsLoadFailed"));
			}
			const taken = [
				...existingBots.map(b => b.id),
				...list.map(row => String(row?.id ?? "")).filter(id => id !== ""),
			];
			const id = freeBotId(trimmedName, taken);
			const identity: BotManageIdentity = {
				id,
				name: trimmedName,
				avatar: avatar || undefined,
				color: color || undefined,
				...(title.trim() ? { title: title.trim() } : {}),
				...(description.trim() ? { description: description.trim() } : {}),
				...(selectedTemplate?.preset ? { preset: selectedTemplate.preset } : {}),
				...(model.trim() ? { model: model.trim() } : {}),
				...(workspace.trim() ? { workspace: workspace.trim() } : {}),
			};
			await client.rpc("bot.upsert", identity);

			if (selectedTemplate?.persona) {
				for (const part of ["identity", "soul", "user"] as const) {
					const text = selectedTemplate.persona[part];
					if (text?.trim()) {
						await client.rpc("bot.personaWrite", { id, part, text }).catch(() => {});
					}
				}
			}

			let sessionId: string | null = null;
			try {
				const opened = await client.rpc<{ sessionId?: string }>("bot.open", { botId: id });
				if (typeof opened?.sessionId === "string" && opened.sessionId.trim() !== "") {
					sessionId = opened.sessionId;
					void client.rpc("bot.opening", { id, sessionId }).catch(() => {
						// Non-fatal: the chat is open and usable even if the greeting skipped.
					});
				}
			} catch (openErr) {
				pushActionToast({
					kind: "error",
					message: t("agents.botsSaveFailed"),
					details: errorText(openErr),
				});
			}

			haptic(10);
			onCreated?.({ botId: id, sessionId, identity });
			onClose();
		} catch (err) {
			const msg = errorText(err);
			setError(msg || t("agents.botsSaveFailed"));
		} finally {
			setSubmitting(false);
		}
	}, [
		avatar,
		client,
		color,
		description,
		existingBots,
		model,
		name,
		onClose,
		onCreated,
		selectedTemplate,
		submitting,
		title,
		workspace,
	]);

	if (!open) return null;

	const previewSeed = name.trim() || "new-bot";
	const previewFace = botFace({ id: previewSeed, avatar }, KNOWN_PRESET_IDS);
	const previewTint = color || tintFromText(previewSeed);
	const modelChoices = [
		{ value: "", label: t("agents.botsModelInherit") },
		...models,
		...(model && !models.some(m => m.value === model) ? [{ value: model, label: model }] : []),
	];

	return createPortal(
		<div
			className="ss-backdrop bm-hub-backdrop"
			role="presentation"
			data-create-bot-sheet=""
			onClick={submitting ? undefined : onClose}
		>
			<div
				ref={sheetRef}
				className="ss-card bm-sheet bm-hub-sheet"
				role="dialog"
				aria-modal="true"
				aria-label={t("agents.botsCreate")}
				data-create-bot-card=""
				onClick={event => event.stopPropagation()}
			>
				<div className="bm-hub-drag">
					<div className="ss-grabber" aria-hidden />
					<div className="bm-hub-topbar">
						<button
							type="button"
							className="bm-hub-icon-btn"
							disabled={submitting}
							onClick={onClose}
							title={t("settings.close")}
							aria-label={t("settings.close")}
						>
							<X size={18} aria-hidden />
						</button>
						<h2 className="bm-hub-topbar-title">{t("agents.botsCreate")}</h2>
						<span aria-hidden />
					</div>
				</div>

				<div ref={bodyRef} className="bm-hub-body">
					<header className="bm-hub-hero">
						<AgentAvatar
							preset={previewFace.preset}
							style={previewFace.style}
							seed={previewFace.seed}
							size={68}
							tint={previewTint}
						/>
						<p className="bm-hub-name" style={{ fontSize: 17 }}>
							{name.trim() || t("agents.botsDefaultName")}
						</p>
						{title.trim() ? <span className="bm-hub-row-sub">{title.trim()}</span> : null}
					</header>

					<div className="bm-hub-panel">
						{error ? (
							<p className="sh-panel-error" role="alert" style={{ margin: 0 }}>
								{error}
							</p>
						) : null}

						<section className="bm-section">
							<div className="bm-section-label">{t("agents.botsTemplate")}</div>
							{(templates?.length ?? 0) > 4 ? (
								<div style={{ marginBottom: 8 }}>
									<SearchField
										size="touch"
										value={templateQuery}
										onChange={setTemplateQuery}
										placeholder={t("agents.botsTemplateSearch")}
										ariaLabel={t("agents.botsTemplateSearch")}
									/>
								</div>
							) : null}
							<div className="bm-template-grid" role="radiogroup" aria-label={t("agents.botsTemplate")}>
								<button
									type="button"
									role="radio"
									aria-checked={selectedTemplateId === ""}
									data-selected={selectedTemplateId === "" ? "true" : "false"}
									data-bot-template=""
									className="bm-template-card"
									onClick={() => applyTemplate(null)}
								>
									<span className="bm-template-name">{t("agents.botsTemplateBlank")}</span>
								</button>
								{filteredTemplates.map(tpl => {
									const selected = selectedTemplateId === tpl.id;
									return (
										<button
											key={tpl.id}
											type="button"
											role="radio"
											aria-checked={selected}
											data-selected={selected ? "true" : "false"}
											data-bot-template={tpl.id}
											className="bm-template-card"
											onClick={() => applyTemplate(tpl)}
										>
											<span className="bm-template-name">{tpl.name}</span>
											{tpl.description ? <span className="bm-template-desc">{tpl.description}</span> : null}
										</button>
									);
								})}
							</div>
						</section>

						<section className="bm-section">
							<div className="bm-section-label">{t("agents.botsFieldName")}</div>
							<div className="bm-card bm-card--padded">
								<label className="bm-field">
									<span className="bm-field-label">{t("agents.botsFieldName")}</span>
									<input
										className="gui-input"
										data-create-bot-name=""
										value={name}
										maxLength={40}
										placeholder={t("agents.botsDefaultName")}
										onChange={event => {
											setName(event.target.value);
											if (error) setError(null);
										}}
										onKeyDown={event => {
											if (event.key === "Enter" && !submitting) void submit();
										}}
									/>
								</label>
								<label className="bm-field">
									<span className="bm-field-label">{t("agents.botsFieldTitle")}</span>
									<input
										className="gui-input"
										value={title}
										maxLength={40}
										placeholder={t("agents.botsTitlePlaceholder")}
										onChange={event => setTitle(event.target.value)}
									/>
								</label>
								<label className="bm-field">
									<span className="bm-field-label">{t("agents.botsFieldDescription")}</span>
									<input
										className="gui-input"
										value={description}
										maxLength={160}
										placeholder={t("agents.botsDescriptionPlaceholder")}
										onChange={event => setDescription(event.target.value)}
									/>
								</label>
							</div>
						</section>

						<section className="bm-section">
							<div className="bm-section-label">{t("agents.botManageLook")}</div>
							<div className="bm-card bm-card--padded">
								<div className="bm-field">
									<span className="bm-field-label">{t("agents.botsColor")}</span>
									<div className="bm-swatches">
										{LOOK_COLORS.map(swatch => (
											<button
												key={swatch}
												type="button"
												className={`bm-swatch${color === swatch ? " bm-swatch--on" : ""}`}
												style={{ background: swatch }}
												aria-label={swatch}
												data-create-bot-color={swatch}
												onClick={() => setColor(swatch)}
											/>
										))}
									</div>
								</div>
								<div className="bm-field">
									<span className="bm-field-label">{t("tools.botAvatarPreset")}</span>
									<div className="bm-avatar-presets">
										{AVATAR_PRESETS.map(preset => {
											const active = previewFace.preset === preset.id;
											return (
												<button
													key={preset.id}
													type="button"
													className="bm-avatar-preset-btn"
													data-selected={active ? "true" : "false"}
													data-create-bot-preset={preset.id}
													aria-pressed={active}
													onClick={() => setAvatar(preset.id)}
												>
													<AgentAvatar
														preset={preset.id}
														seed={previewSeed}
														size={24}
														tint={previewTint}
													/>
													<span>{preset.id}</span>
												</button>
											);
										})}
									</div>
								</div>
							</div>
						</section>

						<section className="bm-section">
							<Disclosure
								open={advancedOpen}
								onOpenChange={setAdvancedOpen}
								summary={
									<span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
										<span>{t("tools.botCreateAdvanced")}</span>
										<ChevronDown size={15} aria-hidden />
									</span>
								}
							>
								<div className="bm-card bm-card--padded" style={{ marginTop: 8 }}>
									<div className="bm-field">
										<span className="bm-field-label">{t("agents.botsFieldModel")}</span>
										<GuiSelect
											value={model}
											options={modelChoices}
											onChange={setModel}
											ariaLabel={t("agents.botsFieldModel")}
											className="bm-settings-select"
										/>
									</div>
									<label className="bm-field">
										<span className="bm-field-label">{t("agents.botsWorkspace")}</span>
										<input
											className="gui-input"
											data-create-bot-workspace=""
											value={workspace}
											placeholder={t("tools.botCreateWorkspacePlaceholder")}
											onChange={event => setWorkspace(event.target.value)}
										/>
									</label>
								</div>
							</Disclosure>
						</section>
					</div>
				</div>

				<div className="bm-hub-footer">
					<button type="button" className="bm-hub-action-btn" disabled={submitting} onClick={onClose}>
						{t("settings.cancel")}
					</button>
					<button
						type="button"
						className="bm-hub-action-btn bm-hub-action-btn--primary"
						data-create-bot-submit=""
						disabled={submitting || !name.trim()}
						onClick={() => void submit()}
					>
						{t("agents.botsCreateConfirm")}
					</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
