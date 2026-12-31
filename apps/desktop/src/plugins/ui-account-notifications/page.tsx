import type { RpcClient } from "@musepi/client-core";
import { t, type TranslationKey } from "@musepi/client-core";
import {
	defaultTemplate,
	eventEnabled,
	inAppToastEnabled,
	loadNotifyTemplates,
	NOTIFY_EVENTS,
	notifyEnabled,
	type NotifyEvent,
	notifySfxEvent,
	notifySoundEnabled,
	type NotifyTemplates,
	notifyWhileFocused,
	saveEventPrefs,
	saveNotifyTemplates,
	sendTestNotification,
	setInAppToastEnabled,
	setNotifySoundEnabled,
	TEMPLATED_EVENTS,
} from "@musepi/client-core/src/lib/notify";
import {
	inQuietHours,
	previewSound,
	type QuietHours,
	quietHoursPref,
	SELECTABLE_SOUNDS,
	setQuietHoursPref,
	setSoundFor,
	setVolumePref,
	SFX_EVENTS,
	type SfxChoice,
	type SfxEvent,
	soundFor,
	volumePref,
} from "@musepi/client-core/src/lib/sfx";
import { Button, GuiSelect, Reveal } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import type { SoundName } from "cuelume";
import {
	Bell as BellIconData,
	CircleCheck as CircleCheckIconData,
	LoaderCircle as LoaderCircleIconData,
	Play as PlayIconData,
	TriangleAlert as TriangleAlertIconData,
	Volume2 as Volume2IconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

/** Sfx/notification event labels are keyed per event id; the ids come from
 *  SFX_EVENTS / NOTIFY_EVENTS, so both lookups are closed over that set. */
export const NOTIFY_EVENT_KEY: Record<string, TranslationKey> = {
	completion: "settings.notificationEventCompletion",
	subtask: "settings.notificationEventSubtask",
	error: "settings.notificationEventError",
	question: "settings.notificationEventQuestion",
	cron: "settings.notificationEventCron",
};

export const NOTIFY_EVENT_DESC_KEY: Record<string, TranslationKey> = {
	completion: "settings.notificationEventCompletionDesc",
	subtask: "settings.notificationEventSubtaskDesc",
	error: "settings.notificationEventErrorDesc",
	question: "settings.notificationEventQuestionDesc",
	cron: "settings.notificationEventCronDesc",
};

const SFX_EVENT_KEY: Record<string, TranslationKey> = {
	send: "settings.sfxEventSend",
	first: "settings.sfxEventFirst",
	complete: "settings.sfxEventComplete",
	question: "settings.sfxEventQuestion",
	approval: "settings.sfxEventApproval",
	"approval-ok": "settings.sfxEventApprovalOk",
	"approval-deny": "settings.sfxEventApprovalDeny",
	subtask: "settings.sfxEventSubtask",
	switch: "settings.sfxEventSwitch",
	stop: "settings.sfxEventStop",
	tool: "settings.sfxEventTool",
	error: "settings.sfxEventError",
};

const SFX_EVENT_DESC_KEY: Record<string, TranslationKey> = {
	send: "settings.sfxEventSendDesc",
	first: "settings.sfxEventFirstDesc",
	complete: "settings.sfxEventCompleteDesc",
	question: "settings.sfxEventQuestionDesc",
	approval: "settings.sfxEventApprovalDesc",
	"approval-ok": "settings.sfxEventApprovalOkDesc",
	"approval-deny": "settings.sfxEventApprovalDenyDesc",
	subtask: "settings.sfxEventSubtaskDesc",
	switch: "settings.sfxEventSwitchDesc",
	stop: "settings.sfxEventStopDesc",
	tool: "settings.sfxEventToolDesc",
	error: "settings.sfxEventErrorDesc",
};

/** Display names for the curated picker; ids stay the persisted value. */
const SOUND_LABEL_KEY: Partial<Record<SoundName, TranslationKey>> = {
	chime: "settings.soundChime",
	sparkle: "settings.soundSparkle",
	ready: "settings.soundReady",
	arrival: "settings.soundArrival",
	pulse: "settings.soundPulse",
	success: "settings.soundSuccess",
	press: "settings.soundPress",
	droplet: "settings.soundDroplet",
	release: "settings.soundRelease",
	error: "settings.soundError",
};

function soundLabel(name: SoundName): string {
	const key = SOUND_LABEL_KEY[name];
	return key ? t(key) : name;
}

/** Events already covered by a notification row; the interaction group keeps
 *  the remaining cues (send, approvals, stop, switch, tool, …). */
const NOTIFICATION_SFX_EVENTS: ReadonlySet<SfxEvent> = new Set(["complete", "question", "subtask", "error"]);
const INTERACTION_SFX_EVENTS: readonly SfxEvent[] = SFX_EVENTS.filter(ev => !NOTIFICATION_SFX_EVENTS.has(ev));

/** One sound choice: tactile circular preview + aligned palette select (with an explicit "none"). */
function SoundPicker({ ev }: { ev: SfxEvent }): ReactNode {
	const [choice, setChoice] = useState<SfxChoice>(() => soundFor(ev));
	const [playing, setPlaying] = useState(false);
	const playTimerRef = useRef<number | null>(null);
	useEffect(
		() => () => {
			if (playTimerRef.current !== null) window.clearTimeout(playTimerRef.current);
		},
		[],
	);
	const triggerPreview = (): void => {
		if (choice === "none") return;
		previewSound(choice);
		setPlaying(true);
		if (playTimerRef.current !== null) window.clearTimeout(playTimerRef.current);
		playTimerRef.current = window.setTimeout(() => {
			setPlaying(false);
			playTimerRef.current = null;
		}, 650);
	};
	return (
		<div className="gui-sfx-controls">
			<button
				type="button"
				className={`gui-sfx-preview gui-sfx-play-btn${playing ? " gui-sfx-play-btn--playing" : ""}`}
				data-playing={playing ? "true" : undefined}
				disabled={choice === "none"}
				onClick={triggerPreview}
				aria-label={t("companion.preview")}
				title={t("companion.preview")}
			>
				<MorphIcon icon={playing ? Volume2IconData : PlayIconData} size={12} spring="snappy" reducedMotion="user" />
			</button>
			<GuiSelect
				className="gui-settings-select gui-sfx-select"
				value={choice}
				onChange={v => {
					const next = v as SfxChoice;
					setChoice(next);
					setSoundFor(ev, next);
				}}
				ariaLabel={t(SFX_EVENT_KEY[ev] ?? ev)}
				options={[
					{ value: "none", label: t("settings.soundNone") },
					...SELECTABLE_SOUNDS.map(sound => ({ value: sound, label: soundLabel(sound) })),
				]}
			/>
		</div>
	);
}

/** Interaction cue row (send / approval / stop / switch / tool …). */
function SoundEventRow({ ev }: { ev: SfxEvent }): ReactNode {
	return (
		<div className="gui-sfx-event-row">
			<div className="min-w-0 flex-1">
				<div className="gui-settings-row-label">{t(SFX_EVENT_KEY[ev] ?? ev)}</div>
				{SFX_EVENT_DESC_KEY[ev] && <div className="gui-settings-row-desc">{t(SFX_EVENT_DESC_KEY[ev])}</div>}
			</div>
			<SoundPicker ev={ev} />
		</div>
	);
}

/** Notification event row: desktop toast toggle + its palette sound. */
function NotifyEventRow({
	ev,
	enabled,
	onToggle,
	disabled = false,
}: {
	ev: NotifyEvent;
	enabled: boolean;
	onToggle(): void;
	/** The master notification switch is off: the toast toggle is inert but
	 *  the sound picker stays available (the in-app cue still plays). */
	disabled?: boolean;
}): ReactNode {
	return (
		<div className="gui-sfx-event-row">
			<div className="min-w-0 flex-1">
				<div className="gui-settings-row-label">{t(NOTIFY_EVENT_KEY[ev] ?? ev)}</div>
				<div className="gui-settings-row-desc">{t(NOTIFY_EVENT_DESC_KEY[ev] ?? ev)}</div>
			</div>
			<div className="gui-sfx-controls">
				<Switch
					checked={enabled}
					disabled={disabled}
					ariaLabel={t(NOTIFY_EVENT_KEY[ev] ?? ev)}
					onChange={() => onToggle()}
				/>
				<SoundPicker ev={notifySfxEvent(ev)} />
			</div>
		</div>
	);
}

/** Notification template variables. */
const TEMPLATE_VARIABLES = [
	"project_name",
	"worktree",
	"branch",
	"session_name",
	"agent_name",
	"model_name",
	"last_message",
] as const;

/** Desktop notifications + sound. Delivery switches, one row per event
 *  (toast toggle + palette sound), optional templates, then interaction cues
 *  and their shared volume/quiet-hours controls. */
export default function NotificationsSettingsPage({ rpc }: SlotProps): ReactNode {
	const [notify, setNotify] = useState<boolean>(() => notifyEnabled());
	const [focused, setFocused] = useState<boolean>(() => notifyWhileFocused());
	const [notifySound, setNotifySound] = useState<boolean>(() => notifySoundEnabled());
	const [inAppToast, setInAppToast] = useState<boolean>(() => inAppToastEnabled());
	const [eventPrefs, setEventPrefs] = useState<Record<NotifyEvent, boolean>>(() => {
		const out = {} as Record<NotifyEvent, boolean>;
		for (const ev of NOTIFY_EVENTS) out[ev] = eventEnabled(ev);
		return out;
	});
	const [templates, setTemplates] = useState<NotifyTemplates>(() => loadNotifyTemplates());
	const [templatesOpen, setTemplatesOpen] = useState(false);
	const [sound, setSound] = useState<boolean>(() => localStorage.getItem("musepi-gui-sound") !== "0");
	const [hapticOn, setHapticOn] = useState<boolean>(() => localStorage.getItem("musepi-gui-haptic") !== "0");
	// Master volume + quiet hours (免打扰): the in-window flag re-evaluates on
	// a minute tick so the active hint flips without user interaction.
	const [volume, setVolume] = useState<number>(() => volumePref());
	const [quiet, setQuiet] = useState<QuietHours | null>(() => quietHoursPref());
	const [inQuiet, setInQuiet] = useState<boolean>(() => inQuietHours());
	useEffect(() => {
		if (quiet === null) {
			setInQuiet(false);
			return;
		}
		setInQuiet(inQuietHours());
		const id = window.setInterval(() => setInQuiet(inQuietHours()), 60_000);
		return () => window.clearInterval(id);
	}, [quiet]);
	const [testResult, setTestResult] = useState<{ ok: boolean; reason?: string } | null>(null);
	/** The latest test is in flight: the button's glyph spins until it lands. */
	const [testing, setTesting] = useState(false);
	// Idle recap (daemon recap.enabled / recap.idleSeconds — TUI parity).
	// Daemon-side settings (config.yml), unlike the renderer-local prefs
	// above; null = still loading.
	const [recapEnabled, setRecapEnabled] = useState<boolean | null>(null);
	const [recapIdleSeconds, setRecapIdleSeconds] = useState<number>(240);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown>>("settings.get", { keys: ["recap.enabled", "recap.idleSeconds"] })
			.then(res => {
				if (!alive) return;
				if (typeof res?.["recap.enabled"] === "boolean") setRecapEnabled(res["recap.enabled"]);
				if (typeof res?.["recap.idleSeconds"] === "number") setRecapIdleSeconds(res["recap.idleSeconds"]);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);
	return (
		<>
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.notificationDelivery")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.enableNotifications")}</div>
							<div className="gui-settings-row-desc">{t("settings.enableNotificationsDescription")}</div>
						</div>
						<Switch
							checked={notify}
							ariaLabel={t("settings.enableNotifications")}
							onChange={next => {
								setNotify(next);
								localStorage.setItem("musepi-gui-notify", next ? "1" : "0");
								if (next && typeof Notification !== "undefined" && Notification.permission === "default") {
									void Notification.requestPermission();
								}
							}}
						/>
					</div>
					<Reveal open={notify}>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.notifyFocused")}</div>
								<div className="gui-settings-row-desc">{t("settings.notifyFocusedDescription")}</div>
							</div>
							<Switch
								checked={focused}
								ariaLabel={t("settings.notifyFocused")}
								onChange={next => {
									setFocused(next);
									localStorage.setItem("musepi-gui-notify-focused", next ? "1" : "0");
								}}
							/>
						</div>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.notificationSound")}</div>
								<div className="gui-settings-row-desc">{t("settings.notificationSoundDescription")}</div>
							</div>
							<Switch
								checked={notifySound}
								ariaLabel={t("settings.notificationSound")}
								onChange={next => {
									setNotifySound(next);
									setNotifySoundEnabled(next);
								}}
							/>
						</div>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.inAppNotifications")}</div>
								<div className="gui-settings-row-desc">{t("settings.inAppNotificationsDescription")}</div>
							</div>
							<Switch
								checked={inAppToast}
								ariaLabel={t("settings.inAppNotifications")}
								onChange={next => {
									setInAppToast(next);
									setInAppToastEnabled(next);
								}}
							/>
						</div>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.sendTestNotification")}</div>
								<div className="gui-settings-row-desc">{t("settings.sendTestNotificationDescription")}</div>
								{/* The outcome reports in the LABEL column, never beside the
								 * control: a sibling paragraph widened the row and shoved the
								 * button ~70px left the moment it appeared. This column is the
								 * row's `flex: 1` block, so it absorbs the line without moving
								 * the button. Success is already self-evident on screen (the
								 * card lands, the glyph turns into a check), so only a failure
								 * — the one outcome the reader cannot infer — spends words. */}
								{testResult && !testResult.ok && (
									<p className="gui-settings-row-desc gui-settings-row-desc--warn" role="alert">
										{testResult.reason ?? t("settings.deliveryFailed")}
									</p>
								)}
								<span className="sr-only" role="status">
									{testResult
										? testResult.ok
											? t("settings.notificationSent")
											: t("settings.deliveryFailed")
										: ""}
								</span>
							</div>
							{/* The button does not change size or label; the glyph inside it
							 * morphs through the delivery states (morphicons), which is the
							 * feedback — the notification itself is what says "sent". */}
							<Button
								disabled={testing}
								aria-busy={testing}
								leadingIcon={
									<MorphIcon
										icon={
											testing
												? LoaderCircleIconData
												: testResult && !testResult.ok
													? TriangleAlertIconData
													: testResult
														? CircleCheckIconData
														: BellIconData
										}
										size={14}
										spring="snappy"
										reducedMotion="user"
										className={testing ? "gui-spin" : undefined}
									/>
								}
								onClick={async () => {
									setTesting(true);
									setTestResult(null);
									try {
										const result = await sendTestNotification();
										setTestResult(result);
										if (result.ok && !notifySound) {
											const cue = soundFor("complete");
											if (cue !== "none") previewSound(cue);
										}
									} finally {
										setTesting(false);
									}
								}}
							>
								{t("settings.sendTestNotification")}
							</Button>
						</div>
					</Reveal>
				</div>
			</div>
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.notificationEvents")}</div>
				<div className="gui-settings-section-desc">{t("settings.sfxChoosePerActivity")}</div>
				<div className="gui-settings-group-card gui-sfx-group">
					{NOTIFY_EVENTS.map(ev => (
						<NotifyEventRow
							key={ev}
							ev={ev}
							enabled={eventPrefs[ev]}
							disabled={!notify}
							onToggle={() => {
								const next = { ...eventPrefs, [ev]: !eventPrefs[ev] };
								setEventPrefs(next);
								saveEventPrefs(next);
							}}
						/>
					))}
				</div>
			</div>
			<Reveal open={notify}>
				<div className="gui-settings-section">
					<div className="gui-settings-group-card">
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.notificationTemplates")}</div>
								<div className="gui-settings-row-desc">{t("settings.templateVariables")}</div>
							</div>
							<Button onClick={() => setTemplatesOpen(open => !open)}>
								{templatesOpen
									? t("settings.hideNotificationTemplates")
									: t("settings.editNotificationTemplates")}
							</Button>
						</div>
					</div>
					<Reveal open={templatesOpen}>
						<div className="gui-settings-row-desc">
							{TEMPLATE_VARIABLES.map(v => (
								<code key={v} className="gui-tpl-var">{`{${v}}`}</code>
							))}
						</div>
						<div className="gui-notify-tpl-grid">
							{TEMPLATED_EVENTS.map(ev => (
								<div key={ev} className="gui-notify-tpl-group">
									<div className="gui-notify-tpl-name">{t(NOTIFY_EVENT_KEY[ev] ?? ev)}</div>
									<div>
										<label className="gui-notify-tpl-label" htmlFor={`omp-tpl-${ev}-title`}>
											{t("settings.title")}
										</label>
										<input
											id={`omp-tpl-${ev}-title`}
											className="gui-input"
											value={templates[ev].title}
											placeholder={defaultTemplate(ev, "title")}
											onChange={e => {
												const next = { ...templates, [ev]: { ...templates[ev], title: e.target.value } };
												setTemplates(next);
												saveNotifyTemplates(next);
											}}
										/>
									</div>
									<div>
										<label className="gui-notify-tpl-label" htmlFor={`omp-tpl-${ev}-message`}>
											{t("settings.message")}
										</label>
										<input
											id={`omp-tpl-${ev}-message`}
											className="gui-input"
											value={templates[ev].message}
											placeholder={defaultTemplate(ev, "message")}
											onChange={e => {
												const next = { ...templates, [ev]: { ...templates[ev], message: e.target.value } };
												setTemplates(next);
												saveNotifyTemplates(next);
											}}
										/>
									</div>
								</div>
							))}
						</div>
					</Reveal>
				</div>
			</Reveal>
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.soundEffects")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.enableSoundEffects")}</div>
							<div className="gui-settings-row-desc">{t("settings.sendChimeToolClicks")}</div>
						</div>
						<Switch
							checked={sound}
							ariaLabel={t("settings.enableSoundEffects")}
							onChange={next => {
								setSound(next);
								localStorage.setItem("musepi-gui-sound", next ? "1" : "0");
							}}
						/>
					</div>
					<Reveal open={sound}>
						{/* Master volume (cuelume engine-global setVolume) — applies
						 * live so the preview buttons double as an audible check. */}
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.masterVolume")}</div>
								<div className="gui-settings-row-desc">{t("settings.masterVolumeDescription")}</div>
							</div>
							<div className="flex items-center gap-2">
								<input
									type="range"
									min={0}
									max={100}
									value={Math.round(volume * 100)}
									className="gui-range w-36"
									aria-label={t("settings.masterVolume")}
									onChange={e => {
										const next = Number(e.target.value) / 100;
										setVolume(next);
										setVolumePref(next);
									}}
								/>
								<span className="w-10 text-right text-[12px] tabular-nums text-[var(--color-text-muted)]">
									{Math.round(volume * 100)}%
								</span>
							</div>
						</div>
						{/* Quiet hours (免打扰时段): event sounds mute inside the
						 * window (overnight wrap supported); previews stay audible. */}
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.quietHours")}</div>
								<div className="gui-settings-row-desc">{t("settings.quietHoursDescription")}</div>
								{quiet !== null && inQuiet && (
									<div className="gui-settings-row-desc text-[var(--color-warning)]">
										{t("settings.quietHoursActive")}
									</div>
								)}
							</div>
							<div className="flex items-center gap-1.5">
								<input
									type="time"
									className="gui-input !w-auto"
									value={quiet?.from ?? ""}
									aria-label={t("settings.quietHours2")}
									onChange={e => {
										const from = e.target.value;
										if (!from) {
											setQuiet(null);
											setQuietHoursPref(null);
											return;
										}
										const next: QuietHours = { from, to: quiet?.to ?? "07:00" };
										setQuiet(next);
										setQuietHoursPref(next);
									}}
								/>
								<span className="text-[12px] text-[var(--color-text-faint)]">→</span>
								<input
									type="time"
									className="gui-input !w-auto"
									value={quiet?.to ?? ""}
									aria-label={t("settings.quietHours3")}
									onChange={e => {
										const to = e.target.value;
										if (!to || !quiet) {
											setQuiet(null);
											setQuietHoursPref(null);
											return;
										}
										const next: QuietHours = { from: quiet.from, to };
										setQuiet(next);
										setQuietHoursPref(next);
									}}
								/>
							</div>
						</div>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">{t("settings.hapticFeedback")}</div>
								<div className="gui-settings-row-desc">{t("settings.hapticFeedbackDescription")}</div>
							</div>
							<Switch
								checked={hapticOn}
								ariaLabel={t("settings.hapticFeedback")}
								onChange={next => {
									setHapticOn(next);
									localStorage.setItem("musepi-gui-haptic", next ? "1" : "0");
								}}
							/>
						</div>
					</Reveal>
				</div>
			</div>
			<Reveal open={sound}>
				<div className="gui-settings-section gui-sfx-interaction-section" data-sfx-interaction-section="">
					<div className="gui-settings-section-title">{t("settings.interactionSounds")}</div>
					<div className="gui-settings-section-desc">
						{t("settings.interactionSoundsDescription")} · {t("settings.sfxChoosePerActivity")}
					</div>
					<div className="gui-settings-group-card gui-sfx-group">
						{INTERACTION_SFX_EVENTS.map(ev => (
							<SoundEventRow key={ev} ev={ev} />
						))}
					</div>
				</div>
			</Reveal>
			{/* Idle recap (TUI 通知组 parity): daemon-side, persisted to
			 * config.yml — the same recap.enabled / recap.idleSeconds keys
			 * the terminal uses. */}
			<div className="gui-settings-section">
				<div className="gui-settings-section-title">{t("settings.idleRecap")}</div>
				<div className="gui-settings-group-card">
					<div className="gui-settings-row">
						<div>
							<div className="gui-settings-row-label">{t("settings.interaction.notifications.idleRecap")}</div>
							<div className="gui-settings-row-desc">{t("settings.generateBriefLlm.info")}</div>
						</div>
						<Switch
							checked={recapEnabled === true}
							ariaLabel={t("settings.interaction.notifications.idleRecap")}
							disabled={recapEnabled === null}
							onChange={next => {
								setRecapEnabled(next);
								if (rpc) {
									void rpc
										.request("settings.set", { key: "recap.enabled", value: next })
										.catch(() => setRecapEnabled(recapEnabled));
								}
							}}
						/>
					</div>
					<Reveal open={recapEnabled !== false}>
						<div className="gui-settings-row">
							<div>
								<div className="gui-settings-row-label">
									{t("settings.interaction.notifications.idleRecapDelay")}
								</div>
								<div className="gui-settings-row-desc">{t("settings.secondsWaitWhileIdle")}</div>
							</div>
							<GuiSelect
								className="gui-settings-select"
								value={String(recapIdleSeconds)}
								onChange={v => {
									const next = Number(v);
									setRecapIdleSeconds(next);
									if (rpc) {
										void rpc
											.request("settings.set", { key: "recap.idleSeconds", value: next })
											.catch(() => {});
									}
								}}
								ariaLabel={t("settings.interaction.notifications.idleRecapDelay")}
								options={[60, 120, 240, 300, 600].map(seconds => ({
									value: String(seconds),
									label: t("settings.idleRecapDelayOption", { count: String(seconds / 60) }),
								}))}
							/>
						</div>
					</Reveal>
				</div>
			</div>
		</>
	);
}
