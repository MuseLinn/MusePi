/**
 * MediaSection — settings section for image & video generation providers.
 *
 * The daemon's `media.providers` returns entries per capability (`image` / `video`).
 * Providers that support both (e.g. Agnes, Agnes Global, or dual-capability custom
 * relays) share a single credential, so this page merges entries by `id` into one
 * unified provider card with capability badges (`图像` / `视频`) and per-capability
 * default-model selectors.
 *
 * Hierarchy (progressive disclosure):
 *  1. Status banner + capability filter (`全部` / `图像` / `视频`) + custom relay button
 *  2. Active / configured providers — elevated `<Card>`s with inline model selectors
 *  3. Fallback priority — compact `<Card variant="subtle">` with drag/keyboard reorder
 *  4. Available catalog — quiet grouped `<Card>` list with hairline dividers
 */

import type { RpcClient } from "@musepi/client-core";
import { Segmented, type SegmentedOption, type TranslationKey, t } from "@musepi/client-core";
import { reportRequestFailure } from "@musepi/client-core/src/lib/report-request-failure";
import { logoutProvider } from "@musepi/client-core/src/lib/rpc-commands";
import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import { useProviderCatalog, useProviderEvents } from "@musepi/client-core/src/lib/use-provider-catalog";
import { Button, Card, Icon, Reveal } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

interface MediaProviderEntry {
	id: string;
	label: string;
	kind: "image" | "video";
	source: "builtin" | "extension" | "custom";
	configured: boolean;
	description?: string;
	baseUrl?: string | null;
	apiStyle?: "openai-images" | "openai-videos";
	models?: string[];
	authType?: "apiKey" | "oauth" | "both";
}

interface UnifiedMediaProvider {
	id: string;
	label: string;
	source: "builtin" | "extension" | "custom";
	configured: boolean;
	description?: string;
	baseUrl?: string | null;
	authType: "apiKey" | "oauth" | "both";
	image?: MediaProviderEntry;
	video?: MediaProviderEntry;
}

interface CustomMediaEntry {
	id: string;
	label: string;
	kind: "image" | "video";
	kinds?: ("image" | "video")[];
	apiStyle?: "openai-images" | "openai-videos";
	baseUrl: string;
	models?: string[];
}

type MediaFilter = "all" | "image" | "video";

function SecretInput({
	value,
	onChange,
	placeholder,
	label,
	inline = false,
}: {
	value: string;
	onChange(v: string): void;
	placeholder?: string;
	label: string;
	inline?: boolean;
}): ReactNode {
	const [visible, setVisible] = useState(false);
	return (
		<div className={`gui-media-secret-wrap${inline ? " gui-media-secret-wrap--inline" : ""}`}>
			<input
				type={visible ? "text" : "password"}
				spellCheck={false}
				className="gui-settings-select gui-media-secret-input"
				placeholder={placeholder ?? t("settings.mediaApiKeyPlaceholder")}
				aria-label={label}
				value={value}
				onInput={e => onChange((e.target as HTMLInputElement).value)}
			/>
			<button
				type="button"
				className="gui-media-secret-toggle"
				aria-label={t("settings.mediaToggleSecretVisibility")}
				aria-pressed={visible}
				onClick={() => setVisible(open => !open)}
			>
				<Icon name={visible ? "eye-off" : "eye"} width={14} height={14} />
			</button>
		</div>
	);
}

const PROVIDER_DESCRIPTION: Record<string, TranslationKey> = {
	agnes: "settings.mediaProvider.agnes",
	"agnes-global": "settings.mediaProvider.agnesGlobal",
	openai: "settings.mediaProvider.openai",
	"openai-codex": "settings.mediaProvider.openaiCodex",
	antigravity: "settings.mediaProvider.antigravity",
	xai: "settings.mediaProvider.xai",
	gemini: "settings.mediaProvider.gemini",
	openrouter: "settings.mediaProvider.openrouter",
	minimax: "settings.mediaProvider.minimax",
	meta: "settings.mediaProvider.meta",
};

function descriptionFor(provider: UnifiedMediaProvider): string {
	const key = PROVIDER_DESCRIPTION[provider.id];
	if (key) return t(key);
	if (provider.description) return provider.description;
	if (provider.baseUrl) return provider.baseUrl;
	return "";
}

function mergeAuthType(a?: "apiKey" | "oauth" | "both", b?: "apiKey" | "oauth" | "both"): "apiKey" | "oauth" | "both" {
	const left = a ?? "apiKey";
	const right = b ?? left;
	if (left === right) return left;
	return "both";
}

function mergeProviders(entries: MediaProviderEntry[]): UnifiedMediaProvider[] {
	const map = new Map<string, UnifiedMediaProvider>();
	for (const entry of entries) {
		const existing = map.get(entry.id);
		if (!existing) {
			map.set(entry.id, {
				id: entry.id,
				label: entry.label,
				source: entry.source,
				configured: entry.configured,
				description: entry.description,
				baseUrl: entry.baseUrl,
				authType: entry.authType ?? "apiKey",
				...(entry.kind === "image" ? { image: entry } : { video: entry }),
			});
		} else {
			existing.configured = existing.configured || entry.configured;
			existing.authType = mergeAuthType(existing.authType, entry.authType);
			if (!existing.description && entry.description) existing.description = entry.description;
			if (!existing.baseUrl && entry.baseUrl) existing.baseUrl = entry.baseUrl;
			if (entry.kind === "image") existing.image = entry;
			else existing.video = entry;
		}
	}
	return [...map.values()].sort((a, b) => {
		if (a.configured !== b.configured) return a.configured ? -1 : 1;
		// Dual-capability providers surface cleanly ahead of single-capability within same group.
		const aCap = (a.image ? 1 : 0) + (a.video ? 1 : 0);
		const bCap = (b.image ? 1 : 0) + (b.video ? 1 : 0);
		if (aCap !== bCap) return bCap - aCap;
		return a.label.localeCompare(b.label);
	});
}

function toStringRecord(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof v === "string" && v.trim()) out[k] = v.trim();
	}
	return out;
}

function toStringArray(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

/** Inline default-model combobox for one capability (`image` or `video`).
 *  Selecting an option saves immediately; typing a custom ID shows a compact Save button. */
function ModelOverrideControl({
	providerId,
	providerLabel,
	kind,
	showKindLabel,
	modelOptions,
	modelOverride,
	onModelSave,
	busy,
}: {
	providerId: string;
	providerLabel: string;
	kind: "image" | "video";
	showKindLabel: boolean;
	modelOptions: string[];
	modelOverride: string;
	onModelSave(nextModel: string): void;
	busy: boolean;
}): ReactNode {
	const [modelDraft, setModelDraft] = useState(modelOverride);
	const [menuOpen, setMenuOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => setModelDraft(modelOverride), [modelOverride]);
	useEffect(() => {
		if (!menuOpen) return;
		const onDocDown = (e: MouseEvent): void => {
			if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
				setMenuOpen(false);
			}
		};
		document.addEventListener("mousedown", onDocDown);
		return () => document.removeEventListener("mousedown", onDocDown);
	}, [menuOpen]);

	const dirty = modelDraft.trim() !== modelOverride;
	const listboxId = `gui-media-models-${kind}-${providerId}`;
	const labelText = showKindLabel
		? kind === "image"
			? `${t("settings.mediaImageGeneration")}模型`
			: `${t("settings.mediaVideoGeneration")}模型`
		: t("settings.mediaDefaultModel");

	return (
		<div className="gui-media-model-row" data-media-model-kind={kind}>
			<span className="gui-media-model-label">{labelText}</span>
			<div className="gui-media-model-combo" ref={wrapRef}>
				<input
					type="text"
					spellCheck={false}
					role="combobox"
					aria-expanded={modelOptions.length > 0 ? menuOpen : undefined}
					aria-controls={modelOptions.length > 0 ? listboxId : undefined}
					aria-autocomplete="list"
					className="gui-settings-select gui-media-model-input"
					placeholder={modelOptions[0] ?? t("settings.mediaDefaultModelPlaceholder")}
					aria-label={`${t("settings.mediaModelFor", { provider: providerLabel })} (${kind})`}
					value={modelDraft}
					onFocus={() => {
						if (modelOptions.length > 0) setMenuOpen(true);
					}}
					onKeyDown={e => {
						if (e.key === "Escape") setMenuOpen(false);
						if (e.key === "Enter" && dirty && !busy) {
							e.preventDefault();
							setMenuOpen(false);
							onModelSave(modelDraft.trim());
						}
					}}
					onInput={e => {
						setModelDraft((e.target as HTMLInputElement).value);
						if (modelOptions.length > 0) setMenuOpen(true);
					}}
				/>
				{modelOptions.length > 0 && (
					<button
						type="button"
						className="gui-media-model-toggle"
						aria-label={t("settings.mediaModelFor", { provider: providerLabel })}
						aria-expanded={menuOpen}
						onClick={() => setMenuOpen(open => !open)}
					>
						<Icon name="arrow-down-s" width={14} height={14} />
					</button>
				)}
				{modelOptions.length > 0 && menuOpen && (
					<div id={listboxId} className="gui-media-model-menu" role="listbox">
						{modelOptions.map(modelId => {
							const active = modelDraft.trim() === modelId || (!modelDraft.trim() && modelOverride === modelId);
							return (
								<button
									key={modelId}
									type="button"
									role="option"
									aria-selected={active}
									className={`gui-media-model-option${active ? " gui-media-model-option--on" : ""}`}
									onMouseDown={e => e.preventDefault()}
									onClick={() => {
										setModelDraft(modelId);
										setMenuOpen(false);
										if (modelId !== modelOverride) {
											onModelSave(modelId);
										}
									}}
								>
									<span className="gui-media-model-option-id">{modelId}</span>
									{active && <Icon name="check" width={13} height={13} />}
								</button>
							);
						})}
					</div>
				)}
			</div>
			{dirty && (
				<Button
					variant="primary"
					size="xs"
					disabled={busy}
					onClick={() => {
						setMenuOpen(false);
						onModelSave(modelDraft.trim());
					}}
				>
					{t("general.save")}
				</Button>
			)}
		</div>
	);
}

/** Unified provider row/card: merges image + video capabilities under one identity
 *  and credential, using `<Card>` for active items and compact hairline rows for catalog items. */
function MediaProviderItem({
	provider,
	mode,
	apiKey,
	onApiKeyChange,
	onSave,
	onRemove,
	onDeleteCustom,
	onLogin,
	imageModelOverride,
	videoModelOverride,
	onImageModelSave,
	onVideoModelSave,
	busy,
	pendingLogin,
}: {
	provider: UnifiedMediaProvider;
	mode: "active" | "catalog";
	apiKey: string;
	onApiKeyChange(v: string): void;
	onSave(): void;
	onRemove(): void;
	onDeleteCustom?(): void;
	onLogin?(): void;
	imageModelOverride: string;
	videoModelOverride: string;
	onImageModelSave(nextModel: string): void;
	onVideoModelSave(nextModel: string): void;
	busy: boolean;
	pendingLogin: boolean;
}): ReactNode {
	const [keyOpen, setKeyOpen] = useState(false);
	const canKey = provider.authType !== "oauth";
	const canLogin = provider.authType !== "apiKey" && Boolean(onLogin);
	const configured = provider.configured;
	const description = descriptionFor(provider);
	const mark = provider.label.trim().charAt(0).toUpperCase() || "?";
	const hasBoth = Boolean(provider.image && provider.video);

	const inner = (
		<>
			<div className="gui-media-provider-main">
				<span className="gui-media-provider-mark" aria-hidden="true">
					{mark}
				</span>
				<div className="gui-media-provider-copy">
					<div className="gui-media-provider-name">
						<span className="gui-media-provider-title">{provider.label}</span>
						{provider.image && (
							<span className="gui-media-cap-badge gui-media-cap-badge--image">
								{t("settings.mediaImageGeneration")}
							</span>
						)}
						{provider.video && (
							<span className="gui-media-cap-badge gui-media-cap-badge--video">
								{t("settings.mediaVideoGeneration")}
							</span>
						)}
						{provider.source === "extension" && (
							<span className="gui-provider-chip">{t("settings.mediaProviderExtension")}</span>
						)}
						{provider.source === "custom" && (
							<span className="gui-provider-chip">{t("settings.mediaProviderCustom")}</span>
						)}
					</div>
					{description && <div className="gui-media-provider-desc">{description}</div>}
				</div>
				<div className="gui-media-provider-side">
					{configured ? (
						<>
							<span className="gui-media-status gui-media-status--on">
								<span className="gui-provider-status-dot gui-provider-status-dot--on" aria-hidden="true" />
								{t("settings.configured")}
							</span>
							<Button
								variant="ghost"
								size="icon"
								className="gui-media-remove"
								leadingIcon="delete-bin"
								disabled={busy}
								title={t("general.removeCredential")}
								aria-label={t("settings.removeCredentialFor", { provider: provider.label })}
								onClick={onRemove}
							/>
						</>
					) : (
						<>
							{canKey && (
								<Button
									size="sm"
									className="gui-media-action"
									aria-expanded={keyOpen}
									onClick={() => setKeyOpen(open => !open)}
								>
									{t("settings.addApiKey")}
								</Button>
							)}
							{canLogin && (
								<Button
									variant="primary"
									size="sm"
									className="gui-media-login"
									leadingIcon="arrow-right-s"
									disabled={busy || pendingLogin}
									onClick={onLogin}
								>
									{pendingLogin ? t("settings.loggingIn") : t("settings.login")}
								</Button>
							)}
						</>
					)}
					{provider.source === "custom" && onDeleteCustom && (
						<Button
							variant="ghost"
							size="icon"
							className="gui-media-remove"
							leadingIcon="close"
							disabled={busy}
							title={t("settings.mediaDeleteCustomProvider")}
							aria-label={t("settings.mediaDeleteProviderFor", { provider: provider.label })}
							onClick={onDeleteCustom}
						/>
					)}
				</div>
			</div>

			{!configured && canKey && (
				<Reveal open={keyOpen}>
					<div className="gui-media-keyrow">
						<SecretInput
							inline
							value={apiKey}
							onChange={onApiKeyChange}
							placeholder={t("settings.enterApiKey")}
							label={t("settings.apiKeyFor", { provider: provider.label })}
						/>
						<Button variant="primary" size="sm" disabled={busy || !apiKey.trim()} onClick={onSave}>
							{t("general.save")}
						</Button>
					</div>
				</Reveal>
			)}

			{configured && (provider.image || provider.video) && (
				<div className="gui-media-models-strip">
					{provider.image && (
						<ModelOverrideControl
							providerId={provider.id}
							providerLabel={provider.label}
							kind="image"
							showKindLabel={hasBoth}
							modelOptions={provider.image.models ?? []}
							modelOverride={imageModelOverride}
							onModelSave={onImageModelSave}
							busy={busy}
						/>
					)}
					{provider.video && (
						<ModelOverrideControl
							providerId={provider.id}
							providerLabel={provider.label}
							kind="video"
							showKindLabel={hasBoth}
							modelOptions={provider.video.models ?? []}
							modelOverride={videoModelOverride}
							onModelSave={onVideoModelSave}
							busy={busy}
						/>
					)}
				</div>
			)}

			{!configured && !canKey && !canLogin && (
				<div className="gui-media-provider-foot">{t("settings.oauthProviderManageProviders")}</div>
			)}
		</>
	);

	if (mode === "active") {
		return (
			<Card padding="lg" className="gui-media-provider gui-media-provider--on" data-media-provider={provider.id}>
				{inner}
			</Card>
		);
	}

	return (
		<div className="gui-media-provider gui-media-provider--catalog" data-media-provider={provider.id}>
			{inner}
		</div>
	);
}

export default function MediaSettingsPage({ rpc }: SlotProps): ReactNode {
	const providerEvent = useProviderEvents(rpc ?? null);
	const { login, pendingLogins } = useProviderCatalog({ rpc: rpc ?? null, sessionId: null, providerEvent });
	const [providers, setProviders] = useState<{
		builtin: MediaProviderEntry[];
		extension: MediaProviderEntry[];
	} | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [filter, setFilter] = useState<MediaFilter>("all");
	const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
	const [imageModels, setImageModels] = useState<Record<string, string>>({});
	const [videoModels, setVideoModels] = useState<Record<string, string>>({});
	const [imageOrder, setImageOrder] = useState<string[]>([]);
	const [videoOrder, setVideoOrder] = useState<string[]>([]);
	const [customMedia, setCustomMedia] = useState<CustomMediaEntry[]>([]);
	const [addOpen, setAddOpen] = useState(false);
	const [draftId, setDraftId] = useState("");
	const [draftLabel, setDraftLabel] = useState("");
	const [draftKinds, setDraftKinds] = useState<("image" | "video")[]>(["image"]);
	const [draftBaseUrl, setDraftBaseUrl] = useState("");
	const [draftModels, setDraftModels] = useState("");
	const [draftApiKey, setDraftApiKey] = useState("");
	const [discovering, setDiscovering] = useState(false);
	const [discoverNote, setDiscoverNote] = useState<string | null>(null);
	const [formError, setFormError] = useState<string | null>(null);
	const [dragTile, setDragTile] = useState<{ kind: "image" | "video"; id: string } | null>(null);
	const [dropSlot, setDropSlot] = useState<{ kind: "image" | "video"; id: string; side: "before" | "after" } | null>(
		null,
	);
	const [expandedFallback, setExpandedFallback] = useState<{ image: boolean; video: boolean }>({
		image: false,
		video: false,
	});

	const load = useRef(() => {});
	load.current = () => {
		if (!rpc) return;
		void rpc
			.request<{ builtin: MediaProviderEntry[]; extension: MediaProviderEntry[] }>("media.providers", {})
			.then(res => {
				setProviders(res);
				setError(null);
			})
			.catch(err => setError(err instanceof Error ? err.message : String(err)));
		void rpc
			.request<Record<string, unknown> | null>("settings.get", {
				keys: [
					"providers.imageModels",
					"providers.videoModels",
					"providers.imageOrder",
					"providers.videoOrder",
					"providers.customMedia",
				],
			})
			.then(values => {
				setImageModels(toStringRecord(values?.["providers.imageModels"]));
				setVideoModels(toStringRecord(values?.["providers.videoModels"]));
				setImageOrder(toStringArray(values?.["providers.imageOrder"]));
				setVideoOrder(toStringArray(values?.["providers.videoOrder"]));
				const rawCustom = values?.["providers.customMedia"];
				setCustomMedia(
					Array.isArray(rawCustom)
						? (rawCustom.filter(
								item => item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string",
							) as CustomMediaEntry[])
						: [],
				);
			})
			.catch(() => {});
	};
	useEffect(() => load.current(), [rpc]);

	const addCustomProvider = async (): Promise<void> => {
		if (!rpc) return;
		const id = draftId.trim().toLowerCase();
		if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) {
			setFormError(t("settings.mediaValidationIdInvalid"));
			return;
		}
		const baseUrl = draftBaseUrl.trim().replace(/\/+$/, "");
		if (!/^https?:\/\//i.test(baseUrl)) {
			setFormError(t("settings.mediaValidationBaseUrlInvalid"));
			return;
		}
		const existingIds = new Set([
			...(providers?.builtin.map(p => p.id) ?? []),
			...(providers?.extension.map(p => p.id) ?? []),
			...customMedia.map(p => p.id),
		]);
		if (existingIds.has(id)) {
			setFormError(t("settings.mediaValidationIdExists", { id }));
			return;
		}
		const models = draftModels
			.split(",")
			.map(m => m.trim())
			.filter(Boolean);
		const kinds: ("image" | "video")[] = draftKinds.length > 0 ? draftKinds : ["image"];
		const primaryKind = kinds[0];
		const entry: CustomMediaEntry = {
			id,
			label: draftLabel.trim() || id,
			kind: primaryKind,
			kinds,
			apiStyle: primaryKind === "video" ? "openai-videos" : "openai-images",
			baseUrl,
			models,
		};
		const next = [...customMedia, entry];
		setFormError(null);
		setDiscoverNote(null);
		setBusy(true);
		try {
			await rpc.request("settings.set", { key: "providers.customMedia", value: next });
			if (draftApiKey.trim()) {
				await rpc.request("providers.importApiKey", { providerId: id, apiKey: draftApiKey.trim() });
			}
			setCustomMedia(next);
			setDraftId("");
			setDraftLabel("");
			setDraftKinds(["image"]);
			setDraftBaseUrl("");
			setDraftModels("");
			setDraftApiKey("");
			setAddOpen(false);
			load.current();
		} catch (err) {
			reportRequestFailure(t("general.save"), err);
		} finally {
			setBusy(false);
		}
	};

	const toggleDraftKind = (kind: "image" | "video"): void => {
		setDraftKinds(prev => {
			if (prev.includes(kind)) {
				return prev.length > 1 ? prev.filter(k => k !== kind) : prev;
			}
			return [...prev, kind];
		});
	};

	const fetchCustomModels = async (): Promise<void> => {
		if (!rpc) return;
		const baseUrl = draftBaseUrl.trim().replace(/\/+$/, "");
		if (!/^https?:\/\//i.test(baseUrl)) {
			setDiscoverNote(t("settings.mediaDiscoverNeedBaseUrl"));
			return;
		}
		setDiscovering(true);
		setDiscoverNote(null);
		setFormError(null);
		try {
			const res = await rpc.request<{ models?: Array<{ id?: string; name?: string }> }>("models.discover", {
				baseUrl,
				api: "openai-completions",
				provider: draftId.trim().toLowerCase() || "custom",
				...(draftApiKey.trim() ? { apiKey: draftApiKey.trim() } : {}),
			});
			const ids = Array.from(
				new Set((res?.models ?? []).map(m => (typeof m?.id === "string" ? m.id.trim() : "")).filter(Boolean)),
			);
			if (ids.length === 0) {
				setDiscoverNote(t("settings.mediaDiscoverEmpty"));
				return;
			}
			setDraftModels(ids.join(", "));
			setDiscoverNote(t("settings.mediaDiscoverCount", { count: String(ids.length) }));
		} catch (err) {
			setDiscoverNote(err instanceof Error ? err.message : String(err));
		} finally {
			setDiscovering(false);
		}
	};

	const deleteCustomProvider = async (id: string): Promise<void> => {
		if (!rpc) return;
		const next = customMedia.filter(item => item.id !== id);
		setBusy(true);
		try {
			await rpc.request("settings.set", { key: "providers.customMedia", value: next });
			setCustomMedia(next);
			await logoutProvider(rpc, { providerId: id }).catch(() => {});
			if (id in imageModels) {
				const nextImgModels = { ...imageModels };
				delete nextImgModels[id];
				await rpc.request("settings.set", { key: "providers.imageModels", value: nextImgModels }).catch(() => {});
				setImageModels(nextImgModels);
			}
			if (id in videoModels) {
				const nextVidModels = { ...videoModels };
				delete nextVidModels[id];
				await rpc.request("settings.set", { key: "providers.videoModels", value: nextVidModels }).catch(() => {});
				setVideoModels(nextVidModels);
			}
			if (imageOrder.includes(id)) {
				const nextImgOrder = imageOrder.filter(entryId => entryId !== id);
				await rpc.request("settings.set", { key: "providers.imageOrder", value: nextImgOrder }).catch(() => {});
				setImageOrder(nextImgOrder);
			}
			if (videoOrder.includes(id)) {
				const nextVidOrder = videoOrder.filter(entryId => entryId !== id);
				await rpc.request("settings.set", { key: "providers.videoOrder", value: nextVidOrder }).catch(() => {});
				setVideoOrder(nextVidOrder);
			}
			load.current();
		} catch (err) {
			reportRequestFailure(t("general.save"), err);
		} finally {
			setBusy(false);
		}
	};

	const saveModelOverride = async (kind: "image" | "video", id: string, nextModel: string): Promise<void> => {
		if (!rpc) return;
		const key = kind === "image" ? "providers.imageModels" : "providers.videoModels";
		const prev = kind === "image" ? imageModels : videoModels;
		const next: Record<string, string> = { ...prev };
		if (nextModel) next[id] = nextModel;
		else delete next[id];
		setBusy(true);
		try {
			await rpc.request("settings.set", { key, value: next });
			if (kind === "image") setImageModels(next);
			else setVideoModels(next);
		} catch (err) {
			reportRequestFailure(t("general.save"), err);
		} finally {
			setBusy(false);
		}
	};

	const commitProviderOrder = async (kind: "image" | "video", next: string[]): Promise<void> => {
		if (!rpc) return;
		const key = kind === "image" ? "providers.imageOrder" : "providers.videoOrder";
		setBusy(true);
		try {
			await rpc.request("settings.set", { key, value: next });
			if (kind === "image") setImageOrder(next);
			else setVideoOrder(next);
		} catch (err) {
			reportRequestFailure(t("general.save"), err);
		} finally {
			setBusy(false);
		}
	};

	const reorderProviderOrder = async (
		kind: "image" | "video",
		orderedIds: string[],
		fromId: string,
		toId: string,
	): Promise<void> => {
		if (fromId === toId) return;
		const fromIdx = orderedIds.indexOf(fromId);
		const toIdx = orderedIds.indexOf(toId);
		if (fromIdx < 0 || toIdx < 0) return;
		const next = [...orderedIds];
		const [item] = next.splice(fromIdx, 1);
		next.splice(toIdx, 0, item);
		await commitProviderOrder(kind, next);
	};

	const moveProviderOrder = async (
		kind: "image" | "video",
		orderedIds: string[],
		index: number,
		delta: -1 | 1,
	): Promise<void> => {
		const target = index + delta;
		if (target < 0 || target >= orderedIds.length) return;
		await reorderProviderOrder(kind, orderedIds, orderedIds[index], orderedIds[target]);
	};

	const importKey = async (id: string): Promise<void> => {
		const key = apiKeys[id];
		if (!rpc || !key?.trim()) return;
		setBusy(true);
		try {
			await rpc.request("providers.importApiKey", { providerId: id, apiKey: key.trim() });
			setApiKeys(prev => ({ ...prev, [id]: "" }));
			load.current();
		} catch (err) {
			reportRequestFailure(t("general.importApiKey"), err);
		} finally {
			setBusy(false);
		}
	};

	const removeCredential = async (id: string): Promise<void> => {
		if (!rpc) return;
		setBusy(true);
		try {
			await logoutProvider(rpc, { providerId: id });
			load.current();
		} catch (err) {
			reportRequestFailure(t("settings.logout"), err);
		} finally {
			setBusy(false);
		}
	};

	const mediaHeroRef = useRef<HTMLDivElement | null>(null);
	usePointerLight(mediaHeroRef, { glowSize: 300, nearDistance: 190, restingOpacity: 0 });

	const allEntries = useMemo(() => (providers ? [...providers.builtin, ...providers.extension] : []), [providers]);
	const unifiedProviders = useMemo(() => mergeProviders(allEntries), [allEntries]);

	const imageEntries = useMemo(() => allEntries.filter(p => p.kind === "image"), [allEntries]);
	const videoEntries = useMemo(() => allEntries.filter(p => p.kind === "video"), [allEntries]);

	if (error) {
		return <p className="text-[var(--color-warning)] text-[13px]">{error}</p>;
	}
	if (!providers) return null;

	const imageReadyCount = imageEntries.filter(p => p.configured).length;
	const videoReadyCount = videoEntries.filter(p => p.configured).length;

	const filteredProviders = unifiedProviders.filter(p => {
		if (filter === "image") return Boolean(p.image);
		if (filter === "video") return Boolean(p.video);
		return true;
	});
	const activeProviders = filteredProviders.filter(p => p.configured);
	const catalogProviders = filteredProviders.filter(p => !p.configured);

	const imageById = new Map(imageEntries.map(p => [p.id, p]));
	const orderedImageIds = [
		...imageOrder.filter(id => imageById.has(id)),
		...imageEntries.map(p => p.id).filter(id => !imageOrder.includes(id)),
	];
	const videoById = new Map(videoEntries.map(p => [p.id, p]));
	const orderedVideoIds = [
		...videoOrder.filter(id => videoById.has(id)),
		...videoEntries.map(p => p.id).filter(id => !videoOrder.includes(id)),
	];

	const filterOptions: readonly SegmentedOption<MediaFilter>[] = [
		{ value: "all", label: t("settings.mediaFilterAll"), badge: unifiedProviders.length },
		{ value: "image", label: t("settings.mediaImageGeneration"), badge: imageEntries.length },
		{ value: "video", label: t("settings.mediaVideoGeneration"), badge: videoEntries.length },
	];

	const renderOrderRow = (
		kind: "image" | "video",
		label: string,
		orderedIds: string[],
		byId: Map<string, MediaProviderEntry>,
		ariaLabel: string,
	): ReactNode => {
		if (orderedIds.length < 2) return null;
		const configuredIds = orderedIds.filter(id => byId.get(id)?.configured);
		const unconfiguredCount = orderedIds.length - configuredIds.length;
		const shouldCollapse =
			!expandedFallback[kind] && configuredIds.length > 0 && unconfiguredCount > 0 && orderedIds.length > 4;
		const visibleIds = shouldCollapse ? configuredIds : orderedIds;
		const clearDrag = (): void => {
			setDragTile(null);
			setDropSlot(null);
		};
		const finalizeDrop = (): void => {
			const fromId = dragTile?.kind === kind ? dragTile.id : null;
			const slot = dropSlot?.kind === kind ? dropSlot : null;
			clearDrag();
			if (!fromId || !slot || fromId === slot.id) return;
			const fromIdx = orderedIds.indexOf(fromId);
			if (fromIdx < 0) return;
			const next = orderedIds.filter(id => id !== fromId);
			const targetIdx = next.indexOf(slot.id);
			if (targetIdx < 0) return;
			const insertAt = slot.side === "after" ? targetIdx + 1 : targetIdx;
			next.splice(insertAt, 0, fromId);
			if (next.some((item, i) => item !== orderedIds[i])) {
				void commitProviderOrder(kind, next);
			}
		};
		const draggingIdx = dragTile?.kind === kind ? orderedIds.indexOf(dragTile.id) : -1;
		return (
			<div
				className="gui-media-order-row"
				data-media-order-kind={kind}
				role="group"
				aria-label={ariaLabel}
				onDragOver={e => {
					if (dragTile?.kind === kind) {
						e.preventDefault();
						e.dataTransfer.dropEffect = "move";
					}
				}}
				onDragLeave={e => {
					if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
						setDropSlot(prev => (prev?.kind === kind ? null : prev));
					}
				}}
				onDrop={e => {
					e.preventDefault();
					finalizeDrop();
				}}
			>
				<span className="gui-media-order-label">{label}</span>
				<div className="gui-media-order-chips">
					{visibleIds.map(id => {
						const idx = orderedIds.indexOf(id);
						const entry = byId.get(id);
						if (!entry) return null;
						const isDragging = dragTile?.kind === kind && dragTile.id === id;
						const isSnapBefore = dropSlot?.kind === kind && dropSlot.id === id && dropSlot.side === "before";
						const isSnapAfter = dropSlot?.kind === kind && dropSlot.id === id && dropSlot.side === "after";
						const chipClass = [
							"gui-media-order-chip",
							entry.configured ? "gui-media-order-chip--on" : "",
							isDragging ? "gui-media-order-chip--dragging" : "",
							isSnapBefore ? "gui-media-order-chip--snap-before" : "",
							isSnapAfter ? "gui-media-order-chip--snap-after" : "",
						]
							.filter(Boolean)
							.join(" ");
						return (
							<span
								key={id}
								className={chipClass}
								draggable={!busy}
								tabIndex={0}
								aria-label={`${idx + 1}. ${entry.label}`}
								aria-grabbed={isDragging || undefined}
								onDragStart={e => {
									if (busy) {
										e.preventDefault();
										return;
									}
									e.dataTransfer.effectAllowed = "move";
									e.dataTransfer.setData("text/plain", id);
									setDragTile({ kind, id });
									setDropSlot(null);
								}}
								onDragOver={e => {
									if (dragTile?.kind !== kind) return;
									e.preventDefault();
									e.dataTransfer.dropEffect = "move";
									if (dragTile.id === id) {
										setDropSlot(prev => (prev ? null : prev));
										return;
									}
									const rect = e.currentTarget.getBoundingClientRect();
									const side: "before" | "after" = e.clientX < rect.left + rect.width / 2 ? "before" : "after";
									const isNoOp =
										(side === "before" && idx === draggingIdx + 1) ||
										(side === "after" && idx === draggingIdx - 1);
									if (isNoOp) {
										setDropSlot(prev => (prev ? null : prev));
										return;
									}
									setDropSlot(prev =>
										prev?.kind === kind && prev.id === id && prev.side === side ? prev : { kind, id, side },
									);
								}}
								onDrop={e => {
									e.preventDefault();
									e.stopPropagation();
									finalizeDrop();
								}}
								onDragEnd={clearDrag}
								onKeyDown={e => {
									if (busy) return;
									if (e.key === "ArrowLeft" && idx > 0) {
										e.preventDefault();
										void moveProviderOrder(kind, orderedIds, idx, -1);
									} else if (e.key === "ArrowRight" && idx < orderedIds.length - 1) {
										e.preventDefault();
										void moveProviderOrder(kind, orderedIds, idx, 1);
									}
								}}
							>
								<Icon name="draggable" width={12} height={12} className="gui-media-order-grip" />
								<span
									className={`gui-media-order-dot${entry.configured ? " gui-media-order-dot--on" : ""}`}
									aria-hidden="true"
								/>
								<span className="gui-media-order-idx">{idx + 1}.</span>
								<span>{entry.label}</span>
							</span>
						);
					})}
					{configuredIds.length > 0 && unconfiguredCount > 0 && orderedIds.length > 4 && (
						<button
							type="button"
							className="gui-media-order-more"
							aria-expanded={expandedFallback[kind]}
							onClick={() => setExpandedFallback(prev => ({ ...prev, [kind]: !prev[kind] }))}
						>
							{expandedFallback[kind]
								? t("settings.mediaFallbackHideUnconfigured")
								: t("settings.mediaFallbackShowUnconfigured", { count: String(unconfiguredCount) })}
						</button>
					)}
				</div>
			</div>
		);
	};

	const showImageOrder = filter !== "video" && orderedImageIds.length >= 2;
	const showVideoOrder = filter !== "image" && orderedVideoIds.length >= 2;

	return (
		<>
			<div ref={mediaHeroRef} className="gui-media-banner gui-edge-glow" data-media-banner="">
				<div className="gui-media-banner-backdrop" aria-hidden="true">
					<span className="gui-media-banner-orb gui-media-banner-orb--a" />
					<span className="gui-media-banner-orb gui-media-banner-orb--b" />
				</div>
				<div className="gui-media-banner-main">
					<span className="gui-media-banner-icon" aria-hidden="true">
						<Icon name="file-image" width={18} height={18} />
					</span>
					<div className="gui-media-banner-copy">
						<div className="gui-media-banner-title">
							{t("settings.imageGenerationProviders")} · {t("settings.videoGenerationProviders")}
						</div>
						<p className="gui-media-banner-sub">{t("settings.imageVideoGenSubtitle")}</p>
						<div className="gui-media-banner-metrics">
							<span className="gui-media-banner-pill">
								<span
									className={`gui-media-banner-dot${imageReadyCount > 0 ? " gui-media-banner-dot--on" : ""}`}
									aria-hidden="true"
								/>
								<span>{t("settings.imageGenerationProviders")}</span>
								<strong>
									{imageReadyCount}/{imageEntries.length}
								</strong>
							</span>
							<span className="gui-media-banner-pill">
								<span
									className={`gui-media-banner-dot${videoReadyCount > 0 ? " gui-media-banner-dot--on" : ""}`}
									aria-hidden="true"
								/>
								<span>{t("settings.videoGenerationProviders")}</span>
								<strong>
									{videoReadyCount}/{videoEntries.length}
								</strong>
							</span>
						</div>
					</div>
				</div>
				<div className="gui-media-banner-stage" aria-hidden="true">
					<span className="gui-media-motif gui-media-motif--ring" />
					<span className="gui-media-motif gui-media-motif--spark-a" />
					<span className="gui-media-motif gui-media-motif--spark-b" />
					<span className="gui-media-motif gui-media-motif--diamond" />
					<span className="gui-media-motif gui-media-motif--dot-a" />
					<span className="gui-media-motif gui-media-motif--dot-b" />
					<span className="gui-media-stage-card gui-media-stage-card--back">
						<svg className="gui-media-stage-art gui-media-stage-art--image" viewBox="0 0 66 52" fill="none">
							<circle className="gui-media-art-sun" cx="20" cy="17" r="6" />
							<path className="gui-media-art-peak-far" d="M-2 46 L20 26 L36 39 L48 30 L68 46 L68 54 L-2 54 Z" />
							<path className="gui-media-art-peak-near" d="M-2 52 L14 35 L29 45 L46 31 L68 52 Z" />
						</svg>
					</span>
					<span className="gui-media-stage-card gui-media-stage-card--mid">
						<svg className="gui-media-stage-art gui-media-stage-art--video" viewBox="0 0 78 56" fill="none">
							<path
								className="gui-media-art-frame"
								d="M8 14 V8 H14 M64 8 H70 V14 M8 42 V48 H14 M64 48 H70 V42"
							/>
							<circle className="gui-media-art-orb" cx="25" cy="23" r="5" />
							<path className="gui-media-art-wave-a" d="M4 38 C18 27, 32 45, 48 31 C58 22, 68 33, 76 28" />
							<path className="gui-media-art-wave-b" d="M4 44 C20 35, 34 49, 52 38 C62 32, 70 40, 76 36" />
						</svg>
						<span className="gui-media-stage-shimmer" />
					</span>
					<span className="gui-media-stage-video">
						<span className="gui-media-stage-play" />
						<span className="gui-media-stage-track">
							<span className="gui-media-stage-progress" />
						</span>
					</span>
				</div>
			</div>

			<div className="gui-media-toolbar">
				<Segmented<MediaFilter>
					ariaLabel={t("settings.mediaProviderType")}
					value={filter}
					options={filterOptions}
					onChange={setFilter}
					className="gui-seg--compact"
				/>
				<Button
					size="sm"
					active={addOpen}
					leadingIcon={addOpen ? "close" : "add"}
					aria-expanded={addOpen}
					onClick={() => {
						setAddOpen(open => !open);
						setFormError(null);
					}}
				>
					{addOpen ? t("settings.mediaCustomProvidersCollapse") : t("settings.mediaCustomProvidersAdd")}
				</Button>
			</div>

			<Reveal open={addOpen}>
				<Card className="gui-media-custom-card" padding="lg">
					<div className="gui-media-custom-head">
						<div>
							<div className="gui-media-custom-title">{t("settings.mediaCustomProviders")}</div>
							<div className="gui-media-provider-desc">{t("settings.mediaCustomProvidersDesc")}</div>
						</div>
					</div>
					<div className="gui-media-custom-grid">
						<label className="gui-media-custom-field">
							<span className="gui-media-custom-label">{t("settings.mediaProviderIdRequired")}</span>
							<input
								type="text"
								spellCheck={false}
								className="gui-settings-select"
								placeholder="my-relay"
								value={draftId}
								onInput={e => setDraftId((e.target as HTMLInputElement).value)}
							/>
						</label>
						<label className="gui-media-custom-field">
							<span className="gui-media-custom-label">{t("settings.mediaProviderDisplayName")}</span>
							<input
								type="text"
								className="gui-settings-select"
								placeholder={t("settings.mediaRelayNamePlaceholder")}
								value={draftLabel}
								onInput={e => setDraftLabel((e.target as HTMLInputElement).value)}
							/>
						</label>
						<div className="gui-media-custom-field">
							<span className="gui-media-custom-label">{t("settings.mediaProviderType")}</span>
							<div className="gui-media-kind-seg" role="group" aria-label={t("settings.mediaProviderType")}>
								<button
									type="button"
									aria-pressed={draftKinds.includes("image")}
									className={`gui-media-kind-btn${draftKinds.includes("image") ? " gui-media-kind-btn--on" : ""}`}
									onClick={() => toggleDraftKind("image")}
								>
									{draftKinds.includes("image") && <Icon name="check" width={13} height={13} />}
									<span>{t("settings.mediaImageGeneration")}</span>
								</button>
								<button
									type="button"
									aria-pressed={draftKinds.includes("video")}
									className={`gui-media-kind-btn${draftKinds.includes("video") ? " gui-media-kind-btn--on" : ""}`}
									onClick={() => toggleDraftKind("video")}
								>
									{draftKinds.includes("video") && <Icon name="check" width={13} height={13} />}
									<span>{t("settings.mediaVideoGeneration")}</span>
								</button>
							</div>
						</div>
						<label className="gui-media-custom-field">
							<span className="gui-media-custom-label-row">
								<span className="gui-media-custom-label">{t("settings.mediaModelListComma")}</span>
								<Button
									variant="secondary"
									size="xs"
									leadingIcon="refresh"
									disabled={busy || discovering || !draftBaseUrl.trim()}
									onClick={() => void fetchCustomModels()}
								>
									{discovering ? t("settings.mediaDiscoveringModels") : t("settings.mediaAutoDiscoverModels")}
								</Button>
							</span>
							<input
								type="text"
								spellCheck={false}
								className="gui-settings-select"
								placeholder={
									draftKinds.length === 1 && draftKinds[0] === "video"
										? t("settings.mediaVideoModelsPlaceholder")
										: t("settings.mediaImageModelsPlaceholder")
								}
								value={draftModels}
								onInput={e => setDraftModels((e.target as HTMLInputElement).value)}
							/>
							{discoverNote && <span className="gui-media-discover-note">{discoverNote}</span>}
						</label>
						<label className="gui-media-custom-field gui-media-custom-field--full">
							<span className="gui-media-custom-label">{t("settings.mediaBaseUrlRequired")}</span>
							<input
								type="url"
								spellCheck={false}
								className="gui-settings-select"
								placeholder={t("settings.mediaBaseUrlPlaceholder")}
								value={draftBaseUrl}
								onInput={e => setDraftBaseUrl((e.target as HTMLInputElement).value)}
							/>
						</label>
						<div className="gui-media-custom-field gui-media-custom-field--full">
							<span className="gui-media-custom-label">{t("settings.mediaApiKeyOptional")}</span>
							<SecretInput
								value={draftApiKey}
								onChange={setDraftApiKey}
								placeholder={t("settings.mediaApiKeyPlaceholder")}
								label={t("settings.mediaApiKeyOptional")}
							/>
						</div>
					</div>
					{formError && <div className="gui-media-custom-error">{formError}</div>}
					<div className="gui-media-custom-actions">
						<Button size="sm" onClick={() => setAddOpen(false)}>
							{t("settings.cancel")}
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={busy || !draftId.trim() || !draftBaseUrl.trim()}
							onClick={() => void addCustomProvider()}
						>
							{t("general.save")}
						</Button>
					</div>
				</Card>
			</Reveal>

			<div className="gui-media-group" data-media-group="active">
				<div className="gui-media-group-head">
					<span className="gui-media-group-title">{t("settings.mediaReady")}</span>
					<span className="gui-media-group-count">{activeProviders.length}</span>
				</div>
				{activeProviders.length === 0 ? (
					<div className="gui-media-empty">{t("settings.mediaEmptyHint")}</div>
				) : (
					<div className="gui-media-list">
						{activeProviders.map(provider => (
							<MediaProviderItem
								key={provider.id}
								provider={provider}
								mode="active"
								apiKey={apiKeys[provider.id] ?? ""}
								onApiKeyChange={v => setApiKeys(prev => ({ ...prev, [provider.id]: v }))}
								onSave={() => void importKey(provider.id)}
								onRemove={() => void removeCredential(provider.id)}
								onDeleteCustom={
									provider.source === "custom" ? () => void deleteCustomProvider(provider.id) : undefined
								}
								onLogin={() => void login(provider.id)}
								imageModelOverride={imageModels[provider.id] ?? ""}
								videoModelOverride={videoModels[provider.id] ?? ""}
								onImageModelSave={nextModel => void saveModelOverride("image", provider.id, nextModel)}
								onVideoModelSave={nextModel => void saveModelOverride("video", provider.id, nextModel)}
								busy={busy}
								pendingLogin={pendingLogins.includes(provider.id)}
							/>
						))}
					</div>
				)}
			</div>

			{(showImageOrder || showVideoOrder) && (
				<Card variant="subtle" padding="md" className="gui-media-routing-card" data-media-routing="">
					<div className="gui-media-routing-head">
						<span className="gui-media-routing-title">{t("settings.mediaFallbackOrder")}</span>
						<span className="gui-media-routing-hint">{t("settings.mediaFallbackHint")}</span>
					</div>
					<div className="gui-media-routing-rows">
						{showImageOrder &&
							renderOrderRow(
								"image",
								t("settings.mediaImageGeneration"),
								orderedImageIds,
								imageById,
								t("settings.imageGenerationProviders"),
							)}
						{showVideoOrder &&
							renderOrderRow(
								"video",
								t("settings.mediaVideoGeneration"),
								orderedVideoIds,
								videoById,
								t("settings.mediaVideoFallbackOrder"),
							)}
					</div>
				</Card>
			)}

			{catalogProviders.length > 0 && (
				<div className="gui-media-group" data-media-group="catalog">
					<div className="gui-media-group-head">
						<span className="gui-media-group-title">{t("settings.mediaMoreProviders")}</span>
						<span className="gui-media-group-count">{catalogProviders.length}</span>
					</div>
					<Card padding="none" className="gui-media-catalog-card">
						{catalogProviders.map(provider => (
							<MediaProviderItem
								key={provider.id}
								provider={provider}
								mode="catalog"
								apiKey={apiKeys[provider.id] ?? ""}
								onApiKeyChange={v => setApiKeys(prev => ({ ...prev, [provider.id]: v }))}
								onSave={() => void importKey(provider.id)}
								onRemove={() => void removeCredential(provider.id)}
								onDeleteCustom={
									provider.source === "custom" ? () => void deleteCustomProvider(provider.id) : undefined
								}
								onLogin={() => void login(provider.id)}
								imageModelOverride={imageModels[provider.id] ?? ""}
								videoModelOverride={videoModels[provider.id] ?? ""}
								onImageModelSave={nextModel => void saveModelOverride("image", provider.id, nextModel)}
								onVideoModelSave={nextModel => void saveModelOverride("video", provider.id, nextModel)}
								busy={busy}
								pendingLogin={pendingLogins.includes(provider.id)}
							/>
						))}
					</Card>
				</div>
			)}

			<p className="gui-media-group-note">{t("settings.videoGenNote")}</p>
		</>
	);
}
