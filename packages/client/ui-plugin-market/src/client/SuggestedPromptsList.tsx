/**
 * Shared starter-prompt card for plugin detail dialogs (`PluginDetailDialog`,
 * `PluginPackageDialog`, `MarketplaceDetailDialog`). Reuses the connector
 * action selector contract (`.gui-connector-example-action`) with editorial
 * inset-card polish.
 */

import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { copyToClipboard } from "@musepi/client-core/src/lib/electron";
import { Check as CheckIconData, Copy as CopyIconData } from "lucide";
import { CornerDownLeft, Sparkles } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useEffect, useState } from "react";
import { PluginIcon } from "./PluginIcon";

export function SuggestedPromptsList({
	prompts,
	icon,
	pluginName,
	onApplyPrompt,
	onApplied,
}: {
	prompts: readonly string[] | undefined;
	icon?: string | null;
	pluginName?: string;
	onApplyPrompt?: (text: string) => void;
	onApplied?: () => void;
}): ReactNode {
	const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);

	useEffect(() => {
		if (!copiedPrompt) return;
		const id = window.setTimeout(() => setCopiedPrompt(null), 1600);
		return () => window.clearTimeout(id);
	}, [copiedPrompt]);

	if (!prompts || prompts.length === 0) return null;

	const handleApply = (prompt: string): void => {
		if (!onApplyPrompt) return;
		onApplyPrompt(prompt);
		onApplied?.();
	};

	const handleCopy = (prompt: string): void => {
		void copyToClipboard(prompt).then(copied => {
			if (copied) {
				setCopiedPrompt(prompt);
				pushActionToast({ kind: "success", message: t("settings.copied"), dedupeKey: "plugin:prompt" });
			}
		});
	};

	return (
		<section className="gui-plugin-prompts-card" aria-label={t("tools.pluginSuggestedPrompts")}>
			<ul className="gui-plugin-prompts-list">
				{prompts.map(prompt => {
					const isCopied = copiedPrompt === prompt;
					const clickable = onApplyPrompt !== undefined;
					return (
						<li
							key={prompt}
							className={`gui-plugin-prompt-row${clickable ? " gui-plugin-prompt-row--clickable" : ""}`}
							role={clickable ? "button" : undefined}
							tabIndex={clickable ? 0 : undefined}
							onClick={clickable ? () => handleApply(prompt) : undefined}
							onKeyDown={
								clickable
									? e => {
											if (e.target !== e.currentTarget) return;
											if (e.key === "Enter" || e.key === " ") {
												e.preventDefault();
												handleApply(prompt);
											}
										}
									: undefined
							}
						>
							{pluginName ? (
								<PluginIcon name={pluginName} icon={icon} size={18} />
							) : (
								<Sparkles size={13} className="gui-plugin-prompt-icon" aria-hidden="true" />
							)}
							<span className="gui-plugin-prompt-text">{prompt}</span>
							<span className="gui-plugin-prompt-actions">
								{onApplyPrompt && (
									<button
										type="button"
										className="gui-connector-example-action gui-plugin-prompt-action"
										title={t("settings.connectorsUseExample")}
										aria-label={t("settings.connectorsUseExample")}
										onClick={e => {
											e.stopPropagation();
											handleApply(prompt);
										}}
									>
										<CornerDownLeft size={13} />
									</button>
								)}
								<button
									type="button"
									className="gui-connector-example-action gui-plugin-prompt-action"
									title={t("settings.connectorsCopyExample")}
									aria-label={t("settings.connectorsCopyExample")}
									onClick={e => {
										e.stopPropagation();
										handleCopy(prompt);
									}}
								>
									<MorphIcon
										icon={isCopied ? CheckIconData : CopyIconData}
										size={13}
										spring="snappy"
										reducedMotion="user"
									/>
								</button>
							</span>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
