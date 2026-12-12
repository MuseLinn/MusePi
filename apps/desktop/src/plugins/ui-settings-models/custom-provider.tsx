/**
 * CustomProviderPane — settings model section's custom-provider domain:
 * the custom providers tab, the add/edit dialog (规范弹窗), and the shared
 * CustomProviderForm. Owns the models.add / models.remove / models.listCustom
 * flows; the form owns its draft and endpoint discovery.
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { reportRequestFailure } from "@musepi/client-core/src/lib/report-request-failure";
import { addProviderModels } from "@musepi/client-core/src/lib/rpc-commands";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
import {
	type CustomProviderDraft,
	CustomProviderForm,
	type CustomProviderPayload,
	customProviderDraftFrom,
	emptyCustomProviderDraft,
} from "@musepi/client-ui-composer/src/composer/CustomProviderForm";
import { DialogFrame, Icon } from "@musepi/client-ui-primitives";
import { ScrollEdgeBlur } from "@musepi/client-ui-primitives/src/client/ScrollEdgeBlur";
import type { ReactNode } from "react";
import { useCallback, useRef, useState } from "react";

export interface CustomProvider {
	name: string;
	/** `providers.<id>.label`: the display name; the id stays the identity. */
	label?: string;
	baseUrl?: string;
	api?: string;
	models: {
		id: string;
		name?: string;
		api?: string;
		supportsTools?: boolean;
		input?: string[];
		contextWindow?: number;
		maxTokens?: number;
		compactionModel?: string;
	}[];
}

export function CustomProviderPane({
	custom,
	rpc,
	sessionId,
	onChanged,
	initialAddOpen = false,
}: {
	custom: CustomProvider[];
	rpc: RpcClient | null;
	sessionId: string | null;
	onChanged(): void;
	/** Land with the add dialog already open. The composer's 添加供应商 entry
	 *  jumps into settings to ADD one. It selects the
	 *  `ADD_PROVIDER_ID` sentinel so the providers page shows the add form
	 *  itself, not just the provider list the user then has to scan for a
	 *  button. Seeded once (pane mounts fresh per settings open). */
	initialAddOpen?: boolean;
}): ReactNode {
	const [addOpen, setAddOpen] = useState(initialAddOpen);
	const [editingProvider, setEditingProvider] = useState<string | null>(null);
	const [draft, setDraft] = useState<CustomProviderDraft>(() => emptyCustomProviderDraft());
	// Each open remounts the form with the draft seeded for that provider, so a
	// reopened dialog never shows the previous session's typing.
	const [formEpoch, setFormEpoch] = useState(0);
	const [formBusy, setFormBusy] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);
	const [addedName, setAddedName] = useState<string | null>(null);

	/** The row/button the dialog grew out of, for the reverse morph on close. */
	const originRef = useRef<HTMLElement | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(scrollRef);

	/** Seeded-draft tracking for the edit refresh: the list row seeds the
	 *  dialog synchronously (so the morph can pair), then a background
	 *  `models.listCustom` read refreshes it — only while the user has not
	 *  typed into the seeded draft, and only for the open it belongs to. */
	const seededDraftRef = useRef("");
	const draftDirtyRef = useRef(false);
	const openSeqRef = useRef(0);
	const reportDraft = useCallback((next: CustomProviderDraft): void => {
		if (JSON.stringify(next) !== seededDraftRef.current) draftDirtyRef.current = true;
	}, []);

	const closeForm = (): void => {
		openSeqRef.current += 1;
		morphSurfaceBack(document.querySelector(".gui-dialog--cpf"), originRef.current, "cpf-dialog", () => {
			setAddOpen(false);
			setEditingProvider(null);
			setFormError(null);
		});
	};

	const openCreate = (origin?: Element | null): void => {
		originRef.current = (origin as HTMLElement | undefined) ?? null;
		morphSurfaceFrom(origin ?? null, "cpf-dialog", () => {
			setDraft(emptyCustomProviderDraft());
			setEditingProvider(null);
			setFormError(null);
			setFormEpoch(epoch => epoch + 1);
			setAddOpen(true);
		});
	};

	const openEdit = (name: string, origin?: Element | null): void => {
		originRef.current = (origin as HTMLElement | undefined) ?? null;
		const row = custom.find(provider => provider.name === name);
		if (!row) {
			// Not in the loaded list (stale pane): keep the fetch-then-open
			// path; the morph snapshot has no destination yet and degrades
			// to the ordinary entrance.
			morphSurfaceFrom(origin ?? null, "cpf-dialog", () => void loadEdit(name));
			return;
		}
		// Seed synchronously from the list row (same `models.listCustom`
		// source, raw models included) so the dialog mounts inside the
		// morph update and pairs with the card. The background refresh
		// below reconciles against any writer that raced the list load.
		const seeded = customProviderDraftFrom(name, row);
		seededDraftRef.current = JSON.stringify(seeded);
		draftDirtyRef.current = false;
		const seq = ++openSeqRef.current;
		morphSurfaceFrom(origin ?? null, "cpf-dialog", () => {
			setDraft(seeded);
			setEditingProvider(name);
			setFormError(null);
			setFormEpoch(epoch => epoch + 1);
			setAddOpen(true);
		});
		if (!rpc) return;
		void rpc
			.request<{
				providers?: Record<string, { label?: string; baseUrl?: string; models?: CustomProvider["models"] }>;
			}>("models.listCustom", {})
			.then(cfg => {
				if (openSeqRef.current !== seq || draftDirtyRef.current) return;
				const fresh = customProviderDraftFrom(name, cfg?.providers?.[name] ?? {});
				seededDraftRef.current = JSON.stringify(fresh);
				setDraft(fresh);
				setFormEpoch(epoch => epoch + 1);
			})
			.catch(() => {
				// The seeded list row stands; a failed refresh must not
				// blank an editor the user is already looking at.
			});
	};

	const loadEdit = async (name: string): Promise<void> => {
		if (!rpc) return;
		try {
			const cfg = await rpc.request<{
				providers?: Record<
					string,
					{
						label?: string;
						baseUrl?: string;
						api?: string;
						models?: CustomProvider["models"];
					}
				>;
			}>("models.listCustom", {});
			setDraft(customProviderDraftFrom(name, cfg?.providers?.[name] ?? {}));
			setEditingProvider(name);
			setFormError(null);
			setFormEpoch(epoch => epoch + 1);
			setAddOpen(true);
		} catch (err) {
			// The editor could not read the provider; opening it empty would let
			// the user save over the real config.
			reportRequestFailure(t("settings.editCustomProvider"), err);
		}
	};

	const submit = async (provider: CustomProviderPayload): Promise<void> => {
		if (!rpc) return;
		setFormBusy(true);
		setFormError(null);
		try {
			await addProviderModels(rpc, provider, sessionId);
			const wasEditing = editingProvider !== null;
			closeForm();
			setAddedName(
				wasEditing
					? `${t("settings.providerSaved")} ${provider.label ?? provider.name}`
					: (provider.label ?? provider.name),
			);
			window.setTimeout(() => setAddedName(null), 2500);
			onChanged();
		} catch (err) {
			setFormError(err instanceof Error ? err.message : String(err));
		} finally {
			setFormBusy(false);
		}
	};

	const removeProvider = async (name: string): Promise<void> => {
		if (!rpc) return; // models.remove needs no session either
		try {
			await rpc.request("models.remove", { sessionId, providerName: name });
			onChanged();
		} catch (err) {
			// The provider is still registered; say why it did not go away.
			reportRequestFailure(t("settings.delete"), err);
		}
	};

	return (
		<>
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.customProviders")}</div>
				<div className="gui-settings-section-desc">{t("settings.customProvidersHint")}</div>
				{custom.length === 0 ? (
					<div className="text-[13px] text-[var(--color-text-faint)]">{t("settings.noCustomProviders")}</div>
				) : null}
				<div className="gui-cpf-provider-grid">
					{custom.map(provider => (
						<div
							key={provider.name}
							className="gui-agent-card gui-cpf-provider-card"
							data-custom-provider-id={provider.name}
						>
							<button
								type="button"
								className="gui-cpf-provider-main"
								aria-label={`${t("settings.editCustomProvider")} ${provider.label ?? provider.name}`}
								onClick={event =>
									openEdit(provider.name, event.currentTarget.closest(".gui-cpf-provider-card"))
								}
							>
								<span className="gui-cpf-provider-icon" aria-hidden="true">
									<Icon name="server" className="h-4 w-4" />
								</span>
								<span className="gui-cpf-provider-text">
									<span className="gui-cpf-provider-name">{provider.label ?? provider.name}</span>
									<span className="gui-cpf-summary">
										{provider.label ? <span className="gui-cpf-summary-id">{provider.name}</span> : null}
										<span>{t("settings.providerModelCount", { count: provider.models.length })}</span>
										{provider.baseUrl ? (
											<span className="gui-cpf-summary-url">{provider.baseUrl}</span>
										) : null}
									</span>
								</span>
							</button>
							<div className="gui-cpf-provider-actions">
								<button
									type="button"
									className="gui-btn gui-btn--icon"
									title={t("settings.editCustomProvider")}
									aria-label={t("settings.editCustomProvider")}
									onClick={event =>
										openEdit(provider.name, event.currentTarget.closest(".gui-cpf-provider-card"))
									}
								>
									<Icon name="edit-2" className="h-3.5 w-3.5" />
								</button>
								<button
									type="button"
									className="gui-btn gui-btn--icon"
									aria-label={`${t("settings.delete")} ${provider.label ?? provider.name}`}
									onClick={() => void removeProvider(provider.name)}
								>
									<Icon name="delete-bin" className="h-3.5 w-3.5" />
								</button>
							</div>
						</div>
					))}
					{addedName ? (
						<div className="gui-agent-card gui-cpf-provider-added">
							<Icon name="check" className="h-3.5 w-3.5" />
							<span>{t("settings.providerAdded")}</span>
						</div>
					) : (
						<button
							type="button"
							className="gui-cpf-provider-add"
							onClick={event => openCreate(event.currentTarget)}
						>
							<Icon name="add-circle" className="h-4 w-4" />
							<span>{t("settings.addCustomProvider")}</span>
						</button>
					)}
				</div>
			</div>
			<DialogFrame
				open={addOpen}
				onClose={closeForm}
				className="gui-dialog--settings gui-dialog--cpf"
				label={editingProvider ? t("settings.editCustomProvider") : t("settings.addCustomProvider")}
			>
				<div className="gui-dialog-head">
					<div className="text-[14px] font-medium">
						{editingProvider ? t("settings.editCustomProvider") : t("settings.addCustomProvider")}
					</div>
					<button
						type="button"
						className="gui-btn gui-btn--icon"
						aria-label={t("settings.close")}
						onClick={closeForm}
					>
						<Icon name="close" className="h-3.5 w-3.5" />
					</button>
				</div>
				<div className="gui-scroll-frame gui-cpf-scroll-frame">
					<div ref={scrollRef} className="gui-cpf-scroll">
						<CustomProviderForm
							key={`${editingProvider ?? "new"}-${formEpoch}`}
							rpc={rpc}
							mode={editingProvider ? "edit" : "create"}
							initial={draft}
							busy={formBusy}
							error={formError}
							submitLabel={editingProvider ? t("settings.saveChanges") : t("settings.addProvider")}
							onSubmit={submit}
							onCancel={closeForm}
							onDraftChange={reportDraft}
						/>
					</div>
					<ScrollEdgeBlur edge="top" />
					<ScrollEdgeBlur edge="end" />
				</div>
			</DialogFrame>
		</>
	);
}
