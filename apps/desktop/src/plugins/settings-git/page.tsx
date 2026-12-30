import type { RpcClient } from "@musepi/client-core";
import { Segmented, type SegmentedOption, t, useLocale } from "@musepi/client-core";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { githubCommitIdentity, isValidGitEmail } from "@musepi/client-core/src/lib/git-identity";
import { useConfirm, usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	onUserAvatarChanged,
	readCustomAvatarUrl,
	readGithubAvatarUrl,
	readUserAvatarMode,
	resizeAvatarImageToDataUrl,
	syncUserAvatarUrl,
	type UserAvatarMode,
	writeCustomAvatarUrl,
	writeUserAvatarMode,
} from "@musepi/client-core/src/lib/user-avatar";
import { DeviceCode } from "@musepi/client-ui-composer/src/composer/DeviceCode";
import { Button, Disclosure, GuiSelect, Icon, Reveal } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import {
	Eye as EyeIconData,
	EyeOff as EyeOffIconData,
	KeyRound as KeyRoundIconData,
	ShieldCheck as ShieldCheckIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { FeedbackActionButton } from "../../components/FeedbackActionButton";
import { openExternalUrl } from "../../lib/electron";
import {
	type ChangesView,
	onGitPrefsChanged,
	readChangesView,
	readShowIgnored,
	writeChangesView,
	writeShowIgnored,
} from "../../lib/git-prefs";

/* Both segment lists are built per render instead of at module load: `t()`
 * reads the live locale, so a module-level array would keep the labels of
 * whatever language was active when the bundle was imported. */

/** Changes view: flat file list vs grouped tree. */
function changesViewSegments(): SegmentedOption<"flat" | "tree">[] {
	return [
		{ value: "flat", label: t("general.flatList") },
		{ value: "tree", label: t("general.treeView") },
	];
}

/** Chat-bubble avatar source: auto, explicit GitHub photo, custom uploaded
 *  128×128 image, pixel face, or initial letter. */
function userAvatarSegments(isZh: boolean): SegmentedOption<UserAvatarMode>[] {
	return [
		{ value: "auto", label: t("settings.userAvatarAuto") },
		{ value: "github", label: "GitHub" },
		{ value: "custom", label: isZh ? "自定义" : "Custom" },
		{ value: "punk", label: t("settings.userAvatarPunk") },
		{ value: "initial", label: t("settings.userAvatarInitial") },
	];
}

/** Local cache key for non-secret hydrated Git settings display state
 *  (prevents blank/"加载中" flashes and state loss across page switches). */
export const GIT_STATE_CACHE_KEY = "musepi-gui-git-state-cache.v1";

interface GitAccountRow {
	id: string;
	host: string;
	kind: string;
	apiBase: string | null;
	login?: string;
	userId?: number;
	email?: string;
	updatedAt: string;
	active: boolean;
	tokenTail: string;
	invalidReason?: string;
}

interface GitSystemIdentity {
	name: string | null;
	email: string | null;
	source: "local" | "global";
}

interface CodeReviewPrefsSnapshot {
	collapseTests: boolean;
	triggerPolicy: "mention" | "pr_open" | "every_push";
	severity: "critical" | "high" | "medium" | "low";
	instructions: string;
}

interface GitStateCache {
	auth?: GitAuthState | null;
	accounts?: GitAccountRow[] | null;
	storageWarning?: string | null;
	bindings?: GitRepoBindingRow[] | null;
	systemIdentity?: GitSystemIdentity | null;
	codeReview?: Partial<CodeReviewPrefsSnapshot>;
}

function readGitStateCache(): GitStateCache {
	try {
		const raw = localStorage.getItem(GIT_STATE_CACHE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as GitStateCache;
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function writeGitStateCache(patch: Partial<GitStateCache>): void {
	try {
		const prev = readGitStateCache();
		const next: GitStateCache = {
			...prev,
			...patch,
			codeReview: patch.codeReview ? { ...(prev.codeReview ?? {}), ...patch.codeReview } : prev.codeReview,
		};
		localStorage.setItem(GIT_STATE_CACHE_KEY, JSON.stringify(next));
	} catch {
		// storage unavailable — in-memory state still drives this session
	}
}

/** Simple ok/error acknowledgement returned by account mutation RPCs. */
type GitRpcAck = { ok?: boolean; error?: string };

/** `github.authStatus` payload (gh CLI or device-flow login). */
interface GitAuthState {
	installed?: boolean;
	authenticated?: boolean;
	login?: string;
	email?: string;
	avatarUrl?: string;
	active?: boolean;
	source?: "oauth" | "gh-cli";
	updatedAt?: string;
	/** Reported OAuth scopes (absent when the host/token does not report them). */
	scopes?: string[];
	detail?: string;
}

interface GitDeviceFlow {
	deviceCode: string;
	userCode: string;
	verificationUri: string;
	expiresIn: number;
	interval: number;
}

interface GitIdentity {
	id: string;
	name: string;
	email: string;
}

interface GitRepoBindingRow {
	key: string;
	kind: "remote" | "path";
	host: string;
	accountId: string;
	accountLogin?: string;
	accountActive: boolean;
	createdAt: string;
}

/** Git settings (openchamber GitPage parity): GitHub OAuth via the gh CLI
 *  (device flow → gh auth login --with-token, so all gh RPCs pick it up)
 *  plus named commit identities. Identities are stored client-side
 *  (musepi-gui-git-identities) and consumed by the git panel, which injects
 *  them as `-c user.name/email` on git.commit; the default identity is what
 *  that flow uses. */
export function GitSection({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const { prompt } = usePrompt();
	const { confirm } = useConfirm();
	// ── GitHub auth & user avatar ────────────────────────────────────────
	const [avatarFailed, setAvatarFailed] = useState(false);
	const [userAvatarMode, setUserAvatarMode] = useState<UserAvatarMode>(readUserAvatarMode);
	const [customAvatarUrl, setCustomAvatarUrl] = useState<string | null>(readCustomAvatarUrl);
	const [githubAvatarUrl, setGithubAvatarUrl] = useState<string | null>(readGithubAvatarUrl);
	const [avatarUploading, setAvatarUploading] = useState(false);
	const [avatarUploadError, setAvatarUploadError] = useState<string | null>(null);
	const avatarInputRef = useRef<HTMLInputElement | null>(null);
	// Another window writes the same key; follow it so the control never
	// shows the value this window happened to mount with.
	useEffect(
		() =>
			onUserAvatarChanged(() => {
				setUserAvatarMode(readUserAvatarMode());
				setCustomAvatarUrl(readCustomAvatarUrl());
				setGithubAvatarUrl(readGithubAvatarUrl());
			}),
		[],
	);
	const pickUserAvatarMode = (mode: UserAvatarMode): void => {
		setUserAvatarMode(mode);
		setAvatarUploadError(null);
		writeUserAvatarMode(mode);
	};
	const handleAvatarFileSelected = async (file: File | null | undefined): Promise<void> => {
		if (!file) return;
		setAvatarUploading(true);
		setAvatarUploadError(null);
		try {
			const dataUrl = await resizeAvatarImageToDataUrl(file, 128);
			writeCustomAvatarUrl(dataUrl);
			setCustomAvatarUrl(dataUrl);
			if (userAvatarMode !== "custom") {
				setUserAvatarMode("custom");
				writeUserAvatarMode("custom");
			}
		} catch (err) {
			setAvatarUploadError(
				err instanceof Error ? err.message : isZh ? "头像图片处理失败，请重试。" : "Failed to process image.",
			);
		} finally {
			setAvatarUploading(false);
			if (avatarInputRef.current) avatarInputRef.current.value = "";
		}
	};
	const clearCustomAvatar = (): void => {
		setAvatarUploadError(null);
		writeCustomAvatarUrl(null);
		setCustomAvatarUrl(null);
	};
	const [auth, setAuth] = useState<GitAuthState | null>(() => readGitStateCache().auth ?? null);
	const [authLoading, setAuthLoading] = useState(false);
	const [flow, setFlow] = useState<GitDeviceFlow | null>(null);
	const lastFlowRef = useRef<GitDeviceFlow | null>(null);
	if (flow) lastFlowRef.current = flow;
	const [flowError, setFlowError] = useState<string | null>(null);
	const pollRef = useRef<number | null>(null);

	const refreshAuth = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		setAuthLoading(true);
		try {
			const next = await rpc.request<GitAuthState>("github.authStatus", {});
			setAuth(next);
			writeGitStateCache({ auth: next });
			// Sync the GitHub avatar to the chat user bubble (UserAvatar
			// reads this key synchronously — zero RPC per message).
			syncUserAvatarUrl(next?.avatarUrl ?? null);
			setGithubAvatarUrl(next?.avatarUrl ?? null);
		} catch (err) {
			// RPC failure (e.g. daemon predates github.authStatus) is NOT the
			// same as gh missing — keep the detail so the UI can say so.
			const fallback: GitAuthState = {
				installed: false,
				detail: err instanceof Error ? err.message : String(err),
			};
			setAuth(prev => prev ?? fallback);
		} finally {
			setAuthLoading(false);
		}
	}, [rpc]);

	useEffect(() => {
		void refreshAuth();
		return () => {
			if (pollRef.current !== null) window.clearTimeout(pollRef.current);
		};
	}, [refreshAuth]);

	// New login → re-enable the avatar image: a picture that 404'd once must
	// not keep the account row on its fallback glyph after reconnecting.
	const authAvatarUrl = auth?.avatarUrl ?? null;
	useEffect(() => {
		setAvatarFailed(false);
	}, [authAvatarUrl]);

	const stopFlow = (): void => {
		if (pollRef.current !== null) window.clearTimeout(pollRef.current);
		pollRef.current = null;
		setFlow(null);
		setFlowError(null);
	};

	const pollFlow = useCallback(
		async (flowState: GitDeviceFlow): Promise<void> => {
			if (!rpc) return;
			try {
				const res = await rpc.request<{
					pending?: boolean;
					interval?: number;
					connected?: boolean;
					login?: string;
					error?: string;
				}>("github.authPoll", { deviceCode: flowState.deviceCode, interval: flowState.interval });
				if (res.pending) {
					pollRef.current = window.setTimeout(
						() => void pollFlow(flowState),
						(res.interval ?? flowState.interval) * 1000,
					);
					return;
				}
				if (res.connected) {
					setFlow(null);
					void refreshAuth();
					return;
				}
				stopFlow();
				setFlowError(res.error ?? t("general.githubAuthFailed"));
			} catch (err) {
				stopFlow();
				setFlowError(err instanceof Error ? err.message : String(err));
			}
		},
		[rpc, refreshAuth, stopFlow],
	);

	const startFlow = async (extraScopes?: string[]): Promise<void> => {
		if (!rpc) return;
		setFlowError(null);
		try {
			const res = await rpc.request<GitDeviceFlow | { error?: string }>(
				"github.authStart",
				extraScopes && extraScopes.length > 0 ? { extraScopes } : {},
			);
			if ("error" in res && res.error) {
				setFlowError(res.error);
				return;
			}
			const started = res as GitDeviceFlow;
			setFlow(started);
			void openExternalUrl(started.verificationUri);
			pollRef.current = window.setTimeout(() => void pollFlow(started), Math.max(5, started.interval) * 1000);
		} catch (err) {
			setFlowError(err instanceof Error ? err.message : String(err));
		}
	};

	const disableAuth = async (): Promise<void> => {
		if (!rpc) return;
		const ok = await confirm(t("general.confirmDisableGithubAuth"), undefined, { destructive: true });
		if (!ok) return;
		setAuthLoading(true);
		try {
			const res = await rpc
				.request<GitRpcAck>("github.authLogout", {})
				.catch(err => ({ error: err instanceof Error ? err.message : String(err) }));
			if (res?.error) setFlowError(res.error);
			else setFlowError(null);
		} finally {
			await Promise.all([refreshAuth(), refreshAccounts(), refreshBindings()]);
		}
	};

	// ── Host accounts（git-accounts store）────────────────────────────────
	// 掩码账号列表 + PAT 直接接入（含 GitHub Enterprise 自托管域名）。
	// 旧守护进程没有这些 RPC —— 请求失败时整块不渲染，设备流卡片照旧。
	// Named response types keep the literal RPC method readable to the client
	// method-name gate (it does not parse semicolons inside inline generics).
	type GitAccountListResult = { accounts?: GitAccountRow[]; warning?: string };
	const [accounts, setAccounts] = useState<GitAccountRow[] | null>(() => readGitStateCache().accounts ?? null);
	const [patHost, setPatHost] = useState("");
	const [patToken, setPatToken] = useState("");
	const [showPatToken, setShowPatToken] = useState(false);
	const [patBusy, setPatBusy] = useState(false);
	const [patError, setPatError] = useState<string | null>(null);
	const [accountBusy, setAccountBusy] = useState<string | null>(null);
	const [accountError, setAccountError] = useState<string | null>(null);
	const [storageWarning, setStorageWarning] = useState<string | null>(
		() => readGitStateCache().storageWarning ?? null,
	);

	const refreshAccounts = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<GitAccountListResult>("github.accountList", {});
			const nextAccounts = Array.isArray(res?.accounts) ? res.accounts : [];
			const nextWarning = typeof res?.warning === "string" && res.warning ? res.warning : null;
			setAccounts(nextAccounts);
			setStorageWarning(nextWarning);
			writeGitStateCache({ accounts: nextAccounts, storageWarning: nextWarning });
		} catch {
			// daemon predates github.accountList — keep the section hidden
			setAccounts(null);
			setStorageWarning(null);
		}
	}, [rpc]);

	// ── Per-repo identity bindings（repo → same-host account）────────────
	// 旧守护进程没有这些 RPC 时整块隐藏（与账号列表同策略）。
	const [bindings, setBindings] = useState<GitRepoBindingRow[] | null>(() => readGitStateCache().bindings ?? null);
	const [bindingRepo, setBindingRepo] = useState("");
	const [bindingAccountId, setBindingAccountId] = useState("");
	const [bindingBusy, setBindingBusy] = useState(false);
	const [bindingError, setBindingError] = useState<string | null>(null);

	const refreshBindings = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<{ bindings?: GitRepoBindingRow[] }>("github.repoBindingList", {});
			const nextBindings = Array.isArray(res?.bindings) ? res.bindings : [];
			setBindings(nextBindings);
			writeGitStateCache({ bindings: nextBindings });
		} catch {
			setBindings(null);
		}
	}, [rpc]);

	useEffect(() => {
		void refreshAccounts();
		void refreshBindings();
	}, [refreshAccounts, refreshBindings]);

	useEffect(() => {
		if (!accounts || accounts.length === 0) return;
		setBindingAccountId(previous =>
			accounts.some(account => account.id === previous)
				? previous
				: (accounts.find(account => account.active)?.id ?? accounts[0]!.id),
		);
	}, [accounts]);

	const bindRepository = async (): Promise<void> => {
		if (!rpc || bindingBusy) return;
		const repo = bindingRepo.trim();
		const accountId = bindingAccountId;
		if (!repo || !accountId) return;
		setBindingBusy(true);
		setBindingError(null);
		try {
			const res: { ok?: boolean; error?: string; bindings?: GitRepoBindingRow[] } = await rpc
				.request<{ ok?: boolean; error?: string; bindings?: GitRepoBindingRow[] }>("github.repoBindingSet", {
					repo,
					accountId,
				})
				.catch(error => ({ error: error instanceof Error ? error.message : String(error) }));
			if (res?.error) {
				setBindingError(res.error);
				return;
			}
			if (Array.isArray(res?.bindings)) setBindings(res.bindings);
			else await refreshBindings();
			setBindingRepo("");
		} finally {
			setBindingBusy(false);
		}
	};

	const clearRepositoryBinding = async (key: string): Promise<void> => {
		if (!rpc || bindingBusy) return;
		setBindingBusy(true);
		setBindingError(null);
		try {
			const res: { ok?: boolean; error?: string; bindings?: GitRepoBindingRow[] } = await rpc
				.request<{ ok?: boolean; error?: string; bindings?: GitRepoBindingRow[] }>("github.repoBindingClear", {
					key,
				})
				.catch(error => ({ error: error instanceof Error ? error.message : String(error) }));
			if (res?.error) {
				setBindingError(res.error);
				return;
			}
			if (Array.isArray(res?.bindings)) setBindings(res.bindings);
			else await refreshBindings();
		} finally {
			setBindingBusy(false);
		}
	};

	const repoBindingLabel = (key: string): string =>
		key.startsWith("remote:")
			? key.slice("remote:".length)
			: key.startsWith("path:")
				? key.slice("path:".length)
				: key;

	const activeAccountsText =
		(accounts ?? [])
			.filter(account => account.active)
			.map(account => `${account.host} → @${account.login ?? t("transcript.unknown")}`)
			.join(" · ") || "—";

	const removeAccount = async (id: string): Promise<void> => {
		if (!rpc || accountBusy) return;
		const ok = await confirm(t("general.confirmRemoveGitAccount"), undefined, { destructive: true });
		if (!ok) return;
		setAccountBusy(id);
		setAccountError(null);
		try {
			const res = await rpc
				.request<GitRpcAck>("github.accountRemove", { id })
				.catch(err => ({ error: err instanceof Error ? err.message : String(err) }));
			if (res?.error) setAccountError(res.error);
			await Promise.all([refreshAccounts(), refreshAuth(), refreshBindings()]);
		} finally {
			setAccountBusy(null);
		}
	};

	const setActiveAccount = async (id: string): Promise<void> => {
		if (!rpc || accountBusy) return;
		setAccountBusy(id);
		setAccountError(null);
		try {
			const res: { ok?: boolean; error?: string; accounts?: GitAccountRow[] } = await rpc
				.request<{ ok?: boolean; error?: string; accounts?: GitAccountRow[] }>("github.accountSetActive", { id })
				.catch(error => ({ error: error instanceof Error ? error.message : String(error) }));
			if (res?.error) {
				setAccountError(res.error);
				return;
			}
			if (Array.isArray(res?.accounts)) setAccounts(res.accounts);
			else await refreshAccounts();
			await Promise.all([refreshAuth(), refreshBindings()]);
		} finally {
			setAccountBusy(null);
		}
	};

	const connectPat = async (): Promise<{ ok: boolean; message?: string }> => {
		if (!rpc || patBusy) return { ok: false };
		const token = patToken.trim();
		if (!token) return { ok: false };
		setPatBusy(true);
		setPatError(null);
		try {
			const res = await rpc.request<{ connected?: boolean; login?: string; error?: string }>("github.patConnect", {
				host: patHost.trim() || "github.com",
				token,
			});
			if (res?.connected) {
				setPatToken("");
				setPatHost("");
				await Promise.all([refreshAccounts(), refreshAuth(), refreshBindings()]);
				return { ok: true };
			}
			const msg = res?.error ?? t("general.patConnectFailed");
			setPatError(msg);
			return { ok: false, message: msg };
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			setPatError(msg);
			return { ok: false, message: msg };
		} finally {
			setPatBusy(false);
		}
	};

	// ── Identities ───────────────────────────────────────────────────────
	// 系统身份：git config 解析出的本机身份（git.identity RPC，daemon 侧
	// local→global 链解析）。只读，列在自定义身份之前；没有自定义默认身份时
	// 它就是实际使用的身份，所以带「默认」徽标。
	const [systemIdentity, setSystemIdentity] = useState<GitSystemIdentity | null>(
		() => readGitStateCache().systemIdentity ?? null,
	);
	useEffect(() => {
		if (!rpc) return;
		void rpc
			.request<{ name?: string | null; email?: string | null; source?: "local" | "global" }>("git.identity", {})
			.then(res => {
				if (!res) return;
				const next: GitSystemIdentity = {
					name: res.name ?? null,
					email: res.email ?? null,
					source: res.source ?? "global",
				};
				setSystemIdentity(next);
				writeGitStateCache({ systemIdentity: next });
			})
			.catch(() => {
				// 守护进程版本早于 git.identity：不显示系统身份行。
			});
	}, [rpc]);
	const [identities, setIdentities] = useState<GitIdentity[]>(() => {
		try {
			const raw = localStorage.getItem("musepi-gui-git-identities");
			return raw ? (JSON.parse(raw) as GitIdentity[]) : [];
		} catch {
			return [];
		}
	});
	const [defaultIdentity, setDefaultIdentity] = useState<string | null>(() => {
		try {
			return localStorage.getItem("musepi-gui-git-default-identity");
		} catch {
			return null;
		}
	});
	const [identityError, setIdentityError] = useState<string | null>(null);
	const saveIdentities = (next: GitIdentity[]): void => {
		setIdentities(next);
		try {
			localStorage.setItem("musepi-gui-git-identities", JSON.stringify(next));
		} catch {
			// storage unavailable
		}
	};
	const makeDefaultIdentity = (id: string): void => {
		setDefaultIdentity(id);
		try {
			localStorage.setItem("musepi-gui-git-default-identity", id);
		} catch {
			// storage unavailable
		}
	};
	const addIdentity = async (): Promise<void> => {
		setIdentityError(null);
		const name = await prompt({ title: t("general.newIdentityName"), placeholder: t("general.identityName") });
		if (!name?.trim()) return;
		const email = await prompt({
			title: t("general.newIdentityEmail"),
			placeholder: t("general.identityEmailPlaceholder"),
		});
		if (!email?.trim()) return;
		if (!isValidGitEmail(email)) {
			setIdentityError(t("general.invalidIdentityEmail"));
			return;
		}
		const id = crypto.randomUUID();
		saveIdentities([...identities, { id, name: name.trim(), email: email.trim() }]);
		if (!defaultIdentity) makeDefaultIdentity(id);
	};
	const addIdentityFromAccount = (account: GitAccountRow): void => {
		setIdentityError(null);
		const next = githubCommitIdentity(account);
		if (!next) return;
		const existing = identities.find(identity => identity.name === next.name && identity.email === next.email);
		const id = existing?.id ?? crypto.randomUUID();
		if (!existing) saveIdentities([...identities, { id, ...next }]);
		if (!defaultIdentity) makeDefaultIdentity(id);
	};
	const removeIdentity = async (id: string): Promise<void> => {
		const ok = await confirm(t("general.confirmDeleteIdentity"), undefined, { destructive: true });
		if (!ok) return;
		saveIdentities(identities.filter(i => i.id !== id));
		if (defaultIdentity === id) {
			setDefaultIdentity(null);
			try {
				localStorage.removeItem("musepi-gui-git-default-identity");
			} catch {
				// storage unavailable
			}
		}
	};

	const authScopes = auth?.scopes;
	const authHasAllExtraScopes = Boolean(authScopes?.includes("gist") && authScopes.includes("workflow"));

	return (
		<>
			<p className="gui-settings-page-desc">{t("general.gitSettingsDescription")}</p>

			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("general.githubOauthToken")}</div>
				<div className="gui-settings-section-desc">{t("general.githubOauthTokenDescription")}</div>
				{authLoading && !auth ? (
					<div className="gui-git-auth-skeleton" role="status" aria-busy="true" data-git-auth-skeleton="">
						<span className="gui-git-skel-avatar" aria-hidden="true" />
						<div className="gui-git-skel-body" aria-hidden="true">
							<span className="gui-git-skel-line gui-git-skel-line--title" />
							<span className="gui-git-skel-line gui-git-skel-line--sub" />
						</div>
						<span className="gui-git-skel-status">
							<span className="gui-flow-spinner" aria-hidden="true" />
							<span>{t("settings.loading")}</span>
						</span>
					</div>
				) : auth?.installed === false ? (
					<div className="gui-settings-row">
						<div className="gui-settings-row-desc">
							{t("general.ghCliNotInstalled")}
							{auth.detail && <span className="block text-[12px] opacity-70">({auth.detail})</span>}
						</div>
					</div>
				) : auth?.authenticated ? (
					<div className="gui-github-card">
						{auth.avatarUrl && !avatarFailed ? (
							<img
								src={auth.avatarUrl}
								alt=""
								className="gui-github-avatar-img"
								onError={() => setAvatarFailed(true)}
							/>
						) : (
							<div className="gui-github-avatar">{auth.login?.slice(0, 1).toUpperCase() ?? "?"}</div>
						)}
						<div className="min-w-0 flex-1">
							<div className="flex items-center gap-1.5">
								<Icon name="github" className="h-3.5 w-3.5" />
								<span className="font-medium">{auth.login ?? t("transcript.unknown")}</span>
								{auth.email && (
									<span className="text-[12px] text-[var(--color-text-muted)]">· {auth.email}</span>
								)}
							</div>
							<div className="text-[12px] text-[var(--color-text-muted)]">
								{auth.source === "oauth"
									? t("general.authenticatedViaDeviceFlow")
									: t("general.authenticatedViaGhCli")}
								{auth.updatedAt && (
									<span>
										{" · "}
										{new Date(auth.updatedAt).toLocaleDateString()}
									</span>
								)}
							</div>
							{authScopes && authScopes.length > 0 && (
								<div className="text-[12px] text-[var(--color-text-muted)]" data-git-auth-scopes="">
									{t("general.githubTokenScopes", { scopes: authScopes.join(", ") })}
								</div>
							)}
							{!authHasAllExtraScopes && (
								<div className="text-[12px] text-[var(--color-text-muted)]" data-git-auth-scope-hint="">
									{t("general.githubReauthorizeScopesHint")}
								</div>
							)}
						</div>
						<div className="flex shrink-0 flex-col items-end gap-1.5">
							{!authHasAllExtraScopes && (
								<FeedbackActionButton
									idleLabel={t("general.githubReauthorizeScopes")}
									loadingLabel={t("settings.loading")}
									successLabel={t("general.waitingApproval")}
									idleIcon={ShieldCheckIconData}
									className="gui-btn"
									dataAttrs={{ "data-git-auth-reauthorize": "" }}
									disabled={authLoading || flow !== null}
									onAction={async () => {
										await startFlow(["gist", "workflow"]);
										return { ok: true };
									}}
								/>
							)}
							<Button disabled={authLoading} onClick={() => void disableAuth()}>
								{t("general.disconnectAllGithub")}
							</Button>
						</div>
					</div>
				) : (
					<div className="gui-settings-row">
						<div className="gui-settings-row-desc">{auth?.detail || t("general.notAuthenticatedViaGh")}</div>
					</div>
				)}
				<div className="mt-2 flex flex-wrap items-center gap-3 px-1 text-[12px]">
					<button
						type="button"
						className="gui-link inline-flex items-center gap-1"
						data-git-link-project-runner=""
						onClick={() => dispatchDeepLink("app://settings/project#github")}
					>
						<Icon name="sparkling" className="h-3.5 w-3.5" />
						<span>{t("general.gitQuickLinksProjectRunner")}</span>
					</button>
					<button
						type="button"
						className="gui-link inline-flex items-center gap-1"
						data-git-link-pr-board=""
						onClick={() => dispatchDeepLink("app://view/pr")}
					>
						<Icon name="git-pull-request" className="h-3.5 w-3.5" />
						<span>{t("general.gitQuickLinksPrBoard")}</span>
					</button>
				</div>
				<Reveal open={flow !== null}>
					{lastFlowRef.current && (
						<div className="gui-github-flow">
							<div className="gui-github-flow-title">{t("general.authorizeDevice")}</div>
							<div className="gui-github-flow-hint">{t("general.githubDeviceFlowHint")}</div>
							<div className="gui-github-flow-code-row">
								<DeviceCode code={lastFlowRef.current.userCode} />
							</div>
							<div className="gui-github-flow-actions">
								<Button
									variant="primary"
									leadingIcon="external-link"
									onClick={() =>
										lastFlowRef.current && void openExternalUrl(lastFlowRef.current.verificationUri)
									}
								>
									{t("general.openGithub")}
								</Button>
								<button type="button" className="gui-link" onClick={stopFlow}>
									{t("settings.cancel")}
								</button>
							</div>
							<div className="gui-github-flow-waiting">
								<span className="gui-flow-spinner" aria-hidden="true" />
								{t("general.waitingApproval")}
							</div>
						</div>
					)}
				</Reveal>
				{flowError && <div className="mt-2 text-[12.5px] text-[var(--color-danger)]">{flowError}</div>}
				{!auth?.authenticated && !flow && (
					<div className="mt-2 flex justify-center">
						<Button leadingIcon="add" disabled={authLoading} onClick={() => void startFlow()}>
							{t("general.addAccount")}
						</Button>
					</div>
				)}
			</div>

			{accounts !== null && (
				<div className="gui-settings-section">
					<div className="gui-settings-section-title">{t("general.gitAccounts")}</div>
					<div className="gui-settings-section-desc">{t("general.gitAccountsDescription")}</div>
					{storageWarning && (
						<div
							className="mb-2 text-[12.5px] text-[var(--color-warning)]"
							role="status"
							data-git-storage-warning=""
						>
							{storageWarning}
						</div>
					)}
					{accounts.length === 0 ? (
						<div className="gui-settings-row">
							<div className="gui-settings-row-desc">{t("general.noGitAccounts")}</div>
						</div>
					) : (
						accounts.map(account => (
							<div
								key={account.id}
								className="gui-github-card"
								data-git-account={account.id}
								data-git-account-active={account.active ? "true" : "false"}
							>
								<div className="gui-github-avatar">{account.login?.slice(0, 1).toUpperCase() ?? "?"}</div>
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-1.5">
										<Icon name="github" className="h-3.5 w-3.5" />
										<span className="font-medium">{account.login ?? t("transcript.unknown")}</span>
										<span className="text-[12px] text-[var(--color-text-muted)]">
											{account.host} · {account.tokenTail}
										</span>
										{account.active && (
											<span className="gui-badge" data-git-account-active-badge="">
												{t("general.gitAccountActive")}
											</span>
										)}
										{account.invalidReason && (
											<span className="gui-badge" data-git-account-invalid="">
												{t("general.gitAccountInvalid")}
											</span>
										)}
									</div>
									<div className="text-[12px] text-[var(--color-text-muted)]">
										{new Date(account.updatedAt).toLocaleDateString()}
									</div>
								</div>
								<div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
									{!account.active && (
										<Button
											size="sm"
											data-git-account-set-active={account.id}
											disabled={accountBusy !== null}
											onClick={() => void setActiveAccount(account.id)}
										>
											{t("general.setActiveGitAccount")}
										</Button>
									)}
									{account.login && (
										<Button
											size="sm"
											data-git-account-use-identity={account.id}
											disabled={accountBusy !== null}
											onClick={() => addIdentityFromAccount(account)}
										>
											{t("general.useGithubIdentity")}
										</Button>
									)}
									<Button
										variant="danger"
										size="sm"
										data-git-account-remove={account.id}
										disabled={accountBusy !== null}
										onClick={() => void removeAccount(account.id)}
									>
										{t("general.removeGitAccount")}
									</Button>
								</div>
							</div>
						))
					)}
					{accountError && (
						<div className="mt-2 text-[12.5px] text-[var(--color-danger)]" role="alert">
							{accountError}
						</div>
					)}

					<div className="mt-4">
						<Disclosure
							defaultOpen={accounts.some(account => account.host !== "github.com")}
							summary={
								<span className="text-[13px] font-medium text-[var(--color-text-muted)]">
									{t("general.patConnect")}
								</span>
							}
						>
							<div className="mt-2 space-y-2">
								<div className="gui-settings-section-desc">{t("general.patConnectDescription")}</div>
								<div className="flex flex-wrap items-center gap-2">
									<input
										type="text"
										className="gui-input gui-git-pat-host"
										placeholder={t("general.patHostPlaceholder")}
										value={patHost}
										onChange={e => setPatHost(e.target.value)}
										spellCheck={false}
									/>
									<div className="relative flex min-w-[200px] flex-1 items-center">
										<input
											type={showPatToken ? "text" : "password"}
											className="gui-input gui-secret-input gui-git-pat-token w-full"
											placeholder={t("general.patTokenPlaceholder")}
											value={patToken}
											onChange={e => setPatToken(e.target.value)}
											spellCheck={false}
											autoComplete="off"
										/>
										<button
											type="button"
											className="gui-secret-toggle"
											aria-label={showPatToken ? t("general.gitHideToken") : t("general.gitShowToken")}
											title={showPatToken ? t("general.gitHideToken") : t("general.gitShowToken")}
											onClick={() => setShowPatToken(v => !v)}
										>
											<MorphIcon
												icon={showPatToken ? EyeOffIconData : EyeIconData}
												size={14}
												spring="snappy"
												reducedMotion="user"
											/>
										</button>
									</div>
									<FeedbackActionButton
										idleLabel={t("general.patConnectAction")}
										loadingLabel={t("settings.loading")}
										successLabel={t("general.gitAccountActive")}
										idleIcon={KeyRoundIconData}
										className="gui-btn gui-btn-primary"
										disabled={patBusy || patToken.trim().length === 0}
										onAction={connectPat}
									/>
								</div>
								{patError && <div className="text-[12.5px] text-[var(--color-danger)]">{patError}</div>}
							</div>
						</Disclosure>
					</div>
				</div>
			)}

			{bindings !== null && (
				<div className="gui-settings-section">
					<Disclosure
						defaultOpen={bindings.length > 0}
						summary={
							<span className="gui-settings-section-title">
								{bindings.length === 0 ? t("general.gitRepoBindingsEmptyToggle") : t("general.gitRepoBindings")}
							</span>
						}
					>
						<div className="mt-2">
							<div className="gui-settings-section-desc">{t("general.gitRepoBindingsDescription")}</div>
							{bindings.length === 0 ? (
								<div className="gui-settings-row">
									<div className="gui-settings-row-desc">{t("general.noGitRepoBindings")}</div>
								</div>
							) : (
								bindings.map(binding => {
									const bound = accounts?.find(account => account.id === binding.accountId);
									const active = accounts?.find(account => account.host === binding.host && account.active);
									const login = binding.accountLogin ?? bound?.login;
									const noreply = bound ? githubCommitIdentity(bound)?.email : undefined;
									return (
										<div
											key={binding.key}
											className="gui-github-card"
											data-git-repo-binding={binding.key}
											data-git-repo-binding-kind={binding.kind}
										>
											<div className="min-w-0 flex-1">
												<div className="flex items-center gap-1.5">
													<Icon name="github" className="h-3.5 w-3.5 shrink-0" />
													<span className="break-all font-medium">{repoBindingLabel(binding.key)}</span>
													<span className="shrink-0 text-[12px] text-[var(--color-text-muted)]">
														→ @{login ?? t("general.gitRepoBindingUnknownAccount")}
													</span>
													{bound?.active && (
														<span className="gui-badge">{t("general.gitAccountActive")}</span>
													)}
													{(!bound || bound.invalidReason) && (
														<span className="gui-badge" data-git-repo-binding-invalid="">
															{t("general.gitAccountInvalid")}
														</span>
													)}
												</div>
												<div className="text-[12px] text-[var(--color-text-muted)]">
													{!bound?.active && active
														? t("general.gitRepoBindingActiveOverride", {
																login: active.login ?? t("transcript.unknown"),
															})
														: null}
													{noreply ? `${!bound?.active && active ? " · " : ""}${noreply}` : null}
												</div>
											</div>
											<div className="flex shrink-0 items-center justify-end gap-1.5">
												<Button
													size="sm"
													data-git-repo-binding-clear={binding.key}
													disabled={bindingBusy}
													onClick={() => void clearRepositoryBinding(binding.key)}
												>
													{t("general.gitRepoBindingClear")}
												</Button>
											</div>
										</div>
									);
								})
							)}
							<div className="gui-settings-row">
								<div className="gui-settings-row-desc">
									{t("general.gitRepoBindingFallback", { accounts: activeAccountsText })}
								</div>
							</div>
							<div className="mt-2 flex flex-wrap items-center gap-2">
								<input
									type="text"
									className="gui-input gui-git-repo-binding-repo"
									data-git-repo-binding-repo=""
									placeholder={t("general.gitRepoBindingRepoPlaceholder")}
									value={bindingRepo}
									onChange={e => setBindingRepo(e.target.value)}
									spellCheck={false}
								/>
								<div className="gui-git-repo-binding-account" data-git-repo-binding-account="">
									<GuiSelect
										ariaLabel={t("general.gitRepoBindingAccountPlaceholder")}
										disabled={!accounts || accounts.length === 0}
										value={bindingAccountId}
										onChange={setBindingAccountId}
										options={
											!accounts || accounts.length === 0
												? [{ value: "", label: t("general.gitRepoBindingAccountPlaceholder") }]
												: accounts.map(account => ({
														value: account.id,
														label: `${account.login ?? t("transcript.unknown")} · ${account.host}`,
													}))
										}
									/>
								</div>
								<Button
									variant="primary"
									data-git-repo-binding-set=""
									disabled={bindingBusy || bindingRepo.trim().length === 0 || !bindingAccountId}
									onClick={() => void bindRepository()}
								>
									{bindingBusy ? t("settings.loading") : t("general.gitRepoBindingSet")}
								</Button>
							</div>
							{bindingError && (
								<div className="mt-2 text-[12.5px] text-[var(--color-danger)]" role="alert">
									{bindingError}
								</div>
							)}
						</div>
					</Disclosure>
				</div>
			)}

			<div className="gui-settings-group-card">
				<div className="gui-settings-row gui-avatar-source-row">
					<div className="min-w-0 flex-1">
						<div className="gui-settings-row-label">{t("settings.userAvatarSource")}</div>
						<div className="gui-settings-row-desc">{t("settings.userAvatarSourceDescription")}</div>
					</div>
					<div className="gui-avatar-source-controls">
						<span className="gui-avatar-preview-chip" data-user-avatar-preview="" aria-hidden="true">
							{userAvatarMode === "custom" && customAvatarUrl ? (
								<img src={customAvatarUrl} alt="" className="gui-avatar-preview-img" />
							) : (userAvatarMode === "github" || userAvatarMode === "auto") &&
							  (auth?.avatarUrl || githubAvatarUrl) &&
							  !avatarFailed ? (
								<img
									src={auth?.avatarUrl ?? githubAvatarUrl ?? ""}
									alt=""
									className="gui-avatar-preview-img"
									onError={() => setAvatarFailed(true)}
								/>
							) : userAvatarMode === "auto" && customAvatarUrl ? (
								<img src={customAvatarUrl} alt="" className="gui-avatar-preview-img" />
							) : (
								<Icon name={userAvatarMode === "github" ? "github" : "user-3"} className="h-3.5 w-3.5" />
							)}
						</span>
						<Segmented
							ariaLabel={t("settings.userAvatarSource")}
							value={userAvatarMode}
							options={userAvatarSegments(isZh)}
							onChange={pickUserAvatarMode}
						/>
					</div>
				</div>
				<Reveal open={userAvatarMode === "custom"}>
					<div className="gui-avatar-upload-panel" data-user-avatar-custom-panel="">
						<div className="gui-avatar-upload-preview">
							{customAvatarUrl ? (
								<img src={customAvatarUrl} alt="" className="gui-avatar-upload-thumb" />
							) : (
								<span className="gui-avatar-upload-placeholder" aria-hidden="true">
									<Icon name="user-3" className="h-5 w-5" />
								</span>
							)}
							<div className="min-w-0 flex-1">
								<div className="text-[12.5px] font-medium text-[var(--color-text)]">
									{customAvatarUrl
										? isZh
											? "已使用自定义头像"
											: "Custom avatar active"
										: isZh
											? "上传自定义头像"
											: "Upload custom avatar"}
								</div>
								<div className="text-[11.5px] text-[var(--color-text-muted)]">
									{isZh
										? "上传后将自动居中裁剪为 128×128 WebP/PNG 并本地保存。"
										: "Center-cropped once to 128×128 WebP/PNG and saved locally."}
								</div>
							</div>
						</div>
						<div className="gui-avatar-upload-actions">
							<input
								ref={avatarInputRef}
								type="file"
								accept="image/*"
								className="sr-only"
								data-user-avatar-file=""
								onChange={e => void handleAvatarFileSelected(e.target.files?.[0])}
							/>
							<Button
								size="xs"
								variant="primary"
								leadingIcon="upload-2"
								disabled={avatarUploading}
								data-user-avatar-upload=""
								onClick={() => avatarInputRef.current?.click()}
							>
								{avatarUploading
									? t("settings.loading")
									: customAvatarUrl
										? isZh
											? "更换图片"
											: "Replace image"
										: isZh
											? "上传头像"
											: "Upload avatar"}
							</Button>
							{customAvatarUrl && (
								<Button size="xs" variant="ghost" data-user-avatar-clear="" onClick={clearCustomAvatar}>
									{t("settings.clear")}
								</Button>
							)}
						</div>
						{avatarUploadError && (
							<div className="text-[12px] text-[var(--color-danger)]" role="alert">
								{avatarUploadError}
							</div>
						)}
					</div>
				</Reveal>
				<Reveal open={userAvatarMode === "github" && !(auth?.avatarUrl || githubAvatarUrl)}>
					<div className="gui-avatar-github-hint">
						<Icon name="github" className="h-3.5 w-3.5 shrink-0" />
						<span>
							{isZh
								? "连接上方 GitHub 账号后将自动同步并使用你的 GitHub 头像。"
								: "Connect a GitHub account above to automatically display your GitHub photo."}
						</span>
					</div>
				</Reveal>
			</div>

			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("general.gitPreferences")}</div>
				<div className="gui-settings-section-desc">{t("general.gitPreferencesDescription")}</div>
				<GitPrefsRow />
			</div>

			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("general.codeReviewPrefsTitle")}</div>
				<div className="gui-settings-section-desc">{t("general.codeReviewPrefsDesc")}</div>
				<CodeReviewPrefsCard rpc={rpc} />
			</div>

			<div className="gui-settings-section">
				<div className="flex items-center justify-between gap-3">
					<div className="min-w-0">
						<div className="gui-settings-section-title">{t("general.identities")}</div>
						<div className="gui-settings-section-desc">{t("general.identitiesDescription")}</div>
					</div>
					<Button leadingIcon="add" onClick={() => void addIdentity()}>
						{t("general.newIdentity")}
					</Button>
				</div>
				<div className="gui-settings-group-card">
					{identityError && (
						<div className="gui-settings-row" role="alert" data-git-identity-error="">
							<div className="text-[12.5px] text-[var(--color-danger)]">{identityError}</div>
						</div>
					)}
					{systemIdentity && (systemIdentity.name || systemIdentity.email) && (
						<div className="gui-identity-row" title={t("general.systemIdentityDescription")}>
							<Icon name="key" className="h-4 w-4 text-[var(--color-text-faint)]" />
							<div className="min-w-0 flex-1">
								<div className="text-[13.5px]">
									{t("general.systemIdentity")}
									{!defaultIdentity && <span className="gui-identity-default">{t("transcript.default")}</span>}
									{systemIdentity.source === "local" && (
										<span className="gui-identity-default">{t("settings.currentProject")}</span>
									)}
								</div>
								<div className="truncate text-[12px] text-[var(--color-text-muted)]">
									{systemIdentity.name && systemIdentity.email
										? `${systemIdentity.name} · ${systemIdentity.email}`
										: (systemIdentity.name ?? systemIdentity.email)}
								</div>
							</div>
						</div>
					)}
					{identities.length === 0 && !(systemIdentity && (systemIdentity.name || systemIdentity.email)) ? (
						<div className="gui-settings-row">
							<div className="gui-settings-row-desc">{t("general.noIdentitiesYet")}</div>
						</div>
					) : (
						identities.map(idt => (
							<div key={idt.id} className="gui-identity-row">
								<Icon name="user-3" className="h-4 w-4 text-[var(--color-text-faint)]" />
								<div className="min-w-0 flex-1">
									<div className="text-[13.5px]">
										{idt.name}
										{defaultIdentity === idt.id && (
											<span className="gui-identity-default">{t("transcript.default")}</span>
										)}
									</div>
									<div className="text-[12px] text-[var(--color-text-muted)]">{idt.email}</div>
								</div>
								<button
									type="button"
									className="gui-view-opt w-auto shrink-0"
									title={t("general.setDefault")}
									aria-label={t("general.setDefault")}
									disabled={defaultIdentity === idt.id}
									onClick={() => {
										setDefaultIdentity(idt.id);
										try {
											localStorage.setItem("musepi-gui-git-default-identity", idt.id);
										} catch {
											// storage unavailable
										}
									}}
								>
									<Icon name="check" className="h-3.5 w-3.5" />
								</button>
								<button
									type="button"
									className="gui-view-opt gui-view-opt--danger w-auto shrink-0"
									title={t("settings.delete")}
									aria-label={t("settings.delete")}
									onClick={() => void removeIdentity(idt.id)}
								>
									<Icon name="delete-bin" className="h-3.5 w-3.5" />
								</button>
							</div>
						))
					)}
				</div>
			</div>
		</>
	);
}

/** openchamber GitSettings parity: changes-view mode, gitmoji picker and
 *  show-gitignored — consumed by the right-pane DiffPane (same keys). */
export function GitPrefsRow(): ReactNode {
	const [view, setViewState] = useState<ChangesView>(readChangesView);
	const [gitmoji, setGitmoji] = useState<boolean>(() => localStorage.getItem("musepi-gui-gitmoji") !== "0");
	const [showIgnored, setShowIgnored] = useState<boolean>(() => readShowIgnored());
	// The Files pane and the changes view write the same prefs — follow them
	// so the segmented control never shows a stale value.
	useEffect(
		() =>
			onGitPrefsChanged(() => {
				setShowIgnored(readShowIgnored());
				setViewState(readChangesView());
			}),
		[],
	);
	return (
		<div className="gui-settings-group-card">
			<div className="gui-settings-row">
				<div>
					<div className="gui-settings-row-label">{t("general.changesView")}</div>
					<div className="gui-settings-row-desc">{t("general.changesViewDescription")}</div>
				</div>
				<Segmented
					ariaLabel={t("general.changesView")}
					value={view}
					options={changesViewSegments()}
					onChange={v => {
						setViewState(v);
						writeChangesView(v);
					}}
				/>
			</div>
			<div className="gui-settings-row">
				<div>
					<div className="gui-settings-row-label">{t("general.enableGitmojiPicker")}</div>
					<div className="gui-settings-row-desc">{t("general.enableGitmojiPickerDescription")}</div>
				</div>
				<Switch
					checked={gitmoji}
					ariaLabel={t("general.enableGitmojiPicker")}
					onChange={next => {
						setGitmoji(next);
						localStorage.setItem("musepi-gui-gitmoji", next ? "1" : "0");
						// Live consumers (ContextPanel gitmojiOn badge) re-read
						// on this event — same-window storage events don't fire.
						window.dispatchEvent(new CustomEvent("musepi-gitmoji-changed"));
					}}
				/>
			</div>
			<div className="gui-settings-row">
				<div>
					<div className="gui-settings-row-label">{t("general.showGitignored")}</div>
					<div className="gui-settings-row-desc">{t("general.showGitignoredDescription")}</div>
				</div>
				<Switch
					checked={showIgnored}
					onChange={next => {
						setShowIgnored(next);
						writeShowIgnored(next);
					}}
				/>
			</div>
		</div>
	);
}

/** Personal code review defaults inherited by repositories without overrides. */
function CodeReviewPrefsCard({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const [collapseTests, setCollapseTests] = useState<boolean>(
		() => readGitStateCache().codeReview?.collapseTests ?? true,
	);
	const [triggerPolicy, setTriggerPolicy] = useState<"mention" | "pr_open" | "every_push">(
		() => readGitStateCache().codeReview?.triggerPolicy ?? "mention",
	);
	const [severity, setSeverity] = useState<"critical" | "high" | "medium" | "low">(
		() => readGitStateCache().codeReview?.severity ?? "medium",
	);
	const [instructions, setInstructions] = useState<string>(() => readGitStateCache().codeReview?.instructions ?? "");
	const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pendingInstructionsRef = useRef<string | null>(null);

	const writeSetting = useCallback(
		(key: string, value: unknown): void => {
			void rpc?.request("settings.set", { key, value }).catch(() => {});
		},
		[rpc],
	);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown> | null>("settings.get", {
				keys: [
					"codeReview.collapseTestFiles",
					"codeReview.triggerPolicy",
					"codeReview.severityThreshold",
					"codeReview.instructions",
				],
			})
			.then(values => {
				if (!alive || !values) return;
				const patch: Partial<CodeReviewPrefsSnapshot> = {};
				if (typeof values["codeReview.collapseTestFiles"] === "boolean") {
					setCollapseTests(values["codeReview.collapseTestFiles"]);
					patch.collapseTests = values["codeReview.collapseTestFiles"];
				}
				const trig = values["codeReview.triggerPolicy"];
				if (trig === "mention" || trig === "pr_open" || trig === "every_push") {
					setTriggerPolicy(trig);
					patch.triggerPolicy = trig;
				}
				const sev = values["codeReview.severityThreshold"];
				if (sev === "critical" || sev === "high" || sev === "medium" || sev === "low") {
					setSeverity(sev);
					patch.severity = sev;
				}
				if (typeof values["codeReview.instructions"] === "string") {
					setInstructions(values["codeReview.instructions"]);
					patch.instructions = values["codeReview.instructions"];
				}
				if (Object.keys(patch).length > 0) writeGitStateCache({ codeReview: patch });
			})
			.catch(() => {});
		return () => {
			alive = false;
			if (saveTimer.current) {
				clearTimeout(saveTimer.current);
				saveTimer.current = null;
				if (pendingInstructionsRef.current !== null) {
					writeSetting("codeReview.instructions", pendingInstructionsRef.current);
					pendingInstructionsRef.current = null;
				}
			}
		};
	}, [rpc, writeSetting]);

	return (
		<div className="gui-settings-group-card">
			<div className="gui-settings-row">
				<div>
					<div className="gui-settings-row-label">{t("general.codeReviewCollapseTests")}</div>
					<div className="gui-settings-row-desc">{t("general.codeReviewCollapseTestsDesc")}</div>
				</div>
				<Switch
					checked={collapseTests}
					ariaLabel={t("general.codeReviewCollapseTests")}
					disabled={!rpc}
					onChange={next => {
						setCollapseTests(next);
						writeGitStateCache({ codeReview: { collapseTests: next } });
						writeSetting("codeReview.collapseTestFiles", next);
					}}
				/>
			</div>
			<div className="gui-settings-row">
				<div>
					<div className="gui-settings-row-label">{t("general.codeReviewTrigger")}</div>
					<div className="gui-settings-row-desc">{t("general.codeReviewTriggerDesc")}</div>
				</div>
				<Segmented<"mention" | "pr_open" | "every_push">
					ariaLabel={t("general.codeReviewTrigger")}
					value={triggerPolicy}
					options={[
						{ value: "mention", label: t("general.codeReviewTriggerMention") },
						{ value: "pr_open", label: t("general.codeReviewTriggerPrOpen") },
						{ value: "every_push", label: t("general.codeReviewTriggerEveryPush") },
					]}
					onChange={next => {
						setTriggerPolicy(next);
						writeGitStateCache({ codeReview: { triggerPolicy: next } });
						writeSetting("codeReview.triggerPolicy", next);
					}}
				/>
			</div>
			<div className="gui-settings-row">
				<div>
					<div className="gui-settings-row-label">{t("general.codeReviewSeverity")}</div>
					<div className="gui-settings-row-desc">{t("general.codeReviewSeverityDesc")}</div>
				</div>
				<Segmented<"critical" | "high" | "medium" | "low">
					ariaLabel={t("general.codeReviewSeverity")}
					value={severity}
					options={[
						{ value: "critical", label: t("general.codeReviewSeverityCritical") },
						{ value: "high", label: t("general.codeReviewSeverityHigh") },
						{ value: "medium", label: t("general.codeReviewSeverityMedium") },
						{ value: "low", label: t("general.codeReviewSeverityLow") },
					]}
					onChange={next => {
						setSeverity(next);
						writeGitStateCache({ codeReview: { severity: next } });
						writeSetting("codeReview.severityThreshold", next);
					}}
				/>
			</div>
			<div className="gui-settings-row">
				<div className="w-full">
					<div className="gui-settings-row-label">{t("general.codeReviewInstructions")}</div>
					<div className="gui-settings-row-desc">{t("general.codeReviewInstructionsDesc")}</div>
					<textarea
						className="gui-input mt-2 w-full text-[12.5px]"
						rows={3}
						value={instructions}
						disabled={!rpc}
						placeholder={t("general.codeReviewInstructionsPlaceholder")}
						onChange={e => {
							const next = e.target.value;
							setInstructions(next);
							writeGitStateCache({ codeReview: { instructions: next } });
							pendingInstructionsRef.current = next;
							if (saveTimer.current) clearTimeout(saveTimer.current);
							saveTimer.current = setTimeout(() => {
								saveTimer.current = null;
								pendingInstructionsRef.current = null;
								writeSetting("codeReview.instructions", next);
							}, 350);
						}}
						onBlur={() => {
							if (saveTimer.current && pendingInstructionsRef.current !== null) {
								clearTimeout(saveTimer.current);
								saveTimer.current = null;
								const pending = pendingInstructionsRef.current;
								pendingInstructionsRef.current = null;
								writeSetting("codeReview.instructions", pending);
							}
						}}
					/>
				</div>
			</div>
		</div>
	);
}

/** Plugin entry: the settings.section mount renders the default export. */
export default GitSection;
