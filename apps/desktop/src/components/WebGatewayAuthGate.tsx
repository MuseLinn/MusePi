import { t } from "@musepi/client-core";
import { type FormEvent, type ReactNode, useState } from "react";
import { loginWebGateway } from "../lib/web-gateway";

export function WebGatewayAuthGate({ onAuthenticated }: { onAuthenticated(): void }): ReactNode {
	const [token, setToken] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		const trimmed = token.trim();
		if (!trimmed || submitting) return;
		setSubmitting(true);
		setError(null);
		void loginWebGateway(trimmed).then(result => {
			setSubmitting(false);
			if (result.ok) {
				setToken("");
				onAuthenticated();
				return;
			}
			if (result.reason === "rate_limited") {
				setError(t("shell.webGatewayRateLimited"));
				return;
			}
			setError(t("shell.webGatewayInvalidToken"));
		});
	};

	return (
		<div className="gui-shell flex min-h-screen items-center justify-center p-6">
			<form
				onSubmit={onSubmit}
				className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-6 shadow-xl backdrop-blur-xl"
			>
				<h1 className="text-lg font-semibold text-[var(--text-primary)]">{t("shell.webGatewayTitle")}</h1>
				<p className="mt-1.5 text-sm text-[var(--text-secondary)]">{t("shell.webGatewaySubtitle")}</p>
				<label className="mt-5 block">
					<span className="sr-only">{t("shell.webGatewayTokenPlaceholder")}</span>
					<input
						type="password"
						value={token}
						onChange={event => setToken(event.target.value)}
						placeholder={t("shell.webGatewayTokenPlaceholder")}
						autoComplete="current-password"
						autoFocus
						disabled={submitting}
						className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
					/>
				</label>
				{error && (
					<p role="alert" className="gui-error mt-3 text-xs">
						{error}
					</p>
				)}
				<button
					type="submit"
					disabled={submitting || !token.trim()}
					className="mt-4 w-full rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
				>
					{submitting ? t("shell.webGatewaySigningIn") : t("shell.webGatewaySignIn")}
				</button>
			</form>
		</div>
	);
}
