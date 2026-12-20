/**
 * MediaSection — settings section for image & video generation providers.
 *
 * The list is the daemon's (`media.providers`): the built-in image providers,
 * the built-in video providers and any extension-registered media providers,
 * each with its credential state. The daemon also says HOW a provider stores
 * its credential (`authType`), so this page offers the right control instead
 * of guessing: an API-key field, a login button, or both.
 *
 * Credential writes reuse the provider-scoped RPCs (providers.importApiKey /
 * providers.login / providers.logout) — the same store the model providers use,
 * so a key entered here is visible to generate_image immediately and a key
 * added under 模型与供应商 shows up here.
 */

import type { RpcClient } from "@musepi/client-core";
import { type TranslationKey, t } from "@musepi/client-core";
import { reportRequestFailure } from "@musepi/client-core/src/lib/report-request-failure";
import { logoutProvider } from "@musepi/client-core/src/lib/rpc-commands";
import { Reveal } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

import { usePointerLight } from "@musepi/client-core/src/lib/use-pointer-light";
import { useProviderCatalog, useProviderEvents } from "@musepi/client-core/src/lib/use-provider-catalog";
import { Icon } from "@musepi/client-ui-primitives";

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
	/** How the credential is stored. Built-ins used to omit it, which made the
	 *  client render a login button for key-only providers. */
	authType?: "apiKey" | "oauth" | "both";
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

/** Settings style secret input — standard gui-settings-select text input. */
function SecretInput({
	value,
	onChange,
	placeholder,
	label,
}: {
	value: string;
	onChange(v: string): void;
	placeholder?: string;
	label: string;
}): ReactNode {
	return (
		<input
			type="password"
			spellCheck={false}
			className="gui-settings-select !w-auto min-w-[200px] max-w-[300px] font-mono text-[12px]"
			placeholder={placeholder ?? t("settings.mediaApiKeyPlaceholder")}
			aria-label={label}
			value={value}
			onInput={e => onChange((e.target as HTMLInputElement).value)}
		/>
	);
}

/** User-facing provider copy, one line per built-in id. The daemon's
 *  description is written for the tool ("Requires AGNES_API_KEY"); the
 *  settings page says what the provider is and what it needs in the reader's
 *  language. Extension providers keep the description their author wrote. */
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

function descriptionFor(provider: MediaProviderEntry): string {
	const key = PROVIDER_DESCRIPTION[provider.id];
	return key ? t(key) : (provider.description ?? "");
}

function configuredFirst(a: MediaProviderEntry, b: MediaProviderEntry): number {
	if (a.configured !== b.configured) return a.configured ? -1 : 1;
	return a.label.localeCompare(b.label);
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

/** One provider: identity, one-line explanation, status, and the credential
 *  control that matches its auth type. */
function MediaProviderRow({
	provider,
	apiKey,
	onApiKeyChange,
	onSave,
	onRemove,
	onDeleteCustom,
	onLogin,
	modelOverride,
	onModelSave,
	busy,
	pendingLogin,
}: {
	provider: MediaProviderEntry;
	apiKey: string;
	onApiKeyChange(v: string): void;
	onSave(): void;
	onRemove(): void;
	onDeleteCustom?(): void;
	onLogin?(): void;
	modelOverride: string;
	onModelSave(nextModel: string): void;
	busy: boolean;
	pendingLogin: boolean;
}): ReactNode {
	const [keyOpen, setKeyOpen] = useState(false);
	const [modelDraft, setModelDraft] = useState(modelOverride);
	const [modelMenuOpen, setModelMenuOpen] = useState(false);
	const modelWrapRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => setModelDraft(modelOverride), [modelOverride]);
	useEffect(() => {
		if (!modelMenuOpen) return;
		const onDocDown = (e: MouseEvent): void => {
			if (modelWrapRef.current && !modelWrapRef.current.contains(e.target as Node)) {
				setModelMenuOpen(false);
			}
		};
		document.addEventListener("mousedown", onDocDown);
		return () => document.removeEventListener("mousedown", onDocDown);
	}, [modelMenuOpen]);
	const modelDirty = modelDraft.trim() !== modelOverride;
	const modelOptions = provider.models ?? [];
	const auth = provider.authType ?? "apiKey";
	const canKey = auth !== "oauth";
	const canLogin = auth !== "apiKey" && Boolean(onLogin);
	const configured = provider.configured;
	const description = descriptionFor(provider);
	const mark = provider.label.trim().charAt(0).toUpperCase() || "?";

	return (
		<div className={`gui-media-provider${configured ? " gui-media-provider--on" : ""}`}>
			<div className="gui-media-provider-main">
				<span className="gui-media-provider-mark" aria-hidden="true">
					{mark}
				</span>
				<div className="gui-media-provider-copy">
					<div className="gui-media-provider-name">
						<span>{provider.label}</span>
						{provider.source === "extension" && (
							<span className="gui-provider-chip">{t("settings.mediaProviderExtension")}</span>
						)}
						{provider.source === "custom" && (
							<span className="gui-provider-chip">{t("settings.mediaProviderCustom")}</span>
						)}
						{provider.models && provider.models.length > 0 && (
							<span className="gui-provider-chip">{provider.models.join(" · ")}</span>
						)}
					</div>
					{description && <div className="gui-media-provider-desc">{description}</div>}
				</div>
				<div className="gui-media-provider-side">
					<span className={`gui-media-status${configured ? " gui-media-status--on" : ""}`}>
						<span
							className={`gui-provider-status-dot${configured ? " gui-provider-status-dot--on" : ""}`}
							aria-hidden="true"
						/>
						{configured ? t("settings.configured") : t("settings.notConfigured")}
					</span>
					{configured ? (
						<button
							type="button"
							className="gui-media-remove"
							disabled={busy}
							title={t("general.removeCredential")}
							aria-label={t("settings.removeCredentialFor", { provider: provider.label })}
							onClick={onRemove}
						>
							<Icon name="delete-bin" className="h-3.5 w-3.5" />
						</button>
					) : (
						<>
							{canKey && (
								<button
									type="button"
									className="gui-btn gui-media-action"
									aria-expanded={keyOpen}
									onClick={() => setKeyOpen(open => !open)}
								>
									{t("settings.addApiKey")}
								</button>
							)}
							{canLogin && (
								<button
									type="button"
									className="gui-btn gui-btn-approve gui-media-login"
									disabled={busy || pendingLogin}
									onClick={onLogin}
								>
									<Icon name="arrow-right-s" className="h-3.5 w-3.5" />
									{pendingLogin ? t("settings.loggingIn") : t("settings.login")}
								</button>
							)}
						</>
					)}
					{provider.source === "custom" && onDeleteCustom && (
						<button
							type="button"
							className="gui-media-remove"
							disabled={busy}
							title={t("settings.mediaDeleteCustomProvider")}
							aria-label={t("settings.mediaDeleteProviderFor", { provider: provider.label })}
							onClick={onDeleteCustom}
						>
							×
						</button>
					)}
				</div>
			</div>

			{!configured && canKey && (
				<Reveal open={keyOpen}>
					<div className="gui-media-keyrow">
						<SecretInput
							value={apiKey}
							onChange={onApiKeyChange}
							placeholder={t("settings.enterApiKey")}
							label={t("settings.apiKeyFor", { provider: provider.label })}
						/>
						<button
							type="button"
							className="gui-btn gui-btn-approve"
							disabled={busy || !apiKey.trim()}
							onClick={onSave}
						>
							{t("general.save")}
						</button>
					</div>
				</Reveal>
			)}
			{configured && (
				<div className="gui-media-model-row">
					<span className="gui-media-model-label">{t("settings.mediaDefaultModel")}</span>
					<div className="gui-media-model-combo" ref={modelWrapRef}>
						<input
							type="text"
							spellCheck={false}
							role="combobox"
							aria-expanded={modelOptions.length > 0 ? modelMenuOpen : undefined}
							aria-controls={modelOptions.length > 0 ? `gui-media-models-${provider.id}` : undefined}
							aria-autocomplete="list"
							className="gui-settings-select gui-media-model-input"
							placeholder={modelOptions[0] ?? t("settings.mediaDefaultModelPlaceholder")}
							aria-label={t("settings.mediaModelFor", { provider: provider.label })}
							value={modelDraft}
							onFocus={() => {
								if (modelOptions.length > 0) setModelMenuOpen(true);
							}}
							onKeyDown={e => {
								if (e.key === "Escape") setModelMenuOpen(false);
							}}
							onInput={e => {
								setModelDraft((e.target as HTMLInputElement).value);
								if (modelOptions.length > 0) setModelMenuOpen(true);
							}}
						/>
						{modelOptions.length > 0 && (
							<button
								type="button"
								className="gui-media-model-toggle"
								aria-label={t("settings.mediaModelFor", { provider: provider.label })}
								aria-expanded={modelMenuOpen}
								onClick={() => setModelMenuOpen(open => !open)}
							>
								<Icon name="arrow-down-s" width={14} height={14} />
							</button>
						)}
						{modelOptions.length > 0 && modelMenuOpen && (
							<div id={`gui-media-models-${provider.id}`} className="gui-media-model-menu" role="listbox">
								{modelOptions.map(modelId => {
									const active =
										modelDraft.trim() === modelId || (!modelDraft.trim() && modelOverride === modelId);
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
												setModelMenuOpen(false);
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
					<button
						type="button"
						className="gui-btn"
						disabled={busy || !modelDirty}
						onClick={() => {
							setModelMenuOpen(false);
							onModelSave(modelDraft.trim());
						}}
					>
						{t("general.save")}
					</button>
				</div>
			)}
			{!configured && !canKey && !canLogin && (
				<div className="gui-media-provider-foot">{t("settings.oauthProviderManageProviders")}</div>
			)}
		</div>
	);
}

/** A titled run of provider rows with a count; the note stays under the list
 *  it explains. */
function MediaProviderGroup({
	title,
	providers,
	note,
	empty,
	headerExtra,
	modelOverrides,
	onModelSave,
	onDeleteCustom,
	...rowProps
}: {
	title: string;
	providers: MediaProviderEntry[];
	note?: string;
	empty: string;
	headerExtra?: ReactNode;
	modelOverrides: Record<string, string>;
	onModelSave(id: string, nextModel: string): void;
	onDeleteCustom(id: string): void;
	apiKeys: Record<string, string>;
	onApiKeyChange(id: string, value: string): void;
	onSave(id: string): void;
	onRemove(id: string): void;
	onLogin?(id: string): void;
	busy: boolean;
	pendingLogins?: readonly string[];
}): ReactNode {
	const { apiKeys, onApiKeyChange, onSave, onRemove, onLogin, busy, pendingLogins } = rowProps;
	return (
		<div className="gui-media-group">
			<div className="gui-media-group-head">
				<span className="gui-media-group-title">{title}</span>
				{providers.length > 0 && <span className="gui-media-group-count">{providers.length}</span>}
			</div>
			{headerExtra}
			{providers.length === 0 ? (
				<div className="gui-media-empty">{empty}</div>
			) : (
				<div className="gui-media-list">
					{providers.map(provider => (
						<MediaProviderRow
							key={provider.id}
							provider={provider}
							apiKey={apiKeys[provider.id] ?? ""}
							onApiKeyChange={v => onApiKeyChange(provider.id, v)}
							onSave={() => onSave(provider.id)}
							onRemove={() => onRemove(provider.id)}
							onDeleteCustom={provider.source === "custom" ? () => onDeleteCustom(provider.id) : undefined}
							onLogin={onLogin ? () => onLogin(provider.id) : undefined}
							modelOverride={modelOverrides[provider.id] ?? ""}
							onModelSave={nextModel => onModelSave(provider.id, nextModel)}
							busy={busy}
							pendingLogin={pendingLogins?.includes(provider.id) ?? false}
						/>
					))}
				</div>
			)}
			{note && <p className="gui-media-group-note">{note}</p>}
		</div>
	);
}

export default function MediaSettingsPage({ rpc }: SlotProps): ReactNode {
	// The catalog and the login flows come from the shared hook, so this page owns
	// no copy of them and the host threads no callbacks in. The daemon's auth
	// envelopes are subscribed here because the page is mounted on its own.
	const providerEvent = useProviderEvents(rpc ?? null);
	const { login, pendingLogins } = useProviderCatalog({ rpc: rpc ?? null, sessionId: null, providerEvent });
	const [providers, setProviders] = useState<{
		builtin: MediaProviderEntry[];
		extension: MediaProviderEntry[];
	} | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	/** Per-provider unsaved API key input state. */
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
			setFormError("ID 仅支持小写字母、数字、- 和 _，且以字母或数字开头。");
			return;
		}
		const baseUrl = draftBaseUrl.trim().replace(/\/+$/, "");
		if (!/^https?:\/\//i.test(baseUrl)) {
			setFormError("Base URL 必须以 http:// 或 https:// 开头。");
			return;
		}
		const existingIds = new Set([
			...(providers?.builtin.map(p => p.id) ?? []),
			...(providers?.extension.map(p => p.id) ?? []),
			...customMedia.map(p => p.id),
		]);
		if (existingIds.has(id)) {
			setFormError(`ID "${id}" 已存在，请换一个名称。`);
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
			setDiscoverNote("请先填写有效的 Base URL（http:// 或 https://）");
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
				setDiscoverNote("未返回模型列表，请手动填写。");
				return;
			}
			setDraftModels(ids.join(", "));
			setDiscoverNote(`已获取 ${ids.length} 个模型`);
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
			// Clean up orphaned credentials and per-provider overrides/order entries.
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
			// The key was not stored; the row would look unchanged for no reason.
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
			// The key is still stored; the row would look cleared for no reason.
			reportRequestFailure(t("settings.logout"), err);
		} finally {
			setBusy(false);
		}
	};
	const mediaHeroRef = useRef<HTMLDivElement | null>(null);
	usePointerLight(mediaHeroRef, { glowSize: 300, nearDistance: 190, restingOpacity: 0 });

	if (error) {
		return <p className="text-[var(--color-warning)] text-[13px]">{error}</p>;
	}
	if (!providers) return null;

	const imageProviders = [
		...providers.builtin.filter(p => p.kind === "image"),
		...providers.extension.filter(p => p.kind === "image"),
	].sort(configuredFirst);
	const videoProviders = [
		...providers.builtin.filter(p => p.kind === "video"),
		...providers.extension.filter(p => p.kind === "video"),
	].sort(configuredFirst);

	const imageById = new Map(imageProviders.map(p => [p.id, p]));
	const orderedImageIds = [
		...imageOrder.filter(id => imageById.has(id)),
		...imageProviders.map(p => p.id).filter(id => !imageOrder.includes(id)),
	];
	const videoById = new Map(videoProviders.map(p => [p.id, p]));
	const orderedVideoIds = [
		...videoOrder.filter(id => videoById.has(id)),
		...videoProviders.map(p => p.id).filter(id => !videoOrder.includes(id)),
	];

	const rowProps = {
		apiKeys,
		onApiKeyChange: (id: string, value: string) => setApiKeys(prev => ({ ...prev, [id]: value })),
		onSave: (id: string) => void importKey(id),
		onRemove: (id: string) => void removeCredential(id),
		onLogin: login,
		busy,
		pendingLogins,
	};

	const imageReadyCount = imageProviders.filter(p => p.configured).length;
	const videoReadyCount = videoProviders.filter(p => p.configured).length;

	const renderOrderBar = (
		kind: "image" | "video",
		orderedIds: string[],
		byId: Map<string, MediaProviderEntry>,
		ariaLabel: string,
	): ReactNode => {
		if (orderedIds.length < 2) return null;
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
				className="gui-media-order"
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
				<span className="gui-media-order-label">{t("settings.mediaFallbackOrder")}</span>
				{orderedIds.map((id, idx) => {
					const entry = byId.get(id);
					if (!entry) return null;
					const isDragging = dragTile?.kind === kind && dragTile.id === id;
					const isSnapBefore = dropSlot?.kind === kind && dropSlot.id === id && dropSlot.side === "before";
					const isSnapAfter = dropSlot?.kind === kind && dropSlot.id === id && dropSlot.side === "after";
					const chipClass = [
						"gui-media-order-chip",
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
								// Ignore no-op slots directly adjacent to the dragged item.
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
							<span className="gui-media-order-idx">{idx + 1}.</span>
							<span>{entry.label}</span>
						</span>
					);
				})}
			</div>
		);
	};

	const imageOrderBar = renderOrderBar("image", orderedImageIds, imageById, t("settings.imageGenerationProviders"));
	const videoOrderBar = renderOrderBar("video", orderedVideoIds, videoById, t("settings.mediaVideoFallbackOrder"));

	return (
		<>
			<div ref={mediaHeroRef} className="gui-media-banner gui-edge-glow" data-media-banner="">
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
									{imageReadyCount}/{imageProviders.length}
								</strong>
							</span>
							<span className="gui-media-banner-pill">
								<span
									className={`gui-media-banner-dot${videoReadyCount > 0 ? " gui-media-banner-dot--on" : ""}`}
									aria-hidden="true"
								/>
								<span>{t("settings.videoGenerationProviders")}</span>
								<strong>
									{videoReadyCount}/{videoProviders.length}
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

			<MediaProviderGroup
				title={t("settings.imageGenerationProviders")}
				providers={imageProviders}
				empty={t("settings.noImageProvidersAvailable")}
				headerExtra={imageOrderBar}
				modelOverrides={imageModels}
				onModelSave={(id, nextModel) => void saveModelOverride("image", id, nextModel)}
				onDeleteCustom={id => void deleteCustomProvider(id)}
				{...rowProps}
			/>
			<MediaProviderGroup
				title={t("settings.videoGenerationProviders")}
				providers={videoProviders}
				empty={t("settings.noVideoProvidersAvailable")}
				note={t("settings.videoGenNote")}
				headerExtra={videoOrderBar}
				modelOverrides={videoModels}
				onModelSave={(id, nextModel) => void saveModelOverride("video", id, nextModel)}
				onDeleteCustom={id => void deleteCustomProvider(id)}
				{...rowProps}
			/>

			<div className="gui-media-custom-card">
				<div className="gui-media-custom-head">
					<div>
						<div className="gui-media-custom-title">{t("settings.mediaCustomProviders")}</div>
						<div className="gui-media-provider-desc">{t("settings.mediaCustomProvidersDesc")}</div>
					</div>
					<button
						type="button"
						className="gui-btn"
						aria-expanded={addOpen}
						onClick={() => {
							setAddOpen(open => !open);
							setFormError(null);
						}}
					>
						{addOpen ? t("settings.mediaCustomProvidersCollapse") : t("settings.mediaCustomProvidersAdd")}
					</button>
				</div>
				<Reveal open={addOpen}>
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
									{t("settings.mediaImageGeneration")}
								</button>
								<button
									type="button"
									aria-pressed={draftKinds.includes("video")}
									className={`gui-media-kind-btn${draftKinds.includes("video") ? " gui-media-kind-btn--on" : ""}`}
									onClick={() => toggleDraftKind("video")}
								>
									{t("settings.mediaVideoGeneration")}
								</button>
							</div>
						</div>
						<label className="gui-media-custom-field">
							<span className="gui-media-custom-label-row">
								<span className="gui-media-custom-label">{t("settings.mediaModelListComma")}</span>
								<button
									type="button"
									className="gui-media-discover-btn"
									disabled={busy || discovering || !draftBaseUrl.trim()}
									onClick={() => void fetchCustomModels()}
								>
									{discovering ? "获取中…" : "自动获取"}
								</button>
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
						<label className="gui-media-custom-field gui-media-custom-field--full">
							<span className="gui-media-custom-label">{t("settings.mediaApiKeyOptional")}</span>
							<input
								type="password"
								spellCheck={false}
								className="gui-settings-select font-mono"
								placeholder={t("settings.mediaApiKeyPlaceholder")}
								value={draftApiKey}
								onInput={e => setDraftApiKey((e.target as HTMLInputElement).value)}
							/>
						</label>
					</div>
					{formError && <div className="gui-media-custom-error">{formError}</div>}
					<div className="gui-media-custom-actions">
						<button
							type="button"
							className="gui-btn gui-btn-approve"
							disabled={busy || !draftId.trim() || !draftBaseUrl.trim()}
							onClick={() => void addCustomProvider()}
						>
							{t("general.save")}
						</button>
					</div>
				</Reveal>
			</div>
		</>
	);
}
