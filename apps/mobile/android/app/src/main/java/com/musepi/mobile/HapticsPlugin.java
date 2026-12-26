package com.musepi.mobile;

import android.app.Activity;
import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.webkit.WebView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Fine-grained semantic haptic feedback via Android's platform
 * {@link HapticFeedbackConstants}, avoiding coarse raw vibrator buzzes when
 * the OS supports crisp tactile waveforms (API 23 / 30 / 34+).
 */
@CapacitorPlugin(name = "MuseHaptics")
public class HapticsPlugin extends Plugin {
	@PluginMethod
	public void trigger(PluginCall call) {
		String kind = call.getString("kind", "tap");
		final int feedbackConstant = resolveFeedbackConstant(kind);
		Activity activity = getActivity();
		if (activity == null) {
			call.resolve();
			return;
		}
		activity.runOnUiThread(() -> {
			try {
				WebView webView = getBridge() != null ? getBridge().getWebView() : null;
				View target = webView != null ? webView : activity.getWindow().getDecorView();
				if (target != null) {
					target.performHapticFeedback(feedbackConstant);
				}
			} catch (Exception ignored) {
				// Best-effort tactile pulse; never fail the JS caller.
			}
			call.resolve();
		});
	}

	/**
	 * Map a semantic haptic kind to the sharpest API-safe Android constant.
	 * Package-private for unit verification.
	 */
	static int resolveFeedbackConstant(String kind) {
		String normalized = kind == null ? "tap" : kind.trim().toLowerCase(java.util.Locale.ROOT);
		switch (normalized) {
			case "tick":
				return Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
					? HapticFeedbackConstants.SEGMENT_TICK
					: HapticFeedbackConstants.CLOCK_TICK;
			case "toggle":
				return Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
					? HapticFeedbackConstants.TOGGLE_ON
					: HapticFeedbackConstants.CLOCK_TICK;
			case "confirm":
			case "success":
				if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
					return HapticFeedbackConstants.CONFIRM;
				}
				return Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
					? HapticFeedbackConstants.CONTEXT_CLICK
					: HapticFeedbackConstants.VIRTUAL_KEY;
			case "warning":
			case "error":
				return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
					? HapticFeedbackConstants.REJECT
					: HapticFeedbackConstants.LONG_PRESS;
			case "impact":
				return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
					? HapticFeedbackConstants.GESTURE_START
					: HapticFeedbackConstants.KEYBOARD_TAP;
			case "tap":
			case "select":
			default:
				return Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
					? HapticFeedbackConstants.CONTEXT_CLICK
					: HapticFeedbackConstants.VIRTUAL_KEY;
		}
	}
}
