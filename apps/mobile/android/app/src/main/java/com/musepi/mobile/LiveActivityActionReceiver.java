package com.musepi.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.app.NotificationManagerCompat;

/**
 * Receives Approve / Deny actions directly from the Android live-activity
 * notification, dismisses the prompt immediately for lock-screen feedback, and
 * forwards the intent to {@link LiveActivityPlugin}.
 */
public class LiveActivityActionReceiver extends BroadcastReceiver {
	public static final String EXTRA_REQUEST_ID = "requestId";
	public static final String EXTRA_APPROVE = "approve";

	@Override
	public void onReceive(Context context, Intent intent) {
		if (context == null || intent == null) return;
		String requestId = intent.getStringExtra(EXTRA_REQUEST_ID);
		if (requestId == null || requestId.trim().isEmpty()) return;
		boolean approve = intent.getBooleanExtra(EXTRA_APPROVE, false);
		try {
			NotificationManagerCompat.from(context).cancel(LiveActivityPlugin.NOTIFICATION_ID);
		} catch (SecurityException ignored) {
			// Best-effort dismiss.
		}
		LiveActivityPlugin.enqueueApprovalAction(requestId, approve);
	}
}
