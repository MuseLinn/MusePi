import type { RpcClient } from "@musepi/client-core";
import { Segmented } from "@musepi/client-core";
import { GuiSelect, Icon, InspectorCard, Reveal } from "@musepi/client-ui-primitives";
import { Disclosure } from "@musepi/client-ui-primitives/src/client/Disclosure";
import {
	Eye as EyeIconData,
	EyeOff as EyeOffIconData,
	FileCode as FileCodeIconData,
	GitPullRequest as GitPullRequestIconData,
	KeyRound as KeyRoundIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { FeedbackActionButton } from "../../components/FeedbackActionButton";
import { PresetCombobox, type PresetOption } from "../../components/PresetCombobox";
import { openExternalUrl } from "../../lib/electron";

const MODEL_PRESET_VALUES: readonly PresetOption[] = [
	{ value: "opencode-go/muse-ember-1.1", label: "muse-ember-1.1" },
	{ value: "anthropic/claude-sonnet-4-5", label: "claude-sonnet-4-5" },
	{ value: "openai/gpt-5.2", label: "gpt-5.2" },
	{ value: "google/gemini-2.5-pro", label: "gemini-2.5-pro" },
];

const DEFAULT_TOKEN_URL = "https://musepi-github-broker.universe-yuan.workers.dev/exchange_github_app_token";
const DEFAULT_APP_SLUG = "musepibot";

interface RunnerStatusResponse {
	isGitRepo: boolean;
	repoRoot: string | null;
	slug: string | null;
	defaultBranch: string | null;
	defaultBranchProtected: boolean | null;
	dirty: boolean;
	workflowExists: boolean;
	workflowPath: string;
	workflow: {
		model?: string;
		mentions?: string[];
		allowedAssociations?: string[];
		allowedUsers?: string[];
		fallbackModels?: string[];
		secretName?: string;
		tokenUrl?: string;
		appSlug?: string;
		identityMode: "app" | "github-token";
		reviewTrigger?: "mention" | "pr_open" | "every_push";
		severityThreshold?: "critical" | "high" | "medium" | "low";
		reviewInstructions?: string;
	} | null;
	ghInstalled: boolean;
	ghAuthenticated: boolean;
	secretName: string;
	secretConfigured: boolean | null;
	localSecretAvailable: boolean;
	status: "ready" | "missing-secret" | "local-only" | "not-configured" | "no-repo";
}

interface RunnerSetupResponse {
	ok?: boolean;
	error?: string;
	secretError?: string;
	secretSynced?: boolean;
	prUrl?: string;
	workflowPath?: string;
}

export interface GithubRunnerCardProps {
	rpc: RpcClient | null | undefined;
	projectRoot: string;
	gitRemote?: string | null;
	tr: (key: string, vars?: Record<string, string | number>) => string;
}

export function GithubRunnerCard({ rpc, projectRoot, gitRemote, tr }: GithubRunnerCardProps): ReactNode {
	const [status, setStatus] = useState<RunnerStatusResponse | null>(null);
	const [model, setModel] = useState("opencode-go/muse-ember-1.1");
	const [identityMode, setIdentityMode] = useState<"app" | "github-token">("app");
	const [mentions, setMentions] = useState("@musepi, /musepi");
	const [allowedAssociations, setAllowedAssociations] = useState("OWNER, MEMBER, COLLABORATOR");
	const [fallbackModels, setFallbackModels] = useState("");
	const [tokenUrl, setTokenUrl] = useState(DEFAULT_TOKEN_URL);
	const [appSlug, setAppSlug] = useState(DEFAULT_APP_SLUG);
	const [reviewTrigger, setReviewTrigger] = useState<"personal" | "mention" | "pr_open" | "every_push">("personal");
	const [severityThreshold, setSeverityThreshold] = useState<"personal" | "critical" | "high" | "medium" | "low">(
		"personal",
	);
	const [reviewInstructions, setReviewInstructions] = useState("");
	const [personalDefaults, setPersonalDefaults] = useState<{
		trigger: "mention" | "pr_open" | "every_push";
		severity: "critical" | "high" | "medium" | "low";
		instructions: string;
	}>({ trigger: "mention", severity: "medium", instructions: "" });
	const [secretValue, setSecretValue] = useState("");
	const [showSecret, setShowSecret] = useState(false);
	const [showManualSecret, setShowManualSecret] = useState(false);
	const [actionNote, setActionNote] = useState<{ ok: boolean; text: string } | null>(null);
	const refreshGen = useRef(0);

	const refresh = useCallback(async () => {
		if (!rpc || !projectRoot) return;
		const gen = ++refreshGen.current;
		try {
			const res = await rpc.request<RunnerStatusResponse>("github.runnerStatus", {
				cwd: projectRoot,
				...(gitRemote ? { repo: gitRemote } : {}),
			});
			if (gen !== refreshGen.current) return;
			setStatus(res);
			if (res.workflow) {
				if (res.workflow.model) setModel(res.workflow.model);
				setIdentityMode(res.workflow.identityMode);
				if (res.workflow.mentions?.length) setMentions(res.workflow.mentions.join(", "));
				if (res.workflow.allowedAssociations?.length)
					setAllowedAssociations(res.workflow.allowedAssociations.join(", "));
				if (res.workflow.fallbackModels?.length) setFallbackModels(res.workflow.fallbackModels.join(", "));
				if (res.workflow.tokenUrl) setTokenUrl(res.workflow.tokenUrl);
				if (res.workflow.appSlug) setAppSlug(res.workflow.appSlug);
				if (res.workflow.reviewTrigger) setReviewTrigger(res.workflow.reviewTrigger);
				if (res.workflow.severityThreshold) setSeverityThreshold(res.workflow.severityThreshold);
				if (typeof res.workflow.reviewInstructions === "string")
					setReviewInstructions(res.workflow.reviewInstructions);
			}
			const prefs = await rpc
				.request<Record<string, unknown> | null>("settings.get", {
					keys: ["codeReview.triggerPolicy", "codeReview.severityThreshold", "codeReview.instructions"],
				})
				.catch(() => null);
			if (gen !== refreshGen.current) return;
			if (prefs) {
				const trig = prefs["codeReview.triggerPolicy"];
				const sev = prefs["codeReview.severityThreshold"];
				setPersonalDefaults({
					trigger: trig === "pr_open" || trig === "every_push" ? trig : "mention",
					severity: sev === "critical" || sev === "high" || sev === "low" ? sev : "medium",
					instructions:
						typeof prefs["codeReview.instructions"] === "string" ? prefs["codeReview.instructions"] : "",
				});
			}
		} catch {
			if (gen !== refreshGen.current) return;
			setStatus(null);
		}
	}, [rpc, projectRoot, gitRemote]);

	useEffect(() => {
		void refresh();
		return () => {
			refreshGen.current += 1;
		};
	}, [refresh]);

	if (!status || (!status.isGitRepo && !status.workflowExists)) return null;

	const splitCsv = (raw: string): string[] =>
		raw
			.split(",")
			.map(part => part.trim())
			.filter(Boolean);

	const badgeLabel =
		status.status === "ready"
			? tr("ghStatusReady")
			: status.status === "missing-secret"
				? tr("ghStatusMissingSecret")
				: status.status === "local-only"
					? tr("ghStatusLocalOnly")
					: tr("ghStatusNotConfigured");

	const badgeTone =
		status.status === "ready"
			? "text-[var(--success,#16a34a)] bg-[color-mix(in_oklab,var(--success,#16a34a)_12%,transparent)]"
			: status.status === "missing-secret" || status.status === "local-only"
				? "text-[var(--warn,#d97706)] bg-[color-mix(in_oklab,var(--warn,#d97706)_12%,transparent)]"
				: "text-[var(--fg-muted)] bg-[color-mix(in_oklab,var(--fg)_8%,transparent)]";

	const runSetup = async (opts: { deliveryMode: "write-only" | "branch-pr"; syncSecret: boolean }) => {
		if (!rpc) return { ok: false };
		setActionNote(null);
		const resolvedTrigger = reviewTrigger === "personal" ? personalDefaults.trigger : reviewTrigger;
		const resolvedSeverity = severityThreshold === "personal" ? personalDefaults.severity : severityThreshold;
		const resolvedInstructions = reviewInstructions.trim() || personalDefaults.instructions.trim() || undefined;
		const res = await rpc.request<RunnerSetupResponse>("github.runnerSetup", {
			cwd: projectRoot,
			...(status.slug ? { repo: status.slug } : {}),
			model: model.trim() || "opencode-go/muse-ember-1.1",
			identityMode,
			mentions: splitCsv(mentions),
			allowedAssociations: splitCsv(allowedAssociations),
			fallbackModels: splitCsv(fallbackModels),
			reviewTrigger: resolvedTrigger,
			severityThreshold: resolvedSeverity,
			...(resolvedInstructions ? { reviewInstructions: resolvedInstructions } : {}),
			...(identityMode === "app"
				? { tokenUrl: tokenUrl.trim() || DEFAULT_TOKEN_URL, appSlug: appSlug.trim() || DEFAULT_APP_SLUG }
				: {}),
			...(opts.syncSecret
				? secretValue.trim()
					? { secretValue: secretValue.trim() }
					: { syncLocalSecret: true }
				: {}),
			deliveryMode: opts.deliveryMode,
		});
		if (!res?.ok) {
			const msg = res?.error ?? res?.secretError ?? "failed";
			setActionNote({ ok: false, text: msg });
			return { ok: false, message: msg };
		}
		if (opts.syncSecret && secretValue.trim()) setSecretValue("");
		if (res.prUrl) {
			setActionNote({ ok: true, text: res.prUrl });
			void openExternalUrl(res.prUrl);
		} else if (res.secretError) {
			setActionNote({ ok: false, text: res.secretError });
		} else {
			setActionNote({ ok: true, text: res.secretSynced ? tr("ghSecretSynced") : tr("ghSetupDone") });
		}
		await refresh();
		return { ok: true };
	};

	const recommendPr = Boolean(status.defaultBranchProtected);

	return (
		<div id="github-runner">
			<InspectorCard
				tone={status.status === "ready" ? "ok" : status.status === "missing-secret" ? "hot" : undefined}
				icon={<Icon name="github" className="h-3.5 w-3.5" />}
				title={tr("ghRunnerTitle")}
				meta={
					<span
						className={`px-2 py-0.5 text-[11px] font-medium ${badgeTone}`}
						style={{ borderRadius: "var(--radius-full, var(--radius-md))" }}
					>
						{badgeLabel}
					</span>
				}
			>
				<div className="space-y-3.5">
					<div className="space-y-1.5">
						<div className="text-xs font-medium text-[var(--fg-muted)]">{tr("ghModelLabel")}</div>
						<PresetCombobox
							value={model}
							presets={MODEL_PRESET_VALUES}
							placeholder={tr("ghModelPlaceholder")}
							ariaLabel={tr("ghModelLabel")}
							onChange={setModel}
						/>
					</div>

					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="text-xs font-medium text-[var(--fg-muted)]">{tr("ghIdentityLabel")}</span>
						<Segmented<"app" | "github-token">
							value={identityMode}
							onChange={setIdentityMode}
							options={[
								{ value: "app", label: tr("ghIdentityApp") },
								{ value: "github-token", label: tr("ghIdentityToken") },
							]}
						/>
					</div>

					<div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
						<div className="text-xs text-[var(--fg-muted)]">
							{status.secretConfigured
								? tr("ghSecretConfigured", { secret: status.secretName })
								: tr("ghSecretMissing", { secret: status.secretName })}
							{recommendPr && <span className="ml-2 text-[var(--warn,#d97706)]">· {tr("ghProtectedHint")}</span>}
						</div>
						<button
							type="button"
							className="text-xs text-[var(--accent)] hover:underline"
							onClick={() => setShowManualSecret(v => !v)}
						>
							{tr("ghCustomSecretToggle")}
						</button>
					</div>

					<Reveal open={showManualSecret}>
						<div className="relative flex items-center">
							<input
								type={showSecret ? "text" : "password"}
								className="gui-input gui-secret-input w-full text-xs"
								placeholder={tr("ghSecretPlaceholder", { secret: status.secretName })}
								value={secretValue}
								onChange={e => setSecretValue(e.target.value)}
								autoComplete="off"
								spellCheck={false}
							/>
							<button
								type="button"
								className="gui-secret-toggle"
								aria-label={showSecret ? tr("ghHideSecret") : tr("ghShowSecret")}
								title={showSecret ? tr("ghHideSecret") : tr("ghShowSecret")}
								onClick={() => setShowSecret(v => !v)}
							>
								<MorphIcon
									icon={showSecret ? EyeOffIconData : EyeIconData}
									size={14}
									spring="snappy"
									reducedMotion="user"
								/>
							</button>
						</div>
					</Reveal>

					<div className="flex flex-wrap items-center gap-2">
						{(status.localSecretAvailable || secretValue.trim().length > 0) && (
							<FeedbackActionButton
								idleLabel={
									secretValue.trim().length > 0
										? tr("ghSyncSecret")
										: tr("ghSyncLocalSecret", { secret: status.secretName })
								}
								successLabel={tr("ghSecretSynced")}
								idleIcon={KeyRoundIconData}
								className="gui-btn"
								onAction={() => runSetup({ deliveryMode: "write-only", syncSecret: true })}
							/>
						)}
						<FeedbackActionButton
							idleLabel={recommendPr ? tr("ghCreateSetupPr") : tr("ghGenerateWorkflow")}
							successLabel={recommendPr ? tr("ghPrCreated") : tr("ghSetupDone")}
							idleIcon={recommendPr ? GitPullRequestIconData : FileCodeIconData}
							className="gui-btn gui-btn-primary"
							onAction={() =>
								runSetup({
									deliveryMode: recommendPr ? "branch-pr" : "write-only",
									syncSecret:
										!status.secretConfigured &&
										(status.localSecretAvailable || secretValue.trim().length > 0),
								})
							}
						/>
						{identityMode === "app" && (
							<button
								type="button"
								className="gui-btn"
								onClick={() =>
									void openExternalUrl(`https://github.com/apps/${appSlug.trim() || DEFAULT_APP_SLUG}`)
								}
							>
								<Icon name="external-link" className="h-3.5 w-3.5" />
								<span>{tr("ghOpenApp")}</span>
							</button>
						)}
						{status.slug && (
							<button
								type="button"
								className="gui-btn"
								onClick={() => void openExternalUrl(`https://github.com/${status.slug}/actions`)}
							>
								<Icon name="external-link" className="h-3.5 w-3.5" />
								<span>{tr("ghOpenActions")}</span>
							</button>
						)}
					</div>

					{actionNote && (
						<div
							role="status"
							className={`text-xs ${actionNote.ok ? "text-[var(--success,#16a34a)]" : "text-[var(--danger,#dc2626)]"}`}
						>
							{actionNote.text}
						</div>
					)}

					<Disclosure
						summary={<span className="text-xs font-medium text-[var(--fg-muted)]">{tr("ghAdvanced")}</span>}
					>
						<div className="mt-2 grid gap-3 sm:grid-cols-2">
							<label className="space-y-1 text-xs">
								<span className="text-[var(--fg-muted)]">{tr("ghMentions")}</span>
								<input
									type="text"
									className="gui-input w-full text-xs"
									value={mentions}
									placeholder={tr("ghMentionsPlaceholder")}
									onChange={e => setMentions(e.target.value)}
								/>
							</label>
							<label className="space-y-1 text-xs">
								<span className="text-[var(--fg-muted)]">{tr("ghAllowedAssociations")}</span>
								<input
									type="text"
									className="gui-input w-full text-xs"
									value={allowedAssociations}
									placeholder={tr("ghAllowedAssociationsPlaceholder")}
									onChange={e => setAllowedAssociations(e.target.value)}
								/>
							</label>
							<label className="space-y-1 text-xs sm:col-span-2">
								<span className="text-[var(--fg-muted)]">{tr("ghFallbackModels")}</span>
								<input
									type="text"
									className="gui-input w-full text-xs"
									value={fallbackModels}
									placeholder={tr("ghFallbackModelsPlaceholder")}
									onChange={e => setFallbackModels(e.target.value)}
								/>
							</label>
							<label className="space-y-1 text-xs">
								<span className="text-[var(--fg-muted)]">{tr("ghReviewTrigger")}</span>
								<GuiSelect
									ariaLabel={tr("ghReviewTrigger")}
									value={reviewTrigger}
									onChange={v => setReviewTrigger(v as "personal" | "mention" | "pr_open" | "every_push")}
									options={[
										{
											value: "personal",
											label: tr("ghFollowPersonal", {
												value:
													personalDefaults.trigger === "pr_open"
														? tr("ghTriggerPrOpen")
														: personalDefaults.trigger === "every_push"
															? tr("ghTriggerEveryPush")
															: tr("ghTriggerMention"),
											}),
										},
										{ value: "mention", label: tr("ghTriggerMention") },
										{ value: "pr_open", label: tr("ghTriggerPrOpen") },
										{ value: "every_push", label: tr("ghTriggerEveryPush") },
									]}
								/>
							</label>
							<label className="space-y-1 text-xs">
								<span className="text-[var(--fg-muted)]">{tr("ghSeverityThreshold")}</span>
								<GuiSelect
									ariaLabel={tr("ghSeverityThreshold")}
									value={severityThreshold}
									onChange={v =>
										setSeverityThreshold(v as "personal" | "critical" | "high" | "medium" | "low")
									}
									options={[
										{
											value: "personal",
											label: tr("ghFollowPersonal", { value: personalDefaults.severity }),
										},
										{ value: "critical", label: tr("ghSeverityCritical") },
										{ value: "high", label: tr("ghSeverityHigh") },
										{ value: "medium", label: tr("ghSeverityMedium") },
										{ value: "low", label: tr("ghSeverityLow") },
									]}
								/>
							</label>
							<label className="space-y-1 text-xs sm:col-span-2">
								<span className="text-[var(--fg-muted)]">{tr("ghReviewInstructions")}</span>
								<textarea
									className="gui-input w-full text-xs"
									rows={2}
									value={reviewInstructions}
									placeholder={tr("ghReviewInstructionsPlaceholder")}
									onChange={e => setReviewInstructions(e.target.value)}
								/>
							</label>
							<div className="sm:col-span-2">
								<Reveal open={identityMode === "app"}>
									<div className="grid gap-3 sm:grid-cols-2">
										<label className="space-y-1 text-xs">
											<span className="text-[var(--fg-muted)]">{tr("ghTokenUrl")}</span>
											<input
												type="text"
												className="gui-input w-full text-xs"
												value={tokenUrl}
												placeholder={DEFAULT_TOKEN_URL}
												onChange={e => setTokenUrl(e.target.value)}
											/>
										</label>
										<label className="space-y-1 text-xs">
											<span className="text-[var(--fg-muted)]">{tr("ghAppSlug")}</span>
											<input
												type="text"
												className="gui-input w-full text-xs"
												value={appSlug}
												placeholder={tr("ghAppSlugPlaceholder")}
												onChange={e => setAppSlug(e.target.value)}
											/>
										</label>
									</div>
								</Reveal>
							</div>
						</div>
					</Disclosure>
				</div>
			</InspectorCard>
		</div>
	);
}
