/**
 * Settings → Tools: saved per-app computer-use decisions (#W571).
 *
 * Lists the durable "always allow / always deny" grants written by
 * `ComputerAccessController` (keyed by owner `bot:<id>` and normalized app
 * key) and lets the user revoke one after a confirmation. Workbench
 * session-only grants live in worker memory and never reach this list; the
 * empty state explains that, and missing/older daemon RPCs (or unexpected
 * response shapes) hide the section instead of showing an error page.
 *
 * Privacy: only owner, app label, normalized key, decision and update time
 * are rendered. Extra response fields are dropped by the parser, and
 * title-scoped grants never echo the window title.
 */
import type { RpcClient } from "@musepi/client-core";
import { getLocaleSnapshot, t } from "@musepi/client-core";
import { isMissingDaemonMethodError } from "@musepi/client-core/src/lib/daemon-version";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { Ban, Check, ShieldCheck } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";

export type ComputerAccessDecision = "allow" | "deny";

/** One durable grant, reduced to the fields this page may display. */
export interface ComputerAccessGrantView {
	key: string;
	app: string;
	decision: ComputerAccessDecision;
	updatedAt: number;
}

export interface ComputerAccessOwnerView {
	owner: string;
	grants: ComputerAccessGrantView[];
}

export type ComputerAccessListParse = { kind: "ok"; owners: ComputerAccessOwnerView[] } | { kind: "invalid" };

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Parse `computer.accessList` defensively. Only the five known fields survive;
 * rows missing a usable key or decision are skipped, and an absent/non-object
 * `owners` map marks the response unsupported so the section hides quietly.
 */
export function parseComputerAccessList(raw: unknown): ComputerAccessListParse {
	if (!isRecord(raw) || !isRecord(raw.owners)) return { kind: "invalid" };
	const owners: ComputerAccessOwnerView[] = [];
	for (const [owner, rows] of Object.entries(raw.owners)) {
		if (!Array.isArray(rows)) continue;
		const grants: ComputerAccessGrantView[] = [];
		for (const row of rows) {
			if (!isRecord(row)) continue;
			const key = typeof row.key === "string" ? row.key.trim() : "";
			if (key === "") continue;
			const decision = row.decision === "allow" || row.decision === "deny" ? row.decision : null;
			if (decision === null) continue;
			const app = typeof row.app === "string" && row.app.trim() !== "" ? row.app.trim() : key;
			const updatedAt =
				typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) && row.updatedAt > 0
					? row.updatedAt
					: 0;
			grants.push({ key, app, decision, updatedAt });
		}
		if (grants.length > 0) owners.push({ owner, grants });
	}
	return { kind: "ok", owners };
}

/** `title:` app keys are window-title fallbacks; never echo the title back. */
export function isTitleScopedGrant(key: string): boolean {
	return key.startsWith("title:");
}

export function formatComputerAccessTime(updatedAt: number, locale: string): string {
	if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "";
	const date = new Date(updatedAt);
	if (Number.isNaN(date.getTime())) return "";
	try {
		return new Intl.DateTimeFormat(locale, {
			year: "numeric",
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		}).format(date);
	} catch {
		return date.toISOString().slice(0, 16).replace("T", " ");
	}
}

function compareText(a: string, b: string, locale: string): number {
	const primary = a.localeCompare(b, locale, { sensitivity: "base", numeric: true });
	return primary !== 0 ? primary : a.localeCompare(b);
}

interface BotIdentityRow {
	id: string;
	name: string;
}

function readBotNames(raw: unknown): Map<string, string> {
	const names = new Map<string, string>();
	if (!Array.isArray(raw)) return names;
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const row = item as Partial<BotIdentityRow>;
		if (typeof row.id === "string" && typeof row.name === "string" && row.name.trim() !== "") {
			names.set(row.id, row.name.trim());
		}
	}
	return names;
}

interface OwnerDisplay {
	primary: string;
	/** Owner key shown as a secondary chip when a bot name resolved. */
	secondary: string | null;
}

function ownerDisplay(owner: string, botNames: ReadonlyMap<string, string>): OwnerDisplay {
	if (owner.startsWith("bot:")) {
		const name = botNames.get(owner.slice(4));
		if (name) return { primary: name, secondary: owner };
	}
	return { primary: owner, secondary: null };
}

interface SortedOwner {
	owner: string;
	display: OwnerDisplay;
	grants: ComputerAccessGrantView[];
}

function appLabelFor(grant: ComputerAccessGrantView): string {
	if (isTitleScopedGrant(grant.key)) return t("tools.computerAccessTitleScoped");
	if (grant.key.startsWith("window:") && (grant.app === "" || grant.app === grant.key)) {
		return t("tools.computerAccessWindowScoped");
	}
	return grant.app;
}

function keyLabelFor(grant: ComputerAccessGrantView): string {
	if (isTitleScopedGrant(grant.key)) return t("tools.computerAccessTitleScopedKey");
	return grant.key;
}

function sortOwners(
	owners: ComputerAccessOwnerView[],
	botNames: ReadonlyMap<string, string>,
	locale: string,
): SortedOwner[] {
	return owners
		.map(source => {
			const display = ownerDisplay(source.owner, botNames);
			const grants = [...source.grants].sort(
				(a, b) => compareText(appLabelFor(a), appLabelFor(b), locale) || compareText(a.key, b.key, locale),
			);
			return { owner: source.owner, display, grants };
		})
		.sort(
			(a, b) => compareText(a.display.primary, b.display.primary, locale) || compareText(a.owner, b.owner, locale),
		);
}

type Phase = "loading" | "ready" | "hidden" | "error";

interface RevokeFailure {
	owner: string;
	ownerLabel: string;
	key: string;
	appLabel: string;
	message: string;
}

function busyKeyOf(owner: string, key: string): string {
	return `${owner}\u0000${key}`;
}

interface Props {
	rpc: RpcClient | null;
}

/** Saved per-app computer-use grants grouped by owner, with revoke + retry. */
export function ComputerAccessSection({ rpc }: Props): ReactNode {
	const { confirm } = useConfirm();
	const [owners, setOwners] = useState<ComputerAccessOwnerView[]>([]);
	const [botNames, setBotNames] = useState<ReadonlyMap<string, string>>(() => new Map());
	const [phase, setPhase] = useState<Phase>(rpc ? "loading" : "hidden");
	const [loadError, setLoadError] = useState<string | null>(null);
	const [revokeError, setRevokeError] = useState<RevokeFailure | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const loadTicketRef = useRef(0);
	const aliveRef = useRef(true);
	const busyRef = useRef<string | null>(null);

	const load = useCallback(
		async (mode: "initial" | "refresh"): Promise<void> => {
			if (!rpc) {
				setOwners([]);
				setLoadError(null);
				setPhase("hidden");
				return;
			}
			const ticket = ++loadTicketRef.current;
			if (mode === "initial") {
				setLoadError(null);
				setPhase("loading");
			}
			try {
				const raw = await rpc.request<unknown>("computer.accessList", {});
				if (!aliveRef.current || ticket !== loadTicketRef.current) return;
				const parsed = parseComputerAccessList(raw);
				if (parsed.kind === "invalid") {
					// Older/unexpected daemon shape: degrade to nothing, never an error page.
					setOwners([]);
					setLoadError(null);
					setPhase("hidden");
					return;
				}
				setOwners(parsed.owners);
				setLoadError(null);
				setPhase("ready");
			} catch (error) {
				if (!aliveRef.current || ticket !== loadTicketRef.current) return;
				if (isMissingDaemonMethodError(error)) {
					setOwners([]);
					setLoadError(null);
					setPhase("hidden");
					return;
				}
				const message = errorMessage(error);
				if (mode === "refresh") {
					setLoadError(message);
				} else {
					setOwners([]);
					setLoadError(message);
					setPhase("error");
				}
			}
		},
		[rpc],
	);

	useEffect(() => {
		aliveRef.current = true;
		void load("initial");
		return () => {
			aliveRef.current = false;
			loadTicketRef.current++;
		};
	}, [load]);

	// Bot names are an enhancement for owner headings only; a failed read
	// falls back to the raw owner key and never blocks the grant list.
	useEffect(() => {
		if (!rpc) {
			setBotNames(new Map());
			return;
		}
		let cancelled = false;
		void rpc
			.request<unknown>("bot.list", {})
			.then(raw => {
				if (!cancelled) setBotNames(readBotNames(raw));
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [rpc]);

	const locale = getLocaleSnapshot();

	const groups = useMemo(() => sortOwners(owners, botNames, locale), [owners, botNames, locale]);

	const revoke = useCallback(
		async (owner: string, key: string, appLabel: string, ownerLabel: string): Promise<void> => {
			if (!rpc || busyRef.current !== null) return;
			const busyKey = busyKeyOf(owner, key);
			busyRef.current = busyKey;
			setBusy(busyKey);
			setRevokeError(null);
			try {
				const result = await rpc.request<unknown>("computer.accessRevoke", { owner, app: key });
				if (isRecord(result) && result.ok === false) {
					const reason =
						typeof result.error === "string" && result.error.trim() !== ""
							? result.error.trim()
							: t("tools.computerAccessUnknownError");
					throw new Error(reason);
				}
				if (!aliveRef.current) return;
				// Drop the row immediately, then reconcile with the daemon.
				setOwners(previous =>
					previous
						.map(group =>
							group.owner === owner
								? { ...group, grants: group.grants.filter(grant => grant.key !== key) }
								: group,
						)
						.filter(group => group.grants.length > 0),
				);
				busyRef.current = null;
				setBusy(null);
				await load("refresh");
			} catch (error) {
				if (!aliveRef.current) return;
				busyRef.current = null;
				setBusy(null);
				setRevokeError({ owner, ownerLabel, key, appLabel, message: errorMessage(error) });
			}
		},
		[rpc, load],
	);

	const requestRevoke = useCallback(
		async (owner: string, grant: ComputerAccessGrantView, ownerLabel: string): Promise<void> => {
			const appLabel = appLabelFor(grant);
			const ok = await confirm(
				t("tools.computerAccessRevokeConfirmTitle", { app: appLabel }),
				t("tools.computerAccessRevokeConfirmOk"),
				{
					destructive: true,
					body: t("tools.computerAccessRevokeConfirmBody", { owner: ownerLabel, app: appLabel }),
				},
			);
			if (!ok) return;
			await revoke(owner, grant.key, appLabel, ownerLabel);
		},
		[confirm, revoke],
	);

	if (phase === "hidden") return null;

	const busyNow = busy !== null;
	const showLoadAlert = loadError !== null && (phase === "error" || phase === "ready");
	const showEmpty = phase === "ready" && !showLoadAlert && groups.length === 0;

	return (
		<div className="gui-settings-section gui-computer-access" data-computer-access="">
			<div className="gui-settings-section-title">{t("tools.computerAccessTitle")}</div>
			<p className="gui-settings-section-desc">{t("tools.computerAccessDescription")}</p>

			{phase === "loading" ? (
				<p className="gui-computer-access-loading" role="status">
					{t("tools.computerAccessLoading")}
				</p>
			) : null}

			{showLoadAlert ? (
				<div className="gui-computer-access-alert" role="alert" data-computer-access-error="load">
					<span className="gui-computer-access-alert-text">
						{t("tools.computerAccessLoadFailed", { error: loadError ?? "" })}
					</span>
					<button
						type="button"
						className="gui-btn gui-btn--small"
						data-computer-access-retry="load"
						onClick={() => void load(phase === "error" ? "initial" : "refresh")}
					>
						{t("settings.retry")}
					</button>
				</div>
			) : null}

			{phase === "ready" && revokeError ? (
				<div className="gui-computer-access-alert" role="alert" data-computer-access-error="revoke">
					<span className="gui-computer-access-alert-text">
						{t("tools.computerAccessRevokeFailed", {
							app: revokeError.appLabel,
							error: revokeError.message,
						})}
					</span>
					<button
						type="button"
						className="gui-btn gui-btn--small"
						data-computer-access-retry="revoke"
						onClick={() =>
							void revoke(revokeError.owner, revokeError.key, revokeError.appLabel, revokeError.ownerLabel)
						}
					>
						{t("settings.retry")}
					</button>
				</div>
			) : null}

			{showEmpty ? (
				<div className="gui-settings-group-card gui-computer-access-empty" data-computer-access-empty="">
					<span className="gui-computer-access-empty-icon" aria-hidden="true">
						<ShieldCheck size={18} />
					</span>
					<div className="gui-computer-access-empty-copy">
						<div className="gui-computer-access-empty-title">{t("tools.computerAccessEmptyTitle")}</div>
						<p className="gui-computer-access-empty-body">{t("tools.computerAccessEmptyBody")}</p>
						<p className="gui-computer-access-empty-trigger">{t("tools.computerAccessEmptyTrigger")}</p>
					</div>
				</div>
			) : null}

			{phase === "ready" && groups.length > 0 ? (
				<div className="gui-computer-access-groups">
					{groups.map(group => {
						const headingId = `gui-computer-access-${group.owner.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
						return (
							<div
								key={group.owner}
								className="gui-computer-access-owner"
								data-computer-access-owner={group.owner}
							>
								<div className="gui-computer-access-owner-head">
									<span id={headingId} className="gui-computer-access-owner-name">
										{group.display.primary}
									</span>
									{group.display.secondary ? (
										<code className="gui-computer-access-owner-key">{group.display.secondary}</code>
									) : null}
									<span className="gui-computer-access-owner-count">
										{t("tools.computerAccessOwnerCount", { count: String(group.grants.length) })}
									</span>
								</div>
								<div
									className="gui-settings-group-card gui-computer-access-card"
									role="group"
									aria-labelledby={headingId}
								>
									{group.grants.map(grant => {
										const appLabel = appLabelFor(grant);
										const keyLabel = keyLabelFor(grant);
										// Keep title-derived keys out of the DOM attributes too.
										const grantAttr = isTitleScopedGrant(grant.key) ? "title:redacted" : grant.key;
										const rowKey = busyKeyOf(group.owner, grant.key);
										const rowBusy = busy === rowKey;
										const updatedAt = formatComputerAccessTime(grant.updatedAt, locale);
										const allow = grant.decision === "allow";
										return (
											<div
												key={grant.key}
												className="gui-settings-row gui-computer-access-row"
												data-computer-access-grant={grantAttr}
												data-computer-access-decision={grant.decision}
											>
												<div className="gui-computer-access-main">
													<div className="gui-computer-access-head">
														<span className="gui-computer-access-app">{appLabel}</span>
														<span
															className={`gui-computer-access-decision is-${grant.decision}`}
															data-computer-access-decision-badge=""
														>
															{allow ? (
																<Check size={11} aria-hidden="true" />
															) : (
																<Ban size={11} aria-hidden="true" />
															)}
															{allow ? t("tools.computerAccessAllow") : t("tools.computerAccessDeny")}
														</span>
													</div>
													<div className="gui-computer-access-meta">
														<code className="gui-computer-access-key">{keyLabel}</code>
														{grant.updatedAt > 0 && updatedAt !== "" ? (
															<time
																className="gui-computer-access-time"
																dateTime={new Date(grant.updatedAt).toISOString()}
															>
																{t("tools.computerAccessUpdatedAt", { time: updatedAt })}
															</time>
														) : (
															<span className="gui-computer-access-time">
																{t("tools.computerAccessTimeUnknown")}
															</span>
														)}
													</div>
												</div>
												<button
													type="button"
													className="gui-btn gui-btn--small gui-btn-ghost gui-computer-access-revoke"
													data-computer-access-revoke={grantAttr}
													disabled={busyNow}
													aria-label={t("tools.computerAccessRevokeAria", {
														owner: group.display.primary,
														app: appLabel,
													})}
													onClick={() => void requestRevoke(group.owner, grant, group.display.primary)}
												>
													{rowBusy ? t("tools.computerAccessRevoking") : t("tools.computerAccessRevoke")}
												</button>
											</div>
										);
									})}
								</div>
							</div>
						);
					})}
				</div>
			) : null}
		</div>
	);
}

export default ComputerAccessSection;
