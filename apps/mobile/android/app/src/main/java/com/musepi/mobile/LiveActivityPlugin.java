package com.musepi.mobile;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayDeque;
import java.util.Deque;

/**
 * Live activity notification bridge for Android.
 *
 * Renders running turns on a silent ongoing progress channel and promotes
 * them to Android 16 (API 36) Live Updates via
 * {@link NotificationCompat.Builder#setRequestPromotedOngoing(boolean)} +
 * {@link NotificationCompat.Builder#setShortCriticalText(String)}.
 *
 * When a tool approval is pending, switches to the high-importance session
 * channel with direct Approve / Deny action buttons whose intents flow back
 * through {@link LiveActivityActionReceiver} using the same cold/warm queue
 * pattern as {@link ShareTargetPlugin}.
 */
@CapacitorPlugin(name = "MuseLiveActivity")
public class LiveActivityPlugin extends Plugin {
	public static final int NOTIFICATION_ID = 9101;
	private static final int ACTION_REQUEST_APPROVE = 9102;
	private static final int ACTION_REQUEST_DENY = 9103;
	private static final String CHANNEL_LIVE_ID = "musepi-live-activity";
	private static final String CHANNEL_APPROVAL_ID = "musepi-session";
	private static final int MAX_PENDING_ACTIONS = 16;
	private static final int SHORT_CRITICAL_MAX_CHARS = 12;

	private static final Object LOCK = new Object();
	private static final Deque<JSObject> PENDING_ACTIONS = new ArrayDeque<>();
	private static volatile LiveActivityPlugin activeInstance;

	@Override
	public void load() {
		super.load();
		activeInstance = this;
		ensureLiveChannel(getContext());
	}

	@Override
	protected void handleOnDestroy() {
		if (activeInstance == this) activeInstance = null;
		super.handleOnDestroy();
	}

	/** Queue one approval decision from the lock-screen/shade receiver and wake JS. */
	public static void enqueueApprovalAction(String requestId, boolean approve) {
		if (requestId == null || requestId.trim().isEmpty()) return;
		JSObject payload = new JSObject();
		payload.put("requestId", requestId);
		payload.put("approve", approve);
		synchronized (LOCK) {
			while (PENDING_ACTIONS.size() >= MAX_PENDING_ACTIONS) {
				PENDING_ACTIONS.removeFirst();
			}
			PENDING_ACTIONS.addLast(payload);
		}
		LiveActivityPlugin instance = activeInstance;
		if (instance != null) {
			instance.notifyActionAvailable(payload);
		}
	}

	private void notifyActionAvailable(JSObject payload) {
		try {
			notifyListeners("approvalAction", payload, true);
		} catch (Exception ignored) {
			// Best-effort push; queue retains the action for drain on resume.
		}
		try {
			if (getBridge() != null) {
				getBridge().triggerWindowJSEvent("musepi:approval-action");
			}
		} catch (Exception ignored) {
			// WebView will drain pending actions when mounted/resumed.
		}
	}

	@PluginMethod
	public void update(PluginCall call) {
		Context ctx = getContext();
		if (ctx == null) {
			call.resolve();
			return;
		}
		boolean active = Boolean.TRUE.equals(call.getBoolean("active", false));
		String phase = call.getString("phase", "thinking");
		if (phase == null) phase = "thinking";
		String rawTitle = trimToEmpty(call.getString("title", ""));
		String rawDetail = trimToEmpty(call.getString("detail", ""));
		String sessionId = trimToEmpty(call.getString("sessionId", ""));
		String defaultTitle = ctx.getString(R.string.app_name);
		String title = rawTitle.isEmpty() ? defaultTitle : rawTitle;
		String detail = rawDetail.isEmpty() ? title : rawDetail;

		if (active) {
			String widgetDetail = rawDetail.equals(title) ? "" : rawDetail;
			MusePiWidgetProvider.updateAllWidgets(ctx, title, widgetDetail);
		} else if ("done".equals(phase) || !rawTitle.isEmpty()) {
			String widgetDetail = rawDetail.equals(title) ? "" : rawDetail;
			MusePiWidgetProvider.updateAllWidgets(ctx, rawTitle.isEmpty() ? defaultTitle : rawTitle, widgetDetail);
		} else {
			MusePiWidgetProvider.updateAllWidgets(ctx, "", "");
		}

		NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
		if (!active) {
			try {
				nm.cancel(NOTIFICATION_ID);
			} catch (SecurityException ignored) {
				// Ignore missing notification permission.
			}
			call.resolve();
			return;
		}
		if (!nm.areNotificationsEnabled()) {
			call.resolve();
			return;
		}

		ensureLiveChannel(ctx);
		int rawProgress = call.getInt("progress", 0);
		int progress = Math.max(0, Math.min(100, rawProgress));
		boolean isApproval = "approval".equals(phase);
		boolean isThinking = "thinking".equals(phase);
		String channelId = isApproval ? CHANNEL_APPROVAL_ID : CHANNEL_LIVE_ID;

		Intent launchIntent = sessionId.isEmpty()
			? new Intent(ctx, MainActivity.class)
			: new Intent(Intent.ACTION_VIEW, android.net.Uri.parse("musepi://session/" + android.net.Uri.encode(sessionId)), ctx, MainActivity.class);
		launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
		int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
			pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
		}
		PendingIntent contentIntent = PendingIntent.getActivity(ctx, NOTIFICATION_ID, launchIntent, pendingFlags);

		NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, channelId)
			.setSmallIcon(R.drawable.ic_stat_musepi)
			.setContentTitle(title)
			.setContentText(detail)
			.setOngoing(true)
			.setOnlyAlertOnce(!isApproval)
			.setCategory(NotificationCompat.CATEGORY_PROGRESS)
			.setPriority(isApproval ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_LOW)
			.setContentIntent(contentIntent);

		if (isApproval) {
			builder.setProgress(0, 0, false);
		} else {
			builder.setProgress(100, progress, isThinking);
		}

		if (Build.VERSION.SDK_INT >= 36) {
			String shortChip = truncate(detail, SHORT_CRITICAL_MAX_CHARS);
			builder.setRequestPromotedOngoing(true);
			builder.setShortCriticalText(shortChip);
		}

		if (isApproval) {
			String requestId = call.getString("approvalRequestId", "");
			String approveLabel = nonEmptyOr(
				call.getString("approveLabel"),
				ctx.getString(R.string.notification_action_approve));
			String denyLabel = nonEmptyOr(
				call.getString("denyLabel"),
				ctx.getString(R.string.notification_action_deny));
			if (requestId != null && !requestId.trim().isEmpty()) {
				builder.addAction(
					0,
					approveLabel,
					buildActionIntent(ctx, ACTION_REQUEST_APPROVE, requestId, true));
				builder.addAction(
					0,
					denyLabel,
					buildActionIntent(ctx, ACTION_REQUEST_DENY, requestId, false));
			}
		}

		try {
			nm.notify(NOTIFICATION_ID, builder.build());
		} catch (SecurityException ignored) {
			// Permission may have been revoked between check and notify.
		}
		call.resolve();
	}

	@PluginMethod
	public void consumePendingAction(PluginCall call) {
		JSObject next;
		synchronized (LOCK) {
			next = PENDING_ACTIONS.pollFirst();
		}
		JSObject result = new JSObject();
		result.put("action", next);
		call.resolve(result);
	}

	private static PendingIntent buildActionIntent(Context ctx, int requestCode, String requestId, boolean approve) {
		Intent intent = new Intent(ctx, LiveActivityActionReceiver.class);
		intent.putExtra(LiveActivityActionReceiver.EXTRA_REQUEST_ID, requestId);
		intent.putExtra(LiveActivityActionReceiver.EXTRA_APPROVE, approve);
		int flags = PendingIntent.FLAG_UPDATE_CURRENT;
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
			flags |= PendingIntent.FLAG_IMMUTABLE;
		}
		return PendingIntent.getBroadcast(ctx, requestCode, intent, flags);
	}

	private static void ensureLiveChannel(Context ctx) {
		if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
		NotificationManager manager = ctx.getSystemService(NotificationManager.class);
		if (manager == null) return;
		NotificationChannel channel = new NotificationChannel(
			CHANNEL_LIVE_ID,
			ctx.getString(R.string.notification_channel_live_name),
			NotificationManager.IMPORTANCE_LOW);
		channel.setDescription(ctx.getString(R.string.notification_channel_live_description));
		channel.setShowBadge(false);
		channel.setSound(null, null);
		channel.enableVibration(false);
		manager.createNotificationChannel(channel);
	}

	private static String trimToEmpty(String value) {
		return value == null ? "" : value.trim();
	}

	private static String nonEmptyOr(String value, String fallback) {
		if (value == null) return fallback;
		String trimmed = value.trim();
		return trimmed.isEmpty() ? fallback : trimmed;
	}

	private static String truncate(String value, int maxChars) {
		String trimmed = value == null ? "" : value.trim();
		if (trimmed.length() <= maxChars) return trimmed;
		return trimmed.substring(0, Math.max(1, maxChars - 1)) + "\u2026";
	}
}
