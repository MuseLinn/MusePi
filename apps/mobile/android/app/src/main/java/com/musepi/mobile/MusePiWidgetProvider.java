package com.musepi.mobile;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.widget.RemoteViews;

/**
 * Android home-screen AppWidget for MusePi.
 * Displays brand emblem, last/active host status, and one-tap deep-link actions
 * for starting a new conversation (musepi://new) or resuming sessions (musepi://sessions).
 */
public class MusePiWidgetProvider extends AppWidgetProvider {
	private static final String PREFS_NAME = "musepi_widget_prefs";
	private static final String KEY_HOST_LABEL = "host_label";
	private static final String KEY_STATUS_TEXT = "status_text";

	private static final String URI_NEW_CHAT = "musepi://new";
	private static final String URI_SESSIONS = "musepi://sessions";
	private static final String URI_OPEN_CHAT = "musepi://chat";

	private static final int REQUEST_OPEN = 1001;
	private static final int REQUEST_NEW = 1002;
	private static final int REQUEST_SESSIONS = 1003;

	@Override
	public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
		if (context == null || appWidgetManager == null || appWidgetIds == null) return;
		for (int appWidgetId : appWidgetIds) {
			updateWidget(context, appWidgetManager, appWidgetId);
		}
	}

	/** Persist active/last host status and refresh every placed MusePi home widget. */
	public static void updateAllWidgets(Context context, String hostLabel, String statusText) {
		if (context == null) return;
		String nextHost = hostLabel != null ? hostLabel.trim() : "";
		String nextStatus = statusText != null ? statusText.trim() : "";
		SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
		String prevHost = prefs.getString(KEY_HOST_LABEL, "");
		String prevStatus = prefs.getString(KEY_STATUS_TEXT, "");
		if (nextHost.equals(prevHost) && nextStatus.equals(prevStatus)) return;
		prefs.edit()
			.putString(KEY_HOST_LABEL, nextHost)
			.putString(KEY_STATUS_TEXT, nextStatus)
			.apply();

		AppWidgetManager manager = AppWidgetManager.getInstance(context);
		if (manager == null) return;
		ComponentName provider = new ComponentName(context, MusePiWidgetProvider.class);
		int[] ids = manager.getAppWidgetIds(provider);
		if (ids == null || ids.length == 0) return;
		for (int appWidgetId : ids) {
			updateWidget(context, manager, appWidgetId);
		}
	}

	private static void updateWidget(Context context, AppWidgetManager manager, int appWidgetId) {
		RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_musepi);
		views.setTextViewText(R.id.widget_host_status, resolveStatusLine(context));

		views.setOnClickPendingIntent(
			R.id.widget_header,
			buildDeepLinkIntent(context, URI_OPEN_CHAT, REQUEST_OPEN));
		views.setOnClickPendingIntent(
			R.id.widget_btn_new,
			buildDeepLinkIntent(context, URI_NEW_CHAT, REQUEST_NEW));
		views.setOnClickPendingIntent(
			R.id.widget_btn_sessions,
			buildDeepLinkIntent(context, URI_SESSIONS, REQUEST_SESSIONS));

		manager.updateAppWidget(appWidgetId, views);
	}

	private static String resolveStatusLine(Context context) {
		SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
		String host = prefs.getString(KEY_HOST_LABEL, "");
		String status = prefs.getString(KEY_STATUS_TEXT, "");
		if (host != null && !host.isEmpty() && status != null && !status.isEmpty()) {
			return host + " \u00B7 " + status;
		}
		if (host != null && !host.isEmpty()) {
			return host;
		}
		return context.getString(R.string.widget_status_ready);
	}

	private static PendingIntent buildDeepLinkIntent(Context context, String uri, int requestCode) {
		Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uri), context, MainActivity.class);
		intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
		return PendingIntent.getActivity(
			context,
			requestCode,
			intent,
			PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
	}
}
